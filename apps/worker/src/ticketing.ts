// Outbound ticketing: create an issue in Jira / GitHub Issues / Linear / ServiceNow when an incident opens, comment + close it when the incident
// resolves. The per-vendor request building and response parsing are pure given an injected `Http` (tests pass a fake); the default `Http`
// goes through safeFetch (SSRF guard, no redirects). Credentials are decrypted only in syncTickets/testIntegration, at call time.
import type { Pool } from "pg";
import { safeFetch } from "./safe-fetch.js";
import { decryptSecret } from "./secrets.js";
import { incidentUrl } from "./formatters.js";

export const TICKET_KINDS = ["jira", "github", "linear", "servicenow"] as const;
export type TicketKind = (typeof TICKET_KINDS)[number];
export type Severity = "info" | "warning" | "critical";

export type HttpRequest = { method: string; headers: Record<string, string>; body?: string };
export type HttpResponse = { status: number; bodyText: string };
export type Http = (url: string, init: HttpRequest) => Promise<HttpResponse>;

export const defaultHttp: Http = async (url, init) => {
  const r = await safeFetch(url, { method: init.method, headers: init.headers, body: init.body, followRedirects: false, timeoutMs: 15_000, readBody: true, maxBodyBytes: 512 * 1024 });
  return { status: r.status, bodyText: r.bodyText };
};

export type IncidentContext = {
  incidentId: string; title: string; summary: string; severity: Severity; opened: string; resolved: string | null; incidentUrl: string; source: string;
};
export type TicketRef = { externalId: string; externalKey: string; url: string };
export type TicketConfig = Record<string, string | undefined>;
export type TicketCredentials = Record<string, string | undefined>;

export const severityRank = (s: string): number => (s === "critical" ? 3 : s === "warning" ? 2 : 1);

export function ticketTitle(ctx: IncidentContext): string {
  return `[${ctx.severity.toUpperCase()}] ${ctx.title}`.slice(0, 250);
}

export function ticketBody(ctx: IncidentContext): string {
  const lines = [ctx.summary, "", `Severity: ${ctx.severity}`, `Source: ${ctx.source}`, `Opened: ${ctx.opened}`];
  if (ctx.incidentUrl) lines.push(`Incident: ${ctx.incidentUrl}`);
  lines.push("", "Created automatically by Sutra Monitor.");
  return lines.join("\n");
}

export function resolveComment(ctx: IncidentContext): string {
  return `Incident resolved${ctx.resolved ? ` at ${ctx.resolved}` : ""}. Closing this ticket automatically (Sutra Monitor).${ctx.incidentUrl ? ` ${ctx.incidentUrl}` : ""}`;
}

const trimSlash = (s: string) => s.replace(/\/+$/, "");
const basicAuth = (user: string, secret: string) => `Basic ${Buffer.from(`${user}:${secret}`).toString("base64")}`;
const jsonHeaders = (auth: string): Record<string, string> => ({ Authorization: auth, "Content-Type": "application/json", Accept: "application/json" });

/** Throws with a short, secret-free message when the vendor rejected the call. */
function mustBeOk(res: HttpResponse, what: string): void {
  if (res.status >= 200 && res.status < 300) return;
  let detail = "";
  try {
    const j = JSON.parse(res.bodyText) as Record<string, unknown>;
    const m = j.message ?? j.errorMessages ?? j.errors ?? j.error;
    if (m !== undefined) detail = typeof m === "string" ? m : JSON.stringify(m);
  } catch { /* non-JSON body */ }
  throw new Error(`${what} failed: HTTP ${res.status}${detail ? ` - ${detail.slice(0, 300)}` : ""}`);
}

function parseJson(res: HttpResponse, what: string): Record<string, unknown> {
  try { return JSON.parse(res.bodyText) as Record<string, unknown>; } catch { throw new Error(`${what}: the response was not JSON`); }
}

const required = (obj: Record<string, string | undefined>, key: string, label: string): string => {
  const v = obj[key];
  if (!v) throw new Error(`${label} is not configured`);
  return v;
};

// ---------------------------------------------------------------- Jira (REST v3)

