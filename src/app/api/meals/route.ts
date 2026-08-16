import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { handleApiError, json, apiError } from "@/lib/api";
import { addMealFromItems, MealError } from "@/lib/meals";

const itemSchema = z.object({
  ingredient_name: z.string().min(1),
  grams: z.number().positive(),
  portion_text: z.string().optional(),
  fdc_id: z.number().int().positive().optional(),
  fineli_food_id: z.number().int().positive().optional(),
});

const bodySchema = z.object({
  description: z.string().min(1),
  items: z.array(itemSchema).min(1),
  eaten_at: z.string().optional(),
  notes: z.string().optional(),
});

// Deterministic meal endpoint: takes a pre-broken-down meal (description +
// items with ingredient names + grams) and stores it via addMealFromItems —
// the same fn the agent's add_meal tool uses. No LLM, no breakdown. Used by
// the barcode scanner and photo confirm flows.
export async function POST(req: Request) {
  try {
    const me = await requireUser();
    const parsed = bodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return apiError(400, "bad_request", parsed.error.issues[0]?.message ?? "invalid body");
    }
    const meal = await addMealFromItems(me.id, parsed.data.description, parsed.data.items, {
      eaten_at: parsed.data.eaten_at,
      notes: parsed.data.notes,
    });
    return json({ meal });
  } catch (e) {
    if (e instanceof MealError)
      return apiError(e.code === "not_found" ? 404 : 400, e.code, e.message, e.retryHint);
    return handleApiError(e);
  }
}
