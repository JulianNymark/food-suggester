import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { handleApiError, json, apiError } from "@/lib/api";
import { replayMeal, MealError } from "@/lib/meals";

const bodySchema = z.object({ id: z.number().int().positive() });

// One-tap "I had this before, log it again." Copies the source meal's items
// (ingredient_id, grams, portion_text) onto a new meals row owned by the
// caller with eaten_at=now. No LLM, no breakdown — exact portions as last
// logged. Used by the suggestion chips in meal-chip mode.
export async function POST(req: Request) {
  try {
    const me = await requireUser();
    const parsed = bodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success)
      return apiError(400, "bad_request", parsed.error.issues[0]?.message ?? "invalid body");
    const meal = replayMeal(me.id, parsed.data.id);
    return json({ meal });
  } catch (e) {
    if (e instanceof MealError)
      return apiError(e.code === "not_found" ? 404 : 400, e.code, e.message, e.retryHint);
    return handleApiError(e);
  }
}