const adf = (text: string) => ({ type: "doc", version: 1, content: text.split("\n\n").map((p) => ({ type: "paragraph", content: [{ type: "text", text: p || " " }] })) });

function jiraAuth(c: TicketCredentials) { return basicAuth(required(c, "email", "Jira email"), required(c, "apiToken", "Jira API token")); }

export async function jiraCreate(http: Http, cfg: TicketConfig, cred: TicketCredentials, ctx: IncidentContext): Promise<TicketRef> {
  const base = trimSlash(required(cfg, "baseUrl", "Jira base URL"));
  const fields: Record<string, unknown> = {
    project: { key: required(cfg, "projectKey", "Jira project key") },
    summary: ticketTitle(ctx),
    issuetype: { name: cfg.issueType || "Task" },
    description: adf(ticketBody(ctx)),
    labels: ["sutra-monitor", `severity-${ctx.severity}`],
  };
  const res = await http(`${base}/rest/api/3/issue`, { method: "POST", headers: jsonHeaders(jiraAuth(cred)), body: JSON.stringify({ fields }) });
  mustBeOk(res, "Jira create issue");
  const j = parseJson(res, "Jira create issue");
  const key = String(j.key ?? ""), id = String(j.id ?? "");
  if (!key) throw new Error("Jira create issue: the response had no issue key");
  return { externalId: id || key, externalKey: key, url: `${base}/browse/${key}` };
}

const DONE_NAMES = /^(done|closed|resolved|complete(d)?)$/i;

export async function jiraClose(http: Http, cfg: TicketConfig, cred: TicketCredentials, ref: TicketRef, ctx: IncidentContext): Promise<void> {
  const base = trimSlash(required(cfg, "baseUrl", "Jira base URL"));
  const headers = jsonHeaders(jiraAuth(cred));
  const issue = `${base}/rest/api/3/issue/${encodeURIComponent(ref.externalKey)}`;
  mustBeOk(await http(`${issue}/comment`, { method: "POST", headers, body: JSON.stringify({ body: adf(resolveComment(ctx)) }) }), "Jira comment");
  const list = await http(`${issue}/transitions`, { method: "GET", headers });
  mustBeOk(list, "Jira list transitions");
  const transitions = (parseJson(list, "Jira list transitions").transitions ?? []) as Array<{ id: string; name: string; to?: { name?: string; statusCategory?: { key?: string } } }>;
  const wanted = cfg.closeTransition?.trim();
  const pick = (wanted ? transitions.find((t) => t.name.toLowerCase() === wanted.toLowerCase()) : undefined)
    ?? transitions.find((t) => DONE_NAMES.test(t.name) || DONE_NAMES.test(t.to?.name ?? ""))
    ?? transitions.find((t) => t.to?.statusCategory?.key === "done");
  if (!pick) throw new Error(`Jira: no transition to a done status is available for ${ref.externalKey}; set "Close transition" in the integration`);
  mustBeOk(await http(`${issue}/transitions`, { method: "POST", headers, body: JSON.stringify({ transition: { id: pick.id } }) }), "Jira transition");
}

export async function jiraTest(http: Http, cfg: TicketConfig, cred: TicketCredentials): Promise<string> {
  const base = trimSlash(required(cfg, "baseUrl", "Jira base URL"));
  const headers = jsonHeaders(jiraAuth(cred));
  const me = await http(`${base}/rest/api/3/myself`, { method: "GET", headers });
  mustBeOk(me, "Jira authentication");
  const key = required(cfg, "projectKey", "Jira project key");
  mustBeOk(await http(`${base}/rest/api/3/project/${encodeURIComponent(key)}`, { method: "GET", headers }), `Jira project ${key}`);
  return `Connected as ${String(parseJson(me, "Jira authentication").displayName ?? "user")}; project ${key} is reachable.`;
}

// ---------------------------------------------------------------- GitHub Issues

const GH_DEFAULT_API = "https://api.github.com";
const ghHeaders = (c: TicketCredentials): Record<string, string> => ({ ...jsonHeaders(`Bearer ${required(c, "token", "GitHub token")}`), Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "sutra-monitor" });
const ghBase = (cfg: TicketConfig) => trimSlash(cfg.apiBaseUrl || GH_DEFAULT_API);

