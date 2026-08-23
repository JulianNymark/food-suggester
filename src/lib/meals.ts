import { getDb } from "@/lib/db";
import { callForJson } from "@/lib/llm";
import {
  getIngredientByName,
  getIngredientById,
  lookupIngredient,
  storeIngredientByFdcId,
  storeFromFineli,
  enrichWithFineli,
  LookupError,
  type StoredIngredient,
} from "@/lib/ingredients";
import { searchFoodCandidates, type FoodCandidate } from "@/lib/usda";
import { searchFineliFoodCandidates, type FineliFoodCandidate } from "@/lib/fineli";
import { ensureIcon } from "@/lib/icons";
import { log } from "@/lib/log";
import { todayInTimezone, isoNow, dateInTimezone } from "@/lib/time";
import { getPreferences, estimateTdee, type Gender, type UserPreferences } from "@/lib/preferences";

// ---- types ----

export type MealItem = {
  id: number;
  meal_id: number;
  ingredient_id: number;
  ingredient_name: string;
  grams: number;
  portion_text: string | null;
};

export type Meal = {
  id: number;
  user_id: number;
  description: string;
  eaten_at: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
  items: MealItem[];
};

export type NutrientTotal = {
  slug: string;
  name: string;
  unit: string;
  category: string | null;
  amount: number;
  rdi_value: number | null; // effective daily RDI, already scaled to body weight / TDEE if per-kg or AMDR-based
  rdi_per_kg_value: number | null; // raw g/kg-bodyweight coefficient, present when rdi_value was scaled that way
  rdi_pct_kcal_min: number | null; // AMDR low bound (% of calories), present when rdi_value was scaled from TDEE
  rdi_pct_kcal_max: number | null; // AMDR high bound (% of calories)
  rdi_kind: "target" | "ceiling"; // target: over 100% is fine/good. ceiling: over 100% is the concern (color the bar toward red).
  rdi_ceiling_hard_pct: number | null; // ceiling only: %RDI for a fully-red bar. null = generic default.
  rdi_ceiling_soft_pct: number | null; // ceiling only: %RDI at which the green→red gradient starts. null = generic default (100).
  storage_days: number | null; // body storage duration in days; drives rolling-average gap computation. null = unknown (treated as 1 = today only).
  gap_suppressed: boolean; // true = never flag as gap (data sources don't report it for most foods — a gap would be a data artifact)
  pct: number | null; // null when RDI unknown
};

export type DaySummary = {
  date: string;
  meal_count: number;
  tdee_kcal: number; // estimated TDEE used for this summary's energy RDI + AMDR macro targets
  nutrients: NutrientTotal[];
};

export type BreakdownItem = {
  ingredient_name: string;
  grams: number;
  portion_text: string;
};

export type BreakdownCandidate = {
  ingredient_name: string;
  grams: number;
  portion_text: string;
  db_match: { id: number; name: string; source: string | null } | null;
  usda_candidates: FoodCandidate[];
  fineli_candidates: FineliFoodCandidate[];
};

// ---- helpers ----

function rowToMeal(row: {
  id: number;
  user_id: number;
  description: string;
  eaten_at: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
}): Meal {
  const db = getDb();
  const items = db
    .prepare(
      `SELECT mi.id, mi.meal_id, mi.ingredient_id, i.name AS ingredient_name,
              mi.grams, mi.portion_text
       FROM meal_items mi
       JOIN ingredients i ON i.id = mi.ingredient_id
       WHERE mi.meal_id = ?
       ORDER BY mi.id`,
    )
    .all(row.id) as MealItem[];
  return { ...row, items };
}

// Get or create an ingredient row for a breakdown item. Tries the DB, then
// USDA lookup. If USDA misses, creates a stub so the meal still stores — the
// agent (or user) can refresh it later. Never throws for a missing ingredient.
async function ensureIngredient(name: string, userId?: number | null): Promise<number> {
  const existing = getIngredientByName(name);
  if (existing) {
    // Pre-warm the ingredient's canonical icon — the resolve paths below
    // fire ensureIcon, but this fast path skipped it, so long-standing
    // ingredients sat icon-less until they surfaced as a chip.
    void ensureIcon(existing.id, existing.name, userId);
    return existing.id;
  }
  try {
    const fresh = await lookupIngredient(name, userId);
    return fresh.id;
  } catch (e) {
    if (e instanceof LookupError) {
      // USDA miss — store a stub so the meal still records. Source marks it
      // as unresolved; the agent can refresh it via refresh_ingredient.
      const db = getDb();
      const info = db
        .prepare(
          `INSERT OR IGNORE INTO ingredients (name, source, last_verified_at)
           VALUES (?, 'unresolved', NULL)`,
        )
        .run(name) as { lastInsertRowid: number | bigint };
      const row = getIngredientByName(name);
      return row?.id ?? Number(info.lastInsertRowid);
    }
    throw e;
  }
}

// ---- breakdown_meal (LLM-only, no storage) ----

const BREAKDOWN_TOOL = {
  name: "record_breakdown",
  description:
    "Record the ingredient breakdown of a meal. Call this exactly once with every distinct ingredient and an estimated weight in grams.",
  schema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        description: "One entry per distinct ingredient in the meal.",
        items: {
          type: "object",
          properties: {
            ingredient_name: {
              type: "string",
              description:
                "Generic ingredient name a nutrition database would recognize, e.g. 'chickpeas' (not 'chana'), 'chicken breast' (not 'the meat').",
            },
            grams: {
              type: "number",
              description: "Estimated weight in grams for this ingredient in this meal.",
            },
            portion_text: {
              type: "string",
              description: "The user's original phrasing for this ingredient's portion, e.g. 'largeish portion', 'about a cup'. Empty string if none.",
            },
          },
          required: ["ingredient_name", "grams", "portion_text"],
          additionalProperties: false,
        },
      },
    },
    required: ["items"],
    additionalProperties: false,
  },
};

