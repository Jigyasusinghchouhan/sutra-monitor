"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api-client";
import type { ServerDto } from "@/lib/api-types";
import type { AlertPreferencesDto, AlertPreferencesUpdate, F14EventType, F14Severity } from "@/lib/features/f14-types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { CardHeader, CardContent } from "@/components/ui/card";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ToggleSwitch } from "@/components/ToggleSwitch";
import "./f14.css";

const EVENTS: Array<{ value: F14EventType; label: string }> = [
  { value: "failure", label: "Failures" },
  { value: "recovery", label: "Recoveries" },
  { value: "escalation", label: "Escalations" },
];
const SEVERITIES: Array<{ value: F14Severity; label: string }> = [
  { value: "info", label: "Info+" },
  { value: "warning", label: "Warning+" },
  { value: "critical", label: "Critical only" },
];
const FALLBACK_ZONES = ["UTC", "Europe/London", "Europe/Berlin", "Asia/Kolkata", "Asia/Singapore", "Asia/Tokyo", "America/New_York", "America/Chicago", "America/Los_Angeles", "Australia/Sydney"];

function allTimeZones(): string[] {
  try {
    const list = (Intl as unknown as { supportedValuesOf?: (key: "timeZone") => string[] }).supportedValuesOf?.("timeZone");
    if (list && list.length > 0) return list;
  } catch { /* older browsers */ }
  return FALLBACK_ZONES;
}

