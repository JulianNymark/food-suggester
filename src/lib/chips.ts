import { getDb } from "@/lib/db";
import { nutritionGaps } from "@/lib/meals";
import { getPreferences, type UserPreferences } from "@/lib/preferences";
import { todayInTimezone } from "@/lib/time";
import { mealIconHashForItems, mealIconPendingForItems } from "@/lib/icons";

// ---- types ----

export type Chip =
  | {
      kind: "meal";
      meal_id: number;
      name: string;
      icon_url: string;
      // True while the ingredient-set meal icon is still generating
      // server-side (no hash yet, no failure cooldown). Client re-polls
      // until the hash URL appears; icon_url falls back to the ingredient
      // icon meanwhile. Always false for single-ingredient meal chips (no
      // meal icon exists for those — they use the ingredient icon, whose
      // URL is stable once it lands).
      icon_pending: boolean;
      icon_ingredient_id: number;
      // Verbatim meal description — the image-gen prompt for the meal icon
      // (not a cache key; the cache is keyed on the ingredient set).
      meal_description: string;
      // The meal's ingredient ids — the meal-icon set key + pre-warm input
      // for the chips route.
      meal_item_ids: number[];
      reason: string;
    }
  | { kind: "ingredient"; ingredient_id: number; name: string; icon_url: string; reason: string };

// A gap we want chips to cover: target nutrients with a real deficit.
type GapDef = {
  slug: string;
  name: string;
  deficit: number; // rdi - today's intake (positive = short)
};

// ---- pure helpers (unit-testable without a DB) ----

