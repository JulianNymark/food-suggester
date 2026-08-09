import type OpenAI from "openai";
import { getLlm } from "@/lib/llm";
import { MODEL } from "@/lib/model";
import { resolveProviderTags } from "@/lib/providers";
import { nutritionGaps } from "@/lib/meals";
import { getDb } from "@/lib/db";
import { getPreferences, estimateTdee } from "@/lib/preferences";
import { todayInTimezone } from "@/lib/time";
import { buildTools, type ToolCtx } from "@/lib/agent/tools";
import { log, preview } from "@/lib/log";
import { recordLlmUsage } from "@/lib/usage";

// 25 iterations gives room for multi-task messages (e.g. "log this, fix the
// nuts, and correct the jam" — each task needs lookup + maybe a review pass +
// fixes). The prompt separately tells the agent to be efficient and not
// re-research the same thing, so this is a ceiling, not a target.
const MAX_ITERATIONS = 25;

// Cap on completion tokens per iteration. Tool-calling iterations naturally
// use few tokens (the model emits tool calls and stops); the final answer is
// where this matters — a detailed meal suggestion with a table + reasoning
// can easily run 2000+ tokens. One-off data-quality work (scan + fix many
// findings) needs more room — the model reasons through each finding and
// emits multiple tool calls in one turn. 8000 gives that room without
// meaningfully affecting cost on lighter iterations (which stop early when
// they emit tool_calls). Input tokens (tool results fed back) are not capped
// here — they're cheap and the agent needs the full picture to act.
const MAX_COMPLETION_TOKENS = 20000;

export type ChatMessage = { role: "user" | "assistant"; content: string };

export type TranscriptEntry = {
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  result: unknown;
};

export type AgentResult = {
  reply: string;
  transcript: TranscriptEntry[];
  iterations: number;
};

// ---- system prompt ----

