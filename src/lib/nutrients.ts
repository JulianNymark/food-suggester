// USDA FoodData Central nutrient NUMBER → our canonical slug.
// The number (e.g. "208" for Energy, "404" for Thiamin) is the stable,
// documented USDA nutrient identifier. The internal `id` field (e.g. 1008,
// 1165) is a database PK that is NOT documented and was the source of a
// systematic mapping bug — do not key by id.
// Unknown numbers are stored under a slug derived from the USDA name so the
// agent can later look up their RDI.

export type NutrientMeta = {
  slug: string;
  name: string;
  unit: string;
  category: "macro" | "vitamin" | "mineral" | "other";
  description?: string;
};

// USDA nutrient number → canonical slug. Verified against USDA API ground
// truth (salmon, spinach, peanut butter, infant formula, mussels, etc.).
// USDA returns TWO energy nutrients: #208 (kcal) and #268 (kJ). We
// standardize on kcal — only #208 is mapped here. #268 is deliberately
// dropped at insert (see insertUsdaNutrients) so a kJ value never creates a
// duplicate `energy_kj` nutrient nor clobbers the kcal `energy` slot. The
// known energy_kj→energy overlap is seeded in nutrient_overlaps so
// scan_data_quality can flag any future recurrence.
const USDA_TO_SLUG: Record<string, NutrientMeta> = {
  // ── Macros ──
  "208": { slug: "energy", name: "Energy", unit: "kcal", category: "macro", description: "Calories — fuel for your body." },
  "204": { slug: "fat", name: "Total fat", unit: "g", category: "macro", description: "All fats combined (saturated, unsaturated, trans)." },
  "205": { slug: "carbohydrate", name: "Carbohydrate", unit: "g", category: "macro", description: "Your body's main energy source — sugars, starches, fiber." },
  "203": { slug: "protein", name: "Protein", unit: "g", category: "macro", description: "Builds and repairs muscle, tissue, enzymes." },
  "291": { slug: "fiber", name: "Fiber", unit: "g", category: "macro", description: "Indigestible carbs — gut health, fullness, blood sugar." },
  "269": { slug: "sugars", name: "Total sugars", unit: "g", category: "other", description: "All simple sugars — natural (fruit/dairy) + added — combined. No official Daily Value exists for this total — the FDA only sets a ceiling for Added Sugars (see above), since natural sugars in whole fruit/dairy aren't capped." },
  // ── Minerals ──
  "307": { slug: "sodium", name: "Sodium", unit: "mg", category: "mineral", description: "Salt — regulates fluids, blood pressure." },
  "301": { slug: "calcium", name: "Calcium", unit: "mg", category: "mineral", description: "Bones, teeth, muscle function." },
  "303": { slug: "iron", name: "Iron", unit: "mg", category: "mineral", description: "Carries oxygen in blood; prevents anemia." },
  "304": { slug: "magnesium", name: "Magnesium", unit: "mg", category: "mineral", description: "Muscle + nerve function, energy production." },
  "306": { slug: "potassium", name: "Potassium", unit: "mg", category: "mineral", description: "Fluid balance, heart rhythm, muscle contractions." },
  "309": { slug: "zinc", name: "Zinc", unit: "mg", category: "mineral", description: "Immune system, wound healing, taste/smell." },
  "312": { slug: "copper", name: "Copper", unit: "mg", category: "mineral", description: "Iron absorption, nerve function." },
  "317": { slug: "selenium", name: "Selenium", unit: "µg", category: "mineral", description: "Antioxidant, thyroid function." },
  "305": { slug: "phosphorus", name: "Phosphorus", unit: "mg", category: "mineral", description: "Bones, teeth, energy storage." },
  "315": { slug: "manganese", name: "Manganese", unit: "mg", category: "mineral", description: "Bone formation, metabolism, antioxidant." },
  "314": { slug: "iodine", name: "Iodine", unit: "µg", category: "mineral", description: "Thyroid hormones, metabolism." },
  // ── Vitamins ──
  "401": { slug: "vitamin_c", name: "Vitamin C", unit: "mg", category: "vitamin", description: "Immune function, antioxidant, iron absorption." },
  "320": { slug: "vitamin_a", name: "Vitamin A", unit: "µg", category: "vitamin", description: "Vision, immune system, skin." },
  "328": { slug: "vitamin_d", name: "Vitamin D", unit: "µg", category: "vitamin", description: "Calcium absorption, bone health, immunity." },
  "418": { slug: "vitamin_b12", name: "Vitamin B12", unit: "µg", category: "vitamin", description: "Nerve function, red blood cells, DNA." },
  "417": { slug: "folate", name: "Folate", unit: "µg", category: "vitamin", description: "Cell division, DNA — critical in pregnancy." },
  "415": { slug: "vitamin_b6", name: "Vitamin B6", unit: "mg", category: "vitamin", description: "Brain development, amino acid metabolism." },
  "405": { slug: "riboflavin", name: "Riboflavin (B2)", unit: "mg", category: "vitamin", description: "Energy production, skin/eye health." },
  "404": { slug: "thiamin", name: "Thiamin (B1)", unit: "mg", category: "vitamin", description: "Energy from carbs, nerve function." },
  "323": { slug: "vitamin_e", name: "Vitamin E", unit: "mg", category: "vitamin", description: "Antioxidant — protects cells." },
  "430": { slug: "vitamin_k", name: "Vitamin K", unit: "µg", category: "vitamin", description: "Blood clotting, bone health." },
  "406": { slug: "niacin", name: "Niacin (B3)", unit: "mg", category: "vitamin", description: "Energy from food, skin/nervous system." },
  "421": { slug: "choline", name: "Choline", unit: "mg", category: "other", description: "Brain/nervous system, liver function." },
  "410": { slug: "pantothenic_acid", name: "Pantothenic acid (B5)", unit: "mg", category: "vitamin", description: "Energy metabolism, hormone synthesis." },
  "431": { slug: "folic_acid", name: "Folic acid", unit: "µg", category: "vitamin", description: "Synthetic folate — cell division, pregnancy-critical." },
  // ── Other: water, caffeine, cholesterol ──
  "255": { slug: "water", name: "Water", unit: "g", category: "other", description: "Moisture content of the food." },
  "262": { slug: "caffeine", name: "Caffeine", unit: "mg", category: "other", description: "Stimulant — coffee, tea, energy drinks." },
  "263": { slug: "theobromine", name: "Theobromine", unit: "mg", category: "other", description: "Mild stimulant — chocolate, cocoa." },
  "601": { slug: "cholesterol", name: "Cholesterol", unit: "mg", category: "other", description: "Waxy substance — dietary cholesterol impacts blood cholesterol." },
  // ── Fatty acid totals ──
  "606": { slug: "sfa_total", name: "Saturated fat", unit: "g", category: "other", description: "Solid fats — raise LDL cholesterol." },
  "645": { slug: "mufa_total", name: "Monounsaturated fat", unit: "g", category: "other", description: "Healthy fats — olive oil, avocado, nuts. No separate Daily Value (tracked as part of Total fat's AMDR)." },
  "646": { slug: "pufa_total", name: "Polyunsaturated fat", unit: "g", category: "other", description: "Essential fats — omega-3 & omega-6. No separate Daily Value (tracked as part of Total fat's AMDR), though two of its components below (linoleic, alpha-linolenic acid) have their own targets." },
  "605": { slug: "trans_fat", name: "Trans fat", unit: "g", category: "other", description: "Raises LDL, lowers HDL — no safe level established (not on the FDA Daily Value table); keep as close to zero as possible." },
  // ── Individual saturated fatty acids ──
  "607": { slug: "sfa_4_0", name: "Saturated fat 4:0 (butyric acid)", unit: "g", category: "other", description: "Short-chain saturated fat — dairy fat." },
  "608": { slug: "sfa_6_0", name: "Saturated fat 6:0 (caproic acid)", unit: "g", category: "other", description: "Short-chain saturated fat — dairy, coconut, palm kernel oil." },
  "609": { slug: "sfa_8_0", name: "Saturated fat 8:0 (caprylic acid)", unit: "g", category: "other", description: "Medium-chain saturated fat — coconut, palm kernel oil." },
  "610": { slug: "sfa_10_0", name: "Saturated fat 10:0 (capric acid)", unit: "g", category: "other", description: "Medium-chain saturated fat — coconut, palm kernel oil, dairy." },
  "611": { slug: "sfa_12_0", name: "Saturated fat 12:0 (lauric acid)", unit: "g", category: "other", description: "Medium-chain saturated fat — coconut oil, palm kernel oil." },
  "612": { slug: "sfa_14_0", name: "Saturated fat 14:0 (myristic acid)", unit: "g", category: "other", description: "Saturated fat — dairy, coconut, palm oil." },
  "613": { slug: "sfa_16_0", name: "Saturated fat 16:0 (palmitic acid)", unit: "g", category: "other", description: "The most common dietary saturated fat — palm oil, meat, dairy." },
  "614": { slug: "sfa_18_0", name: "Saturated fat 18:0 (stearic acid)", unit: "g", category: "other", description: "Saturated fat — cocoa butter, meat, dairy; largely neutral effect on LDL." },
  // ── Individual monounsaturated fatty acids ──
  "626": { slug: "mufa_16_1", name: "Monounsaturated fat 16:1 (palmitoleic acid)", unit: "g", category: "other", description: "Monounsaturated fat found in fish oils, macadamia, sea buckthorn." },
  "617": { slug: "mufa_18_1", name: "Monounsaturated fat 18:1 (oleic acid)", unit: "g", category: "other", description: "The main monounsaturated fat in olive oil, avocado, nuts." },
  "628": { slug: "mufa_20_1", name: "Monounsaturated fat 20:1 (gadoleic acid)", unit: "g", category: "other", description: "Monounsaturated fat found in fish oils and some seed oils." },
  "630": { slug: "mufa_22_1", name: "Monounsaturated fat 22:1 (erucic acid)", unit: "g", category: "other", description: "Monounsaturated fat found in mustard/rapeseed oil; regulated in food due to toxicity at high intake." },
  // ── Individual polyunsaturated fatty acids ──
  "618": { slug: "pufa_18_2", name: "Polyunsaturated fat 18:2 (linoleic acid)", unit: "g", category: "other", description: "Essential omega-6 fat — vegetable oils, nuts, seeds." },
  "619": { slug: "pufa_18_3", name: "Polyunsaturated fat 18:3 (alpha-linolenic acid)", unit: "g", category: "other", description: "Essential omega-3 fat — flaxseed, walnuts, canola oil." },
  "627": { slug: "pufa_18_4", name: "Polyunsaturated fat 18:4 (stearidonic acid)", unit: "g", category: "other", description: "Omega-3 fat found in some seed oils and fish." },
  "620": { slug: "pufa_20_4", name: "Polyunsaturated fat 20:4 (arachidonic acid)", unit: "g", category: "other", description: "Omega-6 fat found in meat, eggs, poultry." },
  "629": { slug: "pufa_20_5_epa", name: "Polyunsaturated fat 20:5 n-3 (EPA)", unit: "g", category: "other", description: "Long-chain omega-3 fat — fatty fish, fish oil." },
  "631": { slug: "pufa_22_5_dpa", name: "Polyunsaturated fat 22:5 n-3 (DPA)", unit: "g", category: "other", description: "Long-chain omega-3 fat — intermediate between EPA and DHA." },
  "621": { slug: "pufa_22_6_dha", name: "Polyunsaturated fat 22:6 n-3 (DHA)", unit: "g", category: "other", description: "Long-chain omega-3 fat — fatty fish; critical structural fat in brain/eye tissue." },
  // ── Folate variants ──
  "432": { slug: "folate_food", name: "Folate (food)", unit: "µg", category: "vitamin", description: "Naturally occurring folate in food." },
  "435": { slug: "folate_dfe", name: "Folate (DFE)", unit: "µg", category: "vitamin", description: "Dietary Folate Equivalents — natural + synthetic combined." },
  // ── Carotenes ──
  "321": { slug: "carotene_beta", name: "Beta-carotene", unit: "µg", category: "other", description: "Plant pigment — converts to Vitamin A." },
  "322": { slug: "carotene_alpha", name: "Alpha-carotene", unit: "µg", category: "other", description: "Plant pigment — converts to Vitamin A." },
  "337": { slug: "lycopene", name: "Lycopene", unit: "µg", category: "other", description: "Antioxidant — tomatoes, red fruits." },
  "338": { slug: "lutein_zeaxanthin", name: "Lutein + zeaxanthin", unit: "µg", category: "other", description: "Eye health — protects retina." },
};