const BREAKDOWN_SYSTEM = `You break a meal description into its individual ingredients with estimated gram weights.

Rules:
- Use generic ingredient names that a nutrition database (USDA FoodData Central) would recognize. "chana masala" → chickpeas, onion, tomato, etc. "a slice of toast" → bread. "the meat" → chicken breast (or whatever the description implies).
- BRANDED / PACKAGED PRODUCTS: do NOT decompose a named branded product into its constituents. A "bag of Reese's Pieces", "a Snickers bar", "a can of Coke", "a bag of Doritos" are each ONE ingredient — keep the product name as-is (e.g. "Reese's Pieces", "Snickers", "Coca-Cola", "Doritos"). The nutrition database has the exact product as a single entry; splitting it into "peanut butter, sugar, chocolate" loses the accurate per-product nutrition and double-counts. Only decompose dishes/meals made from separate ingredients (a stir-fry, a sandwich, "oats with banana"), not factory-made packaged products.
- Estimate grams from the portion description. A "largeish portion" of a curry ≈ 250g of the main ingredient. A slice of bread ≈ 30g. A medium egg ≈ 50g. A typical bag of candy ≈ 40-50g. If no portion is given, use a reasonable single-serving estimate.
- Keep portion_text as the user's original phrasing for that ingredient ("largeish portion", "about a cup", "2 slices"). If the user gave no portion detail, use an empty string.
- One entry per distinct ingredient, not per dish.
- Do not include water, salt, or spices unless the description explicitly mentions them in meaningful quantity.
- Call the record_breakdown tool exactly once.`;

export async function breakdownMeal(description: string, userId?: number | null): Promise<BreakdownItem[]> {
  log.info("breakdown.start", { description: description.slice(0, 120) });
  // Surface already-stored ingredient names so the breakdown reuses EXACT
  // names (case-sensitive) instead of coining a variant the lookup then
  // misses — e.g. pre-stored "snickers bar" vs a breakdown "Snickers" would
  // bypass the disambiguated ingredient and fall back to a wrong USDA hit.
  // Capped to keep the prompt bounded; recent ingredients matter most.
  const db = getDb();
  const storedNames = (
    db
      .prepare(`SELECT name FROM ingredients ORDER BY id DESC LIMIT 200`)
      .all() as { name: string }[]
  ).map((r) => r.name);
  const storedLine =
    storedNames.length > 0
      ? `\n- The following ingredients are already in the database. If the meal contains any of these, use the EXACT name shown (case-sensitive) so it reuses the stored nutrition instead of creating a duplicate: ${storedNames.map((n) => `"${n}"`).join(", ")}.`
      : "";
  const result = await callForJson<{ items: BreakdownItem[] }>(
    [
      { role: "system", content: BREAKDOWN_SYSTEM + storedLine },
      { role: "user", content: description },
    ],
    BREAKDOWN_TOOL,
    { temperature: 0.2, maxTokens: 1500, tag: "breakdown", userId },
  );
  const items = (result.items ?? [])
    .map((it) => ({
      ingredient_name: String(it.ingredient_name ?? "").trim(),
      grams: Math.max(0, Number(it.grams) || 0),
      portion_text: String(it.portion_text ?? "").trim(),
    }))
    .filter((it) => it.ingredient_name && it.grams > 0);
  if (items.length === 0) {
    log.warn("breakdown.empty", { description: description.slice(0, 120) });
    throw new MealError(
      "ambiguous_portion",
      `Couldn't break "${description}" into ingredients. Try describing it more concretely (e.g. "a bowl of rice and lentils").`,
    );
  }
  log.info("breakdown.ok", { items: items.length, names: items.map((i) => i.ingredient_name) });
  return items;
}

// Break down a meal AND search both USDA + Fineli for each ingredient,
// returning candidates so the agent can pick the best match. Does NOT store
// anything — the agent picks candidates, then calls add_meal with its choices.
export async function breakdownMealWithCandidates(
  description: string,
  userId?: number | null,
): Promise<BreakdownCandidate[]> {
  const items = await breakdownMeal(description, userId);
  return Promise.all(items.map((item) => attachCandidates(item)));
}

// Attach db_match + USDA + Fineli candidates to a pre-broken-down item.
// Shared by the agent's breakdownMealWithCandidates (text → LLM breakdown)
// and the photo flow (vision model → items). Lets the user correct a
// mismatch by picking a different candidate before logging.
export async function attachCandidates(item: {
  ingredient_name: string;
  grams: number;
  portion_text: string;
}): Promise<BreakdownCandidate> {
  const existing = getIngredientByName(item.ingredient_name);
  const dbMatch = existing
    ? { id: existing.id, name: existing.name, source: existing.source }
    : null;
  const [usda, fineli] = await Promise.all([
    searchFoodCandidates(item.ingredient_name, { pageSize: 5 }).catch(() => []),
    Promise.resolve(searchFineliFoodCandidates(item.ingredient_name, 5)),
  ]);
  return {
    ingredient_name: item.ingredient_name,
    grams: item.grams,
    portion_text: item.portion_text,
    db_match: dbMatch,
    usda_candidates: usda,
    fineli_candidates: fineli,
  };
}

// ---- add_meal ----

