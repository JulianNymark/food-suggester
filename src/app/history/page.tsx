import { redirect } from "next/navigation";
import { getDb } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { listMeals, mealNutrition, nutritionByDayRange, nutritionSummary } from "@/lib/meals";
import { getPreferences, estimateTdee } from "@/lib/preferences";
import { NutritionBreakdown } from "@/components/NutritionBreakdown";
import { nutrientGroup } from "@/lib/nutrientGrouping";
import { HistoryCharts } from "./HistoryCharts";
import Link from "next/link";
import { MealActions } from "./MealActions";

export const dynamic = "force-dynamic";

function dateOffset(days: number, from: string): string {
  const d = new Date(from + "T00:00:00");
  d.setDate(d.getDate() - days);
  return d.toISOString().slice(0, 10);
}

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

  const range7 = nutritionByDayRange(me.id, dateOffset(6, today), today, prefs);
  const range30 = nutritionByDayRange(me.id, dateOffset(29, today), today, prefs);
  const todaySummary = nutritionSummary(me.id, today, prefs);
  const tdeeKcal = estimateTdee(prefs);
  const nutrientDescriptions = Object.fromEntries(nutrientMeta.entries()) as Record<
    string,
    { slug: string; name: string; description: string | null }
  >;

  return (
    <main className="site-main">
      <section className="card">
        <h1>Consumption history</h1>
        <p className="muted">
          <Link href="/">&larr; Back</Link> · {meals.length} meal
          {meals.length === 1 ? "" : "s"} shown.
        </p>
      </section>

      <section className="card" style={{ marginTop: "1.25rem" }}>
        <h2 style={{ marginBottom: 4 }}>Overview</h2>
        <HistoryCharts
          today={{ date: todaySummary.date, mealCount: todaySummary.meal_count, nutrients: todaySummary.nutrients }}
          range7={{ days: range7, label: "Past 7 days" }}
          range30={{ days: range30, label: "Past 30 days" }}
          nutrientDescriptions={nutrientDescriptions}
          weightKg={prefs.weight_kg}
          tdeeKcal={tdeeKcal}
        />
      </section>

      <h2 style={{ marginTop: "1.75rem", marginBottom: "0.5rem", fontSize: "1.1rem" }}>Meals</h2>

      {meals.length === 0 ? (
        <section className="card" style={{ marginTop: "1rem" }}>
          <p className="muted">
            No meals logged yet. Use the form on the{" "}
            <Link href="/">home page</Link> to log one.
          </p>
        </section>
      ) : (
        meals.map((m) => {
          const nutrition = mealNutrition(me.id, m.id, prefs);
          const macros = nutrition.filter((n) => nutrientGroup(n) === "macro");
          const rest = nutrition.filter((n) => nutrientGroup(n) !== "macro");
          return (
            <section className="card" key={m.id} style={{ marginTop: "0.75rem", padding: "1.25rem" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <strong style={{ fontSize: "1rem" }}>{m.description}</strong>
                  <span className="muted" style={{ fontSize: "0.8rem", marginLeft: 8 }}>
                    {m.eaten_at}
                  </span>
                </div>
                <MealActions
                  mealId={m.id}
                  description={m.description}
                  eatenAt={m.eaten_at}
                  notes={m.notes}
                />
              </div>

              {m.notes && <p className="muted" style={{ marginTop: 4, fontSize: "0.85rem" }}>{m.notes}</p>}

              {macros.length > 0 && (
                <div style={{ marginTop: 10 }}>
                  <NutritionBreakdown
                    nutrients={macros}
                    nutrientMeta={nutrientMeta}
                    weightKg={prefs.weight_kg}
                    tdeeKcal={tdeeKcal}
                    compact
                  />
                </div>
              )}

              <details style={{ marginTop: 8 }}>
                <summary className="muted" style={{ cursor: "pointer", fontSize: "0.85rem" }}>
                  {m.items.length} ingredient{m.items.length === 1 ? "" : "s"}
                </summary>
                <ul style={{ marginTop: 6, paddingLeft: 20 }}>
                  {m.items.map((it) => (
                    <li key={it.id} style={{ fontSize: "0.85rem" }}>
                      <Link href={`/ingredients/${it.ingredient_id}`}>
                        {it.ingredient_name}
                      </Link>{" "}
                      — {Math.round(it.grams)}g
                      {it.portion_text && (
                        <span className="muted"> ({it.portion_text})</span>
                      )}
                    </li>
                  ))}
                </ul>
              </details>

              {rest.length > 0 && (
                <details style={{ marginTop: 6 }}>
                  <summary className="muted" style={{ cursor: "pointer", fontSize: "0.85rem" }}>
                    {rest.length} more nutrient{rest.length === 1 ? "" : "s"}
                  </summary>
                  <div style={{ marginTop: 6 }}>
                    <NutritionBreakdown
                      nutrients={rest}
                      nutrientMeta={nutrientMeta}
                      weightKg={prefs.weight_kg}
                    />
                  </div>
                </details>
              )}
            </section>
          );
        })
      )}
    </main>
  );
}
