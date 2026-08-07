import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { PreferencesForm } from "./PreferencesForm";

export const dynamic = "force-dynamic";

export default async function PreferencesPage() {
  const me = await getUser();
  if (!me) redirect("/login");
  const db = getDb();
  const row = db
    .prepare(
      `SELECT diet, allergies, quick_easy, disliked_ingredients, notes
       FROM preferences WHERE user_id = ?`,
    )
    .get(me.id) as
    | {
        diet: string | null;
        allergies: string | null;
        quick_easy: number;
        disliked_ingredients: string | null;
        notes: string | null;
      }
    | undefined;

  return (
    <main className="site-main">
      <section className="card">
        <h1>Preferences</h1>
        <p className="muted">
          The agent uses these to filter meal suggestions and respect your
          diet, allergies, and dislikes.
        </p>
      </section>

      <section className="card" style={{ marginTop: "1rem" }}>
        <PreferencesForm
          initial={
            row
              ? {
                  diet: row.diet,
                  allergies: row.allergies,
                  quick_easy: !!row.quick_easy,
                  disliked_ingredients: row.disliked_ingredients,
                  notes: row.notes,
                }
              : {
                  diet: null,
                  allergies: null,
                  quick_easy: false,
                  disliked_ingredients: null,
                  notes: null,
                }
          }
        />
      </section>
    </main>
  );
}
