"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { StatusEventDto } from "@/lib/api-types";
import { ageFromIso } from "@/lib/ui-format";
import { IconCheckCircle, IconList } from "@/components/icons";

interface AuditEntry {
  id: string;
  action: string;
  targetType: string;
  targetId: string | null;
  detail: Record<string, unknown> | null;
  createdAt: string;
  actorEmail: string | null;
}

interface ChangeIntelligenceCardProps {
  activity: StatusEventDto[] | null | undefined;
}

export function ChangeIntelligenceCard({ activity }: ChangeIntelligenceCardProps) {
  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    fetch("/api/audit-log")
      .then((r) => r.json())
      .then((p: { entries?: AuditEntry[] }) => {
        if (p.entries) setAuditEntries(p.entries.slice(0, 5));
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, []);

  const realEvents = activity?.slice(0, 5) ?? [];

  return (
    <section className="change-intel-card" aria-label="Change intelligence and audit trail correlation">
      <div className="ci-head">
        <div className="ci-title-wrap">
          <div className="ci-title-row">
            <span className="ci-title">Audit Trail & Real Change Intelligence</span>
            <span className="ci-badge good">
              <IconCheckCircle className="icon-svg" style={{ width: 12, height: 12 }} />
              Active Audit Telemetry
            </span>
          </div>
          <p className="ci-sub">
            Real configuration mutations, administrative actions, and downstream status events from the audit log.
          </p>
        </div>

        <div className="ci-actions">
          <Link href="/audit-log" className="ci-link-btn">
            View All ({auditEntries.length > 0 ? `${auditEntries.length}+` : "Audit Log"}) &rarr;
          </Link>
        </div>
      </div>

      <div className="ci-grid">
        {/* Left Column: Real Audit Log Entries */}
        <div className="ci-col">
          <span className="ci-col-label">Recent Operator Changes (Live Audit Log)</span>
          {!loaded ? (
            <div className="ci-empty">Loading audit records&hellip;</div>
          ) : auditEntries.length === 0 ? (
            <div className="ci-empty">No configuration modifications recorded yet.</div>
          ) : (
            <div className="ci-deploys-list">
              {auditEntries.map((e) => (
                <div key={e.id} className="ci-deploy-item">
                  <div className="ci-deploy-head">
                    <span className="mono ci-commit-tag">{e.action}</span>
                    <span className="ci-deploy-time mono">{ageFromIso(e.createdAt)}</span>
                    <span className="ci-deploy-env mono">{e.targetType}</span>
                  </div>
                  <div className="ci-deploy-title truncate">
                    {e.detail ? Object.entries(e.detail).map(([k, v]) => `${k}: ${String(v)}`).join(" · ") : `Target: ${e.targetId ?? e.targetType}`}
                  </div>
                  <div className="ci-deploy-footer">
                    <span className="ci-author mono">{e.actorEmail ?? "system"}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right Column: Real Status Events */}
        <div className="ci-col">
          <span className="ci-col-label">Real Infrastructure Events</span>
          <div className="ci-events-box">
            {realEvents.length === 0 ? (
              <div className="ci-empty">No status events in current 24h window.</div>
            ) : (
              <div className="ci-correlated-feed">
                {realEvents.map((ev) => (
                  <div key={ev.id} className="ci-event-row">
                    <div className="ci-ev-dot" />
                    <div className="ci-ev-main">
                      <span className="ci-ev-type mono">{ev.type}</span>
                      <span className="ci-ev-detail truncate">
                        {[ev.serverName, ev.subject, ev.detail].filter(Boolean).join(" · ")}
                      </span>
                    </div>
                    <time className="ci-ev-time mono">{ageFromIso(ev.at)}</time>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
