import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const tmpDir = mkdtempSync(join(tmpdir(), "chips-test-"));
process.env.DATA_DIR = tmpDir;

const { getDb } = await import("@/lib/db");
const { selectChips, scoreIngredient, nameMatchesExclusion, hourDistance } = await import("@/lib/chips");
const { todayInTimezone } = await import("@/lib/time");

const db = getDb();
const today = todayInTimezone("UTC");

// --- user + preferences ---
db.prepare(
  `INSERT INTO users (public_id, username, password_hash, is_admin) VALUES (?, ?, ?, 0)`,
).run("u1", "chipuser", "x");
db.prepare(
  `INSERT INTO preferences
     (user_id, weight_kg, gender, age, height_cm, lifestyle_activity,
      exercise_hours_per_week, exercise_intensity, timezone)
   VALUES (?, 70, 'male', 30, 170, 'sedentary', 0, 'moderate', 'UTC')`,
).run(1);

// --- nutrient: iron (storage_days=1 so 0 intake today → a real gap) ---
db.prepare(
  `INSERT INTO nutrients
     (slug, name, unit, category, rdi_value, rdi_kind, storage_days, gap_suppressed)
   VALUES (?, ?, ?, ?, ?, 'target', 1, 0)
   ON CONFLICT(slug) DO UPDATE SET rdi_value=excluded.rdi_value, rdi_kind='target', storage_days=1, gap_suppressed=0`,
).run("iron", "Iron", "mg", "mineral", 18);

// --- ingredients ---
// liver: iron-dense (6 mg/100g). rice: iron-poor (0.2 mg/100g).
// spinach: iron-dense too, used for the allergy test (matches "spinach").
// cracker: tiny iron (0.5 mg/100g) — eaten today so iron surfaces as a gap
// (nutritionGaps only flags nutrients the user partially consumed).
db.prepare(`INSERT INTO ingredients (name, source) VALUES (?, 'test')`).run("liver");
db.prepare(`INSERT INTO ingredients (name, source) VALUES (?, 'test')`).run("rice");
db.prepare(`INSERT INTO ingredients (name, source) VALUES (?, 'test')`).run("spinach");
db.prepare(`INSERT INTO ingredients (name, source) VALUES (?, 'test')`).run("cracker");
const insertIngNut = db.prepare(
  `INSERT INTO ingredient_nutrients (ingredient_id, nutrient_slug, amount_per_100g, unit, source)
   VALUES (?, ?, ?, 'mg', 'test')
   ON CONFLICT(ingredient_id, nutrient_slug) DO UPDATE SET amount_per_100g=excluded.amount_per_100g`,
);
insertIngNut.run(1, "iron", 6.0);   // liver
insertIngNut.run(2, "iron", 0.2);   // rice
insertIngNut.run(3, "iron", 2.9);   // spinach
insertIngNut.run(4, "iron", 0.5);   // cracker

// One meal of cracker (10g → 0.05mg iron ≈ 0.3% of 18mg RDI → iron is a gap).
const seedMeal = db
  .prepare(`INSERT INTO meals (user_id, description, eaten_at, local_date) VALUES (?, ?, ?, ?)`)
  .run(1, "cracker", `${today}T08:00:00Z`, today);
db.prepare(`INSERT INTO meal_items (meal_id, ingredient_id, grams) VALUES (?, ?, 10)`).run(
  Number(seedMeal.lastInsertRowid),
  4, // cracker
);

// ─── pure function tests ───

test("scoreIngredient: iron-dense ingredient scores higher than iron-poor", () => {
  const gaps = [{ slug: "iron", name: "Iron", deficit: 18 }];
  const liverAmt = new Map([["iron", 6.0]]);
  const riceAmt = new Map([["iron", 0.2]]);
  const liver = scoreIngredient({ id: 1, name: "liver" }, gaps, liverAmt, 100);
  const rice = scoreIngredient({ id: 2, name: "rice" }, gaps, riceAmt, 100);
  assert.ok(liver.score > rice.score, `liver ${liver.score} should beat rice ${rice.score}`);
  assert.equal(liver.topGapSlug, "iron");
});

