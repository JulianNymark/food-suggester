export const runtime = "nodejs";

const TRACKER_URL = "https://a7s-collector.fly.dev/script.js";
const RESPONSE_HEADERS = { "cache-control": "no-store" };

export async function GET(): Promise<Response> {
  try {
    // Cache the upstream asset on the server, not in the browser.
    const upstream = await fetch(TRACKER_URL, {
      next: { revalidate: 300 },
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    const mediaType = upstream.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (upstream.status === 200 && mediaType === "application/javascript") {
      return new Response(await upstream.arrayBuffer(), {
        headers: {
          ...RESPONSE_HEADERS,
          "content-type": "application/javascript; charset=utf-8",
          "x-content-type-options": "nosniff",
        },
      });
    }
  } catch {
    // A collector failure shouldn't affect the app.
  }
  return new Response(null, { status: 503, headers: RESPONSE_HEADERS });
}
