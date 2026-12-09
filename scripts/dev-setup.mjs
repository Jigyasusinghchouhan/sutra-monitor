#!/usr/bin/env node
// One-command local setup:  node scripts/dev-setup.mjs
// Starts a local Postgres (docker-compose.dev.yml), writes .env.local if missing, runs migrations, optionally seeds demo data.
// Local only. Never touches a non-localhost database. Pass --seed to load demo data, --no-docker if you run your own Postgres on :5432.
import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const run = (cmd, env = {}) => execSync(cmd, { stdio: "inherit", env: { ...process.env, ...env } });
const url = "postgres://postgres:sutra_local_pw@127.0.0.1:5432/sutra_monitor";

if (!args.includes("--no-docker")) run("docker compose -f docker-compose.dev.yml up -d --wait");

if (!existsSync(".env.local")) {
  writeFileSync(".env.local", [
    `DATABASE_URL=${url}`, "DATABASE_SSL=disable",
    `MONITOR_ENCRYPTION_KEY=${randomBytes(32).toString("hex")}`,
    "NEXT_PUBLIC_APP_URL=http://localhost:3000", "MONITOR_ENV_NAME=local",
    `MONITOR_BOOTSTRAP_TOKEN=${randomBytes(18).toString("hex")}`,
    "MONITOR_ALLOWED_EMAIL_DOMAIN=local.test", "",
  ].join("\n"), { mode: 0o600 });
  console.log("wrote .env.local (local-only values)");
}

run("node scripts/migrate.mjs", { DATABASE_URL: url, DATABASE_SSL: "disable" });
if (args.includes("--seed")) run("node scripts/seed-demo-data.mjs", { DATABASE_URL: url, DATABASE_SSL: "disable" });
console.log("\nReady. Run: npm run dev   (worker: npm run worker:build && node --env-file=.env.local apps/worker/dist/index.js)");
console.log("Create the first admin: POST /api/auth/bootstrap with header x-bootstrap-token from .env.local");
