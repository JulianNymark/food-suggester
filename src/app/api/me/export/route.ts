import { requireUser } from "@/lib/auth";
import { handleApiError } from "@/lib/api";
import { getDb } from "@/lib/db";
import { log } from "@/lib/log";

// GDPR-ish self-serve data export. Returns a JSON file download with the
// user's personal data: profile, preferences, meals (with items), chat_turns
// (last 24h as stored), llm_usage rows. Ingredients/nutrients are global
// shared data (not personal) — excluded.
export async function GET() {
  try {
    const me = await requireUser();
    const db = getDb();

    const profile = db
      .prepare(`SELECT username, created_at FROM users WHERE id = ?`)
      .get(me.id) as { username: string; created_at: string } | undefined;
    const preferences = db
      .prepare(
        `SELECT diet, allergies, quick_easy, disliked_ingredients, notes,
                gender, weight_kg, age, height_cm, lifestyle_activity,
                exercise_hours_per_week, exercise_intensity, timezone,
                pinned_model, pinned_endpoint, updated_at
           FROM preferences WHERE user_id = ?`,
      )
      .get(me.id) as Record<string, unknown> | undefined;

    const meals = db
      .prepare(
        `SELECT id, description, eaten_at, local_date, notes, created_at, updated_at
           FROM meals WHERE user_id = ? ORDER BY eaten_at ASC`,
      )
      .all(me.id) as {
        id: number;
        description: string;
        eaten_at: string;
        local_date: string;
        notes: string | null;
        created_at: string;
        updated_at: string;
      }[];
    const mealIds = meals.map((m) => m.id);
    const items = mealIds.length
      ? (db
          .prepare(
            `SELECT mi.meal_id, i.name AS ingredient_name, mi.grams, mi.portion_text
               FROM meal_items mi
               JOIN ingredients i ON i.id = mi.ingredient_id
              WHERE mi.meal_id IN (${mealIds.map(() => "?").join(",")})
              ORDER BY mi.meal_id, mi.id`,
          )
          .all(...mealIds) as {
            meal_id: number;
            ingredient_name: string;
            grams: number;
            portion_text: string | null;
          }[])
      : [];
    const itemsByMeal = new Map<number, typeof items>();
    for (const it of items) {
      const arr = itemsByMeal.get(it.meal_id) ?? [];
      arr.push(it);
      itemsByMeal.set(it.meal_id, arr);
    }
    const mealsWithItems = meals.map((m) => ({
      ...m,
      items: itemsByMeal.get(m.id) ?? [],
    }));

    const chatTurns = db
      .prepare(
        `SELECT id, role, content, status, error, created_at
           FROM chat_turns WHERE user_id = ? ORDER BY id ASC`,
      )
      .all(me.id) as {
        id: number;
        role: string;
        content: string;
        status: string;
        error: string | null;
        created_at: string;
      }[];

    const llmUsage = db
      .prepare(
        `SELECT tag, model, prompt_tokens, completion_tokens, total_tokens, cost_usd, created_at
           FROM llm_usage WHERE user_id = ? ORDER BY created_at ASC`,
      )
      .all(me.id) as Record<string, unknown>[];

    const exported = {
      exported_at: new Date().toISOString(),
      profile,
      preferences: preferences ?? null,
      meals: mealsWithItems,
      chat_turns: chatTurns,
      llm_usage: llmUsage,
    };

    const date = new Date().toISOString().slice(0, 10);
    const filename = `food-export-${date}.json`;
    log.info("export.ok", { user_id: me.id, meals: meals.length });
    return new Response(JSON.stringify(exported, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    return handleApiError(e);
  }
}
