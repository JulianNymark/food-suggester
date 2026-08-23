import type OpenAI from "openai";
import { getDb, seedNutrients } from "@/lib/db";
import {
  addMeal,
  addMealFromItems,
  breakdownMealWithCandidates,
  listMeals,
  updateMeal,
  deleteMeal,
  nutritionSummary,
  nutritionGaps,
  MealError,
  type Meal,
  type MealItemInput,
} from "@/lib/meals";
import {
  lookupIngredient,
  searchIngredients,
  getIngredientById,
  getIngredientByName,
  refreshIngredientNutrition,
  storeIngredientByFdcId,
  setIngredientNutrient,
  enrichWithFineli,
  searchIngredientSources,
  applyIngredientSources,
  setIngredientSourceUrl,
  setIngredientNutrientsBatch,
  markIngredientVerified,
  reviewIngredient,
  mergeIngredients,
  deleteIngredient,
  guardSharedMutation,
  LookupError,
} from "@/lib/ingredients";
import { searchFoodCandidates } from "@/lib/usda";
import { searchFineliFoodCandidates } from "@/lib/fineli";
import { webSearch, webFetch } from "@/lib/websearch";
import {
  lookupNutrientRdi,
  bootstrapRdis,
  convertEnergy,
  convertMass,
  listNutrientOverlaps,
  registerNutrientOverlap,
  scanDataQuality,
  scanIngredient,
} from "@/lib/nutrients";
import { getPreferences, type Gender } from "@/lib/preferences";
import { todayInTimezone, isValidTimezone } from "@/lib/time";
import { regenerateIcon, regenerateMealIcon } from "@/lib/icons";

// The agent never sees SQL. Each tool maps to a lib call (the same code the
// /api/* routes use — "what you see == what the agent sees"). Errors come back
// in the §1.7 shape so the agent can self-correct.

export type ToolCtx = { userId: number; isAdmin: boolean; locale?: { country?: string; region?: string; city?: string } | null };

export type ToolDef = {
  schema: OpenAI.Chat.ChatCompletionFunctionTool;
  execute: (args: Record<string, unknown>, ctx: ToolCtx) => Promise<unknown>;
};

function errShape(code: string, message: string, retryHint?: string) {
  return { error: { code, message, retry_hint: retryHint } };
}

