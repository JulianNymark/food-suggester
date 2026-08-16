import { getLlm, getUserOpenRouterToken, friendlyOpenRouterError, OpenRouterWalletError } from "@/lib/llm";
import { recordLlmUsage } from "@/lib/usage";
import { log, preview } from "@/lib/log";
import { currentSignal } from "@/lib/signal";
import type OpenAI from "openai";

// Vision model for photo meal breakdown. Deliberately NOT resolveRouting /
// prefs.pinned_model — the user's pinned model may be text-only. Overridable
// via VISION_MODEL. The app's agent model (glm-5.2) is text-only.
const VISION_MODEL = process.env.VISION_MODEL ?? "google/gemini-3.7-flash";

export type PhotoBreakdownItem = {
  ingredient_name: string;
  grams: number;
  portion_text: string;
  confidence: "high" | "medium" | "low";
};

const PHOTO_TOOL = {
  name: "record_photo_breakdown",
  description:
    "Record the ingredient breakdown of a meal from its photo. Call this exactly once with every distinct ingredient and an estimated weight in grams.",
  schema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        description: "One entry per distinct ingredient visible on the plate.",
        items: {
          type: "object",
          properties: {
            ingredient_name: {
              type: "string",
              description:
                "Generic ingredient name a nutrition database (USDA FoodData Central) would recognize, e.g. 'chickpeas', 'chicken breast'.",
            },
            grams: {
              type: "number",
              description: "Estimated weight in grams for this ingredient, from visual cues (plate/utensil scale).",
            },
            portion_text: {
              type: "string",
              description: "Short portion description, e.g. 'large spoonful', 'half the plate'. Empty string if unclear.",
            },
            confidence: {
              type: "string",
              enum: ["high", "medium", "low"],
              description: "How confident you are in identifying this ingredient and its gram estimate.",
            },
          },
          required: ["ingredient_name", "grams", "portion_text", "confidence"],
          additionalProperties: false,
        },
      },
    },
    required: ["items"],
    additionalProperties: false,
  },
};

const PHOTO_PROMPT = `Identify each distinct food or drink item on the plate in this photo.

Rules:
- Use generic ingredient names that a nutrition database (USDA FoodData Central) would recognize. "chana masala" → chickpeas, onion, tomato. "a slice of toast" → bread. "the meat" → chicken breast (or whatever it looks like).
- BRANDED / PACKAGED PRODUCTS: do NOT decompose a named branded product into its constituents. A "bag of Reese's Pieces", "a Snickers bar", "a can of Coke", "a bag of Doritos" are each ONE ingredient — keep the product name as-is (e.g. "Reese's Pieces", "Snickers", "Coca-Cola", "Doritos"). Only decompose dishes/meals made from separate ingredients (a stir-fry, a sandwich, "oats with banana"), not factory-made packaged products.
- Estimate grams per item from visual cues: plate size, utensil scale, portion area. A typical main-dish portion ≈ 150-300g of the main ingredient. A side ≈ 50-150g. A slice of bread ≈ 30g. A medium egg ≈ 50g.
- One entry per distinct ingredient, not per dish.
- Set confidence to "low" when you're unsure what an item is or your gram estimate is a rough guess.
- Do not include water, salt, or spices unless clearly visible in meaningful quantity.
- Call the record_photo_breakdown tool exactly once.`;

// Analyze a meal photo and return a breakdown of ingredients + estimated grams.
// `jpegBase64` is the raw base64 of a JPEG (no data: prefix). Never writes the
// image to disk or any table — the bytes are sent only to the vision model and
// discarded. Records LLM usage with tag "photo".
export async function analyzeMealPhoto(
  jpegBase64: string,
  userId?: number | null,
): Promise<PhotoBreakdownItem[]> {
  const userToken = userId ? getUserOpenRouterToken(userId) : null;
  log.info("vision.photo.start", { model: VISION_MODEL, own_key: !!userToken });

  const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
    {
      role: "user",
      content: [
        { type: "text", text: PHOTO_PROMPT },
        {
          type: "image_url",
          image_url: { url: `data:image/jpeg;base64,${jpegBase64}` },
        },
      ],
    },
  ];

  let res: OpenAI.Chat.ChatCompletion;
  try {
    res = await getLlm(userToken).chat.completions.create({
      model: VISION_MODEL,
      messages,
      tools: [
        {
          type: "function",
          function: {
            name: PHOTO_TOOL.name,
            description: PHOTO_TOOL.description,
            parameters: PHOTO_TOOL.schema as Record<string, unknown>,
            strict: false,
          },
        },
      ],
      tool_choice: { type: "function", function: { name: PHOTO_TOOL.name } },
      temperature: 0.2,
      max_tokens: 1500,
    } as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming, { signal: currentSignal() });
  } catch (e: unknown) {
    const friendly = friendlyOpenRouterError(e, !!userToken);
    if (friendly) throw new OpenRouterWalletError(friendly);
    throw e;
  }

  const usage = res.usage as
    | (OpenAI.CompletionUsage & { cost?: number })
    | undefined;
  if (usage) {
    recordLlmUsage({
      userId: userId ?? null,
      tag: "photo",
      model: VISION_MODEL,
      promptTokens: usage.prompt_tokens ?? 0,
      completionTokens: usage.completion_tokens ?? 0,
      totalTokens: usage.total_tokens ?? 0,
      costUsd: usage.cost ?? 0,
    });
  }

  const choice = res.choices[0];
  const call = choice?.message.tool_calls?.[0];
  const fnCall = call?.type === "function" ? call.function : undefined;
  if (!call || call.type !== "function" || !fnCall) {
    log.warn("vision.photo.no_tool_call", {
      finish_reason: choice?.finish_reason,
      content: preview(choice?.message.content ?? "", 300),
    });
    throw new Error("Vision model did not return a breakdown — try describing the meal in chat instead.");
  }

  let parsed: { items?: PhotoBreakdownItem[] };
  try {
    parsed = JSON.parse(fnCall.arguments);
  } catch (e) {
    throw new Error(`Vision model returned invalid JSON: ${(e as Error).message}`);
  }

  const items = (parsed.items ?? [])
    .map((it) => ({
      ingredient_name: String(it.ingredient_name ?? "").trim(),
      grams: Math.max(0, Number(it.grams) || 0),
      portion_text: String(it.portion_text ?? "").trim(),
      confidence: (["high", "medium", "low"].includes(String(it.confidence)) ? String(it.confidence) : "low") as PhotoBreakdownItem["confidence"],
    }))
    .filter((it) => it.ingredient_name && it.grams > 0);

  log.info("vision.photo.ok", { items: items.length, names: items.map((i) => i.ingredient_name) });
  return items;
}
