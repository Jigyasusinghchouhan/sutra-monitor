package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net/url"
	"strconv"
	"strings"
)

var errDegraded = errors.New("degraded")

type multi []string

func (m *multi) String() string     { return strings.Join(*m, ",") }
func (m *multi) Set(v string) error { *m = append(*m, v); return nil }

// parse allows flags and positional args to be interleaved (`servers get ID -o json`).
func parse(fs *flag.FlagSet, args []string) ([]string, error) {
	fs.SetOutput(discard{})
	var pos []string
	for {
		if err := fs.Parse(args); err != nil {
			return nil, usageError(err.Error())
		}
		if fs.NArg() == 0 {
			return pos, nil
		}
		pos = append(pos, fs.Arg(0))
		args = fs.Args()[1:]
	}
}

type discard struct{}

func (discard) Write(p []byte) (int, error) { return len(p), nil }

func (a *App) client() (*Client, error) {
	base, tok := a.Getenv("SUTRA_URL"), a.Getenv("SUTRA_TOKEN")
	if base == "" {
		return nil, usageError("SUTRA_URL is not set (e.g. https://monitor.example.com)")
	}
	if tok == "" {
		return nil, usageError("SUTRA_TOKEN is not set (create a personal API token in the dashboard; it starts with sutra_pat_)")
	}
	if !strings.HasPrefix(tok, "sutra_pat_") {
		return nil, usageError("SUTRA_TOKEN does not look like a personal API token (expected prefix sutra_pat_)")
	}
	if u, err := url.Parse(base); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, usageError("SUTRA_URL must be an http(s) URL")
	}
	return NewClient(base, tok), nil
}

func outFlag(fs *flag.FlagSet) *string {
	o := fs.String("o", "table", "output format: table or json")
	fs.StringVar(o, "output", "table", "output format: table or json")
	return o
}

func checkOut(o string) error {
	if o != "table" && o != "json" {
		return usageError("output must be table or json")
	}
	return nil
}

func decodeList(raw json.RawMessage, key string) ([]map[string]any, error) {
	var m map[string]json.RawMessage
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, err
	}
	var rows []map[string]any
	if err := json.Unmarshal(m[key], &rows); err != nil {
		return nil, fmt.Errorf("unexpected response: missing %q list", key)
	}
	return rows, nil
}

func decodeObj(raw json.RawMessage, key string) (map[string]any, error) {
	var m map[string]json.RawMessage
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, err
	}
	var obj map[string]any
	if err := json.Unmarshal(m[key], &obj); err != nil {
		return nil, fmt.Errorf("unexpected response: missing %q object", key)
	}
	return obj, nil
}

var serverCols = []column{{"ID", "id"}, {"NAME", "name"}, {"HOST", "hostLabel"}, {"HOSTING", "environment"}, {"AGENT", "agentStatus"}, {"HEALTH", "healthStatus"}, {"CPU%", "cpuPercent"}, {"MEM%", "memPercent"}, {"DISK%", "diskPercent"}}

// ---- servers ----

