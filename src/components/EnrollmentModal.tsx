"use client";

import { useState } from "react";
import { Modal } from "./Modal";
import { copyText, fmtTime } from "@/lib/ui-format";
import { Button } from "@/components/ui/button";
import { buildInstallInstructions } from "@/lib/install-instructions";
import { OS_FAMILIES, OS_FAMILY_SHORT, isOsFamily, type OsFamily } from "@/lib/os-family";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

/** Shows the one-time enrollment token with copy buttons and install steps for the server's OS (switchable). */
export function EnrollmentModal({ serverName, token, expiresAt, osFamily, onClose }: { serverName: string; token: string; expiresAt: string; osFamily?: OsFamily | null; onClose: () => void }) {
  const [copied, setCopied] = useState<string | null>(null);
  const [os, setOs] = useState<OsFamily>(isOsFamily(osFamily) ? osFamily : "linux");
  const url = process.env.NEXT_PUBLIC_APP_URL || (typeof window !== "undefined" ? window.location.origin : "");
  const info = buildInstallInstructions({ os, url, token });

  async function copy(text: string, key: string) {
    if (await copyText(text)) { setCopied(key); window.setTimeout(() => setCopied((c) => (c === key ? null : c)), 2000); }
  }

  return (
    <Modal title={`Agent enrollment — ${serverName}`} onClose={onClose} maxWidth={640} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
      <p style={{ color: "var(--text-secondary)", fontSize: 12.5, margin: 0 }}>One-time token, expires at <strong style={{ color: "var(--text-primary)" }}>{fmtTime(expiresAt)}</strong> (15 minutes, single use). It is shown only once.</p>
      <div>
        <div className="row-wrap" style={{ justifyContent: "space-between", marginBottom: 6 }}>
          <span className="stat-card-label">Token</span>
          <Button type="button" variant="secondary" size="sm" onClick={() => copy(token, "token")}>{copied === "token" ? "Copied" : "Copy token"}</Button>
        </div>
        <div className="mono token-box">{token}</div>
      </div>
      <div>
        <div className="row-wrap" style={{ justifyContent: "space-between", marginBottom: 6 }}>
          <span className="stat-card-label">Install on</span>
          <ToggleGroup type="single" variant="Sutra" className="range-toggle" aria-label="Operating system" value={os} onValueChange={(v) => { if (isOsFamily(v)) setOs(v); }}>
            {OS_FAMILIES.map((o) => <ToggleGroupItem key={o} value={o} className={os === o ? "active" : undefined}>{OS_FAMILY_SHORT[o]}</ToggleGroupItem>)}
          </ToggleGroup>
        </div>
        {!isOsFamily(osFamily) && <p style={{ color: "var(--text-faint)", fontSize: 11, margin: "0 0 6px" }}>This server has no OS set yet. Pick the matching tab, and set it on the server&apos;s configuration page.</p>}
        <p style={{ color: "var(--text-secondary)", fontSize: 12, margin: "0 0 8px" }}>{info.where}</p>
        {info.steps.map((step, i) => (
          <div key={step.label} style={{ marginBottom: 8 }}>
            <div className="row-wrap" style={{ justifyContent: "space-between", marginBottom: 4 }}>
              <span className="stat-card-label">{step.label}</span>
              <Button type="button" variant="secondary" size="sm" onClick={() => copy(step.command, `step-${i}`)}>{copied === `step-${i}` ? "Copied" : "Copy"}</Button>
            </div>
            <pre className="mono code-block">{step.command}</pre>
          </div>
        ))}
        {info.notes.map((n) => <p key={n} style={{ color: "var(--text-faint)", fontSize: 11, margin: "4px 0 0" }}>{n}</p>)}
      </div>
    </Modal>
  );
}
