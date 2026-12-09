// Client-safe (no server imports): the OS families a monitored server can run, shared by the form, API validation and UI.
export const OS_FAMILIES = ["linux", "windows", "macos", "docker", "bsd", "unix", "embedded", "network"] as const;
export type OsFamily = (typeof OS_FAMILIES)[number];

export const OS_FAMILY_LABEL: Record<OsFamily, string> = {
  linux: "Linux",
  windows: "Windows",
  macos: "macOS",
  docker: "Docker (container on a Linux host)",
  bsd: "BSD (FreeBSD, OpenBSD, NetBSD)",
  unix: "Unix (Solaris, illumos, AIX)",
  embedded: "Embedded / IoT / router",
  network: "Network device (SNMP / ping)",
};
export const OS_FAMILY_SHORT: Record<OsFamily, string> = { linux: "Linux", windows: "Windows", macos: "macOS", docker: "Docker", bsd: "BSD", unix: "Unix", embedded: "Embedded", network: "Network" };

export const isOsFamily = (v: unknown): v is OsFamily => typeof v === "string" && (OS_FAMILIES as readonly string[]).includes(v);

/** One emoji per OS family, used for badges, the OS picker and the server cards. */
export const OS_FAMILY_EMOJI: Record<OsFamily, string> = { linux: "🐧", windows: "🪟", macos: "🍎", docker: "🐳", bsd: "😈", unix: "🏛️", embedded: "📟", network: "🌐" };
/** Short description shown under the OS in the picker. */
export const OS_FAMILY_HINT: Record<OsFamily, string> = {
  linux: "Ubuntu, Debian, RHEL, Amazon Linux…",
  windows: "Windows 10/11, Windows Server",
  macos: "Mac mini, MacBook, Mac Studio",
  docker: "A container on a Linux host",
  bsd: "FreeBSD, OpenBSD, NetBSD, pfSense, OPNsense",
  unix: "Solaris, illumos, OmniOS, AIX",
  embedded: "OpenWrt routers, Raspberry Pi, 32-bit ARM/MIPS/RISC-V boards",
  network: "Switches, firewalls, printers, UPS (no agent)",
};

/** Families that use the universal Go agent (one static binary, no Node or Docker needed). */
export const GO_AGENT_FAMILIES: readonly OsFamily[] = ["bsd", "unix", "embedded"];
