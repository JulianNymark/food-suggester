import { AsyncLocalStorage } from "node:async_hooks";

// Per-loop abort signal. runAgentLoop stores the turn's AbortSignal here so
// callForJson (deep in meals/extract/ingredients) can abort its in-flight LLM
// fetch on cancel — without threading `signal` through every lib function
// signature. Each concurrent loop runs inside its own AsyncLocalStorage
// context, so the store never leaks across turns/users.
export const loopSignal = new AsyncLocalStorage<AbortSignal | undefined>();

export function currentSignal(): AbortSignal | undefined {
  return loopSignal.getStore();
}
