import { NextResponse } from "next/server";
import { HttpError, isHttpError } from "@/lib/auth";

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
  console.error("[api] unhandled:", e);
  return apiError(500, "internal", "Something went wrong.");
}

export function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status });
}
