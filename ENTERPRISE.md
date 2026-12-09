# Open core and Enterprise

Sutra Monitor is **open core**. Everything in this repository is Apache-2.0 and free to use, modify and run commercially: monitoring, agents for Linux/Windows/macOS/Docker, alerting channels, status pages, incidents, audit log, MFA and the public API.

Capabilities aimed at large organisations are developed separately under a commercial license (planned, not yet released). See [docs/ENTERPRISE_ROADMAP.md](docs/ENTERPRISE_ROADMAP.md) for the plan:
- Single sign-on (SAML/OIDC) and SCIM user provisioning
- Multi-tenancy / organisations, fine-grained roles and teams
- High-availability and scale tooling, Helm chart and operator
- Long-term metrics retention backends and advanced analytics
- Audit-log streaming, data-residency controls, signed releases with SLAs, and professional support

**Rule of thumb:** a feature that a single team needs to run monitoring well stays in the open core; a feature mainly needed to satisfy enterprise procurement, scale or compliance may be commercial. Contributions to the core are never relicensed.
