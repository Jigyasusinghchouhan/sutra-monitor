import { describe, expect, it } from "vitest";
import {
  applyCpuDeltas, isTaskResultFailure, parseCrontab, parseDf, parseLaunchctlList, parseLsofListen, parseNetstatIb, parsePs, parseProcNetDev, parseSs,
  parseWindowsNet, parseWindowsPorts, parseWindowsProcesses, parseWindowsServices, parseWindowsTasks, parseWindowsVolumes, pm2OwnerFor, rankProcesses, throughput,
} from "../apps/agent/src/hostinfo";
import { HOST_LIMITS, parseHostInventory } from "../src/lib/host-inventory";
import { validateCheckConfig } from "../src/lib/check-validation";
import { issueLabel, componentName } from "../src/lib/components";

describe("windows parsers", () => {
  it("parses Get-Service JSON (array, BOM, enum numbers, single object)", () => {
    const json = '\uFEFF[{"Name":"Spooler","DisplayName":"Print Spooler","Status":"Running","StartType":"Automatic"},{"Name":"wuauserv","DisplayName":"Windows Update","Status":1,"StartType":3},{"Name":"Spooler","DisplayName":"dup","Status":"Running","StartType":""}]';
    const out = parseWindowsServices(json)!;
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ kind: "windows_service", name: "Spooler", displayName: "Print Spooler", state: "running", startType: "automatic" });
    expect(out[1]).toMatchObject({ state: "stopped", startType: "manual" });
    expect(parseWindowsServices('{"Name":"Only","DisplayName":"x","Status":"Stopped","StartType":"Disabled"}')).toHaveLength(1);
    expect(parseWindowsServices("not json")).toBeNull();
    expect(parseWindowsServices("")).toBeNull();
    expect(parseWindowsServices("[]")).toEqual([]);
  });
  it("caps services at 500", () => {
    const many = JSON.stringify(Array.from({ length: 900 }, (_, i) => ({ Name: `svc${i}`, DisplayName: "d", Status: "Running", StartType: "Manual" })));
    expect(parseWindowsServices(many)).toHaveLength(500);
  });
  it("parses processes and derives cpu% from cumulative seconds", () => {
    const procs = parseWindowsProcesses('[{"Id":10,"Name":"node","Cpu":100,"Ws":209715200},{"Id":11,"Name":"idle","Cpu":null,"Ws":1048576}]')!;
    const prev = new Map<number, number>([[10, 90]]);
    applyCpuDeltas(procs, prev, 10, 4); // 10 cpu-seconds over 10s on 4 cores = 25%
    expect(procs[0].cpuPercent).toBe(25);
    expect(procs[1].cpuPercent).toBeNull();
    expect(prev.get(10)).toBe(100);
    expect(rankProcesses(procs)[0]).toMatchObject({ name: "node", cpuPercent: 25, memMb: 200 });
  });
  it("rankProcesses is bounded", () => {
    const procs = Array.from({ length: 300 }, (_, i) => ({ pid: i, name: `p${i}`, cpuSeconds: null, cpuPercent: i % 7, memBytes: i * 1e6 }));
    expect(rankProcesses(procs, 50)).toHaveLength(50);
  });
  it("parses scheduled tasks and classifies results", () => {
    const out = parseWindowsTasks('[{"Name":"\\\\Backup","State":"Ready","LastRun":"2026-12-08T15:00:23.0000000Z","LastResult":267011,"NextRun":null},{"Name":"\\\\Sync","State":"Ready","LastRun":null,"LastResult":2147942402,"NextRun":null}]')!;
    expect(out).toHaveLength(2);
    expect(isTaskResultFailure(out[0].lastResult)).toBe(false);
    expect(isTaskResultFailure(out[1].lastResult)).toBe(true);
    expect(isTaskResultFailure(0)).toBe(false);
  });
  it("parses volumes, ports, network", () => {
    expect(parseWindowsVolumes('{"Id":"C:","Label":"","Fs":"NTFS","Size":500107862016,"Free":250053931008}')).toEqual([{ mount: "C:\\", label: null, fsType: "NTFS", totalGb: 465.76, usedGb: 232.88, percent: 50 }]);
    const ports = parseWindowsPorts('[{"Addr":"::","Port":135,"Pid":1100,"Proc":"svchost"},{"Addr":"0.0.0.0","Port":135,"Pid":1100,"Proc":"svchost"},{"Addr":"::","Port":135,"Pid":1100,"Proc":"svchost"},{"Addr":"::1","Port":0,"Pid":4,"Proc":null}]')!;
    expect(ports).toHaveLength(2);
    expect(ports[0]).toMatchObject({ port: 135, processName: "svchost", pid: 1100 });
    expect(parseWindowsNet('[{"Name":"Ethernet","Rx":1000,"Tx":2000}]')).toEqual([{ name: "Ethernet", rxBytes: 1000, txBytes: 2000 }]);
  });
});

