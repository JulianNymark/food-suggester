import { notFound, redirect } from "next/navigation";
import { getDb } from "@/lib/db";
import Link from "next/link";
import { getUser } from "@/lib/auth";
import { getPreferences, estimateTdee } from "@/lib/preferences";
import { NutritionBreakdown } from "@/components/NutritionBreakdown";
import { BackLink } from "@/components/BackLink";
import { effectiveRdi } from "@/lib/meals";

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
    .prepare(
      `SELECT id, name, source, usda_fdc_id, last_verified_at,
              verification_status, agent_verified_at, verification_notes
       FROM ingredients WHERE id = ?`,
    )
    .get(ingredientId) as
    | {
        id: number;
        name: string;
        source: string;
        usda_fdc_id: number;
        last_verified_at: string;
        verification_status: string;
        agent_verified_at: string | null;
        verification_notes: string | null;
      }
    | undefined;
  if (!ingredient) notFound();

  const verifiedBadge =
    ingredient.verification_status === "corrected"
      ? { label: "corrected by agent", color: "#1b873f" }
      : ingredient.verification_status === "verified"
        ? { label: "verified by agent", color: "#2f6dc2" }
        : null;

  const rows = db
    .prepare(
      `SELECT in_n.nutrient_slug AS slug, in_n.amount_per_100g, in_n.unit,
              n.name, n.category, n.rdi_value, n.rdi_per_kg_value,
              n.rdi_value_male, n.rdi_value_female, n.rdi_pct_kcal_min, n.rdi_pct_kcal_max,
              n.rdi_kind, n.rdi_ceiling_hard_pct, n.rdi_ceiling_soft_pct, n.storage_days, n.gap_suppressed, n.description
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
      rdi_pct_kcal_min: number | null;
      rdi_pct_kcal_max: number | null;
      rdi_kind: "target" | "ceiling";
      rdi_ceiling_hard_pct: number | null;
      rdi_ceiling_soft_pct: number | null;
      storage_days: number | null;
      gap_suppressed: number | null;
      description: string | null;
    }[];

  const nutrientMeta = new Map(rows.map((r) => [r.slug, { description: r.description }]));
  const tdeeKcal = estimateTdee(prefs);
  const profile = { weightKg: prefs.weight_kg, gender: prefs.gender, tdeeKcal };

  const nutrients = rows.map((r) => {
    const dailyRdi = effectiveRdi(r, profile);
    const hasRdi = dailyRdi != null && dailyRdi > 0;
    return {
      slug: r.slug,
      name: r.name ?? r.slug,
      unit: r.unit,
      category: r.category,
      amount: r.amount_per_100g,
      rdi_value: dailyRdi,
      rdi_per_kg_value: r.rdi_per_kg_value,
      rdi_pct_kcal_min: r.rdi_pct_kcal_min,
      rdi_pct_kcal_max: r.rdi_pct_kcal_max,
      rdi_kind: r.rdi_kind ?? "target",
      rdi_ceiling_hard_pct: r.rdi_ceiling_hard_pct ?? null,
      rdi_ceiling_soft_pct: r.rdi_ceiling_soft_pct ?? null,
      pct: hasRdi ? Math.round((r.amount_per_100g / dailyRdi!) * 1000) / 10 : null,
    };
  });

  return (
    <main className="site-main">
      <BackLink href="/ingredients" label="Ingredients" />
      <section className="card">
        <h1>{ingredient.name}</h1>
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
          {" · fetched "}
          {ingredient.last_verified_at ?? "never"}
          {verifiedBadge && (
            <>
              {" · "}
              <span style={{ color: verifiedBadge.color, fontWeight: 600 }}>
                {verifiedBadge.label}
              </span>
              {ingredient.agent_verified_at ? ` ${ingredient.agent_verified_at.slice(0, 10)}` : ""}
            </>
          )}
        </p>
        {ingredient.verification_notes && (
          <p className="muted" style={{ fontSize: "0.85rem", marginTop: 4 }}>
            Notes: {ingredient.verification_notes}
          </p>
        )}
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
          tdeeKcal={tdeeKcal}
          emptyMessage="No nutrient data stored yet."
        />
      </section>
    </main>
  );
}