// ── Fineli (EuroFIR EUFDNAME) → our slug ──
// Fineli basic package 2 ships 74 components. ~50 map to existing USDA slugs;
// the rest are nutrients USDA doesn't carry (Cr, Mo, F, sterols, flavonoids,
// individual sugars, amino acids). Energy (ENERC) is in kJ and converted to
// kcal at import via convertEnergy() so it lands in the same `energy` slug.
export const FINELI_TO_SLUG: Record<string, NutrientMeta> = {
  // ── Macros ──
  ENERC: { slug: "energy", name: "Energy", unit: "kcal", category: "macro", description: "Calories — fuel for your body." },
  FAT: { slug: "fat", name: "Total fat", unit: "g", category: "macro", description: "All fats combined (saturated, unsaturated, trans)." },
  PROT: { slug: "protein", name: "Protein", unit: "g", category: "macro", description: "Builds and repairs muscle, tissue, enzymes." },
  CHOCDF: { slug: "carbohydrate", name: "Carbohydrate", unit: "g", category: "macro", description: "By difference — your body's main energy source." },
  CHOAVL: { slug: "carbohydrate", name: "Carbohydrate (available)", unit: "g", category: "macro", description: "Available carbs (total minus fiber) — your body's main energy source." },
  FIBC: { slug: "fiber", name: "Fiber", unit: "g", category: "macro", description: "Indigestible carbs — gut health, fullness, blood sugar." },
  FIBT: { slug: "fiber", name: "Fiber (total dietary)", unit: "g", category: "macro", description: "Indigestible carbs — gut health, fullness, blood sugar." },
  SUGAR: { slug: "sugars", name: "Total sugars", unit: "g", category: "other", description: "All simple sugars — natural (fruit/dairy) + added — combined." },
  ALC: { slug: "alcohol", name: "Alcohol", unit: "g", category: "other", description: "Ethanol." },
  WATER: { slug: "water", name: "Water", unit: "g", category: "other", description: "Moisture content of the food." },
  // ── Minerals (Cr/Mo/F are the headline additions vs USDA) ──
  CA: { slug: "calcium", name: "Calcium", unit: "mg", category: "mineral", description: "Bones, teeth, muscle function." },
  FE: { slug: "iron", name: "Iron", unit: "mg", category: "mineral", description: "Carries oxygen in blood; prevents anemia." },
  MG: { slug: "magnesium", name: "Magnesium", unit: "mg", category: "mineral", description: "Muscle + nerve function, energy production." },
  K: { slug: "potassium", name: "Potassium", unit: "mg", category: "mineral", description: "Fluid balance, heart rhythm, muscle contractions." },
  NA: { slug: "sodium", name: "Sodium", unit: "mg", category: "mineral", description: "Salt — regulates fluids, blood pressure." },
  ZN: { slug: "zinc", name: "Zinc", unit: "mg", category: "mineral", description: "Immune system, wound healing, taste/smell." },
  CU: { slug: "copper", name: "Copper", unit: "mg", category: "mineral", description: "Iron absorption, nerve function." },
  SE: { slug: "selenium", name: "Selenium", unit: "µg", category: "mineral", description: "Antioxidant, thyroid function." },
  P: { slug: "phosphorus", name: "Phosphorus", unit: "mg", category: "mineral", description: "Bones, teeth, energy storage." },
  MN: { slug: "manganese", name: "Manganese", unit: "mg", category: "mineral", description: "Bone formation, metabolism, antioxidant." },
  ID: { slug: "iodine", name: "Iodine", unit: "µg", category: "mineral", description: "Thyroid hormones, metabolism." },
  CR: { slug: "chromium", name: "Chromium", unit: "µg", category: "mineral", description: "Insulin sensitivity, glucose metabolism. (USDA lacks this — Fineli-only.)" },
  MO: { slug: "molybdenum", name: "Molybdenum", unit: "mg", category: "mineral", description: "Cofactor for sulfite oxidase, xanthine oxidase. (USDA lacks this — Fineli-only.)" },
  FD: { slug: "fluoride", name: "Fluoride", unit: "mg", category: "mineral", description: "Tooth enamel, bone structure. (USDA has this inconsistently — Fineli more reliable.)" },
  NACL: { slug: "salt", name: "Salt (NaCl)", unit: "mg", category: "mineral", description: "Sodium chloride — distinct from sodium alone; EU/Finnish labeling convention." },
  // ── Vitamins ──
  VITC: { slug: "vitamin_c", name: "Vitamin C", unit: "mg", category: "vitamin", description: "Immune function, antioxidant, iron absorption." },
  VITA: { slug: "vitamin_a", name: "Vitamin A", unit: "µg", category: "vitamin", description: "Vision, immune system, skin." },
  RETOL: { slug: "retinol", name: "Retinol", unit: "µg", category: "vitamin", description: "Preformed vitamin A (animal sources)." },
  CARTB: { slug: "carotene_beta", name: "Beta-carotene", unit: "µg", category: "other", description: "Plant pigment — converts to Vitamin A." },
  CAROTENS: { slug: "carotenoids_total", name: "Carotenoids (total)", unit: "µg", category: "other", description: "Plant pigments — provitamin A + antioxidants. (Fineli-only — USDA tracks individual carotenoids but not this sum.)" },
  VITD: { slug: "vitamin_d", name: "Vitamin D", unit: "µg", category: "vitamin", description: "Calcium absorption, bone health, immunity." },
  VITE: { slug: "vitamin_e", name: "Vitamin E", unit: "mg", category: "vitamin", description: "Antioxidant — protects cells." },
  VITK: { slug: "vitamin_k", name: "Vitamin K", unit: "µg", category: "vitamin", description: "Blood clotting, bone health." },
  THIA: { slug: "thiamin", name: "Thiamin (B1)", unit: "mg", category: "vitamin", description: "Energy from carbs, nerve function." },
  RIBF: { slug: "riboflavin", name: "Riboflavin (B2)", unit: "mg", category: "vitamin", description: "Energy production, skin/eye health." },
  NIA: { slug: "niacin", name: "Niacin (B3)", unit: "mg", category: "vitamin", description: "Energy from food, skin/nervous system." },
  NIAEQ: { slug: "niacin_equivalents", name: "Niacin equivalents", unit: "mg", category: "vitamin", description: "Niacin + tryptophan-derived niacin combined. (Fineli-only — USDA reports preformed niacin separately.)" },
  VITB12: { slug: "vitamin_b12", name: "Vitamin B12", unit: "µg", category: "vitamin", description: "Nerve function, red blood cells, DNA." },
  VITPYRID: { slug: "vitamin_b6", name: "Vitamin B6", unit: "mg", category: "vitamin", description: "Brain development, amino acid metabolism." },
  FOL: { slug: "folate", name: "Folate", unit: "µg", category: "vitamin", description: "Cell division, DNA — critical in pregnancy." },
  // ── Fats + fatty acids ──
  FASAT: { slug: "sfa_total", name: "Saturated fat", unit: "g", category: "other", description: "Solid fats — raise LDL cholesterol." },
  FAMCIS: { slug: "mufa_total", name: "Monounsaturated fat", unit: "g", category: "other", description: "Healthy fats — olive oil, avocado, nuts." },
  FAPU: { slug: "pufa_total", name: "Polyunsaturated fat", unit: "g", category: "other", description: "Essential fats — omega-3 & omega-6." },
  FATRN: { slug: "trans_fat", name: "Trans fat", unit: "g", category: "other", description: "Raises LDL, lowers HDL — no safe level." },
  FAPUN3: { slug: "omega_3_total", name: "Omega-3 (total)", unit: "g", category: "other", description: "Total n-3 polyunsaturated fats — ALA + EPA + DHA + DPA. (Fineli-only — USDA tracks individual n-3 fatty acids but not this sum.)" },
  FAPUN6: { slug: "omega_6_total", name: "Omega-6 (total)", unit: "g", category: "other", description: "Total n-6 polyunsaturated fats. (Fineli-only — USDA tracks individual n-6 fatty acids but not this sum.)" },
  F18D2CN6: { slug: "pufa_18_2", name: "Linoleic acid (18:2 n-6)", unit: "g", category: "other", description: "Essential omega-6 fat — vegetable oils, nuts, seeds." },
  F18D3N3: { slug: "pufa_18_3", name: "ALA (18:3 n-3)", unit: "g", category: "other", description: "Essential omega-3 fat — flaxseed, walnuts, canola oil." },
  F20D5N3: { slug: "pufa_20_5_epa", name: "EPA (20:5 n-3)", unit: "g", category: "other", description: "Long-chain omega-3 fat — fatty fish, fish oil." },
  F22D6N3: { slug: "pufa_22_6_dha", name: "DHA (22:6 n-3)", unit: "g", category: "other", description: "Long-chain omega-3 fat — fatty fish; brain/eye tissue." },
  F20D4N6: { slug: "pufa_20_4", name: "Arachidonic acid (20:4 n-6)", unit: "g", category: "other", description: "Omega-6 fat found in meat, eggs, poultry." },
  CHOLE: { slug: "cholesterol", name: "Cholesterol", unit: "mg", category: "other", description: "Dietary cholesterol." },
  STERT: { slug: "sterols_total", name: "Sterols (total)", unit: "mg", category: "other", description: "Plant + animal sterols combined. (Fineli-only — USDA doesn't track this sum.)" },
  // ── Individual sugars, starch, fiber components ──
  STARCH: { slug: "starch", name: "Starch", unit: "g", category: "other", description: "Complex carbohydrate. (Fineli-only — USDA doesn't separate this from total carbs.)" },
  FRUS: { slug: "fructose", name: "Fructose", unit: "g", category: "other", description: "Fruit sugar. (Fineli-only — USDA doesn't break out individual sugars.)" },
  GLUS: { slug: "glucose", name: "Glucose", unit: "g", category: "other", description: "Blood sugar. (Fineli-only.)" },
  LACS: { slug: "lactose", name: "Lactose", unit: "g", category: "other", description: "Milk sugar. (Fineli-only.)" },
  MALS: { slug: "maltose", name: "Maltose", unit: "g", category: "other", description: "Malt sugar. (Fineli-only.)" },
  SUCS: { slug: "sucrose", name: "Sucrose", unit: "g", category: "other", description: "Table sugar. (Fineli-only.)" },
  GALS: { slug: "galactose", name: "Galactose", unit: "g", category: "other", description: "Milk sugar component. (Fineli-only.)" },
  SUGOH: { slug: "sugar_alcohols", name: "Sugar alcohols", unit: "g", category: "other", description: "Polyols — xylitol, sorbitol, etc. (Fineli-only.)" },
  FIBINS: { slug: "fiber_insoluble", name: "Fiber (insoluble)", unit: "g", category: "other", description: "Insoluble fiber. (Fineli-only — USDA only tracks total.)" },
  // ── Flavonoids + amino acids (Fineli-only headline nutrients) ──
  MYRIC: { slug: "myricetin", name: "Myricetin", unit: "µg", category: "other", description: "Flavonoid antioxidant — berries, red wine, onions. (Fineli-only — USDA doesn't track.)" },
  QUERCE: { slug: "quercetin", name: "Quercetin", unit: "µg", category: "other", description: "Flavonoid antioxidant — onions, apples, capers. (Fineli-only — USDA doesn't track.)" },
  TRP: { slug: "tryptophan", name: "Tryptophan", unit: "mg", category: "other", description: "Essential amino acid — serotonin/melatonin precursor. (Fineli-only — USDA doesn't track amino acids in basic package.)" },
  // ── Misc ──
  ASH: { slug: "ash", name: "Ash", unit: "g", category: "other", description: "Total mineral content (analytical residue after incineration). (Fineli-only — not nutritionally meaningful on its own.)" },
  NT: { slug: "nitrogen", name: "Nitrogen", unit: "g", category: "other", description: "Total nitrogen (used to calculate protein via N×6.25). (Fineli-only — analytical.)" },
};

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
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

