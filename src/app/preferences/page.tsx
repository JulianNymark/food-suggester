import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";

export default async function PreferencesPage() {
  const me = await getUser();
  if (!me) redirect("/login");
  return (
    <div>
      <section className="card">
        <h1>Preferences</h1>
        <p className="muted">Diet, allergies, quick&amp;easy, dislikes. Lands in milestone 7.</p>
      </section>
    </div>
  );
}
