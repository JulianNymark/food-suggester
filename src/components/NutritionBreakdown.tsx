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
  rdi_pct_kcal_min?: number | null;
  rdi_pct_kcal_max?: number | null;
  pct: number | null;
};

function NutrientRow({
  n,
  description,
  weightKg,
  tdeeKcal,
  compact,
}: {
  n: BreakdownNutrient;
  description?: string | null;
  weightKg?: number;
  tdeeKcal?: number;
  compact?: boolean;
}) {
  const hasRdi = n.rdi_value != null && n.rdi_value > 0;
  const over = n.pct != null && n.pct > 100;
  const scaledPerKg = n.rdi_per_kg_value != null && n.rdi_per_kg_value > 0;
  const scaledPctKcal =
    !scaledPerKg && n.rdi_pct_kcal_min != null && n.rdi_pct_kcal_max != null;
  return (
    <div className="nutri-row" style={compact ? { marginBottom: "0.35rem" } : undefined}>
      <div className="nutri-label" style={compact ? { fontSize: "0.85rem", marginBottom: "0.1rem" } : undefined}>
        <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {n.name}
          {!compact && <InfoButton label={n.name} description={description} />}
        </span>
        <span>
          {n.amount} {n.unit}
          {hasRdi && <span className="pct"> · {n.pct}% RDI</span>}
        </span>
      </div>
      {hasRdi ? (
        <>
          <progress
            className={over ? "over" : ""}
            value={Math.min(n.pct!, 100)}
            max={100}
            style={compact ? { height: "6px" } : undefined}
          />
          {scaledPerKg && weightKg != null && (
            <div className="muted" style={{ fontSize: "0.75rem", marginTop: 2 }}>
              RDI scaled to your weight: {n.rdi_per_kg_value} {n.unit}/kg × {weightKg}kg ≈{" "}
              {Math.round(n.rdi_value! * 10) / 10} {n.unit}
            </div>
          )}
          {scaledPctKcal && tdeeKcal != null && (
            <div className="muted" style={{ fontSize: "0.75rem", marginTop: 2 }}>
              {n.rdi_pct_kcal_min}-{n.rdi_pct_kcal_max}% of your ~{tdeeKcal} kcal/day (AMDR) ≈{" "}
              {Math.round(n.rdi_value! * 10) / 10} {n.unit}
            </div>
          )}
        </>
      ) : (
        <div className="muted" style={{ fontSize: compact ? "0.75rem" : "0.85rem" }}>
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
  tdeeKcal,
  compact,
  emptyMessage = "No nutrition data yet.",
}: {
  nutrients: BreakdownNutrient[];
  nutrientMeta?: Map<string, { description?: string | null }>;
  weightKg?: number;
  tdeeKcal?: number;
  compact?: boolean;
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
          tdeeKcal={tdeeKcal}
          compact={compact}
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
                    tdeeKcal={tdeeKcal}
                    compact={compact}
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
