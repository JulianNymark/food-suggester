"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Markdown } from "@/components/Markdown";

type TranscriptEntry = {
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  result: unknown;
};

type Msg = {
  role: "user" | "assistant";
  content: string;
  transcript?: TranscriptEntry[];
};

function summarizeResult(r: unknown): string {
  if (r == null || typeof r !== "object") return String(r);
  const obj = r as Record<string, unknown>;
  if ("error" in obj) {
    const e = obj.error as Record<string, unknown>;
    return `error: ${e.message ?? "unknown"}${e.retry_hint ? ` (hint: ${e.retry_hint})` : ""}`;
  }
  if ("meal" in obj) {
    const m = obj.meal as { description?: string; items?: { ingredient_name: string; grams: number }[] };
    const items = (m.items ?? []).map((i) => `${i.ingredient_name} (${Math.round(i.grams)}g)`).join(", ");
    return `meal "${m.description ?? ""}"${items ? ` — ${items}` : ""}`;
  }
  if ("meals" in obj) return `${(obj.meals as unknown[]).length} meals`;
  if ("ingredients" in obj) return `${(obj.ingredients as unknown[]).length} ingredients`;
  if ("ingredient" in obj) return (obj.ingredient as { name?: string }).name ?? "ingredient";
  if ("summary" in obj) {
    const s = obj.summary as { nutrients: { name: string; pct: number | null }[] };
    return `${s.nutrients.length} nutrients`;
  }
  if ("gaps" in obj) {
    const g = obj.gaps as { name: string; pct: number }[];
    return g.length ? `${g.length} gaps: ${g.map((x) => x.name).join(", ")}` : "no gaps";
  }
  if ("ok" in obj) return "ok";
  if ("total" in obj) return `${obj.total} nutrients (${obj.with_rdi ?? "?"} with RDI)`;
  if ("preferences" in obj) return obj.preferences ? "set" : "none";
  return JSON.stringify(r).slice(0, 120);
}

export function Chat() {
  const router = useRouter();
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const text = input.trim();
    if (!text || busy) return;
    setBusy(true);
    setErr(null);
    setInput("");
    const userMsg: Msg = { role: "user", content: text };
    setMessages((m) => [...m, userMsg]);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setErr(body?.error?.message ?? `Failed (${res.status})`);
        return;
      }
      const assistant: Msg = {
        role: "assistant",
        content: body.reply ?? "(no reply)",
        transcript: body.transcript ?? [],
      };
      setMessages((m) => [...m, assistant]);
      // The agent may have changed DB state (added/edited/deleted meals,
      // looked up ingredients) — refresh server-rendered data on the page.
      router.refresh();
    } catch {
      setErr("Network error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ maxHeight: "55vh", overflowY: "auto", display: "flex", flexDirection: "column", gap: 10 }}>
        {messages.length === 0 && (
          <>
            <p className="muted" style={{ fontSize: "0.9rem", padding: "0.5rem 0" }}>
              Tell it what you ate, ask for meal suggestions, or point out
              something that looks wrong.
            </p>
            <details style={{ marginBottom: "0.5rem" }}>
              <summary className="muted" style={{ cursor: "pointer", fontSize: "0.85rem" }}>
                What can it do?
              </summary>
              <div className="muted" style={{ fontSize: "0.85rem", marginTop: "0.5rem", lineHeight: 1.7, display: "grid", gridTemplateColumns: "minmax(110px, auto) 1fr", gap: "0.4rem 1rem" }}>
                <strong>Log meals</strong>
                <span>describe what you ate in plain language; it breaks it into ingredients and looks up nutrition (USDA first, then the web).</span>
                <strong>Suggest meals</strong>
                <span>checks your nutrient gaps and suggests meals using ingredients that cover what you&apos;re short on.</span>
                <strong>Fix bad data</strong>
                <span>if a calorie count, nutrient, or ingredient match looks wrong, say so; it re-researches and corrects it.</span>
                <strong>Uses your preferences</strong>
                <span>if you set diet, allergies, dislikes, body weight, age, height, gender, and activity level on the <a href="/preferences">preferences page</a>, it uses them to filter suggestions and personalize your calorie and nutrient targets.</span>
              </div>
            </details>
          </>
        )}
        {messages.map((m, i) => (
          <div
            key={i}
            style={{
              alignSelf: m.role === "user" ? "flex-end" : "flex-start",
              maxWidth: "85%",
              background: m.role === "user" ? "var(--primary)" : "var(--card)",
              color: m.role === "user" ? "var(--primary-foreground)" : "var(--foreground)",
              border: "1px solid var(--border)",
              borderRadius: 12,
              padding: "10px 14px",
              lineHeight: 1.5,
            }}
          >
            {m.role === "assistant" ? (
              <Markdown>{m.content}</Markdown>
            ) : (
              <div style={{ whiteSpace: "pre-wrap" }}>{m.content}</div>
            )}
            {m.transcript && m.transcript.length > 0 && (
              <details style={{ marginTop: 6, fontSize: "0.8rem", opacity: 0.85 }}>
                <summary style={{ cursor: "pointer" }}>
                  {m.transcript.length} tool call{m.transcript.length === 1 ? "" : "s"}
                </summary>
                <ul style={{ marginTop: 4, paddingLeft: 16 }}>
                  {m.transcript.map((t, j) => (
                    <li key={j}>
                      <code>{t.tool}</code>
                      {" → "}
                      <span style={{ color: t.ok ? "inherit" : "var(--warning)" }}>
                        {summarizeResult(t.result)}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        ))}
        {busy && (
          <div className="muted" style={{ alignSelf: "flex-start", fontSize: "0.85rem" }}>
            thinking…
          </div>
        )}
      </div>

      {err && <div style={{ color: "var(--warning)" }}>{err}</div>}

      <form onSubmit={send} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send(e as unknown as React.FormEvent);
            }
          }}
          placeholder={"Message the dietitian… (Enter to send, Shift+Enter for new line)"}
          rows={4}
          style={{ width: "100%", minHeight: "120px", resize: "vertical" }}
          disabled={busy}
          maxLength={8000}
        />
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span className="muted" style={{ fontSize: "0.8rem" }}>
            {input.length}/8000
          </span>
          <button type="submit" disabled={busy || !input.trim()}>
            {busy ? "…" : "Send"}
          </button>
        </div>
      </form>
    </div>
  );
}
