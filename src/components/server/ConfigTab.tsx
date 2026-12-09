"use client";

import { useEffect, useState } from "react";
import type { ServerConfigurationDto, ServerConfigurationUpdate, ServerDto } from "@/lib/api-types";
import { api } from "@/lib/api-client";
import { useLiveData } from "@/lib/useLiveData";
import { FREQUENCIES, frequencyLabel } from "@/lib/status";
import { MonitoredComponents } from "@/components/server/MonitoredComponents";
import { EnrollmentModal } from "@/components/EnrollmentModal";
import { ServerFields, serverFormFrom, type ServerFormValues } from "@/components/ServerForm";
import { ToggleSwitch } from "@/components/ToggleSwitch";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { CardHeader, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { NotificationScheduleCard } from "@/components/server/NotificationScheduleCard";
import { useIsAdmin } from "@/components/features/f13-states/useIsAdmin";

type Comp = ServerConfigurationDto["components"][number];
const CATEGORY_SWITCHES: Array<{ key: keyof ServerConfigurationDto["monitoring"]; label: string; hint: string }> = [
  { key: "services", label: "Services", hint: "systemd services and timers" },
  { key: "docker", label: "Docker", hint: "containers" },
  { key: "processes", label: "Processes", hint: "PM2 processes" },
  { key: "databases", label: "Databases", hint: "Postgres, MySQL, Redis, …" },
];
const compKey = (c: Pick<Comp, "kind" | "owner" | "name">) => `${c.kind}:${c.owner ?? ""}:${c.name}`;

export function ConfigTab({ server, onChanged }: { server: ServerDto; onChanged: () => void }) {
  const isAdmin = useIsAdmin();
  const { data, error, reload } = useLiveData(() => api.configuration(server.id), `config:${server.id}`, false);
  const [cfg, setCfg] = useState<ServerConfigurationDto | null>(null);
  const [values, setValues] = useState<ServerFormValues>(serverFormFrom(server));
  const [interval, setIntervalSec] = useState(server.checkIntervalSec);
  const [notice, setNotice] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [enrollment, setEnrollment] = useState<{ token: string; expiresAt: string } | null>(null);

  useEffect(() => {
    if (!data) return;
    setCfg(data);
    setValues(serverFormFrom({ name: data.server.name, hostLabel: data.server.hostLabel, environment: data.server.environment, awsInstanceId: data.server.awsInstanceId, awsRegion: data.server.awsRegion, osFamily: data.server.osFamily }));
    setIntervalSec(data.checkIntervalSec);
  }, [data]);

  async function apply(label: string, body: ServerConfigurationUpdate, optimistic?: (c: ServerConfigurationDto) => ServerConfigurationDto, okText?: string) {
    const before = cfg;
    if (cfg && optimistic) setCfg(optimistic(cfg));
    setBusy(label); setNotice(null);
    try {
      const next = await api.updateConfiguration(server.id, body);
      setCfg(next); setNotice({ tone: "good", text: okText ?? "Saved." }); onChanged();
    } catch (e) {
      setCfg(before);
      setNotice({ tone: "critical", text: e instanceof Error ? e.message : "Could not save." });
    } finally { setBusy(null); }
  }

  const aws = values.hosting === "aws";
  const saveDetails = (e: React.FormEvent) => {
    e.preventDefault();
    void apply("details", { displayName: values.displayName.trim(), hostname: values.hostname.trim(), environment: values.hosting, awsInstanceId: aws ? values.awsInstanceId.trim() || null : null, awsRegion: aws ? values.awsRegion.trim() || null : null, osFamily: values.osFamily || null }, undefined, "Server details saved.");
  };

  const toggleMany = (items: Comp[], monitor: boolean, label: string) => {
    if (items.length === 0) return;
    const changed = new Set(items.map(compKey));
    void apply(`bulk-${items.length}`, { components: items.map((c) => ({ kind: c.kind, name: c.name, owner: c.owner ?? undefined, monitor })) },
      (cur) => ({ ...cur, components: cur.components.map((x) => (changed.has(compKey(x)) ? { ...x, monitored: monitor } : x)) }), label);
  };

  async function enroll() {
    try { const t = await api.createEnrollment(server.id); setEnrollment(t); } catch (e) { setNotice({ tone: "critical", text: e instanceof Error ? e.message : "Could not create enrollment token." }); }
  }

  if (error && !cfg) return <div className="banner banner-critical" role="alert">{error}<Button variant="secondary" size="sm" style={{ marginLeft: "auto" }} onClick={() => void reload()}>Retry</Button></div>;

  return (
    <div className="stack">
      {notice && <div className={`banner banner-${notice.tone}`} role="status" style={{ marginBottom: 0 }}>{notice.text}<Button variant="ghost" size="sm" style={{ marginLeft: "auto" }} onClick={() => setNotice(null)}>Dismiss</Button></div>}
      <div className="grid-2" style={{ alignItems: "start" }}>
        <form className="card" onSubmit={saveDetails}>
          <CardHeader><h2>Server details</h2></CardHeader>
          <CardContent style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <ServerFields values={values} onChange={setValues} />
            <div className="row-wrap">
              <Button variant="primary" type="submit" disabled={busy !== null}>{busy === "details" ? "Saving…" : "Save details"}</Button>
              {server.agentStatus === "pending" && <Button variant="secondary" type="button" onClick={() => void enroll()}>Generate enrollment token</Button>}
            </div>
          </CardContent>
        </form>

        <div className="stack">
          <section className="card">
            <CardHeader><h2>Health-check frequency</h2><Badge variant="chip">Current: {frequencyLabel(cfg?.checkIntervalSec ?? server.checkIntervalSec)}</Badge></CardHeader>
            <CardContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <p className="muted" style={{ fontSize: 12, margin: 0 }}>How often the agent evaluates this server&rsquo;s checks. Shorter intervals detect failures sooner but use more resources.</p>
              <div className="row-wrap" style={{ alignItems: "flex-end" }}>
                <div className="field" style={{ flex: "1 1 180px", minWidth: 0, marginBottom: 0 }}>
                  <Label htmlFor="freq">Check every</Label>
                  <NativeSelect id="freq" value={interval} onChange={(e) => setIntervalSec(Number(e.target.value))}>
                    {FREQUENCIES.map((f) => <NativeSelectOption key={f.seconds} value={f.seconds}>{f.label}</NativeSelectOption>)}
                  </NativeSelect>
                </div>
                <Button variant="primary" disabled={busy !== null || interval === (cfg?.checkIntervalSec ?? server.checkIntervalSec)} onClick={() => void apply("freq", { checkIntervalSec: interval }, (c) => ({ ...c, checkIntervalSec: interval }), `Frequency set to ${frequencyLabel(interval)}.`)}>Apply</Button>
              </div>
            </CardContent>
          </section>
          <section className="card">
            <CardHeader><h2>Monitoring by category</h2></CardHeader>
            <p className="cell-sub" style={{ margin: "0 16px 8px" }}>
              Switching a category ON monitors <strong>everything</strong> the agent has discovered in it — including stopped or inactive items, which will raise incidents until they run. OFF stops monitoring all of it.
            </p>
            <div>
              {CATEGORY_SWITCHES.map((c) => (
                <div className="list-row" key={c.key}>
                  <div className="grow"><strong style={{ fontSize: 13 }}>{c.label}</strong><span className="cell-sub">{c.hint}</span></div>
                  <Button variant="secondary" size="sm" style={{ marginRight: 10 }} disabled={!cfg || busy !== null} title={`Add a check for every ${c.label.toLowerCase()} item discovered on this server`}
                    onClick={() => void apply(`all-${c.key}`, { monitoring: { [c.key]: true } }, (x) => ({ ...x, monitoring: { ...x.monitoring, [c.key]: true } }), `Now monitoring every discovered ${c.label.toLowerCase()} item.`)}>Monitor all</Button>
                  <ToggleSwitch checked={cfg?.monitoring[c.key] ?? false} label={`Monitor ${c.label}`} disabled={!cfg || busy !== null}
                    onChange={(next) => void apply(`cat-${c.key}`, { monitoring: { [c.key]: next } }, (x) => ({ ...x, monitoring: { ...x.monitoring, [c.key]: next } }), `${c.label} monitoring ${next ? "ON" : "OFF"}.`)} />
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>

      <NotificationScheduleCard serverId={server.id} serverName={server.name} canEdit={isAdmin} onSaved={onChanged} />

      <MonitoredComponents components={cfg?.components ?? null} busy={busy !== null} onToggle={toggleMany} />

      {enrollment && <EnrollmentModal serverName={server.name} token={enrollment.token} expiresAt={enrollment.expiresAt} osFamily={server.osFamily} onClose={() => setEnrollment(null)} />}
    </div>
  );
}
