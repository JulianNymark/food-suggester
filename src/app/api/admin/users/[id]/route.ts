import { getDb } from "@/lib/db";
import { requireAdmin, hashPassword } from "@/lib/auth";
import { apiError, handleApiError, json } from "@/lib/api";

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const admin = await requireAdmin();
    const { id } = await params;
    const targetId = Number(id);
    if (!Number.isInteger(targetId) || targetId < 1)
      return apiError(400, "bad_request", "invalid id");

    const body = (await req.json().catch(() => null)) as
      | { is_admin?: unknown; password?: unknown }
      | null;
    const db = getDb();
    const target = db
      .prepare(`SELECT id, is_admin FROM users WHERE id = ?`)
      .get(targetId) as { id: number; is_admin: number } | undefined;
    if (!target) return apiError(404, "not_found", "User not found.");

    if (body?.is_admin !== undefined) {
      const newAdmin = body.is_admin === true ? 1 : 0;
      if (targetId === admin.id && !newAdmin)
        return apiError(400, "bad_request", "You can't demote yourself.");
      db.prepare(`UPDATE users SET is_admin = ? WHERE id = ?`).run(
        newAdmin,
        targetId,
      );
    }
    if (typeof body?.password === "string" && body.password) {
      db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(
        hashPassword(body.password),
        targetId,
      );
    }
    return json({ ok: true });
  } catch (e) {
    return handleApiError(e);
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const admin = await requireAdmin();
    const { id } = await params;
    const targetId = Number(id);
    if (!Number.isInteger(targetId) || targetId < 1)
      return apiError(400, "bad_request", "invalid id");
    if (targetId === admin.id)
      return apiError(400, "bad_request", "You can't delete yourself.");

    const db = getDb();
    const info = db.prepare(`DELETE FROM users WHERE id = ?`).run(targetId);
    if (info.changes === 0)
      return apiError(404, "not_found", "User not found.");
    return json({ ok: true });
  } catch (e) {
    return handleApiError(e);
  }
}
