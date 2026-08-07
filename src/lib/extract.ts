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

export type ExtractedRdi = {
  nutrient_name: string;
  rdi_value: number;
  rdi_per_kg_value: number | null;
  rdi_value_male: number | null;
  rdi_value_female: number | null;
  unit: string;
  source_url: string;
  source_name: string;
};

function buildContext(searchResults: SearchResult[], page?: WebPage): string {
  const snippets = searchResults
    .slice(0, 6)
    .map(
      (r, i) =>
        `[${i + 1}] ${r.title}\n    ${r.url}\n    ${r.snippet}`,
    )
    .join("\n\n");
  const pageBlock = page
    ? `\n\nFetched page (${page.finalUrl ?? page.url}):\n${page.title}\n${page.content.slice(0, 6000)}`
    : "";
  return `${snippets}${pageBlock}`;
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
      unit: { type: "string", description: "Base mass unit: g, mg, µg, IU, kcal. Never a per-kg unit." },
      source_url: { type: "string", description: "URL where the value was found." },
      source_name: { type: "string", description: "Site / org name, e.g. 'NIH ODS', 'EFSA', 'Mayo Clinic'." },
    },
    required: ["nutrient_name", "rdi_value", "rdi_per_kg_value", "rdi_value_male", "rdi_value_female", "unit", "source_url", "source_name"],
    additionalProperties: false,
  },
};

export async function extractIngredientNutrition(
  ingredientName: string,
  searchResults: SearchResult[],
  page?: WebPage,
  userId?: number | null,
): Promise<ExtractedNutrient[]> {
  const context = buildContext(searchResults, page);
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
  page?: WebPage,
  userId?: number | null,
): Promise<ExtractedRdi | null> {
  const context = buildContext(searchResults, page);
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
          `- A single small number (≤ 10) with a "/kg" unit is the per-kg coefficient, not the flat RDI — split it as above.\n\n` +
          `GENDERED VALUES: when the source gives separate male/female intake targets, fill rdi_value_male and rdi_value_female, and set rdi_value to their midpoint (or the source's general-adult value if it provides one). When the source only has a single general-adult value, put it in rdi_value and leave the gendered fields null.\n\n` +
          `Units: g, mg, µg, IU, kcal — always the base mass unit, never a per-kg unit.\n\n` +
          `If you cannot find a credible TARGET value (only floors/minimums or nothing), do NOT call the tool — return nothing. Call record_rdi exactly once with the best values found.`,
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
