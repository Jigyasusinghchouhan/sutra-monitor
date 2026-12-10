import { createSign, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseAlertmanager, parseCloudWatchAlarm, parseGeneric, parseGrafana, mapSeverity } from "../src/lib/inbound-alerts";
import { isSnsUrl, parseSnsMessage, snsStringToSign, snsTimestampFresh, verifySnsSignature, type SnsMessage } from "../src/lib/sns-verify";
import { validateSourceInput } from "../src/lib/alert-sources";
import { validateTicketInput } from "../src/lib/ticket-integrations";
import { backoffSeconds, closeTicket, createTicket, severityRank, testConnection, type Http, type IncidentContext } from "../apps/worker/src/ticketing";

const ctx: IncidentContext = { incidentId: "i1", title: "nginx (web-1)", summary: "nginx has failed 3 consecutive checks", severity: "critical", opened: "2026-01-01T00:00:00.000Z", resolved: "2026-01-01T00:10:00.000Z", incidentUrl: "https://m.example.com/incidents/i1", source: "systemd service" };

describe("inbound parsers", () => {
  it("maps Alertmanager firing and resolved alerts with fingerprint dedup keys and label severity", () => {
    const r = parseAlertmanager({ status: "firing", alerts: [
      { status: "firing", labels: { alertname: "HighCPU", severity: "critical", instance: "web-1:9100" }, annotations: { summary: "CPU > 90%" }, fingerprint: "abc123" },
      { status: "resolved", labels: { alertname: "HighCPU", instance: "web-1:9100" }, annotations: {}, fingerprint: "abc123" },
    ] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.alerts[0]).toMatchObject({ dedupKey: "am:abc123", status: "firing", severity: "critical", title: "HighCPU on web-1:9100", description: "CPU > 90%" });
    expect(r.alerts[1]).toMatchObject({ dedupKey: "am:abc123", status: "resolved" });
  });
  it("derives a stable key from labels when there is no fingerprint", () => {
    const a = parseAlertmanager({ alerts: [{ status: "firing", labels: { b: "2", a: "1" } }] });
    const b = parseAlertmanager({ alerts: [{ status: "firing", labels: { a: "1", b: "2" } }] });
    expect(a.ok && b.ok && a.alerts[0].dedupKey === b.alerts[0].dedupKey).toBe(true);
  });
  it("rejects non-Alertmanager bodies and oversized batches", () => {
    expect(parseAlertmanager({ foo: 1 }).ok).toBe(false);
    expect(parseAlertmanager({ alerts: Array.from({ length: 101 }, () => ({ labels: {} })) }).ok).toBe(false);
  });
  it("parses Grafana unified alerting and legacy payloads", () => {
    const u = parseGrafana({ alerts: [{ status: "firing", labels: { alertname: "Disk", severity: "warning" }, annotations: { description: "disk 95%" }, fingerprint: "ff" }] });
    expect(u.ok && u.alerts[0]).toMatchObject({ dedupKey: "grafana:ff", severity: "warning", description: "disk 95%" });
    const legacy = parseGrafana({ state: "alerting", ruleId: 7, ruleName: "Latency", message: "slow" });
    expect(legacy.ok && legacy.alerts[0]).toMatchObject({ dedupKey: "grafana-legacy:7", status: "firing" });
    const ok = parseGrafana({ state: "ok", ruleId: 7, ruleName: "Latency" });
    expect(ok.ok && ok.alerts[0].status).toBe("resolved");
    const nodata = parseGrafana({ state: "no_data", ruleId: 7 });
    expect(nodata.ok && nodata.alerts).toEqual([]);
    expect(parseGrafana({ hello: 1 }).ok).toBe(false);
  });
  it("parses the generic format (object, array, status aliases) and demands a dedupKey and title", () => {
    const r = parseGeneric([{ dedupKey: "job-1", status: "alerting", title: "Backup failed", severity: "high" }, { dedup_key: "job-1", status: "ok", title: "Backup failed" }]);
    expect(r.ok && r.alerts.map((a) => [a.dedupKey, a.status, a.severity])).toEqual([["generic:job-1", "firing", "critical"], ["generic:job-1", "resolved", undefined]]);
    expect(parseGeneric({ title: "x" }).ok).toBe(false);
    expect(parseGeneric({ dedupKey: "k" }).ok).toBe(false);
    expect(parseGeneric({ dedupKey: "k", title: "t", status: "banana" }).ok).toBe(false);
    expect(parseGeneric("nope").ok).toBe(false);
  });
  it("maps severities", () => {
    expect(mapSeverity("P1")).toBe("critical"); expect(mapSeverity("Warning")).toBe("warning"); expect(mapSeverity("none")).toBe("info"); expect(mapSeverity("weird")).toBeUndefined();
  });
  it("maps CloudWatch alarms: ALARM fires, OK resolves, INSUFFICIENT_DATA is ignored", () => {
    const base = { AlarmName: "cpu-high", AlarmArn: "arn:aws:cloudwatch:us-east-1:123456789012:alarm:cpu-high", Region: "US East (N. Virginia)", NewStateReason: "Threshold crossed" };
    const a = parseCloudWatchAlarm({ ...base, NewStateValue: "ALARM" }, "arn:aws:sns:us-east-1:123456789012:t");
    expect(a.ok && a.alerts[0]).toMatchObject({ status: "firing", dedupKey: `sns:${base.AlarmArn}`, description: "Threshold crossed" });
    const o = parseCloudWatchAlarm({ ...base, NewStateValue: "OK" }, "t");
    expect(o.ok && o.alerts[0].status).toBe("resolved");
    const i = parseCloudWatchAlarm({ ...base, NewStateValue: "INSUFFICIENT_DATA" }, "t");
    expect(i.ok && i.alerts).toEqual([]);
    expect(parseCloudWatchAlarm({ hello: 1 }, "t").ok).toBe(false);
  });
});

describe("SNS signature verification", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const base = { Type: "Notification", MessageId: "m1", TopicArn: "arn:aws:sns:us-east-1:123456789012:t", Message: "{\"AlarmName\":\"a\"}", Timestamp: "2026-01-01T00:00:00.000Z", SignatureVersion: "1", Signature: "", SigningCertURL: "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-abc.pem" } satisfies SnsMessage;
  const sign = (m: SnsMessage, algo: string) => createSign(algo).update(snsStringToSign(m) as string, "utf8").sign(privateKey, "base64");

  it("builds the documented string to sign (Subject only when present)", () => {
    expect(snsStringToSign(base)).toBe(`Message\n{"AlarmName":"a"}\nMessageId\nm1\nTimestamp\n2026-01-01T00:00:00.000Z\nTopicArn\n${base.TopicArn}\nType\nNotification\n`);
    expect(snsStringToSign({ ...base, Subject: "S" })).toContain("Subject\nS\nTimestamp");
    expect(snsStringToSign({ ...base, Type: "SubscriptionConfirmation" })).toBeNull(); // needs SubscribeURL and Token
  });
  it("verifies SHA1 (v1) and SHA256 (v2) signatures and rejects tampering", () => {
    const v1 = { ...base, Signature: sign(base, "RSA-SHA1") };
    expect(verifySnsSignature(v1, pem)).toBe(true);
    expect(verifySnsSignature({ ...v1, Message: "{\"AlarmName\":\"evil\"}" }, pem)).toBe(false);
    const v2base = { ...base, SignatureVersion: "2" };
    const v2 = { ...v2base, Signature: sign(v2base, "RSA-SHA256") };
    expect(verifySnsSignature(v2, pem)).toBe(true);
    expect(verifySnsSignature({ ...v2, SignatureVersion: "1" }, pem)).toBe(false); // wrong digest
    expect(verifySnsSignature({ ...v1, SignatureVersion: "3" }, pem)).toBe(false);
    expect(verifySnsSignature({ ...v1, Signature: "!!!" }, pem)).toBe(false);
    expect(verifySnsSignature(v1, "not a pem")).toBe(false);
  });
  it("pins certificate/subscribe URLs to https sns.<region>.amazonaws.com", () => {
    expect(isSnsUrl(base.SigningCertURL, true)).toBe(true);
    expect(isSnsUrl("https://sns.cn-north-1.amazonaws.com.cn/x.pem", true)).toBe(true);
    for (const bad of ["http://sns.us-east-1.amazonaws.com/x.pem", "https://evil.com/x.pem", "https://sns.us-east-1.amazonaws.com.evil.com/x.pem", "https://sns.us-east-1.amazonaws.com@evil.com/x.pem", "https://sns.us-east-1.amazonaws.com:8443/x.pem", "https://sns.us-east-1.amazonaws.com/x.txt"]) expect(isSnsUrl(bad, true), bad).toBe(false);
    expect(isSnsUrl(42)).toBe(false);
  });
  it("validates message shape and freshness", () => {
    expect(parseSnsMessage({ ...base, Signature: "c2ln" })).not.toBeNull();
    expect(parseSnsMessage(base)).toBeNull(); // empty signature
    expect(parseSnsMessage({ ...base, Type: "Other" })).toBeNull();
    expect(parseSnsMessage({ Type: "Notification" })).toBeNull();
    const now = Date.parse(base.Timestamp);
    expect(snsTimestampFresh(base, now + 1000)).toBe(true);
    expect(snsTimestampFresh(base, now + 2 * 3_600_000)).toBe(false);
    expect(snsTimestampFresh(base, now - 10 * 60_000)).toBe(false); // from the future
  });
});

