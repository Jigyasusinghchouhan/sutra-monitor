// sutra-k8s-collector: reads cluster state through the in-cluster Kubernetes API (read-only service account) and pushes a
// snapshot to Sutra Monitor every interval. Plain net/http + JSON; no client-go.
package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

var version = "0.1.0"

const (
	saDir       = "/var/run/secrets/kubernetes.io/serviceaccount"
	pageSize    = 500
	maxBodyRead = 64 << 20
)

type config struct {
	sutraURL  string
	token     string
	interval  time.Duration
	sutraCA   string
	apiBase   string
	apiToken  func() string
	apiClient *http.Client
}

func loadConfig() (*config, error) {
	c := &config{sutraURL: strings.TrimRight(os.Getenv("SUTRA_URL"), "/"), token: os.Getenv("SUTRA_TOKEN"), sutraCA: os.Getenv("SUTRA_CA_FILE")}
	if f := os.Getenv("SUTRA_TOKEN_FILE"); f != "" && c.token == "" {
		b, err := os.ReadFile(f)
		if err != nil {
			return nil, fmt.Errorf("read SUTRA_TOKEN_FILE: %w", err)
		}
		c.token = strings.TrimSpace(string(b))
	}
	if c.sutraURL == "" || c.token == "" {
		return nil, errors.New("SUTRA_URL and SUTRA_TOKEN (or SUTRA_TOKEN_FILE) are required")
	}
	if u, err := url.Parse(c.sutraURL); err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return nil, errors.New("SUTRA_URL must be an http(s) URL")
	}
	c.interval = 30 * time.Second
	if v := os.Getenv("SUTRA_INTERVAL"); v != "" {
		d, err := time.ParseDuration(v)
		if err != nil || d < 10*time.Second {
			return nil, errors.New("SUTRA_INTERVAL must be a duration of at least 10s")
		}
		c.interval = d
	}
	host, port := os.Getenv("KUBERNETES_SERVICE_HOST"), os.Getenv("KUBERNETES_SERVICE_PORT")
	if host == "" || port == "" {
		return nil, errors.New("not running in a cluster (KUBERNETES_SERVICE_HOST is unset)")
	}
	ca, err := os.ReadFile(saDir + "/ca.crt")
	if err != nil {
		return nil, fmt.Errorf("read cluster CA: %w", err)
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(ca) {
		return nil, errors.New("cluster CA is not valid PEM")
	}
	c.apiBase = "https://" + hostPort(host, port)
	// Projected service-account tokens rotate: re-read on every call.
	c.apiToken = func() string { b, _ := os.ReadFile(saDir + "/token"); return strings.TrimSpace(string(b)) }
	c.apiClient = &http.Client{Timeout: 60 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}}}
	return c, nil
}

func hostPort(host, port string) string {
	if strings.Contains(host, ":") && !strings.HasPrefix(host, "[") {
		host = "[" + host + "]"
	}
	return host + ":" + port
}

// list pages through a collection and decodes each page with fn.
func (c *config) list(ctx context.Context, path, extraQuery string, fn func(body []byte) (cont string, err error)) error {
	cont := ""
	for {
		q := url.Values{"limit": {fmt.Sprint(pageSize)}}
		if extraQuery != "" {
			extra, _ := url.ParseQuery(extraQuery)
			for k, v := range extra {
				q[k] = v
			}
		}
		if cont != "" {
			q.Set("continue", cont)
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.apiBase+path+"?"+q.Encode(), nil)
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Bearer "+c.apiToken())
		req.Header.Set("Accept", "application/json")
		resp, err := c.apiClient.Do(req)
		if err != nil {
			return fmt.Errorf("GET %s: %w", path, err)
		}
		body, err := io.ReadAll(io.LimitReader(resp.Body, maxBodyRead))
		resp.Body.Close()
		if err != nil {
			return fmt.Errorf("GET %s: %w", path, err)
		}
		if resp.StatusCode != http.StatusOK {
			return fmt.Errorf("GET %s: HTTP %d: %s", path, resp.StatusCode, truncate(string(body), 200))
		}
		if cont, err = fn(body); err != nil {
			return fmt.Errorf("decode %s: %w", path, err)
		}
		if cont == "" {
			return nil
		}
	}
}

func listInto[T any](ctx context.Context, c *config, path, query string, page func(body []byte) (items []T, cont string, err error)) ([]T, error) {
	var all []T
	err := c.list(ctx, path, query, func(body []byte) (string, error) {
		items, cont, err := page(body)
		all = append(all, items...)
		return cont, err
	})
	return all, err
}

