# Integrations

Two directions, both configured under **Configuration > Notifications > Integrations** (admin only):

- **Outbound ticketing**: Sutra opens, comments on and closes tickets in Jira, GitHub Issues, Linear and ServiceNow.
- **Inbound alerts**: Prometheus Alertmanager, Grafana alerting, generic JSON and AWS SNS/CloudWatch push alerts into Sutra as incidents.

## Outbound ticketing

When an incident opens, the worker (about every 20 s) creates one ticket per enabled integration whose **severity filter** the incident meets. When the incident resolves (automatically or by a person) it adds a comment and closes the ticket. Only incidents opened **after** the integration was added get tickets (enabling it never back-fills history). Failures are retried with backoff (30 s up to 30 min, 6 attempts), recorded on the ticket row, shown in the integration's row and logged as `ticket_sync_error`. The ticket links are returned by `GET /api/incidents/[id]` as `externalTickets` and can be rendered with `src/components/incidents/ExternalTicketLinks.tsx`.

Credentials are encrypted at rest (`MONITOR_ENCRYPTION_KEY`) and never returned by the API. Every outbound call goes through the SSRF guard (HTTPS only, private/link-local addresses refused unless the operator allows them). **Test connection** only reads (authenticates, looks up the project/repo/team); it creates nothing.

| Vendor | Needed | Create | Close |
|---|---|---|---|
| Jira Cloud (REST v3) | site URL, project key, account email + API token (id.atlassian.com > Security > API tokens). Optional issue type, close transition. | `POST /rest/api/3/issue` | comment, then the first transition to Done/Closed/Resolved (or the name you configured) |
| GitHub Issues | `owner/name`, token with Issues read+write (fine-grained: Issues; classic: `repo`). Optional extra labels, API URL for GitHub Enterprise. | `POST /repos/{repo}/issues` | comment, then state `closed` (completed) |
| Linear (GraphQL) | team UUID, API key. | `issueCreate` (critical = Urgent, warning = Medium, info = Low) | comment, then move to the team's `completed` state |
| ServiceNow (Table API) | instance URL, user + password with `itil` role. Optional assignment group sys_id, category. | `POST /api/now/table/incident` (urgency/impact from severity) | `PATCH` state 6 (Resolved) with close code and notes |

## Inbound alerts

Create a source (type, name, default severity for alerts that carry none). Sutra shows its **secret URL once**:

```
https://<your-monitor>/api/inbound/alerts/<token>
```

The token is the credential: only its SHA-256 is stored, so keep the URL secret; **New URL** rotates it (the old one stops at once). An unknown or disabled token returns 404. Requests are rate limited per IP and capped at 1 MB / 100 alerts.

How alerts become incidents: each (source, dedup key) is one synthetic `external_alert` check (threshold 1). A `firing` alert records a failing result and the normal pipeline opens the incident (notifications, escalation, maintenance windows, snooze and ticketing all apply). Repeats of the same alert update the same incident. A `resolved` alert records an OK result and the incident auto-resolves; a resolve for an alert Sutra never saw is ignored. If the same alert fires again later the same check re-opens a new incident.

### Prometheus Alertmanager

Dedup key: `fingerprint`. Severity: the `severity` label (`critical`/`warning`/`info`).

```yaml
receivers:
  - name: sutra
    webhook_configs:
      - url: "https://monitor.example.com/api/inbound/alerts/<token>"
        send_resolved: true   # required for auto-resolve
route:
  receiver: sutra
```

### Grafana alerting

Contact points > New > Integration **Webhook**, URL as above, HTTP method POST. Unified alerting (alerts array) and the legacy dashboard alert webhook are both understood; use labels `severity=critical|warning|info` on the rule. Dedup key: the alert fingerprint (legacy: rule id). Legacy `no_data` and `pending` states are ignored.

### Generic JSON

```sh
# fire
curl -sS -X POST "https://monitor.example.com/api/inbound/alerts/<token>" \
  -H 'Content-Type: application/json' \
  -d '{"dedupKey":"nightly-backup","status":"firing","title":"Nightly backup failed","description":"pg_dump exited 1","severity":"critical"}'
# resolve
curl -sS -X POST "https://monitor.example.com/api/inbound/alerts/<token>" \
  -H 'Content-Type: application/json' \
  -d '{"dedupKey":"nightly-backup","status":"resolved","title":"Nightly backup failed"}'
```

Fields: `dedupKey` (required; aliases `dedup_key`, `key`, `id`), `title` (required; aliases `summary`, `name`), `status` (`firing`/`alerting`/`triggered`/`alarm` or `resolved`/`ok`/`recovered`; default firing), `description`, `severity` (`critical`/`warning`/`info`, plus common synonyms such as `P1`, `high`, `low`), `labels` (object). Send an array or `{"alerts":[...]}` for several at once.

### AWS SNS / CloudWatch alarms

1. Create an **AWS SNS / CloudWatch** source (optionally pin the topic ARN so only that topic is accepted).
2. In SNS create a subscription: protocol **HTTPS**, endpoint = the URL. Sutra confirms the subscription automatically (it fetches the `SubscribeURL`, which must be on `sns.<region>.amazonaws.com`).
3. Point your CloudWatch alarm actions (ALARM and OK) at the topic.

```sh
aws sns subscribe --topic-arn arn:aws:sns:us-east-1:123456789012:alarms \
  --protocol https --notification-endpoint "https://monitor.example.com/api/inbound/alerts/<token>"
```

Every message is verified before use: the signing certificate URL must be HTTPS on an official SNS host, the signature (SHA1 v1 or SHA256 v2) must verify against it, and the timestamp must be within an hour. `ALARM` fires, `OK` resolves, `INSUFFICIENT_DATA` and non-alarm messages are acknowledged and ignored. Dedup key: the alarm ARN.

### Troubleshooting

The source row shows the time of the last request and the last error (invalid JSON, unknown format, bad SNS signature, ...). A 400 response body names the problem. Removing a source archives its checks, and the worker closes their incidents.
