"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { UtensilsCrossed, X, Soup, Salad, Drumstick, Zap, Dices } from "lucide-react";

type Chip =
  | {
      kind: "meal";
      meal_id: number;
      name: string;
      icon_url: string;
      icon_pending?: boolean;
      icon_ingredient_id: number;
      // Verbatim meal description — server-side image-gen prompt for the
      // meal icon (the icon cache is keyed on the ingredient set).
      meal_description: string;
      reason: string;
    }
  | {
      kind: "ingredient";
      ingredient_id: number;
      name: string;
      icon_url: string;
      reason: string;
    };

// Quick-intent chips rendered below the meal tile row. Each fires a canned
// prompt into the agent, steering the suggestion without the user typing.
// Distinct affordance from the meal tiles: these prompt the agent for a
// brand-new meal, the tiles above replay a logged meal / log an ingredient.
const INTENTS = [
  { label: "Warm", prompt: "Suggest a warm, comforting meal.", Icon: Soup },
  { label: "Light", prompt: "Suggest a light, fresh meal.", Icon: Salad },
  { label: "High protein", prompt: "Suggest a high-protein meal.", Icon: Drumstick },
  { label: "Quick", prompt: "Suggest a quick, easy meal.", Icon: Zap },
  { label: "Surprise me", prompt: "Suggest something to eat.", Icon: Dices },
] as const;

// A row of gap-driven suggestion chips (max 6 from the server) plus a
// quick-intent chip row below: small text-only pills that fire canned
// intent prompts ("warm", "light", "high protein", "quick", "surprise me")
// into the agent. The intent row is visually distinct from meal tiles
// (pill-shaped, smaller, text+icon, primary-tinted) so it reads as a
// "prompt the agent" control, not a replayable meal.
// Each meal/ingredient chip is an icon-only tappable square (no label —
// saves vertical real-estate). Tap opens a small modal
// with the chip name, reason ("rich in X" / "you've had this before") and a
// confirm button:
//   - meal chip: "Log this again" → POST /api/meals/replay (exact replay,
//     no LLM round-trip).
//   - ingredient chip: a grams input → POST /api/meals with that single
//     ingredient (deterministic, no fake gram assumption baked into the chip).
// Fetches on mount and refetches when `refreshKey` changes; the caller bumps
// it after each assistant turn AND after a chip-triggered log. While any
// meal chip reports icon_pending (server-side icon gen in flight), the row
// re-polls every 3s (max ~60s) until the finished icon URL arrives.
export function SuggestionChips({
  refreshKey,
  onLogged,
  onSuggest,
}: {
  refreshKey: number;
  onLogged: () => void;
  // Fires a canned intent prompt into the chat (queued while the agent is
  // busy, same as a typed message). The `text` is intent-specific.
  onSuggest: (text: string) => void;
}) {
  const [chips, setChips] = useState<Chip[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [openChip, setOpenChip] = useState<Chip | null>(null);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Meal icons generate server-side in the background; while any chip is
  // pending we re-fetch until its content-hash URL appears. Bounded so a
  // failed generation doesn't poll forever (reset per refresh cycle).
  const pollsLeft = useRef(0);
  const POLL_MS = 3000;
  const MAX_POLLS = 20; // ~60s

  const fetchChips = useCallback(async () => {
    try {
      const res = await fetch("/api/suggestions/chips");
      const body = await res.json().catch(() => null);
      if (res.ok && body?.chips) {
        const list = body.chips as Chip[];
        setChips(list);
        if (
          pollsLeft.current > 0 &&
          list.some((c) => c.kind === "meal" && c.icon_pending)
        ) {
          pollsLeft.current -= 1;
          pollTimer.current = setTimeout(fetchChips, POLL_MS);
        }
      }
    } catch {
      // silent — chips are non-essential
    }
  }, []);

  useEffect(() => {
    setLoaded(false);
    pollsLeft.current = MAX_POLLS;
    fetchChips().finally(() => setLoaded(true));
    return () => {
      if (pollTimer.current) clearTimeout(pollTimer.current);
    };
  }, [fetchChips, refreshKey]);

  // Keep an open dialog in sync with poll results: when a pending meal
  // chip's hash URL lands, the dialog swaps to the finished icon too.
  useEffect(() => {
    if (!openChip) return;
    const fresh = chips.find((c) =>
      c.kind === "meal" && openChip.kind === "meal"
        ? c.meal_id === openChip.meal_id
        : c.kind === "ingredient" &&
          openChip.kind === "ingredient" &&
          c.ingredient_id === openChip.ingredient_id,
    );
    if (fresh && fresh.icon_url !== openChip.icon_url) setOpenChip(fresh);
  }, [chips, openChip]);

  // No early-null: the fixed "suggest something" button renders even when
  // the server returned zero chips.

  const chipStyle: React.CSSProperties = {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: 128,
    height: 128,
    padding: 0,
    borderRadius: 24,
    border: "1px solid var(--border)",
    background: "transparent",
    flexShrink: 0,
  };

  return (
    <>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        {(loaded ? chips : Array.from({ length: 4 })).map((c, i) => {
          const chip = loaded ? (c as Chip) : null;
          const pending = chip?.kind === "meal" && chip.icon_pending;
          return (
            <button
              key={
                chip
                  ? chip.kind === "meal"
                    ? `m${chip.meal_id}`
                    : `i${chip.ingredient_id}`
                  : `skel-${i}`
              }
              type="button"
              title={chip?.reason ?? ""}
              aria-label={
                chip ? `${chip.name} — ${chip.reason}` : "loading suggestion"
              }
              onClick={() => {
                if (chip) setOpenChip(chip);
              }}
              style={{
                ...chipStyle,
                cursor: chip ? "pointer" : "default",
                opacity: chip ? 1 : 0.5,
                position: "relative",
              }}
            >
              {chip ? (
                pending ? (
                  // Pulsing placeholder while the meal icon generates — nicer
                  // than a ring-spinner riding the corner.
                  <UtensilsCrossed
                    size={104}
                    aria-hidden="true"
                    className="chip-pulse"
                  />
                ) : (
                  <ChipIcon src={chip.icon_url} size={128} />
                )
              ) : (
                <span
                  style={{
                    width: 80,
                    height: 80,
                    background: "var(--muted)",
                    borderRadius: 6,
                    display: "inline-block",
                    opacity: 0.3,
                  }}
                />
              )}
            </button>
          );
        })}
      </div>

      {/* Quick-intent chip row — small pill-shaped controls that fire canned
          intent prompts into the agent. Visually distinct from the meal
          tiles above (pill, smaller, text+icon, primary-tinted) so it reads
          as a "prompt the agent for something new" action, not a replayable
          meal. Renders even when the server returned zero meal chips. */}
      <p className="muted" style={{ fontSize: "0.75rem", marginTop: 6, marginBottom: 2 }}>
        Ask for something new
      </p>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 6,
        }}
      >
        {INTENTS.map(({ label, prompt, Icon }) => (
          <button
            key={label}
            type="button"
            onClick={() => onSuggest(prompt)}
            title={label}
            aria-label={`Suggest ${label.toLowerCase()}`}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              height: 32,
              padding: "0 12px",
              borderRadius: 999,
              border: "1px dashed var(--primary)",
              background: "oklch(0.55 0.18 145 / 0.06)",
              color: "var(--primary)",
              fontSize: "0.8rem",
              fontWeight: 500,
              flexShrink: 0,
            }}
          >
            <Icon size={14} aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {openChip && (
        <ChipDialog
          chip={openChip}
          onDismiss={() => setOpenChip(null)}
          onLogged={() => {
            setOpenChip(null);
            onLogged();
          }}
        />
      )}
    </>
  );
}