func (a *App) servers(args []string) error {
	if len(args) == 0 {
		return usageError("servers: expected list, get or create")
	}
	sub, rest := args[0], args[1:]
	fs := flag.NewFlagSet("servers "+sub, flag.ContinueOnError)
	o := outFlag(fs)
	switch sub {
	case "list":
		if _, err := parse(fs, rest); err != nil {
			return err
		}
		if err := checkOut(*o); err != nil {
			return err
		}
		c, err := a.client()
		if err != nil {
			return err
		}
		raw, err := c.Do("GET", "/servers", nil, nil)
		if err != nil {
			return err
		}
		rows, err := decodeList(raw, "servers")
		if err != nil {
			return err
		}
		if *o == "json" {
			return printJSON(a.Out, rows)
		}
		printTable(a.Out, rows, serverCols)
	case "get":
		pos, err := parse(fs, rest)
		if err != nil {
			return err
		}
		if len(pos) != 1 {
			return usageError("servers get <id>")
		}
		if err := checkOut(*o); err != nil {
			return err
		}
		c, err := a.client()
		if err != nil {
			return err
		}
		raw, err := c.Do("GET", "/servers/"+url.PathEscape(pos[0]), nil, nil)
		if err != nil {
			return err
		}
		s, err := decodeObj(raw, "server")
		if err != nil {
			return err
		}
		if *o == "json" {
			return printJSON(a.Out, s)
		}
		printKV(a.Out, s, append(append([]column{}, serverCols...), column{"TAGS", "tags"}, column{"LAST HEARTBEAT", "lastHeartbeat"}, column{"AGENT VERSION", "agent.version"}, column{"OS", "agent.os"}, column{"CREATED", "createdAt"}))
		if reasons, ok := s["healthReasons"].([]any); ok && len(reasons) > 0 {
			fmt.Fprintln(a.Out, "Health reasons:")
			for _, r := range reasons {
				fmt.Fprintln(a.Out, "  -", r)
			}
		}
	case "create":
		name := fs.String("name", "", "display name (required)")
		host := fs.String("hostname", "", "host label / hostname (required)")
		hosting := fs.String("hosting", "on_prem", "aws or on_prem")
		env := fs.String("environment", "production", "production, staging or development")
		osf := fs.String("os", "", "linux, windows, macos or docker")
		inst := fs.String("aws-instance", "", "AWS instance id")
		region := fs.String("aws-region", "", "AWS region")
		noTok := fs.Bool("no-token", false, "do not mint an enrollment token")
		var tags multi
		fs.Var(&tags, "tag", "tag (repeatable)")
		if _, err := parse(fs, rest); err != nil {
			return err
		}
		if err := checkOut(*o); err != nil {
			return err
		}
		if *name == "" || *host == "" {
			return usageError("servers create: --name and --hostname are required")
		}
		body := map[string]any{"displayName": *name, "hostname": *host, "hosting": *hosting, "environment": *env}
		if *osf != "" {
			body["osFamily"] = *osf
		}
		if *inst != "" {
			body["awsInstanceId"] = *inst
		}
		if *region != "" {
			body["awsRegion"] = *region
		}
		if len(tags) > 0 {
			body["tags"] = []string(tags)
		}
		c, err := a.client()
		if err != nil {
			return err
		}
		raw, err := c.Do("POST", "/servers", nil, body)
		if err != nil {
			return err
		}
		s, err := decodeObj(raw, "server")
		if err != nil {
			return err
		}
		var tok map[string]any
		if !*noTok {
			id, _ := s["id"].(string)
			tok, err = a.mintToken(c, id)
			if err != nil {
				return fmt.Errorf("server %s was created but minting the enrollment token failed: %w", id, err)
			}
		}
		if *o == "json" {
			out := map[string]any{"server": s}
			if tok != nil {
				out["enrollment"] = tok
				out["installCommand"] = installCommand(c.BaseURL, fmt.Sprint(tok["token"]))
			}
			return printJSON(a.Out, out)
		}
		printKV(a.Out, s, serverCols[:5])
		if tok != nil {
			a.printEnrollment(c.BaseURL, tok)
		}
	default:
		return usageError("servers: unknown subcommand " + sub)
	}
	return nil
}

func installCommand(baseURL, token string) string {
	return "sudo MONITOR_URL=" + baseURL + " MONITOR_ENROLLMENT_TOKEN=" + token + " scripts/install-agent.sh"
}

func (a *App) mintToken(c *Client, serverID string) (map[string]any, error) {
	raw, err := c.Do("POST", "/servers/"+url.PathEscape(serverID)+"/enrollment", nil, nil)
	if err != nil {
		return nil, err
	}
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, err
	}
	return m, nil
}

