"use client";

import { useState, useMemo } from "react";
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Legend,
  LineChart, Line, CartesianGrid,
  RadarChart, Radar, PolarGrid, PolarAngleAxis, PolarRadiusAxis,
  Area, AreaChart,
} from "recharts";
import { NutritionBreakdown, type BreakdownNutrient } from "@/components/NutritionBreakdown";

type DayNutrient = {
  slug: string;
  name: string;
  unit: string;
  category: string | null;
  amount: number;
  rdi: number | null;
  pct: number | null;
};

type DayData = {
  date: string;
  meals: number;
  nutrients: DayNutrient[];
};

type RangeData = {
  days: DayData[];
  label: string;
};

type TodayData = {
  date: string;
  mealCount: number;
  nutrients: BreakdownNutrient[];
};

const MACRO_SLUGS = ["energy", "protein", "fat", "carbohydrate"];
const TREND_SLUGS = ["protein", "fat", "carbohydrate", "fiber", "iron", "vitamin_c", "calcium", "potassium"];

function shortDate(iso: string): string {
  const d = new Date(iso + "T00:00:00");
  // Fixed locale, not the runtime default — the server's locale and the
  // browser's locale can differ (e.g. en-US "Aug 7" vs en-GB "7 Aug"),
  // which is a hydration mismatch since this renders during SSR too.
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function macroData(days: DayData[]) {
  return days.map((d) => {
    const bySlug = new Map(d.nutrients.map((n) => [n.slug, n]));
    return {
      date: shortDate(d.date),
      Protein: bySlug.get("protein")?.amount ?? 0,
      Fat: bySlug.get("fat")?.amount ?? 0,
      Carbs: bySlug.get("carbohydrate")?.amount ?? 0,
      Calories: Math.round(bySlug.get("energy")?.amount ?? 0),
    };
  });
}

function trendData(days: DayData[]) {
  return days.map((d) => {
    const bySlug = new Map(d.nutrients.map((n) => [n.slug, n]));
    const row: Record<string, number | string> = { date: shortDate(d.date) };
    for (const slug of TREND_SLUGS) {
      const n = bySlug.get(slug);
      row[slug] = n?.pct != null ? Math.round(n.pct) : 0;
    }
    return row;
  });
}

function radarData(days: DayData[]) {
  const sums = new Map<string, { name: string; totalPct: number; count: number }>();
  for (const d of days) {
    for (const n of d.nutrients) {
      if (n.pct == null) continue;
      const cur = sums.get(n.slug);
      if (cur) {
        cur.totalPct += n.pct;
        cur.count++;
      } else {
        sums.set(n.slug, { name: n.name, totalPct: n.pct, count: 1 });
      }
    }
  }
  return [...sums.values()]
    .map((s) => ({
      nutrient: s.name,
      avgPct: Math.round(s.totalPct / s.count),
    }))
    .sort((a, b) => a.avgPct - b.avgPct)
    .slice(0, 12);
}

function heatmapData(days: DayData[]) {
  return days.map((d) => ({
    date: d.date,
    short: shortDate(d.date),
    meals: d.meals,
    calories: Math.round(
      d.nutrients.find((n) => n.slug === "energy")?.amount ?? 0,
    ),
  }));
}

const TREND_COLORS: Record<string, string> = {
  protein: "oklch(0.55 0.18 145)",
  fat: "oklch(0.7 0.15 65)",
  carbohydrate: "oklch(0.6 0.15 250)",
  fiber: "oklch(0.65 0.12 300)",
  iron: "oklch(0.55 0.2 25)",
  vitamin_c: "oklch(0.7 0.18 90)",
  calcium: "oklch(0.6 0.1 200)",
  potassium: "oklch(0.55 0.1 160)",
};

export function HistoryCharts({
  today,
  range7,
  range30,
  nutrientDescriptions,
  weightKg,
  tdeeKcal,
}: {
  today: TodayData;
  range7: RangeData;
  range30: RangeData;
  nutrientDescriptions?: Record<string, { description?: string | null }>;
  weightKg?: number;
  tdeeKcal?: number;
}) {
  const [range, setRange] = useState<"1" | "7" | "30">("1");
  const nutrientMeta = useMemo(
    () => new Map(Object.entries(nutrientDescriptions ?? {})),
    [nutrientDescriptions],
  );

  const buttons: { key: "1" | "7" | "30"; label: string }[] = [
    { key: "1", label: "Today" },
    { key: "7", label: "7 days" },
    { key: "30", label: "30 days" },
  ];

  const rangeButtons = (
    <div style={{ display: "flex", gap: 6, marginBottom: 16 }}>
      {buttons.map((b) => (
        <button
          key={b.key}
          type="button"
          onClick={() => setRange(b.key)}
          style={range === b.key ? { background: "var(--primary)", color: "var(--primary-foreground)", borderColor: "var(--primary)" } : {}}
        >
          {b.label}
        </button>
      ))}
    </div>
  );

  if (range === "1") {
    return (
      <div>
        {rangeButtons}
        <p className="muted" style={{ fontSize: "0.85rem", marginBottom: 10 }}>
          {today.mealCount} meal{today.mealCount === 1 ? "" : "s"} logged on {shortDate(today.date)}.
        </p>
        <NutritionBreakdown
          nutrients={today.nutrients}
          nutrientMeta={nutrientMeta}
          weightKg={weightKg}
          tdeeKcal={tdeeKcal}
          emptyMessage="Nothing logged today yet."
        />
      </div>
    );
  }

  const data = range === "7" ? range7 : range30;

  const macros = macroData(data.days);
  const trends = trendData(data.days);
  const radar = radarData(data.days);
  const heat = heatmapData(data.days);

  if (data.days.length === 0) {
    return (
      <div>
        {rangeButtons}
        <p className="muted" style={{ fontSize: "0.9rem" }}>
          No meals in the past {range} days yet.
        </p>
      </div>
    );
  }

  return (
    <div>
      {rangeButtons}

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20 }}>
        {/* Stacked bar — macros per day */}
        <div>
          <h3 style={{ fontSize: "0.85rem", marginBottom: 8, color: "var(--muted)" }}>Macros per day (g)</h3>
          <ResponsiveContainer width="100%" height={180}>
            <BarChart data={macros} margin={{ top: 4, right: 8, left: -16, bottom: 0 }}>
              <XAxis dataKey="date" fontSize={11} tickLine={false} axisLine={false} />
              <YAxis fontSize={11} tickLine={false} axisLine={false} />
              <Tooltip cursor={{ fill: "oklch(0.95 0 0)" }} contentStyle={{ fontSize: "0.8rem", borderRadius: 8, border: "1px solid var(--border)" }} />
              <Legend wrapperStyle={{ fontSize: "0.75rem" }} />
              <Bar dataKey="Protein" stackId="a" fill="oklch(0.55 0.18 145)" radius={[0, 0, 0, 0]} />
              <Bar dataKey="Fat" stackId="a" fill="oklch(0.7 0.15 65)" />
              <Bar dataKey="Carbs" stackId="a" fill="oklch(0.6 0.15 250)" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>

        {/* Line/area — % RDI trends */}
        <div>
          <h3 style={{ fontSize: "0.85rem", marginBottom: 8, color: "var(--muted)" }}>% RDI trends</h3>
          <ResponsiveContainer width="100%" height={180}>
            <AreaChart data={trends} margin={{ top: 4, right: 8, left: -16, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
              <XAxis dataKey="date" fontSize={11} tickLine={false} axisLine={false} />
              <YAxis fontSize={11} tickLine={false} axisLine={false} />
              <Tooltip cursor={{ stroke: "var(--border)" }} contentStyle={{ fontSize: "0.8rem", borderRadius: 8, border: "1px solid var(--border)" }} />
              {TREND_SLUGS.map((slug) => (
                <Area
                  key={slug}
                  type="monotone"
                  dataKey={slug}
                  stroke={TREND_COLORS[slug] ?? "var(--muted)"}
                  fill="transparent"
                  strokeWidth={1.5}
                  dot={false}
                  name={slug.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())}
                />
              ))}
            </AreaChart>
          </ResponsiveContainer>
        </div>

        {/* Radar — nutrient coverage */}
        <div>
          <h3 style={{ fontSize: "0.85rem", marginBottom: 8, color: "var(--muted)" }}>Avg % RDI coverage</h3>
          <ResponsiveContainer width="100%" height={200}>
            <RadarChart data={radar} outerRadius="75%">
              <PolarGrid stroke="var(--border)" />
              <PolarAngleAxis dataKey="nutrient" fontSize={10} tick={{ fill: "var(--muted)" }} />
              <PolarRadiusAxis domain={[0, 100]} tick={false} axisLine={false} />
              <Radar dataKey="avgPct" stroke="var(--primary)" fill="var(--primary)" fillOpacity={0.25} strokeWidth={1.5} />
              <Tooltip contentStyle={{ fontSize: "0.8rem", borderRadius: 8, border: "1px solid var(--border)" }} />
            </RadarChart>
          </ResponsiveContainer>
        </div>

        {/* Calendar heatmap — streaks */}
        <div>
          <h3 style={{ fontSize: "0.85rem", marginBottom: 8, color: "var(--muted)" }}>Logging streaks (calories)</h3>
          <Heatmap days={heat} />
        </div>
      </div>
    </div>
  );
}

function Heatmap({ days }: { days: { date: string; short: string; meals: number; calories: number }[] }) {
  const max = Math.max(1, ...days.map((d) => d.calories));
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 3, maxHeight: 200, overflow: "hidden" }}>
      {days.map((d) => {
        const intensity = d.calories / max;
        const bg = d.meals === 0
          ? "var(--background)"
          : `oklch(${0.55 + intensity * 0.3} ${0.18 * intensity} 145)`;
        return (
          <div
            key={d.date}
            title={`${d.short}: ${d.calories} kcal, ${d.meals} meal${d.meals === 1 ? "" : "s"}`}
            style={{
              width: 14,
              height: 14,
              borderRadius: 3,
              background: bg,
              border: "1px solid var(--border)",
            }}
          />
        );
      })}
    </div>
  );
}