describe("input validation", () => {
  it("validates alert sources", () => {
    expect(validateSourceInput({ name: "Prom", kind: "alertmanager" }).ok).toBe(true);
    expect(validateSourceInput({ name: "", kind: "alertmanager" }).ok).toBe(false);
    expect(validateSourceInput({ name: "x", kind: "nagios" }).ok).toBe(false);
    expect(validateSourceInput({ name: "x", kind: "grafana", snsTopicArn: "arn:aws:sns:us-east-1:123456789012:t" }).ok).toBe(false);
    expect(validateSourceInput({ name: "x", kind: "aws_sns", snsTopicArn: "arn:aws:sns:us-east-1:123456789012:t" }).ok).toBe(true);
    expect(validateSourceInput({ name: "x", kind: "aws_sns", snsTopicArn: "bogus" }).ok).toBe(false);
  });
  it("validates ticket integrations, requiring https URLs and every credential on create", () => {
    const good = { kind: "jira", name: "J", config: { baseUrl: "https://acme.atlassian.net", projectKey: "OPS" }, credentials: { email: "a@b.c", apiToken: "t" } };
    expect(validateTicketInput(good).ok).toBe(true);
    expect(validateTicketInput({ ...good, config: { ...good.config, baseUrl: "http://acme.atlassian.net" } }).ok).toBe(false);
    expect(validateTicketInput({ ...good, config: { ...good.config, projectKey: "ops lower" } }).ok).toBe(false);
    expect(validateTicketInput({ ...good, credentials: { email: "a@b.c" } }).ok).toBe(false);
    expect(validateTicketInput({ ...good, minSeverity: "bad" }).ok).toBe(false);
    expect(validateTicketInput({ ...good, kind: "trello" }).ok).toBe(false);
    const update = validateTicketInput({ name: "J2", config: good.config }, { kind: "jira" });
    expect(update.ok && update.value.credentials).toBeNull(); // keep stored credentials
    expect(validateTicketInput({ kind: "github", name: "G", config: { repo: "acme/ops" }, credentials: { token: "ghp_x" } }).ok).toBe(true);
    expect(validateTicketInput({ kind: "github", name: "G", config: { repo: "not a repo" }, credentials: { token: "x" } }).ok).toBe(false);
  });
});

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };
function fakeHttp(responses: Array<{ status: number; body: unknown }>): { http: Http; calls: Call[] } {
  const calls: Call[] = [];
  let i = 0;
  const http: Http = async (url, init) => {
    calls.push({ url, ...init });
    const r = responses[Math.min(i, responses.length - 1)]; i += 1;
    return { status: r.status, bodyText: JSON.stringify(r.body) };
  };
  return { http, calls };
}

