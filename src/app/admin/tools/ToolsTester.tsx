"use client";

import { useState, useMemo } from "react";
import { ResultView } from "./ResultView";
import { ObjectFields, cleanArgs, type JsonSchema } from "./SchemaForm";

type ToolSchema = {
  name: string;
  description: string;
  parameters: JsonSchema;
};

export function ToolsTester({ tools }: { tools: ToolSchema[] }) {
  const [selected, setSelected] = useState<string>("");
  const [args, setArgs] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<
    | { ok: boolean; tool: string; args: Record<string, unknown>; result: unknown }
    | null
  >(null);
  const [error, setError] = useState<string | null>(null);

  const tool = useMemo(
    () => tools.find((t) => t.name === selected) ?? null,
    [tools, selected],
  );

  const selectTool = (name: string) => {
    setSelected(name);
    setArgs({});
    setResult(null);
    setError(null);
  };

  const run = async () => {
    if (!tool) return;
    setLoading(true);
    setError(null);
    try {
      const cleaned = cleanArgs(args) ?? {};
      const res = await fetch("/api/admin/tools/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tool: tool.name, args: cleaned }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(
          body?.error?.message ?? `HTTP ${res.status}`,
        );
        setResult(null);
      } else {
        setResult(body);
      }
    } catch (e) {
      setError((e as Error).message ?? "Network error");
      setResult(null);
    } finally {
      setLoading(false);
    }
  };

  const props = tool?.parameters?.properties ?? {};
  const requiredSet = new Set(tool?.parameters?.required ?? []);
  const hasFields = Object.keys(props).length > 0;

  return (
    <div>
      {/* Tool selector */}
      <label style={{ fontSize: "0.8rem", fontWeight: 500, marginBottom: 2, display: "block" }}>
        Tool
      </label>
      <select
        value={selected}
        onChange={(e) => selectTool(e.target.value)}
        style={{
          width: "100%",
          padding: "6px 8px",
          fontSize: "0.85rem",
          borderRadius: 4,
          border: "1px solid var(--border)",
          background: "transparent",
          color: "var(--foreground)",
          marginBottom: 8,
        }}
      >
        <option value="">— Select a tool —</option>
        {tools.map((t) => (
          <option key={t.name} value={t.name}>
            {t.name}
          </option>
        ))}
      </select>

      {/* Description */}
      {tool && (
        <p style={{ fontSize: "0.78rem", lineHeight: 1.5, marginBottom: 12, color: "var(--muted)" }}>
          {tool.description}
        </p>
      )}

      {/* Form */}
      {tool && hasFields && (
        <ObjectFields
          schema={tool.parameters}
          value={args}
          onChange={(v) => setArgs((v as Record<string, unknown>) ?? {})}
        />
      )}
      {tool && !hasFields && (
        <p className="muted" style={{ fontSize: "0.8rem", marginBottom: 12 }}>
          No parameters.
        </p>
      )}

      {/* Run button */}
      {tool && (
        <button
          type="button"
          onClick={run}
          disabled={loading}
          style={{
            padding: "6px 16px",
            fontSize: "0.85rem",
            fontWeight: 600,
            background: loading ? "var(--muted)" : "var(--primary)",
            color: "var(--primary-foreground)",
            border: "none",
            borderRadius: 4,
            cursor: loading ? "default" : "pointer",
          }}
        >
          {loading ? "Running..." : "Run tool"}
        </button>
      )}

      {/* Error */}
      {error && (
        <div
          style={{
            marginTop: 12,
            padding: "8px 10px",
            borderRadius: 6,
            background: "oklch(0.9 0.1 25)",
            color: "oklch(0.35 0.15 25)",
            fontSize: "0.82rem",
            overflowWrap: "anywhere",
          }}
        >
          {error}
        </div>
      )}

      {/* Result */}
      {result && (
        <ResultView
          ok={result.ok}
          tool={result.tool}
          args={result.args}
          result={result.result}
        />
      )}
    </div>
  );
}