function asTool(
  name: string,
  description: string,
  parameters: Record<string, unknown>,
  execute: ToolDef["execute"],
): ToolDef {
  return {
    schema: {
      type: "function",
      function: { name, description, parameters, strict: false },
    },
    execute,
  };
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function num(v: unknown): number | undefined {
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function date(v: unknown): string | undefined {
  const s = str(v);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : undefined;
}

function iso(v: unknown): string | undefined {
  const s = str(v);
  if (!s) return undefined;
  const d = new Date(s);
  return isNaN(d.getTime()) ? undefined : d.toISOString();
}

// ---- tool implementations ----

const get_user_preferences = asTool(
  "get_user_preferences",
  "Get the current user's diet, allergies, quick_easy flag, disliked ingredients, notes, gender, body weight, age, height, lifestyle activity level, exercise hours per week, exercise intensity (all used to estimate their daily calorie need / TDEE, which drives the energy RDI and the carb/fat/protein targets), and timezone (used to determine 'today').",
  { type: "object", properties: {}, additionalProperties: false },
  async (_args, ctx) => ({ preferences: getPreferences(ctx.userId) }),
);

const get_user_location = asTool(
  "get_user_location",
  "Get the user's approximate location (country, region, city) from IP geolocation. Use this when you need to resolve branded products, restaurant items, or localized information — e.g. 'the vegan egg noodles from Tunco' is easier to search for if you know the user's country. The location is approximate; if it returns null, ask the user where they are.",
  { type: "object", properties: {}, additionalProperties: false },
  async (_args, ctx) => ({ location: ctx.locale ?? null }),
);

const get_nutrition_summary = asTool(
  "get_nutrition_summary",
  "Get the user's nutrition totals for a day (default today, in the user's own timezone), each nutrient with amount, RDI (scaled to the user's body weight for g/kg nutrients like protein), and % RDI.",
  {
    type: "object",
    properties: { date: { type: "string", description: "YYYY-MM-DD, default today in the user's timezone" } },
    additionalProperties: false,
  },
  async (args, ctx) => {
    const prefs = getPreferences(ctx.userId);
      return {
        summary: nutritionSummary(
          ctx.userId,
          date(args.date) ?? todayInTimezone(prefs.timezone),
          prefs,
        ),
      };
  },
);

const get_nutrition_gaps = asTool(
  "get_nutrition_gaps",
  "Get the user's nutrient gaps for today (default today, in the user's own timezone). Returns gaps (macros first, then under-threshold micros by trend_pct), preliminary_gaps, ceilings, and has_rdi. Call this before suggesting meals.",
  {
    type: "object",
    properties: { date: { type: "string", description: "YYYY-MM-DD, default today in the user's timezone" } },
    additionalProperties: false,
  },
  async (args, ctx) => {
    const prefs = getPreferences(ctx.userId);
    return nutritionGaps(ctx.userId, date(args.date) ?? todayInTimezone(prefs.timezone), prefs, 80);
  },
);

const list_meals = asTool(
  "list_meals",
  "List the user's meals (most recent first), with their ingredient items. Optional date range filters (ISO-8601).",
  {
    type: "object",
    properties: {
      date_from: { type: "string", description: "ISO-8601, inclusive" },
      date_to: { type: "string", description: "ISO-8601, exclusive upper bound" },
    },
    additionalProperties: false,
  },
  async (args, ctx) => {
    const meals = listMeals(ctx.userId, {
      date_from: iso(args.date_from),
      date_to: iso(args.date_to),
    });
    return { meals };
  },
);

const breakdown_meal = asTool(
  "breakdown_meal",
  "Break down a meal description into ingredients AND search both USDA + Fineli for each, returning candidates. Step 1 of the meal-logging flow: call this FIRST to see what ingredients the meal contains and what USDA/Fineli candidates exist for each. Then pick the best candidate for each ingredient (based on name + nutrient snapshot) and call add_meal with your picks. Does NOT store anything.",
  {
    type: "object",
    properties: {
      description: { type: "string", description: "Plain-language description of the meal, e.g. 'a bowl of chana masala and two chapatis'." },
    },
    required: ["description"],
    additionalProperties: false,
  },
  async (args, ctx) => {
    const description = str(args.description);
    if (!description) return errShape("bad_request", "description required");
    try {
      const candidates = await breakdownMealWithCandidates(description, ctx.userId);
      return { ingredients: candidates };
    } catch (e) {
      if (e instanceof MealError)
        return errShape(e.code, e.message, e.retryHint);
      throw e;
    }
  },
);

const add_meal = asTool(
  "add_meal",
  "Store a meal with its ingredients. Step 2 of the meal-logging flow: call breakdown_meal first to get candidates, pick the best USDA/Fineli match for each ingredient, then call this with your picks. Pass fdc_id and/or fineli_food_id for each ingredient you chose from the candidates. If an ingredient already has a db_match, you can omit fdc_id/fineli_food_id to reuse it. Always use this to record what the user ate — do not insert rows yourself.",
  {
    type: "object",
    properties: {
      description: { type: "string", description: "The meal description (same as passed to breakdown_meal)." },
      items: {
        type: "array",
        description: "The resolved ingredients for this meal, from breakdown_meal's output.",
        items: {
          type: "object",
          properties: {
            ingredient_name: { type: "string", description: "The ingredient name (from breakdown_meal)." },
            grams: { type: "number", description: "Weight in grams (from breakdown_meal)." },
            portion_text: { type: "string", description: "User's portion phrasing (from breakdown_meal)." },
            fdc_id: { type: "integer", description: "USDA fdcId you picked from the usda_candidates. Omit if the ingredient has a db_match you want to reuse, or if no USDA candidate was a good fit." },
            fineli_food_id: { type: "integer", description: "Fineli food id you picked from the fineli_candidates. Omit if no Fineli candidate was a good fit." },
          },
          required: ["ingredient_name", "grams"],
          additionalProperties: false,
        },
      },
      eaten_at: { type: "string", description: "ISO-8601 when eaten. Omit for now." },
      notes: { type: "string", description: "Optional free-text notes." },
    },
    required: ["description", "items"],
    additionalProperties: false,
  },
  async (args, ctx) => {
    const description = str(args.description);
    if (!description) return errShape("bad_request", "description required");
    const rawItems = Array.isArray(args.items) ? args.items : [];
    if (rawItems.length === 0) return errShape("bad_request", "items required (call breakdown_meal first)");
    try {
      const items: MealItemInput[] = rawItems.map((it: any) => ({
        ingredient_name: str(it.ingredient_name),
        grams: num(it.grams) ?? 0,
        portion_text: str(it.portion_text) || undefined,
        fdc_id: num(it.fdc_id) ?? undefined,
        fineli_food_id: num(it.fineli_food_id) ?? undefined,
      })).filter((it: MealItemInput) => it.ingredient_name && it.grams > 0);
      if (items.length === 0) return errShape("bad_request", "no valid items (need ingredient_name + grams)");
      const meal: Meal = await addMealFromItems(ctx.userId, description, items, {
        eaten_at: iso(args.eaten_at),
        notes: str(args.notes) || undefined,
      });
      const dataQuality = meal.items
        .flatMap((item) => scanIngredient(item.ingredient_id))
        .filter(
          (f, i, arr) =>
            arr.findIndex(
              (o) => o.kind === f.kind && o.ingredient_id === f.ingredient_id,
            ) === i,
        );
      return dataQuality.length > 0
        ? { meal, data_quality: dataQuality }
        : { meal };
    } catch (e) {
      if (e instanceof MealError)
        return errShape(e.code, e.message, e.retryHint);
      throw e;
    }
  },
);

const update_meal = asTool(
  "update_meal",
  "Edit a meal's description, eaten_at, or notes. Does NOT re-break ingredients (delete + re-add if you need different ingredients).",
  {
    type: "object",
    properties: {
      meal_id: { type: "integer" },
      description: { type: "string" },
      eaten_at: { type: "string", description: "ISO-8601" },
      notes: { type: "string", description: "Set to empty string to clear notes." },
    },
    required: ["meal_id"],
    additionalProperties: false,
  },
  async (args, ctx) => {
    const mealId = num(args.meal_id);
    if (!mealId) return errShape("bad_request", "meal_id required");
    const patch: {
      description?: string;
      eaten_at?: string;
      notes?: string | null;
    } = {};
    if (args.description !== undefined) patch.description = str(args.description);
    if (args.eaten_at !== undefined) {
      const v = iso(args.eaten_at);
      if (v) patch.eaten_at = v;
    }
    if (args.notes !== undefined) patch.notes = str(args.notes);
    try {
      const meal = updateMeal(ctx.userId, mealId, patch);
      return { meal };
    } catch (e) {
      if (e instanceof MealError)
        return errShape(e.code, e.message, e.retryHint);
      throw e;
    }
  },
);

const delete_meal = asTool(
  "delete_meal",
  "Delete a meal entirely (and its items). Use when the user says 'remove that' / 'undo' referring to a meal.",
  {
    type: "object",
    properties: { meal_id: { type: "integer" } },
    required: ["meal_id"],
    additionalProperties: false,
  },
  async (args, ctx) => {
    const mealId = num(args.meal_id);
    if (!mealId) return errShape("bad_request", "meal_id required");
    try {
      deleteMeal(ctx.userId, mealId);
      return { ok: true };
    } catch (e) {
      if (e instanceof MealError)
        return errShape(e.code, e.message, e.retryHint);
      throw e;
    }
  },
);

const lookup_ingredient = asTool(
  "lookup_ingredient",
  "Fetch + store an ingredient by name. Tries the DB first (exact name match, then fuzzy normalized match preferring ingredients the user has eaten before), then USDA + Fineli in parallel, then web search. If you can't find the exact product from a credible source, the top USDA hit or a generic equivalent is used — STATE the assumed item in your reply so the user can correct it. Pass fdc_id to store a SPECIFIC USDA food you chose via search_usda_foods. Pass fineli_food_id to store using a SPECIFIC Fineli food you chose via search_fineli_foods (useful for Nordic/European foods or when USDA's match is wrong). You can pass BOTH to cross-reference: USDA provides the base, Fineli enriches with trace minerals (Cr, Mo, F) and flavonoids USDA lacks. Pass verification_notes when switching fdc_id/fineli_food_id to record why (the ingredient is auto-marked 'corrected'). `name` should match what the meal breakdown will produce (e.g. 'gummy bears') — the lookup tries exact then fuzzy, so make the name exact to be safe.",
  {
    type: "object",
    properties: {
      name: { type: "string", description: "The ingredient name to store/look-up under — the name the meal breakdown will produce (e.g. 'gummy bears'), not the search query." },
      fdc_id: { type: "integer", description: "Optional USDA fdcId to store a specific food (from search_usda_foods). Omit to auto-pick the top USDA search hit." },
      fineli_food_id: { type: "integer", description: "Optional Fineli food id to use a specific Fineli match (from search_fineli_foods). When passed, Fineli nutrients are used to enrich the ingredient (filling Cr, Mo, F, sterols, flavonoids that USDA lacks)." },
      verification_notes: { type: "string", description: "Optional: why you chose this fdc_id/fineli_food_id / what you corrected. Stored as verification notes." },
    },
    required: ["name"],
    additionalProperties: false,
  },
  async (args, ctx) => {
    const name = str(args.name);
    if (!name) return errShape("bad_request", "name required");
    try {
      const fdcId = num(args.fdc_id);
      const fineliFoodId = num(args.fineli_food_id);
      const vNotes = str(args.verification_notes) || undefined;
      let ingredient;
      if (fdcId) {
        ingredient = await storeIngredientByFdcId(name, fdcId, ctx.userId, vNotes);
      } else {
        ingredient = await lookupIngredient(name, ctx.userId);
      }
      if (fineliFoodId) {
        await enrichWithFineli(ingredient.id, name, ctx.userId, fineliFoodId);
        ingredient = getIngredientById(ingredient.id)!;
      }
      const dataQuality = scanIngredient(ingredient.id);
      return dataQuality.length > 0
        ? { ingredient, data_quality: dataQuality }
        : { ingredient };
    } catch (e) {
      if (e instanceof LookupError)
        return errShape(
          e.code,
          e.message,
          e.retryHint ?? "search_web",
        );
      throw e;
    }
  },
);

const search_usda_foods = asTool(
  "search_usda_foods",
  "Search USDA FoodData Central for ingredient candidates BEFORE storing one. Returns up to 8 matches, each with fdcId, description, dataType (Foundation/SR Legacy/Survey/Branded), relevance score, and a snapshot of key nutrients per 100g (energy, protein, fat, carbohydrate, fiber, sugars, added_sugars) — so you can sanity-check the match. Use this when the ingredient name is ambiguous or could match the wrong thing (e.g. 'gummy bears' → the animal 'Bear' vs 'Candy, gummy'; branded products; multi-word names where one word is rare). Then call lookup_ingredient with the chosen fdc_id to store it. For plain whole foods (banana, oats, chicken breast) the auto-match is usually fine — skip this and call lookup_ingredient directly.",
  {
    type: "object",
    properties: {
      query: {
        type: "string",
        description:
          "Search query for USDA FoodData Central. USDA does token-based full-text matching, so a rare word in the name can dominate (e.g. 'gummy bears' over-matches the animal 'Bear'). Pick a query that biases toward the food: add a category word ('gummy bears candy', 'twix chocolate candy') or drop the rare ambiguous word ('gummy candy' instead of 'gummy bears'). For packaged/branded products, also pass data_type=['Branded'].",
      },
      data_type: {
        type: "array",
        items: { type: "string", enum: ["Foundation", "SR Legacy", "Survey (FNDDS)", "Branded"] },
        description:
          "Optional USDA data types to search. Omit to search all types (best for disambiguation — you see Foundation/SR Legacy whole foods AND Branded products side by side). Pass ['Branded'] for packaged/branded products (candy, snacks, cereals, restaurant items) — Branded foods are listed by their package name, e.g. 'GUMMY BEARS'.",
      },
      page_size: { type: "integer", description: "Max results, default 8, max 12." },
    },
    required: ["query"],
    additionalProperties: false,
  },
  async (args) => {
    const query = str(args.query);
    if (!query) return errShape("bad_request", "query required");
    const pageSize = Math.min(num(args.page_size) ?? 8, 12);
    const dataType = Array.isArray(args.data_type)
      ? (args.data_type as string[]).filter((s) => typeof s === "string")
      : undefined;
    try {
      const candidates = await searchFoodCandidates(query, { pageSize, dataType });
      return { candidates };
    } catch (e) {
      return errShape("search_error", (e as Error).message ?? "USDA search failed");
    }
  },
);

const search_fineli_foods = asTool(
  "search_fineli_foods",
  "Search the Fineli (Finnish food composition) database for ingredient candidates. Fineli covers ~4,000 foods and is especially strong on Nordic/European foods + trace minerals (chromium, molybdenum, fluoride) and flavonoids that USDA doesn't carry. Returns up to 8 local matches, each with id, name (English + Finnish), match score, and a snapshot of key nutrients per 100g (energy, protein, fat, carbohydrate, fiber, sugars) — same format as search_usda_foods so you can compare side by side. Use this alongside search_usda_foods when the ingredient name is ambiguous or could match the wrong thing, or when you want to cross-reference. Then call lookup_ingredient with fineli_food_id to store a specific Fineli food. For plain whole foods the auto-match is usually fine — skip this and call lookup_ingredient directly.",
  {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "Search query for Fineli. Uses fuzzball fuzzy matching (max of ratio/partial_ratio/token_set_ratio, case/accent/plural-insensitive). Any word from the name works in any order, and typos are tolerated. English names are primary; Finnish names are a fallback (best score wins). Common foods (banana, oats, chicken breast) match well; branded products may not exist in Fineli.",
      },
      limit: { type: "integer", description: "Max results, default 8, max 12." },
    },
    required: ["query"],
    additionalProperties: false,
  },
  async (args) => {
    const query = str(args.query);
    if (!query) return errShape("bad_request", "query required");
    const limit = Math.min(num(args.limit) ?? 8, 12);
    try {
      const candidates = searchFineliFoodCandidates(query, limit);
      return { candidates };
    } catch (e) {
      return errShape("search_error", (e as Error).message ?? "Fineli search failed");
    }
  },
);

