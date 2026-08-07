declare module "open-websearch/build/engines/duckduckgo/index.js" {
  export function searchDuckDuckGo(
    query: string,
    limit: number,
  ): Promise<{
    title: string;
    url: string;
    description: string;
    source: string;
    engine: string;
  }[]>;
}

declare module "open-websearch/build/engines/brave/index.js" {
  export function searchBrave(
    query: string,
    limit: number,
  ): Promise<{
    title: string;
    url: string;
    description: string;
    source: string;
    engine: string;
  }[]>;
}

declare module "open-websearch/build/engines/web/index.js" {
  export function fetchWebContent(
    url: string,
    maxChars?: number,
    options?: { readability?: boolean; includeLinks?: boolean },
  ): Promise<{
    url: string;
    finalUrl?: string;
    contentType?: string;
    title?: string;
    retrievalMethod?: string;
    truncated?: boolean;
    content?: string;
    readabilityApplied?: boolean;
  }>;
}
