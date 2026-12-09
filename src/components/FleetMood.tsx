"use client";

import { fleetMood, type MoodInput } from "@/lib/fleet-mood";
import "./fleet-mood.css";

/** An animated face for the whole fleet: calm and bouncy when everything is green, shakier and redder as real problems add up. */
export function FleetMood({ input, size = "large" }: { input: MoodInput; size?: "large" | "compact" }) {
  const mood = fleetMood(input);
  return (
    <section className={`fm fm-${size} fm-${mood.level} fm-t-${mood.tone}`} aria-label="Fleet mood" role="status" aria-live="polite">
      <div className="fm-stage" aria-hidden="true">
        <span className="fm-ring fm-ring-1" /><span className="fm-ring fm-ring-2" />
        {mood.level === "happy" && <><i className="fm-spark s1">✨</i><i className="fm-spark s2">✨</i><i className="fm-spark s3">✨</i></>}
        {(mood.level === "crisis" || mood.level === "meltdown") && <><i className="fm-drop d1">💧</i><i className="fm-drop d2">💧</i></>}
        <span className="fm-face">{mood.emoji}</span>
      </div>
      <div className="fm-text">
        <div className="fm-label">{mood.label}</div>
        {size === "large" && <div className="fm-detail">{mood.detail}</div>}
        {mood.reasons.length > 0 && <div className="fm-reasons">{mood.reasons.map((r) => <span key={r}>{r}</span>)}</div>}
      </div>
    </section>
  );
}
