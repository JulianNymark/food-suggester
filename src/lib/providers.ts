import { log } from "@/lib/log";
import { MODEL } from "@/lib/model";

// OpenRouter provider selection for GLM-5.2. We fetch the live endpoint list
// for the model, pre-filter to fp8 quantization + a price ceiling, and merge
// in each provider's data-retention/training policy + country (from the
// all-providers catalog). The result powers the "Model provider" table on the
// Preferences page, where the user picks which providers they're comfortable
// routing their meal/health data through.

const ENDPOINTS_URL = `https://openrouter.ai/api/v1/models/${MODEL}/endpoints`;
const ALL_PROVIDERS_URL = "https://openrouter.ai/api/frontend/v1/all-providers";

// Hard ceiling: skip any endpoint whose output price exceeds this per million
// tokens. Saves cost without the user having to think about it (they don't pay
// directly, but the host's OpenRouter credit still drains).
const MAX_OUTPUT_PRICE_PER_M = 4.4;

// Cache the (slow, remote) endpoint+provider fetches for a few minutes so the
// Preferences page and every chat completion don't each trigger two HTTP calls.
const CACHE_TTL_MS = 5 * 60 * 1000;

// Throughput (tok/s) + latency (s) snapshot, scraped by hand from the
// OpenRouter website on 2026-08-07. The public /endpoints API leaves
// `throughput_last_30m` null for every GLM-5.2 provider, so without this the
// "Throughput" column would be blank and the sort would collapse to uptime.
// Live API values take precedence when OpenRouter starts reporting them; this
// is just a fallback so the table is useful today. Re-scrape periodically.
const THROUGHPUT_SNAPSHOT_AS_OF = "2026-08-07";
const THROUGHPUT_SNAPSHOT: Record<string, { throughput: number; latency: number }> = {
  "baseten/fast": { throughput: 137, latency: 1.67 },
  "alibaba/fast": { throughput: 81, latency: 1.17 },
  "crusoe/fp8": { throughput: 77, latency: 0.8 },
  "baseten/fp8": { throughput: 77, latency: 1.7 },
  "akashml/fp8": { throughput: 62, latency: 1.15 },
  "z-ai/fp8": { throughput: 53, latency: 3.43 },
  "alibaba/fp8": { throughput: 50, latency: 0.99 },
  "ambient/fp8": { throughput: 47, latency: 0.91 },
  "atlas-cloud/fp8": { throughput: 44, latency: 1.26 },
  "siliconflow/fp8": { throughput: 39, latency: 2.87 },
  "baidu/fp8": { throughput: 37, latency: 0.76 },
  "streamlake/fp8": { throughput: 30, latency: 2.2 },
  "novita/fp8": { throughput: 28, latency: 2.88 },
  "sail-research/fp8": { throughput: 26, latency: 1.87 },
  "gmicloud/fp8": { throughput: 20, latency: 6.77 },
  "venice/fp8": { throughput: 14, latency: 1.12 },
};

export type ProviderInfo = {
  tag: string;
  name: string;
  quantization: string;
  outputPricePerM: number;
  throughput: number | null;
  throughputSnapshot: boolean;
  latency: number | null;
  uptime30d: number | null;
  zeroRetention: boolean;
  trainsOnPrompts: boolean;
  countryIso: string | null;
  countryName: string | null;
  termsUrl: string | null;
  privacyUrl: string | null;
};

type Endpoint = {
  tag: string;
  provider_name: string;
  quantization: string;
  pricing: { completion: string };
  throughput_last_30m: number | null;
  uptime_last_30m: number | null;
  status: number;
};

type ProviderCatalogEntry = {
  name: string;
  displayName: string;
  headquarters?: string;
  datacenters?: string[];
  dataPolicy?: {
    training?: boolean;
    retainsPrompts?: boolean;
    termsOfServiceURL?: string;
    privacyPolicyURL?: string;
  };
};

let _cache: { at: number; providers: ProviderInfo[] } | null = null;

// ISO 3166-1 alpha-2 → emoji flag. Returns null for unknown/empty codes.
function flagEmoji(iso: string | null): string | null {
  if (!iso || iso.length !== 2) return null;
  const cc = iso.toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) return null;
  const A = 0x1f1e6;
  return String.fromCodePoint(A + (cc.charCodeAt(0) - 65), A + (cc.charCodeAt(1) - 65));
}

const COUNTRY_NAMES: Record<string, string> = {
  US: "United States",
  SG: "Singapore",
  CN: "China",
  GB: "United Kingdom",
  DE: "Germany",
  FR: "France",
  NL: "Netherlands",
  CA: "Canada",
  JP: "Japan",
  IN: "India",
  AU: "Australia",
  KR: "South Korea",
  TW: "Taiwan",
  HK: "Hong Kong",
  AE: "United Arab Emirates",
  CH: "Switzerland",
  SE: "Sweden",
  IE: "Ireland",
};

