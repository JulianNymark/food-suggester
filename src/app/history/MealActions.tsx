"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type Props = {
  mealId: number;
  description: string;
  eatenAt: string;
  notes: string | null;
};

export function MealActions({ mealId, description, eatenAt, notes }: Props) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [desc, setDesc] = useState(description);
  const [eaten, setEaten] = useState(eatenAt.slice(0, 16));
  const [note, setNote] = useState(notes ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/meals/${mealId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          description: desc.trim() || description,
          eaten_at: eaten ? new Date(eaten).toISOString() : undefined,
          notes: note || null,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setErr(body?.error?.message ?? `Failed (${res.status})`);
        return;
      }
      setEditing(false);
      router.refresh();
    } catch {
      setErr("Network error");
    } finally {
      setBusy(false);
    }
  }

  async function del() {
    if (!confirm(`Delete "${description}"? This can't be undone.`)) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/meals/${mealId}`, { method: "DELETE" });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setErr(body?.error?.message ?? `Failed (${res.status})`);
        return;
      }
      router.refresh();
    } catch {
      setErr("Network error");
    } finally {
      setBusy(false);
    }
  }

  if (editing) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
        <label style={{ fontSize: "0.85rem" }}>
          Description
          <input
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            style={{ width: "100%", marginTop: 2 }}
            disabled={busy}
          />
        </label>
        <label style={{ fontSize: "0.85rem" }}>
          Eaten at
          <input
            type="datetime-local"
            value={eaten}
            onChange={(e) => setEaten(e.target.value)}
            style={{ marginTop: 2 }}
            disabled={busy}
          />
        </label>
        <label style={{ fontSize: "0.85rem" }}>
          Notes
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="(optional)"
            style={{ width: "100%", marginTop: 2 }}
            disabled={busy}
          />
        </label>
        {err && <div style={{ color: "var(--warning)" }}>{err}</div>}
        <div style={{ display: "flex", gap: 6 }}>
          <button type="button" onClick={save} disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
          <button
            type="button"
            onClick={() => setEditing(false)}
            disabled={busy}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
      <button type="button" onClick={() => setEditing(true)} disabled={busy}>
        Edit
      </button>
      <button type="button" onClick={del} disabled={busy}>
        Delete
      </button>
      {err && <span style={{ color: "var(--warning)" }}>{err}</span>}
    </div>
  );
}
