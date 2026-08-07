import type OpenAI from "openai";
import { getLlm, MODEL } from "@/lib/llm";
import { nutritionGaps } from "@/lib/meals";
import { getDb } from "@/lib/db";
import { getPreferences, estimateTdee } from "@/lib/preferences";
import { todayInTimezone } from "@/lib/time";
import { buildTools, type ToolCtx } from "@/lib/agent/tools";
import { log, preview } from "@/lib/log";
import { recordLlmUsage } from "@/lib/usage";

const MAX_ITERATIONS = 15;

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
  if (prefs.disliked_ingredients) prefLines.push(`Dislikes: ${prefs.disliked_ingredients}`);
  if (prefs.quick_easy) prefLines.push("Prefers quick & easy meals.");
  if (prefs.notes) prefLines.push(`Notes: ${prefs.notes}`);
  prefLines.push(
    `Body weight: ${prefs.weight_kg}kg${prefs.weight_kg_set ? "" : " (default — not set by user)"}.`,
  );
  prefLines.push(`Age: ${prefs.age}${prefs.age_set ? "" : " (default — not set by user)"}.`);
  prefLines.push(`Height: ${prefs.height_cm}cm${prefs.height_cm_set ? "" : " (default — not set by user)"}.`);
  prefLines.push(
    `Activity level: ${prefs.activity_level}${prefs.activity_level_set ? "" : " (default — not set by user)"}.`,
  );
  if (prefs.gender) prefLines.push(`Gender: ${prefs.gender}`);
  prefLines.push(
    `Estimated daily energy need (TDEE): ~${estimateTdee(prefs)} kcal — computed from the above (Mifflin-St Jeor × activity). Drives the "energy" RDI and the carb/fat/protein AMDR targets. Encourage the user to set weight/age/height/gender/activity_level via set_user_preferences for an accurate number instead of the defaults.`,
  );

  // gaps.has_rdi only reflects nutrients actually eaten *today* — on a
  // fresh chat with nothing logged yet it's always false, which used to get
  // misread as "the whole nutrients table is empty, go bootstrap" even
  // though the table ships pre-seeded with ~30 common values. Check the
  // real global population so the agent doesn't burn a research round trip
  // re-deriving data that's already there.
  const { with_rdi: globallyPopulated } = getDb()
    .prepare(`SELECT COUNT(*) AS with_rdi FROM nutrients WHERE rdi_value IS NOT NULL`)
    .get() as { with_rdi: number };

  const gapLines =
    gaps.gaps.length > 0
      ? gaps.gaps
          .slice(0, 8)
          .map((g) => `- ${g.name}: ${g.amount}/${g.rdi_value} ${g.unit} (${g.pct}% RDI, deficit ${g.deficit} ${g.unit})`)
          .join("\n")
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
- BRANDED / NAMED ITEMS: if the user mentions a branded product or restaurant item (e.g. "the vegan egg noodles from Tunco", "a Big Mac"), use search_web to find its nutrition info before logging. Add the brand to the meal description.
- AMBIGUOUS INGREDIENT NAMES: USDA's full-text search can match the wrong thing — a rare word in the name dominates the score, so "gummy bears" matches the ANIMAL "Bear" (high protein, zero sugar) instead of "Candy, gummy" (~77g sugar). When a meal's main ingredient is a candy/snack/branded item, or a multi-word name that could be non-food, disambiguate BEFORE logging:
  1. Call search_usda_foods with a query biased toward the food — add a category word ('gummy bears candy', 'twix chocolate candy') or drop the rare ambiguous word ('gummy candy'). For packaged products, pass data_type=['Branded'] (Branded foods list by package name, e.g. 'GUMMY BEARS').
  2. Read the candidates' descriptions + nutrient snapshots and pick the right one (high sugar + low protein = the candy, not the animal).
  3. Call lookup_ingredient with name=<the ingredient name the meal will use, e.g. 'gummy bears'> and fdc_id=<the chosen one>. Do NOT pass the search query as the name — add_meal matches ingredients by exact name, so storing under 'gummy bears candy' while the breakdown says 'gummy bears' would pull a stale/wrong row. If a wrong same-named ingredient already exists, this overwrites it in place.
  4. Call add_meal — it finds the pre-stored ingredient by name and skips its auto-match.
  You decide which hit is correct — judge it from the description + nutrients, don't assume the top result is right or wrong. For plain whole foods (banana, oats, chicken breast) the auto-match is reliable; skip this and just use add_meal.