export async function githubCreate(http: Http, cfg: TicketConfig, cred: TicketCredentials, ctx: IncidentContext): Promise<TicketRef> {
  const repo = required(cfg, "repo", "GitHub repository");
  const labels = (cfg.labels ?? "").split(",").map((l) => l.trim()).filter(Boolean);
  const res = await http(`${ghBase(cfg)}/repos/${repo}/issues`, { method: "POST", headers: ghHeaders(cred), body: JSON.stringify({ title: ticketTitle(ctx), body: ticketBody(ctx), labels: ["incident", ...labels] }) });
  mustBeOk(res, "GitHub create issue");
  const j = parseJson(res, "GitHub create issue");
  const number = j.number, url = String(j.html_url ?? "");
  if (typeof number !== "number") throw new Error("GitHub create issue: the response had no issue number");
  return { externalId: String(number), externalKey: `#${number}`, url };
}

export async function githubClose(http: Http, cfg: TicketConfig, cred: TicketCredentials, ref: TicketRef, ctx: IncidentContext): Promise<void> {
  const repo = required(cfg, "repo", "GitHub repository");
  const issue = `${ghBase(cfg)}/repos/${repo}/issues/${encodeURIComponent(ref.externalId)}`;
  const headers = ghHeaders(cred);
  mustBeOk(await http(`${issue}/comments`, { method: "POST", headers, body: JSON.stringify({ body: resolveComment(ctx) }) }), "GitHub comment");
  mustBeOk(await http(issue, { method: "PATCH", headers, body: JSON.stringify({ state: "closed", state_reason: "completed" }) }), "GitHub close issue");
}

export async function githubTest(http: Http, cfg: TicketConfig, cred: TicketCredentials): Promise<string> {
  const repo = required(cfg, "repo", "GitHub repository");
  const res = await http(`${ghBase(cfg)}/repos/${repo}`, { method: "GET", headers: ghHeaders(cred) });
  mustBeOk(res, `GitHub repository ${repo}`);
  const j = parseJson(res, "GitHub repository");
  const perms = j.permissions as Record<string, boolean> | undefined;
  if (j.has_issues === false) throw new Error(`Issues are disabled on ${repo}`);
  return `Repository ${String(j.full_name ?? repo)} is reachable${perms && !perms.push && !perms.triage ? " (token may lack write access to issues)" : ""}.`;
}

// ---------------------------------------------------------------- Linear (GraphQL)

const LINEAR_DEFAULT_API = "https://api.linear.app/graphql";
const linearUrl = (cfg: TicketConfig) => cfg.apiUrl || LINEAR_DEFAULT_API;
// Personal API keys are sent as-is; OAuth tokens (lin_oauth_...) need the Bearer prefix.
const linearHeaders = (c: TicketCredentials): Record<string, string> => { const k = required(c, "apiKey", "Linear API key"); return jsonHeaders(k.startsWith("lin_oauth_") ? `Bearer ${k}` : k); };
const LINEAR_PRIORITY: Record<Severity, number> = { critical: 1, warning: 3, info: 4 };

async function linearQuery(http: Http, cfg: TicketConfig, cred: TicketCredentials, query: string, variables: Record<string, unknown>, what: string): Promise<Record<string, unknown>> {
  const res = await http(linearUrl(cfg), { method: "POST", headers: linearHeaders(cred), body: JSON.stringify({ query, variables }) });
  mustBeOk(res, what);
  const j = parseJson(res, what);
  const errors = j.errors as Array<{ message?: string }> | undefined;
  if (errors?.length) throw new Error(`${what} failed: ${errors.map((e) => e.message ?? "error").join("; ").slice(0, 300)}`);
  return (j.data ?? {}) as Record<string, unknown>;
}

