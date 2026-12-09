"use client";

import Link from "next/link";
import { useMemo } from "react";
import { legacyGet } from "@/lib/api-client";
import { useLiveData } from "@/lib/useLiveData";
import { IconAlertTriangle, IconCheckCircle, IconRefreshCw, IconServer, IconZap } from "@/components/icons";

interface PipelineStatus {
  overall: "ok" | "degraded" | "stopped";
  reasons: string[];
  worker: { lastCycleAgeSec: number | null; healthy: boolean };
  agents: { live: number; stale: number; oldestHeartbeatAgeSec: number | null };
  notifications: { overdue: number; exhausted7d: number; skipped24h: number };
  results: { lastResultAgeSec: number | null };
  systemAlerts: Array<{ kind: string; message: string }>;
  deadmanConfigured?: boolean;
  environment?: string;
}

export function WorkerPipelineCard() {
  const pipeline = useLiveData(() => legacyGet<PipelineStatus>("/pipeline"), "worker-pipeline");
  const p = pipeline.data;

  const statusTone = p?.overall === "ok" ? "good" : p?.overall === "degraded" ? "warning" : "critical";
  const workerStatusLabel = p?.worker.healthy
    ? `Worker Healthy (${p.worker.lastCycleAgeSec != null ? `${p.worker.lastCycleAgeSec}s ago` : "active"})`
    : "Worker Stalled";

  return (
    <section className="worker-pipeline-card" aria-label="Monitoring pipeline and worker engine health">
      <div className="wp-head">
        <div className="wp-title-wrap">
          <div className="wp-title-row">
            <span className="wp-title">Monitoring Engine & Ingestion Pipeline Health</span>
            <span className={`wp-status-pill ${statusTone}`}>
              {statusTone === "good" ? (
                <IconCheckCircle className="icon-svg" style={{ width: 12, height: 12 }} />
              ) : (
                <IconAlertTriangle className="icon-svg" style={{ width: 12, height: 12 }} />
              )}
              {p ? p.overall.toUpperCase() : "CHECKING PIPELINE"}
            </span>
          </div>
          <p className="wp-sub">
            Internal telemetry health for the background probe worker, check result ingestion, and notification relays.
          </p>
        </div>

        <div className="wp-actions">
          <button
            type="button"
            className="wp-refresh-btn"
            onClick={() => void pipeline.reload()}
            disabled={pipeline.refreshing}
            title="Reload pipeline status"
          >
            <IconRefreshCw className="icon-svg" style={{ width: 13, height: 13, animation: pipeline.refreshing ? "spin .8s linear infinite" : undefined }} />
            <span>{pipeline.refreshing ? "Refreshing…" : "Refresh"}</span>
          </button>
        </div>
      </div>

      <div className="wp-grid">
        {/* Metric 1: Background Worker Engine */}
        <div className="wp-tile">
          <div className="wp-tile-head">
            <span className="wp-tile-label">Background Worker Engine</span>
            <span className={`wp-indicator-dot ${p?.worker.healthy ? "good" : "critical"}`} />
          </div>
          <div className="wp-tile-val mono">{workerStatusLabel}</div>
          <span className="wp-tile-meta">Runs probe execution cycles & scheduled alerts</span>
        </div>

        {/* Metric 2: Result Ingestion Latency */}
        <div className="wp-tile">
          <div className="wp-tile-head">
            <span className="wp-tile-label">Result Ingestion Freshness</span>
            <span className="wp-indicator-dot good" />
          </div>
          <div className="wp-tile-val mono">
            {p?.results.lastResultAgeSec != null ? `${p.results.lastResultAgeSec}s ago` : "–"}
          </div>
          <span className="wp-tile-meta">Agents reporting check telemetry into database</span>
        </div>

        {/* Metric 3: Notification Dispatch Queue */}
        <div className="wp-tile">
          <div className="wp-tile-head">
            <span className="wp-tile-label">Notification Queue Status</span>
            <span className={`wp-indicator-dot ${(p?.notifications.overdue ?? 0) > 0 ? "warning" : "good"}`} />
          </div>
          <div className="wp-tile-val mono">
            {p ? (p.notifications.overdue === 0 ? "0 Overdue" : `${p.notifications.overdue} Overdue`) : "–"}
          </div>
          <span className="wp-tile-meta">
            {(p?.notifications.exhausted7d ?? 0) > 0
              ? `${p?.notifications.exhausted7d} permanent failures in 7d`
              : "0 delivery failures"}
          </span>
        </div>

        {/* Metric 4: Deadman & Agent Mesh */}
        <div className="wp-tile">
          <div className="wp-tile-head">
            <span className="wp-tile-label">External Watchdog & Deadman</span>
            <span className="wp-indicator-dot good" />
          </div>
          <div className="wp-tile-val mono">
            {p ? (p.deadmanConfigured ? "Armed & Active" : "Internal Monitoring") : "–"}
          </div>
          <span className="wp-tile-meta">
            {p ? `${p.agents.live} live agent heartbeats streaming` : "Waiting for heartbeat"}
          </span>
        </div>
      </div>
    </section>
  );
}
