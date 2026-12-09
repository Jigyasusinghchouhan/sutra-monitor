// Pure helpers for the audit-log export (kept separate so they are unit-testable).
export const EXPORT_ROW_CAP = 100_000;
export const EXPORT_BATCH = 1000;
export const EXPORT_MAX_RANGE_DAYS = 366;

export type ExportRange = { from: Date; to: Date };

export function parseRange(fromRaw: string | null, toRaw: string | null, now = new Date()): { ok: true; range: ExportRange } | { ok: false; error: string } {
  const to = toRaw ? new Date(toRaw) : now;
  const from = fromRaw ? new Date(fromRaw) : new Date(to.getTime() - 30 * 86400_000);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return { ok: false, error: "from/to must be valid dates (YYYY-MM-DD or ISO 8601)." };
  if (from >= to) return { ok: false, error: "from must be before to." };
  if (to.getTime() - from.getTime() > EXPORT_MAX_RANGE_DAYS * 86400_000) return { ok: false, error: `The range may span at most ${EXPORT_MAX_RANGE_DAYS} days.` };
  return { ok: true, range: { from, to } };
}

/** CSV cell: quoted, and neutralised against spreadsheet formula injection (=, +, -, @, tab, CR). */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export const CSV_HEADER = ["id", "timestamp", "actor", "action", "target_type", "target_id", "detail"].map(csvCell).join(",") + "\r\n";

export type ExportRow = { id: string; created_at: Date | string; actor_email: string | null; action: string; target_type: string; target_id: string | null; detail: unknown };

export function csvLine(r: ExportRow): string {
  return [r.id, new Date(r.created_at).toISOString(), r.actor_email ?? "system", r.action, r.target_type, r.target_id, r.detail].map(csvCell).join(",") + "\r\n";
}

export function jsonItem(r: ExportRow): string {
  return JSON.stringify({ id: r.id, timestamp: new Date(r.created_at).toISOString(), actor: r.actor_email ?? "system", action: r.action, targetType: r.target_type, targetId: r.target_id, detail: r.detail });
}
