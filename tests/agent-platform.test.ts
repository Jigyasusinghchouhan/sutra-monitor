import { describe, expect, it } from "vitest";
import { defaultCredentialPath, defaultDiskPath, formatOsName, isLinuxOnlyAction, normalizePlatform, parseOsRelease, parseVmStatAvailableMb, unsupportedMessage } from "../apps/agent/src/platform";

describe("agent platform defaults", () => {
  it("normalizes platform names", () => {
    expect(normalizePlatform("win32")).toBe("win32");
    expect(normalizePlatform("freebsd")).toBe("other");
  });
  it("credential path per OS", () => {
    expect(defaultCredentialPath("linux", {}, { isRoot: true, homedir: "/root" })).toBe("/var/lib/monitor-agent/credential");
    expect(defaultCredentialPath("win32", { ProgramData: "D:\\PD" }, { isRoot: false, homedir: "C:\\Users\\x" })).toBe("D:\\PD\\monitor-agent\\credential");
    expect(defaultCredentialPath("win32", {}, { isRoot: false, homedir: "" })).toBe("C:\\ProgramData\\monitor-agent\\credential");
    expect(defaultCredentialPath("darwin", {}, { isRoot: true, homedir: "/var/root" })).toBe("/Library/Application Support/monitor-agent/credential");
    expect(defaultCredentialPath("darwin", {}, { isRoot: false, homedir: "/Users/a" })).toBe("/Users/a/Library/Application Support/monitor-agent/credential");
  });
  it("disk path per OS", () => {
    expect(defaultDiskPath("linux", {})).toBe("/");
    expect(defaultDiskPath("darwin", {})).toBe("/");
    expect(defaultDiskPath("win32", { SystemDrive: "D:" })).toBe("D:\\");
    expect(defaultDiskPath("win32", {})).toBe("C:\\");
  });
});

describe("agent OS naming", () => {
  it("parses os-release", () => {
    expect(parseOsRelease('NAME="Ubuntu"\nVERSION_ID="22.04"\nPRETTY_NAME="Ubuntu 22.04.4 LTS"')).toBe("Ubuntu 22.04.4 LTS");
    expect(parseOsRelease('NAME=Alpine\nVERSION_ID=3.19')).toBe("Alpine 3.19");
    expect(parseOsRelease(null)).toBeNull();
  });
  it("formats per platform", () => {
    expect(formatOsName({ platform: "win32", type: "Windows_NT", release: "10.0.26300", version: "Windows 11 Pro" })).toBe("Windows 11 Pro 10.0.26300");
    expect(formatOsName({ platform: "darwin", type: "Darwin", release: "23.5.0", version: "", macVersion: "14.5\n" })).toBe("macOS 14.5");
    expect(formatOsName({ platform: "darwin", type: "Darwin", release: "23.5.0", version: "" })).toBe("macOS (Darwin 23.5.0)");
    expect(formatOsName({ platform: "linux", type: "Linux", release: "5.15.0", version: "", osRelease: 'PRETTY_NAME="Ubuntu 22.04.4 LTS"' })).toBe("Ubuntu 22.04.4 LTS (Linux 5.15.0)");
    expect(formatOsName({ platform: "linux", type: "Linux", release: "5.15.0", version: "" })).toBe("Linux 5.15.0");
  });
  it("parses vm_stat", () => {
    const text = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                               1000.\nPages inactive:                           3000.\nPages speculative:                        0.\nPages purgeable:                          0.\n";
    expect(parseVmStatAvailableMb(text)).toBe(4000 * 16384 / 1024 / 1024);
    expect(parseVmStatAvailableMb("garbage")).toBeNull();
  });
});

describe("unsupported actions", () => {
  it("flags linux-only actions and words the message clearly", () => {
    expect(isLinuxOnlyAction("restart_service")).toBe(true);
    expect(isLinuxOnlyAction("pm2_process")).toBe(true);
    expect(isLinuxOnlyAction("restart_container")).toBe(false);
    expect(isLinuxOnlyAction("docker_container")).toBe(false);
    expect(unsupportedMessage("win32", "restart_service")).toBe("Not supported on Windows: restart_service");
  });
});
