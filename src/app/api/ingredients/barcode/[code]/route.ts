import { requireUser } from "@/lib/auth";
import { handleApiError, json, apiError } from "@/lib/api";
import { getDb, seedNutrients } from "@/lib/db";
import { mapOffNutriments } from "@/lib/off";
import { log } from "@/lib/log";
import type { StoredIngredient } from "@/lib/ingredients";
import { getIngredientById, getIngredientByName } from "@/lib/ingredients";

const OFF_FIELDS = "product_name,brands,nutriments,product_quantity,serving_size,image_front_small_url";

// Validate an EAN-13 / EAN-8 / UPC barcode: 8-14 digits.
function isValidBarcode(code: string): boolean {
  return /^\d{8,14}$/.test(code);
}

type OffProduct = {
  product_name?: string;
  brands?: string;
  nutriments?: Record<string, number>;
  product_quantity?: number;
  serving_size?: string;
  image_front_small_url?: string;
  _status?: number;
};

type OffResponse = {
  status?: number;
  product?: OffProduct;
};

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ code: string }> },
) {
  try {
    await requireUser();
    const { code } = await params;
    if (!isValidBarcode(code))
      return apiError(400, "bad_request", "barcode must be 8-14 digits");

    const db = getDb();

    // 1. Local hit (ingredient_barcodes).
    const local = db
      .prepare(
        `SELECT ib.ingredient_id FROM ingredient_barcodes ib WHERE ib.barcode = ?`,
      )
      .get(code) as { ingredient_id: number } | undefined;
    if (local) {
      const ingredient = getIngredientById(local.ingredient_id);
      if (ingredient) return json({ found: true, ingredient });
      // Barcode row dangling (ingredient deleted) — fall through to OFF.
    }

    // 2. Fetch OpenFoodFacts.
    const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json?fields=${OFF_FIELDS}`;
    let off: OffResponse;
    try {
      const res = await fetch(url, {
        headers: {
          "User-Agent": "food-suggester/1.0 (personal nutrition app)",
        },
      });
      off = (await res.json()) as OffResponse;
    } catch (e) {
      log.warn("barcode.off_fetch_failed", { code, error: (e as Error).message.slice(0, 100) });
      return json({ found: false });
    }
    if (off.status !== 1 || !off.product || (off.product._status ?? 0) === 0) {
      return json({ found: false });
    }
    const product = off.product;
    const productName = product.product_name?.trim();
    if (!productName) return json({ found: false });

    // 3. Map nutriments → canonical nutrient rows.
    const nutrientRows = mapOffNutriments(product.nutriments ?? {});

    // 4. Create ingredient via the existing store path. Source = 'off',
    //    source_url = the OFF product page, raw = the OFF product JSON.
    const sourceUrl = `https://world.openfoodfacts.org/product/${encodeURIComponent(code)}`;
    const existing = getIngredientByName(productName);
    let ingredientId: number;

    if (existing) {
      ingredientId = existing.id;
      // Refresh in place: clear old nutrient rows, repopulate from OFF.
      db.prepare(`UPDATE ingredients SET source = 'off', source_url = ?, last_verified_at = ? WHERE id = ?`)
        .run(sourceUrl, new Date().toISOString(), ingredientId);
      db.prepare(`DELETE FROM ingredient_nutrients WHERE ingredient_id = ?`).run(ingredientId);
    } else {
      const info = db
        .prepare(
          `INSERT OR IGNORE INTO ingredients (name, source, source_url, last_verified_at, raw)
           VALUES (?, 'off', ?, ?, ?)`,
        )
        .run(productName, sourceUrl, new Date().toISOString(), JSON.stringify(product)) as {
        lastInsertRowid: number | bigint;
      };
      const row = getIngredientByName(productName);
      ingredientId = row?.id ?? Number(info.lastInsertRowid);
    }

    // Insert nutrient rows.
    for (const n of nutrientRows) {
      db.prepare(
        `INSERT OR IGNORE INTO nutrients (slug, name, unit, category) VALUES (?, ?, ?, 'other')`,
      ).run(n.nutrient_slug, n.nutrient_slug, n.unit);
      db.prepare(
        `INSERT OR REPLACE INTO ingredient_nutrients
         (ingredient_id, nutrient_slug, amount_per_100g, unit, source)
         VALUES (?, ?, ?, ?, 'off')`,
      ).run(ingredientId, n.nutrient_slug, n.amount_per_100g, n.unit);
    }
    // Backfill RDI metadata for any bare nutrient rows just created.
    seedNutrients(db);

    // 5. Insert barcode mapping (idempotent).
    db.prepare(
      `INSERT OR IGNORE INTO ingredient_barcodes (barcode, ingredient_id) VALUES (?, ?)`,
    ).run(code, ingredientId);

    const ingredient = getIngredientById(ingredientId)!;
    log.info("barcode.off_created", { code, ingredient_id: ingredientId, nutrients: nutrientRows.length });

    return json({
      found: true,
      ingredient,
      product_quantity: product.product_quantity ?? null,
      serving_size: product.serving_size ?? null,
    });
  } catch (e) {
    return handleApiError(e);
  }
}

// Re-export the StoredIngredient type so callers don't need a separate import.
export type { StoredIngredient };