export type AddMealInput = {
  description: string;
  eaten_at?: string; // ISO-8601; defaults to now
  notes?: string;
};

export async function addMeal(
  userId: number,
  input: AddMealInput,
): Promise<Meal> {
  const description = input.description.trim();
  if (!description) throw new MealError("bad_request", "description required");

  const breakdown = await breakdownMeal(description, userId);

  const db = getDb();
  const eatenAt = input.eaten_at || isoNow();
  const notes = input.notes ?? null;
  const prefs = getPreferences(userId);
  const localDate = dateInTimezone(new Date(eatenAt), prefs.timezone);

  // ensureIngredient is async (USDA fetch). Resolve all first, then the
  // transaction just inserts with the resolved ids.
  const resolved = await Promise.all(
    breakdown.map(async (item) => {
      log.info("add_meal.ingredient_resolve", {
        name: item.ingredient_name,
        grams: item.grams,
      });
      const ingredient_id = await ensureIngredient(item.ingredient_name, userId);
      log.info("add_meal.ingredient_resolved", {
        name: item.ingredient_name,
        ingredient_id,
      });
      return { ...item, ingredient_id };
    }),
  );

  const mealId = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO meals (user_id, description, eaten_at, local_date, notes)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(userId, description, eatenAt, localDate, notes) as {
      lastInsertRowid: number | bigint;
    };
    const id = Number(info.lastInsertRowid);
    for (const item of resolved) {
      db.prepare(
        `INSERT INTO meal_items (meal_id, ingredient_id, grams, portion_text)
         VALUES (?, ?, ?, ?)`,
      ).run(id, item.ingredient_id, item.grams, item.portion_text || null);
    }
    return id;
  })();

  const meal = getMeal(userId, mealId);
  if (!meal) throw new MealError("internal", "meal vanished after insert");
  return meal;
}

export type MealItemInput = {
  ingredient_name: string;
  grams: number;
  portion_text?: string;
  fdc_id?: number;
  fineli_food_id?: number;
};

export async function addMealFromItems(
  userId: number,
  description: string,
  items: MealItemInput[],
  opts: { eaten_at?: string; notes?: string } = {},
): Promise<Meal> {
  if (!description.trim()) throw new MealError("bad_request", "description required");
  if (items.length === 0) throw new MealError("bad_request", "items required (use breakdown_meal first)");

  const eatenAt = opts.eaten_at || isoNow();
  const notes = opts.notes ?? null;
  const prefs = getPreferences(userId);
  const localDate = dateInTimezone(new Date(eatenAt), prefs.timezone);

  const resolved = await Promise.all(
    items.map(async (item) => {
      log.info("add_meal.ingredient_resolve", {
        name: item.ingredient_name,
        grams: item.grams,
        fdc_id: item.fdc_id,
        fineli_food_id: item.fineli_food_id,
      });
      const existing = getIngredientByName(item.ingredient_name);
      let ingredient: StoredIngredient;
      if (existing) {
        ingredient = existing;
        // Pre-warm the canonical ingredient icon (the store/enrich paths
        // below fire ensureIcon; this reuse fast path didn't).
        void ensureIcon(existing.id, existing.name, userId);
        if (item.fdc_id) {
          ingredient = await storeIngredientByFdcId(item.ingredient_name, item.fdc_id, userId);
        }
        if (item.fineli_food_id) {
          await enrichWithFineli(ingredient.id, item.ingredient_name, userId, item.fineli_food_id);
          ingredient = getIngredientById(ingredient.id)!;
        }
      } else {
        if (item.fdc_id) {
          ingredient = await storeIngredientByFdcId(item.ingredient_name, item.fdc_id, userId);
          if (item.fineli_food_id) {
            await enrichWithFineli(ingredient.id, item.ingredient_name, userId, item.fineli_food_id);
            ingredient = getIngredientById(ingredient.id)!;
          }
        } else if (item.fineli_food_id) {
          ingredient = await storeFromFineli(item.ingredient_name, item.fineli_food_id, userId);
        } else {
          ingredient = await lookupIngredient(item.ingredient_name, userId);
          if (item.fineli_food_id) {
            await enrichWithFineli(ingredient.id, item.ingredient_name, userId, item.fineli_food_id);
            ingredient = getIngredientById(ingredient.id)!;
          }
        }
      }
      log.info("add_meal.ingredient_resolved", {
        name: item.ingredient_name,
        ingredient_id: ingredient.id,
      });
      return { ...item, ingredient_id: ingredient.id };
    }),
  );

  const db = getDb();
  const mealId = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO meals (user_id, description, eaten_at, local_date, notes)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(userId, description, eatenAt, localDate, notes) as {
      lastInsertRowid: number | bigint;
    };
    const id = Number(info.lastInsertRowid);
    for (const item of resolved) {
      db.prepare(
        `INSERT INTO meal_items (meal_id, ingredient_id, grams, portion_text)
         VALUES (?, ?, ?, ?)`,
      ).run(id, item.ingredient_id, item.grams, item.portion_text || null);
    }
    return id;
  })();

  const meal = getMeal(userId, mealId);
  if (!meal) throw new MealError("internal", "meal vanished after insert");
  return meal;
}

export function listMeals(
  userId: number,
  opts: { date_from?: string; date_to?: string } = {},
): Meal[] {
  const db = getDb();
  let sql = `SELECT id, user_id, description, eaten_at, notes, created_at, updated_at
             FROM meals WHERE user_id = ?`;
  const args: (string | number)[] = [userId];
  if (opts.date_from) {
    sql += ` AND eaten_at >= ?`;
    args.push(opts.date_from);
  }
  if (opts.date_to) {
    sql += ` AND eaten_at < ?`;
    args.push(opts.date_to);
  }
  sql += ` ORDER BY eaten_at DESC LIMIT 200`;
  const rows = db.prepare(sql).all(...args) as {
    id: number;
    user_id: number;
    description: string;
    eaten_at: string;
    notes: string | null;
    created_at: string;
    updated_at: string;
  }[];
  return rows.map(rowToMeal);
}

