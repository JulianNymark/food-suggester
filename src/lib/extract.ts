import { callForJson } from "@/lib/llm";
import type { SearchResult, WebPage } from "@/lib/websearch";
import { slugify } from "@/lib/nutrients";

// LLM extraction of structured nutrition data from web search results /
// fetched page content. The LLM judges source validity — we pass it the
// titles, urls, and snippets so it can prefer authoritative sources.

export type ExtractedNutrient = {
  nutrient_name: string;
  amount_per_100g: number;
  unit: string;
};

export type NutrientMetaInput = {
  usda_number?: string;
  raw_name: string;
  unit: string;
};

export type ResolvedNutrientMeta = {
  canonical_slug: string;
  human_name: string;
  category: "macro" | "vitamin" | "mineral" | "other";
  description: string;
};

export type ExtractedRdi = {
  nutrient_name: string;
  rdi_value: number;
  rdi_per_kg_value: number | null;
  rdi_value_male: number | null;
  rdi_value_female: number | null;
  rdi_pct_kcal_min: number | null;
  rdi_pct_kcal_max: number | null;
  unit: string;
  source_url: string;
  source_name: string;
};

function buildContext(searchResults: SearchResult[], pages?: WebPage[]): string {
  const snippets = searchResults
    .slice(0, 6)
    .map(
      (r, i) =>
        `[${i + 1}] ${r.title}\n    ${r.url}\n    ${r.snippet}`,
    )
    .join("\n\n");
  const pageBlocks = (pages ?? [])
    .filter(Boolean)
    .map(
      (p) =>
        `\n\nFetched page (${p.finalUrl ?? p.url}):\n${p.title}\n${p.content.slice(0, 6000)}`,
    )
    .join("");
  return `${snippets}${pageBlocks}`;
}

const NUTRITION_TOOL = {
  name: "record_nutrition",
  description:
    "Record the nutrition values found for the ingredient, per 100g. Call once with every nutrient you found a value for. Omit nutrients you couldn't find.",
  schema: {
    type: "object",
    properties: {
      nutrients: {
        type: "array",
        items: {
          type: "object",
          properties: {
            nutrient_name: {
              type: "string",
              description: "Common nutrient name, e.g. 'protein', 'vitamin C', 'iron', 'energy'.",
            },
            amount_per_100g: { type: "number", description: "Amount per 100g of the ingredient." },
            unit: {
              type: "string",
              description: "Unit: g, mg, µg, kcal, IU.",
            },
          },
          required: ["nutrient_name", "amount_per_100g", "unit"],
          additionalProperties: false,
        },
      },
    },
    required: ["nutrients"],
    additionalProperties: false,
  },
};

const RDI_TOOL = {
  name: "record_rdi",
  description:
    "Record the Recommended Daily Intake value found for the nutrient, for a general adult. Call once with the best value you found, including the source URL so it's auditable.",
  schema: {
    type: "object",
    properties: {
      nutrient_name: { type: "string" },
      rdi_value: {
        type: "number",
        description:
          "General-adult daily RDI — the fallback used when gender is unspecified. When gendered values exist, set this to their midpoint (or the source's general-adult value). NEVER store a per-kg coefficient here (use rdi_per_kg_value) and NEVER store a minimum/floor value (e.g. the 130g carb brain-glucose RDA) — use the actual recommended intake target.",
      },
      rdi_per_kg_value: {
        type: ["number", "null"],
        description:
          "ONLY set this if the authoritative source expresses the RDI per kilogram of body weight per day (the classic example is protein: ~0.8 g/kg/day per WHO/RDA). This is a coefficient, e.g. 0.8, NOT a total. Set to null for nutrients with a normal flat daily RDI (vitamins, minerals, energy, most macros).",
      },
      rdi_value_male: {
        type: ["number", "null"],
        description:
          "Daily RDI specific to adult males, when the source gives gendered values. null if the source only has a general/adult value. Same rules as rdi_value: a target, not a floor.",
      },
      rdi_value_female: {
        type: ["number", "null"],
        description:
          "Daily RDI specific to adult females, when the source gives gendered values. null if the source only has a general/adult value. Same rules as rdi_value: a target, not a floor.",
      },
      rdi_pct_kcal_min: {
        type: ["number", "null"],
        description:
          "ONLY for carbohydrate, fat, or protein: if the source expresses the recommendation as an Acceptable Macronutrient Distribution Range (AMDR — a % of total daily calories, e.g. '45-65% of calories from carbohydrate'), put the LOW end here (e.g. 45). This is the correct DRI form for these three macros — prefer it over guessing a single gram number when the source gives a % range. Null for all other nutrients and when no % range is given.",
      },
      rdi_pct_kcal_max: {
        type: ["number", "null"],
        description: "The HIGH end of the AMDR % range (e.g. 65 for carbohydrate's 45-65%). Null if rdi_pct_kcal_min is null.",
      },
      unit: { type: "string", description: "Base mass unit: g, mg, µg, IU, kcal. Never a per-kg unit." },
      source_url: { type: "string", description: "URL where the value was found." },
      source_name: { type: "string", description: "Site / org name, e.g. 'NIH ODS', 'EFSA', 'Mayo Clinic'." },
    },
    required: [
      "nutrient_name",
      "rdi_value",
      "rdi_per_kg_value",
      "rdi_value_male",
      "rdi_value_female",
      "rdi_pct_kcal_min",
      "rdi_pct_kcal_max",
      "unit",
      "source_url",
      "source_name",
    ],
    additionalProperties: false,
  },
};

