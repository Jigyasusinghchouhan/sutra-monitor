// F10 saved views: browser client for /api/saved-views (same { success, data, message } envelope as
// src/lib/api-client.ts, kept separate so the shared client file is not touched).
import type { SavedViewCreateBody, SavedViewDto, SavedViewPatchBody } from "./f10-types";

export class SavedViewsApiError extends Error {
  status: number;
  constructor(message: string, status = 0) { super(message); this.name = "SavedViewsApiError"; this.status = status; }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/saved-views${path}`, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    throw new SavedViewsApiError("Could not reach the server. Check your connection.");
  }
  const payload = await response.json().catch(() => null) as { success?: boolean; data?: unknown; message?: string | null; error?: string } | null;
  if (!payload || typeof payload !== "object") throw new SavedViewsApiError(`Unexpected response (${response.status}).`, response.status);
  if (payload.success === false || !response.ok) throw new SavedViewsApiError(payload.message ?? payload.error ?? `Request failed (${response.status}).`, response.status);
  return payload.data as T;
}

export const savedViewsApi = {
  list: (table: string) => request<{ views: SavedViewDto[] }>("GET", `?${new URLSearchParams({ table }).toString()}`).then((d) => d.views),
  create: (body: SavedViewCreateBody) => request<{ view: SavedViewDto }>("POST", "", body).then((d) => d.view),
  update: (id: string, body: SavedViewPatchBody) => request<{ view: SavedViewDto }>("PATCH", `/${encodeURIComponent(id)}`, body).then((d) => d.view),
  remove: (id: string) => request<{ deleted: true }>("DELETE", `/${encodeURIComponent(id)}`),
};
