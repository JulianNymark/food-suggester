// USDA FoodData Central nutrient numbers → our canonical slug.
// Source: USDA nutrient numbers (stable, documented). The agent learns RDI
// values over time; this mapping just normalizes USDA data into our slugs.
// Unknown numbers are stored under a slug derived from the USDA name so the
// agent can later look up their RDI.

export type NutrientMeta = {
  slug: string;
  name: string;
  unit: string;
  category: "macro" | "vitamin" | "mineral" | "other";
  description?: string;
};

// USDA nutrient number → canonical slug. Numbers are strings in the full
// food detail schema but numbers in the search schema; we handle both.
const USDA_TO_SLUG: Record<string, NutrientMeta> = {
  "1008": { slug: "energy", name: "Energy", unit: "kcal", category: "macro", description: "Calories — fuel for your body." },
  "1004": { slug: "fat", name: "Total fat", unit: "g", category: "macro", description: "All fats combined (saturated, unsaturated, trans)." },
  "1005": { slug: "carbohydrate", name: "Carbohydrate", unit: "g", category: "macro", description: "Your body's main energy source — sugars, starches, fiber." },
  "1003": { slug: "protein", name: "Protein", unit: "g", category: "macro", description: "Builds and repairs muscle, tissue, enzymes." },
  "1079": { slug: "fiber", name: "Fiber", unit: "g", category: "macro", description: "Indigestible carbs — gut health, fullness, blood sugar." },
  "2000": { slug: "sugars", name: "Sugars", unit: "g", category: "macro", description: "Simple carbs (natural + added)." },
  "1093": { slug: "sodium", name: "Sodium", unit: "mg", category: "mineral", description: "Salt — regulates fluids, blood pressure." },
  "1087": { slug: "calcium", name: "Calcium", unit: "mg", category: "mineral", description: "Bones, teeth, muscle function." },
  "1089": { slug: "iron", name: "Iron", unit: "mg", category: "mineral", description: "Carries oxygen in blood; prevents anemia." },
  "1090": { slug: "magnesium", name: "Magnesium", unit: "mg", category: "mineral", description: "Muscle + nerve function, energy production." },
  "1092": { slug: "potassium", name: "Potassium", unit: "mg", category: "mineral", description: "Fluid balance, heart rhythm, muscle contractions." },
  "1095": { slug: "zinc", name: "Zinc", unit: "mg", category: "mineral", description: "Immune system, wound healing, taste/smell." },
  "1098": { slug: "copper", name: "Copper", unit: "mg", category: "mineral", description: "Iron absorption, nerve function." },
  "1100": { slug: "selenium", name: "Selenium", unit: "µg", category: "mineral", description: "Antioxidant, thyroid function." },
  "1097": { slug: "phosphorus", name: "Phosphorus", unit: "mg", category: "mineral", description: "Bones, teeth, energy storage." },
  "1162": { slug: "vitamin_c", name: "Vitamin C", unit: "mg", category: "vitamin", description: "Immune function, antioxidant, iron absorption." },
  "1106": { slug: "vitamin_a", name: "Vitamin A", unit: "µg", category: "vitamin", description: "Vision, immune system, skin." },
  "1114": { slug: "vitamin_d", name: "Vitamin D", unit: "µg", category: "vitamin", description: "Calcium absorption, bone health, immunity." },
  "1166": { slug: "vitamin_b12", name: "Vitamin B12", unit: "µg", category: "vitamin", description: "Nerve function, red blood cells, DNA." },
  "1170": { slug: "folate", name: "Folate", unit: "µg", category: "vitamin", description: "Cell division, DNA — critical in pregnancy." },
  "1165": { slug: "vitamin_b6", name: "Vitamin B6", unit: "mg", category: "vitamin", description: "Brain development, amino acid metabolism." },
  "1167": { slug: "riboflavin", name: "Riboflavin (B2)", unit: "mg", category: "vitamin", description: "Energy production, skin/eye health." },
  "1168": { slug: "thiamin", name: "Thiamin (B1)", unit: "mg", category: "vitamin", description: "Energy from carbs, nerve function." },
  "1109": { slug: "vitamin_e", name: "Vitamin E", unit: "mg", category: "vitamin", description: "Antioxidant — protects cells." },
  "1110": { slug: "vitamin_k", name: "Vitamin K", unit: "µg", category: "vitamin", description: "Blood clotting, bone health." },
  "1157": { slug: "niacin", name: "Niacin (B3)", unit: "mg", category: "vitamin", description: "Energy from food, skin/nervous system." },
  "1185": { slug: "choline", name: "Choline", unit: "mg", category: "other", description: "Brain/nervous system, liver function." },
  "1169": { slug: "pantothenic_acid", name: "Pantothenic acid (B5)", unit: "mg", category: "vitamin", description: "Energy metabolism, hormone synthesis." },
  "1190": { slug: "folic_acid", name: "Folic acid", unit: "µg", category: "vitamin", description: "Synthetic folate — cell division, pregnancy-critical." },
  "1088": { slug: "manganese", name: "Manganese", unit: "mg", category: "mineral", description: "Bone formation, metabolism, antioxidant." },
  "1101": { slug: "iodine", name: "Iodine", unit: "µg", category: "mineral", description: "Thyroid hormones, metabolism." },
  "1099": { slug: "molybdenum", name: "Molybdenum", unit: "µg", category: "mineral", description: "Enzyme cofactor — breaks down toxins." },
  "1102": { slug: "chromium", name: "Chromium", unit: "µg", category: "mineral", description: "Insulin sensitivity, blood sugar." },
  // Fatty acid breakdowns
  "1258": { slug: "sfa_total", name: "Saturated fat", unit: "g", category: "other", description: "Solid fats — raise LDL cholesterol." },
  "1292": { slug: "mufa_total", name: "Monounsaturated fat", unit: "g", category: "other", description: "Healthy fats — olive oil, avocado, nuts." },
  "1293": { slug: "pufa_total", name: "Polyunsaturated fat", unit: "g", category: "other", description: "Essential fats — omega-3 & omega-6." },
  "601": { slug: "cholesterol", name: "Cholesterol", unit: "mg", category: "other", description: "Waxy substance — dietary cholesterol impacts blood cholesterol." },
  "1057": { slug: "water", name: "Water", unit: "g", category: "other", description: "Moisture content of the food." },
  // Folate variants
  "1177": { slug: "folate_food", name: "Folate (food)", unit: "µg", category: "vitamin", description: "Naturally occurring folate in food." },
  "1178": { slug: "folate_dfe", name: "Folate (DFE)", unit: "µg", category: "vitamin", description: "Dietary Folate Equivalents — natural + synthetic combined." },
  // Carotenes
  "321": { slug: "carotene_beta", name: "Beta-carotene", unit: "µg", category: "other", description: "Plant pigment — converts to Vitamin A." },
  "322": { slug: "carotene_alpha", name: "Alpha-carotene", unit: "µg", category: "other", description: "Plant pigment — converts to Vitamin A." },
  "337": { slug: "lycopene", name: "Lycopene", unit: "µg", category: "other", description: "Antioxidant — tomatoes, red fruits." },
  "338": { slug: "lutein_zeaxanthin", name: "Lutein + zeaxanthin", unit: "µg", category: "other", description: "Eye health — protects retina." },
};

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function humanizeName(rawName: string): { name: string; description?: string } {
  // USDA fatty acid names: "SFA 14:0", "MUFA 18:1", "PUFA 18:2 n-6 cc" etc.
  const faMatch = rawName.match(/^(SFA|MUFA|PUFA)\s+(\d+:\d+)/);
  if (faMatch) {
    const type = faMatch[1];
    const acid = faMatch[2];
    const full: Record<string, string> = {
      SFA: "Saturated fat",
      MUFA: "Monounsaturated fat",
      PUFA: "Polyunsaturated fat",
    };
    return {
      name: `${full[type]} (${acid})`,
      description: `${full[type]} — specific fatty acid ${acid}.`,
    };
  }
  // "Fatty acids, total saturated" → "Saturated fat"
  if (/fatty acids.*total.*saturated/i.test(rawName))
    return { name: "Saturated fat", description: "Solid fats — raise LDL cholesterol." };
  if (/fatty acids.*total.*monounsaturated/i.test(rawName))
    return { name: "Monounsaturated fat", description: "Healthy fats — olive oil, avocado, nuts." };
  if (/fatty acids.*total.*polyunsaturated/i.test(rawName))
    return { name: "Polyunsaturated fat", description: "Essential fats — omega-3 & omega-6." };
  if (/fatty acids.*total.*trans/i.test(rawName))
    return { name: "Trans fat", description: "Industrial fats — avoid." };

  // Generic: USDA names are often "Nutrient name, Symbol" (e.g. "Selenium, Se",
  // "Phosphorus, P"). Use the part before the comma as the display name,
  // and show the symbol in parentheses if different.
  const parts = rawName.split(",").map((s) => s.trim());
  if (parts.length >= 2) {
    const namePart = parts[0].replace(/^./, (c) => c.toUpperCase());
    const symbolPart = parts[1];
    // Only show symbol if it's short (1-2 chars) — it's a chemical symbol
    if (symbolPart.length <= 2) {
      return {
        name: namePart,
        description: `${namePart} (symbol: ${symbolPart}).`,
      };
    }
    return { name: namePart };
  }
  // No comma — just clean it up
  return { name: rawName.replace(/^./, (c) => c.toUpperCase()) };
}

