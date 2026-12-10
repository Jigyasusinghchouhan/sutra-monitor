# API access

Sutra Monitor's dashboard API (`/api/...`) can be called by scripts with a **personal API token**, in addition to browser cookie sessions.
A machine-readable description (OpenAPI 3.1) is served at `GET /api/openapi.json`; it is generated from the checked-in registry
`src/lib/api-registry.ts`, which `tests/api-tokens.test.ts` verifies against the real route files (method exists, same permission).
The description is best-effort: it lists operations, parameters and auth, not exact response schemas (see `src/lib/api-types.ts`).

## Tokens

* Create one under **Profile > API tokens**: a name, a scope (`read` or `write`) and an optional expiry (1-365 days). The token (`sutra_pat_...`) is shown **once**;
  only its SHA-256 is stored. Up to 20 active tokens per user.
* Send it as `Authorization: Bearer sutra_pat_...`. When this header is present it is used *instead of* any cookie; an invalid, expired or revoked token is a `401` and never falls back to a cookie session.
* Revoke it on the same card; the effect is immediate. A token also stops working when its owner is disabled, and while the owner has a pending password change or mandatory MFA enrollment.
* Last-used time and address are tracked (updated at most once a minute).

```
curl -H "Authorization: Bearer $SUTRA_TOKEN" https://monitor.example.com/api/incidents
```

## Scopes

A token can never do more than its owner's role allows; the scope narrows it further.

| Scope | Permissions it can exercise |
|---|---|
| `read` | `monitoring:read`, `tv:read`, `audit:read` |
| `write` | everything in `read` plus `servers:write`, `checks:write`, `incidents:manage`, `maintenance:write` |

Never available to tokens (cookie session only): own account/password/MFA/token management (`session`), user management, settings and notification channels (secrets),
service restarts, and raw logs. A request outside the scope returns `403` with `code: "TOKEN_SCOPE"`.

## Audit

* Creating and revoking a token are audited (`api_token.create`, `api_token.revoke`).
* Every state change made with a token is audited like any other, with `detail.via = "api_token"` and the owner as actor.
* Refused token use (invalid/expired/revoked token, insufficient scope) is audited as `api_token.refused` (rate limited per address so it cannot flood the log).

## CSRF note

Token calls carry no cookie, so the same-origin rule in `src/proxy.ts` does not apply to them; browsers cannot attach a bearer token to a cross-site form.

## Single sign-on (admin)

Configuration > System > Single sign-on (OpenID Connect): Google, Microsoft Entra ID, Okta, Keycloak or any OIDC provider.
Register the redirect URI shown there (`<NEXT_PUBLIC_APP_URL>/api/auth/sso/callback`) as a web application at the provider.

* Flow: authorization code with PKCE (S256), `state` and `nonce`. State is stored hashed, single-use, expires in 10 minutes and is bound to the initiating browser by an httpOnly cookie. The PKCE verifier is stored encrypted.
* ID tokens are verified in `src/lib/oidc-core.ts` with `node:crypto` (no extra dependency): only RS256/ES256, signature against the provider's JWKS, `iss`, `aud` (and `azp`), `exp`/`nbf`/`iat`, `nonce`, `sub`.
* Discovery, JWKS and token requests go through the SSRF guard (`apps/worker/src/net-guard.ts`, `safe-fetch.ts`): https only, no redirects, no private/loopback/metadata addresses. An IdP on an internal network needs `MONITOR_ALLOW_INTERNAL_NETWORKS=true` (or `MONITOR_ALLOW_PRIVATE_TARGETS=true`).
* Accounts: users are matched by the provider's immutable `sub`. A first sign-in creates a user with the configured default role (JIT) or links an existing account, but only when the provider reports `email_verified=true`.
  `MONITOR_ALLOWED_EMAIL_DOMAIN` and the configured domain list both apply. Disabled accounts cannot sign in. Every SSO sign-in, creation, link and failure is audited.
* Entra: use the specific tenant issuer (`https://login.microsoftonline.com/<tenant-id>/v2.0`; `common` is rejected) and make sure the `email` claim is issued. Because Entra does not send `email_verified`, existing local accounts are not auto-linked.
* MFA: SSO sign-in does not prompt for the local TOTP (the provider's MFA applies). If "Require MFA for administrators" is on, admins must still enroll a local authenticator before the dashboard is usable.
* Enforce SSO: refuses password sign-in for viewers and for anyone linked to the provider. Administrators never linked keep password sign-in as a break-glass path.
* The client secret is encrypted with `MONITOR_ENCRYPTION_KEY` and never returned by the API.