export async function linearCreate(http: Http, cfg: TicketConfig, cred: TicketCredentials, ctx: IncidentContext): Promise<TicketRef> {
  const data = await linearQuery(http, cfg, cred,
    "mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier url } } }",
    { input: { teamId: required(cfg, "teamId", "Linear team id"), title: ticketTitle(ctx), description: ticketBody(ctx), priority: LINEAR_PRIORITY[ctx.severity] } }, "Linear create issue");
  const created = data.issueCreate as { success?: boolean; issue?: { id: string; identifier: string; url: string } } | undefined;
  if (!created?.success || !created.issue) throw new Error("Linear create issue: Linear reported no success");
  return { externalId: created.issue.id, externalKey: created.issue.identifier, url: created.issue.url };
}

export async function linearClose(http: Http, cfg: TicketConfig, cred: TicketCredentials, ref: TicketRef, ctx: IncidentContext): Promise<void> {
  await linearQuery(http, cfg, cred, "mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }", { input: { issueId: ref.externalId, body: resolveComment(ctx) } }, "Linear comment");
  const states = await linearQuery(http, cfg, cred, "query($id: String!) { team(id: $id) { states { nodes { id type name } } } }", { id: required(cfg, "teamId", "Linear team id") }, "Linear workflow states");
  const nodes = ((states.team as { states?: { nodes?: Array<{ id: string; type: string; name: string }> } } | null)?.states?.nodes) ?? [];
  const done = nodes.find((n) => n.type === "completed");
  if (!done) throw new Error("Linear: the team has no 'completed' workflow state");
  const upd = await linearQuery(http, cfg, cred, "mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }", { id: ref.externalId, input: { stateId: done.id } }, "Linear close issue");
  if (!(upd.issueUpdate as { success?: boolean } | undefined)?.success) throw new Error("Linear close issue: Linear reported no success");
}

export async function linearTest(http: Http, cfg: TicketConfig, cred: TicketCredentials): Promise<string> {
  const data = await linearQuery(http, cfg, cred, "query($id: String!) { viewer { name } team(id: $id) { key name } }", { id: required(cfg, "teamId", "Linear team id") }, "Linear authentication");
  const team = data.team as { key?: string; name?: string } | null;
  if (!team) throw new Error("Linear: team not found for that id");
  return `Connected as ${String((data.viewer as { name?: string } | null)?.name ?? "user")}; team ${team.key ?? team.name} is reachable.`;
}

// ---------------------------------------------------------------- ServiceNow (Table API, incident table)

const SN_URGENCY: Record<Severity, string> = { critical: "1", warning: "2", info: "3" };
const snHeaders = (c: TicketCredentials) => jsonHeaders(basicAuth(required(c, "username", "ServiceNow username"), required(c, "password", "ServiceNow password")));
const snBase = (cfg: TicketConfig) => trimSlash(required(cfg, "instanceUrl", "ServiceNow instance URL"));

export async function servicenowCreate(http: Http, cfg: TicketConfig, cred: TicketCredentials, ctx: IncidentContext): Promise<TicketRef> {
  const body: Record<string, string> = { short_description: ticketTitle(ctx), description: ticketBody(ctx), urgency: SN_URGENCY[ctx.severity], impact: SN_URGENCY[ctx.severity] };
  if (cfg.assignmentGroup) body.assignment_group = cfg.assignmentGroup;
  if (cfg.category) body.category = cfg.category;
  const res = await http(`${snBase(cfg)}/api/now/table/incident`, { method: "POST", headers: snHeaders(cred), body: JSON.stringify(body) });
  mustBeOk(res, "ServiceNow create incident");
  const r = parseJson(res, "ServiceNow create incident").result as { sys_id?: string; number?: string } | undefined;
  if (!r?.sys_id) throw new Error("ServiceNow create incident: the response had no sys_id");
  return { externalId: r.sys_id, externalKey: r.number ?? r.sys_id, url: `${snBase(cfg)}/nav_to.do?uri=${encodeURIComponent(`incident.do?sys_id=${r.sys_id}`)}` };
}

export async function servicenowClose(http: Http, cfg: TicketConfig, cred: TicketCredentials, ref: TicketRef, ctx: IncidentContext): Promise<void> {
  // state 6 = Resolved (ServiceNow requires close_code + close_notes to resolve).
  const res = await http(`${snBase(cfg)}/api/now/table/incident/${encodeURIComponent(ref.externalId)}`, {
    method: "PATCH", headers: snHeaders(cred),
    body: JSON.stringify({ state: "6", close_code: "Solved (Permanently)", close_notes: resolveComment(ctx), work_notes: resolveComment(ctx) }),
  });
  mustBeOk(res, "ServiceNow resolve incident");
}

