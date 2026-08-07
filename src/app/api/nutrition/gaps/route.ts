import { requireUser } from "@/lib/auth";
import { handleApiError, json, apiError } from "@/lib/api";
import { nutritionGaps } from "@/lib/meals";
import { getPreferences } from "@/lib/preferences";
import { todayInTimezone } from "@/lib/time";

export async function GET(req: Request) {
  try {
    const me = await requireUser();
    const url = new URL(req.url);
    const date = url.searchParams.get("date") ?? undefined;
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date))
      return apiError(400, "bad_request", "date must be YYYY-MM-DD");
    const prefs = getPreferences(me.id);
    const result = nutritionGaps(me.id, date ?? todayInTimezone(prefs.timezone), prefs);
    return json(result);
  } catch (e) {
    return handleApiError(e);
  }
}
