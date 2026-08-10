// OpenRouter provider routing for the agent.
//
// DEFAULT (no user pin):
//   Route to the cheapest fp8-quantized ZDR provider that meets our
//   throughput (≥30 tps p90) and latency (≤3s p90) floors. OpenRouter
//   tracks these metrics over a 5-minute rolling window, so it's live
//   data — not a snapshot. `preferred_*` deprioritize (not exclude)
//   providers that miss the thresholds, so requests still complete.
//
// USER PIN:
//   The user can paste any OpenRouter model slug (e.g. "openai/gpt-5-mini")
//   from the OpenRouter model page. We validate it at save time and
//   re-validate at call time (once per agent loop / one-off call). If the
//   price has spiked above our ceilings or the model was removed, we
//   silently fall back to the default routing. The pin stays in the DB —
//   next loop re-checks, and if the price is back down, it picks up the
//   pinned model again automatically.
//
//   The user can also pin a specific provider endpoint (e.g. "crusoe/fp8")
//   within the model. If set, we use provider.order to pin to it. If not
//   set, we use sort:"price" so OpenRouter picks the cheapest at call time.

import { MODEL } from "@/lib/model";
import { log } from "@/lib/log";

export const MODEL_PAGE_URL = `https://openrouter.ai/${MODEL}`;

const ALL_PROVIDERS_URL = "https://openrouter.ai/api/frontend/v1/all-providers";

// Throughput floor (tokens/sec) and latency ceiling (seconds), measured at p90
// over OpenRouter's 5-minute rolling window. Used in default (no-pin) routing.
const MIN_THROUGHPUT_P90 = 30;
const MAX_LATENCY_P90 = 3;

// Hard price ceilings for user-pinned models. If a pinned model's
// per-million-token price exceeds these, the pin is bypassed (fallback).
export const MAX_INPUT_PRICE_PER_M = 1.5;
export const MAX_OUTPUT_PRICE_PER_M = 3.0;

// ---- Default routing prefs (no user pin) ----

export type ProviderPrefs = {
  quantizations: string[];
  zdr: boolean;
  data_collection: "deny";
  sort: "price";
  preferred_min_throughput: { p90: number };
  preferred_max_latency: { p90: number };
};

export function buildProviderPrefs(): ProviderPrefs {
  return {
    quantizations: ["fp8"],
    zdr: true,
    data_collection: "deny",
    sort: "price",
    preferred_min_throughput: { p90: MIN_THROUGHPUT_P90 },
    preferred_max_latency: { p90: MAX_LATENCY_P90 },
  };
}

// Pinned-model prefs: keep privacy prefs + cheapest sort, but drop
// fp8/throughput/latency (those are glm-5.2-specific optimization).
export type PinnedModelPrefs = {
  zdr: boolean;
  data_collection: "deny";
  sort: "price";
};

// Pinned-endpoint prefs: pin to a specific provider endpoint via order.
// Still keep privacy prefs. allow_fallbacks so if the endpoint is down,
// OpenRouter tries others rather than failing the request.
export type PinnedEndpointPrefs = {
  order: string[];
  allow_fallbacks: boolean;
  zdr: boolean;
  data_collection: "deny";
};

export function buildPinnedPrefs(): PinnedModelPrefs {
  return { zdr: true, data_collection: "deny", sort: "price" };
}

export function buildPinnedEndpointPrefs(tag: string): PinnedEndpointPrefs {
  return { order: [tag], allow_fallbacks: true, zdr: true, data_collection: "deny" };
}

// ---- Model / endpoint info (for display + validation) ----

export type EndpointInfo = {
  tag: string;
  providerName: string;
  quantization: string;
  promptPricePerM: number;
  completionPricePerM: number;
  zeroRetention: boolean;
  trainsOnPrompts: boolean;
  countryName: string | null;
  uptime30d: number | null;
};

export type PinnedModelInfo = {
  slug: string;
  name: string;
  endpoints: EndpointInfo[];
};

export type ValidationResult =
  | { ok: true; info: PinnedModelInfo }
  | { ok: false; error: string; info?: PinnedModelInfo };

type RawEndpoint = {
  tag: string;
  provider_name: string;
  quantization: string;
  pricing: { prompt: string; completion: string };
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

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return res.json();
}

function endpointsUrl(slug: string): string {
  return `https://openrouter.ai/api/v1/models/${slug}/endpoints`;
}

// Enrich a single raw endpoint with provider-catalog data (retention,
// training, country). Returns the display-shaped object.
function enrichEndpoint(
  ep: RawEndpoint,
  catalog: Map<string, ProviderCatalogEntry>,
): EndpointInfo {
  const cat = catalog.get(ep.provider_name);
  const policy = cat?.dataPolicy;
  const countryIso = cat?.headquarters ?? cat?.datacenters?.[0] ?? null;
  const promptPricePerM = Number(ep.pricing?.prompt ?? 0) * 1_000_000;
  const completionPricePerM = Number(ep.pricing?.completion ?? 0) * 1_000_000;
  return {
    tag: ep.tag,
    providerName: ep.provider_name,
    quantization: ep.quantization,
    promptPricePerM: Number.isFinite(promptPricePerM) ? promptPricePerM : 0,
    completionPricePerM: Number.isFinite(completionPricePerM) ? completionPricePerM : 0,
    zeroRetention: policy?.retainsPrompts === false,
    trainsOnPrompts: policy?.training === true,
    countryName: countryIso ? (COUNTRY_NAMES[countryIso.toUpperCase()] ?? countryIso.toUpperCase()) : null,
    uptime30d: ep.uptime_last_30m ?? null,
  };
}

