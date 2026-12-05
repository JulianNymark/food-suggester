import { randomBytes, scryptSync, timingSafeEqual, createHash } from "node:crypto";
import type { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { getDb } from "@/lib/db";

const COOKIE_NAME = "fs_sess";
const SESSION_TTL_DAYS = 30;
const SESSION_TTL_SECONDS = 60 * 60 * 24 * SESSION_TTL_DAYS;
// Sliding renewal threshold: if fewer than this many days remain, extend the
// session on resolve. Half of the TTL = 15 days.
const SESSION_RENEW_DAYS = 15;
const SCRYPT_KEYLEN = 64;

// A syntactically valid scrypt record (salt:hash) used when a login names an
// unknown account. Verifying against it performs the same scrypt work as a
// real hash check so response timing cannot reveal whether the username exists.
export const DUMMY_PASSWORD_HASH =
  "0".repeat(32) + ":" + "0".repeat(SCRYPT_KEYLEN * 2);

export const isProd = process.env.NODE_ENV === "production";

// SESSION_SECRET is no longer used to HMAC the cookie (sessions live in the DB
// now), but is kept for backwards-compatible dev-only cookie validation if a
// stale HMAC cookie shows up — those just won't resolve against the sessions
// table and the user re-logs in. Kept exported so other modules don't break.

// ---- password hashing (scrypt) ----
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, SCRYPT_KEYLEN).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const sep = stored.indexOf(":");
  if (sep < 0) return false;
  const salt = stored.slice(0, sep);
  const hashHex = stored.slice(sep + 1);
  if (!salt || !hashHex) return false;
  const test = scryptSync(password, salt, SCRYPT_KEYLEN);
  const hashBuf = Buffer.from(hashHex, "hex");
  if (test.length !== hashBuf.length) return false;
  return timingSafeEqual(test, hashBuf);
}

// ---- server-side revocable sessions ----
// The cookie carries a 32-byte random bearer token (base64url). The sessions
// table stores sha256(token) → user_id + expiry, so:
//   - logout DELETEs the row → a replayed cookie no longer resolves.
//   - "log out everywhere" DELETEs all rows for a user except the current one.
//   - sliding renewal: if <15d remain on resolve, extend expires_at to now+30d.
// The integer user PK is never exposed; the row joins to users(id) to resolve
// the public_id. Old HMAC cookies (pre-migration-21) won't match any session
// row → the user re-logs in once at deploy. Acceptable.

function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

function nowIso(): string {
  return new Date().toISOString();
}

function expiresAtIso(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

export function makeSessionCookie(userId: number): string {
  const token = randomBytes(32).toString("base64url");
  const db = getDb();
  db.prepare(
    `INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)`,
  ).run(sha256Hex(token), userId, expiresAtIso(SESSION_TTL_DAYS));
  return token;
}

// Resolve a bearer token to a user. Returns the user row (id, public_id,
// username, is_admin) or null if the token is unknown/expired. Performs
// sliding renewal: if <SESSION_RENEW_DAYS remain, extend to now+TTL.
function resolveSession(
  token: string,
): { id: number; public_id: string; username: string; is_admin: boolean } | null {
  const db = getDb();
  const sid = sha256Hex(token);
  const row = db
    .prepare(
      `SELECT s.id, s.user_id, s.expires_at, u.public_id, u.username, u.is_admin
         FROM sessions s
         JOIN users u ON u.id = s.user_id
        WHERE s.id = ?`,
    )
    .get(sid) as
    | { id: string; user_id: number; expires_at: string; public_id: string; username: string; is_admin: number }
    | undefined;
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    // Expired — clean up so the row doesn't linger until the next boot sweep.
    db.prepare(`DELETE FROM sessions WHERE id = ?`).run(sid);
    return null;
  }
  // Sliding renewal: touch last_seen_at always; extend expiry if <15d remain.
  const remainMs = new Date(row.expires_at).getTime() - Date.now();
  const renewMs = SESSION_RENEW_DAYS * 86_400_000;
  if (remainMs < renewMs) {
    db.prepare(
      `UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?`,
    ).run(nowIso(), expiresAtIso(SESSION_TTL_DAYS), sid);
  } else {
    db.prepare(`UPDATE sessions SET last_seen_at = ? WHERE id = ?`).run(nowIso(), sid);
  }
  return {
    id: row.user_id,
    public_id: row.public_id,
    username: row.username,
    is_admin: !!row.is_admin,
  };
}

// ---- current user ----
// `id` is the internal integer PK (used for FK joins server-side); `public_id`
// is the opaque random id exposed externally. Never serialize `id` to a client.
export type PublicUser = {
  id: number;
  public_id: string;
  username: string;
  is_admin: boolean;
};

export async function getUser(): Promise<PublicUser | null> {
  const store = await cookies();
  const token = store.get(COOKIE_NAME)?.value;
  if (!token) return null;
  const user = resolveSession(token);
  if (!user) return null;
  return {
    id: user.id,
    public_id: user.public_id,
    username: user.username,
    is_admin: user.is_admin,
  };
}

export async function requireUser(): Promise<PublicUser> {
  const u = await getUser();
  if (!u) throw new HttpError(401, "unauthorized", "Not logged in.");
  return u;
}

export async function requireAdmin(): Promise<PublicUser> {
  const u = await requireUser();
  if (!u.is_admin)
    throw new HttpError(403, "forbidden", "Admin only.");
  return u;
}

export async function setSessionCookie(userId: number): Promise<void> {
  const store = await cookies();
  const token = makeSessionCookie(userId);
  store.set(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: isProd,
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

// Logout: delete the session row so a replayed cookie no longer resolves,
// then clear the cookie. Returns the user id whose session was revoked (so
// callers like "log out everywhere" can exclude the current session).
export async function clearSessionCookie(): Promise<void> {
  const store = await cookies();
  const token = store.get(COOKIE_NAME)?.value;
  if (token) {
    getDb().prepare(`DELETE FROM sessions WHERE id = ?`).run(sha256Hex(token));
  }
  store.delete(COOKIE_NAME);
}

// Delete all sessions for a user EXCEPT the current one. Used by the
// "log out everywhere" endpoint: every other bearer token stops resolving,
// but the user's current tab stays logged in.
export async function deleteOtherSessions(userId: number): Promise<number> {
  const store = await cookies();
  const token = store.get(COOKIE_NAME)?.value;
  const currentSid = token ? sha256Hex(token) : null;
  const db = getDb();
  const info = db
    .prepare(
      `DELETE FROM sessions WHERE user_id = ? AND (? IS NULL OR id != ?)`,
    )
    .run(userId, currentSid, currentSid ?? "");
  return info.changes;
}

// ---- error type for guards ----
export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  public retryHint?: string,
  ) {
    super(message);
  }
}

export function isHttpError(e: unknown): e is HttpError {
  return e instanceof HttpError;
}