export async function servicenowTest(http: Http, cfg: TicketConfig, cred: TicketCredentials): Promise<string> {
  mustBeOk(await http(`${snBase(cfg)}/api/now/table/incident?sysparm_limit=1&sysparm_fields=sys_id`, { method: "GET", headers: snHeaders(cred) }), "ServiceNow authentication");
  return "Connected; the incident table is readable.";
}

// ---------------------------------------------------------------- dispatch

export const createTicket = (kind: TicketKind, http: Http, cfg: TicketConfig, cred: TicketCredentials, ctx: IncidentContext): Promise<TicketRef> =>
  kind === "jira" ? jiraCreate(http, cfg, cred, ctx) : kind === "github" ? githubCreate(http, cfg, cred, ctx) : kind === "linear" ? linearCreate(http, cfg, cred, ctx) : servicenowCreate(http, cfg, cred, ctx);

export const closeTicket = (kind: TicketKind, http: Http, cfg: TicketConfig, cred: TicketCredentials, ref: TicketRef, ctx: IncidentContext): Promise<void> =>
  kind === "jira" ? jiraClose(http, cfg, cred, ref, ctx) : kind === "github" ? githubClose(http, cfg, cred, ref, ctx) : kind === "linear" ? linearClose(http, cfg, cred, ref, ctx) : servicenowClose(http, cfg, cred, ref, ctx);

export const testConnection = (kind: TicketKind, http: Http, cfg: TicketConfig, cred: TicketCredentials): Promise<string> =>
  kind === "jira" ? jiraTest(http, cfg, cred) : kind === "github" ? githubTest(http, cfg, cred) : kind === "linear" ? linearTest(http, cfg, cred) : servicenowTest(http, cfg, cred);

/** Decrypts the stored credential blob. Throws a clear error (never the secret) when it cannot. */
export function decodeCredentials(ciphertext: string): TicketCredentials {
  const plain = decryptSecret(ciphertext);
  if (!plain) throw new Error("credentials are empty");
  const parsed = JSON.parse(plain) as unknown;
  if (!parsed || typeof parsed !== "object") throw new Error("credentials are malformed");
  return parsed as TicketCredentials;
}

// ---------------------------------------------------------------- sync loop

const MAX_ATTEMPTS = 6;
/** Exponential backoff: 30 s, 1 m, 2 m, 4 m, 8 m ... capped at 30 m. */
export const backoffSeconds = (attempts: number): number => Math.min(1800, 30 * 2 ** Math.max(0, attempts - 1));

type WorkRow = {
  ticketId: string; status: "pending" | "open"; attempts: number; externalId: string | null; externalKey: string | null; url: string | null;
  kind: TicketKind; config: TicketConfig; credentialsCiphertext: string;
  incidentId: string; severity: Severity; summary: string | null; openedAt: Date; resolvedAt: Date | null; incidentStatus: string; checkName: string; checkType: string; serverName: string | null;
};

function contextOf(row: WorkRow): IncidentContext {
  const title = row.serverName ? `${row.checkName} (${row.serverName})` : row.checkName;
  return { incidentId: row.incidentId, title, summary: row.summary ?? title, severity: row.severity, opened: row.openedAt.toISOString(), resolved: row.resolvedAt ? row.resolvedAt.toISOString() : null, incidentUrl: incidentUrl(row.incidentId), source: row.checkType.replaceAll("_", " ") };
}

/** One pass: queue tickets for newly opened incidents (only those opened after the integration existed, so enabling it never back-fills history),
 * create pending tickets, close tickets whose incident resolved. Failures are stored on the row (visible in the UI), retried with backoff and
 * given up on after MAX_ATTEMPTS; they are also logged. Returns counts for the maintenance log. */
