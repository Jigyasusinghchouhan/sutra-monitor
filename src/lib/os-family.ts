// Client-safe (no server imports): the OS families a monitored server can run, shared by the form, API validation and UI.
export const OS_FAMILIES = ["linux", "windows", "macos", "docker"] as const;
export type OsFamily = (typeof OS_FAMILIES)[number];

export const OS_FAMILY_LABEL: Record<OsFamily, string> = {
  linux: "Linux",
  windows: "Windows",
  macos: "macOS",
  docker: "Docker (container on a Linux host)",
};
export const OS_FAMILY_SHORT: Record<OsFamily, string> = { linux: "Linux", windows: "Windows", macos: "macOS", docker: "Docker" };

export const isOsFamily = (v: unknown): v is OsFamily => typeof v === "string" && (OS_FAMILIES as readonly string[]).includes(v);

/** One emoji per OS family, used for badges, the OS picker and the server cards. */
export const OS_FAMILY_EMOJI: Record<OsFamily, string> = { linux: "🐧", windows: "🪟", macos: "🍎", docker: "🐳" };
/** Short description shown under the OS in the picker. */
export const OS_FAMILY_HINT: Record<OsFamily, string> = {
  linux: "Ubuntu, Debian, RHEL, Amazon Linux…",
  windows: "Windows 10/11, Windows Server",
  macos: "Mac mini, MacBook, Mac Studio",
  docker: "A container on a Linux host",
};
