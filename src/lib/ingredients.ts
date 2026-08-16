import { getDb, seedNutrients } from "@/lib/db";
import { searchBestMatch, getFood, searchFoodCandidates } from "@/lib/usda";
import { mapUsdaNutrient, fallbackNutrientMeta, slugify } from "@/lib/nutrients";
import { webSearch, webFetch } from "@/lib/websearch";
import { extractIngredientNutrition, extractNutrientMeta } from "@/lib/extract";
import type { NutrientMeta } from "@/lib/nutrients";
import { searchBestFineliMatch, searchFineliFoods, searchFineliFoodCandidates, getFineliNutrients } from "@/lib/fineli";
import { log } from "@/lib/log";
import { ensureIcon } from "@/lib/icons";
import { ratio as fuzzRatio, partial_ratio as fuzzPartialRatio, token_set_ratio as fuzzTokenSetRatio } from "fuzzball";

function normalizeUnit(usdaUnit: string): string {
  const u = usdaUnit.toUpperCase();
  switch (u) {
    case "UG": return "µg";
    case "G": return "g";
    case "MG": return "mg";
    case "KCAL": return "kcal";
    case "KJ": return "kJ";
    case "IU": return "IU";
    default: return usdaUnit;
  }
}

export type VerificationStatus = "auto" | "verified" | "corrected";

export type CrossRefDiscrepancy = {
  slug: string;
  name: string;
  usda_value: number;
  fineli_value: number;
  unit: string;
  pct_diff: number;
};

export type CrossRef = {
  usda_match: { fdc_id: number; description: string } | null;
  fineli_match: { id: number; name_en: string | null; name_fi: string | null } | null;
  discrepancies: CrossRefDiscrepancy[];
  fineli_only_count: number;
  usda_only_count: number;
};

export type StoredIngredient = {
  id: number;
  name: string;
  source: string | null;
  source_url: string | null;
  usda_fdc_id: number | null;
  fineli_food_id: number | null;
  last_verified_at: string | null;
  verification_status: VerificationStatus;
  agent_verified_at: string | null;
  verification_notes: string | null;
  // Fuzzy match score 0-1, only populated by searchIngredients /
  // searchFineliFoods when the row was returned as a candidate for a query.
  // Absent on direct lookups (getIngredientById/getIngredientByName).
  score?: number;
  nutrients: {
    slug: string;
    name: string;
    unit: string;
    amount_per_100g: number;
    category: string;
  }[];
};

function rowToIngredient(row: {
  id: number;
  name: string;
  source: string | null;
  source_url: string | null;
  usda_fdc_id: number | null;
  fineli_food_id: number | null;
  last_verified_at: string | null;
  verification_status: string | null;
  agent_verified_at: string | null;
  verification_notes: string | null;
}): StoredIngredient {
  const db = getDb();
  const nutrients = db
    .prepare(
      `SELECT in_n.nutrient_slug AS slug, in_n.amount_per_100g, in_n.unit,
              n.name, n.category
       FROM ingredient_nutrients in_n
       LEFT JOIN nutrients n ON n.slug = in_n.nutrient_slug
       WHERE in_n.ingredient_id = ?
       ORDER BY n.category, n.name`,
    )
    .all(row.id) as {
      slug: string;
      amount_per_100g: number;
      unit: string;
      name: string | null;
      category: string | null;
    }[];
  const status = row.verification_status === "verified" || row.verification_status === "corrected"
    ? row.verification_status
    : "auto";
  return {
    id: row.id,
    name: row.name,
    source: row.source,
    source_url: row.source_url,
    usda_fdc_id: row.usda_fdc_id,
    fineli_food_id: row.fineli_food_id,
    last_verified_at: row.last_verified_at,
    verification_status: status,
    agent_verified_at: row.agent_verified_at,
    verification_notes: row.verification_notes,
    nutrients: nutrients.map((n) => ({
      slug: n.slug,
      name: n.name ?? n.slug,
      unit: n.unit,
      amount_per_100g: n.amount_per_100g,
      category: n.category ?? "other",
    })),
  };
}

const INGREDIENT_COLS = `id, name, source, source_url, usda_fdc_id, fineli_food_id, last_verified_at,
                          verification_status, agent_verified_at, verification_notes`;

export function usdaFoodUrl(fdcId: number): string {
  return `https://fdc.nal.usda.gov/food-details/${fdcId}/nutrients`;
}

export function fineliFoodUrl(fineliFoodId: number): string {
  return `https://fineli.fi/fineli/en/elintarvikkeet/${fineliFoodId}`;
}