export async function extractIngredientNutrition(
  ingredientName: string,
  searchResults: SearchResult[],
  page?: WebPage,
  userId?: number | null,
): Promise<ExtractedNutrient[]> {
  const context = buildContext(searchResults, page ? [page] : undefined);
  if (!context.trim()) return [];
  const result = await callForJson<{ nutrients: ExtractedNutrient[] }>(
    [
      {
        role: "system",
        content:
          `You extract nutrition data for an ingredient from web search results. ` +
          `Return the amount per 100g for each nutrient you can confidently identify from the sources. ` +
          `Prefer authoritative sources (USDA, NIH, nutrition databases) over blogs. ` +
          `If the sources don't give per-100g values, convert serving values to per-100g using the serving size. ` +
          `If you can't find a value, omit that nutrient — do not guess. ` +
          `Use standard units (g, mg, µg, kcal, IU). Call record_nutrition once.`,
      },
      {
        role: "user",
        content: `Ingredient: ${ingredientName}\n\nSources:\n${context}`,
      },
    ],
    NUTRITION_TOOL,
    { temperature: 0.1, maxTokens: 1000, userId },
  );
  return (result.nutrients ?? [])
    .filter(
      (n) =>
        n.nutrient_name &&
        typeof n.amount_per_100g === "number" &&
        n.amount_per_100g > 0 &&
        n.unit,
    )
    .map((n) => ({
      nutrient_name: String(n.nutrient_name).trim(),
      amount_per_100g: Number(n.amount_per_100g),
      unit: String(n.unit).trim(),
    }));
}

