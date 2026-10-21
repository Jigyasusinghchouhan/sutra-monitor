"use client";

import { useState } from "react";
import ThresholdsSection from "@/components/settings/ThresholdsSection";
import AlertRulesSection from "@/components/config/AlertRulesSection";
import UptimeSection from "@/components/config/UptimeSection";
import { TabBar } from "@/components/TabBar";

export function ThresholdsConfigSection() {
  const [subTab, setSubTab] = useState<"resources" | "rules" | "uptime">("resources");

  return (
    <div className="stack" style={{ gap: 18 }}>
      <TabBar
        label="Threshold and rule views"
        active={subTab}
        onChange={(t) => setSubTab(t as "resources" | "rules" | "uptime")}
        tabs={[
          { id: "resources", label: "Resource Limits" },
          { id: "rules", label: "Alert Rules & Severity" },
          { id: "uptime", label: "SLA Targets & Uptime" },
        ]}
      />
      {subTab === "resources" && <ThresholdsSection />}
      {subTab === "rules" && <AlertRulesSection />}
      {subTab === "uptime" && <UptimeSection />}
    </div>
  );
}
