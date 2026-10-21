"use client";

import { ServerManagementSection } from "@/components/config/ServerManagementSection";
import { ServersSubnav } from "@/components/ServersSubnav";

export default function ServersConfigurationPage() {
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Servers</h1>
          <p>Add, edit and remove monitored servers.</p>
        </div>
      </div>
      <ServersSubnav active="config" />
      <ServerManagementSection />
    </div>
  );
}
