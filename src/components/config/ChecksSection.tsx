"use client";

import { FormEvent, MouseEvent, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { StatusBadge, EmptyState } from "@/components/ui";
import { IconActivity, IconPlus, IconSearch, IconX } from "@/components/icons";
import { usePagination } from "@/lib/usePagination";
import { Pagination } from "@/components/Pagination";
import { api } from "@/lib/api-client";
import { WebsiteAdvancedFields } from "@/components/WebsiteAdvancedFields";
import { DEFAULT_WEBSITE_OPTIONS, WebsiteOptions, buildWebsiteConfig, websiteOptionsFromConfig } from "@/lib/website-config";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { TabBar } from "@/components/TabBar";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@/components/ui/table";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/ConfirmDialog";

type Server = { id?: string; name: string };
type Check = {
  id: string; name: string; checkType: string; serverId: string | null; serverName?: string;
  config: Record<string, unknown>; enabled: boolean; intervalSec: number; failureThreshold: number;
  recoveryThreshold: number; latestStatus?: "ok" | "fail" | "unknown"; lastObservedAt?: string; isPublic?: boolean;
};

const tabs = ["Overview", "All checks", "Failing", "Disabled"] as const;

export default function ChecksSection() {
  const router = useRouter();
  const [checks, setChecks] = useState<Check[]>([]);
  const [servers, setServers] = useState<Server[]>([]);
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState<(typeof tabs)[number]>("Overview");
  const [showForm, setShowForm] = useState(false);
  const [checkName, setCheckName] = useState("");
  const [checkType, setCheckType] = useState("website");
  const [checkTarget, setCheckTarget] = useState("");
  const [checkServerId, setCheckServerId] = useState("");
  const [checkIsPublic, setCheckIsPublic] = useState(false);
  const [checkWebsiteOptions, setCheckWebsiteOptions] = useState<WebsiteOptions>(DEFAULT_WEBSITE_OPTIONS);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [formError, setFormError] = useState("");
  const [editTarget, setEditTarget] = useState<Check | null>(null);
  const [editName, setEditName] = useState("");
  const [editTargetValue, setEditTargetValue] = useState("");
  const [editFailureThreshold, setEditFailureThreshold] = useState(3);
  const [editRecoveryThreshold, setEditRecoveryThreshold] = useState(2);
  const [editIntervalSec, setEditIntervalSec] = useState(60);
  const [editEnabled, setEditEnabled] = useState(true);
  const [editIsPublic, setEditIsPublic] = useState(false);
  const [editWebsiteOptions, setEditWebsiteOptions] = useState<WebsiteOptions>(DEFAULT_WEBSITE_OPTIONS);
  const [editShowAdvanced, setEditShowAdvanced] = useState(false);
  const [editError, setEditError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<Check | null>(null);

  useEffect(() => {
    const refresh = () => {
      Promise.all([fetch("/api/checks").then((r) => r.json()) as Promise<{ checks?: Check[] }>, api.servers()]).then(([cp, serverList]) => {
        if (cp.checks) setChecks(cp.checks);
        setServers(serverList.map((x) => ({ id: x.id, name: x.name })));
      }).catch(() => undefined);
    };
    refresh();
    const timer = window.setInterval(refresh, 15000);
    return () => window.clearInterval(timer);
  }, []);

  async function addCheck(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError("");
    let config: Record<string, unknown>;
    if (checkType === "website") {
      const built = buildWebsiteConfig(checkTarget, checkWebsiteOptions);
      if (built.error) { setFormError(built.error); return; }
      config = built.config!;
    } else if (checkType === "ssl") {
      config = { hostname: checkTarget, port: 443 };
    } else if (checkType === "docker_container") {
      config = { container: checkTarget };
    } else {
      config = { unit: checkTarget };
    }
    const workerRun = checkType === "website" || checkType === "ssl";
    const response = await fetch("/api/checks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: checkName, checkType, serverId: workerRun ? null : checkServerId, config, isPublic: checkIsPublic }) });
    if (!response.ok) { const body = await response.json().catch(() => null); setFormError(body?.error ?? "Could not create check."); return; }
    const payload = await response.json() as { check: Check };
    setChecks((current) => [payload.check, ...current]);
    setCheckName(""); setCheckTarget(""); setCheckServerId(""); setCheckIsPublic(false); setCheckWebsiteOptions(DEFAULT_WEBSITE_OPTIONS); setShowAdvanced(false); setShowForm(false);
  }

  function targetKeyFor(checkType: string): "url" | "hostname" | "container" | "unit" | null {
    if (checkType === "website") return "url";
    if (checkType === "ssl") return "hostname";
    if (checkType === "docker_container") return "container";
    if (checkType === "systemd_service" || checkType === "systemd_timer") return "unit";
    return null;
  }

  function openEdit(check: Check) {
    setEditError("");
    setEditTarget(check);
    setEditName(check.name);
    const key = targetKeyFor(check.checkType);
    setEditTargetValue(key ? String(check.config[key] ?? "") : "");
    setEditFailureThreshold(check.failureThreshold);
    setEditRecoveryThreshold(check.recoveryThreshold);
    setEditIntervalSec(check.intervalSec);
    setEditEnabled(check.enabled);
    setEditIsPublic(Boolean(check.isPublic));
    setEditShowAdvanced(false);
    setEditWebsiteOptions(check.checkType === "website" ? websiteOptionsFromConfig(check.config) : DEFAULT_WEBSITE_OPTIONS);
  }

  async function submitEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editTarget) return;
    setEditError("");
    let config: Record<string, unknown> | undefined;
    if (editTarget.checkType === "website") {
      const built = buildWebsiteConfig(editTargetValue, editWebsiteOptions);
      if (built.error) { setEditError(built.error); return; }
      config = built.config;
    } else {
      const key = targetKeyFor(editTarget.checkType);
      config = key ? { ...editTarget.config, [key]: editTargetValue } : undefined;
    }
    const response = await fetch(`/api/checks/${editTarget.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: editName, ...(config ? { config } : {}), enabled: editEnabled,
        failureThreshold: editFailureThreshold, recoveryThreshold: editRecoveryThreshold, intervalSec: editIntervalSec,
        isPublic: editIsPublic,
      }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      setEditError(body?.error ?? "Could not update check.");
      return;
    }
    const payload = await response.json() as { check: Check };
    setChecks((current) => current.map((c) => (c.id === payload.check.id ? { ...c, ...payload.check } : c)));
    setEditTarget(null);
  }

  function removeCheck(check: Check, event: MouseEvent) {
    event.preventDefault(); event.stopPropagation();
    setDeleteTarget(check);
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    const response = await fetch(`/api/checks/${deleteTarget.id}`, { method: "DELETE" });
    if (response.ok) setChecks((current) => current.filter((c) => c.id !== deleteTarget.id));
  }

  const byTab = useMemo(() => {
    if (tab === "Failing") return checks.filter((c) => c.latestStatus === "fail");
    if (tab === "Disabled") return checks.filter((c) => !c.enabled);
    return checks;
  }, [checks, tab]);

  const filtered = byTab.filter((c) => !search || `${c.name} ${c.checkType} ${c.serverName ?? ""}`.toLowerCase().includes(search.toLowerCase()));
  const failing = checks.filter((c) => c.latestStatus === "fail");
  const passing = checks.filter((c) => c.latestStatus === "ok");
  const { page, setPage, pageSize, setPageSize, pageCount, pageItems, totalItems } = usePagination(filtered);

  return (
    <div>
      <div className="page-head" style={{ marginBottom: 14 }}>
        <div><h2 style={{ fontSize: 15, margin: 0 }}>All checks</h2><p>Every check across all servers — create, edit or remove checks manually. Per-server views are on each server&rsquo;s Checks tab.</p></div>
        <div className="page-actions"><Button variant="primary" onClick={() => setShowForm(true)}><IconPlus className="icon-svg" style={{ height: 13, width: 13 }} />Add check</Button></div>
      </div>

      {tab === "Overview" && (
        <div className="metric-row metric-row-4">
          <div className="metric-tile is-clickable" role="button" tabIndex={0} onClick={() => { setTab("All checks"); setPage(1); }} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { setTab("All checks"); setPage(1); } }} title="View all checks">
            <div className="label">Total checks</div>
            <div className="value tabular">{checks.length}</div>
          </div>
          <div className="metric-tile is-clickable" role="button" tabIndex={0} onClick={() => { setTab("All checks"); setPage(1); }} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { setTab("All checks"); setPage(1); } }} title="View passing checks">
            <div className="label">Passing</div>
            <div className="value tabular good">{passing.length}</div>
          </div>
          <div className="metric-tile is-clickable" role="button" tabIndex={0} onClick={() => { setTab("Failing"); setPage(1); }} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { setTab("Failing"); setPage(1); } }} title="Filter failing checks">
            <div className="label">Failing</div>
            <div className={`value tabular ${failing.length ? "critical" : "good"}`}>{failing.length}</div>
          </div>
          <div className="metric-tile is-clickable" role="button" tabIndex={0} onClick={() => { setTab("Disabled"); setPage(1); }} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { setTab("Disabled"); setPage(1); } }} title="Filter disabled checks">
            <div className="label">Disabled</div>
            <div className="value tabular">{checks.filter((c) => !c.enabled).length}</div>
          </div>
        </div>
      )}

      <TabBar label="Check views" active={tab} onChange={(t) => setTab(t as (typeof tabs)[number])} tabs={tabs.map((t) => ({ id: t, label: t, count: t === "Failing" && failing.length > 0 ? failing.length : undefined }))} />

      <div className="global-search" style={{ maxWidth: 280, marginBottom: 16 }}>
        <IconSearch className="icon-svg" />
        <Input variant="bare" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search checks" />
      </div>

      {filtered.length === 0 ? (
        <Card><EmptyState icon={<IconActivity className="icon-svg" />} title={checks.length === 0 ? "No checks configured" : "Nothing here"} body={checks.length === 0 ? "Add your first monitor to start collecting results." : "No checks match this view."} action={checks.length === 0 ? <Button variant="primary" size="sm" onClick={() => setShowForm(true)}>Add check</Button> : undefined} /></Card>
      ) : (
        <div className="table-wrap">
          <Table variant="Sutra">
            <TableHeader><TableRow><TableHead>Check</TableHead><TableHead>Type</TableHead><TableHead>Server / Target</TableHead><TableHead>Status</TableHead><TableHead>Last observation</TableHead><TableHead></TableHead></TableRow></TableHeader>
            <TableBody>
              {pageItems.map((check) => {
                const status = check.latestStatus === "ok" ? "good" : check.latestStatus === "fail" ? "critical" : "unknown";
                return (
                  <TableRow key={check.id} className="clickable" onClick={() => router.push(`/checks/${check.id}`)}>
                    <TableCell><span className="cell-title">{check.name}</span>{!check.enabled && <Badge variant="chip" style={{ marginLeft: 8 }}>Disabled</Badge>}</TableCell>
                    <TableCell>{check.checkType.replaceAll("_", " ")}</TableCell>
                    <TableCell className="mono">{String(check.config.url ?? check.config.hostname ?? check.config.unit ?? check.config.container ?? check.serverName ?? "-")}</TableCell>
                    <TableCell><StatusBadge status={status} label={status === "good" ? "Passing" : status === "critical" ? "Failing" : "No result"} /></TableCell>
                    <TableCell className="mono">{check.lastObservedAt ? new Date(check.lastObservedAt).toLocaleString() : "Never"}</TableCell>
                    <TableCell>
                      <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }} onClick={(e) => e.stopPropagation()}>
                        <Button variant="secondary" size="sm" onClick={() => openEdit(check)}>Edit</Button>
                        <Button variant="danger" size="sm" onClick={(e) => removeCheck(check, e)}>Remove</Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <Pagination page={page} setPage={setPage} pageSize={pageSize} setPageSize={setPageSize} pageCount={pageCount} totalItems={totalItems} />
        </div>
      )}

      {showForm && (
        <Dialog open onOpenChange={(open) => { if (!open) setShowForm(false); }}>
          <DialogContent variant="Sutra" asChild aria-describedby={undefined}>
            <form className="modal" style={{ maxWidth: 560 }} onSubmit={addCheck}>
              <div className="modal-head"><DialogTitle variant="Sutra">Add check</DialogTitle><Button type="button" variant="icon" aria-label="Close" onClick={() => setShowForm(false)}><IconX /></Button></div>
              <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div className="field"><Label>Name</Label><Input value={checkName} onChange={(e) => setCheckName(e.target.value)} placeholder="API health endpoint" required /></div>
                <div className="field"><Label>Type</Label><NativeSelect value={checkType} onChange={(e) => setCheckType(e.target.value)}><NativeSelectOption value="website">Website</NativeSelectOption><NativeSelectOption value="ssl">SSL certificate</NativeSelectOption><NativeSelectOption value="systemd_service">Systemd service</NativeSelectOption><NativeSelectOption value="systemd_timer">Systemd timer</NativeSelectOption><NativeSelectOption value="docker_container">Docker container</NativeSelectOption></NativeSelect></div>
                <div className="field"><Label>{checkType === "website" ? "URL" : checkType === "ssl" ? "Hostname" : checkType === "docker_container" ? "Container name" : "Unit name"}</Label><Input value={checkTarget} onChange={(e) => setCheckTarget(e.target.value)} placeholder={checkType === "website" ? "https://example.com/health" : checkType === "ssl" ? "example.com" : "nginx.service"} required /></div>
                {checkType !== "website" && checkType !== "ssl" && <div className="field"><Label>Server</Label><NativeSelect value={checkServerId} onChange={(e) => setCheckServerId(e.target.value)} required><NativeSelectOption value="">Select a server</NativeSelectOption>{servers.filter((s) => s.id).map((s) => <NativeSelectOption value={s.id} key={s.id}>{s.name}</NativeSelectOption>)}</NativeSelect></div>}
                <Label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
                  <Checkbox checked={checkIsPublic} onCheckedChange={(checked) => setCheckIsPublic(checked === true)} />
                  Show on public status page
                </Label>
                {checkType === "website" && (
                  <>
                    <Button type="button" variant="ghost" size="sm" style={{ alignSelf: "flex-start" }} onClick={() => setShowAdvanced((v) => !v)}>{showAdvanced ? "Hide advanced options" : "Advanced options (method, headers, auth, keyword…)"}</Button>
                    {showAdvanced && <WebsiteAdvancedFields options={checkWebsiteOptions} onChange={setCheckWebsiteOptions} />}
                  </>
                )}
                {formError && <p style={{ color: "var(--critical-text)", fontSize: 12, margin: 0 }}>{formError}</p>}
              </div>
              <div className="modal-foot"><Button type="button" variant="ghost" onClick={() => setShowForm(false)}>Cancel</Button><Button variant="primary" type="submit">Create check</Button></div>
            </form>
          </DialogContent>
        </Dialog>
      )}

      {editTarget && (
        <Dialog open onOpenChange={(open) => { if (!open) setEditTarget(null); }}>
          <DialogContent variant="Sutra" asChild aria-describedby={undefined}>
            <form className="modal" style={{ maxWidth: 560 }} onSubmit={submitEdit}>
              <div className="modal-head"><DialogTitle variant="Sutra">Edit check</DialogTitle><Button type="button" variant="icon" aria-label="Close" onClick={() => setEditTarget(null)}><IconX /></Button></div>
              <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div className="field"><Label>Name</Label><Input value={editName} onChange={(e) => setEditName(e.target.value)} required /></div>
                {targetKeyFor(editTarget.checkType) && (
                  <div className="field">
                    <Label>{editTarget.checkType === "website" ? "URL" : editTarget.checkType === "ssl" ? "Hostname" : editTarget.checkType === "docker_container" ? "Container name" : "Unit name"}</Label>
                    <Input value={editTargetValue} onChange={(e) => setEditTargetValue(e.target.value)} required />
                  </div>
                )}
                <div className="form-grid-3">
                  <div className="field"><Label>Interval (s)</Label><Input type="number" min={5} value={editIntervalSec} onChange={(e) => setEditIntervalSec(Number(e.target.value))} required /></div>
                  <div className="field"><Label>Fails to alert</Label><Input type="number" min={1} value={editFailureThreshold} onChange={(e) => setEditFailureThreshold(Number(e.target.value))} required /></div>
                  <div className="field"><Label>Successes to recover</Label><Input type="number" min={1} value={editRecoveryThreshold} onChange={(e) => setEditRecoveryThreshold(Number(e.target.value))} required /></div>
                </div>
                <Label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
                  <Checkbox checked={editEnabled} onCheckedChange={(checked) => setEditEnabled(checked === true)} />
                  Enabled
                </Label>
                <Label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
                  <Checkbox checked={editIsPublic} onCheckedChange={(checked) => setEditIsPublic(checked === true)} />
                  Show on public status page
                </Label>
                {editTarget.checkType === "website" && (
                  <>
                    <Button type="button" variant="ghost" size="sm" style={{ alignSelf: "flex-start" }} onClick={() => setEditShowAdvanced((v) => !v)}>{editShowAdvanced ? "Hide advanced options" : "Advanced options (method, headers, auth, keyword…)"}</Button>
                    {editShowAdvanced && <WebsiteAdvancedFields options={editWebsiteOptions} onChange={setEditWebsiteOptions} authConfigured={Boolean(editTarget.config.authConfigured)} />}
                  </>
                )}
                {editError && <p style={{ color: "var(--critical-text)", fontSize: 12, margin: 0 }}>{editError}</p>}
              </div>
              <div className="modal-foot"><Button type="button" variant="ghost" onClick={() => setEditTarget(null)}>Cancel</Button><Button variant="primary" type="submit">Save changes</Button></div>
            </form>
          </DialogContent>
        </Dialog>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Remove Check"
        description={<>Are you sure you want to remove <strong>{deleteTarget?.name}</strong>? This stops monitoring it and archives its history.</>}
        confirmLabel="Remove check"
        confirmVariant="danger"
        onConfirm={confirmDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}
