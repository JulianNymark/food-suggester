import { getDb } from "@/lib/db";
import { DEFAULT_TIMEZONE, isValidTimezone } from "@/lib/time";

// Sensible defaults when a user hasn't set a biometric preference. 70kg is
// roughly the global average adult body weight (WHO), used only to scale
// g/kg-bodyweight RDIs (e.g. protein) until the user sets their own weight.
export const DEFAULT_WEIGHT_KG = 70;
// 30y / 170cm / moderate activity — unremarkable, roughly-global-average
// adult defaults, used only to estimate a TDEE (for calorie & AMDR-based
// macro targets) until the user fills in their own numbers. Never
// presented as "your" number without the *_set flag caveat in the UI.
export const DEFAULT_AGE = 30;
export const DEFAULT_HEIGHT_CM = 170;
export const DEFAULT_ACTIVITY_LEVEL: ActivityLevel = "moderate";

export type Gender = "male" | "female" | "other";

export type ActivityLevel = "sedentary" | "light" | "moderate" | "active" | "very_active";

// Standard TDEE activity multipliers (Harris-Benedict/Mifflin convention).
export const ACTIVITY_MULTIPLIERS: Record<ActivityLevel, number> = {
  sedentary: 1.2, // little/no exercise
  light: 1.375, // light exercise 1-3 days/week
  moderate: 1.55, // moderate exercise 3-5 days/week
  active: 1.725, // hard exercise 6-7 days/week
  very_active: 1.9, // physical job or twice-daily training
};

export type UserPreferences = {
  diet: string | null;
  allergies: string | null;
  quick_easy: boolean;
  disliked_ingredients: string | null;
  notes: string | null;
  gender: Gender | null;
  weight_kg: number; // always resolved — falls back to DEFAULT_WEIGHT_KG
  weight_kg_set: boolean; // true if the user actually set it
  age: number; // always resolved — falls back to DEFAULT_AGE
  age_set: boolean;
  height_cm: number; // always resolved — falls back to DEFAULT_HEIGHT_CM
  height_cm_set: boolean;
  activity_level: ActivityLevel; // always resolved — falls back to DEFAULT_ACTIVITY_LEVEL
  activity_level_set: boolean;
  timezone: string; // always resolved — falls back to "UTC"
  timezone_set: boolean;
  provider_tags: string[] | null; // OpenRouter provider tags the user allows; null = no pinning
};

type PreferencesRow = {
  diet: string | null;
  allergies: string | null;
  quick_easy: number;
  disliked_ingredients: string | null;
  notes: string | null;
  gender: string | null;
  weight_kg: number | null;
  age: number | null;
  height_cm: number | null;
  activity_level: string | null;
  timezone: string | null;
  provider_tags: string | null;
};

const ACTIVITY_LEVELS = new Set<string>(Object.keys(ACTIVITY_MULTIPLIERS));

export function getPreferences(userId: number): UserPreferences {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT diet, allergies, quick_easy, disliked_ingredients, notes, gender,
              weight_kg, age, height_cm, activity_level, timezone, provider_tags
       FROM preferences WHERE user_id = ?`,
    )
    .get(userId) as PreferencesRow | undefined;

  const activityValid = row?.activity_level != null && ACTIVITY_LEVELS.has(row.activity_level);

  let providerTags: string[] | null = null;
  if (row?.provider_tags) {
    try {
      const parsed = JSON.parse(row.provider_tags);
      if (Array.isArray(parsed) && parsed.every((t) => typeof t === "string")) {
        providerTags = parsed.length > 0 ? parsed : null;
      }
    } catch {
      providerTags = null;
    }
  }

  return {
    diet: row?.diet ?? null,
    allergies: row?.allergies ?? null,
    quick_easy: !!row?.quick_easy,
    disliked_ingredients: row?.disliked_ingredients ?? null,
    notes: row?.notes ?? null,
    gender: (row?.gender as Gender | null) ?? null,
    weight_kg: row?.weight_kg ?? DEFAULT_WEIGHT_KG,
    weight_kg_set: row?.weight_kg != null,
    age: row?.age ?? DEFAULT_AGE,
    age_set: row?.age != null,
    height_cm: row?.height_cm ?? DEFAULT_HEIGHT_CM,
    height_cm_set: row?.height_cm != null,
    activity_level: activityValid ? (row!.activity_level as ActivityLevel) : DEFAULT_ACTIVITY_LEVEL,
    activity_level_set: activityValid,
    timezone: isValidTimezone(row?.timezone) ? row!.timezone! : DEFAULT_TIMEZONE,
    timezone_set: isValidTimezone(row?.timezone),
    provider_tags: providerTags,
  };
}

// Estimated Total Daily Energy Expenditure via Mifflin-St Jeor (BMR) ×
// activity multiplier. Used to (a) show a personalized "energy" RDI
// instead of the flat 2000kcal label reference, and (b) convert AMDR
// (% of calories) macro targets — carb/fat/protein — into grams. Falls
// back to defaults for any unset field, so it always returns a number;
// callers show the "(estimated)" caveat via the *_set flags above.
export function estimateTdee(prefs: UserPreferences): number {
  const { weight_kg, height_cm, age, gender, activity_level } = prefs;
  // Mifflin-St Jeor: 10*kg + 6.25*cm - 5*age + s, s = +5 (male) / -161 (female).
  // "other"/unset: average the two sex-specific offsets rather than pick one.
  const sexOffset = gender === "male" ? 5 : gender === "female" ? -161 : (5 + -161) / 2;
  const bmr = 10 * weight_kg + 6.25 * height_cm - 5 * age + sexOffset;
  return Math.round(bmr * ACTIVITY_MULTIPLIERS[activity_level]);
}
