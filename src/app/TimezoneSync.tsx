"use client";

import { useEffect } from "react";

// Auto-detects the browser's IANA timezone and saves it once, silently, so
// "today" on the server (nutrition summary, agent gap-checking) lines up
// with the user's actual local day instead of defaulting to UTC. Runs once
// per browser via localStorage; the server only renders this when the user
// hasn't set a timezone yet.
export function TimezoneSync() {
  useEffect(() => {
    if (localStorage.getItem("fs_tz_synced")) return;
    let tz: string;
    try {
      tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return;
    }
    if (!tz) return;
    fetch("/api/preferences", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ timezone: tz }),
    })
      .then((res) => {
        if (res.ok) localStorage.setItem("fs_tz_synced", "1");
      })
      .catch(() => {
        // silent — will retry next page load
      });
  }, []);
  return null;
}
