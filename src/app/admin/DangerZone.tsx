"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";

export default function DangerZone() {
  const router = useRouter();
  const [expanded, setExpanded] = useState(false);
  const [wipeOpen, setWipeOpen] = useState(false);
  const [wiping, setWiping] = useState(false);

  async function wipeDb() {
    setWiping(true);
    const res = await fetch("/api/admin/wipe-db", { method: "POST" });
    setWiping(false);
    setWipeOpen(false);
    if (res.ok) {
      // Session cookie is now stale (user row gone) — send to login.
      router.replace("/login");
    } else {
      setExpanded(true);
    }
  }

  return (
    <section
      className="card"
      style={{
        marginTop: 12,
        borderColor: "var(--danger)",
        borderWidth: 1,
      }}
    >
      <details
        open={expanded}
        onToggle={(e) => setExpanded((e.target as HTMLDetailsElement).open)}
      >
        <summary
          style={{
            cursor: "pointer",
            color: "var(--danger)",
            fontWeight: 600,
            listStyle: "none",
            display: "flex",
            alignItems: "center",
            gap: 6,
          }}
        >
          <ChevronRight
            size={16}
            style={{
              transform: expanded ? "rotate(90deg)" : "none",
              transition: "transform 0.15s ease",
              flexShrink: 0,
            }}
            aria-hidden
          />
          ⚠ Danger zone
        </summary>
        <div style={{ marginTop: 12 }}>
          <p className="muted" style={{ marginBottom: 12 }}>
            Wipe the entire SQLite database (all users, meals, ingredients,
            settings). The schema is re-created empty on the next request. You
            will be logged out — your account stops existing.
          </p>
          <button
            onClick={() => setWipeOpen(true)}
            style={{
              borderColor: "var(--danger)",
              color: "var(--danger)",
              fontWeight: 600,
            }}
          >
            Wipe database
          </button>
        </div>
      </details>

      <ConfirmDialog
        open={wipeOpen}
        onOpenChange={setWipeOpen}
        title="Wipe the entire database?"
        description={
          "This will PERMANENTLY DELETE the entire database — all users, meals, " +
          "ingredients, settings, everything. The schema is re-created empty on " +
          "next request.\n\nYou will be logged out (your user row vanishes)."
        }
        confirmLabel="Wipe database"
        cancelLabel="Cancel"
        destructive
        busy={wiping}
        onConfirm={wipeDb}
        requireText={{ label: 'Type "wipe" to confirm:', match: "wipe" }}
      />
    </section>
  );
}
