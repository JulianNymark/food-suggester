import { getDb } from "@/lib/db";
import { DEFAULT_TIMEZONE, isValidTimezone } from "@/lib/time";

// Sensible defaults when a user hasn't set a biometric preference. 70kg is
// roughly the global average adult body weight (WHO), used only to scale
// g/kg-bodyweight RDIs (e.g. protein) until the user sets their own weight.
export const DEFAULT_WEIGHT_KG = 70;
// 30y / 170cm — unremarkable, roughly-global-average adult defaults, used
// only to estimate a TDEE (for calorie & AMDR-based macro targets) until
// the user fills in their own numbers. Never presented as "your" number
// without the *_set flag caveat in the UI.
export const DEFAULT_AGE = 30;
export const DEFAULT_HEIGHT_CM = 170;

export type Gender = "male" | "female" | "other";

// Daily non-exercise lifestyle activity — describes job + daily movement,
// NOT structured workouts. Structured exercise is captured separately via
// exercise_hours_per_week + exercise_intensity (see below).
export type LifestyleLevel = "sedentary" | "light" | "moderate" | "active";

// Lifestyle multipliers cover BMR scaling for NEAT + thermic effect of food
// + incidental daily movement (walking to work, chores, fidgeting). They do
// NOT include structured exercise — that's added on top via the MET formula
// in estimateTdee(). Values are slightly lower than the old combined
// activity multipliers (1.2/1.375/1.55/1.725/1.9) because those baked
// exercise into the bin. Source: tdeecalculator.org activity guide 2026.
export const LIFESTYLE_MULTIPLIERS: Record<LifestyleLevel, number> = {
  sedentary: 1.2, // desk job, minimal walking, <5k steps
  light: 1.3, // some walking, 5-7k steps, no structured exercise
  moderate: 1.4, // on feet part of day, 8-10k steps
  active: 1.5, // physical job or very active daily life, 10k+ steps
};

// Structured exercise intensity — used to look up a MET (Metabolic
// Equivalent of Task) value for the calorie cost of workouts. MET values
// are from the 2024 Adult Compendium of Physical Activities.
export type ExerciseIntensity = "easy" | "moderate" | "vigorous";

// Average MET values across common activities at each intensity tier.
// The 2024 Compendium classifies: Light <3.0, Moderate 3.0-6.0, Vigorous >6.0.
// We use the midpoint of each band, averaged across activity types:
//   easy:     3.0 MET — gentle yoga (2.3-2.7), casual walking (3.0), Pilates (2.8)
//   moderate: 5.0 MET — gym training 8-15 reps w/ rest (3.5), brisk walking (4.3),
//             cycling (5.0), swimming (5.8), power yoga (4.0), dance fitness (6.0)
//   vigorous: 7.0 MET — HIIT (7.0), running (9.8), heavy supersets (6.0+),
//             fast cycling (8.0), kettlebell circuits (7.5)
// Source: pacompendium.com / traincalc.com/met-values/exercise (2024 Compendium)
export const EXERCISE_METS: Record<ExerciseIntensity, number> = {
  easy: 3.0,
  moderate: 5.0,
  vigorous: 7.0,
};

export const DEFAULT_LIFESTYLE: LifestyleLevel = "sedentary";
export const DEFAULT_EXERCISE_HOURS = 0;
export const DEFAULT_EXERCISE_INTENSITY: ExerciseIntensity = "moderate";

// Legacy activity level — kept for backward compat. Old installs may still
// have this column. Migration backfills the new fields from it. No longer
// used in estimateTdee() — the new lifestyle + exercise fields replace it.
export type ActivityLevel = "sedentary" | "light" | "moderate" | "active" | "very_active";
export const ACTIVITY_MULTIPLIERS: Record<ActivityLevel, number> = {
  sedentary: 1.2,
  light: 1.375,
  moderate: 1.55,
  active: 1.725,
  very_active: 1.9,
};

export type UserPreferences = {
  diet: string | null;
  allergies: string | null;
  quick_easy: boolean;
  disliked_ingredients: string | null;
  notes: string | null;
  gender: Gender | null;
  weight_kg: number;
  weight_kg_set: boolean;
  age: number;
  age_set: boolean;
  height_cm: number;
  height_cm_set: boolean;
  lifestyle_activity: LifestyleLevel;
  lifestyle_activity_set: boolean;
  exercise_hours_per_week: number;
  exercise_hours_per_week_set: boolean;
  exercise_intensity: ExerciseIntensity;
  exercise_intensity_set: boolean;
  // Legacy field — still stored, no longer used for TDEE. Kept so the
  // migration can read it and the agent doesn't error on old data.
  activity_level: ActivityLevel;
  activity_level_set: boolean;
  timezone: string;
  timezone_set: boolean;
  pinned_model: string | null;
  pinned_endpoint: string | null;
  // The user's own OpenRouter API key (overrides the shared wallet when set).
  // We expose only whether it's set — the raw key is never serialized to the
  // client (it's a secret). Write path: PUT /api/preferences { openrouter_token }.
  openrouter_token_set: boolean;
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
  lifestyle_activity: string | null;
  exercise_hours_per_week: number | null;
  exercise_intensity: string | null;
  timezone: string | null;
  pinned_model: string | null;
  pinned_endpoint: string | null;
  openrouter_token: string | null;
};

