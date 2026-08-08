import { requireUser } from "@/lib/auth";
import { handleApiError, json, apiError } from "@/lib/api";
import { runAgentLoop } from "@/lib/agent/loop";
import { getWindow, pushWindow, checkRateLimit } from "@/lib/agent/window";
import { clientIpFromHeaders, locateIp } from "@/lib/geo";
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

    const ip = clientIpFromHeaders(req.headers);
    const locale = await locateIp(ip);
    log.info("chat.request", {
      user: me.username,
      msg_len: message.length,
      ip: ip ?? "local",
      locale: locale ?? null,
    });

    const window = getWindow(me.id);
    const { reply, transcript, iterations } = await runAgentLoop({
      userId: me.id,
      isAdmin: me.is_admin,
      userMessage: message,
      window,
      locale,
    });
    pushWindow(me.id, message, reply);

    return json({ reply, transcript, iterations });
  } catch (e) {
    log.error("chat.error", { error: (e as Error).message, stack: (e as Error).stack });
    return handleApiError(e);
  }
}
