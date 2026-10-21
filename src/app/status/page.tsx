"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { IconAlertTriangle, IconCheckCircle, IconRefreshCw } from "@/components/icons";
import { ThemeToggle } from "@/components/features/f12-theme/ThemeToggle";
import { Card, CardHeader, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

type StatusCheck = { id: string; name: string; status: "operational" | "down" | "unknown"; uptimePct30d: number | null };
type StatusResponse = { overall: "operational" | "down" | "unknown"; checks: StatusCheck[]; generatedAt: string };

export default function PublicStatusPage() {
  const [data, setData] = useState<StatusResponse | null>(null);
  const [error, setError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  function load() {
    setRefreshing(true);
    fetch("/api/status")
      .then((r) => r.json())
      .then((p: StatusResponse) => {
        setData(p);
        setError(false);
      })
      .catch(() => setError(true))
      .finally(() => setRefreshing(false));
  }

  useEffect(() => {
    load();
    const timer = window.setInterval(load, 30000);
    return () => window.clearInterval(timer);
  }, []);

  const totalChecks = data?.checks.length ?? 0;
  const operationalCount = data?.checks.filter((c) => c.status === "operational").length ?? 0;
  const downCount = data?.checks.filter((c) => c.status === "down").length ?? 0;
  const uptimes = data?.checks.map((c) => c.uptimePct30d).filter((v): v is number => typeof v === "number") ?? [];
  const avgUptime = uptimes.length > 0 ? (uptimes.reduce((a, b) => a + b, 0) / uptimes.length).toFixed(2) : "100.00";

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)", display: "flex", flexDirection: "column" }}>
      {/* Top status bar */}
      <header style={{
        background: "var(--surface-1)",
        borderBottom: "1px solid var(--border)",
        padding: "14px 24px",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        position: "sticky",
        top: 0,
        zIndex: 20,
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="Sutra" style={{ height: 26, width: "auto" }} />
          <span style={{
            fontSize: 12,
            fontWeight: 700,
            textTransform: "uppercase",
            letterSpacing: "0.1em",
            color: "var(--accent)",
            background: "var(--accent-wash)",
            padding: "2px 8px",
            borderRadius: 6,
          }}>
            Status
          </span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <ThemeToggle />
          <button
            type="button"
            onClick={load}
            style={{
              background: "var(--surface-2)",
              border: "1px solid var(--border)",
              borderRadius: 8,
              padding: "6px 10px",
              cursor: "pointer",
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              fontSize: 12,
              color: "var(--text-secondary)",
            }}
            title="Refresh status"
            aria-label="Refresh status"
          >
            <IconRefreshCw className={`icon-svg ${refreshing ? "spin" : ""}`} style={{ width: 13, height: 13 }} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>
      </header>

      {/* Main content */}
      <main style={{ flex: 1, maxWidth: 860, width: "100%", margin: "0 auto", padding: "32px 20px 64px" }}>
        {error ? (
          <div className="banner banner-critical" role="alert" style={{ marginBottom: 24 }}>
            <IconAlertTriangle className="icon-svg" />
            <span>Unable to load live system status right now. Automatically retrying...</span>
          </div>
        ) : !data ? (
          <Card style={{ padding: 48, textAlign: "center", color: "var(--text-faint)" }}>
            <p style={{ margin: 0 }}>Connecting to status monitoring services&hellip;</p>
          </Card>
        ) : (
          <>
            {/* System Status Hero Banner */}
            <div style={{
              background: data.overall === "operational" ? "var(--good-wash)" : "var(--critical-wash)",
              border: `1px solid ${data.overall === "operational" ? "var(--good-border)" : "var(--critical-border)"}`,
              borderRadius: "var(--radius-lg)",
              padding: "24px 28px",
              marginBottom: 24,
              display: "flex",
              alignItems: "center",
              gap: 16,
              boxShadow: "var(--shadow-card)",
            }}>
              {data.overall === "operational" ? (
                <IconCheckCircle className="icon-svg" style={{ width: 32, height: 32, color: "var(--good)", flexShrink: 0 }} />
              ) : (
                <IconAlertTriangle className="icon-svg" style={{ width: 32, height: 32, color: "var(--critical)", flexShrink: 0 }} />
              )}
              <div>
                <h1 style={{
                  fontSize: 20,
                  fontWeight: 700,
                  margin: 0,
                  color: data.overall === "operational" ? "var(--good-text)" : "var(--critical-text)",
                }}>
                  {data.overall === "operational" ? "All Systems Operational" : "Service Disruption Detected"}
                </h1>
                <p style={{
                  margin: "4px 0 0",
                  fontSize: 13,
                  color: "var(--text-secondary)",
                }}>
                  {data.overall === "operational"
                    ? "All production APIs, workers, and website services are responding normally."
                    : "One or more monitored endpoints or infrastructure components are experiencing issues."}
                </p>
              </div>
            </div>

            {/* High-level metrics */}
            <div className="metric-row metric-row-3" style={{ marginBottom: 24 }}>
              <div className="metric-tile">
                <div className="label">Monitored Services</div>
                <div className="value tabular">{totalChecks}</div>
              </div>
              <div className="metric-tile">
                <div className="label">30-Day Availability</div>
                <div className={`value tabular ${Number(avgUptime) >= 99 ? "good" : "warning"}`}>{avgUptime}%</div>
              </div>
              <div className="metric-tile">
                <div className="label">Active Incidents</div>
                <div className={`value tabular ${downCount > 0 ? "critical" : "good"}`}>{downCount}</div>
              </div>
            </div>

            {/* Service status list */}
            <Card>
              <CardHeader style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
                <h2>Monitored Services</h2>
                <span className="mono" style={{ fontSize: 11.5, color: "var(--text-faint)" }}>
                  {operationalCount} of {totalChecks} operational
                </span>
              </CardHeader>
              <CardContent style={{ padding: 0 }}>
                {data.checks.length === 0 ? (
                  <div style={{ padding: "40px 20px", textAlign: "center", color: "var(--text-faint)", fontSize: 13 }}>
                    No public services have been configured yet.
                  </div>
                ) : (
                  <div>
                    {data.checks.map((check, i) => {
                      const isUp = check.status === "operational";
                      const isDown = check.status === "down";
                      return (
                        <div
                          key={check.id}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            padding: "16px 20px",
                            borderTop: i === 0 ? "none" : "1px solid var(--border)",
                            gap: 12,
                            flexWrap: "wrap",
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 200 }}>
                            <span style={{
                              width: 9,
                              height: 9,
                              borderRadius: "50%",
                              background: isUp ? "var(--good)" : isDown ? "var(--critical)" : "var(--unknown)",
                              boxShadow: isUp ? "0 0 0 3px var(--good-wash)" : isDown ? "0 0 0 3px var(--critical-wash)" : undefined,
                              flexShrink: 0,
                            }} />
                            <strong style={{ fontSize: 14, color: "var(--text-primary)" }}>{check.name}</strong>
                          </div>

                          <div style={{ display: "flex", alignItems: "center", gap: 16, marginLeft: "auto" }}>
                            {check.uptimePct30d !== null && (
                              <div className="mono" style={{ fontSize: 12, color: "var(--text-secondary)", textAlign: "right" }}>
                                <strong>{check.uptimePct30d.toFixed(2)}%</strong>
                                <span style={{ color: "var(--text-faint)", fontSize: 10.5, marginLeft: 4 }}>30d</span>
                              </div>
                            )}
                            <Badge variant={isUp ? "good" : isDown ? "critical" : "chip"}>
                              {isUp ? "Operational" : isDown ? "Down" : "Unknown"}
                            </Badge>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Refresh timestamp */}
            <div style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginTop: 20,
              fontSize: 11.5,
              color: "var(--text-faint)",
              flexWrap: "wrap",
              gap: 8,
            }}>
              <span>Updated {new Date(data.generatedAt).toLocaleString()} &middot; Refreshes automatically</span>
              <Link href="/login" style={{ color: "var(--accent)", textDecoration: "none" }}>
                Sutra Team Login &rarr;
              </Link>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
