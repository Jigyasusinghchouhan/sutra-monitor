import { describe, expect, it } from "vitest";
import { ApiError } from "../src/lib/api-client";
import {
  AGENT_IMAGE, F13_EMPTY, TOKEN_PLACEHOLDER, agentNeverReported, buildInstallCommand, errorHeadline, errorStatus, formatErrorDetails,
  installMethodHint, isStateActionSpec, isStateIconPreset, redactSecrets, shellQuoteSafe,
} from "../src/lib/features/f13-states";

const ORIGIN = "https://monitor.example.com";

describe("F13 install command builder", () => {
  it("builds the full-monitoring Docker command: one paste, resets any old agent, host access for systemd + PM2", () => {
    expect(buildInstallCommand({ method: "full", origin: ORIGIN, token: "abc_DEF-123" })).toBe([
      "sudo docker rm -f monitor-agent 2>/dev/null; sudo docker volume rm monitor-agent-data 2>/dev/null",
      "sudo docker run -d --pull always --name monitor-agent --restart unless-stopped \\",
      "  --pid=host --cap-add SYS_PTRACE --cap-add SYS_ADMIN --security-opt apparmor=unconfined \\",
      `  -e MONITOR_URL="${ORIGIN}" -e MONITOR_ENROLLMENT_TOKEN="abc_DEF-123" -e MONITOR_SYSTEMD_VIA_NSENTER=true \\`,
      "  -v /var/run/docker.sock:/var/run/docker.sock -v /:/hostfs:ro -v monitor-agent-data:/var/lib/monitor-agent \\",
      `  ${AGENT_IMAGE}`,
    ].join("\n"));
  });

  it("uses the published image name", () => expect(AGENT_IMAGE).toBe("jigyasusinghchouhan/monitor-agent:latest"));

  it("builds the Docker-only command without host access", () => {
    expect(buildInstallCommand({ method: "docker", origin: ORIGIN, token: "abc_DEF-123" })).toBe([
      "sudo docker rm -f monitor-agent 2>/dev/null; sudo docker volume rm monitor-agent-data 2>/dev/null",
      "sudo docker run -d --pull always --name monitor-agent --restart unless-stopped \\",
      `  -e MONITOR_URL="${ORIGIN}" -e MONITOR_ENROLLMENT_TOKEN="abc_DEF-123" \\`,
      "  -v /var/run/docker.sock:/var/run/docker.sock -v /:/hostfs:ro -v monitor-agent-data:/var/lib/monitor-agent \\",
      `  ${AGENT_IMAGE}`,
    ].join("\n"));
  });

  it("builds the systemd command exactly like the enrollment modal", () => {
    expect(buildInstallCommand({ method: "systemd", origin: ORIGIN, token: "abc_DEF-123" })).toBe([
      `export MONITOR_URL="${ORIGIN}"`,
      'export MONITOR_ENROLLMENT_TOKEN="abc_DEF-123"',
      "sudo -E bash scripts/install-agent.sh",
    ].join("\n"));
  });

  it("uses the placeholder when there is no token (viewers, or before one is generated)", () => {
    for (const method of ["full", "docker", "systemd"] as const) {
      const cmd = buildInstallCommand({ method, origin: ORIGIN });
      expect(cmd).toContain(`MONITOR_ENROLLMENT_TOKEN="${TOKEN_PLACEHOLDER}"`);
      expect(buildInstallCommand({ method, origin: ORIGIN, token: null })).toBe(cmd);
      expect(buildInstallCommand({ method, origin: ORIGIN, token: "" })).toBe(cmd);
    }
  });

  it("never lets a value break out of the quoted shell string", () => {
    expect(shellQuoteSafe('ab"c$d`e\\f\ng')).toBe("abcdefg");
    const cmd = buildInstallCommand({ method: "systemd", origin: 'https://x"; rm -rf / #', token: "t$(id)" });
    expect(cmd).toContain('export MONITOR_URL="https://x; rm -rf / #"');
    expect(cmd).toContain('export MONITOR_ENROLLMENT_TOKEN="t(id)"');
    expect(buildInstallCommand({ method: "docker", origin: ORIGIN, token: '"$"' })).toContain(TOKEN_PLACEHOLDER);
  });

  it("explains what each method needs", () => {
    expect(installMethodHint("docker")).toMatch(/Docker only|only Docker/);
    expect(installMethodHint("systemd")).toMatch(/Node\.js 20\+/);
  });

  it("detects servers whose agent never reported", () => {
    expect(agentNeverReported({ agentStatus: "pending", lastHeartbeat: null })).toBe(true);
    expect(agentNeverReported({ agentStatus: "offline", lastHeartbeat: null })).toBe(true);
    expect(agentNeverReported({ agentStatus: "connected", lastHeartbeat: "2026-10-07T10:00:00Z" })).toBe(false);
    expect(agentNeverReported({ agentStatus: "offline", lastHeartbeat: "2026-10-07T10:00:00Z" })).toBe(false);
  });
});

