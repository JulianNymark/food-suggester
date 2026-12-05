// In-memory fixed-window rate limiters for auth endpoints. Reset on
// restart is acceptable (matches the agent limiter in window.ts) — the
// worst case is one extra burst right after a deploy.

type Bucket = { count: number; resetAt: number };

// ---- login: 10 failed attempts per 10 min per `${ip}:${username}` ----
// Only FAILED attempts (wrong password / unknown user) count; a success
// resets the counter so a user who fatigues their fingers then gets in
// doesn't carry a near-limit bucket around.
const LOGIN_MAX = 10;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const loginBuckets = new Map<string, Bucket>();

export function loginBlocked(
  key: string,
): { blocked: false } | { blocked: true; retryAfter: number } {
  const now = Date.now();
  const b = loginBuckets.get(key);
  if (!b || b.resetAt <= now) return { blocked: false };
  if (b.count >= LOGIN_MAX) {
    return { blocked: true, retryAfter: Math.ceil((b.resetAt - now) / 1000) };
  }
  return { blocked: false };
}

export function recordLoginFailure(key: string): void {
  const now = Date.now();
  const b = loginBuckets.get(key);
  if (!b || b.resetAt <= now) {
    loginBuckets.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return;
  }
  b.count += 1;
}

export function resetLoginLimit(key: string): void {
  loginBuckets.delete(key);
}

// ---- login: coarse per-IP cap across usernames ----
// The per-username bucket can be sidestepped by trying a fresh username for
// every guess. This second bucket is keyed by IP only so enumeration attempts
// share one budget instead of getting a new one per candidate username.
const LOGIN_IP_MAX = 10;
const LOGIN_IP_WINDOW_MS = 10 * 60 * 1000;
const loginIpBuckets = new Map<string, Bucket>();

export function loginBlockedByIp(
  ip: string,
): { blocked: false } | { blocked: true; retryAfter: number } {
  const now = Date.now();
  const b = loginIpBuckets.get(ip);
  if (!b || b.resetAt <= now) return { blocked: false };
  if (b.count >= LOGIN_IP_MAX) {
    return { blocked: true, retryAfter: Math.ceil((b.resetAt - now) / 1000) };
  }
  return { blocked: false };
}

export function recordLoginFailureByIp(ip: string): void {
  const now = Date.now();
  const b = loginIpBuckets.get(ip);
  if (!b || b.resetAt <= now) {
    loginIpBuckets.set(ip, { count: 1, resetAt: now + LOGIN_IP_WINDOW_MS });
    return;
  }
  b.count += 1;
}

// ---- register: 5 registrations per hour per IP ----
const REGISTER_MAX = 5;
const REGISTER_WINDOW_MS = 60 * 60 * 1000;
const registerBuckets = new Map<string, Bucket>();

export function checkRegisterLimit(
  key: string,
): { ok: true } | { ok: false; retryAfter: number } {
  const now = Date.now();
  const b = registerBuckets.get(key);
  if (!b || b.resetAt <= now) {
    registerBuckets.set(key, { count: 1, resetAt: now + REGISTER_WINDOW_MS });
    return { ok: true };
  }
  if (b.count >= REGISTER_MAX) {
    return { ok: false, retryAfter: Math.ceil((b.resetAt - now) / 1000) };
  }
  b.count += 1;
  return { ok: true };
}
