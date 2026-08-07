import { resetDb } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { json, handleApiError } from "@/lib/api";

// POST /api/admin/wipe-db — delete the entire SQLite database file. The next
// request that calls getDb() re-creates an empty schema with default settings
// (registration_open=1, max_users=25) and no users. Dev/testing only; the
// admin's own session cookie becomes invalid (user row no longer exists) so
// they'll need to re-register / re-login afterwards.
export async function POST() {
  try {
    await requireAdmin();
    resetDb();
    return json({ ok: true });
  } catch (e) {
    return handleApiError(e);
  }
}
