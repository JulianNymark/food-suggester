import type OpenAI from "openai";
import { getDb } from "@/lib/db";
import {
  addMeal,
  listMeals,
  updateMeal,
  deleteMeal,
  nutritionSummary,
  nutritionGaps,
  MealError,
  type Meal,
} from "@/lib/meals";
import {
  lookupIngredient,
  searchIngredients,
  getIngredientById,
  getIngredientByName,
  refreshIngredientNutrition,
  LookupError,
} from "@/lib/ingredients";
import { webSearch, webFetch } from "@/lib/websearch";
import { lookupNutrientRdi } from "@/lib/nutrients";
import { getPreferences, type Gender } from "@/lib/preferences";
import { todayInTimezone, isValidTimezone } from "@/lib/time";

// The agent never sees SQL. Each tool maps to a lib call (the same code the
// /api/* routes use — "what you see == what the agent sees"). Errors come back
// in the §1.7 shape so the agent can self-correct.

export type ToolCtx = { userId: number; locale?: { country?: string; region?: string; city?: string } | null };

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
  "Get the current user's diet, allergies, quick_easy flag, disliked ingredients, notes, gender, body weight (kg — used to scale g/kg RDIs like protein), and timezone (used to determine 'today').",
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
          prefs.weight_kg,
          prefs.gender,
        ),
      };
  },
);

