import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { nutritionSummary } from "@/lib/meals";
import { getPreferences } from "@/lib/preferences";
import { todayInTimezone } from "@/lib/time";
import { NutritionBreakdown } from "@/components/NutritionBreakdown";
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
  const lastMeal = (
    db
      .prepare(
        `SELECT id, description FROM meals
         WHERE user_id = ? AND substr(eaten_at, 1, 10) = ?
         ORDER BY eaten_at DESC LIMIT 1`,
      )
      .get(me.id, today) as { id: number; description: string } | undefined
  );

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
    </div>
  );
}

