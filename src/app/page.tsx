import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { nutritionSummary } from "@/lib/meals";
import { getPreferences } from "@/lib/preferences";
import { todayInTimezone } from "@/lib/time";
import { getApiQuota, getLlmUsageTotals, getLlmUsageTotalsForUser } from "@/lib/usage";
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

  const summary = nutritionSummary(me.id, today, prefs.weight_kg, prefs.gender);
  const usdaQuota = getApiQuota("usda");
  const llmGlobal = getLlmUsageTotals();
  const llmMine = getLlmUsageTotalsForUser(me.id);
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
          on {summary.date}
          {prefs.timezone_set ? ` (${prefs.timezone})` : " (UTC — set your timezone in Preferences)"}.{" "}
          <a href="/history">View history →</a>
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
          emptyMessage="Nothing logged today. Tell the agent what you ate — nutrition appears here once it has looked up the ingredients."
        />
      </section>

      <section className="card" style={{ marginTop: "1rem" }}>
        <h2>Usage</h2>
        <p className="muted" style={{ fontSize: "0.85rem" }}>
          {usdaQuota?.remaining != null && usdaQuota?.limit_value != null ? (
            <>USDA API: {usdaQuota.remaining}/{usdaQuota.limit_value} requests left this hour (as of last call).</>
          ) : (
            <>USDA API: no data yet — quota is only known after the first ingredient lookup.</>
          )}
          <br />
          LLM cost: ${llmMine.cost_usd.toFixed(4)} (you, {llmMine.requests} calls) · $
          {llmGlobal.cost_usd.toFixed(4)} (all users, {llmGlobal.requests} calls).
        </p>
      </section>
    </div>
  );
}

