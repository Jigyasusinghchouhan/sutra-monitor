import { API_FLOW_LIMITS, API_FLOW_METHODS, VAR_NAME_RE, VAR_REF_SOURCE, parseJsonPath } from "../../apps/worker/src/api-flow-spec";
import type { ApiFlowAssertion, ApiFlowExtraction, ApiFlowHeader, ApiFlowStep } from "../../apps/worker/src/api-flow-spec";
import { validateResolvedTarget, validateTargetUrl } from "../../apps/worker/src/net-guard";
import { encryptSecret } from "./secrets";

/** Server-side validation + normalisation of an api_flow check config. Secret header values are encrypted here. */

type Result = { ok: true; config: Record<string, unknown> } | { ok: false; error: string };
const fail = (error: string): Result => ({ ok: false, error });

const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/;
const FORBIDDEN_HEADERS = new Set(["host", "content-length", "transfer-encoding", "connection", "upgrade", "te", "trailer", "proxy-authorization", "proxy-connection", "keep-alive"]);
const STATUS_SPEC_RE = /^\d{3}(-\d{3})?(\s*,\s*\d{3}(-\d{3})?)*$/;
const L = API_FLOW_LIMITS;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.length <= max ? v : null);
const varRefs = (s: string) => [...s.matchAll(new RegExp(VAR_REF_SOURCE, "g"))].map((m) => m[1]);

/** Public: scrub stored ciphertexts before a config is sent to the browser. */
export function scrubApiFlowConfig(config: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(config.steps)) return config;
  const steps = (config.steps as ApiFlowStep[]).map((s) => ({
    ...s,
    headers: (s.headers ?? []).map((h) => (h.secret ? { name: h.name, secret: true, hasValue: Boolean(h.valueCiphertext) } : h)),
  }));
  return { ...config, steps };
}

function validateHeaders(raw: unknown, label: string, existing: ApiFlowHeader[] | undefined): { ok: true; headers: ApiFlowHeader[] } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, headers: [] };
  if (!Array.isArray(raw)) return { ok: false, error: `${label}: headers must be a list.` };
  if (raw.length > L.maxHeaders) return { ok: false, error: `${label}: at most ${L.maxHeaders} headers.` };
  const headers: ApiFlowHeader[] = [];
  const seen = new Set<string>();
  for (const h of raw) {
    if (!isObj(h)) return { ok: false, error: `${label}: invalid header.` };
    const name = typeof h.name === "string" ? h.name.trim() : "";
    if (!HEADER_NAME_RE.test(name) || FORBIDDEN_HEADERS.has(name.toLowerCase())) return { ok: false, error: `${label}: header "${name.slice(0, 40)}" is not allowed.` };
    if (seen.has(name.toLowerCase())) return { ok: false, error: `${label}: duplicate header "${name}".` };
    seen.add(name.toLowerCase());
    const value = h.value === undefined || h.value === null ? "" : str(h.value, L.maxHeaderValue);
    if (value === null || /[\r\n\0]/.test(value)) return { ok: false, error: `${label}: invalid value for header "${name}".` };
    if (h.secret === true) {
      if (value) headers.push({ name, secret: true, valueCiphertext: encryptSecret(value) ?? undefined });
      else {
        // Blank secret = keep the stored one (the client never sees ciphertext).
        const prev = existing?.find((e) => e.secret && e.name.toLowerCase() === name.toLowerCase());
        if (!prev?.valueCiphertext) return { ok: false, error: `${label}: secret header "${name}" needs a value.` };
        headers.push({ name, secret: true, valueCiphertext: prev.valueCiphertext });
      }
    } else {
      headers.push({ name, value });
    }
  }
  return { ok: true, headers };
}

function validateAssertion(a: unknown): ApiFlowAssertion | string {
  if (!isObj(a)) return "invalid assertion";
  switch (a.type) {
    case "status": {
      const v = typeof a.value === "string" || typeof a.value === "number" ? String(a.value).trim() : "";
      return STATUS_SPEC_RE.test(v) ? { type: "status", value: v } : "status must look like 200 or 200-299,301";
    }
    case "response_time": {
      const maxMs = Number(a.maxMs);
      return Number.isInteger(maxMs) && maxMs >= 1 && maxMs <= 120_000 ? { type: "response_time", maxMs } : "response time limit must be 1-120000 ms";
    }
    case "header": {
      const name = typeof a.name === "string" ? a.name.trim() : "";
      if (!HEADER_NAME_RE.test(name)) return "invalid header name in assertion";
      const value = a.value === undefined || a.value === "" ? undefined : str(a.value, 500);
      if (value === null) return "header assertion value is limited to 500 characters";
      return value === undefined ? { type: "header", name } : { type: "header", name, value };
    }
    case "body_regex": {
      const pattern = str(a.pattern, L.maxPattern);
      if (!pattern) return "body regex is required (max 300 characters)";
      try { new RegExp(pattern); } catch { return "body regex is not a valid regular expression"; }
      return { type: "body_regex", pattern };
    }
    case "json_path": {
      const path = typeof a.path === "string" ? a.path.trim() : "";
      if (!path || path.length > 200 || !parseJsonPath(path)) return "invalid JSON path (use data.items[0].name)";
      const op = a.op;
      if (op === "exists" || op === "not_exists") return { type: "json_path", path, op };
      if (op !== "equals" && op !== "contains") return "JSON path operator must be equals, contains, exists or not_exists";
      const value = a.value === undefined ? "" : str(a.value, 500);
      if (value === null) return "expected JSON value is limited to 500 characters";
      return { type: "json_path", path, op, value };
    }
    default: return "unknown assertion type";
  }
}

