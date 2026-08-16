import { redirect } from "next/navigation";
import Link from "next/link";
import { getDb } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { getApiQuota, getLlmUsageByTag, getLlmUsageByUserAndTag, getLlmUsageTotals, getLlmUsageTotalsForUser, tagLabel } from "@/lib/usage";
import { formatRelativeTime } from "@/lib/time";
import { BackLink } from "@/components/BackLink";
import AdminActions from "./AdminActions";
import DangerZone from "./DangerZone";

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
    .prepare(
      `SELECT u.public_id, u.username, u.is_admin, u.created_at,
              (SELECT MAX(s.last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen_at
       FROM users u ORDER BY u.id`,
    )
    .all() as { public_id: string; username: string; is_admin: number; created_at: string; last_seen_at: string | null }[];
  const settings = db
    .prepare(`SELECT registration_open, max_users FROM settings WHERE id = 1`)
    .get() as { registration_open: number; max_users: number };
  const usageByUser = getLlmUsageByUserAndTag();
  const usageByTag = getLlmUsageByTag();
  const usda = getApiQuota("usda");
  const llmGlobal = getLlmUsageTotals();
  const llmMine = getLlmUsageTotalsForUser(me.id);
  const migrations = db
    .prepare(`SELECT version, description, applied_at FROM schema_migrations ORDER BY version`)
    .all() as { version: number; description: string; applied_at: string }[];

  return (
    <main className="site-main">
      <BackLink href="/" label="Home" />
      <AdminActions
        mePublicId={me.public_id}
        registrationOpen={!!settings.registration_open}
        maxUsers={settings.max_users}
        userCount={users.length}
        users={users.map((u) => ({ ...u, is_admin: !!u.is_admin }))}
      />

      <section className="card" style={{ marginTop: "1rem" }}>
        <h2>Usage</h2>
        <p className="muted" style={{ fontSize: "0.9rem" }}>
          {usda && usda.remaining != null && usda.limit_value != null
            ? `USDA API: ${usda.remaining}/${usda.limit_value} requests left this hour (as of last call${usda.updated_at ? `, ${new Date(usda.updated_at).toLocaleString()}` : ""}).`
            : "USDA API: no quota data yet."}
        </p>
        <p className="muted" style={{ fontSize: "0.9rem" }}>
          LLM cost: ${llmMine.cost_usd.toFixed(4)} (you, {llmMine.requests} calls) · ${llmGlobal.cost_usd.toFixed(4)} (all users, {llmGlobal.requests} calls).
        </p>
        {usageByTag.length > 0 && (
          <>
            <h3 style={{ fontSize: "0.95rem", marginTop: "1rem", marginBottom: "0.4rem" }}>Cost by purpose</h3>
            <div style={{ overflowX: "auto", WebkitOverflowScrolling: "touch" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.85rem", minWidth: 360 }}>
                <thead>
                  <tr style={{ textAlign: "left", borderBottom: "1px solid var(--border)" }}>
                    <th style={{ padding: "4px 8px" }}>Purpose</th>
                    <th style={{ padding: "4px 8px" }}>Requests</th>
                    <th style={{ padding: "4px 8px" }}>Tokens</th>
                    <th style={{ padding: "4px 8px" }}>Cost (USD)</th>
                  </tr>
                </thead>
                <tbody>
                  {usageByTag.map((row) => (
                    <tr key={row.tag ?? "unknown"} style={{ borderBottom: "1px solid var(--border)" }}>
                      <td style={{ padding: "4px 8px" }}>{tagLabel(row.tag)}</td>
                      <td style={{ padding: "4px 8px" }}>{row.requests}</td>
                      <td style={{ padding: "4px 8px" }}>{row.total_tokens.toLocaleString()}</td>
                      <td style={{ padding: "4px 8px" }}>${row.cost_usd.toFixed(4)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      <section className="card" style={{ marginTop: "1rem" }}>
        <h2>Data scan</h2>
        <p className="muted">
          <Link href="/admin/scan">View duplicate / unit-mismatch findings</Link> — what the
          agent&apos;s <code>scan_data_quality</code> tool sees right now.
        </p>
        <p className="muted" style={{ marginTop: 6 }}>
          <Link href="/admin/tools">Tool tester</Link> — run any agent tool with
          custom args, see the exact JSON the agent receives.
        </p>
      </section>

      <section className="card" style={{ marginTop: "1rem" }}>
        <h2>Database migrations</h2>
        <p className="muted" style={{ fontSize: "0.85rem", marginBottom: "0.75rem" }}>
          {migrations.length} migration{migrations.length === 1 ? "" : "s"} applied.
          {migrations.length > 0 && ` Latest: v${migrations[migrations.length - 1].version}.`}
        </p>
        <div style={{ overflowX: "auto", WebkitOverflowScrolling: "touch" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.85rem", minWidth: 480 }}>
            <thead>
              <tr style={{ textAlign: "left", borderBottom: "1px solid var(--border)" }}>
                <th style={{ padding: "4px 8px" }}>#</th>
                <th style={{ padding: "4px 8px" }}>Description</th>
                <th style={{ padding: "4px 8px" }}>Applied</th>
              </tr>
            </thead>
            <tbody>
              {migrations.map((m) => (
                <tr key={m.version} style={{ borderBottom: "1px solid var(--border)" }}>
                  <td style={{ padding: "4px 8px" }}>{m.version}</td>
                  <td style={{ padding: "4px 8px" }}>{m.description}</td>
                  <td style={{ padding: "4px 8px" }} className="muted">
                    {new Date(m.applied_at).toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card" style={{ marginTop: "1rem" }}>
        <h2>LLM usage by user × purpose</h2>
        {usageByUser.length === 0 ? (
          <p className="muted">No LLM calls recorded yet.</p>
        ) : (
          <div style={{ overflowX: "auto", WebkitOverflowScrolling: "touch" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.85rem", minWidth: 480 }}>
              <thead>
                <tr style={{ textAlign: "left", borderBottom: "1px solid var(--border)" }}>
                  <th style={{ padding: "4px 8px" }}>User</th>
                  <th style={{ padding: "4px 8px" }}>Purpose</th>
                  <th style={{ padding: "4px 8px" }}>Requests</th>
                  <th style={{ padding: "4px 8px" }}>Tokens</th>
                  <th style={{ padding: "4px 8px" }}>Cost (USD)</th>
                </tr>
              </thead>
              <tbody>
                {usageByUser.map((row, i) => {
                  const prev = usageByUser[i - 1];
                  const showUser = !prev || prev.user_id !== row.user_id;
                  const groupStart = i > 0 && showUser;
                  return (
                    <tr
                      key={i}
                      style={{
                        borderBottom: "1px solid var(--border)",
                        ...(groupStart ? { borderTop: "2px solid var(--border)" } : {}),
                        ...(showUser ? { background: "oklch(0.55 0.01 100 / 0.045)" } : {}),
                      }}
                    >
                      <td style={{ padding: showUser ? "8px 8px 4px" : "4px 8px", whiteSpace: "nowrap" }}>
                        {showUser ? (
                          <>
                            <div style={{ fontWeight: 600 }}>{row.username ?? "(unattributed / background)"}</div>
                            {row.last_seen_at && (
                              <div className="muted" style={{ fontSize: "0.72rem", marginTop: 1 }}>
                                last seen {formatRelativeTime(row.last_seen_at)}
                              </div>
                            )}
                          </>
                        ) : null}
                      </td>
                      <td style={{ padding: "4px 8px" }}>{tagLabel(row.tag)}</td>
                      <td style={{ padding: "4px 8px" }}>{row.requests}</td>
                      <td style={{ padding: "4px 8px" }}>{row.total_tokens.toLocaleString()}</td>
                      <td style={{ padding: "4px 8px" }}>${row.cost_usd.toFixed(4)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <DangerZone />
    </main>
  );
}
