// Inbound alert webhooks: pure mapping of Prometheus Alertmanager, Grafana alerting and a generic JSON format (AWS SNS lives in sns-verify.ts)
// onto one normalized shape. No I/O here; src/lib/inbound-alert-store.ts turns a NormalizedAlert into an incident via a synthetic check.
import { createHash } from "node:crypto";

export type Severity = "info" | "warning" | "critical";
import { SOURCE_KINDS, SOURCE_KIND_LABEL, type SourceKind } from "@/lib/alert-source-kinds";
export { SOURCE_KINDS, SOURCE_KIND_LABEL };
export type { SourceKind };

export type NormalizedAlert = {
  /** Stable per source: the same incident keeps the same key across repeats and the later "resolved". */
  dedupKey: string;
  status: "firing" | "resolved";
  title: string;
  description: string;
  /** undefined = use the source's default severity. */
  severity?: Severity;
  labels?: Record<string, string>;
};

export const MAX_ALERTS_PER_REQUEST = 100;
const MAX_TITLE = 200, MAX_DESCRIPTION = 1000, MAX_KEY = 200;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function mapSeverity(raw: unknown): Severity | undefined {
  const s = str(raw).trim().toLowerCase();
  if (!s) return undefined;
  if (["critical", "crit", "page", "fatal", "emergency", "disaster", "high", "p1", "sev1", "urgent", "error"].includes(s)) return "critical";
  if (["warning", "warn", "medium", "p2", "p3", "sev2", "sev3", "average"].includes(s)) return "warning";
  if (["info", "informational", "low", "none", "notice", "p4", "p5", "debug"].includes(s)) return "info";
  return undefined;
}

function stringLabels(v: unknown): Record<string, string> {
  if (!isObj(v)) return {};
  // fromEntries defines own properties (a "__proto__" key stays plain data), so no key can reach the prototype.
  return Object.fromEntries(
    Object.entries(v)
      .filter(([k, val]) => k !== "__proto__" && (typeof val === "string" || typeof val === "number" || typeof val === "boolean"))
      .map(([k, val]) => [k, String(val).slice(0, 200)]),
  );
}

/** Deterministic key from a label set (sorted), for sources that send no fingerprint. */
export function labelsKey(prefix: string, labels: Record<string, string>): string {
  const canonical = Object.keys(labels).sort().map((k) => `${k}=${labels[k]}`).join(",");
  return `${prefix}:${createHash("sha256").update(canonical).digest("hex").slice(0, 32)}`;
}

export type ParseResult = { ok: true; alerts: NormalizedAlert[] } | { ok: false; error: string };

function promLikeAlerts(list: unknown[], prefix: string): NormalizedAlert[] {
  const alerts: NormalizedAlert[] = [];
  for (const raw of list) {
    if (!isObj(raw)) continue;
    const labels = stringLabels(raw.labels);
    const ann = isObj(raw.annotations) ? raw.annotations : {};
    const fingerprint = str(raw.fingerprint);
    const name = labels.alertname || labels.rulename || str(raw.title) || "Alert";
    const where = labels.instance || labels.job || labels.namespace || labels.service || "";
    const status = str(raw.status).toLowerCase() === "resolved" ? "resolved" : "firing";
    alerts.push({
      dedupKey: clip(fingerprint ? `${prefix}:${fingerprint}` : labelsKey(prefix, labels), MAX_KEY),
      status,
      title: clip(where ? `${name} on ${where}` : name, MAX_TITLE),
      description: clip(str(ann.description) || str(ann.summary) || str(ann.message) || str(raw.valueString) || name, MAX_DESCRIPTION),
      severity: mapSeverity(labels.severity),
      labels,
    });
  }
  return alerts;
}

/** Prometheus Alertmanager webhook_configs payload (version "4"): { status, alerts: [{ status, labels, annotations, fingerprint }] }. */
export function parseAlertmanager(body: unknown): ParseResult {
  if (!isObj(body) || !Array.isArray(body.alerts)) return { ok: false, error: "Not an Alertmanager payload: expected an object with an \"alerts\" array." };
  if (body.alerts.length > MAX_ALERTS_PER_REQUEST) return { ok: false, error: `Too many alerts in one request (max ${MAX_ALERTS_PER_REQUEST}).` };
  const alerts = promLikeAlerts(body.alerts, "am");
  if (alerts.length === 0) return { ok: false, error: "No valid alerts in the payload." };
  return { ok: true, alerts };
}