describe("macOS / unix parsers", () => {
  const launchctl = "PID\tStatus\tLabel\n-\t0\tcom.apple.xpc.launchd.oneshot.0x10000001.thing\n412\t0\tcom.apple.Finder\n-\t78\tcom.vendor.backup\n-\t-9\tcom.vendor.crashed\nnoise line\n";
  it("parses launchctl list", () => {
    const out = parseLaunchctlList(launchctl)!;
    expect(out).toHaveLength(4);
    expect(out[1]).toMatchObject({ kind: "launchd_job", name: "com.apple.Finder", state: "running", pid: 412, lastExit: 0 });
    expect(out[0].state).toBe("stopped");
    expect(out[2]).toMatchObject({ state: "failed", lastExit: 78 });
    expect(out[3].lastExit).toBe(-9);
    expect(parseLaunchctlList("launchctl: command not found")).toBeNull();
    expect(parseLaunchctlList(null)).toBeNull();
  });
  it("parses ps output (macOS full-path comm and Linux)", () => {
    const out = parsePs("    1  0.0  11520 /sbin/launchd\n  412  3.5 204800 /System/Library/CoreServices/Finder.app/Contents/MacOS/Finder\n  900  0,2   1024 kworker/0:1\nbad line\n")!;
    expect(out).toHaveLength(3);
    expect(out[1]).toMatchObject({ pid: 412, name: "Finder", cpuPercent: 3.5, memBytes: 204800 * 1024 });
    expect(out[2].cpuPercent).toBe(0.2);
    expect(parsePs("")).toBeNull();
  });
  it("parses df -kP, skipping pseudo and helper mounts", () => {
    const df = `Filesystem 1024-blocks Used Available Capacity Mounted on
/dev/disk3s1s1 488245288 15000000 300000000 5% /
devfs 400 400 0 100% /dev
/dev/disk3s6 488245288 5000 300000000 1% /System/Volumes/VM
/dev/disk3s5 488245288 244122644 244122644 50% /System/Volumes/Data
//user@nas/share 1000000 500000 500000 50% /Volumes/My Share
tmpfs 1000 10 990 1% /run/lock
overlay 100000 1000 99000 1% /var/lib/docker/overlay2/x/merged`;
    const out = parseDf(df)!;
    expect(out.map((v) => v.mount)).toEqual(["/", "/System/Volumes/Data", "/Volumes/My Share"]);
    expect(out[1]).toMatchObject({ percent: 50 });
  });
  it("parses ss, lsof, crontab", () => {
    const ss = 'LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=801,fd=3))\nLISTEN 0 511 [::]:443 [::]:*\nLISTEN 0 128 127.0.0.1%lo:53 0.0.0.0:*\nESTAB 0 0 1.1.1.1:5 2.2.2.2:6\n';
    const p = parseSs(ss)!;
    expect(p).toHaveLength(3);
    expect(p[0]).toMatchObject({ address: "0.0.0.0", port: 22, processName: "sshd", pid: 801 });
    expect(p[1]).toMatchObject({ address: "::", port: 443, processName: null });
    expect(p[2].address).toBe("127.0.0.1");
    const lsof = "p123\ncnode\nf20\nn*:3000\nf21\nn[::1]:3001\np456\ncpostgres\nf5\nn127.0.0.1:5432\n";
    expect(parseLsofListen(lsof)).toEqual([
      { proto: "tcp", address: "*", port: 3000, processName: "node", pid: 123 },
      { proto: "tcp", address: "::1", port: 3001, processName: "node", pid: 123 },
      { proto: "tcp", address: "127.0.0.1", port: 5432, processName: "postgres", pid: 456 },
    ]);
    expect(parseCrontab("# m\nMAILTO=a@b.c\n*/5 * * * * /usr/bin/backup --now\n@daily  /opt/clean.sh\n\n")).toHaveLength(2);
    expect(parseCrontab(null)).toEqual([]);
  });
  it("parses network counters and computes throughput", () => {
    const dev = "Inter-|   Receive                                                |  Transmit\n face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed\n    lo: 100 1 0 0 0 0 0 0 100 1 0 0 0 0 0 0\n  eth0: 5000 10 0 0 0 0 0 0 7000 10 0 0 0 0 0 0\n";
    const c = parseProcNetDev(dev)!;
    expect(c).toEqual([{ name: "eth0", rxBytes: 5000, txBytes: 7000 }]);
    const prev = new Map<string, { rx: number; tx: number }>();
    expect(throughput(prev, c, 0)[0].rxBps).toBeNull();
    expect(throughput(prev, [{ name: "eth0", rxBytes: 7000, txBytes: 7500 }], 2)[0]).toEqual({ name: "eth0", rxBps: 1000, txBps: 250 });
    expect(throughput(prev, [{ name: "eth0", rxBytes: 1, txBytes: 1 }], 2)[0].rxBps).toBeNull(); // counter reset
    const ib = "Name  Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll\nlo0   16384 <Link#1>                        100     0      5000      100     0       5000     0\nen0   1500  <Link#4>    aa:bb:cc:dd:ee:ff  200     0     90000      150     0      30000     0\nen0   1500  192.168.1     192.168.1.5     200     -     90000      150     -      30000     -\n";
    expect(parseNetstatIb(ib)).toEqual([{ name: "en0", rxBytes: 90000, txBytes: 30000 }]);
  });
  it("derives a valid pm2 owner from OS user names", () => {
    expect(pm2OwnerFor("Jigyasu")).toBe("jigyasu");
    expect(pm2OwnerFor("John Smith")).toBe("john_smith");
    expect(pm2OwnerFor("9lives")).toBe("lives");
    expect(pm2OwnerFor("")).toBe("local");
    expect(pm2OwnerFor("a".repeat(50))).toHaveLength(32);
  });
});

