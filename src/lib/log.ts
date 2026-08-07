// Structured console logging for the agent pipeline. Every log line is JSON
// to stderr so it's greppable and doesn't interfere with Next.js's stdout.
// Set LOG_LEVEL=debug to see everything; default is "info".

type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const THRESHOLD = (process.env.LOG_LEVEL ?? "info") as Level;

function emit(level: Level, msg: string, fields?: Record<string, unknown>) {
  if (ORDER[level] < ORDER[THRESHOLD]) return;
  const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...fields });
  if (level === "error") console.error(line);
  else console.log(line);
}

export const log = {
  debug: (msg: string, fields?: Record<string, unknown>) => emit("debug", msg, fields),
  info: (msg: string, fields?: Record<string, unknown>) => emit("info", msg, fields),
  warn: (msg: string, fields?: Record<string, unknown>) => emit("warn", msg, fields),
  error: (msg: string, fields?: Record<string, unknown>) => emit("error", msg, fields),
};

// Truncate a value for logging (avoid dumping huge strings).
export function preview(s: unknown, max = 300): string {
  if (s == null) return String(s);
  const str = typeof s === "string" ? s : JSON.stringify(s);
  return str.length > max ? `${str.slice(0, max)}…(+${str.length - max} chars)` : str;
}
