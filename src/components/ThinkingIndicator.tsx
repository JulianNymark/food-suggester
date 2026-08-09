"use client";

// Animated "thinking" indicator: three bouncing dots plus an optional
// live count of tool calls so far. Replaces the old static "thinking…"
// text. Visible motion invites waiting instead of navigating away.
export function ThinkingIndicator({
  toolCallCount = 0,
}: {
  toolCallCount?: number;
}) {
  return (
    <span className="thinking-dots" role="status" aria-label="thinking">
      <span className="dot" />
      <span className="dot" />
      <span className="dot" />
      {toolCallCount > 0 && (
        <span style={{ marginLeft: 6, fontSize: "0.75rem", color: "var(--muted)" }}>
          · {toolCallCount} tool call{toolCallCount === 1 ? "" : "s"}
        </span>
      )}
    </span>
  );
}
