import OpenAI from "openai";
import { log, preview } from "@/lib/log";
import { recordLlmUsage } from "@/lib/usage";
import { MODEL } from "@/lib/model";
import { resolveRouting } from "@/lib/providers";
import { getPreferences } from "@/lib/preferences";
import { currentSignal } from "@/lib/signal";
import { getDb } from "@/lib/db";

// OpenRouter is OpenAI-compatible. We point the openai SDK at it so the same
// code works for the breakdown call (this milestone) and the agent loop (M5).

const OPENROUTER_BASE = "https://openrouter.ai/api/v1";

export { MODEL };

// Shared client using the server's OPENROUTER_TOKEN (the shared wallet).
// Per-user tokens (when a user supplies their own OpenRouter API key to
// keep the app running when the shared wallet is empty) get their own
// cached client via getLlmForToken(token).
let _client: OpenAI | null = null;
const _userClients = new Map<string, OpenAI>();

export function getLlm(token?: string | null): OpenAI {
  // A user-supplied token takes precedence over the shared env key.
  if (token) {
    let c = _userClients.get(token);
    if (c) return c;
    c = new OpenAI({
      baseURL: OPENROUTER_BASE,
      apiKey: token,
      defaultHeaders: {
        "HTTP-Referer": process.env.BASE_URL ?? "http://localhost:3000",
        "X-Title": "food-suggester",
      },
    });
    _userClients.set(token, c);
    // Bound the cache so a pathological number of distinct keys can't leak
    // memory indefinitely. 64 is far more than the user count.
    if (_userClients.size > 64) {
      const firstKey = _userClients.keys().next().value;
      if (firstKey) _userClients.delete(firstKey);
    }
    return c;
  }
  if (_client) return _client;
  const apiKey = process.env.OPENROUTER_TOKEN;
  if (!apiKey) {
    throw new OpenRouterWalletError(
      "OPENROUTER_TOKEN not set — cannot call the LLM. Add it to .env, or set your own OpenRouter API key in Preferences.",
    );
  }
  _client = new OpenAI({
    baseURL: OPENROUTER_BASE,
    apiKey,
    defaultHeaders: {
      "HTTP-Referer": process.env.BASE_URL ?? "http://localhost:3000",
      "X-Title": "food-suggester",
    },
  });
  return _client;
}

// Resolve a user's personal OpenRouter token from preferences (null when
// unset → caller falls back to the shared wallet via getLlm()).
export function getUserOpenRouterToken(userId: number): string | null {
  const row = getDb()
    .prepare(`SELECT openrouter_token FROM preferences WHERE user_id = ?`)
    .get(userId) as { openrouter_token: string | null } | undefined;
  const t = row?.openrouter_token;
  return t && t.length > 0 ? t : null;
}

// Friendly error type for wallet/credit failures. Surfaced to the user as
// an actionable message pointing them to Preferences to add their own key.
export class OpenRouterWalletError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpenRouterWalletError";
  }
}

// Inspect a thrown error from the OpenAI SDK and, when it indicates the
// OpenRouter wallet is out of credits (HTTP 402) or the token is invalid,
// return a friendly, actionable message. Returns null when the error is
// something else (network, 5xx, etc.) — the caller keeps the original.
export function friendlyOpenRouterError(e: unknown, userHasOwnKey: boolean): string | null {
  const err = e as { status?: number; message?: string } | undefined;
  const status = err?.status;
  const msg = (err?.message ?? String(e)).toLowerCase();
  // 402 Payment Required — OpenRouter wallet out of credits.
  if (status === 402 || /insufficient(?:_|\s)credits?|payment required|out of credit|wallet/.test(msg)) {
    return userHasOwnKey
      ? "Your OpenRouter API key is out of credits. Top up at openrouter.ai/credits, then try again."
      : "The shared OpenRouter wallet is out of credits. Add your own OpenRouter API key in Preferences → Your API key to keep using the app.";
  }
  // 401 — invalid token. Only mention the user's key if they have one set.
  if (status === 401 || /unauthorized|invalid api key|incorrect api key/i.test(msg)) {
    return userHasOwnKey
      ? "Your OpenRouter API key was rejected (invalid or revoked). Check it in Preferences → Your API key, or clear it to fall back to the shared wallet."
      : null; // shared-key 401 is a server misconfig, not user-actionable here
  }
  return null;
}

