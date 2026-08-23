import { redirect } from "next/navigation";
import { getDb } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { listMeals, mealNutrition, nutritionByDayRange } from "@/lib/meals";
import { getPreferences, estimateTdee } from "@/lib/preferences";
import { mealIconHashForItems, ensureMealIcon, ensureIcon } from "@/lib/icons";
import { dateOffset, dateAdd, todayInTimezone } from "@/lib/time";
import { BackLink } from "@/components/BackLink";
import { HistoryCharts, type MealWithData } from "./HistoryCharts";

export const dynamic = "force-dynamic";

export default async function HistoryPage() {
  const me = await getUser();
  if (!me) redirect("/login");
  const db = getDb();
  const prefs = getPreferences(me.id);

  const meals = listMeals(me.id);

  const nutrientMeta = new Map(
    (
      db
        .prepare(`SELECT slug, name, description FROM nutrients`)
        .all() as { slug: string; name: string; description: string | null }[]
    ).map((n) => [n.slug, n]),
  );

  const today = todayInTimezone(prefs.timezone);

  // Full year centered on today: ~6 months back, ~6 months forward.
  // The heatmap shows a rolling 365-day window, not a calendar year.
  const startDateStr = dateOffset(182, today);
  const endDateStr = dateAdd(182, today);

  const heatmapDays = nutritionByDayRange(me.id, startDateStr, today, prefs);
  const tdeeKcal = estimateTdee(prefs);
  const nutrientDescriptions = Object.fromEntries(nutrientMeta.entries()) as Record<
    string,
    { slug: string; name: string; description: string | null }
  >;

  const mealsWithData: MealWithData[] = meals.map((m) => {
    // Canonical icon per food, reused everywhere: single-ingredient meals
    // use the ingredient's icon; multi-ingredient meals use the icon keyed
    // on their ingredient set (phrasing-independent). Missing icons are
    // pre-warmed fire-and-forget; until they land the client falls back to
    // the first ingredient's icon (or its placeholder).
    const ingIds = m.items.map((it) => it.ingredient_id);
    const distinctIds = new Set(ingIds);
    let icon_url: string | null = null;
    if (distinctIds.size === 1) {
      const ing = m.items[0];
      icon_url = `/api/icons/${ing.ingredient_id}`;
      void ensureIcon(ing.ingredient_id, ing.ingredient_name, me.id);
    } else if (distinctIds.size > 1) {
      const hash = mealIconHashForItems(ingIds);
      icon_url = hash
        ? `/api/meal-icons/${hash}`
        : `/api/icons/${m.items[0].ingredient_id}`;
      if (!hash) void ensureMealIcon(ingIds, m.description, me.id);
    }
    return {
      id: m.id,
      description: m.description,
      eaten_at: m.eaten_at,
      notes: m.notes,
      icon_url,
      items: m.items.map((it) => ({
        ingredient_id: it.ingredient_id,
        ingredient_name: it.ingredient_name,
        grams: it.grams,
        portion_text: it.portion_text,
      })),
      nutrition: mealNutrition(me.id, m.id, prefs),
    };
  });

  return (
    <main className="site-main">
      <BackLink href="/" label="Home" />
      <section className="card">
        <h1>Consumption history</h1>
      </section>

      <section className="card" style={{ marginTop: "1.25rem" }}>
        <HistoryCharts
          heatmapDays={heatmapDays}
          startDate={startDateStr}
          endDate={endDateStr}
          nutrientDescriptions={nutrientDescriptions}
          weightKg={prefs.weight_kg}
          tdeeKcal={tdeeKcal}
          timezone={prefs.timezone}
          meals={mealsWithData}
          nutrientMeta={nutrientMeta}
        />
      </section>
    </main>
  );
}
