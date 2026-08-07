import { redirect } from "next/navigation";
import { getDb } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { listMeals, mealNutrition } from "@/lib/meals";
import { getPreferences } from "@/lib/preferences";
import { NutritionBreakdown } from "@/components/NutritionBreakdown";
import Link from "next/link";
import { MealActions } from "./MealActions";
import { AddMealForm } from "./AddMealForm";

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

  return (
    <main className="site-main">
      <section className="card">
        <h1>Consumption history</h1>
        <p className="muted">
          <Link href="/">&larr; Back</Link> · {meals.length} meal
          {meals.length === 1 ? "" : "s"} shown.
        </p>
      </section>

      <section className="card" style={{ marginTop: "1rem" }}>
        <h2>Quick add</h2>
        <p className="muted" style={{ fontSize: "0.85rem" }}>
          Log a meal directly without chatting. The agent still breaks it into
          ingredients and looks up nutrition.
        </p>
        <AddMealForm />
      </section>

      {meals.length === 0 ? (
        <section className="card" style={{ marginTop: "1rem" }}>
          <p className="muted">
            No meals logged yet. Use the form on the{" "}
            <Link href="/">home page</Link> to log one.
          </p>
        </section>
      ) : (
        meals.map((m) => {
          const nutrition = mealNutrition(me.id, m.id, prefs.weight_kg, prefs.gender);
          return (
            <section className="card" key={m.id} style={{ marginTop: "1rem" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                <strong>{m.description}</strong>
                <span className="muted" style={{ fontSize: "0.85rem" }}>
                  {m.eaten_at}
                </span>
              </div>

              {m.notes && <p className="muted" style={{ marginTop: 4 }}>{m.notes}</p>}

              <details style={{ marginTop: 8 }}>
                <summary className="muted" style={{ cursor: "pointer", fontSize: "0.9rem" }}>
                  {m.items.length} ingredient{m.items.length === 1 ? "" : "s"}
                </summary>
                <ul style={{ marginTop: 6, paddingLeft: 20 }}>
                  {m.items.map((it) => (
                    <li key={it.id} style={{ fontSize: "0.9rem" }}>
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

              {nutrition.length > 0 && (
                <details style={{ marginTop: 8 }}>
                  <summary className="muted" style={{ cursor: "pointer", fontSize: "0.9rem" }}>
                    nutrition
                  </summary>
                  <div style={{ marginTop: 6 }}>
                    <NutritionBreakdown
                      nutrients={nutrition}
                      nutrientMeta={nutrientMeta}
                      weightKg={prefs.weight_kg}
                    />
                  </div>
                </details>
              )}

              <MealActions
                mealId={m.id}
                description={m.description}
                eatenAt={m.eaten_at}
                notes={m.notes}
              />
            </section>
          );
        })
      )}
    </main>
  );
}
