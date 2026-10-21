## What and why

## Checklist
- [ ] `npm run typecheck && npm run lint && npm test` pass locally
- [ ] New/changed API route calls `authorize(...)` with the narrowest permission (tests/rbac.test.ts enforces this)
- [ ] DB change is a NEW numbered migration (never edit an applied one) and is idempotent
- [ ] No secret values in code, logs, or API responses
- [ ] Failure paths are visible (log + alert/UI), not silent
