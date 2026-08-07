import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { nutritionSummary } from "@/lib/meals";
import { InfoButton } from "@/components/InfoButton";
import { Chat } from "./Chat";
import { UndoLastMeal } from "./UndoLastMeal";

export const dynamic = "force-dynamic";

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export default async function Home() {
  const me = await getUser();
  if (!me) redirect("/login");
  const db = getDb();

  const nutrientMeta = new Map(
    (
      db
        .prepare(`SELECT slug, name, description FROM nutrients`)
        .all() as { slug: string; name: string; description: string | null }[]
    ).map((n) => [n.slug, n]),
  );

  const summary = nutritionSummary(me.id, todayUtc());
  const lastMeal = (
    db
      .prepare(
        `SELECT id, description FROM meals
         WHERE user_id = ? AND substr(eaten_at, 1, 10) = ?
         ORDER BY eaten_at DESC LIMIT 1`,
      )
      .get(me.id, todayUtc()) as { id: number; description: string } | undefined
  );

  return (
    <div>
      <section className="card">
        <h1>Food Suggester</h1>
        <p className="muted">
          An LLM dietitian agent. Tell it what you ate, it tracks your nutrients,
          fetches missing data online, and suggests meals that cover your gaps.
        </p>
      </section>

      <section className="card" style={{ marginTop: "1rem" }}>
        <h2>Chat</h2>
        <Chat />
      </section>

      <section className="card" style={{ marginTop: "1rem" }}>
        <h2>Today&apos;s nutrition</h2>
        <p className="muted">
          {summary.meal_count} meal{summary.meal_count === 1 ? "" : "s"} logged
          on {summary.date} (UTC).{" "}
          <a href="/history">View history →</a>
          {lastMeal && (
            <>
              {" · "}
              <UndoLastMeal mealId={lastMeal.id} description={lastMeal.description} />
            </>
          )}
        </p>
        {summary.nutrients.length === 0 ? (
          <p className="muted">
            Nothing logged today. Tell the agent what you ate — nutrition
            appears here once it has looked up the ingredients.
          </p>
        ) : (
          summary.nutrients.map((n) => {
            const meta = nutrientMeta.get(n.slug);
            const hasRdi = n.rdi_value != null && n.rdi_value > 0;
            const over = n.pct != null && n.pct > 100;
            return (
              <div className="nutri-row" key={n.slug}>
                <div className="nutri-label">
                  <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    {n.name}
                    <InfoButton label={n.name} description={meta?.description} />
                  </span>
                  <span>
                    {n.amount} {n.unit}
                    {hasRdi && <span className="pct"> · {n.pct}% RDI</span>}
                  </span>
                </div>
                {hasRdi ? (
                  <progress
                    className={over ? "over" : ""}
                    value={Math.min(n.pct!, 100)}
                    max={100}
                  />
                ) : (
                  <div className="muted" style={{ fontSize: "0.85rem" }}>
                    RDI unknown — agent will look it up
                  </div>
                )}
              </div>
            );
          })
        )}
      </section>
    </div>
  );
}
