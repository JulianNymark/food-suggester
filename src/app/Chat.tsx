"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Markdown } from "@/components/Markdown";
import { X, ScanBarcode, Camera } from "lucide-react";
import { ThinkingIndicator } from "@/components/ThinkingIndicator";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { BarcodeScanner } from "@/components/BarcodeScanner";
import { PhotoUploader } from "@/components/PhotoUploader";
import { SuggestionChips } from "@/components/SuggestionChips";

type TranscriptEntry = {
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  result: unknown;
};

type Turn = {
  id: number;
  role: "user" | "assistant";
  content: string;
  transcript: TranscriptEntry[] | null;
  status: "pending" | "done" | "error";
  error: string | null;
  createdAt: string;
};

// Poll while an assistant turn is pending — this is what makes the tool-call
// feed feel "live" and what lets the reply survive a refresh/nav-away: the
// server (not client memory) is the source of truth for turn state.
const POLL_MS = 1500;
// Matches the backend's sliding window intent (§ chat_turns): show the last
// exchange for context + whatever's in flight, not a full transcript.
const DISPLAY_LIMIT = 4;

// Pick the most informative param per tool for the tool-call display.
// Returns a backtick-quoted string (or empty if the tool has no useful param).
const KEY_PARAM: Record<string, string> = {
  breakdown_meal: "description",
  add_meal: "description",
  lookup_ingredient: "name",
  search_usda_foods: "query",
  search_fineli_foods: "query",
  search_ingredients: "q",
  search_web: "query",
  web_fetch: "url",
  lookup_nutrient_rdi: "slug_or_name",
  reevaluate_nutrient_rdi: "slug_or_name",
  update_nutrient: "slug",
  update_meal: "meal_id",
  delete_meal: "meal_id",
  get_ingredient: "name",
  set_ingredient_nutrient: "nutrient_slug",
  refresh_ingredient: "ingredient_id",
  review_ingredient: "ingredient_id",
  mark_ingredient_verified: "ingredient_id",
  merge_nutrients: "source_slug",
  merge_ingredients: "source_id",
  delete_ingredient: "ingredient_id",
  convert_units: "value",
  register_nutrient_overlap: "slug_a",
};

function summarizeArgs(tool: string, args: Record<string, unknown>): string {
  const key = KEY_PARAM[tool];
  if (!key) return "";
  const val = args[key];
  if (val == null) return "";
  return `\`${String(val).slice(0, 60)}\``;
}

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
    return `"${m.description ?? ""}"${items ? ` — ${items}` : ""}`;
  }
  if ("meals" in obj) return `${(obj.meals as unknown[]).length} meals found`;
  if ("ingredients" in obj) {
    const list = obj.ingredients as unknown[];
    if (list.length > 0) {
      const names = list.slice(0, 3).map((i) => {
        const v = i as { name?: string; ingredient_name?: string };
        return v.ingredient_name ?? v.name ?? "?";
      }).join(", ");
      return `${list.length} ingredients${list.length > 3 ? ` (${names}…)` : `: ${names}`}`;
    }
    return "0 ingredients";
  }
  if ("ingredient" in obj) return (obj.ingredient as { name?: string }).name ?? "ingredient";
  if ("candidates" in obj) return `${(obj.candidates as unknown[]).length} candidates found`;
  if ("results" in obj) {
    const list = obj.results as { title?: string }[];
    if (list.length > 0) {
      const top = list[0]?.title?.replace(/\s*[|\-–—].*$/, "").trim() ?? "";
      return `${list.length} results, top: "${top.slice(0, 60)}"`;
    }
    return "no results";
  }
  if ("page" in obj) {
    const p = obj.page as { title?: string };
    return p.title ? `"${p.title.slice(0, 60)}"` : "page fetched";
  }
  if ("summary" in obj) {
    const s = obj.summary as { nutrients: { name: string; pct: number | null }[] };
    return `${s.nutrients.length} nutrients`;
  }
  if ("gaps" in obj) {
    const g = obj.gaps as { name: string; pct: number }[];
    return g.length ? `${g.length} gaps: ${g.map((x) => x.name).join(", ")}` : "no gaps";
  }
  if ("suggestions" in obj) {
    const s = obj.suggestions as unknown[];
    return s.length ? `${s.length} meal suggestions` : "no suggestions";
  }
  if ("ok" in obj) return "ok";
  if ("total" in obj) return `${obj.total} nutrients (${obj.with_rdi ?? "?"} with RDI)`;
  if ("preferences" in obj) return obj.preferences ? "set" : "none";
  if ("review" in obj) {
    const rv = obj.review as {
      ingredient?: { name?: string };
      usda_candidates?: unknown[];
      web_results?: unknown[];
    };
    const name = rv.ingredient?.name ?? "ingredient";
    const usda = rv.usda_candidates?.length ?? 0;
    const web = rv.web_results?.length ?? 0;
    return `reviewed "${name}" — ${usda} USDA ${usda === 1 ? "query" : "queries"}, ${web} web results`;
  }
  const preview = JSON.stringify(r).slice(0, 120);
  return preview;
}