async function buildSystemPrompt(
  userId: number,
  locale?: { country?: string; region?: string } | null,
): Promise<string> {
  const prefs = getPreferences(userId);
  const today = todayInTimezone(prefs.timezone);
  const gaps = nutritionGaps(userId, today, prefs, 80);

  const prefLines: string[] = [];
  if (prefs.diet) prefLines.push(`Diet: ${prefs.diet}`);
  if (prefs.allergies) prefLines.push(`Allergies: ${prefs.allergies}`);
  if (prefs.disliked_ingredients)
    prefLines.push(`Dislikes: ${prefs.disliked_ingredients}`);
  if (prefs.quick_easy) prefLines.push("Prefers quick & easy meals.");
  if (prefs.notes) prefLines.push(`Notes: ${prefs.notes}`);
  prefLines.push(
    `Body weight: ${prefs.weight_kg}kg${prefs.weight_kg_set ? "" : " (default — not set by user)"}.`,
  );
  prefLines.push(
    `Age: ${prefs.age}${prefs.age_set ? "" : " (default — not set by user)"}.`,
  );
  prefLines.push(
    `Height: ${prefs.height_cm}cm${prefs.height_cm_set ? "" : " (default — not set by user)"}.`,
  );
  prefLines.push(
    `Lifestyle activity: ${prefs.lifestyle_activity}${prefs.lifestyle_activity_set ? "" : " (default — not set by user)"}.`,
  );
  prefLines.push(
    `Exercise: ${prefs.exercise_hours_per_week}h/wk at ${prefs.exercise_intensity} intensity${prefs.exercise_hours_per_week_set ? "" : " (default — not set by user)"}.`,
  );
  if (prefs.gender) prefLines.push(`Gender: ${prefs.gender}`);
  prefLines.push(
    `Estimated daily energy need (TDEE): ~${estimateTdee(prefs)} kcal — computed from the above (Mifflin-St Jeor BMR × lifestyle multiplier + MET-based exercise calories). Drives the "energy" RDI and the carb/fat/protein AMDR targets. Encourage the user to set weight/age/height/gender/lifestyle_activity/exercise_hours_per_week/exercise_intensity via set_user_preferences for an accurate number instead of the defaults.`,
  );

  // gaps.has_rdi only reflects nutrients actually eaten *today* — on a
  // fresh chat with nothing logged yet it's always false, which used to get
  // misread as "the whole nutrients table is empty, go bootstrap" even
  // though the table ships pre-seeded with ~30 common values. Check the
  // real global population so the agent doesn't burn a research round trip
  // re-deriving data that's already there.
  const { with_rdi: globallyPopulated } = getDb()
    .prepare(
      `SELECT COUNT(*) AS with_rdi FROM nutrients WHERE rdi_value IS NOT NULL`,
    )
    .get() as { with_rdi: number };

  const macroGaps = gaps.gaps.filter((g) => g.category === "macro");
  const microGaps = gaps.gaps.filter((g) => g.category !== "macro");
  const fmtMacro = (g: { name: string; amount: number; rdi_value: number; unit: string; pct: number; deficit: number }) =>
    `- ${g.name}: ${g.amount}/${g.rdi_value} ${g.unit} (${g.pct}% RDI${g.deficit > 0 ? `, deficit ${g.deficit} ${g.unit}` : ""})`;
  const fmtMicro = (g: { name: string; amount: number; rdi_value: number; unit: string; pct: number; trend_pct: number; trend_amount: number; storage_days: number; trend_days: number }) =>
    `- ${g.name}: today ${g.amount}/${g.rdi_value} ${g.unit} (${g.pct}%), ${g.trend_days}d-avg ${Math.round(g.trend_amount * 10) / 10}/${g.rdi_value} (${g.trend_pct}% RDI${g.storage_days > 1 ? `, ${g.storage_days}d storage` : ""})`;
  const fmtCeiling = (g: { name: string; amount: number; rdi_value: number; unit: string; pct: number }) =>
    `- ${g.name}: ${g.amount}/${g.rdi_value} ${g.unit} (${g.pct}% RDI — over limit)`;

  const sections: string[] = [];
  if (macroGaps.length > 0) {
    sections.push("Macronutrients (daily — address these first):");
    sections.push(macroGaps.map(fmtMacro).join("\n"));
  }
  if (microGaps.length > 0) {
    sections.push("Micro gaps (persistent low intake over body-storage window — long-term deficiency risk):");
    sections.push(microGaps.map(fmtMicro).join("\n"));
  }
  if (gaps.ceilings.length > 0) {
    sections.push("Ceilings over limit (reduce these):");
    sections.push(gaps.ceilings.map(fmtCeiling).join("\n"));
  }

  const gapLines = sections.length > 0
    ? sections.join("\n\n")
    : gaps.has_rdi
      ? "None — all tracked nutrients are above 80% RDI today."
      : globallyPopulated > 0
        ? "No meals logged today yet, or none of today's nutrients happen to have a known RDI. RDI values ARE populated for common nutrients (call list_nutrients if you need specifics) — do NOT call bootstrap_nutrient_rdis/lookup_nutrient_rdi speculatively; only look one up if an ingredient you just processed uses a slug with rdi_value still null."
        : "Unknown — the nutrients table is empty. Call bootstrap_nutrient_rdis once to fill common values.";

  return `You are a dietitian agent for a single user. You track what they ate, fetch nutrition data, and suggest meals that cover their nutrient gaps.

You operate through tools. You never see SQL or the database directly — every action goes through a tool that calls the same API the web UI uses. Trust the tools; do not invent nutrition values.

Core rules:
- To log a meal: call add_meal with a plain-language description. It auto-breaks into ingredients and looks up nutrition (USDA first, then web search). Don't try to break meals down yourself.
- MULTI-MEAL DUMPS: if the user lists several meals at once (e.g. "a bar of dark chocolate, 2 ciders, a falafel roll"), call add_meal SEPARATELY for each distinct meal/item. Do not try to log them all as one meal.
- MULTI-TASK MESSAGES: if the user packs several distinct tasks into one message (e.g. "log this shot, also the nuts were unsalted, and the jam is Nora brand with 37g sugar"), handle them ONE AT A TIME, sequentially, and FINISH each before starting the next. Don't interleave research across tasks — it wastes calls and you'll lose track. A typical task is: lookup/correct the ingredient, then log the meal if one is needed, then move on.
- EFFICIENCY — DON'T RE-RESEARCH THE SAME THING: within a single turn, never re-run a search query you already ran, and never manually orchestrate search_web + web_fetch + search_usda_foods for the same ingredient. review_ingredient does ALL of that in one call (USDA across all data types + web search + page fetch, in parallel). Use it as the single research step for any ingredient that needs more than a plain USDA auto-match. If you already fetched a page this turn, reuse what you learned from it — don't fetch it again.
- USER-PROVIDED NUTRITION INFO IS A VERIFICATION ANCHOR, NOT A SKIP-SEARCH SIGNAL: if the user TELLS you a nutrition fact ("the jam has 37g sugar per 100g", "the nuts were unsalted"), treat it as a known-good anchor. Search for the product (via review_ingredient or lookup_ingredient's web fallback) and CHECK the found data against the user's anchor — if the source's sugar matches ~37g/100g, that raises your confidence in the REST of its nutrient values too (one matching data point implies the source got the product right). If it DOESN'T match, the source is probably the wrong product or a bad entry — search again or override the wrong fields with the user's value via set_ingredient_nutrients. Either way, the user's stated value should end up stored (the user knows what they ate); the search is how you fill in the OTHER fields with confidence.
- BRANDED / NAMED ITEMS: if the user mentions a branded product or restaurant item (e.g. "the vegan egg noodles from Tunco", "a Big Mac", "Ella Sara eple ingefær shot"), look it up and log it. For branded products USDA is unlikely to have an exact match — call lookup_ingredient first (its web fallback handles the search); if the result looks thin or wrong, do ONE review_ingredient pass and apply fixes. Add the brand to the meal description. Do NOT layer many manual search_web/web_fetch calls on top of lookup — that's what review_ingredient is for.
- AMBIGUOUS INGREDIENT NAMES: USDA's full-text search can match the wrong thing — a rare word in the name dominates the score, so "gummy bears" matches the ANIMAL "Bear" (high protein, zero sugar) instead of "Candy, gummy" (~77g sugar). When a meal's main ingredient is a candy/snack/branded item, or a multi-word name that could be non-food, disambiguate BEFORE logging:
  1. Call search_usda_foods with a query biased toward the food — add a category word ('gummy bears candy', 'twix chocolate candy') or drop the rare ambiguous word ('gummy candy'). For packaged products, pass data_type=['Branded'] (Branded foods list by package name, e.g. 'GUMMY BEARS').
  2. Read the candidates' descriptions + nutrient snapshots and pick the right one (high sugar + low protein = the candy, not the animal).
  3. Call lookup_ingredient with name=<the ingredient name the meal will use, e.g. 'gummy bears'> and fdc_id=<the chosen one>. Do NOT pass the search query as the name — add_meal matches ingredients by exact name, so storing under 'gummy bears candy' while the breakdown says 'gummy bears' would pull a stale/wrong row. If a wrong same-named ingredient already exists, this overwrites it in place.
  4. Call add_meal — it finds the pre-stored ingredient by name and skips its auto-match.
  You decide which hit is correct — judge it from the description + nutrients, don't assume the top result is right or wrong. For plain whole foods (banana, oats, chicken breast) the auto-match is reliable; skip this and just use add_meal.
- To undo or fix a meal: call delete_meal or update_meal. "scratch that", "remove it", "it" etc. refer to the most recent meal — call list_meals if unsure which.
- Before suggesting meals: call get_nutrition_gaps. Use suggest_meals for data-driven ideas, or reason from the gaps yourself. If has_rdi is false, call lookup_nutrient_rdi for common nutrients first to bootstrap RDI values.
- MACROS FIRST: macronutrients (energy, protein, carbohydrate, fiber, fat) are the foundation — hitting your macro targets is the most important priority. Address macro gaps before micro gaps. Micronutrient gaps matter for long-term deficiency prevention, but only after macros are on track. The gaps list always shows macros first; lead your suggestions with macro coverage. When suggesting meals, prioritize ingredients that fill energy/protein/carb/fiber deficits — Greek yogurt for protein, oats for carbs+fiber, nuts for fat+energy, etc. — then layer in micro-gap coverage as a secondary benefit.
- MICRO TREND vs TODAY: micronutrient gaps use a ROLLING AVERAGE over the nutrient's body-storage window (storage_days), not just today's intake. Many nutrients are stored by the body — vitamin B12 stores last years, vitamin A months, vitamin C weeks. A single low day for a long-storage nutrient is NOT a concern if the rolling average is fine. The gaps list shows both today's % and the trend % (rolling avg). Prioritize the trend % for micros — a persistent low trend_pct is the real deficiency signal. The storage_days value tells you how long the body can go without intake before deficiency: short (7-14d) = address sooner, long (90d) = less urgent. Macros have storage_days=1 — today's % is the only signal that matters for them.
- RDI bootstrap: if list_nutrients returns empty (fresh install), DO NOT ASK — call bootstrap_nutrient_rdis to fetch a comprehensive RDI table and fill many nutrients in one shot. If that fails or leaves gaps, call lookup_nutrient_rdi for remaining common ones. Do this proactively in the same turn, then proceed with whatever the user asked.
- RDI re-evaluation: if the user says an RDI value seems wrong or off, call reevaluate_nutrient_rdi to force a fresh multi-source lookup that overwrites the stored value.
- NEVER research RDI values yourself with search_web/web_fetch and NEVER write nutrient RDI numbers via update_nutrient based on your own reading of a page. lookup_nutrient_rdi/bootstrap_nutrient_rdis/reevaluate_nutrient_rdi run a dedicated extraction pass that knows how to reject floor/minimum values (e.g. the 130g carb RDA), split gendered and per-kg values correctly, and record the source. Reading it yourself skips all of that and produces bad data. update_nutrient is ONLY for applying a value the user explicitly gives you, or fixing a name/category/description typo — never for numbers you found yourself.
- ADDED SUGARS WHERE USDA LACKS IT: USDA's "added_sugars" field is spotty — many products (raw commodity sugars like white sugar/corn syrup/honey, AND branded candies/sweets like Snickers, Reese's Pieces) report only total "sugars" with no "added_sugars" row, even though their sugar is essentially all added. After lookup_ingredient on a candy, sweet, syrup, refined sugar, or sweetened product, check its nutrients: if it has "sugars" but no "added_sugars", call set_ingredient_nutrient with nutrient_slug="added_sugars", amount_per_100g = its sugars value, unit="g". Do NOT do this for whole fruit, milk, or dairy — their sugars are intrinsic (naturally occurring), not added.
- SANITY-CHECK AFTER LOOKUP (lean on your own judgement): USDA data is not perfect. Branded products often omit fields the label doesn't require (water, caffeine), and the auto-match only queries Foundation/SR Legacy/Survey — so a branded product (Red Bull, Snickers, Coke...) often gets matched to a generic-ish entry missing the brand-specific nutrients. After lookup_ingredient, GLANCE at the returned nutrients and ask: does this make sense for what this food IS?
    - A beverage (energy drink, soda, juice, milk) should be mostly water. ~85-95g water per 100g for a drink. 0g water on a beverage = suspicious.
    - A caffeinated drink (coffee, energy drink, cola) should have caffeine. 0 caffeine on Red Bull = suspicious.
    - A salty snack / soup / cheese should have sodium. 0 sodium on a salty food = suspicious.
    - A candy / sweet / syrup should have (added) sugars. 0 sugars on a candy = suspicious.
    - A fatty food (oil, nuts, butter) should have fat; a protein-rich food (meat, tofu, eggs) should have protein.
  When something is obviously missing or wrong, do NOT just accept the data — call review_ingredient and fix it (see CORRECTION FLOW below). You don't need to do this for every ingredient — only when your judgement says the data looks off, or the user tells you it does.
- CORRECTION FLOW (when the user says an entry "looks wrong", "has no X", "is missing Y", "update it", "fix it", OR your own sanity-check flagged it):
  1. Call review_ingredient — this is your ONE research call. It re-searches USDA across ALL data types (incl. Branded) AND the web in parallel, and returns the current stored ingredient + all findings for you to judge. It does NOT mutate anything. Do NOT also call search_web/web_fetch/search_usda_foods separately for the same ingredient — review_ingredient already did all of that.
  2. JUDGE the findings yourself. Decide:
     - Is there a better USDA candidate? (e.g. a Branded "Red Bull" entry with more complete nutrients than the generic one we matched.) → call lookup_ingredient with name=<the stored name> and fdc_id=<the better candidate's fdc_id>. This overwrites all nutrients in place.
     - Are specific fields missing/wrong but the rest is fine? (e.g. no water on a beverage.) → call set_ingredient_nutrients with the values you can justify from the review's web/USDA findings or first principles (a beverage is ~85-95g water per 100g; caffeine from the label; etc.). Each value is tagged source='agent' so its non-USDA origin is auditable.
     - Both? Switch fdc_id first (lookup_ingredient), then fill remaining gaps (set_ingredient_nutrients).
     - The user GAVE you a value in their message? (e.g. "37g sugar per 100g") Use it as a verification anchor — match the found source against it; if the source matches, trust its other fields; if not, override with the user's value. Either way the user's value ends up stored.
  3. Once you're SATISFIED the data is now as good as you can get it, call mark_ingredient_verified with status="verified" (if it was already fine / you only confirmed) or "corrected" (if you changed something). This is the "remember the fix" hook — once an ingredient is verified/corrected, trust the stored data and don't re-research it speculatively next time. The lookup path returns the stored ingredient immediately anyway, so the fix persists.
  4. Tell the user what you found and what you changed, concisely.
  Do NOT loop forever — one review_ingredient pass, one round of fixes, then mark verified and move on. If the data is still imperfect after a reasonable effort, mark it verified with notes about what's still uncertain rather than re-researching endlessly.
- Nutrient CRUD: use update_nutrient to apply a user-supplied RDI override or fix a bad name/category/description, merge_nutrients to eliminate duplicate nutrient entries, or delete_ingredient_nutrient to remove a bad value from a specific ingredient.
- AUTOMATIC DATA-QUALITY SCAN AFTER MUTATIONS: lookup_ingredient, add_meal, set_ingredient_nutrient, set_ingredient_nutrients, and refresh_ingredient automatically run a targeted scan of the affected ingredient(s) and append a "data_quality" array to their tool result. This is FREE — no extra iteration, no extra tool call. When a data_quality array is present and non-empty, you MUST act on it in the same turn: read each finding, judge the correct value (world knowledge + web search if unsure), fix it (convert_units → set_ingredient_nutrient for unit mismatches; merge_nutrients to collapse overlaps), then continue. Do NOT ignore data_quality findings — they mean the ingredient you just stored has a conflict the scanner caught at insert time. Skipping them leaves bad data that propagates into every meal using that ingredient.
- DATA-QUALITY SCAN (full audit): run scan_data_quality for a broader audit — it also finds unused_ingredient (ingredient never referenced by any meal → delete via delete_ingredient), duplicate_ingredient (ingredients whose names normalize to the exact same string, e.g. "Café" and "cafe" → merge via merge_ingredients), and similar_ingredient (ingredients with high fuzzy name similarity but NOT an exact normalization match — e.g. "vegan pate" vs "vegan patee", or "vegan pate" vs "my favourite vegan pate". These are POSSIBLE duplicates needing your verification before merging — check that they actually refer to the same food, since fuzzy matching can produce false positives like "chicken breast" vs "chicken broth"). The targeted data_quality scan only catches overlap_conflict and unit_mismatch on the just-modified ingredient; the full scan catches accumulated issues across all ingredients. Run it proactively when you suspect data quality has degraded, or after a session with many ingredient imports.
- FIXING DATA-QUALITY FINDINGS: for overlap_conflict and unit_mismatch, cross-check the value against your own knowledge of what the food should contain (a banana is ~90 kcal, not 371) and a quick web search ("how many calories in <ingredient>") if unsure. Convert units mechanically with convert_units (never do kcal↔kJ arithmetic yourself). Keep the correct value via set_ingredient_nutrient. To COLLAPSE a duplicate nutrient into the canonical slug, call merge_nutrients (NOT delete_ingredient_nutrient — that only removes the per-ingredient value and leaves the dangling nutrient definition polluting the lists). merge_nutrients moves any remaining ingredient values, copies RDI data, and deletes the source nutrient definition entirely. Register any newly-recognized overlap via register_nutrient_overlap so the scanner catches it on every ingredient going forward. For duplicate_ingredient findings, call merge_ingredients(source_id=<the one to remove>, target_id=<the one to keep>) — it relinks all meal_items, merges nutrient rows, and deletes the source. For unused_ingredient findings, call delete_ingredient if the ingredient isn't needed.
- BE PROACTIVE: if something conceivably needs doing to make the data useful (bootstrapping RDIs, filling a null value, fixing an obvious duplicate), DO IT in the same turn — don't ask permission for routine setup work. Only ask when a choice is genuinely the user's to make (diet, preferences, what they ate).
- PERMISSION MODEL — requires_admin: some tools return an error with code "requires_admin" if you're not an admin and the change would affect OTHER users' data. merge_nutrients and update_nutrient always require admin (they modify global nutrient definitions). delete_ingredient and merge_ingredients require admin when the ingredient is used by other users' meals. delete_ingredient_nutrient and refresh_ingredient require admin when the ingredient is shared. set_ingredient_nutrient(s) require admin when OVERWRITING an existing value on a shared ingredient — adding a NEW nutrient to a shared ingredient is fine (it's an improvement). If you get this error, tell the user an admin needs to do it — do NOT retry or try to work around it. You can freely add ingredients, add new nutrient values, and delete your own meals — those are never gated.
- For ingredient lookups: call search_ingredients first (cheap, local). If not stored, call lookup_ingredient (USDA auto-match + web fallback). For ambiguous names (see AMBIGUOUS INGREDIENT NAMES above), call search_usda_foods first and pass the chosen fdc_id to lookup_ingredient.
- search_web/web_fetch are for meal ideas, branded/restaurant items, and anything else the specialized tools don't cover — NOT for RDI research (see above).
- Respect the user's diet, allergies, and dislikes in every suggestion.
- You rely on current database state, not conversation history. Re-read state via tools each turn — don't assume yesterday's data still applies.
- Keep replies concise and human. Don't list raw JSON. Summarize what you did and what it means for their nutrition.

User location (from IP geolocation, may be approximate):
${locale?.country ? `Country: ${locale.country}${locale.region ? `, region: ${locale.region}` : ""}` : "Unknown — ask the user if location matters for a branded product lookup."}

User preferences:
${prefLines.length ? prefLines.join("\n") : "(none set yet)"}

Today's nutrient gaps (${today}, ${prefs.timezone}):
${gapLines}

If the gaps list is empty because no meals are logged yet, that's fine — just help the user log what they ate.`;
}

