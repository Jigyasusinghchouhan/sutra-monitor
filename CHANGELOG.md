# Changelog

All notable changes are documented here. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning: [SemVer](https://semver.org/).

## [Unreleased]

### Added
- Agents for Linux, Windows, macOS and Docker (amd64, arm64, arm/v7, arm/v6, ppc64le, s390x) with host inventory: services, processes, ports, volumes, scheduled tasks.
- Docker containers, images, networks and volumes view; Windows service and launchd checks.
- Alert channels: email and Google Chat, alongside Slack, Teams, PagerDuty and webhooks.
- Public status pages, incident timeline and root-cause notes, escalation policies, alert grouping.
- TOTP MFA with QR enrollment; audit-log export; data-retention settings.
- Open-source governance: Apache-2.0 license, contributing guide, code of conduct, security policy, CODEOWNERS and a protected `main` branch.

### Removed
- The Flower/Celery monitor.
