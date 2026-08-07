import { getDb } from "@/lib/db";
import { DEFAULT_TIMEZONE, isValidTimezone } from "@/lib/time";

// Sensible defaults when a user hasn't set a biometric preference. 70kg is
// roughly the global average adult body weight (WHO), used only to scale
// g/kg-bodyweight RDIs (e.g. protein) until the user sets their own weight.
export const DEFAULT_WEIGHT_KG = 70;

export type Gender = "male" | "female" | "other";

export type UserPreferences = {
  diet: string | null;
  allergies: string | null;
  quick_easy: boolean;
  disliked_ingredients: string | null;
  notes: string | null;
  gender: Gender | null;
  weight_kg: number; // always resolved — falls back to DEFAULT_WEIGHT_KG
  weight_kg_set: boolean; // true if the user actually set it
  timezone: string; // always resolved — falls back to "UTC"
  timezone_set: boolean;
};

type PreferencesRow = {
  diet: string | null;
  allergies: string | null;
  quick_easy: number;
  disliked_ingredients: string | null;
  notes: string | null;
  gender: string | null;
  weight_kg: number | null;
  timezone: string | null;
};

export function getPreferences(userId: number): UserPreferences {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT diet, allergies, quick_easy, disliked_ingredients, notes, gender, weight_kg, timezone
       FROM preferences WHERE user_id = ?`,
    )
    .get(userId) as PreferencesRow | undefined;

  return {
    diet: row?.diet ?? null,
    allergies: row?.allergies ?? null,
    quick_easy: !!row?.quick_easy,
    disliked_ingredients: row?.disliked_ingredients ?? null,
    notes: row?.notes ?? null,
    gender: (row?.gender as Gender | null) ?? null,
    weight_kg: row?.weight_kg ?? DEFAULT_WEIGHT_KG,
    weight_kg_set: row?.weight_kg != null,
    timezone: isValidTimezone(row?.timezone) ? row!.timezone! : DEFAULT_TIMEZONE,
    timezone_set: isValidTimezone(row?.timezone),
  };
}
