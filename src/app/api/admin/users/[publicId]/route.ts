import { getDb } from "@/lib/db";
import { requireAdmin, hashPassword } from "@/lib/auth";
import { apiError, handleApiError, json } from "@/lib/api";

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ publicId: string }> },
) {
  try {
    const admin = await requireAdmin();
    const { publicId } = await params;
    if (!publicId)
      return apiError(400, "bad_request", "invalid public_id");

    const body = (await req.json().catch(() => null)) as
      | { is_admin?: unknown; password?: unknown }
      | null;
    const db = getDb();
    const target = db
      .prepare(`SELECT id, is_admin FROM users WHERE public_id = ?`)
      .get(publicId) as { id: number; is_admin: number } | undefined;
    if (!target) return apiError(404, "not_found", "User not found.");

    if (body?.is_admin !== undefined) {
      const newAdmin = body.is_admin === true ? 1 : 0;
      if (target.id === admin.id && !newAdmin)
        return apiError(400, "bad_request", "You can't demote yourself.");
      db.prepare(`UPDATE users SET is_admin = ? WHERE id = ?`).run(
        newAdmin,
        target.id,
      );
    }
    if (typeof body?.password === "string" && body.password) {
      db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(
        hashPassword(body.password),
        target.id,
      );
      // A password reset must invalidate every existing bearer session so
      // tokens issued under the old password stop resolving immediately.
      db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(target.id);
    }
    return json({ ok: true });
  } catch (e) {
    return handleApiError(e);
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ publicId: string }> },
) {
  try {
    const admin = await requireAdmin();
    const { publicId } = await params;
    if (!publicId)
      return apiError(400, "bad_request", "invalid public_id");

    const db = getDb();
    const target = db
      .prepare(`SELECT id FROM users WHERE public_id = ?`)
      .get(publicId) as { id: number } | undefined;
    if (!target) return apiError(404, "not_found", "User not found.");
    if (target.id === admin.id)
      return apiError(400, "bad_request", "You can't delete yourself.");

    const info = db.prepare(`DELETE FROM users WHERE id = ?`).run(target.id);
    if (info.changes === 0)
      return apiError(404, "not_found", "User not found.");
    return json({ ok: true });
  } catch (e) {
    return handleApiError(e);
  }
}
