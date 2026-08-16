import { requireUser } from "@/lib/auth";
import { handleApiError, json } from "@/lib/api";
import { selectChips } from "@/lib/chips";
import { ensureIcon, ensureMealIcon } from "@/lib/icons";

// Gap-driven suggestion chips. Pure SQL/TS — no LLM. Returns up to 6 meal
// or ingredient chips that cover the user's current nutrient deficits, or
// the most-relevant past meals / frequently-eaten ingredients when there
// are no deficits. Excludes allergies, dislikes, and (for ingredients)
// anything already eaten today. Fire-and-forget pre-warms any missing icons
// (meal icons keyed on the meal's description, ingredient icons keyed on
// ingredient_id) so a reload serves webp from disk.
export async function GET() {
  try {
    const me = await requireUser();
    const chips = selectChips(me.id);
    for (const c of chips) {
      if (c.kind === "meal") {
        void ensureMealIcon(c.meal_description, me.id);
      } else {
        void ensureIcon(c.ingredient_id, c.name, me.id);
      }
    }
    return json({ chips });
  } catch (e) {
    return handleApiError(e);
  }
}
