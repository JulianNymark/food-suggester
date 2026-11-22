import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { POST } from "@/app/a7s/e/route";
import { GET } from "@/app/a7s/script.js/route";

const ingest = "https://food-suggester.fly.dev/a7s/e";
const token = "a".repeat(64);

function enableProxy(t: TestContext) {
  const previous = process.env.A7S_PROXY_TOKEN;
  process.env.A7S_PROXY_TOKEN = token;
  t.after(() => {
    if (previous === undefined) delete process.env.A7S_PROXY_TOKEN;
    else process.env.A7S_PROXY_TOKEN = previous;
  });
}

test("tracker serves upstream bytes with no request-dependent cache variation", async (t) => {
  const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x3b]);
  const fetch = t.mock.method(globalThis, "fetch", async (_url: string, _init: RequestInit) => {
    return new Response(bytes, { headers: { "content-type": "application/javascript" } });
  });
  const response = await GET();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("vary"), null);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
  const [url, init] = fetch.mock.calls[0].arguments;
  assert.equal(url, "https://a7s-collector.fly.dev/script.js");
  assert.equal(init.redirect, "error");
  assert.equal(init.headers, undefined);
});

test("ingest forwards only approved headers and unchanged event bytes", async (t) => {
  enableProxy(t);
  const fetch = t.mock.method(globalThis, "fetch", async (_url: string, _init: RequestInit) => {
    return new Response(null, { status: 204 });
  });
  const body = '{"site":"s_e3ebwmkd8s","title":"Frühstück"}';
  const response = await POST(new Request(ingest, {
    method: "POST",
    body,
    headers: {
      "content-type": "text/plain",
      origin: "https://food-suggester.fly.dev",
      "user-agent": "test browser",
      "sec-gpc": "1",
      dnt: "1",
      "fly-client-ip": "2001:db8::1",
      "x-forwarded-for": "192.0.2.1",
      "x-a7s-client-ip": "192.0.2.2",
      "x-a7s-proxy-token": "untrusted",
      cookie: "session=test",
      authorization: "Bearer test",
    },
  }));
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const [url, init] = fetch.mock.calls[0].arguments;
  assert.equal(url, "https://a7s-collector.fly.dev/e");
  assert.equal(init.method, "POST");
  assert.equal(init.redirect, "error");
  assert.equal(init.cache, "no-store");
  assert.deepEqual(init.body, Buffer.from(body));
  assert.deepEqual(Object.fromEntries(new Headers(init.headers)), {
    "content-type": "text/plain",
    origin: "https://food-suggester.fly.dev",
    "user-agent": "test browser",
    "x-a7s-client-ip": "2001:db8::1",
    "x-a7s-proxy-token": token,
  });
});

test("ingest rejects missing trusted IP and oversized bodies without forwarding", async (t) => {
  enableProxy(t);
  const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("unexpected fetch"); });
  const missingIp = await POST(new Request(ingest, {
    method: "POST", body: "{}", headers: { "x-forwarded-for": "192.0.2.1" },
  }));
  const oversized = await POST(new Request(ingest, {
    method: "POST", body: "x".repeat(8193), headers: { "fly-client-ip": "192.0.2.1" },
  }));
  assert.equal(missingIp.status, 503);
  assert.equal(oversized.status, 204);
  assert.equal(fetch.mock.callCount(), 0);
});
