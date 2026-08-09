"use client";

import { useState } from "react";

type ResultViewProps = {
  ok: boolean;
  tool: string;
  args: Record<string, unknown>;
  result: unknown;
};

export function ResultView({ ok, tool, args, result }: ResultViewProps) {
  const [copied, setCopied] = useState<"args" | "result" | null>(null);

  const argsJson = JSON.stringify(args, null, 2);
  const resultJson = JSON.stringify(result, null, 2);

  const copy = (which: "args" | "result", text: string) => {
    navigator.clipboard?.writeText(text);
    setCopied(which);
    setTimeout(() => setCopied(null), 1200);
  };

  return (
    <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span
          style={{
            fontSize: "0.75rem",
            fontWeight: 600,
            padding: "2px 8px",
            borderRadius: 4,
            background: ok ? "oklch(0.85 0.15 145)" : "oklch(0.85 0.15 25)",
            color: ok ? "oklch(0.3 0.1 145)" : "oklch(0.35 0.15 25)",
          }}
        >
          {ok ? "OK" : "ERROR"}
        </span>
        <code style={{ fontSize: "0.85rem" }}>{tool}</code>
      </div>

      <div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 4 }}>
          <span className="muted" style={{ fontSize: "0.8rem" }}>Args used</span>
          <button type="button" onClick={() => copy("args", argsJson)} style={{ fontSize: "0.75rem" }}>
            {copied === "args" ? "Copied" : "Copy"}
          </button>
        </div>
        <pre style={preStyle}>
          <code>{argsJson}</code>
        </pre>
      </div>

      <div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 4 }}>
          <span className="muted" style={{ fontSize: "0.8rem" }}>Result</span>
          <button type="button" onClick={() => copy("result", resultJson)} style={{ fontSize: "0.75rem" }}>
            {copied === "result" ? "Copied" : "Copy"}
          </button>
        </div>
        <pre style={{ ...preStyle, maxHeight: 420, overflow: "auto" }}>
          <code>{resultJson}</code>
        </pre>
      </div>
    </div>
  );
}

const preStyle: React.CSSProperties = {
  background: "var(--card-bg, oklch(0.97 0.003 100))",
  border: "1px solid var(--border)",
  borderRadius: 6,
  padding: "8px 10px",
  fontSize: "0.78rem",
  lineHeight: 1.4,
  overflowWrap: "anywhere",
  margin: 0,
};
