import { test } from "node:test";
import assert from "node:assert/strict";
import { OFF_TO_SLUG, mapOffNutriments, convertOffMass } from "./off.ts";

test("OFF_TO_SLUG: every entry maps to a non-empty slug + canonical unit", () => {
  for (const [baseKey, meta] of Object.entries(OFF_TO_SLUG)) {
    assert.ok(meta.slug, `${baseKey} has empty slug`);
    assert.ok(meta.unit, `${baseKey} has empty unit`);
    assert.ok(
      ["g", "mg", "µg", "kcal"].includes(meta.unit),
      `${baseKey} unit "${meta.unit}" not canonical`,
    );
  }
});

test("mapOffNutriments: energy-kcal passes through as kcal", () => {
  const rows = mapOffNutriments({ "energy-kcal_100g": 250 });
  const energy = rows.find((r) => r.nutrient_slug === "energy");
  assert.ok(energy);
  assert.equal(energy!.amount_per_100g, 250);
  assert.equal(energy!.unit, "kcal");
});

test("mapOffNutriments: energy-kj converts to kcal (1 kcal = 4.184 kJ)", () => {
  const rows = mapOffNutriments({ "energy-kj_100g": 418.4 });
  const energy = rows.find((r) => r.nutrient_slug === "energy");
  assert.ok(energy);
  assert.equal(energy!.amount_per_100g, 100);
  assert.equal(energy!.unit, "kcal");
});

test("mapOffNutriments: energy-kcal preferred over energy-kj", () => {
  const rows = mapOffNutriments({
    "energy-kcal_100g": 200,
    "energy-kj_100g": 836.8,
  });
  const energy = rows.find((r) => r.nutrient_slug === "energy");
  assert.ok(energy);
  assert.equal(energy!.amount_per_100g, 200); // kcal wins
});

test("mapOffNutriments: salt_100g → sodium in mg (salt_g / 2.5 → mg)", () => {
  // 2.5g salt → 1g sodium → 1000mg
  const rows = mapOffNutriments({ "salt_100g": 2.5 });
  const sodium = rows.find((r) => r.nutrient_slug === "sodium");
  assert.ok(sodium);
  assert.equal(sodium!.amount_per_100g, 1000);
  assert.equal(sodium!.unit, "mg");
});

test("mapOffNutriments: sodium_100g (g) preferred over salt_100g", () => {
  // sodium_100g = 0.4g → 400mg. salt also present but should be ignored.
  const rows = mapOffNutriments({
    "sodium_100g": 0.4,
    "salt_100g": 2.5,
  });
  const sodium = rows.find((r) => r.nutrient_slug === "sodium");
  assert.ok(sodium);
  assert.equal(sodium!.amount_per_100g, 400);
  assert.equal(sodium!.unit, "mg");
});

test("mapOffNutriments: proteins/carbohydrates/fat map to canonical slugs", () => {
  const rows = mapOffNutriments({
    "proteins_100g": 5,
    "carbohydrates_100g": 30,
    "fat_100g": 10,
  });
  const protein = rows.find((r) => r.nutrient_slug === "protein");
  const carb = rows.find((r) => r.nutrient_slug === "carbohydrate");
  const fat = rows.find((r) => r.nutrient_slug === "fat");
  assert.ok(protein && carb && fat);
  assert.equal(protein!.unit, "g");
  assert.equal(carb!.unit, "g");
  assert.equal(fat!.unit, "g");
});

test("mapOffNutriments: minerals converted from g to canonical unit", () => {
  // iron_100g from OFF is in g (0.003g = 3mg)
  const rows = mapOffNutriments({ "iron_100g": 0.003 });
  const iron = rows.find((r) => r.nutrient_slug === "iron");
  assert.ok(iron);
  assert.equal(iron!.amount_per_100g, 3);
  assert.equal(iron!.unit, "mg");
});

test("mapOffNutriments: saturated-fat → sfa_total", () => {
  const rows = mapOffNutriments({ "saturated-fat_100g": 5 });
  const sfa = rows.find((r) => r.nutrient_slug === "sfa_total");
  assert.ok(sfa);
  assert.equal(sfa!.amount_per_100g, 5);
  assert.equal(sfa!.unit, "g");
});

test("mapOffNutriments: unknown keys are ignored", () => {
  const rows = mapOffNutriments({
    "proteins_100g": 5,
    "something-weird_100g": 999,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].nutrient_slug, "protein");
});

test("mapOffNutriments: empty nutriments → empty rows", () => {
  assert.deepEqual(mapOffNutriments({}), []);
});

test("convertOffMass: g → mg", () => {
  assert.equal(convertOffMass(1, "g", "mg"), 1000);
});

test("convertOffMass: g → µg", () => {
  assert.equal(convertOffMass(0.001, "g", "µg"), 1000);
});

test("convertOffMass: same unit returns same value", () => {
  assert.equal(convertOffMass(42, "mg", "mg"), 42);
});
