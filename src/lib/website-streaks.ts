import tls from "node:tls";
import type { Pool, PoolClient } from "pg";
import { db } from "@/lib/db";

type Queryable = Pick<Pool | PoolClient, "query">;

export type SslCertificateInfo = {
  validTo: string | null;
  daysRemaining: number | null;
  issuer: string | null;
  expired: boolean;
  expiringSoon: boolean;
  authorized: boolean;
  authorizationError: string | null;
};

export type WebsiteStreakInfo = {
  status: "ok" | "fail" | "unknown";
  since: string | null;
};

export type WebsiteStreaksResponse = {
  streaks: Record<string, WebsiteStreakInfo>;
  ssl: Record<string, SslCertificateInfo>;
};

// Global in-memory cache for SSL probe results (TTL: 1 hour)
const sslCache = new Map<string, { data: SslCertificateInfo; expiresAt: number }>();
const SSL_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

export function probeHostSsl(hostname: string, port = 443): Promise<SslCertificateInfo> {
  const cacheKey = `${hostname}:${port}`;
  const hit = sslCache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) {
    return Promise.resolve(hit.data);
  }

  return new Promise((resolve) => {
    let resolved = false;
    const finish = (info: SslCertificateInfo) => {
      if (resolved) return;
      resolved = true;
      sslCache.set(cacheKey, { data: info, expiresAt: Date.now() + SSL_CACHE_TTL_MS });
      resolve(info);
    };

    try {
      const socket = tls.connect(
        {
          host: hostname,
          port,
          servername: hostname,
          timeout: 4000,
          rejectUnauthorized: false,
        },
        () => {
          const cert = socket.getPeerCertificate();
          const authorized = socket.authorized;
          const authorizationError = socket.authorizationError?.message ?? null;
          socket.destroy();

          if (!cert || !cert.valid_to) {
            finish({
              validTo: null,
              daysRemaining: null,
              issuer: null,
              expired: true,
              expiringSoon: false,
              authorized: false,
              authorizationError: "No certificate presented",
            });
            return;
          }

          const validToDate = new Date(cert.valid_to);
          const daysRemaining = Math.floor((validToDate.getTime() - Date.now()) / (24 * 60 * 60 * 1000));
          const expired = validToDate.getTime() <= Date.now();
          const expiringSoon = daysRemaining <= 14;

          const rawIssuer = cert.issuer?.O ?? cert.issuer?.CN ?? null;
          const issuer = Array.isArray(rawIssuer) ? rawIssuer.join(", ") : (rawIssuer ?? null);

          finish({
            validTo: cert.valid_to,
            daysRemaining,
            issuer,
            expired,
            expiringSoon,
            authorized,
            authorizationError: authorized ? null : authorizationError ?? "Self-signed or untrusted certificate",
          });
        },
      );

      socket.once("error", (err) => {
        socket.destroy();
        finish({
          validTo: null,
          daysRemaining: null,
          issuer: null,
          expired: false,
          expiringSoon: false,
          authorized: false,
          authorizationError: err.message,
        });
      });

      socket.once("timeout", () => {
        socket.destroy();
        finish({
          validTo: null,
          daysRemaining: null,
          issuer: null,
          expired: false,
          expiringSoon: false,
          authorized: false,
          authorizationError: "TLS connection timed out",
        });
      });
    } catch (err) {
      finish({
        validTo: null,
        daysRemaining: null,
        issuer: null,
        expired: false,
        expiringSoon: false,
        authorized: false,
        authorizationError: err instanceof Error ? err.message : "TLS probe failed",
      });
    }
  });
}

const STREAKS_SQL = `
SELECT c.id, c.name, c.created_at, c.check_type AS "checkType",
  c.config->>'url' AS url, c.config->>'hostname' AS hostname,
  c.config->>'port' AS port,
  latest.status AS "currentStatus", latest.received_at AS "lastChecked",
  latest.detail AS "latestDetail",
  open_inc.opened_at AS "downSince",
  COALESCE(last_res.resolved_at, c.created_at) AS "upSince"
FROM checks c
LEFT JOIN LATERAL (
  SELECT status, received_at, detail FROM check_results r WHERE r.check_id = c.id ORDER BY received_at DESC LIMIT 1
) latest ON true
LEFT JOIN LATERAL (
  SELECT opened_at FROM incidents WHERE check_id = c.id AND status = 'open' ORDER BY opened_at DESC LIMIT 1
) open_inc ON true
LEFT JOIN LATERAL (
  SELECT resolved_at FROM incidents WHERE check_id = c.id AND status = 'resolved' AND resolved_at IS NOT NULL ORDER BY resolved_at DESC LIMIT 1
) last_res ON true
WHERE c.check_type IN ('website', 'ssl') AND c.server_id IS NULL AND c.archived_at IS NULL AND c.enabled
ORDER BY c.name ASC;
`;