describe("heartbeat hostInventory validation (DB-less)", () => {
  it("returns nothing for absent / failed sections", () => {
    const empty = parseHostInventory(undefined);
    expect(empty.services).toBeNull(); expect(empty.volumes).toBeNull();
    const failed = parseHostInventory({ services: { kind: "windows_service", ok: false, items: [{ name: "x" }] }, volumes: { ok: false, items: [] } });
    expect(failed.services).toBeNull(); expect(failed.volumes).toBeNull();
    expect(parseHostInventory("garbage").system).toBeNull();
  });
  it("validates, truncates and caps", () => {
    const inv = parseHostInventory({
      services: { kind: "windows_service", ok: true, items: [
        { name: "Spooler", displayName: "Print Spooler", state: "running", startType: "automatic", pid: null },
        { name: "-bad;name", state: "running" }, { name: "Spooler", state: "stopped" }, { state: "x" }, "junk",
        ...Array.from({ length: 2000 }, (_, i) => ({ name: `svc${i}`, state: "running" })),
      ] },
      topProcesses: { ok: true, items: [{ pid: 1, name: "a".repeat(500), cpuPercent: 1e12, memMb: 10 }, { pid: "x", name: "bad" }, ...Array.from({ length: 200 }, (_, i) => ({ pid: i + 10, name: "p" }))] },
      scheduledTasks: { ok: true, items: [{ kind: "windows_task", name: "\\T", state: "ready", lastRun: "1601-01-01T00:00:00Z", lastResult: 267011, nextRun: "2026-12-10T00:00:00Z" }, { kind: "evil", name: "z" }] },
      volumes: { ok: true, items: [{ mount: "C:\\", totalGb: 100, usedGb: 50, percent: 150 }, { mount: "D:\\", totalGb: 0, usedGb: 0, percent: 0 }] },
      listeningPorts: { ok: true, items: [{ address: "::", port: 80, processName: "nginx", pid: 5 }, { address: "::", port: 70000 }, { address: "::", port: 80 }] },
      network: { ok: true, items: [{ name: "eth0", rxBps: -5, txBps: 10 }] },
      system: { bootTime: "2026-12-01T00:00:00Z", uptimeSec: 86400.7 },
    });
    expect(inv.services!.kind).toBe("windows_service");
    expect(inv.services!.items.length).toBeLessThanOrEqual(HOST_LIMITS.services);
    expect(inv.services!.items.find((s) => s.name === "-bad;name")).toBeUndefined();
    expect(inv.services!.items.filter((s) => s.name === "Spooler")).toHaveLength(1);
    expect(inv.topProcesses!.length).toBe(HOST_LIMITS.processes - 1); // capped at 50 before filtering; one invalid row dropped
    expect(inv.topProcesses![0].name).toHaveLength(120);
    expect(inv.topProcesses![0].cpuPercent).toBe(100_000);
    expect(inv.scheduledTasks).toHaveLength(1);
    expect(inv.scheduledTasks![0].lastRun).toBeNull();
    expect(inv.scheduledTasks![0].nextRun).toBe("2026-12-10T00:00:00.000Z");
    expect(inv.volumes).toEqual([{ mount: "C:\\", label: null, fsType: null, totalGb: 100, usedGb: 50, percent: 100 }]);
    expect(inv.listeningPorts).toHaveLength(1);
    expect(inv.network![0].rxBps).toBe(0);
    expect(inv.system).toEqual({ bootTime: "2026-12-01T00:00:00.000Z", uptimeSec: 86400 });
  });
  it("rejects unknown service kinds", () => {
    expect(parseHostInventory({ services: { kind: "systemd", ok: true, items: [{ name: "a" }] } }).services).toBeNull();
  });
});

