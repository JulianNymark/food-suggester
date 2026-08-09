import { NextResponse } from "next/server";
import { HttpError, isHttpError } from "@/lib/auth";
import { log } from "@/lib/log";

export function apiError(
  status: number,
  code: string,
  message: string,
  retryHint?: string,
) {
  return NextResponse.json(
    { error: { code, message, retry_hint: retryHint } },
    { status },
  );
}

export function handleApiError(e: unknown): NextResponse {
  if (isHttpError(e)) {
    return apiError(e.status, e.code, e.message, e.retryHint);
  }
  log.error("api.unhandled", {
    error: (e as Error)?.message ?? String(e),
    stack: (e as Error)?.stack,
  });
  return apiError(500, "internal", "Something went wrong.");
}

export function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status });
}
