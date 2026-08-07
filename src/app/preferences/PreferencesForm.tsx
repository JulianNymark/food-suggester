"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type Prefs = {
  diet: string | null;
  allergies: string | null;
  quick_easy: boolean;
  disliked_ingredients: string | null;
  notes: string | null;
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

export function PreferencesForm({ initial }: { initial: Prefs }) {
  const router = useRouter();
  const [diet, setDiet] = useState(initial.diet ?? "");
  const [allergies, setAllergies] = useState(initial.allergies ?? "");
  const [quickEasy, setQuickEasy] = useState(initial.quick_easy);
  const [dislikes, setDislikes] = useState(initial.disliked_ingredients ?? "");
  const [notes, setNotes] = useState(initial.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setSaved(false);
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
