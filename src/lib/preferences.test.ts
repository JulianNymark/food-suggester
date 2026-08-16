import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateTdee, type UserPreferences } from "./preferences.ts";

function prefs(over: Partial<UserPreferences> = {}): UserPreferences {
  return {
    diet: null,
    allergies: null,
    quick_easy: false,
    disliked_ingredients: null,
    notes: null,
    gender: null,
    weight_kg: 70,
    weight_kg_set: false,
    age: 30,
    age_set: false,
    height_cm: 170,
    height_cm_set: false,
    lifestyle_activity: "sedentary",
    lifestyle_activity_set: false,
    exercise_hours_per_week: 0,
    exercise_hours_per_week_set: false,
    exercise_intensity: "moderate",
    exercise_intensity_set: false,
    activity_level: "sedentary",
    activity_level_set: false,
    timezone: "UTC",
    timezone_set: false,
    pinned_model: null,
    pinned_endpoint: null,
    ...over,
  };
}

test("estimateTdee: male Mifflin-St Jeor offset is +5", () => {
  // BMR = 10*70 + 6.25*170 - 5*30 + 5 = 700 + 1062.5 - 150 + 5 = 1617.5
  // sedentary mult 1.2 → 1941, exercise 0 → 1941
  assert.equal(estimateTdee(prefs({ gender: "male" })), 1941);
});

test("estimateTdee: female Mifflin-St Jeor offset is -161", () => {
  // BMR = 700 + 1062.5 - 150 - 161 = 1451.5; * 1.2 = 1741.8 → 1742
  assert.equal(estimateTdee(prefs({ gender: "female" })), 1742);
});

test("estimateTdee: 'other' uses averaged offset (-78)", () => {
  // BMR = 700 + 1062.5 - 150 - 78 = 1534.5; * 1.2 = 1841.4 → 1841
  assert.equal(estimateTdee(prefs({ gender: "other" })), 1841);
});

test("estimateTdee: lifestyle multiplier scales BMR", () => {
  // BMR (male) = 1617.5; active 1.5 → 2426.25 → 2426
  assert.equal(
    estimateTdee(prefs({ gender: "male", lifestyle_activity: "active" })),
    2426,
  );
});

test("estimateTdee: MET exercise add-on (male, moderate 5.0 MET, 7h/wk)", () => {
  // BMR 1617.5 * 1.2 = 1941; exercise = (5.0 * 70 * 7) / 7 = 350; total 2291
  assert.equal(
    estimateTdee(
      prefs({
        gender: "male",
        exercise_hours_per_week: 7,
        exercise_intensity: "moderate",
      }),
    ),
    2291,
  );
});

test("estimateTdee: vigorous intensity uses 7.0 MET", () => {
  // exercise = (7.0 * 70 * 7) / 7 = 490; base 1941 → 2431
  assert.equal(
    estimateTdee(
      prefs({
        gender: "male",
        exercise_hours_per_week: 7,
        exercise_intensity: "vigorous",
      }),
    ),
    2431,
  );
});

test("estimateTdee: easy intensity uses 3.0 MET", () => {
  // exercise = (3.0 * 70 * 7) / 7 = 210; base 1941 → 2151
  assert.equal(
    estimateTdee(
      prefs({
        gender: "male",
        exercise_hours_per_week: 7,
        exercise_intensity: "easy",
      }),
    ),
    2151,
  );
});
