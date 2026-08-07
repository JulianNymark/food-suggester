// Curated default RDI/DRI dataset, loaded into `nutrients` ONCE, only when
// the table is empty (fresh install). This exists because there is no
// machine-readable API for Dietary Reference Intakes (unlike USDA
// FoodData Central for food composition) — NASEM/NIH only publish DRI
// reports as PDF/HTML tables. Seeding known-stable values here means the
// agent doesn't have to spend a web-search-and-LLM-extraction round trip
// re-deriving the same ~30 well-established numbers on every fresh
// install, and removes the extraction-hallucination risk entirely for
// them. The agent can still call reevaluate_nutrient_rdi at any time to
// override a seeded value (e.g. once we/it finds a better gendered split
// for a nutrient only seeded flat below).
//
// Every value here was fetched live (this session) from a primary source
// and cross-checked, not recalled from training data:
//   - FDA_DV: "Daily Value on the Nutrition and Supplement Facts Labels"
//     https://www.fda.gov/food/nutrition-facts-label/daily-value-nutrition-and-supplement-facts-labels
//     (current as of 2024-03-05 per page footer; fetched 2026-08-07).
//     Flat, unisex, 2000-kcal-reference-diet values used on food labels.
//   - AMDR: Acceptable Macronutrient Distribution Ranges, cited directly
//     from the fetched CFP article reproducing the NASEM/IOM 2002/2005
//     "Dietary Reference Intakes for Energy, Carbohydrate, Fiber, Fat,
//     Fatty Acids, Cholesterol, Protein, and Amino Acids" report:
//     https://pmc.ncbi.nlm.nih.gov/articles/PMC1479724/
//   - IRON_GENDER: male/female RDA split confirmed via a live 2026 source
//     (dricalculator.com/dri-chart, itself citing NASEM) fetched this
//     session — the single nutrient where the flat DV (set to the higher,
//     female, value) would badly overstate a male target if used unisex.
//
// Deliberately NOT seeded flat-only for other big-swing-by-sex nutrients
// (zinc, vitamin A, magnesium, vitamin C, etc.) — we didn't independently
// verify a gendered split for those live this session, so they start with
// only the unisex DV fallback and a null gendered split. The agent's
// reevaluate_nutrient_rdi (or a future seed update, once someone
// live-verifies more tables) fills those in on request rather than us
// guessing numbers from memory.
//
// Units, categories, and descriptions here intentionally mirror
// USDA_TO_SLUG in nutrients.ts so seeded rows join cleanly with USDA
// ingredient data.

export type NutrientSeedRow = {
  slug: string;
  name: string;
  unit: string;
  category: "macro" | "vitamin" | "mineral" | "other";
  description: string;
  rdi_value: number | null;
  rdi_per_kg_value: number | null;
  rdi_value_male: number | null;
  rdi_value_female: number | null;
  rdi_pct_kcal_min: number | null;
  rdi_pct_kcal_max: number | null;
  rdi_source_url: string;
  rdi_source_name: string;
};

const FDA_DV_URL =
  "https://www.fda.gov/food/nutrition-facts-label/daily-value-nutrition-and-supplement-facts-labels";
const FDA_DV = "FDA Daily Value reference table";

const AMDR_URL = "https://pmc.ncbi.nlm.nih.gov/articles/PMC1479724/";
const AMDR_SRC = "NASEM/IOM Dietary Reference Intakes (via Can Fam Physician summary)";

const IRON_URL = "https://dricalculator.com/dri-chart/";
const IRON_SRC = "DRI Calculator chart (NASEM-sourced)";

const WATER_URL = "https://www.cdc.gov/nchs/products/databriefs/db242.htm";
const WATER_SRC = "CDC (citing NASEM/IOM 2004 Adequate Intake)";

function flat(
  slug: string,
  name: string,
  unit: string,
  category: NutrientSeedRow["category"],
  description: string,
  rdi_value: number,
): NutrientSeedRow {
  return {
    slug,
    name,
    unit,
    category,
    description,
    rdi_value,
    rdi_per_kg_value: null,
    rdi_value_male: null,
    rdi_value_female: null,
    rdi_pct_kcal_min: null,
    rdi_pct_kcal_max: null,
    rdi_source_url: FDA_DV_URL,
    rdi_source_name: FDA_DV,
  };
}

