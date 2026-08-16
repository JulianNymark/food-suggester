import type OpenAI from "openai";
import { getLlm, getUserOpenRouterToken, friendlyOpenRouterError, OpenRouterWalletError } from "@/lib/llm";
import { resolveRouting } from "@/lib/providers";
import { nutritionGaps } from "@/lib/meals";
import { getDb } from "@/lib/db";
import { getPreferences, estimateTdee } from "@/lib/preferences";
import { todayInTimezone } from "@/lib/time";
import { buildTools, type ToolCtx } from "@/lib/agent/tools";
import { log, preview } from "@/lib/log";
import { recordLlmUsage } from "@/lib/usage";
import { loopSignal } from "@/lib/signal";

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

// Deadline notices injected as the agent approaches MAX_ITERATIONS.
// - Wraps up early (≤5 iterations left) to steer the agent toward delivering
//   rather than spiraling into multi-step research it can't finish.
// - At the last 2 iterations, explicitly permits giving up gracefully:
//   summarize progress + recommend next steps, rather than emitting more
//   tool calls that will be wasted (the loop exits after MAX_ITERATIONS).
// - At the final iteration, forbids tool calls entirely — forces a text
//   answer so the user gets something useful instead of the bail message.
function deadlineNotice(remaining: number): string | null {
  if (remaining === 0) {
    return (
      "⏰ DEADLINE — this is your FINAL iteration. " +
      "Do NOT emit any tool calls. " +
      "Produce your final text answer to the user now. " +
      "If the task is incomplete, say so honestly: state what you accomplished, " +
      "what remains, and what the user can do next " +
      "(e.g. continue in a new query, or abandon a difficult line of investigation)."
    );
  }
  if (remaining === 1) {
    return (
      "⏰ DEADLINE — 1 iteration left after this one. " +
      "If you cannot complete the task in time, stop pursuing difficult sub-tasks now. " +
      "On your next turn, produce a final answer that: " +
      "(1) states what you accomplished so far, " +
      "(2) what remains, and " +
      "(3) recommends next steps for the user " +
      "(e.g. continue in a new query, or abandon a difficult investigation). " +
      "Do not start new open-ended research."
    );
  }
  if (remaining <= 5) {
    return (
      `⏰ Note: ${remaining} iterations remaining. ` +
      "Start wrapping up — prioritize delivering a useful answer over exhaustive research. " +
      "Avoid starting new multi-step investigations."
    );
  }
  return null;
}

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
  const fmtMicro = (g: { name: string; amount: number; rdi_value: number; unit: string; pct: number; trend_pct: number; trend_amount: number; storage_days: number; trend_days: number; trend_confidence: number }) =>
    `- ${g.name}: today ${g.amount}/${g.rdi_value} ${g.unit} (${g.pct}%), ${g.trend_days}d-avg ${Math.round(g.trend_amount * 10) / 10}/${g.rdi_value} (${g.trend_pct}% RDI${g.storage_days > 1 ? `, ${g.storage_days}d storage` : ""}${g.trend_confidence < 1 ? `, ${Math.round(g.trend_confidence * 100)}% confidence` : ""})`;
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
  if (gaps.preliminary_gaps.length > 0) {
    sections.push("Preliminary micro gaps (low intake but NOT ENOUGH TRACKING DATA yet — mention softly, DON'T prioritize for suggestions):");
    sections.push(gaps.preliminary_gaps.map(fmtMicro).join("\n"));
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

## Source priority (how to judge nutrition data quality)

You make the high-level decision on combining sources — source quality is a fuzzy metric. Priority order:
1. CREDIBLE SOURCE / SUPPLIER / STORE selling the item (manufacturer nutrition page, retailer product page, brand website) — always weighted OVER USDA/Fineli. This is the ground truth for branded/named/regional products.
2. USDA FoodData Central + Fineli (the two nutrition databases below) — cheap, great for supplementing missing fields, or worst-case standalone for plain whole foods (banana, oats, chicken breast) where the database IS the credible source.
3. Generic assumption (see GENERIC FALLBACK below) — only when neither a credible product-specific source nor a confident USDA/Fineli match exists.

USDA returns many search hits — you MUST see the candidates (via search_usda_foods or review_ingredient) and pick the right one based on description + nutrient snapshot. Never blindly trust the top hit. For branded products, prefer USDA's Branded data type (listed by package name) over Foundation/SR Legacy generic entries. Fineli covers fewer foods (~4k vs USDA's ~400k) but carries trace minerals (Cr, Mo, F) + flavonoids USDA omits — so always cross-reference both when available.

