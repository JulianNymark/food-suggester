import { notFound } from "next/navigation";
import { getDb } from "@/lib/db";
import Link from "next/link";
import { InfoButton } from "@/components/InfoButton";

export default async function IngredientDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const ingredientId = Number(id);
  if (!Number.isInteger(ingredientId) || ingredientId < 1) notFound();

  const db = getDb();
  const ingredient = db
    .prepare(`SELECT id, name, source, usda_fdc_id, last_verified_at FROM ingredients WHERE id = ?`)
    .get(ingredientId) as
    | { id: number; name: string; source: string; usda_fdc_id: number; last_verified_at: string }
    | undefined;
  if (!ingredient) notFound();

  const nutrients = db
    .prepare(
      `SELECT in_n.nutrient_slug AS slug, in_n.amount_per_100g, in_n.unit,
              n.name, n.category, n.rdi_value, n.rdi_source_url, n.rdi_source_name,
              n.description
       FROM ingredient_nutrients in_n
       LEFT JOIN nutrients n ON n.slug = in_n.nutrient_slug
       WHERE in_n.ingredient_id = ?
       ORDER BY n.category, n.name`,
    )
    .all(ingredientId) as {
      slug: string;
      amount_per_100g: number;
      unit: string;
      name: string | null;
      category: string | null;
      rdi_value: number | null;
      rdi_source_url: string | null;
      rdi_source_name: string | null;
      description: string | null;
    }[];

  return (
    <main className="site-main">
      <section className="card">
        <Link href="/ingredients">&larr; Ingredients</Link>
        <h1 style={{ marginTop: 8 }}>{ingredient.name}</h1>
        <p className="muted">
          Source:{" "}
          {ingredient.usda_fdc_id ? (
            <a
              href={`https://fdc.nal.usda.gov/food-details/${ingredient.usda_fdc_id}/nutrients`}
              target="_blank"
              rel="noreferrer"
            >
              USDA #{ingredient.usda_fdc_id}
            </a>
          ) : (
            ingredient.source
          )}
          {" · verified "}
          {ingredient.last_verified_at ?? "never"}
        </p>
      </section>

      <section className="card" style={{ marginTop: "1rem" }}>
        <h2>Nutrition per 100g</h2>
        {nutrients.length === 0 ? (
          <p className="muted">No nutrient data stored yet.</p>
        ) : (
          nutrients.map((n) => {
            const name = n.name ?? n.slug;
            const hasRdi = n.rdi_value != null && n.rdi_value > 0;
            const pct = hasRdi ? Math.round((n.amount_per_100g / n.rdi_value!) * 100) : null;
            const over = pct != null && pct > 100;
            return (
              <div className="nutri-row" key={n.slug}>
                <div className="nutri-label">
                  <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    {name}
                    <InfoButton label={name} description={n.description} />
                  </span>
                  <span>
                    {n.amount_per_100g} {n.unit}
                    {pct != null && (
                      <span className="pct"> · {pct}% RDI</span>
                    )}
                  </span>
                </div>
                {hasRdi ? (
                  <progress
                    className={over ? "over" : ""}
                    value={Math.min(pct!, 100)}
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
    </main>
  );
}
