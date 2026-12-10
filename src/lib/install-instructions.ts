// Client-safe, pure: per-OS agent install instructions shown after an enrollment token is generated.
// Interpolated values are validated against a strict allow-list, so nothing displayed (and copied) can inject shell.
import { isOsFamily, OS_FAMILIES, type OsFamily } from "./os-family";

export const URL_PLACEHOLDER = "<MONITOR_URL>";
export const TOKEN_PLACEHOLDER = "<ENROLLMENT_TOKEN>";

const URL_RE = /^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~/-]*)?$/;
const TOKEN_RE = /^[A-Za-z0-9._~-]{8,256}$/;

/** The base URL if it is a plain http(s) URL made only of safe characters (trailing slash dropped), else the placeholder. */
export function safeUrl(value: string | null | undefined): string {
  const v = (value ?? "").trim().replace(/\/+$/, "");
  return URL_RE.test(v) ? v : URL_PLACEHOLDER;
}

/** The token if it only has URL-safe characters, else the placeholder (never interpolates anything else). */
export function safeToken(value: string | null | undefined): string {
  const v = (value ?? "").trim();
  return TOKEN_RE.test(v) ? v : TOKEN_PLACEHOLDER;
}

export type InstallStep = { label: string; command: string };
export type InstallInstructions = { os: OsFamily; title: string; where: string; steps: InstallStep[]; notes: string[] };

const COMMON_NOTES = (url: string): string[] => {
  const notes = ["The enrollment token is valid for 15 minutes and can be used once. Generate a new one if it expires."];
  if (url.startsWith("http://")) notes.push("An http:// URL is only accepted by the agent for localhost unless MONITOR_ALLOW_INSECURE_HTTP=true is set. Prefer https://.");
  return notes;
};

export function buildInstallInstructions({ os, url, token }: { os: OsFamily; url?: string | null; token?: string | null }): InstallInstructions {
  const u = safeUrl(url); const t = safeToken(token);
  const family: OsFamily = isOsFamily(os) ? os : "linux";
  const notes = COMMON_NOTES(u);
  switch (family) {
    case "windows":
      return { os: family, title: "Windows", where: "Run in an elevated PowerShell (Run as administrator) from the repository root.", notes, steps: [
        { label: "Build and install the agent", command: `npm ci; npm run agent:build; .\\scripts\\install-agent.ps1 -MonitorUrl ${u} -EnrollmentToken ${t}` },
      ] };
    case "macos":
      return { os: family, title: "macOS", where: "Run in Terminal from the repository root.", notes, steps: [
        { label: "1. Build the agent", command: "npm ci && npm run agent:build" },
        { label: "2. Install and enroll", command: `sudo MONITOR_URL=${u} MONITOR_ENROLLMENT_TOKEN=${t} scripts/install-agent-macos.sh` },
      ] };
    case "docker":
      if (/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(u)) notes.push("Inside the container, localhost is the container itself. Use the dashboard's LAN IP or hostname (or host.docker.internal) in MONITOR_URL instead.");
      return { os: family, title: "Docker", where: "Copy apps/agent/docker-compose.yml to any machine with Docker (Linux servers, or Docker Desktop on Windows and macOS, Intel or Apple Silicon) and run this in the same folder. The image is multi-architecture, so Docker picks the right one. On Windows and macOS the container runs inside Docker Desktop's Linux VM: it reports your containers, images, networks, volumes and the VM's resources, not the Windows or macOS host itself. To monitor the machine itself, use the Windows or macOS tab.", notes, steps: [
        { label: "Start the agent container", command: `MONITOR_URL=${u} MONITOR_ENROLLMENT_TOKEN=${t} docker compose up -d` },
      ] };
    case "bsd":
    case "unix":
    case "embedded":
      return { os: family, title: family === "bsd" ? "BSD" : family === "unix" ? "Unix (Solaris, illumos, AIX)" : "Embedded / IoT / router", where: "Run as root on the device. This installs the universal Go agent: one static binary for every CPU (x86, ARM, MIPS, RISC-V, POWER, s390x), no Node.js or Docker needed. It reports CPU, memory, disk, uptime, volumes and top processes.", notes: [...notes, "On a router with little flash (OpenWrt), the binary is about 6 MB. Docker, systemd and PM2 inventory is only available from the Node agent on Linux."], steps: [
        { label: "Download, verify and start the agent", command: `curl -fsSL https://raw.githubusercontent.com/Jigyasusinghchouhan/sutra-monitor/main/scripts/install-agent-go.sh | sudo MONITOR_URL=${u} MONITOR_ENROLLMENT_TOKEN=${t} sh` },
      ] };
    case "network":
      return { os: family, title: "Network device (agentless)", where: "Nothing to install: the dashboard checks the device from the worker. After adding it, create an ICMP ping check and an SNMP check (Configuration, Checks) pointing at the device address.", notes: ["Make sure the worker can reach the device on the network. For SNMP, enable SNMP v2c or v3 on the device with a read-only community or user."], steps: [] };
    default:
      return { os: "linux", title: "Linux", where: "Run on the server from the repository root.", notes, steps: [
        { label: "1. Build the agent", command: "npm ci && npm run agent:build" },
        { label: "2. Install and enroll", command: `sudo MONITOR_URL=${u} MONITOR_ENROLLMENT_TOKEN=${t} scripts/install-agent.sh` },
      ] };
  }
}

export { OS_FAMILIES };
