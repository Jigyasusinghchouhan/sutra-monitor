import { AlertRulesPanel } from "@/components/alert-rules/AlertRulesPanel";

export default function AlertRulesPage() {
  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Alert rules</h1><p>Open an incident when a metric crosses a threshold, goes silent or jumps. Rules use the normal incident and notification pipeline.</p></div>
      </div>
      <AlertRulesPanel />
    </div>
  );
}