const LIFESTYLE_LEVELS = new Set<string>(Object.keys(LIFESTYLE_MULTIPLIERS));
const INTENSITY_LEVELS = new Set<string>(Object.keys(EXERCISE_METS));
const ACTIVITY_LEVELS = new Set<string>(Object.keys(ACTIVITY_MULTIPLIERS));

export function getPreferences(userId: number): UserPreferences {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT diet, allergies, quick_easy, disliked_ingredients, notes, gender,
              weight_kg, age, height_cm, activity_level, lifestyle_activity,
              exercise_hours_per_week, exercise_intensity, timezone, pinned_model, pinned_endpoint,
              openrouter_token
       FROM preferences WHERE user_id = ?`,
    )
    .get(userId) as PreferencesRow | undefined;

  const activityValid = row?.activity_level != null && ACTIVITY_LEVELS.has(row.activity_level);
  const lifestyleValid = row?.lifestyle_activity != null && LIFESTYLE_LEVELS.has(row.lifestyle_activity);
  const intensityValid = row?.exercise_intensity != null && INTENSITY_LEVELS.has(row.exercise_intensity);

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
    lifestyle_activity: lifestyleValid ? (row!.lifestyle_activity as LifestyleLevel) : DEFAULT_LIFESTYLE,
    lifestyle_activity_set: lifestyleValid,
    exercise_hours_per_week: row?.exercise_hours_per_week ?? DEFAULT_EXERCISE_HOURS,
    exercise_hours_per_week_set: row?.exercise_hours_per_week != null,
    exercise_intensity: intensityValid ? (row!.exercise_intensity as ExerciseIntensity) : DEFAULT_EXERCISE_INTENSITY,
    exercise_intensity_set: intensityValid,
    activity_level: activityValid ? (row!.activity_level as ActivityLevel) : (DEFAULT_LIFESTYLE as ActivityLevel),
    activity_level_set: activityValid,
    timezone: isValidTimezone(row?.timezone) ? row!.timezone! : DEFAULT_TIMEZONE,
    timezone_set: isValidTimezone(row?.timezone),
    pinned_model: row?.pinned_model ?? null,
    pinned_endpoint: row?.pinned_endpoint ?? null,
    openrouter_token_set: !!(row?.openrouter_token && row.openrouter_token.length > 0),
  };
}

// Estimated Total Daily Energy Expenditure via Mifflin-St Jeor (BMR) ×
// lifestyle multiplier + structured exercise calories (MET formula).
//
// TDEE = BMR × LIFESTYLE_MULT + (MET × weight × exercise_hours / 7)
//
// The lifestyle multiplier covers NEAT + TEF + daily incidental movement.
// Structured exercise is added on top via the Compendium MET formula,
// converted from weekly to daily average. This separates "how active is
// your daily life" from "how much do you work out" — the old combined
// activity bins couldn't distinguish a desk worker who trains hard 1.5h/wk
// from a retail worker who walks all day but never hits the gym.
//
// Used to (a) show a personalized "energy" RDI instead of the flat 2000kcal
// label reference, and (b) convert AMDR (% of calories) macro targets —
// carb/fat/protein — into grams. Falls back to defaults for any unset
// field, so it always returns a number; callers show the "(estimated)"
// caveat via the *_set flags above.
export function estimateTdee(prefs: UserPreferences): number {
  const { weight_kg, height_cm, age, gender, lifestyle_activity, exercise_hours_per_week, exercise_intensity } = prefs;
  // Mifflin-St Jeor: 10*kg + 6.25*cm - 5*age + s, s = +5 (male) / -161 (female).
  // "other"/unset: average the two sex-specific offsets rather than pick one.
  const sexOffset = gender === "male" ? 5 : gender === "female" ? -161 : (5 + -161) / 2;
  const bmr = 10 * weight_kg + 6.25 * height_cm - 5 * age + sexOffset;
  const lifestyleKcal = bmr * LIFESTYLE_MULTIPLIERS[lifestyle_activity];
  const met = EXERCISE_METS[exercise_intensity];
  const exerciseKcalDay = (met * weight_kg * exercise_hours_per_week) / 7;
  return Math.round(lifestyleKcal + exerciseKcalDay);
}
