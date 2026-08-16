"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { formatRelativeTime } from "@/lib/time";

type User = { public_id: string; username: string; is_admin: boolean; created_at: string; last_seen_at: string | null };

export default function AdminActions({
  mePublicId,
  registrationOpen,
  maxUsers,
  userCount,
  users,
}: {
  mePublicId: string;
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
  const [pwDrafts, setPwDrafts] = useState<Record<string, string>>({});
  const [delTarget, setDelTarget] = useState<{ public_id: string; username: string } | null>(null);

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

  async function setAdmin(publicId: string, makeAdmin: boolean) {
    const res = await fetch(`/api/admin/users/${publicId}`, {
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

  async function setPassword(publicId: string) {
    const password = pwDrafts[publicId] ?? "";
    if (password.length < 4) {
      setMsg("Password must be at least 4 characters.");
      return;
    }
    const res = await fetch(`/api/admin/users/${publicId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    if (res.ok) {
      setPwDrafts((d) => ({ ...d, [publicId]: "" }));
      setMsg(null);
      router.refresh();
    } else {
      const b = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      setMsg(b?.error?.message ?? "Failed to set password.");
    }
  }

  async function delUser() {
    if (!delTarget) return;
    const res = await fetch(`/api/admin/users/${delTarget.public_id}`, {
      method: "DELETE",
    });
    if (res.ok) router.refresh();
    else setMsg("Delete failed.");
    setDelTarget(null);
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
        <form onSubmit={saveMaxUsers} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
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
              key={u.public_id}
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
                <strong style={{ fontSize: "1rem" }}>{u.username}</strong>
                <span className="muted">{u.is_admin ? "admin" : "user"}</span>
                <span className="muted" style={{ fontSize: "0.82rem" }}>
                  joined {u.created_at}
                </span>
                <span className="muted" style={{ fontSize: "0.82rem" }}>
                  {u.last_seen_at ? `last seen ${formatRelativeTime(u.last_seen_at)}` : "never signed in"}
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
                  onClick={() => setAdmin(u.public_id, !u.is_admin)}
                  disabled={u.public_id === mePublicId}
                >
                  {u.is_admin ? "Demote" : "Promote"}
                </button>
                <input
                  type="password"
                  placeholder="new password"
                  value={pwDrafts[u.public_id] ?? ""}
                  onChange={(e) =>
                    setPwDrafts((d) => ({ ...d, [u.public_id]: e.target.value }))
                  }
                  style={{ width: 200, flexGrow: 1, maxWidth: 320 }}
                />
                <button onClick={() => setPassword(u.public_id)}>Set password</button>
                <button
                  onClick={() => setDelTarget({ public_id: u.public_id, username: u.username })}
                  disabled={u.public_id === mePublicId}
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
        {msg && <div style={{ color: "crimson", marginTop: 8 }}>{msg}</div>}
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
    </>
  );
}