describe("ticketing", () => {
  it("ranks severities and backs off exponentially with a cap", () => {
    expect(severityRank("critical")).toBeGreaterThan(severityRank("warning"));
    expect([1, 2, 3, 20].map(backoffSeconds)).toEqual([30, 60, 120, 1800]);
  });

  it("Jira: creates with ADF + basic auth, then comments and transitions to Done", async () => {
    const cfg = { baseUrl: "https://acme.atlassian.net/", projectKey: "OPS" };
    const cred = { email: "a@b.c", apiToken: "tok" };
    const c = fakeHttp([{ status: 201, body: { id: "10001", key: "OPS-7" } }]);
    const ref = await createTicket("jira", c.http, cfg, cred, ctx);
    expect(ref).toEqual({ externalId: "10001", externalKey: "OPS-7", url: "https://acme.atlassian.net/browse/OPS-7" });
    expect(c.calls[0].url).toBe("https://acme.atlassian.net/rest/api/3/issue");
    expect(c.calls[0].headers.Authorization).toBe(`Basic ${Buffer.from("a@b.c:tok").toString("base64")}`);
    const sent = JSON.parse(c.calls[0].body as string).fields;
    expect(sent.project.key).toBe("OPS"); expect(sent.issuetype.name).toBe("Task"); expect(sent.summary).toContain("[CRITICAL]"); expect(sent.description.type).toBe("doc");

    const close = fakeHttp([{ status: 201, body: {} }, { status: 200, body: { transitions: [{ id: "11", name: "In Progress" }, { id: "31", name: "Done" }] } }, { status: 204, body: {} }]);
    await closeTicket("jira", close.http, cfg, cred, ref, ctx);
    expect(close.calls.map((x) => `${x.method} ${x.url.split("OPS-7")[1]}`)).toEqual(["POST /comment", "GET /transitions", "POST /transitions"]);
    expect(JSON.parse(close.calls[2].body as string)).toEqual({ transition: { id: "31" } });
  });

  it("Jira: fails loudly when no done transition exists, and surfaces API errors without secrets", async () => {
    const cfg = { baseUrl: "https://acme.atlassian.net", projectKey: "OPS" };
    const close = fakeHttp([{ status: 201, body: {} }, { status: 200, body: { transitions: [{ id: "11", name: "In Progress" }] } }]);
    await expect(closeTicket("jira", close.http, cfg, { email: "a", apiToken: "SECRET" }, { externalId: "1", externalKey: "OPS-1", url: "" }, ctx)).rejects.toThrow(/no transition/);
    const bad = fakeHttp([{ status: 401, body: { message: "bad credentials" } }]);
    const err = await createTicket("jira", bad.http, cfg, { email: "a", apiToken: "SECRET" }, ctx).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/HTTP 401/);
    expect((err as Error).message).not.toContain("SECRET");
  });

  it("GitHub: creates an issue, then comments and closes it", async () => {
    const cfg = { repo: "acme/ops", labels: "prod, sutra" };
    const cred = { token: "ghp_x" };
    const c = fakeHttp([{ status: 201, body: { number: 42, html_url: "https://github.com/acme/ops/issues/42" } }]);
    const ref = await createTicket("github", c.http, cfg, cred, ctx);
    expect(ref).toEqual({ externalId: "42", externalKey: "#42", url: "https://github.com/acme/ops/issues/42" });
    expect(c.calls[0].url).toBe("https://api.github.com/repos/acme/ops/issues");
    expect(c.calls[0].headers.Authorization).toBe("Bearer ghp_x");
    expect(JSON.parse(c.calls[0].body as string).labels).toEqual(["incident", "prod", "sutra"]);
    const close = fakeHttp([{ status: 201, body: {} }, { status: 200, body: {} }]);
    await closeTicket("github", close.http, cfg, cred, ref, ctx);
    expect(close.calls.map((x) => `${x.method} ${x.url.replace("https://api.github.com", "")}`)).toEqual(["POST /repos/acme/ops/issues/42/comments", "PATCH /repos/acme/ops/issues/42"]);
    expect(JSON.parse(close.calls[1].body as string)).toMatchObject({ state: "closed" });
  });

  it("Linear: issueCreate mutation with priority, close picks the completed state, GraphQL errors surface", async () => {
    const cfg = { teamId: "11111111-1111-1111-1111-111111111111" };
    const c = fakeHttp([{ status: 200, body: { data: { issueCreate: { success: true, issue: { id: "uuid-1", identifier: "OPS-12", url: "https://linear.app/acme/issue/OPS-12" } } } } }]);
    const ref = await createTicket("linear", c.http, cfg, { apiKey: "lin_api_x" }, ctx);
    expect(ref).toEqual({ externalId: "uuid-1", externalKey: "OPS-12", url: "https://linear.app/acme/issue/OPS-12" });
    expect(c.calls[0].headers.Authorization).toBe("lin_api_x");
    expect(JSON.parse(c.calls[0].body as string).variables.input).toMatchObject({ teamId: cfg.teamId, priority: 1 });
    const close = fakeHttp([
      { status: 200, body: { data: { commentCreate: { success: true } } } },
      { status: 200, body: { data: { team: { states: { nodes: [{ id: "s1", type: "started", name: "In Progress" }, { id: "s2", type: "completed", name: "Done" }] } } } } },
      { status: 200, body: { data: { issueUpdate: { success: true } } } },
    ]);
    await closeTicket("linear", close.http, cfg, { apiKey: "lin_api_x" }, ref, ctx);
    expect(JSON.parse(close.calls[2].body as string).variables).toEqual({ id: "uuid-1", input: { stateId: "s2" } });
    const bad = fakeHttp([{ status: 200, body: { errors: [{ message: "Team not found" }] } }]);
    await expect(createTicket("linear", bad.http, cfg, { apiKey: "k" }, ctx)).rejects.toThrow(/Team not found/);
  });

  it("ServiceNow: creates an incident with urgency and resolves it with close notes", async () => {
    const cfg = { instanceUrl: "https://dev1.service-now.com" };
    const cred = { username: "u", password: "p" };
    const c = fakeHttp([{ status: 201, body: { result: { sys_id: "abc", number: "INC001" } } }]);
    const ref = await createTicket("servicenow", c.http, cfg, cred, ctx);
    expect(ref.externalKey).toBe("INC001");
    expect(ref.url).toBe("https://dev1.service-now.com/nav_to.do?uri=incident.do%3Fsys_id%3Dabc");
    expect(JSON.parse(c.calls[0].body as string)).toMatchObject({ urgency: "1", impact: "1" });
    const close = fakeHttp([{ status: 200, body: {} }]);
    await closeTicket("servicenow", close.http, cfg, cred, ref, ctx);
    expect(close.calls[0]).toMatchObject({ method: "PATCH", url: "https://dev1.service-now.com/api/now/table/incident/abc" });
    expect(JSON.parse(close.calls[0].body as string)).toMatchObject({ state: "6", close_code: "Solved (Permanently)" });
  });

  it("test connection is read-only (GET, or a GraphQL query) for every vendor", async () => {
    const jira = fakeHttp([{ status: 200, body: { displayName: "Ann" } }, { status: 200, body: {} }]);
    expect(await testConnection("jira", jira.http, { baseUrl: "https://a.atlassian.net", projectKey: "OPS" }, { email: "a", apiToken: "t" })).toContain("Ann");
    expect(jira.calls.every((x) => x.method === "GET")).toBe(true);
    const gh = fakeHttp([{ status: 200, body: { full_name: "acme/ops", has_issues: true, permissions: { push: true } } }]);
    expect(await testConnection("github", gh.http, { repo: "acme/ops" }, { token: "t" })).toContain("acme/ops");
    const gh2 = fakeHttp([{ status: 200, body: { full_name: "acme/ops", has_issues: false } }]);
    await expect(testConnection("github", gh2.http, { repo: "acme/ops" }, { token: "t" })).rejects.toThrow(/disabled/);
    const sn = fakeHttp([{ status: 401, body: { error: { message: "User Not Authenticated" } } }]);
    await expect(testConnection("servicenow", sn.http, { instanceUrl: "https://d.service-now.com" }, { username: "u", password: "p" })).rejects.toThrow(/HTTP 401/);
  });
});
