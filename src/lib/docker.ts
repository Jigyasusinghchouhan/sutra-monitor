import { db } from "@/lib/db";

export type DockerContainer = {
  serverId: string;
  serverName: string;
  containerId: string | null;
  name: string;
  image: string | null;
  status: string | null;
  ports: string | null;
  health: string | null;
  cpuPercent: number | null;
  memPercent: number | null;
  restartCount: number | null;
  updatedAt: string;
};

export async function fetchDockerContainers(): Promise<DockerContainer[]> {
  const result = await db.query(`
    SELECT dc.server_id AS "serverId", s.display_name AS "serverName", dc.container_id AS "containerId",
      dc.name, dc.image, dc.status, dc.ports, dc.health,
      dc.cpu_percent::float8 AS "cpuPercent", dc.mem_percent::float8 AS "memPercent", dc.restart_count AS "restartCount",
      dc.updated_at AS "updatedAt"
    FROM server_docker_containers dc
    JOIN servers s ON s.id = dc.server_id
    WHERE s.revoked_at IS NULL
    ORDER BY s.display_name, dc.name
  `);
  return result.rows;
}

export type DockerImage = { serverId: string; serverName: string; repository: string; tag: string; size: string | null; createdSince: string | null };

export async function fetchDockerImages(): Promise<DockerImage[]> {
  const result = await db.query(`
    SELECT di.server_id AS "serverId", s.display_name AS "serverName", di.repository, di.tag, di.size, di.created_since AS "createdSince"
    FROM server_docker_images di
    JOIN servers s ON s.id = di.server_id
    WHERE s.revoked_at IS NULL
    ORDER BY s.display_name, di.repository, di.tag
  `);
  return result.rows;
}

export type DockerNetwork = { serverId: string; serverName: string; name: string; driver: string | null };

export async function fetchDockerNetworks(): Promise<DockerNetwork[]> {
  const result = await db.query(`
    SELECT dn.server_id AS "serverId", s.display_name AS "serverName", dn.name, dn.driver
    FROM server_docker_networks dn
    JOIN servers s ON s.id = dn.server_id
    WHERE s.revoked_at IS NULL
    ORDER BY s.display_name, dn.name
  `);
  return result.rows;
}

export type DockerVolume = { serverId: string; serverName: string; name: string; driver: string | null; mountpoint: string | null };

export async function fetchDockerVolumes(): Promise<DockerVolume[]> {
  const result = await db.query(`
    SELECT dv.server_id AS "serverId", s.display_name AS "serverName", dv.name, dv.driver, dv.mountpoint
    FROM server_docker_volumes dv
    JOIN servers s ON s.id = dv.server_id
    WHERE s.revoked_at IS NULL
    ORDER BY s.display_name, dv.name
  `);
  return result.rows;
}
