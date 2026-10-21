import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Pool } from "pg";

const globalForDb = globalThis as unknown as { monitorPool?: Pool };

/** RDS presents a cert chained to Amazon's own CA, not a public one — the global bundle (works
 * across every region) lets us verify it instead of running with rejectUnauthorized: false. Falls
 * back to the old permissive mode if the bundle isn't present (e.g. a local dev checkout that
 * hasn't pulled certs/) rather than refusing to start. */
function loadDatabaseSsl() {
  try {
    const ca = readFileSync(join(process.cwd(), "certs/rds-global-bundle.pem"), "utf8");
    return { ca, rejectUnauthorized: true };
  } catch {
    // Never silently downgrade to unverified TLS in production: that would make a MITM on the DB link invisible.
    if (process.env.NODE_ENV === "production" && process.env.DB_ALLOW_UNVERIFIED_TLS !== "true") {
      throw new Error("certs/rds-global-bundle.pem is missing: refusing to connect to the database without verifying its certificate (set DB_ALLOW_UNVERIFIED_TLS=true to override knowingly).");
    }
    console.warn("certs/rds-global-bundle.pem not found — using rejectUnauthorized: false for the DB connection (non-production only)");
    return { rejectUnauthorized: false };
  }
}

export const db = globalForDb.monitorPool ?? new Pool({
  ...(process.env.DATABASE_URL
    ? { connectionString: process.env.DATABASE_URL }
    : {
        host: process.env.DB_HOST,
        port: Number(process.env.DB_PORT ?? 5432),
        user: process.env.DB_USERNAME,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_DATABASE,
        ssl: loadDatabaseSsl(),
      }),
  max: Number(process.env.DB_MAX_CONNECTION ?? 5),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
  // A runaway query must not pin one of the few pooled connections (and with it the whole API).
  statement_timeout: Number(process.env.DB_STATEMENT_TIMEOUT_MS ?? 15_000),
  idle_in_transaction_session_timeout: 30_000,
  application_name: "monitor-web",
});

// An idle client erroring (RDS failover, network blip) emits 'error'; unhandled, it crashes the process.
db.on("error", (error) => console.error("postgres pool error", error.message));

if (process.env.NODE_ENV !== "production") {
  globalForDb.monitorPool = db;
}
