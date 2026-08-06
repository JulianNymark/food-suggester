import { getDb } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { apiError, handleApiError, json } from "@/lib/api";

export async function PATCH(req: Request) {
  try {
    await requireAdmin();
    const body = (await req.json().catch(() => null)) as
      | { registration_open?: unknown; max_users?: unknown }
      | null;
    const db = getDb();
    if (body?.registration_open !== undefined) {
      if (body.registration_open !== true && body.registration_open !== false)
        return apiError(400, "bad_request", "registration_open (bool) required");
      db.prepare(`UPDATE settings SET registration_open = ? WHERE id = 1`).run(
        body.registration_open ? 1 : 0,
      );
    }
    if (body?.max_users !== undefined) {
      const max = Number(body.max_users);
      if (!Number.isInteger(max) || max < 1)
        return apiError(400, "bad_request", "max_users must be a positive integer");
      db.prepare(`UPDATE settings SET max_users = ? WHERE id = 1`).run(max);
    }
    const row = db
      .prepare(`SELECT registration_open, max_users FROM settings WHERE id = 1`)
      .get() as { registration_open: number; max_users: number };
    return json({
      ok: true,
      registration_open: !!row.registration_open,
      max_users: row.max_users,
    });
  } catch (e) {
    return handleApiError(e);
  }
}
