"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { OS_PICKER_FAMILIES, OS_FAMILY_EMOJI, OS_FAMILY_SHORT, type OsFamily } from "@/lib/os-family";
import { heartbeatAgeLabel } from "@/lib/status";
import type { ServerDto } from "@/lib/api-types";
import { api, type ServerCreateBody } from "@/lib/api-client";
import { useLiveData } from "@/lib/useLiveData";
import { DataTable, type Column, type FilterDef } from "@/components/DataTable";
import { OsBadge } from "@/components/OsBadge";
import { HostingTag, StatusTag, statusOptions } from "@/components/Badges";
import { EnrollmentModal } from "@/components/EnrollmentModal";
import { Modal } from "@/components/Modal";
import { ServerFields, serverFormFrom, type ServerFormValues } from "@/components/ServerForm";
import { IconPlus, IconServer } from "@/components/icons";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { StatCard } from "@/components/StatCard";

export function ServerManagementSection() {
  const router = useRouter();
  const { data, error, reload } = useLiveData(() => api.servers(), "servers-config");
  const [form, setForm] = useState<{ mode: "add" } | { mode: "edit"; server: ServerDto } | null>(null);
  const [values, setValues] = useState<ServerFormValues>(serverFormFrom());
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [enrollment, setEnrollment] = useState<{ serverName: string; expiresAt: string; osFamily: OsFamily | null; hostname: string; token: string | null } | null>(null);
  const [notice, setNotice] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const [serverToRemove, setServerToRemove] = useState<ServerDto | null>(null);
  const [view, setView] = useState<"cards" | "table">("cards");
  const [osFilter, setOsFilter] = useState<OsFamily | "all" | "unset">("all");
  const [query, setQuery] = useState("");

  function openAdd() {
    setValues(serverFormFrom());
    setFormError("");
    setForm({ mode: "add" });
  }

  function openEdit(server: ServerDto) {
    setValues(serverFormFrom(server));
    setFormError("");
    setForm({ mode: "edit", server });
  }

  async function enroll(server: Pick<ServerDto, "id" | "name" | "osFamily" | "hostLabel">) {
    if ((server.osFamily as string | null) === "network") {
      // Network devices run no agent: skip the token and go straight to adding checks.
      setEnrollment({ serverName: server.name, token: null, expiresAt: "", osFamily: server.osFamily, hostname: server.hostLabel });
      return;
    }
    try {
      const t = await api.createEnrollment(server.id);
      setEnrollment({ serverName: server.name, token: t.token, expiresAt: t.expiresAt, osFamily: server.osFamily, hostname: server.hostLabel });
    } catch (e) {
      setNotice({ tone: "critical", text: e instanceof Error ? e.message : "Could not create enrollment token." });
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    setSaving(true);
    setFormError("");
    const aws = values.hosting === "aws";
    try {
      if (form.mode === "add") {
        const body: ServerCreateBody = {
          displayName: values.displayName.trim(),
          hostname: values.hostname.trim(),
          hosting: values.hosting,
          ...(values.osFamily ? { osFamily: values.osFamily } : {}),
          ...(aws ? { awsInstanceId: values.awsInstanceId.trim() || undefined, awsRegion: values.awsRegion.trim() || undefined } : {}),
        };
        const created = await api.createServer(body);
        setForm(null);
        await reload();
        await enroll(created);
      } else {
        await api.updateConfiguration(form.server.id, {
          displayName: values.displayName.trim(),
          hostname: values.hostname.trim(),
          environment: values.hosting,
          osFamily: values.osFamily || null,
          awsInstanceId: aws ? values.awsInstanceId.trim() || null : null,
          awsRegion: aws ? values.awsRegion.trim() || null : null,
        });
        setForm(null);
        setNotice({ tone: "good", text: `Saved ${values.displayName}.` });
        await reload();
      }
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setSaving(false);
    }
  }

  async function performRemoveServer() {
    if (!serverToRemove) return;
    try {
      await api.deleteServer(serverToRemove.id);
      setNotice({ tone: "good", text: `Removed ${serverToRemove.name}.` });
      await reload();
    } catch (e) {
      setNotice({ tone: "critical", text: e instanceof Error ? e.message : "Could not remove server." });
    }
  }

  const awsCount = data?.filter((s) => s.environment === "aws").length ?? 0;
  const onPremCount = data ? data.length - awsCount : 0;
  const onlineCount = data?.filter((s) => s.agentStatus === "connected").length ?? 0;
  const pendingCount = data?.filter((s) => s.agentStatus === "pending").length ?? 0;

  const osCounts = new Map<string, number>();
  for (const s of data ?? []) osCounts.set(s.osFamily ?? "unset", (osCounts.get(s.osFamily ?? "unset") ?? 0) + 1);
  const needle = query.trim().toLowerCase();
  const visible = (data ?? []).filter((s) =>
    (osFilter === "all" || (s.osFamily ?? "unset") === osFilter) &&
    (!needle || `${s.name} ${s.hostLabel} ${s.awsInstanceId ?? ""}`.toLowerCase().includes(needle)));
  const chip = (active: boolean): React.CSSProperties => ({
    display: "inline-flex", alignItems: "center", gap: 6, padding: "6px 12px", borderRadius: 999, fontSize: 12.5, fontWeight: 600, cursor: "pointer",
    border: `1px solid ${active ? "var(--accent)" : "var(--border-strong)"}`, background: active ? "var(--accent-wash)" : "var(--surface-1)", color: active ? "var(--accent)" : "var(--text-secondary)",
  });

  const columns: Column<ServerDto>[] = [
    {
      key: "name",
      header: "Server",
      sortValue: (r) => r.name,
      render: (r) => (
        <>
          <Link href={`/servers/${r.id}`} className="link-accent cell-title">
            {r.name}
          </Link>
          <span className="cell-sub mono">{r.hostLabel}</span>
        </>
      ),
    },
    {
      key: "hosting",
      header: "Hosting",
      sortValue: (r) => r.environment,
      render: (r) => <HostingTag value={r.environment} />,
    },
    {
      key: "os",
      header: "OS",
      sortValue: (r) => r.osFamily ?? "",
      render: (r) => <OsBadge value={r.osFamily} />,
    },
    {
      key: "aws",
      header: "AWS instance / region",
      render: (r) =>
        r.environment === "aws" ? (
          <span className="mono">
            {r.awsInstanceId ?? "–"}
            <span className="cell-sub">{r.awsRegion ?? "–"}</span>
          </span>
        ) : (
          <span className="muted">–</span>
        ),
    },
    {
      key: "agent",
      header: "Agent",
      sortValue: (r) => r.agentStatus,
      render: (r) => <StatusTag kind="agent" value={r.agentStatus} />,
    },
    {
      key: "actions",
      header: "Actions",
      align: "right",
      render: (r) => (
        <span className="cell-actions" onClick={(e) => e.stopPropagation()}>
          <Button variant="secondary" size="sm" onClick={() => void enroll(r)}>
            Enrollment token
          </Button>
          <Button variant="secondary" size="sm" onClick={() => openEdit(r)}>
            Edit
          </Button>
          <Button variant="danger" size="sm" onClick={() => setServerToRemove(r)}>
            Remove
          </Button>
        </span>
      ),
    },
  ];

  const filters: FilterDef<ServerDto>[] = [
    {
      type: "select",
      key: "hosting",
      label: "Hosting",
      options: [
        { value: "aws", label: "AWS" },
        { value: "on_prem", label: "On-Prem" },
      ],
      match: (r, v) => r.environment === v,
    },
    {
      type: "select",
      key: "agent",
      label: "Agent",
      options: statusOptions("agent"),
      match: (r, v) => r.agentStatus === v,
    },
  ];

  return (
    <div className="stack">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h2 style={{ fontSize: 16, margin: 0, fontWeight: 700 }}>Server Management</h2>
          <p style={{ margin: "4px 0 0", color: "var(--text-faint)", fontSize: 12.5 }}>
            Monitored hosts, hosting environments, agent enrollment tokens, and connectivity state.
          </p>
        </div>
        <div className="page-actions">
          <Button variant="primary" onClick={openAdd}>
            <IconPlus className="icon-svg" style={{ height: 13, width: 13 }} />
            Add server
          </Button>
        </div>
      </div>

      <div className="stat-grid dense" style={{ marginBottom: 0 }}>
        <StatCard label="Total Servers" value={data?.length ?? "–"} tone="info" />
        <StatCard label="AWS Instances" value={data ? awsCount : "–"} tone="info" />
        <StatCard label="On-Premises" value={data ? onPremCount : "–"} tone="unknown" />
        <StatCard label="Agents Online" value={data ? onlineCount : "–"} tone={onlineCount > 0 ? "good" : "unknown"} />
        <StatCard label="Pending Enrollment" value={data ? pendingCount : "–"} tone={pendingCount > 0 ? "warning" : "good"} />
      </div>

      {notice && (
        <div className={`banner banner-${notice.tone}`} role="status">
          {notice.text}
          <Button variant="ghost" size="sm" style={{ marginLeft: "auto" }} onClick={() => setNotice(null)}>
            Dismiss
          </Button>
        </div>
      )}

      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <button type="button" style={chip(osFilter === "all")} onClick={() => setOsFilter("all")} aria-pressed={osFilter === "all"}>All <span className="muted">{data?.length ?? 0}</span></button>
        {OS_PICKER_FAMILIES.map((o) => (
          <button key={o} type="button" style={chip(osFilter === o)} onClick={() => setOsFilter(o)} aria-pressed={osFilter === o}>
            <span aria-hidden="true">{OS_FAMILY_EMOJI[o]}</span>{OS_FAMILY_SHORT[o]} <span className="muted">{osCounts.get(o) ?? 0}</span>
          </button>
        ))}
        {(osCounts.get("unset") ?? 0) > 0 && (
          <button type="button" style={chip(osFilter === "unset")} onClick={() => setOsFilter("unset")} aria-pressed={osFilter === "unset"}>❔ Not set <span className="muted">{osCounts.get("unset")}</span></button>
        )}
        <span style={{ marginLeft: "auto", display: "inline-flex", gap: 8, alignItems: "center" }}>
          {view === "cards" && (
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search servers…" aria-label="Search servers"
              style={{ height: 32, padding: "0 10px", borderRadius: "var(--radius)", border: "1px solid var(--border-strong)", background: "var(--surface-1)", fontSize: 12.5, minWidth: 190 }} />
          )}
          <span role="group" aria-label="View" style={{ display: "inline-flex", border: "1px solid var(--border-strong)", borderRadius: "var(--radius)", overflow: "hidden" }}>
            {(["cards", "table"] as const).map((v) => (
              <button key={v} type="button" onClick={() => setView(v)} aria-pressed={view === v}
                style={{ padding: "6px 12px", fontSize: 12.5, fontWeight: 600, cursor: "pointer", border: 0, background: view === v ? "var(--accent)" : "var(--surface-1)", color: view === v ? "var(--text-on-accent)" : "var(--text-secondary)" }}>
                {v === "cards" ? "▦ Cards" : "☰ Table"}
              </button>
            ))}
          </span>
        </span>
      </div>

      {view === "cards" && (
        data === null || data === undefined ? (
          <p className="muted" role="status">{error ? "Could not load servers." : "Loading servers…"}</p>
        ) : visible.length === 0 ? (
          <div className="panel" style={{ padding: 32, textAlign: "center" }}>
            <div aria-hidden="true" style={{ fontSize: 40 }}>🖥️</div>
            <h3 style={{ margin: "8px 0 4px" }}>{data.length === 0 ? "No servers configured yet" : "No servers match"}</h3>
            <p className="muted" style={{ margin: "0 0 14px" }}>{data.length === 0 ? "Add your first server to generate an agent enrollment token and install command." : "No server matches the current OS filter or search."}</p>
            <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
              {data.length > 0 && <Button variant="secondary" onClick={() => { setOsFilter("all"); setQuery(""); }}>Clear filters</Button>}
              <Button variant="primary" onClick={openAdd}>{data.length === 0 ? "Add your first server" : "Add server"}</Button>
            </div>
          </div>
        ) : (
          <div style={{ display: "grid", gap: 14, gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 300px), 1fr))" }}>
            {visible.map((r) => (
              <article key={r.id} style={{ display: "grid", gap: 12, padding: 16, background: "var(--surface-1)", border: "1px solid var(--border)", borderRadius: "var(--radius-lg)", boxShadow: "var(--shadow-card)", alignContent: "start" }}>
                <header style={{ display: "flex", gap: 12, alignItems: "center" }}>
                  <span aria-hidden="true" title={r.osFamily ? OS_FAMILY_SHORT[r.osFamily] : "OS not set"} style={{ flex: "none", width: 46, height: 46, display: "grid", placeItems: "center", fontSize: 24, borderRadius: 12, background: "var(--accent-wash)", border: "1px solid var(--accent-border)" }}>
                    {r.osFamily ? OS_FAMILY_EMOJI[r.osFamily] : "🖥️"}
                  </span>
                  <span style={{ minWidth: 0, display: "grid" }}>
                    <Link href={`/servers/${r.id}`} className="link-accent" style={{ fontWeight: 700, fontSize: 14.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.name}</Link>
                    <span className="mono muted" style={{ fontSize: 11.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.hostLabel}</span>
                  </span>
                  <span style={{ marginLeft: "auto", flex: "none" }}><StatusTag kind="agent" value={r.agentStatus} /></span>
                </header>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                  <OsBadge value={r.osFamily} />
                  <HostingTag value={r.environment} />
                  <span className="muted" style={{ fontSize: 11.5, marginLeft: "auto" }}>♥ {heartbeatAgeLabel(r.heartbeatAgeSec)}</span>
                </div>
                {r.environment === "aws" && (
                  <div className="mono muted" style={{ fontSize: 11.5 }}>☁️ {r.awsInstanceId ?? "–"} · {r.awsRegion ?? "–"}</div>
                )}
                <footer style={{ display: "flex", gap: 6, flexWrap: "wrap", paddingTop: 10, borderTop: "1px solid var(--hairline)" }}>
                  <Button variant="secondary" size="sm" onClick={() => void enroll(r)}>{(r.osFamily as string | null) === "network" ? "📡 Add checks" : "🔑 Token"}</Button>
                  <Button variant="secondary" size="sm" onClick={() => openEdit(r)}>✏️ Edit</Button>
                  <Button variant="danger" size="sm" style={{ marginLeft: "auto" }} onClick={() => setServerToRemove(r)}>Remove</Button>
                </footer>
              </article>
            ))}
          </div>
        )
      )}

      {view === "table" && <DataTable
        title="Configured Servers"
        rows={data}
        error={error}
        onRetry={() => void reload()}
        rowKey={(r) => r.id}
        columns={columns}
        filters={filters}
        searchText={(r) => `${r.name} ${r.hostLabel} ${r.awsInstanceId ?? ""}`}
        searchPlaceholder="Search servers by name, IP, instance ID…"
        defaultSort={{ key: "name", dir: "asc" }}
        onRowClick={(r) => router.push(`/servers/${r.id}`)}
        emptyIcon={<IconServer className="icon-svg" />}
        emptyTitle="No servers configured yet"
        emptyBody="Add your first server to generate an agent enrollment token and command."
        storageKey="servers-config"
        headerActions={
          <Button variant="primary" size="sm" onClick={openAdd}>
            <IconPlus className="icon-svg" style={{ height: 12, width: 12 }} />
            Add server
          </Button>
        }
      />}

      {form && (
        <Modal
          title={form.mode === "add" ? "Add server" : `Edit ${form.server.name}`}
          onClose={() => setForm(null)}
          onSubmit={submit}
          footer={
            <>
              <Button type="button" variant="ghost" onClick={() => setForm(null)}>
                Cancel
              </Button>
              <Button variant="primary" type="submit" disabled={saving}>
                {saving ? "Saving…" : form.mode === "add" ? "Create server" : "Save changes"}
              </Button>
            </>
          }
        >
          <ServerFields values={values} onChange={setValues} />
          {form.mode === "add" && (
            <p className="muted" style={{ fontSize: 11.5, margin: 0 }}>
              An enrollment token and curl command for the agent will be shown immediately after creation.
            </p>
          )}
          {formError && (
            <p role="alert" style={{ color: "var(--critical-text)", fontSize: 12, margin: 0 }}>
              {formError}
            </p>
          )}
        </Modal>
      )}

      {enrollment && <EnrollmentModal {...enrollment} onClose={() => setEnrollment(null)} />}

      <ConfirmDialog
        open={Boolean(serverToRemove)}
        title="Remove Server"
        description={
          <span>
            Remove <strong>&ldquo;{serverToRemove?.name}&rdquo;</strong>? This stops monitoring it and archives all of its checks and metrics.
          </span>
        }
        confirmLabel="Remove Server"
        confirmVariant="danger"
        onConfirm={performRemoveServer}
        onClose={() => setServerToRemove(null)}
      />
    </div>
  );
}
