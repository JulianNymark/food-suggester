// Single source of truth for "what day is it" — every other module used to
// compute `new Date().toISOString().slice(0, 10)` independently (4+ places),
// which is always UTC and ignores the user's actual local day. That's why a
// meal logged at 11:51pm local time (already past midnight UTC, or not yet,
// depending on offset) could show up in /history (unfiltered) but silently
// miss the homepage's "today" summary (strict UTC-day match).
//
// Fix: every "today" computation goes through here and takes an IANA
// timezone. Callers that don't have a user's timezone yet fall back to UTC.

export const DEFAULT_TIMEZONE = "UTC";

// Validate a user-supplied IANA timezone name. Returns null if invalid so
// callers can safely fall back to the default instead of throwing.
export function isValidTimezone(tz: string | null | undefined): tz is string {
  if (!tz) return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// "YYYY-MM-DD" for the current instant, as seen in `timezone`.
export function todayInTimezone(timezone?: string | null): string {
  const tz = isValidTimezone(timezone) ? timezone : DEFAULT_TIMEZONE;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === "year")?.value ?? "1970";
  const m = parts.find((p) => p.type === "month")?.value ?? "01";
  const d = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${y}-${m}-${d}`; // en-CA already gives YYYY-MM-DD, but be explicit
}

// Full ISO-8601 instant, unaffected by timezone (storage is always UTC —
// only "which calendar day is this" is timezone-sensitive).
export function isoNow(): string {
  return new Date().toISOString();
}