function ChipDialog({
  chip,
  onDismiss,
  onLogged,
}: {
  chip: Chip;
  onDismiss: () => void;
  onLogged: () => void;
}) {
  // Lock background scroll while the modal is open.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // Close on Escape.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onDismiss();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDismiss]);

  return (
    <div
      style={overlayStyle}
      onClick={(e) => {
        if (e.target === e.currentTarget) onDismiss();
      }}
    >
      <div style={{ ...modalStyle, maxWidth: 360 }}>
        <button
          type="button"
          onClick={onDismiss}
          className="link-btn"
          aria-label="Close"
          style={closeBtn}
        >
          <X size={20} />
        </button>
        {chip.kind === "meal" ? (
          <MealConfirm chip={chip} onLogged={onLogged} />
        ) : (
          <IngredientConfirm chip={chip} onLogged={onLogged} />
        )}
      </div>
    </div>
  );
}

// ─── meal chip: exact replay ──────────────────────────────────────────

function MealConfirm({
  chip,
  onLogged,
}: {
  chip: Extract<Chip, { kind: "meal" }>;
  onLogged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function confirm() {
    setBusy(true);
    try {
      const res = await fetch("/api/meals/replay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: chip.meal_id }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        const msg = body?.error?.message ?? `Failed (${res.status})`;
        alert(msg);
        return;
      }
      setDone(true);
      onLogged();
    } catch {
      alert("Network error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        textAlign: "center",
      }}
    >
      {/* Hero image — the meal is the focus of this dialog, so the icon gets
          most of the width and breathing room. Pulsing placeholder while the
          dedicated meal icon is still generating (parent polls and swaps the
          src in automatically when it lands). */}
      <div style={{ padding: "28px 28px 4px", width: "100%" }}>
        {chip.icon_pending ? (
          <div
            style={{
              display: "flex",
              justifyContent: "center",
              padding: "32px 0",
            }}
          >
            <UtensilsCrossed
              size={128}
              aria-label="Icon generating"
              className="chip-pulse"
            />
          </div>
        ) : (
          <ChipIcon src={chip.icon_url} size={304} fluid />
        )}
      </div>
      <div
        style={{
          padding: 20,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 12,
        }}
      >
        <strong style={{ fontSize: "1.05rem" }}>{chip.name}</strong>
        <p className="muted" style={{ fontSize: "0.85rem", margin: 0 }}>
          {chip.reason}
        </p>
        {done ? (
          <p style={{ marginTop: 4 }}>
            {chip.name} added. <a href="/history">View</a>
          </p>
        ) : (
          <button
            type="button"
            onClick={confirm}
            disabled={busy}
            style={{ marginTop: 8 }}
          >
            {busy ? "Logging…" : "Log this again"}
          </button>
        )}
      </div>
    </div>
  );
}

// ─── ingredient chip: confirm grams + log ────────────────────────────

function IngredientConfirm({
  chip,
  onLogged,
}: {
  chip: Extract<Chip, { kind: "ingredient" }>;
  onLogged: () => void;
}) {
  const [grams, setGrams] = useState(100);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function log() {
    if (!Number.isFinite(grams) || grams <= 0) {
      setErr("grams must be > 0");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch("/api/meals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          description: chip.name,
          items: [{ ingredient_name: chip.name, grams }],
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setErr(body?.error?.message ?? `Failed (${res.status})`);
        return;
      }
      setDone(true);
      onLogged();
    } catch {
      setErr("Network error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      style={{
        padding: 20,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 12,
        textAlign: "center",
      }}
    >
      <ChipIcon src={chip.icon_url} size={96} />
      <strong style={{ fontSize: "1.05rem" }}>{chip.name}</strong>
      <p className="muted" style={{ fontSize: "0.85rem", margin: 0 }}>
        {chip.reason}
      </p>
      {done ? (
        <p style={{ marginTop: 4 }}>
          {Math.round(grams)}g of {chip.name} added. <a href="/history">View</a>
        </p>
      ) : (
        <>
          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              fontSize: "0.9rem",
              marginTop: 4,
            }}
          >
            <input
              type="number"
              min={1}
              value={grams}
              onChange={(e) => setGrams(Number(e.target.value))}
              style={{ width: 80 }}
              autoFocus
            />
            <span>g</span>
          </label>
          {err && (
            <p
              style={{ color: "var(--danger)", fontSize: "0.85rem", margin: 0 }}
            >
              {err}
            </p>
          )}
          <button
            type="button"
            onClick={log}
            disabled={busy}
            style={{ marginTop: 4 }}
          >
            {busy ? "Logging…" : "Log"}
          </button>
        </>
      )}
    </div>
  );
}

