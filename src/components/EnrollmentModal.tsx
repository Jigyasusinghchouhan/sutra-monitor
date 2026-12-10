"use client";

import { useState } from "react";
import { Modal } from "./Modal";
import { copyText, fmtTime } from "@/lib/ui-format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { buildInstallInstructions, safeUrl, URL_PLACEHOLDER } from "@/lib/install-instructions";
import { OS_FAMILY_SHORT, OS_PICKER_FAMILIES, isOsFamily, type OsFamily } from "@/lib/os-family";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { NetworkPresets } from "@/components/config/ExtraChecksSection";

/** Why a dashboard URL will not work for a remote machine (null when it looks fine). */
function urlWarnings(raw: string, valid: boolean): string[] {
  const out: string[] = [];
  if (!valid) { out.push("Enter a plain http:// or https:// address (letters, digits, dots, dashes, optional port and path)."); return out; }
  let u: URL | null = null;
  try { u = new URL(raw.trim()); } catch { /* handled by `valid` */ }
  if (u && /^(localhost|127\.|\[?::1\]?$|0\.0\.0\.0$)/i.test(u.hostname)) out.push("localhost only means this computer. A remote machine cannot reach it: use this dashboard's LAN IP or public hostname.");
  if (u?.protocol === "http:") out.push("http:// is accepted by the agent only for localhost unless MONITOR_ALLOW_INSECURE_HTTP=true is set on the agent. Prefer https://.");
  return out;
}

/**
 * Enrollment dialog: one-time token plus install steps for the server's OS (switchable), with an editable dashboard URL
 * that regenerates the commands. Network devices have no agent, so they skip the token and go straight to adding checks.
 */
export function EnrollmentModal({ serverName, token, expiresAt, osFamily, hostname, onClose }: { serverName: string; token?: string | null; expiresAt?: string | null; osFamily?: OsFamily | null; hostname?: string; onClose: () => void }) {
  const [copied, setCopied] = useState<string | null>(null);
  const [os, setOs] = useState<OsFamily>(isOsFamily(osFamily) ? osFamily : "linux");
  const [url, setUrl] = useState(() => process.env.NEXT_PUBLIC_APP_URL || (typeof window !== "undefined" ? window.location.origin : ""));
  const isNetwork = (osFamily as string | null | undefined) === "network";
  const info = buildInstallInstructions({ os, url, token });
  const urlValid = safeUrl(url) !== URL_PLACEHOLDER;
  const warnings = urlWarnings(url, urlValid);

  async function copy(text: string, key: string) {
    if (await copyText(text)) { setCopied(key); window.setTimeout(() => setCopied((c) => (c === key ? null : c)), 2000); }
  }

  if (isNetwork) {
    return (
      <Modal title={`Add checks: ${serverName}`} onClose={onClose} maxWidth={640} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
        <p style={{ color: "var(--text-secondary)", fontSize: 12.5, margin: 0 }}>Network devices run no agent, so there is no enrollment token. Monitor it with ping and SNMP checks instead: pick a preset for the device type.</p>
        <NetworkPresets hostname={hostname} />
      </Modal>
    );
  }

  return (
    <Modal title={`Agent enrollment: ${serverName}`} onClose={onClose} maxWidth={640} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
      {token && expiresAt ? (
        <p style={{ color: "var(--text-secondary)", fontSize: 12.5, margin: 0 }}>One-time token, expires at <strong style={{ color: "var(--text-primary)" }}>{fmtTime(expiresAt)}</strong> (15 minutes, single use). It is shown only once.</p>
      ) : null}
      {token ? (
        <div>
          <div className="row-wrap" style={{ justifyContent: "space-between", marginBottom: 6 }}>
            <span className="stat-card-label">Token</span>
            <Button type="button" variant="secondary" size="sm" onClick={() => copy(token, "token")}>{copied === "token" ? "Copied" : "Copy token"}</Button>
          </div>
          <div className="mono token-box">{token}</div>
        </div>
      ) : null}
      <div className="field">
        <Label htmlFor="em-url">Dashboard URL <span className="hint">(what the agent will connect to)</span></Label>
        <Input id="em-url" className="mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://monitor.example.com" aria-invalid={!urlValid} aria-describedby="em-url-warn" inputMode="url" autoComplete="off" spellCheck={false} />
        <div id="em-url-warn" role="status" aria-live="polite">
          {warnings.map((w) => <p key={w} style={{ color: "var(--warning-text, var(--text-secondary))", fontSize: 11.5, margin: "4px 0 0" }}><strong>Warning: </strong>{w}</p>)}
        </div>
      </div>
      <div>
        <div className="row-wrap" style={{ justifyContent: "space-between", marginBottom: 6 }}>
          <span className="stat-card-label">Install on</span>
          <ToggleGroup type="single" variant="Sutra" className="range-toggle" aria-label="Operating system" value={os} onValueChange={(v) => { if (isOsFamily(v)) setOs(v); }}>
            {OS_PICKER_FAMILIES.filter((o) => isOsFamily(o) && (o as string) !== "network").map((o) => <ToggleGroupItem key={o} value={o} className={os === o ? "active" : undefined}>{OS_FAMILY_SHORT[o]}</ToggleGroupItem>)}
          </ToggleGroup>
        </div>
        {!isOsFamily(osFamily) && <p style={{ color: "var(--text-faint)", fontSize: 11, margin: "0 0 6px" }}>This server has no OS set yet. Pick the matching tab, and set it on the server&apos;s configuration page.</p>}
        <p style={{ color: "var(--text-secondary)", fontSize: 12, margin: "0 0 8px" }}>{info.where}</p>
        {info.steps.map((step, i) => (
          <div key={step.label} style={{ marginBottom: 8 }}>
            <div className="row-wrap" style={{ justifyContent: "space-between", marginBottom: 4 }}>
              <span className="stat-card-label">{step.label}</span>
              <Button type="button" variant="secondary" size="sm" onClick={() => copy(step.command, `step-${i}`)} aria-label={`Copy step: ${step.label}`}>{copied === `step-${i}` ? "Copied" : "Copy"}</Button>
            </div>
            <pre className="mono code-block">{step.command}</pre>
          </div>
        ))}
        {info.notes.map((n) => <p key={n} style={{ color: "var(--text-faint)", fontSize: 11, margin: "4px 0 0" }}>{n}</p>)}
      </div>
    </Modal>
  );
}
