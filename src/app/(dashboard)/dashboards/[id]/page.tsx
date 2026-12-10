"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { ErrorState, Skeleton } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DashboardCanvas, type WidgetFetcher } from "@/components/dashboards/DashboardCanvas";
import { WidgetEditor } from "@/components/dashboards/WidgetEditor";
import { MAX_VARS, MAX_WIDGETS, WIDGET_LABELS, WIDGET_TYPES, defaultWidget, newWidgetId, type DashboardDefinition, type VarKind } from "@/lib/dashboards";
import { dashboardsApi, type DashboardFull, type DashboardOptions } from "@/lib/dashboards-client";
import "@/components/dashboards/dashboards.css";

export default function DashboardViewPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [dash, setDash] = useState<DashboardFull | null>(null);
  const [isOwner, setIsOwner] = useState(false);
  const [shareToken, setShareToken] = useState<string | null>(null);
  const [options, setOptions] = useState<DashboardOptions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<DashboardDefinition | null>(null);
  const [draftName, setDraftName] = useState("");
  const [editingWidget, setEditingWidget] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [newVar, setNewVar] = useState<{ name: string; kind: VarKind }>({ name: "", kind: "server" });

  const load = useCallback(async () => {
    try {
      const r = await dashboardsApi.get(id);
      setDash(r.dashboard); setIsOwner(r.isOwner); setShareToken(r.shareToken); setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : "Failed to load the dashboard."); }
  }, [id]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { dashboardsApi.options().then(setOptions).catch((e: unknown) => setError(e instanceof Error ? e.message : "Failed to load options.")); }, []);

  const definition = draft ?? dash?.definition ?? null;
  const editing = draft !== null;
  const fetcher: WidgetFetcher = useCallback(
    (widget, values, range) => dashboardsApi.widgetData(widget, definition?.vars ?? [], values, range),
    [definition?.vars],
  );
  const shareUrl = useMemo(() => shareToken && typeof window !== "undefined" ? `${window.location.origin}/shared/dashboard/${shareToken}` : null, [shareToken]);

  async function act(fn: () => Promise<void>) {
    setBusy(true); setActionError(null); setNotice(null);
    try { await fn(); } catch (e) { setActionError(e instanceof Error ? e.message : "Action failed."); } finally { setBusy(false); }
  }

  const save = () => act(async () => {
    if (!draft) return;
    await dashboardsApi.update(id, { name: draftName, definition: draft });
    setDraft(null); await load(); setNotice("Saved.");
  });
  const startEdit = () => { if (dash) { setDraft(structuredClone(dash.definition)); setDraftName(dash.name); setNotice(null); } };

  if (error && !dash) return <div className="page"><ErrorState message={error} onRetry={() => void load()} /></div>;
  if (!dash || !definition) return <div className="page"><Skeleton height={200} /></div>;

  const editedWidget = editing ? definition.widgets.find((w) => w.id === editingWidget) : undefined;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          {editing ? <Input aria-label="Dashboard name" value={draftName} maxLength={100} onChange={(e) => setDraftName(e.target.value)} style={{ fontSize: 18, fontWeight: 700, maxWidth: 420 }} /> : <h1>{dash.name}</h1>}
          {!editing && <p>{dash.description || (isOwner ? "Your dashboard" : `Shared by ${dash.ownerEmail ?? "a teammate"} (read-only)`)}</p>}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {editing ? (<>
            <Button variant="secondary" disabled={busy} onClick={() => { setDraft(null); setEditingWidget(null); }}>Cancel</Button>
            <Button variant="primary" disabled={busy || !draftName.trim()} onClick={() => void save()}>Save</Button>
          </>) : (<>
            <Button variant="secondary" disabled={busy} onClick={() => void act(async () => { const r = await dashboardsApi.duplicate(id); router.push(`/dashboards/${r.dashboard.id}`); })}>Duplicate</Button>
            {isOwner && <Button variant="secondary" onClick={startEdit}>Edit</Button>}
            {isOwner && <Button variant="danger" disabled={busy} onClick={() => setConfirmDelete(true)}>Delete</Button>}
          </>)}
        </div>
      </div>
      {actionError && <div role="alert" style={{ color: "var(--critical-text)", margin: "8px 0" }}>{actionError}</div>}
      {notice && <div role="status" style={{ color: "var(--good-text)", margin: "8px 0" }}>{notice}</div>}
      {error && <div role="alert" style={{ color: "var(--critical-text)", margin: "8px 0" }}>{error}</div>}

      {editing && (
        <div className="dash-toolbar" aria-label="Add widget">
          <strong style={{ fontSize: "var(--fs-sm)" }}>Add</strong>
          {WIDGET_TYPES.map((t) => (
            <Button key={t} variant="secondary" size="sm" disabled={definition.widgets.length >= MAX_WIDGETS} onClick={() => {
              const w = defaultWidget(t, newWidgetId(definition.widgets), definition.vars);
              setDraft({ ...definition, widgets: [...definition.widgets, w] }); setEditingWidget(w.id);
            }}>{WIDGET_LABELS[t]}</Button>
          ))}
          <span style={{ marginLeft: 12, color: "var(--text-faint)", fontSize: "var(--fs-sm)" }}>Variables:</span>
          {definition.vars.map((v) => (
            <Button key={v.name} variant="ghost" size="sm" title="Remove variable" onClick={() => setDraft({ ...definition, vars: definition.vars.filter((x) => x.name !== v.name) })}>${v.name} ({v.kind}) ×</Button>
          ))}
          {definition.vars.length < MAX_VARS && (
            <form style={{ display: "inline-flex", gap: 4 }} onSubmit={(e) => {
              e.preventDefault();
              const name = newVar.name.trim().toLowerCase();
              if (!/^[a-z][a-z0-9_]{0,15}$/.test(name) || definition.vars.some((v) => v.name === name)) { setActionError("Variable names are lowercase letters, digits and underscores, and must be unique."); return; }
              setActionError(null); setDraft({ ...definition, vars: [...definition.vars, { name, kind: newVar.kind }] }); setNewVar({ name: "", kind: newVar.kind });
            }}>
              <Input aria-label="New variable name" placeholder="name" value={newVar.name} maxLength={16} onChange={(e) => setNewVar({ ...newVar, name: e.target.value })} style={{ width: 100 }} />
              <NativeSelect aria-label="Variable kind" value={newVar.kind} onChange={(e) => setNewVar({ ...newVar, kind: e.target.value as VarKind })}>
                <NativeSelectOption value="server">server</NativeSelectOption><NativeSelectOption value="tag">tag</NativeSelectOption><NativeSelectOption value="check">check</NativeSelectOption>
              </NativeSelect>
              <Button type="submit" variant="secondary" size="sm">Add variable</Button>
            </form>
          )}
        </div>
      )}

      <DashboardCanvas definition={definition} options={options} optionsLoading={options === null} fetcher={fetcher} editing={editing}
        onChange={setDraft} onEditWidget={setEditingWidget} />
      {definition.widgets.length === 0 && <p style={{ color: "var(--text-faint)", marginTop: 12 }}>{isOwner ? "This dashboard is empty. Choose Edit, then add a widget." : "This dashboard has no widgets."}</p>}

      {isOwner && !editing && (
        <section className="panel" style={{ marginTop: 20, padding: 12 }} aria-label="Sharing">
          <h2 style={{ fontSize: "var(--fs-md)", margin: "0 0 8px" }}>Sharing</h2>
          <label style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 8 }}>
            <input type="checkbox" checked={dash.shared} disabled={busy} onChange={(e) => void act(async () => { await dashboardsApi.update(id, { shared: e.target.checked }); await load(); })} />
            Visible (read-only) to every signed-in user
          </label>
          {shareUrl ? (
            <div style={{ display: "grid", gap: 6 }}>
              <Input readOnly value={shareUrl} aria-label="Read-only share link" onFocus={(e) => e.currentTarget.select()} />
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <Button variant="secondary" size="sm" onClick={() => void navigator.clipboard.writeText(shareUrl).then(() => setNotice("Link copied."), () => setActionError("Could not copy; select the link and copy it manually."))}>Copy link</Button>
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => void act(async () => { const r = await dashboardsApi.createShare(id); setShareToken(r.token); setNotice("New link created. The old link no longer works."); })}>Regenerate</Button>
                <Button variant="danger" size="sm" disabled={busy} onClick={() => void act(async () => { await dashboardsApi.revokeShare(id); setShareToken(null); setNotice("Link revoked."); })}>Revoke link</Button>
              </div>
              <span style={{ color: "var(--text-faint)", fontSize: "var(--fs-xs)" }}>Anyone with this link can view the dashboard without signing in, including the server and check names it shows.</span>
            </div>
          ) : (
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => void act(async () => { const r = await dashboardsApi.createShare(id); setShareToken(r.token); await load(); })}>Create read-only link</Button>
          )}
        </section>
      )}

      {editedWidget && (
        <WidgetEditor key={editedWidget.id} widget={editedWidget} vars={definition.vars} options={options}
          onClose={() => setEditingWidget(null)}
          onSave={(w) => { setDraft({ ...definition, widgets: definition.widgets.map((x) => x.id === w.id ? w : x) }); setEditingWidget(null); }} />
      )}
      <ConfirmDialog open={confirmDelete} title="Delete dashboard?" description={`"${dash.name}" and its share link will be permanently deleted.`} confirmLabel="Delete"
        onClose={() => setConfirmDelete(false)}
        onConfirm={async () => { try { await dashboardsApi.remove(id); router.push("/dashboards"); } catch (e) { setActionError(e instanceof Error ? e.message : "Delete failed."); } }} />
    </div>
  );
}
