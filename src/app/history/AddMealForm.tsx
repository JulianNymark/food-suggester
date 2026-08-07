"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function AddMealForm() {
  const router = useRouter();
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const text = description.trim();
    if (!text || busy) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch("/api/meals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description: text }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setErr(body?.error?.message ?? `Failed (${res.status})`);
        return;
      }
      setDescription("");
      router.refresh();
    } catch {
      setErr("Network error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <textarea
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        placeholder="e.g. a bowl of chana masala and two chapatis"
        rows={2}
        style={{ width: "100%", padding: 8, border: "1px solid var(--border)", borderRadius: 6, font: "inherit", resize: "vertical" }}
        disabled={busy}
      />
      {err && <div className="muted" style={{ color: "var(--warning)" }}>{err}</div>}
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <button type="submit" disabled={busy || !description.trim()}>
          {busy ? "Logging…" : "Log meal"}
        </button>
        <span className="muted" style={{ fontSize: "0.85rem" }}>
          The agent breaks it into ingredients and looks up nutrition.
        </span>
      </div>
    </form>
  );
}
