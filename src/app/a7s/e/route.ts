import { isIP } from "node:net";

export const runtime = "nodejs";

const COLLECTOR = "https://a7s-collector.fly.dev/e";
const MAX_BODY_BYTES = 8 * 1024;

function emptyResponse(status: number): Response {
  return new Response(null, { status, headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request): Promise<Response> {
  // Public ingress is Fly Proxy. Never fall back to X-Forwarded-For.
  const ip = request.headers.get("fly-client-ip")?.trim();
  const token = process.env.A7S_PROXY_TOKEN;
  if (!ip || !isIP(ip) || !token || !/^[0-9a-f]{64}$/.test(token)) {
    return emptyResponse(503);
  }

  const length = request.headers.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) > MAX_BODY_BYTES)) {
    return emptyResponse(204);
  }
  const reader = request.body?.getReader();
  if (!reader) return emptyResponse(204);

  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        return emptyResponse(204);
      }
      chunks.push(value);
    }

    const headers = new Headers({
      "x-a7s-client-ip": ip,
      "x-a7s-proxy-token": token,
    });
    for (const name of ["content-type", "origin", "user-agent"]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }

    const response = await fetch(COLLECTOR, {
      method: "POST",
      headers,
      body: Buffer.concat(chunks),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    return emptyResponse(response.ok ? 204 : 503);
  } catch {
    return emptyResponse(503);
  }
}
