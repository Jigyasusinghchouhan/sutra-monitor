import { NextResponse } from "next/server";

/** The one response envelope: { success, data, message }. Used by every endpoint listed in docs/API_CONTRACT.md. */
export function ok<T>(data: T, init?: { status?: number; headers?: Record<string, string> }) {
  return NextResponse.json({ success: true, data, message: null }, init);
}
export function fail(message: string, status = 400, extra?: Record<string, unknown>) {
  return NextResponse.json({ success: false, data: null, message, ...(extra ?? {}) }, { status });
}
/** Wrap an `authorize()` error response (already 401/403) into the envelope, keeping its status. */
export async function failFrom(response: Response) {
  const body = await response.clone().json().catch(() => null) as { error?: string } | null;
  return fail(body?.error ?? "Request failed", response.status);
}
