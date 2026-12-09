// Fleet-wide Docker inventory routes (GET /api/docker/{images,networks,volumes}). These are the only
// endpoints in the API that return their payload directly (no { success, data, message } envelope) —
// see the comment above DockerImageDto/DockerNetworkDto/DockerVolumeDto in src/lib/api-types.ts.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hasDb, makePool, reset } from "./helpers";

const { getCurrentAdmin } = vi.hoisted(() => ({ getCurrentAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentAdmin }));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

const pool = hasDb ? makePool() : (null as never);
afterAll(async () => { await pool?.end(); });

const admin = { id: "00000000-0000-4000-8000-0000000000da", email: "docker@x", role: "admin", mustChangePassword: false };
const viewer = { id: "00000000-0000-4000-8000-0000000000dv", email: "docker-v@x", role: "viewer", mustChangePassword: false };

async function mkServer(name: string) {
  const r = await pool.query(
    `INSERT INTO servers (hostname, display_name, status, enrolled_at, environment) VALUES ($1, $2, 'active', now(), 'aws') RETURNING id`,
    [`${name}.internal`, name],
  );
  return r.rows[0].id as string;
}

describe.skipIf(!hasDb)("fleet-wide docker inventory (real Postgres)", () => {
  beforeEach(async () => {
    await reset(pool);
    await pool.query("INSERT INTO admins (id, email, password_hash) VALUES ($1, 'docker@x', 'x:y') ON CONFLICT DO NOTHING", [admin.id]);
    getCurrentAdmin.mockReset(); getCurrentAdmin.mockResolvedValue(admin);
  });

  it("GET /api/docker/images: DockerImageDto shape, ordered by server/repository/tag; revoked servers excluded", async () => {
    const web = await mkServer("web-1");
    const api = await mkServer("api-1");
    const revoked = await mkServer("gone");
    await pool.query("UPDATE servers SET revoked_at = now() WHERE id = $1", [revoked]);
    await pool.query(
      `INSERT INTO server_docker_images (server_id, repository, tag, size, created_since) VALUES
        ($1, 'nginx', 'latest', '142MB', '3 weeks ago'), ($2, 'app', '1.2.0', '88.4MB', '2 days ago'), ($3, 'leftover', 'old', '10MB', '1 year ago')`,
      [web, api, revoked],
    );
    const { GET } = await import("../../src/app/api/docker/images/route");
    const body = await (await GET()).json() as { images: unknown[] };
    expect(body.images).toEqual([
      { serverId: api, serverName: "api-1", repository: "app", tag: "1.2.0", size: "88.4MB", createdSince: "2 days ago" },
      { serverId: web, serverName: "web-1", repository: "nginx", tag: "latest", size: "142MB", createdSince: "3 weeks ago" },
    ]);
  });

  it("GET /api/docker/networks: DockerNetworkDto shape", async () => {
    const web = await mkServer("web-2");
    await pool.query(`INSERT INTO server_docker_networks (server_id, name, driver) VALUES ($1, 'bridge', 'bridge'), ($1, 'app_net', 'overlay')`, [web]);
    const { GET } = await import("../../src/app/api/docker/networks/route");
    const body = await (await GET()).json() as { networks: unknown[] };
    expect(body.networks).toEqual([
      { serverId: web, serverName: "web-2", name: "app_net", driver: "overlay" },
      { serverId: web, serverName: "web-2", name: "bridge", driver: "bridge" },
    ]);
  });

  it("GET /api/docker/volumes: DockerVolumeDto shape", async () => {
    const web = await mkServer("web-3");
    await pool.query(`INSERT INTO server_docker_volumes (server_id, name, driver, mountpoint) VALUES ($1, 'pgdata', 'local', '/var/lib/docker/volumes/pgdata/_data')`, [web]);
    const { GET } = await import("../../src/app/api/docker/volumes/route");
    const body = await (await GET()).json() as { volumes: unknown[] };
    expect(body.volumes).toEqual([
      { serverId: web, serverName: "web-3", name: "pgdata", driver: "local", mountpoint: "/var/lib/docker/volumes/pgdata/_data" },
    ]);
  });

  it("role gating: viewer (monitoring:read) can read all three; unauthenticated gets 401 with no body leak", async () => {
    getCurrentAdmin.mockResolvedValue(viewer);
    const { GET: images } = await import("../../src/app/api/docker/images/route");
    const { GET: networks } = await import("../../src/app/api/docker/networks/route");
    const { GET: volumes } = await import("../../src/app/api/docker/volumes/route");
    expect((await images()).status).toBe(200);
    expect((await networks()).status).toBe(200);
    expect((await volumes()).status).toBe(200);

    getCurrentAdmin.mockResolvedValue(null);
    const resImages = await images(); const resNetworks = await networks(); const resVolumes = await volumes();
    expect(resImages.status).toBe(401); expect(resNetworks.status).toBe(401); expect(resVolumes.status).toBe(401);
    expect(await resImages.json()).toEqual({ error: "Unauthorized" });
  });
});
