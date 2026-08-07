import { notFound, redirect } from "next/navigation";
import { getDb } from "@/lib/db";
import Link from "next/link";
import { getUser } from "@/lib/auth";
import { getPreferences } from "@/lib/preferences";
import { NutritionBreakdown } from "@/components/NutritionBreakdown";

export default async function IngredientDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const me = await getUser();
  if (!me) redirect("/login");
  const prefs = getPreferences(me.id);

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

  const rows = db
    .prepare(
      `SELECT in_n.nutrient_slug AS slug, in_n.amount_per_100g, in_n.unit,
              n.name, n.category, n.rdi_value, n.rdi_per_kg_value,
              n.rdi_value_male, n.rdi_value_female, n.description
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
      rdi_per_kg_value: number | null;
      rdi_value_male: number | null;
      rdi_value_female: number | null;
      description: string | null;
    }[];

  const nutrientMeta = new Map(rows.map((r) => [r.slug, { description: r.description }]));

  const nutrients = rows.map((r) => {
    const name = r.name ?? r.slug;
    let dailyRdi: number | null = null;
    if (r.rdi_per_kg_value != null && r.rdi_per_kg_value > 0) {
      dailyRdi = r.rdi_per_kg_value * prefs.weight_kg;
    } else if (prefs.gender === "male" && r.rdi_value_male != null && r.rdi_value_male > 0) {
      dailyRdi = r.rdi_value_male;
    } else if (prefs.gender === "female" && r.rdi_value_female != null && r.rdi_value_female > 0) {
      dailyRdi = r.rdi_value_female;
    } else if (r.rdi_value != null && r.rdi_value > 0) {
      dailyRdi = r.rdi_value;
    }
    const hasRdi = dailyRdi != null && dailyRdi > 0;
    return {
      slug: r.slug,
      name,
      unit: r.unit,
      category: r.category,
      amount: r.amount_per_100g,
      rdi_value: dailyRdi,
      rdi_per_kg_value: r.rdi_per_kg_value,
      pct: hasRdi ? Math.round((r.amount_per_100g / dailyRdi!) * 1000) / 10 : null,
    };
  });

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
        <p className="muted" style={{ fontSize: "0.8rem", marginBottom: 8 }}>
          % RDI shown here compares 100g of this ingredient against your full
          daily need — useful for spotting nutrient-dense foods, not a serving size.
        </p>
        <NutritionBreakdown
          nutrients={nutrients}
          nutrientMeta={nutrientMeta}
          weightKg={prefs.weight_kg}
          emptyMessage="No nutrient data stored yet."
        />
      </section>
    </main>
  );
}

