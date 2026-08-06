import { redirect } from "next/navigation";
import { getDb } from "@/lib/db";
import { getUser } from "@/lib/auth";
import Link from "next/link";

export default async function HistoryPage() {
  const me = await getUser();
  if (!me) redirect("/login");
  const db = getDb();
  const meals = db
    .prepare(
      `SELECT id, description, eaten_at FROM meals ORDER BY eaten_at DESC LIMIT 50`,
    )
    .all() as { id: number; description: string; eaten_at: string }[];

  return (
    <main className="wrap">
      <h1>Consumption history</h1>
      <p className="sub">
        <Link href="/">&larr; Back</Link>
      </p>

      {meals.length === 0 ? (
        <div className="card">
          <p className="muted">No meals logged yet.</p>
        </div>
      ) : (
        meals.map((m) => (
          <div className="card" key={m.id}>
            <strong>{m.description}</strong>
            <div className="muted">{m.eaten_at}</div>
          </div>
        ))
      )}
    </main>
  );
}