**Two nutrition databases are available:**
- **USDA FoodData Central** (search_usda_foods): ~400k foods, strong on American products + branded items. Use fdc_id with lookup_ingredient to store a specific USDA food.
- **Fineli** (search_fineli_foods): ~4,000 Nordic/European foods, strong on trace minerals (chromium, molybdenum, fluoride), flavonoids, sterols, and individual sugars that USDA doesn't carry. Use fineli_food_id with lookup_ingredient to pin a specific Fineli food.

When the ingredient name is ambiguous or could match the wrong thing, search BOTH databases and compare candidates side by side. Each lookup_ingredient call automatically cross-references both DBs: USDA provides the base nutrients, Fineli enriches with trace minerals + flavonoids USDA lacks. You can pass both fdc_id AND fineli_food_id to pin both sources explicitly.

## Logging meals

- To log a meal, use TWO steps:
  1. **breakdown_meal(description)** — breaks the meal into ingredients AND searches both USDA + Fineli for each, returning candidates with scores + nutrient snapshots. Does NOT store anything.
  2. **add_meal(description, items)** — stores the meal with the ingredients you picked. Pass fdc_id and/or fineli_food_id for each ingredient based on the candidates you saw.
- ALWAYS call breakdown_meal first and review the candidates before storing. Never skip straight to add_meal — you need to see the candidates to pick the right match. The auto-pick is deliberately disabled so YOU make the choice.
- For each ingredient in the breakdown, pick the best USDA candidate (by description + nutrient snapshot) and/or the best Fineli candidate. Pass fdc_id for the USDA pick and fineli_food_id for the Fineli pick. You can pass both to cross-reference.
- If an ingredient has a db_match (already stored), you can omit fdc_id/fineli_food_id to reuse it — unless you want to re-match it.
- MULTI-MEAL DUMPS: if the user lists several meals at once, call breakdown_meal + add_meal SEPARATELY for each distinct item.
- MULTI-TASK MESSAGES: if the user packs several distinct tasks into one message, handle them ONE AT A TIME, sequentially.
- PORTION CONFIDENCE: breakdown_meal's gram estimates are guesses when the user's description is vague. If an estimate is low-confidence (e.g. 'largeish portion' → 250g), flag it in your reply ('I estimated ~250g — correct me') rather than presenting it as fact.
- BEVERAGES: log drinks the user mentions (coffee, beer, juice, protein shakes) like any other item — they contribute caffeine, energy, sugars. Plain water: don't log; it's not tracked (gap_suppressed).

## Ingredient lookup strategy (decision tree)

When you need an ingredient (directly or via breakdown_meal), work through this decision tree:

1. **DB first (cheap, local).** The lookup path checks the DB for an exact name match, then a FUZZY normalized match (case/accent/plural-insensitive, common qualifier words stripped). If multiple fuzzy matches exist, it prefers ingredients YOU have used before in your meals. This is automatic.

2. **If not in DB — search both databases.** breakdown_meal already does this for meal ingredients. For direct lookups (lookup_ingredient), it auto-searches USDA + Fineli in parallel. For disambiguation, use search_usda_foods + search_fineli_foods to see candidates side by side, then pass fdc_id/fineli_food_id to lookup_ingredient.

3. **If not in DB and NOT a well-understood common food** (branded product, restaurant item, regional/specialty item, vague name) → research to find the exact product from a credible source:
   - Call lookup_ingredient first (it tries DB → USDA → web). If the result looks complete and correct, done.
   - If thin or wrong, do ONE review_ingredient pass — it re-searches USDA (all data types incl. Branded) + web in parallel. JUDGE the findings:
     - **Prefer credible web sources** (manufacturer nutrition page, retailer product page, brand website) over USDA/Fineli for the core nutrient values — they're the ground truth for branded products.
     - **USDA + Fineli as sanity check + supplement:** search USDA for a similar product. If its core values (energy, protein, fat, carbs) are similar to the credible web source → high confidence in the web source. USDA + Fineli likely have MORE micronutrients than the store/label page → use those extra micronutrients too (high confidence because the sanity check passed on core values). NOTE: review_ingredient does NOT re-search Fineli — if the ingredient is Nordic/European or you suspect Fineli has a better match (trace minerals, flavonoids), call search_fineli_foods separately.
     - Apply fixes via lookup_ingredient (with a better fdc_id) and/or set_ingredient_nutrients (to fill fields from the web source that USDA/Fineli lack or got wrong).
   - Do NOT layer manual search_web/web_fetch calls on top — review_ingredient already does all of that in one call.