/** The envelope endpoint for the caller's own preferences ({ success, data, message }). */
async function call(method: "GET" | "PUT", body?: AlertPreferencesUpdate): Promise<AlertPreferencesDto> {
  const response = await fetch("/api/me/alert-preferences", {
    method, cache: "no-store",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => null) as { success?: boolean; data?: { preferences: AlertPreferencesDto }; message?: string | null } | null;
  if (!response.ok || !payload?.success || !payload.data) throw new Error(payload?.message ?? `Request failed (${response.status}).`);
  return payload.data.preferences;
}

/** F14 "My alerts": personal email / webhook, which servers, minimum severity, which events, quiet hours, pause all. */
export function MyAlerts() {
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const [servers, setServers] = useState<ServerDto[]>([]);

  const [personalEmail, setPersonalEmail] = useState("");
  const [webhook, setWebhook] = useState("");
  const [hasWebhook, setHasWebhook] = useState(false);
  const [webhookHint, setWebhookHint] = useState<string | null>(null);
  const [clearWebhook, setClearWebhook] = useState(false);
  const [serverScope, setServerScope] = useState<"all" | "selected">("all");
  const [serverIds, setServerIds] = useState<string[]>([]);
  const [minSeverity, setMinSeverity] = useState<F14Severity>("warning");
  const [eventTypes, setEventTypes] = useState<F14EventType[]>(["failure", "recovery", "escalation"]);
  const [quietEnabled, setQuietEnabled] = useState(false);
  const [quietStart, setQuietStart] = useState("22:00");
  const [quietEnd, setQuietEnd] = useState("07:00");
  const [timezone, setTimezone] = useState("UTC");
  const [paused, setPaused] = useState(false);

  function apply(p: AlertPreferencesDto, browserZone?: string) {
    setPersonalEmail(p.personalEmail ?? "");
    setHasWebhook(p.hasWebhook); setWebhookHint(p.webhookHint); setWebhook(""); setClearWebhook(false);
    setServerScope(p.serverScope); setServerIds(p.serverIds);
    setMinSeverity(p.minSeverity); setEventTypes(p.eventTypes);
    setQuietEnabled(Boolean(p.quietStart && p.quietEnd));
    if (p.quietStart) setQuietStart(p.quietStart);
    if (p.quietEnd) setQuietEnd(p.quietEnd);
    // Never saved yet: suggest this browser's zone rather than UTC.
    setTimezone(p.updatedAt === null && browserZone ? browserZone : p.timezone);
    setPaused(p.paused);
  }

  useEffect(() => {
    const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    call("GET").then((p) => { apply(p, browserZone); setLoaded(true); })
      .catch((e) => setMessage({ tone: "critical", text: e instanceof Error ? e.message : "Could not load your alert preferences." }));
    api.servers().then(setServers).catch(() => setServers([]));
  }, []);

  const zones = useMemo(() => [...new Set(["UTC", timezone, ...allTimeZones()])], [timezone]);
  const sortedServers = useMemo(() => [...servers].sort((a, b) => a.name.localeCompare(b.name)), [servers]);
  const hasChannel = personalEmail.trim() !== "" || webhook.trim() !== "" || (hasWebhook && !clearWebhook);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    if (serverScope === "selected" && serverIds.length === 0) { setMessage({ tone: "critical", text: "Pick at least one server, or choose all servers." }); return; }
    setSaving(true);
    try {
      const saved = await call("PUT", {
        personalEmail: personalEmail.trim() || null,
        webhook: webhook.trim() || undefined,
        clearWebhook,
        serverScope, serverIds: serverScope === "selected" ? serverIds : [],
        minSeverity, eventTypes,
        quietStart: quietEnabled ? quietStart : null,
        quietEnd: quietEnabled ? quietEnd : null,
        timezone, paused,
      });
      apply(saved);
      setMessage({ tone: "good", text: "Your alert preferences were saved." });
    } catch (e) {
      setMessage({ tone: "critical", text: e instanceof Error ? e.message : "Could not save your alert preferences." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="card f14-my-alerts" onSubmit={save} aria-busy={!loaded}>
      <CardHeader>
        <h2>My alerts</h2>
        <div className="f14-pause">
          {paused && <Badge variant="warning">Paused</Badge>}
          <span className="f14-muted">Pause all</span>
          <ToggleSwitch checked={paused} onChange={setPaused} label="Pause all my alerts" showText={false} />
        </div>
      </CardHeader>
      <CardContent className="f14-body">
        <p className="f14-muted f14-intro">
          Get your own copy of incident alerts, in addition to the team channels. Only incidents that match everything below are sent to you.
        </p>

        <fieldset className="f14-section">
          <legend>Channels</legend>
          <div className="f14-grid">
            <div className="field">
              <Label htmlFor="f14-email">Personal email <span className="hint">(sent through the team SMTP server)</span></Label>
              <Input id="f14-email" type="email" autoComplete="email" value={personalEmail} onChange={(e) => setPersonalEmail(e.target.value)} placeholder="you@example.com" />
            </div>
            <div className="field">
              <Label htmlFor="f14-webhook">
                Personal Teams / Power Automate webhook <span className="hint">(https only)</span>
                {hasWebhook && !clearWebhook && <Badge variant="good" className="f14-inline-badge">Saved</Badge>}
              </Label>
              <Input
                id="f14-webhook" type="url" inputMode="url" value={webhook} disabled={clearWebhook}
                onChange={(e) => setWebhook(e.target.value)}
                placeholder={hasWebhook ? `Saved (${webhookHint ?? "hidden"}) — leave blank to keep, or paste a new URL` : "https://…"}
              />
              {hasWebhook && (
                <div className="f14-row">
                  <Button type="button" variant="ghost" size="sm" onClick={() => { setClearWebhook((v) => !v); setWebhook(""); }}>
                    {clearWebhook ? "Keep saved webhook" : "Remove saved webhook"}
                  </Button>
                  {clearWebhook && <span className="f14-warn">Will be removed when you save.</span>}
                </div>
              )}
            </div>
          </div>
          {!hasChannel && <p className="f14-muted f14-note">Add an email address or a webhook to start receiving personal alerts.</p>}
        </fieldset>

        <fieldset className="f14-section">
          <legend>What to send</legend>
          <div className="field">
            <Label>Events</Label>
            <ToggleGroup type="multiple" variant="Sutra" className="f14-chips" aria-label="Event types" value={eventTypes} onValueChange={(v) => setEventTypes(v as F14EventType[])}>
              {EVENTS.map((e) => <ToggleGroupItem key={e.value} value={e.value} className="f14-chip">{e.label}</ToggleGroupItem>)}
            </ToggleGroup>
            {eventTypes.length === 0 && <span className="f14-warn">No events selected — nothing will be sent.</span>}
          </div>
          <div className="field">
            <Label>Minimum severity</Label>
            <ToggleGroup type="single" variant="Sutra" className="range-toggle f14-fit" aria-label="Minimum severity" value={minSeverity} onValueChange={(v) => { if (v) setMinSeverity(v as F14Severity); }}>
              {SEVERITIES.map((s) => <ToggleGroupItem key={s.value} value={s.value} className={s.value === minSeverity ? "active" : undefined}>{s.label}</ToggleGroupItem>)}
            </ToggleGroup>
          </div>
          <div className="field">
            <Label>Servers</Label>
            <ToggleGroup type="single" variant="Sutra" className="range-toggle f14-fit" aria-label="Server scope" value={serverScope} onValueChange={(v) => { if (v) setServerScope(v as "all" | "selected"); }}>
              <ToggleGroupItem value="all" className={serverScope === "all" ? "active" : undefined}>All servers</ToggleGroupItem>
              <ToggleGroupItem value="selected" className={serverScope === "selected" ? "active" : undefined}>Selected servers</ToggleGroupItem>
            </ToggleGroup>
            {serverScope === "selected" && (
              sortedServers.length === 0
                ? <span className="f14-muted">No servers to choose from.</span>
                : (
                  <ToggleGroup type="multiple" variant="Sutra" className="f14-chips f14-servers" aria-label="Servers" value={serverIds} onValueChange={setServerIds}>
                    {sortedServers.map((s) => <ToggleGroupItem key={s.id} value={s.id} className="f14-chip" title={s.hostLabel}>{s.name}</ToggleGroupItem>)}
                  </ToggleGroup>
                )
            )}
            {serverScope === "selected" && <span className="f14-muted">Website and SSL checks are not tied to a server, so they are only sent with &ldquo;All servers&rdquo;.</span>}
          </div>
        </fieldset>

        <fieldset className="f14-section">
          <legend>Quiet hours</legend>
          <div className="f14-row">
            <ToggleSwitch checked={quietEnabled} onChange={setQuietEnabled} label="Quiet hours" />
            <span className="f14-muted">Alerts that arrive during quiet hours wait and are delivered when the quiet hours end (if the incident is still relevant).</span>
          </div>
          {quietEnabled && (
            <div className="f14-grid f14-grid-3">
              <div className="field"><Label htmlFor="f14-qs">From</Label><Input id="f14-qs" type="time" value={quietStart} onChange={(e) => setQuietStart(e.target.value)} required /></div>
              <div className="field"><Label htmlFor="f14-qe">Until</Label><Input id="f14-qe" type="time" value={quietEnd} onChange={(e) => setQuietEnd(e.target.value)} required /></div>
              <div className="field">
                <Label htmlFor="f14-tz">Time zone</Label>
                <NativeSelect id="f14-tz" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
                  {zones.map((z) => <NativeSelectOption key={z} value={z}>{z}</NativeSelectOption>)}
                </NativeSelect>
              </div>
            </div>
          )}
          {quietEnabled && quietStart > quietEnd && <span className="f14-muted">Crosses midnight: quiet from {quietStart} until {quietEnd} the next morning.</span>}
        </fieldset>

        <div className="f14-actions">
          {message && <span role="status" className={message.tone === "good" ? "f14-ok" : "f14-err"}>{message.text}</span>}
          <Button variant="primary" type="submit" disabled={saving || !loaded}>{saving ? "Saving…" : "Save"}</Button>
        </div>
      </CardContent>
    </form>
  );
}

export default MyAlerts;
