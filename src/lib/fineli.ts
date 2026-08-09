import { getDb } from "@/lib/db";
import { mapFineliNutrient, convertEnergy, slugify, fallbackNutrientMeta } from "@/lib/nutrients";
import type { NutrientMeta } from "@/lib/nutrients";
import { normalizeForMatch, fuzzyNameScore } from "@/lib/ingredients";
import { extractNutrientMeta } from "@/lib/extract";
import { seedNutrients } from "@/lib/db";

export type FineliFoodMatch = {
  id: number;
  name_en: string | null;
  name_fi: string | null;
  score: number;
};

export type FineliNutrient = {
  slug: string;
  name: string;
  amount_per_100g: number;
  unit: string;
  category: string;
  eufdname: string;
};

function normalizeUnit(fineliUnit: string): string {
  const u = fineliUnit.toUpperCase();
  switch (u) {
    case "UG": return "µg";
    case "G": return "g";
    case "MG": return "mg";
    case "KCAL": return "kcal";
    case "KJ": return "kJ";
    case "IU": return "IU";
    default: return fineliUnit;
  }
}

// Search Fineli's local food table by name (English primary, Finnish fallback).
// Uses fuzzyNameScore (fuzzball: max of ratio/partial_ratio/token_set_ratio
// on normalizeForMatch output, qualifier-stripped) so "banana" matches "Banana",
// "bananas" matches "Banana", "cottage cheese" matches "Cottage Cheese, Low Fat"
// via token_set_ratio, and "cheese" matches anything containing "cheese" via
// partial_ratio. Returns up to `limit` matches with score 0-1 (higher = better),
// best-first. No HTTP call — pure local scoring over the ~4,000-row table.
export function searchFineliFoods(query: string, limit = 5): FineliFoodMatch[] {
  const db = getDb();
  const target = normalizeForMatch(query);
  if (!target) return [];
  const rows = db
    .prepare(
      `SELECT id, name_en, name_fi FROM fineli_foods
       WHERE name_en IS NOT NULL
       ORDER BY id`,
    )
    .all() as { id: number; name_en: string; name_fi: string | null }[];
  const scored: FineliFoodMatch[] = [];
  for (const row of rows) {
    const enScore = fuzzyNameScore(query, row.name_en ?? "");
    const fiScore = row.name_fi ? fuzzyNameScore(query, row.name_fi) : 0;
    const score = Math.max(enScore, fiScore);
    if (score >= 0.5) {
      scored.push({
        id: row.id,
        name_en: row.name_en,
        name_fi: row.name_fi,
        score,
      });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

// Get the best Fineli food match for a query (single result or null).
export function searchBestFineliMatch(query: string): FineliFoodMatch | null {
  return searchFineliFoods(query, 1)[0] ?? null;
}

// Snapshot slugs for the candidate list — same macros as USDA's
// searchFoodCandidates so the agent can compare side-by-side.
const SNAPSHOT_EUFDNAMES: Record<string, string> = {
  ENERC: "energy",
  PROT: "protein",
  FAT: "fat",
  CHOCDF: "carbohydrate",
  FIBC: "fiber",
  SUGAR: "sugars",
};

export type FineliFoodCandidate = {
  id: number;
  name_en: string | null;
  name_fi: string | null;
  score: number;
  nutrients: {
    slug: string;
    name: string;
    amount_per_100g: number;
    unit: string;
  }[];
};

// Search Fineli and return candidates with macro snapshots — mirrors
// searchFoodCandidates from usda.ts so the agent can compare USDA and Fineli
// candidates side by side. No HTTP call — pure local SQL.
export function searchFineliFoodCandidates(
  query: string,
  limit = 8,
): FineliFoodCandidate[] {
  const db = getDb();
  const matches = searchFineliFoods(query, limit);
  return matches.map((m) => {
    const rows = db
      .prepare(
        `SELECT eufdname, best_value
         FROM fineli_component_values
         WHERE food_id = ? AND best_value IS NOT NULL AND best_value > 0
           AND eufdname IN ('ENERC','PROT','FAT','CHOCDF','FIBC','SUGAR')`,
      )
      .all(m.id) as { eufdname: string; best_value: number }[];
    const nutrients = rows.map((r) => {
      const slug = SNAPSHOT_EUFDNAMES[r.eufdname] ?? r.eufdname.toLowerCase();
      const meta = mapFineliNutrient(r.eufdname);
      let amount = r.best_value;
      let unit = meta?.unit ?? "mg";
      if (r.eufdname === "ENERC") {
        amount = convertEnergy(r.best_value, "kJ", "kcal");
        unit = "kcal";
      }
      return {
        slug,
        name: meta?.name ?? r.eufdname,
        amount_per_100g: amount,
        unit,
      };
    });
    return {
      id: m.id,
      name_en: m.name_en,
      name_fi: m.name_fi,
      score: m.score,
      nutrients,
    };
  });
}

// Fetch all nutrient values for a Fineli food, mapped to our canonical slugs.
// Energy (ENERC, kJ) is converted to kcal so it lands in the `energy` slug
// alongside USDA values. Unknown EUFDNAME codes are batched through the LLM
// namer (extractNutrientMeta) so they get canonical slugs + names.
export async function getFineliNutrients(
  fineliFoodId: number,
  userId?: number | null,
): Promise<FineliNutrient[]> {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT eufdname, best_value
       FROM fineli_component_values
       WHERE food_id = ? AND best_value IS NOT NULL AND best_value > 0`,
    )
    .all(fineliFoodId) as { eufdname: string; best_value: number }[];

  const known: { eufdname: string; value: number; meta: NutrientMeta }[] = [];
  const unknowns: { eufdname: string; value: number }[] = [];

  for (const row of rows) {
    const meta = mapFineliNutrient(row.eufdname);
    if (meta) {
      known.push({ eufdname: row.eufdname, value: row.best_value, meta });
    } else {
      unknowns.push({ eufdname: row.eufdname, value: row.best_value });
    }
  }

  let resolved: NutrientMeta[] = [];
  if (unknowns.length > 0) {
    try {
      const metas = await extractNutrientMeta(
        unknowns.map((u) => ({
          usda_number: u.eufdname,
          raw_name: u.eufdname,
          unit: "mg",
        })),
        userId,
      );
      resolved = metas.map((m) => ({
        slug: m.canonical_slug,
        name: m.human_name,
        unit: normalizeUnit("mg"),
        category: m.category,
        description: m.description,
      }));
    } catch {
      resolved = unknowns.map((u) => fallbackNutrientMeta(u.eufdname, "mg"));
    }
  }

  const allNutrients: FineliNutrient[] = [];

  for (const { eufdname, value, meta } of known) {
    let amount = value;
    let unit = meta.unit;
    if (eufdname === "ENERC") {
      amount = convertEnergy(value, "kJ", "kcal");
      unit = "kcal";
    }
    allNutrients.push({
      slug: meta.slug,
      name: meta.name,
      amount_per_100g: amount,
      unit,
      category: meta.category,
      eufdname,
    });
  }

  for (let i = 0; i < unknowns.length; i++) {
    const { eufdname, value } = unknowns[i];
    const meta = resolved[i];
    allNutrients.push({
      slug: meta.slug,
      name: meta.name,
      amount_per_100g: value,
      unit: meta.unit,
      category: meta.category,
      eufdname,
    });
  }

  if (allNutrients.length > 0) seedNutrients(db);
  return allNutrients;
}