function TranscriptList({ entries }: { entries: TranscriptEntry[] }) {
  return (
    <ul style={{ marginTop: 4, paddingLeft: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
      {entries.map((t, j) => {
        const paramStr = summarizeArgs(t.tool, t.args);
        return (
          <li
            key={j}
            style={{
              overflowWrap: "anywhere",
              padding: "5px 8px",
              borderRadius: 6,
              border: "1px solid var(--border)",
              background: "oklch(0.55 0.01 100 / 0.06)",
              fontSize: "0.8rem",
              lineHeight: 1.45,
            }}
          >
            <span style={{ fontWeight: 600, fontFamily: "var(--font-mono, ui-monospace, monospace)" }}>
              {t.tool}
            </span>
            {paramStr && (
              <code
                style={{
                  marginLeft: 4,
                  background: "oklch(0.55 0.01 100 / 0.14)",
                  padding: "0.1em 0.4em",
                  borderRadius: 4,
                  fontSize: "0.85em",
                }}
              >
                {paramStr.replace(/`/g, "")}
              </code>
            )}
            <span style={{ color: "var(--muted)", margin: "0 4px" }}>{"->"}</span>
            <span style={{ color: t.ok ? "var(--foreground)" : "var(--warning)" }}>
              {summarizeResult(t.result)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function Chat() {
  const router = useRouter();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [loading, setLoading] = useState(true);
  const [input, setInput] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearBusy, setClearBusy] = useState(false);
  const [queued, setQueued] = useState<string[]>([]);
  const [showScanner, setShowScanner] = useState(false);
  const [showPhoto, setShowPhoto] = useState(false);
  const [chipRefresh, setChipRefresh] = useState(0);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  const wasPending = useRef(false);
  const cancellingRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const hasPending = turns.some((t) => t.role === "assistant" && t.status === "pending");
  const pendingTurnId = turns.find((t) => t.role === "assistant" && t.status === "pending")?.id ?? null;
  const [cancelling, setCancelling] = useState(false);

  const fetchTurns = useCallback(async () => {
    try {
      const res = await fetch(`/api/chat/turns?limit=${DISPLAY_LIMIT}`);
      const body = await res.json().catch(() => null);
      if (!mounted.current) return;
      if (res.ok && body?.turns) setTurns(body.turns as Turn[]);
    } catch {
      // network blip — the poll interval will retry
    }
  }, []);

  // Core send logic — takes a raw message string, independent of the input
  // field state. Used both by the form submit handler and by the auto-send
  // queue drain (when a queued message fires after the prior turn finishes).
  const sendRaw = useCallback(async (text: string) => {
    setErr(null);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text }),
      });
      const body = await res.json().catch(() => null);
      if (res.status === 409) {
        // Cross-tab/refresh race — a reply is already in flight server-side.
        // Re-queue so it fires when the current turn finishes.
        setErr("The agent is still working on your last message — queued.");
        setQueued((q) => [...q, text]);
        fetchTurns();
        return;
      }
      if (!res.ok) {
        setErr(body?.error?.message ?? `Failed (${res.status})`);
        return;
      }
      // Optimistic append so the user's message appears instantly; the next
      // poll tick reconciles with server truth (growing transcript, etc.).
      const now = new Date().toISOString();
      setTurns((prev) =>
        [
          ...prev,
          { id: body.userTurnId, role: "user" as const, content: text, transcript: null, status: "done" as const, error: null, createdAt: now },
          { id: body.assistantTurnId, role: "assistant" as const, content: "", transcript: [], status: "pending" as const, error: null, createdAt: now },
        ].slice(-DISPLAY_LIMIT),
      );
    } catch {
      setErr("Network error");
    }
  }, [fetchTurns]);

  // Initial hydration: re-populate the chat from the server on mount, so a
  // refresh or navigating back doesn't lose the last exchange or an
  // in-flight reply.
  useEffect(() => {
    mounted.current = true;
    (async () => {
      await fetchTurns();
      if (mounted.current) setLoading(false);
    })();
    return () => {
      mounted.current = false;
      if (pollTimer.current) clearTimeout(pollTimer.current);
    };
  }, [fetchTurns]);

  // Jump to the bottom once the initial hydration render lands, so a
  // page load / navigation to the frontpage shows the latest exchange
  // instead of sitting at the top of the log.
  useEffect(() => {
    if (loading) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [loading]);

  // Poll while a reply is in flight. Re-fetching the small recent-turns
  // window (rather than diffing a "since" cursor) keeps this simple and
  // correct — the pending turn's growing transcript and eventual
  // done/error status come back on every tick.
  useEffect(() => {
    if (!hasPending) {
      if (wasPending.current) {
        // Just finished — the agent may have changed DB state (meals,
        // ingredients); refresh server-rendered sections of the page and
        // the gap-driven suggestion chips.
        router.refresh();
        setChipRefresh((n) => n + 1);
      }
      wasPending.current = false;
      // Auto-drain the queue: if the user typed messages while the bot
      // was replying, send the next one now that the turn is done.
      if (queued.length > 0) {
        const msg = queued[0];
        setQueued((q) => q.slice(1));
        sendRaw(msg);
      }
      return;
    }
    wasPending.current = true;
    pollTimer.current = setTimeout(fetchTurns, POLL_MS);
    return () => {
      if (pollTimer.current) clearTimeout(pollTimer.current);
    };
  }, [hasPending, turns, fetchTurns, router, queued, sendRaw]);

  // Stick-to-bottom: scroll the chat log to the bottom whenever turns change,
  // but only if the user is already near the bottom — so scrolling up to read
  // earlier messages isn't yanked away by an incoming poll tick.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (nearBottom) el.scrollTop = el.scrollHeight;
  }, [turns]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const text = input.trim();
    if (!text) return;    if (hasPending) {
      // Queue the message — it auto-sends when the current turn finishes.
      setQueued((q) => [...q, text]);
      setInput("");
      return;
    }
    setInput("");
    await sendRaw(text);
  }

  async function cancelAgent() {
    if (cancellingRef.current || pendingTurnId == null) return;
    cancellingRef.current = true;
    setCancelling(true);
    try {
      await fetch("/api/chat/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ turnId: pendingTurnId }),
      });
    } catch {
      // The poll will pick up the turn's final state regardless.
    } finally {
      cancellingRef.current = false;
      setCancelling(false);
    }
  }

  async function clearHistory() {    setClearBusy(true);
    try {
      const res = await fetch("/api/chat/turns", { method: "DELETE" });
      if (res.ok) setTurns([]);
    } catch {
      // silent — the 24h expiry sweep will catch it either way
    } finally {
      setClearBusy(false);
      setConfirmClear(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <span className="muted" style={{ fontSize: "0.78rem" }}>
          Chat history is kept for 24h (just enough for follow-ups like
          &quot;undo that&quot;), then deleted automatically.
        </span>
        {turns.length > 0 && (
          <button
            type="button"
            onClick={() => setConfirmClear(true)}
            className="link-btn"
            style={{ fontSize: "0.78rem", flexShrink: 0 }}
          >
            Clear chat
          </button>
        )}
      </div>
      <ConfirmDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title="Clear chat history?"
        description="Deletes your recent messages now instead of waiting for the 24h expiry. This doesn't affect logged meals or data — only the chat log."
        confirmLabel="Clear"
        cancelLabel="Cancel"
        destructive
        busy={clearBusy}
        onConfirm={clearHistory}
      />
      <div ref={scrollRef} style={{ maxHeight: "55vh", overflowY: "auto", display: "flex", flexDirection: "column", gap: 10, paddingRight: 12, scrollbarGutter: "stable" }}>
        {!loading && turns.length === 0 && (
          <>
            <p className="muted" style={{ fontSize: "0.9rem", padding: "0.5rem 0" }}>
              Tell it what you ate, ask for meal suggestions, or point out
              something that looks wrong.
            </p>
            <details style={{ marginBottom: "0.5rem" }}>
              <summary className="muted" style={{ cursor: "pointer", fontSize: "0.85rem" }}>
                What can it do?
              </summary>
              <div className="muted help-grid" style={{ fontSize: "0.85rem", marginTop: "0.5rem", lineHeight: 1.7 }}>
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
        {turns.map((t) => (
          <div
            key={t.id}
            style={{
              alignSelf: t.role === "user" ? "flex-end" : "flex-start",
              maxWidth: "85%",
              minWidth: 0,
              overflowWrap: "anywhere",
              background: t.role === "user" ? "var(--primary)" : "var(--card)",
              color: t.role === "user" ? "var(--primary-foreground)" : "var(--foreground)",
              border: "1px solid var(--border)",
              borderRadius: 12,
              padding: "10px 14px",
              lineHeight: 1.5,
            }}
          >
            {t.role === "user" ? (
              <div style={{ whiteSpace: "pre-wrap" }}>{t.content}</div>
            ) : t.status === "pending" ? (
              <>
                <ThinkingIndicator toolCallCount={t.transcript?.length ?? 0} />
                {t.transcript && t.transcript.length > 0 && (
                  <TranscriptList entries={t.transcript} />
                )}
              </>
            ) : t.status === "error" ? (
              <div style={{ color: "var(--warning)" }}>
                {t.error ?? "Something went wrong."}
              </div>
            ) : (
              <Markdown>{t.content}</Markdown>
            )}
            {t.role === "assistant" && t.status !== "pending" && t.transcript && t.transcript.length > 0 && (
              <details style={{ marginTop: 6, fontSize: "0.8rem", opacity: 0.85 }}>
                <summary style={{ cursor: "pointer" }}>
                  {t.transcript.length} tool call{t.transcript.length === 1 ? "" : "s"}
                </summary>
                <TranscriptList entries={t.transcript} />
              </details>
            )}
          </div>
        ))}

        {/* Suggestion chips live INSIDE the scrollable chat log (below the
            last turn) so they don't eat fixed vertical space the chat itself
            needs — they scroll away with the transcript and the stick-to-
            bottom logic keeps them in view when at the bottom. Wrapped in a
            plain block div so the component's fragment children aren't
            split into gap-spaced flex items of the log. */}
        <div style={{ marginTop: 6 }}>
          <SuggestionChips
            refreshKey={chipRefresh}
            onLogged={() => {
              router.refresh();
              setChipRefresh((n) => n + 1);
            }}
            onSuggest={(text) => {
              // Canned intent prompt — goes through the same path as a typed
              // message (queued while the agent is busy). `text` is the
              // intent-specific prompt from the quick-intent chip row.
              if (hasPending) {
                setQueued((q) => [...q, text]);
                return;
              }
              void sendRaw(text);
            }}
          />
        </div>
      </div>

      {err && <div style={{ color: "var(--warning)" }}>{err}</div>}

      {queued.map((msg, i) => (
        <div
          key={i}
          style={{
            alignSelf: "flex-end",
            maxWidth: "85%",
            minWidth: 0,
            display: "flex",
            alignItems: "center",
            gap: 6,
          }}
        >
          <div
            style={{
              overflowWrap: "anywhere",
              minWidth: 0,
              border: "1px dashed var(--border)",
              background: "oklch(0.96 0.01 100)",
              color: "var(--muted)",
              borderRadius: 12,
              padding: "10px 14px",
              lineHeight: 1.5,
              fontSize: "0.9rem",
              whiteSpace: "pre-wrap",
            }}
          >
            {msg}
          </div>
          <button
            type="button"
            onClick={() => setQueued((q) => q.filter((_, idx) => idx !== i))}
            aria-label="Cancel queued message"
            className="link-btn"
            style={{
              flexShrink: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              width: 28,
              height: 28,
              borderRadius: "50%",
              color: "var(--muted)",
            }}
          >
            <X size={16} />
          </button>
        </div>
      ))}

      <form onSubmit={send} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <textarea
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send(e as unknown as React.FormEvent);
            }
          }}
          placeholder={"Ask what to eat — or log a meal… (Enter to send, Shift+Enter for new line)"}
          rows={4}
          style={{ width: "100%", minHeight: "120px", resize: "vertical" }}
          maxLength={8000}
          required
          autoFocus
        />
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <span className="muted" style={{ fontSize: "0.8rem" }}>
            {input.length}/8000
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              onClick={() => setShowScanner(true)}
              aria-label="Scan barcode"
              style={{ display: "flex", alignItems: "center", gap: 6 }}
            >
              <ScanBarcode size={18} />
              <span className="hidden sm:inline">Scan</span>
            </button>
            <button
              type="button"
              onClick={() => setShowPhoto(true)}
              aria-label="Log meal from photo"
              style={{ display: "flex", alignItems: "center", gap: 6 }}
            >
              <Camera size={18} />
              <span className="hidden sm:inline">Photo</span>
            </button>
            {hasPending && (
              <button
                type="button"
                onClick={cancelAgent}
                aria-disabled={cancelling || pendingTurnId == null}
                style={
                  cancelling || pendingTurnId == null
                    ? undefined
                    : { borderColor: "var(--danger)", color: "var(--danger)" }
                }
              >
                {cancelling ? "Stopping…" : "Stop"}
              </button>
            )}
            <button type="submit">
              Send
            </button>
          </div>
        </div>
      </form>
      {showScanner && <BarcodeScanner onDismiss={() => setShowScanner(false)} />}
      {showPhoto && <PhotoUploader onDismiss={() => setShowPhoto(false)} />}
    </div>
  );
}