func (a *App) printEnrollment(baseURL string, tok map[string]any) {
	fmt.Fprintf(a.Out, "\nEnrollment token (valid 15 minutes, shown once): %v\nexpires: %v\n\nInstall on the host (Linux):\n  %s\n(Windows: .\\scripts\\install-agent.ps1 -MonitorUrl %s -EnrollmentToken %v)\n",
		tok["token"], tok["expiresAt"], installCommand(baseURL, fmt.Sprint(tok["token"])), baseURL, tok["token"])
}

func (a *App) enrollToken(args []string) error {
	fs := flag.NewFlagSet("enroll-token", flag.ContinueOnError)
	o := outFlag(fs)
	pos, err := parse(fs, args)
	if err != nil {
		return err
	}
	if len(pos) != 1 {
		return usageError("enroll-token <server-id>")
	}
	if err := checkOut(*o); err != nil {
		return err
	}
	c, err := a.client()
	if err != nil {
		return err
	}
	tok, err := a.mintToken(c, pos[0])
	if err != nil {
		return err
	}
	if *o == "json" {
		tok["installCommand"] = installCommand(c.BaseURL, fmt.Sprint(tok["token"]))
		return printJSON(a.Out, tok)
	}
	a.printEnrollment(c.BaseURL, tok)
	return nil
}

// ---- checks ----

var checkCols = []column{{"ID", "id"}, {"NAME", "name"}, {"TYPE", "checkType"}, {"SERVER", "serverName"}, {"INTERVAL", "intervalSec"}, {"ENABLED", "enabled"}, {"LATEST", "latestStatus"}, {"LATENCY ms", "latencyMs"}}

// Check types run by the monitor itself (no server); everything else is run by an agent on a server.
// ping and snmp are probe-run types.
var workerTypes = map[string]bool{"website": true, "ssl": true, "domain": true, "dns": true, "tcp": true, "heartbeat": true, "api_flow": true, "ping": true, "snmp": true}

var typeAliases = map[string]string{"http": "website", "https": "website", "url": "website", "icmp": "ping"}