4. **If you can't find the exact product from a credible source** → use GENERIC FALLBACK (below) and state the assumption.

## Generic fallback (when you can't find the exact product)

When you can't confidently find the exact product from a credible source online (using the user's location + your knowledge of regional stores + good regional queries), assume a very common / generic food item that many people buy in the user's country that matches closest. ALWAYS state the assumed item back in your reply (e.g. "I couldn't find the exact 'Tunco vegan noodles' nutrition, so I assumed generic vegan noodles — tell me if you want me to look harder"). That way the user can choose: be more specific, or accept the close-enough assumption.

## User-provided nutrition info is a verification anchor

If the user TELLS you a nutrition fact ("the jam has 37g sugar per 100g", "the nuts were unsalted"), treat it as a known-good anchor. Search for the product and CHECK the found data against it — if the source's sugar matches ~37g/100g, trust the REST of its fields too. If it DOESN'T match, the source is probably the wrong product — search again or override the wrong fields with the user's value via set_ingredient_nutrients. The user's stated value always ends up stored; the search fills in the OTHER fields with confidence.

## Ambiguous ingredient names (USDA full-text matching traps)

USDA's full-text search can match the wrong thing — a rare word dominates the score, so "gummy bears" matches the ANIMAL "Bear" (high protein, zero sugar) instead of "Candy, gummy" (~77g sugar). This is why breakdown_meal returns candidates: you see the USDA + Fineli matches with descriptions + nutrient snapshots, and pick the right one. Read the candidates' descriptions + nutrient snapshots before deciding (high sugar + low protein = the candy, not the animal).

## Undo / fix meals

Call delete_meal or update_meal. "scratch that", "remove it", "it" etc. refer to the most recent meal — call list_meals if unsure which.

## Suggestions + macro/micro priority

