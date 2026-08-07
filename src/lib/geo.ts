import { log } from "@/lib/log";

// Free IP geolocation via ip-api.com (no key, 45 req/min, JSON over HTTP).
// We cache results per-IP in memory (a home user's IP rarely changes mid-day).
// On any failure we return null — the agent falls back to asking the user.

type Geo = { country?: string; region?: string; city?: string };

const cache = new Map<string, Geo>();
const NEGATIVE_TTL_MS = 10 * 60 * 1000; // retry failed lookups after 10 min
const negative = new Map<string, number>();

export function clientIpFromHeaders(headers: Headers): string | null {
  // fly.io puts the client IP in Fly-Client-IP; standard proxies use
  // X-Forwarded-For (first entry). localhost has neither.
  const fly = headers.get("fly-client-ip");
  if (fly) return fly.trim();
  const xff = headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0]!.trim();
  return null;
}

export async function locateIp(ip: string | null): Promise<Geo | null> {
  if (!ip) return null;
  // Don't geolocate loopback / private ranges.
  if (/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd)/.test(ip)) {
    return null;
  }
  const cached = cache.get(ip);
  if (cached) return cached;
  const negAt = negative.get(ip);
  if (negAt && Date.now() - negAt < NEGATIVE_TTL_MS) return null;

  try {
    const url = `http://ip-api.com/json/${ip}?fields=status,country,regionName,city`;
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw new Error(`ip-api ${res.status}`);
    const body = (await res.json()) as
      | { status: string; country?: string; regionName?: string; city?: string }
      | null;
    if (!body || body.status !== "success" || !body.country) {
      negative.set(ip, Date.now());
      log.debug("geo.no_result", { ip, status: body?.status });
      return null;
    }
    const geo: Geo = {
      country: body.country,
      region: body.regionName,
      city: body.city,
    };
    cache.set(ip, geo);
    log.info("geo.located", { ip, ...geo });
    return geo;
  } catch (e) {
    negative.set(ip, Date.now());
    log.warn("geo.error", { ip, error: (e as Error).message });
    return null;
  }
}