export function getMeal(userId: number, mealId: number): Meal | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT id, user_id, description, eaten_at, notes, created_at, updated_at
       FROM meals WHERE id = ? AND user_id = ?`,
    )
    .get(mealId, userId) as
    | {
        id: number;
        user_id: number;
        description: string;
        eaten_at: string;
        notes: string | null;
        created_at: string;
        updated_at: string;
      }
    | undefined;
  return row ? rowToMeal(row) : null;
}

export function updateMeal(
  userId: number,
  mealId: number,
  patch: { description?: string; eaten_at?: string; notes?: string | null },
): Meal {
  const existing = getMeal(userId, mealId);
  if (!existing)
    throw new MealError("not_found", "meal not found", "list_meals");
  const db = getDb();
  const description = patch.description?.trim() || existing.description;
  const eatenAt = patch.eaten_at || existing.eaten_at;
  const notes = patch.notes === undefined ? existing.notes : patch.notes;
  const prefs = getPreferences(userId);
  const localDate = dateInTimezone(new Date(eatenAt), prefs.timezone);
  db.prepare(
    `UPDATE meals SET description = ?, eaten_at = ?, local_date = ?, notes = ?,
                       updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
     WHERE id = ? AND user_id = ?`,
  ).run(description, eatenAt, localDate, notes, mealId, userId);
  return getMeal(userId, mealId)!;
}

export function deleteMeal(userId: number, mealId: number): void {
  const db = getDb();
  const info = db
    .prepare(`DELETE FROM meals WHERE id = ? AND user_id = ?`)
    .run(mealId, userId);
  if (info.changes === 0)
    throw new MealError("not_found", "meal not found", "list_meals");
}

// Re-log a prior meal as a fresh entry for today: copies the source meal's
// description + items (ingredient_id, grams, portion_text verbatim) onto a
// new meals row with eaten_at=now. Used by the suggestion-chip "tap a meal
// you've had before" flow — gives exact portions, no LLM round-trip. Source
// must belong to the caller; not_found if missing or owned by another user.
export function replayMeal(userId: number, sourceMealId: number): Meal {
  const source = getMeal(userId, sourceMealId);
  if (!source)
    throw new MealError("not_found", "meal not found", "list_meals");
  if (source.items.length === 0)
    throw new MealError("bad_request", "source meal has no items");
  const db = getDb();
  const eatenAt = isoNow();
  const prefs = getPreferences(userId);
  const localDate = dateInTimezone(new Date(eatenAt), prefs.timezone);
  const newId = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO meals (user_id, description, eaten_at, local_date, notes)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(userId, source.description, eatenAt, localDate, source.notes) as {
      lastInsertRowid: number | bigint;
    };
    const id = Number(info.lastInsertRowid);
    const ins = db.prepare(
      `INSERT INTO meal_items (meal_id, ingredient_id, grams, portion_text)
       VALUES (?, ?, ?, ?)`,
    );
    for (const it of source.items)
      ins.run(id, it.ingredient_id, it.grams, it.portion_text);
    return id;
  })();
  const meal = getMeal(userId, newId);
  if (!meal) throw new MealError("internal", "meal vanished after insert");
  return meal;
}

// ---- nutrition summary for a day ----

const RDI_COLUMNS = `n.rdi_value AS rdi_value,
              n.rdi_per_kg_value AS rdi_per_kg_value,
              n.rdi_value_male AS rdi_value_male,
              n.rdi_value_female AS rdi_value_female,
              n.rdi_pct_kcal_min AS rdi_pct_kcal_min,
              n.rdi_pct_kcal_max AS rdi_pct_kcal_max,
              n.rdi_kind AS rdi_kind,
              n.rdi_ceiling_hard_pct AS rdi_ceiling_hard_pct,
              n.rdi_ceiling_soft_pct AS rdi_ceiling_soft_pct,
              n.storage_days AS storage_days,
              n.gap_suppressed AS gap_suppressed`;

export type RdiRow = {
  slug: string;
  rdi_value: number | null;
  rdi_per_kg_value: number | null;
  rdi_value_male: number | null;
  rdi_value_female: number | null;
  rdi_pct_kcal_min: number | null;
  rdi_pct_kcal_max: number | null;
  rdi_kind: "target" | "ceiling";
  rdi_ceiling_hard_pct: number | null;
  rdi_ceiling_soft_pct: number | null;
  storage_days: number | null;
  gap_suppressed: number | null;
};

// Macros whose DRI is expressed as a % of daily calories (AMDR) rather than
// a flat gram target — used to convert rdi_pct_kcal_* into grams via TDEE.
const KCAL_PER_GRAM: Record<string, number> = { carbohydrate: 4, fat: 9, protein: 4 };

// Resolve the daily RDI to compare against. Precedence:
//   1. "energy" is always the user's own estimated TDEE — a flat
//      2000kcal label reference isn't a personalized calorie target.
//   2. per-kg-bodyweight coefficient (e.g. protein 0.8 g/kg) × weight —
//      an established flat-per-kg RDA takes priority over the broader
//      AMDR % range for the same nutrient (protein has both).
//   3. AMDR (% of calories) converted to grams via TDEE — the correct DRI
//      form for carbs/fat (and protein, when no per-kg value is stored).
//   4. gender-specific target (male/female) when the user set that gender
//   5. general-adult / average rdi_value (fallback for "other"/unset)
export function effectiveRdi(row: RdiRow, profile: { weightKg: number; gender?: Gender | null; tdeeKcal: number }): number | null {
  if (row.slug === "energy") return profile.tdeeKcal;
  if (row.rdi_per_kg_value != null && row.rdi_per_kg_value > 0) {
    return Math.round(row.rdi_per_kg_value * profile.weightKg * 10) / 10;
  }
  const kcalPerGram = KCAL_PER_GRAM[row.slug];
  if (row.rdi_pct_kcal_min != null && row.rdi_pct_kcal_max != null && kcalPerGram) {
    const midPct = (row.rdi_pct_kcal_min + row.rdi_pct_kcal_max) / 2;
    return Math.round((profile.tdeeKcal * (midPct / 100)) / kcalPerGram * 10) / 10;
  }
  if (profile.gender === "male" && row.rdi_value_male != null && row.rdi_value_male > 0) return row.rdi_value_male;
  if (profile.gender === "female" && row.rdi_value_female != null && row.rdi_value_female > 0) return row.rdi_value_female;
  if (row.rdi_value != null && row.rdi_value > 0) return row.rdi_value;
  return null;
}

export function nutritionSummary(
  userId: number,
  date: string = todayInTimezone(),
  prefs: UserPreferences,
): DaySummary {
  const db = getDb();
  const profile = { weightKg: prefs.weight_kg, gender: prefs.gender, tdeeKcal: estimateTdee(prefs) };
  // Sum amount_per_100g * grams/100 across all meal_items of meals eaten on
  // `date` (the local_date column — the calendar date in the user's own
  // timezone, precomputed at insert time).
  const rows = db
    .prepare(
      `SELECT in_n.nutrient_slug AS slug,
              n.name AS name,
              n.unit AS unit,
              n.category AS category,
              ${RDI_COLUMNS},
              SUM(in_n.amount_per_100g * mi.grams / 100.0) AS amount
       FROM meals m
       JOIN meal_items mi ON mi.meal_id = m.id
       JOIN ingredient_nutrients in_n ON in_n.ingredient_id = mi.ingredient_id
       LEFT JOIN nutrients n ON n.slug = in_n.nutrient_slug
       WHERE m.user_id = ? AND m.local_date = ?
       GROUP BY in_n.nutrient_slug
       ORDER BY n.category, n.name`,
    )
    .all(userId, date) as (RdiRow & { name: string | null; unit: string; category: string | null; amount: number })[];

  const mealCount = (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM meals
         WHERE user_id = ? AND local_date = ?`,
      )
      .get(userId, date) as { c: number }
  ).c;

  const nutrients: NutrientTotal[] = rows.map((r) => {
    const rdi = effectiveRdi(r, profile);
    return {
      slug: r.slug,
      name: r.name ?? r.slug,
      unit: r.unit,
      category: r.category,
      amount: Math.round(r.amount * 1000) / 1000,
      rdi_value: rdi,
      rdi_per_kg_value: r.rdi_per_kg_value,
      rdi_pct_kcal_min: r.rdi_pct_kcal_min,
      rdi_pct_kcal_max: r.rdi_pct_kcal_max,
      rdi_kind: r.rdi_kind ?? "target",
      rdi_ceiling_hard_pct: r.rdi_ceiling_hard_pct ?? null,
      rdi_ceiling_soft_pct: r.rdi_ceiling_soft_pct ?? null,
      storage_days: r.storage_days ?? null,
      gap_suppressed: !!r.gap_suppressed,
      pct: rdi != null ? Math.round((r.amount / rdi) * 1000) / 10 : null,
    };
  });

  return { date, meal_count: mealCount, tdee_kcal: profile.tdeeKcal, nutrients: backfillMacros(nutrients, profile) };
}

