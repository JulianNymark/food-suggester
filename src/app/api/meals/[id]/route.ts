import { requireUser } from "@/lib/auth";
import { handleApiError, json, apiError } from "@/lib/api";
import { deleteMeal, updateMeal, MealError } from "@/lib/meals";

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const me = await requireUser();
    const { id } = await params;
    const mealId = Number(id);
    if (!Number.isInteger(mealId) || mealId < 1)
      return apiError(400, "bad_request", "invalid id");
    const body = (await req.json().catch(() => null)) as
      | { description?: unknown; eaten_at?: unknown; notes?: unknown }
      | null;
    const patch: {
      description?: string;
      eaten_at?: string;
      notes?: string | null;
    } = {};
    if (typeof body?.description === "string")
      patch.description = body.description;
    if (typeof body?.eaten_at === "string") patch.eaten_at = body.eaten_at;
    if (body?.notes !== undefined) {
      patch.notes =
        typeof body.notes === "string" ? body.notes : null;
    }
    if (Object.keys(patch).length === 0)
      return apiError(400, "bad_request", "no fields to update");
    const meal = updateMeal(me.id, mealId, patch);
    return json({ meal });
  } catch (e) {
    if (e instanceof MealError)
      return apiError(e.code === "not_found" ? 404 : 400, e.code, e.message, e.retryHint);
    return handleApiError(e);
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const me = await requireUser();
    const { id } = await params;
    const mealId = Number(id);
    if (!Number.isInteger(mealId) || mealId < 1)
      return apiError(400, "bad_request", "invalid id");
    deleteMeal(me.id, mealId);
    return json({ ok: true });
  } catch (e) {
    if (e instanceof MealError)
      return apiError(e.code === "not_found" ? 404 : 400, e.code, e.message, e.retryHint);
    return handleApiError(e);
  }
}
