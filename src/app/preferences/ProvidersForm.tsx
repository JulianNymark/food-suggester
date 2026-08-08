"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";
import { cn } from "@/lib/utils";

type Provider = {
  tag: string;
  name: string;
  throughput: number | null;
  throughput_snapshot: boolean;
  latency: number | null;
  uptime_30d: number | null;
  zero_retention: boolean;
  trains_on_prompts: boolean;
  country_iso: string | null;
  country_name: string | null;
  flag: string | null;
  terms_url: string | null;
  privacy_url: string | null;
};

type SortKey = "name" | "throughput" | "latency" | "uptime" | "region" | "retention";
type SortDir = "asc" | "desc";

const COLUMNS: { key: SortKey; label: string; align?: "right" }[] = [
  { key: "name", label: "Provider" },
  { key: "throughput", label: "Throughput", align: "right" },
  { key: "latency", label: "Latency", align: "right" },
  { key: "uptime", label: "Uptime", align: "right" },
  { key: "region", label: "Region" },
  { key: "retention", label: "Retention" },
];

// Pull the sort value out of a row. Nulls sort last regardless of direction.
function sortValue(p: Provider, key: SortKey): number | string {
  switch (key) {
    case "name":
      return p.name.toLowerCase();
    case "throughput":
      return p.throughput ?? -Infinity;
    case "latency":
      return p.latency ?? Infinity;
    case "uptime":
      return p.uptime_30d ?? -Infinity;
    case "region":
      return (p.country_name ?? p.country_iso ?? "zzz").toLowerCase();
    case "retention":
      // zero retention (true) ranks above "may retain" (false) on desc.
      return p.zero_retention ? 1 : 0;
  }
}

