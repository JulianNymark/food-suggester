import { requireUser, deleteOtherSessions } from "@/lib/auth";
import { handleApiError, json } from "@/lib/api";

// "Log out everywhere": delete all session rows for the current user EXCEPT
// the one making the request (so this tab stays logged in). Every other
// bearer token stops resolving immediately.
export async function DELETE() {
  try {
    const me = await requireUser();
    const revoked = deleteOtherSessions(me.id);
    return json({ ok: true, revoked });
  } catch (e) {
    return handleApiError(e);
  }
}