export function getIngredientById(id: number): StoredIngredient | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT ${INGREDIENT_COLS} FROM ingredients WHERE id = ?`)
    .get(id) as StoredIngredient | undefined;
  return row ? rowToIngredient(row) : null;
}

// Normalize an ingredient name for fuzzy matching: lowercase, strip
// diacritics, strip punctuation, strip common qualifier words (bar, piece,
// raw, fresh, cooked, dried, the, a, an), strip trailing plural 's', collapse
// whitespace. Used by findIngredientByNormalizedName as a fallback when the
// exact (case-insensitive) match misses — catches "Oatmeal" vs "oats", "Café"
// vs "cafe", "Snickers Bar" vs "snickers", "bananas" vs "banana". Conservative:
// no edit distance / Levenshtein (too many false positives like "chicken breast"
// vs "chicken broth"). The agent handles semantic similarity via search_ingredients.
export function normalizeForMatch(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\b(bar|piece|pieces|raw|fresh|cooked|dried|the|a|an)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/s$/, "");
}

// Fuzzy similarity between a query and a stored name (0-1, higher = better).
// Takes the max of three complementary fuzzball metrics on the
// normalizeForMatch output (qualifier words like "bar/piece/raw/fresh/cooked/
// dried/the/a/an" stripped, diacritics folded, trailing plural 's' stripped):
//   - ratio:            Levenshtein distance ("cottage" vs "cottoge" → ~0.86)
//   - partial_ratio:    best alignment of the shorter inside the longer
//                       ("cheese" inside "tine mager cottage cheese vanilje" → 1.0)
//   - token_set_ratio:  set-based, catches word reordering + extra words
//                       ("cottage cheese" vs "tine mager cottage cheese vanilje" → 1.0)
// partial_ratio is what makes a single-word query like "cheese" or "cottage"
// match a long stored name like "Tine mager cottage cheese vanilje" — the
// prefix-only LIKE that searchIngredients used before missed it entirely.
// Returns 0 for empty/whitespace queries or candidates. Shared with
// ingredientSimilarity in nutrients.ts so dup-detection and search use the
// SAME scoring + normalizer — qualifier words are always stripped.
export function fuzzyNameScore(query: string, candidate: string): number {
  const q = normalizeForMatch(query);
  const c = normalizeForMatch(candidate);
  if (!q || !c) return 0;
  const opts = { full_process: false };
  return (
    Math.max(
      fuzzRatio(q, c, opts),
      fuzzPartialRatio(q, c, opts),
      fuzzTokenSetRatio(q, c, opts),
    ) / 100
  );
}

// Find a stored ingredient whose normalized name matches the input's normalized
// form. If multiple matches, prefers ingredients the user has actually used in
// their own meals (people tend to buy/eat the same things repeatedly), then
// falls back to most recently created. Called as a fallback in lookupIngredient
// when the exact case-insensitive match misses — so "oatmeal" reuses stored
// "oats" instead of creating a duplicate. NOT used in the internal store/refresh
// paths (those need exact identity to avoid refreshing the wrong row).
export function findIngredientByNormalizedName(name: string, userId?: number | null): StoredIngredient | null {
  const target = normalizeForMatch(name);
  if (!target) return null;
  const db = getDb();
  const rows = db
    .prepare(`SELECT ${INGREDIENT_COLS} FROM ingredients ORDER BY id DESC`)
    .all() as StoredIngredient[];
  const matches = rows.filter((row) => normalizeForMatch(row.name) === target);
  if (matches.length === 0) return null;
  // If multiple matches, prefer ingredients the user has actually used in
  // their meals — if "oats" and "oatmeal" are both stored and the user has
  // only eaten "oats", a vague "oatmeal" from the breakdown probably means
  // the same thing.
  if (userId != null && matches.length > 1) {
    const userIngredientIds = new Set(
      (db
        .prepare(
          `SELECT DISTINCT mi.ingredient_id FROM meal_items mi
           JOIN meals m ON m.id = mi.meal_id
           WHERE m.user_id = ?`,
        )
        .all(userId) as { ingredient_id: number }[]
      ).map((r) => r.ingredient_id),
    );
    const userMatch = matches.find((r) => userIngredientIds.has(r.id));
    if (userMatch) return rowToIngredient(userMatch);
  }
  return rowToIngredient(matches[0]);
}

export function getIngredientByName(name: string): StoredIngredient | null {
  const db = getDb();
  // Case-insensitive match — the breakdown LLM may produce "Snickers" or
  // "snickers bar" while a pre-stored row is "Snickers Bar"; an exact
  // case-sensitive = would miss and fall through to a fresh (wrong) USDA
  // auto-match. COLLATE NOCASE makes the lookup forgiving of case alone.
  const row = db
    .prepare(`SELECT ${INGREDIENT_COLS} FROM ingredients WHERE name = ? COLLATE NOCASE`)
    .get(name) as StoredIngredient | undefined;
  return row ? rowToIngredient(row) : null;
}

// Minimum fuzzy score (0-1) for a stored ingredient to be returned by
// searchIngredients. 0.5 drops obvious non-matches while still surfacing
// typos, partial-word queries ("cheese" matching "Tine mager cottage cheese
// vanilje" via partial_ratio → 1.0), and word-reordered matches — all of
// which the previous prefix-only LIKE missed.
const SEARCH_MIN_SCORE = 0.5;

// Fuzzy search the stored ingredients by name. Returns up to `limit`
// candidates, each annotated with `score` (0-1, higher = better match),
// sorted best-first. Catches:
//   - typos ("cottage chese" → "Tine mager cottage cheese vanilje")
//   - single-word queries against multi-word names ("cheese" → same row,
//     via partial_ratio → 1.0)
//   - reordered/extra words ("cottage cheese" → same row, via token_set_ratio → 1.0)
// The previous prefix-only LIKE (`name LIKE q + '%'`) missed all three cases
// because the stored name starts with "Tine", not "cottage"/"cheese".
// Loads all rows then scores in memory — fine for the ingredient table's
// size (tens to low-thousands). The DB is local, no network round-trip.
export function searchIngredients(q: string, limit = 50): StoredIngredient[] {
  const db = getDb();
  const rows = db
    .prepare(`SELECT ${INGREDIENT_COLS} FROM ingredients ORDER BY name`)
    .all() as StoredIngredient[];
  const scored = rows
    .map((row) => ({ row, score: fuzzyNameScore(q, row.name) }))
    .filter((x) => x.score >= SEARCH_MIN_SCORE)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ row, score }) => {
      const ingredient = rowToIngredient(row);
      ingredient.score = score;
      return ingredient;
    });
  return scored;
}

export async function lookupIngredient(
  name: string,
  userId?: number | null,
): Promise<StoredIngredient> {
  const existing = getIngredientByName(name);
  if (existing) {
    void ensureIcon(existing.id, existing.name, userId);
    return existing;
  }

  const fuzzy = findIngredientByNormalizedName(name, userId);
  if (fuzzy) {
    void ensureIcon(fuzzy.id, fuzzy.name, userId);
    return fuzzy;
  }

  // Try USDA first, but fall back to Fineli if USDA is unavailable.
  let usdaMatch: Awaited<ReturnType<typeof searchBestMatch>> | null = null;
  try {
    usdaMatch = await searchBestMatch(name);
  } catch (e) {
    log.warn("lookup.usda_failed_trying_fineli", { name, error: (e as Error).message.slice(0, 100) });
  }
  if (usdaMatch) {
    const stored = await storeFromUsda(name, usdaMatch, userId);
    await enrichWithFineli(stored.id, name, userId);
    const ing = getIngredientById(stored.id)!;
    void ensureIcon(ing.id, ing.name, userId);
    return ing;
  }

  // USDA miss or error → try Fineli before web fallback.
  const fineliMatch = searchBestFineliMatch(name);
  if (fineliMatch) {
    const ing = await storeFromFineli(name, fineliMatch.id, userId);
    void ensureIcon(ing.id, ing.name, userId);
    return ing;
  }

  const ing = await storeFromWeb(name, userId);
  void ensureIcon(ing.id, ing.name, userId);
  return ing;
}

// Store a specific USDA food by its fdcId (the agent picked it from the
// candidate list returned by search_usda_foods). Fetches the full detail
// record (which carries more nutrients than the search response) and runs
// the same insert path as a normal lookup. If a row with this name already
// exists, its nutrition is refreshed in place (same as
// refreshIngredientNutrition) so a wrong earlier match can be corrected —
// and the ingredient is auto-marked "corrected". On a fresh insert, it
// stays "auto" (no agent review yet). Pass verificationNotes to record why
// the fdc_id was switched.
export async function storeIngredientByFdcId(
  name: string,
  fdcId: number,
  userId?: number | null,
  verificationNotes?: string,
): Promise<StoredIngredient> {
  const detail = await getFood(fdcId);
  const db = getDb();
  const now = new Date().toISOString();
  const existing = getIngredientByName(name);
  if (existing) {
    // Refresh in place: clear old nutrient rows, repopulate from the detail.
    db.prepare(
      `UPDATE ingredients SET source = 'usda', usda_fdc_id = ?, last_verified_at = ? WHERE id = ?`,
    ).run(fdcId, now, existing.id);
    db.prepare(`DELETE FROM ingredient_nutrients WHERE ingredient_id = ?`).run(existing.id);
    await insertUsdaNutrients(
      existing.id,
      detail.foodNutrients.map((fn) => ({
        nutrientId: fn.nutrient.id,
        nutrientNumber: fn.nutrient.number,
        nutrientName: fn.nutrient.name,
        unitName: fn.nutrient.unitName,
        value: fn.amount,
      })),
      (e) => e.value,
      userId,
    );
    ensureAddedSugars(existing.id, name);
    markIngredientVerified(existing.id, "corrected", verificationNotes ?? `switched fdc_id to ${fdcId}`);
    await enrichWithFineli(existing.id, name, userId);
    return getIngredientById(existing.id)!;
  }
  db.prepare(
    `INSERT OR IGNORE INTO ingredients (name, source, usda_fdc_id, last_verified_at, raw)
     VALUES (?, 'usda', ?, ?, ?)`,
  ).run(name, fdcId, now, JSON.stringify(detail));
  // Re-fetch by name — under concurrent lookups the INSERT OR IGNORE may be
  // a no-op (another request inserted the same name first), and
  // lastInsertRowid is unreliable after a no-op (returns the last successful
  // insert on the connection, which could be a different row entirely).
  const row = getIngredientByName(name);
  if (!row) throw new LookupError("internal", `ingredient "${name}" vanished after insert`);
  const ingredientId = row.id;
  await insertUsdaNutrients(
    ingredientId,
    detail.foodNutrients.map((fn) => ({
      nutrientId: fn.nutrient.id,
      nutrientNumber: fn.nutrient.number,
      nutrientName: fn.nutrient.name,
      unitName: fn.nutrient.unitName,
      value: fn.amount,
    })),
    (e) => e.value,
    userId,
  );
  ensureAddedSugars(ingredientId, name);
  await enrichWithFineli(ingredientId, name, userId);
  return getIngredientById(ingredientId)!;
}

async function storeFromUsda(
  name: string,
  match: Awaited<ReturnType<typeof searchBestMatch>> & {},
  userId?: number | null,
): Promise<StoredIngredient> {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO ingredients (name, source, usda_fdc_id, last_verified_at, raw)
     VALUES (?, 'usda', ?, ?, ?)`,
  ).run(name, match.fdcId, now, JSON.stringify(match));
  // Re-fetch by name — see storeIngredientByFdcId for why lastInsertRowid is
  // unreliable under concurrent lookups of the same ingredient.
  const row = getIngredientByName(name);
  if (!row) throw new LookupError("internal", `ingredient "${name}" vanished after insert`);
  const ingredientId = row.id;

  await insertUsdaNutrients(ingredientId, match.foodNutrients, (n) => n.value, userId);
  ensureAddedSugars(ingredientId, name);
  // Cross-reference with Fineli (fills trace minerals, flavonoids USDA lacks,
  // and stamps fineli_food_id so the ingredient page can link to the source).
  await enrichWithFineli(ingredientId, name, userId);
  return getIngredientById(ingredientId)!;
}

