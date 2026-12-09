"use client";

import { useState } from "react";
import type { ServerDto } from "@/lib/api-types";
import type { Hosting } from "@/lib/status";
import { HOSTING } from "@/lib/status";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { OS_FAMILIES, OS_FAMILY_EMOJI, OS_FAMILY_HINT, OS_FAMILY_SHORT, type OsFamily } from "@/lib/os-family";
import { Label } from "@/components/ui/label";

export type ServerFormValues = { displayName: string; hostname: string; hosting: Hosting; awsInstanceId: string; awsRegion: string; osFamily: OsFamily | "" };

export const serverFormFrom = (s?: Pick<ServerDto, "name" | "hostLabel" | "environment" | "awsInstanceId" | "awsRegion"> & { osFamily?: OsFamily | null }): ServerFormValues => ({
  displayName: s?.name ?? "", hostname: s?.hostLabel ?? "", hosting: s?.environment ?? "on_prem", awsInstanceId: s?.awsInstanceId ?? "", awsRegion: s?.awsRegion ?? "", osFamily: s?.osFamily ?? "",
});

/** Fields shared by "Add server" and every "Edit server" form. */
export function ServerFields({ values, onChange }: { values: ServerFormValues; onChange: (v: ServerFormValues) => void }) {
  const set = <K extends keyof ServerFormValues>(k: K, v: ServerFormValues[K]) => onChange({ ...values, [k]: v });
  return (
    <>
      <div className="field"><Label htmlFor="sf-name">Display name</Label><Input id="sf-name" value={values.displayName} onChange={(e) => set("displayName", e.target.value)} placeholder="Payments API" required maxLength={120} /></div>
      <div className="field"><Label htmlFor="sf-host">Host label <span className="hint">(hostname or IP)</span></Label><Input id="sf-host" value={values.hostname} onChange={(e) => set("hostname", e.target.value)} placeholder="api-prod-03" required maxLength={200} /></div>
      <fieldset className="field" style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 6, padding: 0 }}>Operating system <span className="hint">(decides the agent install steps)</span></legend>
        <div role="radiogroup" aria-label="Operating system" style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 150px), 1fr))" }}>
          {OS_FAMILIES.map((o, i) => {
            const selected = values.osFamily === o;
            return (
              <label key={o} style={{ display: "grid", gap: 2, justifyItems: "center", textAlign: "center", padding: "12px 8px", cursor: "pointer", borderRadius: "var(--radius)", border: `1.5px solid ${selected ? "var(--accent)" : "var(--border-strong)"}`, background: selected ? "var(--accent-wash)" : "var(--surface-1)", boxShadow: selected ? "var(--shadow-sm)" : "none", transition: "border-color .12s, background .12s" }}>
                <input type="radio" name="sf-os" value={o} checked={selected} onChange={() => set("osFamily", o)} required={i === 0} style={{ position: "absolute", opacity: 0, pointerEvents: "none", width: 1, height: 1 }} />
                <span aria-hidden="true" style={{ fontSize: 28, lineHeight: 1.1 }}>{OS_FAMILY_EMOJI[o]}</span>
                <span style={{ fontWeight: 650, fontSize: 13 }}>{OS_FAMILY_SHORT[o]}</span>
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