func (a *App) checks(args []string) error {
	if len(args) == 0 {
		return usageError("checks: expected list, create or delete")
	}
	sub, rest := args[0], args[1:]
	fs := flag.NewFlagSet("checks "+sub, flag.ContinueOnError)
	o := outFlag(fs)
	switch sub {
	case "list":
		server := fs.String("server", "", "only checks of this server id")
		ctype := fs.String("type", "", "only this check type")
		if _, err := parse(fs, rest); err != nil {
			return err
		}
		if err := checkOut(*o); err != nil {
			return err
		}
		c, err := a.client()
		if err != nil {
			return err
		}
		raw, err := c.Do("GET", "/checks", nil, nil)
		if err != nil {
			return err
		}
		all, err := decodeList(raw, "checks")
		if err != nil {
			return err
		}
		rows := all[:0:0]
		want := canonType(*ctype)
		for _, r := range all {
			if *server != "" && r["serverId"] != *server {
				continue
			}
			if want != "" && r["checkType"] != want {
				continue
			}
			rows = append(rows, r)
		}
		if *o == "json" {
			return printJSON(a.Out, rows)
		}
		printTable(a.Out, rows, checkCols)
	case "create":
		ctype := fs.String("type", "", "check type: http (website), tcp, ping, snmp, ssl, dns, domain, heartbeat, systemd_service, docker_container, ... (required)")
		name := fs.String("name", "", "check name (required)")
		server := fs.String("server", "", "server id (required for agent-run checks, omitted for http/tcp/ping/snmp/ssl/dns/domain/heartbeat)")
		interval := fs.Int("interval", 0, "interval in seconds (server default 60)")
		fail := fs.Int("failure-threshold", 0, "consecutive failures before an incident")
		rec := fs.Int("recovery-threshold", 0, "consecutive successes before recovery")
		public := fs.Bool("public", false, "show on the public status page")
		cfg := fs.String("config", "", "full config as a JSON object (merged under the shortcut flags)")
		urlF := fs.String("url", "", "http: URL to probe")
		method := fs.String("method", "", "http: method")
		host := fs.String("host", "", "tcp/ping/snmp/ssl/dns: hostname or IP (config.hostname)")
		port := fs.Int("port", 0, "tcp/ssl/snmp: port")
		domain := fs.String("domain", "", "domain: registered domain name")
		unit := fs.String("unit", "", "systemd_service/systemd_timer: unit name")
		container := fs.String("container", "", "docker_container: container name")
		var sets multi
		fs.Var(&sets, "set", "extra config key=value (repeatable; numbers and true/false are typed)")
		if _, err := parse(fs, rest); err != nil {
			return err
		}
		if err := checkOut(*o); err != nil {
			return err
		}
		t := canonType(*ctype)
		if t == "" || *name == "" {
			return usageError("checks create: --type and --name are required")
		}
		config := map[string]any{}
		if *cfg != "" {
			if err := json.Unmarshal([]byte(*cfg), &config); err != nil || config == nil {
				return usageError("--config must be a JSON object")
			}
		}
		put := func(k string, v any) { config[k] = v }
		if *urlF != "" {
			put("url", *urlF)
		}
		if *method != "" {
			put("method", strings.ToUpper(*method))
		}
		if *host != "" {
			put("hostname", *host)
		}
		if *port != 0 {
			put("port", *port)
		}
		if *domain != "" {
			put("domain", *domain)
		}
		if *unit != "" {
			put("unit", *unit)
		}
		if *container != "" {
			put("container", *container)
		}
		for _, kv := range sets {
			k, v, ok := strings.Cut(kv, "=")
			if !ok || k == "" {
				return usageError("--set expects key=value, got " + kv)
			}
			put(k, typed(v))
		}
		body := map[string]any{"checkType": t, "name": *name, "config": config}
		if workerTypes[t] {
			if *server != "" {
				return usageError("check type " + t + " is not agent-run; omit --server")
			}
			body["serverId"] = nil
		} else {
			if *server == "" {
				return usageError("check type " + t + " runs on an agent; --server is required")
			}
			body["serverId"] = *server
		}
		if *interval > 0 {
			body["intervalSec"] = *interval
		}
		if *fail > 0 {
			body["failureThreshold"] = *fail
		}
		if *rec > 0 {
			body["recoveryThreshold"] = *rec
		}
		if *public {
			body["isPublic"] = true
		}
		c, err := a.client()
		if err != nil {
			return err
		}
		raw, err := c.Do("POST", "/checks", nil, body)
		if err != nil {
			return err
		}
		if *o == "json" {
			var v any
			_ = json.Unmarshal(raw, &v)
			return printJSON(a.Out, v)
		}
		chk, err := decodeObj(raw, "check")
		if err != nil {
			return err
		}
		printKV(a.Out, chk, checkCols[:5])
		var m map[string]any
		_ = json.Unmarshal(raw, &m)
		if hb, ok := m["heartbeatToken"]; ok {
			fmt.Fprintf(a.Out, "\nHeartbeat token (shown once): %v\n", hb)
		}
	case "delete":
		pos, err := parse(fs, rest)
		if err != nil {
			return err
		}
		if len(pos) != 1 {
			return usageError("checks delete <id>")
		}
		c, err := a.client()
		if err != nil {
			return err
		}
		if _, err := c.Do("DELETE", "/checks/"+url.PathEscape(pos[0]), nil, nil); err != nil {
			return err
		}
		if *o == "json" {
			return printJSON(a.Out, map[string]any{"deleted": true, "id": pos[0]})
		}
		fmt.Fprintln(a.Out, "deleted", pos[0])
	default:
		return usageError("checks: unknown subcommand " + sub)
	}
	return nil
}

func canonType(t string) string {
	t = strings.ToLower(strings.TrimSpace(t))
	if v, ok := typeAliases[t]; ok {
		return v
	}
	return t
}

func typed(v string) any {
	if v == "true" || v == "false" {
		return v == "true"
	}
	if n, err := strconv.ParseFloat(v, 64); err == nil {
		if i, err := strconv.ParseInt(v, 10, 64); err == nil {
			return i
		}
		return n
	}
	return v
}

