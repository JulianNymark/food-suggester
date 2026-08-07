import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { getDb, seedNutrients } from "@/lib/db";
import { getPreferences, estimateTdee } from "@/lib/preferences";
import { effectiveRdi, type RdiRow } from "@/lib/meals";
import Link from "next/link";

export default async function NutrientsPage() {
  const me = await getUser();
  if (!me) redirect("/login");
  const db = getDb();
  // Self-heal: a nutrient can get a bare metadata-only row (no RDI) mid-session
  // when a USDA ingredient import first encounters it — backfill from the
  // seed dataset right before showing this page, not just at server boot.
  seedNutrients(db);
  const prefs = getPreferences(me.id);
  const profile = { weightKg: prefs.weight_kg, gender: prefs.gender, tdeeKcal: estimateTdee(prefs) };

  const rows = db
    .prepare(
      `SELECT slug, name, unit, category, rdi_value, rdi_per_kg_value, rdi_value_male, rdi_value_female,
              rdi_pct_kcal_min, rdi_pct_kcal_max, rdi_source_name, rdi_source_url
       FROM nutrients ORDER BY category, name`,
    )
    .all() as (RdiRow & {
      name: string;
      unit: string;
      category: string;
      rdi_source_name: string | null;
      rdi_source_url: string | null;
    })[];

  const grouped = new Map<string, typeof rows>();
  for (const r of rows) {
    const cat = r.category || "other";
    if (!grouped.has(cat)) grouped.set(cat, []);
    grouped.get(cat)!.push(r);
  }

  return (
    <main className="site-main">
      <section className="card">
        <h1>Nutrients</h1>
        <p className="muted">
          Known nutrients and their RDI, personalized to your profile (weight,
          age, height, gender, activity level — set these in{" "}
          <Link href="/preferences">Preferences</Link> for accuracy).
          Energy and the carb/fat/protein AMDR targets are computed from your
          estimated daily calorie need, not a flat default. The agent fills
          in the rest over time when it encounters something new.
        </p>
      </section>

      {rows.length === 0 ? (
        <section className="card" style={{ marginTop: "1rem" }}>
          <p className="muted">
            No nutrients yet. On its first run the agent will search the web for
            common RDI values and store them here.
          </p>
        </section>
      ) : (
        [...grouped.entries()].map(([cat, items]) => (
          <section className="card" style={{ marginTop: "1rem" }} key={cat}>
            <h2 style={{ textTransform: "capitalize" }}>{cat}</h2>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr style={{ textAlign: "left", borderBottom: "1px solid var(--border)" }}>
                  <th style={{ padding: 6 }}>Nutrient</th>
                  <th style={{ padding: 6 }}>Unit</th>
                  <th style={{ padding: 6 }}>RDI</th>
                  <th style={{ padding: 6 }}>Source</th>
                </tr>
              </thead>
              <tbody>
                {items.map((n) => {
                  const rdi = effectiveRdi(n, profile);
                  return (
                    <tr key={n.slug} style={{ borderBottom: "1px solid var(--border)" }}>
                      <td style={{ padding: 6 }}>{n.name}</td>
                      <td style={{ padding: 6 }}>{n.unit}</td>
                      <td style={{ padding: 6 }}>
                        {rdi != null ? Math.round(rdi * 10) / 10 : <span className="muted">unknown</span>}
                      </td>
                      <td style={{ padding: 6 }}>
                        {n.slug === "energy" ? (
                          <span className="muted">computed from your profile (TDEE)</span>
                        ) : n.rdi_source_url ? (
                          <a href={n.rdi_source_url} target="_blank" rel="noreferrer">
                            {n.rdi_source_name ?? "link"}
                          </a>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        ))
      )}

      <p style={{ marginTop: "1rem" }}>
        <Link href="/">&larr; Home</Link>
      </p>
    </main>
  );
}
