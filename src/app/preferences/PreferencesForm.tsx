"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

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
  { value: "light", label: "Light (normal lifting, 8-15 reps, full rest)" },
  { value: "moderate", label: "Moderate (squats/deadlifts, explosive effort)" },
  { value: "intense", label: "Intense (vigorous lifting, to failure, bodybuilding)" },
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
        <span>
          Daily lifestyle activity{" "}
          {!initial.lifestyle_activity_set && (
            <span className="muted" style={{ fontSize: "0.8rem" }}>
              — using default of sedentary
            </span>
          )}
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
        <span>
          Exercise hours per week{" "}
          {!initial.exercise_hours_per_week_set && (
            <span className="muted" style={{ fontSize: "0.8rem" }}>
              — using default of 0
            </span>
          )}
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
        <span>
          Exercise intensity{" "}
          {!initial.exercise_intensity_set && (
            <span className="muted" style={{ fontSize: "0.8rem" }}>
              — using default of light
            </span>
          )}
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
