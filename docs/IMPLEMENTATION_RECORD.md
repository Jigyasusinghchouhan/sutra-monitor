# Implementation record — enterprise hardening (2026-10)

Baseline `1fccd09` → current HEAD. **All changes are committed in git; none is deployed to production yet** (see RUNBOOK §1 for the deploy order).
Verification at HEAD: `tsc` (web/worker/agent) clean, ESLint 0 errors, **317 tests** passing (unit + real-Postgres integration incl. end-to-end
agent → API → Postgres → worker → incident → notification → recovery). A built image ran read-only/cap-dropped against a scratch DB and the headers, CSRF block,
bootstrap lock, rate limit and login flow were exercised over HTTP. A second, independent 5-agent review ran afterwards; every confirmed finding was fixed or is listed under residual risk.

Backup taken before any change: `/home/ubuntu/backups/pre-hardening-20261006T100327Z.json` (0600).

## Per original finding

Status key: **Fixed** = fixed in code, tested; **deploy** column = what must happen before it is real on the host.

| Finding | Status | Change (key files) | Tests / evidence | Deploy step | Remaining risk |
|---|---|---|---|---|---|
| **C1** viewers = admins | Fixed | `src/lib/authz.ts` (roles→permissions), every route calls `authorize()`; viewer redaction of check config, run logs, audit; incident config scrubbed; `/api/aws` regions validated | `tests/rbac.test.ts` (route coverage scan incl. audit coverage, matrix, handler enforcement), `tests/db/viewer-data.test.ts` | web rebuild | Test scan is source-based; add a snapshot test for any new data-returning route |
| **C2** SSRF | Fixed | `apps/worker/src/{net-guard,safe-fetch,ssl-probe}.ts`, `src/lib/check-validation.ts`, webhook validation, notifier + test endpoint via `safeFetch`, SMTP host validated, credentials stripped on cross-origin redirects | `tests/{net-guard,safe-fetch,check-validation}.test.ts` (109), reviewer-run bypass attempts | web + worker rebuild; **existing checks on private hosts will start failing** (pre-flight #3) | `flower-report.ts` still uses plain `fetch` for operator-configured Flower URLs (not user input) |
| **C3** dead agent/host | Fixed | `incidents.ts` (`sweepServerStatuses`, `syncAgentHeartbeatChecks`, DB-clock heartbeat probe), per-server heartbeat check, revoked-server cleanup, agent posts `fail` for vanished units/containers, collector-outage system alert | `tests/db/incidents.test.ts`, `e2e.test.ts` | worker rebuild | A vanished unit stays a failing check until archived (visible, by design) |
| **C4** escalation/notifications | Fixed | Migration 031; `notifications.ts` leased state machine, skip-with-reason, backoff (~1.5 h), exhausted → alert + alternate-channel notice + UI + manual retry, `escalated_at` only on delivery, bounded concurrency/time budget, settings save re-queues "not configured" skips | `tests/db/{notifications,review1}.test.ts` | migration 031 + worker; **set the escalation webhook in Settings** | Teams Workflows returns 202 even if it rejects the card (delivery unverifiable) → dead-man + watchdog |
| **C5** `/api/status` | Fixed | cache + single-flight + per-IP limit + bounded query on rollups, no internal ids, stale-on-error | `tests/rate-limit.test.ts`, HTTP smoke (59×200 then 429) | web rebuild; migration 032 | Uptime fills in ~15 min after first rollup run |
| High: agent argument injection | Fixed | server + agent regex allow-lists, `--`, `--unit=`, two verbs only, agent cannot self-restart, 16 KB/6 KB log caps | `check-validation.test.ts`, reviewer read | agent redeploy | Agent still root (see SECURITY) |
| High: notifications dropped after ~4 min | Fixed | see C4 | notifications tests | migration 031 + worker | — |
| High: worker overlap/robustness | Fixed | self-rescheduling loops + watchdog exit, lock-loss exit, SIGTERM drain, pool/statement timeouts, per-check transaction + advisory lock, atomic incident+notifications, `SKIP LOCKED` everywhere | `incidents.test.ts` (8 concurrent evaluators → 1 incident), reviewer ran worker 406 checks/1.5 M rows: no leaks/hot loops | worker rebuild | A >10 min cycle exits and relies on Docker restart (by design) |
| High: dedup broken | Fixed | `check_result_keys` PK claimed atomically with the insert; validated ingestion; per-check scoping | `tests/db/results.test.ts` (25 concurrent identical → 1 row, cross-server poisoning, bad items) | migration 032 **before** new web | — |
| High: `check_results` scale | Fixed in code, **cutover pending** | daily partitions + DEFAULT net + stray-row repair, hourly rollups, retention by partition drop, online cutover script | cutover run on 2 M synthetic rows incl. concurrent inserts (reviewer), CI step | **run `scripts/partition-check-results.mjs` before deploying the worker** | Legacy table (~840 MB) kept until you drop it |
| High: network exposure | Fixed in repo, **not live** | compose binds `127.0.0.1:3000`; `deploy/nginx/*` (TLS 1.2/1.3, HSTS, limits, rate limits, XFF set); app security headers; CSRF proxy | nginx `-t` of the new config, HTTP smoke | compose recreate + nginx install (RUNBOOK) | CSP keeps `unsafe-inline` (Next requirement) |
| High: no VCS/tags/rollback/migrations | Fixed | git, immutable `IMAGE_TAG`, `scripts/migrate.mjs` ledger (checksums, adoption mode), `deploy.sh` with gates + rollback command, pinned base images | migrations 001–034 apply from scratch and on a 001–030 DB + baseline (reviewer) | RUNBOOK §1 | Remote repo/CI not yet created (no remote configured) |
| High: nothing monitors the monitor | Fixed in code, **not live** | `/api/pipeline` + MONITORING STOPPED banner, dead-man ping, host watchdog (+backup freshness) | `tests/db/pipeline.test.ts`, `tests/watchdog.test.ts` | install watchdog; set `MONITOR_DEADMAN_URL` and `WATCHDOG_WEBHOOK_URL` | Needs someone to supply the external URL/webhook |
| High: secrets handling | Partly fixed, host steps | `.dockerignore`, 0600 env files, safe env loader, client-side Flower creds removed, TLS key `root:root 0600` (done on host), key-rotation script, DB TLS fails closed | `key-rotation.test.ts`; image contains no `.env` | escrow `MONITOR_ENCRYPTION_KEY`; rotate the Teams webhook that was printed once in a terminal | (Flower credentials: the whole Flower monitor, `apps/flower-monitor/`, has since been removed) |
| High: agent hardening | Fixed in repo, **not live** | hardened unit (verified under a transient sandbox for systemctl/docker/journalctl/proc/network), root-owned node, https enforced, credential expiry/rotation/revoke/re-enroll, central agent auth | `tests/db/agent-auth.test.ts`; transient-unit sandbox probe | `deploy-agent.sh` + restart; test `systemctl restart` under the sandbox first | Root + docker socket is not a real isolation boundary; command signing not implemented |
| High: no tests/CI | Fixed | vitest suites above; `.github/workflows/ci.yml` (typecheck, lint, DB tests, build, gitleaks, audit, trivy), Dependabot | local runs | push to a remote | CI has never executed (no remote); gitleaks may need a licence for org repos |
| Medium: alerting logic | Fixed | commit-after-post throttle, stale-notice skip, capped grouped cards, flapping **deferral**, open-ended maintenance cap, reminders suppressed only by real queued/sent notices, manual-resolve recovery, dashboard rows `sent`, recovery only where the failure was announced, orphaned incidents resolved | `review1.test.ts` | worker | Recoveries are not grouped (cosmetic) |
| Medium: security | Fixed (MFA designed only) | CSRF, per-(email,IP) lockout, idle/absolute timeouts, bootstrap closed, DB TLS fail-closed, append-only audit incl. auth events + IP | `proxy.test.ts`, `tests/db/auth.test.ts`, audit test | migrations 033/034 | No MFA (design in SECURITY.md); app DB role still owns tables (DBA action to split) |
| Medium: perf/scale | Fixed | batched systemctl (≈8 calls vs ≈960), batched/transactional heartbeat (≈12 statements), evaluation only on new results, rollups, retention for all tables | reviewer measurements (heartbeat p95 50 ms) | — | Steady-state write volume ≈430 k rows/day at 150 checks (retention bounds it) |
| Medium: ops | Fixed in repo | restart policy, healthchecks (`HOSTNAME=0.0.0.0` fix), limits, log rotation, read-only/no-caps containers, backups + restore check, journald cap, runbook, env label | smoke run of a built image | RUNBOOK | RDS settings need manual verification (RUNBOOK §6) |
| Medium: code health | Partly fixed | stale files removed, lint clean, shared logic modules | — | — | Crypto duplicated web/worker; dead aws sync code (flower sync since removed); many UI `.catch(() => undefined)` |
| Low | Mostly fixed | README/docs rewritten, ordinal ids on status, 12-char passwords, email escaping | — | — | PII policy, shared API types |

## Database changes (all additive; apply with `scripts/migrate.mjs`)

031 notification states/leases/`system_alerts` · 032 `check_result_keys`, `check_results_v2` (+partition helper), `check_result_hourly`, `maintenance_state` ·
033 session `last_seen_at`, login-attempt IPs · 034 append-only `audit_log` triggers. One-time: baseline 001–030, partition cutover script.

## Known limits / explicitly not done

MFA (design only) · DB role separation (needs DBA) · RDS backup/PITR/Multi-AZ/encryption verification (host role cannot read it) · command signing · remote git + first CI run ·
external dead-man URL and watchdog webhook (need values from you) · nothing deployed yet.

## Later change: Flower/Celery monitor removed

`apps/flower-monitor/`, the `/celery-workers` page, `/api/flower*`, `src/lib/{flower-monitor,celery-client}.ts` and the worker `flower-sync`/`flower-instances` modules were removed, along with the Celery card on the dashboard and TV wall and the `FLOWER_MONITOR_DIR` bind mount. CSP `frame-src` was tightened to `'self'`. Migrations (including 005's `celery_worker` check type) are untouched.