describe("windows_service / launchd_job checks", () => {
  it("validates windows service names and drops extra keys", async () => {
    expect(await validateCheckConfig("windows_service", { service: "Spooler", extra: 1 })).toEqual({ ok: true, config: { service: "Spooler" } });
    expect((await validateCheckConfig("windows_service", { service: "Net Driver HPZ12" })).ok).toBe(true);
    expect((await validateCheckConfig("windows_service", { service: "-x" })).ok).toBe(false);
    expect((await validateCheckConfig("windows_service", { service: "a&b" })).ok).toBe(false);
    expect((await validateCheckConfig("windows_service", {})).ok).toBe(false);
  });
  it("validates launchd labels", async () => {
    expect(await validateCheckConfig("launchd_job", { label: "com.apple.Finder" })).toEqual({ ok: true, config: { label: "com.apple.Finder" } });
    expect((await validateCheckConfig("launchd_job", { label: "has space" })).ok).toBe(false);
    expect((await validateCheckConfig("launchd_job", { label: "" })).ok).toBe(false);
  });
  it("has wording for both types", () => {
    expect(issueLabel("windows_service")).toBe("Windows service down");
    expect(componentName("launchd_job", "n", { label: "com.x" })).toBe("com.x");
    expect(componentName("windows_service", "n", { service: "Spooler" })).toBe("Spooler");
  });
});