// Returns the canonical meta for a known USDA nutrient number, or null if
// the number isn't in our seed map (caller should batch unknowns for LLM
// naming via extractNutrientMeta).
export function mapUsdaNutrient(
  number: string | number,
  unitName: string,
): NutrientMeta | null {
  const known = USDA_TO_SLUG[String(number)];
  if (!known) return null;
  return { ...known, unit: normalizeUnit(unitName) };
}

// Returns the canonical meta for a known Fineli EUFDNAME code, or null if
// the code isn't in our map (caller should batch unknowns for LLM naming).
// `eufdname` is case-insensitive (Fineli CSV uses uppercase). Unit comes from
// the map itself — Fineli's COMPUNIT column is the source of truth but our
// map already normalizes (e.g. "UG" → "µg", "KCAL" → "kcal").
export function mapFineliNutrient(eufdname: string): NutrientMeta | null {
  const known = FINELI_TO_SLUG[eufdname.toUpperCase()];
  if (!known) return null;
  return { ...known };
}

// Fallback when LLM naming is unavailable — preserves the raw name as-is
// (capitalized) rather than algorithmically stripping qualifiers.
export function fallbackNutrientMeta(
  rawName: string,
  unitName: string,
): NutrientMeta {
  return {
    slug: slugify(rawName),
    name: rawName.replace(/^./, (c) => c.toUpperCase()),
    unit: normalizeUnit(unitName),
    category: "other",
  };
}

