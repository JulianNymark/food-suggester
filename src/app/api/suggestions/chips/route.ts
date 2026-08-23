import { requireUser } from "@/lib/auth";
import { handleApiError, json } from "@/lib/api";
import { selectChips } from "@/lib/chips";
import { ensureIcon, ensureMealIcon } from "@/lib/icons";

// Gap-driven suggestion chips. Pure SQL/TS — no LLM. Returns up to 6 meal
// or ingredient chips that cover the user's current nutrient deficits, or
// the most-relevant past meals / frequently-eaten ingredients when there
// are no deficits. Excludes allergies, dislikes, and (for ingredients)
// anything already eaten today. Fire-and-forget pre-warms any missing
// icons so a reload serves webp from disk: ingredient icons keyed on
// ingredient_id, meal icons keyed on the meal's ingredient SET (single-
// ingredient meals have no meal icon — their canonical image is the
// ingredient icon itself).
export async function GET() {
  try {
    const me = await requireUser();
    const chips = selectChips(me.id);
    for (const c of chips) {
      if (c.kind === "meal") {
        if (new Set(c.meal_item_ids).size > 1) {
          void ensureMealIcon(c.meal_item_ids, c.meal_description, me.id);
        } else {
          void ensureIcon(c.icon_ingredient_id, c.name, me.id);
        }
      } else {
        void ensureIcon(c.ingredient_id, c.name, me.id);
      }
    }
    return json({ chips });
  } catch (e) {
    return handleApiError(e);
  }
}
