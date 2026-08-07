import { requireUser } from "@/lib/auth";
import { handleApiError, json } from "@/lib/api";
import { listEligibleProvidersSafe, flagFor } from "@/lib/providers";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requireUser();
    const providers = await listEligibleProvidersSafe();
    const rows = providers.map((p) => ({
      tag: p.tag,
      name: p.name,
      throughput: p.throughput,
      throughput_snapshot: p.throughputSnapshot,
      latency: p.latency,
      uptime_30d: p.uptime30d,
      zero_retention: p.zeroRetention,
      trains_on_prompts: p.trainsOnPrompts,
      country_iso: p.countryIso,
      country_name: p.countryName,
      flag: flagFor(p.countryIso),
      terms_url: p.termsUrl,
      privacy_url: p.privacyUrl,
    }));
    return json({ providers: rows });
  } catch (e) {
    return handleApiError(e);
  }
}
