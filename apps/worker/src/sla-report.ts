// SLA report: gathers incidents + maintenance windows, runs the (pure) uptime math, renders CSV and a self-contained printable
// HTML document. Used by the web app (page, exports, share links) and by the worker (scheduled emails), so both always agree.
import { computeUptime, formatDurationMs, formatSlaPct, groupUptime, totalMs, type UptimeResult } from "./sla-math.js";

export type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, any>> }> }; // eslint-disable-line @typescript-eslint/no-explicit-any

export type CheckRow = { id: string; name: string; type: string; serverId: string | null; serverName: string | null; tags: string[]; createdAt: number };
export type Severity = "info" | "warning" | "critical";
export type ReportOutage = { checkId: string; checkName: string; serverName: string | null; start: string; end: string | null; durationMs: number; ongoing: boolean };

export type SlaReport = {
  title: string;
  from: string; to: string; generatedAt: string;
  slaTargetPct: number;
  overall: { uptimePct: number | null; downMs: number; excludedMs: number; outageCount: number; mttrMs: number | null; mtbfMs: number | null };
  checks: Array<{ id: string; name: string; type: string; serverName: string | null; uptimePct: number | null; downMs: number; excludedMs: number; outageCount: number; mttrMs: number | null; mtbfMs: number | null }>;
  servers: Array<{ name: string; checks: number; uptimePct: number | null; downMs: number; outageCount: number }>;
  tags: Array<{ name: string; checks: number; uptimePct: number | null; downMs: number; outageCount: number }>;
  outages: ReportOutage[];
  incidentsBySeverity: Record<Severity, number>;
  noisiest: Array<{ checkId: string; name: string; serverName: string | null; incidents: number }>;
  notes: string[];
};

export const REPORT_NOTES = [
  "Downtime is the union of incident intervals; overlapping incidents are counted once.",
  "Maintenance windows are excluded from both the measured period and the downtime.",
  "Snoozes only mute notifications; incidents are not opened for a snoozed check, so downtime inside a snooze is not counted.",
  "Group figures (server, tag) are the mean of their checks' uptime; downtime and outage counts are sums.",
  "Checks are measured from the time they were created. Archived checks are not included.",
];

