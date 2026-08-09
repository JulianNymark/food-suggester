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
  rdi_source_url: string | null;
  rdi_source_name: string | null;
  // target: over 100% is fine/good — deficiency is the concern (vitamins,
  // minerals, protein, fiber, essential fatty acids...).
  // ceiling: over 100% is the concern — the FDA/DGA's own "choose foods
  // lower in ___" list (saturated fat, sodium, added sugars) plus trans fat
  // (no safe level at all) and cholesterol (still framed as a limit on the
  // label). Everything else defaults to "target".
  rdi_kind: "target" | "ceiling";
  // Ceiling nutrients only: %RDI at which the bar is fully red. null = use
  // the generic default (150) in NutritionBreakdown.tsx. One-time default
  // per nutrient, same cost as every other seeded field here — not ongoing
  // maintenance, just a number we pick once and the agent can revise later.
  rdi_ceiling_hard_pct: number | null;
  // Ceiling nutrients only: %RDI at which the green→red gradient STARTS.
  // null = generic default (100) — bar stays green up to 100% then reddens
  // toward hard_pct. Lower = redden sooner, for nutrients with no safe/needed
  // intake where even a little should read as "watch this" (added sugars: 10).
  rdi_ceiling_soft_pct: number | null;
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

// Linoleic acid (omega-6, 18:2) — confirmed live via an FDA nutrient content
// claim notification page, which directly quotes the NASEM/IOM Dietary
// Reference Intakes report's AI: "17 and 12 g/d for men and women 19 through
// 50 years of age, respectively."
const LA_URL =
  "https://www.fda.gov/food/nutrition-food-labeling-and-critical-foods/nutrient-content-claims-notification-foods-and-dietary-supplements-containing-linoleic-acid";
const LA_SRC = "FDA nutrient content claim notification (citing NASEM/IOM Dietary Reference Intakes)";

// Alpha-linolenic acid (omega-3, 18:3) — confirmed live via the Federal
// Register proposed rule on omega-3 nutrient content claims, which quotes
// the IOM Final Report verbatim: "The AI for [ALA] is 1.6 and 1.1 g/day for
// men and women, respectively." Same document explicitly states the IOM
// Final Report does NOT establish an AI/RDA/UL for EPA or DHA — which is why
// those two (and every other individual fatty acid below) are deliberately
// left without a seeded RDI: there is no primary source to cite.
const ALA_URL =
  "https://www.federalregister.gov/documents/2007/11/27/E7-22991/food-labeling-nutrient-content-claims-alpha-linolenic-acid-eicosapentaenoic-acid-and-docosahexaenoic";
const ALA_SRC = "FDA Federal Register notice (citing NASEM/IOM Dietary Reference Intakes)";

