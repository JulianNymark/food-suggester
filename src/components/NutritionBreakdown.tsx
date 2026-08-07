import { InfoButton } from "@/components/InfoButton";
import {
  GROUP_LABEL,
  groupNutrients,
  type NutrientGroup,
} from "@/lib/nutrientGrouping";

export type BreakdownNutrient = {
  slug: string;
  name: string;
  unit: string;
  category: string | null;
  amount: number;
  rdi_value: number | null;
  rdi_per_kg_value?: number | null;
  pct: number | null;
};

function NutrientRow({
  n,
  description,
  weightKg,
}: {
  n: BreakdownNutrient;
  description?: string | null;
  weightKg?: number;
}) {
  const hasRdi = n.rdi_value != null && n.rdi_value > 0;
  const over = n.pct != null && n.pct > 100;
  const scaled = n.rdi_per_kg_value != null && n.rdi_per_kg_value > 0;
  return (
    <div className="nutri-row">
      <div className="nutri-label">
        <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {n.name}
          <InfoButton label={n.name} description={description} />
        </span>
        <span>
          {n.amount} {n.unit}
          {hasRdi && <span className="pct"> · {n.pct}% RDI</span>}
        </span>
      </div>
      {hasRdi ? (
        <>
          <progress className={over ? "over" : ""} value={Math.min(n.pct!, 100)} max={100} />
          {scaled && weightKg != null && (
            <div className="muted" style={{ fontSize: "0.75rem", marginTop: 2 }}>
              RDI scaled to your weight: {n.rdi_per_kg_value} {n.unit}/kg × {weightKg}kg ≈{" "}
              {Math.round(n.rdi_value! * 10) / 10} {n.unit}
            </div>
          )}
        </>
      ) : (
        <div className="muted" style={{ fontSize: "0.85rem" }}>
          RDI unknown — agent will look it up
        </div>
      )}
    </div>
  );
}

export function NutritionBreakdown({
  nutrients,
  nutrientMeta,
  weightKg,
  emptyMessage = "No nutrition data yet.",
}: {
  nutrients: BreakdownNutrient[];
  nutrientMeta?: Map<string, { description?: string | null }>;
  weightKg?: number;
  emptyMessage?: string;
}) {
  if (nutrients.length === 0) {
    return <p className="muted">{emptyMessage}</p>;
  }

  const grouped = groupNutrients(nutrients);
  const macros = grouped.get("macro") ?? [];
  const restGroups = [...grouped.entries()].filter(([g]) => g !== "macro") as [
    NutrientGroup,
    BreakdownNutrient[],
  ][];
  const restCount = restGroups.reduce((sum, [, items]) => sum + items.length, 0);

  return (
    <>
      {macros.map((n) => (
        <NutrientRow
          key={n.slug}
          n={n}
          description={nutrientMeta?.get(n.slug)?.description}
          weightKg={weightKg}
        />
      ))}

      {restCount > 0 && (
        <details style={{ marginTop: macros.length ? 8 : 0 }}>
          <summary className="muted" style={{ cursor: "pointer", fontSize: "0.9rem" }}>
            {restCount} more nutrient{restCount === 1 ? "" : "s"}
          </summary>
          <div style={{ marginTop: 10 }}>
            {restGroups.map(([group, items]) => (
              <div key={group} style={{ marginBottom: 14 }}>
                <div
                  className="muted"
                  style={{ fontSize: "0.75rem", textTransform: "uppercase", letterSpacing: "0.04em", marginBottom: 6 }}
                >
                  {GROUP_LABEL[group]}
                </div>
                {items.map((n) => (
                  <NutrientRow
                    key={n.slug}
                    n={n}
                    description={nutrientMeta?.get(n.slug)?.description}
                    weightKg={weightKg}
                  />
                ))}
              </div>
            ))}
          </div>
        </details>
      )}
    </>
  );
}
