import { getDb } from "@/lib/db";

// ---- USDA quota (api_quota table: one row, provider = "usda") ----

export type ApiQuota = {
  provider: string;
  limit_value: number | null;
  remaining: number | null;
  updated_at: string;
};

export function recordApiQuota(
  provider: string,
  limitValue: number | null,
  remaining: number | null,
): void {
  if (limitValue == null && remaining == null) return; // nothing to record
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO api_quota (provider, limit_value, remaining, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(provider) DO UPDATE SET
       limit_value = excluded.limit_value,
       remaining = excluded.remaining,
       updated_at = excluded.updated_at`,
  ).run(provider, limitValue, remaining, now);
}

export function getApiQuota(provider: string): ApiQuota | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT provider, limit_value, remaining, updated_at FROM api_quota WHERE provider = ?`)
    .get(provider) as ApiQuota | undefined;
  return row ?? null;
}

// ---- LLM token/cost usage (llm_usage table: one row per completion) ----

export type LlmUsageInput = {
  userId?: number | null;
  tag: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number;
};

export function recordLlmUsage(input: LlmUsageInput): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO llm_usage
       (user_id, tag, model, prompt_tokens, completion_tokens, total_tokens, cost_usd)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.userId ?? null,
    input.tag,
    input.model,
    Math.max(0, Math.round(input.promptTokens) || 0),
    Math.max(0, Math.round(input.completionTokens) || 0),
    Math.max(0, Math.round(input.totalTokens) || 0),
    Math.max(0, Number(input.costUsd) || 0),
  );
}

export type LlmUsageTotals = {
  requests: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_usd: number;
};

const EMPTY_TOTALS: LlmUsageTotals = {
  requests: 0,
  prompt_tokens: 0,
  completion_tokens: 0,
  total_tokens: 0,
  cost_usd: 0,
};

export function getLlmUsageTotals(): LlmUsageTotals {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT COUNT(*) AS requests,
              COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
              COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
              COALESCE(SUM(total_tokens), 0) AS total_tokens,
              COALESCE(SUM(cost_usd), 0) AS cost_usd
       FROM llm_usage`,
    )
    .get() as LlmUsageTotals | undefined;
  return row ?? EMPTY_TOTALS;
}

export function getLlmUsageTotalsForUser(userId: number): LlmUsageTotals {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT COUNT(*) AS requests,
              COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
              COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
              COALESCE(SUM(total_tokens), 0) AS total_tokens,
              COALESCE(SUM(cost_usd), 0) AS cost_usd
       FROM llm_usage WHERE user_id = ?`,
    )
    .get(userId) as LlmUsageTotals | undefined;
  return row ?? EMPTY_TOTALS;
}

export type LlmUsageByUser = LlmUsageTotals & {
  user_id: number | null;
  username: string | null;
};

export function getLlmUsageByUser(): LlmUsageByUser[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT lu.user_id AS user_id,
              u.username AS username,
              COUNT(*) AS requests,
              COALESCE(SUM(lu.prompt_tokens), 0) AS prompt_tokens,
              COALESCE(SUM(lu.completion_tokens), 0) AS completion_tokens,
              COALESCE(SUM(lu.total_tokens), 0) AS total_tokens,
              COALESCE(SUM(lu.cost_usd), 0) AS cost_usd
       FROM llm_usage lu
       LEFT JOIN users u ON u.id = lu.user_id
       GROUP BY lu.user_id
       ORDER BY cost_usd DESC`,
    )
    .all() as LlmUsageByUser[];
}

// ---- tag breakdown (global + per-user×tag) ----

// Friendly display labels for the tags stamped by each call site. Maps the
// raw snake_case tag (as written in the code) to a human-readable purpose.
// Unmapped tags fall back to the raw string.
export const LLM_TAG_LABELS: Record<string, string> = {
  agent_loop: "Food agent",
  breakdown: "Meal breakdown",
  photo: "Photo analysis",
  icon: "Icon generation",
  record_rdi_batch: "RDI extraction",
  record_nutrient_meta: "Nutrient metadata",
};

export function tagLabel(tag: string | null | undefined): string {
  if (!tag) return "Unknown";
  return LLM_TAG_LABELS[tag] ?? tag;
}

export type LlmUsageByTag = LlmUsageTotals & { tag: string };

export function getLlmUsageByTag(): LlmUsageByTag[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT tag,
              COUNT(*) AS requests,
              COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
              COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
              COALESCE(SUM(total_tokens), 0) AS total_tokens,
              COALESCE(SUM(cost_usd), 0) AS cost_usd
       FROM llm_usage
       GROUP BY tag
       ORDER BY cost_usd DESC`,
    )
    .all() as LlmUsageByTag[];
}

export type LlmUsageByUserAndTag = LlmUsageTotals & {
  user_id: number | null;
  username: string | null;
  tag: string;
  last_seen_at: string | null;
};

export function getLlmUsageByUserAndTag(): LlmUsageByUserAndTag[] {
  const db = getDb();
  return db
    .prepare(
      `SELECT lu.user_id AS user_id,
              u.username AS username,
              lu.tag AS tag,
              (SELECT MAX(s.last_seen_at) FROM sessions s WHERE s.user_id = lu.user_id) AS last_seen_at,
              COUNT(*) AS requests,
              COALESCE(SUM(lu.prompt_tokens), 0) AS prompt_tokens,
              COALESCE(SUM(lu.completion_tokens), 0) AS completion_tokens,
              COALESCE(SUM(lu.total_tokens), 0) AS total_tokens,
              COALESCE(SUM(lu.cost_usd), 0) AS cost_usd
       FROM llm_usage lu
       LEFT JOIN users u ON u.id = lu.user_id
       GROUP BY lu.user_id, lu.tag
       ORDER BY (lu.user_id IS NULL), lu.user_id, cost_usd DESC`,
    )
    .all() as LlmUsageByUserAndTag[];
}