// ---- incidents ----

var incidentCols = []column{{"ID", "id"}, {"STATUS", "status"}, {"SEV", "severity"}, {"TITLE", "title"}, {"SERVER", "serverName"}, {"OPENED", "createdAt"}, {"ACK", "acknowledged"}}

func (a *App) incidents(args []string) error {
	if len(args) == 0 {
		return usageError("incidents: expected list, ack or resolve")
	}
	sub, rest := args[0], args[1:]
	fs := flag.NewFlagSet("incidents "+sub, flag.ContinueOnError)
	o := outFlag(fs)
	switch sub {
	case "list":
		status := fs.String("status", "", "open, resolved or auto_resolved")
		sev := fs.String("severity", "", "severity filter")
		server := fs.String("server", "", "server id")
		q := fs.String("q", "", "search text")
		if _, err := parse(fs, rest); err != nil {
			return err
		}
		if err := checkOut(*o); err != nil {
			return err
		}
		qs := url.Values{}
		for k, v := range map[string]string{"status": *status, "severity": *sev, "serverId": *server, "q": *q} {
			if v != "" {
				qs.Set(k, v)
			}
		}
		c, err := a.client()
		if err != nil {
			return err
		}
		raw, err := c.Do("GET", "/incidents", qs, nil)
		if err != nil {
			return err
		}
		rows, err := decodeList(raw, "incidents")
		if err != nil {
			return err
		}
		if *o == "json" {
			return printJSON(a.Out, rows)
		}
		printTable(a.Out, rows, incidentCols)
	case "ack", "resolve":
		pos, err := parse(fs, rest)
		if err != nil {
			return err
		}
		if len(pos) < 1 {
			return usageError("incidents " + sub + " <id>...")
		}
		if err := checkOut(*o); err != nil {
			return err
		}
		action := map[string]string{"ack": "acknowledge", "resolve": "resolve"}[sub]
		c, err := a.client()
		if err != nil {
			return err
		}
		var results []map[string]any
		var firstErr error
		for _, id := range pos {
			_, err := c.Do("PATCH", "/incidents/"+url.PathEscape(id), nil, map[string]any{"action": action})
			r := map[string]any{"id": id, "action": action, "ok": err == nil}
			if err != nil {
				r["error"] = err.Error()
				if firstErr == nil {
					firstErr = err
				}
			}
			results = append(results, r)
		}
		if *o == "json" {
			if err := printJSON(a.Out, results); err != nil {
				return err
			}
		} else {
			for _, r := range results {
				if r["ok"] == true {
					fmt.Fprintf(a.Out, "%s: %sd\n", r["id"], strings.TrimSuffix(action, "e"))
				} else {
					fmt.Fprintf(a.Err, "%s: %v\n", r["id"], r["error"])
				}
			}
		}
		if firstErr != nil {
			if *o == "json" {
				return &APIError{Code: exitCodeFor(firstErr), Message: "one or more incidents failed"}
			}
			return &APIError{Code: exitCodeFor(firstErr), Message: "one or more incidents failed"}
		}
	default:
		return usageError("incidents: unknown subcommand " + sub)
	}
	return nil
}

// ---- status ----

