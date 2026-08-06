import { requireUser } from "@/lib/auth";
import { handleApiError, json } from "@/lib/api";
import { searchIngredients } from "@/lib/ingredients";

export async function GET(req: Request) {
  try {
    await requireUser();
    const url = new URL(req.url);
    const q = url.searchParams.get("q") ?? "";
    const limit = Math.min(Number(url.searchParams.get("limit") ?? 50), 50);
    const results = searchIngredients(q, limit);
    return json({ ingredients: results });
  } catch (e) {
    return handleApiError(e);
  }
}
