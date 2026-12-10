"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { Plug } from "lucide-react";
import { api } from "@/lib/api-client";
import { copyText, fmtTime } from "@/lib/ui-format";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { agentNeverReported, F13_COPY } from "@/lib/features/f13-states";
import { buildInstallInstructions, TOKEN_PLACEHOLDER } from "@/lib/install-instructions";
import { OS_FAMILIES, OS_FAMILY_EMOJI, OS_FAMILY_SHORT, isOsFamily, type OsFamily } from "@/lib/os-family";
import { useIsAdmin } from "./useIsAdmin";
import "./f13.css";

const noopSubscribe = () => () => undefined;
const useOrigin = () => useSyncExternalStore(noopSubscribe, () => window.location.origin, () => "");
/** Best guess of the viewer's own OS (used only when the server has no OS saved). The server snapshot is "linux" so hydration matches. */
const guessOs = (): OsFamily => {
  const ua = navigator.userAgent;
  return /Windows/i.test(ua) ? "windows" : /Mac OS X|Macintosh/i.test(ua) ? "macos" : "linux";
};
const useGuessedOs = () => useSyncExternalStore(noopSubscribe, guessOs, () => "linux" as OsFamily);

type Enrollment = { token: string; expiresAt: string };

/**
 * "Agent not installed yet" — shown on a server that has never reported. Copy-ready, OS-specific install
 * commands (Linux / Windows / macOS / Docker, same text as the enrollment dialog). Admins can generate a one-time
 * enrollment token (existing POST /api/servers/{id}/enrollment); it lives only in this component's
 * state, is shown once, and is never logged. Viewers see the instructions with a placeholder.
 * Renders nothing for servers that have reported.
 */
export function AgentNotInstalled({ server, onReported }: { server: { id: string; name: string; agentStatus: string; lastHeartbeat: string | null; osFamily?: string | null }; onReported?: () => void }) {
  // Latch: once shown, stay mounted so the success state can appear after the first heartbeat arrives.
  const [shown, setShown] = useState(() => agentNeverReported(server));
  useEffect(() => { if (agentNeverReported(server)) setShown(true); }, [server]);
  if (!shown) return null;
  return <AgentInstallPanel serverId={server.id} serverName={server.name} osFamily={isOsFamily(server.osFamily) ? server.osFamily : null} onReported={onReported} />;
}

