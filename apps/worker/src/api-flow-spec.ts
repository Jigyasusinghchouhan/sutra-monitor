// Shared, dependency-free definition of the "api_flow" (multi-step API check) config. Imported by the worker
// (execution) and by src/lib (save-time validation), so the two can never disagree about limits or syntax.

export const API_FLOW_LIMITS = {
  maxSteps: 10, maxHeaders: 20, maxAssertions: 20, maxExtractions: 10,
  maxBody: 10_000, maxUrl: 2048, maxHeaderValue: 2048, maxPattern: 300,
  minTimeoutMs: 1_000, maxTimeoutMs: 30_000, defaultTimeoutMs: 10_000,
  /** Overall wall-clock budget for one run of the whole flow. */
  totalBudgetMs: 90_000,
} as const;

export const API_FLOW_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] as const;
export const VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,49}$/;
export const VAR_REF_SOURCE = "\\{\\{\\s*([A-Za-z_][A-Za-z0-9_]*)\\s*\\}\\}";

export type PathToken = string | number;

/** Parses "data.items[0].name" / "$.data.items[0]" into tokens; "" or "$" is the document root. Returns null if malformed. */
export function parseJsonPath(path: string): PathToken[] | null {
  let rest = path.trim();
  if (rest.startsWith("$")) rest = rest.slice(1);
  if (rest.startsWith(".")) rest = rest.slice(1);
  if (rest === "") return [];
  const tokens: PathToken[] = [];
  const re = /^(?:\.?([A-Za-z0-9_-]+)|\[(\d{1,6})\])/;
  while (rest.length > 0) {
    const m = re.exec(rest);
    if (!m) return null;
    tokens.push(m[1] !== undefined ? m[1] : Number(m[2]));
    rest = rest.slice(m[0].length);
  }
  return tokens;
}

export type ApiFlowHeader = { name: string; value?: string; secret?: boolean; valueCiphertext?: string };

export type ApiFlowAssertion =
  | { type: "status"; value: string }                                   // "200", "200-299,301"
  | { type: "json_path"; path: string; op: "equals" | "contains" | "exists" | "not_exists"; value?: string }
  | { type: "response_time"; maxMs: number }
  | { type: "header"; name: string; value?: string }                    // present; with value: header contains it
  | { type: "body_regex"; pattern: string };

export type ApiFlowExtraction =
  | { name: string; source: "json_path"; path: string }
  | { name: string; source: "regex"; pattern: string };                 // first capture group, else whole match

export type ApiFlowStep = {
  name: string; method: string; url: string; headers: ApiFlowHeader[]; body?: string;
  assertions: ApiFlowAssertion[]; extractions: ApiFlowExtraction[];
  timeoutMs: number; followRedirects: boolean;
};

/** Per-step record stored in check_results.detail.steps. */
export type ApiFlowStepResult = {
  index: number; name: string; method: string; url: string;
  status: "ok" | "fail" | "skipped"; statusCode?: number; durationMs?: number; error?: string;
  assertions: Array<{ description: string; ok: boolean; message?: string }>;
  extracted?: string[];
};
