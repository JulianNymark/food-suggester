import { getDb } from "@/lib/db";
import {
  DUMMY_PASSWORD_HASH,
  setSessionCookie,
  verifyPassword,
} from "@/lib/auth";
import { apiError, handleApiError, json } from "@/lib/api";
import { clientIpFromHeaders } from "@/lib/geo";
import {
  loginBlocked,
  loginBlockedByIp,
  recordLoginFailure,
  recordLoginFailureByIp,
  resetLoginLimit,
} from "@/lib/rateLimit";

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => null)) as
      | { username?: unknown; password?: unknown }
      | null;
    const username = typeof body?.username === "string" ? body.username.trim() : "";
    const password = typeof body?.password === "string" ? body.password : "";
    if (!username || !password)
      return apiError(400, "bad_request", "username and password required");

    const ip = clientIpFromHeaders(req.headers) ?? "unknown";
    const key = `${ip}:${username}`;
    const rl = loginBlocked(key);
    if (rl.blocked)
      return apiError(
        429,
        "rate_limited",
        `Too many attempts. Try again in ${rl.retryAfter}s.`,
      );
    // Also cap failures per IP across usernames, otherwise a fresh username
    // gets a fresh bucket and enumeration is unbounded.
    const ipRl = loginBlockedByIp(ip);
    if (ipRl.blocked)
      return apiError(
        429,
        "rate_limited",
        `Too many attempts. Try again in ${ipRl.retryAfter}s.`,
      );

    const db = getDb();
    const existing = db
      .prepare(`SELECT id, public_id, password_hash FROM users WHERE username = ?`)
      .get(username) as { id: number; public_id: string; password_hash: string } | undefined;

    // Run a full hash check even when no user matched, using a dummy record so
    // the unknown-user and wrong-password paths take comparable time and return
    // the same generic error (no account-existence oracle).
    const storedHash = existing?.password_hash ?? DUMMY_PASSWORD_HASH;
    const passwordOk = verifyPassword(password, storedHash);
    if (!existing || !passwordOk) {
      recordLoginFailure(key);
      recordLoginFailureByIp(ip);
      return apiError(401, "invalid_credentials", "Invalid username or password.");
    }
    resetLoginLimit(key);
    await setSessionCookie(existing.id);
    return json({ ok: true });
  } catch (e) {
    return handleApiError(e);
  }
}

export async function GET() {
  return json({ ok: true });
}
