import type { PoolClient } from "pg";
import type { HostInventory } from "@/lib/host-inventory";

/** Writes one validated heartbeat's host inventory. Each section that is present replaces the stored rows exactly
 * (upsert + prune), so storage per server stays bounded by the caps in host-inventory.ts; an absent section (collector
 * failed / not applicable / older agent) leaves its rows untouched. Runs inside the heartbeat transaction. */
export async function syncHostInventory(tx: PoolClient, serverId: string, inv: HostInventory): Promise<void> {
  if (inv.services) {
    const rows = inv.services.items;
    await tx.query(
      `INSERT INTO server_host_services (server_id, kind, name, display_name, state, start_type, pid, last_exit, updated_at)
       SELECT $1::uuid, $2::text, * , now() FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::int[], $8::int[])
       ON CONFLICT (server_id, kind, name) DO UPDATE SET display_name = EXCLUDED.display_name, state = EXCLUDED.state, start_type = EXCLUDED.start_type,
         pid = EXCLUDED.pid, last_exit = EXCLUDED.last_exit, updated_at = now()`,
      [serverId, inv.services.kind, rows.map((r) => r.name), rows.map((r) => r.displayName), rows.map((r) => r.state), rows.map((r) => r.startType), rows.map((r) => r.pid), rows.map((r) => r.lastExit)],
    );
    await tx.query(`DELETE FROM server_host_services WHERE server_id = $1 AND NOT (kind = $2 AND name = ANY($3::text[]))`, [serverId, inv.services.kind, rows.map((r) => r.name)]);
  }

  if (inv.topProcesses) {
    const rows = inv.topProcesses;
    await tx.query(`DELETE FROM server_top_processes WHERE server_id = $1`, [serverId]);
    if (rows.length > 0) {
      await tx.query(
        `INSERT INTO server_top_processes (server_id, rank, pid, name, cpu_percent, mem_mb, updated_at)
         SELECT $1::uuid, t.rank, t.pid, t.name, t.cpu, t.mem, now() FROM unnest($2::int[], $3::int[], $4::text[], $5::float8[], $6::float8[]) AS t(rank, pid, name, cpu, mem)`,
        [serverId, rows.map((_, i) => i + 1), rows.map((r) => r.pid), rows.map((r) => r.name), rows.map((r) => r.cpuPercent), rows.map((r) => r.memMb)],
      );
    }
  }

  if (inv.scheduledTasks) {
    const rows = inv.scheduledTasks;
    await tx.query(
      `INSERT INTO server_scheduled_tasks (server_id, kind, name, state, last_run, last_result, next_run, updated_at)
       SELECT $1::uuid, t.kind, t.name, t.state, t.last_run, t.last_result, t.next_run, now() FROM unnest($2::text[], $3::text[], $4::text[], $5::timestamptz[], $6::bigint[], $7::timestamptz[]) AS t(kind, name, state, last_run, last_result, next_run)
       ON CONFLICT (server_id, kind, name) DO UPDATE SET state = EXCLUDED.state, last_run = EXCLUDED.last_run, last_result = EXCLUDED.last_result, next_run = EXCLUDED.next_run, updated_at = now()`,
      [serverId, rows.map((r) => r.kind), rows.map((r) => r.name), rows.map((r) => r.state), rows.map((r) => r.lastRun), rows.map((r) => r.lastResult), rows.map((r) => r.nextRun)],
    );
    await tx.query(
      `DELETE FROM server_scheduled_tasks d WHERE d.server_id = $1 AND NOT EXISTS (SELECT 1 FROM unnest($2::text[], $3::text[]) AS keep(kind, name) WHERE keep.kind = d.kind AND keep.name = d.name)`,
      [serverId, rows.map((r) => r.kind), rows.map((r) => r.name)],
    );
  }

  if (inv.volumes) {
    const rows = inv.volumes;
    await tx.query(
      `INSERT INTO server_volumes (server_id, mount, label, fs_type, total_gb, used_gb, percent, updated_at)
       SELECT $1::uuid, *, now() FROM unnest($2::text[], $3::text[], $4::text[], $5::float8[], $6::float8[], $7::float8[])
       ON CONFLICT (server_id, mount) DO UPDATE SET label = EXCLUDED.label, fs_type = EXCLUDED.fs_type, total_gb = EXCLUDED.total_gb, used_gb = EXCLUDED.used_gb, percent = EXCLUDED.percent, updated_at = now()`,
      [serverId, rows.map((r) => r.mount), rows.map((r) => r.label), rows.map((r) => r.fsType), rows.map((r) => r.totalGb), rows.map((r) => r.usedGb), rows.map((r) => r.percent)],
    );
    await tx.query(`DELETE FROM server_volumes WHERE server_id = $1 AND NOT (mount = ANY($2::text[]))`, [serverId, rows.map((r) => r.mount)]);
  }

  if (inv.listeningPorts) {
    const rows = inv.listeningPorts;
    await tx.query(
      `INSERT INTO server_listening_ports (server_id, proto, address, port, process_name, pid, updated_at)
       SELECT $1::uuid, 'tcp', *, now() FROM unnest($2::text[], $3::int[], $4::text[], $5::int[])
       ON CONFLICT (server_id, proto, address, port) DO UPDATE SET process_name = EXCLUDED.process_name, pid = EXCLUDED.pid, updated_at = now()`,
      [serverId, rows.map((r) => r.address), rows.map((r) => r.port), rows.map((r) => r.processName), rows.map((r) => r.pid)],
    );
    await tx.query(
      `DELETE FROM server_listening_ports d WHERE d.server_id = $1 AND NOT EXISTS (SELECT 1 FROM unnest($2::text[], $3::int[]) AS keep(address, port) WHERE keep.address = d.address AND keep.port = d.port AND d.proto = 'tcp')`,
      [serverId, rows.map((r) => r.address), rows.map((r) => r.port)],
    );
  }

  if (inv.network) {
    const rows = inv.network;
    await tx.query(
      `INSERT INTO server_net_interfaces (server_id, name, rx_bps, tx_bps, updated_at)
       SELECT $1::uuid, *, now() FROM unnest($2::text[], $3::float8[], $4::float8[])
       ON CONFLICT (server_id, name) DO UPDATE SET rx_bps = EXCLUDED.rx_bps, tx_bps = EXCLUDED.tx_bps, updated_at = now()`,
      [serverId, rows.map((r) => r.name), rows.map((r) => r.rxBps), rows.map((r) => r.txBps)],
    );
    await tx.query(`DELETE FROM server_net_interfaces WHERE server_id = $1 AND NOT (name = ANY($2::text[]))`, [serverId, rows.map((r) => r.name)]);
  }

  if (inv.system && (inv.system.bootTime || inv.system.uptimeSec !== null)) {
    await tx.query(`UPDATE servers SET boot_time = $2, uptime_sec = $3 WHERE id = $1`, [serverId, inv.system.bootTime, inv.system.uptimeSec]);
  }
}