// Backfill macro nutrients that have no ingredient data for this meal/day.
// Whole foods (fruit, oats, ...) report 0g added sugar per USDA, and the
// import path skips amount<=0 rows — so a meal of only whole fruit would
// otherwise have no `added_sugars` row at all, and the headline "Added
// sugars" macro would silently vanish from the macro list. Keep the list
// stable: every macro-tree nutrient always appears, at 0% when absent,
// rather than dropping out and looking like the metric doesn't exist.
// "sugars" (total) is NOT backfilled — it has no RDI and lives in the
// "other" group; it only appears when an ingredient actually contributed.
function backfillMacros(
  rows: NutrientTotal[],
  profile: { weightKg: number; gender?: Gender | null; tdeeKcal: number },
): NutrientTotal[] {
  const db = getDb();
  const macros = db
    .prepare(
      `SELECT n.slug, n.name, n.unit, n.category, ${RDI_COLUMNS}
       FROM nutrients n
       WHERE n.category = 'macro'
         AND n.slug NOT IN (SELECT source_slug FROM nutrient_overlaps)`,
    )
    .all() as (RdiRow & { name: string; unit: string; category: string })[];
  const have = new Set(rows.map((r) => r.slug));
  for (const m of macros) {
    if (have.has(m.slug)) continue;
    const rdi = effectiveRdi(m, profile);
    rows.push({
      slug: m.slug,
      name: m.name,
      unit: m.unit,
      category: m.category,
      amount: 0,
      rdi_value: rdi,
      rdi_per_kg_value: m.rdi_per_kg_value,
      rdi_pct_kcal_min: m.rdi_pct_kcal_min,
      rdi_pct_kcal_max: m.rdi_pct_kcal_max,
      rdi_kind: m.rdi_kind ?? "target",
      rdi_ceiling_hard_pct: m.rdi_ceiling_hard_pct ?? null,
      rdi_ceiling_soft_pct: m.rdi_ceiling_soft_pct ?? null,
      storage_days: m.storage_days ?? null,
      gap_suppressed: !!m.gap_suppressed,
      pct: rdi != null ? 0 : null,
    });
  }
  return rows;
}

