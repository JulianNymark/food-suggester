"use client";

import { useState, useRef, useCallback, useEffect } from "react";
import { X, Camera } from "lucide-react";
import { LogConfirmCard } from "./LogConfirmCard";

type IngredientNutrient = {
  slug: string;
  name: string;
  unit: string;
  amount_per_100g: number;
};

type Candidate = {
  fdc_id?: number;
  fineli_food_id?: number;
  description?: string;
  name_en?: string | null;
  name_fi?: string | null;
  id?: number;
};

type PhotoItem = {
  ingredient_name: string;
  grams: number;
  portion_text: string;
  confidence: "high" | "medium" | "low";
  db_match: { id: number; name: string; source: string | null } | null;
  usda_candidates: Candidate[];
  fineli_candidates: Candidate[];
};

type PhotoResponse = { items: PhotoItem[] };

// Downscale an image File to a max dimension + JPEG quality, returning a Blob.
// Uses canvas — keeps the upload small (≤~400KB) so the vision call is cheap.
function downscale(file: File, maxDim = 1024, quality = 0.8): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        const scale = maxDim / Math.max(width, height);
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) { reject(new Error("canvas 2d unavailable")); return; }
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob((blob) => {
        if (!blob) { reject(new Error("toBlob failed")); return; }
        resolve(blob);
      }, "image/jpeg", quality);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("image load failed")); };
    img.src = url;
  });
}

export function PhotoUploader({ onDismiss }: { onDismiss: () => void }) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<PhotoResponse | null>(null);

  // Lock background scroll while the modal is open so the page behind
  // doesn't move when the user scrolls inside the modal.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, []);

  const handleFile = useCallback(async (file: File) => {
    setErr(null);
    // Show a local preview (client-side only).
    const pUrl = URL.createObjectURL(file);
    setPreviewUrl(pUrl);
    setBusy(true);
    try {
      const blob = await downscale(file);
      const fd = new FormData();
      fd.append("image", blob, "photo.jpg");
      const res = await fetch("/api/meals/photo", { method: "POST", body: fd });
      const body = (await res.json().catch(() => null)) as PhotoResponse | { error?: { message?: string } } | null;
      if (!res.ok || !body || !("items" in body)) {
        const msg = body && "error" in body ? body.error?.message : null;
        setErr(msg ?? "couldn't analyze photo — describe it in chat instead");
        return;
      }
      if (body.items.length === 0) {
        setErr("couldn't analyze photo — describe it in chat instead");
        return;
      }
      setResult(body);
    } catch {
      setErr("couldn't analyze photo — describe it in chat instead");
    } finally {
      setBusy(false);
    }
  }, []);

  function cleanup() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }

  function dismiss() {
    cleanup();
    onDismiss();
  }

  // Result view: editable confirm card.
  if (result && result.items.length > 0) {
    return (
      <div style={overlayStyle}>
        <div style={{ ...modalStyle, maxWidth: 480 }}>
          {previewUrl && (
            <img src={previewUrl} alt="meal" style={{ width: "100%", borderRadius: "12px 12px 0 0", display: "block" }} />
          )}
          <div style={{ padding: 12 }}>
            <LogConfirmCard mode="photo" items={result.items} onDismiss={dismiss} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={overlayStyle}>
      <div style={{ ...modalStyle, maxWidth: 400 }}>
        <button type="button" onClick={dismiss} className="link-btn" aria-label="Close" style={closeBtn}>
          <X size={20} />
        </button>
        {previewUrl ? (
          <img src={previewUrl} alt="meal preview" style={{ width: "100%", borderRadius: "12px 12px 0 0", display: "block" }} />
        ) : null}
        <div style={{ padding: 16, textAlign: "center" }}>
          {busy && <p className="muted">Analyzing photo…</p>}
          {err && <p style={{ color: "var(--warning)" }}>{err}</p>}
          {!busy && !err && (
            <>
              <p className="muted">Take or choose a photo of your meal.</p>
              <button type="button" onClick={() => inputRef.current?.click()} style={{ display: "inline-flex", alignItems: "center", gap: 6, marginTop: 12 }}>
                <Camera size={18} /> Choose photo
              </button>
            </>
          )}
          {err && (
            <button type="button" onClick={() => inputRef.current?.click()} style={{ marginTop: 12 }}>Try another photo</button>
          )}
        </div>
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          capture="environment"
          style={{ display: "none" }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleFile(f);
            e.target.value = "";
          }}
        />
      </div>
    </div>
  );
}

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