function flat(
  slug: string,
  name: string,
  unit: string,
  category: NutrientSeedRow["category"],
  description: string,
  rdi_value: number,
  rdi_kind: NutrientSeedRow["rdi_kind"] = "target",
  rdi_ceiling_hard_pct: number | null = null,
  rdi_ceiling_soft_pct: number | null = null,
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
    rdi_kind,
    rdi_ceiling_hard_pct,
    rdi_ceiling_soft_pct,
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
    rdi_kind: "target",
    rdi_ceiling_hard_pct: null,
    rdi_ceiling_soft_pct: null,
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
    rdi_kind: "target",
    rdi_ceiling_hard_pct: null,
    rdi_ceiling_soft_pct: null,
  },
  {
    slug: "protein",
    name: "Protein",
    unit: "g",
    category: "macro",
    description: "Builds and repairs muscle, tissue, enzymes.",
    rdi_value: 84, // ~1.2 g/kg × 70kg reference adult
    rdi_per_kg_value: 1.2, // 2026 ISSN/PROT-AGE/Phillips optimal basal — the old 0.8 RDA is a nitrogen-balance deficiency floor, not a target (see extract.ts RDA-floor rule)
    rdi_value_male: null,
    rdi_value_female: null,
    rdi_pct_kcal_min: 10,
    rdi_pct_kcal_max: 35,
    rdi_source_url: AMDR_URL,
    rdi_source_name: AMDR_SRC,
    rdi_kind: "target",
    rdi_ceiling_hard_pct: null,
    rdi_ceiling_soft_pct: null,
  },
  flat("fiber", "Fiber", "g", "macro", "Indigestible carbs — gut health, fullness, blood sugar.", 28),
  // Added sugars — the headline "sugar" metric shown in the macro list. FDA
  // Daily Value is a 50g ceiling (sugars added during processing/prep +
  // syrups/honey/concentrated juices; excludes natural sugars in whole
  // fruit/dairy). This is the one with a real health limit, so it gets the
  // bar. WHO calls the same concept "free sugars" (slightly broader — also
  // includes sugars naturally present in honey/syrups/fruit juice
  // concentrates, which FDA folds into "added" anyway).
  flat(
    "added_sugars",
    "Added sugars",
    "g",
    "macro",
    "Sugars added during processing/prep — excludes natural sugars in fruit, dairy, etc. This is a ceiling, not a target: lower is better.",
    50,
    "ceiling",
    null, // hard_pct: generic default (150)
    10, // soft_pct: gradient starts at 10% — no safe/needed intake, so even a little should read as "watch this"
  ),
  // Total sugars (natural + added) deliberately has NO seeded RDI, and this
  // isn't just "no number exists yet" — it's that the number would be
  // actively misleading. Unlike sodium/satfat/trans fat (where less is
  // unambiguously better regardless of source), total sugar's health impact
  // depends entirely on WHERE it came from: fiber/water/micronutrients in
  // whole fruit and dairy slow absorption and make that sugar fine (even
  // protective per the 2026 AHA Dietary Guidance) — it's isolated sugar
  // (soda, candy, fruit juice without the fruit) that's the actual concern.
  // That's precisely why FDA/DGA split out Added Sugars as its own tracked
  // line (above) instead of capping total sugar. Forcing a "less is better"
  // bar onto this number — tried and reverted this session — would flag a
  // banana the same as candy. Demoted to "other" / the expandable nutrient
  // list: still recorded (USDA #2000, what a banana logs as "Sugars"), just
  // not the headline. rdi_kind stays "ceiling" only so it's correct if the
  // agent ever force-looks-up a number anyway.
  {
    slug: "sugars",
    name: "Total sugars",
    unit: "g",
    category: "other",
    description: "All simple sugars — natural (fruit/dairy) + added — combined. No progress bar on purpose: whole-fruit/dairy sugar (intrinsic sugars, per WHO) isn't something to minimize the way added sugar is, and this total can't tell the two apart. Track Added Sugars (above) instead — that's the number with a real ceiling.",
    rdi_value: null,
    rdi_per_kg_value: null,
    rdi_value_male: null,
    rdi_value_female: null,
    rdi_pct_kcal_min: null,
    rdi_pct_kcal_max: null,
    rdi_source_url: null,
    rdi_source_name: null,
    rdi_kind: "ceiling",
    rdi_ceiling_hard_pct: null,
    rdi_ceiling_soft_pct: null,
  },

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
    rdi_kind: "target",
    rdi_ceiling_hard_pct: null,
    rdi_ceiling_soft_pct: null,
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
    rdi_kind: "target",
    rdi_ceiling_hard_pct: null,
    rdi_ceiling_soft_pct: null,
  },

  // ---- everything else: flat unisex DV, straight from the FDA table.
  // Good general-adult defaults; agent can reevaluate for a gendered split
  // on request (now cheap thanks to batch extraction).
  flat("sodium", "Sodium", "mg", "mineral", "Salt — regulates fluids, blood pressure.", 2300, "ceiling"),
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
  // 200, not the 150 default: current Dietary Guidelines dropped the strict
  // numeric cholesterol limit (weaker evidence for direct dietary harm than
  // satfat/sodium/added sugar) — still worth watching, less urgent to redden.
  flat("cholesterol", "Cholesterol", "mg", "other", "Waxy substance — dietary cholesterol impacts blood cholesterol.", 300, "ceiling", 200),
  flat("sfa_total", "Saturated fat", "g", "other", "Solid fats — raise LDL cholesterol.", 20, "ceiling"),

  // Trans fat has NO numeric RDI anywhere (not on the FDA DV table, no
  // NASEM DRI — see nutrients.ts) but it's unambiguously a "minimize this"
  // nutrient (2015 FDA ruling: no safe level). Seeded with rdi_value: null
  // purely so rdi_kind syncs correctly once a row exists — see
  // seedNutrients() in db.ts for why this needs to be an explicit row.
  {
    slug: "trans_fat",
    name: "Trans fat",
    unit: "g",
    category: "other",
    description: "Raises LDL, lowers HDL — no safe level established; keep as close to zero as possible.",
    rdi_value: null,
    rdi_per_kg_value: null,
    rdi_value_male: null,
    rdi_value_female: null,
    rdi_pct_kcal_min: null,
    rdi_pct_kcal_max: null,
    rdi_source_url: null,
    rdi_source_name: null,
    rdi_kind: "ceiling",
    // 110, not the 150 default: no safe level exists at all for trans fat,
    // so even modest overage should read as urgent, not a slow gradient.
    rdi_ceiling_hard_pct: 110,
    rdi_ceiling_soft_pct: null,
  },

  // ---- the two essential fatty acids with a real NASEM/IOM Adequate
  // Intake, verified live this session (see LA_URL/ALA_URL above). Everyone
  // else in the fat breakdown (mufa_total, pufa_total, and every other
  // individual acid mapped in nutrients.ts) has no established DRI —
  // deliberately left unseeded rather than guessing.
  {
    slug: "pufa_18_2",
    name: "Polyunsaturated fat 18:2 (linoleic acid)",
    unit: "g",
    category: "other",
    description: "Essential omega-6 fat — vegetable oils, nuts, seeds.",
    rdi_value: 14.5, // midpoint fallback when gender unset
    rdi_per_kg_value: null,
    rdi_value_male: 17,
    rdi_value_female: 12,
    rdi_pct_kcal_min: null,
    rdi_pct_kcal_max: null,
    rdi_source_url: LA_URL,
    rdi_source_name: LA_SRC,
    rdi_kind: "target",
    rdi_ceiling_hard_pct: null,
    rdi_ceiling_soft_pct: null,
  },
  {
    slug: "pufa_18_3",
    name: "Polyunsaturated fat 18:3 (alpha-linolenic acid)",
    unit: "g",
    category: "other",
    description: "Essential omega-3 fat — flaxseed, walnuts, canola oil.",
    rdi_value: 1.35, // midpoint fallback when gender unset
    rdi_per_kg_value: null,
    rdi_value_male: 1.6,
    rdi_value_female: 1.1,
    rdi_pct_kcal_min: null,
    rdi_pct_kcal_max: null,
    rdi_source_url: ALA_URL,
    rdi_source_name: ALA_SRC,
    rdi_kind: "target",
    rdi_ceiling_hard_pct: null,
    rdi_ceiling_soft_pct: null,
  },
];
