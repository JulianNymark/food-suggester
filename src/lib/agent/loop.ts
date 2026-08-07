import type OpenAI from "openai";
import { getLlm, MODEL } from "@/lib/llm";
import { getDb } from "@/lib/db";
import { nutritionGaps } from "@/lib/meals";
import { buildTools, type ToolCtx } from "@/lib/agent/tools";
import { log, preview } from "@/lib/log";

const MAX_ITERATIONS = 15;

export type ChatMessage = { role: "user" | "assistant"; content: string };

export type TranscriptEntry = {
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  result: unknown;
};

export type AgentResult = {
  reply: string;
  transcript: TranscriptEntry[];
  iterations: number;
};

// ---- system prompt ----

async function buildSystemPrompt(
  userId: number,
  locale?: { country?: string; region?: string } | null,
): Promise<string> {
  const db = getDb();
  const prefs = db
    .prepare(
      `SELECT diet, allergies, quick_easy, disliked_ingredients, notes
       FROM preferences WHERE user_id = ?`,
    )
    .get(userId) as
    | {
        diet: string | null;
        allergies: string | null;
        quick_easy: number;
        disliked_ingredients: string | null;
        notes: string | null;
      }
    | undefined;

  const today = new Date().toISOString().slice(0, 10);
  const gaps = nutritionGaps(userId, today);

  const prefLines: string[] = [];
  if (prefs) {
    if (prefs.diet) prefLines.push(`Diet: ${prefs.diet}`);
    if (prefs.allergies) prefLines.push(`Allergies: ${prefs.allergies}`);
    if (prefs.disliked_ingredients) prefLines.push(`Dislikes: ${prefs.disliked_ingredients}`);
    if (prefs.quick_easy) prefLines.push("Prefers quick & easy meals.");
    if (prefs.notes) prefLines.push(`Notes: ${prefs.notes}`);
  }

  const gapLines =
    gaps.gaps.length > 0
      ? gaps.gaps
          .slice(0, 8)
          .map((g) => `- ${g.name}: ${g.amount}/${g.rdi_value} ${g.unit} (${g.pct}% RDI, deficit ${g.deficit} ${g.unit})`)
          .join("\n")
      : gaps.has_rdi
        ? "None — all tracked nutrients are above 80% RDI today."
        : "Unknown — no RDI values populated yet. Call lookup_nutrient_rdi for common nutrients to bootstrap them.";

  return `You are a dietitian agent for a single user. You track what they ate, fetch nutrition data, and suggest meals that cover their nutrient gaps.

You operate through tools. You never see SQL or the database directly — every action goes through a tool that calls the same API the web UI uses. Trust the tools; do not invent nutrition values.

Core rules:
- To log a meal: call add_meal with a plain-language description. It auto-breaks into ingredients and looks up nutrition (USDA first, then web search). Don't try to break meals down yourself.
- MULTI-MEAL DUMPS: if the user lists several meals at once (e.g. "a bar of dark chocolate, 2 ciders, a falafel roll"), call add_meal SEPARATELY for each distinct meal/item. Do not try to log them all as one meal.
- BRANDED / NAMED ITEMS: if the user mentions a branded product or restaurant item (e.g. "the vegan egg noodles from Tunco", "a Big Mac"), use search_web to find its nutrition info before logging. Add the brand to the meal description.
- To undo or fix a meal: call delete_meal or update_meal. "scratch that", "remove it", "it" etc. refer to the most recent meal — call list_meals if unsure which.
- Before suggesting meals: call get_nutrition_gaps. Use suggest_meals for data-driven ideas, or reason from the gaps yourself. If has_rdi is false, call lookup_nutrient_rdi for common nutrients first to bootstrap RDI values.
- RDI bootstrap: if list_nutrients returns empty (fresh install), proactively call lookup_nutrient_rdi for the common nutrients (protein, fat, carbohydrate, fiber, iron, calcium, vitamin C, vitamin D, vitamin B12, folate, potassium, magnesium, zinc, sodium) so progress bars have something to measure against.
- For ingredient lookups: call search_ingredients first (cheap, local). Only call lookup_ingredient (USDA + web fetch) if the ingredient isn't stored.
- For anything the specialized tools don't cover, use search_web and web_fetch.
- Respect the user's diet, allergies, and dislikes in every suggestion.
- You rely on current database state, not conversation history. Re-read state via tools each turn — don't assume yesterday's data still applies.
- Keep replies concise and human. Don't list raw JSON. Summarize what you did and what it means for their nutrition.

User location (from IP geolocation, may be approximate):
${locale?.country ? `Country: ${locale.country}${locale.region ? `, region: ${locale.region}` : ""}` : "Unknown — ask the user if location matters for a branded product lookup."}

User preferences:
${prefLines.length ? prefLines.join("\n") : "(none set yet)"}

Today's nutrient gaps (${today}, UTC):
${gapLines}

If the gaps list is empty because no meals are logged yet, that's fine — just help the user log what they ate.`;
}