// ---- RDI lookup via web search + LLM extraction ----

import { getDb } from "@/lib/db";
import { webSearch, webFetch } from "@/lib/websearch";
import { extractNutrientRdi, extractBatchRdis } from "@/lib/extract";
import { ratio as fuzzRatio, partial_ratio as fuzzPartialRatio, token_set_ratio as fuzzTokenSetRatio } from "fuzzball";

export type NutrientRow = {
  slug: string;
  name: string;
  unit: string;
  category: string | null;
  rdi_value: number | null;
  rdi_per_kg_value: number | null;
  rdi_value_male: number | null;
  rdi_value_female: number | null;
  rdi_pct_kcal_min: number | null;
  rdi_pct_kcal_max: number | null;
  rdi_source_url: string | null;
  rdi_source_name: string | null;
};

const NUTRIENT_ROW_COLUMNS = `slug, name, unit, category, rdi_value, rdi_per_kg_value, rdi_value_male, rdi_value_female,
              rdi_pct_kcal_min, rdi_pct_kcal_max, rdi_source_url, rdi_source_name`;

export function getNutrientBySlug(slug: string): NutrientRow | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT ${NUTRIENT_ROW_COLUMNS} FROM nutrients WHERE slug = ?`)
    .get(slug) as NutrientRow | undefined;
  return row ?? null;
}

export function getNutrientByName(name: string): NutrientRow | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT ${NUTRIENT_ROW_COLUMNS} FROM nutrients WHERE name = ? COLLATE NOCASE`)
    .get(name) as NutrientRow | undefined;
  return row ?? null;
}