// Store an ingredient using ONLY Fineli data (no USDA). Used when the agent
// picked only a Fineli candidate, or when USDA is unavailable/down. Creates
// the ingredient row with source='fineli' and populates nutrients from the
// Fineli food's component values. Does NOT call the USDA API at all.
export async function storeFromFineli(
  name: string,
  fineliFoodId: number,
  userId?: number | null,
): Promise<StoredIngredient> {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO ingredients (name, source, fineli_food_id, last_verified_at, raw)
     VALUES (?, 'fineli', ?, ?, ?)`,
  ).run(name, fineliFoodId, now, JSON.stringify({ fineli_food_id: fineliFoodId }));
  const row = getIngredientByName(name);
  if (!row) throw new LookupError("internal", `ingredient "${name}" vanished after insert`);
  const ingredientId = row.id;

  const fineliNutrients = await getFineliNutrients(fineliFoodId, userId);
  for (const fn of fineliNutrients) {
    db.prepare(
      `INSERT OR IGNORE INTO nutrients (slug, name, unit, category) VALUES (?, ?, ?, ?)`,
    ).run(fn.slug, fn.name, fn.unit, fn.category);
    db.prepare(
      `INSERT OR REPLACE INTO ingredient_nutrients
       (ingredient_id, nutrient_slug, amount_per_100g, unit, source)
       VALUES (?, ?, ?, ?, 'fineli')`,
    ).run(ingredientId, fn.slug, fn.amount_per_100g, fn.unit);
  }
  ensureAddedSugars(ingredientId, name);
  seedNutrients(db);

  // Cross-reference with USDA (fills macros USDA reports more precisely,
  // and stamps usda_fdc_id so the ingredient page can link to the source).
  try {
    const usdaMatch = await searchBestMatch(name);
    if (usdaMatch) {
      db.prepare(
        `UPDATE ingredients SET usda_fdc_id = ? WHERE id = ? AND usda_fdc_id IS NULL`,
      ).run(usdaMatch.fdcId, ingredientId);
      await insertUsdaNutrients(
        ingredientId,
        usdaMatch.foodNutrients,
        (n) => n.value,
        userId,
      );
    }
  } catch {
    // USDA may be down — the Fineli data is already stored.
  }

  return getIngredientById(ingredientId)!;
}

// Enrich an existing ingredient with Fineli nutrient data. Fetches the best
// Fineli food match for `name`, retrieves its nutrients (mapped to our slugs),
// and for each nutrient:
//   - If the ingredient doesn't have it yet → INSERT (Fineli-only nutrient).
//   - If the ingredient has it → compare. If within 15% → leave as-is (both
//     agree). If >15% apart → add to discrepancies[] for the agent to resolve.
// Fineli-only nutrients (Cr, Mo, F, sterols, flavonoids, etc.) get added
// automatically — this is the headline value of cross-referencing.
// Returns a CrossRef object describing what was found, what was merged, and
// what didn't agree.
export async function enrichWithFineli(
  ingredientId: number,
  name: string,
  userId?: number | null,
  fineliFoodId?: number,
): Promise<CrossRef> {
  const fineliMatch = fineliFoodId
    ? { id: fineliFoodId, name_en: null, name_fi: null, score: 100 }
    : searchBestFineliMatch(name);
  if (!fineliMatch) {
    return {
      usda_match: null,
      fineli_match: null,
      discrepancies: [],
      fineli_only_count: 0,
      usda_only_count: 0,
    };
  }
  const fineliNutrients = await getFineliNutrients(fineliMatch.id, userId);
  const db = getDb();

  // Stamp the Fineli food id so the ingredient page can link to the source.
  db.prepare(`UPDATE ingredients SET fineli_food_id = ? WHERE id = ? AND fineli_food_id IS NULL`)
    .run(fineliMatch.id, ingredientId);

  const existing = db
    .prepare(
      `SELECT nutrient_slug AS slug, amount_per_100g, unit FROM ingredient_nutrients WHERE ingredient_id = ?`,
    )
    .all(ingredientId) as { slug: string; amount_per_100g: number; unit: string }[];
  const existingMap = new Map(existing.map((e) => [e.slug, e]));

  const discrepancies: CrossRefDiscrepancy[] = [];
  let fineliOnlyCount = 0;
  let usdaOnlyCount = 0;

  for (const fn of fineliNutrients) {
    const ex = existingMap.get(fn.slug);
    if (!ex) {
      db.prepare(
        `INSERT OR IGNORE INTO nutrients (slug, name, unit, category) VALUES (?, ?, ?, ?)`,
      ).run(fn.slug, fn.name, fn.unit, fn.category);
      db.prepare(
        `INSERT OR REPLACE INTO ingredient_nutrients (ingredient_id, nutrient_slug, amount_per_100g, unit, source) VALUES (?, ?, ?, ?, 'fineli')`,
      ).run(ingredientId, fn.slug, fn.amount_per_100g, fn.unit);
      fineliOnlyCount++;
    } else {
      const pctDiff = Math.abs(ex.amount_per_100g - fn.amount_per_100g) / Math.max(ex.amount_per_100g, 0.001) * 100;
      if (pctDiff > 15) {
        discrepancies.push({
          slug: fn.slug,
          name: fn.name,
          usda_value: ex.amount_per_100g,
          fineli_value: fn.amount_per_100g,
          unit: fn.unit,
          pct_diff: Math.round(pctDiff),
        });
      }
    }
  }
  usdaOnlyCount = existing.filter((e) => !fineliNutrients.some((fn) => fn.slug === e.slug)).length;
  seedNutrients(db);

  return {
    usda_match: null,
    fineli_match: { id: fineliMatch.id, name_en: fineliMatch.name_en, name_fi: fineliMatch.name_fi },
    discrepancies,
    fineli_only_count: fineliOnlyCount,
    usda_only_count: usdaOnlyCount,
  };
}

// Shared insert logic for USDA nutrient lists (search results + detail).
// Known USDA numbers map via the seed table; unknowns are batched through
// the LLM namer (extractNutrientMeta) so they get canonical slugs + names.
type UsdaNutrientEntry = {
  nutrientId: number | string;
  nutrientNumber?: string | number;
  nutrientName: string;
  unitName: string;
  value: number;
};

async function insertUsdaNutrients(
  ingredientId: number,
  entries: UsdaNutrientEntry[],
  getAmount: (e: UsdaNutrientEntry) => number,
  userId?: number | null,
): Promise<void> {
  const db = getDb();
  const known: { entry: UsdaNutrientEntry; meta: NutrientMeta }[] = [];
  const unknowns: UsdaNutrientEntry[] = [];

  for (const entry of entries) {
    const amount = getAmount(entry);
    if (!amount || amount <= 0) continue;
    // USDA #268 is "Energy" in kilojoules — the same quantity as #208
    // (kcal), which we map to `energy`. We standardize on kcal, so drop #268
    // here; otherwise it falls through to the LLM namer and creates a
    // duplicate `energy_kj` nutrient (or clobbers the kcal `energy` slot).
    const num = String(entry.nutrientNumber ?? "");
    if (num === "268") {
      continue;
    }
    const meta = mapUsdaNutrient(entry.nutrientNumber ?? entry.nutrientId, entry.unitName);
    if (meta) {
      known.push({ entry, meta });
    } else {
      unknowns.push(entry);
    }
  }

  // Resolve unknowns via LLM batch naming.
  let resolved: NutrientMeta[] = [];
  if (unknowns.length > 0) {
    try {
      const metas = await extractNutrientMeta(
        unknowns.map((u) => ({
          usda_number: String(u.nutrientId),
          raw_name: u.nutrientName,
          unit: u.unitName,
        })),
        userId,
      );
      resolved = metas.map((m, i) => ({
        slug: m.canonical_slug,
        name: m.human_name,
        unit: normalizeUnit(unknowns[i].unitName),
        category: m.category,
        description: m.description,
      }));
    } catch {
      // LLM failed — fall back to slugify + raw name.
      resolved = unknowns.map((u) => fallbackNutrientMeta(u.nutrientName, u.unitName));
    }
  }

  const allMetas = [...known.map((k) => ({ entry: k.entry, meta: k.meta })), ...unknowns.map((entry, i) => ({ entry, meta: resolved[i] }))];

  for (const { entry, meta } of allMetas) {
    const amount = getAmount(entry);
    if (!amount || amount <= 0) continue;
    // Bare metadata row — no RDI yet.
    db.prepare(
      `INSERT OR IGNORE INTO nutrients (slug, name, unit, category, description) VALUES (?, ?, ?, ?, ?)`,
    ).run(meta.slug, meta.name, meta.unit, meta.category, meta.description ?? null);
    db.prepare(
      `INSERT OR REPLACE INTO ingredient_nutrients
       (ingredient_id, nutrient_slug, amount_per_100g, unit, source)
       VALUES (?, ?, ?, ?, 'usda')`,
    ).run(ingredientId, meta.slug, amount, meta.unit);
  }
  // Backfill any bare row just created above from the seed dataset (e.g.
  // "water", "energy") — otherwise it sits at rdi_value=NULL until the next
  // server restart, since seedNutrients() normally only runs once at boot.
  if (allMetas.length > 0) seedNutrients(db);
}

// Whether an ingredient name refers to a product whose sugars are essentially
// all ADDED (refined sugars, syrups, candies, sweets, sweetened packaged foods).
// USDA often reports only total "sugars" for these with no "added_sugars" row,
// even though the sugar is 100% added. Excludes whole fruit / dairy / milk /
// yogurt — their sugars are intrinsic (naturally occurring), not added.
function isAddedSugarCandidate(name: string): boolean {
  const n = name.toLowerCase();
  // Exclude intrinsic-sugar foods first.
  if (/\b(fruit|banana|apple|orange|grape|mango|berry|berries|melon|pear|peach|plum|cherry|kiwi|papaya|fig|date|raisin|prune|apricot|pineapple|fruit juice|milk|dairy|yogurt|yoghurt|kefir|cream|cheese|whey|lactose)\b/.test(n))
    return false;
  return /\b(sugar|sugars|syrup|hone(?:y|y)|molasses|agave|nectar|maple|treacle|caramel|fudge|toffee|nougat|marshmallow|candy|candie|gummy|gummi|chocolate|coc(?:oa|coa)|cookie|biscuit|cake|brownie|donut|doughnut|pastry|pie|tart|sweet|jam|jelly|marmalade|spread|frosting|icing|cereal|granola|bar|snack|dessert|pudding|custard|flan|sorbet|ice cream|gelato|sherbet|cider|soda|cola|lemonade|cordial|drink|beverage|juice drink|energy drink|sports drink)\b/.test(n);
}

// After storing an ingredient's nutrients, check: if it has a "sugars" row but
// no "added_sugars" row AND the ingredient name is an added-sugar candidate,
// auto-insert added_sugars = sugars value. This replaces a prompt rule the
// agent had to remember — the agent can't "forget" this fix now. Tagged
// source='agent' so its non-USDA origin is auditable.
export function ensureAddedSugars(ingredientId: number, name: string): void {
  if (!isAddedSugarCandidate(name)) return;
  const db = getDb();
  const sugars = db
    .prepare(
      `SELECT amount_per_100g, unit FROM ingredient_nutrients
       WHERE ingredient_id = ? AND nutrient_slug = 'sugars'`,
    )
    .get(ingredientId) as { amount_per_100g: number; unit: string } | undefined;
  if (!sugars || !sugars.amount_per_100g || sugars.amount_per_100g <= 0) return;
  const hasAdded = db
    .prepare(
      `SELECT 1 FROM ingredient_nutrients
       WHERE ingredient_id = ? AND nutrient_slug = 'added_sugars'`,
    )
    .get(ingredientId);
  if (hasAdded) return; // already has added_sugars from USDA or a prior agent fix
  // Ensure the nutrients metadata row exists.
  db.prepare(
    `INSERT OR IGNORE INTO nutrients (slug, name, unit, category, description)
     VALUES ('added_sugars', 'Added sugars', 'g', 'macro',
     'Sugars added during processing/prep — excludes natural sugars in fruit, dairy, etc. This is a ceiling: lower is better.')`,
  ).run();
  db.prepare(
    `INSERT OR REPLACE INTO ingredient_nutrients
     (ingredient_id, nutrient_slug, amount_per_100g, unit, source)
     VALUES (?, 'added_sugars', ?, ?, 'agent')`,
  ).run(ingredientId, sugars.amount_per_100g, sugars.unit);
}

async function storeFromWeb(name: string, userId?: number | null): Promise<StoredIngredient> {
  const results = await webSearch(`${name} nutrition per 100g protein fat carbohydrate energy`, {
    limit: 6,
  });
  let page: Awaited<ReturnType<typeof webFetch>> | undefined;
  // Fetch the first promising-looking result for richer content.
  for (const r of results) {
    if (/nutrition|usda|food|healthline|verywell|myfooddata|fatsecret/i.test(r.url)) {
      try {
        page = await webFetch(r.url, { maxChars: 8000 });
        if (page.content && page.content.length > 200) break;
      } catch {
        // try next
      }
    }
  }

  const extracted = await extractIngredientNutrition(name, results, page, userId);
  if (extracted.length === 0)
    throw new LookupError(
      "not_found",
      `USDA + web both miss for "${name}"; try a more generic name or call search_web`,
      "search_web",
    );

  const db = getDb();
  const now = new Date().toISOString();
  const sourceUrl = page?.finalUrl ?? page?.url ?? results[0]?.url ?? null;
  db.prepare(
    `INSERT OR IGNORE INTO ingredients (name, source, source_url, last_verified_at, raw)
     VALUES (?, 'web', ?, ?, ?)`,
  ).run(name, sourceUrl, now, JSON.stringify({ results: results.slice(0, 3) }));
  // Re-fetch by name — see storeIngredientByFdcId for why lastInsertRowid is
  // unreliable under concurrent lookups of the same ingredient.
  const row = getIngredientByName(name);
  if (!row) throw new LookupError("internal", `ingredient "${name}" vanished after insert`);
  const ingredientId = row.id;

  for (const n of extracted) {
    // Canonicalize: if a nutrients row already exists with the same display
    // name (case-insensitive), reuse its slug so we don't create a variant
    // slug for the same nutrient (e.g. "Vitamin B-6" → existing "vitamin_b6").
    const existing = db
      .prepare(`SELECT slug FROM nutrients WHERE name = ? COLLATE NOCASE`)
      .get(n.nutrient_name) as { slug: string } | undefined;
    const slug = existing?.slug ?? slugify(n.nutrient_name);
    db.prepare(
      `INSERT OR IGNORE INTO nutrients (slug, name, unit, category) VALUES (?, ?, ?, 'other')`,
    ).run(slug, n.nutrient_name, n.unit);
    db.prepare(
      `INSERT OR REPLACE INTO ingredient_nutrients
       (ingredient_id, nutrient_slug, amount_per_100g, unit, source)
       VALUES (?, ?, ?, ?, 'web')`,
    ).run(ingredientId, slug, n.amount_per_100g, n.unit);
  }

  ensureAddedSugars(ingredientId, name);

  // Cross-reference with USDA + Fineli (fills micronutrients the web source
  // may lack, and stamps usda_fdc_id / fineli_food_id for source links).
  try {
    const usdaMatch = await searchBestMatch(name);
    if (usdaMatch) {
      db.prepare(
        `UPDATE ingredients SET usda_fdc_id = ? WHERE id = ? AND usda_fdc_id IS NULL`,
      ).run(usdaMatch.fdcId, ingredientId);
      await insertUsdaNutrients(
        ingredientId,
        usdaMatch.foodNutrients,
        (n) => n.value,
        userId,
      );
    }
  } catch {
    // USDA may be down — web data is already stored.
  }
  await enrichWithFineli(ingredientId, name, userId);

  return getIngredientById(ingredientId)!;
}

export async function refreshIngredientNutrition(ingredientId: number, userId?: number | null) {
  const db = getDb();
  const row = db
    .prepare(`SELECT name, usda_fdc_id FROM ingredients WHERE id = ?`)
    .get(ingredientId) as { name: string; usda_fdc_id: number | null } | undefined;
  if (!row) throw new LookupError("not_found", "Ingredient not found");

  const fdcId = row.usda_fdc_id ?? (await searchBestMatch(row.name))?.fdcId;
  if (!fdcId) throw new LookupError("not_found", `USDA has no match for "${row.name}"`);

  const detail = await getFood(fdcId);
  const now = new Date().toISOString();
  db.prepare(`UPDATE ingredients SET last_verified_at = ?, usda_fdc_id = ? WHERE id = ?`).run(
    now,
    fdcId,
    ingredientId,
  );

  // Clear old nutrient rows so stale slugs from a prior fetch don't linger
  // alongside the new canonical ones.
  db.prepare(`DELETE FROM ingredient_nutrients WHERE ingredient_id = ?`).run(ingredientId);

  await insertUsdaNutrients(
    ingredientId,
    detail.foodNutrients.map((fn) => ({
      nutrientId: fn.nutrient.id,
      nutrientNumber: fn.nutrient.number,
      nutrientName: fn.nutrient.name,
      unitName: fn.nutrient.unitName,
      value: fn.amount,
    })),
    (e) => e.value,
    userId,
  );
  ensureAddedSugars(ingredientId, row.name);
  // Re-cross-reference with Fineli (stamps fineli_food_id + fills trace
  // minerals/flavonoids USDA lacks).
  await enrichWithFineli(ingredientId, row.name, userId);
  const refreshed = getIngredientById(ingredientId)!;
  // Pre-warm the ingredient's icon (fire-and-forget) so a refresh also
  // fills a missing icon — the icon gen is independent of nutrition data.
  void ensureIcon(refreshed.id, refreshed.name, userId);
  return refreshed;
}

// Stamp missing source IDs on an existing ingredient by searching the DB(s)
// it doesn't yet have a link for. Does NOT overwrite nutrition data — only
// fills usda_fdc_id and/or fineli_food_id so the ingredient page can show
// all source links. Used by the search_ingredient_sources tool to backfill
// the source columns for ingredients stored before cross-referencing existed.
export type SourceCandidates = {
  ingredient_id: number;
  name: string;
  usda_fdc_id: number | null;
  fineli_food_id: number | null;
  source_url: string | null;
  usda_candidates: { fdc_id: number; description: string; data_type: string; nutrients: { slug: string; name: string; amount_per_100g: number; unit: string }[] }[];
  fineli_candidates: { id: number; name_en: string | null; name_fi: string | null; score: number; nutrients: { slug: string; name: string; amount_per_100g: number; unit: string }[] }[];
  web_candidates: { url: string; title: string; snippet: string }[];
};

// Search all sources the ingredient doesn't already have a link for, return
// candidates with nutrient snapshots for the agent to judge. Does NOT mutate.
// Any source may return no relevant hits — the agent just skips it.
export async function searchIngredientSources(
  ingredientId: number,
): Promise<SourceCandidates> {
  const db = getDb();
  const row = db
    .prepare(`SELECT id, name, usda_fdc_id, fineli_food_id, source_url FROM ingredients WHERE id = ?`)
    .get(ingredientId) as { id: number; name: string; usda_fdc_id: number | null; fineli_food_id: number | null; source_url: string | null } | undefined;
  if (!row) throw new LookupError("not_found", "Ingredient not found");

  let usdaCandidates: SourceCandidates["usda_candidates"] = [];
  if (row.usda_fdc_id == null) {
    try {
      usdaCandidates = await searchFoodCandidates(row.name, { pageSize: 5 });
    } catch {
      // USDA down — no candidates.
    }
  }

  let fineliCandidates: SourceCandidates["fineli_candidates"] = [];
  if (row.fineli_food_id == null) {
    fineliCandidates = searchFineliFoodCandidates(row.name, 5);
  }

  const webCandidates: { url: string; title: string; snippet: string }[] = [];
  if (row.source_url == null) {
    try {
      const results = await webSearch(`${row.name} nutrition facts per 100g`, { limit: 6 });
      webCandidates.push(...results.map((r) => ({ url: r.url, title: r.title, snippet: r.snippet })));
    } catch {
      // Web search down — no candidates.
    }
  }

  return {
    ingredient_id: ingredientId,
    name: row.name,
    usda_fdc_id: row.usda_fdc_id,
    fineli_food_id: row.fineli_food_id,
    source_url: row.source_url,
    usda_candidates: usdaCandidates,
    fineli_candidates: fineliCandidates,
    web_candidates: webCandidates,
  };
}

// Commit the agent's chosen sources for an ingredient. Stamps the source IDs
// AND fetches full nutrient data from each chosen source, overwriting the
// ingredient's nutrition. This is the "write" step after searchIngredientSources.
// Pass usda_fdc_id and/or fineli_food_id (at least one required). USDA nutrients
// are applied first (base), then Fineli enriches (fills gaps USDA lacks).
export async function applyIngredientSources(
  ingredientId: number,
  opts: { usdaFdcId?: number; fineliFoodId?: number; verificationNotes?: string },
): Promise<StoredIngredient> {
  if (!opts.usdaFdcId && !opts.fineliFoodId)
    throw new LookupError("bad_request", "at least one of usdaFdcId or fineliFoodId required");
  const db = getDb();
  const row = db
    .prepare(`SELECT id, name FROM ingredients WHERE id = ?`)
    .get(ingredientId) as { id: number; name: string } | undefined;
  if (!row) throw new LookupError("not_found", "Ingredient not found");

  const now = new Date().toISOString();

  if (opts.usdaFdcId) {
    const detail = await getFood(opts.usdaFdcId);
    db.prepare(
      `UPDATE ingredients SET source = 'usda', usda_fdc_id = ?, last_verified_at = ? WHERE id = ?`,
    ).run(opts.usdaFdcId, now, ingredientId);
    db.prepare(`DELETE FROM ingredient_nutrients WHERE ingredient_id = ?`).run(ingredientId);
    await insertUsdaNutrients(
      ingredientId,
      detail.foodNutrients.map((fn) => ({
        nutrientId: fn.nutrient.id,
        nutrientNumber: fn.nutrient.number,
        nutrientName: fn.nutrient.name,
        unitName: fn.nutrient.unitName,
        value: fn.amount,
      })),
      (e) => e.value,
      undefined,
    );
    ensureAddedSugars(ingredientId, row.name);
  }

  if (opts.fineliFoodId) {
    // If USDA was already applied above, Fineli enriches (fills gaps).
    // If USDA was not applied, Fineli is the primary source.
    if (!opts.usdaFdcId) {
      db.prepare(
        `UPDATE ingredients SET fineli_food_id = ?, last_verified_at = ? WHERE id = ?`,
      ).run(opts.fineliFoodId, now, ingredientId);
    } else {
      db.prepare(`UPDATE ingredients SET fineli_food_id = ? WHERE id = ?`).run(
        opts.fineliFoodId,
        ingredientId,
      );
    }
    const fineliNutrients = await getFineliNutrients(opts.fineliFoodId);
    for (const fn of fineliNutrients) {
      db.prepare(
        `INSERT OR IGNORE INTO nutrients (slug, name, unit, category) VALUES (?, ?, ?, ?)`,
      ).run(fn.slug, fn.name, fn.unit, fn.category);
      // Fineli fills gaps — don't overwrite values USDA already set.
      db.prepare(
        `INSERT OR IGNORE INTO ingredient_nutrients
         (ingredient_id, nutrient_slug, amount_per_100g, unit, source)
         VALUES (?, ?, ?, ?, 'fineli')`,
      ).run(ingredientId, fn.slug, fn.amount_per_100g, fn.unit);
    }
    if (!opts.usdaFdcId) {
      ensureAddedSugars(ingredientId, row.name);
    }
  }

  const notes = opts.verificationNotes ?? `applied source: ${[
    opts.usdaFdcId ? `USDA #${opts.usdaFdcId}` : null,
    opts.fineliFoodId ? `Fineli #${opts.fineliFoodId}` : null,
  ].filter(Boolean).join(" + ")}`;
  markIngredientVerified(ingredientId, "corrected", notes);

  return getIngredientById(ingredientId)!;
}

// Commit a web/retail source URL the agent has judged to be the right product.
// Use after reviewing searchIngredientSources candidates. Pass null to clear.
export function setIngredientSourceUrl(
  ingredientId: number,
  sourceUrl: string | null,
): { ok: boolean; ingredient_id: number; source_url: string | null } {
  const db = getDb();
  const ing = db.prepare(`SELECT id FROM ingredients WHERE id = ?`).get(ingredientId) as { id: number } | undefined;
  if (!ing) throw new LookupError("not_found", "Ingredient not found");
  db.prepare(`UPDATE ingredients SET source_url = ? WHERE id = ?`).run(sourceUrl, ingredientId);
  return { ok: true, ingredient_id: ingredientId, source_url: sourceUrl };
}

// Set/override a single nutrient value for an ingredient, from the agent's
// own judgment — NOT from USDA. Used when USDA lacks a field the agent can
// derive (e.g. water on a beverage, caffeine on an energy drink). The value
// is tagged source='agent' so its non-USDA origin is auditable.
// Automatically marks the ingredient as "corrected" (agent-reviewed + fixed)
// so the agent doesn't need to call mark_ingredient_verified afterwards —
// pass verificationNotes to record what was changed.
export function setIngredientNutrient(
  ingredientId: number,
  nutrientSlug: string,
  amountPer100g: number,
  unit: string,
  verificationNotes?: string,
): { ok: boolean; ingredient_id: number; nutrient_slug: string; verification_status: VerificationStatus } {
  const db = getDb();
  const ing = db
    .prepare(`SELECT id FROM ingredients WHERE id = ?`)
    .get(ingredientId) as { id: number } | undefined;
  if (!ing) throw new LookupError("not_found", "Ingredient not found");
  if (!nutrientSlug) throw new LookupError("bad_request", "nutrient_slug required");
  if (!Number.isFinite(amountPer100g) || amountPer100g < 0)
    throw new LookupError("bad_request", "amount_per_100g must be a non-negative number");
  // Ensure a nutrients metadata row exists (bare, no RDI) so the FK-free
  // ingredient_nutrients row joins cleanly.
  db.prepare(
    `INSERT OR IGNORE INTO nutrients (slug, name, unit, category) VALUES (?, ?, ?, 'other')`,
  ).run(nutrientSlug, nutrientSlug, unit);
  db.prepare(
    `INSERT OR REPLACE INTO ingredient_nutrients
     (ingredient_id, nutrient_slug, amount_per_100g, unit, source)
     VALUES (?, ?, ?, ?, 'agent')`,
  ).run(ingredientId, nutrientSlug, amountPer100g, unit);
  // Auto-mark as corrected — tandem merge so the agent can't forget.
  markIngredientVerified(ingredientId, "corrected", verificationNotes ?? `set ${nutrientSlug}=${amountPer100g}${unit}/100g`);
  return { ok: true, ingredient_id: ingredientId, nutrient_slug: nutrientSlug, verification_status: "corrected" };
}

// Mark an ingredient's stored data as agent-reviewed. `status`:
//   - "verified": the agent sanity-checked the data and found it correct /
//     complete enough — don't re-research it speculatively.
//   - "corrected": the agent found issues and fixed them (set_ingredient_nutrients,
//     re-pick of fdc_id, etc.) — the stored data is now the agent's best
//     version, not raw upstream output.
// `notes` is optional free-text about what was changed/confirmed. This is the
// "remember the fix" hook: once an ingredient is verified/corrected, the
// agent should trust the stored data and not repeat the research labor.
export function markIngredientVerified(
  ingredientId: number,
  status: "verified" | "corrected",
  notes?: string,
): { ok: boolean; ingredient_id: number; verification_status: VerificationStatus; agent_verified_at: string } {
  const db = getDb();
  const ing = db
    .prepare(`SELECT id FROM ingredients WHERE id = ?`)
    .get(ingredientId) as { id: number } | undefined;
  if (!ing) throw new LookupError("not_found", "Ingredient not found");
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE ingredients
       SET verification_status = ?, agent_verified_at = ?, verification_notes = COALESCE(?, verification_notes)
     WHERE id = ?`,
  ).run(status, now, notes ?? null, ingredientId);
  return { ok: true, ingredient_id: ingredientId, verification_status: status, agent_verified_at: now };
}

