import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

const DATA_DIR = process.env.DATA_DIR ?? "./data";
const DB_PATH = join(DATA_DIR, "food.db");

let _db: Database.Database | null = null;

const SCHEMA = /* sql */ `
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  is_admin      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS settings (
  id                INTEGER PRIMARY KEY CHECK (id = 1),
  registration_open INTEGER NOT NULL DEFAULT 1,
  max_users         INTEGER NOT NULL DEFAULT 25
);
INSERT OR IGNORE INTO settings (id, registration_open, max_users) VALUES (1, 1, 25);

CREATE TABLE IF NOT EXISTS preferences (
  user_id              INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  diet                 TEXT,        -- omnivore|vegetarian|vegan|pescatarian|halal|kosher|other
  allergies            TEXT,        -- free text / comma-separated
  quick_easy           INTEGER NOT NULL DEFAULT 0,
  disliked_ingredients TEXT,        -- free text / comma-separated
  notes                TEXT,
  weight_kg            REAL,        -- body weight; used for g/kg RDIs (e.g. protein). NULL = use default.
  gender               TEXT,        -- male|female|other|NULL (unspecified)
  timezone             TEXT,        -- IANA tz, e.g. "Europe/Oslo". NULL = UTC.
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS nutrients (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  slug            TEXT NOT NULL UNIQUE,          -- canonical key e.g. "vitamin_c"
  name            TEXT NOT NULL,                 -- display "Vitamin C"
  unit            TEXT NOT NULL,                 -- "mg", "µg", "g", "kcal"
  category        TEXT,                          -- macro|vitamin|mineral|other
  description     TEXT,                          -- plain-language explanation
  rdi_value       REAL,                          -- general-adult / average fallback; NULL = unknown, agent will look up
  rdi_per_kg_value REAL,                         -- NULL = flat RDI; else per-kg-bodyweight/day coefficient (e.g. protein 0.8g/kg) — takes precedence over rdi_value when set
  rdi_value_male  REAL,                          -- gender-specific target for adult males; NULL = use rdi_value
  rdi_value_female REAL,                          -- gender-specific target for adult females; NULL = use rdi_value
  rdi_source_url  TEXT,
  rdi_source_name TEXT,
  rdi_fetched_at  TEXT,
  notes           TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS ingredients (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  name             TEXT NOT NULL UNIQUE,
  source           TEXT,                         -- "usda" | "web" | "llm"
  usda_fdc_id      INTEGER,
  last_verified_at TEXT,
  raw              TEXT,                         -- JSON blob of original response
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS ingredient_nutrients (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  ingredient_id   INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  nutrient_slug   TEXT NOT NULL,                 -- joins nutrients.slug
  amount_per_100g REAL NOT NULL,
  unit            TEXT NOT NULL,
  source          TEXT,
  fetched_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE (ingredient_id, nutrient_slug)
);

CREATE TABLE IF NOT EXISTS meals (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  eaten_at    TEXT NOT NULL,                     -- ISO-8601 the user ate it
  notes       TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS meal_items (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  meal_id       INTEGER NOT NULL REFERENCES meals(id) ON DELETE CASCADE,
  ingredient_id INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE RESTRICT,
  grams         REAL NOT NULL,
  portion_text  TEXT                             -- user's phrasing "largeish portion"
);

-- API quota snapshot — one row per external provider, overwritten on every
-- call with whatever the provider's rate-limit headers last reported.
CREATE TABLE IF NOT EXISTS api_quota (
  provider    TEXT PRIMARY KEY,               -- "usda"
  limit_value INTEGER,                        -- X-RateLimit-Limit
  remaining   INTEGER,                        -- X-RateLimit-Remaining
  updated_at  TEXT NOT NULL
);

-- LLM token/cost usage — one row per completion, so we can sum globally or
-- per-user. Cost is in USD (OpenRouter reports "credits" ~= USD).
CREATE TABLE IF NOT EXISTS llm_usage (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id           INTEGER REFERENCES users(id) ON DELETE SET NULL,
  tag               TEXT,                     -- call site, e.g. "agent_loop", "breakdown"
  model             TEXT,
  prompt_tokens     INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens      INTEGER NOT NULL DEFAULT 0,
  cost_usd          REAL NOT NULL DEFAULT 0,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- indexes
CREATE INDEX IF NOT EXISTS idx_meals_user_eaten ON meals (user_id, eaten_at);
CREATE INDEX IF NOT EXISTS idx_meal_items_meal ON meal_items (meal_id);
CREATE INDEX IF NOT EXISTS idx_ingredient_nutrients_ing ON ingredient_nutrients (ingredient_id);
CREATE INDEX IF NOT EXISTS idx_ingredients_name ON ingredients (name);
CREATE INDEX IF NOT EXISTS idx_llm_usage_user ON llm_usage (user_id);
CREATE INDEX IF NOT EXISTS idx_llm_usage_created ON llm_usage (created_at);
`;

