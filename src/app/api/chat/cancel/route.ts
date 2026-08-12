import { requireUser } from "@/lib/auth";
import { handleApiError, json, apiError } from "@/lib/api";
import { abortTurn } from "@/lib/agent/cancel";
import { getDb } from "@/lib/db";
import { log } from "@/lib/log";

// Cancels an in-flight agent loop. The client passes the assistant turn id
// (returned from POST /api/chat). The loop's AbortController is looked up
// in the in-process registry and aborted — the loop checks signal.aborted
// between iterations and the signal is also passed to the OpenRouter
// fetch so an in-flight LLM call is aborted too.
//
// The loop settles naturally on abort: it returns { reply: "(cancelled)" }
// and the .then() handler marks the turn 'done'. If the loop already
// finished, the registry has no controller → 404.
export async function POST(req: Request) {
  try {
    const me = await requireUser();
    const body = (await req.json().catch(() => null)) as
      | { turnId?: unknown }
      | null;
    const turnId = typeof body?.turnId === "number" ? body.turnId : NaN;
    if (!Number.isInteger(turnId))
      return apiError(400, "bad_request", "turnId (integer) required");

    // Verify the turn belongs to this user (not someone else's).
    const turn = getDb()
      .prepare(
        `SELECT user_id, status FROM chat_turns WHERE id = ?`,
      )
      .get(turnId) as { user_id: number; status: string } | undefined;
    if (!turn || turn.user_id !== me.id)
      return apiError(404, "not_found", "turn not found");
    if (turn.status !== "pending")
      return apiError(409, "not_pending", "turn is not in flight");

    const ok = abortTurn(turnId);
    if (!ok)
      // The turn row says 'pending' but no controller is registered — the
      // process restarted (stale-pending sweep hasn't run yet) or the loop
      // already exited but the DB hasn't been updated. Mark it error so
      // the client isn't stuck polling a phantom pending turn.
      return apiError(
        404,
        "not_in_flight",
        "turn is pending but no active loop found (process may have restarted)",
      );

    log.info("chat.cancelled", {
      user: me.username,
      turn_id: turnId,
    });

    return json({ ok: true });
  } catch (e) {
    return handleApiError(e);
  }
}
