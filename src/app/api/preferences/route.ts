import { requireUser } from "@/lib/auth";
import { handleApiError, json, apiError } from "@/lib/api";
import { getDb } from "@/lib/db";
import { getPreferences } from "@/lib/preferences";
import { isValidTimezone } from "@/lib/time";

const VALID_DIETS = [
  "omnivore",
  "vegetarian",
  "vegan",
  "pescatarian",
  "halal",
  "kosher",
  "other",
];

const VALID_GENDERS = ["male", "female", "other"];

export async function GET() {
  try {
    const me = await requireUser();
    return json({ preferences: getPreferences(me.id) });
  } catch (e) {
    return handleApiError(e);
  }
}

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
          gender?: unknown;
          weight_kg?: unknown;
          timezone?: unknown;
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
    if (typeof body?.gender === "string") {
      if (body.gender && !VALID_GENDERS.includes(body.gender))
        return apiError(400, "invalid_gender", `gender must be one of: ${VALID_GENDERS.join(", ")}`);
      patch.gender = body.gender || null;
    }
    if (body?.weight_kg !== undefined) {
      if (body.weight_kg === null) {
        patch.weight_kg = null;
      } else if (typeof body.weight_kg === "number" && body.weight_kg > 0 && body.weight_kg < 500) {
        patch.weight_kg = body.weight_kg;
      } else {
        return apiError(400, "invalid_weight", "weight_kg must be a number between 0 and 500, or null to clear");
      }
    }
    if (body?.timezone !== undefined) {
      if (body.timezone === null) {
        patch.timezone = null;
      } else if (typeof body.timezone === "string" && isValidTimezone(body.timezone)) {
        patch.timezone = body.timezone;
      } else {
        return apiError(400, "invalid_timezone", "timezone must be a valid IANA timezone name, or null to clear");
      }
    }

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

    return json({ preferences: getPreferences(me.id) });
  } catch (e) {
    return handleApiError(e);
  }
}
