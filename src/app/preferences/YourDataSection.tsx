"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/ConfirmDialog";

export function YourDataSection() {
  const router = useRouter();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [logoutEverywhereBusy, setLogoutEverywhereBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function handleDelete() {
    setDeleteBusy(true);
    try {
      const res = await fetch("/api/me", { method: "DELETE" });
      if (res.ok) {
        router.replace("/login");
        return;
      }
      const body = await res.json().catch(() => null);
      setMsg(body?.error?.message ?? "Delete failed.");
    } catch {
      setMsg("Network error.");
    } finally {
      setDeleteBusy(false);
      setConfirmDelete(false);
    }
  }

  async function handleLogoutEverywhere() {
    setLogoutEverywhereBusy(true);
    try {
      const res = await fetch("/api/me/sessions", { method: "DELETE" });
      const body = await res.json().catch(() => null);
      if (res.ok) {
        const n = body?.revoked ?? 0;
        setMsg(n > 0 ? `Signed out of ${n} other device${n === 1 ? "" : "s"}.` : "No other active sessions.");
      } else {
        setMsg(body?.error?.message ?? "Failed.");
      }
    } catch {
      setMsg("Network error.");
    } finally {
      setLogoutEverywhereBusy(false);
    }
  }

  return (
    <section className="card" style={{ marginTop: "1rem" }}>
      <h2>Your data</h2>
      <p className="muted">
        Export everything we store about you as a JSON file, or permanently
        delete your account and all logged meals.
      </p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginTop: "1rem" }}>
        <a href="/api/me/export" className="btn" style={{ textDecoration: "none" }}>
          Export my data
        </a>
        <button
          type="button"
          onClick={handleLogoutEverywhere}
          disabled={logoutEverywhereBusy}
        >
          {logoutEverywhereBusy ? "…" : "Log out everywhere"}
        </button>
        <button
          type="button"
          onClick={() => setConfirmDelete(true)}
          style={{ borderColor: "var(--danger)", color: "var(--danger)" }}
        >
          Delete account
        </button>
      </div>
      {msg && <p className="muted" style={{ marginTop: "0.75rem" }}>{msg}</p>}
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete your account?"
        description={"This permanently deletes your account and all logged meals. This cannot be undone.\n\nYour username, preferences, meal history, and chat history will be removed. Shared data (ingredients, nutrients) is not affected."}
        confirmLabel="Delete everything"
        cancelLabel="Cancel"
        destructive
        busy={deleteBusy}
        onConfirm={handleDelete}
      />
    </section>
  );
}
