import { redirect } from "next/navigation";
import Link from "next/link";
import { getUser } from "@/lib/auth";
import { BackLink } from "@/components/BackLink";
import {
  scanDataQuality,
  listNutrientOverlaps,
  type DuplicateFinding,
} from "@/lib/nutrients";

export default async function AdminScanPage() {
  const me = await getUser();
  if (!me) redirect("/login");
  if (!me.is_admin) {
    return (
      <main className="site-main">
        <section className="card">
          <h1>Data scan</h1>
          <p className="muted">Admins only.</p>
        </section>
      </main>
    );
  }

  const findings = scanDataQuality();
  const overlaps = listNutrientOverlaps();
  const conflicts = findings.filter((f) => f.kind === "overlap_conflict");
  const mismatches = findings.filter((f) => f.kind === "unit_mismatch");
  const dangling = findings.filter((f) => f.kind === "dangling_overlap_source");
  const unused = findings.filter((f) => f.kind === "unused_ingredient");
  const dupIngredients = findings.filter((f) => f.kind === "duplicate_ingredient");
  const similarIngredients = findings.filter((f) => f.kind === "similar_ingredient");

  function FindingCard({ f }: { f: DuplicateFinding }) {
    return (
      <div
        style={{
          border: "1px solid var(--border)",
          borderRadius: 8,
          padding: "10px 12px",
        }}
      >
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "baseline" }}>
          {f.kind === "unit_mismatch" ? (
            <strong>{f.rows[0]?.nutrient_name ?? f.rows[0]?.nutrient_slug}</strong>
          ) : f.ingredient_id != null ? (
            <Link href={`/ingredients/${f.ingredient_id}`} style={{ fontWeight: 600 }}>
              {f.ingredient_name}
            </Link>
          ) : (
            <strong>{f.rows[0]?.nutrient_name ?? f.rows[0]?.nutrient_slug}</strong>
          )}
          {f.kind === "unit_mismatch" && (
            <span className="muted" style={{ fontSize: "0.82rem" }}>
              {f.rows[0]?.unit} → {f.rows[0]?.canonical_unit}
            </span>
          )}
          {f.ingredient_id != null && f.kind !== "unit_mismatch" && (
            <span className="muted" style={{ fontSize: "0.82rem" }}>#{f.ingredient_id}</span>
          )}
          <span
            style={{
              fontSize: "0.75rem",
              padding: "2px 6px",
              borderRadius: 4,
              background:
                f.kind === "overlap_conflict"
                  ? "var(--warn-bg, #fef3c7)"
                  : f.kind === "dangling_overlap_source"
                    ? "var(--info-bg, #e0e7ff)"
                    : f.kind === "unused_ingredient"
                      ? "var(--info-bg, #e0e7ff)"
                      : f.kind === "duplicate_ingredient"
                        ? "var(--warn-bg, #fef3c7)"
                        : f.kind === "similar_ingredient"
                          ? "var(--info-bg, #e0e7ff)"
                          : "var(--info-bg, #e0e7ff)",
            }}
          >
            {f.kind === "overlap_conflict"
              ? "duplicate"
              : f.kind === "dangling_overlap_source"
                ? "dangling"
                : f.kind === "unused_ingredient"
                  ? "unused"
                  : f.kind === "duplicate_ingredient"
                    ? "near-duplicate"
                    : f.kind === "similar_ingredient"
                      ? `fuzzy ${f.similarity != null ? Math.round(f.similarity * 100) + "%" : ""}`
                      : "unit mismatch"}
          </span>
        </div>
        {f.rows.length > 0 && (
        <div style={{ overflowX: "auto", WebkitOverflowScrolling: "touch", marginTop: 8 }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.85rem", minWidth: 520 }}>
            <thead>
              <tr style={{ textAlign: "left", borderBottom: "1px solid var(--border)" }}>
                <th style={{ padding: "4px 8px" }}>Slug</th>
                <th style={{ padding: "4px 8px" }}>Name</th>
                <th style={{ padding: "4px 8px" }}>Amount</th>
                <th style={{ padding: "4px 8px" }}>Unit</th>
                <th style={{ padding: "4px 8px" }}>Canonical</th>
                <th style={{ padding: "4px 8px" }}>Source</th>
              </tr>
            </thead>
            <tbody>
              {f.rows.map((r) => (
                <tr key={r.nutrient_slug} style={{ borderBottom: "1px solid var(--border)" }}>
                  <td style={{ padding: "4px 8px" }}><code>{r.nutrient_slug}</code></td>
                  <td style={{ padding: "4px 8px" }}>{r.nutrient_name ?? "—"}</td>
                  <td style={{ padding: "4px 8px" }}>{r.amount_per_100g}</td>
                  <td style={{ padding: "4px 8px" }}>{r.unit}</td>
                  <td style={{ padding: "4px 8px" }}>
                    {r.canonical_unit && r.canonical_unit !== r.unit ? (
                      <span style={{ color: "crimson" }}>{r.canonical_unit}</span>
                    ) : (
                      r.canonical_unit ?? "—"
                    )}
                  </td>
                  <td style={{ padding: "4px 8px" }} className="muted">{r.source ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        )}
        {f.affected && f.affected.length > 1 && (
          <div style={{ marginTop: 8 }}>
            <p className="muted" style={{ fontSize: "0.8rem", marginBottom: 4 }}>
              Affected ({f.affected.length}):
            </p>
            <ul style={{ margin: 0, paddingLeft: 20, fontSize: "0.82rem" }}>
              {f.affected.map((a) => (
                <li key={a.ingredient_id}>
                  <Link href={`/ingredients/${a.ingredient_id}`}>{a.ingredient_name}</Link>
                  {" "}
                  <span className="muted">#{a.ingredient_id} · {a.amount_per_100g} {a.unit}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {f.duplicates && f.duplicates.length > 1 && (
          <div style={{ marginTop: 8 }}>
            <p className="muted" style={{ fontSize: "0.8rem", marginBottom: 4 }}>
              Near-duplicate group ({f.duplicates.length}):
            </p>
            <ul style={{ margin: 0, paddingLeft: 20, fontSize: "0.82rem" }}>
              {f.duplicates.map((d) => (
                <li key={d.ingredient_id}>
                  <Link href={`/ingredients/${d.ingredient_id}`}>{d.ingredient_name}</Link>
                  {" "}
                  <span className="muted">#{d.ingredient_id}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <p className="muted" style={{ fontSize: "0.82rem", marginTop: 8 }}>{f.hint}</p>
      </div>
    );
  }

  return (
    <main className="site-main">
      <BackLink href="/admin" label="Admin" />
      <section className="card">
        <h1>Data scan</h1>
        <p className="muted">
          What <code>scan_data_quality</code> sees right now — the same
          view the agent gets when it runs the tool. The agent judges each
          finding (world knowledge + web search) and fixes live; this page is a
          read-only mirror so you can see what&apos;s flagged.
        </p>
      </section>

      <section className="card" style={{ marginTop: "1rem" }}>
        <h2>Registered overlaps ({overlaps.length})</h2>
        <p className="muted" style={{ fontSize: "0.85rem" }}>
          Slug pairs the agent has registered as measuring the same physical
          quantity. The scanner flags any ingredient carrying more than one slug
          from a group.
        </p>
        {overlaps.length === 0 ? (
          <p className="muted">None registered yet. The agent registers overlaps it spots via <code>register_nutrient_overlap</code>.</p>
        ) : (
          <div style={{ overflowX: "auto", WebkitOverflowScrolling: "touch" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.85rem", minWidth: 360 }}>
              <thead>
                <tr style={{ textAlign: "left", borderBottom: "1px solid var(--border)" }}>
                  <th style={{ padding: "4px 8px" }}>Duplicate</th>
                  <th style={{ padding: "4px 8px" }}>Canonical</th>
                  <th style={{ padding: "4px 8px" }}>Note</th>
                </tr>
              </thead>
              <tbody>
                {overlaps.map((o) => (
                  <tr key={`${o.source_slug}-${o.target_slug}`} style={{ borderBottom: "1px solid var(--border)" }}>
                    <td style={{ padding: "4px 8px" }}><code>{o.source_slug}</code></td>
                    <td style={{ padding: "4px 8px" }}><code>{o.target_slug}</code></td>
                    <td style={{ padding: "4px 8px" }} className="muted">{o.note ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card" style={{ marginTop: "1rem" }}>
        <h2>Findings ({findings.length})</h2>
        <p className="muted" style={{ fontSize: "0.85rem" }}>
          {conflicts.length} overlap conflict{conflicts.length === 1 ? "" : "s"} ·{" "}
          {mismatches.length} unit mismatch{mismatches.length === 1 ? "" : "es"} ·{" "}
          {dangling.length} dangling definition{dangling.length === 1 ? "" : "s"} ·{" "}
          {unused.length} unused ingredient{unused.length === 1 ? "" : "s"} ·{" "}
          {dupIngredients.length} near-duplicate group{dupIngredients.length === 1 ? "" : "s"} ·{" "}
          {similarIngredients.length} fuzzy similar{similarIngredients.length === 1 ? "" : "s"}
        </p>
        {findings.length === 0 ? (
          <p className="muted" style={{ marginTop: 8 }}>Nothing flagged — all nutrient rows match their canonical unit, no registered overlaps collide, no unused, near-duplicate, or fuzzy-similar ingredients.</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }}>
            {findings.map((f, i) => <FindingCard key={`${f.ingredient_id ?? "none"}-${f.kind}-${i}`} f={f} />)}
          </div>
        )}
      </section>
    </main>
  );
}
