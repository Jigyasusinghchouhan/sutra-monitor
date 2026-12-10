package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func run(t *testing.T, srv *httptest.Server, args ...string) (int, string, string) {
	t.Helper()
	var out, errb bytes.Buffer
	env := map[string]string{"SUTRA_URL": srv.URL, "SUTRA_TOKEN": "sutra_pat_" + strings.Repeat("a", 43)}
	a := &App{Out: &out, Err: &errb, Getenv: func(k string) string { return env[k] }}
	code := a.Run(args)
	return code, out.String(), errb.String()
}

func TestServersListEnvelopeAndBearer(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer sutra_pat_") {
			w.WriteHeader(401)
			return
		}
		w.Write([]byte(`{"success":true,"data":{"servers":[{"id":"1","name":"web","hostLabel":"h","environment":"aws","agentStatus":"connected","healthStatus":"healthy"}]},"message":null}`))
	}))
	defer srv.Close()
	code, out, _ := run(t, srv, "servers", "list")
	if code != 0 || !strings.Contains(out, "web") || !strings.Contains(out, "healthy") {
		t.Fatalf("code=%d out=%s", code, out)
	}
	code, out, _ = run(t, srv, "servers", "list", "-o", "json")
	var rows []map[string]any
	if code != 0 || json.Unmarshal([]byte(out), &rows) != nil || len(rows) != 1 {
		t.Fatalf("json out: %s", out)
	}
}

func TestUnauthorizedExitCode(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(401)
		w.Write([]byte(`{"error":"Unauthorized"}`))
	}))
	defer srv.Close()
	code, _, errs := run(t, srv, "checks", "list")
	if code != ExitAuth || !strings.Contains(errs, "SUTRA_TOKEN") {
		t.Fatalf("code=%d err=%s", code, errs)
	}
}

func TestChecksCreateTCPWorkerRun(t *testing.T) {
	var got map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewDecoder(r.Body).Decode(&got)
		w.WriteHeader(201)
		w.Write([]byte(`{"check":{"id":"c1","checkType":"tcp","name":"db","intervalSec":60,"enabled":true}}`))
	}))
	defer srv.Close()
	code, _, errs := run(t, srv, "checks", "create", "--type", "tcp", "--name", "db", "--host", "10.0.0.1", "--port", "5432")
	if code != 0 {
		t.Fatalf("code=%d %s", code, errs)
	}
	cfg := got["config"].(map[string]any)
	if got["serverId"] != nil || cfg["hostname"] != "10.0.0.1" || cfg["port"].(float64) != 5432 {
		t.Fatalf("bad body %v", got)
	}
}

func TestChecksCreateAgentTypeNeedsServer(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	defer srv.Close()
	code, _, _ := run(t, srv, "checks", "create", "--type", "systemd_service", "--name", "x", "--unit", "nginx.service")
	if code != ExitUsage {
		t.Fatalf("code=%d", code)
	}
}

func TestServerCreatePrintsInstall(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/servers" {
			w.WriteHeader(201)
			w.Write([]byte(`{"success":true,"data":{"server":{"id":"s1","name":"n"}},"message":null}`))
			return
		}
		w.WriteHeader(201)
		w.Write([]byte(`{"success":true,"data":{"serverId":"s1","token":"tok123","expiresAt":"soon"},"message":null}`))
	}))
	defer srv.Close()
	code, out, _ := run(t, srv, "servers", "create", "--name", "n", "--hostname", "h")
	if code != 0 || !strings.Contains(out, "MONITOR_ENROLLMENT_TOKEN=tok123") {
		t.Fatalf("code=%d out=%s", code, out)
	}
}

func TestStatusDegradedAndNotFound(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/servers" {
			w.Write([]byte(`{"success":true,"data":{"servers":[{"id":"1","name":"a","healthStatus":"unhealthy"}]},"message":null}`))
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/incidents/") {
			w.WriteHeader(404)
			w.Write([]byte(`{"error":"Incident not found or already closed."}`))
			return
		}
		w.Write([]byte(`{"success":true,"data":{"incidents":[]},"message":null}`))
	}))
	defer srv.Close()
	if code, _, _ := run(t, srv, "status"); code != ExitDegraded {
		t.Fatalf("code=%d", code)
	}
	if code, _, _ := run(t, srv, "incidents", "ack", "zzz"); code != ExitNotFound {
		t.Fatalf("code=%d", code)
	}
}

func TestMissingEnv(t *testing.T) {
	var out, errb bytes.Buffer
	a := &App{Out: &out, Err: &errb, Getenv: func(string) string { return "" }}
	if code := a.Run([]string{"servers", "list"}); code != ExitUsage {
		t.Fatalf("code=%d", code)
	}
	if code := a.Run([]string{"completion", "bash"}); code != 0 || !strings.Contains(out.String(), "complete -F") {
		t.Fatal("completion")
	}
}
