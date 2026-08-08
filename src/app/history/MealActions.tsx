"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/ConfirmDialog";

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
  const [confirmDel, setConfirmDel] = useState(false);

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
      setConfirmDel(false);
    }
  }

  return (
    <>
      <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
        <button
          type="button"
          onClick={() => setEditing(true)}
          disabled={busy}
          style={{ padding: "2px 10px", fontSize: "0.8rem" }}
        >
          Edit
        </button>
        <button
          type="button"
          onClick={() => setConfirmDel(true)}
          disabled={busy}
          style={{ padding: "2px 10px", fontSize: "0.8rem" }}
        >
          Delete
        </button>
        {err && <span style={{ color: "var(--warning)", fontSize: "0.8rem" }}>{err}</span>}
      </div>
      <ConfirmDialog
        open={confirmDel}
        onOpenChange={setConfirmDel}
        title={`Delete "${description}"?`}
        description="This can't be undone."
        confirmLabel="Delete"
        cancelLabel="Cancel"
        destructive
        busy={busy}
        onConfirm={del}
      />
      {editing && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 10, padding: "0.75rem", background: "var(--background)", borderRadius: 8, border: "1px solid var(--border)", minWidth: "min(320px, 100%)" }}>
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
      )}
    </>
  );
}
