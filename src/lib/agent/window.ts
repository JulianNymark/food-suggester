import type { ChatMessage } from "@/lib/agent/loop";

// In-memory stores. We run a single fly.io machine, so process memory is fine.
// A restart wipes both — acceptable: chat history is deliberately ephemeral
// (rolling 1–2 msg window only), and rate limits reset (a user could get one
// extra burst right after a restart; not worth persisting).

const WINDOW_SIZE = 2; // last 2 messages: 1 user + 1 assistant

const windows = new Map<number, ChatMessage[]>();

export function getWindow(userId: number): ChatMessage[] {
  return windows.get(userId) ?? [];
}

export function pushWindow(userId: number, user: string, assistant: string): void {
  const next = [...getWindow(userId), { role: "user" as const, content: user }, { role: "assistant" as const, content: assistant }];
  // Keep only the most recent WINDOW_SIZE messages.
  windows.set(userId, next.slice(-WINDOW_SIZE));
}

export function clearWindow(userId: number): void {
  windows.delete(userId);
}

// ---- rate limit: N messages per hour per user ----

const RATE_LIMIT_PER_HOUR = Number(process.env.AGENT_RATE_LIMIT_PER_HOUR) || 30;
const HOUR_MS = 60 * 60 * 1000;

type Bucket = { count: number; resetAt: number };

const buckets = new Map<number, Bucket>();

export function checkRateLimit(userId: number): { ok: true } | { ok: false; retryAfter: number } {
  const now = Date.now();
  const b = buckets.get(userId);
  if (!b || b.resetAt <= now) {
    buckets.set(userId, { count: 1, resetAt: now + HOUR_MS });
    return { ok: true };
  }
  if (b.count >= RATE_LIMIT_PER_HOUR) {
    return { ok: false, retryAfter: Math.ceil((b.resetAt - now) / 1000) };
  }
  b.count += 1;
  return { ok: true };
}
