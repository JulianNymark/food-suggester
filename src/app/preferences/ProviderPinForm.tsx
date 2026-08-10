"use client";

import { useState } from "react";

type EndpointInfo = {
  tag: string;
  providerName: string;
  quantization: string;
  promptPricePerM: number;
  completionPricePerM: number;
  zeroRetention: boolean;
  trainsOnPrompts: boolean;
  countryName: string | null;
  uptime30d: number | null;
};

type ModelInfo = {
  slug: string;
  name: string;
  endpoints: EndpointInfo[];
};

export function ProviderPinForm({
  initialSlug,
  initialEndpoint,
  initialModelInfo,
}: {
  initialSlug: string | null;
  initialEndpoint: string | null;
  initialModelInfo: ModelInfo | null;
}) {
  const [slug, setSlug] = useState(initialSlug ?? "");
  const [endpoint, setEndpoint] = useState<string | null>(initialEndpoint ?? null);
  const [savedSlug, setSavedSlug] = useState(initialSlug);
  const [savedEndpoint, setSavedEndpoint] = useState(initialEndpoint ?? null);
  const [modelInfo, setModelInfo] = useState<ModelInfo | null>(initialModelInfo);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  // Show endpoint radios only when the slug input matches the saved slug —
  // otherwise the endpoints belong to a different (not-yet-saved) model.
  const slugMatchesSaved = slug.trim() === (savedSlug ?? "");
  const dirty =
    slug.trim() !== (savedSlug ?? "") || endpoint !== (savedEndpoint ?? null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setSaved(false);
    const trimmed = slug.trim();
    try {
      const res = await fetch("/api/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pinned_model: trimmed.length > 0 ? trimmed : null,
          pinned_endpoint: trimmed.length > 0 ? endpoint : null,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setErr(body?.error?.message ?? `Failed (${res.status})`);
        if (body?.modelInfo) setModelInfo(body.modelInfo);
        return;
      }
      setSavedSlug(body.preferences?.pinned_model ?? null);
      setSavedEndpoint(body.preferences?.pinned_endpoint ?? null);
      setModelInfo(body.modelInfo ?? null);
      setSaved(true);
    } catch {
      setErr("Network error");
    } finally {
      setBusy(false);
    }
  }

  async function clearPin() {
    setBusy(true);
    setErr(null);
    setSaved(false);
    try {
      const res = await fetch("/api/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pinned_model: null, pinned_endpoint: null }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setErr(body?.error?.message ?? `Failed (${res.status})`);
        return;
      }
      setSlug("");
      setEndpoint(null);
      setSavedSlug(null);
      setSavedEndpoint(null);
      setModelInfo(null);
      setSaved(true);
    } catch {
      setErr("Network error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-3">
      <label className="text-sm font-medium" htmlFor="model-slug">
        Pin to a specific model (optional)
      </label>
      <div className="flex gap-2">
        <input
          id="model-slug"
          type="text"
          value={slug}
          onChange={(e) => {
            setSlug(e.target.value);
            setSaved(false);
          }}
          placeholder="e.g. openai/gpt-5-mini"
          disabled={busy}
          className="flex-1 rounded border border-border px-3 py-1.5 text-sm"
          style={{ background: "var(--background)" }}
        />
        <button type="submit" disabled={busy || !slug.trim()}>
          {busy ? "Saving…" : "Save"}
        </button>
        {savedSlug && (
          <button type="button" onClick={clearPin} disabled={busy}>
            Clear
          </button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Copy the model slug from{" "}
        <a
          href="https://openrouter.ai/models"
          target="_blank"
          rel="noopener noreferrer"
        >
          openrouter.ai/models
        </a>
        .
      </p>

      {savedSlug && modelInfo && slugMatchesSaved && (
        <div className="rounded border border-border p-3 text-sm">
          <div className="font-medium">
            Pinned: <code>{savedSlug}</code>
          </div>
          <div className="text-xs text-muted-foreground mt-0.5">{modelInfo.name}</div>

          <div className="mt-3">
            <div className="text-xs font-medium mb-1">Provider endpoint</div>
            <div className="flex flex-col gap-1">
              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <input
                  type="radio"
                  name="endpoint"
                  checked={endpoint == null}
                  onChange={() => {
                    setEndpoint(null);
                    setSaved(false);
                  }}
                  disabled={busy}
                />
                <span className="font-medium">Cheapest (auto)</span>
                <span className="text-muted-foreground">— OpenRouter picks the cheapest provider each request</span>
              </label>
              {modelInfo.endpoints.map((ep) => (
                <label key={ep.tag} className="flex items-start gap-2 text-xs cursor-pointer">
                  <input
                    type="radio"
                    name="endpoint"
                    checked={endpoint === ep.tag}
                    onChange={() => {
                      setEndpoint(ep.tag);
                      setSaved(false);
                    }}
                    disabled={busy}
                    className="mt-0.5"
                  />
                  <div className="flex flex-col">
                    <span className="font-medium">{ep.providerName} <span className="text-muted-foreground font-normal">({ep.tag})</span></span>
                    <span className="text-muted-foreground">
                      ${ep.promptPricePerM.toFixed(2)}/M in · ${ep.completionPricePerM.toFixed(2)}/M out · {ep.quantization}
                    </span>
                    <span className="text-muted-foreground">
                      {ep.zeroRetention ? "Zero retention" : "May retain"} · {ep.trainsOnPrompts ? "Trains on prompts" : "No training"}
                      {ep.countryName ? ` · ${ep.countryName}` : ""}
                      {ep.uptime30d != null ? ` · ${ep.uptime30d.toFixed(1)}% uptime` : ""}
                    </span>
                  </div>
                </label>
              ))}
            </div>
          </div>
        </div>
      )}

      {savedSlug && modelInfo && !slugMatchesSaved && (
        <p className="text-xs text-muted-foreground">
          Save the new slug to see its available provider endpoints.
        </p>
      )}

      {dirty && !saved && (
        <p className="text-xs" style={{ color: "var(--warning)" }}>
          Unsaved changes — press Save to commit.
        </p>
      )}
      {err && <div style={{ color: "var(--warning)" }}>{err}</div>}
      {saved && !err && !dirty && (
        <div style={{ color: "var(--primary)" }}>Saved.</div>
      )}
    </form>
  );
}
