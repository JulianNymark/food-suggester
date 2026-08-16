"use client";

import { useState } from "react";
import { X } from "lucide-react";

type IngredientNutrient = {
  slug: string;
  name: string;
  unit: string;
  amount_per_100g: number;
};

type Ingredient = {
  id: number;
  name: string;
  source: string | null;
  nutrients: IngredientNutrient[];
};

type Candidate = {
  fdc_id?: number;
  fineli_food_id?: number;
  description?: string;
  name_en?: string | null;
  name_fi?: string | null;
  id?: number;
};

function candKey(c: Candidate): string {
  return String(c.fdc_id ?? c.id ?? "");
}
function candLabel(c: Candidate): string {
  return c.description ?? c.name_en ?? c.name_fi ?? String(c.fdc_id ?? c.id ?? "?");
}

type PhotoItem = {
  ingredient_name: string;
  grams: number;
  portion_text: string;
  confidence: "high" | "medium" | "low";
  db_match: { id: number; name: string; source: string | null } | null;
  usda_candidates: Candidate[];
  fineli_candidates: Candidate[];
};

type Props =
  | {
      mode: "barcode";
      ingredient: Ingredient;
      productName?: string | null;
      brand?: string | null;
      productQuantity?: number | null;
      servingSize?: string | null;
      onDismiss: () => void;
      onLogged?: () => void;
    }
  | {
      mode: "photo";
      items: PhotoItem[];
      onDismiss: () => void;
      onLogged?: () => void;
    };

function kcalFor(ing: { nutrients: IngredientNutrient[] } | undefined): number | null {
  if (!ing) return null;
  const k = ing.nutrients.find((n) => n.slug === "energy");
  return k?.amount_per_100g ?? null;
}

export function LogConfirmCard(props: Props) {
  if (props.mode === "barcode") {
    return <BarcodeConfirm {...props} />;
  }
  return <PhotoConfirm {...props} />;
}

// ─── Barcode (single item) ──────────────────────────────────────────

function BarcodeConfirm({
  ingredient,
  productName,
  brand,
  productQuantity,
  servingSize,
  onDismiss,
  onLogged,
}: Extract<Props, { mode: "barcode" }>) {
  const initialGrams = (() => {
    if (productQuantity && productQuantity > 0) return Math.round(productQuantity);
    if (servingSize) {
      const m = servingSize.match(/(\d+(?:\.\d+)?)\s*g/i);
      if (m) return Math.round(Number(m[1]));
    }
    return 100;
  })();

  const [grams, setGrams] = useState(initialGrams);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const kcalPer100 = kcalFor(ingredient);
  const totalKcal = kcalPer100 != null ? Math.round((kcalPer100 * grams) / 100) : null;

  async function log() {
    if (grams <= 0) { setErr("grams must be > 0"); return; }
    setBusy(true); setErr(null);
    try {
      const res = await fetch("/api/meals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          description: productName ?? ingredient.name,
          items: [{ ingredient_name: ingredient.name, grams }],
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) { setErr(body?.error?.message ?? `Failed (${res.status})`); return; }
      setDone(true); onLogged?.();
    } catch { setErr("Network error"); }
    finally { setBusy(false); }
  }

  if (done) {
    return (
      <div style={cardStyle}>
        <div style={{ display: "flex", justifyContent: "space-between" }}>
          <strong>Logged!</strong>
          <button type="button" onClick={onDismiss} className="link-btn" aria-label="Dismiss"><X size={16} /></button>
        </div>
        <p style={{ marginTop: 8 }}>
          {Math.round(grams)}g of {productName ?? ingredient.name} added.{" "}
          <a href="/history">View in History</a>
        </p>
      </div>
    );
  }

  return (
    <div style={cardStyle}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "start" }}>
        <div>
          <strong>{productName ?? ingredient.name}</strong>
          {brand && <span className="muted" style={{ marginLeft: 6 }}>{brand}</span>}
        </div>
        <button type="button" onClick={onDismiss} className="link-btn" aria-label="Dismiss" disabled={busy}><X size={16} /></button>
      </div>
      {kcalPer100 != null && (
        <p className="muted" style={{ fontSize: "0.85rem", marginTop: 4 }}>
          {Math.round(kcalPer100)} kcal / 100g
        </p>
      )}
      <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 12 }}>
        Grams:
        <input type="number" value={grams} onChange={(e) => setGrams(Math.max(0, Number(e.target.value) || 0))} min={1} style={{ width: 100 }} disabled={busy} />
        {totalKcal != null && <span className="muted" style={{ fontSize: "0.85rem" }}>≈ {totalKcal} kcal</span>}
      </label>
      {err && <div style={{ color: "var(--warning)", marginTop: 8 }}>{err}</div>}
      <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
        <button type="button" onClick={log} disabled={busy}>{busy ? "…" : "Log"}</button>
        <button type="button" onClick={onDismiss} className="link-btn" disabled={busy}>Cancel</button>
      </div>
    </div>
  );
}

// ─── Photo (editable multi-item list) ───────────────────────────────

