import { requireUser } from "@/lib/auth";
import { handleApiError, json, apiError } from "@/lib/api";
import { runAgentLoop } from "@/lib/agent/loop";
import { getWindow, checkRateLimit } from "@/lib/agent/window";
import { registerAbort, unregisterAbort } from "@/lib/agent/cancel";
import { clientIpFromHeaders, locateIp } from "@/lib/geo";
import { getDb } from "@/lib/db";
import { log } from "@/lib/log";

export async function POST(req: Request) {
  try {
    const me = await requireUser();
    const body = (await req.json().catch(() => null)) as
      | { message?: unknown }
      | null;
    const message =
      typeof body?.message === "string" ? body.message.trim() : "";
    if (!message) return apiError(400, "bad_request", "message required");
    if (message.length > 8000)
      return apiError(413, "too_long", "message must be ≤ 8000 chars");

    const rl = checkRateLimit(me.id);
    if (!rl.ok)
      return apiError(
        429,
        "rate_limited",
        `Rate limit reached. Try again in ${rl.retryAfter}s.`,
      );

    const db = getDb();

    // Server-side pending guard: one in-flight agent loop per user at a
    // time. The client also guards (busy flag), but this catches cross-tab
    // and refresh races. A 'pending' row here means a genuinely in-flight
    // loop — stale-pending rows from a crashed/redeployed process are
    // flipped to 'error' by the boot sweep (sweepStaleChatTurns in db.ts),
    // so they don't block new sends.
    const pending = db
      .prepare(
        `SELECT 1 FROM chat_turns
          WHERE user_id = ? AND role = 'assistant' AND status = 'pending'
          LIMIT 1`,
      )
      .get(me.id);
    if (pending)
      return apiError(
        409,
        "pending",
        "The agent is still working on your last message. Wait for it to finish, then send again.",
      );

    const ip = clientIpFromHeaders(req.headers);
    const locale = await locateIp(ip);
    log.info("chat.request", {
      user: me.username,
      msg_len: message.length,
      ip: ip ?? "local",
      locale: locale ?? null,
    });

    // Read the prior context window BEFORE inserting the new user row, so
    // the window is the previous exchange (the last 1 user + 1 assistant,
    // ≤24h old, status='done') — not the message we're about to process,
    // which is passed separately as userMessage to the loop.
    const window = getWindow(me.id);

    // Insert the user's turn (status defaults to 'done') and a pending
    // assistant placeholder. The client polls the assistant row's status
    // via GET /api/chat/turns?since=<id>.
    const insertTurn = db.prepare(
      `INSERT INTO chat_turns (user_id, role, content) VALUES (?, ?, ?)`,
    );
    const userRow = insertTurn.run(me.id, "user", message);
    const assistantRow = insertTurn.run(me.id, "assistant", "");
    const userTurnId = Number(userRow.lastInsertRowid);
    const assistantTurnId = Number(assistantRow.lastInsertRowid);
    db.prepare(
      `UPDATE chat_turns SET status = 'pending', transcript = '[]' WHERE id = ?`,
    ).run(assistantTurnId);

    // Abort controller for cancel support: the client can POST
    // /api/chat/cancel { turnId } to abort the in-flight loop. Registered
    // here, unregistered when the loop settles.
    const controller = new AbortController();
    registerAbort(assistantTurnId, controller);

    // Derive the app's own public base URL from the request, for the
    // keepalive self-ping (see loop.ts). fly.io's proxy sets x-forwarded-proto.
    const proto = req.headers.get("x-forwarded-proto") ?? "https";
    const host = req.headers.get("host");
    const appBaseUrl = host ? `${proto}://${host}` : null;

    // Fire-and-forget: the loop runs in the background; the response returns
    // immediately with the turn IDs. The promise handler updates the
    // assistant row in place on resolve/reject. The loop also streams the
    // transcript incrementally (per tool call) so polling clients see it
    // grow live.
    runAgentLoop({
      userId: me.id,
      isAdmin: me.is_admin,
      userMessage: message,
      window,
      locale,
      turnId: assistantTurnId,
      signal: controller.signal,
      appBaseUrl,
    })
      .then(({ reply, transcript, iterations }) => {
        db.prepare(
          `UPDATE chat_turns
             SET status = 'done', content = ?, transcript = ?
           WHERE id = ?`,
        ).run(reply, JSON.stringify(transcript), assistantTurnId);
        log.info("chat.done", {
          user: me.username,
          assistant_turn_id: assistantTurnId,
          iterations,
          transcript_len: transcript.length,
        });
      })
      .catch((e) => {
        const msg = (e as Error)?.message ?? String(e);
        db.prepare(
          `UPDATE chat_turns SET status = 'error', error = ? WHERE id = ?`,
        ).run(msg, assistantTurnId);
        log.error("chat.loop_error", {
          user: me.username,
          assistant_turn_id: assistantTurnId,
          error: msg,
          stack: (e as Error)?.stack,
        });
      })
      .finally(() => {
        unregisterAbort(assistantTurnId);
      });

    return json({ userTurnId, assistantTurnId });
  } catch (e) {
    log.error("chat.error", { error: (e as Error).message, stack: (e as Error).stack });
    return handleApiError(e);
  }
}
