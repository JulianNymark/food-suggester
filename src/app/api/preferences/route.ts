import { requireUser } from "@/lib/auth";
import { handleApiError, json, apiError } from "@/lib/api";
import { getDb } from "@/lib/db";

const VALID_DIETS = [
  "omnivore",
  "vegetarian",
  "vegan",
  "pescatarian",
  "halal",
  "kosher",
  "other",
];

export async function PUT(req: Request) {
  try {
    const me = await requireUser();
    const body = (await req.json().catch(() => null)) as
      | {
          diet?: unknown;
          allergies?: unknown;
          quick_easy?: unknown;
          disliked_ingredients?: unknown;
          notes?: unknown;
        }
      | null;

    const patch: Record<string, unknown> = {};
    if (typeof body?.diet === "string") {
      if (body.diet && !VALID_DIETS.includes(body.diet))
        return apiError(
          400,
          "invalid_diet",
          `diet must be one of: ${VALID_DIETS.join(", ")}`,
        );
      patch.diet = body.diet || null;
    }
    if (typeof body?.allergies === "string")
      patch.allergies = body.allergies || null;
    if (typeof body?.quick_easy === "boolean")
      patch.quick_easy = body.quick_easy ? 1 : 0;
    if (typeof body?.disliked_ingredients === "string")
      patch.disliked_ingredients = body.disliked_ingredients || null;
    if (typeof body?.notes === "string") patch.notes = body.notes || null;

    if (Object.keys(patch).length === 0)
      return apiError(400, "bad_request", "no fields to update");

    const db = getDb();
    const cols = Object.keys(patch);
    const sets = cols.map((c) => `${c} = ?`).join(", ");
    const vals = Object.values(patch);
    db.prepare(
      `INSERT INTO preferences (user_id, ${cols.join(", ")})
       VALUES (?, ${cols.map(() => "?").join(", ")})
       ON CONFLICT(user_id) DO UPDATE SET ${sets}, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')`,
    ).run(me.id, ...vals, ...vals);

    const row = db
      .prepare(
        `SELECT diet, allergies, quick_easy, disliked_ingredients, notes
         FROM preferences WHERE user_id = ?`,
      )
      .get(me.id) as {
        diet: string | null;
        allergies: string | null;
        quick_easy: number;
        disliked_ingredients: string | null;
        notes: string | null;
      };
    return json({
      preferences: {
        diet: row.diet,
        allergies: row.allergies,
        quick_easy: !!row.quick_easy,
        disliked_ingredients: row.disliked_ingredients,
        notes: row.notes,
      },
    });
  } catch (e) {
    return handleApiError(e);
  }
}