// Batch version of setIngredientNutrient — set/override several nutrient
// values for an ingredient in one call, from the agent's own judgment (not
// USDA). Used during a correction pass (e.g. after review_ingredient) to
// fill multiple missing fields (water, caffeine, etc.) at once. Each value
// is tagged source='agent' so its non-USDA origin is auditable.
// Automatically marks the ingredient as "corrected" — pass verificationNotes
// to record what was changed.
export type AgentNutrientSet = {
  nutrient_slug: string;
  amount_per_100g: number;
  unit: string;
};

export function setIngredientNutrientsBatch(
  ingredientId: number,
  nutrients: AgentNutrientSet[],
  verificationNotes?: string,
): { ok: boolean; ingredient_id: number; updated: number; verification_status: VerificationStatus } {
  const db = getDb();
  const ing = db
    .prepare(`SELECT id FROM ingredients WHERE id = ?`)
    .get(ingredientId) as { id: number } | undefined;
  if (!ing) throw new LookupError("not_found", "Ingredient not found");
  let updated = 0;
  const tx = db.transaction(() => {
    for (const n of nutrients) {
      if (!n.nutrient_slug) continue;
      if (!Number.isFinite(n.amount_per_100g) || n.amount_per_100g < 0) continue;
      if (!n.unit) continue;
      // Ensure a nutrients metadata row exists (bare, no RDI) so the
      // ingredient_nutrients row joins cleanly.
      db.prepare(
        `INSERT OR IGNORE INTO nutrients (slug, name, unit, category) VALUES (?, ?, ?, 'other')`,
      ).run(n.nutrient_slug, n.nutrient_slug, n.unit);
      db.prepare(
        `INSERT OR REPLACE INTO ingredient_nutrients
         (ingredient_id, nutrient_slug, amount_per_100g, unit, source)
         VALUES (?, ?, ?, ?, 'agent')`,
      ).run(ingredientId, n.nutrient_slug, n.amount_per_100g, n.unit);
      updated++;
    }
  });
  tx();
  // Auto-mark as corrected — tandem merge so the agent can't forget.
  const slugs = nutrients.map((n) => n.nutrient_slug).join(", ");
  markIngredientVerified(ingredientId, "corrected", verificationNotes ?? `set ${slugs} via batch`);
  return { ok: true, ingredient_id: ingredientId, updated, verification_status: "corrected" };
}