export function mapUsdaNutrient(
  number: string | number,
  name: string,
  unitName: string,
): NutrientMeta {
  const key = String(number);
  const known = USDA_TO_SLUG[key];
  if (known) return known;
  const { name: humanName, description } = humanizeName(name);
  return {
    slug: slugify(name),
    name: humanName,
    unit: normalizeUnit(unitName),
    category: "other",
    description,
  };
}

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

// ---- RDI lookup via web search + LLM extraction ----

import { getDb } from "@/lib/db";
import { webSearch, webFetch } from "@/lib/websearch";
import { extractNutrientRdi } from "@/lib/extract";

export type NutrientRow = {
  slug: string;
  name: string;
  unit: string;
  category: string | null;
  rdi_value: number | null;
  rdi_per_kg_value: number | null;
  rdi_value_male: number | null;
  rdi_value_female: number | null;
  rdi_source_url: string | null;
  rdi_source_name: string | null;
};

export function getNutrientBySlug(slug: string): NutrientRow | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT slug, name, unit, category, rdi_value, rdi_per_kg_value, rdi_value_male, rdi_value_female,
              rdi_source_url, rdi_source_name
       FROM nutrients WHERE slug = ?`,
    )
    .get(slug) as NutrientRow | undefined;
  return row ?? null;
}

export function getNutrientByName(name: string): NutrientRow | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT slug, name, unit, category, rdi_value, rdi_per_kg_value, rdi_value_male, rdi_value_female,
              rdi_source_url, rdi_source_name
       FROM nutrients WHERE name = ? COLLATE NOCASE`,
    )
    .get(name) as NutrientRow | undefined;
  return row ?? null;
}

