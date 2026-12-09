import { describe, expect, it } from "vitest";
import { parsePm2Jlist, parsePm2Target, recentRestarts } from "../apps/agent/src/pm2";
import { validateCheckConfig } from "../src/lib/check-validation";

const SAMPLE = JSON.stringify([
  { name: "api", pm_id: 0, pid: 4242, monit: { memory: 52_428_800, cpu: 1.5 }, pm2_env: { status: "online", restart_time: 2, unstable_restarts: 0, pm_uptime: 1_790_000_000_000, exec_mode: "fork_mode" } },
  { name: "worker-1", pm_id: 1, pid: 0, monit: { memory: 0, cpu: 0 }, pm2_env: { status: "errored", restart_time: 15, unstable_restarts: 15, pm_uptime: 1_790_000_000_000, exec_mode: "cluster_mode" } },
  { name: "bad name; rm -rf /", pm_id: 2, pid: 1, pm2_env: { status: "online" } },
  { name: "-rf", pm_id: 3, pid: 1, pm2_env: { status: "online" } },
]);

describe("PM2 jlist parsing", () => {
  it("parses processes, mapping fields and treating pid 0 as none", () => {
    const r = parsePm2Jlist("deploy", SAMPLE)!;
    expect(r.processes.map((p) => [p.name, p.status, p.restarts, p.pid])).toEqual([["api", "online", 2, 4242], ["worker-1", "errored", 15, null]]);
    expect(r.processes[0]).toMatchObject({ owner: "deploy", cpuPercent: 1.5, memoryBytes: 52_428_800, execMode: "fork_mode", pmId: 0 });
  });
  it("drops names that could be unsafe on a command line (and counts them)", () => {
    expect(parsePm2Jlist("deploy", SAMPLE)!.skipped).toBe(2);
  });
  it("ignores warnings printed before the JSON", () => {
    const r = parsePm2Jlist("u", `>>>> In-memory PM2 is out-of-date, do:\n>>>> $ pm2 update\n${SAMPLE}`)!;
    expect(r.processes).toHaveLength(2);
  });
  it("distinguishes 'no processes' from 'could not read'", () => {
    expect(parsePm2Jlist("u", "[]")).toEqual({ processes: [], skipped: 0 });
    expect(parsePm2Jlist("u", null)).toBeNull();
    expect(parsePm2Jlist("u", "pm2: command not found")).toBeNull();
    expect(parsePm2Jlist("u", "[{broken")).toBeNull();
  });
});

describe("PM2 targets and validation", () => {
  it("accepts owner:name and rejects anything else", () => {
    expect(parsePm2Target("deploy:api")).toEqual({ owner: "deploy", name: "api" });
    for (const bad of ["api", ":api", "deploy:", "De Ploy:api", "deploy:-rf", "deploy:a b", "deploy:a;b", "root:$(id)", 5, null, "x:" + "a".repeat(101)]) expect(parsePm2Target(bad as never), String(bad)).toBeNull();
  });
  it("check config is allow-listed", async () => {
    expect(await validateCheckConfig("pm2_process", { owner: "deploy", name: "api", evil: 1 })).toEqual({ ok: true, config: { owner: "deploy", name: "api" } });
    expect((await validateCheckConfig("pm2_process", { owner: "Bad User", name: "api" })).ok).toBe(false);
    expect((await validateCheckConfig("pm2_process", { owner: "deploy", name: "--all" })).ok).toBe(false);
  });
});

describe("restart-loop detection", () => {
  const t0 = 1_000_000_000_000;
  it("counts restarts inside the window only", () => {
    const h = [{ t: t0, restarts: 10 }, { t: t0 + 60_000, restarts: 11 }, { t: t0 + 120_000, restarts: 14 }];
    expect(recentRestarts(h, t0 + 130_000)).toBe(4);
    expect(recentRestarts(h, t0 + 10 * 60_000)).toBe(0); // all samples are old
  });
  it("a steady process has zero recent restarts", () => {
    expect(recentRestarts([{ t: t0, restarts: 7 }, { t: t0 + 60_000, restarts: 7 }], t0 + 61_000)).toBe(0);
  });
});

import { buildPm2Shell, pm2Candidates } from "../apps/agent/src/pm2";
describe("pm2 invocation", () => {
  it("builds an absolute-path command with the binary's own dir first on PATH (nvm installs)", () => {
    expect(buildPm2Shell("/home/ubuntu/.nvm/versions/node/v12.22.12/bin/pm2", "jlist")).toBe(`PATH='/home/ubuntu/.nvm/versions/node/v12.22.12/bin':"$PATH" '/home/ubuntu/.nvm/versions/node/v12.22.12/bin/pm2' jlist`);
  });
  it("refuses paths containing anything a shell could interpret", () => {
    for (const bad of ["/home/a b/pm2", "/home/x;rm -rf /", "/home/$(id)/pm2", "/home/x/../../bin/pm2", "relative/pm2", "/home/x/'quote/pm2"]) expect(buildPm2Shell(bad, "jlist"), bad).toBeNull();
  });
  it("tries nvm versions newest first, then common global locations", () => {
    const c = pm2Candidates("/home/u", ["v12.22.12", "v20.1.0", "v18.0.0"]);
    expect(c.slice(0, 3)).toEqual(["/home/u/.nvm/versions/node/v20.1.0/bin/pm2", "/home/u/.nvm/versions/node/v18.0.0/bin/pm2", "/home/u/.nvm/versions/node/v12.22.12/bin/pm2"]);
    expect(c).toContain("/usr/local/bin/pm2");
  });
});
