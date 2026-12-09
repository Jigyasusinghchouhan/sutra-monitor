import { describe, expect, it } from "vitest";
import { buildInstallInstructions, safeToken, safeUrl, TOKEN_PLACEHOLDER, URL_PLACEHOLDER } from "../src/lib/install-instructions";
import { OS_FAMILIES } from "../src/lib/os-family";

const url = "https://sutra.example.com"; const token = "abc_DEF-123456";
const cmds = (os: (typeof OS_FAMILIES)[number]) => buildInstallInstructions({ os, url, token }).steps.map((s) => s.command);

describe("install instructions", () => {
  it("linux", () => expect(cmds("linux")).toEqual(["npm ci && npm run agent:build", `sudo MONITOR_URL=${url} MONITOR_ENROLLMENT_TOKEN=${token} scripts/install-agent.sh`]));
  it("macos", () => expect(cmds("macos")).toEqual(["npm ci && npm run agent:build", `sudo MONITOR_URL=${url} MONITOR_ENROLLMENT_TOKEN=${token} scripts/install-agent-macos.sh`]));
  it("windows", () => expect(cmds("windows")).toEqual([`npm ci; npm run agent:build; .\\scripts\\install-agent.ps1 -MonitorUrl ${url} -EnrollmentToken ${token}`]));
  it("docker", () => {
    expect(cmds("docker")).toEqual([`MONITOR_URL=${url} MONITOR_ENROLLMENT_TOKEN=${token} docker compose up -d`]);
    expect(buildInstallInstructions({ os: "docker", url, token }).where).toMatch(/Linux/);
  });
  it("notes: 15 minutes single use; http warning only for http", () => {
    expect(buildInstallInstructions({ os: "linux", url, token }).notes).toHaveLength(1);
    const n = buildInstallInstructions({ os: "linux", url: "http://10.0.0.5:3000", token }).notes;
    expect(n.join(" ")).toMatch(/15 minutes/); expect(n.join(" ")).toMatch(/MONITOR_ALLOW_INSECURE_HTTP/);
  });
  it("drops trailing slash", () => expect(safeUrl("https://a.example.com/")).toBe("https://a.example.com"));
  it.each(["https://a.com; rm -rf /", "https://a.com/$(id)", "https://a.com\nx", "javascript:alert(1)", "https://a.com/`id`", "https://a.com/'x", "", "ftp://a.com"])("rejects url %j", (v) => expect(safeUrl(v)).toBe(URL_PLACEHOLDER));
  it.each(["abc; id", "abc$(id)abcdef", "a b c d e f g h", "tok`id`tokentoken", "short", "", "abcdefgh\nrm"])("rejects token %j", (v) => expect(safeToken(v)).toBe(TOKEN_PLACEHOLDER));
  it("malicious values never reach the commands", () => {
    for (const os of OS_FAMILIES) for (const c of cmds(os).concat(buildInstallInstructions({ os, url: "https://x.com;id", token: "$(id)$(id)$(id)" }).steps.map((s) => s.command))) expect(c).not.toMatch(/;id|\$\(/);
  });
  it("the Windows command keeps its backslashes (a bare \\s in a JS template would collapse to 's')", () => {
    const c = buildInstallInstructions({ os: "windows", url: "http://localhost:3000", token: "abcdefgh12345678" }).steps[0].command;
    expect(c).toContain(String.raw`.\scripts\install-agent.ps1`);
  });
  it("docker warns when the URL is localhost, because the container cannot reach the host's localhost", () => {
    expect(buildInstallInstructions({ os: "docker", url: "http://localhost:3000" }).notes.join(" ")).toMatch(/localhost is the container itself/);
    expect(buildInstallInstructions({ os: "docker", url: "https://sutra.example.com" }).notes.join(" ")).not.toMatch(/container itself/);
  });
  it("missing token/url use placeholders", () => expect(buildInstallInstructions({ os: "linux" }).steps[1].command).toContain(TOKEN_PLACEHOLDER));
});