function migrate(db: Database.Database) {
  const cols = db
    .prepare(`PRAGMA table_info(users)`)
    .all() as { name: string }[];
  const has = new Set(cols.map((c) => c.name));
  if (!has.has("password_hash")) {
    db.exec(`ALTER TABLE users ADD COLUMN password_hash TEXT`);
    db.exec(`UPDATE users SET password_hash = '!:unset' WHERE password_hash IS NULL`);
  }
  const settingsCols = db
    .prepare(`PRAGMA table_info(settings)`)
    .all() as { name: string }[];
  const settingsHas = new Set(settingsCols.map((c) => c.name));
  if (!settingsHas.has("max_users")) {
    db.exec(`ALTER TABLE settings ADD COLUMN max_users INTEGER NOT NULL DEFAULT 25`);
  }

  const nutrientCols = db
    .prepare(`PRAGMA table_info(nutrients)`)
    .all() as { name: string }[];
  const nutrientHas = new Set(nutrientCols.map((c) => c.name));
  if (!nutrientHas.has("description")) {
    db.exec(`ALTER TABLE nutrients ADD COLUMN description TEXT`);
  }
  if (!nutrientHas.has("rdi_per_kg_value")) {
    db.exec(`ALTER TABLE nutrients ADD COLUMN rdi_per_kg_value REAL`);
  }
  if (!nutrientHas.has("rdi_value_male")) {
    db.exec(`ALTER TABLE nutrients ADD COLUMN rdi_value_male REAL`);
  }
  if (!nutrientHas.has("rdi_value_female")) {
    db.exec(`ALTER TABLE nutrients ADD COLUMN rdi_value_female REAL`);
  }

  const prefCols = db
    .prepare(`PRAGMA table_info(preferences)`)
    .all() as { name: string }[];
  const prefHas = new Set(prefCols.map((c) => c.name));
  if (!prefHas.has("weight_kg")) {
    db.exec(`ALTER TABLE preferences ADD COLUMN weight_kg REAL`);
  }
  if (!prefHas.has("gender")) {
    db.exec(`ALTER TABLE preferences ADD COLUMN gender TEXT`);
  }
  if (!prefHas.has("timezone")) {
    db.exec(`ALTER TABLE preferences ADD COLUMN timezone TEXT`);
  }

  // One-time fixup: a prior RDI extraction stored the per-kg coefficient
  // (e.g. protein 0.8) in rdi_value with unit "g/kg" and rdi_per_kg_value
  // NULL, so effectiveRdi() treated 0.8 as the flat daily total (20g meal →
  // 2577% RDI). Strip "/kg" from the unit, move the small value into
  // rdi_per_kg_value, and replace rdi_value with a ~70kg fallback. Idempotent
  // — only touches rows still carrying a "/kg" unit.
  const badUnits = db
    .prepare(`SELECT slug, unit, rdi_value, rdi_per_kg_value FROM nutrients WHERE unit LIKE '%/kg'`)
    .all() as { slug: string; unit: string; rdi_value: number | null; rdi_per_kg_value: number | null }[];
  for (const row of badUnits) {
    const baseUnit = row.unit.replace(/\/kg\s*$/i, "").trim();
    let rdiValue = row.rdi_value;
    let rdiPerKg = row.rdi_per_kg_value;
    if (rdiPerKg == null && rdiValue != null && rdiValue > 0 && rdiValue <= 10) {
      rdiPerKg = rdiValue;
      rdiValue = Math.round(rdiValue * 70 * 10) / 10;
    }
    db.prepare(
      `UPDATE nutrients SET unit = ?, rdi_value = ?, rdi_per_kg_value = ? WHERE slug = ?`,
    ).run(baseUnit, rdiValue, rdiPerKg, row.slug);
  }
}

export function getDb(): Database.Database {
  if (_db) return _db;
  mkdirSync(dirname(DB_PATH), { recursive: true });
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA);
  migrate(db);
  _db = db;
  return db;
}
