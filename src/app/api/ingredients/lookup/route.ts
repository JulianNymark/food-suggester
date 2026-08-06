import { requireUser } from "@/lib/auth";
import { handleApiError, json, apiError } from "@/lib/api";
import { lookupIngredient, getIngredientById, refreshIngredientNutrition, LookupError } from "@/lib/ingredients";

export async function POST(req: Request) {
  try {
    await requireUser();
    const body = (await req.json().catch(() => null)) as
      | { name?: unknown; refresh?: unknown }
      | null;
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    if (!name) return apiError(400, "bad_request", "name required");

    let ingredient;
    if (body?.refresh === true) {
      const existing = getIngredientById(Number(name));
      if (!existing) return apiError(404, "not_found", "Ingredient not found");
      ingredient = await refreshIngredientNutrition(existing.id);
    } else {
      ingredient = await lookupIngredient(name);
    }
    return json({ ingredient });
  } catch (e) {
    if (e instanceof LookupError)
      return apiError(404, e.code, e.message, e.retryHint);
    return handleApiError(e);
  }
}
