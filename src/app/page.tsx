import { redirect } from "next/navigation";
import Link from "next/link";
import { getUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { nutritionSummary, mealNutrition } from "@/lib/meals";
import { getPreferences, estimateTdee } from "@/lib/preferences";
import { todayInTimezone } from "@/lib/time";
import { NutritionBreakdown } from "@/components/NutritionBreakdown";
import { RelativeTime } from "@/components/RelativeTime";
import { Chat } from "./Chat";
import { UndoLastMeal } from "./UndoLastMeal";

export const dynamic = "force-dynamic";

export default async function Home() {
  const me = await getUser();
  if (!me) redirect("/login");
  const db = getDb();
  const prefs = getPreferences(me.id);
  const today = todayInTimezone(prefs.timezone);

  const nutrientMeta = new Map(
    (
      db
        .prepare(`SELECT slug, name, description FROM nutrients`)
        .all() as { slug: string; name: string; description: string | null }[]
    ).map((n) => [n.slug, n]),
  );

  const summary = nutritionSummary(me.id, today, prefs);
  const tdeeKcal = estimateTdee(prefs);

  const todayMeals = (
    db
      .prepare(
        `SELECT id, description, eaten_at FROM meals
         WHERE user_id = ? AND substr(eaten_at, 1, 10) = ?
         ORDER BY eaten_at DESC`,
      )
      .all(me.id, today) as { id: number; description: string; eaten_at: string }[]
  );

  const lastMeal = todayMeals[0];

  return (
    <div>
      <section className="card">
        <Chat />
      </section>

      <section className="card" style={{ marginTop: "1rem" }}>
        <h2>Today&apos;s nutrition</h2>
        <p className="muted">
          {summary.meal_count} meal{summary.meal_count === 1 ? "" : "s"} logged
          {lastMeal && (
            <>
              {" · "}
              <UndoLastMeal mealId={lastMeal.id} description={lastMeal.description} />
            </>
          )}
        </p>
        <NutritionBreakdown
          nutrients={summary.nutrients}
          nutrientMeta={nutrientMeta}
          weightKg={prefs.weight_kg}
          tdeeKcal={summary.tdee_kcal}
          emptyMessage="Nothing logged yet. Tell the agent what you ate."
        />
      </section>

      {todayMeals.length > 0 && (
        <section className="card" style={{ marginTop: "1rem" }}>
          <h2 style={{ fontSize: "1rem", color: "var(--muted)" }}>Today&apos;s meals</h2>
          <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem", marginTop: "0.5rem" }}>
            {todayMeals.map((m) => {
              const nutrition = mealNutrition(me.id, m.id, prefs);
              const items = (
                db
                  .prepare(
                    `SELECT mi.ingredient_id, i.name AS ingredient_name, mi.grams, mi.portion_text
                     FROM meal_items mi
                     JOIN ingredients i ON i.id = mi.ingredient_id
                     WHERE mi.meal_id = ?
                     ORDER BY mi.id`,
                  )
                  .all(m.id) as { ingredient_id: number; ingredient_name: string; grams: number; portion_text: string | null }[]
              );
              return (
                <div key={m.id} className="meal-subcard">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
                    <strong style={{ fontSize: "0.95rem" }}>{m.description}</strong>
                    <span className="muted" style={{ fontSize: "0.78rem", whiteSpace: "nowrap", flexShrink: 0 }}>
                      <RelativeTime isoTime={m.eaten_at} timezone={prefs.timezone} />
                    </span>
                  </div>
                  {nutrition.length > 0 && (
                    <div style={{ marginTop: 6 }}>
                      <NutritionBreakdown
                        nutrients={nutrition}
                        nutrientMeta={nutrientMeta}
                        weightKg={prefs.weight_kg}
                        tdeeKcal={tdeeKcal}
                        compact
                      />
                    </div>
                  )}
                  {items.length > 0 && (
                    <details style={{ marginTop: 6 }}>
                      <summary className="muted" style={{ cursor: "pointer", fontSize: "0.82rem" }}>
                        {items.length} ingredient{items.length === 1 ? "" : "s"}
                      </summary>
                      <ul style={{ marginTop: 4, paddingLeft: 20 }}>
                        {items.map((it) => (
                          <li key={it.ingredient_id} style={{ fontSize: "0.82rem" }}>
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
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}

