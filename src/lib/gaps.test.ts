import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Set DATA_DIR BEFORE db.ts is imported (it reads process.env.DATA_DIR at
// module load). A per-test-file temp dir keeps this isolated from the
// real ./data and from other test files (node --test runs each file in its
// own process).
const tmpDir = mkdtempSync(join(tmpdir(), "gaps-test-"));
process.env.DATA_DIR = tmpDir;

const { getDb } = await import("@/lib/db");
const { nutritionGaps } = await import("@/lib/meals");
const { todayInTimezone, dateOffset } = await import("@/lib/time");

const today = todayInTimezone("UTC");
const yesterday = dateOffset(1, today);
const twoDaysAgo = dateOffset(2, today);

const db = getDb();

// --- seed two users + preferences ---
db.prepare(
  `INSERT INTO users (public_id, username, password_hash, is_admin) VALUES (?, ?, ?, 0)`,
).run("u1", "user1", "x");
db.prepare(
  `INSERT INTO users (public_id, username, password_hash, is_admin) VALUES (?, ?, ?, 0)`,
).run("u2", "user2", "x");
for (const userId of [1, 2]) {
  db.prepare(
    `INSERT INTO preferences
       (user_id, weight_kg, gender, age, height_cm, lifestyle_activity,
        exercise_hours_per_week, exercise_intensity, timezone)
     VALUES (?, 70, 'male', 30, 170, 'sedentary', 0, 'moderate', 'UTC')`,
  ).run(userId);
}

// --- seed test-only nutrient definitions (controlled storage_days / kind) ---
// Slugs are test-prefixed so they don't collide with the bootstrapped seed.
const insertNutrient = db.prepare(
  `INSERT INTO nutrients
     (slug, name, unit, category, rdi_value, rdi_per_kg_value,
      rdi_value_male, rdi_value_female, rdi_pct_kcal_min, rdi_pct_kcal_max,
      rdi_kind, rdi_ceiling_hard_pct, rdi_ceiling_soft_pct, storage_days, gap_suppressed)
   VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?, NULL, ?, ?, ?)
   ON CONFLICT(slug) DO UPDATE SET
     rdi_value=excluded.rdi_value, rdi_per_kg_value=excluded.rdi_per_kg_value,
     rdi_kind=excluded.rdi_kind, rdi_ceiling_soft_pct=excluded.rdi_ceiling_soft_pct,
     storage_days=excluded.storage_days, gap_suppressed=excluded.gap_suppressed`,
);
// storage_days=30, low intake → trend_confidence ~0.03 < 0.25 → preliminary
insertNutrient.run("test_gap_long", "TestLong", "mg", "mineral", 100, "target", 100, 30, 0);
// storage_days=7, 3 days of data → trend_days=3 < min(5,7)=5 → preliminary
insertNutrient.run("test_gap_short", "TestShort", "mg", "vitamin", 100, "target", 100, 7, 0);
// over threshold today + over trend → absent from gaps/preliminary
insertNutrient.run("test_gap_ok", "TestOk", "mg", "mineral", 100, "target", 100, 14, 0);
// gap_suppressed=1 → never appears in gaps/preliminary/ceilings
insertNutrient.run("test_suppressed", "TestSupp", "mg", "other", 100, "target", 100, 14, 1);
// macro, per-kg 0.8 → rdi 56g; fed 80g → ~143% → always in gaps
insertNutrient.run("test_protein_macro", "TestProtein", "g", "macro", 0, "target", null, 1, 0);
db.prepare(
  `UPDATE nutrients SET rdi_per_kg_value=0.8 WHERE slug='test_protein_macro'`,
).run();
// ceiling under soft (50% < 100) → NOT in ceilings
insertNutrient.run("test_sodium_ceil", "TestSodium", "mg", "mineral", 2300, "ceiling", 100, 1, 0);
// ceiling over soft (200% ≥ 50) → IN ceilings
insertNutrient.run("test_sugar_ceil", "TestSugar", "g", "other", 10, "ceiling", 50, 1, 0);

// --- ingredients + nutrient values ---
db.prepare(`INSERT INTO ingredients (name, source) VALUES (?, 'test')`).run("ingA");
db.prepare(`INSERT INTO ingredients (name, source) VALUES (?, 'test')`).run("ingB");
const ingA = 1;
const ingB = 2;

const insertIngNut = db.prepare(
  `INSERT INTO ingredient_nutrients (ingredient_id, nutrient_slug, amount_per_100g, unit, source)
   VALUES (?, ?, ?, 'mg', 'test')
   ON CONFLICT(ingredient_id, nutrient_slug) DO UPDATE SET amount_per_100g=excluded.amount_per_100g`,
);
// ingA carries user-1's nutrients (amounts per 100g)
insertIngNut.run(ingA, "test_gap_long", 10);   // 10mg → 10% of 100
insertIngNut.run(ingA, "test_gap_ok", 200);    // 200mg → 200% of 100 (not a gap)
insertIngNut.run(ingA, "test_suppressed", 10); // would be a gap but suppressed
insertIngNut.run(ingA, "test_protein_macro", 80); // 80g, rdi 56 → 143%
insertIngNut.run(ingA, "test_sodium_ceil", 1150); // 50% of 2300, under soft
insertIngNut.run(ingA, "test_sugar_ceil", 20);    // 20g, rdi 10 → 200% ≥ soft 50
// ingB carries user-2's short-storage micro
insertIngNut.run(ingB, "test_gap_short", 10);  // 10mg → 10% of 100

// fix unit for the macro one (grams)
db.prepare(`UPDATE ingredient_nutrients SET unit='g' WHERE ingredient_id=? AND nutrient_slug='test_protein_macro'`).run(ingA);
db.prepare(`UPDATE ingredient_nutrients SET unit='g' WHERE ingredient_id=? AND nutrient_slug='test_sugar_ceil'`).run(ingA);

// --- meals ---
const insertMeal = db.prepare(
  `INSERT INTO meals (user_id, description, eaten_at, local_date) VALUES (?, ?, ?, ?)`,
);
const insertItem = db.prepare(
  `INSERT INTO meal_items (meal_id, ingredient_id, grams) VALUES (?, ?, 100)`,
);
// user 1: one meal today, 100g of ingA
let m = insertMeal.run(1, "A", `${today}T12:00:00Z`, today);
insertItem.run(Number(m.lastInsertRowid), ingA);
// user 2: three meals (today, yesterday, two-days-ago), each 100g of ingB
for (const d of [twoDaysAgo, yesterday, today]) {
  m = insertMeal.run(2, "B", `${d}T12:00:00Z`, d);
  insertItem.run(Number(m.lastInsertRowid), ingB);
}

const gaps1 = nutritionGaps(1, today, {
  diet: null, allergies: null, quick_easy: false, disliked_ingredients: null,
  notes: null, gender: "male", weight_kg: 70, weight_kg_set: true, age: 30,
  age_set: true, height_cm: 170, height_cm_set: true,
  lifestyle_activity: "sedentary", lifestyle_activity_set: true,
  exercise_hours_per_week: 0, exercise_hours_per_week_set: true,
  exercise_intensity: "moderate", exercise_intensity_set: true,
  activity_level: "sedentary", activity_level_set: true,
  timezone: "UTC", timezone_set: true, pinned_model: null, pinned_endpoint: null,
}, 80);

const gaps2 = nutritionGaps(2, today, {
  diet: null, allergies: null, quick_easy: false, disliked_ingredients: null,
  notes: null, gender: "male", weight_kg: 70, weight_kg_set: true, age: 30,
  age_set: true, height_cm: 170, height_cm_set: true,
  lifestyle_activity: "sedentary", lifestyle_activity_set: true,
  exercise_hours_per_week: 0, exercise_hours_per_week_set: true,
  exercise_intensity: "moderate", exercise_intensity_set: true,
  activity_level: "sedentary", activity_level_set: true,
  timezone: "UTC", timezone_set: true, pinned_model: null, pinned_endpoint: null,
}, 80);

const slug = (arr: { slug: string }[]) => new Set(arr.map((g) => g.slug));

test("nutritionGaps: low-confidence long-storage micro → preliminary, not gaps", () => {
  const g = slug(gaps1.gaps);
  const p = slug(gaps1.preliminary_gaps);
  assert.ok(p.has("test_gap_long"), "test_gap_long should be in preliminary_gaps");
  assert.ok(!g.has("test_gap_long"), "test_gap_long should NOT be in gaps");
});

test("nutritionGaps: short-storage micro with <5 trend-days → preliminary, not gaps", () => {
  const g = slug(gaps2.gaps);
  const p = slug(gaps2.preliminary_gaps);
  assert.ok(p.has("test_gap_short"), "test_gap_short should be in preliminary_gaps");
  assert.ok(!g.has("test_gap_short"), "test_gap_short should NOT be in gaps");
});

test("nutritionGaps: gap_suppressed nutrient never appears anywhere", () => {
  const g = slug(gaps1.gaps);
  const p = slug(gaps1.preliminary_gaps);
  const c = slug(gaps1.ceilings);
  assert.ok(!g.has("test_suppressed"));
  assert.ok(!p.has("test_suppressed"));
  assert.ok(!c.has("test_suppressed"));
});

test("nutritionGaps: ceiling under soft pct is absent from ceilings", () => {
  const c = slug(gaps1.ceilings);
  assert.ok(!c.has("test_sodium_ceil"), "under-soft ceiling should not be flagged");
});

test("nutritionGaps: ceiling over soft pct appears in ceilings", () => {
  const c = slug(gaps1.ceilings);
  assert.ok(c.has("test_sugar_ceil"), "over-soft ceiling should be flagged");
});

test("nutritionGaps: macros always present in gaps even over 100%", () => {
  const g = gaps1.gaps.filter((x) => x.slug === "test_protein_macro");
  assert.equal(g.length, 1, "test_protein_macro should be in gaps");
  assert.ok(g[0].pct > 100, `expected >100%, got ${g[0].pct}`);
});

test("nutritionGaps: nutrient over threshold absent from gaps and preliminary", () => {
  const g = slug(gaps1.gaps);
  const p = slug(gaps1.preliminary_gaps);
  assert.ok(!g.has("test_gap_ok"), "over-threshold nutrient should not be a gap");
  assert.ok(!p.has("test_gap_ok"), "over-threshold nutrient should not be preliminary");
});
