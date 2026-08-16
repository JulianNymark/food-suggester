import { test } from "node:test";
import assert from "node:assert/strict";
import { mapUsdaNutrient, mapFineliNutrient } from "./nutrients.ts";

// USDA nutrient-number → canonical slug. Migration 15 had to fix a batch
// of B-vitamin + mineral mappings that were colliding with each other. Spot
// check that the canonical slugs are distinct and correct.

const USDA_CASES: Array<[string, string, string]> = [
  ["404", "mg", "thiamin"],
  ["405", "mg", "riboflavin"],
  ["406", "mg", "niacin"],
  ["415", "mg", "vitamin_b6"],
  ["418", "ug", "vitamin_b12"],
  ["417", "ug", "folate"],
  ["317", "ug", "selenium"],
  ["305", "mg", "phosphorus"],
  ["315", "mg", "manganese"],
];

for (const [num, unit, expected] of USDA_CASES) {
  test(`mapUsdaNutrient: USDA #${num} → ${expected}`, () => {
    const m = mapUsdaNutrient(num, unit);
    assert.equal(m?.slug, expected);
  });
}

test("mapUsdaNutrient: B-vitamin + mineral slugs are distinct (not swapped)", () => {
  const slugs = new Set<string>();
  for (const [, , slug] of USDA_CASES) {
    assert.ok(!slugs.has(slug), `slug ${slug} appeared twice — mapping collision`);
    slugs.add(slug);
  }
});

test("mapUsdaNutrient: unknown number returns null", () => {
  assert.equal(mapUsdaNutrient("9999", "mg"), null);
});

test("mapUsdaNutrient: unit is normalized (UG → µg)", () => {
  const m = mapUsdaNutrient("317", "UG");
  assert.equal(m?.unit, "µg");
});

// Fineli EUFDNAME → canonical slug. Same collision-prone set.

const FINELI_CASES: Array<[string, string]> = [
  ["THIA", "thiamin"],
  ["RIBF", "riboflavin"],
  ["NIA", "niacin"],
  ["VITPYRID", "vitamin_b6"],
  ["VITB12", "vitamin_b12"],
  ["FOL", "folate"],
  ["SE", "selenium"],
  ["P", "phosphorus"],
  ["MN", "manganese"],
];

for (const [code, expected] of FINELI_CASES) {
  test(`mapFineliNutrient: ${code} → ${expected}`, () => {
    const m = mapFineliNutrient(code);
    assert.equal(m?.slug, expected);
  });
}

test("mapFineliNutrient: case-insensitive (lowercase input)", () => {
  assert.equal(mapFineliNutrient("thia")?.slug, "thiamin");
  assert.equal(mapFineliNutrient("vitb12")?.slug, "vitamin_b12");
});

test("mapFineliNutrient: unknown code returns null", () => {
  assert.equal(mapFineliNutrient("ZZZ"), null);
});
