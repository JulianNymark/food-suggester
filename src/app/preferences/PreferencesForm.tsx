"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { InfoButton } from "@/components/InfoButton";

type Prefs = {
  diet: string | null;
  allergies: string | null;
  quick_easy: boolean;
  disliked_ingredients: string | null;
  notes: string | null;
  gender: string | null;
  weight_kg: number;
  weight_kg_set: boolean;
  age: number;
  age_set: boolean;
  height_cm: number;
  height_cm_set: boolean;
  lifestyle_activity: string;
  lifestyle_activity_set: boolean;
  exercise_hours_per_week: number;
  exercise_hours_per_week_set: boolean;
  exercise_intensity: string;
  exercise_intensity_set: boolean;
  timezone: string;
  timezone_set: boolean;
};

const DIETS = [
  "omnivore",
  "vegetarian",
  "vegan",
  "pescatarian",
  "halal",
  "kosher",
  "other",
];

const GENDERS = ["male", "female", "other"];

const LIFESTYLE_LEVELS: { value: string; label: string }[] = [
  { value: "sedentary", label: "Sedentary (desk job, <5k steps)" },
  { value: "light", label: "Light (some walking, 5-7k steps)" },
  { value: "moderate", label: "Moderate (on feet part of day, 8-10k steps)" },
  { value: "active", label: "Active (physical job, 10k+ steps)" },
];

const EXERCISE_INTENSITIES: { value: string; label: string }[] = [
  { value: "easy", label: "Easy (gentle pace — yoga, walking, Pilates)" },
  { value: "moderate", label: "Moderate (working but sustainable — gym, cycling, swimming)" },
  { value: "vigorous", label: "Vigorous (pushing hard — running, HIIT, heavy lifting)" },
];

