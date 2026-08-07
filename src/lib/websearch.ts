import { searchDuckDuckGo } from "open-websearch/build/engines/duckduckgo/index.js";
import { searchBrave } from "open-websearch/build/engines/brave/index.js";
import { fetchWebContent } from "open-websearch/build/engines/web/index.js";
import { log } from "@/lib/log";

// Thin wrappers over the open-websearch engine functions. We import the
// engines directly (no daemon / CLI) so there's no extra process to manage —
// the search runs in-process under the Next.js Node runtime.

export type SearchResult = {
  title: string;
  url: string;
  snippet: string;
  source: string;
  engine: string;
};

export type WebPage = {
  url: string;
  finalUrl?: string;
  title: string;
  contentType: string;
  content: string;
  truncated: boolean;
};

function stripHtml(s: string): string {
  return s
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

export async function webSearch(
  query: string,
  opts: { limit?: number; engines?: ("duckduckgo" | "brave")[] } = {},
): Promise<SearchResult[]> {
  const limit = Math.min(opts.limit ?? 6, 20);
  const requested = opts.engines ?? ["duckduckgo"];
  // DuckDuckGo is free + unrate-limited; Brave 429s under load. Use DDG as
  // the primary and only fall back to Brave when DDG returns too few.
  const useBrave = requested.includes("brave");
  log.debug("websearch.start", { query, engines: requested, limit });

  async function run(eng: "duckduckgo" | "brave", n: number) {
    try {
      if (eng === "duckduckgo") return await searchDuckDuckGo(query, n);
      if (eng === "brave") return await searchBrave(query, n);
      return [];
    } catch (e) {
      log.warn("websearch.engine_error", { engine: eng, error: (e as Error).message });
      return [];
    }
  }

  // Primary: DuckDuckGo (unless the caller explicitly excluded it).
  let raw = requested.includes("duckduckgo") ? await run("duckduckgo", limit) : [];
  // Fall back to Brave only if DDG underdelivered (or was excluded).
  if (raw.length < Math.ceil(limit / 2) && useBrave) {
    const brave = await run("brave", limit);
    raw = [...raw, ...brave];
  }

  // Dedupe by URL, trim, cap.
  const seen = new Set<string>();
  const out: SearchResult[] = [];
  for (const r of raw) {
    if (!r.url || seen.has(r.url)) continue;
    seen.add(r.url);
    out.push({
      title: stripHtml(r.title),
      url: r.url,
      snippet: stripHtml(r.description).slice(0, 300),
      source: r.source,
      engine: r.engine,
    });
    if (out.length >= limit) break;
  }
  log.info("websearch.done", { query, results: out.length });
  return out;
}

export async function webFetch(
  url: string,
  opts: { maxChars?: number; readability?: boolean } = {},
): Promise<WebPage> {
  const maxChars = Math.min(opts.maxChars ?? 8000, 20000);
  log.debug("webfetch.start", { url, maxChars });
  const res = await fetchWebContent(url, maxChars, {
    readability: opts.readability ?? true,
  });
  log.info("webfetch.done", {
    url,
    title: res.title,
    content_len: res.content?.length ?? 0,
    truncated: res.truncated,
  });
  return {
    url,
    finalUrl: res.finalUrl,
    title: res.title ?? "",
    contentType: res.contentType ?? "unknown",
    content: res.content ?? "",
    truncated: !!res.truncated,
  };
}
