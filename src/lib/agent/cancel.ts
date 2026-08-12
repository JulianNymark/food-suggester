// In-process AbortController registry for cancelling in-flight agent loops.
// Keyed by the assistant chat_turn id — the client knows this id (returned
// from POST /api/chat) and passes it to POST /api/chat/cancel. The loop
// registers its controller on start, unregisters on finish, and checks
// signal.aborted between iterations + passes the signal to the LLM fetch
// so an in-flight OpenRouter request is also aborted.

const controllers = new Map<number, AbortController>();

export function registerAbort(turnId: number, controller: AbortController): void {
  controllers.set(turnId, controller);
}

export function abortTurn(turnId: number): boolean {
  const c = controllers.get(turnId);
  if (!c) return false;
  c.abort();
  controllers.delete(turnId);
  return true;
}

export function unregisterAbort(turnId: number): void {
  controllers.delete(turnId);
}
