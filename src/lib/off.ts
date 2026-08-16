// OpenFoodFacts (OFF) per-100g nutriment key → our canonical slug.
// OFF keys are lowercase-with-underscores (e.g. "energy-kcal_100g",
// "proteins_100g"). All values are per-100g. This map is kept small and
// explicit — lesson from migration 15's mislabeled USDA map: a wrong map
// silently stores nutrients under the wrong slug. Every entry here is
// verified against the OFF API docs (world.openfoodfacts.org/data).
//
// Special handling (NOT in this map):
//   - energy-kcal_100g → "energy" (kcal). If only energy-kj_100g present,
//     convert via convertEnergy() in nutrients.ts → "energy" (kcal).
//   - salt_100g → "sodium": sodium_g = salt_g / 2.5, stored in mg.
//     Prefer sodium_100g (already in g) when present.
//
// Returned type carries the unit we STORE in ingredient_nutrients — already
// converted to our canonical unit. salt→sodium conversion happens in
// mapOffNutriments, not here.

export type OffSlugMeta = {
  off_key: string; // the OFF nutriment key WITHOUT the _100g suffix
  slug: string;
  unit: string; // canonical unit we store (mg, µg, g, kcal)
};

// Map of OFF nutriment base key (minus _100g suffix) → { slug, unit }.
// Keep alphabetical for readability.
export const OFF_TO_SLUG: Record<string, { slug: string; unit: string }> = {
  "energy-kcal": { slug: "energy", unit: "kcal" },
  "proteins": { slug: "protein", unit: "g" },
  "carbohydrates": { slug: "carbohydrate", unit: "g" },
  "fat": { slug: "fat", unit: "g" },
  "fiber": { slug: "fiber", unit: "g" },
  "sugars": { slug: "sugars", unit: "g" },
  "saturated-fat": { slug: "sfa_total", unit: "g" },
  "sodium": { slug: "sodium", unit: "mg" },
  "salt": { slug: "sodium", unit: "mg" }, // special: salt → sodium conversion
  "calcium": { slug: "calcium", unit: "mg" },
  "iron": { slug: "iron", unit: "mg" },
  "magnesium": { slug: "magnesium", unit: "mg" },
  "potassium": { slug: "potassium", unit: "mg" },
  "zinc": { slug: "zinc", unit: "mg" },
  "copper": { slug: "copper", unit: "mg" },
  "selenium": { slug: "selenium", unit: "µg" },
  "phosphorus": { slug: "phosphorus", unit: "mg" },
  "manganese": { slug: "manganese", unit: "mg" },
  "iodine": { slug: "iodine", unit: "µg" },
  "vitamin-c": { slug: "vitamin_c", unit: "mg" },
  "vitamin-a": { slug: "vitamin_a", unit: "µg" },
  "vitamin-d": { slug: "vitamin_d", unit: "µg" },
  "vitamin-e": { slug: "vitamin_e", unit: "mg" },
  "vitamin-k": { slug: "vitamin_k", unit: "µg" },
  "vitamin-b12": { slug: "vitamin_b12", unit: "µg" },
  "vitamin-b6": { slug: "vitamin_b6", unit: "mg" },
  "folate": { slug: "folate", unit: "µg" },
  "riboflavin": { slug: "riboflavin", unit: "mg" },
  "thiamin": { slug: "thiamin", unit: "mg" },
  "niacin": { slug: "niacin", unit: "mg" },
};

// Convert a mass value from one unit to another (g/mg/µg). Throws on
// unsupported conversion — mirrors convertMass in nutrients.ts but kept
// here so off.ts is self-contained for the map unit tests.
export function convertOffMass(value: number, from: string, to: string): number {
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
  if (!fromFactor || !toFactor) throw new Error(`convertOffMass: unsupported ${from} → ${to}`);
  return Math.round((value * fromFactor) / toFactor * 1_000_000) / 1_000_000;
}

export type OffNutrientRow = {
  nutrient_slug: string;
  amount_per_100g: number;
  unit: string;
};

// Map an OFF product's nutriments object (per-100g values) into our canonical
// nutrient rows. Handles the special cases:
//   - energy: prefer energy-kcal_100g; if only energy-kj_100g, convert kJ→kcal.
//   - sodium: prefer sodium_100g (already g) → store mg. If only salt_100g,
//     sodium_g = salt_g / 2.5, store mg.
// Never does any other manual math — all unit conversions use convertOffMass.
export function mapOffNutriments(
  nutriments: Record<string, number>,
): OffNutrientRow[] {
  const rows: OffNutrientRow[] = [];
  const seen = new Set<string>();

  // Energy: prefer kcal, fall back to kJ conversion.
  const kcal = nutriments["energy-kcal_100g"];
  const kj = nutriments["energy-kj_100g"];
  if (typeof kcal === "number" && kcal > 0) {
    rows.push({ nutrient_slug: "energy", amount_per_100g: kcal, unit: "kcal" });
    seen.add("energy");
  } else if (typeof kj === "number" && kj > 0) {
    // kJ → kcal via convertEnergy (1 kcal = 4.184 kJ).
    const kcalFromKj = Math.round((kj / 4.184) * 100) / 100;
    rows.push({ nutrient_slug: "energy", amount_per_100g: kcalFromKj, unit: "kcal" });
    seen.add("energy");
  }

  // Sodium: prefer sodium_100g (g), else salt_100g (g) → sodium (g = salt/2.5) → mg.
  const sodiumG = nutriments["sodium_100g"];
  const saltG = nutriments["salt_100g"];
  if (typeof sodiumG === "number" && sodiumG > 0) {
    rows.push({
      nutrient_slug: "sodium",
      amount_per_100g: convertOffMass(sodiumG, "g", "mg"),
      unit: "mg",
    });
    seen.add("sodium");
  } else if (typeof saltG === "number" && saltG > 0) {
    // salt (NaCl) is ~39.3% sodium by mass → sodium_g = salt_g / 2.5
    const sodiumFromSalt = saltG / 2.5;
    rows.push({
      nutrient_slug: "sodium",
      amount_per_100g: convertOffMass(sodiumFromSalt, "g", "mg"),
      unit: "mg",
    });
    seen.add("sodium");
  }

  // Everything else from the explicit map.
  for (const [baseKey, meta] of Object.entries(OFF_TO_SLUG)) {
    if (meta.slug === "energy" || meta.slug === "sodium") continue; // handled above
    const offKey = `${baseKey}_100g`;
    const val = nutriments[offKey];
    if (typeof val !== "number" || val <= 0) continue;
    if (seen.has(meta.slug)) continue;
    // OFF reports mass nutrients in g for macros/minerals, but our canonical
    // unit may be mg/µg. Convert from g to the canonical unit.
    const amount = meta.unit === "g" ? val : convertOffMass(val, "g", meta.unit);
    rows.push({ nutrient_slug: meta.slug, amount_per_100g: amount, unit: meta.unit });
    seen.add(meta.slug);
  }

  return rows;
}
