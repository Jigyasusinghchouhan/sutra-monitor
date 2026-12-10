# Security Policy

## Reporting a vulnerability
Please **do not open a public issue**. Report privately using GitHub's "Report a vulnerability" button on the Security tab of this repository (private security advisory). Maintainers: before publishing the repository, enable *Private vulnerability reporting* in the repository settings and and rely on that channel for reports.

Include: affected version/commit, steps to reproduce, impact, and any proof of concept. We aim to acknowledge within 3 business days and to ship a fix or mitigation for confirmed high-severity issues within 30 days, crediting reporters who want credit.

## Supported versions
Only the latest release and the `main` branch receive security fixes until a formal support policy is published.

## Scope and design
The threat model, controls, secrets handling and MFA design are documented in [docs/SECURITY.md](docs/SECURITY.md). Highlights: every API route is authorized and audited, outbound checks are SSRF-guarded, secrets are encrypted at rest with `MONITOR_ENCRYPTION_KEY` (keep an off-host escrow copy), and agent credentials are short-lived and rotated.

## Hardening checklist for operators
Run behind TLS, set `MONITOR_ENCRYPTION_KEY`, enable admin MFA enforcement, restrict who can create accounts (`MONITOR_ALLOWED_EMAIL_DOMAIN`), set `MONITOR_DEADMAN_URL`, and keep dependencies updated.

If you cannot use GitHub's private reporting, email the maintainer, Jigyasu Singh Chouhan, at jigyashu2001@gmail.com.

## Repository protections

`main` and `v*` release tags are protected by GitHub rulesets (`.github/rulesets/`): pull requests only, code-owner approval, passing CI, signed commits, linear history, no force-push or deletion. CodeQL, secret scanning with push protection, Dependabot, dependency review and OpenSSF Scorecard run continuously. Releases ship with an SBOM and build-provenance attestation.
