import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { getDb, seedNutrients } from "@/lib/db";
import { getPreferences, estimateTdee } from "@/lib/preferences";
import { effectiveRdi, type RdiRow } from "@/lib/meals";
import { groupNutrients, GROUP_LABEL, isFatTotalLine, macroParent, macroRank } from "@/lib/nutrientGrouping";
import { BackLink } from "@/components/BackLink";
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

  type Row = RdiRow & {
    name: string;
    unit: string;
    category: string | null;
    rdi_source_name: string | null;
    rdi_source_url: string | null;
  };

  const rows = db
    .prepare(
      `SELECT slug, name, unit, category, rdi_value, rdi_per_kg_value, rdi_value_male, rdi_value_female,
              rdi_pct_kcal_min, rdi_pct_kcal_max, rdi_kind, rdi_ceiling_hard_pct, rdi_source_name, rdi_source_url
       FROM nutrients ORDER BY category, name`,
    )
    .all() as Row[];

  // Groups by macro/fat/vitamin/mineral/other — pulls the fat family
  // (saturated/mono/poly/trans/cholesterol + every individual fatty acid)
  // out of the generic "other" bucket into its own section, same grouping
  // used on the home/history nutrition breakdowns.
  const grouped = groupNutrients(rows);

  function renderRow(n: Row) {
    const rdi = effectiveRdi(n, profile);
    // Indent children of the macro tree (fiber/sugars under carbohydrate,
    // added_sugars under sugars) so the composition hierarchy is visible.
    const parent = macroParent(n.slug);
    const indent = parent ? 1 : 0;
    return (
      <tr key={n.slug} style={{ borderBottom: "1px solid var(--border)" }}>
        <td style={{ padding: 6, paddingLeft: 6 + indent * 16 }}>{n.name}</td>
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
  }

  function renderTable(items: Row[]) {
    return (
      <div style={{ overflowX: "auto", WebkitOverflowScrolling: "touch" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 460 }}>
          <thead>
            <tr style={{ textAlign: "left", borderBottom: "1px solid var(--border)" }}>
              <th style={{ padding: 6 }}>Nutrient</th>
              <th style={{ padding: 6 }}>Unit</th>
              <th style={{ padding: 6 }}>RDI</th>
              <th style={{ padding: 6 }}>Source</th>
            </tr>
          </thead>
          <tbody>{items.map(renderRow)}</tbody>
        </table>
      </div>
    );
  }

  return (
    <main className="site-main">
      <BackLink href="/" label="Home" />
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
        [...grouped.entries()].map(([group, items]) => {
          if (group !== "fat") {
            return (
              <section className="card" style={{ marginTop: "1rem" }} key={group}>
                <h2 className="nutrient-group-header">{GROUP_LABEL[group]}</h2>
                {renderTable(items)}
              </section>
            );
          }

          // Fat family: show the 6 headline lines (total fat is in
          // Macronutrients above; saturated/mono/poly/trans/cholesterol
          // here) inline, and tuck the individual fatty acids — most of
          // which have no established RDI of their own — behind a toggle.
          const headline = items.filter((n) => isFatTotalLine(n.name));
          const details = items.filter((n) => !isFatTotalLine(n.name));
          return (
            <section className="card" style={{ marginTop: "1rem" }} key={group}>
              <h2 className="nutrient-group-header">{GROUP_LABEL[group]}</h2>
              {renderTable(headline)}
              {details.length > 0 && (
                <details style={{ marginTop: 10 }}>
                  <summary className="muted" style={{ cursor: "pointer" }}>
                    {details.length} individual fatty acids (no separate RDI
                    for most — only linoleic and alpha-linolenic acid have an
                    established target)
                  </summary>
                  <div style={{ marginTop: 8 }}>{renderTable(details)}</div>
                </details>
              )}
            </section>
          );
        })
      )}
    </main>
  );
}
