/** Pure helpers shared by GET /api/servers/[id]/interfaces and the interface-traffic UI. */
export const OPER_STATUS_LABELS: Record<number, string> = { 1: "up", 2: "down", 3: "testing", 4: "unknown", 5: "dormant", 6: "notPresent", 7: "lowerLayerDown" };

export function clampInterfaceHours(raw: string | null): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), 168) : 6;
}

/** Bucket width so a window yields at most ~120 points (never finer than 30 s). */
export function bucketSeconds(hours: number): number {
  return Math.max(30, Math.ceil((hours * 3600) / 120));
}

/** 1.5e9 -> "1.50 Gbit/s"; null -> "–". */
export function formatBps(bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return "–";
  const units = ["bit/s", "kbit/s", "Mbit/s", "Gbit/s", "Tbit/s"];
  let v = bps, i = 0;
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i += 1; }
  return `${i === 0 ? Math.round(v) : v >= 100 ? v.toFixed(0) : v.toFixed(v >= 10 ? 1 : 2)} ${units[i]}`;
}

/** Utilisation 0-100 of the busier direction, or null without a known link speed or rate. */
export function utilizationPct(inBps: number | null, outBps: number | null, speedBps: number | null): number | null {
  if (!speedBps || speedBps <= 0) return null;
  const busiest = Math.max(inBps ?? -1, outBps ?? -1);
  return busiest < 0 ? null : Math.min(100, (busiest / speedBps) * 100);
}