test("scoreIngredient: no gaps → zero score", () => {
  const s = scoreIngredient({ id: 1, name: "x" }, [], new Map(), 100);
  assert.equal(s.score, 0);
  assert.equal(s.topGapSlug, null);
});

test("scoreIngredient: contribution caps at 1 per nutrient", () => {
  // 1000 mg/100g * 100g / 18 deficit = ~55 → capped at 1.
  const gaps = [{ slug: "iron", name: "Iron", deficit: 18 }];
  const amt = new Map([["iron", 1000]]);
  const s = scoreIngredient({ id: 1, name: "mega" }, gaps, amt, 100);
  assert.equal(s.score, 1);
});

test("nameMatchesExclusion: word-boundary match catches allergen", () => {
  assert.ok(nameMatchesExclusion("Peanut butter", ["peanut"]));
  assert.ok(nameMatchesExclusion("dry roasted peanuts", ["peanut"]));
  assert.ok(!nameMatchesExclusion("rice", ["peanut"]));
  // 'rice' shouldn't match inside 'price'
  assert.ok(!nameMatchesExclusion("price", ["rice"]));
});

test("nameMatchesExclusion: multi-word exclusion", () => {
  assert.ok(nameMatchesExclusion("Peanut butter toast", ["peanut butter"]));
  assert.ok(!nameMatchesExclusion("peanut", ["peanut butter"]));
});

test("hourDistance: circular wraparound", () => {
  assert.equal(hourDistance(23, 1), 2);
  assert.equal(hourDistance(12, 12), 0);
  assert.equal(hourDistance(6, 18), 12);
  assert.equal(hourDistance(0, 23), 1);
});

// ─── DB-backed selectChips tests ───

test("selectChips: ranks iron-dense liver first when iron is the only meaningful gap", () => {
  // No meals logged → iron deficit = 18. Liver (6mg) > spinach (2.9) > rice (0.2).
  const chips = selectChips(1, undefined, today);
  assert.ok(chips.length > 0, "should return chips");
  // Liver should rank ahead of rice.
  const liverIdx = chips.findIndex((c) => c.name === "liver");
  const riceIdx = chips.findIndex((c) => c.name === "rice");
  assert.ok(liverIdx >= 0, "liver should be a chip");
  if (riceIdx >= 0) {
    assert.ok(liverIdx < riceIdx, `liver (${liverIdx}) should rank before rice (${riceIdx})`);
  }
  // Reason mentions iron.
  const liver = chips[liverIdx];
  assert.match(liver.reason, /iron/i);
});

test("selectChips: allergy exclusion drops the allergen", () => {
  db.prepare(`UPDATE preferences SET allergies = ? WHERE user_id = ?`).run("spinach", 1);
  const chips = selectChips(1, undefined, today);
  assert.ok(!chips.some((c) => c.name === "spinach"), "spinach should be excluded by allergy");
  // liver still present
  assert.ok(chips.some((c) => c.name === "liver"));
  // reset allergy
  db.prepare(`UPDATE preferences SET allergies = NULL WHERE user_id = ?`).run(1);
});

test("selectChips: ingredient eaten today is excluded (variety)", () => {
  // Log a meal of liver today → liver should drop out of chips.
  const m = db
    .prepare(`INSERT INTO meals (user_id, description, eaten_at, local_date) VALUES (?, ?, ?, ?)`)
    .run(1, "liver", `${today}T12:00:00Z`, today);
  db.prepare(`INSERT INTO meal_items (meal_id, ingredient_id, grams) VALUES (?, ?, 100)`).run(
    Number(m.lastInsertRowid),
    1, // liver
  );
  const chips = selectChips(1, undefined, today);
  assert.ok(!chips.some((c) => c.name === "liver"), "liver eaten today should be excluded");
  // spinach/rice still eligible
  assert.ok(chips.some((c) => c.name === "spinach"));
});
