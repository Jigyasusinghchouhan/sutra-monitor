import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { UUID_RE } from "@/lib/server-config";
import { bucketSeconds, clampInterfaceHours, OPER_STATUS_LABELS } from "@/lib/network-interfaces";
import type { InterfacesDto } from "@/lib/api-types";

export const runtime = "nodejs";

/** Interface traffic for a network device, from its 'snmp_interfaces' checks: the latest sample per interface (state, speed, in/out bits/sec)
 * plus a bucketed bits/sec series over ?hours= (1-168, default 6; ?history=0 skips the series). Read-only. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail("Server not found.", 404);
  const hours = clampInterfaceHours(request.nextUrl.searchParams.get("hours"));
  const withHistory = request.nextUrl.searchParams.get("history") !== "0";

  const server = await db.query("SELECT 1 FROM servers WHERE id = $1", [id]);
  if (server.rowCount === 0) return fail("Server not found.", 404);

  const checks = await db.query(`SELECT id, name, enabled, interval_sec AS "intervalSec" FROM checks WHERE server_id = $1 AND check_type = 'snmp_interfaces' AND archived_at IS NULL ORDER BY created_at`, [id]);
  const checkIds = checks.rows.map((c) => c.id as string);
  if (checkIds.length === 0) return ok<InterfacesDto>({ checks: [], interfaces: [], hours });

  const latest = await db.query(
    `SELECT DISTINCT ON (check_id, if_index) check_id, if_index, sampled_at, if_name, if_alias, oper_status, speed_bps, in_bps, out_bps, counter_bits
     FROM network_interface_samples WHERE check_id = ANY($1::uuid[]) ORDER BY check_id, if_index, sampled_at DESC`, [checkIds]);

  const series = new Map<string, Array<{ t: string; inBps: number | null; outBps: number | null }>>();
  if (withHistory && latest.rows.length > 0) {
    const history = await db.query(
      `SELECT check_id, if_index, date_bin(make_interval(secs => $3), sampled_at, TIMESTAMPTZ '2000-01-01') AS bucket, avg(in_bps) AS in_bps, avg(out_bps) AS out_bps
       FROM network_interface_samples WHERE check_id = ANY($1::uuid[]) AND sampled_at > now() - make_interval(hours => $2)
       GROUP BY check_id, if_index, bucket ORDER BY bucket`, [checkIds, hours, bucketSeconds(hours)]);
    for (const row of history.rows) {
      const key = `${row.check_id}:${row.if_index}`;
      const list = series.get(key) ?? [];
      list.push({ t: new Date(row.bucket).toISOString(), inBps: row.in_bps === null ? null : Number(row.in_bps), outBps: row.out_bps === null ? null : Number(row.out_bps) });
      series.set(key, list);
    }
  }

  return ok<InterfacesDto>({
    hours,
    checks: checks.rows.map((c) => ({ id: c.id, name: c.name, enabled: c.enabled, intervalSec: c.intervalSec })),
    interfaces: latest.rows.map((r) => ({
      checkId: r.check_id, ifIndex: r.if_index, name: r.if_name, alias: r.if_alias, operStatus: r.oper_status, operStatusLabel: OPER_STATUS_LABELS[r.oper_status] ?? "unknown",
      speedBps: r.speed_bps === null ? null : Number(r.speed_bps), inBps: r.in_bps, outBps: r.out_bps, counterBits: r.counter_bits, sampledAt: new Date(r.sampled_at).toISOString(),
      series: series.get(`${r.check_id}:${r.if_index}`) ?? [],
    })),
  });
}
