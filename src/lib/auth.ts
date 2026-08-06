import { randomBytes, scryptSync, timingSafeEqual, createHmac } from "node:crypto";
import type { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { getDb } from "@/lib/db";

const COOKIE_NAME = "fs_sess";
const SESSION_TTL = 60 * 60 * 24 * 30; // 30 days, seconds
const SCRYPT_KEYLEN = 64;

// SESSION_SECRET: if missing, generate ephemeral (sessions won't survive
// restart in dev — acceptable; warn). Set it in prod.
const SECRET =
  process.env.SESSION_SECRET ??
  (() => {
    console.warn(
      "[auth] SESSION_SECRET not set — using ephemeral random secret. " +
        "Sessions will not survive a restart. Set SESSION_SECRET in prod.",
    );
    return randomBytes(32).toString("hex");
  })();

export const isProd = process.env.NODE_ENV === "production";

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

// ---- signed cookie session: payload = `${userId}:${exp}` ----
function sign(payload: string): string {
  return createHmac("sha256", SECRET).update(payload).digest("hex");
}

export function makeSessionCookie(userId: number): string {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL;
  const payload = `${userId}:${exp}`;
  return Buffer.from(`${payload}:${sign(payload)}`, "utf8").toString("base64url");
}

export function parseSessionCookie(raw: string | undefined): number | null {
  if (!raw) return null;
  let decoded: string;
  try {
    decoded = Buffer.from(raw, "base64url").toString("utf8");
  } catch {
    return null;
  }
  const parts = decoded.split(":");
  if (parts.length !== 3) return null;
  const userId = Number(parts[0]);
  const exp = Number(parts[1]);
  const mac = parts[2];
  if (!Number.isInteger(userId) || userId < 1) return null;
  if (!Number.isInteger(exp) || exp < Math.floor(Date.now() / 1000)) return null;
  const expected = sign(`${userId}:${exp}`);
  if (mac.length !== expected.length) return null;
  if (!timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;
  return userId;
}

// ---- current user ----
export type PublicUser = {
  id: number;
  username: string;
  is_admin: boolean;
};

export async function getUser(): Promise<PublicUser | null> {
  const store = await cookies();
  const userId = parseSessionCookie(store.get(COOKIE_NAME)?.value);
  if (userId == null) return null;
  const db = getDb();
  const row = db
    .prepare(
      `SELECT id, username, is_admin FROM users WHERE id = ?`,
    )
    .get(userId) as { id: number; username: string; is_admin: number } | undefined;
  if (!row) return null;
  return { id: row.id, username: row.username, is_admin: !!row.is_admin };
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
  store.set(COOKIE_NAME, makeSessionCookie(userId), {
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
