// Client-safe (no server imports): the OS families a monitored server can run, shared by the form, API validation and UI.
export const OS_FAMILIES = ["linux", "windows", "macos", "docker", "bsd", "unix", "embedded", "network"] as const;
export type OsFamily = (typeof OS_FAMILIES)[number];

export const isOsFamily = (v: unknown): v is OsFamily => typeof v === "string" && (OS_FAMILIES as readonly string[]).includes(v);

/** Presentation for every family the picker can show (including ones the validation list may add). Keyed by plain string. */
type Meta = { label: string; short: string; emoji: string; hint: string; keywords: string };
const META: Record<string, Meta> = {
  linux: { label: "Linux", short: "Linux", emoji: "🐧", hint: "Ubuntu, Debian, RHEL, Amazon Linux…", keywords: "ubuntu debian rhel centos fedora alpine amazon suse server" },
  windows: { label: "Windows", short: "Windows", emoji: "🪟", hint: "Windows 10/11, Windows Server", keywords: "microsoft server desktop win" },
  macos: { label: "macOS", short: "macOS", emoji: "🍎", hint: "Mac mini, MacBook, Mac Studio", keywords: "apple mac osx macbook" },
  docker: { label: "Docker (container on a Linux host)", short: "Docker", emoji: "🐳", hint: "A container on a Linux host", keywords: "container compose podman" },
  bsd: { label: "BSD", short: "BSD", emoji: "😈", hint: "FreeBSD, OpenBSD, NetBSD, pfSense", keywords: "freebsd openbsd netbsd pfsense opnsense" },
  unix: { label: "Unix", short: "Unix", emoji: "🖥️", hint: "Solaris, AIX, HP-UX", keywords: "solaris aix hpux illumos" },
  embedded: { label: "Embedded / IoT", short: "Embedded", emoji: "📟", hint: "Raspberry Pi, OpenWrt, appliances", keywords: "iot raspberry pi openwrt arm sensor appliance" },
  network: { label: "Network device (no agent)", short: "Network", emoji: "🌐", hint: "Router, switch, firewall, printer, UPS", keywords: "router switch firewall printer ups snmp ping cisco mikrotik ubiquiti" },
};
const pick = (f: (m: Meta) => string): Record<OsFamily, string> => Object.fromEntries(Object.entries(META).map(([k, m]) => [k, f(m)])) as Record<OsFamily, string>;

export const OS_FAMILY_LABEL = pick((m) => m.label);
export const OS_FAMILY_SHORT = pick((m) => m.short);
/** One emoji per OS family, used for badges, the OS picker and the server cards. */
export const OS_FAMILY_EMOJI = pick((m) => m.emoji);
/** Short description shown under the OS in the picker. */
export const OS_FAMILY_HINT = pick((m) => m.hint);
/** Extra search terms for the picker's search box. */
export const OS_FAMILY_KEYWORDS = pick((m) => m.keywords);

/** Every family the picker and list filters offer, in display order. */
export const OS_PICKER_FAMILIES = ["linux", "windows", "macos", "docker", "bsd", "unix", "embedded", "network"] as unknown as readonly OsFamily[];

/** Best guess at the viewer's own OS from a user-agent string, as an OS family. */
export function guessOsFamily(ua: string): OsFamily {
  return (/Windows/i.test(ua) ? "windows" : /Mac OS X|Macintosh/i.test(ua) ? "macos" : /FreeBSD|OpenBSD|NetBSD/i.test(ua) ? "bsd" : /SunOS/i.test(ua) ? "unix" : "linux") as OsFamily;
}

/** Families that use the universal Go agent (one static binary, no Node or Docker needed). */
export const GO_AGENT_FAMILIES: readonly OsFamily[] = ["bsd", "unix", "embedded"];
