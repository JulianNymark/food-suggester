import { getDb, seedNutrients } from "@/lib/db";
import { searchBestMatch, getFood } from "@/lib/usda";
import { mapUsdaNutrient, fallbackNutrientMeta, slugify } from "@/lib/nutrients";
import { webSearch, webFetch } from "@/lib/websearch";
import { extractIngredientNutrition, extractNutrientMeta } from "@/lib/extract";
import type { NutrientMeta } from "@/lib/nutrients";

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

export type StoredIngredient = {
  id: number;
  name: string;
  source: string | null;
  usda_fdc_id: number | null;
  last_verified_at: string | null;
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
  usda_fdc_id: number | null;
  last_verified_at: string | null;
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
  return {
    ...row,
    nutrients: nutrients.map((n) => ({
      slug: n.slug,
      name: n.name ?? n.slug,
      unit: n.unit,
      amount_per_100g: n.amount_per_100g,
      category: n.category ?? "other",
    })),
  };
}

export function getIngredientById(id: number): StoredIngredient | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT id, name, source, usda_fdc_id, last_verified_at FROM ingredients WHERE id = ?`)
    .get(id) as StoredIngredient | undefined;
  return row ? rowToIngredient(row) : null;
}

export function getIngredientByName(name: string): StoredIngredient | null {
  const db = getDb();
  // Case-insensitive match — the breakdown LLM may produce "Snickers" or
  // "snickers bar" while a pre-stored row is "Snickers Bar"; an exact
  // case-sensitive = would miss and fall through to a fresh (wrong) USDA
  // auto-match. COLLATE NOCASE makes the lookup forgiving of case alone.
  const row = db
    .prepare(`SELECT id, name, source, usda_fdc_id, last_verified_at FROM ingredients WHERE name = ? COLLATE NOCASE`)
    .get(name) as StoredIngredient | undefined;
  return row ? rowToIngredient(row) : null;
}

export function searchIngredients(q: string, limit = 50): StoredIngredient[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, name, source, usda_fdc_id, last_verified_at
       FROM ingredients
       WHERE name LIKE ? ESCAPE '\\'
       ORDER BY name LIMIT ?`,
    )
    .all(q.replace(/[%_\\]/g, "\\$&") + "%", limit) as StoredIngredient[];
  return rows.map(rowToIngredient);
}

export async function lookupIngredient(
  name: string,
  userId?: number | null,
): Promise<StoredIngredient> {
  const existing = getIngredientByName(name);
  if (existing) return existing;

  const match = await searchBestMatch(name);
  if (match) return storeFromUsda(name, match, userId);

  // USDA miss → web fallback: search + LLM extract + store with source='web'.
  return storeFromWeb(name, userId);
}

// Store a specific USDA food by its fdcId (the agent picked it from the
// candidate list returned by search_usda_foods). Fetches the full detail
// record (which carries more nutrients than the search response) and runs
// the same insert path as a normal lookup. If a row with this name already
// exists, its nutrition is refreshed in place (same as
// refreshIngredientNutrition) so a wrong earlier match can be corrected.
export async function storeIngredientByFdcId(
  name: string,
  fdcId: number,
  userId?: number | null,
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
        nutrientName: fn.nutrient.name,
        unitName: fn.nutrient.unitName,
        value: fn.amount,
      })),
      (e) => e.value,
      userId,
    );
    return getIngredientById(existing.id)!;
  }
  const info = db
    .prepare(
      `INSERT OR IGNORE INTO ingredients (name, source, usda_fdc_id, last_verified_at, raw)
       VALUES (?, 'usda', ?, ?, ?)`,
    )
    .run(name, fdcId, now, JSON.stringify(detail)) as {
    lastInsertRowid: number | bigint;
  };
  const ingredientId = Number(info.lastInsertRowid);
  await insertUsdaNutrients(
    ingredientId,
    detail.foodNutrients.map((fn) => ({
      nutrientId: fn.nutrient.id,
      nutrientName: fn.nutrient.name,
      unitName: fn.nutrient.unitName,
      value: fn.amount,
    })),
    (e) => e.value,
    userId,
  );
  return getIngredientById(ingredientId)!;
}

async function storeFromUsda(
  name: string,
  match: Awaited<ReturnType<typeof searchBestMatch>> & {},
  userId?: number | null,
): Promise<StoredIngredient> {
  const db = getDb();
  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT OR IGNORE INTO ingredients (name, source, usda_fdc_id, last_verified_at, raw)
       VALUES (?, 'usda', ?, ?, ?)`,
    )
    .run(name, match.fdcId, now, JSON.stringify(match)) as {
      lastInsertRowid: number | bigint;
    };
  const ingredientId = Number(info.lastInsertRowid);

  await insertUsdaNutrients(ingredientId, match.foodNutrients, (n) => n.value, userId);

  return getIngredientById(ingredientId)!;
}

// Shared insert logic for USDA nutrient lists (search results + detail).
// Known USDA numbers map via the seed table; unknowns are batched through
// the LLM namer (extractNutrientMeta) so they get canonical slugs + names.
type UsdaNutrientEntry = {
  nutrientId: number | string;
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
    const meta = mapUsdaNutrient(entry.nutrientId, entry.unitName);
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
  const info = db
    .prepare(
      `INSERT OR IGNORE INTO ingredients (name, source, last_verified_at, raw)
       VALUES (?, 'web', ?, ?)`,
    )
    .run(name, now, JSON.stringify({ results: results.slice(0, 3) })) as {
      lastInsertRowid: number | bigint;
    };
  const ingredientId = Number(info.lastInsertRowid);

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
      nutrientName: fn.nutrient.name,
      unitName: fn.nutrient.unitName,
      value: fn.amount,
    })),
    (e) => e.value,
    userId,
  );
  return getIngredientById(ingredientId)!;
}

// Set/override a single nutrient value for an ingredient, from the agent's
// own judgment — NOT from USDA. Used when USDA lacks a field the agent can
// derive: the canonical case is `added_sugars` on a raw commodity sugar
// (white sugar, corn syrup, honey, maple syrup). USDA only reports total
// `sugars` (#2000) for these — `added_sugars` (#1235) is a packaged-food
// concept, so a raw sugar ingredient ends up with no added_sugars row even
// though it's literally 100% added sugar. The agent recognizes this and
// records the derived value here. `source` is tagged so the value's
// non-USDA origin is auditable.
export function setIngredientNutrient(
  ingredientId: number,
  nutrientSlug: string,
  amountPer100g: number,
  unit: string,
): { ok: boolean; ingredient_id: number; nutrient_slug: string } {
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
  return { ok: true, ingredient_id: ingredientId, nutrient_slug: nutrientSlug };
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
