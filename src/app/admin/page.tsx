import { redirect } from "next/navigation";
import { getDb } from "@/lib/db";
import { getUser } from "@/lib/auth";
import AdminActions from "./AdminActions";

export default async function AdminPage() {
  const me = await getUser();
  if (!me) redirect("/login");
  if (!me.is_admin) {
    return (
      <main className="site-main">
        <section className="card">
          <h1>Admin</h1>
          <p className="muted">Admins only.</p>
        </section>
      </main>
    );
  }

  const db = getDb();
  const users = db
    .prepare(`SELECT id, username, is_admin, created_at FROM users ORDER BY id`)
    .all() as { id: number; username: string; is_admin: number; created_at: string }[];
  const settings = db
    .prepare(`SELECT registration_open, max_users FROM settings WHERE id = 1`)
    .get() as { registration_open: number; max_users: number };

  return (
    <main className="site-main">
      <AdminActions
        meId={me.id}
        registrationOpen={!!settings.registration_open}
        maxUsers={settings.max_users}
        userCount={users.length}
        users={users.map((u) => ({ ...u, is_admin: !!u.is_admin }))}
      />
    </main>
  );
}