const AUTHORITY_RE = /nih|ods|efsa|mayoclinic|who|harvard|medline|healthline|verywell/i;

// Shared upsert used by both the single-nutrient and batch/bootstrap paths.
function upsertRdiRow(
  n: {
    nutrient_name: string;
    rdi_value: number;
    rdi_per_kg_value: number | null;
    rdi_value_male: number | null;
    rdi_value_female: number | null;
    rdi_pct_kcal_min?: number | null;
    rdi_pct_kcal_max?: number | null;
    unit: string;
  },
  sourceUrl: string,
  sourceName: string,
  now: string,
): string {
  const db = getDb();
  const finalSlug = slugify(n.nutrient_name);
  db.prepare(
    `INSERT INTO nutrients (slug, name, unit, category, rdi_value, rdi_per_kg_value, rdi_value_male, rdi_value_female, rdi_pct_kcal_min, rdi_pct_kcal_max, rdi_source_url, rdi_source_name, rdi_fetched_at)
     VALUES (?, ?, ?, 'other', ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(slug) DO UPDATE SET
       name = excluded.name,
       unit = excluded.unit,
       rdi_value = excluded.rdi_value,
       rdi_per_kg_value = excluded.rdi_per_kg_value,
       rdi_value_male = excluded.rdi_value_male,
       rdi_value_female = excluded.rdi_value_female,
       rdi_pct_kcal_min = excluded.rdi_pct_kcal_min,
       rdi_pct_kcal_max = excluded.rdi_pct_kcal_max,
       rdi_source_url = excluded.rdi_source_url,
       rdi_source_name = excluded.rdi_source_name,
       rdi_fetched_at = excluded.rdi_fetched_at`,
  ).run(
    finalSlug,
    n.nutrient_name,
    n.unit,
    n.rdi_value,
    n.rdi_per_kg_value,
    n.rdi_value_male,
    n.rdi_value_female,
    n.rdi_pct_kcal_min ?? null,
    n.rdi_pct_kcal_max ?? null,
    sourceUrl,
    sourceName,
    now,
  );
  return finalSlug;
}

export async function lookupNutrientRdi(
  slugOrName: string,
  userId?: number | null,
  opts: { force?: boolean } = {},
): Promise<NutrientRow> {
  const slug = slugify(slugOrName);
  // Existing row?
  const existing = getNutrientBySlug(slug) ?? getNutrientByName(slugOrName);
  if (existing && existing.rdi_value != null && !opts.force) return existing;

  // Web search for the RDI.
  const results = await webSearch(
    `${slugOrName} recommended daily intake RDI ${existing?.unit ?? ""} adults`,
    { limit: 8 },
  );

  // Fetch up to 3 authoritative pages for consensus.
  const pages: Awaited<ReturnType<typeof webFetch>>[] = [];
  for (const r of results) {
    if (AUTHORITY_RE.test(r.url)) {
      try {
        const p = await webFetch(r.url, { maxChars: 8000 });
        if (p.content && p.content.length > 200) {
          pages.push(p);
          if (pages.length >= 3) break;
        }
      } catch {
        // try next
      }
    }
  }

  // Reference pages (esp. IOM/DRI chapters) routinely cover several
  // nutrients in one article (e.g. a "macronutrients" chapter has sections
  // for carbs, fat, protein, fiber). Run the batch extractor against
  // whatever we fetched instead of asking only about `slugOrName` — any
  // other currently-unknown nutrient mentioned on the same page gets filled
  // in for free, for the cost of one extra JSON field in the same LLM call.
  const batch = await extractBatchRdis(results, pages, userId);
  const targetSlug = slugify(slugOrName);
  const targetFromBatch = batch?.nutrients.find(
    (n) => slugify(n.nutrient_name) === targetSlug,
  );

  // Fall back to the single-nutrient extractor if the batch pass missed the
  // one nutrient we actually need (e.g. it was on a page the batch prompt
  // under-weighted).
  const extracted =
    targetFromBatch ??
    (await extractNutrientRdi(slugOrName, results, pages, userId));
  if (!extracted)
    throw new Error(
      `Couldn't find a credible RDI for "${slugOrName}" via web search. Try a more specific name.`,
    );

  const now = new Date().toISOString();
  const sourceUrl = batch?.source_url ?? (extracted as { source_url?: string }).source_url ?? "";
  const sourceName = batch?.source_name ?? (extracted as { source_name?: string }).source_name ?? "";

  // Store every incidental nutrient the batch pass found, but don't clobber
  // an already-known value with a lower-confidence incidental read — only
  // fill nutrients that are still unknown. The explicitly requested nutrient
  // always gets written (that's the whole point of the call).
  if (batch) {
    for (const n of batch.nutrients) {
      const nSlug = slugify(n.nutrient_name);
      if (nSlug === targetSlug) continue; // handled below
      const other = getNutrientBySlug(nSlug);
      if (other && other.rdi_value != null) continue; // don't overwrite known values incidentally
      upsertRdiRow(n, batch.source_url, batch.source_name, now);
    }
  }

  const finalSlug = upsertRdiRow(extracted, sourceUrl, sourceName, now);
  return getNutrientBySlug(finalSlug)!;
}

// Batch bootstrap: fetch a comprehensive RDI reference table, extract many
// nutrients in one LLM call, upsert all. Much cheaper than per-nutrient
// web searches. Returns count of nutrients updated.
export async function bootstrapRdis(
  userId?: number | null,
): Promise<{ updated: number; source: string }> {
  // Search for comprehensive RDI tables that list many nutrients on one page.
  const results = await webSearch(
    "recommended daily intake RDI table all vitamins minerals adults NIH 2026",
    { limit: 8 },
  );

  // Fetch up to 3 authoritative pages.
  const pages: Awaited<ReturnType<typeof webFetch>>[] = [];
  for (const r of results) {
    if (AUTHORITY_RE.test(r.url)) {
      try {
        const p = await webFetch(r.url, { maxChars: 12000 });
        if (p.content && p.content.length > 500) {
          pages.push(p);
          if (pages.length >= 3) break;
        }
      } catch {
        // try next
      }
    }
  }

  const batch = await extractBatchRdis(results, pages, userId);
  if (!batch) return { updated: 0, source: "" };

  const now = new Date().toISOString();
  let updated = 0;
  for (const n of batch.nutrients) {
    if (!slugify(n.nutrient_name)) continue;
    upsertRdiRow(n, batch.source_url, batch.source_name, now);
    updated++;
  }
  return { updated, source: batch.source_url };
}

// ---- unit conversion (mechanical — LLM should not do this arithmetic) ----