const search_ingredients = asTool(
  "search_ingredients",
  "Fuzzy-search stored ingredients by name. Returns up to `limit` candidates, each with a `score` (0-1, higher = better match), best-first. Use to find what's already in the DB before looking one up online. Matches typos, single-word queries against multi-word names (e.g. 'cheese' finds 'Tine mager cottage cheese vanilje'), and word-reordered/extra-word names — so query with whatever word you remember from the name, in any order. Results with score < 0.5 are filtered out as noise.",
  {
    type: "object",
    properties: {
      q: { type: "string", description: "Name (or fragment) to search. Any word from the stored name works — order doesn't matter. e.g. 'cheese', 'cottage', 'tine cottage'." },
      limit: { type: "integer", description: "Max results, default 50, max 50." },
    },
    required: ["q"],
    additionalProperties: false,
  },
  async (args) => {
    const q = str(args.q);
    const limit = Math.min(num(args.limit) ?? 50, 50);
    const ingredients = searchIngredients(q, limit);
    return { ingredients };
  },
);

const get_ingredient = asTool(
  "get_ingredient",
  "Get one ingredient with its nutrients, by id or by exact name.",
  {
    type: "object",
    properties: {
      id: { type: "integer" },
      name: { type: "string", description: "Exact stored name." },
    },
    additionalProperties: false,
  },
  async (args) => {
    const id = num(args.id);
    if (id) {
      const ingredient = getIngredientById(id);
      return ingredient ? { ingredient } : errShape("not_found", "ingredient not found", "lookup_ingredient");
    }
    const name = str(args.name);
    if (name) {
      const ingredient = getIngredientByName(name);
      return ingredient ? { ingredient } : errShape("not_found", `no stored ingredient named "${name}"`, "lookup_ingredient");
    }
    return errShape("bad_request", "provide id or name");
  },
);

const set_ingredient_nutrient = asTool(
  "set_ingredient_nutrient",
  "Set or override a SINGLE nutrient value for an ingredient, from YOUR judgment — not from USDA. Use when USDA lacks a field you can derive (e.g. water on a beverage, caffeine on an energy drink). The value is tagged source='agent' so its non-USDA origin is auditable. Auto-marks the ingredient as 'corrected' — pass verification_notes to record what you changed. Note: added_sugars on sugars/sweets/syrups is now auto-injected at lookup time — you don't need to do it manually. OVERWRITING an existing value on an ingredient used by other users requires admin — adding a new nutrient to a shared ingredient is fine (it's an improvement).",
  {
    type: "object",
    properties: {
      ingredient_id: { type: "integer", description: "The ingredient to set the value on." },
      nutrient_slug: { type: "string", description: "Nutrient slug, e.g. 'water', 'caffeine'." },
      amount_per_100g: { type: "number", description: "Amount per 100g of the ingredient." },
      unit: { type: "string", description: "Unit, e.g. 'g', 'mg'. Must match the nutrient's unit." },
      verification_notes: { type: "string", description: "Optional: what you changed and why. Stored as verification notes." },
    },
    required: ["ingredient_id", "nutrient_slug", "amount_per_100g", "unit"],
    additionalProperties: false,
  },
  async (args, ctx) => {
    const id = num(args.ingredient_id);
    const slug = str(args.nutrient_slug);
    const amount = num(args.amount_per_100g);
    const unit = str(args.unit);
    if (!id || !slug || amount == null || !unit)
      return errShape("bad_request", "ingredient_id, nutrient_slug, amount_per_100g, unit all required");
    try {
      // Guard: overwriting an EXISTING value on a shared ingredient requires
      // admin. Adding a new nutrient (no existing row) is fine for anyone —
      // it's an improvement, not destruction.
      const existing = getDb()
        .prepare(`SELECT 1 FROM ingredient_nutrients WHERE ingredient_id = ? AND nutrient_slug = ?`)
        .get(id, slug);
      if (existing) guardSharedMutation(id, ctx.userId, ctx.isAdmin);
      const vNotes = str(args.verification_notes) || undefined;
      const result = setIngredientNutrient(id, slug, amount, unit, vNotes);
      const dataQuality = scanIngredient(id);
      return dataQuality.length > 0
        ? { ...result, data_quality: dataQuality }
        : result;
    } catch (e) {
      if (e instanceof LookupError) return errShape(e.code, e.message);
      throw e;
    }
  },
);

const refresh_ingredient = asTool(
  "refresh_ingredient",
  "Re-fetch + overwrite an ingredient's nutrition from USDA. Clears old nutrient rows first so stale/duplicate slugs are removed. Use when the user suspects stored data is wrong, stale, or has duplicate nutrient entries. Clears agent corrections too — if the ingredient is used by other users, requires admin.",
  {
    type: "object",
    properties: { ingredient_id: { type: "integer" } },
    required: ["ingredient_id"],
    additionalProperties: false,
  },
  async (args, ctx) => {
    const id = num(args.ingredient_id);
    if (!id) return errShape("bad_request", "ingredient_id required");
    try {
      guardSharedMutation(id, ctx.userId, ctx.isAdmin);
      const ingredient = await refreshIngredientNutrition(id, ctx.userId);
      const dataQuality = scanIngredient(id);
      return dataQuality.length > 0
        ? { ingredient, data_quality: dataQuality }
        : { ingredient };
    } catch (e) {
      if (e instanceof LookupError)
        return errShape(e.code, e.message, e.retryHint);
      throw e;
    }
  },
);

const search_ingredient_sources = asTool(
  "search_ingredient_sources",
  "Search all sources an ingredient doesn't have a link for yet and return candidates with nutrient snapshots for you to judge. For each missing source, returns: USDA candidates (fdc_id + description + data_type + key macro snapshot), Fineli candidates (id + name + score + key macro snapshot), and web candidates (url + title + snippet). Does NOT mutate — you review the candidates, pick the ones that genuinely represent this ingredient, then call apply_ingredient_sources to commit the USDA/Fineli choices (which also fetches + overwrites the full nutrient data from those sources) and set_ingredient_source_url for the web/retail link. Any source may return no candidates — that's fine, skip it. Process in batches of 5-10 ingredients per turn.",
  {
    type: "object",
    properties: {
      ingredient_id: { type: "integer", description: "The ingredient to search for missing source links." },
    },
    required: ["ingredient_id"],
    additionalProperties: false,
  },
  async (args) => {
    const id = num(args.ingredient_id);
    if (!id) return errShape("bad_request", "ingredient_id required");
    try {
      const result = await searchIngredientSources(id);
      return result;
    } catch (e) {
      if (e instanceof LookupError) return errShape(e.code, e.message, e.retryHint);
      throw e;
    }
  },
);

const apply_ingredient_sources = asTool(
  "apply_ingredient_sources",
  "Commit the agent's chosen USDA and/or Fineli source(s) for an ingredient. Stamps the source IDs AND fetches the full nutrient data from each chosen source, overwriting the ingredient's nutrition: USDA is applied first (base nutrients), then Fineli enriches (fills trace minerals/flavonoids USDA lacks, without overwriting USDA values). Use after reviewing search_ingredient_sources candidates and judging which ones genuinely represent this ingredient. Pass at least one of usda_fdc_id or fineli_food_id. Auto-marks the ingredient 'corrected'. The ingredient is re-scanned for data quality issues (returned in data_quality if any).",
  {
    type: "object",
    properties: {
      ingredient_id: { type: "integer", description: "The ingredient to update." },
      usda_fdc_id: { type: "integer", description: "The USDA FoodData Central fdc_id you chose from search_ingredient_sources candidates. Omit if not applying a USDA source." },
      fineli_food_id: { type: "integer", description: "The Fineli food id you chose from search_ingredient_sources candidates. Omit if not applying a Fineli source." },
      verification_notes: { type: "string", description: "Optional: why you chose these sources / what you corrected." },
    },
    required: ["ingredient_id"],
    additionalProperties: false,
  },
  async (args, ctx) => {
    const id = num(args.ingredient_id);
    if (!id) return errShape("bad_request", "ingredient_id required");
    const usdaFdcId = num(args.usda_fdc_id) || undefined;
    const fineliFoodId = num(args.fineli_food_id) || undefined;
    if (!usdaFdcId && !fineliFoodId)
      return errShape("bad_request", "at least one of usda_fdc_id or fineli_food_id required");
    const notes = args.verification_notes != null ? String(args.verification_notes) : undefined;
    try {
      guardSharedMutation(id, ctx.userId, ctx.isAdmin);
      const ingredient = await applyIngredientSources(id, {
        usdaFdcId,
        fineliFoodId,
        verificationNotes: notes,
      });
      const dataQuality = scanIngredient(id);
      return dataQuality.length > 0
        ? { ingredient, data_quality: dataQuality }
        : { ingredient };
    } catch (e) {
      if (e instanceof LookupError) return errShape(e.code, e.message, e.retryHint);
      throw e;
    }
  },
);

const set_ingredient_source_url = asTool(
  "set_ingredient_source_url",
  "Set or clear the web/retail source URL for an ingredient. Use after reviewing search_ingredient_sources candidates and judging that a web result genuinely represents this exact product (e.g. the manufacturer's page, the store's product page). Pass null to clear a wrong link. This only sets the source_url column — it does NOT change nutrition data.",
  {
    type: "object",
    properties: {
      ingredient_id: { type: "integer", description: "The ingredient to update." },
      source_url: { type: ["string", "null"], description: "The web/retail URL, or null to clear." },
    },
    required: ["ingredient_id", "source_url"],
    additionalProperties: false,
  },
  async (args) => {
    const id = num(args.ingredient_id);
    if (!id) return errShape("bad_request", "ingredient_id required");
    const url = args.source_url == null ? null : String(args.source_url).trim();
    if (url === "") return errShape("bad_request", "source_url must be a non-empty string or null");
    try {
      return setIngredientSourceUrl(id, url);
    } catch (e) {
      if (e instanceof LookupError) return errShape(e.code, e.message, e.retryHint);
      throw e;
    }
  },
);

