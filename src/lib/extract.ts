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
      rdi_value: { type: "number", description: "RDI for a general adult." },
      unit: { type: "string", description: "g, mg, µg, IU, kcal." },
      source_url: { type: "string", description: "URL where the value was found." },
      source_name: { type: "string", description: "Site / org name, e.g. 'NIH ODS', 'EFSA', 'Mayo Clinic'." },
    },
    required: ["nutrient_name", "rdi_value", "unit", "source_url", "source_name"],
    additionalProperties: false,
  },
};

export async function extractIngredientNutrition(
  ingredientName: string,
  searchResults: SearchResult[],
  page?: WebPage,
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
    { temperature: 0.1, maxTokens: 1000 },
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
): Promise<ExtractedRdi | null> {
  const context = buildContext(searchResults, page);
  if (!context.trim()) return null;
  const result = await callForJson<ExtractedRdi>(
    [
      {
        role: "system",
        content:
          `You extract the Recommended Daily Intake (RDI) for a nutrient for a general adult from web search results. ` +
          `Prefer authoritative sources: NIH Office of Dietary Supplements, EFSA, WHO, Mayo Clinic, national health agencies. ` +
          `If sources disagree, pick the most authoritative one and record its value + URL + name. ` +
          `If you cannot find a credible value, do NOT call the tool — return nothing. ` +
          `Call record_rdi exactly once with the best value found.`,
      },
      {
        role: "user",
        content: `Nutrient: ${nutrientName}\n\nSources:\n${context}`,
      },
    ],
    RDI_TOOL,
    { temperature: 0.1, maxTokens: 600 },
  );
  if (
    !result.nutrient_name ||
    typeof result.rdi_value !== "number" ||
    !result.unit ||
    !result.source_url
  ) {
    return null;
  }
  return {
    nutrient_name: String(result.nutrient_name).trim(),
    rdi_value: Number(result.rdi_value),
    unit: String(result.unit).trim(),
    source_url: String(result.source_url).trim(),
    source_name: String(result.source_name ?? "").trim() || new URL(result.source_url).hostname,
  };
}

// Helper: store an extracted nutrient's RDI into the nutrients table.
export function rdiSlugForName(name: string): string {
  return slugify(name);
}