// The sanity-check research pass. Given an ingredient id, runs in parallel:
//   1. Re-searches USDA with the stored name (ALL data types incl. Branded,
//      so a branded product that the original auto-match missed — because
//      searchBestMatch only queries Foundation/SR Legacy/Survey — shows up).
//   2. Optionally re-searches USDA with a variant query (the name + a category
//      word inferred from the source/name, e.g. "Red Bull" → "Red Bull energy
//      drink") to bias toward the right product.
//   3. Web search for "{name} nutrition facts per 100g" — surfaces branded
//      product pages / nutrition databases that often carry fields USDA's
//      Branded entries omit (water, caffeine, added sugars on raw sugars...).
//   4. Fetches the top promising web result for richer content.
// Returns everything in a structured payload for the LLM to judge. The LLM
// then decides: switch to a better USDA candidate (lookup_ingredient with
// fdc_id), fill missing fields (set_ingredient_nutrients), or confirm the
// data is fine (mark_ingredient_verified). Does NOT mutate anything itself.
export type IngredientReview = {
  ingredient: StoredIngredient;
  usda_candidates: {
    query: string;
    candidates: Awaited<ReturnType<typeof searchFoodCandidates>>;
  }[];
  web_results: Awaited<ReturnType<typeof webSearch>>;
  web_page: Awaited<ReturnType<typeof webFetch>> | null;
};

