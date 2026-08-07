import { requireUser } from "@/lib/auth";
import { handleApiError, json, apiError } from "@/lib/api";
import { addMeal, listMeals, MealError } from "@/lib/meals";

export async function GET(req: Request) {
  try {
    const me = await requireUser();
    const url = new URL(req.url);
    const dateFrom = url.searchParams.get("date_from") ?? undefined;
    const dateTo = url.searchParams.get("date_to") ?? undefined;
    const meals = listMeals(me.id, { date_from: dateFrom, date_to: dateTo });
    return json({ meals });
  } catch (e) {
    return handleApiError(e);
  }
}

export async function POST(req: Request) {
  try {
    const me = await requireUser();
    const body = (await req.json().catch(() => null)) as
      | { description?: unknown; eaten_at?: unknown; notes?: unknown }
      | null;
    const description =
      typeof body?.description === "string" ? body.description.trim() : "";
    if (!description)
      return apiError(400, "bad_request", "description required");
    const eatenAt =
      typeof body?.eaten_at === "string" ? body.eaten_at : undefined;
    const notes =
      typeof body?.notes === "string" ? body.notes : undefined;
    const meal = await addMeal(me.id, { description, eaten_at: eatenAt, notes });
    return json({ meal });
  } catch (e) {
    if (e instanceof MealError)
      return apiError(e.code === "not_found" ? 404 : 400, e.code, e.message, e.retryHint);
    return handleApiError(e);
  }
}
