# `sutra` CLI

A small, stdlib-only Go CLI for the Sutra Monitor REST API (`apps/cli`).

## Configure

```bash
export SUTRA_URL=https://monitor.example.com
export SUTRA_TOKEN=sutra_pat_...        # personal API token (sent as Authorization: Bearer)
```

A missing, expired or revoked token yields HTTP 401; the CLI prints an explicit message and exits 3.

## Commands

| Command | Notes |
|---|---|
| `sutra servers list` / `get <id>` | |
| `sutra servers create --name N --hostname H [--hosting aws\|on_prem] [--environment production\|staging\|development] [--os linux] [--tag t] [--no-token]` | creates the server, mints a 15-minute enrollment token and prints the agent install command |
| `sutra enroll-token <server-id>` | new token for an existing server (re-enroll) |
| `sutra checks list [--server ID] [--type T]` | |
| `sutra checks create --type T --name N [...]` | see below |
| `sutra checks delete <id>` | archives the check |
| `sutra incidents list [--status open\|resolved\|auto_resolved] [--severity S] [--server ID] [--q text]` | |
| `sutra incidents ack <id>...` / `resolve <id>...` | |
| `sutra maintenance list [--active]` | maintenance windows |
| `sutra maintenance start (--server ID \| --check ID) [--for 2h \| --ends RFC3339] [--starts RFC3339] [--reason text]` | silences alerts; omit `--for`/`--ends` for an open-ended window |
| `sutra maintenance end <id>` | ends a window now |
| `sutra status` | server health counts and open incidents; exit 10 when degraded |
| `sutra completion bash\|zsh\|fish` | e.g. `source <(sutra completion bash)` |

Every command takes `-o table|json` (default table). Use `-o json` in scripts.

### Creating checks

`--type` accepts any check type the API knows: `http` (alias of `website`), `tcp`, `ping`, `snmp`, `ssl`, `dns`, `domain`, `heartbeat`, `api_flow`, and agent checks (`systemd_service`, `systemd_timer`, `docker_container`, `windows_service`, `launchd_job`, `pm2_process`).
Monitor-run types (http, tcp, ping, snmp, ssl, dns, domain, heartbeat, api_flow) must not have `--server`; agent checks require it.

Shortcut flags: `--url`, `--method`, `--host` (config.hostname), `--port`, `--domain`, `--unit`, `--container`. Anything else: `--set key=value` (repeatable, numbers/booleans typed) or `--config '{"json":"object"}'`. Also `--interval`, `--failure-threshold`, `--recovery-threshold`, `--public`.

```bash
sutra checks create --type http --name "Homepage" --url https://example.com --interval 60
sutra checks create --type tcp  --name "Postgres" --host db.internal --port 5432
sutra checks create --type ping --name "Gateway"  --host 10.0.0.1
sutra checks create --type snmp --name "Switch"   --host 10.0.0.2 --set community=public
sutra checks create --type systemd_service --server <id> --name nginx --unit nginx.service
```

The server validates configs; `ping` and `snmp` config keys are whatever the probe feature defines (the CLI passes them through, so a rejected config is reported verbatim).

## Exit codes

0 ok, 1 error, 2 usage, 3 auth (401/403), 4 not found, 5 API rejected the request (400/409/5xx), 6 network, 10 `status` found problems.

## Build and cross-compile

```bash
cd apps/cli
go build -o sutra .                                     # host
# all platforms, via Docker (same pattern as the agent build):
for t in linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64; do
  MSYS_NO_PATHCONV=1 docker run --rm -v "$PWD":/w -w /w -e CGO_ENABLED=0 -e GOOS=${t%/*} -e GOARCH=${t#*/} \
    golang:1.23-alpine go build -trimpath -ldflags "-s -w -X main.version=$(git describe --tags --always)" \
    -o dist/sutra-${t%/*}-${t#*/}$([ ${t%/*} = windows ] && echo .exe) .
done
```

Tests: `docker run --rm -v "$PWD":/w -w /w golang:1.23-alpine sh -c "go vet ./... && go test ./..."`.