export async function reviewIngredient(
  ingredientId: number,
): Promise<IngredientReview> {
  const ingredient = getIngredientById(ingredientId);
  if (!ingredient) throw new LookupError("not_found", "Ingredient not found");

  // Build a couple of USDA query variants. The stored name is always tried
  // against ALL data types (the original auto-match only queried
  // Foundation/SR Legacy/Survey, so Branded products were missed). A variant
  // query biases toward the right category for branded/ambiguous names.
  const queries = [ingredient.name];
  const lower = ingredient.name.toLowerCase();
  const categoryHint =
    /red bull|monster|rockstar|cocacola|coca-cola|coke|pepsi|sprite|fanta|energy drink|soda|cola/i.test(lower)
      ? "energy drink"
      : /candy|gummy|chocolate|snickers|reese|twix|skittles/i.test(lower)
        ? "candy"
        : null;
  if (categoryHint && !lower.includes(categoryHint)) {
    queries.push(`${ingredient.name} ${categoryHint}`);
  }

  const [usdaResults, webResults] = await Promise.all([
    Promise.all(
      queries.map(async (q) => ({
        query: q,
        candidates: await searchFoodCandidates(q, {
          pageSize: 8,
          // No dataType filter → searches everything (Foundation, SR Legacy,
          // Survey, AND Branded). Branded is where packaged products live.
        }),
      })),
    ),
    webSearch(`${ingredient.name} nutrition facts per 100g water caffeine`, {
      limit: 6,
    }),
  ]);

  // Fetch the top promising web page for richer content.
  let webPage: Awaited<ReturnType<typeof webFetch>> | null = null;
  for (const r of webResults) {
    if (/nutrition|usda|food|healthline|verywell|myfooddata|fatsecret|wikipedia/i.test(r.url)) {
      try {
        const p = await webFetch(r.url, { maxChars: 8000 });
        if (p.content && p.content.length > 200) {
          webPage = p;
          break;
        }
      } catch {
        // try next
      }
    }
  }

  return {
    ingredient,
    usda_candidates: usdaResults,
    web_results: webResults,
    web_page: webPage,
  };
}