// Word-start, case-insensitive match. Used for allergy / dislike exclusion:
// "peanut" excludes "Peanut butter" and "dry roasted peanuts" (the allergen
// starts a word), but does NOT match inside "price" (the "rice" there isn't at
// a word start). A leading boundary only — no trailing boundary — so plurals
// and compound words ("ricewine") still match.
export function nameMatchesExclusion(name: string, exclusions: string[]): boolean {
  const n = name.toLowerCase();
  for (const ex of exclusions) {
    const e = ex.trim().toLowerCase();
    if (!e) continue;
    const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegex(e)}`);
    if (re.test(n)) return true;
  }
  return false;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Score one ingredient against the gap set. Returns the score and the gap
// slug that contributed the most (pre-cap) — used for the chip's "rich in X"
// reason. Pure: no DB.
export function scoreIngredient(
  ing: { id: number; name: string },
  gaps: GapDef[],
  nutrientAmounts: Map<string, number>, // slug → amount_per_100g for this ingredient
  typicalGrams: number,
): { score: number; topGapSlug: string | null } {
  if (gaps.length === 0) return { score: 0, topGapSlug: null };
  let score = 0;
  let topSlug: string | null = null;
  let topContribution = -1;
  for (const g of gaps) {
    const amt = nutrientAmounts.get(g.slug);
    if (!amt || amt <= 0 || g.deficit <= 0) continue;
    // How much of the deficit a typical portion covers, capped at 1.
    const contribution = (amt * typicalGrams) / 100 / g.deficit;
    score += Math.min(1, contribution);
    if (contribution > topContribution) {
      topContribution = contribution;
      topSlug = g.slug;
    }
  }
  return { score, topGapSlug: topSlug };
}

// Score a whole meal against the gap set. Coverage per gap = Σ (ing amt/100g ×
// grams/100) across the meal's items, capped at 1 per gap. Pure: no DB.
export function scoreMeal(
  items: { ingredient_id: number; grams: number }[],
  gaps: GapDef[],
  amounts: Map<number, Map<string, number>>, // ingredient_id → (slug → amt_per_100g)
): { score: number; topGapSlug: string | null } {
  if (gaps.length === 0 || items.length === 0)
    return { score: 0, topGapSlug: null };
  let score = 0;
  let topSlug: string | null = null;
  let topContribution = -1;
  for (const g of gaps) {
    if (g.deficit <= 0) continue;
    let coverage = 0;
    for (const it of items) {
      const amts = amounts.get(it.ingredient_id);
      const amt = amts?.get(g.slug);
      if (!amt || amt <= 0) continue;
      coverage += (amt * it.grams) / 100;
    }
    if (coverage <= 0) continue;
    const contribution = Math.min(1, coverage / g.deficit);
    score += contribution;
    if (contribution > topContribution) {
      topContribution = contribution;
      topSlug = g.slug;
    }
  }
  return { score, topGapSlug: topSlug };
}

// Circular distance between two hours on a 24h clock.
export function hourDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 24;
  return d > 12 ? 24 - d : d;
}

// ---- DB helpers ----

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function localHourInTz(isoUtc: string, tz: string): number {
  try {
    const s = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hour: "numeric",
      hour12: false,
    }).format(new Date(isoUtc));
    return Number(s) % 24;
  } catch {
    return new Date(isoUtc).getUTCHours();
  }
}

function currentHourInTz(tz: string): number {
  return localHourInTz(new Date().toISOString(), tz);
}

// ---- main selector ----

export function selectChips(
  userId: number,
  prefs?: UserPreferences,
  today?: string,
): Chip[] {
  const db = getDb();
  const p = prefs ?? getPreferences(userId);
  const date = today ?? todayInTimezone(p.timezone);

  // 1. Gaps: target nutrients with a real deficit. Skip preliminary_gaps
  //    and ceilings.
  const gapsResult = nutritionGaps(userId, date, p, 80);
  const gapDefs: GapDef[] = gapsResult.gaps
    .filter((g) => g.rdi_kind === "target" && g.deficit > 0)
    .map((g) => ({ slug: g.slug, name: g.name, deficit: g.deficit }));

  const exclusionList = [
    ...(p.allergies ? p.allergies.split(/[,;]/) : []),
    ...(p.disliked_ingredients ? p.disliked_ingredients.split(/[,;]/) : []),
  ].map((s) => s.trim()).filter(Boolean);

  // Ingredients already eaten today (variety exclusion).
  const eatenTodayIds = new Set(
    (db
      .prepare(
        `SELECT DISTINCT mi.ingredient_id FROM meal_items mi
           JOIN meals m ON m.id = mi.meal_id
          WHERE m.user_id = ? AND m.local_date = ?`,
      )
      .all(userId, date) as { ingredient_id: number }[]
    ).map((r) => r.ingredient_id),
  );

  // 2. Past meals of this user. Meal-chips (exact replay) are the primary
  //    surface — repeat-eating is the best predictor of what a user will
  //    eat next. We group meal_items back into meal rows here.
  type PastMeal = {
    id: number;
    description: string;
    eaten_at: string;
    item_strings: string[];
    items: { ingredient_id: number; ingredient_name: string; grams: number }[];
  };
  const mealRows = db
    .prepare(
      `SELECT m.id AS meal_id, m.description, m.eaten_at,
              mi.ingredient_id, i.name AS ingredient_name, mi.grams
         FROM meals m
         JOIN meal_items mi ON mi.meal_id = m.id
         JOIN ingredients i ON i.id = mi.ingredient_id
        WHERE m.user_id = ?
        ORDER BY m.eaten_at DESC, mi.id`,
    )
    .all(userId) as {
    meal_id: number;
    description: string;
    eaten_at: string;
    ingredient_id: number;
    ingredient_name: string;
    grams: number;
  }[];
  const mealById = new Map<number, PastMeal>();
  for (const r of mealRows) {
    let m = mealById.get(r.meal_id);
    if (!m) {
      m = {
        id: r.meal_id,
        description: r.description,
        eaten_at: r.eaten_at,
        item_strings: [],
        items: [],
      };
      mealById.set(r.meal_id, m);
    }
    m.items.push({
      ingredient_id: r.ingredient_id,
      ingredient_name: r.ingredient_name,
      grams: r.grams,
    });
    m.item_strings.push(`${r.ingredient_name} (${Math.round(r.grams)}g)`);
  }

  // 3. Batch-fetch the ingredient_nutrients rows we need for meal scoring:
  //    only the gap slugs, only the ingredient_ids that appear in past meals.
  const mealIngredientIds = new Set<number>();
  for (const m of mealById.values())
    for (const it of m.items) mealIngredientIds.add(it.ingredient_id);
  const amtByIng = new Map<number, Map<string, number>>();
  if (mealIngredientIds.size > 0 && gapDefs.length > 0) {
    const ingPh = [...mealIngredientIds].map(() => "?").join(",");
    const gapPh = gapDefs.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT ingredient_id, nutrient_slug, amount_per_100g
           FROM ingredient_nutrients
          WHERE ingredient_id IN (${ingPh}) AND nutrient_slug IN (${gapPh})`,
      )
      .all(...mealIngredientIds, ...gapDefs.map((g) => g.slug)) as {
      ingredient_id: number;
      nutrient_slug: string;
      amount_per_100g: number;
    }[];
    for (const r of rows) {
      let m = amtByIng.get(r.ingredient_id);
      if (!m) {
        m = new Map();
        amtByIng.set(r.ingredient_id, m);
      }
      m.set(r.nutrient_slug, r.amount_per_100g);
    }
  }

  const nowHour = currentHourInTz(p.timezone);
  type Scored = {
    kind: "meal" | "ingredient";
    id: number;
    name: string;
    score: number;
    topGapSlug: string | null;
    iconIngId: number;
  };
  const scored: Scored[] = [];

  // 4. Score past meals. A meal is eligible when no item matches an
  //    exclusion, and not every item was already eaten today (variety). A
  //    small bonus on top of gap-coverage rewards repeat-eating; with no
  //    gaps, past meals still surface via a base score so they win over the
  //    raw-ingredient fallback.
  for (const m of mealById.values()) {
    if (m.items.some((it) => nameMatchesExclusion(it.ingredient_name, exclusionList)))
      continue;
    if (m.items.every((it) => eatenTodayIds.has(it.ingredient_id))) continue;

    let { score, topGapSlug } = scoreMeal(m.items, gapDefs, amtByIng);
    if (score > 0) score *= 1.15; // repeat-eating bonus when it also fills a gap
    let boost = 1;
    const mealHour = localHourInTz(m.eaten_at, p.timezone);
    if (hourDistance(nowHour, mealHour) <= 2) boost = 1.25;
    if (gapDefs.length === 0) score = 1 * boost; // no gaps → past meals lead
    score *= boost;

    // Icon ingredient: the meal_item contributing the most to the top gap.
    // Falls back to the first item when there's no gap hierarchy.
    let iconIngId = m.items[0].ingredient_id;
    if (topGapSlug) {
      let best = -1;
      for (const it of m.items) {
        const amt = amtByIng.get(it.ingredient_id)?.get(topGapSlug);
        if (!amt || amt <= 0) continue;
        const contrib = (amt * it.grams) / 100;
        if (contrib > best) {
          best = contrib;
          iconIngId = it.ingredient_id;
        }
      }
    }

    // Single-item meal → show the ingredient name verbatim (more glanceable).
    const name = m.items.length === 1 ? m.items[0].ingredient_name : m.description;
    scored.push({ kind: "meal", id: m.id, name, score, topGapSlug, iconIngId });
  }

  // 5. Ingredient fallback — fills slots when past meals don't cover a gap
  //    (or there aren't enough of them). Keeps the original per-ingredient
  //    scoring path.
  if (gapDefs.length > 0) {
    const gapSlugs = gapDefs.map((g) => g.slug);
    const candidates = db
      .prepare(
        `SELECT DISTINCT i.id, i.name FROM ingredients i
           JOIN ingredient_nutrients in_n ON in_n.ingredient_id = i.id
          WHERE in_n.nutrient_slug IN (${gapSlugs.map(() => "?").join(",")})
            AND in_n.amount_per_100g > 0`,
      )
      .all(...gapSlugs) as { id: number; name: string }[];

    for (const c of candidates) {
      if (eatenTodayIds.has(c.id)) continue;
      if (nameMatchesExclusion(c.name, exclusionList)) continue;

      const amounts = new Map<string, number>();
      const rows = db
        .prepare(
          `SELECT nutrient_slug, amount_per_100g FROM ingredient_nutrients WHERE ingredient_id = ?`,
        )
        .all(c.id) as { nutrient_slug: string; amount_per_100g: number }[];
      for (const r of rows) amounts.set(r.nutrient_slug, r.amount_per_100g);

      const gramRows = db
        .prepare(
          `SELECT mi.grams FROM meal_items mi
             JOIN meals m ON m.id = mi.meal_id
            WHERE m.user_id = ? AND mi.ingredient_id = ?`,
        )
        .all(userId, c.id) as { grams: number }[];
      const typicalGrams = gramRows.length > 0 ? median(gramRows.map((r) => r.grams)) : 100;

      const { score, topGapSlug } = scoreIngredient(c, gapDefs, amounts, typicalGrams);
      if (score <= 0) continue;

      const hourRows = db
        .prepare(
          `SELECT m.eaten_at FROM meal_items mi
             JOIN meals m ON m.id = mi.meal_id
            WHERE m.user_id = ? AND mi.ingredient_id = ?`,
        )
        .all(userId, c.id) as { eaten_at: string }[];
      let boost = 1;
      if (hourRows.length > 0) {
        const medianHour = median(hourRows.map((r) => localHourInTz(r.eaten_at, p.timezone)));
        if (hourDistance(nowHour, medianHour) <= 2) boost = 1.25;
      }

      scored.push({
        kind: "ingredient",
        id: c.id,
        name: c.name,
        score: score * boost,
        topGapSlug,
        iconIngId: c.id,
      });
    }
  } else {
    // No gaps + no past meals (cold start path) → most-eaten ingredients.
    const rows = db
      .prepare(
        `SELECT i.id, i.name, COUNT(*) AS c
           FROM meal_items mi
           JOIN meals m ON m.id = mi.meal_id
           JOIN ingredients i ON i.id = mi.ingredient_id
          WHERE m.user_id = ?
          GROUP BY i.id
          ORDER BY c DESC, i.name
          LIMIT 12`,
      )
      .all(userId) as { id: number; name: string; c: number }[];
    for (const r of rows) {
      if (eatenTodayIds.has(r.id)) continue;
      if (nameMatchesExclusion(r.name, exclusionList)) continue;
      scored.push({
        kind: "ingredient",
        id: r.id,
        name: r.name,
        score: 0.8,
        topGapSlug: null,
        iconIngId: r.id,
      });
    }
  }

  // 6. Rank meal + ingredient chips together by score. Dedup:
  //    - meal chips by meal_id (already unique via Map, defensive here)
  //    - ingredient chips by ingredient_id
  //    - an ingredient chip is dropped if a single-item meal chip already
  //      covers that ingredient (same icon, same name — the meal chip also
  //      offers exact replay, so it dominates).
  //    Max 6 — enough slots to surface a diverse set of gap-filling meals
  //    and ingredients without overflowing the chip row.
  scored.sort((a, b) => b.score - a.score);
  const picked: Scored[] = [];
  const seenMealIds = new Set<number>();
  const seenIngredientIds = new Set<number>();
  const usedAsSingleItemMealIng = new Set<number>();
  for (const s of scored) {
    if (picked.length >= 6) break;
    if (s.kind === "meal") {
      if (seenMealIds.has(s.id)) continue;
      seenMealIds.add(s.id);
      // Track which ingredient a single-item meal chip represents so we can
      // skip the matching ingredient chip below.
      const meal = mealById.get(s.id);
      if (meal && meal.items.length === 1)
        usedAsSingleItemMealIng.add(meal.items[0].ingredient_id);
      picked.push(s);
    } else {
      if (seenIngredientIds.has(s.id)) continue;
      if (usedAsSingleItemMealIng.has(s.id)) continue;
      seenIngredientIds.add(s.id);
      picked.push(s);
    }
  }

  return picked.map((s) => {
    const gap = s.topGapSlug ? gapDefs.find((g) => g.slug === s.topGapSlug) : null;
    if (s.kind === "meal") {
      const meal = mealById.get(s.id)!;
      const mealDesc = meal.description;
      const ingIds = meal.items.map((it) => it.ingredient_id);
      // Meal chip icon: one canonical image per food, reused everywhere.
      // Single-ingredient meals use the ingredient's icon directly. Multi-
      // ingredient meals use the ingredient-set meal icon (keyed on the
      // food combination, not the phrasing); while it generates, fall back
      // to the icon ingredient's icon and flag pending so the client
      // re-polls until the hash URL appears.
      let iconUrl: string;
      let pending: boolean;
      if (new Set(ingIds).size === 1) {
        iconUrl = `/api/icons/${ingIds[0]}`;
        pending = false;
      } else {
        const mealHash = mealIconHashForItems(ingIds);
        iconUrl = mealHash
          ? `/api/meal-icons/${mealHash}`
          : `/api/icons/${s.iconIngId}`;
        pending = !mealHash && mealIconPendingForItems(ingIds);
      }
      return {
        kind: "meal" as const,
        meal_id: s.id,
        name: s.name,
        icon_url: iconUrl,
        icon_pending: pending,
        icon_ingredient_id: s.iconIngId,
        meal_description: mealDesc,
        meal_item_ids: ingIds,
        reason: gap
          ? `covers your ${gap.name} gap · had this before`
          : gapDefs.length === 0
            ? "you've had this before"
            : "covers your gaps",
      };
    }
    return {
      kind: "ingredient" as const,
      ingredient_id: s.id,
      name: s.name,
      icon_url: `/api/icons/${s.id}`,
      reason: gap ? `rich in ${gap.name}` : "you eat this often",
    };
  });
}