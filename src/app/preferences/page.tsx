import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { getPreferences } from "@/lib/preferences";
import { PreferencesForm } from "./PreferencesForm";

export const dynamic = "force-dynamic";

export default async function PreferencesPage() {
  const me = await getUser();
  if (!me) redirect("/login");
  const prefs = getPreferences(me.id);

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
        <PreferencesForm initial={prefs} />
      </section>
    </main>
  );
}
