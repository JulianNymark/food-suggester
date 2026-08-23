import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";

const tmpDir = mkdtempSync(join(tmpdir(), "icons-test-"));
process.env.DATA_DIR = tmpDir;

const { getDb } = await import("@/lib/db");
const {
  mealIconSetKey,
  mealIconHashForItems,
  mealIconPendingForItems,
  ensureMealIcon,
  regenerateMealIcon,
} = await import("@/lib/icons");

const db = getDb();

// user 1 for the meals.user_id FK.
db.prepare(
  `INSERT INTO users (public_id, username, password_hash, is_admin) VALUES (?, ?, ?, 0)`,
).run("u1", "iconuser", "x");

function seedMealIcon(key: string, description: string, webp: Buffer) {
  const hash = createHash("sha256").update(webp).digest("hex").slice(0, 16);
  db.prepare(
    `INSERT INTO meal_icons (description_key, description, webp, content_hash) VALUES (?, ?, ?, ?)`,
  ).run(key, description, webp, hash);
  return hash;
}

function seedIngredient(name: string): number {
  db.prepare(`INSERT INTO ingredients (name, source) VALUES (?, 'test')`).run(name);
  return (
    db.prepare(`SELECT id FROM ingredients WHERE name = ?`).get(name) as { id: number }
  ).id;
}

function seedMeal(description: string, ingredientIds: number[]) {
  const info = db
    .prepare(
      `INSERT INTO meals (user_id, description, eaten_at, local_date) VALUES (?, ?, ?, ?)`,
    )
    .run(1, description, "2026-08-23T12:00:00Z", "2026-08-23") as {
    lastInsertRowid: number | bigint;
  };
  const mealId = Number(info.lastInsertRowid);
  for (const ingredientId of ingredientIds) {
    db.prepare(
      `INSERT INTO meal_items (meal_id, ingredient_id, grams) VALUES (?, ?, 100)`,
    ).run(mealId, ingredientId);
  }
  return mealId;
}

// ─── mealIconSetKey: the canonical ingredient-set key ───

test("mealIconSetKey: sorted unique ids, 'mi:' prefix", () => {
  assert.equal(mealIconSetKey([3, 1, 2, 1]), "mi:1,2,3");
  assert.equal(mealIconSetKey([42, 7]), "mi:7,42");
});

test("mealIconSetKey: fewer than 2 distinct ingredients → null (ingredient icon path)", () => {
  assert.equal(mealIconSetKey([5]), null);
  assert.equal(mealIconSetKey([5, 5, 5]), null);
  assert.equal(mealIconSetKey([]), null);
});

// ─── hash lookup keyed on the ingredient set ───

test("mealIconHashForItems: order-insensitive lookup by ingredient set", () => {
  const oatId = seedIngredient("oats");
  const bananaId = seedIngredient("banana");
  const key = mealIconSetKey([oatId, bananaId])!;
  seedMealIcon(key, "oatmeal with banana", Buffer.from("fake-webp-a"));
  const a = mealIconHashForItems([oatId, bananaId]);
  const b = mealIconHashForItems([bananaId, oatId, bananaId]);
  assert.ok(a);
  assert.equal(a, b);
});

test("mealIconHashForItems: different ingredient set → no hit", () => {
  const oatsId = (
    db.prepare(`SELECT id FROM ingredients WHERE name = 'oats'`).get() as { id: number }
  ).id;
  const kiwiId = seedIngredient("kiwi");
  assert.equal(mealIconHashForItems([oatsId, kiwiId]), null);
});

test("mealIconHashForItems: single-ingredient meal → always null (uses ingredient icon)", () => {
  assert.equal(mealIconHashForItems([1]), null);
});

test("mealIconPendingForItems: single-ingredient → never pending", () => {
  assert.equal(mealIconPendingForItems([1]), false);
});

// ─── ensureMealIcon: set-keyed, refuses single-item meals ───

test("ensureMealIcon: single-ingredient meal is a no-op (no meal icon exists for it)", async () => {
  const soloId = seedIngredient("protein bar");
  // Must resolve false WITHOUT attempting generation (no token in tests —
  // a generation attempt would fail asynchronously, not synchronously here).
  assert.equal(await ensureMealIcon([soloId], "protein bar", 1), false);
});

// ─── regenerateMealIcon: branches on the meal's ingredient set ───

test("regenerateMealIcon: multi-ingredient meal rerolls the set-keyed icon", async () => {
  const riceId = seedIngredient("rice");
  const beansId = seedIngredient("beans");
  const mealId = seedMeal("rice and beans", [riceId, beansId]);
  const key = mealIconSetKey([riceId, beansId])!;
  const hash = seedMealIcon(key, "rice and beans", Buffer.from("webp-rb"));
  assert.ok(mealIconHashForItems([beansId, riceId]));
  const r = regenerateMealIcon(mealId, 1);
  assert.equal(r.kind, "meal");
  // The old row is dropped; no token → the regen itself fails quietly,
  // leaving no icon behind (generation would run in prod).
  await r.done;
  const row = db
    .prepare(`SELECT content_hash FROM meal_icons WHERE description_key = ?`)
    .get(key);
  assert.equal(row, undefined);
  assert.notEqual(mealIconHashForItems([riceId, beansId]), hash);
});

test("regenerateMealIcon: single-ingredient meal rerolls the ingredient icon", async () => {
  const liverId = seedIngredient("liver");
  const mealId = seedMeal("liver", [liverId]);
  const r = regenerateMealIcon(mealId, 1);
  assert.equal(r.kind, "ingredient");
  await r.done;
});

test("regenerateMealIcon: unknown meal → not_found", () => {
  const r = regenerateMealIcon(999999, 1);
  assert.equal(r.kind, "not_found");
});