export async function extractNutrientRdi(
  nutrientName: string,
  searchResults: SearchResult[],
  pages?: WebPage[],
  userId?: number | null,
): Promise<ExtractedRdi | null> {
  const context = buildContext(searchResults, pages);
  if (!context.trim()) return null;
  const result = await callForJson<ExtractedRdi>(
    [
      {
        role: "system",
        content:
          `You extract the Recommended Daily Intake (RDI) for a nutrient from web search results and store it with its source so it's auditable.\n\n` +
          `Source priority: NIH Office of Dietary Supplements (ODS), EFSA, WHO, Mayo Clinic, national health agencies, then established nutrition references. If sources disagree, pick the most authoritative and record its URL + name.\n\n` +
          `READ WHAT EACH NUMBER MEANS BEFORE RECORDING IT. Common traps:\n` +
          `- "RDA" / "minimum" / "average minimum amount" is a FLOOR, not a target. Example: the carbohydrate RDA is 130g/d — the minimum glucose the brain needs — but actual recommended intake is far higher (men ~200–330g, women ~180–230g). Record the TARGET/recommended intake, not the floor. If a source only gives a floor with no target, do NOT call the tool — return nothing.\n` +
          `- Per-kg-bodyweight nutrients (protein ~0.8 g/kg/day): put the coefficient in rdi_per_kg_value AND a flat ~70kg-adult fallback in rdi_value. Unit stays the base unit (e.g. "g"), never "g/kg".\n` +
          `- A single small number (≤ 10) with a "/kg" unit is the per-kg coefficient, not the flat RDI — split it as above.\n` +
          `- CARBOHYDRATE, FAT, PROTEIN specifically: their real DRI is an Acceptable Macronutrient Distribution Range (AMDR) — a % of total daily calories (e.g. "45-65% of calories from carbohydrate", "20-35% from fat", "10-35% from protein"), NOT a single gram number for "a general adult". If the source expresses it that way (or you only find population consumption ranges like "men consume 200-330g/d" — that's NOT a target, don't average it into rdi_value), fill rdi_pct_kcal_min/max with the % range instead of forcing a gram guess. Still fill rdi_value with a reasonable ~2000kcal-reference-diet fallback (e.g. carbohydrate ≈ 275g = 55% of 2000kcal) for when a per-user calorie need isn't available.\n\n` +
          `GENDERED VALUES: when the source gives separate male/female intake targets, fill rdi_value_male and rdi_value_female, and set rdi_value to their midpoint (or the source's general-adult value if it provides one). When the source only has a single general-adult value, put it in rdi_value and leave the gendered fields null.\n\n` +
          `Units: g, mg, µg, IU, kcal — always the base mass unit, never a per-kg unit.\n\n` +
          `If you cannot find a credible TARGET value or AMDR range (only floors/minimums or nothing), do NOT call the tool — return nothing. Call record_rdi exactly once with the best values found.`,
      },
      {
        role: "user",
        content: `Nutrient: ${nutrientName}\n\nSources:\n${context}`,
      },
    ],
    RDI_TOOL,
    { temperature: 0.1, maxTokens: 600, userId },
  );
  if (
    !result.nutrient_name ||
    typeof result.rdi_value !== "number" ||
    !result.unit ||
    !result.source_url
  ) {
    return null;
  }
  const numOrNull = (v: unknown): number | null =>
    typeof v === "number" && v > 0 ? v : null;
  return normalizeRdi({
    nutrient_name: String(result.nutrient_name).trim(),
    rdi_value: Number(result.rdi_value),
    rdi_per_kg_value: numOrNull(result.rdi_per_kg_value),
    rdi_value_male: numOrNull(result.rdi_value_male),
    rdi_value_female: numOrNull(result.rdi_value_female),
    rdi_pct_kcal_min: numOrNull(result.rdi_pct_kcal_min),
    rdi_pct_kcal_max: numOrNull(result.rdi_pct_kcal_max),
    unit: String(result.unit).trim(),
    source_url: String(result.source_url).trim(),
    source_name: String(result.source_name ?? "").trim() || new URL(result.source_url).hostname,
  });
}

// The model routinely stores the per-kg coefficient (e.g. protein 0.8) in
// rdi_value with unit "g/kg" and leaves rdi_per_kg_value null — treating the
// coefficient as the flat daily total. effectiveRdi() then divides a 20g meal
// by 0.8 → 2577%. Detect that shape and split it back into coefficient +
// ~70kg fallback so body-weight scaling kicks in.
function normalizeRdi(r: ExtractedRdi): ExtractedRdi {
  let { unit, rdi_value, rdi_per_kg_value } = r;
  if (/\/kg\s*$/i.test(unit)) {
    unit = unit.replace(/\/kg\s*$/i, "").trim();
    if (rdi_per_kg_value == null && rdi_value > 0 && rdi_value <= 10) {
      rdi_per_kg_value = rdi_value;
      rdi_value = Math.round(rdi_value * 70 * 10) / 10;
    }
  }
  return { ...r, unit, rdi_value, rdi_per_kg_value };
}

// Helper: store an extracted nutrient's RDI into the nutrients table.
export function rdiSlugForName(name: string): string {
  return slugify(name);
}

// ---- Batch RDI extraction (one page, many nutrients) ----

const RDI_BATCH_TOOL = {
  name: "record_rdi_batch",
  description:
    "Record the Recommended Daily Intake values found for multiple nutrients from a comprehensive table/page. Call once with every nutrient you found a value for. Omit nutrients you couldn't find.",
  schema: {
    type: "object",
    properties: {
      nutrients: {
        type: "array",
        items: {
          type: "object",
          properties: {
            nutrient_name: { type: "string" },
            rdi_value: {
              type: "number",
              description:
                "General-adult daily RDI — the fallback. NEVER a per-kg coefficient (use rdi_per_kg_value) and NEVER a floor/minimum (e.g. the 130g carb brain-glucose RDA) — use the actual target.",
            },
            rdi_per_kg_value: {
              type: ["number", "null"],
              description:
                "ONLY set if the source expresses the RDI per kg bodyweight/day (e.g. protein 0.8). Null otherwise.",
            },
            rdi_value_male: { type: ["number", "null"] },
            rdi_value_female: { type: ["number", "null"] },
            rdi_pct_kcal_min: {
              type: ["number", "null"],
              description: "ONLY for carbohydrate/fat/protein, if the source gives an AMDR % of calories range (e.g. 45 for carb's 45-65%). Null otherwise.",
            },
            rdi_pct_kcal_max: { type: ["number", "null"], description: "High end of the AMDR % range. Null if rdi_pct_kcal_min is null." },
            unit: { type: "string", description: "Base mass unit: g, mg, µg, IU, kcal. Never per-kg." },
          },
          required: [
            "nutrient_name",
            "rdi_value",
            "rdi_per_kg_value",
            "rdi_value_male",
            "rdi_value_female",
            "rdi_pct_kcal_min",
            "rdi_pct_kcal_max",
            "unit",
          ],
          additionalProperties: false,
        },
      },
      source_url: { type: "string", description: "URL where the values were found." },
      source_name: { type: "string", description: "Site / org name, e.g. 'NIH ODS'." },
    },
    required: ["nutrients", "source_url", "source_name"],
    additionalProperties: false,
  },
};