func (a *App) status(args []string) error {
	fs := flag.NewFlagSet("status", flag.ContinueOnError)
	o := outFlag(fs)
	if _, err := parse(fs, args); err != nil {
		return err
	}
	if err := checkOut(*o); err != nil {
		return err
	}
	c, err := a.client()
	if err != nil {
		return err
	}
	raw, err := c.Do("GET", "/servers", nil, nil)
	if err != nil {
		return err
	}
	servers, err := decodeList(raw, "servers")
	if err != nil {
		return err
	}
	raw, err = c.Do("GET", "/incidents", url.Values{"status": {"open"}}, nil)
	if err != nil {
		return err
	}
	incs, err := decodeList(raw, "incidents")
	if err != nil {
		return err
	}
	counts := map[string]int{}
	for _, s := range servers {
		counts[fmt.Sprint(s["healthStatus"])]++
	}
	unacked := 0
	for _, i := range incs {
		if i["acknowledged"] != true {
			unacked++
		}
	}
	degraded := counts["unhealthy"] > 0 || len(incs) > 0
	summary := map[string]any{
		"servers": len(servers), "healthy": counts["healthy"], "unhealthy": counts["unhealthy"], "unknown": counts["unknown"],
		"openIncidents": len(incs), "unacknowledgedIncidents": unacked, "degraded": degraded,
	}
	if *o == "json" {
		if err := printJSON(a.Out, summary); err != nil {
			return err
		}
	} else {
		fmt.Fprintf(a.Out, "Servers:   %d (healthy %d, unhealthy %d, unknown %d)\nIncidents: %d open (%d unacknowledged)\nOverall:   ", len(servers), counts["healthy"], counts["unhealthy"], counts["unknown"], len(incs), unacked)
		if degraded {
			fmt.Fprintln(a.Out, "DEGRADED")
			bad := servers[:0:0]
			for _, s := range servers {
				if s["healthStatus"] == "unhealthy" {
					bad = append(bad, s)
				}
			}
			if len(bad) > 0 {
				fmt.Fprintln(a.Out)
				printTable(a.Out, bad, serverCols[:6])
			}
		} else {
			fmt.Fprintln(a.Out, "OK")
		}
	}
	if degraded {
		return errDegraded
	}
	return nil
}

// ---- completion ----

const cmds = "servers checks incidents maintenance status enroll-token completion version help"

func (a *App) completion(args []string) int {
	if len(args) != 1 {
		fmt.Fprintln(a.Err, "sutra: completion bash|zsh|fish")
		return ExitUsage
	}
	switch args[0] {
	case "bash":
		fmt.Fprintf(a.Out, `_sutra() {
  local cur prev
  cur="${COMP_WORDS[COMP_CWORD]}"
  if [ "$COMP_CWORD" -eq 1 ]; then COMPREPLY=( $(compgen -W "%s" -- "$cur") ); return; fi
  case "${COMP_WORDS[1]}" in
    servers) COMPREPLY=( $(compgen -W "list get create" -- "$cur") );;
    checks) COMPREPLY=( $(compgen -W "list create delete" -- "$cur") );;
    incidents) COMPREPLY=( $(compgen -W "list ack resolve" -- "$cur") );;
    maintenance) COMPREPLY=( $(compgen -W "list start end" -- "$cur") );;
    completion) COMPREPLY=( $(compgen -W "bash zsh fish" -- "$cur") );;
  esac
}
complete -F _sutra sutra
`, cmds)
	case "zsh":
		fmt.Fprintf(a.Out, `#compdef sutra
_sutra() {
  local -a cmds
  cmds=(%s)
  if (( CURRENT == 2 )); then _describe 'command' cmds; return; fi
  case "$words[2]" in
    servers) _values 'sub' list get create;;
    checks) _values 'sub' list create delete;;
    incidents) _values 'sub' list ack resolve;;
    maintenance) _values 'sub' list start end;;
    completion) _values 'shell' bash zsh fish;;
  esac
}
compdef _sutra sutra
`, cmds)
	case "fish":
		fmt.Fprintf(a.Out, `complete -c sutra -f
complete -c sutra -n '__fish_use_subcommand' -a '%s'
complete -c sutra -n '__fish_seen_subcommand_from servers' -a 'list get create'
complete -c sutra -n '__fish_seen_subcommand_from checks' -a 'list create delete'
complete -c sutra -n '__fish_seen_subcommand_from incidents' -a 'list ack resolve'
complete -c sutra -n '__fish_seen_subcommand_from maintenance' -a 'list start end'
complete -c sutra -n '__fish_seen_subcommand_from completion' -a 'bash zsh fish'
`, cmds)
	default:
		fmt.Fprintln(a.Err, "sutra: completion bash|zsh|fish")
		return ExitUsage
	}
	return ExitOK
}
