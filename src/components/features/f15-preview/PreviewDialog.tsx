"use client";

import { useState } from "react";
import { IconX } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { F15_CHANNEL_LABEL, F15_EVENT_LABEL, F15_EVENT_TYPES, type F15Channel, type F15EventType, type F15Preview } from "@/lib/features/f15-types";
import { AdaptiveCardView } from "./AdaptiveCardView";
import type { F15TestState } from "./api";

export type F15PreviewState = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: F15Preview };

type Tab = "visual" | "json" | "text";
const TABS: Record<F15Channel, Array<{ value: Tab; label: string }>> = {
  teams: [{ value: "visual", label: "Visual" }, { value: "json", label: "JSON" }],
  escalation: [{ value: "visual", label: "Visual" }, { value: "json", label: "JSON" }],
  email: [{ value: "visual", label: "Visual" }, { value: "text", label: "Plain text" }],
  power_automate: [{ value: "json", label: "JSON" }],
};

/** The email HTML is a fragment: give it a document of its own. It is shown in <iframe sandbox="">, so no script,
 * form, navigation or same-origin access is possible whatever the markup contains. */
const emailDocument = (html: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:16px;background:#ffffff;">${html}</body></html>`;

function JsonView({ value }: { value: unknown }) {
  const [copied, setCopied] = useState(false);
  const text = JSON.stringify(value, null, 2);
  async function copy() {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard unavailable: nothing to do */ }
  }
  return (
    <div>
      <div className="f15-json-head"><Button type="button" variant="ghost" size="sm" onClick={copy}>{copied ? "Copied" : "Copy JSON"}</Button></div>
      <pre className="f15-pre">{text}</pre>
    </div>
  );
}

function PreviewBody({ channel, tab, preview }: { channel: F15Channel; tab: Tab; preview: F15PreviewState }) {
  if (preview.status === "loading") return <div className="f15-state" role="status">Rendering sample…</div>;
  if (preview.status === "error") return <div className="f15-state is-bad" role="alert">{preview.message}</div>;
  const data = preview.data;
  const subject = data.subject ? <p className="f15-subject"><b>Subject:</b> {data.subject}</p> : null;
  if (channel === "email") {
    if (tab === "text") return <>{subject}<pre className="f15-pre">{data.text ?? ""}</pre></>;
    return <>{subject}<iframe className="f15-iframe" sandbox="" srcDoc={emailDocument(data.html ?? "")} title="Email preview (sandboxed)" /></>;
  }
  if (channel === "power_automate") return <JsonView value={data.json ?? {}} />;
  if (!data.teamsCard) return <div className="f15-state">No card for this channel.</div>;
  return tab === "json" ? <JsonView value={data.teamsCard} /> : <AdaptiveCardView card={data.teamsCard} />;
}

export function PreviewDialog({
  channel, eventType, preview, test, onEventTypeChange, onSendTest, onClose,
}: {
  channel: F15Channel;
  eventType: F15EventType;
  preview: F15PreviewState;
  test: F15TestState;
  onEventTypeChange: (eventType: F15EventType) => void;
  onSendTest: () => void;
  onClose: () => void;
}) {
  const tabs = TABS[channel];
  const [tab, setTab] = useState<Tab>(tabs[0].value);
  const activeTab = tabs.some((t) => t.value === tab) ? tab : tabs[0].value;
  const escalationOnly = channel === "escalation";

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent variant="Sutra" className="modal f15-modal" aria-describedby={undefined} onOpenAutoFocus={(e) => e.preventDefault()}>
        <div className="modal-head">
          <div className="f15-modal-titles">
            <DialogTitle variant="Sutra">{F15_CHANNEL_LABEL[channel]} preview<span className="f15-sample-flag">Sample</span></DialogTitle>
            <p className="f15-modal-sub">Rendered by the worker&rsquo;s own formatter for a made-up incident — no real server, check or data.</p>
          </div>
          <DialogClose asChild><Button type="button" variant="icon" aria-label="Close"><IconX /></Button></DialogClose>
        </div>
        <div className="f15-toolbar">
          <label className="f15-event-field">
            Event type
            <NativeSelect size="sm" value={escalationOnly ? "escalation" : eventType} disabled={escalationOnly}
              onChange={(e) => onEventTypeChange(e.target.value as F15EventType)}>
              {F15_EVENT_TYPES.map((t) => <NativeSelectOption key={t} value={t}>{F15_EVENT_LABEL[t]}</NativeSelectOption>)}
            </NativeSelect>
          </label>
          {escalationOnly && <span className="f15-modal-sub">The escalation webhook only ever receives escalations.</span>}
        </div>
        <Tabs variant="Sutra" value={activeTab} onValueChange={(v) => setTab(v as Tab)}>
          <TabsList variant="Sutra" aria-label="Preview format" style={{ padding: "0 18px", marginBottom: 0 }}>
            {tabs.map((t) => (
              <TabsTrigger key={t.value} variant="Sutra" value={t.value} className={activeTab === t.value ? "active" : undefined} aria-controls={undefined}>{t.label}</TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="f15-body">
          <PreviewBody channel={channel} tab={activeTab} preview={preview} />
        </div>
        <div className="modal-foot f15-foot">
          {test.status === "done" && <span className={`f15-result ${test.ok ? "is-ok" : "is-bad"}`} role="status">{test.message}</span>}
          {test.status === "sending" && <span className="f15-result is-pending" role="status">Sending…</span>}
          <Button type="button" variant="secondary" size="sm" disabled={test.status === "sending"} onClick={onSendTest}
            title="Sends a real test message to this channel's saved destination">Send test</Button>
          <DialogClose asChild><Button type="button" variant="ghost" size="sm">Close</Button></DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
