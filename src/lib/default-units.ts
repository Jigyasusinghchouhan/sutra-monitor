// The monitor's OWN pieces (its agent, watchdog, flower-monitor timer, and its web/worker containers) are never listed or alerted on.
// Stock Linux units every server ships with. They are neither auto-monitored nor listed, so the dashboard only
// shows what the operator runs. Overrides: MONITOR_IGNORE_UNITS=extra,patterns (a trailing * is a prefix match) and
// MONITOR_KEEP_UNITS=patterns that must never be treated as defaults.

const DEFAULT_PREFIXES = [
  "systemd-", "dbus", "getty@", "serial-getty@", "console-getty", "user@", "user-runtime-dir@", "snap.", "snapd", "cloud-", "apt-daily",
  "ubuntu-advantage", "ua-", "e2scrub", "lvm2-", "dm-event", "multipathd", "polkit", "accounts-daemon", "udisks2", "modemmanager",
  "networkmanager", "network-manager", "networkd-dispatcher", "wpa_supplicant", "avahi-", "bluetooth", "cups", "gdm", "lightdm", "plymouth",
  "packagekit", "fwupd", "thermald", "rtkit-daemon", "unattended-upgrades", "motd-news", "fstrim", "man-db", "logrotate", "sysstat",
  "keyboard-setup", "console-setup", "setvtrgb", "kmod", "apparmor", "blk-availability", "ldconfig", "irqbalance", "rpcbind", "nfs-",
  "open-iscsi", "iscsid", "mdadm", "finalrd", "pollinate", "secureboot-db", "grub-", "hv-", "vgauth", "open-vm-tools", "qemu-guest-agent",
  "modprobe@", "uuidd", "upower", "rbdmap", "zfs-", "fcoe", "kbd", "lm-sensors", "hibinit", "hv_kvp", "connman", "console-screen",
  "getty-static", "acpid", "display-manager", "iscsi", "netplan-", "ovsdb", "ec2-instance-connect", "openntpd",
  "monitor-agent", "monitor-watchdog", "flower-monitor", "serial-", "emergency", "rescue", "initrd-", "sshd-keygen", "ssh-", "dpkg-db-backup", "update-notifier", "apport", "whoopsie", "apt-news", "esm-", "ubuntu-fan", "systemd-",
];
const DEFAULT_NAMES = new Set([
  "cron", "crond", "anacron", "atd", "rsyslog", "syslog", "ssh", "sshd", "ufw", "firewalld", "chrony", "chronyd", "ntp", "ntpd", "ntpsec",
  "auditd", "network", "networking", "resolvconf", "dmesg", "rc-local", "lxcfs", "lxd-agent", "pppd-dns", "procps", "sysfsutils", "zfs-zed", "gpu-manager",
]);

const bare = (unit: string) => unit.replace(/\.(service|timer)$/i, "").toLowerCase();
const parse = (raw: string | undefined) => (raw ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
const matches = (name: string, patterns: string[]) => patterns.some((p) => (p.endsWith("*") ? name.startsWith(p.slice(0, -1)) : name === bare(p) || name === p));

export function isDefaultOsUnit(unit: string, env: Record<string, string | undefined> = process.env): boolean {
  const name = bare(unit);
  if (matches(name, parse(env.MONITOR_KEEP_UNITS))) return false;
  if (matches(name, parse(env.MONITOR_IGNORE_UNITS))) return true;
  return DEFAULT_NAMES.has(name) || DEFAULT_PREFIXES.some((p) => name.startsWith(p));
}

// Containers that belong to the monitor itself (docker compose project "sutra-prod-monitor", its agent). Hidden like stock OS units.
// Extra patterns: MONITOR_IGNORE_CONTAINERS=name1,prefix* (matched on name); MONITOR_KEEP_CONTAINERS=... opts one back in.
const OWN_CONTAINER_PREFIXES = ["sutra-prod-monitor-", "sutra-monitor-", "Sutra-prod-monitor-", "monitor-agent", "monitor-test-", "buildx_buildkit"]; // monitor-test-* = throwaway containers used when testing the monitor itself
const OWN_IMAGE_PARTS = ["sutra-monitor-web", "Sutra-monitor-web", "/monitor-agent"];
export function isMonitorOwnContainer(name: string, image: string | null = null, env: Record<string, string | undefined> = process.env): boolean {
  const n = name.toLowerCase();
  if (matches(n, parse(env.MONITOR_KEEP_CONTAINERS))) return false;
  if (matches(n, parse(env.MONITOR_IGNORE_CONTAINERS))) return true;
  const img = (image ?? "").toLowerCase();
  return OWN_CONTAINER_PREFIXES.some((p) => n.startsWith(p)) || OWN_IMAGE_PARTS.some((p) => img.includes(p));
}
