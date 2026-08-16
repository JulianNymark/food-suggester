import { getDb, newPublicId } from "@/lib/db";
import { hashPassword, setSessionCookie } from "@/lib/auth";
import { apiError, handleApiError, json } from "@/lib/api";
import { clientIpFromHeaders } from "@/lib/geo";
import { checkRegisterLimit } from "@/lib/rateLimit";

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => null)) as
      | { username?: unknown; password?: unknown }
      | null;
    const username = typeof body?.username === "string" ? body.username.trim() : "";
    const password = typeof body?.password === "string" ? body.password : "";
    if (!username || !password)
      return apiError(400, "bad_request", "username and password required");
    if (username.length > 40)
      return apiError(400, "bad_request", "username too long (40 max)");
    if (password.length < 8)
      return apiError(400, "bad_request", "password too short (8 min)");

    const ip = clientIpFromHeaders(req.headers) ?? "unknown";
    const rl = checkRegisterLimit(ip);
    if (!rl.ok)
      return apiError(
        429,
        "rate_limited",
        `Too many registrations. Try again in ${rl.retryAfter}s.`,
      );

    const db = getDb();
    const settings = db
      .prepare(`SELECT registration_open, max_users FROM settings WHERE id = 1`)
      .get() as { registration_open: number; max_users: number };
    const count = (db.prepare(`SELECT COUNT(*) AS n FROM users`).get() as { n: number }).n;

    if (count > 0 && !settings.registration_open)
      return apiError(
        403,
        "registration_closed",
        "Registration is closed. Ask an admin to create an account.",
      );
    if (count >= settings.max_users)
      return apiError(
        403,
        "user_limit_reached",
        `User limit reached (${settings.max_users}). Ask an admin.`,
      );

    try {
      const publicId = newPublicId();
      const info = db
        .prepare(
          `INSERT INTO users (public_id, username, password_hash, is_admin) VALUES (?, ?, ?, ?)`,
        )
        .run(publicId, username, hashPassword(password), count === 0 ? 1 : 0);
      const userId = Number(info.lastInsertRowid);
      await setSessionCookie(userId);
      return json({ ok: true, created: true });
    } catch {
      return apiError(409, "exists", "Username already taken.");
    }
  } catch (e) {
    return handleApiError(e);
  }
}
