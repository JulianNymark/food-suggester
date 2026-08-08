import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeDate } from "./HistoryCharts.tsx";

test("normalizeDate: converts non-zero-padded slash format to ISO", () => {
  assert.equal(normalizeDate("2026/8/8"), "2026-08-08");
  assert.equal(normalizeDate("2026/12/1"), "2026-12-01");
  assert.equal(normalizeDate("2026/1/31"), "2026-01-31");
});

test("normalizeDate: passes through already-zero-padded slash format", () => {
  assert.equal(normalizeDate("2026/08/08"), "2026-08-08");
  assert.equal(normalizeDate("2026/12/01"), "2026-12-01");
});

test("normalizeDate: normalizes dash-separated non-padded format", () => {
  assert.equal(normalizeDate("2026-8-8"), "2026-08-08");
  assert.equal(normalizeDate("2026-1-1"), "2026-01-01");
});

test("normalizeDate: passes through already-normalized ISO format", () => {
  assert.equal(normalizeDate("2026-08-08"), "2026-08-08");
  assert.equal(normalizeDate("2026-12-31"), "2026-12-31");
});

test("normalizeDate: handles single-digit month and day", () => {
  assert.equal(normalizeDate("2026/1/1"), "2026-01-01");
  assert.equal(normalizeDate("2026/9/5"), "2026-09-05");
});
