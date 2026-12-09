"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ServerDto } from "@/lib/api-types";
import { api, type ServerCreateBody } from "@/lib/api-client";
import { useLiveData } from "@/lib/useLiveData";
import { DataTable, type Column, type FilterDef } from "@/components/DataTable";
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
  const [enrollment, setEnrollment] = useState<{ serverName: string; token: string; expiresAt: string } | null>(null);
  const [notice, setNotice] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const [serverToRemove, setServerToRemove] = useState<ServerDto | null>(null);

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

  async function enroll(server: Pick<ServerDto, "id" | "name">) {
    try {
      const t = await api.createEnrollment(server.id);
      setEnrollment({ serverName: server.name, token: t.token, expiresAt: t.expiresAt });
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

      <DataTable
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
      />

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
