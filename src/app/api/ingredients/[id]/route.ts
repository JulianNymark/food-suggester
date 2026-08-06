import { requireUser } from "@/lib/auth";
import { handleApiError, json, apiError } from "@/lib/api";
import { getIngredientById } from "@/lib/ingredients";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireUser();
    const { id } = await params;
    const ingredientId = Number(id);
    if (!Number.isInteger(ingredientId) || ingredientId < 1)
      return apiError(400, "bad_request", "invalid id");
    const ingredient = getIngredientById(ingredientId);
    if (!ingredient) return apiError(404, "not_found", "Ingredient not found");
    return json({ ingredient });
  } catch (e) {
    return handleApiError(e);
  }
}
