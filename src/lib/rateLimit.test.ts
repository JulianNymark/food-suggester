import { test } from "node:test";
import assert from "node:assert/strict";
import {
  loginBlocked,
  recordLoginFailure,
  resetLoginLimit,
  checkRegisterLimit,
} from "./rateLimit.ts";

test("login: 10 failed attempts allowed, 11th blocked (429)", () => {
  const key = "ip1:user-a";
  for (let i = 0; i < 10; i++) {
    assert.equal(loginBlocked(key).blocked, false, `attempt ${i + 1} should be allowed`);
    recordLoginFailure(key);
  }
  const blocked = loginBlocked(key);
  assert.equal(blocked.blocked, true, "11th attempt should be blocked");
  assert.ok((blocked as { retryAfter: number }).retryAfter > 0);
  resetLoginLimit(key);
});

test("login: success resets the counter so a re-run isn't near-limit", () => {
  const key = "ip2:user-b";
  for (let i = 0; i < 9; i++) {
    recordLoginFailure(key);
  }
  assert.equal(loginBlocked(key).blocked, false, "10th attempt still allowed");
  resetLoginLimit(key); // simulate success
  // After reset, 10 more failures should be allowed again.
  for (let i = 0; i < 10; i++) {
    assert.equal(loginBlocked(key).blocked, false);
    recordLoginFailure(key);
  }
  assert.equal(loginBlocked(key).blocked, true, "11th after reset blocked");
  resetLoginLimit(key);
});

test("login: distinct keys (different IP or username) don't interfere", () => {
  const k1 = "ip3:user-c";
  for (let i = 0; i < 10; i++) recordLoginFailure(k1);
  assert.equal(loginBlocked(k1).blocked, true);
  assert.equal(loginBlocked("ip3:user-d").blocked, false, "different username = different bucket");
  assert.equal(loginBlocked("ip4:user-c").blocked, false, "different IP = different bucket");
  resetLoginLimit(k1);
});

test("register: 5 registrations per hour per IP, 6th rejected", () => {
  const ip = "ip5";
  for (let i = 0; i < 5; i++) {
    const r = checkRegisterLimit(ip);
    assert.equal(r.ok, true, `registration ${i + 1} should be allowed`);
  }
  const sixth = checkRegisterLimit(ip);
  assert.equal(sixth.ok, false, "6th registration should be rejected");
  assert.ok((sixth as { retryAfter: number }).retryAfter > 0);
});

test("register: different IPs have independent buckets", () => {
  const ipA = "ip6";
  for (let i = 0; i < 5; i++) checkRegisterLimit(ipA);
  assert.equal(checkRegisterLimit(ipA).ok, false);
  assert.equal(checkRegisterLimit("ip7").ok, true, "different IP = independent bucket");
});
