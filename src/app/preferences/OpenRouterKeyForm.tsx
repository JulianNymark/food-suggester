"use client";

import { useState } from "react";

export function OpenRouterKeyForm({ initialSet }: { initialSet: boolean }) {
  const [set, setSet] = useState(initialSet);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [showKey, setShowKey] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = value.trim();
    if (!trimmed) return;
    setBusy(true);
    setErr(null);
    setSaved(false);
    try {
      const res = await fetch("/api/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ openrouter_token: trimmed }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setErr(body?.error?.message ?? `Failed (${res.status})`);
        return;
      }
      setSet(true);
      setValue("");
      setSaved(true);
    } catch {
      setErr("Network error");
    } finally {
      setBusy(false);
    }
  }

  async function clear() {
    setBusy(true);
    setErr(null);
    setSaved(false);
    try {
      const res = await fetch("/api/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ openrouter_token: null }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setErr(body?.error?.message ?? `Failed (${res.status})`);
        return;
      }
      setSet(false);
      setValue("");
      setSaved(true);
    } catch {
      setErr("Network error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-3">
      <label className="text-sm font-medium" htmlFor="or-key">
        Your own OpenRouter API key (optional)
      </label>
      <p className="text-xs text-muted-foreground">
        The app runs on a shared OpenRouter wallet. When that runs out of
        credits, the agent stops responding. Add your own key here and your
        requests route through <em>your</em> OpenRouter account instead — you
        guarantee yourself tokens and keep using the app. Get one at{" "}
        <a href="https://openrouter.ai/keys" target="_blank" rel="noopener noreferrer">
          openrouter.ai/keys
        </a>{" "}
        and add credits at{" "}
        <a href="https://openrouter.ai/credits" target="_blank" rel="noopener noreferrer">
          openrouter.ai/credits
        </a>.
      </p>
      {set ? (
        <p className="text-xs" style={{ color: "var(--primary)" }}>
          ✓ You&apos;re using your own OpenRouter key.{" "}
          <button type="button" onClick={clear} disabled={busy} className="link-btn" style={{ display: "inline", padding: 0 }}>
            Clear it
          </button>{" "}
          to fall back to the shared wallet.
        </p>
      ) : null}
      <div className="flex gap-2">
        <input
          id="or-key"
          type={showKey ? "text" : "password"}
          value={value}
          onChange={(e) => { setValue(e.target.value); setSaved(false); }}
          placeholder="sk-or-v1-…"
          disabled={busy}
          autoComplete="off"
          className="flex-1 rounded border border-border px-3 py-1.5 text-sm font-mono"
          style={{ background: "var(--background)" }}
        />
        <button type="button" onClick={() => setShowKey((s) => !s)} disabled={busy} className="link-btn">
          {showKey ? "Hide" : "Show"}
        </button>
        <button type="submit" disabled={busy || !value.trim()}>
          {busy ? "Saving…" : "Save"}
        </button>
      </div>
      {err && <div style={{ color: "var(--warning)" }}>{err}</div>}
      {saved && !err && <div style={{ color: "var(--primary)" }}>Saved.</div>}
    </form>
  );
}
