import { requireAdmin } from "@/lib/auth";
import { apiError, handleApiError, json } from "@/lib/api";
import { buildTools, type ToolCtx } from "@/lib/agent/tools";
import { clientIpFromHeaders, locateIp } from "@/lib/geo";
import { log } from "@/lib/log";

// Admin tool tester: runs a single agent tool with admin-scoped ToolCtx and
// returns the raw result — the same JSON the agent loop pushes as a
// role:"tool" message (loop.ts:406-410). No system prompt, no LLM, no
// iteration — just one tool call. Lets admins see exactly what a tool
// returns for given args, reproduce agent behavior, and debug edge cases.
export async function POST(req: Request) {
  try {
    const me = await requireAdmin();
    const body = (await req.json().catch(() => null)) as
      | { tool?: unknown; args?: unknown }
      | null;
    const toolName = typeof body?.tool === "string" ? body.tool.trim() : "";
    const args =
      body?.args != null && typeof body?.args === "object" && !Array.isArray(body.args)
        ? (body.args as Record<string, unknown>)
        : {};

    if (!toolName) return apiError(400, "bad_request", "tool name required");

    const ip = clientIpFromHeaders(req.headers);
    const locale = await locateIp(ip);
    const ctx: ToolCtx = {
      userId: me.id,
      isAdmin: me.is_admin,
      locale,
    };
    const { dispatch } = buildTools(ctx);
    const fn = dispatch[toolName];
    if (!fn) return apiError(404, "unknown_tool", `No tool named "${toolName}".`);

    log.info("admin.tool_run", { admin: me.username, tool: toolName, args });

    let result: unknown;
    try {
      result = await fn(args);
    } catch (e) {
      result = {
        error: {
          code: "tool_error",
          message: (e as Error).message ?? String(e),
        },
      };
    }

    const ok =
      result != null &&
      typeof result === "object" &&
      !("error" in (result as Record<string, unknown>));

    log.info("admin.tool_done", { admin: me.username, tool: toolName, ok });

    // Echo back the args that were actually used (after normalization) so
    // the admin can see exactly what ran — same value the agent would have
    // seen in its tool_call message.
    return json({ ok, tool: toolName, args, result });
  } catch (e) {
    return handleApiError(e);
  }
}