export async function buildSlaReport(q: Queryable, range: { start: Date; end: Date }, opts: { title?: string } = {}): Promise<SlaReport> {
  const lo = range.start.getTime();
  const hi = range.end.getTime();
  const iso = (n: number) => new Date(n).toISOString();
  const [targetRes, checksRes, incRes, maintRes] = await Promise.all([
    q.query(`SELECT target_pct::float8 AS pct FROM sla_settings WHERE id = true`),
    q.query(
      `SELECT c.id, c.name, c.check_type AS type, c.server_id AS "serverId", s.display_name AS "serverName", COALESCE(s.tags, '{}') AS tags, c.created_at AS "createdAt"
       FROM checks c LEFT JOIN servers s ON s.id = c.server_id WHERE c.archived_at IS NULL ORDER BY c.name`),
    q.query(
      `SELECT check_id AS "checkId", severity, opened_at AS "openedAt", resolved_at AS "resolvedAt" FROM incidents
       WHERE opened_at < $2 AND (resolved_at IS NULL OR resolved_at > $1)`, [range.start, range.end]),
    q.query(
      `SELECT scope, server_id AS "serverId", check_id AS "checkId", starts_at AS "startsAt",
              CASE WHEN ends_at IS NOT NULL AND ended_at IS NOT NULL THEN LEAST(ends_at, ended_at) ELSE COALESCE(ended_at, ends_at) END AS "endsAt"
       FROM maintenance_windows WHERE starts_at < $2 AND (COALESCE(ended_at, ends_at) IS NULL OR COALESCE(ended_at, ends_at) > $1)`, [range.start, range.end]),
  ]);
  const checks: CheckRow[] = checksRes.rows.map((r) => ({ id: r.id, name: r.name, type: r.type, serverId: r.serverId, serverName: r.serverName, tags: r.tags ?? [], createdAt: new Date(r.createdAt).getTime() }));
  const checkById = new Map(checks.map((c) => [c.id, c]));
  const ms = (v: unknown) => new Date(v as string).getTime();

  const outagesBy = new Map<string, Array<{ start: number; end: number | null }>>();
  const severity: Record<Severity, number> = { info: 0, warning: 0, critical: 0 };
  const incidentCount = new Map<string, number>();
  for (const r of incRes.rows) {
    if (!checkById.has(r.checkId)) continue;
    (outagesBy.get(r.checkId) ?? outagesBy.set(r.checkId, []).get(r.checkId)!).push({ start: ms(r.openedAt), end: r.resolvedAt ? ms(r.resolvedAt) : null });
    // "Incidents by severity" and noise count incidents OPENED in the range.
    if (ms(r.openedAt) >= lo && ms(r.openedAt) < hi) {
      if (r.severity in severity) severity[r.severity as Severity] += 1;
      incidentCount.set(r.checkId, (incidentCount.get(r.checkId) ?? 0) + 1);
    }
  }
  const maintFor = (c: CheckRow) => maintRes.rows
    .filter((m) => (m.scope === "check" && m.checkId === c.id) || (m.scope === "server" && c.serverId !== null && m.serverId === c.serverId))
    .map((m) => ({ start: ms(m.startsAt), end: m.endsAt ? ms(m.endsAt) : null }));

  const results = new Map<string, UptimeResult>();
  for (const c of checks) results.set(c.id, computeUptime({ rangeStart: lo, rangeEnd: hi, activeFrom: c.createdAt, outages: outagesBy.get(c.id) ?? [], maintenance: maintFor(c) }));

  const checkRows = checks.map((c) => {
    const r = results.get(c.id)!;
    return { id: c.id, name: c.name, type: c.type, serverName: c.serverName, uptimePct: r.uptimePct, downMs: r.downMs, excludedMs: r.excludedMs, outageCount: r.outages.length, mttrMs: r.mttrMs, mtbfMs: r.mtbfMs };
  });
  const group = (keyOf: (c: CheckRow) => string[]) => {
    const map = new Map<string, CheckRow[]>();
    for (const c of checks) for (const k of keyOf(c)) (map.get(k) ?? map.set(k, []).get(k)!).push(c);
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, members]) => ({ name, checks: members.length, ...groupUptime(members.map((m) => results.get(m.id)!)) }));
  };
  const servers = group((c) => (c.serverName ? [c.serverName] : []));
  const tags = group((c) => c.tags);

  const outages: ReportOutage[] = [];
  for (const c of checks) for (const o of results.get(c.id)!.outages) {
    outages.push({ checkId: c.id, checkName: c.name, serverName: c.serverName, start: iso(o.start), end: o.ongoing ? null : iso(o.end), durationMs: o.end - o.start, ongoing: o.ongoing });
  }
  outages.sort((a, b) => a.start.localeCompare(b.start));

  const allOutages = [...results.values()].flatMap((r) => r.outages);
  const withData = [...results.values()].filter((r) => r.uptimePct !== null);
  const overallGroup = groupUptime(withData);
  const finished = allOutages.filter((o) => !o.ongoing);
  const measured = withData.reduce((s, r) => s + r.measuredMs, 0);
  const noisiest = [...incidentCount.entries()].sort((a, b) => b[1] - a[1] || (checkById.get(a[0])!.name).localeCompare(checkById.get(b[0])!.name)).slice(0, 10)
    .map(([id, n]) => ({ checkId: id, name: checkById.get(id)!.name, serverName: checkById.get(id)!.serverName, incidents: n }));

  return {
    title: opts.title ?? "SLA and uptime report",
    from: iso(lo), to: iso(hi), generatedAt: new Date().toISOString(),
    slaTargetPct: targetRes.rows[0]?.pct ?? 99.99,
    overall: {
      uptimePct: overallGroup.uptimePct, downMs: overallGroup.downMs, excludedMs: withData.reduce((s, r) => s + r.excludedMs, 0), outageCount: allOutages.length,
      mttrMs: finished.length ? totalMs(finished) / finished.length : null,
      mtbfMs: allOutages.length && measured > 0 ? (measured - overallGroup.downMs) / allOutages.length : null,
    },
    checks: checkRows, servers, tags, outages, incidentsBySeverity: severity, noisiest, notes: REPORT_NOTES,
  };
}

