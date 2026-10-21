"use client";

import { useEffect, useRef, useState } from "react";
import { IconX } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

type TargetType = "systemd_service" | "systemd_timer" | "docker_container" | "pm2_process";
type FailureSnapshot = { receivedAt: string; recentLogs: string[] };

const POLL_ATTEMPTS = 20;
const POLL_DELAY_MS = 700;
const REFRESH_INTERVAL_MS = 10_000;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function LogsModal({ serverId, targetType, target, checkId, onClose }: { serverId: string; targetType: TargetType; target: string; checkId?: string; onClose: () => void }) {
  const [tab, setTab] = useState<"live" | "failures">("live");
  const [liveLog, setLiveLog] = useState("");
  const [liveError, setLiveError] = useState("");
  const [liveLoading, setLiveLoading] = useState(true);
  const [failures, setFailures] = useState<FailureSnapshot[]>([]);
  const cancelledRef = useRef(false);

  useEffect(() => {
    cancelledRef.current = false;

    async function fetchOnce() {
      try {
        const createResponse = await fetch(`/api/servers/${serverId}/logs`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targetType, target, lines: 150 }),
        });
        if (!createResponse.ok) {
          const body = await createResponse.json().catch(() => null);
          if (!cancelledRef.current) { setLiveError(body?.error ?? "Could not request logs."); setLiveLoading(false); }
          return;
        }
        const { requestId } = await createResponse.json() as { requestId: string };
        for (let attempt = 0; attempt < POLL_ATTEMPTS && !cancelledRef.current; attempt++) {
          await sleep(POLL_DELAY_MS);
          const pollResponse = await fetch(`/api/servers/${serverId}/logs/${requestId}`);
          if (!pollResponse.ok) continue;
          const { request } = await pollResponse.json() as { request: { status: string; logText: string | null; errorDetail: string | null } };
          if (request.status === "done") {
            if (!cancelledRef.current) { setLiveLog(request.logText ?? ""); setLiveError(""); setLiveLoading(false); }
            return;
          }
          if (request.status === "failed") {
            if (!cancelledRef.current) { setLiveError(request.errorDetail ?? "Could not fetch logs."); setLiveLoading(false); }
            return;
          }
        }
        if (!cancelledRef.current) { setLiveError("Timed out waiting for the agent to respond."); setLiveLoading(false); }
      } catch {
        if (!cancelledRef.current) { setLiveError("Could not reach the server."); setLiveLoading(false); }
      }
    }

    async function loop() {
      while (!cancelledRef.current) {
        await fetchOnce();
        await sleep(REFRESH_INTERVAL_MS);
      }
    }
    loop();

    return () => { cancelledRef.current = true; };
  }, [serverId, targetType, target]);

  useEffect(() => {
    if (tab !== "failures" || !checkId) return;
    fetch(`/api/checks/${checkId}/results`).then((r) => r.json()).then((p: { results?: Array<{ status: string; receivedAt: string; detail?: Record<string, unknown> }> }) => {
      const withLogs = (p.results ?? [])
        .filter((r) => r.status === "fail" && Array.isArray(r.detail?.recentLogs) && (r.detail!.recentLogs as string[]).length > 0)
        .slice(0, 5)
        .map((r) => ({ receivedAt: r.receivedAt, recentLogs: r.detail!.recentLogs as string[] }));
      setFailures(withLogs);
    }).catch(() => undefined);
  }, [tab, checkId]);

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent variant="Sutra" className="modal logs-modal" style={{ maxWidth: "min(94vw, 1400px)", width: "100%", height: "80vh", display: "flex", flexDirection: "column" }} aria-describedby={undefined}
        onOpenAutoFocus={(e) => e.preventDefault()}>
        <div className="modal-head">
          <DialogTitle variant="Sutra" className="mono" style={{ fontSize: 15 }}>{target}</DialogTitle>
          <DialogClose asChild><Button variant="icon" aria-label="Close"><IconX /></Button></DialogClose>
        </div>
        <Tabs variant="Sutra" value={tab} onValueChange={(v) => setTab(v as "live" | "failures")}>
          <TabsList variant="Sutra" aria-label="Log source" style={{ padding: "0 16px", marginBottom: 0 }}>
            <TabsTrigger variant="Sutra" value="live" className={tab === "live" ? "active" : undefined} aria-controls={undefined}>Live</TabsTrigger>
            {checkId && <TabsTrigger variant="Sutra" value="failures" className={tab === "failures" ? "active" : undefined} aria-controls={undefined}>Recent failures{failures.length > 0 && <span className="count">{failures.length}</span>}</TabsTrigger>}
          </TabsList>
        </Tabs>
        <div style={{ flex: 1, minHeight: 0, padding: 16, overflow: "auto" }}>
          {tab === "live" ? (
            liveLoading ? (
              <div style={{ color: "var(--text-faint)", padding: 20, textAlign: "center" }}>Fetching logs&hellip;</div>
            ) : liveError ? (
              <div style={{ color: "var(--critical-text)", padding: 20, textAlign: "center" }}>{liveError}</div>
            ) : (
              <pre className="mono" style={{ fontSize: 11.5, whiteSpace: "pre-wrap", wordBreak: "break-all", background: "var(--surface-2)", border: "1px solid var(--border)", padding: 12, borderRadius: 8, margin: 0 }}>{liveLog || "No log output."}</pre>
            )
          ) : (
            failures.length === 0 ? (
              <div style={{ color: "var(--text-faint)", padding: 20, textAlign: "center" }}>No failure snapshots recorded yet — captured automatically the next time this fails.</div>
            ) : (
              failures.map((f, i) => (
                <div key={i} style={{ marginBottom: 14 }}>
                  <div className="mono" style={{ fontSize: 11, color: "var(--text-faint)", marginBottom: 4 }}>{new Date(f.receivedAt).toLocaleString()}</div>
                  <pre className="mono" style={{ fontSize: 11.5, whiteSpace: "pre-wrap", wordBreak: "break-all", background: "var(--surface-2)", border: "1px solid var(--critical-border)", borderLeft: "3px solid var(--critical)", padding: 12, borderRadius: 8, margin: 0 }}>{f.recentLogs.join("\n")}</pre>
                </div>
              ))
            )
          )}
        </div>
        <div className="modal-foot" style={{ justifyContent: "space-between" }}>
          <span style={{ color: "var(--text-faint)", fontSize: 11 }}>{tab === "live" ? "Refreshes automatically every 10s" : "Captured at the moment each failure was detected"}</span>
          <DialogClose asChild><Button type="button" variant="ghost">Close</Button></DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
