import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isValidTimezone,
  todayInTimezone,
  dateInTimezone,
  dateOffset,
  dateAdd,
  formatRelativeTime,
  formatAbsoluteTime,
} from "./time.ts";

test("isValidTimezone: returns true for valid IANA timezone", () => {
  assert.equal(isValidTimezone("Europe/Oslo"), true);
  assert.equal(isValidTimezone("UTC"), true);
  assert.equal(isValidTimezone("America/New_York"), true);
});

test("isValidTimezone: returns false for garbage / null / undefined", () => {
  assert.equal(isValidTimezone("Fake/Zone"), false);
  assert.equal(isValidTimezone(null), false);
  assert.equal(isValidTimezone(undefined), false);
  assert.equal(isValidTimezone(""), false);
});

test("todayInTimezone: returns YYYY-MM-DD format", () => {
  const result = todayInTimezone("UTC");
  assert.match(result, /^\d{4}-\d{2}-\d{2}$/);
});

test("todayInTimezone: falls back to UTC for invalid timezone", () => {
  const result = todayInTimezone("Fake/Zone");
  assert.match(result, /^\d{4}-\d{2}-\d{2}$/);
});

test("dateInTimezone: returns correct date for a known instant", () => {
  const result = dateInTimezone(new Date("2026-01-15T12:00:00Z"), "UTC");
  assert.equal(result, "2026-01-15");
});

test("dateInTimezone: handles timezone offset (UTC+2)", () => {
  const result = dateInTimezone(new Date("2026-01-15T23:00:00Z"), "Europe/Oslo");
  assert.equal(result, "2026-01-16");
});

test("dateOffset: subtracts days correctly (no wrap)", () => {
  assert.equal(dateOffset(1, "2026-08-10"), "2026-08-09");
  assert.equal(dateOffset(7, "2026-08-10"), "2026-08-03");
  assert.equal(dateOffset(0, "2026-08-10"), "2026-08-10");
});

test("dateOffset: wraps across month boundary", () => {
  assert.equal(dateOffset(1, "2026-08-01"), "2026-07-31");
  assert.equal(dateOffset(10, "2026-03-05"), "2026-02-23");
});

test("dateOffset: wraps across year boundary", () => {
  assert.equal(dateOffset(1, "2026-01-01"), "2025-12-31");
  assert.equal(dateOffset(365, "2026-01-01"), "2025-01-01");
});

test("dateOffset: handles leap day", () => {
  assert.equal(dateOffset(1, "2024-03-01"), "2024-02-29");
  assert.equal(dateOffset(1, "2023-03-01"), "2023-02-28");
});

test("dateAdd: adds days correctly (no wrap)", () => {
  assert.equal(dateAdd(1, "2026-08-10"), "2026-08-11");
  assert.equal(dateAdd(7, "2026-08-10"), "2026-08-17");
  assert.equal(dateAdd(0, "2026-08-10"), "2026-08-10");
});

test("dateAdd: wraps across month boundary", () => {
  assert.equal(dateAdd(1, "2026-08-31"), "2026-09-01");
  assert.equal(dateAdd(10, "2026-02-23"), "2026-03-05");
});

test("dateAdd: wraps across year boundary", () => {
  assert.equal(dateAdd(1, "2026-12-31"), "2027-01-01");
  assert.equal(dateAdd(365, "2026-01-01"), "2027-01-01");
});

test("dateAdd: handles leap day", () => {
  assert.equal(dateAdd(1, "2024-02-28"), "2024-02-29");
  assert.equal(dateAdd(1, "2023-02-28"), "2023-03-01");
});

test("dateOffset + dateAdd are symmetric", () => {
  assert.equal(dateAdd(7, dateOffset(7, "2026-08-10")), "2026-08-10");
  assert.equal(dateOffset(7, dateAdd(7, "2026-08-10")), "2026-08-10");
});

test("formatRelativeTime: returns 'now' for <10s ago", () => {
  const now = new Date("2026-08-10T12:00:00Z");
  const result = formatRelativeTime("2026-08-10T11:59:55Z", "UTC", now);
  assert.equal(result, "now");
});

test("formatRelativeTime: returns relative with 'ago' for <60s", () => {
  const now = new Date("2026-08-10T12:00:00Z");
  const result = formatRelativeTime("2026-08-10T11:59:30Z", "UTC", now);
  assert.ok(result.includes("second"), `expected 'second', got: ${result}`);
  assert.ok(result.includes("ago"), `expected 'ago', got: ${result}`);
});

test("formatRelativeTime: returns relative with 'ago' for <60m", () => {
  const now = new Date("2026-08-10T12:00:00Z");
  const result = formatRelativeTime("2026-08-10T11:30:00Z", "UTC", now);
  assert.ok(result.includes("minute"), `expected 'minute', got: ${result}`);
  assert.ok(result.includes("ago"), `expected 'ago', got: ${result}`);
});

test("formatRelativeTime: returns relative with 'ago' for <24h", () => {
  const now = new Date("2026-08-10T12:00:00Z");
  const result = formatRelativeTime("2026-08-10T08:00:00Z", "UTC", now);
  assert.ok(result.includes("hour"), `expected 'hour', got: ${result}`);
  assert.ok(result.includes("ago"), `expected 'ago', got: ${result}`);
});

test("formatRelativeTime: returns 'yesterday at __' for previous calendar day", () => {
  const now = new Date("2026-08-10T12:00:00Z");
  const result = formatRelativeTime("2026-08-09T11:00:00Z", "UTC", now);
  assert.ok(result.startsWith("yesterday at "), `expected 'yesterday at ...', got: ${result}`);
});

test("formatRelativeTime: returns absolute date for >48h", () => {
  const now = new Date("2026-08-10T12:00:00Z");
  const result = formatRelativeTime("2026-08-01T12:00:00Z", "UTC", now);
  assert.ok(!result.includes("ago"), `expected absolute date, got: ${result}`);
  assert.ok(!result.includes("yesterday"), `expected absolute date, got: ${result}`);
});

test("formatRelativeTime: returns absolute for future timestamps", () => {
  const now = new Date("2026-08-10T12:00:00Z");
  const result = formatRelativeTime("2026-08-11T12:00:00Z", "UTC", now);
  assert.ok(!result.includes("ago"), `expected absolute date for future, got: ${result}`);
});

test("formatAbsoluteTime: returns a non-empty localized string", () => {
  const result = formatAbsoluteTime("2026-08-10T12:00:00Z", "UTC");
  assert.ok(result.length > 0);
  assert.ok(result.includes("Aug"), `expected month abbreviation, got: ${result}`);
});
