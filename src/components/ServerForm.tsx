"use client";

import { useState } from "react";
import type { ServerDto } from "@/lib/api-types";
import type { Hosting } from "@/lib/status";
import { HOSTING } from "@/lib/status";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Label } from "@/components/ui/label";

export type ServerFormValues = { displayName: string; hostname: string; hosting: Hosting; awsInstanceId: string; awsRegion: string };

export const serverFormFrom = (s?: Pick<ServerDto, "name" | "hostLabel" | "environment" | "awsInstanceId" | "awsRegion">): ServerFormValues => ({
  displayName: s?.name ?? "", hostname: s?.hostLabel ?? "", hosting: s?.environment ?? "on_prem", awsInstanceId: s?.awsInstanceId ?? "", awsRegion: s?.awsRegion ?? "",
});

/** Fields shared by "Add server" and every "Edit server" form. */
export function ServerFields({ values, onChange }: { values: ServerFormValues; onChange: (v: ServerFormValues) => void }) {
  const set = <K extends keyof ServerFormValues>(k: K, v: ServerFormValues[K]) => onChange({ ...values, [k]: v });
  return (
    <>
      <div className="field"><Label htmlFor="sf-name">Display name</Label><Input id="sf-name" value={values.displayName} onChange={(e) => set("displayName", e.target.value)} placeholder="Payments API" required maxLength={120} /></div>
      <div className="field"><Label htmlFor="sf-host">Host label <span className="hint">(hostname or IP)</span></Label><Input id="sf-host" value={values.hostname} onChange={(e) => set("hostname", e.target.value)} placeholder="api-prod-03" required maxLength={200} /></div>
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
