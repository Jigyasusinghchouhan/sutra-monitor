"use client";

import { api } from "@/lib/api-client";
import { useLiveData } from "@/lib/useLiveData";
import type { DockerDto, DockerImageDto, DockerNetworkDto, DockerVolumeDto } from "@/lib/api-types";
import { DataTable, type Column } from "@/components/DataTable";
import { StatusTag } from "@/components/Badges";
import { pct } from "@/lib/ui-format";

const dash = (v: string | number | null | undefined) => (v === null || v === undefined || v === "" ? "–" : String(v));

/**
 * Everything Docker the agent reported for ONE server: containers (including ones with no check on them, which the
 * Server Dashboard hides by default), images, networks and volumes. Read-only inventory, so nothing is hidden or filtered
 * by "monitored".
 */
export function DockerInventoryTab({ serverId, skipContainers = false }: { serverId: string; skipContainers?: boolean }) {
  const containers = useLiveData(() => api.docker(serverId), `docker-all:${serverId}`);
  const images = useLiveData(() => api.dockerImages().then((all) => all.filter((i) => i.serverId === serverId)), `docker-images:${serverId}`);
  const networks = useLiveData(() => api.dockerNetworks().then((all) => all.filter((n) => n.serverId === serverId)), `docker-networks:${serverId}`);
  const volumes = useLiveData(() => api.dockerVolumes().then((all) => all.filter((v) => v.serverId === serverId)), `docker-volumes:${serverId}`);

  const containerCols: Column<DockerDto>[] = [
    { key: "name", header: "Container", sortValue: (r) => r.name, render: (r) => <><span className="cell-title">{r.name}</span><span className="cell-sub mono">{dash(r.image)}</span></> },
    { key: "status", header: "Status", sortValue: (r) => r.status, render: (r) => <StatusTag kind="component" value={r.status} /> },
    { key: "state", header: "State", render: (r) => <span className="mono">{dash(r.rawStatus)}{r.health ? ` · ${r.health}` : ""}</span> },
    { key: "ports", header: "Ports", render: (r) => <span className="mono">{dash(r.ports)}</span> },
    { key: "cpu", header: "CPU", align: "right", sortValue: (r) => r.cpuPercent, render: (r) => pct(r.cpuPercent, 1) },
    { key: "mem", header: "Memory", align: "right", sortValue: (r) => r.memPercent, render: (r) => pct(r.memPercent, 1) },
    { key: "mon", header: "Monitored", render: (r) => (r.monitored ? <span className="muted">✔ has a check</span> : <span className="muted">not monitored</span>) },
  ];
  const imageCols: Column<DockerImageDto>[] = [
    { key: "repo", header: "Repository", sortValue: (r) => r.repository, render: (r) => <span className="cell-title mono">{r.repository}</span> },
    { key: "tag", header: "Tag", sortValue: (r) => r.tag, render: (r) => <span className="mono">{r.tag}</span> },
    { key: "size", header: "Size", render: (r) => <span className="mono">{dash(r.size)}</span> },
    { key: "created", header: "Created", render: (r) => dash(r.createdSince) },
  ];
  const networkCols: Column<DockerNetworkDto>[] = [
    { key: "name", header: "Network", sortValue: (r) => r.name, render: (r) => <span className="cell-title mono">{r.name}</span> },
    { key: "driver", header: "Driver", sortValue: (r) => r.driver ?? "", render: (r) => <span className="mono">{dash(r.driver)}</span> },
  ];
  const volumeCols: Column<DockerVolumeDto>[] = [
    { key: "name", header: "Volume", sortValue: (r) => r.name, render: (r) => <span className="cell-title mono">{r.name}</span> },
    { key: "driver", header: "Driver", render: (r) => <span className="mono">{dash(r.driver)}</span> },
    { key: "mount", header: "Mountpoint", render: (r) => <span className="mono">{dash(r.mountpoint)}</span> },
  ];

  return (
    <div className="stack">
      {!skipContainers && <DataTable title={`Containers${containers.data ? ` (${containers.data.containers.length})` : ""}`} rows={containers.data?.containers ?? null} error={containers.error} onRetry={() => void containers.reload()}
        rowKey={(r) => r.name} columns={containerCols} searchText={(r) => `${r.name} ${r.image ?? ""}`} searchPlaceholder="Search containers…" defaultSort={{ key: "name", dir: "asc" }}
        emptyTitle="No containers reported" emptyBody="Docker isn't installed on this machine, isn't running, or the agent can't reach it." storageKey={`dk-containers:${serverId}`} />}
      <DataTable title={`Images${images.data ? ` (${images.data.length})` : ""}`} rows={images.data ?? null} error={images.error} onRetry={() => void images.reload()}
        rowKey={(r) => `${r.repository}:${r.tag}`} columns={imageCols} searchText={(r) => `${r.repository} ${r.tag}`} searchPlaceholder="Search images…" defaultSort={{ key: "repo", dir: "asc" }}
        emptyTitle="No Docker images reported" emptyBody="No images were found on this machine." storageKey={`dk-images:${serverId}`} />
      <DataTable title={`Networks${networks.data ? ` (${networks.data.length})` : ""}`} rows={networks.data ?? null} error={networks.error} onRetry={() => void networks.reload()}
        rowKey={(r) => r.name} columns={networkCols} defaultSort={{ key: "name", dir: "asc" }} emptyTitle="No Docker networks reported" storageKey={`dk-networks:${serverId}`} />
      <DataTable title={`Volumes${volumes.data ? ` (${volumes.data.length})` : ""}`} rows={volumes.data ?? null} error={volumes.error} onRetry={() => void volumes.reload()}
        rowKey={(r) => r.name} columns={volumeCols} defaultSort={{ key: "name", dir: "asc" }} emptyTitle="No Docker volumes reported" storageKey={`dk-volumes:${serverId}`} />
    </div>
  );
}
