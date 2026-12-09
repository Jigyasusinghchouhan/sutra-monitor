"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardHeader, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";

type Threshold = { metric: "cpu" | "memory" | "storage"; warningPct: number; criticalPct: number };

const labels: Record<Threshold["metric"], string> = { cpu: "CPU", memory: "Memory", storage: "Disk / storage" };

export default function ThresholdsSection() {
  const [thresholds, setThresholds] = useState<Threshold[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    fetch("/api/thresholds").then((r) => r.json()).then((p: { thresholds?: Threshold[] }) => { if (p.thresholds) setThresholds(p.thresholds); setLoaded(true); }).catch(() => setLoaded(true));
  }, []);

  function update(metric: string, field: "warningPct" | "criticalPct", value: number) {
    setThresholds((current) => current.map((t) => (t.metric === metric ? { ...t, [field]: value } : t)));
  }

  async function save(threshold: Threshold) {
    setSaving(threshold.metric); setMessage("");
    const response = await fetch("/api/thresholds", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(threshold) });
    setSaving(null);
    if (!response.ok) { const body = await response.json().catch(() => null); setMessage(body?.error ?? "Could not save."); return; }
    setMessage(`${labels[threshold.metric]} thresholds saved.`);
  }

  if (!loaded) return <Card><CardContent style={{ color: "var(--text-faint)" }}>Loading&hellip;</CardContent></Card>;

  return (
    <Card>
      <CardHeader><h2>Server &amp; AWS resource thresholds</h2></CardHeader>
      <CardContent style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        <p style={{ color: "var(--text-faint)", fontSize: 12, margin: 0 }}>
          Used by the worker&rsquo;s AWS/EC2/RDS monitoring and by the resource charts across the dashboard. Crossing the warning % shows an amber badge; crossing the critical % opens an incident.
        </p>
        {thresholds.map((t) => (
          <div key={t.metric} style={{ display: "flex", alignItems: "flex-end", gap: 14 }}>
            <div style={{ width: 120, fontWeight: 700, fontSize: 12.5 }}>{labels[t.metric]}</div>
            <div className="field" style={{ marginBottom: 0 }}>
              <Label>Warning %</Label>
              <Input type="number" min={1} max={99} style={{ width: 90 }} value={t.warningPct} onChange={(e) => update(t.metric, "warningPct", Number(e.target.value))} />
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <Label>Critical %</Label>
              <Input type="number" min={1} max={100} style={{ width: 90 }} value={t.criticalPct} onChange={(e) => update(t.metric, "criticalPct", Number(e.target.value))} />
            </div>
            <Button variant="secondary" size="sm" disabled={saving === t.metric} onClick={() => save(t)}>{saving === t.metric ? "Saving…" : "Save"}</Button>
          </div>
        ))}
        {message && <div style={{ color: "var(--text-secondary)", fontSize: 12 }}>{message}</div>}
      </CardContent>
    </Card>
  );
}
