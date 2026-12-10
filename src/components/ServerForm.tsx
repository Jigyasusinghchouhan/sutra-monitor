"use client";

import { useState, useSyncExternalStore } from "react";
import type { ServerDto } from "@/lib/api-types";
import type { Hosting } from "@/lib/status";
import { HOSTING } from "@/lib/status";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { OS_FAMILY_EMOJI, OS_FAMILY_HINT, OS_FAMILY_KEYWORDS, OS_FAMILY_SHORT, OS_PICKER_FAMILIES, guessOsFamily, type OsFamily } from "@/lib/os-family";
import { Label } from "@/components/ui/label";

export type ServerFormValues = { displayName: string; hostname: string; hosting: Hosting; awsInstanceId: string; awsRegion: string; osFamily: OsFamily | "" };

export const serverFormFrom = (s?: Pick<ServerDto, "name" | "hostLabel" | "environment" | "awsInstanceId" | "awsRegion"> & { osFamily?: OsFamily | null }): ServerFormValues => ({
  displayName: s?.name ?? "", hostname: s?.hostLabel ?? "", hosting: s?.environment ?? "on_prem", awsInstanceId: s?.awsInstanceId ?? "", awsRegion: s?.awsRegion ?? "", osFamily: s?.osFamily ?? "",
});

const noopSubscribe = () => () => undefined;
/** Best guess of the viewer's own OS. The server snapshot is "linux" so hydration matches. */
const useGuessedOs = () => useSyncExternalStore(noopSubscribe, () => guessOsFamily(navigator.userAgent), () => "linux" as OsFamily);

/** Fields shared by "Add server" and every "Edit server" form. */
export function ServerFields({ values, onChange }: { values: ServerFormValues; onChange: (v: ServerFormValues) => void }) {
  const set = <K extends keyof ServerFormValues>(k: K, v: ServerFormValues[K]) => onChange({ ...values, [k]: v });
  const guessed = useGuessedOs();
  const [osQuery, setOsQuery] = useState("");
  const [focusedOs, setFocusedOs] = useState<string | null>(null);
  const needle = osQuery.trim().toLowerCase();
  const shown = OS_PICKER_FAMILIES.filter((o) => !needle || `${o} ${OS_FAMILY_SHORT[o]} ${OS_FAMILY_HINT[o]} ${OS_FAMILY_KEYWORDS[o]}`.toLowerCase().includes(needle));
  return (
    <>
      <div className="field"><Label htmlFor="sf-name">Display name</Label><Input id="sf-name" value={values.displayName} onChange={(e) => set("displayName", e.target.value)} placeholder="Payments API" required maxLength={120} /></div>
      <div className="field"><Label htmlFor="sf-host">Host label <span className="hint">(hostname or IP)</span></Label><Input id="sf-host" value={values.hostname} onChange={(e) => set("hostname", e.target.value)} placeholder="api-prod-03" required maxLength={200} /></div>
      <fieldset className="field" style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 6, padding: 0 }}>Operating system <span className="hint">(decides the agent install steps)</span></legend>
        <Input type="search" value={osQuery} onChange={(e) => setOsQuery(e.target.value)} placeholder="Search: ubuntu, router, raspberry pi…" aria-label="Search operating systems" style={{ marginBottom: 8 }} />
        <div role="radiogroup" aria-label="Operating system" style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 150px), 1fr))" }}>
          {shown.length === 0 && <p className="muted" role="status" style={{ margin: 0, fontSize: 12.5, gridColumn: "1 / -1" }}>No operating system matches &ldquo;{osQuery}&rdquo;.</p>}
          {shown.map((o, i) => {
            const selected = values.osFamily === o;
            return (
              <label key={o} style={{ position: "relative", display: "grid", gap: 2, justifyItems: "center", textAlign: "center", padding: "12px 8px", cursor: "pointer", borderRadius: "var(--radius)", border: `1.5px solid ${selected ? "var(--accent)" : "var(--border-strong)"}`, background: selected ? "var(--accent-wash)" : "var(--surface-1)", boxShadow: selected ? "var(--shadow-sm)" : "none", transition: "border-color .12s, background .12s", outline: focusedOs === o ? "2px solid var(--accent)" : "none", outlineOffset: 2 }}>
                <input type="radio" name="sf-os" value={o} checked={selected} onChange={() => set("osFamily", o)} onFocus={() => setFocusedOs(o)} onBlur={() => setFocusedOs(null)} required={i === 0 && !values.osFamily} style={{ position: "absolute", opacity: 0, pointerEvents: "none", width: 1, height: 1 }} />
                <span aria-hidden="true" style={{ fontSize: 28, lineHeight: 1.1 }}>{OS_FAMILY_EMOJI[o]}</span>
                <span style={{ fontWeight: 650, fontSize: 13 }}>{selected && <span aria-hidden="true">✓ </span>}{OS_FAMILY_SHORT[o]}</span>
                {o === guessed && <span style={{ fontSize: 10.5, fontWeight: 700, padding: "1px 7px", borderRadius: 999, background: "var(--accent-wash)", color: "var(--accent)", border: "1px solid var(--accent-border)" }}>Recommended<span className="sr-only"> for this device</span></span>}
                <span className="muted" style={{ fontSize: 11, lineHeight: 1.3 }}>{OS_FAMILY_HINT[o]}</span>
              </label>
            );
          })}
        </div>
      </fieldset>
      <div className="field">
        <Label htmlFor="sf-hosting">Hosting</Label>
        <NativeSelect id="sf-hosting" value={values.hosting} onChange={(e) => set("hosting", e.target.value as Hosting)}>
          {(Object.keys(HOSTING) as Hosting[]).map((h) => <NativeSelectOption key={h} value={h}>{HOSTING[h].label}</NativeSelectOption>)}
        </NativeSelect>
      </div>
      {values.hosting === "aws" && (
        <div style={{ display: "grid", gap: 14, gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 180px), 1fr))" }}>
          <div className="field"><Label htmlFor="sf-iid">AWS instance id</Label><Input id="sf-iid" className="mono" value={values.awsInstanceId} onChange={(e) => set("awsInstanceId", e.target.value)} placeholder="i-0abc123…" /></div>
          <div className="field"><Label htmlFor="sf-region">AWS region</Label><Input id="sf-region" className="mono" value={values.awsRegion} onChange={(e) => set("awsRegion", e.target.value)} placeholder="ap-south-1" /></div>
        </div>
      )}
    </>
  );
}

export function useServerForm(initial?: Parameters<typeof serverFormFrom>[0]) {
  return useState<ServerFormValues>(() => serverFormFrom(initial));
}