export const NUTRIENT_SEED: NutrientSeedRow[] = [
  // ---- macros: AMDR (% of calories) — the actual DRI form for these three,
  // per NASEM. Flat rdi_value kept as the 2000-kcal-reference DV fallback
  // for when a TDEE can't be computed at all. See effectiveRdi() in
  // meals.ts for how pct_kcal is converted to grams using the user's TDEE.
  {
    slug: "carbohydrate",
    name: "Carbohydrate",
    unit: "g",
    category: "macro",
    description: "Your body's main energy source — sugars, starches, fiber.",
    rdi_value: 275,
    rdi_per_kg_value: null,
    rdi_value_male: null,
    rdi_value_female: null,
    rdi_pct_kcal_min: 45,
    rdi_pct_kcal_max: 65,
    rdi_source_url: AMDR_URL,
    rdi_source_name: AMDR_SRC,
  },
  {
    slug: "fat",
    name: "Total fat",
    unit: "g",
    category: "macro",
    description: "All fats combined (saturated, unsaturated, trans).",
    rdi_value: 78,
    rdi_per_kg_value: null,
    rdi_value_male: null,
    rdi_value_female: null,
    rdi_pct_kcal_min: 20,
    rdi_pct_kcal_max: 35,
    rdi_source_url: AMDR_URL,
    rdi_source_name: AMDR_SRC,
  },
  {
    slug: "protein",
    name: "Protein",
    unit: "g",
    category: "macro",
    description: "Builds and repairs muscle, tissue, enzymes.",
    rdi_value: 50,
    rdi_per_kg_value: 0.8, // takes precedence over AMDR% in effectiveRdi() — it's a real RDA, not a floor
    rdi_value_male: null,
    rdi_value_female: null,
    rdi_pct_kcal_min: 10,
    rdi_pct_kcal_max: 35,
    rdi_source_url: AMDR_URL,
    rdi_source_name: AMDR_SRC,
  },
  flat("fiber", "Fiber", "g", "macro", "Indigestible carbs — gut health, fullness, blood sugar.", 28),

  // ---- iron: the one mineral where flat-DV-for-everyone is badly wrong
  // (DV uses the higher, female, RDA — a man using it overstates his
  // target by >2x). Gendered split verified live this session.
  {
    slug: "iron",
    name: "Iron",
    unit: "mg",
    category: "mineral",
    description: "Carries oxygen in blood; prevents anemia.",
    rdi_value: 14, // neutral fallback when gender unset — midpoint-ish, not itself an official target
    rdi_per_kg_value: null,
    rdi_value_male: 8,
    rdi_value_female: 18,
    rdi_pct_kcal_min: null,
    rdi_pct_kcal_max: null,
    rdi_source_url: IRON_URL,
    rdi_source_name: IRON_SRC,
  },

  // Total water (food + beverages) — NASEM/IOM 2004 Adequate Intake,
  // confirmed live via CDC cross-reference this session. Note this is
  // TOTAL water including drinks, not just food moisture — an ingredient
  // log will typically show low % here since it doesn't capture what you
  // drank separately; that's expected, not a bug.
  {
    slug: "water",
    name: "Water",
    unit: "g",
    category: "other",
    description: "Moisture + fluid intake — hydration, temperature regulation, nutrient transport.",
    rdi_value: 3200,
    rdi_per_kg_value: null,
    rdi_value_male: 3700,
    rdi_value_female: 2700,
    rdi_pct_kcal_min: null,
    rdi_pct_kcal_max: null,
    rdi_source_url: WATER_URL,
    rdi_source_name: WATER_SRC,
  },

  // ---- everything else: flat unisex DV, straight from the FDA table.
  // Good general-adult defaults; agent can reevaluate for a gendered split
  // on request (now cheap thanks to batch extraction).
  flat("sodium", "Sodium", "mg", "mineral", "Salt — regulates fluids, blood pressure.", 2300),
  flat("calcium", "Calcium", "mg", "mineral", "Bones, teeth, muscle function.", 1300),
  flat("magnesium", "Magnesium", "mg", "mineral", "Muscle + nerve function, energy production.", 420),
  flat("potassium", "Potassium", "mg", "mineral", "Fluid balance, heart rhythm, muscle contractions.", 4700),
  flat("zinc", "Zinc", "mg", "mineral", "Immune system, wound healing, taste/smell.", 11),
  flat("copper", "Copper", "mg", "mineral", "Iron absorption, nerve function.", 0.9),
  flat("selenium", "Selenium", "µg", "mineral", "Antioxidant, thyroid function.", 55),
  flat("phosphorus", "Phosphorus", "mg", "mineral", "Bones, teeth, energy storage.", 1250),
  flat("manganese", "Manganese", "mg", "mineral", "Bone formation, metabolism, antioxidant.", 2.3),
  flat("iodine", "Iodine", "µg", "mineral", "Thyroid hormones, metabolism.", 150),
  flat("molybdenum", "Molybdenum", "µg", "mineral", "Enzyme cofactor — breaks down toxins.", 45),
  flat("chromium", "Chromium", "µg", "mineral", "Insulin sensitivity, blood sugar.", 35),
  flat("chloride", "Chloride", "mg", "mineral", "Fluid balance, stomach acid.", 2300),

  flat("vitamin_c", "Vitamin C", "mg", "vitamin", "Immune function, antioxidant, iron absorption.", 90),
  flat("vitamin_a", "Vitamin A", "µg", "vitamin", "Vision, immune system, skin.", 900),
  flat("vitamin_d", "Vitamin D", "µg", "vitamin", "Calcium absorption, bone health, immunity.", 20),
  flat("vitamin_b12", "Vitamin B12", "µg", "vitamin", "Nerve function, red blood cells, DNA.", 2.4),
  flat("folate", "Folate", "µg", "vitamin", "Cell division, DNA — critical in pregnancy.", 400),
  flat("vitamin_b6", "Vitamin B6", "mg", "vitamin", "Brain development, amino acid metabolism.", 1.7),
  flat("riboflavin", "Riboflavin (B2)", "mg", "vitamin", "Energy production, skin/eye health.", 1.3),
  flat("thiamin", "Thiamin (B1)", "mg", "vitamin", "Energy from carbs, nerve function.", 1.2),
  flat("vitamin_e", "Vitamin E", "mg", "vitamin", "Antioxidant — protects cells.", 15),
  flat("vitamin_k", "Vitamin K", "µg", "vitamin", "Blood clotting, bone health.", 120),
  flat("niacin", "Niacin (B3)", "mg", "vitamin", "Energy from food, skin/nervous system.", 16),
  flat("choline", "Choline", "mg", "other", "Brain/nervous system, liver function.", 550),
  flat("pantothenic_acid", "Pantothenic acid (B5)", "mg", "vitamin", "Energy metabolism, hormone synthesis.", 5),
  flat("biotin", "Biotin", "µg", "vitamin", "Metabolism of fats, carbs, and protein.", 30),
  flat("cholesterol", "Cholesterol", "mg", "other", "Waxy substance — dietary cholesterol impacts blood cholesterol.", 300),
  flat("sfa_total", "Saturated fat", "g", "other", "Solid fats — raise LDL cholesterol.", 20),
];
