"use client";

import { useState, useSyncExternalStore } from "react";
import { Plug } from "lucide-react";
import { api } from "@/lib/api-client";
import { copyText, fmtTime } from "@/lib/ui-format";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { agentNeverReported, buildInstallCommand, F13_COPY, INSTALL_METHOD_LABEL, INSTALL_METHODS, installMethodHint, TOKEN_PLACEHOLDER, type InstallMethod } from "@/lib/features/f13-states";
import { useIsAdmin } from "./useIsAdmin";
import "./f13.css";

const noopSubscribe = () => () => undefined;
const useOrigin = () => useSyncExternalStore(noopSubscribe, () => window.location.origin, () => "");

type Enrollment = { token: string; expiresAt: string };

/**
 * "Agent not installed yet" — shown on a server that has never reported. Copy-ready install
 * commands (Docker / systemd, same text as the enrollment modal). Admins can generate a one-time
 * enrollment token (existing POST /api/servers/{id}/enrollment); it lives only in this component's
 * state, is shown once, and is never logged. Viewers see the instructions with a placeholder.
 * Renders nothing for servers that have reported.
 */
export function AgentNotInstalled({ server }: { server: { id: string; name: string; agentStatus: string; lastHeartbeat: string | null } }) {
  if (!agentNeverReported(server)) return null;
  return <AgentInstallPanel serverId={server.id} serverName={server.name} />;
}

function AgentInstallPanel({ serverId, serverName }: { serverId: string; serverName: string }) {
  const isAdmin = useIsAdmin();
  const origin = useOrigin();
  const [method, setMethod] = useState<InstallMethod>("full");
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [copied, setCopied] = useState<"command" | "token" | null>(null);

  const command = buildInstallCommand({ method, origin, token: enrollment?.token });

  async function copy(text: string, which: "command" | "token") {
    if (await copyText(text)) { setCopied(which); window.setTimeout(() => setCopied((c) => (c === which ? null : c)), 2000); }
  }

  async function generate() {
    setBusy(true); setFailure(null);
    try { const t = await api.createEnrollment(serverId); setEnrollment({ token: t.token, expiresAt: t.expiresAt }); }
    catch (e) { setFailure(e instanceof Error ? e.message : "Could not create an enrollment token."); }
    finally { setBusy(false); }
  }

  return (
    <section className="f13-agent" aria-label={F13_COPY.agentNotInstalled.title}>
      <div className="f13-agent-head">
        <Plug className="icon-svg" aria-hidden="true" />
        <div className="min-0">
          <h2>{F13_COPY.agentNotInstalled.title}</h2>
          <p><strong>{serverName}</strong> has never reported. Run one of the commands below on that server — the agent enrolls itself and the first heartbeat appears here within a minute.</p>
        </div>
      </div>

      {isAdmin ? (
        enrollment ? (
          <div className="f13-agent-token" role="status">
            <p>One-time token, expires at <strong>{fmtTime(enrollment.expiresAt)}</strong>. It is shown only once — it is already in the command below.</p>
            <div className="mono token-box">{enrollment.token}</div>
            <div className="row-wrap">
              <Button type="button" variant="secondary" size="sm" onClick={() => void copy(enrollment.token, "token")}>{copied === "token" ? "Copied" : "Copy token"}</Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setEnrollment(null)}>Hide token</Button>
            </div>
          </div>
        ) : (
          <div className="row-wrap">
            <Button type="button" variant="primary" size="sm" disabled={busy} onClick={() => void generate()}>{busy ? "Generating…" : "Generate enrollment token"}</Button>
            <span className="f13-agent-note">Valid for 15 minutes, single use. Until then the command shows {TOKEN_PLACEHOLDER}.</span>
          </div>
        )
      ) : (
        <p className="f13-agent-note">Ask an admin for a one-time enrollment token and put it in place of {TOKEN_PLACEHOLDER}.</p>
      )}
      {failure && <p className="f13-agent-error" role="alert">{failure}</p>}

      <div>
        <div className="f13-agent-bar">
          <span className="f13-agent-label">Install command</span>
          <span className="row-wrap">
            <ToggleGroup type="single" variant="Sutra" className="range-toggle" aria-label="Install method" value={method} onValueChange={(v) => { if (v) setMethod(v as InstallMethod); }}>
              {INSTALL_METHODS.map((m) => <ToggleGroupItem key={m} value={m} className={method === m ? "active" : undefined}>{INSTALL_METHOD_LABEL[m]}</ToggleGroupItem>)}
            </ToggleGroup>
            <Button type="button" variant="secondary" size="sm" onClick={() => void copy(command, "command")}>{copied === "command" ? "Copied" : "Copy"}</Button>
          </span>
        </div>
        <pre className="mono code-block f13-agent-cmd">{command}</pre>
        <p className="f13-agent-hint">{installMethodHint(method)}</p>
      </div>
    </section>
  );
}
