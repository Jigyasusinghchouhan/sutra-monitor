// Sutra Monitor universal agent: a single static binary with no runtime dependencies. It speaks the same
// /api/agent/* protocol as the Node agent (enroll, heartbeat with resources, credential rotation) and runs on
// every OS/CPU Go can target: Linux (386, amd64, arm, arm64, riscv64, mips*, ppc64le, s390x), Windows, macOS,
// FreeBSD, OpenBSD, NetBSD, Solaris/illumos and AIX. Use it where Node or Docker cannot run (small boards,
// routers running OpenWrt, BSD, legacy Unix). Docker, systemd and PM2 inventories come from the Node agent.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

var version = "0.1.0"

type config struct {
	url, token, credPath, diskPath string
	insecure                       bool
	interval                       time.Duration
	intervalPinned                 bool
}

func env(k, d string) string {
	if v := strings.TrimSpace(os.Getenv(k)); v != "" {
		return v
	}
	return d
}

func defaultCredPath() string {
	if runtime.GOOS == "windows" {
		if d := os.Getenv("ProgramData"); d != "" {
			return filepath.Join(d, "SutraAgent", "credential")
		}
	}
	if os.Geteuid() == 0 {
		return "/var/lib/sutra-agent/credential"
	}
	h, _ := os.UserHomeDir()
	return filepath.Join(h, ".sutra-agent", "credential")
}

func logEvent(event string, kv map[string]any) {
	m := map[string]any{"event": event, "at": time.Now().UTC().Format(time.RFC3339)}
	for k, v := range kv {
		m[k] = v
	}
	b, _ := json.Marshal(m)
	fmt.Println(string(b))
}

var client = &http.Client{Timeout: 20 * time.Second}

type rejected struct{ path string }

func (r rejected) Error() string { return r.path + " returned 401 (credential rejected)" }

func post(cfg *config, path, cred string, body any, out any) error {
	b, _ := json.Marshal(body)
	req, _ := http.NewRequestWithContext(context.Background(), "POST", cfg.url+path, bytes.NewReader(b))
	req.Header.Set("Content-Type", "application/json")
	if cred != "" {
		req.Header.Set("Authorization", "Bearer "+cred)
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode == 401 && cred != "" {
		return rejected{path}
	}
	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("%s returned %d", path, resp.StatusCode)
	}
	if out != nil {
		return json.Unmarshal(data, out)
	}
	return nil
}

