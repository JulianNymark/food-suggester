"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/ConfirmDialog";

type User = { id: number; username: string; is_admin: boolean; created_at: string };

export default function AdminActions({
  meId,
  registrationOpen,
  maxUsers,
  userCount,
  users,
}: {
  meId: number;
  registrationOpen: boolean;
  maxUsers: number;
  userCount: number;
  users: User[];
}) {
  const router = useRouter();
  const [regOpen, setRegOpen] = useState(registrationOpen);
  const [maxU, setMaxU] = useState(String(maxUsers));
  const [newU, setNewU] = useState("");
  const [newP, setNewP] = useState("");
  const [newAdmin, setNewAdmin] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [pwDrafts, setPwDrafts] = useState<Record<number, string>>({});
  const [delTarget, setDelTarget] = useState<{ id: number; username: string } | null>(null);
  const [wipeOpen, setWipeOpen] = useState(false);
  const [wiping, setWiping] = useState(false);

  async function toggleReg() {
    const next = !regOpen;
    setRegOpen(next);
    const res = await fetch("/api/admin/registration", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ registration_open: next }),
    });
    if (!res.ok) {
      setRegOpen(!next);
      setMsg("Failed to toggle registration.");
    }
  }

  async function saveMaxUsers(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch("/api/admin/registration", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ max_users: Number(maxU) }),
    });
    if (res.ok) setMsg(null);
    else setMsg("Failed to set max users.");
  }

  async function createUser(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch("/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: newU, password: newP, is_admin: newAdmin }),
    });
    if (res.ok) {
      setNewU("");
      setNewP("");
      setNewAdmin(false);
      setMsg(null);
      router.refresh();
    } else {
      const b = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      setMsg(b?.error?.message ?? "Failed to create user.");
    }
  }

  async function setAdmin(id: number, makeAdmin: boolean) {
    const res = await fetch(`/api/admin/users/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ is_admin: makeAdmin }),
    });
    if (res.ok) router.refresh();
    else {
      const b = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      setMsg(b?.error?.message ?? "Failed.");
    }
  }

  async function setPassword(id: number) {
    const password = pwDrafts[id] ?? "";
    if (password.length < 4) {
      setMsg("Password must be at least 4 characters.");
      return;
    }
    const res = await fetch(`/api/admin/users/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    if (res.ok) {
      setPwDrafts((d) => ({ ...d, [id]: "" }));
      setMsg(null);
      router.refresh();
    } else {
      const b = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      setMsg(b?.error?.message ?? "Failed to set password.");
    }
  }

  async function delUser() {
    if (!delTarget) return;
    const res = await fetch(`/api/admin/users/${delTarget.id}`, {
      method: "DELETE",
    });
    if (res.ok) router.refresh();
    else setMsg("Delete failed.");
    setDelTarget(null);
  }

  async function wipeDb() {
    setWiping(true);
    const res = await fetch("/api/admin/wipe-db", { method: "POST" });
    setWiping(false);
    setWipeOpen(false);
    if (res.ok) {
      // Session cookie is now stale (user row gone) — send to login.
      router.replace("/login");
    } else {
      setMsg("Wipe failed.");
    }
  }

  return (
    <>
      <section className="card" style={{ marginBottom: 12 }}>
        <h1>Admin</h1>
        <label style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 12 }}>
          <input
            type="checkbox"
            checked={regOpen}
            onChange={toggleReg}
          />
          Registration open (new users can self-register)
        </label>
        <form onSubmit={saveMaxUsers} style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <span>Max users:</span>
          <input
            type="number"
            min={1}
            value={maxU}
            onChange={(e) => setMaxU(e.target.value)}
            style={{ width: 80 }}
          />
          <button>Save</button>
          <span className="muted">{userCount} / {maxU} accounts</span>
        </form>
      </section>

      <section className="card" style={{ marginBottom: 12 }}>
        <h2>Create user</h2>
        <form onSubmit={createUser} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input
            placeholder="username"
            value={newU}
            onChange={(e) => setNewU(e.target.value)}
            required
          />
          <input
            placeholder="password"
            type="password"
            value={newP}
            onChange={(e) => setNewP(e.target.value)}
            required
          />
          <label style={{ display: "flex", gap: 4, alignItems: "center" }}>
            <input
              type="checkbox"
              checked={newAdmin}
              onChange={(e) => setNewAdmin(e.target.checked)}
            />
            admin
          </label>
          <button>Create</button>
        </form>
      </section>

      <section className="card">
        <h2>Users ({users.length})</h2>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {users.map((u) => (
            <div
              key={u.id}
              style={{
                border: "1px solid var(--border)",
                borderRadius: 8,
                padding: "10px 12px",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <div
                style={{
                  display: "flex",
                  gap: 16,
                  alignItems: "baseline",
                  flexWrap: "wrap",
                  fontSize: "0.95rem",
                }}
              >
                <span style={{ color: "var(--muted)", minWidth: 28 }}>#{u.id}</span>
                <strong style={{ fontSize: "1rem" }}>{u.username}</strong>
                <span className="muted">{u.is_admin ? "admin" : "user"}</span>
                <span className="muted" style={{ fontSize: "0.82rem" }}>
                  {u.created_at}
                </span>
              </div>
              <div
                style={{
                  display: "flex",
                  gap: 8,
                  alignItems: "center",
                  flexWrap: "wrap",
                }}
              >
                <button
                  onClick={() => setAdmin(u.id, !u.is_admin)}
                  disabled={u.id === meId}
                >
                  {u.is_admin ? "Demote" : "Promote"}
                </button>
                <input
                  type="password"
                  placeholder="new password"
                  value={pwDrafts[u.id] ?? ""}
                  onChange={(e) =>
                    setPwDrafts((d) => ({ ...d, [u.id]: e.target.value }))
                  }
                  style={{ width: 200, flexGrow: 1, maxWidth: 320 }}
                />
                <button onClick={() => setPassword(u.id)}>Set password</button>
                <button
                  onClick={() => setDelTarget({ id: u.id, username: u.username })}
                  disabled={u.id === meId}
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
        {msg && <div style={{ color: "crimson", marginTop: 8 }}>{msg}</div>}
      </section>

      <section
        className="card"
        style={{
          marginTop: 12,
          borderColor: "var(--danger)",
          borderWidth: 1,
        }}
      >
        <h2 style={{ color: "var(--danger)" }}>Danger zone</h2>
        <p className="muted" style={{ marginBottom: 12 }}>
          Wipe the entire SQLite database (all users, meals, ingredients,
          settings). The schema is re-created empty on the next request. You
          will be logged out — your account stops existing.
        </p>
        <button
          onClick={() => setWipeOpen(true)}
          style={{
            borderColor: "var(--danger)",
            color: "var(--danger)",
            fontWeight: 600,
          }}
        >
          Wipe database
        </button>
      </section>

      <ConfirmDialog
        open={delTarget !== null}
        onOpenChange={(o) => !o && setDelTarget(null)}
        title={delTarget ? `Delete user "${delTarget.username}"?` : ""}
        description="This removes their meals too."
        confirmLabel="Delete"
        cancelLabel="Cancel"
        destructive
        onConfirm={delUser}
      />
      <ConfirmDialog
        open={wipeOpen}
        onOpenChange={setWipeOpen}
        title="Wipe the entire database?"
        description={
          "This will PERMANENTLY DELETE the entire database — all users, meals, " +
          "ingredients, settings, everything. The schema is re-created empty on " +
          "next request.\n\nYou will be logged out (your user row vanishes)."
        }
        confirmLabel="Wipe database"
        cancelLabel="Cancel"
        destructive
        busy={wiping}
        onConfirm={wipeDb}
        requireText={{ label: 'Type "wipe" to confirm:', match: "wipe" }}
      />
    </>
  );
}