const review_ingredient = asTool(
  "review_ingredient",
  "Sanity-check + re-research an ingredient's stored nutrition. Runs in parallel: (1) re-searches USDA with the stored name across ALL data types (incl. Branded), (2) optionally re-searches USDA with a category-biased variant query, (3) web-searches for the product's nutrition facts, (4) fetches the top promising web page. Returns the stored ingredient, USDA candidates (with nutrient snapshots), and web findings — does NOT mutate. Use when the user says an entry 'looks wrong' / 'has no X' / 'fix it', or your own sanity-check flags it (beverage with no water, candy with no sugars). After reviewing, JUDGE the findings and apply fixes via lookup_ingredient (with a better fdc_id) and/or set_ingredient_nutrients (to fill missing values) — those tools auto-mark the ingredient 'corrected', so no separate mark step is needed. If you found nothing to change, call mark_ingredient_verified with status='verified'.",
  {
    type: "object",
    properties: {
      ingredient_id: { type: "integer", description: "The ingredient to review." },
    },
    required: ["ingredient_id"],
    additionalProperties: false,
  },
  async (args) => {
    const id = num(args.ingredient_id);
    if (!id) return errShape("bad_request", "ingredient_id required");
    try {
      const review = await reviewIngredient(id);
      return { review };
    } catch (e) {
      if (e instanceof LookupError) return errShape(e.code, e.message);
      throw e;
    }
  },
);

const set_ingredient_nutrients = asTool(
  "set_ingredient_nutrients",
  "Batch version of set_ingredient_nutrient — set/override SEVERAL nutrient values for an ingredient in one call, from YOUR judgment (not USDA). Use after review_ingredient to fill multiple missing/wrong fields at once (e.g. add water + caffeine on a beverage). Each value is tagged source='agent'. Auto-marks the ingredient as 'corrected' — pass verification_notes to record what you changed. Same rules as set_ingredient_nutrient: only set values you can justify from the review's web/USDA findings or from first principles (a beverage is mostly water). OVERWRITING existing values on an ingredient used by other users requires admin — adding new nutrients to a shared ingredient is fine.",
  {
    type: "object",
    properties: {
      ingredient_id: { type: "integer", description: "The ingredient to update." },
      nutrients: {
        type: "array",
        description: "Nutrient values to set/override.",
        items: {
          type: "object",
          properties: {
            nutrient_slug: { type: "string", description: "Nutrient slug, e.g. 'water', 'caffeine'." },
            amount_per_100g: { type: "number", description: "Amount per 100g of the ingredient." },
            unit: { type: "string", description: "Unit, e.g. 'g', 'mg'. Must match the nutrient's unit." },
          },
          required: ["nutrient_slug", "amount_per_100g", "unit"],
          additionalProperties: false,
        },
      },
      verification_notes: { type: "string", description: "Optional: what you changed and why. Stored as verification notes." },
    },
    required: ["ingredient_id", "nutrients"],
    additionalProperties: false,
  },
  async (args, ctx) => {
    const id = num(args.ingredient_id);
    if (!id) return errShape("bad_request", "ingredient_id required");
    const list = Array.isArray(args.nutrients) ? args.nutrients : [];
    if (list.length === 0) return errShape("bad_request", "nutrients[] required");
    const cleaned: { nutrient_slug: string; amount_per_100g: number; unit: string }[] = [];
    for (const n of list) {
      const slug = str((n as Record<string, unknown>)?.nutrient_slug);
      const amount = num((n as Record<string, unknown>)?.amount_per_100g);
      const unit = str((n as Record<string, unknown>)?.unit);
      if (slug && amount != null && unit) cleaned.push({ nutrient_slug: slug, amount_per_100g: amount, unit });
    }
    if (cleaned.length === 0) return errShape("bad_request", "no valid nutrient entries");
    try {
      // Guard: if ANY nutrient in the batch is an overwrite (existing value)
      // on a shared ingredient, require admin for the whole call.
      if (cleaned.some((c) => getDb().prepare(`SELECT 1 FROM ingredient_nutrients WHERE ingredient_id = ? AND nutrient_slug = ?`).get(id, c.nutrient_slug))) {
        guardSharedMutation(id, ctx.userId, ctx.isAdmin);
      }
      const vNotes = str(args.verification_notes) || undefined;
      const result = setIngredientNutrientsBatch(id, cleaned, vNotes);
      const dataQuality = scanIngredient(id);
      return dataQuality.length > 0
        ? { ...result, data_quality: dataQuality }
        : result;
    } catch (e) {
      if (e instanceof LookupError) return errShape(e.code, e.message);
      throw e;
    }
  },
);

const mark_ingredient_verified = asTool(
  "mark_ingredient_verified",
  "Mark an ingredient as 'verified' (you sanity-checked the data and found it correct as-is — no changes needed). NOTE: 'corrected' is now AUTO-APPLIED when you use set_ingredient_nutrient(s) or lookup_ingredient with fdc_id — you do NOT need to call this tool after fixes. Call this ONLY when you reviewed data and confirmed it's good without changing anything, or to add/update notes on an existing verification.",
  {
    type: "object",
    properties: {
      ingredient_id: { type: "integer" },
      status: { type: "string", enum: ["verified", "corrected"], description: "verified = confirmed good; corrected = found and fixed issues." },
      notes: { type: "string", description: "Optional: what you confirmed or changed." },
    },
    required: ["ingredient_id", "status"],
    additionalProperties: false,
  },
  async (args) => {
    const id = num(args.ingredient_id);
    const status = str(args.status);
    if (!id) return errShape("bad_request", "ingredient_id required");
    if (status !== "verified" && status !== "corrected")
      return errShape("bad_request", "status must be 'verified' or 'corrected'");
    try {
      return markIngredientVerified(id, status, str(args.notes) || undefined);
    } catch (e) {
      if (e instanceof LookupError) return errShape(e.code, e.message);
      throw e;
    }
  },
);

const list_nutrients = asTool(
  "list_nutrients",
  "List all known nutrients and which have RDI values populated. If the list is empty (fresh install), call bootstrap_nutrient_rdis to fetch a comprehensive RDI table in one shot (do NOT call lookup_nutrient_rdi 13 times). If a specific nutrient has rdi_value=null, call lookup_nutrient_rdi for that one.",
  { type: "object", properties: {}, additionalProperties: false },
  async () => {
    const db = getDb();
    seedNutrients(db); // backfill any bare metadata-only row created mid-session by a USDA import
    const rows = db
      .prepare(
        `SELECT slug, name, unit, category, rdi_value, rdi_source_name, storage_days, gap_suppressed
         FROM nutrients ORDER BY category, name`,
      )
      .all() as {
      slug: string;
      name: string;
      unit: string;
      category: string | null;
      rdi_value: number | null;
      rdi_source_name: string | null;
      storage_days: number | null;
      gap_suppressed: number | null;
    }[];
    return {
      total: rows.length,
      with_rdi: rows.filter((r) => r.rdi_value != null).length,
      nutrients: rows,
    };
  },
);

