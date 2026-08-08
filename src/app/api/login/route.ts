import { getDb } from "@/lib/db";
import { verifyPassword, setSessionCookie } from "@/lib/auth";
import { apiError, handleApiError, json } from "@/lib/api";

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => null)) as
      | { username?: unknown; password?: unknown }
      | null;
    const username = typeof body?.username === "string" ? body.username.trim() : "";
    const password = typeof body?.password === "string" ? body.password : "";
    if (!username || !password)
      return apiError(400, "bad_request", "username and password required");

    const db = getDb();
    const existing = db
      .prepare(`SELECT public_id, password_hash FROM users WHERE username = ?`)
      .get(username) as { public_id: string; password_hash: string } | undefined;

    if (!existing)
      return apiError(404, "not_found", "No such user. Register first.");
    if (!verifyPassword(password, existing.password_hash))
      return apiError(401, "wrong_password", "Incorrect password.");
    await setSessionCookie(existing.public_id);
    return json({ ok: true });
  } catch (e) {
    return handleApiError(e);
  }
}

export async function GET() {
  return json({ ok: true });
}
