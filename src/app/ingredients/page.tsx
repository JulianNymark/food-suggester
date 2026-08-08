import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import Link from "next/link";
import { BackLink } from "@/components/BackLink";

export default async function IngredientsPage() {
  const me = await getUser();
  if (!me) redirect("/login");
  const db = getDb();
  const rows = db
    .prepare(`SELECT id, name FROM ingredients ORDER BY name LIMIT 100`)
    .all() as { id: number; name: string }[];

  return (
    <main className="site-main">
      <BackLink href="/" label="Home" />
      <section className="card">
        <h1>Ingredients</h1>
        <p className="muted">
          Nutrition data the agent has fetched and stored. Lookups happen
          automatically as you log meals.
        </p>
      </section>

      {rows.length === 0 ? (
        <section className="card" style={{ marginTop: "1rem" }}>
          <p className="muted">
            No ingredients yet. The agent populates these as you log meals or
            when you ask it to look one up.
          </p>
        </section>
      ) : (
        <section className="card" style={{ marginTop: "1rem" }}>
          <h2>{rows.length} stored</h2>
          <ul className="columns-1 gap-8 md:columns-2 md:gap-8">
            {rows.map((r) => (
              <li key={r.id} className="mb-1 break-inside-avoid">
                <Link href={`/ingredients/${r.id}`}>{r.name}</Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
