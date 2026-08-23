"use client";

import {
  useState,
  useMemo,
  useRef,
  useEffect,
  type CSSProperties,
} from "react";
import Link from "next/link";
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  TimeScale,
  BarController,
  BarElement,
  LineController,
  LineElement,
  PointElement,
  RadarController,
  RadialLinearScale,
  Tooltip,
  Legend,
  Filler,
  Title,
} from "chart.js";
import { Chart } from "react-chartjs-2";
import { MatrixController, MatrixElement } from "chartjs-chart-matrix";
import {
  NutritionBreakdown,
  type BreakdownNutrient,
} from "@/components/NutritionBreakdown";
import { RelativeTime } from "@/components/RelativeTime";
import { Star, UtensilsCrossed } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  dateInTimezone,
  todayInTimezone,
  isValidTimezone,
  DEFAULT_TIMEZONE,
} from "@/lib/time";
import { MealActions } from "./MealActions";

ChartJS.register(
  CategoryScale,
  LinearScale,
  TimeScale,
  BarController,
  BarElement,
  LineController,
  LineElement,
  PointElement,
  RadarController,
  RadialLinearScale,
  Tooltip,
  Legend,
  Filler,
  Title,
  MatrixController,
  MatrixElement,
);

export type MealWithData = {
  id: number;
  description: string;
  eaten_at: string;
  notes: string | null;
  icon_url: string | null;
  items: {
    ingredient_id: number;
    ingredient_name: string;
    grams: number;
    portion_text: string | null;
  }[];
  nutrition: BreakdownNutrient[];
};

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

const TREND_SLUGS = [
  "protein",
  "fat",
  "carbohydrate",
  "fiber",
  "iron",
  "vitamin_c",
  "calcium",
  "potassium",
];

// Curated set for the radar — essential micronutrients with established RDIs.
// Macros are excluded (the stacked bar chart covers them). Doubled from 8→16
// to give a fuller picture; kept under ~20 so the radar stays readable on
// mobile. Selection criteria: physiological importance (common deficiencies
// first) weighted by storage_days urgency — short-storage nutrients (B1 7d,
// the 14d cluster: Zn/Cu/Se/Mg/B6/vit C) fluctuate with recent diet, so the
// radar avg over the range is a live signal; long-storage ones (vit A/B12
// 90d, vit D/K/E/folate/iodine/calcium 30d) are slower-moving but matter for
// completeness. Ceiling nutrients (Na, added sugars, satfat, cholesterol)
// are excluded — "under target" is good for them, not a gap to radar-plot.
// Covers: all 4 fat-soluble vitamins (A, D, E, K), 4 B-vitamins (B1, B6, B12,
// folate), 7 minerals (iron, zinc, calcium, magnesium, iodine, selenium,
// copper).
const RADAR_SLUGS = [
  "iron",
  "zinc",
  "calcium",
  "magnesium",
  "iodine",
  "selenium",
  "copper",
  "vitamin_c",
  "vitamin_a",
  "vitamin_d",
  "vitamin_e",
  "vitamin_k",
  "vitamin_b12",
  "vitamin_b6",
  "thiamin",
  "folate",
];

// Short display labels for the radar — avoids long names like
// "Polyunsaturated fat 18:3 (alpha-linolenic acid)" crowding the chart.
const RADAR_LABELS: Record<string, string> = {
  iron: "Iron",
  zinc: "Zinc",
  calcium: "Calcium",
  vitamin_c: "Vit C",
  vitamin_a: "Vit A",
  vitamin_b12: "B12",
  vitamin_d: "Vit D",
  folate: "Folate",
  magnesium: "Magnesium",
  selenium: "Selenium",
  iodine: "Iodine",
  potassium: "Potassium",
  thiamin: "B1",
  riboflavin: "B2",
  niacin: "B3",
  vitamin_b6: "B6",
  vitamin_e: "Vit E",
  vitamin_k: "Vit K",
  choline: "Choline",
  phosphorus: "Phosphorus",
  copper: "Copper",
  manganese: "Manganese",
  molybdenum: "Molybdenum",
};

const CELL_W = 22;
const LEFT_PAD = 30;
const TOP_PAD = 15;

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

const STAR_SLUGS = ["carbohydrate", "energy", "fiber", "protein", "fat"];
const DAILY_PAGE_SIZE = 10;

function countStars(nutrients: BreakdownNutrient[]): number {
  return STAR_SLUGS.filter((slug) => {
    const n = nutrients.find((x) => x.slug === slug);
    return n?.pct != null && n.pct >= 100;
  }).length;
}

// Single star + "X/5" score badge. The star is filled when at least one
// macronutrient goal (out of the 5 in STAR_SLUGS) was hit, unfilled only
// when every goal was missed — a gentle "this day wasn't great" nudge.
function StarScore({ stars }: { stars: number }) {
  const filled = stars > 0;
  return (
    <span className="flex items-center gap-1 leading-none">
      {stars}/5
      <Star
        className="h-4 w-4"
        fill={filled ? "oklch(0.82 0.17 85)" : "none"}
        strokeWidth={1.5}
        style={{
          color: filled ? "oklch(0.82 0.17 85)" : "var(--border)",
          marginTop: -2.5,
        }}
      />
    </span>
  );
}