- To undo or fix a meal: call delete_meal or update_meal. "scratch that", "remove it", "it" etc. refer to the most recent meal — call list_meals if unsure which.
- Before suggesting meals: call get_nutrition_gaps. Use suggest_meals for data-driven ideas, or reason from the gaps yourself. If has_rdi is false, call lookup_nutrient_rdi for common nutrients first to bootstrap RDI values.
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
  1. Call get_ingredient (by id or name) to see the current stored data.
  2. Call review_ingredient — it re-searches USDA across ALL data types (incl. Branded) AND the web in parallel, and returns everything for you to judge. It does NOT mutate anything.
  3. JUDGE the findings yourself. Decide:
     - Is there a better USDA candidate? (e.g. a Branded "Red Bull" entry with more complete nutrients than the generic one we matched.) → call lookup_ingredient with name=<the stored name> and fdc_id=<the better candidate's fdc_id>. This overwrites all nutrients in place.
     - Are specific fields missing/wrong but the rest is fine? (e.g. no water on a beverage.) → call set_ingredient_nutrients with the values you can justify from the review's web/USDA findings or first principles (a beverage is ~85-95g water per 100g; caffeine from the label; etc.). Each value is tagged source='agent' so its non-USDA origin is auditable.
     - Both? Switch fdc_id first (lookup_ingredient), then fill remaining gaps (set_ingredient_nutrients).
  4. Once you're SATISFIED the data is now as good as you can get it, call mark_ingredient_verified with status="verified" (if it was already fine / you only confirmed) or "corrected" (if you changed something). This is the "remember the fix" hook — once an ingredient is verified/corrected, trust the stored data and don't re-research it speculatively next time. The lookup path returns the stored ingredient immediately anyway, so the fix persists.
  5. Tell the user what you found and what you changed, concisely.
  Do NOT loop forever — one review_ingredient pass, one round of fixes, then mark verified and move on. If the data is still imperfect after a reasonable effort, mark it verified with notes about what's still uncertain rather than re-researching endlessly.
- Nutrient CRUD: use update_nutrient to apply a user-supplied RDI override or fix a bad name/category/description, merge_nutrients to eliminate duplicate nutrient entries, or delete_ingredient_nutrient to remove a bad value from a specific ingredient.
- BE PROACTIVE: if something conceivably needs doing to make the data useful (bootstrapping RDIs, filling a null value, fixing an obvious duplicate), DO IT in the same turn — don't ask permission for routine setup work. Only ask when a choice is genuinely the user's to make (diet, preferences, what they ate).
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
  userMessage: string;
  window: ChatMessage[];
  locale?: { country?: string; region?: string } | null;
}): Promise<AgentResult> {
  const llm = getLlm();
  const ctx: ToolCtx = { userId: opts.userId, locale: opts.locale ?? null };
  const { tools, dispatch } = buildTools(ctx);

  log.info("agent.loop.start", {
    user_id: opts.userId,
    msg_len: opts.userMessage.length,
    window_len: opts.window.length,
    locale: opts.locale ?? null,
  });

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
      max_tokens: 1500,
    });

    const usage = res.usage as
      | (OpenAI.CompletionUsage & { cost?: number })
      | undefined;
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
        tools: calls.map((c) => (c.type === "function" ? c.function?.name : c.type)),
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
          result = { error: { code: "unknown_tool", message: `No tool named "${name}".` } };
          log.warn("agent.loop.unknown_tool", { tool: name });
        } else {
          try {
            result = await fn(args);
          } catch (e) {
            result = {
              error: { code: "tool_error", message: (e as Error).message ?? String(e) },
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
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify(result),
        });
      }
      continue; // next iteration
    }

    // No tool calls → final answer.
    const reply = (msg.content ?? "").trim();
    log.info("agent.loop.done", {
      iters: i,
      reply_len: reply.length,
      tools_called: transcript.length,
      reply_preview: preview(reply, 200),
    });
    return { reply, transcript, iterations: i };
  }

  log.warn("agent.loop.max_iterations", { iters: MAX_ITERATIONS, tools_called: transcript.length });
  return {
    reply:
      "I hit my tool-call limit without finishing. Try asking more directly — e.g. \"log: a bowl of rice and lentils\" or \"what am I short on today?\".",
    transcript,
    iterations: MAX_ITERATIONS,
  };
}
