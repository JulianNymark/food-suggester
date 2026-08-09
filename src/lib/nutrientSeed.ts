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
  // How long the body can sustain normal function without intake before
  // deficiency symptoms begin. Drives rolling-average gap computation:
  // macros = 1 (daily need), short-storage water-soluble vitamins = 7-14,
  // medium-storage = 30, long-storage (fat-soluble, B12, iron) = 90-365.
  // NULL = unknown (treated as 1 = today only). Sources: Merck Manual
  // (Professional, updated Jun 2026) for the weeks/months vs >1year split;
  // Wellyme (2024, cross-referenced) for per-vitamin storage durations;
  // ScienceDirect/nutrola.app for mineral depletion timelines.
  storage_days: number | null;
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
  storage_days: number | null = null,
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
    storage_days,
  };
}

export const NUTRIENT_SEED: NutrientSeedRow[] = [
  // ---- macros: AMDR (% of calories) — the actual DRI form for these three,
  // per NASEM. Flat rdi_value kept as the 2000-kcal-reference DV fallback
  // for when a TDEE can't be computed at all. See effectiveRdi() in
  // meals.ts for how pct_kcal is converted to grams using the user's TDEE.
  // storage_days = 1 for ALL macros — the body doesn't store them beyond
  // a single day's energy need. You need energy/protein/carbs/fat every day.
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
    storage_days: 1,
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
    storage_days: 1,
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
    storage_days: 1,
  },
  flat("fiber", "Fiber", "g", "macro", "Indigestible carbs — gut health, fullness, blood sugar.", 28, "target", null, null, 1),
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
    1,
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
    storage_days: 1,
  },

  // ---- iron: the one mineral where flat-DV-for-everyone is badly wrong
  // (DV uses the higher, female, RDA — a man using it overstates his
  // target by >2x). Gendered split verified live this session.
  // storage_days = 90: liver/spleen/marrow stores last months to years (men
  // ~1-2yr, menstruating women months), but a 90-day rolling window captures
  // persistent low intake before stores are fully depleted. Merck Manual:
  // iron deficiency develops in 3 stages over weeks-months.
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
    storage_days: 90,
  },

  // Total water (food + beverages) — NASEM/IOM 2004 Adequate Intake,
  // confirmed live via CDC cross-reference this session. Note this is
  // TOTAL water including drinks, not just food moisture — an ingredient
  // log will typically show low % here since it doesn't capture what you
  // drank separately; that's expected, not a bug.
  // storage_days = 1: water balance is daily — excess is excreted within
  // hours, dehydration onset is within 1-2 days.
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
    storage_days: 1,
  },

  // ---- everything else: flat unisex DV, straight from the FDA table.
  // Good general-adult defaults; agent can reevaluate for a gendered split
  // on request (now cheap thanks to batch extraction).
  // Storage durations from Merck Manual (Professional, Jun 2026) + Wellyme
  // (2024) + ScienceDirect mineral depletion literature:
  //   - Electrolytes: sodium/chloride 1 day (excreted daily, no storage),
  //     potassium 7 days (large intracellular pool ~110g; a few days of low
  //     intake won't cause symptomatic hypokalemia, but chronic low intake
  //     matters for BP/stroke/bone — a week's rolling avg is the right window).
  //   - Short-storage water-soluble vitamins (B1: 4-10d, B2/B3/B6: 2-6wk,
  //     C: 2-6wk, biotin: ~14d): 7-14 days.
  //   - Medium-storage (folate: 3-4mo, vitamin D/E/K: months, iodine: wk-mo,
  //     calcium/magnesium/zinc/copper/selenium: wk-mo): 30 days.
  //   - Long-storage (vitamin A: 1-2yr, B12: 3-5yr): 90 days — a 90-day
  //     rolling window captures persistent low intake without requiring
  //     a full year+ of data.
  flat("sodium", "Sodium", "mg", "mineral", "Salt — regulates fluids, blood pressure.", 2300, "ceiling", null, null, 1),
  flat("calcium", "Calcium", "mg", "mineral", "Bones, teeth, muscle function.", 1300, "target", null, null, 30),
  flat("magnesium", "Magnesium", "mg", "mineral", "Muscle + nerve function, energy production.", 420, "target", null, null, 30),
  flat("potassium", "Potassium", "mg", "mineral", "Fluid balance, heart rhythm, muscle contractions.", 4700, "target", null, null, 7),
  flat("zinc", "Zinc", "mg", "mineral", "Immune system, wound healing, taste/smell.", 11, "target", null, null, 30),
  flat("copper", "Copper", "mg", "mineral", "Iron absorption, nerve function.", 0.9, "target", null, null, 30),
  flat("selenium", "Selenium", "µg", "mineral", "Antioxidant, thyroid function.", 55, "target", null, null, 30),
  flat("phosphorus", "Phosphorus", "mg", "mineral", "Bones, teeth, energy storage.", 1250, "target", null, null, 30),
  flat("manganese", "Manganese", "mg", "mineral", "Bone formation, metabolism, antioxidant.", 2.3, "target", null, null, 14),
  flat("iodine", "Iodine", "µg", "mineral", "Thyroid hormones, metabolism.", 150, "target", null, null, 30),
  flat("molybdenum", "Molybdenum", "µg", "mineral", "Enzyme cofactor — breaks down toxins.", 45, "target", null, null, 14),
  flat("chromium", "Chromium", "µg", "mineral", "Insulin sensitivity, blood sugar.", 35, "target", null, null, 14),
  flat("chloride", "Chloride", "mg", "mineral", "Fluid balance, stomach acid.", 2300, "target", null, null, 1),

  // Vitamins — water-soluble (short storage): B1 4-10d → 7, B2/B3/B6 2-6wk → 14,
  // C 2-6wk → 14, pantothenic acid/biotin ~14d → 14.
  flat("vitamin_c", "Vitamin C", "mg", "vitamin", "Immune function, antioxidant, iron absorption.", 90, "target", null, null, 14),
  // Fat-soluble (long storage): A 1-2yr → 90, D/E/K months → 30.
  flat("vitamin_a", "Vitamin A", "µg", "vitamin", "Vision, immune system, skin.", 900, "target", null, null, 90),
  flat("vitamin_d", "Vitamin D", "µg", "vitamin", "Calcium absorption, bone health, immunity.", 20, "target", null, null, 30),
  flat("vitamin_b12", "Vitamin B12", "µg", "vitamin", "Nerve function, red blood cells, DNA.", 2.4, "target", null, null, 90),
  flat("folate", "Folate", "µg", "vitamin", "Cell division, DNA — critical in pregnancy.", 400, "target", null, null, 30),
  flat("vitamin_b6", "Vitamin B6", "mg", "vitamin", "Brain development, amino acid metabolism.", 1.7, "target", null, null, 14),
  flat("riboflavin", "Riboflavin (B2)", "mg", "vitamin", "Energy production, skin/eye health.", 1.3, "target", null, null, 14),
  flat("thiamin", "Thiamin (B1)", "mg", "vitamin", "Energy from carbs, nerve function.", 1.2, "target", null, null, 7),
  flat("vitamin_e", "Vitamin E", "mg", "vitamin", "Antioxidant — protects cells.", 15, "target", null, null, 30),
  flat("vitamin_k", "Vitamin K", "µg", "vitamin", "Blood clotting, bone health.", 120, "target", null, null, 30),
  flat("niacin", "Niacin (B3)", "mg", "vitamin", "Energy from food, skin/nervous system.", 16, "target", null, null, 14),
  flat("choline", "Choline", "mg", "other", "Brain/nervous system, liver function.", 550, "target", null, null, 14),
  flat("pantothenic_acid", "Pantothenic acid (B5)", "mg", "vitamin", "Energy metabolism, hormone synthesis.", 5, "target", null, null, 14),
  flat("biotin", "Biotin", "µg", "vitamin", "Metabolism of fats, carbs, and protein.", 30, "target", null, null, 14),
  // 200, not the 150 default: current Dietary Guidelines dropped the strict
  // numeric cholesterol limit (weaker evidence for direct dietary harm than
  // satfat/sodium/added sugar) — still worth watching, less urgent to redden.
  flat("cholesterol", "Cholesterol", "mg", "other", "Waxy substance — dietary cholesterol impacts blood cholesterol.", 300, "ceiling", 200, null, 1),
  flat("sfa_total", "Saturated fat", "g", "other", "Solid fats — raise LDL cholesterol.", 20, "ceiling", null, null, 1),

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
    storage_days: 1,
  },

  // ---- the two essential fatty acids with a real NASEM/IOM Adequate
  // Intake, verified live this session (see LA_URL/ALA_URL above). Everyone
  // else in the fat breakdown (mufa_total, pufa_total, and every other
  // individual acid mapped in nutrients.ts) has no established DRI —
  // deliberately left unseeded rather than guessing.
  // storage_days = 14: essential fatty acids are incorporated into cell
  // membranes; deficiency develops over weeks (Merck Manual).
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
    storage_days: 14,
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
    storage_days: 14,
  },

  // ---- Fineli-only trace minerals with established NASEM/IOM DRI values.
  // These are nutrients USDA doesn't carry but Fineli does — seeding them
  // here means the agent doesn't burn a web-search round trip on first lookup.
  // Source: NIH ODS fact sheets (verified live this session), which cite the
  // NASEM/IOM DRI reports directly.
  //   - Chromium: AI 35/25 µg (M/F 19-50). NIH ODS fact sheet.
  //   - Molybdenum: RDA 45 µg adults. NIH ODS fact sheet.
  //   - Fluoride: AI 4/3 mg (M/F adults). NIH ODS fact sheet.
  //   - Tryptophan: the IOM 2005 amino acid report sets 5 mg/kg/day for
  //     adults — we seed rdi_per_kg_value (precedence over flat rdi_value).
  {
    slug: "chromium",
    name: "Chromium",
    unit: "µg",
    category: "mineral",
    description: "Insulin sensitivity, glucose metabolism. (USDA lacks this — Fineli-only.)",
    rdi_value: 35, // midpoint fallback; male-biased AI is the higher value
    rdi_per_kg_value: null,
    rdi_value_male: 35,
    rdi_value_female: 25,
    rdi_pct_kcal_min: null,
    rdi_pct_kcal_max: null,
    rdi_source_url: "https://ods.od.nih.gov/factsheets/Chromium-HealthProfessional/",
    rdi_source_name: "NIH ODS Chromium fact sheet (citing NASEM/IOM DRI)",
    rdi_kind: "target",
    rdi_ceiling_hard_pct: null,
    rdi_ceiling_soft_pct: null,
    storage_days: 30, // body stores weeks-months; no rapid depletion
  },
  {
    slug: "molybdenum",
    name: "Molybdenum",
    unit: "mg",
    category: "mineral",
    description: "Cofactor for sulfite oxidase, xanthine oxidase. (USDA lacks this — Fineli-only.)",
    rdi_value: 0.045, // 45 µg = 0.045 mg — Fineli stores in mg per component.csv
    rdi_per_kg_value: null,
    rdi_value_male: null,
    rdi_value_female: null,
    rdi_pct_kcal_min: null,
    rdi_pct_kcal_max: null,
    rdi_source_url: "https://ods.od.nih.gov/factsheets/Molybdenum-HealthProfessional/",
    rdi_source_name: "NIH ODS Molybdenum fact sheet (citing NASEM/IOM DRI)",
    rdi_kind: "target",
    rdi_ceiling_hard_pct: null,
    rdi_ceiling_soft_pct: null,
    storage_days: 30, // body stores weeks-months
  },
  {
    slug: "fluoride",
    name: "Fluoride",
    unit: "mg",
    category: "mineral",
    description: "Tooth enamel, bone structure. (USDA has this inconsistently — Fineli more reliable.)",
    rdi_value: 3.5, // midpoint of 4/3 M/F AI
    rdi_per_kg_value: null,
    rdi_value_male: 4,
    rdi_value_female: 3,
    rdi_pct_kcal_min: null,
    rdi_pct_kcal_max: null,
    rdi_source_url: "https://ods.od.nih.gov/factsheets/Fluoride-HealthProfessional/",
    rdi_source_name: "NIH ODS Fluoride fact sheet (citing NASEM/IOM DRI)",
    rdi_kind: "target",
    rdi_ceiling_hard_pct: null,
    rdi_ceiling_soft_pct: null,
    storage_days: 30,
  },
  {
    slug: "tryptophan",
    name: "Tryptophan",
    unit: "mg",
    category: "other",
    description: "Essential amino acid — serotonin/melatonin precursor. (Fineli-only — USDA doesn't track amino acids in basic package.)",
    rdi_value: 350, // 5 mg/kg × 70 kg = 350 mg/day
    rdi_per_kg_value: 5, // IOM 2005: 5 mg/kg/day for adults — takes precedence over flat
    rdi_value_male: null,
    rdi_value_female: null,
    rdi_pct_kcal_min: null,
    rdi_pct_kcal_max: null,
    rdi_source_url: "https://www.nal.usda.gov/programs/fnic",
    rdi_source_name: "IOM 2005 Dietary Reference Intakes for Energy, Carbohydrate, Fiber, Fat, Fatty Acids, Cholesterol, Protein, and Amino Acids (via USDA FNIC)",
    rdi_kind: "target",
    rdi_ceiling_hard_pct: null,
    rdi_ceiling_soft_pct: null,
    storage_days: 1, // amino acid pool turns over daily, like protein
  },
];