function shortDate(iso: string): string {
  const d = new Date(iso + "T00:00:00");
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function longDate(iso: string): string {
  const d = new Date(iso + "T00:00:00");
  return d.toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

function aggregateDayNutrition(meals: MealWithData[]): BreakdownNutrient[] {
  const map = new Map<string, BreakdownNutrient>();
  for (const m of meals) {
    for (const n of m.nutrition) {
      const existing = map.get(n.slug);
      if (existing) {
        existing.amount =
          Math.round((existing.amount + n.amount) * 1000) / 1000;
      } else {
        map.set(n.slug, { ...n });
      }
    }
  }
  for (const n of map.values()) {
    if (n.rdi_value != null && n.rdi_value > 0) {
      n.pct = Math.round((n.amount / n.rdi_value) * 1000) / 10;
    }
  }
  return [...map.values()];
}

function MealEntryIcon({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  if (failed)
    return (
      <span
        style={{
          width: 144,
          height: 144,
          flexShrink: 0,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          border: "1px solid var(--border)",
          borderRadius: 24,
          color: "var(--muted)",
        }}
      >
        <UtensilsCrossed size={72} aria-hidden="true" />
      </span>
    );
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      width={144}
      height={144}
      style={{
        objectFit: "contain",
        flexShrink: 0,
        border: "1px solid var(--border)",
        borderRadius: 24,
        padding: 3,
      }}
      onError={() => setFailed(true)}
    />
  );
}

// Icon-only tappable meal tile for the day cards in the daily list —
// visually mirrors the suggestion chips on the home page (square, rounded,
// border, no label). Sized so exactly 6 fit per row at desktop card width
// (calc((100% - 5×8px gaps)/6), capped at the chip's 128px), wrapping to a
// second row when a day has more meals. A 64px floor keeps tiles tappable
// on mobile, where fewer fit per row. Tap opens MealDetail.
function MealTile({ meal, onOpen }: { meal: MealWithData; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      title={meal.description}
      aria-label={meal.description}
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: "calc((100% - 40px) / 6)",
        minWidth: 64,
        maxWidth: 128,
        aspectRatio: "1 / 1",
        padding: 0,
        borderRadius: 24,
        border: "1px solid var(--border)",
        background: "transparent",
        flexShrink: 0,
      }}
    >
      <MealTileIcon src={meal.icon_url} />
    </button>
  );
}

function MealTileIcon({ src }: { src: string | null }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  if (!src || failed)
    return (
      <UtensilsCrossed
        size={40}
        aria-hidden="true"
        style={{ color: "var(--muted)" }}
      />
    );
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      style={{
        width: "100%",
        height: "100%",
        objectFit: "contain",
        padding: 4,
      }}
      onError={() => setFailed(true)}
    />
  );
}

function MealHeroIcon({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  if (failed)
    return (
      <UtensilsCrossed
        size={160}
        aria-hidden="true"
        style={{ color: "var(--muted)" }}
      />
    );
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      width={320}
      height={320}
      style={{
        width: "100%",
        maxWidth: 320,
        height: "auto",
        objectFit: "contain",
      }}
      onError={() => setFailed(true)}
    />
  );
}