function validateExtraction(e: unknown): ApiFlowExtraction | string {
  if (!isObj(e)) return "invalid extraction";
  const name = typeof e.name === "string" ? e.name.trim() : "";
  if (!VAR_NAME_RE.test(name)) return "variable names use letters, digits and _ (not starting with a digit)";
  if (e.source === "json_path") {
    const path = typeof e.path === "string" ? e.path.trim() : "";
    if (!path || path.length > 200 || !parseJsonPath(path)) return `invalid JSON path for variable ${name}`;
    return { name, source: "json_path", path };
  }
  if (e.source === "regex") {
    const pattern = str(e.pattern, L.maxPattern);
    if (!pattern) return `regex for variable ${name} is required (max 300 characters)`;
    try { new RegExp(pattern); } catch { return `regex for variable ${name} is not valid`; }
    return { name, source: "regex", pattern };
  }
  return `extraction ${name}: source must be json_path or regex`;
}

export async function validateApiFlowConfig(input: Record<string, unknown>, existing?: Record<string, unknown> | null): Promise<Result> {
  const rawSteps = input.steps;
  if (!Array.isArray(rawSteps) || rawSteps.length < 1) return fail("Add at least one step.");
  if (rawSteps.length > L.maxSteps) return fail(`At most ${L.maxSteps} steps are allowed.`);
  const prevSteps = Array.isArray(existing?.steps) ? (existing!.steps as ApiFlowStep[]) : [];
  const steps: ApiFlowStep[] = [];
  const defined = new Set<string>();

  for (let i = 0; i < rawSteps.length; i += 1) {
    const s = rawSteps[i];
    const label = `Step ${i + 1}`;
    if (!isObj(s)) return fail(`${label}: invalid step.`);
    const name = typeof s.name === "string" && s.name.trim() ? s.name.trim() : "";
    if (!name || name.length > 80) return fail(`${label}: a name (max 80 characters) is required.`);
    const method = s.method === undefined ? "GET" : String(s.method).toUpperCase();
    if (!(API_FLOW_METHODS as readonly string[]).includes(method)) return fail(`${label}: unsupported HTTP method.`);

    const url = str(s.url, L.maxUrl)?.trim();
    if (!url) return fail(`${label}: a URL is required.`);
    // Variables can sit anywhere in the URL, so validate a placeholder-substituted copy; the worker re-validates the real one.
    const probeUrl = url.replace(new RegExp(VAR_REF_SOURCE, "g"), "x");
    const target = validateTargetUrl(probeUrl);
    if (!target.ok) return fail(`${label}: ${target.error}`);
    const hostHasVar = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*\{\{/i.test(url);
    if (!hostHasVar) {
      const resolved = await validateResolvedTarget(target.url.hostname);
      if (!resolved.ok) return fail(`${label}: ${resolved.error}`);
    }

    const h = validateHeaders(s.headers, label, prevSteps[i]?.headers);
    if (!h.ok) return fail(h.error);

    let body: string | undefined;
    if (s.body !== undefined && s.body !== "") {
      const b = str(s.body, L.maxBody);
      if (b === null) return fail(`${label}: request body is limited to ${L.maxBody} characters.`);
      body = b;
    }

    const rawAssertions = s.assertions === undefined ? [] : s.assertions;
    if (!Array.isArray(rawAssertions) || rawAssertions.length > L.maxAssertions) return fail(`${label}: at most ${L.maxAssertions} assertions.`);
    const assertions: ApiFlowAssertion[] = [];
    for (const a of rawAssertions) {
      const v = validateAssertion(a);
      if (typeof v === "string") return fail(`${label}: ${v}.`);
      assertions.push(v);
    }

    const rawExtractions = s.extractions === undefined ? [] : s.extractions;
    if (!Array.isArray(rawExtractions) || rawExtractions.length > L.maxExtractions) return fail(`${label}: at most ${L.maxExtractions} extractions.`);
    const extractions: ApiFlowExtraction[] = [];
    for (const e of rawExtractions) {
      const v = validateExtraction(e);
      if (typeof v === "string") return fail(`${label}: ${v}.`);
      extractions.push(v);
    }

    const timeoutMs = s.timeoutMs === undefined ? L.defaultTimeoutMs : Number(s.timeoutMs);
    if (!Number.isInteger(timeoutMs) || timeoutMs < L.minTimeoutMs || timeoutMs > L.maxTimeoutMs) return fail(`${label}: timeout must be between ${L.minTimeoutMs} and ${L.maxTimeoutMs} ms.`);

    // Every {{variable}} used must be extracted by an EARLIER step: catch typos at save time, not at 3 a.m.
    const used = [url, body ?? "", ...h.headers.filter((x) => !x.secret).map((x) => x.value ?? ""),
      ...assertions.flatMap((a) => ("value" in a && typeof a.value === "string" ? [a.value] : []))].flatMap(varRefs);
    const missing = used.find((v) => !defined.has(v));
    if (missing) return fail(`${label}: variable {{${missing}}} is not extracted by an earlier step.`);
    for (const e of extractions) defined.add(e.name);

    steps.push({ name, method, url, headers: h.headers, ...(body !== undefined ? { body } : {}), assertions, extractions, timeoutMs, followRedirects: s.followRedirects !== false });
  }
  return { ok: true, config: { steps } };
}