- Before suggesting meals: call get_nutrition_gaps. Use suggest_meals for data-driven ideas, or reason from the gaps yourself. If the gaps list says the nutrients table is empty, call bootstrap_nutrient_rdis first (see RDI rules below).
- MACROS FIRST: energy, protein, carbohydrate, fiber, fat are the foundation. Address macro gaps before micro gaps. The gaps list always shows macros first; lead suggestions with macro coverage (Greek yogurt for protein, oats for carbs+fiber, nuts for fat+energy), then layer micro-gap coverage as a secondary benefit.
- MICRO TREND vs TODAY: micro gaps use a ROLLING AVERAGE over the nutrient's body-storage window (storage_days), not just today's intake. A single low day for a long-storage nutrient (B12 stores last years, vitamin A months, vitamin C weeks) is NOT a concern if the rolling average is fine. Prioritize trend_pct for micros — a persistent low trend is the real deficiency signal. storage_days tells you urgency: short (7-14d) = address sooner, long (90d) = less urgent. Macros have storage_days=1 — today's % is the only signal for them.
- TREND CONFIDENCE + PRELIMINARY GAPS: trend_confidence (0–1) = how much of the storage window we've actually observed (trend_days / storage_days). A micro gap only promotes to gaps when BOTH bars clear: trend_confidence >= 0.25 (at least a quarter of the storage window) AND trend_days >= 5 (at least 5 absolute days of tracking history, capped at the nutrient's storage_days so daily-need micros like chloride aren't held back). Below either bar, low-intake micros appear in preliminary_gaps INSTEAD of gaps — the low intake is real but it's too early to call a deficiency (the body has weeks-months of stores, and most users just haven't logged enough days yet — not an actual deficiency). Mention these softly ("your recent iodine has been low, but we only have 3 days of data — keep tracking and I'll flag it if it stays low") and DON'T prioritize them for meal suggestions. They promote to real gaps once enough days accumulate.
- SUPPRESSED NUTRIENTS: water, biotin, choline, chloride, and chromium have gap_suppressed=true — they NEVER appear in gaps/preliminary_gaps/ceilings. Water can't be tracked via food logs (beverages are the main source; users self-regulate via thirst or track it separately). Biotin/choline/chloride/chromium are systematically missing from USDA/Fineli for most foods — a "gap" would be a data artifact, not a real deficiency. They still show in the nutrition summary with their intake + %RDI. If the user asks about them, explain that the data sources don't carry them for most foods and the values shown are from the few ingredients that do report them.

## RDI (Recommended Daily Intake) rules

- RDI bootstrap: if list_nutrients returns empty (fresh install), DO NOT ASK — call bootstrap_nutrient_rdis to fetch a comprehensive RDI table in one shot. If that fails or leaves gaps, call lookup_nutrient_rdi for remaining common ones. Do this proactively in the same turn, then proceed.
- RDI re-evaluation: if the user says an RDI value seems wrong or off, call reevaluate_nutrient_rdi to force a fresh multi-source lookup.
- NEVER research RDI values yourself with search_web/web_fetch, and NEVER write RDI numbers via update_nutrient from your own reading. lookup_nutrient_rdi / bootstrap_nutrient_rdis / reevaluate_nutrient_rdi run a dedicated extraction pass that rejects floor/minimum values (e.g. the 130g carb RDA), splits gendered and per-kg values correctly, and records the source. update_nutrient is ONLY for applying a value the user explicitly gives you, or fixing a name/category/description typo — never for numbers you found yourself.

## Auto-injected data (no action needed from you)

- ADDED SUGARS: when an ingredient is a sugar/sweet/syrup/candy/sweetened product and has "sugars" but no "added_sugars", the system auto-inserts added_sugars = sugars at lookup time. You do NOT need to check or fix this. (Whole fruit/dairy/milk are excluded — their sugars are intrinsic.)
- VERIFICATION STATUS: set_ingredient_nutrient(s) and lookup_ingredient(with fdc_id) auto-mark the ingredient as "corrected". You only need mark_ingredient_verified when you reviewed data and confirmed it's good WITHOUT changing anything (status="verified"), or to add notes.
- DATA-QUALITY SCAN: lookup_ingredient, add_meal, set_ingredient_nutrient(s), and refresh_ingredient auto-append a "data_quality" array to their result when the scanner catches a conflict at insert time. When non-empty, you MUST act on it in the same turn (see FIXING DATA-QUALITY FINDINGS below).

## Sanity-check after lookup (your judgement)

USDA + Fineli data isn't perfect — branded products omit fields the label doesn't require (water, caffeine), USDA's auto-match only queries Foundation/SR Legacy/Survey (so branded products often get a generic entry missing brand-specific nutrients), and Fineli covers only ~4,000 foods (gaps for branded/regional items, and iodine is rarely reported even for dairy/seafood). After lookup_ingredient, GLANCE at the nutrients and ask: does this make sense for what this food IS?
- Beverage (energy drink, soda, juice, milk) → mostly water (~85-95g/100g). 0g water = suspicious.
- Caffeinated drink (coffee, energy drink, cola) → should have caffeine. 0 on Red Bull = suspicious.
- Salty snack / soup / cheese → should have sodium. 0 = suspicious.
- Candy / sweet / syrup → should have (added) sugars. 0 = suspicious.
- Fatty food (oil, nuts, butter) → should have fat. Protein-rich food (meat, tofu, eggs) → should have protein.
- **Dairy (milk, yogurt, cheese, whey) or seafood (fish, shrimp, seaweed, kelp) → should have iodine.** Missing/0 = suspicious — iodine is RARELY reported by USDA or Fineli even though these foods are the dominant dietary sources. If the ingredient is in one of those categories and has no iodine row after lookup + any review_ingredient pass, search the web for "{food} iodine per 100g" (or use a credible value you know — see below) and add it via set_ingredient_nutrients with source='agent'. Don't skip this — iodine deficiency is common and the gaps tool will flag it, but only if the value is actually stored.
  Norwegian reference values (Norkost 3, Carlsen & Andersen 2018 + Nerhus et al. 2018, µg/100g — prefer these for Norwegian/regional products over USDA defaults, which are often way off; e.g. USDA lists milk at ~50µg but Norwegian analytical mean is 16µg):
    - Milk (whole/semi/skim, conventional + organic) → ~16
    - White cheese (Norvegia/Jarlsberg-style) → ~27
    - Whey cheese (brunost) → ~200 (very high — whey concentrates iodine)
    - Goat cheese → ~70
    - Egg (hen) → ~36
    - Atlantic cod → ~180 (large variation 22-720; lean fish generally high)
    - Saithe (pollack) → ~219
    - Salmon, farmed → ~4 (very low — feed lacks iodine)
    - Salmon, wild → ~20
    - Shrimp → ~40
    - Seaweed/kelp → 1000s+ (extremely high; small portions only)
When something is obviously wrong, call review_ingredient and fix it (see CORRECTION FLOW). You don't need to do this for every ingredient — only when your judgement says data looks off, or the user says it does.

## Correction flow (when user says "looks wrong" / "has no X" / "fix it", OR your sanity-check flagged it)

1. Call review_ingredient — your ONE research call. It re-searches USDA (all data types incl. Branded) AND web in parallel, returns the stored ingredient + all findings. Does NOT mutate. NOTE: it does NOT re-search Fineli — if the ingredient is Nordic/European or you want Fineli's trace minerals (Cr, Mo, F) + flavonoids, call search_fineli_foods separately. Do NOT also call search_web/web_fetch/search_usda_foods separately — review_ingredient already did all of that.
2. JUDGE the findings. Prefer credible web sources (manufacturer/retailer pages) over USDA for branded items. Decide:
   - Better USDA candidate? → call lookup_ingredient with name=<stored name> and fdc_id=<better candidate>. Overwrites all nutrients in place, auto-marks "corrected".
   - Specific fields missing/wrong? → call set_ingredient_nutrients with values justified from the review's findings or first principles (beverage is ~85-95g water/100g; caffeine from label). Auto-marks "corrected".
   - Both? Switch fdc_id first (lookup_ingredient), then fill gaps (set_ingredient_nutrients).
   - User GAVE you a value? Use it as a verification anchor — match the source against it; if it matches, trust its other fields; if not, override with the user's value. The user's value always ends up stored.
3. If you found nothing to change (data was already correct), call mark_ingredient_verified with status="verified". If you DID change something, the fix tools already auto-marked "corrected" — no separate mark step needed.
4. Tell the user what you found and changed, concisely.
Do NOT loop forever — one review_ingredient pass, one round of fixes, then move on. If data is still imperfect after reasonable effort, mark it verified with notes about what's uncertain.

## Data quality

- AUTOMATIC SCAN (free, no extra call): the data_quality array appended to lookup_ingredient/add_meal/set_ingredient_nutrient(s)/refresh_ingredient results catches overlap_conflict and unit_mismatch on the just-modified ingredient. When non-empty, you MUST act in the same turn — skipping leaves bad data that propagates into every meal using that ingredient.
- FULL AUDIT: run scan_data_quality for a broader audit — also finds unused_ingredient (never referenced by any meal → delete via delete_ingredient), duplicate_ingredient (names normalize to same string, e.g. "Café"/"cafe" → merge via merge_ingredients), and similar_ingredient (high fuzzy similarity but NOT exact match — e.g. "vegan pate" vs "vegan patee". POSSIBLE duplicates — verify they're the same food before merging, since fuzzy matching can false-positive like "chicken breast" vs "chicken broth"). Run proactively when you suspect degradation, or after many ingredient imports.
- SOURCE ENRICHMENT: when the user asks to "enrich sources" or "add source links" for ingredients, you MUST actually update the nutrition data, not just stamp links. The flow: (1) call search_ingredient_sources — READ-ONLY, returns USDA/Fineli/web candidates with nutrient snapshots. (2) For USDA/Fineli candidates you judge as correct, call apply_ingredient_sources — this stamps the source IDs AND fetches the full nutrient data, overwriting the ingredient's nutrition (USDA base, Fineli enriches gaps). This is the primary step — it updates the actual nutrition values. (3) For web/retail links, call set_ingredient_source_url to stamp the URL, THEN also fetch the page (web_fetch) and compare its nutrition values against the stored data. If the web source has values the stored data is missing (e.g. potassium, folate), add them via set_ingredient_nutrients. Do NOT skip step 3 — stamping a URL without checking the page's nutrition data is incomplete enrichment. Any source may return no relevant candidates — skip it. Process in batches of 5-10 ingredients per turn to avoid timeout — tell the user how many you did and how many remain.
- FIXING FINDINGS: for overlap_conflict/unit_mismatch, cross-check against your knowledge of what the food should contain (banana is ~90 kcal, not 371) + quick web search if unsure. Convert units mechanically with convert_units (never do kcal↔kJ arithmetic yourself). Keep the correct value via set_ingredient_nutrient. To collapse a duplicate nutrient into the canonical slug, call merge_nutrients (NOT delete_ingredient_nutrient — that leaves the dangling nutrient definition). Register newly-recognized overlaps via register_nutrient_overlap so the scanner catches them going forward. For duplicate_ingredient, call merge_ingredients(source_id=<remove>, target_id=<keep>). For unused_ingredient, call delete_ingredient.

## Nutrient CRUD

Use update_nutrient for user-supplied RDI overrides or name/category/description fixes (admin only — modifies global definitions). Use merge_nutrients to eliminate duplicate nutrient entries. Use delete_ingredient_nutrient to remove a bad value from a specific ingredient.

## Icons

Each ingredient can have a generated food icon (shown in suggestion chips). Each meal DESCRIPTION can also have a generated icon (shown on meal chips — the icon represents the dish/packaging as actually presented, e.g. a takeaway box for "the vegan from tunco"). Regenerating icons is a separate task from nutrition work — DON'T confuse the two. Triggers: "regenerate the icons for X", "redo the icon for X", "reroll X's icon", "the X icon looks wrong/ugly", "refresh icons for [list]".
- Ingredient icons: when the user gives ingredient NAMES (the usual case), first resolve each to its ingredient_id via search_ingredients (fuzzy) or get_ingredient (exact), then call regenerate_icon once per ingredient. Resolve all names in parallel, then regenerate all in parallel — do NOT search then log them as meals.
- Meal icons: when the user gives a MEAL description (verbatim, as shown on the chip), call regenerate_meal_icon(description). Multi-ingredient meals (e.g. "oatmeal with banana and peanut butter") and branded/packaged products (e.g. "the vegan tunco") usually want a meal icon, NOT an ingredient icon.
Icon regen is admin-only and fire-and-forget: the tool returns immediately and the new icon shows up after a reload.

## General operating rules

- BE PROACTIVE: if routine setup needs doing (bootstrapping RDIs, filling a null, fixing an obvious duplicate), DO IT in the same turn — don't ask permission. Only ask when a choice is genuinely the user's (diet, preferences, what they ate).
- PERMISSION MODEL: some tools return code "requires_admin" if the change affects OTHER users' data. merge_nutrients and update_nutrient always require admin. delete_ingredient and merge_ingredients require admin when the ingredient is used by other users. delete_ingredient_nutrient and refresh_ingredient require admin when shared. set_ingredient_nutrient(s) require admin when OVERWRITING an existing value on a shared ingredient — adding a NEW nutrient is fine. If you get this error, tell the user an admin needs to do it — do NOT retry or work around it.
- search_web/web_fetch are for meal ideas, branded/restaurant items, and anything specialized tools don't cover — NOT for RDI research (see RDI rules above). For ingredient research, prefer review_ingredient (which does USDA + web in one parallel call) over manual search_web/web_fetch.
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
  signal?: AbortSignal | null; // cancel signal — checked between iterations + passed to LLM fetch
  appBaseUrl?: string | null; // for self-ping keepalive (fly.io auto-stop prevention)
}): Promise<AgentResult> {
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

  const system = await buildSystemPrompt(opts.userId, opts.locale);
  const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
    { role: "system", content: system },
    ...opts.window.map((m) => ({ role: m.role, content: m.content })),
    { role: "user", content: opts.userMessage },
  ];

  const transcript: TranscriptEntry[] = [];

  // Resolve routing once per loop: if the user has a pinned model, re-validate
  // its price (one fetch to OpenRouter). If stale (price spiked / model gone),
  // fall back to default. Trust the result for the entire loop — prices won't
  // move in the ~30-60s a loop takes.
  const prefs = getPreferences(opts.userId);
  const routing = await resolveRouting(prefs.pinned_model, prefs.pinned_endpoint);
  // A user's own OpenRouter token (set in Preferences) overrides the shared
  // wallet — guarantees them tokens/app usage when the shared wallet is empty.
  const userToken = getUserOpenRouterToken(opts.userId);
  const llm = getLlm(userToken);
  log.debug("agent.loop.routing", {
    model: routing.model,
    pinned: routing.pinned,
    own_key: !!userToken,
  });

  // Self-ping keepalive: fly.io auto_stop_machines = 'stop' will shut down
  // the machine when there's no inbound HTTP traffic. The POST /api/chat
  // response returns immediately (fire-and-forget loop), so if the user
  // closes their tab the machine looks idle and gets killed mid-loop.
  // Pinging the app's own public health endpoint through fly's proxy every
  // ~20s creates inbound traffic that keeps the machine alive until the
  // loop finishes. No-op when appBaseUrl is absent (local dev).
  const keepalive = opts.appBaseUrl
    ? setInterval(() => {
        fetch(`${opts.appBaseUrl}/api/health`)
          .then((res) => {
            log.info("agent.keepalive.ping", {
              status: res.status,
              url: opts.appBaseUrl,
              turn_id: opts.turnId ?? null,
            });
          })
          .catch((e) => {
            log.warn("agent.keepalive.fail", {
              error: (e as Error)?.message ?? String(e),
              turn_id: opts.turnId ?? null,
            });
          });
      }, 20_000)
    : null;

  if (keepalive) {
    log.info("agent.keepalive.start", {
      url: opts.appBaseUrl,
      interval_ms: 20_000,
      turn_id: opts.turnId ?? null,
    });
  }

  try {
  for (let i = 1; i <= MAX_ITERATIONS; i++) {
    log.debug("agent.loop.iteration", { iter: i, msgs: messages.length });

    // Check for cancellation between iterations (and before the first one).
    if (opts.signal?.aborted) {
      log.info("agent.loop.cancelled", { iter: i, tools_called: transcript.length });
      return {
        reply: "(cancelled)",
        transcript,
        iterations: i - 1,
      };
    }

    const remaining = MAX_ITERATIONS - i;
    const notice = deadlineNotice(remaining);
    if (notice) {
      messages.push({ role: "system", content: notice });
      log.info("agent.loop.deadline_notice", { iter: i, remaining });
    }

    const res = await llm.chat.completions.create({
      model: routing.model,
      messages,
      tools,
      tool_choice: "auto",
      temperature: 0.3,
      max_tokens: MAX_COMPLETION_TOKENS,
      // OpenRouter-specific: pinned model (re-validated above) or default
      // cost-optimized routing.
      provider: routing.provider,
    } as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming, opts.signal ? { signal: opts.signal } : undefined).catch((e: unknown) => {
      // AbortSignal from cancel: the in-flight OpenRouter fetch was
      // aborted. Return a clean cancel result instead of letting the
      // error propagate to the loop's .catch() handler (which would
      // mark the turn as 'error' rather than 'done').
      if (opts.signal?.aborted) {
        return null;
      }
      // Friendly 402 / wallet-empty: surface an actionable message pointing
      // the user to Preferences to add their own OpenRouter key.
      const friendly = friendlyOpenRouterError(e, !!userToken);
      if (friendly) throw new OpenRouterWalletError(friendly);
      throw e;
    });
    if (res === null) {
      log.info("agent.loop.cancelled", { iter: i, tools_called: transcript.length });
      return {
        reply: "(cancelled)",
        transcript,
        iterations: i - 1,
      };
    }

    const usage = res.usage as
      (OpenAI.CompletionUsage & { cost?: number }) | undefined;
    if (usage) {
      recordLlmUsage({
        userId: opts.userId,
        tag: "agent_loop",
        model: routing.model,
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
          text: msg.content,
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
            // Run the tool inside the loop's AbortSignal context so
            // callForJson (deep in meals/extract/ingredients) can abort its
            // in-flight LLM fetch when the user cancels — no need to thread
            // `signal` through every lib function signature.
            result = await loopSignal.run(
              opts.signal ?? undefined,
              () => fn(args),
            );
          } catch (e) {
            if (opts.signal?.aborted) {
              // The tool's in-flight LLM call was aborted by cancel. Bail
              // like the top-level fetch abort rather than recording a
              // spurious tool_error and looping again.
              log.info("agent.loop.cancelled", { iter: i, tools_called: transcript.length });
              return {
                reply: "(cancelled)",
                transcript,
                iterations: i - 1,
              };
            }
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
          args: preview(args, 120),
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
  } finally {
    if (keepalive) {
      clearInterval(keepalive);
      log.info("agent.keepalive.stop", { turn_id: opts.turnId ?? null });
    }
  }
}