export function ProvidersForm({ initialTags }: { initialTags: string[] | null }) {
  const [providers, setProviders] = useState<Provider[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set(initialTags ?? []));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>("throughput");
  const [sortDir, setSortDir] = useState<SortDir>("desc");

  useEffect(() => {
    let cancelled = false;
    fetch("/api/providers")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((body: { providers: Provider[] }) => {
        if (cancelled) return;
        setProviders(body.providers);
        // Drop any saved tags that are no longer eligible (provider retired etc).
        const valid = new Set(body.providers.map((p) => p.tag));
        setSelected((prev) => {
          const next = new Set([...prev].filter((t) => valid.has(t)));
          return next.size === prev.size ? prev : next;
        });
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function toggleSort(key: SortKey) {
    if (key === sortKey) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      // Sensible default direction per column: higher-is-better metrics desc,
      // text/latency asc.
      setSortDir(key === "name" || key === "region" || key === "latency" ? "asc" : "desc");
    }
  }

  const sorted = useMemo(() => {
    if (!providers) return [];
    const dir = sortDir === "asc" ? 1 : -1;
    return [...providers].sort((a, b) => {
      const av = sortValue(a, sortKey);
      const bv = sortValue(b, sortKey);
      // Nulls (sentinels ±Infinity) always sink to the bottom.
      if (av === Infinity || av === -Infinity) return 1;
      if (bv === Infinity || bv === -Infinity) return -1;
      if (av < bv) return -1 * dir;
      if (av > bv) return 1 * dir;
      return 0;
    });
  }, [providers, sortKey, sortDir]);

  function toggleProvider(tag: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(tag)) next.delete(tag);
      else next.add(tag);
      return next;
    });
  }

  async function save() {
    setBusy(true);
    setErr(null);
    setSaved(false);
    try {
      const tags = [...selected];
      const res = await fetch("/api/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider_tags: tags.length > 0 ? tags : null }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setErr(body?.error?.message ?? `Failed (${res.status})`);
        return;
      }
      setSaved(true);
    } catch {
      setErr("Network error");
    } finally {
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <p className="text-sm text-muted-foreground">
        Couldn't load the provider list right now. Your messages still work —
        OpenRouter will pick a provider automatically.
      </p>
    );
  }

  if (!providers) {
    return <p className="text-sm text-muted-foreground">Loading providers…</p>;
  }

  if (providers.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No eligible providers available right now. OpenRouter will pick one
        automatically.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        Pick which OpenRouter providers may process your messages. The
        <strong> Retention</strong> column shows whether each one keeps your
        data after the request. Throughput and latency are a point-in-time
        snapshot, not a live figure. Leave all unchecked to let OpenRouter
        choose. Click a column header to sort.
      </p>

      <div className="overflow-x-auto" style={{ WebkitOverflowScrolling: "touch" }}>
        <table className="w-full border-collapse text-sm" style={{ minWidth: 560 }}>
          <thead>
            <tr className="border-b border-border">
              <th className="py-2 px-2 text-left font-semibold w-10" scope="col">
                <span className="sr-only">Use</span>
              </th>
              {COLUMNS.map((col) => {
                const active = sortKey === col.key;
                return (
                  <th
                    key={col.key}
                    scope="col"
                    className={cn(
                      "py-2 px-2 font-semibold",
                      col.align === "right" ? "text-right" : "text-left",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => toggleSort(col.key)}
                      className={cn(
                        "inline-flex items-center gap-1 rounded px-1 -mx-1 transition-colors",
                        "hover:text-foreground",
                        active ? "text-foreground" : "text-muted-foreground",
                        col.align === "right" && "flex-row-reverse",
                      )}
                      aria-label={`Sort by ${col.label}`}
                    >
                      {col.label}
                      {active ? (
                        sortDir === "asc" ? (
                          <ArrowUp className="h-3.5 w-3.5" />
                        ) : (
                          <ArrowDown className="h-3.5 w-3.5" />
                        )
                      ) : (
                        <ChevronsUpDown className="h-3.5 w-3.5 opacity-50" />
                      )}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {sorted.map((p) => {
              const checked = selected.has(p.tag);
              return (
                <tr key={p.tag} className="border-b border-border last:border-0">
                  <td className="py-2 px-2">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleProvider(p.tag)}
                      disabled={busy}
                      aria-label={`Use ${p.tag}`}
                    />
                  </td>
                  <td className="py-2 px-2">
                    <div className="font-medium">{p.name}</div>
                    <div className="text-xs text-muted-foreground">{p.tag}</div>
                  </td>
                  <td className="py-2 px-2 text-right">
                    {p.throughput != null ? (
                      <span
                        title={
                          p.throughput_snapshot
                            ? "Scraped snapshot (live API value unavailable)"
                            : "Live tokens/sec (last 30 min)"
                        }
                      >
                        {Math.round(p.throughput)} tps
                      </span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="py-2 px-2 text-right text-muted-foreground">
                    {p.latency != null ? `${p.latency.toFixed(2)}s` : "—"}
                  </td>
                  <td className="py-2 px-2 text-right text-muted-foreground">
                    {p.uptime_30d != null ? `${p.uptime_30d.toFixed(1)}%` : "—"}
                  </td>
                  <td className="py-2 px-2">
                    {p.flag ? (
                      <span
                        title={p.country_name ?? p.country_iso ?? "Unknown"}
                        className="text-xl leading-none"
                      >
                        {p.flag}
                      </span>
                    ) : (
                      <span className="text-muted-foreground" title="Unknown region">
                        ?
                      </span>
                    )}
                  </td>
                  <td className="py-2 px-2">
                    {p.zero_retention ? (
                      <span
                        title="Provider certifies it does not store your prompts or completions after the request completes."
                        className="font-medium text-primary"
                      >
                        Zero retention
                      </span>
                    ) : (
                      <span
                        title="Provider may retain prompts/completions according to its own policy."
                        className="text-muted-foreground"
                      >
                        May retain
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {err && <div style={{ color: "var(--warning)" }}>{err}</div>}
      {saved && <div style={{ color: "var(--primary)" }}>Saved.</div>}

      <div>
        <button type="button" onClick={save} disabled={busy}>
          {busy ? "Saving…" : "Save provider selection"}
        </button>
      </div>
    </div>
  );
}
