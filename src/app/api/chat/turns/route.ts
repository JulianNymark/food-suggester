import { requireUser } from "@/lib/auth";
import { handleApiError, json, apiError } from "@/lib/api";
import { getDb } from "@/lib/db";
import { log } from "@/lib/log";

type RawTurn = {
  id: number;
  role: "user" | "assistant";
  content: string;
  transcript: string | null;
  status: "pending" | "done" | "error";
  error: string | null;
  created_at: string;
};

export async function GET(req: Request) {
  try {
    const me = await requireUser();
    const url = new URL(req.url);
    const sinceRaw = url.searchParams.get("since");
    const since = sinceRaw ? Number(sinceRaw) : NaN;
    if (sinceRaw && (!Number.isInteger(since) || since < 0)) {
      return apiError(400, "bad_request", "since must be a non-negative integer");
    }
    const limitRaw = url.searchParams.get("limit");
    const limit = Math.min(
      Math.max(Math.trunc(Number(limitRaw) || 6), 1),
      20,
    );

    const db = getDb();
    let rows: RawTurn[];
    if (sinceRaw) {
      // Polling for new turns after the last one the client saw.
      rows = db
        .prepare(
          `SELECT id, role, content, transcript, status, error, created_at
             FROM chat_turns
            WHERE user_id = ? AND id > ?
              AND created_at > strftime('%Y-%m-%dT%H:%M:%SZ','now','-24 hours')
            ORDER BY id ASC LIMIT ?`,
        )
        .all(me.id, since, limit) as RawTurn[];
    } else {
      // Initial hydration: newest N turns in chronological (id ASC) order.
      rows = db
        .prepare(
          `SELECT * FROM (
             SELECT id, role, content, transcript, status, error, created_at
               FROM chat_turns
              WHERE user_id = ?
                AND created_at > strftime('%Y-%m-%dT%H:%M:%SZ','now','-24 hours')
              ORDER BY id DESC LIMIT ?
           ) ORDER BY id ASC`,
        )
        .all(me.id, limit) as RawTurn[];
    }

    const turns = rows.map((r) => {
      let transcript: unknown = null;
      if (r.transcript) {
        try {
          transcript = JSON.parse(r.transcript);
        } catch {
          transcript = null;
        }
      }
      return {
        id: r.id,
        role: r.role,
        content: r.content,
        transcript,
        status: r.status,
        error: r.error,
        createdAt: r.created_at,
      };
    });

    if (turns.length > 0) {
      log.debug("chat.turns.poll", {
        user: me.username,
        since: sinceRaw ?? null,
        returned: turns.length,
        last_id: turns[turns.length - 1].id,
      });
    }

    return json({ turns });
  } catch (e) {
    return handleApiError(e);
  }
}

// Lets the user wipe their chat history immediately instead of waiting for
// the 24h expiry sweep — a transparency/control affordance to pair with the
// "history is ephemeral" note in the UI. Deleting while a reply is pending
// is harmless: the agent loop's incremental transcript UPDATEs just become
// no-ops (WHERE id = ? matches nothing) and it keeps running to completion
// server-side (any meal/ingredient changes it makes still apply — chat
// history and DB state are independent).
export async function DELETE() {
  try {
    const me = await requireUser();
    const db = getDb();
    const { changes } = db
      .prepare(`DELETE FROM chat_turns WHERE user_id = ?`)
      .run(me.id);
    log.info("chat.turns.cleared", { user: me.username, deleted: changes });
    return json({ ok: true, deleted: changes });
  } catch (e) {
    return handleApiError(e);
  }
}
