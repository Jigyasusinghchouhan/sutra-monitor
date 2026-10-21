"use client";

import { useState } from "react";
import { Modal } from "./Modal";
import { copyText, fmtTime } from "@/lib/ui-format";
import { Button } from "@/components/ui/button";
import { buildInstallCommand, INSTALL_METHOD_LABEL, INSTALL_METHODS, installMethodHint, type InstallMethod } from "@/lib/features/f13-states";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

/** Shows the one-time enrollment token with copy buttons and the agent install command. */
export function EnrollmentModal({ serverName, token, expiresAt, onClose }: { serverName: string; token: string; expiresAt: string; onClose: () => void }) {
  const [copied, setCopied] = useState<"token" | "command" | null>(null);
  const [method, setMethod] = useState<InstallMethod>("full");
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const command = buildInstallCommand({ method, origin, token });

  async function copy(text: string, which: "token" | "command") {
    if (await copyText(text)) { setCopied(which); window.setTimeout(() => setCopied((c) => (c === which ? null : c)), 2000); }
  }

  return (
    <Modal title={`Agent enrollment — ${serverName}`} onClose={onClose} maxWidth={600} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
      <p style={{ color: "var(--text-secondary)", fontSize: 12.5, margin: 0 }}>One-time token, expires at <strong style={{ color: "var(--text-primary)" }}>{fmtTime(expiresAt)}</strong>. It is shown only once.</p>
      <div>
        <div className="row-wrap" style={{ justifyContent: "space-between", marginBottom: 6 }}>
          <span className="stat-card-label">Token</span>
          <Button type="button" variant="secondary" size="sm" onClick={() => copy(token, "token")}>{copied === "token" ? "Copied" : "Copy token"}</Button>
        </div>
        <div className="mono token-box">{token}</div>
      </div>
      <div>
        <div className="row-wrap" style={{ justifyContent: "space-between", marginBottom: 6 }}>
          <span className="stat-card-label">Install command</span>
          <span className="row-wrap">
            <ToggleGroup type="single" variant="Sutra" className="range-toggle" aria-label="Install method" value={method} onValueChange={(v) => { if (v) setMethod(v as InstallMethod); }}>
              {INSTALL_METHODS.map((m) => <ToggleGroupItem key={m} value={m} className={method === m ? "active" : undefined}>{INSTALL_METHOD_LABEL[m]}</ToggleGroupItem>)}
            </ToggleGroup>
            <Button type="button" variant="secondary" size="sm" onClick={() => copy(command, "command")}>{copied === "command" ? "Copied" : "Copy"}</Button>
          </span>
        </div>
        <pre className="mono code-block">{command}</pre>
        <p style={{ color: "var(--text-faint)", fontSize: 11, margin: "6px 0 0" }}>{installMethodHint(method)}</p>
      </div>
    </Modal>
  );
}