func persist(path, value string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp := fmt.Sprintf("%s.%d.tmp", path, os.Getpid())
	if err := os.WriteFile(tmp, []byte(value), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func enroll(cfg *config) (string, error) {
	if cfg.token == "" {
		return "", fmt.Errorf("no credential found and MONITOR_ENROLLMENT_TOKEN is not set")
	}
	var out struct {
		Credential string `json:"credential"`
	}
	if err := post(cfg, "/api/agent/enroll", "", map[string]any{"token": cfg.token, "agentVersion": version}, &out); err != nil {
		return "", fmt.Errorf("enrollment failed: %w", err)
	}
	if err := persist(cfg.credPath, out.Credential); err != nil {
		return "", err
	}
	return out.Credential, nil
}

func loadCredential(cfg *config) (string, error) {
	if b, err := os.ReadFile(cfg.credPath); err == nil && strings.TrimSpace(string(b)) != "" {
		return strings.TrimSpace(string(b)), nil
	}
	return enroll(cfg)
}

var (
	sequence     = time.Now().UnixMilli()
	lastRotation time.Time
)

func maybeRotate(cfg *config, cred *string, expiresAt string) {
	if expiresAt != "" {
		if t, err := time.Parse(time.RFC3339, expiresAt); err == nil && time.Until(t) > 30*24*time.Hour {
			return
		}
	}
	if time.Since(lastRotation) < time.Hour {
		return
	}
	lastRotation = time.Now()
	// Prove the credential path is writable BEFORE minting a new credential (a lost one would lock the agent out).
	probe := cfg.credPath + ".probe"
	if err := os.MkdirAll(filepath.Dir(cfg.credPath), 0o700); err != nil || os.WriteFile(probe, nil, 0o600) != nil {
		logEvent("credential_rotation_failed", map[string]any{"error": "credential path not writable"})
		return
	}
	_ = os.Remove(probe)
	var out struct {
		Credential string `json:"credential"`
	}
	if err := post(cfg, "/api/agent/rotate", *cred, map[string]any{}, &out); err != nil || out.Credential == "" {
		return
	}
	if persist(cfg.credPath, out.Credential) == nil {
		*cred = out.Credential
		logEvent("credential_rotated", nil)
	}
}

func heartbeat(cfg *config, cred *string) error {
	sequence++
	hostname, _ := os.Hostname()
	res, inv := collect(cfg.diskPath)
	body := map[string]any{
		"sequence": sequence, "agentVersion": "go-" + version, "hostname": hostname,
		"os": osName(), "platform": runtime.GOOS,
		// null = "not applicable"; the server only alerts on an explicit false.
		"collectors": map[string]any{"systemd": nil, "hostServices": nil, "docker": false, "pm2": false, "dockerInventory": false},
		"systemd":    map[string]any{"ok": true, "services": []any{}, "timers": []any{}},
		"pm2":        []any{}, "docker": []any{}, "dockerImages": []any{}, "dockerNetworks": []any{}, "dockerVolumes": []any{},
		"resources": res, "hostInventory": inv,
		"agentHealth": map[string]any{},
	}
	var reply struct {
		CredentialExpiresAt string  `json:"credentialExpiresAt"`
		HeartbeatIntervalSec float64 `json:"heartbeatIntervalSec"`
	}
	if err := post(cfg, "/api/agent/heartbeat", *cred, body, &reply); err != nil {
		return err
	}
	if !cfg.intervalPinned && reply.HeartbeatIntervalSec >= 10 && reply.HeartbeatIntervalSec <= 3600 {
		s := reply.HeartbeatIntervalSec
		if s > 300 {
			s = 300
		}
		cfg.interval = time.Duration(s) * time.Second
	}
	maybeRotate(cfg, cred, reply.CredentialExpiresAt)
	logEvent("heartbeat", map[string]any{"sequence": sequence, "hostname": hostname, "os": runtime.GOOS, "arch": runtime.GOARCH})
	return nil
}

func main() {
	cfg := &config{url: strings.TrimRight(env("MONITOR_URL", ""), "/"), token: env("MONITOR_ENROLLMENT_TOKEN", ""),
		credPath: env("MONITOR_CREDENTIAL_PATH", defaultCredPath()), diskPath: env("MONITOR_DISK_PATH", defaultDisk()),
		insecure: env("MONITOR_ALLOW_INSECURE_HTTP", "") == "true", interval: 30 * time.Second}
	if v := env("MONITOR_HEARTBEAT_INTERVAL_SEC", ""); v != "" {
		var n int
		if _, err := fmt.Sscanf(v, "%d", &n); err == nil && n >= 10 {
			cfg.interval, cfg.intervalPinned = time.Duration(n)*time.Second, true
		}
	}
	if len(os.Args) > 1 && (os.Args[1] == "--version" || os.Args[1] == "version") {
		fmt.Printf("sutra-agent %s %s/%s\n", version, runtime.GOOS, runtime.GOARCH)
		return
	}
	if cfg.url == "" {
		fmt.Fprintln(os.Stderr, "MONITOR_URL is required")
		os.Exit(2)
	}
	local := strings.HasPrefix(cfg.url, "http://localhost") || strings.HasPrefix(cfg.url, "http://127.0.0.1") || strings.HasPrefix(cfg.url, "http://[::1]")
	if !strings.HasPrefix(cfg.url, "https://") && !local && !cfg.insecure {
		fmt.Fprintln(os.Stderr, "MONITOR_URL must be https:// (the agent sends a bearer credential). Set MONITOR_ALLOW_INSECURE_HTTP=true only for a trusted lab network.")
		os.Exit(2)
	}
	cred, err := loadCredential(cfg)
	if err != nil {
		logEvent("agent_start_error", map[string]any{"error": err.Error()})
		os.Exit(1)
	}
	failures := 0
	for {
		started := time.Now()
		err := heartbeat(cfg, &cred)
		if err == nil {
			failures = 0
		} else {
			failures++
			logEvent("heartbeat_error", map[string]any{"error": err.Error()})
			if _, dead := err.(rejected); dead && cfg.token != "" {
				if c, e := enroll(cfg); e == nil {
					cred, failures = c, 0
					logEvent("re_enrolled", nil)
				}
			}
		}
		wait := cfg.interval
		if failures > 0 {
			shift := failures
			if shift > 4 {
				shift = 4
			}
			wait = cfg.interval << shift
			if wait > time.Minute {
				wait = time.Minute
			}
		}
		if d := wait - time.Since(started); d > time.Second {
			time.Sleep(d)
		} else {
			time.Sleep(time.Second)
		}
	}
}