function AgentInstallPanel({ serverId, serverName, osFamily, onReported }: { serverId: string; serverName: string; osFamily: OsFamily | null; onReported?: () => void }) {
  const [heartbeatAt, setHeartbeatAt] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    if (heartbeatAt) return;
    let alive = true;
    const tick = async () => {
      try {
        const s = await api.server(serverId);
        if (!alive) return;
        setPollError(null);
        if (s.lastHeartbeat) { setHeartbeatAt(s.lastHeartbeat); onReported?.(); }
      } catch (e) { if (alive) setPollError(e instanceof Error ? e.message : "Could not check for the first heartbeat."); }
    };
    const t = window.setInterval(() => void tick(), 5000);
    return () => { alive = false; window.clearInterval(t); };
  }, [serverId, heartbeatAt, onReported]);
  const isAdmin = useIsAdmin();
  const origin = useOrigin();
  const guessed = useGuessedOs();
  const [picked, setPicked] = useState<OsFamily | null>(null);
  const os = picked ?? osFamily ?? guessed;
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const instructions = buildInstallInstructions({ os, url: process.env.NEXT_PUBLIC_APP_URL || origin, token: enrollment?.token });

  async function copy(text: string, which: string) {
    if (await copyText(text)) { setCopied(which); window.setTimeout(() => setCopied((c) => (c === which ? null : c)), 2000); }
  }

  async function generate() {
    setBusy(true); setFailure(null);
    try { const t = await api.createEnrollment(serverId); setEnrollment({ token: t.token, expiresAt: t.expiresAt }); }
    catch (e) { setFailure(e instanceof Error ? e.message : "Could not create an enrollment token."); }
    finally { setBusy(false); }
  }

  if (heartbeatAt) {
    if (dismissed) return null;
    return (
      <section className="f13-agent" aria-label="Agent connected">
        <div className="banner banner-good" role="status" style={{ marginBottom: 0 }}>
          <strong>Agent connected.</strong> First heartbeat received at {fmtTime(heartbeatAt)}. {serverName} is now reporting.
          <Button type="button" variant="ghost" size="sm" style={{ marginLeft: "auto" }} onClick={() => setDismissed(true)}>Dismiss</Button>
        </div>
      </section>
    );
  }

  return (
    <section className="f13-agent" aria-label={F13_COPY.agentNotInstalled.title}>
      <div className="f13-agent-head">
        <Plug className="icon-svg" aria-hidden="true" />
        <div className="min-0">
          <h2>{F13_COPY.agentNotInstalled.title}</h2>
          <p><strong>{serverName}</strong> has never reported. Pick the OS of that machine and run the commands below on it — the agent enrolls itself and the first heartbeat appears here within a minute.</p>
        </div>
      </div>

      {isAdmin ? (
        enrollment ? (
          <div className="f13-agent-token" role="status">
            <p>One-time token, expires at <strong>{fmtTime(enrollment.expiresAt)}</strong>. It is shown only once — it is already in the commands below.</p>
            <div className="mono token-box">{enrollment.token}</div>
            <div className="row-wrap">
              <Button type="button" variant="secondary" size="sm" onClick={() => void copy(enrollment.token, "token")}>{copied === "token" ? "Copied" : "Copy token"}</Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setEnrollment(null)}>Hide token</Button>
            </div>
          </div>
        ) : (
          <div className="row-wrap">
            <Button type="button" variant="primary" size="sm" disabled={busy} onClick={() => void generate()}>{busy ? "Generating…" : "Generate enrollment token"}</Button>
            <span className="f13-agent-note">Valid for 15 minutes, single use. Until then the commands show {TOKEN_PLACEHOLDER}.</span>
          </div>
        )
      ) : (
        <p className="f13-agent-note">Ask an admin for a one-time enrollment token and put it in place of {TOKEN_PLACEHOLDER}.</p>
      )}
      {failure && <p className="f13-agent-error" role="alert">{failure}</p>}

      <div>
        <div className="f13-agent-bar">
          <span className="f13-agent-label">Install on</span>
          <ToggleGroup type="single" variant="Sutra" className="range-toggle" aria-label="Operating system" value={os} onValueChange={(v) => { if (isOsFamily(v)) setPicked(v); }}>
            {OS_FAMILIES.map((o) => <ToggleGroupItem key={o} value={o} className={os === o ? "active" : undefined}><span aria-hidden="true">{OS_FAMILY_EMOJI[o]}</span> {OS_FAMILY_SHORT[o]}</ToggleGroupItem>)}
          </ToggleGroup>
        </div>
        <p className="f13-agent-hint">{instructions.where}</p>
        {instructions.steps.map((step, i) => (
          <div key={`${os}-${i}`}>
            <div className="f13-agent-bar">
              <span className="f13-agent-label">{step.label}</span>
              <Button type="button" variant="secondary" size="sm" onClick={() => void copy(step.command, `step-${i}`)}>{copied === `step-${i}` ? "Copied" : "Copy"}</Button>
            </div>
            <pre className="mono code-block f13-agent-cmd">{step.command}</pre>
          </div>
        ))}
        {instructions.notes.map((n) => <p key={n} className="f13-agent-hint">{n}</p>)}
      </div>
      <div className="banner banner-warning" role="status" aria-live="polite" style={{ marginBottom: 0 }}>
        <span className="health-dot unknown" aria-hidden="true" />
        <span><strong>Waiting for first heartbeat</strong> — checking every 5 seconds. This panel turns green the moment the agent reports.</span>
        {pollError && <span role="alert" style={{ marginLeft: "auto" }}>Check failed: {pollError}</span>}
      </div>
    </section>
  );
}
