import { randomBytes, scryptSync, timingSafeEqual, createHmac } from "node:crypto";
import type { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { getDb } from "@/lib/db";

const COOKIE_NAME = "fs_sess";
const SESSION_TTL = 60 * 60 * 24 * 30; // 30 days, seconds
const SCRYPT_KEYLEN = 64;

export const isProd = process.env.NODE_ENV === "production";

// SESSION_SECRET must be a stable value in prod: the signed-cookie session
// is HMAC'd with it, so a different secret per process (or per cold start)
// invalidates every existing session. Lazy so a missing-secret throw never
// fires during `next build` (which sets NODE_ENV=production but never signs).
let _secret: string | null = null;

function getSecret(): string {
  if (_secret) return _secret;
  const env = process.env.SESSION_SECRET;
  if (env) {
    _secret = env;
    return _secret;
  }
  if (isProd) {
    throw new HttpError(
      500,
      "session_secret_missing",
      "SESSION_SECRET is not set. In production this must be a stable secret, " +
        "otherwise every machine restart logs everyone out. Set it with: " +
        "fly secrets set SESSION_SECRET=$(openssl rand -hex 32)",
    );
  }
  // dev only: ephemeral, warn once.
  _secret = randomBytes(32).toString("hex");
  console.warn(
    "[auth] SESSION_SECRET not set — using ephemeral random secret. " +
      "Sessions will not survive a restart. Set SESSION_SECRET in prod.",
  );
  return _secret;
}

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

// ---- signed cookie session: payload = `${publicId}:${exp}` ----
// The cookie carries the user's opaque public_id (never the integer PK), so a
// post-wipe id reuse can't make a stale cookie resolve to a different user.
function sign(payload: string): string {
  return createHmac("sha256", getSecret()).update(payload).digest("hex");
}

export function makeSessionCookie(publicId: string): string {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL;
  const payload = `${publicId}:${exp}`;
  return Buffer.from(`${payload}:${sign(payload)}`, "utf8").toString("base64url");
}

export function parseSessionCookie(raw: string | undefined): string | null {
  if (!raw) return null;
  let decoded: string;
  try {
    decoded = Buffer.from(raw, "base64url").toString("utf8");
  } catch {
    return null;
  }
  const sep1 = decoded.indexOf(":");
  const sep2 = decoded.lastIndexOf(":");
  if (sep1 < 0 || sep2 <= sep1) return null;
  const publicId = decoded.slice(0, sep1);
  const exp = Number(decoded.slice(sep1 + 1, sep2));
  const mac = decoded.slice(sep2 + 1);
  if (!publicId) return null;
  if (!Number.isInteger(exp) || exp < Math.floor(Date.now() / 1000)) return null;
  const expected = sign(`${publicId}:${exp}`);
  if (mac.length !== expected.length) return null;
  if (!timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;
  return publicId;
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
  const publicId = parseSessionCookie(store.get(COOKIE_NAME)?.value);
  if (publicId == null) return null;
  const db = getDb();
  const row = db
    .prepare(
      `SELECT id, public_id, username, is_admin FROM users WHERE public_id = ?`,
    )
    .get(publicId) as
    | { id: number; public_id: string; username: string; is_admin: number }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    public_id: row.public_id,
    username: row.username,
    is_admin: !!row.is_admin,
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

export async function setSessionCookie(publicId: string): Promise<void> {
  const store = await cookies();
  store.set(COOKIE_NAME, makeSessionCookie(publicId), {
    httpOnly: true,
    sameSite: "lax",
    secure: isProd,
    path: "/",
    maxAge: SESSION_TTL,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const store = await cookies();
  store.delete(COOKIE_NAME);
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
