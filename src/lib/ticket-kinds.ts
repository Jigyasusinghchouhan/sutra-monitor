// Client-safe description of the ticketing integrations: which fields each vendor needs. The form is rendered from this and the API validates
// against it, so adding a vendor field is a one-line change. "secret" fields are encrypted at rest and never returned by the API.
export const TICKET_KINDS = ["jira", "github", "linear", "servicenow"] as const;
export type TicketKind = (typeof TICKET_KINDS)[number];
export const TICKET_SEVERITIES = ["info", "warning", "critical"] as const;
export type TicketSeverity = (typeof TICKET_SEVERITIES)[number];

export type TicketField = { key: string; label: string; secret?: boolean; optional?: boolean; placeholder?: string; url?: boolean; pattern?: RegExp; patternHint?: string };

export const TICKET_LABEL: Record<TicketKind, string> = { jira: "Jira", github: "GitHub Issues", linear: "Linear", servicenow: "ServiceNow" };

export const TICKET_FIELDS: Record<TicketKind, { config: TicketField[]; credentials: TicketField[] }> = {
  jira: {
    config: [
      { key: "baseUrl", label: "Jira site URL", url: true, placeholder: "https://your-team.atlassian.net" },
      { key: "projectKey", label: "Project key", placeholder: "OPS", pattern: /^[A-Z][A-Z0-9_]{1,19}$/, patternHint: "Use the upper-case project key, e.g. OPS." },
      { key: "issueType", label: "Issue type", optional: true, placeholder: "Task (default)" },
      { key: "closeTransition", label: "Close transition", optional: true, placeholder: "Done (auto-detected if empty)" },
    ],
    credentials: [{ key: "email", label: "Account email", secret: true }, { key: "apiToken", label: "API token", secret: true }],
  },
  github: {
    config: [
      { key: "repo", label: "Repository (owner/name)", placeholder: "acme/ops", pattern: /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, patternHint: "Use owner/name, e.g. acme/ops." },
      { key: "labels", label: "Extra labels (comma separated)", optional: true, placeholder: "sutra, production" },
      { key: "apiBaseUrl", label: "API URL (GitHub Enterprise only)", optional: true, url: true, placeholder: "https://github.example.com/api/v3" },
    ],
    credentials: [{ key: "token", label: "Personal access token (Issues: read and write)", secret: true }],
  },
  linear: {
    config: [{ key: "teamId", label: "Team id (UUID)", placeholder: "00000000-0000-0000-0000-000000000000", pattern: /^[0-9a-fA-F-]{36}$/, patternHint: "Use the team's UUID (Linear > Settings > API, or the team's URL slug lookup in the GraphQL explorer)." }],
    credentials: [{ key: "apiKey", label: "API key", secret: true }],
  },
  servicenow: {
    config: [
      { key: "instanceUrl", label: "Instance URL", url: true, placeholder: "https://dev12345.service-now.com" },
      { key: "assignmentGroup", label: "Assignment group sys_id", optional: true, pattern: /^[0-9a-fA-F]{32}$/, patternHint: "The 32-character sys_id of the group." },
      { key: "category", label: "Category", optional: true, placeholder: "software" },
    ],
    credentials: [{ key: "username", label: "Username", secret: true }, { key: "password", label: "Password", secret: true }],
  },
};

export const isTicketKind = (v: unknown): v is TicketKind => typeof v === "string" && (TICKET_KINDS as readonly string[]).includes(v);