/** Grafana unified alerting webhook (same envelope as Alertmanager, plus title/message) and the legacy dashboard-alert webhook (state alerting/ok). */
export function parseGrafana(body: unknown): ParseResult {
  if (!isObj(body)) return { ok: false, error: "Not a Grafana payload: expected a JSON object." };
  if (Array.isArray(body.alerts)) {
    if (body.alerts.length > MAX_ALERTS_PER_REQUEST) return { ok: false, error: `Too many alerts in one request (max ${MAX_ALERTS_PER_REQUEST}).` };
    const alerts = promLikeAlerts(body.alerts, "grafana");
    if (alerts.length === 0) return { ok: false, error: "No valid alerts in the payload." };
    return { ok: true, alerts };
  }
  const state = str(body.state).toLowerCase();
  if (state) { // legacy alerting
    const ruleKey = body.ruleId !== undefined ? String(body.ruleId) : str(body.ruleName);
    if (!ruleKey) return { ok: false, error: "Legacy Grafana payload without ruleId/ruleName." };
    if (state === "no_data" || state === "pending" || state === "paused" || state === "unknown") return { ok: true, alerts: [] }; // not a state change worth an incident
    return { ok: true, alerts: [{
      dedupKey: clip(`grafana-legacy:${ruleKey}`, MAX_KEY),
      status: state === "ok" ? "resolved" : "firing",
      title: clip(str(body.ruleName) || str(body.title) || "Grafana alert", MAX_TITLE),
      description: clip(str(body.message) || str(body.title) || "Grafana alert", MAX_DESCRIPTION),
      labels: stringLabels(body.tags),
    }] };
  }
  return { ok: false, error: "Not a Grafana payload: expected an \"alerts\" array (unified alerting) or a \"state\" field (legacy)." };
}

const FIRING = new Set(["firing", "alerting", "triggered", "trigger", "alarm", "critical", "problem", "open", "down", "fail", "failed", "error", "warning"]);
const RESOLVED = new Set(["resolved", "ok", "normal", "recovered", "recovery", "up", "closed", "clear", "cleared", "success"]);

/** Generic JSON: one object or an array (or { alerts: [...] }) of { dedupKey, status, title, description?, severity? }. dedupKey aliases: dedup_key, key, id. */
export function parseGeneric(body: unknown): ParseResult {
  const list = Array.isArray(body) ? body : isObj(body) && Array.isArray(body.alerts) ? body.alerts : isObj(body) ? [body] : null;
  if (!list) return { ok: false, error: "Expected a JSON object or an array of alert objects." };
  if (list.length === 0) return { ok: false, error: "Empty alert list." };
  if (list.length > MAX_ALERTS_PER_REQUEST) return { ok: false, error: `Too many alerts in one request (max ${MAX_ALERTS_PER_REQUEST}).` };
  const alerts: NormalizedAlert[] = [];
  for (const [i, raw] of list.entries()) {
    if (!isObj(raw)) return { ok: false, error: `alerts[${i}] must be an object.` };
    const key = str(raw.dedupKey) || str(raw.dedup_key) || str(raw.key) || (typeof raw.id === "string" || typeof raw.id === "number" ? String(raw.id) : "");
    if (!key) return { ok: false, error: `alerts[${i}]: "dedupKey" is required (it ties a later "resolved" to the same incident).` };
    const status = str(raw.status).toLowerCase() || "firing";
    if (!FIRING.has(status) && !RESOLVED.has(status)) return { ok: false, error: `alerts[${i}]: unknown status "${status.slice(0, 30)}" (use firing or resolved).` };
    const title = str(raw.title) || str(raw.summary) || str(raw.name);
    if (!title) return { ok: false, error: `alerts[${i}]: "title" is required.` };
    alerts.push({
      dedupKey: clip(`generic:${key}`, MAX_KEY),
      status: RESOLVED.has(status) ? "resolved" : "firing",
      title: clip(title, MAX_TITLE),
      description: clip(str(raw.description) || str(raw.message) || title, MAX_DESCRIPTION),
      severity: mapSeverity(raw.severity),
      labels: stringLabels(raw.labels),
    });
  }
  return { ok: true, alerts };
}

/** CloudWatch alarm notification (the JSON in an SNS "Message"): ALARM fires, OK resolves, INSUFFICIENT_DATA is ignored (returns no alerts). */
export function parseCloudWatchAlarm(message: unknown, topicArn: string): ParseResult {
  if (!isObj(message) || !str(message.AlarmName)) return { ok: false, error: "Not a CloudWatch alarm message." };
  const state = str(message.NewStateValue).toUpperCase();
  if (state !== "ALARM" && state !== "OK") return { ok: true, alerts: [] };
  const name = str(message.AlarmName);
  const region = str(message.Region);
  return { ok: true, alerts: [{
    dedupKey: clip(`sns:${str(message.AlarmArn) || `${topicArn}:${region}:${name}`}`, MAX_KEY),
    status: state === "OK" ? "resolved" : "firing",
    title: clip(region ? `${name} (${region})` : name, MAX_TITLE),
    description: clip(str(message.NewStateReason) || str(message.AlarmDescription) || name, MAX_DESCRIPTION),
    labels: { ...(region ? { region } : {}), ...(str(message.AWSAccountId) ? { account: str(message.AWSAccountId) } : {}) },
  }] };
}

export function parseInbound(kind: Exclude<SourceKind, "aws_sns">, body: unknown): ParseResult {
  return kind === "alertmanager" ? parseAlertmanager(body) : kind === "grafana" ? parseGrafana(body) : parseGeneric(body);
}