function PhotoConfirm({ items: initialItems, onDismiss, onLogged }: Extract<Props, { mode: "photo" }>) {
  const [items, setItems] = useState(initialItems.map((it) => ({ ...it, editedGrams: it.grams, selectedFdc: undefined as number | undefined, selectedFineli: undefined as number | undefined })));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  function updateGrams(i: number, grams: number) {
    setItems((prev) => prev.map((it, idx) => idx === i ? { ...it, editedGrams: Math.max(0, grams) } : it));
  }
  function pickUsda(i: number, fdcId: number | undefined) {
    setItems((prev) => prev.map((it, idx) => idx === i ? { ...it, selectedFdc: fdcId, selectedFineli: undefined } : it));
  }
  function pickFineli(i: number, id: number | undefined) {
    setItems((prev) => prev.map((it, idx) => idx === i ? { ...it, selectedFineli: id, selectedFdc: undefined } : it));
  }
  function remove(i: number) {
    setItems((prev) => prev.filter((_, idx) => idx !== i));
  }

  async function logAll() {
    if (items.length === 0) return;
    setBusy(true); setErr(null);
    try {
      const payload = items.map((it) => ({
        ingredient_name: it.ingredient_name,
        grams: it.editedGrams,
        fdc_id: it.selectedFdc,
        fineli_food_id: it.selectedFineli,
      }));
      const res = await fetch("/api/meals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          description: items.length === 1 ? items[0].ingredient_name : `${items.length} items from photo`,
          items: payload,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) { setErr(body?.error?.message ?? `Failed (${res.status})`); return; }
      setDone(true); onLogged?.();
    } catch { setErr("Network error"); }
    finally { setBusy(false); }
  }

  if (done) {
    return (
      <div style={cardStyle}>
        <div style={{ display: "flex", justifyContent: "space-between" }}>
          <strong>Logged!</strong>
          <button type="button" onClick={onDismiss} className="link-btn" aria-label="Dismiss"><X size={16} /></button>
        </div>
        <p style={{ marginTop: 8 }}>
          {items.length} item{items.length === 1 ? "" : "s"} from the photo added.{" "}
          <a href="/history">View in History</a>
        </p>
      </div>
    );
  }

  return (
    <div style={cardStyle}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "start", marginBottom: 8 }}>
        <strong>Confirm items from photo</strong>
        <button type="button" onClick={onDismiss} className="link-btn" aria-label="Dismiss" disabled={busy}><X size={16} /></button>
      </div>
      <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: 10 }}>
        {items.map((it, i) => (
          <li key={i} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 10 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "start", gap: 8 }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <span style={{ fontWeight: 600 }}>{it.ingredient_name}</span>
                {it.confidence === "low" && (
                  <span style={{ marginLeft: 6, fontSize: "0.7rem", padding: "0.1em 0.4em", borderRadius: 4, background: "var(--warning)", color: "var(--background)" }}>low confidence</span>
                )}
                {it.db_match && (
                  <div className="muted" style={{ fontSize: "0.78rem" }}>db match: {it.db_match.name}</div>
                )}
              </div>
              <button type="button" onClick={() => remove(i)} className="link-btn" aria-label="Remove item" disabled={busy}><X size={14} /></button>
            </div>
            <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 6, fontSize: "0.85rem" }}>
              grams:
              <input type="number" value={it.editedGrams} onChange={(e) => updateGrams(i, Number(e.target.value) || 0)} min={1} style={{ width: 80 }} disabled={busy} />
              {it.portion_text && <span className="muted">{it.portion_text}</span>}
            </label>
            {(it.usda_candidates.length > 0 || it.fineli_candidates.length > 0) && (
              <div style={{ marginTop: 6, fontSize: "0.8rem" }}>
                <span className="muted">correct mismatch:</span>
                <select value={it.selectedFdc ?? ""} onChange={(e) => pickUsda(i, e.target.value ? Number(e.target.value) : undefined)} disabled={busy} style={{ marginLeft: 6, maxWidth: 160 }}>
                  <option value="">{it.db_match ? "db match" : "pick USDA"}</option>
                  {it.usda_candidates.map((c) => (
                    <option key={candKey(c)} value={c.fdc_id}>{candLabel(c)}</option>
                  ))}
                </select>
                {it.fineli_candidates.length > 0 && (
                  <select value={it.selectedFineli ?? ""} onChange={(e) => pickFineli(i, e.target.value ? Number(e.target.value) : undefined)} disabled={busy} style={{ marginLeft: 6, maxWidth: 160 }}>
                    <option value="">Fineli…</option>
                    {it.fineli_candidates.map((c) => (
                      <option key={candKey(c)} value={c.id}>{candLabel(c)}</option>
                    ))}
                  </select>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      {items.length === 0 && <p className="muted">No items — the photo couldn&apos;t be analyzed. Describe it in chat instead.</p>}
      {err && <div style={{ color: "var(--warning)", marginTop: 8 }}>{err}</div>}
      <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
        <button type="button" onClick={logAll} disabled={busy || items.length === 0}>{busy ? "…" : "Log all"}</button>
        <button type="button" onClick={onDismiss} className="link-btn" disabled={busy}>Cancel</button>
      </div>
    </div>
  );
}

// Small helpers to give Candidate objects stable keys + labels without
// duplicating type logic inline. Kept at module scope so the JSX stays flat.

const cardStyle: React.CSSProperties = {
  border: "1px solid var(--border)",
  borderRadius: 12,
  padding: 16,
  background: "var(--card)",
};