describe("F13 error detail formatting", () => {
  it("returns nothing for empty input", () => {
    expect(formatErrorDetails(null)).toBe("");
    expect(formatErrorDetails(undefined)).toBe("");
    expect(formatErrorDetails("")).toBe("");
  });

  it("formats strings, errors, causes and API errors", () => {
    expect(formatErrorDetails("  plain text  ")).toBe("plain text");
    expect(formatErrorDetails(new Error("outer", { cause: new Error("inner") }))).toBe("outer\nCaused by: inner");
    expect(formatErrorDetails(new ApiError("Request failed (500).", 500))).toBe("ApiError: Request failed (500).");
    expect(formatErrorDetails(new ApiError("Server exploded", 502))).toBe("ApiError: Server exploded\nHTTP status: 502");
  });

  it("pretty-prints objects and masks secrets in them", () => {
    expect(formatErrorDetails({ code: "E1", token: "abc" })).toBe('{\n  "code": "E1",\n  "token": "[redacted]"\n}');
  });

  it("masks credentials in free text", () => {
    expect(redactSecrets("token=abc123&x=1")).toBe("token=[redacted]&x=1");
    expect(redactSecrets('{"password": "hunter2"}')).toBe('{"password": "[redacted]"}');
    expect(redactSecrets("Authorization: Bearer eyJhbGciOi.payload.sig")).toBe("Authorization: Bearer [redacted]");
    expect(redactSecrets('MONITOR_ENROLLMENT_TOKEN="s3cr3t"')).toBe('MONITOR_ENROLLMENT_TOKEN="[redacted]"');
    expect(redactSecrets("Request failed (500).")).toBe("Request failed (500).");
    expect(formatErrorDetails(new Error("bad api_key=XYZ"))).not.toContain("XYZ");
  });

  it("truncates very long details", () => {
    expect(formatErrorDetails("x".repeat(50), 10)).toBe(`${"x".repeat(10)}… (truncated)`);
  });

  it("reads the HTTP status from ApiError or the message text", () => {
    expect(errorStatus(new ApiError("x", 503))).toBe(503);
    expect(errorStatus("Request failed (404).")).toBe(404);
    expect(errorStatus(new ApiError("Could not reach the server.", 0))).toBeNull();
    expect(errorStatus("boom")).toBeNull();
    expect(errorStatus(null)).toBeNull();
  });

  it("chooses a short headline", () => {
    expect(errorHeadline(new ApiError("nope", 403))).toBe("You don't have access to this.");
    expect(errorHeadline("Request failed (503).")).toBe("The monitor server had a problem.");
    expect(errorHeadline("Could not reach the server. Check your connection.")).toBe("Could not reach the server.");
    expect(errorHeadline("weird", "Fallback.")).toBe("Fallback.");
    expect(errorHeadline("weird")).toBe("Unable to retrieve data.");
  });
});

describe("F13 state prop helpers", () => {
  it("recognises action specs but not React elements or nodes", () => {
    expect(isStateActionSpec({ label: "Go", href: "/servers" })).toBe(true);
    expect(isStateActionSpec({ label: "Go", onClick: () => undefined })).toBe(true);
    expect(isStateActionSpec({ $$typeof: Symbol.for("react.transitional.element"), label: "x" })).toBe(false);
    expect(isStateActionSpec({ label: 1 })).toBe(false);
    expect(isStateActionSpec("Go")).toBe(false);
    expect(isStateActionSpec(null)).toBe(false);
    expect(isStateActionSpec([{ label: "Go" }])).toBe(false);
  });

  it("recognises icon preset names", () => {
    expect(isStateIconPreset("containers")).toBe(true);
    expect(isStateIconPreset("incidents-clear")).toBe(true);
    expect(isStateIconPreset("nope")).toBe(false);
    expect(isStateIconPreset(3)).toBe(false);
  });

  it("ships DataTable empty copy for containers and PM2 processes", () => {
    expect(F13_EMPTY.containers.emptyTitle).toBe("No containers");
    expect(F13_EMPTY.services.emptyTitle).toMatch(/PM2/);
  });
});