export async function lookupNutrientRdi(
  slugOrName: string,
  userId?: number | null,
): Promise<NutrientRow> {
  const slug = slugify(slugOrName);
  // Existing row?
  const existing = getNutrientBySlug(slug) ?? getNutrientByName(slugOrName);
  if (existing && existing.rdi_value != null) return existing;

  // Web search for the RDI.
  const results = await webSearch(
    `${slugOrName} recommended daily intake RDI ${existing?.unit ?? ""} adults`,
    { limit: 6 },
  );
  let page: Awaited<ReturnType<typeof webFetch>> | undefined;
  for (const r of results) {
    if (/nih|ods|efsa|mayoclinic|who|harvard|medline|healthline|verywell/i.test(r.url)) {
      try {
        page = await webFetch(r.url, { maxChars: 8000 });
        if (page.content && page.content.length > 200) break;
      } catch {
        // try next
      }
    }
  }

  const extracted = await extractNutrientRdi(slugOrName, results, page, userId);
  if (!extracted)
    throw new Error(
      `Couldn't find a credible RDI for "${slugOrName}" via web search. Try a more specific name.`,
    );

  const db = getDb();
  const finalSlug = slugify(extracted.nutrient_name);
  const now = new Date().toISOString();
  // Upsert the nutrient row with the RDI. Gendered columns are nullable —
  // only filled when the source gave sex-specific targets.
  db.prepare(
    `INSERT INTO nutrients (slug, name, unit, category, rdi_value, rdi_per_kg_value, rdi_value_male, rdi_value_female, rdi_source_url, rdi_source_name, rdi_fetched_at)
     VALUES (?, ?, ?, 'other', ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(slug) DO UPDATE SET
       name = excluded.name,
       unit = excluded.unit,
       rdi_value = excluded.rdi_value,
       rdi_per_kg_value = excluded.rdi_per_kg_value,
       rdi_value_male = excluded.rdi_value_male,
       rdi_value_female = excluded.rdi_value_female,
       rdi_source_url = excluded.rdi_source_url,
       rdi_source_name = excluded.rdi_source_name,
       rdi_fetched_at = excluded.rdi_fetched_at`,
  ).run(
    finalSlug,
    extracted.nutrient_name,
    extracted.unit,
    extracted.rdi_value,
    extracted.rdi_per_kg_value,
    extracted.rdi_value_male,
    extracted.rdi_value_female,
    extracted.source_url,
    extracted.source_name,
    now,
  );
  return getNutrientBySlug(finalSlug)!;
}
