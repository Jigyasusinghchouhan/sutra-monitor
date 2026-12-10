"use client";

import { use, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { StatusBadge } from "@/components/ui";
import { IconChevronLeft } from "@/components/icons";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@/components/ui/table";
import { CheckDownFor } from "@/components/features/f03-downfor";
import { ApiFlowSteps } from "@/components/config/ApiFlowSteps";
import { StreakDuration } from "@/components/websites/StreakDuration";
import { CheckLocations } from "@/components/checks/CheckLocations";
import { SslExpiryBadge } from "@/components/websites/SslExpiryBadge";
import type { SslCertificateInfo } from "@/lib/website-streaks";

type Check = {
  id: string; name: string; checkType: string; serverId: string | null; serverName?: string;
  config: Record<string, unknown>; intervalSec: number; failureThreshold: number; recoveryThreshold: number;
  severity: string; enabled: boolean; latestStatus?: "ok" | "fail" | "unknown"; lastObservedAt?: string;
};
type Result = { status: "ok" | "fail" | "unknown"; latencyMs: number | null; detail: Record<string, unknown>; source: string; receivedAt: string };

/** The agent/worker always includes a `target` field identical across every row for this check —
 * redundant once you're already looking at that check's own page, so it's dropped here.
 * `recentLogs` (captured automatically on failure) is a multi-line blob, shown properly via the
 * Logs modal's "Recent failures" tab on the Services/Docker pages instead of this inline table. */
function formatDetail(detail: Record<string, unknown>): { key: string; value: string; critical: boolean }[] {
  return Object.entries(detail)
    .filter(([key, value]) => key !== "target" && key !== "recentLogs" && !(key === "steps" && Array.isArray(value)))
    .map(([key, value]) => {
      let formatted = "-";
      if (value === null) {
        formatted = "-";
      } else if (typeof value === "boolean") {
        formatted = value ? "yes" : "no";
      } else if (key === "ssl" && typeof value === "object" && value !== null) {
        const s = value as Record<string, unknown>;
        formatted = `${s.daysRemaining != null ? `${s.daysRemaining}d left` : "active"}${s.issuer ? ` · ${s.issuer}` : ""}${s.validTo ? ` · exp ${s.validTo}` : ""}`;
      } else if (typeof value === "object") {
        formatted = JSON.stringify(value);
      } else {
        formatted = String(value);
      }
      return {
        key,
        value: formatted,
        critical: (key === "crashLooping" || key === "lastRunFailed" || key === "expired") && (value === true || value === "true"),
      };
    });
}

export default function CheckDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [check, setCheck] = useState<Check | null>(null);
  const [results, setResults] = useState<Result[]>([]);
  const [streakSince, setStreakSince] = useState<string | null>(null);
  const [sslCert, setSslCert] = useState<SslCertificateInfo | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [restartMessage, setRestartMessage] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [confirmRestart, setConfirmRestart] = useState(false);

  async function performRemoveCheck() {
    if (!check) return;
    const response = await fetch(`/api/checks/${check.id}`, { method: "DELETE" });
    if (response.ok) router.push(check.checkType === "website" || check.checkType === "ssl" ? "/websites" : "/servers");
  }

  async function performRestart() {
    if (!check?.serverId) return;
    const commandType = check.checkType === "systemd_service" ? "restart_service" : "restart_container";
    const target = String(check.config.unit ?? check.config.container ?? "");
    if (!target) return;
    setRestarting(true); setRestartMessage("");
    const response = await fetch(`/api/servers/${check.serverId}/commands`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ commandType, target }) });
    const payload = await response.json().catch(() => null);
    setRestarting(false);
    setRestartMessage(response.ok ? "Restart requested — the agent will pick it up within a few seconds." : payload?.error ?? "Could not request restart.");
  }

  useEffect(() => {
    const refresh = () => {
      Promise.all([
        fetch("/api/checks"),
        fetch(`/api/checks/${id}/results`),
        fetch("/api/websites/streaks").catch(() => null),
      ]).then(async ([cr, rr, sr]) => {
        const cp = await cr.json() as { checks?: Check[] };
        const match = cp.checks?.find((c) => c.id === id) ?? null;
        setCheck(match); setNotFound(!match);
        if (rr.ok) { const rp = await rr.json() as { results?: Result[] }; setResults(rp.results ?? []); }
        if (sr && sr.ok) {
          const sp = await sr.json() as { data?: { streaks: Record<string, { since: string }>; ssl: Record<string, SslCertificateInfo> } };
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the API wraps the payload as {data} or returns it bare
          const d = sp.data ?? (sp as any);
          if (d?.streaks?.[id]?.since) setStreakSince(d.streaks[id].since);
          if (d?.ssl?.[id]) setSslCert(d.ssl[id]);
        }
      }).catch(() => undefined);
    };
    refresh();
    const timer = window.setInterval(refresh, 15000);
    return () => window.clearInterval(timer);
  }, [id]);

  if (notFound) return <div className="page"><Button asChild variant="ghost" size="sm"><Link href="/websites"><IconChevronLeft />Back to websites</Link></Button><Card style={{ padding: 40, textAlign: "center", color: "var(--text-faint)", marginTop: 16 }}>Check not found.</Card></div>;
  if (!check) return <div className="page"><Button asChild variant="ghost" size="sm"><Link href="/websites"><IconChevronLeft />Back to websites</Link></Button></div>;

  const isWebsiteOrSsl = check.checkType === "website" || check.checkType === "ssl";
  const status = check.latestStatus === "ok" ? "good" : check.latestStatus === "fail" ? "critical" : "unknown";
  const target = String(check.config.url ?? check.config.hostname ?? check.config.unit ?? check.config.container ?? "-");
  const passCount = results.filter((r) => r.status === "ok").length;
  const passPct = results.length ? Math.round((passCount / results.length) * 100) : null;
  const passTone = passPct == null ? "" : passPct >= 95 ? "good" : passPct >= 75 ? "warning" : "critical";

  return (
    <div className="page fade-in">
      <Button asChild variant="ghost" size="sm"><Link href={check.serverId ? `/servers/${check.serverId}?tab=checks` : (isWebsiteOrSsl ? "/websites" : "/configuration?tab=checks")} style={{ marginBottom: 14 }}><IconChevronLeft />Back</Link></Button>
      <div className="page-head">
        <div><h1>{check.name}</h1><p className="mono">{check.checkType.replaceAll("_", " ")} &middot; {target}</p></div>
        <div className="page-actions" style={{ flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <StatusBadge status={status} label={status === "good" ? "PASSING" : status === "critical" ? "FAILING" : "NO RESULT"} withIcon />
          {check.serverId && check.latestStatus === "fail" && <CheckDownFor serverId={check.serverId} checkId={check.id} compact={false} />}
          {isWebsiteOrSsl && (
            <>
              <StreakDuration status={check.latestStatus ?? "unknown"} since={streakSince} />
              <SslExpiryBadge ssl={sslCert} />
            </>
          )}
          {check.serverId && (check.checkType === "systemd_service" || check.checkType === "docker_container") && (
            <Button variant="secondary" size="sm" disabled={restarting} onClick={() => setConfirmRestart(true)}>{restarting ? "Requesting…" : "Restart"}</Button>
          )}
          <Button asChild variant="secondary" size="sm"><Link href={isWebsiteOrSsl ? "/websites" : "/configuration?tab=checks"}>Edit</Link></Button>
          <Button variant="danger" size="sm" onClick={() => setConfirmRemove(true)}>Remove</Button>
        </div>
      </div>
      {restartMessage && <p style={{ color: "var(--text-faint)", fontSize: 12, margin: "-10px 0 10px" }}>{restartMessage}</p>}

      <div className="metric-row metric-row-5">
        <div className="metric-tile"><div className="label">Interval</div><div className="value tabular" style={{ fontSize: 20 }}>{check.intervalSec}s</div></div>
        <div className="metric-tile"><div className="label">Failure threshold</div><div className="value tabular" style={{ fontSize: 20 }}>{check.failureThreshold}</div></div>
        <div className="metric-tile"><div className="label">Recovery threshold</div><div className="value tabular" style={{ fontSize: 20 }}>{check.recoveryThreshold}</div></div>
        <div className="metric-tile"><div className="label">Severity</div><div className="value" style={{ fontSize: 15, textTransform: "capitalize" }}>{check.severity}</div></div>
        <div className="metric-tile"><div className="label">Pass rate (recent)</div><div className={`value tabular ${passTone}`} style={{ fontSize: 20 }}>{passPct != null ? `${passPct}%` : "—"}</div></div>
      </div>

      {["website", "ssl", "dns", "tcp"].includes(check.checkType) && <CheckLocations checkId={check.id} />}

      {check.checkType === "api_flow" && results[0] && (
        <Card style={{ marginBottom: 16 }}>
          <CardHeader><h2>Latest run, step by step</h2></CardHeader>
          <div style={{ padding: 12 }}><ApiFlowSteps detail={results[0].detail} /></div>
        </Card>
      )}
      <Card>
        <CardHeader><h2>Recent results ({results.length})</h2><span className="mono" style={{ fontSize: 11, color: "var(--text-faint)" }}>Server: {check.serverId ? <Link href={`/servers/${check.serverId}`} style={{ color: "var(--accent)" }}>{check.serverName}</Link> : "worker-run"}</span></CardHeader>
        <div className="table-wrap" style={{ border: "none", borderRadius: 0 }}>
          <Table variant="Sutra">
            <TableHeader><TableRow><TableHead>Status</TableHead><TableHead>Latency</TableHead><TableHead>Source</TableHead><TableHead>Detail</TableHead><TableHead>Received</TableHead></TableRow></TableHeader>
            <TableBody>
              {results.map((r, i) => {
                const s = r.status === "ok" ? "good" : r.status === "fail" ? "critical" : "unknown";
                const detail = formatDetail(r.detail ?? {});
                return (
                  <TableRow key={`${r.receivedAt}-${i}`}>
                    <TableCell><StatusBadge status={s} label={r.status} /></TableCell>
                    <TableCell className="mono">{r.latencyMs != null ? `${r.latencyMs}ms` : "-"}</TableCell>
                    <TableCell>{r.source}</TableCell>
                    <TableCell style={{ fontSize: 11.5 }}>
                      {detail.length === 0 ? <span style={{ color: "var(--text-faint)" }}>-</span> : detail.map((d, j) => (
                        <span key={d.key} style={{ color: d.critical ? "var(--critical-text)" : "var(--text-secondary)", fontWeight: d.critical ? 700 : 400 }}>
                          {j > 0 && " · "}{d.key}: {d.value}
                        </span>
                      ))}
                    </TableCell>
                    <TableCell className="mono">{new Date(r.receivedAt).toLocaleString()}</TableCell>
                  </TableRow>
                );
              })}
              {results.length === 0 && <TableRow><TableCell colSpan={5} style={{ textAlign: "center", padding: 30, color: "var(--text-faint)" }}>No results recorded yet.</TableCell></TableRow>}
            </TableBody>
          </Table>
        </div>
      </Card>

      <ConfirmDialog
        open={confirmRemove}
        title="Remove Check"
        description={
          <span>
            Remove check <strong>&ldquo;{check.name}&rdquo;</strong>? This stops monitoring it and hides its history.
          </span>
        }
        confirmLabel="Remove Check"
        confirmVariant="danger"
        onConfirm={performRemoveCheck}
        onClose={() => setConfirmRemove(false)}
      />

      <ConfirmDialog
        open={confirmRestart}
        title="Restart Target"
        description={
          <span>
            Restart <strong>{target}</strong> on <strong>{check.serverName ?? "this server"}</strong>? This command runs immediately on the host.
          </span>
        }
        confirmLabel="Restart Target"
        confirmVariant="primary"
        onConfirm={performRestart}
        onClose={() => setConfirmRestart(false)}
      />
    </div>
  );
}