func truncate(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

func (c *config) collect(ctx context.Context) (snapshot, error) {
	var in inputs
	var err error
	in.nodes, err = listInto(ctx, c, "/api/v1/nodes", "", func(b []byte) ([]node, string, error) {
		var l nodeList
		e := json.Unmarshal(b, &l)
		return l.Items, l.Metadata.Continue, e
	})
	if err != nil {
		return snapshot{}, err
	}
	var nsAll namespaceList
	nsItems, err := listInto(ctx, c, "/api/v1/namespaces", "", func(b []byte) ([]struct {
		Metadata objMeta `json:"metadata"`
		Status   struct {
			Phase string `json:"phase"`
		} `json:"status"`
	}, string, error) {
		var l namespaceList
		e := json.Unmarshal(b, &l)
		out := make([]struct {
			Metadata objMeta `json:"metadata"`
			Status   struct {
				Phase string `json:"phase"`
			} `json:"status"`
		}, len(l.Items))
		for i, it := range l.Items {
			out[i].Metadata, out[i].Status.Phase = it.Metadata, it.Status.Phase
		}
		return out, l.Metadata.Continue, e
	})
	if err != nil {
		return snapshot{}, err
	}
	nsAll.Items = nsItems
	in.namespaces = nsAll
	in.pods, err = listInto(ctx, c, "/api/v1/pods", "", func(b []byte) ([]pod, string, error) {
		var l podList
		e := json.Unmarshal(b, &l)
		return l.Items, l.Metadata.Continue, e
	})
	if err != nil {
		return snapshot{}, err
	}
	wl := func(path string) ([]workload, error) {
		return listInto(ctx, c, path, "", func(b []byte) ([]workload, string, error) {
			var l workloadList
			e := json.Unmarshal(b, &l)
			return l.Items, l.Metadata.Continue, e
		})
	}
	if in.deployments, err = wl("/apis/apps/v1/deployments"); err != nil {
		return snapshot{}, err
	}
	if in.statefulsets, err = wl("/apis/apps/v1/statefulsets"); err != nil {
		return snapshot{}, err
	}
	if in.daemonsets, err = wl("/apis/apps/v1/daemonsets"); err != nil {
		return snapshot{}, err
	}
	// Events are optional context: a cluster that denies them must not stop health reporting.
	in.events, err = listInto(ctx, c, "/api/v1/events", "fieldSelector=type%3DWarning", func(b []byte) ([]event, string, error) {
		var l eventList
		e := json.Unmarshal(b, &l)
		return l.Items, l.Metadata.Continue, e
	})
	if err != nil {
		slog.Warn("events unavailable; continuing without them", "error", err.Error())
		in.events = nil
	}
	s := buildSnapshot(in, time.Now())
	s.KubernetesVersion = c.serverVersion(ctx)
	return s, nil
}

func (c *config) serverVersion(ctx context.Context) string {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.apiBase+"/version", nil)
	if err != nil {
		return ""
	}
	req.Header.Set("Authorization", "Bearer "+c.apiToken())
	resp, err := c.apiClient.Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	var v struct {
		GitVersion string `json:"gitVersion"`
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 1<<16)).Decode(&v) != nil {
		return ""
	}
	return v.GitVersion
}

func (c *config) push(ctx context.Context, client *http.Client, s snapshot) error {
	body, err := json.Marshal(s)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.sutraURL+"/api/k8s/ingest", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	msg, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("ingest returned HTTP %d: %s", resp.StatusCode, truncate(string(msg), 200))
	}
	return nil
}

func sutraClient(caFile string) (*http.Client, error) {
	tc := &tls.Config{MinVersion: tls.VersionTLS12}
	if caFile != "" {
		pem, err := os.ReadFile(caFile)
		if err != nil {
			return nil, err
		}
		pool, err := x509.SystemCertPool()
		if err != nil || pool == nil {
			pool = x509.NewCertPool()
		}
		if !pool.AppendCertsFromPEM(pem) {
			return nil, errors.New("SUTRA_CA_FILE is not valid PEM")
		}
		tc.RootCAs = pool
	}
	return &http.Client{Timeout: 60 * time.Second, Transport: &http.Transport{TLSClientConfig: tc, Proxy: http.ProxyFromEnvironment}}, nil
}

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	cfg, err := loadConfig()
	if err != nil {
		slog.Error("configuration error", "error", err.Error())
		os.Exit(2)
	}
	client, err := sutraClient(cfg.sutraCA)
	if err != nil {
		slog.Error("configuration error", "error", err.Error())
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer stop()
	slog.Info("collector started", "version", version, "interval", cfg.interval.String())
	failures := 0
	for {
		cycle, cancel := context.WithTimeout(ctx, 3*time.Minute)
		s, err := cfg.collect(cycle)
		if err == nil {
			err = cfg.push(cycle, client, s)
		}
		cancel()
		wait := cfg.interval
		if err != nil {
			failures++
			slog.Error("cycle failed", "error", err.Error(), "consecutiveFailures", failures)
			if failures > 1 { // back off, capped at 5 minutes
				wait = min(cfg.interval*time.Duration(1<<min(failures-1, 4)), 5*time.Minute)
			}
		} else {
			if failures > 0 {
				slog.Info("recovered after failures", "failures", failures)
			}
			failures = 0
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}
