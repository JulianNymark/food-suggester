import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { getPreferences } from "@/lib/preferences";
import { BackLink } from "@/components/BackLink";
import { PreferencesForm } from "./PreferencesForm";
import { ProvidersForm } from "./ProvidersForm";

export const dynamic = "force-dynamic";

export default async function PreferencesPage() {
  const me = await getUser();
  if (!me) redirect("/login");
  const prefs = getPreferences(me.id);

  return (
    <main className="site-main">
      <BackLink href="/" label="Home" />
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

      <section className="card" style={{ marginTop: "1rem" }}>
        <h2>Model provider</h2>
        <p className="muted">
          The agent runs on OpenRouter's <code>z-ai/glm-5.2</code>. OpenRouter
          routes each request to one of several upstream providers that serve
          the same model — choose which ones you're comfortable handling your
          data. The table shows each provider's retention policy, region, and
          throughput so you can decide. All listed options are fp8-quantized
          and cost under $4.40/M output tokens. Throughput and latency are a
          point-in-time snapshot to give a rough idea, not a live figure.
        </p>
        <div style={{ marginTop: "1rem" }}>
          <ProvidersForm initialTags={prefs.provider_tags} />
        </div>
      </section>
    </main>
  );
}
