import { requireUser } from "@/lib/auth";
import { handleApiError, json } from "@/lib/api";
import { getApiQuota, getLlmUsageTotals, getLlmUsageTotalsForUser } from "@/lib/usage";

export async function GET() {
  try {
    const me = await requireUser();
    const usda = getApiQuota("usda");
    return json({
      usda: usda
        ? { limit: usda.limit_value, remaining: usda.remaining, updated_at: usda.updated_at }
        : null,
      llm: {
        global: getLlmUsageTotals(),
        mine: getLlmUsageTotalsForUser(me.id),
      },
    });
  } catch (e) {
    return handleApiError(e);
  }
}