export function PreferencesForm({ initial }: { initial: Prefs }) {
  const router = useRouter();
  const [diet, setDiet] = useState(initial.diet ?? "");
  const [allergies, setAllergies] = useState(initial.allergies ?? "");
  const [quickEasy, setQuickEasy] = useState(initial.quick_easy);
  const [dislikes, setDislikes] = useState(initial.disliked_ingredients ?? "");
  const [notes, setNotes] = useState(initial.notes ?? "");
  const [gender, setGender] = useState(initial.gender ?? "");
  const [weightKg, setWeightKg] = useState(String(initial.weight_kg));
  const [age, setAge] = useState(String(initial.age));
  const [heightCm, setHeightCm] = useState(String(initial.height_cm));
  const [lifestyleActivity, setLifestyleActivity] = useState(initial.lifestyle_activity_set ? initial.lifestyle_activity : "");
  const [exerciseHours, setExerciseHours] = useState(initial.exercise_hours_per_week_set ? String(initial.exercise_hours_per_week) : "");
  const [exerciseIntensity, setExerciseIntensity] = useState(initial.exercise_intensity_set ? initial.exercise_intensity : "");
  const [timezone, setTimezone] = useState(initial.timezone);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setSaved(false);
    const parsedWeight = weightKg.trim() ? Number(weightKg) : null;
    if (parsedWeight !== null && (!Number.isFinite(parsedWeight) || parsedWeight <= 0)) {
      setErr("Weight must be a positive number.");
      setBusy(false);
      return;
    }
    const parsedAge = age.trim() ? Number(age) : null;
    if (parsedAge !== null && (!Number.isFinite(parsedAge) || parsedAge <= 0)) {
      setErr("Age must be a positive number.");
      setBusy(false);
      return;
    }
    const parsedHeight = heightCm.trim() ? Number(heightCm) : null;
    if (parsedHeight !== null && (!Number.isFinite(parsedHeight) || parsedHeight <= 0)) {
      setErr("Height must be a positive number.");
      setBusy(false);
      return;
    }
    const parsedExerciseHours = exerciseHours.trim() ? Number(exerciseHours) : null;
    if (parsedExerciseHours !== null && (!Number.isFinite(parsedExerciseHours) || parsedExerciseHours < 0 || parsedExerciseHours >= 40)) {
      setErr("Exercise hours must be between 0 and 40.");
      setBusy(false);
      return;
    }
    try {
      const res = await fetch("/api/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          diet: diet || null,
          allergies: allergies || null,
          quick_easy: quickEasy,
          disliked_ingredients: dislikes || null,
          notes: notes || null,
          gender: gender || null,
          weight_kg: parsedWeight,
          age: parsedAge,
          height_cm: parsedHeight,
          lifestyle_activity: lifestyleActivity || null,
          exercise_hours_per_week: parsedExerciseHours,
          exercise_intensity: exerciseIntensity || null,
          timezone: timezone || null,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setErr(body?.error?.message ?? `Failed (${res.status})`);
        return;
      }
      setSaved(true);
      router.refresh();
    } catch {
      setErr("Network error");
    } finally {
      setBusy(false);
    }
  }

  function detectTimezone() {
    try {
      setTimezone(Intl.DateTimeFormat().resolvedOptions().timeZone);
    } catch {
      // ignore — browser doesn't support it
    }
  }

  return (
    <form onSubmit={save} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <span>Diet</span>
        <select
          value={diet}
          onChange={(e) => setDiet(e.target.value)}
          disabled={busy}
          style={{ padding: 6, border: "1px solid var(--border)", borderRadius: 6, font: "inherit" }}
        >
          <option value="">(not set)</option>
          {DIETS.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
      </label>

      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <span>Allergies</span>
        <input
          value={allergies}
          onChange={(e) => setAllergies(e.target.value)}
          placeholder="e.g. peanuts, shellfish"
          disabled={busy}
          style={{ padding: 6 }}
        />
      </label>

      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <span>Disliked ingredients</span>
        <input
          value={dislikes}
          onChange={(e) => setDislikes(e.target.value)}
          placeholder="e.g. cilantro, liver"
          disabled={busy}
          style={{ padding: 6 }}
        />
      </label>

      <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <input
          type="checkbox"
          checked={quickEasy}
          onChange={(e) => setQuickEasy(e.target.checked)}
          disabled={busy}
        />
        <span>Prefer quick &amp; easy meals</span>
      </label>

      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <span>Notes</span>
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="cooking skill, goals, anything else the dietitian should know"
          rows={3}
          disabled={busy}
          style={{ padding: 6, resize: "vertical", font: "inherit" }}
        />
      </label>

      <hr style={{ border: "none", borderTop: "1px solid var(--border)" }} />

      <p className="muted" style={{ fontSize: "0.85rem", margin: 0 }}>
        Weight, age, height, gender, lifestyle activity, and exercise estimate
        your daily calorie need (TDEE) — this drives your energy target and
        your carb/fat/protein targets (which are a % of calories, not a fixed
        number). Sensible defaults are used for anything you leave blank.
      </p>

      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <span>Gender</span>
        <select
          value={gender}
          onChange={(e) => setGender(e.target.value)}
          disabled={busy}
          style={{ padding: 6, border: "1px solid var(--border)", borderRadius: 6, font: "inherit" }}
        >
          <option value="">(not set)</option>
          {GENDERS.map((g) => (
            <option key={g} value={g}>
              {g}
            </option>
          ))}
        </select>
      </label>

      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <span>
          Weight (kg){" "}
          {!initial.weight_kg_set && (
            <span className="muted" style={{ fontSize: "0.8rem" }}>
              — using default of {initial.weight_kg}kg
            </span>
          )}
        </span>
        <input
          type="number"
          min={1}
          max={500}
          step="0.1"
          value={weightKg}
          onChange={(e) => setWeightKg(e.target.value)}
          disabled={busy}
          style={{ padding: 6, maxWidth: 160 }}
        />
      </label>

      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <span>
          Age{" "}
          {!initial.age_set && (
            <span className="muted" style={{ fontSize: "0.8rem" }}>
              — using default of {initial.age}
            </span>
          )}
        </span>
        <input
          type="number"
          min={1}
          max={130}
          value={age}
          onChange={(e) => setAge(e.target.value)}
          disabled={busy}
          style={{ padding: 6, maxWidth: 160 }}
        />
      </label>

      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <span>
          Height (cm){" "}
          {!initial.height_cm_set && (
            <span className="muted" style={{ fontSize: "0.8rem" }}>
              — using default of {initial.height_cm}cm
            </span>
          )}
        </span>
        <input
          type="number"
          min={50}
          max={272}
          step="0.1"
          value={heightCm}
          onChange={(e) => setHeightCm(e.target.value)}
          disabled={busy}
          style={{ padding: 6, maxWidth: 160 }}
        />
      </label>

      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
          Daily lifestyle activity{" "}
          {!initial.lifestyle_activity_set && (
            <span className="muted" style={{ fontSize: "0.8rem" }}>
              — using default of sedentary
            </span>
          )}
          <InfoButton
            label="Daily lifestyle activity"
            description="Your non-exercise daily movement — job type, commuting, chores, steps. This is separate from structured workouts (which you log below)."
            detail={
              "Sedentary\n" +
              "  • Desk job, drive to work, minimal walking\n" +
              "  • Under 5,000 steps/day\n" +
              "  • Evening is mostly screen-based\n\n" +
              "Light\n" +
              "  • Some walking during the day, 5,000-7,000 steps\n" +
              "  • Might walk to the store, do light chores\n" +
              "  • No structured exercise (that goes in the exercise fields below)\n\n" +
              "Moderate\n" +
              "  • On your feet part of the day — teacher, retail, healthcare\n" +
              "  • 8,000-10,000 steps/day\n\n" +
              "Active\n" +
              "  • Physical job — construction, farming, warehouse\n" +
              "  • Or very active daily life, 10,000+ steps"
            }
          />
        </span>
        <select
          value={lifestyleActivity}
          onChange={(e) => setLifestyleActivity(e.target.value)}
          disabled={busy}
          style={{ padding: 6, border: "1px solid var(--border)", borderRadius: 6, font: "inherit" }}
        >
          <option value="">(not set)</option>
          {LIFESTYLE_LEVELS.map((a) => (
            <option key={a.value} value={a.value}>
              {a.label}
            </option>
          ))}
        </select>
      </label>

      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
          Exercise hours per week{" "}
          {!initial.exercise_hours_per_week_set && (
            <span className="muted" style={{ fontSize: "0.8rem" }}>
              — using default of 0
            </span>
          )}
          <InfoButton
            label="Exercise hours per week"
            description="Total hours of structured exercise per week — gym sessions, runs, yoga classes, bike rides, etc."
            detail={
              "Count actual exercise time, not including warm-up, changing, or driving.\n\n" +
              "Examples:\n" +
              "  • Two 45-min gym sessions = 1.5 hours\n" +
              "  • Three 30-min runs = 1.5 hours\n" +
              "  • One 60-min yoga class = 1 hour\n" +
              "  • Daily 20-min walks = 2.3 hours\n\n" +
              "If you don't do any structured exercise, set this to 0 — your daily walking and movement are already captured by the lifestyle activity setting above."
            }
          />
        </span>
        <input
          type="number"
          min={0}
          max={40}
          step="0.5"
          value={exerciseHours}
          onChange={(e) => setExerciseHours(e.target.value)}
          placeholder="e.g. 1.5"
          disabled={busy}
          style={{ padding: 6, maxWidth: 160 }}
        />
      </label>

      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
          Exercise intensity{" "}
          {!initial.exercise_intensity_set && (
            <span className="muted" style={{ fontSize: "0.8rem" }}>
              — using default of moderate
            </span>
          )}
          <InfoButton
            label="Exercise intensity"
            description="How hard you push during structured exercise. MET values from the 2024 Adult Compendium of Physical Activities."
            detail={
              "Easy (~3.0 MET): Gentle pace, barely breaks a sweat.\n" +
              "  • Gym: light weights, just going through the motions, long rests\n" +
              "  • Yoga: Hatha, gentle/restorative, Vinyasa\n" +
              "  • Walking: casual pace (2-3 mph)\n" +
              "  • Pilates, light stretching, easy cycling\n\n" +
              "Moderate (~5.0 MET): Working but sustainable — you could hold a conversation.\n" +
              "  • Gym: 8-15 reps with rest between sets, moderate weights\n" +
              "  • Yoga: Power, Hot, Surya Namaskar\n" +
              "  • Walking: brisk pace (3.5-4 mph)\n" +
              "  • Cycling at steady pace, swimming laps, dance fitness\n" +
              "  • Most regular gym-goers are here — this is the most common pick\n\n" +
              "Vigorous (~7.0 MET): Pushing hard, sweating heavily, can't talk.\n" +
              "  • Gym: heavy weights with minimal rest, supersets, circuits\n" +
              "  • Running (6+ mph / 10 min mile), HIIT, Tabata\n" +
              "  • Fast cycling, vigorous swimming\n" +
              "  • Kettlebell circuits, jump rope"
            }
          />
        </span>
        <select
          value={exerciseIntensity}
          onChange={(e) => setExerciseIntensity(e.target.value)}
          disabled={busy}
          style={{ padding: 6, border: "1px solid var(--border)", borderRadius: 6, font: "inherit" }}
        >
          <option value="">(not set)</option>
          {EXERCISE_INTENSITIES.map((a) => (
            <option key={a.value} value={a.value}>
              {a.label}
            </option>
          ))}
        </select>
      </label>

      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <span>
          Timezone{" "}
          {!initial.timezone_set && (
            <span className="muted" style={{ fontSize: "0.8rem" }}>
              — auto-detected on your next visit if left unset
            </span>
          )}
        </span>
        <div style={{ display: "flex", gap: 8 }}>
          <input
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
            placeholder="e.g. Europe/Oslo"
            disabled={busy}
            style={{ padding: 6, flex: 1, minWidth: 0 }}
          />
          <button type="button" onClick={detectTimezone} disabled={busy} style={{ flexShrink: 0 }}>
            Detect
          </button>
        </div>
      </label>

      {err && <div style={{ color: "var(--warning)" }}>{err}</div>}
      {saved && <div style={{ color: "var(--primary)" }}>Saved.</div>}

      <div>
        <button type="submit" disabled={busy}>
          {busy ? "Saving…" : "Save preferences"}
        </button>
      </div>
    </form>
  );
}
