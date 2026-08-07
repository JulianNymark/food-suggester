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

export function PreferencesForm({ initial }: { initial: Prefs }) {
  const router = useRouter();
  const [diet, setDiet] = useState(initial.diet ?? "");
  const [allergies, setAllergies] = useState(initial.allergies ?? "");
  const [quickEasy, setQuickEasy] = useState(initial.quick_easy);
  const [dislikes, setDislikes] = useState(initial.disliked_ingredients ?? "");
  const [notes, setNotes] = useState(initial.notes ?? "");
  const [gender, setGender] = useState(initial.gender ?? "");
  const [weightKg, setWeightKg] = useState(String(initial.weight_kg));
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
        Used to personalize RDIs that scale with body weight (e.g. protein, ~0.8g/kg/day)
        and to make &quot;today&quot; match your local day instead of UTC.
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
            style={{ padding: 6, flex: 1 }}
          />
          <button type="button" onClick={detectTimezone} disabled={busy}>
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
