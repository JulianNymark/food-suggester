import { getUser, requireUser, clearSessionCookie } from "@/lib/auth";
import { handleApiError, json, apiError } from "@/lib/api";
import { getDb } from "@/lib/db";
import { log } from "@/lib/log";

export async function GET() {
  try {
    const u = await getUser();
    if (!u) return json({ user: null, preferences: null });
    const db = getDb();
    const prefs = db
      .prepare(
        `SELECT diet, allergies, quick_easy, disliked_ingredients, notes
         FROM preferences WHERE user_id = ?`,
      )
      .get(u.id) as
      | {
          diet: string | null;
          allergies: string | null;
          quick_easy: number;
          disliked_ingredients: string | null;
          notes: string | null;
        }
      | undefined;
    return json({
      user: {
        public_id: u.public_id,
        username: u.username,
        is_admin: u.is_admin,
      },
      preferences: prefs
        ? {
            ...prefs,
            quick_easy: !!prefs.quick_easy,
          }
        : null,
    });
  } catch (e) {
    return handleApiError(e);
  }
}

// DELETE /api/me: delete the user's account. FK cascades wipe preferences,
// meals, chat_turns, sessions; llm_usage has ON DELETE SET NULL (keeps
// anonymous cost rows). Clears the session cookie. Returns { ok: true }.
export async function DELETE() {
  try {
    const me = await requireUser();
    const db = getDb();
    const info = db.prepare(`DELETE FROM users WHERE id = ?`).run(me.id);
    if (info.changes === 0) return apiError(404, "not_found", "account not found");
    await clearSessionCookie();
    log.info("account.deleted", { user_id: me.id });
    return json({ ok: true });
  } catch (e) {
    return handleApiError(e);
  }
}