const set_user_preferences = asTool(
  "set_user_preferences",
  "Set the current user's diet, allergies, quick_easy flag, disliked ingredients, notes, gender, body weight (kg), age, height (cm), lifestyle activity level, exercise hours per week, exercise intensity, and/or timezone (IANA name, e.g. 'Europe/Oslo' — used to determine 'today'). Weight/age/height/gender/lifestyle/exercise together estimate the user's TDEE (daily calorie need), which drives the energy RDI and the carb/fat/protein AMDR targets — ask for these (briefly, not all at once) if the user wants accurate calorie/macro targets instead of population defaults. Pass only the fields you want to change; omit fields to leave them as-is.",
  {
    type: "object",
    properties: {
      diet: {
        type: "string",
        enum: ["omnivore", "vegetarian", "vegan", "pescatarian", "halal", "kosher", "other"],
        description: "Dietary pattern.",
      },
      allergies: { type: "string", description: "Comma-separated allergens, e.g. 'peanuts, shellfish'." },
      quick_easy: { type: "boolean", description: "Whether the user prefers quick & easy meals." },
      disliked_ingredients: { type: "string", description: "Comma-separated ingredients the user dislikes." },
      notes: { type: "string", description: "Free-text notes (cooking skill, goals, etc.)." },
      gender: { type: "string", enum: ["male", "female", "other"], description: "Used for sex-specific RDI targets and TDEE (Mifflin-St Jeor)." },
      weight_kg: { type: "number", description: "Body weight in kg. Used for g/kg RDIs (protein) and TDEE." },
      age: { type: "number", description: "Age in years. Used for TDEE." },
      height_cm: { type: "number", description: "Height in cm. Used for TDEE." },
      lifestyle_activity: {
        type: "string",
        enum: ["sedentary", "light", "moderate", "active"],
        description: "Daily non-exercise lifestyle activity (job + daily movement, NOT structured workouts). sedentary=desk job, <5k steps; light=some walking, 5-7k steps; moderate=on feet part of day, 8-10k steps; active=physical job or very active daily life, 10k+ steps. Used as the TDEE lifestyle multiplier (1.2-1.5).",
      },
      exercise_hours_per_week: {
        type: "number",
        description: "Hours of structured exercise per week (e.g. 1.5 for two 45-min sessions). Added to TDEE via the MET formula: MET × weight × hours / 7. Set to 0 if no structured exercise.",
      },
      exercise_intensity: {
        type: "string",
        enum: ["easy", "moderate", "vigorous"],
        description: "Intensity of structured exercise, matching the 2024 Compendium's own bands. easy=gentle pace, barely breaks a sweat (gentle yoga, casual walking, Pilates, light stretching) ~3.0 MET; moderate=working but sustainable (gym training 8-15 reps with rest, brisk walking, cycling, swimming, power yoga, dance fitness) ~5.0 MET; vigorous=pushing hard, can't hold a conversation (running, HIIT, heavy supersets with minimal rest, fast cycling, kettlebell circuits) ~7.0 MET.",
      },
      timezone: { type: "string", description: "IANA timezone, e.g. 'Europe/Oslo', 'America/New_York'. Used to determine what day is 'today'." },
    },
    additionalProperties: false,
  },
  async (args, ctx) => {
    const db = getDb();
    const patch: Record<string, unknown> = {};
    if (typeof args.diet === "string")
      patch.diet = args.diet;
    if (typeof args.allergies === "string")
      patch.allergies = args.allergies;
    if (typeof args.quick_easy === "boolean")
      patch.quick_easy = args.quick_easy ? 1 : 0;
    if (typeof args.disliked_ingredients === "string")
      patch.disliked_ingredients = args.disliked_ingredients;
    if (typeof args.notes === "string")
      patch.notes = args.notes;
    if (typeof args.gender === "string" && ["male", "female", "other"].includes(args.gender))
      patch.gender = args.gender as Gender;
    if (typeof args.weight_kg === "number" && args.weight_kg > 0 && args.weight_kg < 500)
      patch.weight_kg = args.weight_kg;
    if (typeof args.age === "number" && args.age > 0 && args.age < 130)
      patch.age = Math.round(args.age);
    if (typeof args.height_cm === "number" && args.height_cm > 50 && args.height_cm < 272)
      patch.height_cm = args.height_cm;
    if (
      typeof args.lifestyle_activity === "string" &&
      ["sedentary", "light", "moderate", "active"].includes(args.lifestyle_activity)
    )
      patch.lifestyle_activity = args.lifestyle_activity;
    if (typeof args.exercise_hours_per_week === "number" && args.exercise_hours_per_week >= 0 && args.exercise_hours_per_week < 40)
      patch.exercise_hours_per_week = args.exercise_hours_per_week;
    if (
      typeof args.exercise_intensity === "string" &&
      ["easy", "moderate", "vigorous"].includes(args.exercise_intensity)
    )
      patch.exercise_intensity = args.exercise_intensity;
    if (typeof args.timezone === "string" && isValidTimezone(args.timezone))
      patch.timezone = args.timezone;
    if (Object.keys(patch).length === 0)
      return errShape("bad_request", "no fields to update (or timezone was not a valid IANA name)");
    const cols = Object.keys(patch).join(", ");
    const sets = Object.keys(patch).map((k) => `${k} = ?`).join(", ");
    const vals = Object.values(patch);
    db.prepare(
      `INSERT INTO preferences (user_id, ${cols}) VALUES (?, ${vals.map(() => "?").join(", ")})
       ON CONFLICT(user_id) DO UPDATE SET ${sets}, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')`,
    ).run(ctx.userId, ...vals, ...vals);
    return { preferences: getPreferences(ctx.userId) };
  },
);

const search_web = asTool(
  "search_web",
  "Search the web (DuckDuckGo + Brave) for information — meal ideas, branded/restaurant items, or anything the specialized tools don't cover. Do NOT use this to research nutrient RDI values — use lookup_nutrient_rdi / bootstrap_nutrient_rdis / reevaluate_nutrient_rdi instead; they run a dedicated extraction pass that avoids common mistakes (floor values, unsplit gendered/per-kg targets). Returns titles, URLs, and snippets.",
  {
    type: "object",
    properties: {
      query: { type: "string", description: "Search query." },
      limit: { type: "integer", description: "Max results, default 6, max 20." },
    },
    required: ["query"],
    additionalProperties: false,
  },
  async (args) => {
    const q = str(args.query);
    if (!q) return errShape("bad_request", "query required");
    const limit = num(args.limit);
    try {
      const results = await webSearch(q, { limit });
      return { results };
    } catch (e) {
      return errShape("search_error", (e as Error).message ?? "web search failed");
    }
  },
);