// Check whether an ingredient is referenced by meals belonging to users
// OTHER than the requester. If so, mutating it (delete, merge-away, overwrite
// nutrient values) affects their data too — require admin. This is the
// "affects others" guard: you can reorganize/delete shared data that only you
// use; if your change would affect someone else's meals, it needs admin.
export function guardSharedMutation(ingredientId: number, userId: number, isAdmin: boolean): void {
  if (isAdmin) return;
  const db = getDb();
  const { c } = db
    .prepare(
      `SELECT COUNT(*) AS c FROM meal_items mi
       JOIN meals m ON m.id = mi.meal_id
       WHERE mi.ingredient_id = ? AND m.user_id != ?`,
    )
    .get(ingredientId, userId) as { c: number };
  if (c > 0)
    throw new LookupError(
      "requires_admin",
      `ingredient #${ingredientId} is used by ${c} meal item(s) belonging to other users. Modifying it affects their data — ask an admin to do this.`,
    );
}

// Merge one ingredient into another: relinks all meal_items from source to
// target, merges nutrient rows (target's value wins where both exist), then
// deletes the source ingredient (its ingredient_nutrients cascade via ON
// DELETE CASCADE). Used to collapse near-duplicate ingredients found by the
// scanner (e.g. "Café" and "cafe" that normalize to the same key).
// If the source ingredient is used by OTHER users' meals, requires admin.
export function mergeIngredients(
  sourceId: number,
  targetId: number,
  userId: number,
  isAdmin: boolean,
): { ok: boolean; merged: number; into: number; meal_items_relabeled: number } {
  if (sourceId === targetId)
    throw new LookupError("bad_request", "source_id and target_id must differ");
  const db = getDb();
  const src = db.prepare(`SELECT id FROM ingredients WHERE id = ?`).get(sourceId);
  if (!src) throw new LookupError("not_found", `ingredient #${sourceId} not found`);
  const tgt = db.prepare(`SELECT id FROM ingredients WHERE id = ?`).get(targetId);
  if (!tgt) throw new LookupError("not_found", `ingredient #${targetId} not found`);
  guardSharedMutation(sourceId, userId, isAdmin);

  const tx = db.transaction(() => {
    // Relink meal_items from source to target.
    const mealInfo = db
      .prepare(`UPDATE meal_items SET ingredient_id = ? WHERE ingredient_id = ?`)
      .run(targetId, sourceId);
    const relabeled = mealInfo.changes;

    // Merge nutrient rows: target's value wins where both exist (INSERT OR
    // IGNORE won't overwrite the existing target row). Then the source's
    // nutrient rows get deleted via ON DELETE CASCADE when the ingredient is
    // deleted below.
    db.prepare(
      `INSERT OR IGNORE INTO ingredient_nutrients (ingredient_id, nutrient_slug, amount_per_100g, unit, source)
       SELECT ?, nutrient_slug, amount_per_100g, unit, source FROM ingredient_nutrients WHERE ingredient_id = ?`,
    ).run(targetId, sourceId);

    // Delete the source ingredient. ingredient_nutrients cascade via ON
    // DELETE CASCADE; meal_items were already relinked above.
    db.prepare(`DELETE FROM ingredients WHERE id = ?`).run(sourceId);

    return relabeled;
  });
  const relabeled = tx();
  return { ok: true, merged: sourceId, into: targetId, meal_items_relabeled: relabeled };
}

