import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes, createHash } from "node:crypto";

// Set DATA_DIR BEFORE db.ts is imported (it reads process.env.DATA_DIR at
// module load). A per-test-file temp dir keeps this isolated from the
// real ./data and from other test files (node --test runs each file in its
// own process).
const tmpDir = mkdtempSync(join(tmpdir(), "auth-test-"));
process.env.DATA_DIR = tmpDir;

const { getDb } = await import("@/lib/db");

const db = getDb();

// Seed a user for the session tests.
db.prepare(
  `INSERT INTO users (public_id, username, password_hash, is_admin) VALUES (?, ?, ?, 0)`,
).run("u1", "sessionuser", "x");
const userId = (
  db.prepare(`SELECT id FROM users WHERE username = ?`).get("sessionuser") as {
    id: number;
  }
).id;

// Mirror the auth.ts session-creation + resolution logic against the sessions
// table, without importing next/headers (which the raw node --test runner
// can't resolve). The DB row contract is what we're testing: a known token
// resolves to its user; unknown / expired tokens resolve to null.
const SESSION_TTL_DAYS = 30;

function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

function makeToken(userId: number): string {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(
    Date.now() + SESSION_TTL_DAYS * 86_400_000,
  ).toISOString();
  db.prepare(
    `INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)`,
  ).run(sha256Hex(token), userId, expiresAt);
  return token;
}

function resolveToken(token: string): {
  user_id: number;
  expires_at: string;
} | null {
  const row = db
    .prepare(
      `SELECT s.user_id, s.expires_at FROM sessions s WHERE s.id = ?`,
    )
    .get(sha256Hex(token)) as
    | { user_id: number; expires_at: string }
    | undefined;
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    db.prepare(`DELETE FROM sessions WHERE id = ?`).run(sha256Hex(token));
    return null;
  }
  return { user_id: row.user_id, expires_at: row.expires_at };
}

test("makeToken: inserts a session row resolving to the user", () => {
  const token = makeToken(userId);
  assert.ok(typeof token === "string" && token.length > 0);
  const row = resolveToken(token);
  assert.ok(row, "session row should resolve");
  assert.equal(row!.user_id, userId);
  // expires_at should be ~30d in the future.
  const remainDays =
    (new Date(row!.expires_at).getTime() - Date.now()) / 86_400_000;
  assert.ok(remainDays > 29 && remainDays < 31, `remainDays=${remainDays}`);
});

test("session resolve: unknown token (no row) returns null", () => {
  const unknown = Buffer.from("unknown-token-payload").toString("base64url");
  assert.equal(resolveToken(unknown), null);
});

test("session resolve: expired session row returns null and is cleaned up", () => {
  const token = makeToken(userId);
  // Force the row to be expired.
  db.prepare(`UPDATE sessions SET expires_at = ? WHERE id = ?`).run(
    "2000-01-01T00:00:00Z",
    sha256Hex(token),
  );
  assert.equal(resolveToken(token), null);
  // The expired row should have been deleted by the resolve path.
  const gone = db
    .prepare(`SELECT 1 FROM sessions WHERE id = ?`)
    .get(sha256Hex(token));
  assert.equal(gone, undefined);
});

test("two sessions for the same user coexist (multiple devices)", () => {
  const t1 = makeToken(userId);
  const t2 = makeToken(userId);
  assert.notEqual(t1, t2);
  assert.ok(resolveToken(t1));
  assert.ok(resolveToken(t2));
});

test("logout (delete row): a replayed token no longer resolves after the row is deleted", () => {
  const token = makeToken(userId);
  assert.ok(resolveToken(token));
  db.prepare(`DELETE FROM sessions WHERE id = ?`).run(sha256Hex(token));
  assert.equal(resolveToken(token), null);
});

test("log out everywhere: deleting all other sessions for a user leaves the current one intact", () => {
  // Clean up any sessions left from earlier tests for this user.
  db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(userId);
  const keep = makeToken(userId);
  const other1 = makeToken(userId);
  const other2 = makeToken(userId);
  // Delete every session row for this user EXCEPT the one matching `keep`.
  const keepSid = sha256Hex(keep);
  const info = db
    .prepare(
      `DELETE FROM sessions WHERE user_id = ? AND id != ?`,
    )
    .run(userId, keepSid);
  assert.equal(info.changes, 2);
  assert.ok(resolveToken(keep));
  assert.equal(resolveToken(other1), null);
  assert.equal(resolveToken(other2), null);
});
