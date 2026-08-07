import { recordApiQuota } from "@/lib/usage";

const BASE = "https://api.nal.usda.gov/fdc/v1";

export function getApiKey(): string {
  const key = process.env.USDA_TOKEN;
  if (!key) throw new Error("USDA_TOKEN not set");
  return key;
}

// USDA API is intermittently flaky (nginx 400s, transient rate limits).
// Retry with backoff — the API itself doesn't send Retry-After, so we
// use a short exponential backoff.
async function fetchWithRetry(
  url: string,
  { attempts = 3, baseMs = 500, maxMs = 3000 } = {},
): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      const rlLimit = res.headers.get("x-ratelimit-limit");
      const rlRemaining = res.headers.get("x-ratelimit-remaining");
      if (rlLimit != null || rlRemaining != null) {
        recordApiQuota(
          "usda",
          rlLimit != null ? Number(rlLimit) : null,
          rlRemaining != null ? Number(rlRemaining) : null,
        );
      }
      // Retry on 429 (rate limit) and 5xx, but NOT on 400 (bad request)
      if (res.status === 429 || (res.status >= 500 && res.status < 600)) {
        if (attempt < attempts) {
          const delay = Math.min(baseMs * 2 ** (attempt - 1), maxMs);
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }
      }
      // Also retry on 400 from nginx (transient gateway error — the USDA
      // app returns JSON errors, not HTML 400s from nginx)
      if (res.status === 400 && attempt < attempts) {
        const body = await res.text().catch(() => "");
        if (body.includes("nginx")) {
          const delay = Math.min(baseMs * 2 ** (attempt - 1), maxMs);
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }
        // Real 400 (bad params) — return it so caller can surface the error
        return new Response(body, { status: 400, headers: res.headers });
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt >= attempts) throw err;
      const delay = Math.min(baseMs * 2 ** (attempt - 1), maxMs);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastErr;
}

export type UsdaSearchNutrient = {
  nutrientId: number;
  nutrientName: string;
  nutrientNumber: string;
  unitName: string;
  value: number;
};

export type UsdaSearchFood = {
  fdcId: number;
  description: string;
  dataType: string;
  foodNutrients: UsdaSearchNutrient[];
};

export type UsdaSearchResult = {
  foods: UsdaSearchFood[];
  totalHits: number;
};

export async function searchFoods(
  query: string,
  opts: { pageSize?: number; dataType?: string[] } = {},
): Promise<UsdaSearchResult> {
  const params = new URLSearchParams({
    api_key: getApiKey(),
    query,
    pageSize: String(opts.pageSize ?? 5),
  });
  if (opts.dataType?.length) params.set("dataType", opts.dataType.join(","));
  const res = await fetchWithRetry(`${BASE}/foods/search?${params}`);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`USDA search ${res.status}: ${body.slice(0, 200)}`);
  }
  return (await res.json()) as UsdaSearchResult;
}

export type UsdaFoodDetail = {
  fdcId: number;
  description: string;
  dataType: string;
  foodNutrients: {
    id: number;
    amount: number;
    nutrient: {
      id: number;
      number: string;
      name: string;
      rank: number;
      unitName: string;
    };
  }[];
};

export async function getFood(fdcId: number): Promise<UsdaFoodDetail> {
  const params = new URLSearchParams({ api_key: getApiKey() });
  const res = await fetchWithRetry(`${BASE}/food/${fdcId}?${params}`);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`USDA food ${res.status}: ${body.slice(0, 200)}`);
  }
  return (await res.json()) as UsdaFoodDetail;
}

export async function searchBestMatch(query: string): Promise<UsdaSearchFood | null> {
  const result = await searchFoods(query, {
    pageSize: 1,
    dataType: ["Foundation", "SR Legacy", "Survey (FNDDS)"],
  });
  return result.foods[0] ?? null;
}
