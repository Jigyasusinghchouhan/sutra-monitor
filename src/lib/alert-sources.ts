// Validation + URL building for inbound alert sources (pure).
import { SOURCE_KINDS, type Severity, type SourceKind } from "@/lib/inbound-alerts";

export type SourceInput = { name: string; kind: SourceKind; enabled: boolean; defaultSeverity: Severity; snsTopicArn: string | null };
export type SourceInputResult = { ok: true; value: SourceInput } | { ok: false; error: string };

const SNS_TOPIC_ARN = /^arn:aws(-cn|-us-gov)?:sns:[a-z0-9-]+:\d{12}:[A-Za-z0-9_-]{1,256}$/;

export function validateSourceInput(body: unknown): SourceInputResult {
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (name.length < 1 || name.length > 80) return { ok: false, error: "Name must be 1 to 80 characters." };
  if (typeof b.kind !== "string" || !(SOURCE_KINDS as readonly string[]).includes(b.kind)) return { ok: false, error: "kind must be alertmanager, grafana, generic or aws_sns." };
  const sev = b.defaultSeverity ?? "warning";
  if (sev !== "info" && sev !== "warning" && sev !== "critical") return { ok: false, error: "defaultSeverity must be info, warning or critical." };
  let snsTopicArn: string | null = null;
  if (typeof b.snsTopicArn === "string" && b.snsTopicArn.trim() !== "") {
    if (b.kind !== "aws_sns") return { ok: false, error: "A topic ARN only applies to AWS SNS sources." };
    if (!SNS_TOPIC_ARN.test(b.snsTopicArn.trim())) return { ok: false, error: "Topic ARN must look like arn:aws:sns:<region>:<account>:<topic>." };
    snsTopicArn = b.snsTopicArn.trim();
  }
  return { ok: true, value: { name, kind: b.kind as SourceKind, enabled: b.enabled !== false, defaultSeverity: sev, snsTopicArn } };
}

/** The webhook URL for a token: absolute when NEXT_PUBLIC_APP_URL is set, otherwise the path (the UI prefixes the page origin). */
export function inboundUrl(token: string): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/+$/, "");
  return `${base}/api/inbound/alerts/${token}`;
}
