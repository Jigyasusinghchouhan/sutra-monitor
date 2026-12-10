"use client";

import SlaReportView from "@/components/reports/SlaReportView";
import ReportSchedules from "@/components/reports/ReportSchedules";

export default function ReportsPage() {
  return (
    <>
      <div className="page-head">
        <div>
          <h1>SLA and uptime reports</h1>
          <p>Uptime by check, server and tag, downtime log, MTTR/MTBF and noisy checks. Maintenance windows are excluded from the maths.</p>
        </div>
      </div>
      <SlaReportView />
      <ReportSchedules />
    </>
  );
}