// Fetch the model's endpoints + provider catalog, return enriched info for
// all endpoints. Returns null if the slug doesn't exist or has no endpoints.
export async function fetchModelInfo(slug: string): Promise<PinnedModelInfo | null> {
  const [endpointsBody, providersBody] = await Promise.all([
    fetchJson(endpointsUrl(slug)) as Promise<{
      data?: { id?: string; name?: string; endpoints?: RawEndpoint[] };
    }>,
    fetchJson(ALL_PROVIDERS_URL) as Promise<{ data?: ProviderCatalogEntry[] }>,
  ]);

  const rawEndpoints = endpointsBody.data?.endpoints ?? [];
  if (rawEndpoints.length === 0) return null;

  const catalog = new Map<string, ProviderCatalogEntry>();
  for (const p of providersBody.data ?? []) {
    catalog.set(p.name, p);
    catalog.set(p.displayName, p);
  }

  // Sort by output price ascending — cheapest first. This is the order the
  // UI shows the endpoints, and the order we use for price-ceiling checks.
  const sorted = [...rawEndpoints].sort((a, b) => {
    const pa = Number(a.pricing?.completion ?? Infinity);
    const pb = Number(b.pricing?.completion ?? Infinity);
    return pa - pb;
  });

  return {
    slug,
    name: endpointsBody.data?.name ?? slug,
    endpoints: sorted.map((ep) => enrichEndpoint(ep, catalog)),
  };
}

// Find the cheapest endpoint from a PinnedModelInfo. Used for price-ceiling
// checks when the user hasn't pinned a specific endpoint.
function cheapestEndpoint(info: PinnedModelInfo): EndpointInfo {
  return info.endpoints.reduce((best, ep) =>
    ep.completionPricePerM < best.completionPricePerM ? ep : best,
  );
}

// Validate that a model slug exists and its cheapest endpoint meets our price
// ceilings. If an endpointTag is provided, validate that specific endpoint
// instead. Used at save time (API route) and call time (agent loop / llm.ts).
export async function validateModelSlug(
  slug: string,
  endpointTag?: string | null,
): Promise<ValidationResult> {
  const trimmed = slug.trim();
  if (!trimmed) return { ok: false, error: "Model slug is empty." };

  let info: PinnedModelInfo | null;
  try {
    info = await fetchModelInfo(trimmed);
  } catch (e) {
    log.warn("providers.validate_fetch_failed", { slug: trimmed, error: (e as Error).message });
    return { ok: false, error: `Could not reach OpenRouter to validate "${trimmed}".` };
  }

  if (!info) {
    return { ok: false, error: `"${trimmed}" is not a known OpenRouter model. Copy the slug from openrouter.ai/models.` };
  }

  const target = endpointTag
    ? info.endpoints.find((e) => e.tag === endpointTag)
    : cheapestEndpoint(info);

  if (!target) {
    return { ok: false, error: `Endpoint "${endpointTag}" not found for "${trimmed}".`, info };
  }

  if (target.promptPricePerM > MAX_INPUT_PRICE_PER_M || target.completionPricePerM > MAX_OUTPUT_PRICE_PER_M) {
    return {
      ok: false,
      error: `Price too high. Input: $${target.promptPricePerM.toFixed(2)}/M (max $${MAX_INPUT_PRICE_PER_M}), Output: $${target.completionPricePerM.toFixed(2)}/M (max $${MAX_OUTPUT_PRICE_PER_M}).`,
      info,
    };
  }

  return { ok: true, info };
}

// Resolve the effective model + provider prefs for a call. If the user has a
// pinned model, re-validate it (one fetch to OpenRouter). If valid, use the
// pinned model. If stale (price spiked / model removed), fall back to the
// default (MODEL + buildProviderPrefs) and log. The pin stays in the DB —
// next call re-checks.
export type EffectiveRouting = {
  model: string;
  provider: ProviderPrefs | PinnedModelPrefs | PinnedEndpointPrefs;
  pinned: boolean;
};

export async function resolveRouting(
  pinnedSlug: string | null,
  pinnedEndpoint: string | null = null,
): Promise<EffectiveRouting> {
  if (!pinnedSlug) {
    return { model: MODEL, provider: buildProviderPrefs(), pinned: false };
  }

  const result = await validateModelSlug(pinnedSlug, pinnedEndpoint);
  if (result.ok) {
    if (pinnedEndpoint) {
      return { model: pinnedSlug, provider: buildPinnedEndpointPrefs(pinnedEndpoint), pinned: true };
    }
    return { model: pinnedSlug, provider: buildPinnedPrefs(), pinned: true };
  }

  log.warn("providers.pin_fallback", {
    pinned: pinnedSlug,
    endpoint: pinnedEndpoint,
    reason: result.error,
    fallback: MODEL,
  });
  return { model: MODEL, provider: buildProviderPrefs(), pinned: false };
}
