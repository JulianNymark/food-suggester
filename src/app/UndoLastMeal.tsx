"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/ConfirmDialog";

export function UndoLastMeal({ mealId, description }: { mealId: number; description: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [confirmUndo, setConfirmUndo] = useState(false);

  async function undo() {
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
      setConfirmUndo(false);
    }
  }

  return (
    <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
      <button
        type="button"
        onClick={() => setConfirmUndo(true)}
        disabled={busy}
        className="link-btn"
        style={{ fontSize: "0.85rem" }}
      >
        {busy ? "undoing…" : "undo last"}
      </button>
      {err && <span style={{ color: "var(--warning)", fontSize: "0.8rem" }}>{err}</span>}
      <ConfirmDialog
        open={confirmUndo}
        onOpenChange={setConfirmUndo}
        title={`Undo "${description}"?`}
        description="Deletes the meal and its items."
        confirmLabel="Undo"
        cancelLabel="Cancel"
        destructive
        busy={busy}
        onConfirm={undo}
      />
    </span>
  );
}
