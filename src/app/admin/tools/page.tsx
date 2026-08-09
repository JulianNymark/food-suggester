import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { BackLink } from "@/components/BackLink";
import { ALL_TOOLS } from "@/lib/agent/tools";
import { ToolsTester } from "./ToolsTester";

export const dynamic = "force-dynamic";

export default async function AdminToolsPage() {
  const me = await getUser();
  if (!me) redirect("/login");
  if (!me.is_admin) {
    return (
      <main className="site-main">
        <section className="card">
          <h1>Tool tester</h1>
          <p className="muted">Admins only.</p>
        </section>
      </main>
    );
  }

  // Pass only the JSON-serializable schema (name, description, parameters) —
  // the execute function stays server-side. Coerce possibly-undefined fields
  // (OpenAI SDK types them as optional) to satisfy the client prop types.
  const toolSchemas = ALL_TOOLS.map((t) => ({
    name: t.schema.function.name,
    description: t.schema.function.description ?? "",
    parameters: (t.schema.function.parameters ?? { type: "object", properties: {} }) as Record<string, unknown>,
  }));

  return (
    <main className="site-main">
      <BackLink href="/admin" label="Admin" />
      <section className="card">
        <h1>Tool tester</h1>
        <p className="muted" style={{ fontSize: "0.9rem" }}>
          Run any agent tool with custom args. Runs against the live database
          as your admin user — same code path the agent uses
          (buildTools → dispatch). Mutating tools are real, not sandboxed.
        </p>
      </section>
      <section className="card" style={{ marginTop: "1rem" }}>
        <ToolsTester tools={toolSchemas} />
      </section>
    </main>
  );
}
