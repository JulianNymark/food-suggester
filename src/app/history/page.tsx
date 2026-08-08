import { redirect } from "next/navigation";
import { getDb } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { listMeals, mealNutrition, nutritionByDayRange } from "@/lib/meals";
import { getPreferences, estimateTdee } from "@/lib/preferences";
import { dateOffset, dateAdd } from "@/lib/time";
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

  const today = prefs.timezone_set
    ? new Intl.DateTimeFormat("en-CA", { timeZone: prefs.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())
    : new Date().toISOString().slice(0, 10);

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

  const mealsWithData: MealWithData[] = meals.map((m) => ({
    id: m.id,
    description: m.description,
    eaten_at: m.eaten_at,
    notes: m.notes,
    items: m.items.map((it) => ({
      ingredient_id: it.ingredient_id,
      ingredient_name: it.ingredient_name,
      grams: it.grams,
      portion_text: it.portion_text,
    })),
    nutrition: mealNutrition(me.id, m.id, prefs),
  }));

  return (
    <main className="site-main">
      <BackLink href="/" label="Home" />
      <section className="card">
        <h1>Consumption history</h1>
        <p className="muted">
          {meals.length} entr{meals.length === 1 ? "y" : "ies"} shown.
        </p>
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
