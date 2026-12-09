"use client";

import { Volume2, VolumeX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAlertSettings } from "@/lib/features/f09-alert-store";
import { useCriticalAlertSignal } from "@/lib/features/f09-use-critical-alert-signal";
import { SignalSurface } from "./SignalSurface";

export type CriticalAlertSignalProps = {
  /**
   * "tv" (default): always on, with a small mute / test control in the corner — what F08's TV view mounts.
   * "dashboard": only runs when the user enabled it in Profile (localStorage "Sutra.alertSignal.dashboard",
   * off by default); shows just the "Click to enable sound" chip when needed.
   */
  mode?: "tv" | "dashboard";
};

/** Sound + red border flash + 10 s toast whenever a NEW open critical incident appears. */
export function CriticalAlertSignal({ mode = "tv" }: CriticalAlertSignalProps) {
  const { dashboard } = useAlertSettings();
  if (mode === "dashboard" && !dashboard) return null;
  return <SignalRunner mode={mode} />;
}

function SignalRunner({ mode }: { mode: "tv" | "dashboard" }) {
  const s = useCriticalAlertSignal();
  const controls = (
    <div className="f09-controls" data-mode={mode}>
      {s.needsGesture && <SoundChip onEnable={s.enableSound} />}
      {mode === "tv" && (
        <>
          <Button
            variant="secondary"
            size="sm"
            title={s.muted ? "Alert sound is muted — click to unmute" : "Alert sound is on — click to mute"}
            onClick={() => s.setMuted(!s.muted)}
          >
            {s.muted ? <VolumeX size={14} aria-hidden="true" /> : <Volume2 size={14} aria-hidden="true" />}
            {s.muted ? "Muted" : "Sound on"}
          </Button>
          <Button variant="ghost" size="sm" onClick={s.test} title="Play the chime and flash a sample alert">Test</Button>
        </>
      )}
    </div>
  );
  return <SignalSurface active={s.active} onDismiss={s.dismiss} controls={controls} />;
}

export function SoundChip({ onEnable }: { onEnable: () => void }) {
  return (
    <Button type="button" variant="unstyled" className="f09-chip" onClick={onEnable} title="Browsers only allow sound after you interact with the page">
      <VolumeX size={14} aria-hidden="true" />
      Click to enable sound
    </Button>
  );
}