// ---- gaps: target nutrients, macros first, ceilings separated ----

export type NutrientGap = {
  slug: string;
  name: string;
  unit: string;
  category: string | null;
  amount: number;          // today's intake
  rdi_value: number;
  pct: number;             // today's % RDI
  deficit: number;         // rdi - amount (positive = short, negative = over)
  rdi_kind: "target" | "ceiling";
  // Rolling-average trend over the nutrient's body-storage window. For
  // macros (storage_days=1) these equal today's values. For micros with
  // longer storage, trend_pct is the more meaningful signal — a single
  // low day doesn't matter if the rolling average is fine.
  storage_days: number;    // body storage window in days (1 = daily need)
  trend_amount: number;    // avg daily intake over the storage window
  trend_pct: number;       // avg daily % RDI over the storage window
  trend_days: number;      // actual days in the window (may be < storage_days if tracking history is shorter)
  trend_confidence: number; // fraction of the storage window observed (trend_days / storage_days, clamped 0–1). Macros = 1 (today's value is the full picture). Low confidence means the trend is noisy and shouldn't trigger deficiency alarms yet.
};

export type NutritionGapsResult = {
  date: string;
  threshold: number;
  // All target macros first (full status, even over 100%), then under-threshold
  // target micros sorted by worst trend_pct. Ceiling nutrients are excluded —
  // being under a ceiling is good, not a gap. Macros always appear so the
  // agent sees the full macro picture regardless of whether each is technically a gap.
  gaps: NutrientGap[];
  // Under-threshold micros where we don't yet have enough tracking history to
  // trust the trend (trend_confidence < MIN_CONFIDENCE). The data is real but
  // preliminary — the agent should mention these softly ("your recent X has
  // been low, but we only have N days of data") rather than treating them as
  // confirmed gaps. Promoted to `gaps` once enough days accumulate.
  preliminary_gaps: NutrientGap[];
  // Ceiling nutrients over their soft threshold — the concern direction for
  // ceilings is over-consumption, not deficiency. Empty when nothing is over.
  ceilings: NutrientGap[];
  has_rdi: boolean;
};

// Compute the rolling-average daily intake for each nutrient slug over the
// given window (ending on `date`, inclusive). Returns a map of slug →
// { total, days, avg }. Days with no meals count as zero intake — the
// average is total / window_days, not total / days_with_meals.
function rollingAvgIntake(
  userId: number,
  endDate: string,
  windowDays: number,
): Map<string, { total: number; days: number; avg: number }> {
  const db = getDb();
  // The window is [endDate - windowDays + 1, endDate] inclusive.
  // Compute the start date by subtracting windowDays-1 days.
  const end = new Date(endDate + "T00:00:00Z");
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - (windowDays - 1));
  const startStr = start.toISOString().slice(0, 10);

  const rows = db
    .prepare(
      `SELECT in_n.nutrient_slug AS slug,
              SUM(in_n.amount_per_100g * mi.grams / 100.0) AS total
       FROM meals m
       JOIN meal_items mi ON mi.meal_id = m.id
       JOIN ingredient_nutrients in_n ON in_n.ingredient_id = mi.ingredient_id
       WHERE m.user_id = ? AND m.local_date >= ? AND m.local_date <= ?
       GROUP BY in_n.nutrient_slug`,
    )
    .all(userId, startStr, endDate) as { slug: string; total: number }[];

  // Find the actual number of days the user has been tracking (from first
  // meal to endDate). This caps the window for new users so a 90-day nutrient
  // doesn't show 0% avg when only 3 days of data exist.
  const firstMeal = db
    .prepare(
      `SELECT MIN(local_date) AS first_date FROM meals WHERE user_id = ? AND local_date <= ?`,
    )
    .get(userId, endDate) as { first_date: string | null };

  let effectiveDays = windowDays;
  if (firstMeal.first_date) {
    const first = new Date(firstMeal.first_date + "T00:00:00Z");
    const trackingDays = Math.floor((end.getTime() - first.getTime()) / (1000 * 60 * 60 * 24)) + 1;
    effectiveDays = Math.max(1, Math.min(windowDays, trackingDays));
  }

  const result = new Map<string, { total: number; days: number; avg: number }>();
  for (const r of rows) {
    result.set(r.slug, {
      total: r.total,
      days: effectiveDays,
      avg: r.total / effectiveDays,
    });
  }
  // Nutrients with no intake at all in the window still need an entry (avg=0).
  return result;
}

