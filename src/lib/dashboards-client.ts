// Browser-side calls for /api/dashboards/*. Type-only imports of server modules: nothing server-only is bundled.
import type { DashboardDefinition, DashboardVar, RangeKey, Widget } from "@/lib/dashboards";
import type { DashboardOptions, WidgetData } from "@/lib/dashboards-server";
import type { TemplateKey } from "@/lib/dashboard-templates";

export type { DashboardOptions, WidgetData };
export type DashboardSummary = { id: string; ownerId: string; ownerEmail: string | null; name: string; description: string; shared: boolean; hasShareLink: boolean; widgetCount: number; updatedAt: string };
export type DashboardFull = { id: string; ownerId: string; ownerEmail: string | null; name: string; description: string; shared: boolean; hasShareLink: boolean; definition: DashboardDefinition; updatedAt: string };
export type TemplateInfo = { key: TemplateKey; name: string; description: string };

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/dashboards${path}`, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined, cache: "no-store" });
  } catch { throw new Error("Network error. Check your connection and try again."); }
  const json = await res.json().catch(() => null) as { data?: T; message?: string | null } | null;
  if (!res.ok || !json) throw new Error(json?.message ?? `Request failed (${res.status}).`);
  return json.data as T;
}

const enc = (v: unknown) => encodeURIComponent(JSON.stringify(v));

export const dashboardsApi = {
  list: () => call<{ dashboards: DashboardSummary[]; templates: TemplateInfo[] }>("GET", ""),
  get: (id: string) => call<{ dashboard: DashboardFull; isOwner: boolean; shareToken: string | null }>("GET", `/${id}`),
  create: (body: { name?: string; description?: string; definition?: DashboardDefinition; template?: TemplateKey }) => call<{ dashboard: { id: string; name: string } }>("POST", "", body),
  update: (id: string, body: { name?: string; description?: string; shared?: boolean; definition?: DashboardDefinition }) => call<{ dashboard: { id: string } }>("PATCH", `/${id}`, body),
  remove: (id: string) => call<{ deleted: true }>("DELETE", `/${id}`),
  duplicate: (id: string) => call<{ dashboard: { id: string; name: string } }>("POST", `/${id}/duplicate`),
  createShare: (id: string) => call<{ token: string }>("POST", `/${id}/share`),
  revokeShare: (id: string) => call<{ revoked: true }>("DELETE", `/${id}/share`),
  options: () => call<DashboardOptions>("GET", "/options"),
  widgetData: (widget: Widget, vars: DashboardVar[], values: Record<string, string>, range: RangeKey) =>
    call<WidgetData>("GET", `/data?widget=${enc(widget)}&vars=${enc(vars)}&values=${enc(values)}&range=${range}`),
  sharedGet: (token: string) => call<{ dashboard: { id: string; name: string; description: string; definition: DashboardDefinition; updatedAt: string }; options: DashboardOptions }>("GET", `/shared/${encodeURIComponent(token)}`),
  sharedWidgetData: (token: string, widgetId: string, values: Record<string, string>, range: RangeKey) =>
    call<WidgetData>("GET", `/shared/${encodeURIComponent(token)}?widget=${encodeURIComponent(widgetId)}&values=${enc(values)}&range=${range}`),
};
