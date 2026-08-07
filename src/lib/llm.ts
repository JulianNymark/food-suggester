import OpenAI from "openai";
import { log, preview } from "@/lib/log";
import { recordLlmUsage } from "@/lib/usage";
import { MODEL } from "@/lib/model";
import { getPreferences } from "@/lib/preferences";
import { resolveProviderTags } from "@/lib/providers";

// OpenRouter is OpenAI-compatible. We point the openai SDK at it so the same
// code works for the breakdown call (this milestone) and the agent loop (M5).

const OPENROUTER_BASE = "https://openrouter.ai/api/v1";

export { MODEL };

let _client: OpenAI | null = null;

export function getLlm(): OpenAI {
  if (_client) return _client;
  const apiKey = process.env.OPENROUTER_TOKEN;
  if (!apiKey) {
    throw new Error(
      "OPENROUTER_TOKEN not set — cannot call the LLM. Add it to .env.",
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

  // Resolve the user's chosen OpenRouter providers (if any) so even
  // one-off structured calls respect their privacy/cost selection.
  let providerOrder: string[] | null = null;
  if (opts.userId) {
    const prefs = getPreferences(opts.userId);
    providerOrder = await resolveProviderTags(prefs.provider_tags);
  }

  log.debug("llm.call_for_json.start", {
    tag,
    tool: tool.name,
    msgs: messages.length,
    max_tokens: maxTokens,
    providers: providerOrder ?? "auto",
    user_msg: preview(messages[messages.length - 1]?.content ?? "", 160),
  });

  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await getLlm().chat.completions.create({
      model: MODEL,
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
      // OpenRouter-specific: pin to the user's selected providers. The openai
      // SDK strips unknown fields under strict types, so we cast — the field
      // is passed straight through to OpenRouter's router.
      ...(providerOrder ? { provider: { order: providerOrder, allow_fallbacks: false } } : {}),
    } as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming);

    const usage = res.usage as
      | (OpenAI.CompletionUsage & { cost?: number })
      | undefined;
    if (usage) {
      recordLlmUsage({
        userId: opts.userId ?? null,
        tag,
        model: MODEL,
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
