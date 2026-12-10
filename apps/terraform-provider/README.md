# terraform-provider-sutra

Terraform provider for Sutra Monitor (terraform-plugin-framework). Resources: `sutra_server`, `sutra_check`, `sutra_notification_channel`; data source: `sutra_servers`.
Full documentation and examples: [docs/TERRAFORM.md](../../docs/TERRAFORM.md).

```hcl
provider "sutra" {
  url   = "https://monitor.example.com" # or SUTRA_URL
  token = var.sutra_token               # or SUTRA_TOKEN (personal API token, write scope)
}
```

Test: `go vet ./... && go test ./...` (uses a fake HTTP server).
