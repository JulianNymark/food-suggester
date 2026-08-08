// Single source of truth for "what day is it" — every other module used to
// compute `new Date().toISOString().slice(0, 10)` independently (4+ places),
// which is always UTC and ignores the user's actual local day. That's why a
// meal logged at 11:51pm local time (already past midnight UTC, or not yet,
// depending on offset) could show up in /history (unfiltered) but silently
// miss the homepage's "today" summary (strict UTC-day match).
//
// Fix: every "today" computation goes through here and takes an IANA
// timezone. Callers that don't have a user's timezone yet fall back to UTC.

import { subDays, addDays, format, formatDistanceStrict, differenceInCalendarDays } from "date-fns";
import { TZDate, tz } from "@date-fns/tz";

export const DEFAULT_TIMEZONE = "UTC";

// Validate a user-supplied IANA timezone name. Returns null if invalid so
// callers can safely fall back to the default instead of throwing.
export function isValidTimezone(tzName: string | null | undefined): tzName is string {
  if (!tzName) return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tzName });
    return true;
  } catch {
    return false;
  }
}

// "YYYY-MM-DD" for the current instant, as seen in `timezone`.
export function todayInTimezone(timezone?: string | null): string {
  const tzName = isValidTimezone(timezone) ? timezone : DEFAULT_TIMEZONE;
  return format(new TZDate(new Date(), tzName), "yyyy-MM-dd");
}

// Full ISO-8601 instant, unaffected by timezone (storage is always UTC —
// only "which calendar day is this" is timezone-sensitive).
export function isoNow(): string {
  return new Date().toISOString();
}

// Subtract `days` from a "YYYY-MM-DD" string, return new "YYYY-MM-DD".
export function dateOffset(days: number, from: string): string {
  return format(subDays(new TZDate(from + "T00:00:00Z", DEFAULT_TIMEZONE), days), "yyyy-MM-dd");
}

// Add `days` to a "YYYY-MM-DD" string, return new "YYYY-MM-DD".
export function dateAdd(days: number, from: string): string {
  return format(addDays(new TZDate(from + "T00:00:00Z", DEFAULT_TIMEZONE), days), "yyyy-MM-dd");
}

// "YYYY-MM-DD" for an arbitrary instant, as seen in `timezone`.
export function dateInTimezone(date: Date, timezone: string): string {
  return format(new TZDate(date, timezone), "yyyy-MM-dd");
}

// Human-facing timestamp — relative for the last 48h ("now", "3 minutes ago",
// "yesterday at 2:30 PM"), then a localized absolute date+time after that.
export function formatRelativeTime(
  isoTime: string,
  timezone?: string | null,
  now: Date = new Date(),
): string {
  const tzName = isValidTimezone(timezone) ? timezone : DEFAULT_TIMEZONE;
  const ctx = tz(tzName);
  const date = new TZDate(isoTime, tzName);
  const nowTz = new TZDate(now, tzName);

  const diffMs = nowTz.getTime() - date.getTime();
  const diffSec = Math.round(diffMs / 1000);
  const absDiffSec = Math.abs(diffSec);

  // Future timestamps — just show the absolute date.
  if (diffSec < -10) return formatAbsoluteTime(isoTime, tzName);

  if (absDiffSec < 10) return "now";

  if (absDiffSec < 86400) {
    return formatDistanceStrict(date, nowTz, { addSuffix: true, in: ctx });
  }

  // >24h — check if it was "yesterday" (calendar day in user's tz).
  const calendarDiff = differenceInCalendarDays(nowTz, date, { in: ctx });
  if (calendarDiff === 1) {
    const timeStr = format(date, "h:mm a");
    return `yesterday at ${timeStr}`;
  }

  // >48h — absolute localized date+time.
  if (absDiffSec >= 86400 * 2) {
    return formatAbsoluteTime(isoTime, tzName);
  }

  // Between 24h and 48h but not yesterday — fall back to relative distance.
  return formatDistanceStrict(date, nowTz, { addSuffix: true, in: ctx });
}

// Absolute localized date+time in the user's timezone.
export function formatAbsoluteTime(
  isoTime: string,
  timezone?: string | null,
): string {
  const tzName = isValidTimezone(timezone) ? timezone : DEFAULT_TIMEZONE;
  return format(new TZDate(isoTime, tzName), "MMM d, h:mm a");
}
