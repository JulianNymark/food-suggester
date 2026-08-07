import { getDb } from "@/lib/db";
import { searchBestMatch, getFood } from "@/lib/usda";
import { mapUsdaNutrient, slugify } from "@/lib/nutrients";
import { webSearch, webFetch } from "@/lib/websearch";
import { extractIngredientNutrition } from "@/lib/extract";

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
  const row = db
    .prepare(`SELECT id, name, source, usda_fdc_id, last_verified_at FROM ingredients WHERE name = ?`)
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
  if (match) return storeFromUsda(name, match);

  // USDA miss → web fallback: search + LLM extract + store with source='web'.
  return storeFromWeb(name, userId);
}

async function storeFromUsda(
  name: string,
  match: Awaited<ReturnType<typeof searchBestMatch>> & {},
) {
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

  for (const n of match.foodNutrients) {
    const amount = n.value;
    if (!amount || amount <= 0) continue;
    const meta = mapUsdaNutrient(n.nutrientId, n.nutrientName, n.unitName);
    const unit = normalizeUnit(n.unitName);
    db.prepare(
      `INSERT OR IGNORE INTO nutrients (slug, name, unit, category, description) VALUES (?, ?, ?, ?, ?)`,
    ).run(meta.slug, meta.name, meta.unit, meta.category, meta.description ?? null);
    db.prepare(
      `INSERT OR REPLACE INTO ingredient_nutrients
       (ingredient_id, nutrient_slug, amount_per_100g, unit, source)
       VALUES (?, ?, ?, ?, 'usda')`,
    ).run(ingredientId, meta.slug, amount, unit);
  }

  return getIngredientById(ingredientId)!;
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
    const slug = slugify(n.nutrient_name);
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

export async function refreshIngredientNutrition(ingredientId: number) {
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

  for (const fn of detail.foodNutrients) {
    const amount = fn.amount;
    if (!amount || amount <= 0) continue;
    const meta = mapUsdaNutrient(fn.nutrient.id, fn.nutrient.name, fn.nutrient.unitName);
    const unit = normalizeUnit(fn.nutrient.unitName);
    db.prepare(
      `INSERT OR IGNORE INTO nutrients (slug, name, unit, category, description) VALUES (?, ?, ?, ?, ?)`,
    ).run(meta.slug, meta.name, meta.unit, meta.category, meta.description ?? null);
    db.prepare(
      `INSERT OR REPLACE INTO ingredient_nutrients
       (ingredient_id, nutrient_slug, amount_per_100g, unit, source)
       VALUES (?, ?, ?, ?, 'usda')`,
    ).run(ingredientId, meta.slug, amount, unit);
  }
  return getIngredientById(ingredientId)!;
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