export function countryName(iso: string | null): string | null {
  if (!iso) return null;
  return COUNTRY_NAMES[iso.toUpperCase()] ?? iso.toUpperCase();
}

export function flagFor(iso: string | null): string | null {
  return flagEmoji(iso);
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return res.json();
}

// Fetch + filter the eligible provider list. Throws on network failure —
// callers (API route, LLM wiring) decide how to degrade.
export async function listEligibleProviders(): Promise<ProviderInfo[]> {
  if (_cache && Date.now() - _cache.at < CACHE_TTL_MS) return _cache.providers;

  const [endpointsBody, providersBody] = await Promise.all([
    fetchJson(ENDPOINTS_URL) as Promise<{
      data?: { endpoints?: Endpoint[] };
    }>,
    fetchJson(ALL_PROVIDERS_URL) as Promise<{
      data?: ProviderCatalogEntry[];
    }>,
  ]);

  const endpoints = endpointsBody.data?.endpoints ?? [];
  const catalog = new Map<string, ProviderCatalogEntry>();
  for (const p of providersBody.data ?? []) {
    catalog.set(p.name, p);
    catalog.set(p.displayName, p);
  }

  const providers: ProviderInfo[] = [];
  for (const ep of endpoints) {
    if (ep.quantization !== "fp8") continue;
    const outputPricePerM = Number(ep.pricing?.completion ?? 0) * 1_000_000;
    if (!Number.isFinite(outputPricePerM)) continue;
    if (outputPricePerM > MAX_OUTPUT_PRICE_PER_M) continue;
    // status 0 = healthy; negative = degraded/down — still list it but the
    // user can see uptime and decide.
    const cat = catalog.get(ep.provider_name);
    const policy = cat?.dataPolicy;
    const countryIso = cat?.headquarters ?? cat?.datacenters?.[0] ?? null;
    const snap = THROUGHPUT_SNAPSHOT[ep.tag];
    const liveThroughput = ep.throughput_last_30m ?? null;
    // Prefer live API throughput; fall back to the scraped snapshot so the
    // column + sort are useful until OpenRouter populates the field.
    const throughput = liveThroughput ?? snap?.throughput ?? null;
    providers.push({
      tag: ep.tag,
      name: ep.provider_name,
      quantization: ep.quantization,
      outputPricePerM,
      throughput,
      throughputSnapshot: liveThroughput == null && snap != null,
      latency: snap?.latency ?? null,
      uptime30d: ep.uptime_last_30m ?? null,
      zeroRetention: policy?.retainsPrompts === false,
      trainsOnPrompts: policy?.training === true,
      countryIso: countryIso ?? null,
      countryName: countryName(countryIso ?? null),
      termsUrl: policy?.termsOfServiceURL ?? null,
      privacyUrl: policy?.privacyPolicyURL ?? null,
    });
  }

  // Sort by throughput DESC (nulls last), then uptime DESC, then price ASC.
  // Throughput comes from the live API when available, else the scraped
  // snapshot — so the fastest providers rise to the top either way.
  providers.sort((a, b) => {
    const tpA = a.throughput ?? -1;
    const tpB = b.throughput ?? -1;
    if (tpA !== tpB) return tpB - tpA;
    const upA = a.uptime30d ?? -1;
    const upB = b.uptime30d ?? -1;
    if (upA !== upB) return upB - upA;
    return a.outputPricePerM - b.outputPricePerM;
  });

  _cache = { at: Date.now(), providers };
  log.debug("providers.list", { count: providers.length, model: MODEL });
  return providers;
}

// Non-throwing variant for the API route: returns an empty list on failure so
// the UI degrades gracefully (no provider table) instead of 500ing.
export async function listEligibleProvidersSafe(): Promise<ProviderInfo[]> {
  try {
    return await listEligibleProviders();
  } catch (e) {
    log.warn("providers.list_failed", { error: (e as Error).message });
    return [];
  }
}

// Validate a user's chosen provider tags against the live eligible set.
// Returns the tags that are actually eligible (drops stale/invalid ones), or
// null if the list is empty — null means "no pinning, let OpenRouter pick".
export async function resolveProviderTags(
  chosen: string[] | null,
): Promise<string[] | null> {
  if (!chosen || chosen.length === 0) return null;
  const eligible = await listEligibleProvidersSafe();
  if (eligible.length === 0) return null;
  const valid = new Set(eligible.map((p) => p.tag));
  const filtered = chosen.filter((t) => valid.has(t));
  return filtered.length > 0 ? filtered : null;
}
