import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { getPreferences } from "@/lib/preferences";
import { BackLink } from "@/components/BackLink";
import { PreferencesForm } from "./PreferencesForm";
import { ProviderPinForm } from "./ProviderPinForm";
import { OpenRouterKeyForm } from "./OpenRouterKeyForm";
import { YourDataSection } from "./YourDataSection";
import { MODEL_PAGE_URL, fetchModelInfo } from "@/lib/providers";

export const dynamic = "force-dynamic";

export default async function PreferencesPage() {
  const me = await getUser();
  if (!me) redirect("/login");
  const prefs = getPreferences(me.id);

  let initialModelInfo = null;
  if (prefs.pinned_model) {
    try {
      initialModelInfo = await fetchModelInfo(prefs.pinned_model);
    } catch {
      // network hiccup — the form will re-fetch on save
    }
  }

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
        <h2>Model</h2>
        <p className="muted">
          By default the agent runs on OpenRouter's <code>z-ai/glm-5.2</code>,
          routed to the cheapest fp8-quantized provider with zero data
          retention, no training on prompts, and throughput (≥30 tps) + latency
          (≤3s) floors. You don't need to pick a model — this works out of the
          box.
        </p>
        <p className="muted">
          If you want to use a different model, browse{" "}
          <a href="https://openrouter.ai/models" target="_blank" rel="noopener noreferrer">
            openrouter.ai/models
          </a>
          , copy the model slug (e.g. <code>openai/gpt-5-mini</code>), and
          paste it below. We check it costs no more than $1.50/M input and
          $3.00/M output. Prices are re-checked on every conversation — if a
          pinned model's price spikes or it's removed, we silently fall back
          to the default until it's cheap again.
        </p>
        <div style={{ marginTop: "1rem" }}>
          <ProviderPinForm
            initialSlug={prefs.pinned_model}
            initialEndpoint={prefs.pinned_endpoint}
            initialModelInfo={initialModelInfo}
          />
        </div>
      </section>

      <section className="card" style={{ marginTop: "1rem" }}>
        <h2>API key</h2>
        <p className="muted">
          The shared wallet can run out of credits. Bring your own OpenRouter
          key to guarantee yourself tokens and keep the app running.
        </p>
        <div style={{ marginTop: "1rem" }}>
          <OpenRouterKeyForm initialSet={prefs.openrouter_token_set} />
        </div>
      </section>

      <YourDataSection />
    </main>
  );
}