// Delete an ingredient that's never used in any meal. Fails if meal_items
// still reference it (ON DELETE RESTRICT on the FK). Used to clean up
// unused ingredients flagged by the scanner.
// If other users' meals reference it, requires admin (though in practice
// the in-use guard below fires first — this is a belt-and-suspenders check
// for the case where the caller bypassed the usage check).
export function deleteIngredient(
  ingredientId: number,
  userId: number,
  isAdmin: boolean,
): { ok: boolean; deleted: number } {
  const db = getDb();
  const ing = db.prepare(`SELECT id FROM ingredients WHERE id = ?`).get(ingredientId);
  if (!ing) throw new LookupError("not_found", `ingredient #${ingredientId} not found`);
  guardSharedMutation(ingredientId, userId, isAdmin);
  const usage = db
    .prepare(`SELECT COUNT(*) AS c FROM meal_items WHERE ingredient_id = ?`)
    .get(ingredientId) as { c: number };
  if (usage.c > 0)
    throw new LookupError(
      "in_use",
      `ingredient is used in ${usage.c} meal item(s) — call merge_ingredients to relink them first, or delete the meals`,
      "merge_ingredients",
    );
  db.prepare(`DELETE FROM ingredients WHERE id = ?`).run(ingredientId);
  return { ok: true, deleted: ingredientId };
}

export class LookupError extends Error {
  constructor(
    public code: string,
    message: string,
    public retryHint?: string,
  ) {
    super(message);
  }
}