const web_fetch = asTool(
  "web_fetch",
  "Fetch readable content from a web page. Use after search_web when you need the full text of a page (e.g. a recipe or a branded product's nutrition panel). Do NOT use this to research nutrient RDI values (see search_web). Returns the page title and text content (truncated to ~8000 chars).",
  {
    type: "object",
    properties: { url: { type: "string", description: "Full URL to fetch." } },
    required: ["url"],
    additionalProperties: false,
  },
  async (args) => {
    const url = str(args.url);
    if (!url || !/^https?:\/\//.test(url))
      return errShape("bad_request", "valid url required");
    try {
      const page = await webFetch(url, { maxChars: 8000 });
      return { page };
    } catch (e) {
      return errShape("fetch_error", (e as Error).message ?? "web fetch failed");
    }
  },
);

const lookup_nutrient_rdi = asTool(
  "lookup_nutrient_rdi",
  "Look up the Recommended Daily Intake (RDI) for a nutrient via web search, and store it with its source URL. Use on a fresh install (empty nutrients table), whenever you encounter a nutrient with no RDI, or when rdi_value is null. The stored source URL makes the value auditable.",
  {
    type: "object",
    properties: {
      slug_or_name: { type: "string", description: "Nutrient slug (e.g. 'vitamin_c') or display name (e.g. 'Vitamin C')." },
    },
    required: ["slug_or_name"],
    additionalProperties: false,
  },
  async (args, ctx) => {
    const name = str(args.slug_or_name);
    if (!name) return errShape("bad_request", "slug_or_name required");
    try {
      const nutrient = await lookupNutrientRdi(name, ctx.userId);
      return { nutrient };
    } catch (e) {
      return errShape("not_found", (e as Error).message ?? `couldn't find RDI for "${name}"`, "search_web");
    }
  },
);

const reevaluate_nutrient_rdi = asTool(
  "reevaluate_nutrient_rdi",
  "Force re-evaluation of a nutrient's RDI — fetches multiple authoritative sources (NIH, EFSA, WHO, Mayo Clinic) for consensus and overwrites the stored value. Use when the user says an RDI value seems off, wrong, or outdated, or asks to re-check / re-evaluate it.",
  {
    type: "object",
    properties: {
      slug_or_name: { type: "string", description: "Nutrient slug (e.g. 'energy') or display name (e.g. 'Energy')." },
    },
    required: ["slug_or_name"],
    additionalProperties: false,
  },
  async (args, ctx) => {
    const name = str(args.slug_or_name);
    if (!name) return errShape("bad_request", "slug_or_name required");
    try {
      const nutrient = await lookupNutrientRdi(name, ctx.userId, { force: true });
      return { nutrient };
    } catch (e) {
      return errShape("not_found", (e as Error).message ?? `couldn't re-evaluate RDI for "${name}"`, "search_web");
    }
  },
);

const bootstrap_nutrient_rdis = asTool(
  "bootstrap_nutrient_rdis",
  "Fetch a comprehensive RDI reference table (NIH/EFSA) and fill in RDI values for many nutrients in one shot. Use on a fresh install instead of calling lookup_nutrient_rdi 13 times — much cheaper. Returns how many nutrients were updated and the source URL.",
  { type: "object", properties: {}, additionalProperties: false },
  async (_args, ctx) => {
    try {
      const result = await bootstrapRdis(ctx.userId);
      return result;
    } catch (e) {
      return errShape("not_found", (e as Error).message ?? "couldn't fetch RDI table", "search_web");
    }
  },
);

const update_nutrient = asTool(
  "update_nutrient",
  "Update a nutrient's metadata (display name, category, description), or set an RDI value the USER explicitly told you to use. Do NOT use this to write in an RDI number you found yourself via search_web/web_fetch — call lookup_nutrient_rdi/reevaluate_nutrient_rdi for that instead, they enforce correct extraction. All fields optional except slug — only provided fields are updated. This modifies GLOBAL nutrient definitions affecting all users — requires admin.",
  {
    type: "object",
    properties: {
      slug: { type: "string", description: "The nutrient slug to update (e.g. 'vitamin_b6')." },
      name: { type: "string", description: "New display name." },
      category: { type: "string", enum: ["macro", "vitamin", "mineral", "other"] },
      description: { type: "string", description: "Plain-language explanation." },
      rdi_value: { type: "number", description: "General-adult daily RDI." },
      rdi_per_kg_value: { type: "number", description: "Per-kg bodyweight coefficient (e.g. 0.8 for protein)." },
      rdi_value_male: { type: "number", description: "Male-specific daily RDI." },
      rdi_value_female: { type: "number", description: "Female-specific daily RDI." },
      rdi_pct_kcal_min: { type: "number", description: "AMDR low bound, % of daily calories (carb/fat/protein only), e.g. 45 for carbohydrate." },
      rdi_pct_kcal_max: { type: "number", description: "AMDR high bound, % of daily calories, e.g. 65 for carbohydrate." },
      rdi_kind: { type: "string", enum: ["target", "ceiling"], description: "target: over 100% is fine/good (vitamins, protein...). ceiling: over 100% is the concern (sodium, saturated fat...) — colors the progress bar toward red." },
      rdi_ceiling_hard_pct: { type: "number", description: "Ceiling nutrients only: %RDI at which the progress bar is fully red (default 150 if unset). Lower = redden faster (e.g. trans fat: 110, no safe level). Higher = more lenient (e.g. cholesterol: 200, weaker evidence for strict harm)." },
      rdi_ceiling_soft_pct: { type: "number", description: "Ceiling nutrients only: %RDI at which the green→red gradient STARTS (default 100). Lower = redden sooner (e.g. added sugars: 10, no safe/needed intake so even a little should read as 'watch this')." },
      storage_days: { type: "integer", description: "How long the body can sustain normal function without intake before deficiency symptoms begin (e.g. vitamin C ≈ 14, vitamin B12 ≈ 90, iron ≈ 90, calcium ≈ 30, thiamin ≈ 7). Drives rolling-average gap computation: macros = 1 (daily), short-storage micros = 7-14, long-storage = 30-90. Set when you've verified the storage duration for a nutrient." },
      gap_suppressed: { type: "boolean", description: "When true, the nutrient is NEVER flagged as a gap/preliminary_gap/ceiling — it still shows in the nutrition summary with its intake + %RDI, but a 'gap' would be a data artifact, not a real deficiency. Set to true for nutrients where USDA/Fineli systematically don't report values for most foods (biotin, choline, chloride, chromium) — most ingredients simply lack the value, so a 'gap' is noise." },
    },
    required: ["slug"],
    additionalProperties: false,
  },
  async (args, ctx) => {
    if (!ctx.isAdmin)
      return errShape("requires_admin", "Modifying global nutrient definitions affects all users' data. Ask an admin to do this.");
    const slug = str(args.slug);
    if (!slug) return errShape("bad_request", "slug required");
    const db = getDb();
    const existing = db.prepare(`SELECT slug FROM nutrients WHERE slug = ?`).get(slug);
    if (!existing) return errShape("not_found", `no nutrient with slug "${slug}"`);
    const sets: string[] = [];
    const vals: unknown[] = [];
    const fields: [string, unknown][] = [
      ["name", args.name ? str(args.name) : undefined],
      ["category", args.category ? str(args.category) : undefined],
      ["description", typeof args.description === "string" ? str(args.description) : undefined],
      ["rdi_value", typeof args.rdi_value === "number" ? args.rdi_value : undefined],
      ["rdi_per_kg_value", typeof args.rdi_per_kg_value === "number" ? args.rdi_per_kg_value : undefined],
      ["rdi_value_male", typeof args.rdi_value_male === "number" ? args.rdi_value_male : undefined],
      ["rdi_value_female", typeof args.rdi_value_female === "number" ? args.rdi_value_female : undefined],
      ["rdi_pct_kcal_min", typeof args.rdi_pct_kcal_min === "number" ? args.rdi_pct_kcal_min : undefined],
      ["rdi_pct_kcal_max", typeof args.rdi_pct_kcal_max === "number" ? args.rdi_pct_kcal_max : undefined],
      ["rdi_kind", args.rdi_kind === "target" || args.rdi_kind === "ceiling" ? args.rdi_kind : undefined],
      ["rdi_ceiling_hard_pct", typeof args.rdi_ceiling_hard_pct === "number" ? args.rdi_ceiling_hard_pct : undefined],
      ["rdi_ceiling_soft_pct", typeof args.rdi_ceiling_soft_pct === "number" ? args.rdi_ceiling_soft_pct : undefined],
      ["storage_days", typeof args.storage_days === "number" ? args.storage_days : undefined],
      ["gap_suppressed", typeof args.gap_suppressed === "boolean" ? (args.gap_suppressed ? 1 : 0) : undefined],
    ];
    for (const [col, val] of fields) {
      if (val !== undefined) {
        sets.push(`${col} = ?`);
        vals.push(val);
      }
    }
    if (sets.length === 0) return errShape("bad_request", "no fields to update");
    vals.push(slug);
    db.prepare(`UPDATE nutrients SET ${sets.join(", ")} WHERE slug = ?`).run(...vals);
    const row = db
      .prepare(
        `SELECT slug, name, unit, category, rdi_value, rdi_per_kg_value, rdi_value_male, rdi_value_female,
                rdi_pct_kcal_min, rdi_pct_kcal_max, rdi_kind, rdi_ceiling_hard_pct, rdi_ceiling_soft_pct, storage_days,
                gap_suppressed, rdi_source_url, rdi_source_name
         FROM nutrients WHERE slug = ?`,
      )
      .get(slug);
    return { nutrient: row };
  },
);

const merge_nutrients = asTool(
  "merge_nutrients",
  "Merge one nutrient into another: moves all ingredient_nutrients rows from the source slug to the target slug (keeping the target's value where both exist), copies RDI data if the target is missing it, then deletes the source nutrient row. Use to eliminate duplicate nutrient entries (e.g. merge 'vitamin_b_6' into 'vitamin_b6'). This modifies GLOBAL nutrient definitions affecting all users — requires admin.",
  {
    type: "object",
    properties: {
      source_slug: { type: "string", description: "The slug to merge FROM (will be deleted)." },
      target_slug: { type: "string", description: "The slug to merge INTO (will be kept)." },
    },
    required: ["source_slug", "target_slug"],
    additionalProperties: false,
  },
  async (args, ctx) => {
    if (!ctx.isAdmin)
      return errShape("requires_admin", "Merging nutrient definitions affects all users' data. Ask an admin to do this.");
    const source = str(args.source_slug);
    const target = str(args.target_slug);
    if (!source || !target) return errShape("bad_request", "source_slug and target_slug required");
    if (source === target) return errShape("bad_request", "source and target must differ");
    const db = getDb();
    const src = db.prepare(`SELECT slug FROM nutrients WHERE slug = ?`).get(source);
    if (!src) return errShape("not_found", `no nutrient with slug "${source}"`);
    const tgt = db.prepare(`SELECT slug FROM nutrients WHERE slug = ?`).get(target);
    if (!tgt) return errShape("not_found", `no nutrient with slug "${target}"`);

    const tx = db.transaction(() => {
      // Move ingredient_nutrients: keep target value where both exist.
      db.prepare(
        `INSERT OR IGNORE INTO ingredient_nutrients (ingredient_id, nutrient_slug, amount_per_100g, unit, source)
         SELECT ingredient_id, ?, amount_per_100g, unit, source FROM ingredient_nutrients WHERE nutrient_slug = ?`,
      ).run(target, source);
      db.prepare(`DELETE FROM ingredient_nutrients WHERE nutrient_slug = ?`).run(source);
      // Copy RDI if target is missing it.
      db.prepare(
        `UPDATE nutrients SET
           rdi_value = COALESCE(rdi_value, (SELECT rdi_value FROM nutrients WHERE slug = ?)),
           rdi_per_kg_value = COALESCE(rdi_per_kg_value, (SELECT rdi_per_kg_value FROM nutrients WHERE slug = ?)),
           rdi_value_male = COALESCE(rdi_value_male, (SELECT rdi_value_male FROM nutrients WHERE slug = ?)),
           rdi_value_female = COALESCE(rdi_value_female, (SELECT rdi_value_female FROM nutrients WHERE slug = ?))
         WHERE slug = ?`,
      ).run(source, source, source, source, target);
      db.prepare(`DELETE FROM nutrients WHERE slug = ?`).run(source);
    });
    tx();
    return { ok: true, merged: source, into: target };
  },
);

const convert_units = asTool(
  "convert_units",
  "Mechanically convert a value between compatible units. Handles energy (kcal ↔ kJ, 1 kcal = 4.184 kJ) and mass (g ↔ mg ↔ µg, 1 g = 1000 mg = 1,000,000 µg). Use this instead of doing the arithmetic yourself — LLM math is unreliable. Pass the value, its current unit, and the target unit.",
  {
    type: "object",
    properties: {
      value: { type: "number", description: "The value to convert." },
      from_unit: { type: "string", description: "Current unit: 'kcal', 'kJ', 'g', 'mg', 'µg' (or 'ug')." },
      to_unit: { type: "string", description: "Target unit: 'kcal', 'kJ', 'g', 'mg', 'µg' (or 'ug')." },
    },
    required: ["value", "from_unit", "to_unit"],
    additionalProperties: false,
  },
  async (args) => {
    const value = num(args.value);
    const from = str(args.from_unit);
    const to = str(args.to_unit);
    if (value == null) return errShape("bad_request", "value (number) required");
    if (!from || !to) return errShape("bad_request", "from_unit and to_unit required");
    try {
      const energyUnits = ["kcal", "kj"];
      const isEnergy = energyUnits.includes(from.toLowerCase()) || energyUnits.includes(to.toLowerCase());
      const result = isEnergy ? convertEnergy(value, from, to) : convertMass(value, from, to);
      return { value: result, from_unit: from, to_unit: to };
    } catch (e) {
      return errShape("bad_request", (e as Error).message);
    }
  },
);

const register_nutrient_overlap = asTool(
  "register_nutrient_overlap",
  "Record that two nutrient slugs measure the SAME physical quantity, so scan_data_quality can flag ingredients carrying both. Use when you spot a duplicate the scanner should watch for going forward (e.g. 'energy_kj' is 'energy' in kilojoules). target_slug is the canonical slug we keep; source_slug is the duplicate we collapse away. Idempotent — re-registering updates the note. Also call this proactively after list_nutrients if you notice two nutrients with near-identical names (e.g. 'Vitamin A' and 'Vitamin A (IU)') that are really the same measure, so the scanner catches them everywhere.",
  {
    type: "object",
    properties: {
      source_slug: { type: "string", description: "The duplicate slug to collapse away (e.g. 'energy_kj')." },
      target_slug: { type: "string", description: "The canonical slug to keep (e.g. 'energy')." },
      note: { type: "string", description: "Optional: why these are the same quantity." },
    },
    required: ["source_slug", "target_slug"],
    additionalProperties: false,
  },
  async (args) => {
    const source = str(args.source_slug);
    const target = str(args.target_slug);
    if (!source || !target) return errShape("bad_request", "source_slug and target_slug required");
    try {
      return registerNutrientOverlap(source, target, str(args.note) || undefined);
    } catch (e) {
      return errShape("bad_request", (e as Error).message);
    }
  },
);

const scan_data_quality = asTool(
  "scan_data_quality",
  "Scan all ingredients for data-quality issues and return findings for you to judge. Reports six kinds of issues: (1) overlap_conflict — an ingredient has more than one slug from a registered nutrient_overlaps group (e.g. both 'energy' and 'energy_kj'); (2) unit_mismatch — an ingredient_nutrients row whose unit differs from the canonical unit for that slug; (3) dangling_overlap_source — a registered duplicate nutrient whose definition still exists with no ingredient using it; (4) unused_ingredient — an ingredient never referenced by any meal (dead data, safe to delete via delete_ingredient); (5) duplicate_ingredient — two or more ingredients whose names normalize to the exact same string (e.g. 'Café' and 'cafe'), candidates for merge_ingredients; (6) similar_ingredient — ingredients with high fuzzy name similarity (typos, extra words, reordering) but NOT an exact normalization match, e.g. 'vegan pate' vs 'vegan patee' or 'vegan pate' vs 'my favourite vegan pate'. These are POSSIBLE duplicates — verify they refer to the same food before merging, since fuzzy matching can false-positive (e.g. 'chicken breast' vs 'chicken broth'). Does NOT mutate anything — you decide what to fix. NOTE: lookup_ingredient, add_meal, set_ingredient_nutrient(s), and refresh_ingredient already append a 'data_quality' field to their response with a targeted scan of the affected ingredient(s) — so you see overlap conflicts and unit mismatches at the moment they're introduced, without calling this tool. Call this full scan only for a broader audit (e.g. finding unused, near-duplicate, or fuzzy-similar ingredients, or checking for accumulated issues across all ingredients).",
  { type: "object", properties: {}, additionalProperties: false },
  async () => {
    const findings = scanDataQuality();
    const overlaps = listNutrientOverlaps();
    return {
      overlaps_registered: overlaps,
      findings,
      total: findings.length,
    };
  },
);

const delete_ingredient_nutrient = asTool(
  "delete_ingredient_nutrient",
  "Delete a single nutrient value from an ingredient (e.g. remove a duplicate or incorrect entry). Use when a specific ingredient has a bad nutrient value that should be removed rather than refreshed. Deleting a value from an ingredient used by other users requires admin.",
  {
    type: "object",
    properties: {
      ingredient_id: { type: "integer" },
      nutrient_slug: { type: "string", description: "The slug of the nutrient value to remove." },
    },
    required: ["ingredient_id", "nutrient_slug"],
    additionalProperties: false,
  },
  async (args, ctx) => {
    const ingredientId = num(args.ingredient_id);
    const slug = str(args.nutrient_slug);
    if (!ingredientId || !slug) return errShape("bad_request", "ingredient_id and nutrient_slug required");
    try {
      guardSharedMutation(ingredientId, ctx.userId, ctx.isAdmin);
    } catch (e) {
      if (e instanceof LookupError) return errShape(e.code, e.message, e.retryHint);
      throw e;
    }
    const db = getDb();
    const info = db
      .prepare(`DELETE FROM ingredient_nutrients WHERE ingredient_id = ? AND nutrient_slug = ?`)
      .run(ingredientId, slug);
    if (info.changes === 0) return errShape("not_found", "no such ingredient_nutrient row");
    return { ok: true };
  },
);

const merge_ingredients = asTool(
  "merge_ingredients",
  "Merge one ingredient into another: relinks all meal_items from the source to the target, merges nutrient rows (target's values win where both exist), then deletes the source ingredient. Use to collapse near-duplicate ingredients the scanner flags (e.g. 'Café' and 'cafe' that normalize to the same name). Pick the target as the one with more complete nutrition data or the better-known name. The source is deleted entirely. If the source ingredient is used by OTHER users' meals, requires admin — a non-admin will get a requires_admin error.",
  {
    type: "object",
    properties: {
      source_id: { type: "integer", description: "The ingredient to merge FROM (will be deleted)." },
      target_id: { type: "integer", description: "The ingredient to merge INTO (will be kept)." },
    },
    required: ["source_id", "target_id"],
    additionalProperties: false,
  },
  async (args, ctx) => {
    const sourceId = num(args.source_id);
    const targetId = num(args.target_id);
    if (!sourceId || !targetId) return errShape("bad_request", "source_id and target_id required");
    try {
      return mergeIngredients(sourceId, targetId, ctx.userId, ctx.isAdmin);
    } catch (e) {
      if (e instanceof LookupError) return errShape(e.code, e.message, e.retryHint);
      throw e;
    }
  },
);

const delete_ingredient = asTool(
  "delete_ingredient",
  "Delete an ingredient that is never used in any meal. Fails if meal_items still reference it — use merge_ingredients to relink them first. Use to clean up unused ingredients the scanner flags as dead data. If other users' meals reference it, requires admin.",
  {
    type: "object",
    properties: {
      ingredient_id: { type: "integer", description: "The ingredient to delete." },
    },
    required: ["ingredient_id"],
    additionalProperties: false,
  },
  async (args, ctx) => {
    const id = num(args.ingredient_id);
    if (!id) return errShape("bad_request", "ingredient_id required");
    try {
      return deleteIngredient(id, ctx.userId, ctx.isAdmin);
    } catch (e) {
      if (e instanceof LookupError) return errShape(e.code, e.message, e.retryHint);
      throw e;
    }
  },
);

const regenerate_icon = asTool(
  "regenerate_icon",
  "Regenerate (reroll) the food icon for an ingredient. Deletes the existing webp and fires a fresh image-generation call. Admin only — icon generation costs LLM credits and icons are shared across all users. "
  + "TRIGGERS: the user asks to 'regenerate', 'redo', 'reroll', 'refresh', or 'fix' the icon(s) for one or more ingredients — e.g. 'regenerate the icons for walnuts and oats', 'redo the icon for my protein shake', 'the walnuts icon looks wrong, reroll it'. "
  + "Do NOT confuse this with research/lookup: if the user wants icon changes, call regenerate_icon, NOT search_ingredients/search_usda_foods. "
  + "This tool takes ingredient_id (a number), not a name. When the user gives NAMES instead of IDs (the usual case), first resolve each name to its ingredient_id via search_ingredients (fuzzy name search) or get_ingredient (exact name), then call regenerate_icon once per ingredient. Batch by resolving all names in parallel, then regenerating all in parallel. "
  + "Returns immediately; the new icon lands in a few seconds (a reload picks it up).",
  {
    type: "object",
    properties: {
      ingredient_id: { type: "integer", description: "The ingredient whose icon to regenerate." },
    },
    required: ["ingredient_id"],
    additionalProperties: false,
  },
  async (args, ctx) => {
    if (!ctx.isAdmin)
      return errShape("requires_admin", "Regenerating icons costs LLM credits and icons are shared across all users. Ask an admin to do this.");
    const id = num(args.ingredient_id);
    if (!id) return errShape("bad_request", "ingredient_id required");
    const ing = getIngredientById(id);
    if (!ing) return errShape("not_found", `ingredient #${id} not found`);
    // Fire-and-forget: the tool returns immediately; the gen runs in the
    // background. A reload of the chips/ingredient page picks up the new webp.
    void regenerateIcon(ing.id, ing.name, ctx.userId);
    return { ok: true, ingredient_id: ing.id, name: ing.name, note: "icon regeneration started — reload in a few seconds to see the new icon" };
  },
);

const regenerate_meal_icon = asTool(
  "regenerate_meal_icon",
  "Regenerate (reroll) the food icon for a MEAL (not an ingredient), by meal_id. Multi-ingredient meals have a meal icon keyed on their ingredient combination (one icon shared by every meal with those same ingredients, regardless of phrasing). A single-ingredient meal has no icon of its own — its canonical image IS the ingredient's icon, so this regenerates that ingredient icon (shared everywhere it appears). Admin only — icon generation costs LLM credits and icons are shared. "
  + "TRIGGERS: the user asks to regenerate / reroll / refresh the icon for a MEAL they've logged — e.g. 'regenerate the icon for my oatmeal with banana', 'reroll the tunco vegan icon', 'my breakfast icon looks wrong, redo it'. "
  + "Do NOT confuse with regenerate_icon (which takes ingredient_id directly). If the user names a single-ingredient food (banana, rice), prefer regenerate_icon with the ingredient's id; for a composite meal, find its meal_id via list_meals and use this tool. "
  + "Returns immediately; the new icon lands in a few seconds (a reload picks it up).",
  {
    type: "object",
    properties: {
      meal_id: { type: "integer", description: "The meal whose icon to regenerate (find it via list_meals)." },
    },
    required: ["meal_id"],
    additionalProperties: false,
  },
  async (args, ctx) => {
    if (!ctx.isAdmin)
      return errShape("requires_admin", "Regenerating icons costs LLM credits and icons are shared across all users. Ask an admin to do this.");
    const mealId = num(args.meal_id);
    if (!mealId) return errShape("bad_request", "meal_id required");
    // The sync part resolves what to reroll (meal icon vs ingredient icon);
    // the generation itself is fire-and-forget in the background. A reload
    // of the chips/history view picks up the new webp.
    const r = regenerateMealIcon(mealId, ctx.userId);
    if (r.kind === "not_found")
      return errShape("not_found", `meal #${mealId} not found`);
    void r.done;
    return {
      ok: true,
      meal_id: mealId,
      icon_kind: r.kind,
      note: r.kind === "ingredient"
        ? "single-ingredient meal — its ingredient icon (shared everywhere that ingredient appears) is regenerating; reload in a few seconds"
        : "meal icon regeneration started — reload in a few seconds to see the new icon",
    };
  },
);

const suggest_meals = asTool(
  "suggest_meals",
  "Suggest meals that cover the user's current nutrient gaps. Returns 1-3 candidates with reasoning, plus the full gap/macro/ceiling picture. Respects diet/allergies/dislikes. Pass gaps yourself or omit to have it call get_nutrition_gaps internally.",
  {
    type: "object",
    properties: {
      date: { type: "string", description: "YYYY-MM-DD, default today in the user's timezone." },
    },
    additionalProperties: false,
  },
  async (args, ctx) => {
    const prefs = getPreferences(ctx.userId);
    const today = date(args.date) ?? todayInTimezone(prefs.timezone);
    const gapsResult = nutritionGaps(ctx.userId, today, prefs, 80);

    if (gapsResult.gaps.length === 0 && gapsResult.ceilings.length === 0) {
      return {
        suggestions: [],
        reason: gapsResult.has_rdi
          ? "All tracked nutrients are above 80% RDI today — no gaps to fill."
          : "No RDI values populated yet. Call lookup_nutrient_rdi for common nutrients first, then try again.",
      };
    }

    // Use ALL gap slugs (macros + micros) to find candidate ingredients —
    // not just a top-5 slice. More gaps checked → more candidates found.
    const gapSlugs = gapsResult.gaps.map((g) => g.slug);
    const macroSlugs = gapsResult.gaps
      .filter((g) => g.category === "macro")
      .map((g) => g.slug);

    // Find stored ingredients whose nutrients overlap the deficit slugs.
    // Keep the id so we can rank macro-covering candidates first.
    const db = getDb();
    const allPlaceholders = gapSlugs.length > 0 ? gapSlugs.map(() => "?").join(",") : "''";
    const candidatesRaw = (
      db
        .prepare(
          `SELECT DISTINCT i.id, i.name
           FROM ingredients i
           JOIN ingredient_nutrients in_n ON in_n.ingredient_id = i.id
           WHERE in_n.nutrient_slug IN (${allPlaceholders})
           ORDER BY i.name
           LIMIT 20`,
        )
        .all(...gapSlugs) as { id: number; name: string }[]
    );

    // Rank: ingredients covering macro gaps first, then the rest alphabetically.
    // Single query for all macro-covering ingredient ids — avoids N per-candidate queries.
    const macroCoveringIds = macroSlugs.length > 0
      ? new Set(
          (db
            .prepare(
              `SELECT DISTINCT ingredient_id FROM ingredient_nutrients WHERE nutrient_slug IN (${macroSlugs.map(() => "?").join(",")})`,
            )
            .all(...macroSlugs) as { ingredient_id: number }[]
          ).map((r) => r.ingredient_id),
        )
      : new Set<number>();
    const candidatesRanked = candidatesRaw
      .map((c) => ({ ...c, coversMacro: macroCoveringIds.has(c.id) }))
      .sort((a, b) => {
        if (a.coversMacro !== b.coversMacro) return a.coversMacro ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
    const candidates = candidatesRanked.map((c) => c.name);

    // User preferences for filtering / search context.
    const dietLine = prefs.diet ? `Diet: ${prefs.diet}.` : "";
    const allergyLine = prefs.allergies ? `Avoid: ${prefs.allergies}.` : "";
    const dislikeLine = prefs.disliked_ingredients ? `Dislikes: ${prefs.disliked_ingredients}.` : "";
    const easyLine = prefs.quick_easy ? "Prefers quick & easy." : "";
    const prefCtx = [dietLine, allergyLine, dislikeLine, easyLine].filter(Boolean).join(" ");

    // Pick up to 3 candidate ingredients (macro-covering first) and search
    // for meal ideas.
    const picks = candidates.slice(0, 3);
    const suggestions: { meal: string; ingredients: string[]; reasoning: string }[] = [];
    for (const ing of picks) {
      const q = `meal with ${ing} ${prefCtx}`.trim();
      try {
        const results = await webSearch(q, { limit: 4, engines: ["duckduckgo"] });
        const top = results[0];
        if (top) {
          suggestions.push({
            meal: top.title.replace(/\s*[|\-–—].*$/, "").trim(),
            ingredients: [ing],
            reasoning: `Covers ${gapsResult.gaps.slice(0, 8).map((g) => g.name).join(", ")} via ${ing}. ` +
              `Source: ${top.url}`,
          });
        }
      } catch {
        // skip this candidate
      }
      if (suggestions.length >= 3) break;
    }

    // Full result: macros (always), gaps (full list with trend), ceilings,
    // candidates, suggestions. The agent gets the complete nutrition picture
    // to reason from — not a truncated top-5.
    const macros = gapsResult.gaps
      .filter((g) => g.category === "macro")
      .map((g) => ({ slug: g.slug, name: g.name, amount: g.amount, rdi_value: g.rdi_value, unit: g.unit, pct: g.pct, deficit: g.deficit }));

    const gapsOut = gapsResult.gaps.map((g) => ({
      name: g.name, pct: g.pct, deficit: g.deficit, unit: g.unit, category: g.category,
      ...(g.storage_days > 1 ? { trend_pct: g.trend_pct, trend_amount: g.trend_amount, storage_days: g.storage_days, trend_days: g.trend_days, trend_confidence: g.trend_confidence } : {}),
    }));
    const preliminaryGapsOut = gapsResult.preliminary_gaps.map((g) => ({
      name: g.name, pct: g.pct, deficit: g.deficit, unit: g.unit, category: g.category,
      trend_pct: g.trend_pct, trend_amount: g.trend_amount, storage_days: g.storage_days, trend_days: g.trend_days, trend_confidence: g.trend_confidence,
    }));
    const ceilingsOut = gapsResult.ceilings.map((g) => ({ name: g.name, pct: g.pct, amount: g.amount, rdi_value: g.rdi_value, unit: g.unit }));

    if (suggestions.length === 0 && candidates.length === 0) {
      return {
        date: today,
        macros,
        gaps: gapsOut,
        preliminary_gaps: preliminaryGapsOut,
        ceilings: ceilingsOut,
        candidates_considered: candidates,
        suggestions: [],
        reason: `Gaps today: ${gapsResult.gaps.slice(0, 8).map((g) => g.name).join(", ")}. No stored ingredients cover these yet — log meals with ingredients rich in these nutrients, or call lookup_ingredient to fetch some.`,
      };
    }

    return {
      date: today,
      macros,
      gaps: gapsOut,
      preliminary_gaps: preliminaryGapsOut,
      ceilings: ceilingsOut,
      candidates_considered: candidates,
      suggestions,
    };
  },
);

// ---- registry ----

export const ALL_TOOLS: ToolDef[] = [
  get_user_preferences,
  get_user_location,
  get_nutrition_summary,
  get_nutrition_gaps,
  list_meals,
  breakdown_meal,
  add_meal,
  update_meal,
  delete_meal,
  lookup_ingredient,
  search_usda_foods,
  search_fineli_foods,
  search_ingredients,
  get_ingredient,
  set_ingredient_nutrient,
  set_ingredient_nutrients,
  refresh_ingredient,
  search_ingredient_sources,
  apply_ingredient_sources,
  set_ingredient_source_url,
  review_ingredient,
  mark_ingredient_verified,
  list_nutrients,
  lookup_nutrient_rdi,
  bootstrap_nutrient_rdis,
  reevaluate_nutrient_rdi,
  update_nutrient,
  merge_nutrients,
  delete_ingredient_nutrient,
  merge_ingredients,
  delete_ingredient,
  regenerate_icon,
  regenerate_meal_icon,
  convert_units,
  register_nutrient_overlap,
  scan_data_quality,
  search_web,
  web_fetch,
  suggest_meals,
];

export function buildTools(ctx: ToolCtx): {
  tools: OpenAI.Chat.ChatCompletionFunctionTool[];
  dispatch: Record<string, (args: Record<string, unknown>) => Promise<unknown>>;
} {
  const dispatch = Object.fromEntries(
    ALL_TOOLS.map((t) => [t.schema.function.name, (args: Record<string, unknown>) => t.execute(args, ctx)]),
  );
  return { tools: ALL_TOOLS.map((t) => t.schema), dispatch };
}
