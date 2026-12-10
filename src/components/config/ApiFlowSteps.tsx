import { StatusBadge } from "@/components/ui";
import { parseFlowDetail } from "@/lib/api-flow-form";

/** Per-step timing and status of one api_flow run (check_results.detail). Renders nothing for other result shapes. */
export function ApiFlowSteps({ detail }: { detail: unknown }) {
  const steps = parseFlowDetail(detail);
  if (!steps || steps.length === 0) return null;
  const error = typeof (detail as { error?: unknown }).error === "string" ? (detail as { error: string }).error : null;
  return (
    <div style={{ display: "grid", gap: 6 }}>
      {error && <p style={{ margin: 0, fontSize: 12, color: "var(--critical-text)" }}>{error}</p>}
      {steps.map((s) => (
        <div key={s.index} style={{ border: "1px solid var(--border)", borderRadius: 6, padding: 8, opacity: s.status === "skipped" ? 0.6 : 1 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <StatusBadge status={s.status === "ok" ? "good" : s.status === "fail" ? "critical" : "unknown"} label={s.status} />
            <strong style={{ fontSize: 13 }}>{s.index}. {s.name}</strong>
            <span className="mono" style={{ fontSize: 11, color: "var(--text-faint)" }}>{s.method} {s.url}</span>
            <span className="mono" style={{ fontSize: 11, marginLeft: "auto" }}>
              {s.statusCode !== undefined ? `HTTP ${s.statusCode}` : ""}{s.durationMs !== undefined ? ` · ${s.durationMs} ms` : ""}
            </span>
          </div>
          {s.error && <p style={{ margin: "4px 0 0", fontSize: 12, color: "var(--critical-text)" }}>{s.error}</p>}
          {s.assertions.length > 0 && (
            <ul style={{ margin: "4px 0 0", paddingLeft: 16, fontSize: 12 }}>
              {s.assertions.map((a, i) => (
                <li key={i} style={{ color: a.ok ? "var(--text-secondary)" : "var(--critical-text)" }}>{a.ok ? "pass" : "FAIL"}: {a.description}{a.message ? ` (${a.message})` : ""}</li>
              ))}
            </ul>
          )}
          {s.extracted && s.extracted.length > 0 && <p style={{ margin: "4px 0 0", fontSize: 11, color: "var(--text-faint)" }}>Extracted: {s.extracted.map((n) => `{{${n}}}`).join(", ")}</p>}
        </div>
      ))}
    </div>
  );
}
