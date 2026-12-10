// Pure form <-> API payload mapping for the API flow builder (no server-only imports: used by a client component).

export type FormHeader = { name: string; value: string; secret: boolean; hasValue: boolean };
export type FormAssertion = { type: "status" | "json_path" | "response_time" | "header" | "body_regex"; path: string; op: "equals" | "contains" | "exists" | "not_exists"; value: string; name: string; maxMs: string; pattern: string };
export type FormExtraction = { name: string; source: "json_path" | "regex"; path: string; pattern: string };
export type FormStep = { name: string; method: string; url: string; headers: FormHeader[]; body: string; assertions: FormAssertion[]; extractions: FormExtraction[]; timeoutMs: string };
export type ApiFlowForm = { name: string; intervalSec: string; failureThreshold: string; steps: FormStep[] };

export const ASSERTION_LABELS: Record<FormAssertion["type"], string> = {
  status: "Status code", json_path: "JSON path", response_time: "Response time (ms)", header: "Header", body_regex: "Body matches regex",
};

export const emptyAssertion = (type: FormAssertion["type"] = "status"): FormAssertion => ({ type, path: "", op: "equals", value: type === "status" ? "200" : "", name: "", maxMs: "1000", pattern: "" });
export const emptyExtraction = (): FormExtraction => ({ name: "", source: "json_path", path: "", pattern: "" });
export const emptyStep = (): FormStep => ({ name: "", method: "GET", url: "", headers: [], body: "", assertions: [emptyAssertion()], extractions: [], timeoutMs: "10000" });
export const EMPTY_API_FLOW_FORM = (): ApiFlowForm => ({ name: "", intervalSec: "300", failureThreshold: "2", steps: [emptyStep()] });

function assertionBody(a: FormAssertion): Record<string, unknown> {
  switch (a.type) {
    case "status": return { type: "status", value: a.value.trim() };
    case "response_time": return { type: "response_time", maxMs: Number(a.maxMs) };
    case "header": return { type: "header", name: a.name.trim(), ...(a.value.trim() ? { value: a.value } : {}) };
    case "body_regex": return { type: "body_regex", pattern: a.pattern };
    case "json_path": return { type: "json_path", path: a.path.trim(), op: a.op, ...(a.op === "equals" || a.op === "contains" ? { value: a.value } : {}) };
  }
}

export function buildStepsConfig(form: ApiFlowForm): Record<string, unknown> {
  return {
    steps: form.steps.map((s) => ({
      name: s.name.trim(), method: s.method, url: s.url.trim(),
      headers: s.headers.filter((h) => h.name.trim()).map((h) => ({ name: h.name.trim(), value: h.value, secret: h.secret })),
      ...(s.body ? { body: s.body } : {}),
      assertions: s.assertions.map(assertionBody),
      extractions: s.extractions.map((e) => (e.source === "json_path" ? { name: e.name.trim(), source: "json_path", path: e.path.trim() } : { name: e.name.trim(), source: "regex", pattern: e.pattern })),
      timeoutMs: Number(s.timeoutMs),
    })),
  };
}

export function buildApiFlowBody(form: ApiFlowForm): { body?: Record<string, unknown>; error?: string } {
  const name = form.name.trim();
  if (!name) return { error: "Give the flow a name." };
  const intervalSec = Number(form.intervalSec);
  const failureThreshold = Number(form.failureThreshold);
  if (!Number.isInteger(intervalSec) || intervalSec < 30) return { error: "Run interval must be at least 30 seconds." };
  if (!Number.isInteger(failureThreshold) || failureThreshold < 1) return { error: "Failures before alerting must be at least 1." };
  if (form.steps.length === 0) return { error: "Add at least one step." };
  for (const [i, s] of form.steps.entries()) {
    if (!s.name.trim()) return { error: `Step ${i + 1} needs a name.` };
    if (!s.url.trim()) return { error: `Step ${i + 1} needs a URL.` };
    if (!Number.isInteger(Number(s.timeoutMs))) return { error: `Step ${i + 1}: timeout must be a number of milliseconds.` };
  }
  return { body: { checkType: "api_flow", name, serverId: null, intervalSec, failureThreshold, config: buildStepsConfig(form) } };
}

/** Rebuilds the editable form from a stored (scrubbed) config. Secret header values are never present: blank = keep. */
export function configToForm(name: string, intervalSec: number, failureThreshold: number, config: Record<string, unknown>): ApiFlowForm {
  const rawSteps = Array.isArray(config.steps) ? (config.steps as Array<Record<string, unknown>>) : [];
  return {
    name, intervalSec: String(intervalSec), failureThreshold: String(failureThreshold),
    steps: rawSteps.map((s) => ({
      name: String(s.name ?? ""), method: String(s.method ?? "GET"), url: String(s.url ?? ""), body: typeof s.body === "string" ? s.body : "", timeoutMs: String(s.timeoutMs ?? 10000),
      headers: (Array.isArray(s.headers) ? (s.headers as Array<Record<string, unknown>>) : []).map((h) => ({
        name: String(h.name ?? ""), value: h.secret ? "" : String(h.value ?? ""), secret: h.secret === true, hasValue: h.secret === true && h.hasValue === true,
      })),
      assertions: (Array.isArray(s.assertions) ? (s.assertions as Array<Record<string, unknown>>) : []).map((a) => ({
        ...emptyAssertion(a.type as FormAssertion["type"]), path: String(a.path ?? ""), op: (a.op as FormAssertion["op"]) ?? "equals",
        value: a.value === undefined ? "" : String(a.value), name: String(a.name ?? ""), maxMs: a.maxMs === undefined ? "1000" : String(a.maxMs), pattern: String(a.pattern ?? ""),
      })),
      extractions: (Array.isArray(s.extractions) ? (s.extractions as Array<Record<string, unknown>>) : []).map((e) => ({
        name: String(e.name ?? ""), source: e.source === "regex" ? "regex" : "json_path", path: String(e.path ?? ""), pattern: String(e.pattern ?? ""),
      })),
    })),
  };
}

/** Shape of check_results.detail written by the worker for api_flow checks. */
export type FlowStepDetail = {
  index: number; name: string; method: string; url: string; status: "ok" | "fail" | "skipped"; statusCode?: number; durationMs?: number; error?: string;
  assertions: Array<{ description: string; ok: boolean; message?: string }>; extracted?: string[];
};

export function parseFlowDetail(detail: unknown): FlowStepDetail[] | null {
  if (!detail || typeof detail !== "object") return null;
  const steps = (detail as { steps?: unknown }).steps;
  if (!Array.isArray(steps)) return null;
  return steps.filter((s): s is FlowStepDetail => !!s && typeof s === "object" && typeof (s as FlowStepDetail).name === "string" && Array.isArray((s as FlowStepDetail).assertions));
}
