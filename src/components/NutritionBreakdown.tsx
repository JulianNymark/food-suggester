import type { CSSProperties } from "react";
import { InfoButton } from "@/components/InfoButton";
import {
  GROUP_LABEL,
  groupNutrients,
  isFatTotalLine,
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
  // target (default): over 100% is fine/good, e.g. vitamins/protein/fiber —
  // deficiency is the concern, not surplus, so the bar stays green past
  // 100%. ceiling: over 100% IS the concern (sodium, saturated fat, added
  // sugars, trans fat, cholesterol) — the bar shifts green→red past 100%.
  rdi_kind?: "target" | "ceiling";
  // ceiling only: %RDI for a fully-red bar. null/undefined = generic 150.
  rdi_ceiling_hard_pct?: number | null;
  pct: number | null;
};

// Nutrients with NO official RDI/DV/AI/UL anywhere — not "not looked up
// yet", genuinely nothing to look up. Distinct from an ordinary unresolved
// nutrient, which the agent's lookup_nutrient_rdi tool can still fill in.
// Kept here (rather than a DB column) since it's a fixed, small, rarely-
// changing set — see nutrients.ts/nutrientSeed.ts comments for the sourcing
// behind each.
const NO_OFFICIAL_RDI_REASON: Record<string, string> = {
  // Specific, science-backed reasons for the two where "no target" needs
  // explaining, not just asserting.
  sugars:
    "No target on purpose — depends on source: whole fruit/dairy sugar is fine, added sugar isn't. Track Added Sugars below instead.",
  trans_fat: "No safe level established (FDA, 2015) — there's no number to set, just minimize it.",
  // Generic reason for the rest — no established DRI anywhere, not a gap
  // waiting to be filled.
  mufa_total: "generic",
  pufa_total: "generic",
  ash: "generic",
  carotene_alpha: "generic",
  carotene_beta: "generic",
  cryptoxanthin_beta: "generic",
  lutein_zeaxanthin: "generic",
  lycopene: "generic",
  retinol: "generic",
  folate_food: "generic",
  folate_dfe: "generic",
  folic_acid: "generic",
};
const GENERIC_NO_RDI_REASON = "No official Daily Value for this nutrient";

// Perceptually-even green→red shift for "ceiling" nutrients, done natively
// in OKLCH via CSS color-mix() (no JS color math needed) — full green up to
// 100%, fully red by 150% over. "target" nutrients always stay green: going
// over just means "more than enough", not "too much".
function progressColor(
  pct: number,
  kind: "target" | "ceiling" | undefined,
  hardPct: number | null | undefined,
): string | undefined {
  if (kind !== "ceiling" || pct <= 100) return undefined; // undefined = CSS default (var(--primary))
  const hard = hardPct ?? 150; // per-nutrient override, else generic default
  const t = Math.min((pct - 100) / (hard - 100), 1); // 100% → 0, hard%+ → 1
  return `color-mix(in oklch, var(--danger) ${Math.round(t * 100)}%, var(--primary))`;
}

function noRdiReason(slug: string): string {
  const reason = NO_OFFICIAL_RDI_REASON[slug];
  if (!reason) return "RDI unknown — agent will look it up";
  return reason === "generic" ? GENERIC_NO_RDI_REASON : reason;
}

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
  const scaledPerKg = n.rdi_per_kg_value != null && n.rdi_per_kg_value > 0;
  const scaledPctKcal =
    !scaledPerKg && n.rdi_pct_kcal_min != null && n.rdi_pct_kcal_max != null;
  const fill = n.pct != null ? progressColor(n.pct, n.rdi_kind, n.rdi_ceiling_hard_pct) : undefined;

  // One-time-read scaling note — used to be its own line under every bar;
  // now lives in the info popover so the row stays a single compact line.
  let detail: string | null = null;
  if (scaledPerKg && weightKg != null) {
    detail = `RDI scaled to your weight: ${n.rdi_per_kg_value} ${n.unit}/kg × ${weightKg}kg ≈ ${Math.round(n.rdi_value! * 10) / 10} ${n.unit}`;
  } else if (scaledPctKcal && tdeeKcal != null) {
    detail = `${n.rdi_pct_kcal_min}-${n.rdi_pct_kcal_max}% of your ~${tdeeKcal} kcal/day (AMDR) ≈ ${Math.round(n.rdi_value! * 10) / 10} ${n.unit}`;
  } else if (!hasRdi) {
    // Unbounded metric — the full "why no target" reasoning goes in the
    // popover; the row itself just shows a short label (native `title`
    // covers the hover case in compact mode, where there's no info icon).
    detail = noRdiReason(n.slug);
  }

  return (
    <div className={`nutri-row${compact ? " nutri-row--compact" : ""}`}>
      <span className="nutri-name">
        {n.name}
        {!compact && <InfoButton label={n.name} description={description} detail={detail} />}
      </span>
      <span className="nutri-bar-cell">
        {hasRdi ? (
          <progress
            value={Math.min(n.pct!, 100)}
            max={100}
            style={{
              ...(compact ? { height: "6px" } : undefined),
              ...(fill ? ({ "--progress-fill": fill } as CSSProperties) : undefined),
            }}
          />
        ) : (
          <span className="nutri-unbounded" title={noRdiReason(n.slug)}>
            no set limit
          </span>
        )}
      </span>
      <span className="nutri-amount">
        <strong>{n.amount}</strong> {n.unit}
        {hasRdi && <> · {n.pct}%</>}
      </span>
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
            {restGroups.map(([group, items]) => {
              // Fat family: headline lines (saturated/mono/poly/trans/
              // cholesterol) inline, individual fatty acids — most of which
              // have no RDI of their own — tucked behind their own toggle.
              // Same split used on the /nutrients reference page.
              const headline = group === "fat" ? items.filter((n) => isFatTotalLine(n.name)) : items;
              const details = group === "fat" ? items.filter((n) => !isFatTotalLine(n.name)) : [];
              return (
                <div key={group} style={{ marginBottom: 14 }}>
                  <div className="nutrient-group-header">{GROUP_LABEL[group]}</div>
                  {headline.map((n) => (
                    <NutrientRow
                      key={n.slug}
                      n={n}
                      description={nutrientMeta?.get(n.slug)?.description}
                      weightKg={weightKg}
                      tdeeKcal={tdeeKcal}
                      compact={compact}
                    />
                  ))}
                  {details.length > 0 && (
                    <details style={{ marginTop: 4 }}>
                      <summary className="muted" style={{ cursor: "pointer", fontSize: "0.8rem" }}>
                        {details.length} individual fatty acid{details.length === 1 ? "" : "s"}
                      </summary>
                      <div style={{ marginTop: 6 }}>
                        {details.map((n) => (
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
                    </details>
                  )}
                </div>
              );
            })}
          </div>
        </details>
      )}
    </>
  );
}
