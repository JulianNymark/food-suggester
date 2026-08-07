import { redirect } from "next/navigation";
import { getDb } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { getLlmUsageByUser } from "@/lib/usage";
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
  const usageByUser = getLlmUsageByUser();

  return (
    <main className="site-main">
      <AdminActions
        meId={me.id}
        registrationOpen={!!settings.registration_open}
        maxUsers={settings.max_users}
        userCount={users.length}
        users={users.map((u) => ({ ...u, is_admin: !!u.is_admin }))}
      />
      <section className="card" style={{ marginTop: "1rem" }}>
        <h2>LLM usage by user</h2>
        {usageByUser.length === 0 ? (
          <p className="muted">No LLM calls recorded yet.</p>
        ) : (
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.85rem" }}>
            <thead>
              <tr style={{ textAlign: "left", borderBottom: "1px solid var(--border)" }}>
                <th style={{ padding: "4px 8px" }}>User</th>
                <th style={{ padding: "4px 8px" }}>Requests</th>
                <th style={{ padding: "4px 8px" }}>Tokens</th>
                <th style={{ padding: "4px 8px" }}>Cost (USD)</th>
              </tr>
            </thead>
            <tbody>
              {usageByUser.map((row) => (
                <tr key={row.user_id ?? "unattributed"} style={{ borderBottom: "1px solid var(--border)" }}>
                  <td style={{ padding: "4px 8px" }}>{row.username ?? "(unattributed / background)"}</td>
                  <td style={{ padding: "4px 8px" }}>{row.requests}</td>
                  <td style={{ padding: "4px 8px" }}>{row.total_tokens.toLocaleString()}</td>
                  <td style={{ padding: "4px 8px" }}>${row.cost_usd.toFixed(4)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </main>
  );
}
