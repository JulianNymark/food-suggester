import Database from "better-sqlite3";
import { randomBytes, createHash } from "node:crypto";
import { mkdirSync, unlinkSync, readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { NUTRIENT_SEED } from "@/lib/nutrientSeed";
import { isValidTimezone, dateInTimezone } from "@/lib/time";

const DATA_DIR = process.env.DATA_DIR ?? "./data";
const DB_PATH = join(DATA_DIR, "food.db");

let _db: Database.Database | null = null;

// Opaque, non-sequential external user id (16 random bytes, base64url ≈ 22 chars).
// Used in the session cookie, API responses, and admin URLs — never the integer PK.
export function newPublicId(): string {
  return randomBytes(16).toString("base64url");
}

const SCHEMA = /* sql */ `
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  public_id     TEXT NOT NULL UNIQUE,   -- opaque random base64url (~22 chars); the only id ever exposed externally (cookies, API, admin URLs)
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
  age                  INTEGER,     -- years; used for TDEE (Mifflin-St Jeor). NULL = use default.
  height_cm            REAL,        -- used for TDEE. NULL = use default.
  activity_level       TEXT,        -- sedentary|light|moderate|active|very_active. NULL = use default.
  timezone             TEXT,        -- IANA tz, e.g. "Europe/Oslo". NULL = UTC.
  pinned_model         TEXT,        -- OpenRouter model slug the user pinned (e.g. "openai/gpt-5-mini"). NULL = use default cost-optimized routing on glm-5.2.
  pinned_endpoint      TEXT,        -- OpenRouter provider endpoint tag (e.g. "crusoe/fp8") within the pinned_model. NULL = auto-pick cheapest.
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
  rdi_pct_kcal_min REAL,                         -- AMDR lower bound, % of daily calories (carbs/fat/protein only)
  rdi_pct_kcal_max REAL,                         -- AMDR upper bound, % of daily calories — takes precedence over rdi_value when rdi_per_kg_value is unset and a TDEE is available
  rdi_source_url  TEXT,
  rdi_source_name TEXT,
  rdi_fetched_at  TEXT,
  rdi_kind        TEXT NOT NULL DEFAULT 'target', -- target|ceiling — over 100% is fine/good (target: vitamins, protein, fiber...) vs something to minimize (ceiling: sodium, saturated fat, added sugars, trans fat, cholesterol)
  rdi_ceiling_hard_pct REAL,                     -- ceiling nutrients only: %RDI at which the progress bar is fully red. NULL = generic default (150) in code. Per-nutrient override — e.g. trans fat should redden fast (no safe level), cholesterol/approximated-sugar can be more lenient. One-time seed default, agent-adjustable via update_nutrient.
  rdi_ceiling_soft_pct REAL,                     -- ceiling nutrients only: %RDI at which the green→red gradient STARTS. NULL = generic default (100) — bar stays green up to 100% then reddens. Lower = redden sooner, for nutrients with no safe/needed intake where even a little should read as "watch this" (e.g. added sugars: 10, so the bar visibly warms from 10% on). Agent-adjustable via update_nutrient.
  storage_days    INTEGER,                       -- how long the body can sustain normal function without intake before deficiency symptoms begin (e.g. vitamin C ≈ 14 days, vitamin B12 ≈ 1000+ days). Drives rolling-average gap computation: macros = 1 (daily), short-storage micros = 7-14, long-storage = 30-90. NULL = unknown, treated as 1 (today only).
  gap_suppressed  INTEGER NOT NULL DEFAULT 0,    -- 1 = never flag this nutrient as a gap/preliminary_gap/ceiling (still shows in nutrition summary with intake + %RDI). Use for nutrients where the data sources (USDA/Fineli) systematically don't report values for most foods (biotin, choline, chloride, chromium) — a "gap" would be a data artifact, not a real deficiency.
  notes           TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS ingredients (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  name                TEXT NOT NULL UNIQUE,
  source              TEXT,                         -- "usda" | "web" | "llm" | "unresolved"
  source_url          TEXT,                          -- retail/store web page URL (for web-sourced ingredients — the exact product page)
  usda_fdc_id         INTEGER,
  fineli_food_id      INTEGER,
  last_verified_at   TEXT,                          -- last time nutrition was (re)fetched from upstream
  verification_status TEXT NOT NULL DEFAULT 'auto',  -- auto|verified|corrected — agent's judgement of the stored data
  agent_verified_at   TEXT,                          -- when the agent last sanity-checked / corrected this entry (null = never reviewed)
  verification_notes  TEXT,                          -- optional free-text from the agent about what it changed / confirmed
  raw                 TEXT,                          -- JSON blob of original response
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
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
  eaten_at    TEXT NOT NULL,                     -- ISO-8601 UTC instant the user ate it
  local_date  TEXT NOT NULL DEFAULT '',          -- YYYY-MM-DD calendar date in the user's tz at eaten_at; precomputed so SQL can filter/group by local day without IANA tz support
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
  model              TEXT,
  prompt_tokens     INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens      INTEGER NOT NULL DEFAULT 0,
  cost_usd          REAL NOT NULL DEFAULT 0,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- Known duplicate-nutrient mappings, registered by the agent when it spots
-- two slugs that measure the SAME physical quantity (e.g. "energy_kj" is
-- "energy" in kilojoules — we standardize on kcal, so energy_kj is a
-- duplicate of energy). scan_data_quality uses this to flag
-- ingredients carrying more than one slug from the same group, so the agent
-- can judge which value is correct (world knowledge + web search) and
-- collapse them. One row per (source, target); target is the canonical slug
-- we keep.
CREATE TABLE IF NOT EXISTS nutrient_overlaps (
  source_slug TEXT NOT NULL,          -- the duplicate slug (e.g. "energy_kj")
  target_slug TEXT NOT NULL,          -- the canonical slug to keep (e.g. "energy")
  note        TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  PRIMARY KEY (source_slug, target_slug)
);

-- Chat turns: the rolling message log. Replaces the in-memory window Map —
-- survives refresh/navigation (client re-hydrates from GET /api/chat/turns)
-- and survives process restart (data is on the fly.io volume). Sliding window:
-- agent reads last 2 rows (1 user + 1 assistant) for "undo that" context;
-- 24h expiry swept at boot. status='pending' marks an assistant turn whose
-- agent loop is still running; the client polls until it flips to done/error.
CREATE TABLE IF NOT EXISTS chat_turns (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        TEXT NOT NULL,              -- 'user' | 'assistant'
  content     TEXT NOT NULL,
  transcript  TEXT,                       -- JSON array of TranscriptEntry (assistant turns only); updated incrementally as tool calls complete
  status      TEXT NOT NULL DEFAULT 'done', -- 'pending' | 'done' | 'error'
  error       TEXT,                       -- error message when status='error'
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- indexes
CREATE INDEX IF NOT EXISTS idx_meals_user_eaten ON meals (user_id, eaten_at);
CREATE INDEX IF NOT EXISTS idx_meals_user_local_date ON meals (user_id, local_date);
CREATE INDEX IF NOT EXISTS idx_meal_items_meal ON meal_items (meal_id);
CREATE INDEX IF NOT EXISTS idx_ingredient_nutrients_ing ON ingredient_nutrients (ingredient_id);
CREATE INDEX IF NOT EXISTS idx_ingredients_name ON ingredients (name);
CREATE INDEX IF NOT EXISTS idx_llm_usage_user ON llm_usage (user_id);
CREATE INDEX IF NOT EXISTS idx_llm_usage_created ON llm_usage (created_at);
CREATE INDEX IF NOT EXISTS idx_chat_turns_user ON chat_turns (user_id, id);
CREATE INDEX IF NOT EXISTS idx_chat_turns_pending ON chat_turns (user_id, status) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  description TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
`;

// ─── Migration system ───────────────────────────────────────────────
// Tracked, numbered migrations (Flyway-style). Each migration runs exactly
// once — recorded in schema_migrations — and is never re-run, even if its
// internal guard condition would match again. This replaces the old
// approach of idempotent if-statements that ran every boot and could be
// re-triggered by future code changes.
//
// Rules (see coddy.tech/docs/sqlite/migrations, adhdecode.com, Flyway):
//   1. Migrations are numbered consecutively starting at 1. No gaps.
//   2. Each runs inside a transaction with the schema_migrations INSERT.
//   3. NEVER edit a shipped migration. Add a new one.
//   4. One migration per logical change.
//   5. The up() function keeps an internal idempotency check (e.g. column
//      exists?) as a bootstrap safety net for existing DBs that have the
//      change already applied but no schema_migrations table yet. After
//      the first run, the tracking table is the sole gatekeeper.
//
// To add a new migration:
//   1. Increment the version number (next = MIGRATIONS.length + 1)
//   2. Add it to the MIGRATIONS array below
//   3. Never reuse a version number
type Migration = {
  version: number;
  description: string;
  up: (db: Database.Database) => void;
};

function runMigrations(db: Database.Database, migrations: Migration[]): void {
  const applied = new Set(
    db.prepare(`SELECT version FROM schema_migrations`).all().map((r: any) => r.version),
  );
  let ran = 0;
  for (const m of migrations) {
    if (applied.has(m.version)) continue;
    const txn = db.transaction(() => {
      m.up(db);
      db.prepare(
        `INSERT INTO schema_migrations (version, description) VALUES (?, ?)`,
      ).run(m.version, m.description);
    });
    txn();
    console.log(`[db] migration ${m.version} applied: ${m.description}`);
    ran++;
  }
  if (ran > 0) {
    console.log(`[db] ${ran} migration${ran === 1 ? "" : "s"} applied (now at version ${migrations.length})`);
  } else {
    console.log(`[db] migrations up to date (${migrations.length} applied, latest version ${migrations.length})`);
  }
}

// Parse a Fineli CSV line with semicolon delimiter and European decimal
// (1698,30 → 1698.30). Handles quoted fields containing semicolons.
function parseFineliCsvLine(line: string): string[] {
  const fields: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') inQuotes = false;
      else cur += ch;
    } else {
      if (ch === '"') inQuotes = true;
      else if (ch === ";") { fields.push(cur); cur = ""; }
      else cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

// Parse a European decimal number: "1698,30" → 1698.30, "" → null.
function parseFineliNumber(s: string): number | null {
  const t = s.trim();
  if (!t) return null;
  return Number(t.replace(",", ".")) || null;
}

// Bulk-load Fineli reference data from CSV files shipped in src/data/fineli/.
// In production (standalone output), the CSVs are copied to ./fineli-data/
// (see Dockerfile). In dev, they're at src/data/fineli/.
function loadFineliData(db: Database.Database): void {
  const dirs = ["./fineli-data", "./src/data/fineli", "../src/data/fineli"];
  let fineliDir: string | null = null;
  for (const d of dirs) {
    if (existsSync(join(d, "food.csv"))) { fineliDir = d; break; }
  }
  if (!fineliDir) {
    console.warn("[db] migration 17: Fineli CSVs not found — skipping load. Fineli lookup will be unavailable.");
    return;
  }

  const readCsv = (name: string): string[] => {
    const path = join(fineliDir!, name);
    return readFileSync(path, "utf-8").split(/\r?\n/).filter(Boolean);
  };

  // Build food ID → name maps from foodname_EN.csv and foodname_FI.csv.
  const enNames = new Map<number, string>();
  const fiNames = new Map<number, string>();
  for (const lang of ["EN", "FI"] as const) {
    const lines = readCsv(`foodname_${lang}.csv`);
    for (let i = 1; i < lines.length; i++) {
      const [idStr, name] = parseFineliCsvLine(lines[i]);
      const id = Number(idStr);
      if (Number.isFinite(id) && name) {
        (lang === "EN" ? enNames : fiNames).set(id, name);
      }
    }
  }

  // Load foods.
  const foodsLines = readCsv("food.csv");
  const insertFood = db.prepare(
    `INSERT OR IGNORE INTO fineli_foods (id, name_en, name_fi, food_type, process, ed_port) VALUES (?, ?, ?, ?, ?, ?)`,
  );
  let foodCount = 0;
  const foodTx = db.transaction(() => {
    for (let i = 1; i < foodsLines.length; i++) {
      const [idStr, _name, foodType, process, edPortStr] = parseFineliCsvLine(foodsLines[i]);
      const id = Number(idStr);
      if (!Number.isFinite(id)) continue;
      insertFood.run(id, enNames.get(id) ?? null, fiNames.get(id) ?? null, foodType || null, process || null, parseFineliNumber(edPortStr));
      foodCount++;
    }
  });
  foodTx();
  console.log(`[db] migration 17: loaded ${foodCount} Fineli foods`);

  // Load component values.
  const valuesLines = readCsv("component_value.csv");
  const insertValue = db.prepare(
    `INSERT OR IGNORE INTO fineli_component_values (food_id, eufdname, best_value, acqtype, methtype) VALUES (?, ?, ?, ?, ?)`,
  );
  let valueCount = 0;
  const valueTx = db.transaction(() => {
    for (let i = 1; i < valuesLines.length; i++) {
      const [foodIdStr, eufdname, bestLocStr, acqtype, methtype] = parseFineliCsvLine(valuesLines[i]);
      const foodId = Number(foodIdStr);
      if (!Number.isFinite(foodId) || !eufdname) continue;
      const bestValue = parseFineliNumber(bestLocStr);
      insertValue.run(foodId, eufdname.toUpperCase(), bestValue, acqtype || null, methtype || null);
      valueCount++;
    }
  });
  valueTx();
  console.log(`[db] migration 17: loaded ${valueCount} Fineli component values`);
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    description: "users: add password_hash column",
    up: (db) => {
      const cols = db.prepare(`PRAGMA table_info(users)`).all() as { name: string }[];
      if (!new Set(cols.map((c) => c.name)).has("password_hash")) {
        db.exec(`ALTER TABLE users ADD COLUMN password_hash TEXT`);
        db.exec(`UPDATE users SET password_hash = '!:unset' WHERE password_hash IS NULL`);
      }
    },
  },
  {
    version: 2,
    description: "users: add public_id column + backfill",
    up: (db) => {
      const cols = db.prepare(`PRAGMA table_info(users)`).all() as { name: string }[];
      if (!new Set(cols.map((c) => c.name)).has("public_id")) {
        db.exec(`ALTER TABLE users ADD COLUMN public_id TEXT`);
        const rows = db.prepare(`SELECT id FROM users WHERE public_id IS NULL`).all() as { id: number }[];
        const upd = db.prepare(`UPDATE users SET public_id = ? WHERE id = ? AND public_id IS NULL`);
        for (const row of rows) {
          for (;;) {
            try { upd.run(newPublicId(), row.id); break; } catch { /* collision — retry */ }
          }
        }
        db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_public_id ON users(public_id)`);
      }
    },
  },
  {
    version: 3,
    description: "settings: add max_users column",
    up: (db) => {
      const cols = db.prepare(`PRAGMA table_info(settings)`).all() as { name: string }[];
      if (!new Set(cols.map((c) => c.name)).has("max_users")) {
        db.exec(`ALTER TABLE settings ADD COLUMN max_users INTEGER NOT NULL DEFAULT 25`);
      }
    },
  },
  {
    version: 4,
    description: "nutrients: add RDI metadata columns (description, per_kg, gendered, AMDR, kind, ceiling_pct)",
    up: (db) => {
      const cols = db.prepare(`PRAGMA table_info(nutrients)`).all() as { name: string }[];
      const has = new Set(cols.map((c) => c.name));
      const addIfMissing = (name: string, sql: string) => { if (!has.has(name)) db.exec(sql); };
      addIfMissing("description", `ALTER TABLE nutrients ADD COLUMN description TEXT`);
      addIfMissing("rdi_per_kg_value", `ALTER TABLE nutrients ADD COLUMN rdi_per_kg_value REAL`);
      addIfMissing("rdi_value_male", `ALTER TABLE nutrients ADD COLUMN rdi_value_male REAL`);
      addIfMissing("rdi_value_female", `ALTER TABLE nutrients ADD COLUMN rdi_value_female REAL`);
      addIfMissing("rdi_pct_kcal_min", `ALTER TABLE nutrients ADD COLUMN rdi_pct_kcal_min REAL`);
      addIfMissing("rdi_pct_kcal_max", `ALTER TABLE nutrients ADD COLUMN rdi_pct_kcal_max REAL`);
      addIfMissing("rdi_kind", `ALTER TABLE nutrients ADD COLUMN rdi_kind TEXT NOT NULL DEFAULT 'target'`);
      addIfMissing("rdi_ceiling_hard_pct", `ALTER TABLE nutrients ADD COLUMN rdi_ceiling_hard_pct REAL`);
      addIfMissing("rdi_ceiling_soft_pct", `ALTER TABLE nutrients ADD COLUMN rdi_ceiling_soft_pct REAL`);
    },
  },
  {
    version: 5,
    description: "ingredients: add verification columns (status, verified_at, notes)",
    up: (db) => {
      const cols = db.prepare(`PRAGMA table_info(ingredients)`).all() as { name: string }[];
      const has = new Set(cols.map((c) => c.name));
      if (!has.has("verification_status")) db.exec(`ALTER TABLE ingredients ADD COLUMN verification_status TEXT NOT NULL DEFAULT 'auto'`);
      if (!has.has("agent_verified_at")) db.exec(`ALTER TABLE ingredients ADD COLUMN agent_verified_at TEXT`);
      if (!has.has("verification_notes")) db.exec(`ALTER TABLE ingredients ADD COLUMN verification_notes TEXT`);
    },
  },
  {
    version: 6,
    description: "preferences: add biometric + activity columns (weight, gender, age, height, activity_level, timezone, provider_tags)",
    up: (db) => {
      const cols = db.prepare(`PRAGMA table_info(preferences)`).all() as { name: string }[];
      const has = new Set(cols.map((c) => c.name));
      const addIfMissing = (name: string, sql: string) => { if (!has.has(name)) db.exec(sql); };
      addIfMissing("weight_kg", `ALTER TABLE preferences ADD COLUMN weight_kg REAL`);
      addIfMissing("gender", `ALTER TABLE preferences ADD COLUMN gender TEXT`);
      addIfMissing("age", `ALTER TABLE preferences ADD COLUMN age INTEGER`);
      addIfMissing("height_cm", `ALTER TABLE preferences ADD COLUMN height_cm REAL`);
      addIfMissing("activity_level", `ALTER TABLE preferences ADD COLUMN activity_level TEXT`);
      addIfMissing("timezone", `ALTER TABLE preferences ADD COLUMN timezone TEXT`);
      addIfMissing("provider_tags", `ALTER TABLE preferences ADD COLUMN provider_tags TEXT`);
    },
  },
  {
    version: 7,
    description: "preferences: add lifestyle_activity + exercise_hours_per_week + exercise_intensity columns",
    up: (db) => {
      const cols = db.prepare(`PRAGMA table_info(preferences)`).all() as { name: string }[];
      const has = new Set(cols.map((c) => c.name));
      if (!has.has("lifestyle_activity")) db.exec(`ALTER TABLE preferences ADD COLUMN lifestyle_activity TEXT`);
      if (!has.has("exercise_hours_per_week")) db.exec(`ALTER TABLE preferences ADD COLUMN exercise_hours_per_week REAL`);
      if (!has.has("exercise_intensity")) db.exec(`ALTER TABLE preferences ADD COLUMN exercise_intensity TEXT`);
    },
  },
  {
    version: 8,
    description: "preferences: backfill lifestyle/exercise from old activity_level + remap intensity enum (light→easy, intense→vigorous)",
    up: (db) => {
      const map: Record<string, { lifestyle: string; hours: number; intensity: string }> = {
        sedentary: { lifestyle: "sedentary", hours: 0, intensity: "easy" },
        light: { lifestyle: "light", hours: 0, intensity: "easy" },
        moderate: { lifestyle: "moderate", hours: 4, intensity: "moderate" },
        active: { lifestyle: "active", hours: 7, intensity: "vigorous" },
        very_active: { lifestyle: "active", hours: 12, intensity: "vigorous" },
      };
      const rows = db.prepare(`SELECT user_id, activity_level FROM preferences WHERE lifestyle_activity IS NULL`).all() as { user_id: number; activity_level: string | null }[];
      const upd = db.prepare(`UPDATE preferences SET lifestyle_activity = ?, exercise_hours_per_week = ?, exercise_intensity = ? WHERE user_id = ? AND lifestyle_activity IS NULL`);
      for (const row of rows) {
        const m = map[row.activity_level ?? "sedentary"] ?? map.sedentary;
        upd.run(m.lifestyle, m.hours, m.intensity, row.user_id);
      }
      db.prepare(`UPDATE preferences SET exercise_intensity = 'easy' WHERE exercise_intensity = 'light'`).run();
      db.prepare(`UPDATE preferences SET exercise_intensity = 'vigorous' WHERE exercise_intensity = 'intense'`).run();
    },
  },
  {
    version: 9,
    description: "meals: add local_date column + backfill from eaten_at + timezone",
    up: (db) => {
      const cols = db.prepare(`PRAGMA table_info(meals)`).all() as { name: string }[];
      if (!new Set(cols.map((c) => c.name)).has("local_date")) {
        db.exec(`ALTER TABLE meals ADD COLUMN local_date TEXT NOT NULL DEFAULT ''`);
      }
      const stale = db.prepare(
        `SELECT m.id, m.eaten_at, p.timezone FROM meals m LEFT JOIN preferences p ON p.user_id = m.user_id WHERE m.local_date = ''`,
      ).all() as { id: number; eaten_at: string; timezone: string | null }[];
      const upd = db.prepare(`UPDATE meals SET local_date = ? WHERE id = ?`);
      for (const row of stale) {
        const tzName = isValidTimezone(row.timezone) ? row.timezone! : "UTC";
        upd.run(dateInTimezone(new Date(row.eaten_at), tzName), row.id);
      }
    },
  },
  {
    version: 10,
    description: "nutrients: fix /kg units (move coefficient to rdi_per_kg_value, strip unit suffix)",
    up: (db) => {
      const bad = db.prepare(`SELECT slug, unit, rdi_value, rdi_per_kg_value FROM nutrients WHERE unit LIKE '%/kg'`).all() as { slug: string; unit: string; rdi_value: number | null; rdi_per_kg_value: number | null }[];
      for (const row of bad) {
        const baseUnit = row.unit.replace(/\/kg\s*$/i, "").trim();
        let rdiValue = row.rdi_value;
        let rdiPerKg = row.rdi_per_kg_value;
        if (rdiPerKg == null && rdiValue != null && rdiValue > 0 && rdiValue <= 10) {
          rdiPerKg = rdiValue;
          rdiValue = Math.round(rdiValue * 70 * 10) / 10;
        }
        db.prepare(`UPDATE nutrients SET unit = ?, rdi_value = ?, rdi_per_kg_value = ? WHERE slug = ?`).run(baseUnit, rdiValue, rdiPerKg, row.slug);
      }
    },
  },
  {
    version: 11,
    description: "nutrients: re-categorize added_sugars→macro, sugars→other",
    up: (db) => {
      db.prepare(`UPDATE nutrients SET category = 'macro' WHERE slug = 'added_sugars'`).run();
      db.prepare(`UPDATE nutrients SET category = 'other', name = 'Total sugars' WHERE slug = 'sugars'`).run();
    },
  },
  {
    version: 12,
    description: "nutrients: bump protein RDI from 0.8 g/kg (deficiency floor) to 1.2 g/kg (2026 ISSN optimal basal)",
    up: (db) => {
      const old = db.prepare(`SELECT slug FROM nutrients WHERE slug = 'protein' AND rdi_per_kg_value = 0.8`).get() as { slug: string } | undefined;
      if (old) {
        db.prepare(`UPDATE nutrients SET rdi_per_kg_value = 1.2, rdi_value = 84 WHERE slug = 'protein'`).run();
      }
    },
  },
  {
    version: 13,
    description: "nutrients: add storage_days column (body storage duration in days — drives rolling-average gap computation)",
    up: (db) => {
      const cols = db.prepare(`PRAGMA table_info(nutrients)`).all() as { name: string }[];
      if (!new Set(cols.map((c) => c.name)).has("storage_days")) {
        db.exec(`ALTER TABLE nutrients ADD COLUMN storage_days INTEGER`);
      }
    },
  },
  {
    version: 14,
    description: "nutrients: correct storage_days for potassium (1→7) and magnesium/zinc/copper/selenium (14→30) per Merck Manual depletion timelines",
    up: (db) => {
      // Potassium: large intracellular pool (~110g); days-weeks to deplete, not
      // daily like sodium/chloride. 1-day window caused false alarms on short
      // tracking histories.
      db.prepare(`UPDATE nutrients SET storage_days = 7 WHERE slug = 'potassium' AND storage_days = 1`).run();
      // Magnesium, zinc, copper, selenium: body stores last weeks-months
      // (Merck: "trace mineral deficiencies do not often develop spontaneously
      // in adults on ordinary diets" except iodine/iron/zinc). 14 days was
      // too short — flagged temporary dips the body's stores easily cover.
      db.prepare(`UPDATE nutrients SET storage_days = 30 WHERE slug = 'magnesium' AND storage_days = 14`).run();
      db.prepare(`UPDATE nutrients SET storage_days = 30 WHERE slug = 'zinc' AND storage_days = 14`).run();
      db.prepare(`UPDATE nutrients SET storage_days = 30 WHERE slug = 'copper' AND storage_days = 14`).run();
      db.prepare(`UPDATE nutrients SET storage_days = 30 WHERE slug = 'selenium' AND storage_days = 14`).run();
    },
  },
  {
    version: 15,
    description: "ingredients: clear USDA-sourced B-vitamin + mineral rows that were stored under wrong slugs due to USDA_TO_SLUG map keyed by internal ids instead of nutrient numbers",
    up: (db) => {
      // The old USDA_TO_SLUG map was keyed by USDA internal nutrient IDs
      // (e.g. 1165) instead of stable nutrient numbers (e.g. "404"). This
      // caused systematic mislabeling: thiamin values stored as vitamin_b6,
      // riboflavin as vitamin_b12, niacin as riboflavin, etc. Agent-corrected
      // rows (source='agent') are left alone — only source='usda' rows are
      // cleared so they re-fetch correctly on next access.
      const affected = [
        "thiamin", "riboflavin", "niacin", "vitamin_b6", "vitamin_b12",
        "folate", "pantothenic_acid", "folic_acid", "folate_food", "folate_dfe",
        "vitamin_k", "choline", "selenium", "phosphorus", "manganese",
        "iodine", "water", "caffeine", "theobromine", "cholesterol",
        "carotene_beta", "carotene_alpha", "lycopene", "lutein_zeaxanthin",
        "trans_fat", "sfa_total", "mufa_total", "pufa_total",
        "sfa_4_0", "sfa_6_0", "sfa_8_0", "sfa_10_0", "sfa_12_0",
        "sfa_14_0", "sfa_16_0", "sfa_18_0",
        "mufa_16_1", "mufa_18_1", "mufa_20_1", "mufa_22_1",
        "pufa_18_2", "pufa_18_3", "pufa_18_4", "pufa_20_4",
        "pufa_20_5_epa", "pufa_22_5_dpa", "pufa_22_6_dha",
      ];
      const placeholders = affected.map(() => "?").join(",");
      const result = db.prepare(
        `DELETE FROM ingredient_nutrients
         WHERE source = 'usda'
           AND nutrient_slug IN (${placeholders})`,
      ).run(...affected);
      if (result.changes > 0) {
        console.log(`[db] migration 15: cleared ${result.changes} mislabeled USDA nutrient rows (will re-fetch on next access)`);
      }
    },
  },
  {
    version: 16,
    description: "ingredients: collapse stray LLM-namer slugs (carbohydrates→carbohydrate, saturated_fat→sfa_total, vitamin_b12_added→vitamin_b12)",
    up: (db) => {
      // The LLM nutrient namer occasionally produced variant slugs that don't
      // match the canonical USDA-derived ones. Merge them into the canonical
      // slug so they join against seeded RDI values.
      // 'carbohydrates' (plural) → 'carbohydrate'
      const carb = db.prepare(
        `UPDATE ingredient_nutrients SET nutrient_slug = 'carbohydrate' WHERE nutrient_slug = 'carbohydrates'`,
      ).run();
      if (carb.changes > 0) console.log(`[db] migration 16: merged ${carb.changes} 'carbohydrates' → 'carbohydrate'`);
      // 'saturated_fat' → 'sfa_total'
      const sat = db.prepare(
        `UPDATE ingredient_nutrients SET nutrient_slug = 'sfa_total' WHERE nutrient_slug = 'saturated_fat'`,
      ).run();
      if (sat.changes > 0) console.log(`[db] migration 16: merged ${sat.changes} 'saturated_fat' → 'sfa_total'`);
      // 'vitamin_b12_added' → drop (we don't track B12 added separately)
      const b12 = db.prepare(
        `DELETE FROM ingredient_nutrients WHERE nutrient_slug = 'vitamin_b12_added'`,
      ).run();
      if (b12.changes > 0) console.log(`[db] migration 16: dropped ${b12.changes} 'vitamin_b12_added' rows`);
    },
  },
  {
    version: 17,
    description: "fineli: create fineli_foods + fineli_component_values tables and bulk-load Fineli reference data",
    up: (db) => {
      // Idempotent: if fineli_foods already has rows, skip. To force a reload
      // (e.g. after updating the CSVs), bump FINELI_DATA_VERSION.
      const FINELI_DATA_VERSION = 1;
      let loaded: { version: number } | undefined;
      try {
        loaded = db.prepare(`SELECT version FROM fineli_data_version`).get() as { version: number } | undefined;
      } catch {
        // table doesn't exist yet — first run
        loaded = undefined;
      }
      if (loaded && loaded.version === FINELI_DATA_VERSION) return;
      db.exec(`DROP TABLE IF EXISTS fineli_component_values`);
      db.exec(`DROP TABLE IF EXISTS fineli_foods`);
      db.exec(`DROP TABLE IF EXISTS fineli_data_version`);
      db.exec(`
        CREATE TABLE fineli_foods (
          id          INTEGER PRIMARY KEY,
          name_en     TEXT,
          name_fi     TEXT,
          food_type   TEXT,
          process     TEXT,
          ed_port     REAL
        );
        CREATE TABLE fineli_component_values (
          food_id     INTEGER NOT NULL REFERENCES fineli_foods(id) ON DELETE CASCADE,
          eufdname    TEXT NOT NULL,
          best_value  REAL,
          acqtype     TEXT,
          methtype    TEXT,
          PRIMARY KEY (food_id, eufdname)
        );
        CREATE TABLE fineli_data_version (
          version INTEGER PRIMARY KEY
        );
      `);
      console.log(`[db] migration 17: loading Fineli reference data (this may take a moment)...`);
      loadFineliData(db);
      db.prepare(`INSERT INTO fineli_data_version (version) VALUES (?)`).run(FINELI_DATA_VERSION);
    },
  },
  {
    version: 18,
    description: "nutrients: add gap_suppressed column + suppress water + nutrients USDA/Fineli systematically don't report (biotin, choline, chloride, chromium)",
    up: (db) => {
      const cols = db.prepare(`PRAGMA table_info(nutrients)`).all() as { name: string }[];
      if (!new Set(cols.map((c) => c.name)).has("gap_suppressed")) {
        db.exec(`ALTER TABLE nutrients ADD COLUMN gap_suppressed INTEGER NOT NULL DEFAULT 0`);
      }
      // These nutrients never appear in gaps/preliminary_gaps/ceilings — a
      // gap would be a data artifact, not a real deficiency. They still
      // show in the nutrition summary with their intake + %RDI.
      //   - water: the food log can't capture beverages — the main source.
      //     Users self-regulate via thirst and/or track water separately
      //     (bottle with markings). A future UI could surface it as its own
      //     thing rather than a nutrient-row "gap".
      //   - biotin: 5/58 ingredients have it (USDA doesn't report for most foods)
      //   - choline: 4/58 (USDA reports inconsistently)
      //   - chloride: 5/58 (USDA doesn't report; agent estimates from sodium)
      //   - chromium: 7/58 (Fineli-only trace mineral; USDA doesn't carry it)
      db.prepare(`UPDATE nutrients SET gap_suppressed = 1 WHERE slug IN ('water','biotin','choline','chloride','chromium')`).run();
    },
  },
  {
    version: 19,
    description: "preferences: add pinned_model + pinned_endpoint columns (user-pinned OpenRouter model slug + optional provider endpoint tag)",
    up: (db) => {
      const cols = db.prepare(`PRAGMA table_info(preferences)`).all() as { name: string }[];
      const has = new Set(cols.map((c) => c.name));
      if (!has.has("pinned_model")) db.exec(`ALTER TABLE preferences ADD COLUMN pinned_model TEXT`);
      if (!has.has("pinned_endpoint")) db.exec(`ALTER TABLE preferences ADD COLUMN pinned_endpoint TEXT`);
    },
  },
  {
    version: 20,
    description: "ingredients: add source_url (retail/store web page URL) + fineli_food_id columns, backfill fineli_food_id from raw JSON",
    up: (db) => {
      const cols = db.prepare(`PRAGMA table_info(ingredients)`).all() as { name: string }[];
      const has = new Set(cols.map((c) => c.name));
      if (!has.has("source_url")) db.exec(`ALTER TABLE ingredients ADD COLUMN source_url TEXT`);
      if (!has.has("fineli_food_id")) db.exec(`ALTER TABLE ingredients ADD COLUMN fineli_food_id INTEGER`);
      // Backfill fineli_food_id from the raw JSON blob for Fineli-only ingredients.
      db.exec(
        `UPDATE ingredients
            SET fineli_food_id = CAST(json_extract(raw, '$.fineli_food_id') AS INTEGER)
         WHERE fineli_food_id IS NULL
           AND raw IS NOT NULL
           AND json_extract(raw, '$.fineli_food_id') IS NOT NULL`,
      );
    },
  },
  {
    version: 21,
    description: "sessions: create sessions table for server-side revocable sessions (replaces stateless HMAC cookie)",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS sessions (
          id           TEXT PRIMARY KEY,
          user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
          expires_at   TEXT NOT NULL,
          last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
      `);
    },
  },
  {
    version: 22,
    description: "ingredient_nutrients: add FK on nutrient_slug → nutrients(slug) via table rebuild (SQLite can't ALTER TABLE ADD CONSTRAINT)",
    up: (db) => {
      // Count orphans before rebuild so we can log how many were dropped.
      const before = (
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM ingredient_nutrients in_n
             WHERE NOT EXISTS (SELECT 1 FROM nutrients n WHERE n.slug = in_n.nutrient_slug)`,
          )
          .get() as { c: number }
      ).c;
      db.exec(`
        CREATE TABLE ingredient_nutrients_new (
          id              INTEGER PRIMARY KEY AUTOINCREMENT,
          ingredient_id   INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
          nutrient_slug   TEXT NOT NULL REFERENCES nutrients(slug) ON DELETE CASCADE,
          amount_per_100g REAL NOT NULL,
          unit            TEXT NOT NULL,
          source          TEXT,
          fetched_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
          UNIQUE (ingredient_id, nutrient_slug)
        );
        INSERT OR IGNORE INTO ingredient_nutrients_new
          (ingredient_id, nutrient_slug, amount_per_100g, unit, source, fetched_at)
          SELECT in_n.ingredient_id, in_n.nutrient_slug, in_n.amount_per_100g,
                 in_n.unit, in_n.source, in_n.fetched_at
            FROM ingredient_nutrients in_n
            JOIN nutrients n ON n.slug = in_n.nutrient_slug;
        DROP TABLE ingredient_nutrients;
        ALTER TABLE ingredient_nutrients_new RENAME TO ingredient_nutrients;
        CREATE INDEX idx_ingredient_nutrients_ing ON ingredient_nutrients(ingredient_id);
      `);
      const after = (
        db.prepare(`SELECT COUNT(*) AS c FROM ingredient_nutrients`).get() as { c: number }
      ).c;
      console.log(
        `[db] migration 22: ingredient_nutrients rebuilt with FK on nutrient_slug. Orphans dropped: ${before} (rows: ${before} → ${after}).`,
      );
    },
  },
  {
    version: 23,
    description: "ingredient_barcodes: create barcode → ingredient mapping table (OpenFoodFacts local cache)",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ingredient_barcodes (
          barcode       TEXT PRIMARY KEY,
          ingredient_id INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
          created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
        );
      `);
    },
  },
  {
    version: 24,
    description: "preferences: add openrouter_token column (user's own OpenRouter API key — overrides the shared wallet when set)",
    up: (db) => {
      const cols = db.prepare(`PRAGMA table_info(preferences)`).all() as { name: string }[];
      if (!new Set(cols.map((c) => c.name)).has("openrouter_token")) {
        db.exec(`ALTER TABLE preferences ADD COLUMN openrouter_token TEXT`);
      }
    },
  },
  {
    version: 25,
    description: "icons: create icons table (ingredient food icons stored as webp BLOBs — single-file portability with the rest of the data)",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS icons (
          ingredient_id INTEGER PRIMARY KEY REFERENCES ingredients(id) ON DELETE CASCADE,
          webp          BLOB NOT NULL,
          created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
        );
      `);
    },
  },
  {
    version: 26,
    description: "meal_icons: create meal_icons table (per-meal-description icon cache — keyed by normalized description so identical meal text shares one icon across users). Numeric id is the URL key (keeps URLs short and opaque).",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS meal_icons (
          id              INTEGER PRIMARY KEY AUTOINCREMENT,
          description_key TEXT NOT NULL UNIQUE,
          description     TEXT NOT NULL,
          webp            BLOB NOT NULL,
          created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
        );
      `);
    },
  },
  {
    version: 27,
    description: "meal_icons: add content_hash (sha256(webp)[..16 hex]) — the URL key becomes content-addressed, so the immutable browser cache can never alias one meal's icon to another (per-DB-sequence numeric ids collide across DB copies)",
    up: (db) => {
      const cols = db.prepare(`PRAGMA table_info(meal_icons)`).all() as { name: string }[];
      if (!cols.some((c) => c.name === "content_hash")) {
        db.exec(`ALTER TABLE meal_icons ADD COLUMN content_hash TEXT`);
      }
      const rows = db
        .prepare(`SELECT id, webp FROM meal_icons WHERE content_hash IS NULL`)
        .all() as { id: number; webp: Buffer }[];
      const upd = db.prepare(`UPDATE meal_icons SET content_hash = ? WHERE id = ?`);
      for (const r of rows) {
        const hash = createHash("sha256").update(r.webp).digest("hex").slice(0, 16);
        upd.run(hash, r.id);
      }
      db.exec(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_meal_icons_content_hash ON meal_icons (content_hash)`,
      );
    },
  },
  {
    version: 28,
    description: "meal_icons: re-key from meal description to ingredient set ('mi:' + sorted distinct ingredient_ids). Description keying fragmented the cache — the same food logged with different phrasing ('1 bar of X' vs '1 X') regenerated a second icon for the identical ingredient list. Single-ingredient meals stop using meal icons entirely: they reuse the ingredient's canonical icon. Clean slate: existing description-keyed rows are deleted and icons regenerate lazily on next view (approved one-time regen — a uniform data model beats preserving legacy rows).",
    up: (db) => {
      db.exec(`DELETE FROM meal_icons`);
    },
  },
];

// NOTE: we deliberately do NOT auto-fix the historical energy/kJ data bugs
// via a migration. USDA #268 (Energy kJ) is now skipped at insert (see
// insertUsdaNutrients) so the problem won't recur, but the existing bad
// rows (a few `energy` values stored in kJ, plus a duplicate `energy_kj`
// nutrient) are left for the agent to find and fix live via
// scan_data_quality + convert_units + set_ingredient_nutrient —
// exercising the duplicate-handling tooling. See
// register_nutrient_overlap / scan_data_quality.

function migrate(db: Database.Database) {
  runMigrations(db, MIGRATIONS);
  seedNutrients(db);
}

// Fresh install: `nutrients` starts empty and would otherwise force the
// agent to spend a web-search-and-LLM-extraction round trip re-deriving
// ~30 well-established DRI values (with hallucination risk) before it can
// show any %RDI. Seed known-stable values — see nutrientSeed.ts for
// sourcing. Runs on every boot but only ever fills a genuine gap: inserts
// a row that doesn't exist yet, or backfills rdi_value on a row that
// exists but was never actually resolved (rdi_value IS NULL — e.g. the
// slug got created by a USDA ingredient import before anyone looked up its
// RDI). Never overwrites a value the agent has since researched or the
// user has corrected.
// Exported so call sites that display/list nutrients can self-heal rows
// created mid-session (e.g. a USDA ingredient import creates a bare
// metadata-only nutrient row for a macro it's never seen before) — this
// only runs once at boot otherwise, so a nutrient introduced afterwards
// would sit with rdi_value NULL until the next restart.
export function seedNutrients(db: Database.Database) {
  const now = new Date().toISOString();
  const insert = db.prepare(
    `INSERT INTO nutrients
       (slug, name, unit, category, description, rdi_value, rdi_per_kg_value,
        rdi_value_male, rdi_value_female, rdi_pct_kcal_min, rdi_pct_kcal_max,
        rdi_source_url, rdi_source_name, rdi_fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(slug) DO UPDATE SET
       rdi_value = excluded.rdi_value,
       rdi_per_kg_value = excluded.rdi_per_kg_value,
       rdi_value_male = excluded.rdi_value_male,
       rdi_value_female = excluded.rdi_value_female,
       rdi_pct_kcal_min = excluded.rdi_pct_kcal_min,
       rdi_pct_kcal_max = excluded.rdi_pct_kcal_max,
       rdi_source_url = excluded.rdi_source_url,
       rdi_source_name = excluded.rdi_source_name,
       rdi_fetched_at = excluded.rdi_fetched_at,
       description = COALESCE(nutrients.description, excluded.description)
     WHERE nutrients.rdi_value IS NULL`,
  );
  // rdi_kind (target vs ceiling) is our own internal classification, never
  // agent- or user-edited — safe to always resync from the seed truth, even
  // for rows whose rdi_value is already set (unlike the RDI columns above,
  // which only ever backfill a genuine gap).
  const syncKind = db.prepare(
    `UPDATE nutrients SET rdi_kind = ? WHERE slug = ? AND rdi_kind IS NOT ?`,
  );
  // rdi_ceiling_hard_pct IS agent-adjustable (e.g. "make sodium's bar redden
  // sooner") — same backfill-a-genuine-gap-only rule as rdi_value: only sets
  // it when the row doesn't have one yet, never overwrites a value someone
  // deliberately changed.
  const syncHardPct = db.prepare(
    `UPDATE nutrients SET rdi_ceiling_hard_pct = ? WHERE slug = ? AND rdi_ceiling_hard_pct IS NULL AND ? IS NOT NULL`,
  );
  // Same backfill-a-genuine-gap-only rule as rdi_ceiling_hard_pct above.
  const syncSoftPct = db.prepare(
    `UPDATE nutrients SET rdi_ceiling_soft_pct = ? WHERE slug = ? AND rdi_ceiling_soft_pct IS NULL AND ? IS NOT NULL`,
  );
  // storage_days: same backfill-only rule — only sets when the row doesn't
  // have one yet. Agent or user can override via update_nutrient.
  const syncStorageDays = db.prepare(
    `UPDATE nutrients SET storage_days = ? WHERE slug = ? AND storage_days IS NULL AND ? IS NOT NULL`,
  );
  const insertMany = db.transaction((rows: typeof NUTRIENT_SEED) => {
    for (const n of rows) {
      insert.run(
        n.slug,
        n.name,
        n.unit,
        n.category,
        n.description,
        n.rdi_value,
        n.rdi_per_kg_value,
        n.rdi_value_male,
        n.rdi_value_female,
        n.rdi_pct_kcal_min,
        n.rdi_pct_kcal_max,
        n.rdi_source_url,
        n.rdi_source_name,
        now,
      );
      syncKind.run(n.rdi_kind, n.slug, n.rdi_kind);
      syncHardPct.run(n.rdi_ceiling_hard_pct, n.slug, n.rdi_ceiling_hard_pct);
      syncSoftPct.run(n.rdi_ceiling_soft_pct, n.slug, n.rdi_ceiling_soft_pct);
      syncStorageDays.run(n.storage_days ?? null, n.slug, n.storage_days ?? null);
    }
  });
  insertMany(NUTRIENT_SEED);
}

// Boot-time sweep of chat_turns: (1) drop rows older than 24h to bound
// storage, (2) flip any assistant turn stuck in 'pending' for >3 min to
// 'error' — happens only if the process crashed or was redeployed mid-loop
// (a healthy loop resolves in ≤~1 min). The user re-sends; given 24h expiry
// and the ephemeral design, recovery-by-resend is the right UX.
export function sweepStaleChatTurns(db: Database.Database) {
  db.exec(`DELETE FROM chat_turns WHERE created_at < strftime('%Y-%m-%dT%H:%M:%SZ','now','-24 hours')`);
  db.prepare(
    `UPDATE chat_turns
       SET status = 'error', error = 'Server restarted mid-reply — please resend.'
       WHERE role = 'assistant' AND status = 'pending'
         AND created_at < strftime('%Y-%m-%dT%H:%M:%SZ','now','-3 minutes')`,
  ).run();
  // Expired sessions: a session row whose expires_at has passed can no longer
  // resolve a bearer token, so prune them at boot to bound the table size.
  // Scales with user count, not request count — cheap enough to run every boot.
  db.exec(
    `DELETE FROM sessions WHERE expires_at < strftime('%Y-%m-%dT%H:%M:%SZ','now')`,
  );
}

export function getDb(): Database.Database {
  if (_db) return _db;
  mkdirSync(dirname(DB_PATH), { recursive: true });
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA);
  migrate(db);
  sweepStaleChatTurns(db);
  _db = db;
  return _db;
}

// Wipe the on-disk SQLite database entirely (food.db + WAL/shm sidecars)
// and reset the cached handle so the next getDb() re-creates an empty schema
// from scratch. Dev/testing only — destroys all users, meals, ingredients,
// settings, everything. The caller (admin wipe endpoint) is responsible for
// any confirmation; this fn is deliberately unconditional.
export function resetDb(): void {
  if (_db) {
    _db.close();
    _db = null;
  }
  for (const f of [DB_PATH, `${DB_PATH}-wal`, `${DB_PATH}-shm`]) {
    try {
      unlinkSync(f);
    } catch {
      // already absent — fine
    }
  }
}
