import { beforeAll, describe, expect, it } from "vitest";
import {
  displayUrl, evaluateAssertion, getJsonPath, runApiFlow, runExtraction, statusMatches, substitute,
  type StepRequest, type StepResponse,
} from "../apps/worker/src/api-flow";
import { parseJsonPath, type ApiFlowStep } from "../apps/worker/src/api-flow-spec";
import { validateCheckConfig } from "../src/lib/check-validation";
import { scrubApiFlowConfig } from "../src/lib/api-flow-config";
import { buildApiFlowBody, configToForm, EMPTY_API_FLOW_FORM, parseFlowDetail } from "../src/lib/api-flow-form";

const res = (over: Partial<StepResponse> = {}): StepResponse => ({ status: 200, headers: { "content-type": "application/json" }, bodyText: "{}", durationMs: 50, ...over });
const json = (v: unknown, over: Partial<StepResponse> = {}) => res({ bodyText: JSON.stringify(v), ...over });

describe("substitute", () => {
  it("replaces variables, tolerating inner spaces", () => {
    expect(substitute("a/{{id}}/b/{{ tok }}", { id: "7", tok: "x" })).toEqual({ ok: true, value: "a/7/b/x" });
  });
  it("leaves text without placeholders alone and does not re-expand values", () => {
    expect(substitute("plain", {})).toEqual({ ok: true, value: "plain" });
    expect(substitute("{{a}}", { a: "{{b}}", b: "no" })).toEqual({ ok: true, value: "{{b}}" });
  });
  it("fails loudly on an undefined variable", () => {
    const r = substitute("x{{missing}}", {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("{{missing}}");
  });
  it("does not treat prototype keys as defined", () => {
    expect(substitute("{{constructor}}", {}).ok).toBe(false);
  });
});

describe("JSON path", () => {
  const doc = { data: { items: [{ id: 1, name: "a" }, { id: 2, name: "b" }], "x-y": true, nothing: null }, list: [[1, 2], [3]] };
  it("parses dotted, bracket and $-prefixed paths", () => {
    expect(parseJsonPath("data.items[0].name")).toEqual(["data", "items", 0, "name"]);
    expect(parseJsonPath("$.data.items[1]")).toEqual(["data", "items", 1]);
    expect(parseJsonPath("list[1][0]")).toEqual(["list", 1, 0]);
    expect(parseJsonPath("$")).toEqual([]);
  });
  it.each(["a..b", "a[", "a[x]", "a b", "a.[0]x", "a;b"])("rejects %j", (p) => expect(parseJsonPath(p)).toBeNull());
  it("resolves values and reports missing paths", () => {
    expect(getJsonPath(doc, "data.items[1].name")).toEqual({ found: true, value: "b" });
    expect(getJsonPath(doc, "data.x-y")).toEqual({ found: true, value: true });
    expect(getJsonPath(doc, "data.nothing")).toEqual({ found: true, value: null });
    expect(getJsonPath(doc, "data.items[5]").found).toBe(false);
    expect(getJsonPath(doc, "data.nope.deeper").found).toBe(false);
    expect(getJsonPath(doc, "list[1][0]")).toEqual({ found: true, value: 3 });
    expect(getJsonPath(doc, "data.items.length").found).toBe(false); // own properties only
    expect(getJsonPath(doc, "data.__proto__").found).toBe(false);
  });
});

describe("statusMatches", () => {
  it("handles singles, ranges and lists", () => {
    expect(statusMatches("200", 200)).toBe(true);
    expect(statusMatches("200", 201)).toBe(false);
    expect(statusMatches("200-299,301", 204)).toBe(true);
    expect(statusMatches("200-299, 301", 301)).toBe(true);
    expect(statusMatches("200-299", 300)).toBe(false);
  });
});

describe("assertions", () => {
  it("status", () => {
    expect(evaluateAssertion({ type: "status", value: "200-204" }, res()).ok).toBe(true);
    const bad = evaluateAssertion({ type: "status", value: "200" }, res({ status: 503 }));
    expect(bad.ok).toBe(false);
    expect(bad.message).toContain("503");
  });
  it("response_time", () => {
    expect(evaluateAssertion({ type: "response_time", maxMs: 100 }, res({ durationMs: 100 })).ok).toBe(true);
    expect(evaluateAssertion({ type: "response_time", maxMs: 100 }, res({ durationMs: 101 })).ok).toBe(false);
  });
  it("header presence and contains, case-insensitive name", () => {
    expect(evaluateAssertion({ type: "header", name: "Content-Type" }, res()).ok).toBe(true);
    expect(evaluateAssertion({ type: "header", name: "X-Missing" }, res()).ok).toBe(false);
    expect(evaluateAssertion({ type: "header", name: "content-type", value: "JSON" }, res()).ok).toBe(true);
    expect(evaluateAssertion({ type: "header", name: "content-type", value: "xml" }, res()).ok).toBe(false);
  });
  it("body_regex, including invalid patterns", () => {
    expect(evaluateAssertion({ type: "body_regex", pattern: "ok\\d+" }, res({ bodyText: "xx ok42" })).ok).toBe(true);
    expect(evaluateAssertion({ type: "body_regex", pattern: "^nope" }, res({ bodyText: "xx" })).ok).toBe(false);
    expect(evaluateAssertion({ type: "body_regex", pattern: "(" }, res()).message).toContain("invalid");
  });
  it("json_path equals / contains / exists / not_exists", () => {
    const r = json({ a: { n: 5, s: "hello world", t: true, arr: ["x", "y"], obj: { k: 1 } } });
    const ev = (op: "equals" | "contains" | "exists" | "not_exists", path: string, value?: string) => evaluateAssertion({ type: "json_path", path, op, value }, r).ok;
    expect(ev("equals", "a.n", "5")).toBe(true);
    expect(ev("equals", "a.n", "6")).toBe(false);
    expect(ev("equals", "a.t", "true")).toBe(true);
    expect(ev("equals", "a.obj", '{"k":1}')).toBe(true);
    expect(ev("contains", "a.s", "lo wo")).toBe(true);
    expect(ev("contains", "a.arr", "y")).toBe(true);
    expect(ev("contains", "a.arr", "z")).toBe(false);
    expect(ev("exists", "a.n")).toBe(true);
    expect(ev("exists", "a.zzz")).toBe(false);
    expect(ev("not_exists", "a.zzz")).toBe(true);
    expect(ev("not_exists", "a.n")).toBe(false);
    expect(ev("equals", "a.zzz", "1")).toBe(false);
  });
  it("json_path on non-JSON fails clearly", () => {
    const o = evaluateAssertion({ type: "json_path", path: "a", op: "exists" }, res({ bodyText: "<html>" }));
    expect(o.ok).toBe(false);
    expect(o.message).toContain("not valid JSON");
  });
  it("expected values can use variables, and an undefined one fails", () => {
    const r = json({ id: "42" });
    expect(evaluateAssertion({ type: "json_path", path: "id", op: "equals", value: "{{uid}}" }, r, { uid: "42" }).ok).toBe(true);
    expect(evaluateAssertion({ type: "json_path", path: "id", op: "equals", value: "{{uid}}" }, r, {}).ok).toBe(false);
  });
});

describe("extraction", () => {
  it("json_path stringifies values", () => {
    expect(runExtraction({ name: "t", source: "json_path", path: "a.b" }, json({ a: { b: 12 } }))).toEqual({ ok: true, value: "12" });
  });
  it("json_path missing / null fails", () => {
    expect(runExtraction({ name: "t", source: "json_path", path: "a" }, json({ a: null })).ok).toBe(false);
    expect(runExtraction({ name: "t", source: "json_path", path: "z" }, json({})).ok).toBe(false);
    expect(runExtraction({ name: "t", source: "json_path", path: "z" }, res({ bodyText: "nope" })).ok).toBe(false);
  });
  it("regex uses the first capture group, else the whole match", () => {
    expect(runExtraction({ name: "i", source: "regex", pattern: "id=(\\d+)" }, res({ bodyText: "x id=99;" }))).toEqual({ ok: true, value: "99" });
    expect(runExtraction({ name: "i", source: "regex", pattern: "\\d+" }, res({ bodyText: "x 7" }))).toEqual({ ok: true, value: "7" });
    expect(runExtraction({ name: "i", source: "regex", pattern: "zzz" }, res()).ok).toBe(false);
    expect(runExtraction({ name: "i", source: "regex", pattern: "(" }, res()).ok).toBe(false);
  });
});

describe("displayUrl", () => {
  it("hides query strings and credentials", () => {
    expect(displayUrl("https://u:p@api.example.com/v1/x?token=abc")).toBe("https://api.example.com/v1/x?...");
    expect(displayUrl("https://api.example.com/v1")).toBe("https://api.example.com/v1");
  });
});

const step = (over: Partial<ApiFlowStep> = {}): ApiFlowStep => ({
  name: "s", method: "GET", url: "https://api.example.com/", headers: [], assertions: [], extractions: [], timeoutMs: 5000, followRedirects: true, ...over,
});

function harness(responses: Array<StepResponse | Error>) {
  const sent: StepRequest[] = [];
  let t = 0;
  return {
    sent,
    deps: {
      now: () => (t += 10),
      send: async (req: StepRequest) => { sent.push(req); const r = responses[sent.length - 1]; if (r instanceof Error) throw r; return r; },
    },
  };
}

describe("runApiFlow", () => {
  it("runs steps in order, passing extracted variables into URL, headers, body and assertions", async () => {
    const h = harness([json({ token: "T0K", id: 7 }), json({ user: { id: 7 } })]);
    const out = await runApiFlow([
      step({ name: "login", method: "POST", url: "https://api.example.com/login", body: '{"u":"a"}', extractions: [{ name: "token", source: "json_path", path: "token" }, { name: "uid", source: "json_path", path: "id" }] }),
      step({ name: "me", url: "https://api.example.com/users/{{uid}}", headers: [{ name: "Authorization", value: "Bearer {{token}}" }, { name: "X-Secret", secret: true, valueCiphertext: "c" }], body: "id={{uid}}",
        assertions: [{ type: "json_path", path: "user.id", op: "equals", value: "{{uid}}" }] }),
    ], h.deps, () => "decrypted");
    expect(out.ok).toBe(true);
    expect(h.sent[1].url).toBe("https://api.example.com/users/7");
    expect(h.sent[1].headers).toEqual({ Authorization: "Bearer T0K", "X-Secret": "decrypted" });
    expect(h.sent[1].body).toBe("id=7");
    expect(out.steps.map((s) => s.status)).toEqual(["ok", "ok"]);
    expect(out.steps[0].extracted).toEqual(["token", "uid"]);
    expect(out.variables).toEqual(["token", "uid"]);
    expect(out.steps[1].durationMs).toBe(50);
  });

  it("stops at the failing step, names the failing assertion and skips the rest", async () => {
    const h = harness([json({ ok: true }), json({ status: "degraded" })]);
    const out = await runApiFlow([
      step({ name: "one" }),
      step({ name: "two", assertions: [{ type: "json_path", path: "status", op: "equals", value: "healthy" }] }),
      step({ name: "three" }),
    ], h.deps);
    expect(out.ok).toBe(false);
    expect(out.failedStep).toBe(2);
    expect(out.error).toContain('Step 2 "two"');
    expect(out.error).toContain('status equals "healthy"');
    expect(out.error).toContain("degraded");
    expect(out.steps.map((s) => s.status)).toEqual(["ok", "fail", "skipped"]);
    expect(h.sent).toHaveLength(2);
  });

  it("defaults to failing on HTTP >= 400 when no status assertion is set, but honours an explicit one", async () => {
    expect((await runApiFlow([step()], harness([res({ status: 500 })]).deps)).ok).toBe(false);
    expect((await runApiFlow([step()], harness([res({ status: 302 })]).deps)).ok).toBe(true);
    expect((await runApiFlow([step({ assertions: [{ type: "status", value: "404" }] })], harness([res({ status: 404 })]).deps)).ok).toBe(true);
  });

  it("fails when a variable is used before it is defined, without sending the request", async () => {
    const h = harness([res()]);
    const out = await runApiFlow([step({ url: "https://api.example.com/{{nope}}" })], h.deps);
    expect(out.ok).toBe(false);
    expect(out.error).toContain("{{nope}}");
    expect(h.sent).toHaveLength(0);
  });

  it("reports transport errors (e.g. blocked target / timeout) as the failing step", async () => {
    const out = await runApiFlow([step({ name: "net" })], harness([new Error("Target blocked by network policy")]).deps);
    expect(out.ok).toBe(false);
    expect(out.error).toContain("request failed: Target blocked by network policy");
    expect(out.steps[0].durationMs).toBeGreaterThan(0);
  });

  it("fails when an extraction cannot be satisfied", async () => {
    const out = await runApiFlow([step({ extractions: [{ name: "t", source: "json_path", path: "token" }] })], harness([json({})]).deps);
    expect(out.ok).toBe(false);
    expect(out.error).toContain("cannot extract t");
  });

  it("clamps each step's timeout to the remaining overall budget", async () => {
    const h = harness([res()]);
    await runApiFlow([step({ timeoutMs: 30_000 })], h.deps);
    expect(h.sent[0].timeoutMs).toBe(30_000);
  });

  it("never puts query strings or secret values in the stored step URL", async () => {
    const out = await runApiFlow([step({ url: "https://api.example.com/x?key=SECRET" })], harness([res()]).deps);
    expect(JSON.stringify(out.steps)).not.toContain("SECRET");
  });
});

describe("api_flow config validation", () => {
  beforeAll(() => { process.env.MONITOR_ENCRYPTION_KEY = "a".repeat(64); process.env.MONITOR_ALLOW_PRIVATE_TARGETS = ""; });
  const base = () => ({ steps: [{ name: "login", method: "post", url: "https://93.184.216.34/login", body: "{}", headers: [{ name: "X-Api-Key", value: "k", secret: true }, { name: "Accept", value: "application/json" }],
    assertions: [{ type: "status", value: "200" }, { type: "json_path", path: "token", op: "exists" }], extractions: [{ name: "token", source: "json_path", path: "token" }] },
    { name: "use", url: "https://93.184.216.34/me/{{token}}", assertions: [{ type: "response_time", maxMs: 500 }] }] });

  it("accepts and normalises a valid flow, encrypting secret header values", async () => {
    const r = await validateCheckConfig("api_flow", base());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const steps = r.config.steps as Array<Record<string, any>>;
    expect(steps[0].method).toBe("POST");
    expect(steps[0].headers[0].valueCiphertext).toMatch(/^[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/);
    expect(JSON.stringify(r.config)).not.toContain('"value":"k"');
    expect(steps[0].headers[1]).toEqual({ name: "Accept", value: "application/json" });
    expect(steps[1].timeoutMs).toBe(10_000);
    // browser view hides ciphertext
    const scrubbed = JSON.stringify(scrubApiFlowConfig(r.config));
    expect(scrubbed).not.toContain("valueCiphertext");
    expect(scrubbed).toContain('"hasValue":true');
  });

  it("keeps the stored secret when the value is left blank on update", async () => {
    const first = await validateCheckConfig("api_flow", base());
    if (!first.ok) throw new Error("setup");
    const edited = base();
    edited.steps[0]!.headers![0] = { name: "X-Api-Key", value: "", secret: true };
    const again = await validateCheckConfig("api_flow", edited, first.config);
    expect(again.ok).toBe(true);
    if (again.ok) expect((again.config.steps as any[])[0].headers[0].valueCiphertext).toBe((first.config.steps as any[])[0].headers[0].valueCiphertext);
    const noPrev = await validateCheckConfig("api_flow", edited);
    expect(noPrev.ok).toBe(false);
  });

  it.each([
    ["no steps", { steps: [] }],
    ["missing name", { steps: [{ url: "https://93.184.216.34/" }] }],
    ["bad method", { steps: [{ name: "a", method: "TRACE", url: "https://93.184.216.34/" }] }],
    ["private URL", { steps: [{ name: "a", url: "http://127.0.0.1/" }] }],
    ["metadata URL", { steps: [{ name: "a", url: "http://169.254.169.254/latest" }] }],
    ["forbidden header", { steps: [{ name: "a", url: "https://93.184.216.34/", headers: [{ name: "Host", value: "x" }] }] }],
    ["header injection", { steps: [{ name: "a", url: "https://93.184.216.34/", headers: [{ name: "X-A", value: "a\r\nb: c" }] }] }],
    ["bad json path", { steps: [{ name: "a", url: "https://93.184.216.34/", assertions: [{ type: "json_path", path: "a..b", op: "exists" }] }] }],
    ["bad regex", { steps: [{ name: "a", url: "https://93.184.216.34/", assertions: [{ type: "body_regex", pattern: "(" }] }] }],
    ["bad status spec", { steps: [{ name: "a", url: "https://93.184.216.34/", assertions: [{ type: "status", value: "2xx" }] }] }],
    ["bad variable name", { steps: [{ name: "a", url: "https://93.184.216.34/", extractions: [{ name: "1x", source: "regex", pattern: "a" }] }] }],
    ["timeout out of range", { steps: [{ name: "a", url: "https://93.184.216.34/", timeoutMs: 10 }] }],
    ["variable used before extraction", { steps: [{ name: "a", url: "https://93.184.216.34/{{later}}" }, { name: "b", url: "https://93.184.216.34/", extractions: [{ name: "later", source: "regex", pattern: "a" }] }] }],
    ["too many steps", { steps: Array.from({ length: 11 }, (_, i) => ({ name: `s${i}`, url: "https://93.184.216.34/" })) }],
  ])("rejects %s", async (_label, config) => {
    expect((await validateCheckConfig("api_flow", config)).ok).toBe(false);
  });

  it("allows a variable in the host part (validated again by the worker at run time)", async () => {
    const r = await validateCheckConfig("api_flow", { steps: [
      { name: "a", url: "https://93.184.216.34/", extractions: [{ name: "host", source: "regex", pattern: "h" }] },
      { name: "b", url: "https://{{host}}/x" }] });
    expect(r.ok).toBe(true);
  });
});

describe("form mapping", () => {
  it("round-trips through the payload and rejects incomplete forms", () => {
    const form = EMPTY_API_FLOW_FORM();
    expect(buildApiFlowBody(form).error).toContain("name");
    form.name = "Checkout";
    expect(buildApiFlowBody(form).error).toContain("Step 1");
    form.steps[0].name = "home"; form.steps[0].url = "https://example.com";
    form.steps[0].headers.push({ name: "X-K", value: "v", secret: true, hasValue: false });
    const built = buildApiFlowBody(form);
    expect(built.body).toMatchObject({ checkType: "api_flow", serverId: null, intervalSec: 300 });
    const back = configToForm("Checkout", 300, 2, JSON.parse(JSON.stringify((built.body as any).config)));
    expect(back.steps[0].url).toBe("https://example.com");
    expect(back.steps[0].assertions[0]).toMatchObject({ type: "status", value: "200" });
  });
  it("parseFlowDetail tolerates other result shapes", () => {
    expect(parseFlowDetail(null)).toBeNull();
    expect(parseFlowDetail({ error: "x" })).toBeNull();
    expect(parseFlowDetail({ steps: [{ index: 1, name: "a", method: "GET", url: "u", status: "ok", assertions: [] }, 5] })).toHaveLength(1);
  });
});
