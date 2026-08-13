import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { usdaFoodUrl, fineliFoodUrl } from "@/lib/ingredients";
import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { BackLink } from "@/components/BackLink";

type Row = {
  id: number;
  name: string;
  source: string | null;
  source_url: string | null;
  usda_fdc_id: number | null;
  fineli_food_id: number | null;
  created_at: string;
};

// Fixed-width icon slot so icons line up across rows whether or not present.
const ICON_W = 20;
const ROW_STYLE: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: `${ICON_W}px ${ICON_W}px ${ICON_W}px 1fr auto`,
  alignItems: "center",
  columnGap: 4,
};

function IconSlot({ href, label }: { href?: string; label?: string }) {
  if (!href) return <span style={{ width: ICON_W }} />;
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      title={label}
      style={{ display: "inline-flex", width: ICON_W }}
    >
      <ExternalLink size={13} style={{ color: "#2f6dc2" }} />
    </a>
  );
}

export default async function IngredientsPage() {
  const me = await getUser();
  if (!me) redirect("/login");
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, name, source, source_url, usda_fdc_id, fineli_food_id, created_at
       FROM ingredients
       ORDER BY created_at DESC, id DESC
       LIMIT 200`,
    )
    .all() as Row[];

  const withSourceLink = rows.filter(
    (r) => r.usda_fdc_id || r.fineli_food_id || r.source_url,
  ).length;

  return (
    <main className="site-main">
      <BackLink href="/" label="Home" />
      <section className="card">
        <h1>Ingredients</h1>
        <p className="muted">
          Nutrition data the agent has fetched and stored. Lookups happen
          automatically as you log meals. Newest first —{" "}
          <ExternalLink
            size={12}
            style={{ verticalAlign: "-2px", color: "#2f6dc2" }}
          />{" "}
          links to the source page (USDA, Fineli, or the retail/store page).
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
          <h2>
            {rows.length} stored · {withSourceLink} with source link
          </h2>
          <ul className="columns-1 gap-8 md:columns-2 md:gap-8">
            {rows.map((r) => (
              <li key={r.id} className="mb-1 break-inside-avoid" style={ROW_STYLE}>
                <IconSlot
                  href={r.usda_fdc_id ? usdaFoodUrl(r.usda_fdc_id) : undefined}
                  label={`USDA #${r.usda_fdc_id}`}
                />
                <IconSlot
                  href={r.fineli_food_id ? fineliFoodUrl(r.fineli_food_id) : undefined}
                  label={`Fineli #${r.fineli_food_id}`}
                />
                <IconSlot href={r.source_url ?? undefined} label="web / retail source" />
                <Link href={`/ingredients/${r.id}`} style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {r.name}
                </Link>
                <span
                  className="muted"
                  style={{ fontSize: "0.72rem", whiteSpace: "nowrap" }}
                >
                  {r.created_at.slice(0, 10)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
