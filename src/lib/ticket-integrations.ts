// Validation for ticket-integration API input (pure except validateIntegrationUrls' DNS resolution). Fields come from ticket-kinds.ts.
import { validateResolvedTarget, validateTargetUrl } from "../../apps/worker/src/net-guard";
import { TICKET_FIELDS, TICKET_SEVERITIES, isTicketKind, type TicketField, type TicketKind, type TicketSeverity } from "@/lib/ticket-kinds";

export type TicketInput = {
  kind: TicketKind; name: string; enabled: boolean; minSeverity: TicketSeverity;
  config: Record<string, string>;
  /** null on update when the caller sent no credential fields (keep the stored ones). */
  credentials: Record<string, string> | null;
};
export type TicketInputResult = { ok: true; value: TicketInput } | { ok: false; error: string };

function readFields(fields: TicketField[], raw: unknown): { ok: true; values: Record<string, string> } | { ok: false; error: string } {
  const src = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const values: Record<string, string> = {};
  for (const f of fields) {
    const v = src[f.key];
    const s = typeof v === "string" ? v.trim() : "";
    if (!s) { if (!f.optional) return { ok: false, error: `${f.label} is required.` }; continue; }
    if (s.length > 500) return { ok: false, error: `${f.label} is too long.` };
    if (f.pattern && !f.pattern.test(s)) return { ok: false, error: f.patternHint ?? `${f.label} is not valid.` };
    if (f.url) {
      const parsed = validateTargetUrl(s, { httpsOnly: true });
      if (!parsed.ok) return { ok: false, error: `${f.label}: ${parsed.error}` };
      if (parsed.url.search || parsed.url.hash || parsed.url.username) return { ok: false, error: `${f.label} must be a plain https URL.` };
    }
    values[f.key] = s;
  }
  return { ok: true, values };
}

/** `partial` = an update: kind is taken from the stored row, credentials are optional (only replaced when every required one is sent). */
export function validateTicketInput(body: unknown, options: { kind?: TicketKind } = {}): TicketInputResult {
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const kind = options.kind ?? b.kind;
  if (!isTicketKind(kind)) return { ok: false, error: "kind must be jira, github, linear or servicenow." };
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (name.length < 1 || name.length > 80) return { ok: false, error: "Name must be 1 to 80 characters." };
  const minSeverity = b.minSeverity ?? "warning";
  if (!(TICKET_SEVERITIES as readonly unknown[]).includes(minSeverity)) return { ok: false, error: "minSeverity must be info, warning or critical." };
  const spec = TICKET_FIELDS[kind];
  const config = readFields(spec.config, b.config);
  if (!config.ok) return config;
  const credRaw = typeof b.credentials === "object" && b.credentials !== null ? (b.credentials as Record<string, unknown>) : null;
  const anyCred = credRaw !== null && spec.credentials.some((f) => typeof credRaw[f.key] === "string" && (credRaw[f.key] as string).trim() !== "");
  let credentials: Record<string, string> | null = null;
  if (anyCred || !options.kind) {
    const cred = readFields(spec.credentials, credRaw);
    if (!cred.ok) return cred;
    credentials = cred.values;
  }
  return { ok: true, value: { kind, name, enabled: b.enabled !== false, minSeverity: minSeverity as TicketSeverity, config: config.values, credentials } };
}

/** DNS-level SSRF check for every URL-typed config field (the connect-time guard in safeFetch applies again at send time). */
export async function validateIntegrationUrls(kind: TicketKind, config: Record<string, string>): Promise<string | null> {
  for (const f of TICKET_FIELDS[kind].config) {
    const v = config[f.key];
    if (!f.url || !v) continue;
    const resolved = await validateResolvedTarget(new URL(v).hostname);
    if (!resolved.ok) return `${f.label}: ${resolved.error}`;
  }
  return null;
}

/** What the UI may see: config values (non-secret by design) and which credential fields are stored; never the credentials themselves. */
export function publicIntegration(row: { id: string; kind: TicketKind; name: string; enabled: boolean; min_severity: string; config: Record<string, string> }) {
  return { id: row.id, kind: row.kind, name: row.name, enabled: row.enabled, minSeverity: row.min_severity, config: row.config };
}
