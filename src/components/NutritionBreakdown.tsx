import type { CSSProperties, ReactNode } from "react";
import { Star } from "lucide-react";
import { InfoButton } from "@/components/InfoButton";
import {
  GROUP_LABEL,
  groupNutrients,
  isFatTotalLine,
  macroChildren,
  macroRoots,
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
  // ceiling only: %RDI at which the green→red gradient STARTS. null/undefined
  // = generic 100 (bar stays green up to 100% then reddens). Lower = redden
  // sooner, for nutrients with no safe/needed intake (added sugars: 10).
  rdi_ceiling_soft_pct?: number | null;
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
    "No target on purpose — depends on source: whole fruit/dairy sugar (intrinsic sugars, per WHO) is fine, added sugar isn't. Track Added Sugars (in the Macronutrients list above) instead.",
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

// Display formatting: cap at 1 decimal place, but drop the trailing ".0"
// for whole numbers (e.g. 256.905 → "256.9", 50.0 → "50", 0.843 → "0.8").
// Nutrients with small amounts (µg-level vitamins) keep the decimal where it
// matters; macros that happen to be whole numbers stay clean.
function fmtAmount(n: number): string {
  const r = Math.round(n * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

function fmtPct(n: number): string {
  const r = Math.round(n * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

// Perceptually-even green→red shift for "ceiling" nutrients, done natively
// in OKLCH via CSS color-mix() (no JS color math needed). Full green up to
// softPct (default 100), then a linear gradient to fully red by hardPct
// (default 150). softPct < 100 makes the bar warm earlier — used for
// nutrients with no safe/needed intake where even a little should read as
// "watch this" (added sugars: softPct=10). "target" nutrients always stay
// green: going over just means "more than enough", not "too much".
function progressColor(
  pct: number,
  kind: "target" | "ceiling" | undefined,
  hardPct: number | null | undefined,
  softPct: number | null | undefined,
): string | undefined {
  if (kind !== "ceiling") return undefined; // undefined = CSS default (var(--primary))
  const soft = softPct ?? 100;
  if (pct <= soft) return undefined; // green
  const hard = hardPct ?? 150;
  const t = Math.min((pct - soft) / (hard - soft), 1); // soft% → 0, hard%+ → 1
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
  indent = 0,
}: {
  n: BreakdownNutrient;
  description?: string | null;
  weightKg?: number;
  tdeeKcal?: number;
  compact?: boolean;
  indent?: number;
}) {
  const hasRdi = n.rdi_value != null && n.rdi_value > 0;
  const scaledPerKg = n.rdi_per_kg_value != null && n.rdi_per_kg_value > 0;
  const scaledPctKcal =
    !scaledPerKg && n.rdi_pct_kcal_min != null && n.rdi_pct_kcal_max != null;
  const fill = n.pct != null ? progressColor(n.pct, n.rdi_kind, n.rdi_ceiling_hard_pct, n.rdi_ceiling_soft_pct) : undefined;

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
    <div
      className={`nutri-row${compact ? " nutri-row--compact" : ""}`}
      style={indent ? { textAlign: "right" } : undefined}
    >
      <div className="nutri-row-top">
        <span className="nutri-name">
          <span
            className="nutri-name-text"
            style={n.slug === "added_sugars" ? { opacity: 0.6 } : undefined}
          >
            {n.name}
          </span>
          {!compact && <InfoButton label={n.name} description={description} detail={detail} className="flex-shrink-0" />}
        </span>
        <span className="nutri-amount">
          <strong>{fmtAmount(n.amount)}</strong> {n.unit}
          {hasRdi && <> · {fmtPct(n.pct!)}%</>}
        </span>
      </div>
      <div className="nutri-row-bottom">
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
        <span className="nutri-star">
          {hasRdi && n.rdi_kind === "target" && (
            <Star
              className={compact ? "h-4 w-4" : "h-[18px] w-[18px]"}
              fill={(n.pct ?? 0) >= 100 ? "oklch(0.82 0.17 85)" : "none"}
              strokeWidth={1.5}
              style={{ color: (n.pct ?? 0) >= 100 ? "oklch(0.82 0.17 85)" : "var(--border)" }}
              aria-label={(n.pct ?? 0) >= 100 ? "Target met" : "Target not yet met"}
            />
          )}
        </span>
      </div>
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

  // Recursively render the macronutrient tree: parents first (in canonical
  // order), each followed by its children indented one level deeper.
  // carbohydrate → fiber + sugars → added_sugars.
  const renderMacroTree = (items: BreakdownNutrient[], parentSlug: string | null, depth: number) => {
    const nodes = parentSlug == null ? macroRoots(items) : macroChildren(items, parentSlug);
    const out: ReactNode[] = [];
    for (const n of nodes) {
      out.push(
        <NutrientRow
          key={n.slug}
          n={n}
          description={nutrientMeta?.get(n.slug)?.description}
          weightKg={weightKg}
          tdeeKcal={tdeeKcal}
          compact={compact}
          indent={depth}
        />,
      );
      out.push(...renderMacroTree(items, n.slug, depth + 1));
    }
    return out;
  };

  return (
    <>
      <div>{renderMacroTree(macros, null, 0)}</div>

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