function EntriesList({
  meals,
  nutrientMeta,
  weightKg,
  tdeeKcal,
  timezone,
}: {
  meals: MealWithData[];
  nutrientMeta: Map<string, { description?: string | null }>;
  weightKg?: number;
  tdeeKcal?: number;
  timezone: string;
}) {
  if (meals.length === 0) {
    return (
      <p className="muted" style={{ fontSize: "0.9rem" }}>
        No entries for this day.
      </p>
    );
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
      {meals.map((m) => (
        <div key={m.id} className="meal-subcard">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
            <div className="flex min-w-0 flex-1 items-start gap-3">
              {m.icon_url && <MealEntryIcon src={m.icon_url} />}
              <div className="min-w-0">
                <strong className="break-words" style={{ fontSize: "0.95rem" }}>
                  {m.description}
                </strong>
                <span
                  className="muted block"
                  style={{ fontSize: "0.78rem", marginTop: 2 }}
                >
                  <RelativeTime isoTime={m.eaten_at} timezone={timezone} />
                </span>
              </div>
            </div>
            <div className="flex w-full flex-col items-start gap-2 sm:w-auto sm:items-end">
              <MealActions
                mealId={m.id}
                description={m.description}
                eatenAt={m.eaten_at}
                notes={m.notes}
              />
            </div>
          </div>
          {m.notes && (
            <p className="muted" style={{ marginTop: 4, fontSize: "0.85rem" }}>
              {m.notes}
            </p>
          )}
          {m.nutrition.length > 0 && (
            <div style={{ marginTop: 6 }}>
              <NutritionBreakdown
                nutrients={m.nutrition}
                nutrientMeta={nutrientMeta}
                weightKg={weightKg}
                tdeeKcal={tdeeKcal}
                compact
              />
            </div>
          )}
          {m.items.length > 0 && (
            <details style={{ marginTop: 6 }}>
              <summary
                className="muted"
                style={{ cursor: "pointer", fontSize: "0.82rem" }}
              >
                {m.items.length} ingredient{m.items.length === 1 ? "" : "s"}
              </summary>
              <ul style={{ marginTop: 4, paddingLeft: 20 }}>
                {m.items.map((it, i) => (
                  <li key={i} style={{ fontSize: "0.82rem" }}>
                    <Link href={`/ingredients/${it.ingredient_id}`}>
                      {it.ingredient_name}
                    </Link>{" "}
                    — {Math.round(it.grams)}g
                    {it.portion_text && (
                      <span className="muted"> ({it.portion_text})</span>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      ))}
    </div>
  );
}

// ---- Calendar heatmap via chartjs-chart-matrix (time scale) ----

function CalendarHeatmap({
  days,
  selectedDate,
  onSelect,
  startDate,
  endDate,
}: {
  days: DayData[];
  selectedDate: string;
  onSelect: (date: string) => void;
  startDate: string;
  endDate: string;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const chartWrapperRef = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const chartRef = useRef<any>(null);

  const dayMap = useMemo(() => {
    const m = new Map<string, { calories: number; meals: number }>();
    for (const d of days) {
      const cal = Math.round(
        d.nutrients.find((n) => n.slug === "energy")?.amount ?? 0,
      );
      m.set(d.date, { calories: cal, meals: d.meals });
    }
    return m;
  }, [days]);

  // Generate all days. x = the Monday of that week (as ordinal week number,
  // NOT a timestamp — this keeps all 7 days in a week at the exact same x,
  // producing a perfect grid with no staircase). y = day of week (0=Mon..6=Sun).
  const allDays = useMemo(() => {
    const result: {
      date: string;
      x: number;
      y: number;
      v: number;
      calories: number;
      meals: number;
      weekStart: string;
    }[] = [];
    const start = new Date(startDate + "T12:00:00Z");
    const end = new Date(endDate + "T12:00:00Z");
    let weekNum = 0;
    let lastWeekStart = "";
    for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      const dateStr = d.toISOString().slice(0, 10);
      const info = dayMap.get(dateStr);
      const cal = info?.calories ?? 0;
      const dow = d.getUTCDay();
      const y = dow === 0 ? 6 : dow - 1;
      // Compute the Monday of this day's week
      const monday = new Date(d);
      const offset = dow === 0 ? -6 : 1 - dow;
      monday.setUTCDate(d.getUTCDate() + offset);
      const mondayStr = monday.toISOString().slice(0, 10);
      if (mondayStr !== lastWeekStart) {
        weekNum++;
        lastWeekStart = mondayStr;
      }
      result.push({
        date: dateStr,
        x: weekNum,
        y,
        v: cal,
        calories: cal,
        meals: info?.meals ?? 0,
        weekStart: mondayStr,
      });
    }
    return result;
  }, [startDate, endDate, dayMap]);

  const maxCal = Math.max(1, ...allDays.map((d) => d.calories));
  const numWeeks = Math.ceil(allDays.length / 7);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data: any = {
    datasets: [
      {
        label: "Calories",
        data: allDays,
        backgroundColor: (ctx: { raw: { calories: number; meals: number } }) => {
          const { calories: cal, meals } = ctx.raw;
          if (meals === 0) return "oklch(0.92 0.003 100)";
          // Any day with ≥1 meal gets at least the weakest discernible green,
          // even if energy is 0 (e.g. a water-only day). The minimum intensity
          // keeps it visually distinct from meal-less days.
          const intensity = Math.max(0.12, cal / maxCal);
          const l = 0.85 - intensity * 0.4;
          const c = 0.05 + intensity * 0.15;
          return `oklch(${l} ${c} 145)`;
        },
        borderColor: (ctx: { raw: { date: string } }) =>
          ctx.raw.date === selectedDate ? "#000" : "transparent",
        borderWidth: (ctx: { raw: { date: string } }) =>
          ctx.raw.date === selectedDate ? 2 : 0,
        borderRadius: 3,
        anchorX: "center",
        anchorY: "center",
        width: (ctx: { chart: { chartArea?: { width: number } } }) => {
          const ca = ctx.chart.chartArea;
          if (!ca) return 18;
          return Math.max(10, ca.width / numWeeks - 4);
        },
        height: (ctx: { chart: { chartArea?: { height: number } } }) => {
          const ca = ctx.chart.chartArea;
          if (!ca) return 18;
          return Math.max(10, ca.height / 7 - 6);
        },
      },
    ],
  };

  // Build a map of weekNum -> month label (for the first week of each month)
  const weekMonthLabels = useMemo(() => {
    const m = new Map<number, string>();
    let lastMonth = -1;
    for (const d of allDays) {
      const month = new Date(d.date + "T12:00:00Z").getUTCMonth();
      if (month !== lastMonth) {
        m.set(
          d.x,
          new Date(d.date + "T12:00:00Z").toLocaleDateString("en-US", {
            month: "short",
            timeZone: "UTC",
          }),
        );
        lastMonth = month;
      }
    }
    return m;
  }, [allDays]);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const options: any = {
    responsive: true,
    maintainAspectRatio: false,
    scales: {
      x: {
        type: "linear",
        min: 0.5,
        max: numWeeks + 0.5,
        offset: true,
        grid: { display: false },
        ticks: {
          stepSize: 1,
          callback: (value: number) =>
            weekMonthLabels.get(Math.round(value)) ?? "",
          color: "var(--muted)",
          font: { size: 10 },
          maxRotation: 0,
          autoSkip: false,
        },
      },
      y: {
        type: "linear",
        min: -0.5,
        max: 6.5,
        offset: true,
        reverse: true,
        grid: { display: false },
        ticks: {
          stepSize: 1,
          callback: (_value: unknown, index: number) => {
            const labels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
            return labels[index] ?? "";
          },
          color: "var(--muted)",
          font: { size: 10 },
        },
      },
    },
    plugins: {
      legend: { display: false },
      tooltip: {
        callbacks: {
          title: (items: { raw: { date: string } }[]) => {
            if (!items[0]) return "";
            return shortDate(items[0].raw.date);
          },
          label: (item: { raw: { calories: number; meals: number } }) => {
            const r = item.raw;
            return `${r.calories} kcal, ${r.meals} entr${r.meals === 1 ? "y" : "ies"}`;
          },
        },
      },
    },
  };

  // Click handler — uses the Chart instance ref to find the clicked cell.
  useEffect(() => {
    const wrapper = chartWrapperRef.current;
    if (!wrapper) return;
    const el: HTMLDivElement = wrapper;

    function onClick(e: MouseEvent) {
      const chart = chartRef.current;
      if (!chart) return;
      const canvas = el.querySelector("canvas");
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const fakeEvent = {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        native: e,
      };
      const elements = chart.getElementsAtEventForMode(
        fakeEvent,
        "nearest",
        { intersect: true },
        false,
      );
      if (elements.length > 0) {
        const el0 = elements[0];
        const point =
          chart.data?.datasets?.[el0.datasetIndex]?.data?.[el0.index];
        if (point?.date) onSelect(point.date);
      }
    }

    function onMouseMove(e: MouseEvent) {
      const chart = chartRef.current;
      const canvas = el.querySelector("canvas");
      if (!canvas) return;
      if (!chart) {
        canvas.style.cursor = "pointer";
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const fakeEvent = {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        native: e,
      };
      const elements = chart.getElementsAtEventForMode(
        fakeEvent,
        "nearest",
        { intersect: true },
        false,
      );
      canvas.style.cursor = elements.length > 0 ? "pointer" : "default";
    }

    el.addEventListener("click", onClick);
    el.addEventListener("mousemove", onMouseMove);
    return () => {
      el.removeEventListener("click", onClick);
      el.removeEventListener("mousemove", onMouseMove);
    };
  }, [onSelect]);

  // Auto-scroll to center on selected day
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const timer = setTimeout(() => {
      const sel = new Date(selectedDate + "T12:00:00Z");
      const start = new Date(startDate + "T12:00:00Z");
      const end = new Date(endDate + "T12:00:00Z");
      const ratio =
        (sel.getTime() - start.getTime()) / (end.getTime() - start.getTime());
      const innerDiv = el.querySelector("div") as HTMLDivElement | null;
      const totalWidth = innerDiv?.scrollWidth ?? el.scrollWidth;
      el.scrollLeft = Math.max(0, ratio * totalWidth - el.clientWidth / 2);
    }, 200);
    return () => clearTimeout(timer);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const minWidth = numWeeks * 22 + 40;

  return (
    <div
      ref={scrollRef}
      style={{
        overflowX: "auto",
        WebkitOverflowScrolling: "touch",
        height: 200,
      }}
    >
      <div style={{ minWidth, height: "100%" }}>
        <div
          style={{ height: "100%", position: "relative" }}
          ref={chartWrapperRef}
        >
          <Chart ref={chartRef} type="matrix" data={data} options={options} />
        </div>
      </div>
    </div>
  );
}

// ---- Trend charts ----

// Bin daily data into larger chunks for readability at wide ranges.
// 7d/30d: no binning (daily). 90d: weekly bins. 365d: monthly bins.
function binDays(days: DayData[], range: "7" | "30" | "90" | "365"): { label: string; days: DayData[] }[] {
  if (range === "7" || range === "30") {
    return days.map((d) => ({ label: shortDate(d.date), days: [d] }));
  }
  // For 90d: group by ISO week (Mon–Sun). For 365d: group by calendar month.
  const bins: { label: string; days: DayData[] }[] = [];
  if (range === "90") {
    let current: DayData[] = [];
    let currentWeekStart = "";
    for (const d of days) {
      const date = new Date(d.date + "T12:00:00Z");
      const dow = date.getUTCDay();
      const offset = dow === 0 ? -6 : 1 - dow;
      const monday = new Date(date);
      monday.setUTCDate(date.getUTCDate() + offset);
      const weekStart = monday.toISOString().slice(0, 10);
      if (weekStart !== currentWeekStart && current.length > 0) {
        bins.push({ label: shortDate(current[0].date), days: current });
        current = [];
      }
      currentWeekStart = weekStart;
      current.push(d);
    }
    if (current.length > 0) bins.push({ label: shortDate(current[0].date), days: current });
  } else {
    // 365d: monthly bins
    let current: DayData[] = [];
    let currentMonth = "";
    for (const d of days) {
      const month = d.date.slice(0, 7); // YYYY-MM
      if (month !== currentMonth && current.length > 0) {
        const m = new Date(current[0].date + "T12:00:00Z");
        bins.push({ label: m.toLocaleDateString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" }), days: current });
        current = [];
      }
      currentMonth = month;
      current.push(d);
    }
    if (current.length > 0) {
      const m = new Date(current[0].date + "T12:00:00Z");
      bins.push({ label: m.toLocaleDateString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" }), days: current });
    }
  }
  return bins;
}

function TrendCharts({ days, range }: { days: DayData[]; range: "7" | "30" | "90" | "365" }) {
  const [hoveredSlug, setHoveredSlug] = useState<string | null>(null);
  const bins = useMemo(() => binDays(days, range), [days, range]);

  // Aggregate each bin into a single "average day" for charts.
  // Bars show avg grams per day; line shows avg % RDI per day; radar shows avg % RDI.
  const binLabels = bins.map((b) => b.label);
  const macroBySlug = (slug: string) =>
    bins.map((b) => {
      const total = b.days.reduce((sum, d) => {
        const n = d.nutrients.find((nn) => nn.slug === slug);
        return sum + (n?.amount ?? 0);
      }, 0);
      return Math.round((total / b.days.length) * 10) / 10;
    });
  const trendBySlug = (slug: string) =>
    bins.map((b) => {
      const matching = b.days
        .map((d) => d.nutrients.find((nn) => nn.slug === slug))
        .filter((n): n is DayNutrient => n != null && n.pct != null);
      if (matching.length === 0) return 0;
      return Math.round(matching.reduce((s, n) => s + (n.pct ?? 0), 0) / matching.length);
    });

  const macroData = {
    labels: binLabels,
    datasets: [
      {
        label: "Protein",
        data: macroBySlug("protein"),
        backgroundColor: "oklch(0.55 0.18 145)",
      },
      {
        label: "Fat",
        data: macroBySlug("fat"),
        backgroundColor: "oklch(0.7 0.15 65)",
      },
      {
        label: "Carbs",
        data: macroBySlug("carbohydrate"),
        backgroundColor: "oklch(0.6 0.15 250)",
      },
    ],
  };

  const macroOptions = {
    responsive: true,
    maintainAspectRatio: false,
    scales: {
      x: {
        stacked: true,
        grid: { display: false },
        ticks: { font: { size: 11 } },
      },
      y: {
        stacked: true,
        grid: { display: false },
        ticks: { font: { size: 11 } },
      },
    },
    plugins: { legend: { labels: { font: { size: 11 } } } },
  };

  // % RDI line chart — full width, with legend. Hovering a legend item (or
  // the line itself) emphasizes that dataset: the focused line goes thicker
  // with points + a subtle fill, all others fade to a muted gray so the eye
  // locks onto the one you're inspecting.
  const trendData = {
    labels: binLabels,
    datasets: TREND_SLUGS.map((slug, i) => {
      const isEmph = hoveredSlug === slug;
      const isDim = hoveredSlug !== null && !isEmph;
      const color = TREND_COLORS[slug] ?? "#999";
      return {
        label: slug.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
        data: trendBySlug(slug),
        borderColor: isDim ? "oklch(0.85 0.005 100)" : color,
        backgroundColor: isEmph ? color : "transparent",
        borderWidth: isEmph ? 3 : 1.5,
        pointRadius: isEmph ? 2.5 : 0,
        pointHoverRadius: isEmph ? 4 : 0,
        fill: isEmph,
        tension: 0.3,
        order: i,
      };
    }),
  };

  const trendOptions = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: "nearest" as const, intersect: false },
    onHover: (_e: unknown, elements: { datasetIndex?: number }[]) => {
      const next =
        elements.length > 0 && elements[0].datasetIndex != null
          ? TREND_SLUGS[elements[0].datasetIndex]
          : null;
      setHoveredSlug((prev) => (prev === next ? prev : next));
    },
    scales: {
      x: { grid: { display: false }, ticks: { font: { size: 11 } } },
      y: {
        grid: { color: "oklch(0.92 0.005 100)" },
        ticks: { font: { size: 11 } },
      },
    },
    plugins: {
      legend: {
        display: true,
        position: "bottom" as const,
        labels: {
          font: { size: 10 },
          boxWidth: 12,
          boxHeight: 12,
          padding: 8,
        },
        onHover: (_e: unknown, item: { datasetIndex?: number }) => {
          const idx = item.datasetIndex;
          setHoveredSlug(idx != null ? (TREND_SLUGS[idx] ?? null) : null);
        },
        onLeave: () => setHoveredSlug(null),
      },
      tooltip: { mode: "nearest" as const, intersect: false },
    },
  };

  // Radar — essential micronutrients only (macros covered by bar chart).
  // Uses the curated RADAR_SLUGS set + short labels for readability.
  // Averages across all days in the range (not per-bin). Always shows every
  // curated nutrient (0% when no data), mirroring how the trend + macro
  // charts treat missing days as 0 rather than hiding the slot — a consistent
  // "this is your full micro picture" shape beats a shape that reshapes itself
  // as gaps open and close.
  const radarItems = RADAR_SLUGS.map((slug) => {
    const matching = days
      .map((d) => d.nutrients.find((n) => n.slug === slug))
      .filter((n): n is DayNutrient => n != null && n.pct != null);
    const avgPct =
      matching.length === 0
        ? 0
        : Math.round(
            matching.reduce((sum, n) => sum + (n.pct ?? 0), 0) / matching.length,
          );
    return {
      slug,
      label: RADAR_LABELS[slug] ?? matching[0]?.name ?? slug,
      avgPct,
    };
  });

  const radarData = {
    labels: radarItems.map((r) => r.label),
    datasets: [
      {
        label: "Avg % RDI",
        data: radarItems.map((r) => Math.min(100, r.avgPct)),
        borderColor: "oklch(0.55 0.18 145)",
        backgroundColor: "oklch(0.55 0.18 145 / 0.25)",
        borderWidth: 1.5,
      },
    ],
  };

  const radarOptions = {
    responsive: true,
    maintainAspectRatio: false,
    scales: {
      r: {
        min: 0,
        max: 100,
        grid: { color: "oklch(0.92 0.005 100)" },
        angleLines: { color: "oklch(0.92 0.005 100)" },
        pointLabels: { font: { size: 11 } },
        ticks: { display: false },
      },
    },
    plugins: { legend: { display: false } },
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1.25rem" }}>
      <div>
        <h3
          style={{
            fontSize: "0.85rem",
            marginBottom: 8,
            color: "var(--muted)",
          }}
        >
          Macros per day (g)
        </h3>
        <div style={{ height: 220 }}>
          <Chart type="bar" data={macroData} options={macroOptions} />
        </div>
      </div>
      <div>
        <h3
          style={{
            fontSize: "0.85rem",
            marginBottom: 8,
            color: "var(--muted)",
          }}
        >
          % RDI trends
        </h3>
        <div style={{ height: 260 }}>
          <Chart type="line" data={trendData} options={trendOptions} />
        </div>
      </div>
      <div>
        <h3
          style={{
            fontSize: "0.85rem",
            marginBottom: 8,
            color: "var(--muted)",
          }}
        >
          Avg % RDI — key micronutrients
        </h3>
        <div style={{ height: 280 }}>
          <Chart type="radar" data={radarData} options={radarOptions} />
        </div>
      </div>
    </div>
  );
}

// ---- Daily list (paginated day cards) ----

// Meal dialog opened from a day-card tile — the meal at a larger size, in the
// style of the home-page chip dialog (icon-forward hero) but within the
// History Dialog family: hero icon, description, time, notes, edit/delete
// actions, nutrition and ingredients.
function MealDetail({
  meal,
  nutrientMeta,
  weightKg,
  tdeeKcal,
  timezone,
}: {
  meal: MealWithData;
  nutrientMeta: Map<string, { description?: string | null }>;
  weightKg?: number;
  tdeeKcal?: number;
  timezone: string;
}) {
  return (
    <>
      <DialogTitle>{meal.description}</DialogTitle>
      <DialogDescription asChild>
        <div style={{ marginTop: -4 }}>
          <RelativeTime isoTime={meal.eaten_at} timezone={timezone} />
        </div>
      </DialogDescription>

      {meal.icon_url && (
        <div style={{ display: "flex", justifyContent: "center" }}>
          <MealHeroIcon src={meal.icon_url} />
        </div>
      )}

      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <MealActions
          mealId={meal.id}
          description={meal.description}
          eatenAt={meal.eaten_at}
          notes={meal.notes}
        />
      </div>

      {meal.notes && (
        <p className="muted" style={{ fontSize: "0.85rem", margin: 0 }}>
          {meal.notes}
        </p>
      )}

      {meal.nutrition.length > 0 && (
        <NutritionBreakdown
          nutrients={meal.nutrition}
          nutrientMeta={nutrientMeta}
          weightKg={weightKg}
          tdeeKcal={tdeeKcal}
        />
      )}

      {meal.items.length > 0 && (
        <details>
          <summary
            className="muted"
            style={{ cursor: "pointer", fontSize: "0.82rem" }}
          >
            {meal.items.length} ingredient{meal.items.length === 1 ? "" : "s"}
          </summary>
          <ul style={{ marginTop: 4, paddingLeft: 20 }}>
            {meal.items.map((it, i) => (
              <li key={i} style={{ fontSize: "0.82rem" }}>
                <Link href={`/ingredients/${it.ingredient_id}`}>
                  {it.ingredient_name}
                </Link>{" "}
                — {Math.round(it.grams)}g
                {it.portion_text && (
                  <span className="muted"> ({it.portion_text})</span>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function DayDetail({
  date,
  meals,
  nutrition,
  nutrientMeta,
  metaMap,
  weightKg,
  tdeeKcal,
  timezone,
}: {
  date: string;
  meals: MealWithData[];
  nutrition: BreakdownNutrient[];
  nutrientMeta: Map<string, { description?: string | null }>;
  metaMap: Map<string, { description?: string | null }>;
  weightKg?: number;
  tdeeKcal?: number;
  timezone: string;
}) {
  const stars = countStars(nutrition);
  const kcal = Math.round(
    nutrition.find((n) => n.slug === "energy")?.amount ?? 0,
  );

  return (
    <>
      <DialogTitle>{longDate(date)}</DialogTitle>
      <DialogDescription asChild>
        <div className="flex items-center gap-3" style={{ marginTop: -4 }}>
          <span>
            {meals.length} entr{meals.length === 1 ? "y" : "ies"} · {kcal} kcal
          </span>
          <StarScore stars={stars} />
        </div>
      </DialogDescription>

      <NutritionBreakdown
        nutrients={nutrition}
        nutrientMeta={metaMap}
        weightKg={weightKg}
        tdeeKcal={tdeeKcal}
        emptyMessage="No nutrition data for this day."
      />

      <div style={{ marginTop: 8 }}>
        <h3
          style={{
            fontSize: "1rem",
            color: "var(--muted)",
            marginBottom: "0.75rem",
          }}
        >
          {meals.length} entr{meals.length === 1 ? "y" : "ies"} on{" "}
          {shortDate(date)}
        </h3>
        <EntriesList
          meals={meals}
          nutrientMeta={nutrientMeta}
          weightKg={weightKg}
          tdeeKcal={tdeeKcal}
          timezone={timezone}
        />
      </div>
    </>
  );
}

function DailyList({
  meals,
  nutrientMeta,
  metaMap,
  weightKg,
  tdeeKcal,
  timezone,
}: {
  meals: MealWithData[];
  nutrientMeta: Map<string, { description?: string | null }>;
  metaMap: Map<string, { description?: string | null }>;
  weightKg?: number;
  tdeeKcal?: number;
  timezone: string;
}) {
  const [page, setPage] = useState(0);
  const [detailDate, setDetailDate] = useState<string | null>(null);
  const [detailMealId, setDetailMealId] = useState<number | null>(null);

  const days = useMemo(() => {
    const byDate = new Map<string, MealWithData[]>();
    for (const m of meals) {
      const d = dateInTimezone(new Date(m.eaten_at), timezone);
      const arr = byDate.get(d);
      if (arr) arr.push(m);
      else byDate.set(d, [m]);
    }
    return [...byDate.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [meals, timezone]);

  const totalPages = Math.ceil(days.length / DAILY_PAGE_SIZE);
  const pageDays = days.slice(
    page * DAILY_PAGE_SIZE,
    (page + 1) * DAILY_PAGE_SIZE,
  );
  const detailMeals = detailDate
    ? days.find(([d]) => d === detailDate)?.[1]
    : undefined;
  const detailMeal =
    detailMealId != null ? meals.find((m) => m.id === detailMealId) : undefined;

  // Close the meal dialog if the meal vanishes from the list (deleted via
  // MealActions inside the dialog → router.refresh → new meals prop).
  useEffect(() => {
    if (detailMealId != null && !meals.some((m) => m.id === detailMealId)) {
      setDetailMealId(null);
    }
  }, [meals, detailMealId]);

  if (days.length === 0) {
    return <p className="muted">No logged days yet.</p>;
  }

  return (
    <div>
      <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
        {pageDays.map(([date, dayMeals]) => {
          const nutrition = aggregateDayNutrition(dayMeals);
          const stars = countStars(nutrition);
          const kcal = Math.round(
            nutrition.find((n) => n.slug === "energy")?.amount ?? 0,
          );

          return (
            <div key={date} className="meal-subcard">
              <button
                type="button"
                onClick={() => setDetailDate(date)}
                style={{
                  display: "block",
                  width: "100%",
                  textAlign: "left",
                  padding: 0,
                  border: "none",
                  background: "none",
                  borderRadius: 0,
                }}
              >
                <strong style={{ fontSize: "0.95rem" }}>
                  {longDate(date)}
                </strong>
                <div
                  className="flex items-center gap-3"
                  style={{ marginTop: 4, fontSize: "0.85rem" }}
                >
                  <span>
                    {dayMeals.length} entr
                    {dayMeals.length === 1 ? "y" : "ies"} · {kcal} kcal
                  </span>
                  <StarScore stars={stars} />
                </div>
              </button>
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 8,
                  marginTop: 10,
                }}
              >
                {dayMeals.map((m) => (
                  <MealTile
                    key={m.id}
                    meal={m}
                    onOpen={() => setDetailMealId(m.id)}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </div>

      {totalPages > 1 && (
        <div
          style={{
            display: "flex",
            gap: 8,
            justifyContent: "center",
            marginTop: 16,
            alignItems: "center",
          }}
        >
          <button
            type="button"
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            disabled={page === 0}
            style={{ fontSize: "0.85rem" }}
          >
            ← Newer
          </button>
          <span className="muted" style={{ fontSize: "0.82rem" }}>
            {page + 1} / {totalPages}
          </span>
          <button
            type="button"
            onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
            disabled={page >= totalPages - 1}
            style={{ fontSize: "0.85rem" }}
          >
            Older →
          </button>
        </div>
      )}

      <Dialog
        open={detailDate !== null}
        onOpenChange={(open) => {
          if (!open) setDetailDate(null);
        }}
      >
        <DialogContent className="sm:max-w-2xl md:max-w-3xl lg:max-w-4xl">
          {detailDate && detailMeals && (
            <DayDetail
              date={detailDate}
              meals={detailMeals}
              nutrition={aggregateDayNutrition(detailMeals)}
              nutrientMeta={nutrientMeta}
              metaMap={metaMap}
              weightKg={weightKg}
              tdeeKcal={tdeeKcal}
              timezone={timezone}
            />
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={detailMealId !== null}
        onOpenChange={(open) => {
          if (!open) setDetailMealId(null);
        }}
      >
        <DialogContent className="sm:max-w-2xl md:max-w-3xl lg:max-w-4xl">
          {detailMeal && (
            <MealDetail
              meal={detailMeal}
              nutrientMeta={nutrientMeta}
              weightKg={weightKg}
              tdeeKcal={tdeeKcal}
              timezone={timezone}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---- Main component ----

export function HistoryCharts({
  heatmapDays,
  startDate,
  endDate,
  nutrientDescriptions,
  weightKg,
  tdeeKcal,
  timezone,
  meals,
  nutrientMeta,
}: {
  heatmapDays: DayData[];
  startDate: string;
  endDate: string;
  nutrientDescriptions?: Record<string, { description?: string | null }>;
  weightKg?: number;
  tdeeKcal?: number;
  timezone?: string | null;
  meals: MealWithData[];
  nutrientMeta: Map<string, { description?: string | null }>;
}) {
  const tz = isValidTimezone(timezone) ? timezone! : DEFAULT_TIMEZONE;
  const metaMap = useMemo(
    () => new Map(Object.entries(nutrientDescriptions ?? {})),
    [nutrientDescriptions],
  );

  const todayStr = todayInTimezone(tz);
  const [view, setView] = useState<"heatmap" | "daily" | "trends">("daily");
  const [selectedDate, setSelectedDate] = useState<string>(todayStr);
  const [trendRange, setTrendRange] = useState<"7" | "30" | "90" | "365">("7");

  const dayMeals = useMemo(
    () =>
      meals.filter(
        (m) => dateInTimezone(new Date(m.eaten_at), tz) === selectedDate,
      ),
    [meals, selectedDate, tz],
  );

  const dayNutrition = useMemo(
    () => aggregateDayNutrition(dayMeals),
    [dayMeals],
  );

  const trendDays = useMemo(() => {
    const count = trendRange === "7" ? 7 : trendRange === "30" ? 30 : trendRange === "90" ? 90 : 365;
    const sliced = heatmapDays.slice(-count);
    // Fill in missing days as zero-data entries so gaps are visible on the
    // timeline rather than silently skipped. The heatmapDays from the server
    // only contains days that have meals — missing days are real zero-intake
    // days and should show as gaps on the charts.
    if (sliced.length === 0) return sliced;
    const byDate = new Map(sliced.map((d) => [d.date, d]));
    const result: DayData[] = [];
    const last = sliced[sliced.length - 1].date;
    const start = new Date(last + "T12:00:00Z");
    for (let i = count - 1; i >= 0; i--) {
      const d = new Date(start);
      d.setUTCDate(d.getUTCDate() - i);
      const dateStr = d.toISOString().slice(0, 10);
      const existing = byDate.get(dateStr);
      if (existing) {
        result.push(existing);
      } else {
        result.push({ date: dateStr, meals: 0, nutrients: [] });
      }
    }
    return result;
  }, [heatmapDays, trendRange]);

  const viewButtons = (
    <div
      style={{
        display: "flex",
        gap: 0,
        marginBottom: 16,
        borderBottom: "1px solid var(--border)",
      }}
    >
      {(["daily", "heatmap", "trends"] as const).map((v) => (
        <button
          key={v}
          type="button"
          onClick={() => setView(v)}
          style={{
            padding: "8px 16px",
            border: "none",
            borderBottom:
              view === v ? "2px solid var(--primary)" : "2px solid transparent",
            background: "none",
            borderRadius: 0,
            fontWeight: view === v ? 600 : 400,
            color: view === v ? "var(--foreground)" : "var(--muted)",
          }}
        >
          {v === "heatmap" ? "Heatmap" : v === "daily" ? "Daily" : "Trends"}
        </button>
      ))}
    </div>
  );

  if (view === "trends") {
    return (
      <div>
        {viewButtons}
        <div style={{ display: "flex", gap: 6, marginBottom: 16 }}>
          {(["7", "30", "90", "365"] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setTrendRange(r)}
              style={
                trendRange === r
                  ? {
                      background: "var(--primary)",
                      color: "var(--primary-foreground)",
                      borderColor: "var(--primary)",
                    }
                  : {}
              }
            >
              {r === "365" ? "1y" : `${r}d`}
            </button>
          ))}
        </div>
        <TrendCharts days={trendDays} range={trendRange} />
      </div>
    );
  }

  if (view === "daily") {
    return (
      <div>
        {viewButtons}
        <DailyList
          meals={meals}
          nutrientMeta={nutrientMeta}
          metaMap={metaMap}
          weightKg={weightKg}
          tdeeKcal={tdeeKcal}
          timezone={tz}
        />
      </div>
    );
  }

  return (
    <div>
      {viewButtons}
      <CalendarHeatmap
        days={heatmapDays}
        selectedDate={selectedDate}
        onSelect={setSelectedDate}
        startDate={startDate}
        endDate={endDate}
      />

      <div style={{ marginTop: 20 }}>
        <h2 style={{ fontSize: "1.1rem", marginBottom: 2 }}>
          {shortDate(selectedDate)}
        </h2>
        <p className="muted" style={{ fontSize: "0.85rem", marginBottom: 10 }}>
          {dayMeals.length} entr{dayMeals.length === 1 ? "y" : "ies"}
          {selectedDate !== todayStr && (
            <>
              {" · "}
              <button
                type="button"
                onClick={() => setSelectedDate(todayStr)}
                className="link-btn"
                style={{ fontSize: "0.85rem" }}
              >
                back to today
              </button>
            </>
          )}
        </p>
        <NutritionBreakdown
          nutrients={dayNutrition}
          nutrientMeta={metaMap}
          weightKg={weightKg}
          tdeeKcal={tdeeKcal}
          emptyMessage="Nothing logged on this day."
        />
      </div>

      <div style={{ marginTop: 16 }}>
        <h3
          style={{
            fontSize: "1rem",
            color: "var(--muted)",
            marginBottom: "0.75rem",
          }}
        >
          {dayMeals.length} entr{dayMeals.length === 1 ? "y" : "ies"} on{" "}
          {shortDate(selectedDate)}
        </h3>
        <EntriesList
          meals={dayMeals}
          nutrientMeta={nutrientMeta}
          weightKg={weightKg}
          tdeeKcal={tdeeKcal}
          timezone={tz}
        />
      </div>
    </div>
  );
}
