"use client";

import "./f15.css";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { F15_CHANNELS, F15_CHANNEL_LABEL, F15_EVENT_LABEL, F15_EVENT_TYPES, type F15Channel, type F15EventType } from "@/lib/features/f15-types";
import { fetchF15Preview, runF15Test, type F15TestState } from "./api";
import { PreviewDialog, type F15PreviewState } from "./PreviewDialog";

type Configured = Record<F15Channel, boolean | null>;
const UNKNOWN: Configured = { teams: null, email: null, power_automate: null, escalation: null };
const IDLE: Record<F15Channel, F15TestState> = { teams: { status: "idle" }, email: { status: "idle" }, power_automate: { status: "idle" }, escalation: { status: "idle" } };

/** Which channels have a saved destination. Only the *Configured booleans are read; the settings API never returns
 * the webhook URLs or SMTP credentials themselves. */
async function fetchConfigured(): Promise<Configured | null> {
  try {
    const response = await fetch("/api/notifications/settings", { cache: "no-store" });
    const payload = await response.json() as { settings?: Record<string, unknown> } | null;
    const s = payload?.settings;
    if (!response.ok || !s) return null;
    return {
      teams: Boolean(s.teamsConfigured),
      email: Boolean(s.smtpConfigured) && Boolean(s.smtpToConfigured),
      power_automate: Boolean(s.powerAutomateConfigured),
      escalation: Boolean(s.escalationConfigured),
    };
  } catch {
    return null;
  }
}

/** Configuration → Notifications: per channel, preview exactly what would be sent (sample incident) and send a test. */
export function AlertPreviewPanel() {
  const [eventType, setEventType] = useState<F15EventType>("failure");
  const [openChannel, setOpenChannel] = useState<F15Channel | null>(null);
  const [preview, setPreview] = useState<F15PreviewState>({ status: "loading" });
  const [tests, setTests] = useState<Record<F15Channel, F15TestState>>(IDLE);
  const [configured, setConfigured] = useState<Configured>(UNKNOWN);
  const previewSeq = useRef(0);

  useEffect(() => {
    let alive = true;
    void fetchConfigured().then((c) => { if (alive && c) setConfigured(c); });
    return () => { alive = false; };
  }, []);

  async function loadPreview(channel: F15Channel, type: F15EventType) {
    const seq = ++previewSeq.current;
    setPreview({ status: "loading" });
    try {
      const data = await fetchF15Preview(channel, type);
      if (seq === previewSeq.current) setPreview({ status: "ready", data });
    } catch (error) {
      if (seq === previewSeq.current) setPreview({ status: "error", message: error instanceof Error ? error.message : "Could not render the preview." });
    }
  }

  function openPreview(channel: F15Channel) {
    setOpenChannel(channel);
    void loadPreview(channel, eventType);
  }

  function changeEventType(type: F15EventType) {
    setEventType(type);
    if (openChannel) void loadPreview(openChannel, type);
  }

  async function sendTest(channel: F15Channel) {
    setTests((prev) => ({ ...prev, [channel]: { status: "sending" } }));
    const result = await runF15Test(channel);
    setTests((prev) => ({ ...prev, [channel]: result }));
    void fetchConfigured().then((c) => { if (c) setConfigured(c); });
  }

  return (
    <Card>
      <CardHeader><h2>Alert preview &amp; per-channel test</h2></CardHeader>
      <CardContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <p className="f15-panel-intro">
          Preview shows exactly what each channel would receive for a made-up sample incident. Send test delivers one real test
          message to that channel&rsquo;s saved destination only (saved settings, not what&rsquo;s typed above).
        </p>
        <label className="f15-event-field">
          Event type
          <NativeSelect size="sm" value={eventType} onChange={(e) => changeEventType(e.target.value as F15EventType)}>
            {F15_EVENT_TYPES.map((t) => <NativeSelectOption key={t} value={t}>{F15_EVENT_LABEL[t]}</NativeSelectOption>)}
          </NativeSelect>
        </label>
        <div className="f15-rows">
          {F15_CHANNELS.map((channel) => {
            const test = tests[channel];
            const isConfigured = configured[channel];
            return (
              <div key={channel} className="f15-row">
                <span className="f15-row-name">{F15_CHANNEL_LABEL[channel]}</span>
                {isConfigured !== null && <span className={`f15-row-state${isConfigured ? " is-on" : ""}`}>{isConfigured ? "✓ Configured" : "Not configured"}</span>}
                <div className="f15-row-actions">
                  <Button type="button" variant="secondary" size="sm" onClick={() => openPreview(channel)}>Preview</Button>
                  <Button type="button" variant="ghost" size="sm" disabled={test.status === "sending"} onClick={() => void sendTest(channel)}>
                    {test.status === "sending" ? "Sending…" : "Send test"}
                  </Button>
                </div>
                {test.status === "done" && <span className={`f15-result ${test.ok ? "is-ok" : "is-bad"}`} role="status">{test.message}</span>}
              </div>
            );
          })}
        </div>
      </CardContent>
      {openChannel && (
        <PreviewDialog
          key={openChannel}
          channel={openChannel}
          eventType={eventType}
          preview={preview}
          test={tests[openChannel]}
          onEventTypeChange={changeEventType}
          onSendTest={() => void sendTest(openChannel)}
          onClose={() => { previewSeq.current += 1; setOpenChannel(null); }}
        />
      )}
    </Card>
  );
}

export default AlertPreviewPanel;
