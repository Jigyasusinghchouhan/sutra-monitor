"use client";

import { useState } from "react";
import ChecksSection from "@/components/config/ChecksSection";
import WebsitesSection from "@/components/config/WebsitesSection";
import { TabBar } from "@/components/TabBar";

export function ChecksConfigSection() {
  const [subTab, setSubTab] = useState<"all" | "websites">("all");

  return (
    <div className="stack" style={{ gap: 18 }}>
      <TabBar
        label="Checks configuration views"
        active={subTab}
        onChange={(t) => setSubTab(t as "all" | "websites")}
        tabs={[
          { id: "all", label: "All Checks & Services" },
          { id: "websites", label: "Websites & Endpoints" },
        ]}
      />
      {subTab === "all" ? <ChecksSection /> : <WebsitesSection />}
    </div>
  );
}
