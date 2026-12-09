"use client";

import { useTabParam } from "@/lib/useTabParam";
import { TabBar } from "@/components/TabBar";
import { ServerManagementSection } from "@/components/config/ServerManagementSection";
import MaintenanceSection from "@/components/config/MaintenanceSection";
import { ChecksConfigSection } from "@/components/config/ChecksConfigSection";
import { ThresholdsConfigSection } from "@/components/config/ThresholdsConfigSection";
import NotificationSettingsSection from "@/components/config/NotificationSettingsSection";
import UsersSection from "@/components/settings/UsersSection";
import AuditLogSection from "@/components/AuditLogSection";
import { Button } from "@/components/ui/button";

const TABS = [
  "servers",
  "maintenance",
  "checks",
  "thresholds",
  "notifications",
  "users",
  "audit",
  "monitoring",
] as const;

export default function ConfigurationPage() {
  const [tab, setTab] = useTabParam(TABS, "servers");

  const activeTabForBar = tab === "monitoring" ? "checks" : tab;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Configuration</h1>
          <p>Monitored servers, maintenance windows, health checks, alert thresholds, notifications, users, and audit trail.</p>
        </div>
      </div>

      <TabBar
        label="Configuration sections"
        active={activeTabForBar}
        onChange={(t) => setTab(t as (typeof TABS)[number])}
        tabs={[
          { id: "servers", label: "Servers" },
          { id: "maintenance", label: "Maintenance" },
          { id: "checks", label: "Health Checks" },
          { id: "thresholds", label: "Thresholds & SLA" },
          { id: "notifications", label: "Notifications" },
          { id: "users", label: "Users" },
          { id: "audit", label: "Audit Log" },
        ]}
      />

      {tab === "servers" && <ServerManagementSection />}
      {tab === "maintenance" && <MaintenanceSection />}
      {tab === "checks" && <ChecksConfigSection />}
      {tab === "thresholds" && <ThresholdsConfigSection />}
      {tab === "notifications" && <NotificationSettingsSection />}
      {tab === "users" && <UsersSection />}
      {tab === "audit" && <AuditLogSection />}

      {tab === "monitoring" && (
        <div className="stack" style={{ gap: 16 }}>
          <div
            className="banner banner-info"
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 12,
            }}
          >
            <span>
              <strong>Monitoring Configuration:</strong> Health checks, thresholds, and maintenance windows now have dedicated tabs for faster access.
            </span>
            <div style={{ display: "flex", gap: 8 }}>
              <Button variant="secondary" size="sm" onClick={() => setTab("checks")}>
                Health Checks
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setTab("thresholds")}>
                Thresholds & SLA
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setTab("maintenance")}>
                Maintenance Windows
              </Button>
            </div>
          </div>
          <ChecksConfigSection />
        </div>
      )}
    </div>
  );
}