// kcal ↔ kJ. 1 kcal (Cal) = 4.184 kJ. Rounds to a sensible precision so the
// agent doesn't store 151.00000001 from a round-trip conversion.
export function convertEnergy(value: number, from: string, to: string): number {
  const f = from.toLowerCase();
  const t = to.toLowerCase();
  if (f === t) return value;
  if (f === "kcal" && t === "kj") return Math.round(value * 4.184 * 100) / 100;
  if (f === "kj" && t === "kcal") return Math.round((value / 4.184) * 100) / 100;
  throw new Error(`convertEnergy: unsupported conversion ${from} → ${to}`);
}

// Mass unit conversion: g ↔ mg ↔ µg ↔ ug. 1 g = 1000 mg = 1,000,000 µg.
// Handles the "ug" variant (ASCII) as well as "µg" (Unicode micro sign).
// Rounds to 6 significant digits to avoid float noise.
export function convertMass(value: number, from: string, to: string): number {
  const norm = (u: string) => u.toLowerCase().replace("µ", "u");
  const f = norm(from);
  const t = norm(to);
  if (f === t) return value;
  const toMicrograms: Record<string, number> = {
    g: 1_000_000,
    mg: 1_000,
    ug: 1,
  };
  const fromFactor = toMicrograms[f];
  const toFactor = toMicrograms[t];
  if (!fromFactor || !toFactor) throw new Error(`convertMass: unsupported conversion ${from} → ${to}`);
  const result = (value * fromFactor) / toFactor;
  return Math.round(result * 1_000_000) / 1_000_000;
}

// ---- nutrient overlap registry + duplicate scan ----

export type NutrientOverlap = {
  source_slug: string;
  target_slug: string;
  note: string | null;
};

export function listNutrientOverlaps(): NutrientOverlap[] {
  const db = getDb();
  return db
    .prepare(`SELECT source_slug, target_slug, note FROM nutrient_overlaps ORDER BY target_slug, source_slug`)
    .all() as NutrientOverlap[];
}

export function registerNutrientOverlap(
  source: string,
  target: string,
  note?: string,
): NutrientOverlap {
  if (!source || !target) throw new Error("source_slug and target_slug required");
  if (source === target) throw new Error("source and target must differ");
  const db = getDb();
  db.prepare(
    `INSERT INTO nutrient_overlaps (source_slug, target_slug, note) VALUES (?, ?, ?)
     ON CONFLICT(source_slug, target_slug) DO UPDATE SET note = excluded.note`,
  ).run(source, target, note ?? null);
  return { source_slug: source, target_slug: target, note: note ?? null };
}

export type AffectedIngredient = {
  ingredient_id: number;
  ingredient_name: string;
  amount_per_100g: number;
  unit: string;
  source: string | null;
};

export type DuplicateFinding = {
  kind:
    | "overlap_conflict"
    | "unit_mismatch"
    | "dangling_overlap_source"
    | "unused_ingredient"
    | "duplicate_ingredient"
    | "similar_ingredient";
  ingredient_id: number | null;
  ingredient_name: string | null;
  rows: {
    nutrient_slug: string;
    nutrient_name: string;
    amount_per_100g: number;
    unit: string;
    canonical_unit: string | null;
    source: string | null;
  }[];
  // For grouped unit_mismatch findings: every ingredient affected by the
  // same (slug, unit, canonical_unit) issue. Empty for non-grouped findings.
  affected?: AffectedIngredient[];
  // For duplicate_ingredient + similar_ingredient findings: the group of
  // ingredients that are candidates for merging.
  duplicates?: { ingredient_id: number; ingredient_name: string }[];
  // For similar_ingredient findings: the fuzzy similarity score (0-1).
  similarity?: number;
  hint: string;
};

// Normalize an ingredient name for near-duplicate detection: lowercase,
// strip diacritics (å→a, é→e), drop non-alphanumerics. "Café au lait" →
// "cafeaulait", "råkost" → "rakost", "Snickers Bar" → "snickersbar".
export function normalizeIngredientName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "")
    .trim();
}

// Fuzzy similarity between two ingredient names (0-1). Takes the max of
// three complementary fuzzball metrics on the normalized names:
//   - ratio: Levenshtein-based, catches typos ("pate" vs "patee" → 0.91)
//   - partial_ratio: best alignment of shorter within longer
//     ("vegan pate" in "my favourite vegan pate" → 100)
//   - token_set_ratio: set-based, catches word reordering + extra words
//     ("chicken breast" vs "breast chicken" → 100)
// Returns 1.0 for exact-normalization matches (handled by the caller via
// duplicate_ingredient, not this function — but the score is correct anyway).
export function ingredientSimilarity(nameA: string, nameB: string): number {
  const a = normalizeIngredientName(nameA);
  const b = normalizeIngredientName(nameB);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const opts = { full_process: false };
  return (
    Math.max(
      fuzzRatio(a, b, opts),
      fuzzPartialRatio(a, b, opts),
      fuzzTokenSetRatio(a, b, opts),
    ) / 100
  );
}

// Targeted scan of a SINGLE ingredient — overlap conflicts + unit mismatches
// only. Used by mutation tools (lookup_ingredient, add_meal, etc.) to append
// a compact data_quality field to their response, so the agent sees issues
// at the exact moment they're introduced — no extra LLM iteration needed.
export function scanIngredient(ingredientId: number): DuplicateFinding[] {
  const db = getDb();
  const overlaps = listNutrientOverlaps();
  const findings: DuplicateFinding[] = [];

  const ing = db
    .prepare(`SELECT id, name FROM ingredients WHERE id = ?`)
    .get(ingredientId) as { id: number; name: string } | undefined;
  if (!ing) return findings;

  const groups = new Map<string, string[]>();
  for (const o of overlaps) {
    const arr = groups.get(o.target_slug) ?? [];
    arr.push(o.source_slug);
    groups.set(o.target_slug, arr);
  }

  const rows = db
    .prepare(
      `SELECT in_n.nutrient_slug, n.name AS nutrient_name, in_n.amount_per_100g,
              in_n.unit, n.unit AS canonical_unit, in_n.source
       FROM ingredient_nutrients in_n
       LEFT JOIN nutrients n ON n.slug = in_n.nutrient_slug
       WHERE in_n.ingredient_id = ?
       ORDER BY in_n.nutrient_slug`,
    )
    .all(ingredientId) as DuplicateFinding["rows"];

  const bySlug = new Map(rows.map((r) => [r.nutrient_slug, r]));

  // Overlap conflicts
  for (const [target, sources] of groups) {
    const present = [target, ...sources].filter((s) => bySlug.has(s));
    if (present.length > 1) {
      findings.push({
        kind: "overlap_conflict",
        ingredient_id: ing.id,
        ingredient_name: ing.name,
        rows: present.map((s) => bySlug.get(s)!),
        hint: `Multiple slugs measure the same quantity as "${target}". Judge which value is correct (cross-check with a quick web search: "how many calories in ${ing.name}"), convert units with convert_units if needed, keep the correct one (set_ingredient_nutrient), and collapse the duplicate via merge_nutrients.`,
      });
    }
  }

  // Unit mismatches (per-ingredient, not grouped)
  for (const r of rows) {
    if (r.canonical_unit && r.unit && r.unit !== r.canonical_unit) {
      findings.push({
        kind: "unit_mismatch",
        ingredient_id: ing.id,
        ingredient_name: ing.name,
        rows: [r],
        hint: `"${r.nutrient_slug}" is stored in ${r.unit} but the canonical unit is ${r.canonical_unit}. If the VALUE is right but the UNIT label is wrong, fix via set_ingredient_nutrient with the correct unit. If the VALUE is in the wrong unit, convert with convert_units first, verify against a web search, then set_ingredient_nutrient.`,
      });
    }
  }

  return findings;
}