// Icon with a lucide placeholder fallback while loading / on 404. `fluid`
// stretches to full content width in the dialog (icon is the focus there).
function ChipIcon({
  src,
  size = 48,
  fluid = false,
}: {
  src: string;
  size?: number;
  // true in the dialog: icon stretches to the full content width instead of
  // the fixed pixel size, so the meal icon is the visual focus.
  fluid?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  // A pending chip swaps src (ingredient fallback → meal hash URL) mid-life;
  // reset the error flag so the new URL gets a chance to load.
  useEffect(() => setFailed(false), [src]);
  if (failed)
    return (
      <UtensilsCrossed
        size={Math.round(size * 0.8)}
        style={{ color: "var(--muted)" }}
      />
    );
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      style={{
        objectFit: "contain",
        flexShrink: 0,
        ...(fluid ? { width: "100%", height: "auto" } : {}),
      }}
      onError={() => setFailed(true)}
    />
  );
}

// Shared modal styles — mirrors existing BarcodeScanner / PhotoUploader so
// the dialogs read as one family.
const overlayStyle: React.CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "rgba(0,0,0,0.5)",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "flex-start",
  overflowY: "auto",
  overscrollBehavior: "contain",
  WebkitOverflowScrolling: "touch",
  padding: 8,
  zIndex: 1000,
};
const modalStyle: React.CSSProperties = {
  position: "relative",
  background: "var(--card)",
  borderRadius: 12,
  border: "1px solid var(--border)",
  width: "100%",
  maxWidth: 500,
  margin: "auto",
  flexShrink: 0,
};
const closeBtn: React.CSSProperties = {
  position: "absolute",
  top: 8,
  right: 8,
  zIndex: 1,
  background: "var(--card)",
  borderRadius: "50%",
  padding: 4,
};
