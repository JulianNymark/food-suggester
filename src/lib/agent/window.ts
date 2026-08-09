import { getDb } from "@/lib/db";
import type { ChatMessage } from "@/lib/agent/loop";

// Chat-turn persistence lives in SQLite (chat_turns table), not in process
// memory — survives refresh, navigation, phone lock, and fly.io machine
// auto-stop/restart. The agent context window is the last 1 user + 1
// assistant turn (≤24h old, status='done'); 24h-expiry + stale-pending
// sweeps run at boot (see sweepStaleChatTurns in db.ts).

const WINDOW_ROWS = 2; // 1 user + 1 assistant, most recent

export function getWindow(userId: number): ChatMessage[] {
  const rows = getDb()
    .prepare(
      `SELECT role, content FROM chat_turns
        WHERE user_id = ? AND status = 'done'
          AND created_at > strftime('%Y-%m-%dT%H:%M:%SZ','now','-24 hours')
        ORDER BY id DESC
        LIMIT ?`,
    )
    .all(userId, WINDOW_ROWS) as { role: "user" | "assistant"; content: string }[];
  // Rows come back newest-first; the loop wants chronological order.
  return rows.reverse();
}

// ---- rate limit: N messages per hour per user ----
// In-memory is fine — rate limits resetting on restart just means a user
// could get one extra burst right after a restart; not worth persisting.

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
