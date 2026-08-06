"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

export default function LoginPage() {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const res = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    setBusy(false);
    if (res.ok) {
      router.push("/");
      router.refresh();
      return;
    }
    const body = (await res.json().catch(() => null)) as
      | { error?: { message?: string } }
      | null;
    setErr(body?.error?.message ?? "Login failed.");
  }

  return (
    <main className="site-main">
      <section className="card" style={{ maxWidth: 380 }}>
        <h1>Log in</h1>
        <form onSubmit={submit}>
          <label>
            <div>Username</div>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              required
              style={{ width: "100%", marginBottom: 8 }}
            />
          </label>
          <label>
            <div>Password</div>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
              style={{ width: "100%", marginBottom: 12 }}
            />
          </label>
          <button disabled={busy}>{busy ? "..." : "Log in"}</button>
          {err && <div style={{ color: "crimson", marginTop: 8 }}>{err}</div>}
        </form>
        <p className="muted" style={{ marginTop: 12 }}>
          No account? <Link href="/register">Register</Link>
        </p>
      </section>
    </main>
  );
}
