"use client";

import { useEffect, type ReactNode } from "react";
import { DownFor } from "./DownFor";
import { refreshDownSince, useDownSince } from "./useDownSince";

/** <DownFor /> for one check of one server, fed by GET /api/servers/{serverId}/down-since (one shared request per
 * server). Renders `fallback` (default nothing) when there is no check id or the check is not currently failing. */
export function CheckDownFor({ serverId, checkId, prefix, compact = true, className, fallback = null }: {
  serverId: string; checkId: string | null | undefined; prefix?: string; compact?: boolean; className?: string; fallback?: ReactNode;
}) {
  const map = useDownSince(checkId ? serverId : null);
  const since = checkId && map ? map[checkId] ?? null : null;
  const missing = Boolean(checkId && map && !map[checkId]);
  // The row says failing but the cached map does not know it yet (it just turned failing): refetch, throttled.
  useEffect(() => { if (missing) refreshDownSince(serverId); }, [missing, serverId]);
  return <DownFor since={since} prefix={prefix} compact={compact} className={className} fallback={fallback} />;
}