export function nutritionGaps(
  userId: number,
  date: string,
  prefs: UserPreferences,
  threshold: number = 80,
): NutritionGapsResult {
  const summary = nutritionSummary(userId, date, prefs);
  const hasRdi = summary.nutrients.some(
    (n) => n.rdi_value != null && n.rdi_value > 0,
  );

  // Collect all unique storage_days values > 1 to compute rolling averages
  // efficiently — one query per distinct window size, not one per nutrient.
  const windowSizes = new Set<number>();
  for (const n of summary.nutrients) {
    const sd = n.storage_days ?? 1;
    if (sd > 1) windowSizes.add(sd);
  }
  // Map: slug → rolling avg data. For storage_days=1 (macros, electrolytes),
  // today's values ARE the trend — no query needed.
  const trendBySlug = new Map<string, { total: number; days: number; avg: number }>();
  for (const windowDays of windowSizes) {
    const avgData = rollingAvgIntake(userId, date, windowDays);
    for (const [slug, data] of avgData) {
      // If multiple windows overlap (shouldn't — each nutrient has one
      // storage_days), last write wins. Each nutrient only reads its own.
      trendBySlug.set(slug, data);
    }
  }

  const targetMacros: NutrientGap[] = [];
  const microGaps: NutrientGap[] = [];
  const preliminaryGaps: NutrientGap[] = [];
  const ceilingsOver: NutrientGap[] = [];

  // Two gates must pass before a micro gap is treated as a real signal
  // rather than noise. A nutrient sits in preliminary_gaps (agent mentions
  // it softly, doesn't prioritize it) until BOTH are satisfied:
  //
  // 1. MIN_TREND_CONFIDENCE — at least a quarter of the storage window
  //    observed. 3 days of low iodine (storage_days=30) isn't a deficiency
  //    when the thyroid stores 2-3 months of reserves.
  // 2. MIN_TRACKING_DAYS — at least 5 absolute days of tracking history,
  //    capped at the nutrient's storage_days (so a daily-need nutrient like
  //    chloride or water isn't held back). Without this, short-storage
  //    micros (potassium=7d, thiamin=7d, vit C=14d) promote after just 2-3
  //    days via the fractional gate alone — too aggressive, since most
  //    users don't have a real deficiency, they just haven't logged enough
  //    days yet. 5 days gives a workweek of data before we start alarming.
  const MIN_TREND_CONFIDENCE = 0.25;
  const MIN_TRACKING_DAYS = 5;

  for (const n of summary.nutrients) {
    if (n.rdi_value == null || n.rdi_value <= 0 || n.pct == null) continue;
    // Suppressed nutrients (USDA/Fineli don't report them for most foods —
    // a gap would be a data artifact) are never flagged. They still show in
    // the nutrition summary with their intake + %RDI; they just never enter
    // gaps/preliminary_gaps/ceilings.
    if (n.gap_suppressed) continue;
    const storageDays = n.storage_days ?? 1;
    const trend = storageDays > 1
      ? (trendBySlug.get(n.slug) ?? { total: 0, days: storageDays, avg: 0 })
      : { total: n.amount, days: 1, avg: n.amount };
    const trendPct = Math.round((trend.avg / n.rdi_value) * 1000) / 10;
    const trendAmount = Math.round(trend.avg * 1000) / 1000;
    // Macros (storage_days=1): today's value IS the full picture → confidence 1.
    // Micros: confidence = how much of the storage window we've actually observed.
    const trendConfidence = storageDays > 1
      ? Math.min(1, Math.round((trend.days / storageDays) * 100) / 100)
      : 1;

    const gap: NutrientGap = {
      slug: n.slug,
      name: n.name,
      unit: n.unit,
      category: n.category,
      amount: n.amount,
      rdi_value: n.rdi_value,
      pct: n.pct,
      deficit: Math.round((n.rdi_value - n.amount) * 1000) / 1000,
      rdi_kind: n.rdi_kind,
      storage_days: storageDays,
      trend_amount: trendAmount,
      trend_pct: trendPct,
      trend_days: trend.days,
      trend_confidence: trendConfidence,
    };

    if (n.rdi_kind === "ceiling") {
      // Ceiling concern is over-consumption. Flag only if over the soft
      // threshold (where the bar starts reddening). Under = fine, not a gap.
      const softPct = n.rdi_ceiling_soft_pct ?? 100;
      if (n.pct >= softPct) ceilingsOver.push(gap);
      continue;
    }

    // Target nutrient.
    if (n.category === "macro") {
      // Always include all target macros — the agent needs the full macro
      // picture (even over-100% macros) to make informed suggestions.
      targetMacros.push(gap);
    } else if (trendPct < threshold) {
      // For micros, use TREND % (rolling average over storage window) as the
      // gap criterion, not today's %. A single low day doesn't matter if the
      // rolling average is fine — the body has stores to cover it.
      //
      // Confidence gate + tracking-day floor: a micro gap only promotes to
      // a real gap once we've seen enough of the storage window (≥25%) AND
      // have at least 5 days of tracking history (capped at storage_days so
      // daily-need micros like chloride aren't held back). Below either bar,
      // park it in preliminary_gaps — the agent mentions it softly, and it
      // promotes once enough days accumulate.
      const minDaysRequired = Math.min(MIN_TRACKING_DAYS, storageDays);
      if (trendConfidence >= MIN_TREND_CONFIDENCE && trend.days >= minDaysRequired) {
        microGaps.push(gap);
      } else {
        preliminaryGaps.push(gap);
      }
    }
  }

  // Macros sorted by today's pct (daily need — today's status is what matters).
  targetMacros.sort((a, b) => a.pct - b.pct);
  // Micros sorted by trend_pct (persistent gap = more concerning than a single-day miss).
  microGaps.sort((a, b) => a.trend_pct - b.trend_pct);
  // Preliminary gaps sorted by trend_pct too, then by confidence (lowest first = noisiest).
  preliminaryGaps.sort((a, b) => a.trend_pct - b.trend_pct || a.trend_confidence - b.trend_confidence);
  ceilingsOver.sort((a, b) => b.pct - a.pct); // worst over-consumption first

  return {
    date,
    threshold,
    gaps: [...targetMacros, ...microGaps],
    preliminary_gaps: preliminaryGaps,
    ceilings: ceilingsOver,
    has_rdi: hasRdi,
  };
}

