"use client";

import { useState } from "react";
import { api } from "@/lib/api-client";
import { buildSnmpInterfacesBody, EMPTY_SNMP_INTERFACES_FORM, type SnmpInterfacesForm } from "@/lib/snmp-config";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

/** Creates an 'snmp_interfaces' check (SNMP v2c or v3) for a network-device server. Secrets are sent once and stored encrypted. */
export function AddInterfacesCheck({ serverId, defaultHostname = "", onCreated }: { serverId: string; defaultHostname?: string; onCreated?: () => void }) {
  const [form, setForm] = useState<SnmpInterfacesForm>({ ...EMPTY_SNMP_INTERFACES_FORM, hostname: defaultHostname });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "ok"; text: string } | null>(null);
  const set = <K extends keyof SnmpInterfacesForm>(key: K, value: SnmpInterfacesForm[K]) => setForm((f) => ({ ...f, [key]: value }));
  const v3 = form.version === "3";

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const built = buildSnmpInterfacesBody(form, serverId);
    if (!built.body) { setMessage({ tone: "error", text: built.error ?? "Invalid form." }); return; }
    setBusy(true); setMessage(null);
    try {
      await api.createCheck(built.body);
      setForm((f) => ({ ...f, community: "", authPassword: "", privPassword: "" }));
      setMessage({ tone: "ok", text: "Interface polling added. The first rates appear after the second poll." });
      onCreated?.();
    } catch (error) { setMessage({ tone: "error", text: error instanceof Error ? error.message : "Could not create the check." }); } finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit} className="stack" style={{ gap: 10 }} autoComplete="off">
      <div className="field"><Label htmlFor="if-host">Device address</Label><Input id="if-host" value={form.hostname} onChange={(e) => set("hostname", e.target.value)} /></div>
      <div className="field"><Label htmlFor="if-ver">SNMP version</Label>
        <NativeSelect id="if-ver" value={form.version} onChange={(e) => set("version", e.target.value as "2c" | "3")}>
          <NativeSelectOption value="2c">v2c (community)</NativeSelectOption><NativeSelectOption value="3">v3 (user, auth, privacy)</NativeSelectOption>
        </NativeSelect></div>
      {!v3 && <div className="field"><Label htmlFor="if-comm">Community <span className="hint">(read-only)</span></Label><Input id="if-comm" type="password" autoComplete="off" value={form.community} onChange={(e) => set("community", e.target.value)} /></div>}
      {v3 && <>
        <div className="field"><Label htmlFor="if-user">User name</Label><Input id="if-user" autoComplete="off" value={form.username} onChange={(e) => set("username", e.target.value)} /></div>
        <div className="field"><Label htmlFor="if-level">Security level</Label>
          <NativeSelect id="if-level" value={form.securityLevel} onChange={(e) => set("securityLevel", e.target.value as SnmpInterfacesForm["securityLevel"])}>
            <NativeSelectOption value="authPriv">authPriv (authenticated and encrypted)</NativeSelectOption><NativeSelectOption value="authNoPriv">authNoPriv (authenticated)</NativeSelectOption><NativeSelectOption value="noAuthNoPriv">noAuthNoPriv (none)</NativeSelectOption>
          </NativeSelect></div>
        {form.securityLevel !== "noAuthNoPriv" && <div className="row" style={{ gap: 10 }}>
          <div className="field"><Label htmlFor="if-ap">Auth protocol</Label><NativeSelect id="if-ap" value={form.authProtocol} onChange={(e) => set("authProtocol", e.target.value)}><NativeSelectOption value="SHA">SHA</NativeSelectOption><NativeSelectOption value="SHA256">SHA-256</NativeSelectOption><NativeSelectOption value="MD5">MD5</NativeSelectOption></NativeSelect></div>
          <div className="field"><Label htmlFor="if-apw">Auth password</Label><Input id="if-apw" type="password" autoComplete="new-password" value={form.authPassword} onChange={(e) => set("authPassword", e.target.value)} /></div>
        </div>}
        {form.securityLevel === "authPriv" && <div className="row" style={{ gap: 10 }}>
          <div className="field"><Label htmlFor="if-pp">Privacy protocol</Label><NativeSelect id="if-pp" value={form.privProtocol} onChange={(e) => set("privProtocol", e.target.value)}><NativeSelectOption value="AES">AES-128</NativeSelectOption><NativeSelectOption value="DES">DES</NativeSelectOption></NativeSelect></div>
          <div className="field"><Label htmlFor="if-ppw">Privacy password</Label><Input id="if-ppw" type="password" autoComplete="new-password" value={form.privPassword} onChange={(e) => set("privPassword", e.target.value)} /></div>
        </div>}
      </>}
      <div className="field"><Label htmlFor="if-watch">Alert if these interfaces are not up <span className="hint">(optional, comma-separated names)</span></Label><Input id="if-watch" value={form.watch} onChange={(e) => set("watch", e.target.value)} /></div>
      <div className="field"><Label htmlFor="if-int">Poll every (seconds)</Label><Input id="if-int" inputMode="numeric" value={form.intervalSec} onChange={(e) => set("intervalSec", e.target.value)} /></div>
      {message && <p role={message.tone === "error" ? "alert" : "status"} style={{ margin: 0, color: message.tone === "error" ? "var(--critical-text)" : "var(--good-text)" }}>{message.text}</p>}
      <div><Button type="submit" disabled={busy}>{busy ? "Adding…" : "Add interface polling"}</Button></div>
    </form>
  );
}