export async function syncTickets(pool: Pool, http: Http = defaultHttp): Promise<{ queued: number; created: number; closed: number; failed: number }> {
  const out = { queued: 0, created: 0, closed: 0, failed: 0 };
  const queued = await pool.query(
    `INSERT INTO incident_external_tickets (incident_id, integration_id)
     SELECT i.id, ti.id FROM incidents i JOIN ticket_integrations ti ON ti.enabled = true AND i.opened_at >= ti.created_at
     WHERE i.status IN ('open', 'acknowledged')
       AND (CASE i.severity WHEN 'critical' THEN 3 WHEN 'warning' THEN 2 ELSE 1 END) >= (CASE ti.min_severity WHEN 'critical' THEN 3 WHEN 'warning' THEN 2 ELSE 1 END)
     ON CONFLICT (incident_id, integration_id) DO NOTHING`);
  out.queued = queued.rowCount ?? 0;
  // An incident that resolved before its ticket was ever created needs no ticket: close the row instead of leaving it pending forever.
  await pool.query(
    `UPDATE incident_external_tickets t SET status = 'closed', closed_at = now(), last_error = 'Incident resolved before a ticket was created; none was opened.'
     FROM incidents i WHERE i.id = t.incident_id AND t.status = 'pending' AND i.status = 'resolved'`);

  const work = await pool.query(
    `SELECT t.id AS "ticketId", t.status, t.attempts, t.external_id AS "externalId", t.external_key AS "externalKey", t.url,
            ti.kind, ti.config, ti.credentials_ciphertext AS "credentialsCiphertext",
            i.id AS "incidentId", i.severity, i.summary, i.opened_at AS "openedAt", i.resolved_at AS "resolvedAt", i.status AS "incidentStatus",
            c.name AS "checkName", c.check_type AS "checkType", s.display_name AS "serverName"
     FROM incident_external_tickets t
     JOIN ticket_integrations ti ON ti.id = t.integration_id
     JOIN incidents i ON i.id = t.incident_id
     JOIN checks c ON c.id = i.check_id
     LEFT JOIN servers s ON s.id = c.server_id
     WHERE t.next_attempt_at <= now()
       AND ((t.status = 'pending' AND i.status IN ('open', 'acknowledged')) OR (t.status = 'open' AND i.status = 'resolved'))
     ORDER BY t.created_at LIMIT 25`);

  for (const row of work.rows as WorkRow[]) {
    try {
      const cred = decodeCredentials(row.credentialsCiphertext);
      const ctx = contextOf(row);
      if (row.status === "pending") {
        const ref = await createTicket(row.kind, http, row.config, cred, ctx);
        await pool.query(
          `UPDATE incident_external_tickets SET status = 'open', external_id = $2, external_key = $3, url = $4, attempts = 0, last_error = NULL, next_attempt_at = now() WHERE id = $1`,
          [row.ticketId, ref.externalId, ref.externalKey, ref.url]);
        out.created += 1;
      } else {
        await closeTicket(row.kind, http, row.config, cred, { externalId: row.externalId ?? "", externalKey: row.externalKey ?? "", url: row.url ?? "" }, ctx);
        await pool.query(`UPDATE incident_external_tickets SET status = 'closed', closed_at = now(), attempts = 0, last_error = NULL WHERE id = $1`, [row.ticketId]);
        out.closed += 1;
      }
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      const attempts = row.attempts + 1;
      const giveUp = attempts >= MAX_ATTEMPTS;
      // A failed CLOSE keeps status 'open' (so it is retried); only a create that gave up becomes 'failed'. A close that gave up is left 'failed' too, with the error shown.
      await pool.query(
        `UPDATE incident_external_tickets SET attempts = $2, last_error = $3, status = CASE WHEN $4::boolean THEN 'failed' ELSE status END, next_attempt_at = now() + make_interval(secs => $5) WHERE id = $1`,
        [row.ticketId, attempts, message, giveUp, backoffSeconds(attempts)]);
      out.failed += 1;
      console.error(JSON.stringify({ event: "ticket_sync_error", ticketId: row.ticketId, kind: row.kind, incidentId: row.incidentId, attempts, giveUp, error: message }));
    }
  }
  return out;
}
