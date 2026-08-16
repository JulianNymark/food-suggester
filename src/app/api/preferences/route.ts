import { requireUser } from "@/lib/auth";
import { handleApiError, json, apiError } from "@/lib/api";
import { getDb } from "@/lib/db";
import { getPreferences } from "@/lib/preferences";
import { isValidTimezone } from "@/lib/time";
import { validateModelSlug, type PinnedModelInfo } from "@/lib/providers";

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
const VALID_ACTIVITY_LEVELS = ["sedentary", "light", "moderate", "active", "very_active"];
const VALID_LIFESTYLE_LEVELS = ["sedentary", "light", "moderate", "active"];
const VALID_EXERCISE_INTENSITIES = ["easy", "moderate", "vigorous"];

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
          age?: unknown;
          height_cm?: unknown;
          activity_level?: unknown;
          lifestyle_activity?: unknown;
          exercise_hours_per_week?: unknown;
          exercise_intensity?: unknown;
          timezone?: unknown;
          pinned_model?: unknown;
          pinned_endpoint?: unknown;
          openrouter_token?: unknown;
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
    if (body?.age !== undefined) {
      if (body.age === null) {
        patch.age = null;
      } else if (typeof body.age === "number" && body.age > 0 && body.age < 130) {
        patch.age = Math.round(body.age);
      } else {
        return apiError(400, "invalid_age", "age must be a number between 0 and 130, or null to clear");
      }
    }
    if (body?.height_cm !== undefined) {
      if (body.height_cm === null) {
        patch.height_cm = null;
      } else if (typeof body.height_cm === "number" && body.height_cm > 50 && body.height_cm < 272) {
        patch.height_cm = body.height_cm;
      } else {
        return apiError(400, "invalid_height", "height_cm must be a number between 50 and 272, or null to clear");
      }
    }
    if (body?.activity_level !== undefined) {
      if (body.activity_level === null) {
        patch.activity_level = null;
      } else if (typeof body.activity_level === "string" && VALID_ACTIVITY_LEVELS.includes(body.activity_level)) {
        patch.activity_level = body.activity_level;
      } else {
        return apiError(400, "invalid_activity_level", `activity_level must be one of: ${VALID_ACTIVITY_LEVELS.join(", ")}, or null to clear`);
      }
    }
    if (body?.lifestyle_activity !== undefined) {
      if (body.lifestyle_activity === null) {
        patch.lifestyle_activity = null;
      } else if (typeof body.lifestyle_activity === "string" && VALID_LIFESTYLE_LEVELS.includes(body.lifestyle_activity)) {
        patch.lifestyle_activity = body.lifestyle_activity;
      } else {
        return apiError(400, "invalid_lifestyle_activity", `lifestyle_activity must be one of: ${VALID_LIFESTYLE_LEVELS.join(", ")}, or null to clear`);
      }
    }
    if (body?.exercise_hours_per_week !== undefined) {
      if (body.exercise_hours_per_week === null) {
        patch.exercise_hours_per_week = null;
      } else if (typeof body.exercise_hours_per_week === "number" && body.exercise_hours_per_week >= 0 && body.exercise_hours_per_week < 40) {
        patch.exercise_hours_per_week = body.exercise_hours_per_week;
      } else {
        return apiError(400, "invalid_exercise_hours", "exercise_hours_per_week must be a number between 0 and 40, or null to clear");
      }
    }
    if (body?.exercise_intensity !== undefined) {
      if (body.exercise_intensity === null) {
        patch.exercise_intensity = null;
      } else if (typeof body.exercise_intensity === "string" && VALID_EXERCISE_INTENSITIES.includes(body.exercise_intensity)) {
        patch.exercise_intensity = body.exercise_intensity;
      } else {
        return apiError(400, "invalid_exercise_intensity", `exercise_intensity must be one of: ${VALID_EXERCISE_INTENSITIES.join(", ")}, or null to clear`);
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
    if (body?.pinned_model !== undefined) {
      if (body.pinned_model === null) {
        patch.pinned_model = null;
        patch.pinned_endpoint = null;
      } else if (typeof body.pinned_model === "string" && body.pinned_model.trim().length > 0 && body.pinned_model.length < 128) {
        const result = await validateModelSlug(body.pinned_model);
        if (!result.ok) {
          return json(
            { error: { code: "invalid_model", message: result.error }, modelInfo: result.info ?? null },
            400,
          );
        }
        patch.pinned_model = result.info.slug;
        // Clear any stale endpoint pin ONLY when the model actually changes.
        // Re-saving the same slug (e.g. user clicks Save again after picking
        // an endpoint) must NOT wipe the endpoint.
        if (body.pinned_endpoint === undefined) {
          const current = getPreferences(me.id);
          if (current.pinned_model !== result.info.slug) {
            patch.pinned_endpoint = null;
          }
        }
      } else {
        return apiError(400, "invalid_model", "pinned_model must be a non-empty model slug string (e.g. \"openai/gpt-5-mini\"), or null to clear");
      }
    }
    if (body?.pinned_endpoint !== undefined) {
      if (body.pinned_endpoint === null) {
        patch.pinned_endpoint = null;
      } else if (typeof body.pinned_endpoint === "string" && body.pinned_endpoint.trim().length > 0 && body.pinned_endpoint.length < 128) {
        const slug = (patch.pinned_model as string) ?? getPreferences(me.id).pinned_model;
        if (!slug) {
          return apiError(400, "invalid_endpoint", "Set pinned_model before pinned_endpoint.");
        }
        const result = await validateModelSlug(slug, body.pinned_endpoint);
        if (!result.ok) {
          return json(
            { error: { code: "invalid_endpoint", message: result.error }, modelInfo: result.info ?? null },
            400,
          );
        }
        patch.pinned_endpoint = body.pinned_endpoint.trim();
      } else {
        return apiError(400, "invalid_endpoint", "pinned_endpoint must be a non-empty endpoint tag string (e.g. \"crusoe/fp8\"), or null to clear");
      }
    }
    // User's own OpenRouter API key. Overrides the shared wallet when set.
    // null/empty string clears it (falls back to shared). Never echoed back
    // in full — GET returns only openrouter_token_set.
    if (body?.openrouter_token !== undefined) {
      if (body.openrouter_token === null || (typeof body.openrouter_token === "string" && body.openrouter_token.trim() === "")) {
        patch.openrouter_token = null;
      } else if (typeof body.openrouter_token === "string" && body.openrouter_token.trim().length > 0 && body.openrouter_token.length < 256) {
        patch.openrouter_token = body.openrouter_token.trim();
      } else {
        return apiError(400, "invalid_token", "openrouter_token must be a non-empty string (≤256 chars), or null/empty to clear");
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

    const updated = getPreferences(me.id);

    // If we just saved a pinned_model, return its info (with all endpoints)
    // so the UI can display it + offer endpoint selection without a second
    // round trip.
    let modelInfo: PinnedModelInfo | null = null;
    if (updated.pinned_model) {
      const result = await validateModelSlug(updated.pinned_model, updated.pinned_endpoint);
      modelInfo = result.ok ? result.info : (result.info ?? null);
    }

    return json({ preferences: updated, modelInfo });
  } catch (e) {
    return handleApiError(e);
  }
}