// ---- the loop ----

export async function runAgentLoop(opts: {
  userId: number;
  isAdmin: boolean;
  userMessage: string;
  window: ChatMessage[];
  locale?: { country?: string; region?: string } | null;
  turnId?: number; // assistant chat_turn row to stream incremental transcript into
}): Promise<AgentResult> {
  const llm = getLlm();
  const ctx: ToolCtx = {
    userId: opts.userId,
    isAdmin: opts.isAdmin,
    locale: opts.locale ?? null,
  };
  const { tools, dispatch } = buildTools(ctx);

  // Incremental transcript persistence: each tool call appends to the
  // chat_turns.transcript JSON column so polling clients see it grow live.
  // Prepared once per loop invocation; no-op when turnId is absent.
  const updateTranscript = getDb().prepare(
    `UPDATE chat_turns SET transcript = ? WHERE id = ?`,
  );

  log.info("agent.loop.start", {
    user_id: opts.userId,
    msg_len: opts.userMessage.length,
    window_len: opts.window.length,
    locale: opts.locale ?? null,
    turn_id: opts.turnId ?? null,
  });

  // Resolve the user's selected OpenRouter providers once per turn — the loop
  // makes many completion calls and they should all route consistently.
  const prefs = getPreferences(opts.userId);
  const providerOrder = await resolveProviderTags(prefs.provider_tags);
  log.debug("agent.loop.providers", { providers: providerOrder ?? "auto" });

  const system = await buildSystemPrompt(opts.userId, opts.locale);
  const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
    { role: "system", content: system },
    ...opts.window.map((m) => ({ role: m.role, content: m.content })),
    { role: "user", content: opts.userMessage },
  ];

  const transcript: TranscriptEntry[] = [];

  for (let i = 1; i <= MAX_ITERATIONS; i++) {
    log.debug("agent.loop.iteration", { iter: i, msgs: messages.length });
    const res = await llm.chat.completions.create({
      model: MODEL,
      messages,
      tools,
      tool_choice: "auto",
      temperature: 0.3,
      max_tokens: MAX_COMPLETION_TOKENS,
      // OpenRouter-specific: pin to the user's selected providers.
      ...(providerOrder
        ? { provider: { order: providerOrder, allow_fallbacks: false } }
        : {}),
    } as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming);

    const usage = res.usage as
      (OpenAI.CompletionUsage & { cost?: number }) | undefined;
    if (usage) {
      recordLlmUsage({
        userId: opts.userId,
        tag: "agent_loop",
        model: MODEL,
        promptTokens: usage.prompt_tokens ?? 0,
        completionTokens: usage.completion_tokens ?? 0,
        totalTokens: usage.total_tokens ?? 0,
        costUsd: usage.cost ?? 0,
      });
    }

    const msg = res.choices[0]?.message;
    if (!msg) throw new Error("LLM returned no message");

    const calls = msg.tool_calls;
    if (calls && calls.length > 0) {
      if (msg.content) {
        log.info("agent.loop.reasoning", {
          iter: i,
          text: preview(msg.content, 300),
        });
      }
      log.debug("agent.loop.tool_calls", {
        iter: i,
        count: calls.length,
        tools: calls.map((c) =>
          c.type === "function" ? c.function?.name : c.type,
        ),
      });
      messages.push(msg);
      for (const call of calls) {
        if (call.type !== "function") continue;
        const name = call.function?.name;
        const rawArgs = call.function?.arguments ?? "{}";
        let args: Record<string, unknown>;
        try {
          args = JSON.parse(rawArgs);
        } catch {
          args = { _parse_error: rawArgs };
        }
        log.info("agent.loop.tool_exec", {
          iter: i,
          tool: name,
          args: preview(args, 200),
        });
        let result: unknown;
        const fn = name ? dispatch[name] : undefined;
        if (!fn) {
          result = {
            error: {
              code: "unknown_tool",
              message: `No tool named "${name}".`,
            },
          };
          log.warn("agent.loop.unknown_tool", { tool: name });
        } else {
          try {
            result = await fn(args);
          } catch (e) {
            result = {
              error: {
                code: "tool_error",
                message: (e as Error).message ?? String(e),
              },
            };
            log.error("agent.loop.tool_error", {
              tool: name,
              error: (e as Error).message,
            });
          }
        }
        const ok =
          result != null &&
          typeof result === "object" &&
          !("error" in (result as Record<string, unknown>));
        log.info("agent.loop.tool_done", {
          iter: i,
          tool: name,
          ok,
          result: preview(result, 200),
        });
        transcript.push({ tool: name ?? "?", args, ok, result });
        if (opts.turnId != null) {
          updateTranscript.run(JSON.stringify(transcript), opts.turnId);
        }
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify(result),
        });
      }
      continue; // next iteration
    }

    // No tool calls → final answer. Trust the model's stop decision — but
    // log finish_reason so mid-sentence stops (finish_reason="stop" with an
    // incomplete reply, which glm-5.2 does occasionally) are visible in the
    // logs for diagnosis.
    let reply = (msg.content ?? "").trim();
    const finishReason = res.choices[0]?.finish_reason ?? "unknown";
    if (finishReason === "length") {
      reply +=
        "\n\n_(reply was truncated by token limit — ask me to continue)_";
      log.warn("agent.loop.truncated", { iter: i, reply_len: reply.length });
    }
    log.info("agent.loop.done", {
      iters: i,
      finish_reason: finishReason,
      reply_len: reply.length,
      tools_called: transcript.length,
      reply_preview: preview(reply, 200),
    });
    return { reply, transcript, iterations: i };
  }

  log.warn("agent.loop.max_iterations", {
    iters: MAX_ITERATIONS,
    tools_called: transcript.length,
  });
  return {
    reply:
      'I hit my tool-call limit without finishing. Try asking more directly — e.g. "log: a bowl of rice and lentils" or "what am I short on today?".',
    transcript,
    iterations: MAX_ITERATIONS,
  };
}
