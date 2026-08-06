import { getUser } from "@/lib/auth";
import { handleApiError, json } from "@/lib/api";
import { getDb } from "@/lib/db";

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
      user: u,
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
