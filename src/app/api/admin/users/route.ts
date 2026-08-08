import { getDb, newPublicId } from "@/lib/db";
import { requireAdmin, hashPassword } from "@/lib/auth";
import { apiError, handleApiError, json } from "@/lib/api";

export async function GET() {
  try {
    await requireAdmin();
    const db = getDb();
    const users = db
      .prepare(
        `SELECT public_id, username, is_admin, created_at FROM users ORDER BY id`,
      )
      .all() as {
      public_id: string;
      username: string;
      is_admin: number;
      created_at: string;
    }[];
    const settings = db
      .prepare(`SELECT registration_open, max_users FROM settings WHERE id = 1`)
      .get() as { registration_open: number; max_users: number };
    return json({
      registration_open: !!settings.registration_open,
      max_users: settings.max_users,
      users: users.map((u) => ({ ...u, is_admin: !!u.is_admin })),
    });
  } catch (e) {
    return handleApiError(e);
  }
}

export async function POST(req: Request) {
  try {
    await requireAdmin();
    const body = (await req.json().catch(() => null)) as
      | { username?: unknown; password?: unknown; is_admin?: unknown }
      | null;
    const username = typeof body?.username === "string" ? body.username.trim() : "";
    const password = typeof body?.password === "string" ? body.password : "";
    const isAdmin = body?.is_admin === true;
    if (!username || !password)
      return apiError(400, "bad_request", "username and password required");

    const db = getDb();
    const settings = db
      .prepare(`SELECT max_users FROM settings WHERE id = 1`)
      .get() as { max_users: number };
    const count = (db.prepare(`SELECT COUNT(*) AS n FROM users`).get() as { n: number }).n;
    if (count >= settings.max_users)
      return apiError(
        403,
        "user_limit_reached",
        `User limit reached (${settings.max_users}). Raise max_users first.`,
      );
    try {
      const publicId = newPublicId();
      db.prepare(
        `INSERT INTO users (public_id, username, password_hash, is_admin) VALUES (?, ?, ?, ?)`,
      ).run(publicId, username, hashPassword(password), isAdmin ? 1 : 0);
      return json({ ok: true, public_id: publicId });
    } catch {
      return apiError(409, "exists", "Username already taken.");
    }
  } catch (e) {
    return handleApiError(e);
  }
}
