import type { Check } from "./incidents.js";
import type { ProbeResult } from "./extra-probes.js";
import { decryptSecret } from "./secrets.js";
import { safeFetch } from "./safe-fetch.js";
import {
  API_FLOW_LIMITS, VAR_REF_SOURCE, parseJsonPath,
  type ApiFlowAssertion, type ApiFlowExtraction, type ApiFlowStep, type ApiFlowStepResult, type PathToken,
} from "./api-flow-spec.js";

// Synthetic multi-step API check. Steps run in order; each may assert on its response and extract values into
// {{variables}} for later steps. Every request goes through safeFetch (SSRF guard, redirect validation, size cap).

type Vars = Record<string, string>;
type Subst = { ok: true; value: string } | { ok: false; error: string };

/** Replaces {{name}} with the variable's value; an undefined variable is an error (never silently empty). */
export function substitute(template: string, vars: Vars): Subst {
  const re = new RegExp(VAR_REF_SOURCE, "g");
  let missing: string | null = null;
  const value = template.replace(re, (_m, name: string) => {
    if (Object.prototype.hasOwnProperty.call(vars, name)) return vars[name];
    missing ??= name;
    return "";
  });
  return missing ? { ok: false, error: `variable {{${missing}}} is not defined (extract it in an earlier step)` } : { ok: true, value };
}

export function getByTokens(root: unknown, tokens: PathToken[]): { found: boolean; value?: unknown } {
  let cur = root;
  for (const t of tokens) {
    if (cur === null || typeof cur !== "object") return { found: false };
    if (typeof t === "number") { if (!Array.isArray(cur) || t >= cur.length) return { found: false }; cur = cur[t]; }
    else {
      if (Array.isArray(cur) || !Object.prototype.hasOwnProperty.call(cur, t)) return { found: false };
      cur = (cur as Record<string, unknown>)[t];
    }
  }
  return { found: true, value: cur };
}

export function getJsonPath(root: unknown, path: string): { found: boolean; value?: unknown } {
  const tokens = parseJsonPath(path);
  return tokens ? getByTokens(root, tokens) : { found: false };
}

export function stringifyValue(v: unknown): string {
  if (typeof v === "string") return v;
  if (v === undefined) return "";
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}

