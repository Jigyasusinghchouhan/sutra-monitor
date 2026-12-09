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
    default:
      return { os: "linux", title: "Linux", where: "Run on the server from the repository root.", notes, steps: [
        { label: "1. Build the agent", command: "npm ci && npm run agent:build" },
        { label: "2. Install and enroll", command: `sudo MONITOR_URL=${u} MONITOR_ENROLLMENT_TOKEN=${t} scripts/install-agent.sh` },
      ] };
  }
}

export { OS_FAMILIES };