export type ExtractedBatchRdi = {
  nutrient_name: string;
  rdi_value: number;
  rdi_per_kg_value: number | null;
  rdi_value_male: number | null;
  rdi_value_female: number | null;
  rdi_pct_kcal_min: number | null;
  rdi_pct_kcal_max: number | null;
  unit: string;
};

export async function extractBatchRdis(
  searchResults: SearchResult[],
  pages: WebPage[],
  userId?: number | null,
): Promise<{ nutrients: ExtractedBatchRdi[]; source_url: string; source_name: string } | null> {
  const context = buildContext(searchResults, pages);
  if (!context.trim()) return null;
  const result = await callForJson<{
    nutrients: ExtractedBatchRdi[];
    source_url: string;
    source_name: string;
  }>(
    [
      {
        role: "system",
        content:
          `You extract Recommended Daily Intake (RDI) values for MANY nutrients at once from a comprehensive table or reference page. ` +
          `Return every nutrient you can confidently identify with its target daily intake for a general adult.\n\n` +
          `Same rules as single-nutrient extraction:\n` +
          `- Record TARGETS, not floors/minimums (the carb RDA 130g is a floor — use the actual recommended ~200-330g).\n` +
          `- Per-kg nutrients (protein ~0.8 g/kg): put the coefficient in rdi_per_kg_value AND a flat ~70kg fallback in rdi_value.\n` +
          `- Carbohydrate/fat/protein specifically: their real DRI is an AMDR % of calories range (e.g. carb 45-65%, fat 20-35%, protein 10-35%). If the source gives that, fill rdi_pct_kcal_min/max instead of guessing a single gram figure — still also fill rdi_value with a ~2000kcal-reference fallback.\n` +
          `- Gendered values: fill male/female, set rdi_value to their midpoint.\n` +
          `- Units: g, mg, µg, IU, kcal — never per-kg.\n` +
          `Omit nutrients you can't find a credible target for. Call record_rdi_batch once.`,
      },
      {
        role: "user",
        content: `Sources:\n${context}`,
      },
    ],
    RDI_BATCH_TOOL,
    { temperature: 0.1, maxTokens: 6000, tag: "record_rdi_batch", userId },
  );
  if (!result.nutrients?.length || !result.source_url) return null;
  const numOrNull = (v: unknown): number | null =>
    typeof v === "number" && v > 0 ? v : null;
  const normalized = result.nutrients
    .filter((n) => n.nutrient_name && typeof n.rdi_value === "number" && n.unit)
    .map((n) => normalizeRdi({
      nutrient_name: String(n.nutrient_name).trim(),
      rdi_value: Number(n.rdi_value),
      rdi_per_kg_value: numOrNull(n.rdi_per_kg_value),
      rdi_value_male: numOrNull(n.rdi_value_male),
      rdi_value_female: numOrNull(n.rdi_value_female),
      rdi_pct_kcal_min: numOrNull(n.rdi_pct_kcal_min),
      rdi_pct_kcal_max: numOrNull(n.rdi_pct_kcal_max),
      unit: String(n.unit).trim(),
      source_url: String(result.source_url).trim(),
      source_name: String(result.source_name ?? "").trim() || new URL(result.source_url).hostname,
    }));
  if (normalized.length === 0) return null;
  return {
    nutrients: normalized,
    source_url: String(result.source_url).trim(),
    source_name: String(result.source_name ?? "").trim() || new URL(result.source_url).hostname,
  };
}

// ---- LLM-based nutrient canonicalization ----

