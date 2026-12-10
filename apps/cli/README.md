# sutra CLI

Stdlib-only Go command line for the Sutra Monitor REST API. Full documentation: [docs/CLI.md](../../docs/CLI.md).

```bash
export SUTRA_URL=https://monitor.example.com
export SUTRA_TOKEN=sutra_pat_...   # personal API token (write scope for create/delete/ack)
go build -o sutra .
./sutra servers list
./sutra checks create --type http --name Homepage --url https://example.com
./sutra maintenance start --server <id> --for 2h --reason "kernel patching"
./sutra status    # exit 10 when degraded
```

Test: `go vet ./... && go test ./...`