const clip = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n)}...` : s);

/** Does `code` satisfy a spec like "200-299,301"? */
export function statusMatches(spec: string, code: number): boolean {
  return spec.split(",").some((part) => {
    const [a, b] = part.trim().split("-").map(Number);
    return Number.isFinite(a) && (b === undefined ? code === a : code >= a && code <= b);
  });
}

export type StepResponse = { status: number; headers: Record<string, string>; bodyText: string; durationMs: number };
export type AssertionOutcome = { description: string; ok: boolean; message?: string };

const REGEX_BODY_CAP = 262_144; // bound the work an operator-supplied regex can do

function safeRegex(pattern: string): RegExp | null {
  try { return new RegExp(pattern); } catch { return null; }
}

function parseBody(body: string): { ok: true; value: unknown } | { ok: false } {
  try { return { ok: true, value: JSON.parse(body) }; } catch { return { ok: false }; }
}

/** Evaluates one assertion against a response. `vars` resolves {{x}} inside expected values. */
export function evaluateAssertion(a: ApiFlowAssertion, res: StepResponse, vars: Vars = {}): AssertionOutcome {
  const sub = (s: string) => substitute(s, vars);
  switch (a.type) {
    case "status": {
      const description = `status is ${a.value}`;
      return statusMatches(a.value, res.status) ? { description, ok: true } : { description, ok: false, message: `got HTTP ${res.status}` };
    }
    case "response_time": {
      const description = `response time under ${a.maxMs} ms`;
      return res.durationMs <= a.maxMs ? { description, ok: true } : { description, ok: false, message: `took ${res.durationMs} ms` };
    }
    case "header": {
      const want = a.value === undefined || a.value === "" ? null : sub(a.value);
      const description = want && want.ok ? `header ${a.name} contains "${clip(want.value, 40)}"` : `header ${a.name} is present`;
      if (want && !want.ok) return { description, ok: false, message: want.error };
      const actual = res.headers[a.name.toLowerCase()];
      if (actual === undefined) return { description, ok: false, message: "header is missing" };
      if (want && want.ok && !actual.toLowerCase().includes(want.value.toLowerCase())) return { description, ok: false, message: `value was "${clip(actual, 60)}"` };
      return { description, ok: true };
    }
    case "body_regex": {
      const description = `body matches /${clip(a.pattern, 60)}/`;
      const re = safeRegex(a.pattern);
      if (!re) return { description, ok: false, message: "invalid regular expression" };
      return re.test(res.bodyText.slice(0, REGEX_BODY_CAP)) ? { description, ok: true } : { description, ok: false, message: "no match in response body" };
    }
    case "json_path": {
      const description = a.op === "exists" || a.op === "not_exists" ? `${a.path} ${a.op === "exists" ? "exists" : "does not exist"}`
        : `${a.path} ${a.op === "equals" ? "equals" : "contains"} "${clip(a.value ?? "", 40)}"`;
      const parsed = parseBody(res.bodyText);
      if (!parsed.ok) return { description, ok: false, message: "response body is not valid JSON" };
      const hit = getJsonPath(parsed.value, a.path);
      if (a.op === "exists") return hit.found ? { description, ok: true } : { description, ok: false, message: "path not found" };
      if (a.op === "not_exists") return hit.found ? { description, ok: false, message: "path exists" } : { description, ok: true };
      if (!hit.found) return { description, ok: false, message: "path not found" };
      const want = sub(a.value ?? "");
      if (!want.ok) return { description, ok: false, message: want.error };
      const v = hit.value;
      if (a.op === "equals") {
        const actual = stringifyValue(v);
        return actual === want.value ? { description, ok: true } : { description, ok: false, message: `value was "${clip(actual)}"` };
      }
      const contains = Array.isArray(v) ? v.some((x) => stringifyValue(x) === want.value)
        : stringifyValue(v).includes(want.value);
      return contains ? { description, ok: true } : { description, ok: false, message: `value was "${clip(stringifyValue(v))}"` };
    }
  }
}

/** Pulls one value out of a response for use as a later {{variable}}. */
export function runExtraction(e: ApiFlowExtraction, res: StepResponse): { ok: true; value: string } | { ok: false; error: string } {
  if (e.source === "json_path") {
    const parsed = parseBody(res.bodyText);
    if (!parsed.ok) return { ok: false, error: `cannot extract ${e.name}: response body is not valid JSON` };
    const hit = getJsonPath(parsed.value, e.path);
    if (!hit.found || hit.value === null || hit.value === undefined) return { ok: false, error: `cannot extract ${e.name}: path ${e.path} not found` };
    return { ok: true, value: stringifyValue(hit.value) };
  }
  const re = safeRegex(e.pattern);
  if (!re) return { ok: false, error: `cannot extract ${e.name}: invalid regular expression` };
  const m = re.exec(res.bodyText.slice(0, REGEX_BODY_CAP));
  if (!m) return { ok: false, error: `cannot extract ${e.name}: pattern did not match` };
  return { ok: true, value: m[1] !== undefined ? m[1] : m[0] };
}

export type StepRequest = { method: string; url: string; headers: Record<string, string>; body?: string; timeoutMs: number; followRedirects: boolean };
export type FlowDeps = { send: (req: StepRequest) => Promise<StepResponse>; now?: () => number };
export type FlowResult = { ok: boolean; totalMs: number; steps: ApiFlowStepResult[]; failedStep?: number; error?: string; variables: string[] };

/** URL shown in results: no query string or credentials (they may carry tokens). */
export function displayUrl(url: string): string {
  try { const u = new URL(url); return `${u.origin}${u.pathname}${u.search ? "?..." : ""}`; } catch { return clip(url.split("?")[0], 200); }
}

export async function runApiFlow(steps: ApiFlowStep[], deps: FlowDeps, secretHeader: (h: { valueCiphertext?: string }) => string = () => ""): Promise<FlowResult> {
  const now = deps.now ?? Date.now;
  const started = now();
  const vars: Vars = {};
  const results: ApiFlowStepResult[] = steps.map((s, i) => ({ index: i + 1, name: s.name, method: s.method, url: displayUrl(s.url), status: "skipped" as const, assertions: [] }));
  const finish = (failedIdx: number | null, error?: string): FlowResult => ({
    ok: failedIdx === null, totalMs: now() - started, steps: results,
    ...(failedIdx === null ? {} : { failedStep: failedIdx + 1, error }), variables: Object.keys(vars),
  });

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    const r = results[i];
    const label = `Step ${i + 1} "${step.name}"`;
    const failStep = (message: string) => { r.status = "fail"; r.error = message; return finish(i, `${label}: ${message}`); };

    const url = substitute(step.url, vars);
    if (!url.ok) return failStep(`URL: ${url.error}`);
    const headers: Record<string, string> = {};
    for (const h of step.headers) {
      const raw = h.secret ? secretHeader(h) : h.value ?? "";
      const v = substitute(raw, vars);
      if (!v.ok) return failStep(`header ${h.name}: ${v.error}`);
      headers[h.name] = v.value;
    }
    let body: string | undefined;
    if (step.body) {
      const b = substitute(step.body, vars);
      if (!b.ok) return failStep(`body: ${b.error}`);
      body = b.value;
    }
    r.url = displayUrl(url.value);

    const remaining = API_FLOW_LIMITS.totalBudgetMs - (now() - started);
    if (remaining < API_FLOW_LIMITS.minTimeoutMs) return failStep("overall time budget for the flow was exhausted");

    let res: StepResponse;
    const t0 = now();
    try {
      res = await deps.send({ method: step.method, url: url.value, headers, body, timeoutMs: Math.min(step.timeoutMs, remaining), followRedirects: step.followRedirects });
    } catch (error) {
      r.durationMs = now() - t0;
      return failStep(`request failed: ${error instanceof Error ? error.message : "unknown error"}`);
    }
    r.statusCode = res.status;
    r.durationMs = res.durationMs;

    // With no explicit status assertion a step must at least not return an HTTP error.
    const assertions: ApiFlowAssertion[] = step.assertions.some((a) => a.type === "status") ? step.assertions : [{ type: "status", value: "200-399" }, ...step.assertions];
    let firstFailure: string | null = null;
    for (const a of assertions) {
      const outcome = evaluateAssertion(a, res, vars);
      r.assertions.push(outcome);
      if (!outcome.ok && !firstFailure) firstFailure = `assertion failed: ${outcome.description}${outcome.message ? ` (${outcome.message})` : ""}`;
    }
    if (firstFailure) return failStep(firstFailure);

    const extracted: string[] = [];
    for (const e of step.extractions) {
      const out = runExtraction(e, res);
      if (!out.ok) return failStep(out.error);
      vars[e.name] = out.value;
      extracted.push(e.name);
    }
    if (extracted.length) r.extracted = extracted;
    r.status = "ok";
  }
  return finish(null);
}

/** Worker entry point: decrypts secret headers and sends each step through the SSRF-guarded fetch. */
export async function apiFlowProbe(check: Check): Promise<ProbeResult> {
  const steps = check.config.steps as ApiFlowStep[] | undefined;
  if (!Array.isArray(steps) || steps.length === 0) return { status: "fail", detail: { error: "API flow has no steps" } };
  const result = await runApiFlow(steps, {
    send: async (req) => {
      const t0 = Date.now();
      const response = await safeFetch(req.url, { method: req.method, headers: req.headers, body: req.body, followRedirects: req.followRedirects, timeoutMs: req.timeoutMs, readBody: true });
      return { status: response.status, headers: response.headers, bodyText: response.bodyText, durationMs: Date.now() - t0 };
    },
  }, (h) => decryptSecret(h.valueCiphertext ?? null) ?? "");
  return {
    status: result.ok ? "ok" : "fail", latencyMs: result.totalMs,
    detail: { steps: result.steps, stepCount: result.steps.length, ...(result.ok ? {} : { failedStep: result.failedStep, error: result.error }), variables: result.variables },
  };
}