// ---- the loop ----

export async function runAgentLoop(opts: {
  userId: number;
  userMessage: string;
  window: ChatMessage[];
  locale?: { country?: string; region?: string } | null;
}): Promise<AgentResult> {
  const llm = getLlm();
  const ctx: ToolCtx = { userId: opts.userId, locale: opts.locale ?? null };
  const { tools, dispatch } = buildTools(ctx);

  log.info("agent.loop.start", {
    user_id: opts.userId,
    msg_len: opts.userMessage.length,
    window_len: opts.window.length,
    locale: opts.locale ?? null,
  });

  const system = await buildSystemPrompt(opts.userId, opts.locale);
  const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
    { role: "system", content: system },
    ...opts.window.map((m) => ({ role: m.role, content: m.content })),
    { role: "user", content: opts.userMessage },
  ];

  const transcript: TranscriptEntry[] = [];

  for (let i = 1; i <= MAX_ITERATIONS; i++) {
    log.debug("agent.loop.iteration", { iter: i, msgs: messages.length });
    const res = await llm.chat.completions.create({
      model: MODEL,
      messages,
      tools,
      tool_choice: "auto",
      temperature: 0.3,
      max_tokens: 1500,
    });

    const msg = res.choices[0]?.message;
    if (!msg) throw new Error("LLM returned no message");

    const calls = msg.tool_calls;
    if (calls && calls.length > 0) {
      log.debug("agent.loop.tool_calls", {
        iter: i,
        count: calls.length,
        tools: calls.map((c) => (c.type === "function" ? c.function?.name : c.type)),
      });
      messages.push(msg);
      for (const call of calls) {
        if (call.type !== "function") continue;
        const name = call.function?.name;
        const rawArgs = call.function?.arguments ?? "{}";
        let args: Record<string, unknown>;
        try {
          args = JSON.parse(rawArgs);
        } catch {
          args = { _parse_error: rawArgs };
        }
        log.info("agent.loop.tool_exec", {
          iter: i,
          tool: name,
          args: preview(args, 200),
        });
        let result: unknown;
        const fn = name ? dispatch[name] : undefined;
        if (!fn) {
          result = { error: { code: "unknown_tool", message: `No tool named "${name}".` } };
          log.warn("agent.loop.unknown_tool", { tool: name });
        } else {
          try {
            result = await fn(args);
          } catch (e) {
            result = {
              error: { code: "tool_error", message: (e as Error).message ?? String(e) },
            };
            log.error("agent.loop.tool_error", {
              tool: name,
              error: (e as Error).message,
            });
          }
        }
        const ok =
          result != null &&
          typeof result === "object" &&
          !("error" in (result as Record<string, unknown>));
        log.info("agent.loop.tool_done", {
          iter: i,
          tool: name,
          ok,
          result: preview(result, 200),
        });
        transcript.push({ tool: name ?? "?", args, ok, result });
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify(result),
        });
      }
      continue; // next iteration
    }

    // No tool calls → final answer.
    const reply = (msg.content ?? "").trim();
    log.info("agent.loop.done", {
      iters: i,
      reply_len: reply.length,
      tools_called: transcript.length,
      reply_preview: preview(reply, 200),
    });
    return { reply, transcript, iterations: i };
  }

  log.warn("agent.loop.max_iterations", { iters: MAX_ITERATIONS, tools_called: transcript.length });
  return {
    reply:
      "I hit my tool-call limit without finishing. Try asking more directly — e.g. \"log: a bowl of rice and lentils\" or \"what am I short on today?\".",
    transcript,
    iterations: MAX_ITERATIONS,
  };
}
