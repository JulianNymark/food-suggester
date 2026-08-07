"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function UndoLastMeal({ mealId, description }: { mealId: number; description: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function undo() {
    if (!confirm(`Undo "${description}"? Deletes the meal and its items.`)) return;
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

  return (
    <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
      <button
        type="button"
        onClick={undo}
        disabled={busy}
        className="link-btn"
        style={{ fontSize: "0.85rem" }}
      >
        {busy ? "undoing…" : "undo last"}
      </button>
      {err && <span style={{ color: "var(--warning)", fontSize: "0.8rem" }}>{err}</span>}
    </span>
  );
}