const get_nutrition_gaps = asTool(
  "get_nutrition_gaps",
  "Get nutrients the user is short on today (under 80% RDI), sorted by worst deficit. Call this before suggesting meals. Returns has_rdi=false if no RDI values are populated yet.",
  {
    type: "object",
    properties: { date: { type: "string", description: "YYYY-MM-DD, default today in the user's timezone" } },
    additionalProperties: false,
  },
  async (args, ctx) => {
    const prefs = getPreferences(ctx.userId);
    return nutritionGaps(ctx.userId, date(args.date) ?? todayInTimezone(prefs.timezone), 80, prefs.weight_kg, prefs.gender);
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

const add_meal = asTool(
  "add_meal",
  "Log a meal the user ate. You describe it in plain language (e.g. 'a bowl of chana masala and two chapatis'); the system breaks it into ingredients, looks up each one's nutrition, and stores it. Returns the stored meal with items. Always use this to record what the user ate — do not insert rows yourself.",
  {
    type: "object",
    properties: {
      description: { type: "string", description: "Plain-language description of the meal." },
      eaten_at: { type: "string", description: "ISO-8601 when eaten. Omit for now." },
      notes: { type: "string", description: "Optional free-text notes." },
    },
    required: ["description"],
    additionalProperties: false,
  },
  async (args, ctx) => {
    const description = str(args.description);
    if (!description) return errShape("bad_request", "description required");
    try {
      const meal: Meal = await addMeal(ctx.userId, {
        description,
        eaten_at: iso(args.eaten_at),
        notes: str(args.notes) || undefined,
      });
      return { meal };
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
  "Fetch + store an ingredient by name from USDA (primary). Use for any ingredient not yet in the DB, or to refresh stale data. Returns the ingredient with its nutrients.",
  {
    type: "object",
    properties: { name: { type: "string", description: "Generic ingredient name, e.g. 'chickpeas'." } },
    required: ["name"],
    additionalProperties: false,
  },
  async (args, ctx) => {
    const name = str(args.name);
    if (!name) return errShape("bad_request", "name required");
    try {
      const ingredient = await lookupIngredient(name, ctx.userId);
      return { ingredient };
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

const search_ingredients = asTool(
  "search_ingredients",
  "Search stored ingredients by name prefix. Use to find what's already in the DB before looking one up online.",
  {
    type: "object",
    properties: {
      q: { type: "string", description: "Name prefix to search (e.g. 'chick')." },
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

const update_ingredient_nutrition = asTool(
  "update_ingredient_nutrition",
  "Re-fetch + overwrite an ingredient's nutrition from USDA. Use when the user suspects stored data is wrong or stale.",
  {
    type: "object",
    properties: { ingredient_id: { type: "integer" } },
    required: ["ingredient_id"],
    additionalProperties: false,
  },
  async (args) => {
    const id = num(args.ingredient_id);
    if (!id) return errShape("bad_request", "ingredient_id required");
    try {
      const ingredient = await refreshIngredientNutrition(id);
      return { ingredient };
    } catch (e) {
      if (e instanceof LookupError)
        return errShape(e.code, e.message, e.retryHint);
      throw e;
    }
  },
);

const list_nutrients = asTool(
  "list_nutrients",
  "List all known nutrients and which have RDI values populated. If the list is empty (fresh install), proactively call lookup_nutrient_rdi for common nutrients (protein, fat, carbohydrate, fiber, iron, calcium, vitamin C, vitamin D, vitamin B12, folate, potassium, magnesium, zinc, sodium) to bootstrap the RDI table. If a nutrient has rdi_value=null, call lookup_nutrient_rdi to fill it in.",
  { type: "object", properties: {}, additionalProperties: false },
  async () => {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT slug, name, unit, category, rdi_value, rdi_source_name
         FROM nutrients ORDER BY category, name`,
      )
      .all() as {
      slug: string;
      name: string;
      unit: string;
      category: string | null;
      rdi_value: number | null;
      rdi_source_name: string | null;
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
  "Set the current user's diet, allergies, quick_easy flag, disliked ingredients, notes, gender, body weight (kg), and/or timezone (IANA name, e.g. 'Europe/Oslo' — used to determine 'today'). Pass only the fields you want to change; omit fields to leave them as-is.",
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
      gender: { type: "string", enum: ["male", "female", "other"], description: "Used to inform sex-specific RDI context." },
      weight_kg: { type: "number", description: "Body weight in kg. Used to scale g/kg RDIs like protein (default 0.8 g/kg/day)." },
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
  "Search the web (DuckDuckGo + Brave) for information. Use for meal ideas, nutrition facts, RDI values, or anything the specialized tools don't cover. Returns titles, URLs, and snippets.",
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
  "Fetch readable content from a web page. Use after search_web when you need the full text of a page (e.g. a nutrition article or recipe). Returns the page title and text content (truncated to ~8000 chars).",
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

const suggest_meals = asTool(
  "suggest_meals",
  "Suggest meals that cover the user's current nutrient gaps. Reads today's gaps, finds stored ingredients whose nutrients overlap the deficits, searches the web for meal ideas using those ingredients, and returns 1-3 candidates with reasoning. Respects diet/allergies/dislikes. Call get_nutrition_gaps first (or pass gaps yourself) — this tool also calls it if gaps are omitted.",
  {
    type: "object",
    properties: {
      date: { type: "string", description: "YYYY-MM-DD, default today (UTC)." },
    },
    additionalProperties: false,
  },
  async (args, ctx) => {
    const prefs = getPreferences(ctx.userId);
    const today = date(args.date) ?? todayInTimezone(prefs.timezone);
    const gapsResult = nutritionGaps(ctx.userId, today, 80, prefs.weight_kg, prefs.gender);
    if (gapsResult.gaps.length === 0) {
      return {
        suggestions: [],
        reason: gapsResult.has_rdi
          ? "All tracked nutrients are above 80% RDI today — no gaps to fill."
          : "No RDI values populated yet. Call lookup_nutrient_rdi for common nutrients first, then try again.",
      };
    }
    const topGaps = gapsResult.gaps.slice(0, 5);
    const gapSlugs = topGaps.map((g) => g.slug);

    // Find stored ingredients whose nutrients overlap the deficit slugs.
    const db = getDb();
    const placeholders = gapSlugs.map(() => "?").join(",");
    const candidates = (
      db
        .prepare(
          `SELECT DISTINCT i.id, i.name
           FROM ingredients i
           JOIN ingredient_nutrients in_n ON in_n.ingredient_id = i.id
           WHERE in_n.nutrient_slug IN (${placeholders})
           ORDER BY i.name
           LIMIT 15`,
        )
        .all(...gapSlugs) as { id: number; name: string }[]
    ).map((c) => c.name);

    // User preferences for filtering / search context (already fetched above
    // as `prefs` — diet/allergies/dislikes/quick_easy fields overlap).
    const dietLine = prefs.diet ? `Diet: ${prefs.diet}.` : "";
    const allergyLine = prefs.allergies ? `Avoid: ${prefs.allergies}.` : "";
    const dislikeLine = prefs.disliked_ingredients ? `Dislikes: ${prefs.disliked_ingredients}.` : "";
    const easyLine = prefs.quick_easy ? "Prefers quick & easy." : "";
    const prefCtx = [dietLine, allergyLine, dislikeLine, easyLine].filter(Boolean).join(" ");

    // Pick 1-2 candidate ingredients and search for meal ideas.
    const picks = candidates.slice(0, 2);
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
            reasoning: `Covers ${topGaps.map((g) => g.name).join(", ")} via ${ing}. ` +
              `Source: ${top.url}`,
          });
        }
      } catch {
        // skip this candidate
      }
      if (suggestions.length >= 3) break;
    }

    if (suggestions.length === 0 && candidates.length === 0) {
      return {
        suggestions: [],
        reason: `Gaps today: ${topGaps.map((g) => g.name).join(", ")}. No stored ingredients cover these yet — log meals with ingredients rich in these nutrients, or call lookup_ingredient to fetch some.`,
      };
    }

    return {
      date: today,
      gaps: topGaps.map((g) => ({ name: g.name, pct: g.pct, deficit: g.deficit, unit: g.unit })),
      candidates_considered: candidates,
      suggestions,
    };
  },
);

// ---- registry ----

const ALL_TOOLS: ToolDef[] = [
  get_user_preferences,
  get_user_location,
  get_nutrition_summary,
  get_nutrition_gaps,
  list_meals,
  add_meal,
  update_meal,
  delete_meal,
  lookup_ingredient,
  search_ingredients,
  get_ingredient,
  update_ingredient_nutrition,
  list_nutrients,
  lookup_nutrient_rdi,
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
