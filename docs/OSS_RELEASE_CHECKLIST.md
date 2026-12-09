# Open-source release checklist

Done in the repository:
- [x] Apache-2.0 `LICENSE`, `NOTICE`, `package.json` license field
- [x] `CONTRIBUTING.md` (DCO sign-off), `CODE_OF_CONDUCT.md`, `SECURITY.md`, `SUPPORT.md`, `GOVERNANCE.md`, `TRADEMARK.md`, `ENTERPRISE.md`
- [x] Issue templates, PR template, Dependabot, gitleaks config
- [x] Company hardcoding removed: account email domain is opt-in (`MONITOR_ALLOWED_EMAIL_DOMAIN`), footer operator and sister-product links come from env (`SITE_OPERATOR_NAME`, `SITE_*_URL`), default URLs are `localhost` / `example.com`, nginx example is generic
- [x] History is two commits authored by the GitHub noreply identity; the earlier history was force-pushed away. Ask GitHub Support to purge cached views of the old commit `5c6b97d`

**You must do before making the repository public**
1. **Production config:** your own deployment relied on the old defaults. Add `MONITOR_ALLOWED_EMAIL_DOMAIN=<your domain>` and `SITE_OPERATOR_NAME=<your company>` to its `.env.local`, otherwise any valid email can be added as a user and the footer shows the generic name.
2. [x] **Done:** `apps/flower-monitor/` (internal Celery/Flower tool with company-specific URLs) was removed, together with the `/celery-workers` page, `/api/flower`, and the worker Flower sync.
3. **`db/migrations/010_must_change_password.sql`** contains an internal admin email. Applied migrations are checksummed, so it cannot be edited in place for existing databases. For the public repo either accept it (it is a no-op on a fresh install) or publish a new squashed baseline migration for new installs only.
4. **Private deployment files:** keep your real nginx file, certificates and runbook specifics in a private repo; `deploy/nginx/monitor.example.com.conf` is the public example. Review `docs/RUNBOOK.md` and `docs/IMPLEMENTATION_RECORD.md` for internal details before publishing.
5. **Secrets scan:** run `gitleaks detect --source .` (config in `.gitleaks.toml`) on the final tree. A pattern scan found nothing, but it is not a full scanner.
6. **Rotate anything exposed in chat or logs during setup**, including any enrollment tokens and the local `.env.local` values; never commit `.env.local`.
7. **Repository settings:** run `bash scripts/protect-repo.sh` (needs `gh auth login` as owner). It applies the `Protect main` ruleset (`.github/rulesets/protect-main.json`: PR + CODEOWNERS approval + CI required, no force-push), secret-scanning push protection, Dependabot alerts and private vulnerability reporting. Add `--public` to flip the repo to public once items 1-6 are done.
8. **Docker Hub:** publish the multi-architecture agent image (`scripts/build-agent-image.sh --push` or the `agent-image` workflow) and add `DOCKERHUB_USERNAME` / `DOCKERHUB_TOKEN` secrets for the workflow.
9. **Trademark:** "Sutra" is a common word; search for conflicts before building a brand on it, and have a lawyer confirm the license choice and trademark policy.
10. **Move off Node 20** (end of life) in `Dockerfile` and `apps/agent/Dockerfile` before the first public release.