const META_TOOL = {
  name: "record_nutrient_meta",
  description:
    "Record the canonical metadata for each nutrient. Return one object per input nutrient, in the same order.",
  schema: {
    type: "object",
    properties: {
      nutrients: {
        type: "array",
        items: {
          type: "object",
          properties: {
            canonical_slug: {
              type: "string",
              description:
                "Lowercase underscore slug. Map naming variants to the SAME slug — e.g. 'Vitamin B-6' and 'Vitamin B6' both → 'vitamin_b6'. 'Vitamin B-12' and 'Vitamin B12' → 'vitamin_b12'. Use standard slugs: energy, protein, fat, carbohydrate, fiber, added_sugars, sugars, sodium, calcium, iron, magnesium, potassium, zinc, copper, selenium, phosphorus, manganese, vitamin_c, vitamin_a, vitamin_d, vitamin_b12, vitamin_b6, folate, riboflavin, thiamin, vitamin_e, vitamin_k, niacin, choline, pantothenic_acid, folic_acid, iodine, water, etc. 'Sugars, total' → slug 'sugars' (name 'Total sugars'); 'Added sugars' → slug 'added_sugars' — keep these two separate, do not merge.",
            },
            human_name: {
              type: "string",
              description: "Human-readable display name, e.g. 'Vitamin B6', 'Beta-carotene', 'Saturated fat (14:0)'.",
            },
            category: {
              type: "string",
              enum: ["macro", "vitamin", "mineral", "other"],
            },
            description: {
              type: "string",
              description: "One-sentence plain-language explanation of what this nutrient does.",
            },
          },
          required: ["canonical_slug", "human_name", "category", "description"],
          additionalProperties: false,
        },
      },
    },
    required: ["nutrients"],
    additionalProperties: false,
  },
};

export async function extractNutrientMeta(
  inputs: NutrientMetaInput[],
  userId?: number | null,
): Promise<ResolvedNutrientMeta[]> {
  if (inputs.length === 0) return [];
  const list = inputs
    .map(
      (n, i) =>
        `[${i}] usda_number=${n.usda_number ?? "?"} name="${n.raw_name}" unit="${n.unit}"`,
    )
    .join("\n");

  const result = await callForJson<{ nutrients: ResolvedNutrientMeta[] }>(
    [
      {
        role: "system",
        content:
          `You are a nutrition database canonicalizer. Given raw nutrient names from USDA or web sources, ` +
          `return the canonical slug, human-readable name, category, and a one-sentence description for each.\n\n` +
          `CRITICAL: map naming variants to the SAME canonical slug. Examples:\n` +
          `- "Vitamin B-6" / "Vitamin B6" / "Vitamin B-6 (pyridoxine)" → slug "vitamin_b6", name "Vitamin B6"\n` +
          `- "Vitamin B-12" / "Vitamin B12" / "Cobalamin" → slug "vitamin_b12", name "Vitamin B12"\n` +
          `- "Carotene, beta" / "Beta-carotene" → slug "carotene_beta", name "Beta-carotene"\n` +
          `- "Fatty acids, total saturated" / "SFA 16:0" → slug starts with sfa_ for specific acids, "saturated fat" for total\n` +
          `- "Vitamin A, RAE" → slug "vitamin_a", name "Vitamin A"\n` +
          `- "Vitamin A, IU" → slug "vitamin_a_iu", name "Vitamin A (IU)" (different measure, keep separate)\n` +
          `Categories: macro (energy/protein/fat/carbs/fiber/added_sugars/water), vitamin, mineral, other (total sugars, fatty acids, carotenes, cholesterol, ash, amino acids). 'Added sugars' (USDA #1235) → macro, slug 'added_sugars'; 'Sugars, total' (USDA #2000, natural+added) → other, slug 'sugars' — they are distinct metrics, do not merge.\n` +
          `Return one object per input, in the same order. Call record_nutrient_meta once.`,
      },
      {
        role: "user",
        content: `Nutrients to canonicalize:\n${list}`,
      },
    ],
    META_TOOL,
    { temperature: 0.1, maxTokens: 4000, tag: "record_nutrient_meta", userId },
  );

  const resolved = (result.nutrients ?? []).filter(
    (n) => n.canonical_slug && n.human_name,
  );
  // Pad/truncate to match input length — if the LLM dropped some, fall back
  // to a slugify of the raw name.
  return inputs.map((input, i) => {
    const r = resolved[i];
    if (r) {
      return {
        canonical_slug: slugify(r.canonical_slug),
        human_name: r.human_name,
        category: r.category,
        description: r.description ?? "",
      };
    }
    return {
      canonical_slug: slugify(input.raw_name),
      human_name: input.raw_name.replace(/^./, (c) => c.toUpperCase()),
      category: "other" as const,
      description: "",
    };
  });
}
