"use client";

import { BellRing } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CardContent, CardHeader } from "@/components/ui/card";
import { ToggleSwitch } from "@/components/ToggleSwitch";
import { setAlertOnDashboard, useAlertSettings } from "@/lib/features/f09-alert-store";
import { useSignalPresenter } from "@/lib/features/f09-use-critical-alert-signal";
import { SignalSurface } from "./SignalSurface";
import { SoundChip } from "./CriticalAlertSignal";

const AUDIO_TEXT = {
  pending: "Checking…",
  locked: "Waiting for a click (browsers block sound until you interact with the page)",
  ready: "Enabled",
  unsupported: "Not supported by this browser",
} as const;

const DESKTOP_TEXT = {
  unsupported: "Not supported by this browser",
  default: "Not enabled yet",
  denied: "Blocked — allow notifications for this site in your browser's settings, then reload",
  granted: "Enabled",
} as const;

/** Profile card: enable the signal on the Dashboard, mute, and test it (chime + flash + toast). */
export function CriticalAlertSettings() {
  const { dashboard } = useAlertSettings();
  const p = useSignalPresenter();

  return (
    <section className="card f09-settings" aria-labelledby="f09-settings-title">
      <CardHeader><h2 id="f09-settings-title">Critical alert signal</h2></CardHeader>
      <CardContent className="f09-settings-body">
        <p className="f09-settings-intro">
          When a <strong>new critical incident</strong> opens: a short chime, a red flashing border around the screen, a
          10-second notice with a link, and — once enabled below — a desktop notification even on another tab or app.
          Always on in the TV view; optional on the Dashboard. Settings are saved in this browser (not your account), so
          set them up again on each device. For alerts that reach you with the browser fully closed, see{" "}
          <strong>My alerts</strong> below for email / Teams paging instead.
        </p>
        <div className="f09-setting-row">
          <div><div className="f09-setting-label">Signal on the Dashboard</div><div className="f09-setting-hint">Off by default. Required for desktop notifications below to fire outside the TV view.</div></div>
          <ToggleSwitch checked={dashboard} onChange={setAlertOnDashboard} label="Critical alert signal on the Dashboard" />
        </div>
        <div className="f09-setting-row">
          <div><div className="f09-setting-label">Desktop notification when paged</div><div className="f09-setting-hint">{DESKTOP_TEXT[p.desktopPermission]}</div></div>
          <div className="f09-setting-actions">
            {p.desktopPermission === "default" && <Button variant="secondary" size="sm" onClick={() => void p.enableDesktopNotifications()}><BellRing size={14} aria-hidden="true" />Enable</Button>}
            {p.desktopPermission === "granted" && <Button variant="secondary" size="sm" onClick={() => void p.enableDesktopNotifications()}><BellRing size={14} aria-hidden="true" />Test</Button>}
          </div>
        </div>
        <div className="f09-setting-row">
          <div><div className="f09-setting-label">Mute the chime</div><div className="f09-setting-hint">The flash and notice still show.</div></div>
          <ToggleSwitch checked={p.muted} onChange={p.setMuted} label="Mute the critical alert chime" />
        </div>
        <div className="f09-setting-row">
          <div><div className="f09-setting-label">Sound</div><div className="f09-setting-hint">{AUDIO_TEXT[p.audio]}</div></div>
          <div className="f09-setting-actions">
            {p.needsGesture && <SoundChip onEnable={p.enableSound} />}
            <Button variant="secondary" size="sm" onClick={p.test}><BellRing size={14} aria-hidden="true" />Test</Button>
          </div>
        </div>
      </CardContent>
      <SignalSurface active={p.active} onDismiss={p.dismiss} />
    </section>
  );
}