export async function fetchWebsiteStreaksAndSsl(client: Queryable = db): Promise<WebsiteStreaksResponse> {
  const result = await client.query(STREAKS_SQL);
  const rows = result.rows as Array<{
    id: string;
    name: string;
    created_at: string | Date;
    checkType: "website" | "ssl";
    url: string | null;
    hostname: string | null;
    port: string | null;
    currentStatus: "ok" | "fail" | null;
    lastChecked: string | Date | null;
    latestDetail: Record<string, unknown> | null;
    downSince: string | Date | null;
    upSince: string | Date | null;
  }>;

  const streaks: Record<string, WebsiteStreakInfo> = {};
  const ssl: Record<string, SslCertificateInfo> = {};

  const hostToProbe = new Map<string, { hostname: string; port: number; checkIds: string[] }>();

  for (const row of rows) {
    const status: "ok" | "fail" | "unknown" = row.currentStatus === "ok" ? "ok" : row.currentStatus === "fail" ? "fail" : "unknown";
    let since: string | null = null;

    if (status === "ok") {
      since = row.upSince ? new Date(row.upSince).toISOString() : new Date(row.created_at).toISOString();
    } else if (status === "fail") {
      since = row.downSince ? new Date(row.downSince).toISOString() : row.lastChecked ? new Date(row.lastChecked).toISOString() : new Date(row.created_at).toISOString();
    }

    streaks[row.id] = { status, since };

    // Check if SSL details are already present in latestDetail (for SSL checks or probe results with detail.ssl)
    const detail = row.latestDetail;
    if (detail && typeof detail === "object") {
      if (typeof detail.validTo === "string" && typeof detail.daysRemaining === "number") {
        ssl[row.id] = {
          validTo: detail.validTo,
          daysRemaining: detail.daysRemaining,
          issuer: typeof detail.issuer === "string" ? detail.issuer : null,
          expired: Boolean(detail.expired),
          expiringSoon: Boolean(detail.expiringSoon),
          authorized: detail.authorized !== false,
          authorizationError: typeof detail.authorizationError === "string" ? detail.authorizationError : null,
        };
        continue;
      }
      if (detail.ssl && typeof detail.ssl === "object") {
        const s = detail.ssl as Record<string, unknown>;
        if (typeof s.validTo === "string" && typeof s.daysRemaining === "number") {
          ssl[row.id] = {
            validTo: s.validTo,
            daysRemaining: s.daysRemaining,
            issuer: typeof s.issuer === "string" ? s.issuer : null,
            expired: Boolean(s.expired),
            expiringSoon: Boolean(s.expiringSoon),
            authorized: s.authorized !== false,
            authorizationError: typeof s.authorizationError === "string" ? s.authorizationError : null,
          };
          continue;
        }
      }
    }

    // Determine target host to probe for SSL
    let targetHost: string | null = null;
    let targetPort = 443;

    if (row.checkType === "ssl" && row.hostname) {
      targetHost = row.hostname;
      if (row.port) targetPort = Number(row.port) || 443;
    } else if (row.checkType === "website" && row.url) {
      try {
        const u = new URL(row.url);
        if (u.protocol === "https:") {
          targetHost = u.hostname;
          if (u.port) targetPort = Number(u.port) || 443;
        }
      } catch {
        // invalid URL
      }
    }

    if (targetHost) {
      const key = `${targetHost}:${targetPort}`;
      const entry = hostToProbe.get(key) ?? { hostname: targetHost, port: targetPort, checkIds: [] };
      entry.checkIds.push(row.id);
      hostToProbe.set(key, entry);
    }
  }

  // Probe distinct hosts concurrently
  if (hostToProbe.size > 0) {
    const probes = Array.from(hostToProbe.values()).map(async ({ hostname, port, checkIds }) => {
      try {
        const cert = await probeHostSsl(hostname, port);
        for (const cid of checkIds) {
          ssl[cid] = cert;
        }
      } catch {
        // skip if probe fails
      }
    });

    await Promise.allSettled(probes);
  }

  return { streaks, ssl };
}