// Scan every ingredient for suspicious duplicate/conflicting nutrient data.
// Returns the findings for the agent to act on; does NOT mutate anything.
export function scanDataQuality(): DuplicateFinding[] {
  const db = getDb();
  const overlaps = listNutrientOverlaps();
  const findings: DuplicateFinding[] = [];

  // Group overlaps by target so we can check "does this ingredient have >1
  // slug from this group?".
  const groups = new Map<string, string[]>();
  for (const o of overlaps) {
    const arr = groups.get(o.target_slug) ?? [];
    arr.push(o.source_slug);
    groups.set(o.target_slug, arr);
  }

  const rowBySlug = db.prepare(
    `SELECT in_n.nutrient_slug, n.name AS nutrient_name, in_n.amount_per_100g,
            in_n.unit, n.unit AS canonical_unit, in_n.source
     FROM ingredient_nutrients in_n
     LEFT JOIN nutrients n ON n.slug = in_n.nutrient_slug
     WHERE in_n.ingredient_id = ?
     ORDER BY in_n.nutrient_slug`,
  );

  const ingredients = db
    .prepare(`SELECT id, name FROM ingredients ORDER BY id`)
    .all() as { id: number; name: string }[];

  // Collect unit mismatches grouped by (slug, unit, canonical_unit) so
  // the same issue across many ingredients (e.g. "vitamin_b12 stored in mg
  // but should be µg" across 12 ingredients) collapses into ONE finding
  // instead of 12 — keeping the scan result compact enough for the agent
  // to act on without blowing its completion token budget.
  const unitMismatchGroups = new Map<
    string,
    {
      nutrient_slug: string;
      nutrient_name: string;
      unit: string;
      canonical_unit: string;
      ingredients: { id: number; name: string; amount_per_100g: number; source: string | null }[];
    }
  >();

  for (const ing of ingredients) {
    const rows = rowBySlug.all(ing.id) as DuplicateFinding["rows"];
    const bySlug = new Map(rows.map((r) => [r.nutrient_slug, r]));

    // 1. Overlap conflicts: ingredient has the target AND any of its sources.
    for (const [target, sources] of groups) {
      const present = [target, ...sources].filter((s) => bySlug.has(s));
      if (present.length > 1) {
        findings.push({
          kind: "overlap_conflict",
          ingredient_id: ing.id,
          ingredient_name: ing.name,
          rows: present.map((s) => bySlug.get(s)!),
          hint: `Multiple slugs measure the same quantity as "${target}". Judge which value is correct (cross-check with a quick web search: "how many calories in ${ing.name}"), convert units with convert_units if needed, keep the correct one (set_ingredient_nutrient), and collapse the duplicate via merge_nutrients.`,
        });
      }
    }

    // 2. Unit mismatches: collect into groups (don't emit per-ingredient yet).
    for (const r of rows) {
      if (r.canonical_unit && r.unit && r.unit !== r.canonical_unit) {
        const key = `${r.nutrient_slug}|${r.unit}|${r.canonical_unit}`;
        const g = unitMismatchGroups.get(key);
        if (g) {
          g.ingredients.push({ id: ing.id, name: ing.name, amount_per_100g: r.amount_per_100g, source: r.source });
        } else {
          unitMismatchGroups.set(key, {
            nutrient_slug: r.nutrient_slug,
            nutrient_name: r.nutrient_name ?? r.nutrient_slug,
            unit: r.unit,
            canonical_unit: r.canonical_unit,
            ingredients: [{ id: ing.id, name: ing.name, amount_per_100g: r.amount_per_100g, source: r.source }],
          });
        }
      }
    }
  }

  // Emit one grouped unit_mismatch finding per (slug, unit, canonical_unit).
  for (const g of unitMismatchGroups.values()) {
    const sample = g.ingredients[0];
    findings.push({
      kind: "unit_mismatch",
      ingredient_id: sample.id,
      ingredient_name: sample.name,
      rows: [
        {
          nutrient_slug: g.nutrient_slug,
          nutrient_name: g.nutrient_name,
          amount_per_100g: sample.amount_per_100g,
          unit: g.unit,
          canonical_unit: g.canonical_unit,
          source: sample.source,
        },
      ],
      affected: g.ingredients.map((i) => ({
        ingredient_id: i.id,
        ingredient_name: i.name,
        amount_per_100g: i.amount_per_100g,
        unit: g.unit,
        source: i.source,
      })),
      hint:
        `"${g.nutrient_slug}" is stored in ${g.unit} but the canonical unit is ${g.canonical_unit} across ${g.ingredients.length} ingredient${g.ingredients.length === 1 ? "" : "s"}: ` +
        g.ingredients.map((i) => `${i.name} (#${i.id}, ${i.amount_per_100g} ${g.unit})`).join(", ") +
        `. If the VALUE is right but the UNIT label is wrong (e.g. 0.073 mg should be 0.073 µg), fix via set_ingredient_nutrient with the correct unit. If the VALUE is in the wrong unit (e.g. 371 kJ should be ~89 kcal), convert with convert_units first, verify against a web search ("how many calories in <ingredient>"), then set_ingredient_nutrient.`,
    });
  }

  // 3. Dangling overlap sources: a registered source slug still has a
  // nutrient definition row even though no ingredient uses it. The
  // definition pollutes backfill lists (e.g. backfillMacros pulls in every
  // category='macro' nutrient) — it must be removed via merge_nutrients
  // (which deletes the nutrient row), not just delete_ingredient_nutrient
  // (which only removes per-ingredient values).
  const sourceSlugs = overlaps.map((o) => o.source_slug);
  if (sourceSlugs.length > 0) {
    const placeholders = sourceSlugs.map(() => "?").join(",");
    const dangling = db
      .prepare(
        `SELECT slug, name, unit FROM nutrients
         WHERE slug IN (${placeholders})
           AND slug NOT IN (SELECT nutrient_slug FROM ingredient_nutrients)`,
      )
      .all(...sourceSlugs) as { slug: string; name: string; unit: string }[];
    for (const d of dangling) {
      const target = overlaps.find((o) => o.source_slug === d.slug)?.target_slug ?? "?";
      findings.push({
        kind: "dangling_overlap_source",
        ingredient_id: null,
        ingredient_name: null,
        rows: [
          {
            nutrient_slug: d.slug,
            nutrient_name: d.name,
            amount_per_100g: 0,
            unit: d.unit,
            canonical_unit: null,
            source: null,
          },
        ],
        hint: `"${d.slug}" is a registered duplicate of "${target}" but its nutrient definition still exists with no ingredient using it. Call merge_nutrients(source_slug="${d.slug}", target_slug="${target}") to delete the definition and clean it up — do NOT just leave it, it pollutes the nutrient lists.`,
      });
    }
  }

  // 4. Unused ingredients: no meal_items reference them. Dead data — the
  // agent pre-stored them via lookup_ingredient but they never ended up in
  // a meal. The agent can delete them via delete_ingredient (or ignore if it
  // expects to use them soon).
  const unused = db
    .prepare(
      `SELECT i.id, i.name FROM ingredients i
       WHERE NOT EXISTS (SELECT 1 FROM meal_items mi WHERE mi.ingredient_id = i.id)
       ORDER BY i.name`,
    )
    .all() as { id: number; name: string }[];
  for (const u of unused) {
    findings.push({
      kind: "unused_ingredient",
      ingredient_id: u.id,
      ingredient_name: u.name,
      rows: [],
      hint: `"${u.name}" (#${u.id}) is never used in any meal. If it's not something you expect to log soon, delete it via delete_ingredient to keep the ingredient list clean. It may have been pre-stored by a lookup that never made it into a meal.`,
    });
  }

  // 5. Near-duplicate ingredient names: normalize (lowercase, strip
  // diacritics, drop non-alphanumerics) and group ingredients that collide.
  // "Café" and "cafe" normalize to the same key → candidates for merging
  // (relink meal_items to one, delete the other).
  const allIngredients = db
    .prepare(`SELECT id, name FROM ingredients ORDER BY name`)
    .all() as { id: number; name: string }[];
  const byNorm = new Map<string, { id: number; name: string }[]>();
  for (const ing of allIngredients) {
    const key = normalizeIngredientName(ing.name);
    if (!key) continue;
    const arr = byNorm.get(key) ?? [];
    arr.push(ing);
    byNorm.set(key, arr);
  }
  for (const [normKey, group] of byNorm) {
    if (group.length < 2) continue;
    const primary = group[0];
    findings.push({
      kind: "duplicate_ingredient",
      ingredient_id: primary.id,
      ingredient_name: primary.name,
      rows: [],
      duplicates: group.map((g) => ({ ingredient_id: g.id, ingredient_name: g.name })),
      hint:
        `${group.length} ingredients normalize to "${normKey}" (lowercase, accents stripped): ` +
        group.map((g) => `${g.name} (#${g.id})`).join(", ") +
        `. These are likely the same ingredient with minor naming differences. Call merge_ingredients(source_id=<the one to remove>, target_id=<the one to keep>) to relink all meal_items + nutrient rows to the target and delete the source. Pick the target with the more complete nutrition data or the better-known name.`,
    });
  }

  // 6. Fuzzy similar ingredient names (tier 2): pairs that DON'T normalize
  // to the exact same string but have a high fuzzy similarity (typos, extra
  // words, word reordering). Uses fuzzball's max(ratio, partial_ratio,
  // token_set_ratio) on the normalized names. Threshold 0.75 — the agent
  // verifies before merging, so false positives are OK (they just cost one
  // check). Clusters transitive pairs (A~B, B~C → one group) to keep the
  // findings compact.
  const SIMILAR_THRESHOLD = 0.75;
  // Build a set of ingredient ids already flagged by exact normalization
  // match (tier 5) so we don't double-report them as "similar".
  const exactMatchIds = new Set<number>();
  for (const arr of byNorm.values()) {
    if (arr.length >= 2) for (const a of arr) exactMatchIds.add(a.id);
  }
  // Union-Find for clustering similar pairs.
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root)!;
    let cur = x;
    while (parent.get(cur) !== root) {
      const next = parent.get(cur)!;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const union = (a: number, b: number) => {
    if (!parent.has(a)) parent.set(a, a);
    if (!parent.has(b)) parent.set(b, b);
    parent.set(find(a), find(b));
  };
  let hasSimilarPairs = false;
  // O(n²) pairwise — fine for ~50-500 ingredients. Skip pairs where BOTH
  // are already in the same exact-match group (tier 5 already flagged them).
  for (let i = 0; i < allIngredients.length; i++) {
    for (let j = i + 1; j < allIngredients.length; j++) {
      const a = allIngredients[i];
      const b = allIngredients[j];
      // Skip if both are in the same exact-match group.
      if (exactMatchIds.has(a.id) && exactMatchIds.has(b.id)) {
        if (normalizeIngredientName(a.name) === normalizeIngredientName(b.name)) continue;
      }
      const score = ingredientSimilarity(a.name, b.name);
      if (score >= SIMILAR_THRESHOLD && score < 1) {
        union(a.id, b.id);
        hasSimilarPairs = true;
      }
    }
  }
  if (hasSimilarPairs) {
    // Group by cluster root, emit one finding per cluster (size ≥ 2).
    const clusters = new Map<number, { id: number; name: string }[]>();
    for (const ing of allIngredients) {
      if (!parent.has(ing.id)) continue;
      const root = find(ing.id);
      const arr = clusters.get(root) ?? [];
      arr.push({ id: ing.id, name: ing.name });
      clusters.set(root, arr);
    }
    for (const group of clusters.values()) {
      if (group.length < 2) continue;
      // Compute pairwise scores within the cluster for the hint.
      const pairs: string[] = [];
      for (let i = 0; i < group.length; i++) {
        for (let j = i + 1; j < group.length; j++) {
          const score = ingredientSimilarity(group[i].name, group[j].name);
          pairs.push(`${group[i].name} ↔ ${group[j].name} (${(score * 100).toFixed(0)}%)`);
        }
      }
      const primary = group[0];
      findings.push({
        kind: "similar_ingredient",
        ingredient_id: primary.id,
        ingredient_name: primary.name,
        rows: [],
        duplicates: group.map((g) => ({ ingredient_id: g.id, ingredient_name: g.name })),
        similarity: pairs.length > 0 ? Math.max(...group.flatMap((g, i) => group.slice(i + 1).map((h) => ingredientSimilarity(g.name, h.name)))) : 0,
        hint:
          `Possible duplicate — these ingredients have similar names (fuzzy similarity ≥ ${SIMILAR_THRESHOLD * 100}%): ` +
          pairs.join(", ") +
          `. They may be the same ingredient with typos, extra words, or reordering. VERIFY before merging — check that they actually refer to the same food (e.g. "chicken breast" vs "chicken broth" are different despite similar names). If they are the same, call merge_ingredients(source_id=<the one to remove>, target_id=<the one to keep>).`,
      });
    }
  }

  return findings;
}
