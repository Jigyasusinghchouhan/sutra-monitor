// Client-safe constants for inbound alert sources (no Node imports, so the config UI can use them).
export const SOURCE_KINDS = ["alertmanager", "grafana", "generic", "aws_sns"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];
export const SOURCE_KIND_LABEL: Record<SourceKind, string> = { alertmanager: "Prometheus Alertmanager", grafana: "Grafana alerting", generic: "Generic JSON", aws_sns: "AWS SNS / CloudWatch" };