// ---- per-meal nutrition (for the history page) ----

export function mealNutrition(
  userId: number,
  mealId: number,
  prefs: UserPreferences,
): NutrientTotal[] {
  const db = getDb();
  const profile = { weightKg: prefs.weight_kg, gender: prefs.gender, tdeeKcal: estimateTdee(prefs) };
  const rows = db
    .prepare(
      `SELECT in_n.nutrient_slug AS slug,
              n.name AS name,
              n.unit AS unit,
              n.category AS category,
              ${RDI_COLUMNS},
              SUM(in_n.amount_per_100g * mi.grams / 100.0) AS amount
       FROM meals m
       JOIN meal_items mi ON mi.meal_id = m.id
       JOIN ingredient_nutrients in_n ON in_n.ingredient_id = mi.ingredient_id
       LEFT JOIN nutrients n ON n.slug = in_n.nutrient_slug
       WHERE m.id = ? AND m.user_id = ?
       GROUP BY in_n.nutrient_slug
       ORDER BY n.category, n.name`,
    )
    .all(mealId, userId) as (RdiRow & { name: string | null; unit: string; category: string | null; amount: number })[];
  const nutrients: NutrientTotal[] = rows.map((r) => {
    const rdi = effectiveRdi(r, profile);
    return {
      slug: r.slug,
      name: r.name ?? r.slug,
      unit: r.unit,
      category: r.category,
      amount: Math.round(r.amount * 1000) / 1000,
      rdi_value: rdi,
      rdi_per_kg_value: r.rdi_per_kg_value,
      rdi_pct_kcal_min: r.rdi_pct_kcal_min,
      rdi_pct_kcal_max: r.rdi_pct_kcal_max,
      rdi_kind: r.rdi_kind ?? "target",
      rdi_ceiling_hard_pct: r.rdi_ceiling_hard_pct ?? null,
      rdi_ceiling_soft_pct: r.rdi_ceiling_soft_pct ?? null,
      storage_days: r.storage_days ?? null,
      gap_suppressed: !!r.gap_suppressed,
      pct: rdi != null ? Math.round((r.amount / rdi) * 1000) / 10 : null,
    };
  });
  return backfillMacros(nutrients, profile);
}

// ---- per-day nutrition for a date range (charts) ----

export type DayNutrition = {
  date: string;
  meals: number;
  nutrients: {
    slug: string;
    name: string;
    unit: string;
    category: string | null;
    amount: number;
    rdi: number | null;
    rdi_kind: "target" | "ceiling";
    rdi_ceiling_hard_pct: number | null;
    rdi_ceiling_soft_pct: number | null;
    pct: number | null;
  }[];
};

export function nutritionByDayRange(
  userId: number,
  fromDate: string,
  toDate: string,
  prefs: UserPreferences,
): DayNutrition[] {
  const db = getDb();
  const profile = { weightKg: prefs.weight_kg, gender: prefs.gender, tdeeKcal: estimateTdee(prefs) };
  const rows = db
    .prepare(
      `SELECT m.local_date AS date,
              in_n.nutrient_slug AS slug,
              n.name AS name,
              n.unit AS unit,
              n.category AS category,
              ${RDI_COLUMNS},
              SUM(in_n.amount_per_100g * mi.grams / 100.0) AS amount
       FROM meals m
       JOIN meal_items mi ON mi.meal_id = m.id
       JOIN ingredient_nutrients in_n ON in_n.ingredient_id = mi.ingredient_id
       LEFT JOIN nutrients n ON n.slug = in_n.nutrient_slug
       WHERE m.user_id = ? AND m.local_date >= ? AND m.local_date <= ?
       GROUP BY m.local_date, in_n.nutrient_slug
       ORDER BY date, n.category, n.name`,
    )
    .all(userId, fromDate, toDate) as (RdiRow & { date: string; name: string | null; unit: string; category: string | null; amount: number })[];

  const mealCounts = db
    .prepare(
      `SELECT local_date AS date, COUNT(*) AS meals
       FROM meals
       WHERE user_id = ? AND local_date >= ? AND local_date <= ?
       GROUP BY date`,
    )
    .all(userId, fromDate, toDate) as { date: string; meals: number }[];

  const mealMap = new Map(mealCounts.map((m) => [m.date, m.meals]));
  const dayMap = new Map<string, DayNutrition>();
  for (const r of rows) {
    let day = dayMap.get(r.date);
    if (!day) {
      day = { date: r.date, meals: mealMap.get(r.date) ?? 0, nutrients: [] };
      dayMap.set(r.date, day);
    }
    const rdi = effectiveRdi(r, profile);
    day.nutrients.push({
      slug: r.slug,
      name: r.name ?? r.slug,
      unit: r.unit,
      category: r.category,
      amount: Math.round(r.amount * 1000) / 1000,
      rdi,
      rdi_kind: r.rdi_kind ?? "target",
      rdi_ceiling_hard_pct: r.rdi_ceiling_hard_pct ?? null,
      rdi_ceiling_soft_pct: r.rdi_ceiling_soft_pct ?? null,
      pct: rdi != null ? Math.round((r.amount / rdi) * 1000) / 10 : null,
    });
  }
  return [...dayMap.values()].sort((a, b) => a.date.localeCompare(b.date));
}

// ---- error type ----

export class MealError extends Error {
  constructor(
    public code: string,
    message: string,
    public retryHint?: string,
  ) {
    super(message);
  }
}
