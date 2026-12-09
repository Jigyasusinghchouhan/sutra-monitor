# Enterprise roadmap and suggestions (end to end)

Status legend: ✅ done · 🟡 partly done · ⬜ not started. Items marked (EE) are candidates for the commercial Enterprise edition, everything else stays open source (see [ENTERPRISE.md](../ENTERPRISE.md)).

## 1. Collect: agents and data sources
| Area | Status | Next step |
|---|---|---|
| Agents for Linux, Windows, macOS, Docker (amd64, arm64, arm/v7, arm/v6, ppc64le, s390x images) | 🟡 | Run the cross-OS smoke matrix in CI on real runners; ship signed native packages (MSI, .pkg, .deb, .rpm) with auto-update |
| Services, processes, PM2, Docker, scheduled tasks, disks, ports | 🟡 | Finish Windows/macOS parity; add Kubernetes (pods, nodes, events) via a DaemonSet/Helm chart |
| Website, SSL, domain, DNS, TCP, heartbeat checks | ✅ | Multi-region probes (run the probe worker in several regions and require N-of-M agreement); keyword/JSON-path and multi-step (login flow) checks |
| Standards-based ingestion | ⬜ | OpenTelemetry (OTLP) metrics and logs, Prometheus scrape + remote-write, StatsD; lets teams adopt without replacing existing exporters |
| Cloud | 🟡 | AWS exists; add Azure and GCP inventory and cost/health, plus CloudWatch-style alarms import |
| Logs | ⬜ | Log tail exists; add search/retention and alert-on-pattern |

## 2. Detect: alerting that people trust
- ✅ Flap damping, retries, confirmation re-probes, maintenance windows, grouping, escalation policies.
- ⬜ **On-call schedules and rotations**, overrides, and acknowledgement from the channel (Slack/Teams buttons, PagerDuty ack sync).
- ⬜ **Anomaly detection and SLOs**: error budgets and burn-rate alerts; seasonal baselines instead of fixed thresholds.
- ⬜ **Dependency-aware alerting** so one failed database doesn't page 40 services.
- ✅ Channels: email, Teams, Slack, PagerDuty, Google Chat, signed webhook. ⬜ Add Opsgenie, Jira/ServiceNow ticket creation, SMS/voice (Twilio), mobile push, WhatsApp.

## 3. Respond and learn
- ✅ Incident timeline, root cause, MTTA/MTTR, public status pages.
- ⬜ Postmortem templates and action-item tracking; status page custom domains, subscribers (email/RSS/webhook), scheduled-maintenance announcements.
- ⬜ AI-assisted summaries: group related alerts, suggest likely cause from recent changes. (Keep it optional and self-hostable; never send data to a third party by default.)

## 4. Platform and scale
- ⬜ **High availability**: several stateless web instances and workers with leader election (an advisory-lock approach already exists), health checks, graceful drain. Document a reference HA topology. (EE: tooling and support)
- ⬜ **Metrics storage at scale**: keep Postgres partitioning for small installs; offer TimescaleDB or ClickHouse for large fleets, with downsampling and retention tiers. Show storage cost in the UI (✅ basic panel exists).
- ⬜ **Kubernetes**: official Helm chart, operator, readiness/liveness probes, HPA guidance. 
- ⬜ **Backup/DR**: tested restore drills (a script exists), point-in-time recovery guide, encryption-key escrow reminders (✅ alert exists).
- ⬜ **Performance budget**: load tests (k6) for ingestion and the dashboard, published numbers (agents per node, checks per second).

## 5. Identity, access and compliance (mostly EE)
- ✅ RBAC (admin/viewer/TV), audit log with export, TOTP MFA with enforcement.
- ⬜ **SSO**: OIDC and SAML, group-to-role mapping, enforce SSO and disable password login. (EE)
- ⬜ **SCIM** provisioning and deprovisioning. (EE)
- ⬜ **Multi-tenancy / organisations and teams**, per-team ownership of servers, scoped API tokens. (EE)
- ⬜ **Fine-grained roles** and approval workflows for risky actions (service restarts). (EE)
- ⬜ Audit-log streaming to SIEM (Splunk, Datadog, S3), data-residency and retention policy controls, SOC 2 / ISO 27001 evidence pack. (EE)
- ⬜ Passkeys/WebAuthn as an MFA option.

## 6. Developer experience and ecosystem
- ⬜ **Public, versioned REST API** with OpenAPI spec, API tokens, rate limits and webhooks for every event.
- ⬜ **Terraform provider** and Kubernetes CRDs (monitoring as code); a CLI (`sutra`) for checks, silences and status.
- ⬜ Docs site (search, versioned), runnable demo, and a "5-minute quick start". Localisation (i18n).
- ⬜ Plugin interface for custom checks and notification channels.

## 7. Release engineering and supply chain
- ⬜ Semantic versioned releases, changelog, upgrade notes, migration safety checks.
- ⬜ **Signed artifacts**: sign container images with cosign, publish SBOMs (SPDX/CycloneDX), SLSA provenance, reproducible builds. Run `trivy`/`osv-scanner` in CI (a container scan step already exists).
- ⬜ Move runtime images to the current LTS Node (the agent image still uses Node 20, which is end-of-life).
- ⬜ Test matrix: unit, DB-backed, end-to-end browser tests (Playwright), and the agent OS matrix on real runners.

## 8. Open-source project health
- ✅ License (Apache-2.0), contributing guide (DCO), code of conduct, security policy, issue templates, governance and trademark notes.
- ⬜ Before going public: enable GitHub Private Vulnerability Reporting, Discussions, branch protection and required CI; add a security contact address to SECURITY.md; run `gitleaks` over the final tree; decide the trademark position on "Sutra".
- ⬜ Grow a community: "good first issue" labels, public roadmap board, monthly releases, a contributor Discord/Slack.

## 9. Business model (suggested)
1. **Open core (Apache-2.0)** drives adoption: self-hosters, agencies, internal DevOps teams.
2. **Enterprise edition** (commercial license, annual per-node or per-seat): SSO/SCIM, multi-tenancy, HA tooling, audit streaming, long-term storage backends, SLA and support.
3. **Managed cloud** later: hosted Sutra Monitor with multi-region probes, which is the hardest part for self-hosters to replicate.
4. Protect the brand through a trademark policy (see [TRADEMARK.md](../TRADEMARK.md)) rather than a restrictive license.

## 10. Suggested order of work
1. Make the open-source release clean (scrub company references, CI green, README quick start). **Done in part, see OSS_RELEASE_CHECKLIST.md.**
2. Finish cross-OS agents + CI matrix; publish multi-arch images and native packages.
3. OpenTelemetry/Prometheus ingestion and a public OpenAPI + Terraform provider (largest adoption lever).
4. On-call schedules, SLOs, dependency-aware alerting.
5. SSO/SCIM, multi-tenancy and HA reference architecture (start of the Enterprise edition).