// ---- CSV (RFC 4180; cells starting with = + - @ are prefixed with ' so spreadsheets cannot run them as formulas) ----
function cell(v: string | number | null): string {
  let s = v === null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const row = (cells: Array<string | number | null>) => cells.map(cell).join(",");

export function reportToCsv(r: SlaReport): string {
  const lines = [
    row([r.title]), row(["From", r.from, "To", r.to]), "",
    row(["Section", "Name", "Server", "Uptime %", "Downtime (s)", "Maintenance excluded (s)", "Outages", "MTTR (s)", "MTBF (s)"]),
    ...r.checks.map((c) => row(["check", c.name, c.serverName, c.uptimePct === null ? null : Number(c.uptimePct.toFixed(4)), Math.round(c.downMs / 1000), Math.round(c.excludedMs / 1000), c.outageCount, c.mttrMs === null ? null : Math.round(c.mttrMs / 1000), c.mtbfMs === null ? null : Math.round(c.mtbfMs / 1000)])),
    ...r.servers.map((g) => row(["server", g.name, null, g.uptimePct === null ? null : Number(g.uptimePct.toFixed(4)), Math.round(g.downMs / 1000), null, g.outageCount, null, null])),
    ...r.tags.map((g) => row(["tag", g.name, null, g.uptimePct === null ? null : Number(g.uptimePct.toFixed(4)), Math.round(g.downMs / 1000), null, g.outageCount, null, null])),
    "", row(["Outage", "Check", "Server", "Start (UTC)", "End (UTC)", "Duration (s)", "Ongoing"]),
    ...r.outages.map((o) => row(["outage", o.checkName, o.serverName, o.start, o.end, Math.round(o.durationMs / 1000), o.ongoing ? "yes" : "no"])),
    "", row(["Incidents by severity", "critical", r.incidentsBySeverity.critical, "warning", r.incidentsBySeverity.warning, "info", r.incidentsBySeverity.info]),
    row(["Noisiest checks", "Check", "Server", "Incidents"]),
    ...r.noisiest.map((n, i) => row([i + 1, n.name, n.serverName, n.incidents])),
  ];
  return lines.join("\r\n") + "\r\n";
}

// ---- HTML ----
const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const day = (iso: string) => iso.slice(0, 10);
const when = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`;

export function reportToHtml(r: SlaReport, opts: { forEmail?: boolean } = {}): string {
  const met = r.overall.uptimePct === null ? null : r.overall.uptimePct >= r.slaTargetPct;
  const table = (heads: string[], rows: string[][], empty: string) =>
    rows.length ? `<table><thead><tr>${heads.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((cs) => `<tr>${cs.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>` : `<p class="muted">${esc(empty)}</p>`;
  const pct = formatSlaPct;
  const body = `
<h1>${esc(r.title)}</h1>
<p class="muted">${day(r.from)} to ${day(r.to)} (UTC, end exclusive) &middot; generated ${when(r.generatedAt)}</p>
<div class="kpis">
  <div><b>${pct(r.overall.uptimePct)}</b><span>Uptime (target ${pct(r.slaTargetPct)}${met === null ? "" : met ? ", met" : ", missed"})</span></div>
  <div><b>${esc(formatDurationMs(r.overall.downMs))}</b><span>Total downtime</span></div>
  <div><b>${r.overall.outageCount}</b><span>Outages</span></div>
  <div><b>${esc(formatDurationMs(r.overall.mttrMs))}</b><span>MTTR</span></div>
  <div><b>${esc(formatDurationMs(r.overall.mtbfMs))}</b><span>MTBF</span></div>
</div>
<h2>Uptime by check</h2>
${table(["Check", "Server", "Uptime", "Downtime", "Maintenance excluded", "Outages", "MTTR", "MTBF"], r.checks.map((c) => [c.name, c.serverName ?? "", pct(c.uptimePct), formatDurationMs(c.downMs), formatDurationMs(c.excludedMs), String(c.outageCount), formatDurationMs(c.mttrMs), formatDurationMs(c.mtbfMs)]), "No checks.")}
<h2>Uptime by server</h2>
${table(["Server", "Checks", "Uptime", "Downtime", "Outages"], r.servers.map((g) => [g.name, String(g.checks), pct(g.uptimePct), formatDurationMs(g.downMs), String(g.outageCount)]), "No servers.")}
<h2>Uptime by tag</h2>
${table(["Tag", "Checks", "Uptime", "Downtime", "Outages"], r.tags.map((g) => [g.name, String(g.checks), pct(g.uptimePct), formatDurationMs(g.downMs), String(g.outageCount)]), "No tagged servers.")}
<h2>Availability downtime</h2>
${table(["Check", "Server", "Start", "End", "Duration"], r.outages.map((o) => [o.checkName, o.serverName ?? "", when(o.start), o.end ? when(o.end) : "ongoing", formatDurationMs(o.durationMs)]), "No downtime in this period.")}
<h2>Incidents opened by severity</h2>
${table(["Critical", "Warning", "Info"], [[String(r.incidentsBySeverity.critical), String(r.incidentsBySeverity.warning), String(r.incidentsBySeverity.info)]], "")}
<h2>Top 10 noisiest checks</h2>
${table(["#", "Check", "Server", "Incidents"], r.noisiest.map((n, i) => [String(i + 1), n.name, n.serverName ?? "", String(n.incidents)]), "No incidents in this period.")}
<h2>Method</h2>
<ul class="muted">${r.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`;
  if (opts.forEmail) return `<div style="font-family:Segoe UI,Arial,sans-serif;color:#1d1b2e;max-width:860px">${EMAIL_STYLE}${body}</div>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(r.title)}</title><style>${PAGE_STYLE}</style></head><body>${body}</body></html>`;
}

const PAGE_STYLE = `body{font-family:Segoe UI,Arial,sans-serif;color:#1d1b2e;max-width:960px;margin:24px auto;padding:0 16px;line-height:1.4}
h1{font-size:24px;margin:0 0 4px}h2{font-size:16px;margin:24px 0 8px;break-after:avoid}.muted{color:#5d5a70;font-size:13px}
table{border-collapse:collapse;width:100%;font-size:13px}th,td{border:1px solid #d9d7e3;padding:5px 8px;text-align:left}th{background:#f3f2f8}tr{break-inside:avoid}
.kpis{display:flex;flex-wrap:wrap;gap:12px;margin:16px 0}.kpis div{border:1px solid #d9d7e3;border-radius:6px;padding:10px 14px;min-width:120px}.kpis b{display:block;font-size:20px}.kpis span{font-size:12px;color:#5d5a70}
@media print{body{margin:0;max-width:none}@page{margin:14mm}a{color:inherit}}`;
const EMAIL_STYLE = `<style>${PAGE_STYLE}</style>`;
