# Security

## Controls (and where they live)

| Area | Control |
|---|---|
| Authorization | One server-side gate, `src/lib/authz.ts`: roles → explicit permissions (viewer = `session`, `monitoring:read`; admin = all). Every route calls `authorize()`; `tests/rbac.test.ts` fails the build if a route doesn't, or if a write handler only demands read access. Viewers get redacted check configs (no headers/body/basic-auth user). Logs, audit log, settings, commands are not viewer-readable. |
| SSRF | `apps/worker/src/net-guard.ts` (IPv4/IPv6/mapped/NAT64 ranges, internal hostnames) enforced at save time **and** at connect time via a guarded DNS lookup (defeats rebinding); `safe-fetch.ts` re-validates every redirect hop, with timeout, body cap, redirect limit, http/https only. Webhook URLs are https-only and validated; the notifier sends through `safeFetch`. |
| CSRF | `src/proxy.ts`: state-changing `/api/*` calls must carry a same-origin `Origin`/`Sec-Fetch-Site`; cookie-bearing calls without either are refused. Agent API (bearer, no cookies) exempt. Session cookie `HttpOnly; Secure; SameSite=Lax`. |
| Sessions | Idle timeout (12 h default) + absolute lifetime (7 d), ≤10 sessions per admin, purge by retention, password change revokes all sessions. |
| Brute force | Login throttle per (email, IP) + per-IP ceiling + a distributed-guessing ceiling that only blocks addresses that never logged in as that admin — an attacker cannot lock the real admin out. Dummy hash on unknown email (no timing oracle). nginx `limit_req` on login/enroll/status. |
| First admin | `/api/auth/bootstrap` is 404 unless `MONITOR_BOOTSTRAP_TOKEN` is set; token-gated; insert is conditional on "no admin exists". |
| Agent identity | 256-bit random credentials, stored as SHA-256; one resolver (`src/lib/agent-auth.ts`) requires non-revoked, non-expired credential **and** non-revoked server. Credentials expire (180 d) and rotate automatically (24 h grace); revoke endpoint; re-enrollment supersedes old credentials. |
| Agent host | systemd unit sandbox (`NoNewPrivileges`, empty capability set, read-only FS except its state dir, private /tmp, syscall filter, memory/task/CPU limits) verified with a transient unit. Root-owned node binary in `/opt/monitor-agent/bin` (previously it ran root code from a user-writable `~/.nvm`). Commands: only `restart_service`/`restart_container`, targets matched against the same strict regexes the server enforces, passed after `--`; `journalctl --unit=<name>`. |
| Network | Port 3000 bound to loopback; nginx terminates TLS 1.2/1.3, HSTS, request-size limits, per-route rate limits, `X-Forwarded-For` set (not appended). Security headers incl. CSP (`script-src 'self' 'unsafe-inline'` because Next injects inline bootstrap scripts), `frame-ancestors 'none'`. |
| Secrets | `.env*` are 0600 and git/docker-ignored; secrets at rest are AES-256-GCM (`MONITOR_ENCRYPTION_KEY`); never returned by the API; DB connection fails closed if the RDS CA bundle is missing. Env files are loaded by a safe parser (never `source` them). No credentials in client code. |
| Audit | Append-only `audit_log` (DB triggers: no UPDATE/TRUNCATE, DELETE only past retention); records auth events, every state change, log reads, with caller IP. |
| Data | Ingestion validates types/size/ownership; one bad item cannot poison a batch; per-server auto-check quota. |

## Key management

* `MONITOR_ENCRYPTION_KEY` (64 hex chars) is the single key for all stored secrets. **Escrow it** in your password manager/secret store — it is not recoverable from the DB.
* Rotate: `OLD_KEY=… NEW_KEY=… node scripts/rotate-encryption-key.mjs` (dry run) then `--apply`, set the new key in `.env.local`, redeploy web+worker immediately after (between commit and redeploy the running services hold the old key). The script re-encrypts every secret in one transaction and verifies each round-trip first.
* Rotate DB password, Teams/SMTP/Power Automate secrets via their owners and the Settings page. **A Teams Workflows webhook URL embeds its signature: treat it as a password and rotate it if it was ever printed in a terminal or log.**

## MFA design (not yet implemented)

Goal: TOTP for the `admin` role, enforced, with recovery codes.
* Table `admin_mfa(admin_id PK, secret_ciphertext, enabled_at, last_used_step)` (secret encrypted with the same AES-GCM helper; `last_used_step` blocks code replay) and `admin_recovery_codes(admin_id, code_hash, used_at)` (10 single-use codes, hashed).
* Login becomes two-step: password OK → short-lived (5 min) `mfa_pending` session row (not a usable session) → `/api/auth/mfa` verifies a TOTP (±1 step) or recovery code → real session. The throttle in `src/lib/auth.ts` applies to the second step too.
* Enrollment: Settings → Security shows a QR (`otpauth://`), requires one valid code to activate; admins can reset another admin's MFA (audited). Policy flag `MONITOR_REQUIRE_MFA=admin` forces enrollment at next login.
* WebAuthn can be layered later behind the same `mfa_pending` step.

## Accepted / documented residual risk

* **Agent runs as root** (it must restart units/containers and read the journal); mitigated by the sandbox and strict command validation, not eliminated. Command signing is not implemented: integrity relies on TLS + bearer credentials.
* **DB role separation** (migration owner vs. runtime role) needs a DBA action on RDS; the audit trail is already tamper-resistant by trigger.
* **Teams Workflows webhooks return 202 even when the card is rejected**, so "sent" means "accepted by the webhook", not "seen by a human". The external dead-man switch and host watchdog exist for exactly this class of silent failure.
* CSP still allows inline scripts/styles (Next.js requirement without a nonce pipeline).
* `apps/flower-monitor/config.ini` (git-ignored) holds plaintext Flower credentials, and the monitor is now strictly read-only (no SSH or service control); rotate them and stop using it.
* Dev-only npm advisory (`braces`, via eslint) — not in the runtime image.
