// F14 per-person alert preferences — DTOs shared by the API routes and the UI.

export type F14Severity = "info" | "warning" | "critical";
export type F14EventType = "failure" | "recovery" | "escalation";

/** GET/PUT /api/me/alert-preferences → { preferences }. The webhook itself is NEVER returned, only whether one is
 * saved and a masked hint ("https://host/…ab12"). */
export type AlertPreferencesDto = {
  personalEmail: string | null;
  hasWebhook: boolean;
  webhookHint: string | null;
  serverScope: "all" | "selected";
  serverIds: string[];
  minSeverity: F14Severity;
  eventTypes: F14EventType[];
  quietStart: string | null;   // "HH:MM" local to `timezone`, or null = no quiet hours
  quietEnd: string | null;
  timezone: string;
  paused: boolean;
  updatedAt: string | null;    // null = never saved (defaults)
};

/** PUT body. `webhook`: a new URL replaces the saved one; omitted/blank keeps it; `clearWebhook: true` removes it. */
export type AlertPreferencesUpdate = {
  personalEmail: string | null;
  webhook?: string;
  clearWebhook?: boolean;
  serverScope: "all" | "selected";
  serverIds: string[];
  minSeverity: F14Severity;
  eventTypes: F14EventType[];
  quietStart: string | null;
  quietEnd: string | null;
  timezone: string;
  paused: boolean;
};

/** GET /api/alert-subscriptions (admin only) → { subscriptions } — who subscribes to what. No secrets. */
export type AlertSubscriptionRowDto = {
  adminId: string;
  email: string;
  role: string;
  isActive: boolean;
  personalEmail: string | null;
  hasWebhook: boolean;
  serverScope: "all" | "selected";
  serverNames: string[];
  minSeverity: F14Severity;
  eventTypes: F14EventType[];
  quietStart: string | null;
  quietEnd: string | null;
  timezone: string;
  paused: boolean;
  updatedAt: string;
};
