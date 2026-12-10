# Terraform provider (`apps/terraform-provider`)

Built on terraform-plugin-framework. Authenticates with a personal API token (`Authorization: Bearer sutra_pat_...`).

```hcl
terraform {
  required_providers {
    sutra = { source = "sutra-monitor/sutra" }
  }
}

provider "sutra" {
  url   = "https://monitor.example.com" # or SUTRA_URL
  token = var.sutra_token               # or SUTRA_TOKEN
}

resource "sutra_server" "web" {
  display_name = "web-01"
  hostname     = "10.0.0.5"
  hosting      = "on_prem"
  os_family    = "linux"
}

resource "sutra_check" "home" {
  type = "website"
  name = "Homepage"
  config = { url = "https://example.com", method = "GET" }
}

resource "sutra_check" "db" {
  type   = "tcp"
  name   = "Postgres"
  config = { hostname = "db.internal", port = "5432" } # numbers/booleans are sent typed
}

resource "sutra_check" "nginx" {
  type      = "systemd_service"
  name      = "nginx"
  server_id = sutra_server.web.id # required for agent-run types, omit for monitor-run
  config    = { unit = "nginx.service" }
}

resource "sutra_notification_channel" "slack" {
  kind   = "slack"
  name   = "ops"
  target = var.slack_webhook
}

data "sutra_servers" "aws" { hosting = "aws" }
```

## Behaviour and limits

- `sutra_server`: `stage` and `tags` are create-only (the API cannot edit them; changing `stage` replaces). Deleting a server revokes its agent credential and archives its checks. Enrollment tokens are short-lived and are not kept in state; mint one with `sutra enroll-token <id>`.
- `sutra_check`: `type` and `server_id` force replacement. `config` is a string map; only keys you set are drift-checked, because the server adds defaults (timeouts, normalised URLs). Secrets such as basic-auth passwords are never returned by the API, so they are not drift-checked. Heartbeat checks expose the one-time `heartbeat_token` (sensitive). Delete archives the check.
- `sutra_notification_channel`: `target` and `signing_secret` are write-only in the API, so out-of-band changes are not detected.
- Status pages are not managed: the API requires `settings:manage`, which personal tokens can never hold (tokens are limited to read or write scope on servers, checks, incidents and maintenance).
- There is no GET-by-id for checks and channels in the API; reads list and filter. Import works by id for all three resources.

## Build

```bash
cd apps/terraform-provider
MSYS_NO_PATHCONV=1 docker run --rm -v "$PWD":/w -w /w golang:1.23-alpine sh -c "go vet ./... && go test ./... && go build ./..."

# cross-compile (CGO off), then place in a filesystem mirror or dev_overrides
for t in linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64; do
  MSYS_NO_PATHCONV=1 docker run --rm -v "$PWD":/w -w /w -e CGO_ENABLED=0 -e GOOS=${t%/*} -e GOARCH=${t#*/} \
    golang:1.23-alpine go build -trimpath -ldflags "-s -w -X main.version=dev" -o dist/terraform-provider-sutra_${t%/*}_${t#*/}$([ ${t%/*} = windows ] && echo .exe) .
done
```

Local use without a registry: in `~/.terraformrc` set
`provider_installation { dev_overrides { "sutra-monitor/sutra" = "/path/to/dist-dir" } direct {} }` (binary named `terraform-provider-sutra`).
