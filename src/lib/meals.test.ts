import { test } from "node:test";
import assert from "node:assert/strict";
import { effectiveRdi, type RdiRow } from "./meals.ts";

const baseRow: RdiRow = {
  slug: "x",
  rdi_value: null,
  rdi_per_kg_value: null,
  rdi_value_male: null,
  rdi_value_female: null,
  rdi_pct_kcal_min: null,
  rdi_pct_kcal_max: null,
  rdi_kind: "target",
  rdi_ceiling_hard_pct: null,
  rdi_ceiling_soft_pct: null,
  storage_days: null,
  gap_suppressed: null,
};

const profile = { weightKg: 70, gender: "male" as const, tdeeKcal: 2500 };

test("effectiveRdi: energy slug returns TDEE", () => {
  const r = { ...baseRow, slug: "energy" };
  assert.equal(effectiveRdi(r, profile), 2500);
});

test("effectiveRdi: per-kg coefficient beats AMDR", () => {
  const r = {
    ...baseRow,
    slug: "protein",
    rdi_per_kg_value: 0.8,
    rdi_pct_kcal_min: 10,
    rdi_pct_kcal_max: 35,
  };
  assert.equal(effectiveRdi(r, profile), 56); // 0.8 * 70 = 56
});

test("effectiveRdi: AMDR → grams via TDEE (carb, 4 kcal/g)", () => {
  const r = {
    ...baseRow,
    slug: "carbohydrate",
    rdi_pct_kcal_min: 45,
    rdi_pct_kcal_max: 65,
  };
  // midPct = 55; (2500 * 0.55) / 4 = 343.75 → 343.8
  assert.equal(effectiveRdi(r, profile), 343.8);
});

test("effectiveRdi: AMDR → grams via TDEE (fat, 9 kcal/g)", () => {
  const r = {
    ...baseRow,
    slug: "fat",
    rdi_pct_kcal_min: 20,
    rdi_pct_kcal_max: 35,
  };
  // midPct = 27.5; (2500 * 0.275) / 9 = 76.388… → 76.4
  assert.equal(effectiveRdi(r, profile), 76.4);
});

test("effectiveRdi: gendered male target when no per-kg/AMDR", () => {
  const r = { ...baseRow, slug: "zinc", rdi_value_male: 11, rdi_value: 9 };
  assert.equal(effectiveRdi(r, profile), 11);
});

test("effectiveRdi: gendered female target for female profile", () => {
  const r = {
    ...baseRow,
    slug: "zinc",
    rdi_value_male: 11,
    rdi_value_female: 8,
    rdi_value: 9,
  };
  assert.equal(effectiveRdi(r, { ...profile, gender: "female" }), 8);
});

test("effectiveRdi: 'other' gender falls back to general rdi_value", () => {
  const r = {
    ...baseRow,
    slug: "zinc",
    rdi_value_male: 11,
    rdi_value_female: 8,
    rdi_value: 9,
  };
  assert.equal(effectiveRdi(r, { ...profile, gender: null }), 9);
});

test("effectiveRdi: returns null when nothing is set", () => {
  assert.equal(effectiveRdi(baseRow, profile), null);
});

test("effectiveRdi: per-kg of 0 does not starve the AMDR path (falls through)", () => {
  // rdi_per_kg_value <= 0 should NOT be used; fall to AMDR if present.
  const r = {
    ...baseRow,
    slug: "carbohydrate",
    rdi_per_kg_value: 0,
    rdi_pct_kcal_min: 45,
    rdi_pct_kcal_max: 65,
  };
  assert.equal(effectiveRdi(r, profile), 343.8);
});
