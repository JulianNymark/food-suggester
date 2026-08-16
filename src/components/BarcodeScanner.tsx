"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import { BrowserMultiFormatReader, type IScannerControls } from "@zxing/browser";
import { BarcodeFormat, DecodeHintType } from "@zxing/library";
import { X } from "lucide-react";
import { LogConfirmCard } from "./LogConfirmCard";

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

type BarcodeResult = {
  found: boolean;
  ingredient?: Ingredient;
  product_quantity?: number | null;
  serving_size?: string | null;
};

export function BarcodeScanner({ onDismiss }: { onDismiss: () => void }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<BarcodeResult | null>(null);
  const [scanning, setScanning] = useState(false);

  const stop = useCallback(() => {
    if (controlsRef.current) {
      controlsRef.current.stop();
      controlsRef.current = null;
    }
    setScanning(false);
  }, []);

  // Lock background scroll while the modal is open so the page behind
  // doesn't move when the user scrolls inside the modal.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    // Camera access (navigator.mediaDevices.getUserMedia) is only available in
    // a secure context — HTTPS or localhost. On a plain-http LAN IP (e.g.
    // testing on a phone via http://192.168.x.x), navigator.mediaDevices is
    // undefined and zxing throws an opaque "undefined is not an object" error.
    // Catch it up front with an actionable message.
    if (!navigator.mediaDevices?.getUserMedia) {
      setErr(
        window.isSecureContext
          ? "This browser blocked camera access. Try the Photo button or describe it in chat instead."
          : "Camera needs HTTPS or localhost — a local http:// IP won't work. Open the deployed HTTPS URL, or describe it in chat.",
      );
      setLoading(false);
      return;
    }
    const hints = new Map();
    hints.set(DecodeHintType.POSSIBLE_FORMATS, [
      BarcodeFormat.EAN_13,
      BarcodeFormat.EAN_8,
      BarcodeFormat.UPC_A,
      BarcodeFormat.UPC_E,
    ]);
    const reader = new BrowserMultiFormatReader(hints);
    setLoading(true);
    reader
      .decodeFromVideoDevice(undefined, videoRef.current!, (result, _err, controls) => {
        if (cancelled) {
          controls.stop();
          return;
        }
        controlsRef.current = controls;
        setScanning(true);
        setLoading(false);
        if (result) {
          const code = result.getText();
          controls.stop();
          controlsRef.current = null;
          setScanning(false);
          lookup(code);
        }
      })
      .catch((e) => {
        if (cancelled) return;
        setErr(`Camera error: ${(e as Error).message}`);
        setLoading(false);
      });
    return () => {
      cancelled = true;
      if (controlsRef.current) {
        controlsRef.current.stop();
        controlsRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function lookup(code: string) {
    setErr(null);
    try {
      const res = await fetch(`/api/ingredients/barcode/${encodeURIComponent(code)}`);
      const body = (await res.json().catch(() => null)) as BarcodeResult | null;
      if (!res.ok || !body) {
        setErr("Lookup failed.");
        return;
      }
      setResult(body);
    } catch {
      setErr("Network error.");
    }
  }

  if (result && !result.found) {
    return (
      <div style={overlayStyle}>
        <div style={modalStyle}>
          <button type="button" onClick={onDismiss} className="link-btn" aria-label="Close" style={closeBtn}>
            <X size={20} />
          </button>
          <p>Not in OpenFoodFacts — describe it in chat instead.</p>
          <button type="button" onClick={onDismiss} style={{ marginTop: 12 }}>OK</button>
        </div>
      </div>
    );
  }

  if (result?.found && result.ingredient) {
    return (
      <div style={overlayStyle}>
        <div style={{ ...modalStyle, maxWidth: 400 }}>
          <LogConfirmCard
            mode="barcode"
            ingredient={result.ingredient}
            productName={result.ingredient.name}
            productQuantity={result.product_quantity}
            servingSize={result.serving_size}
            onDismiss={onDismiss}
          />
        </div>
      </div>
    );
  }

  return (
    <div style={overlayStyle}>
      <div style={{ ...modalStyle, padding: 0, overflow: "hidden", maxWidth: 400 }}>
        <button type="button" onClick={onDismiss} className="link-btn" aria-label="Close" style={closeBtn}>
          <X size={20} />
        </button>
        <video
          ref={videoRef}
          style={{ width: "100%", display: "block", background: "#000" }}
          playsInline
        />
        {loading && (
          <p className="muted" style={{ padding: 16, textAlign: "center" }}>
            Starting camera…
          </p>
        )}
        {err && (
          <p style={{ color: "var(--warning)", padding: 16, textAlign: "center" }}>
            {err}
          </p>
        )}
        {scanning && !err && (
          <p className="muted" style={{ padding: 16, textAlign: "center" }}>
            Point at a barcode…
          </p>
        )}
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