// One structured tool-call round trip. We force the model to call `tool` with
// args matching `schema` (a JSON schema object), then parse + return the args.
// Throws if the model refuses or no tool call comes back. Retries once on a
// missing/truncated tool call (the model sometimes returns empty content when
// it runs out of tokens).
export async function callForJson<T>(
  messages: OpenAI.Chat.ChatCompletionMessageParam[],
  tool: {
    name: string;
    description: string;
    schema: Record<string, unknown>;
  },
  opts: { temperature?: number; maxTokens?: number; tag?: string; userId?: number | null } = {},
): Promise<T> {
  const tag = opts.tag ?? tool.name;
  const maxTokens = opts.maxTokens ?? 800;

  const prefs = opts.userId ? getPreferences(opts.userId) : null;
  const routing = await resolveRouting(prefs?.pinned_model ?? null, prefs?.pinned_endpoint ?? null);
  // A user's own OpenRouter token (set in Preferences) overrides the shared
  // wallet — guarantees them tokens/app usage when the shared wallet is empty.
  const userToken = opts.userId ? getUserOpenRouterToken(opts.userId) : null;

  log.debug("llm.call_for_json.start", {
    tag,
    tool: tool.name,
    msgs: messages.length,
    max_tokens: maxTokens,
    model: routing.model,
    pinned: routing.pinned,
    own_key: !!userToken,
    user_msg: preview(messages[messages.length - 1]?.content ?? "", 160),
  });

  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await getLlm(userToken).chat.completions.create({
      model: routing.model,
      messages,
      tools: [
        {
          type: "function",
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.schema as Record<string, unknown>,
            strict: false,
          },
        },
      ],
      tool_choice: { type: "function", function: { name: tool.name } },
      temperature: opts.temperature ?? 0.2,
      max_tokens: attempt === 1 ? maxTokens : Math.max(maxTokens, 2000),
      // OpenRouter-specific: if user pinned a model, route to it (re-validated
      // above via resolveRouting). Else default cost-optimized routing.
      provider: routing.provider,
    } as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming, { signal: currentSignal() }).catch((e: unknown) => {
      // Friendly 402 / wallet-empty: surface an actionable message pointing
      // the user to Preferences to add their own OpenRouter key.
      const friendly = friendlyOpenRouterError(e, !!userToken);
      if (friendly) throw new OpenRouterWalletError(friendly);
      throw e;
    });

    const usage = res.usage as
      | (OpenAI.CompletionUsage & { cost?: number })
      | undefined;
    if (usage) {
      recordLlmUsage({
        userId: opts.userId ?? null,
        tag,
        model: routing.model,
        promptTokens: usage.prompt_tokens ?? 0,
        completionTokens: usage.completion_tokens ?? 0,
        totalTokens: usage.total_tokens ?? 0,
        costUsd: usage.cost ?? 0,
      });
    }

    const choice = res.choices[0];
    const finish = choice?.finish_reason;
    const call = choice?.message.tool_calls?.[0];
    const fnCall = call?.type === "function" ? call.function : undefined;
    log.debug("llm.call_for_json.response", {
      tag,
      attempt,
      finish_reason: finish,
      has_tool_call: !!call,
      tool_called: fnCall?.name,
      content: preview(choice?.message.content ?? "", 200),
      args_preview: fnCall ? preview(fnCall.arguments ?? "", 200) : null,
    });

    if (!call || call.type !== "function") {
      log.warn("llm.call_for_json.no_tool_call", {
        tag,
        attempt,
        finish_reason: finish,
        content: preview(choice?.message.content ?? "", 400),
      });
      if (attempt < 2) continue;
      throw new Error(
        `LLM did not call tool "${tool.name}" (finish_reason=${finish}). Content: ${preview(choice?.message.content ?? "", 300)}`,
      );
    }
    if (call.function.name !== tool.name) {
      log.warn("llm.call_for_json.wrong_tool", {
        tag,
        wanted: tool.name,
        got: call.function.name,
      });
      if (attempt < 2) continue;
      throw new Error(
        `LLM called wrong tool "${call.function.name}" (wanted "${tool.name}")`,
      );
    }
    try {
      const parsed = JSON.parse(call.function.arguments) as T;
      log.info("llm.call_for_json.ok", { tag, attempt, finish_reason: finish });
      return parsed;
    } catch (e) {
      log.warn("llm.call_for_json.bad_json", {
        tag,
        attempt,
        error: (e as Error).message,
        raw: preview(call.function.arguments, 400),
      });
      if (attempt < 2) continue;
      throw new Error(
        `LLM returned invalid JSON for "${tool.name}": ${(e as Error).message}`,
      );
    }
  }
  throw new Error(`unreachable`);
}
