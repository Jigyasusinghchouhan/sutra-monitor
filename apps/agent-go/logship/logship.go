// Package logship tails log files and ships them in batches to POST /api/logs/ingest.
//
// It is strictly opt-in: Start does nothing unless MONITOR_LOG_FILES (comma/semicolon separated globs) is set.
// Secrets are redacted server-side at ingest; the agent never interprets them. Memory is bounded: when the
// server is unreachable the oldest buffered lines are dropped (and counted) rather than growing without limit.
//
// Environment:
//
//	MONITOR_LOG_FILES            globs to tail, e.g. /var/log/myapp/*.log,/var/log/nginx/error.log
//	MONITOR_LOG_SERVICE          optional service name attached to every line (default: file base name)
//	MONITOR_LOG_BUFFER_LINES     max buffered lines (default 20000)
//	MONITOR_LOG_BATCH_LINES      lines per request (default 500, server max 1000)
package logship

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Line is one entry in the ingest wire format.
type Line struct {
	Timestamp string            `json:"timestamp"`
	Level     string            `json:"level,omitempty"`
	Message   string            `json:"message"`
	Service   string            `json:"service,omitempty"`
	Host      string            `json:"host,omitempty"`
	Tags      map[string]string `json:"tags,omitempty"`
}

// Config controls the shipper.
type Config struct {
	URL          string // base URL of the monitor, e.g. https://monitor.example.com
	Credential   string // agent bearer credential
	Globs        []string
	Service      string
	Host         string
	BufferLines  int
	BatchLines   int
	PollInterval time.Duration
	FlushEvery   time.Duration
	MaxLineBytes int
	Logf         func(format string, args ...any)
	HTTPClient   *http.Client
}

// ConfigFromEnv returns nil when log shipping is not configured (the default).
func ConfigFromEnv(url, credential, host string) *Config {
	raw := strings.TrimSpace(os.Getenv("MONITOR_LOG_FILES"))
	if raw == "" {
		return nil
	}
	return &Config{
		URL: url, Credential: credential, Host: host,
		Globs:       SplitGlobs(raw),
		Service:     os.Getenv("MONITOR_LOG_SERVICE"),
		BufferLines: envInt("MONITOR_LOG_BUFFER_LINES", 20000),
		BatchLines:  envInt("MONITOR_LOG_BATCH_LINES", 500),
	}
}

// SplitGlobs splits a comma/semicolon separated list, trimming blanks.
func SplitGlobs(raw string) []string {
	var out []string
	for _, p := range strings.FieldsFunc(raw, func(r rune) bool { return r == ',' || r == ';' }) {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

func envInt(name string, def int) int {
	if n, err := strconv.Atoi(os.Getenv(name)); err == nil && n > 0 {
		return n
	}
	return def
}

func (c *Config) defaults() {
	if c.BufferLines <= 0 {
		c.BufferLines = 20000
	}
	if c.BatchLines <= 0 || c.BatchLines > 1000 {
		c.BatchLines = 500
	}
	if c.PollInterval <= 0 {
		c.PollInterval = time.Second
	}
	if c.FlushEvery <= 0 {
		c.FlushEvery = 2 * time.Second
	}
	if c.MaxLineBytes <= 0 {
		c.MaxLineBytes = 16 * 1024
	}
	if c.Logf == nil {
		c.Logf = func(string, ...any) {}
	}
	if c.HTTPClient == nil {
		c.HTTPClient = &http.Client{Timeout: 20 * time.Second}
	}
}

// Buffer is a bounded FIFO that drops the oldest entries when full.
type Buffer struct {
	mu      sync.Mutex
	lines   []Line
	max     int
	dropped int
}

func NewBuffer(max int) *Buffer { return &Buffer{max: max} }

func (b *Buffer) Push(l Line) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if len(b.lines) >= b.max {
		b.lines = b.lines[1:]
		b.dropped++
	}
	b.lines = append(b.lines, l)
}

// Peek returns up to n lines without removing them; Ack removes them once the server accepted the batch.
func (b *Buffer) Peek(n int) []Line {
	b.mu.Lock()
	defer b.mu.Unlock()
	if n > len(b.lines) {
		n = len(b.lines)
	}
	return append([]Line(nil), b.lines[:n]...)
}

func (b *Buffer) Ack(n int) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if n > len(b.lines) {
		n = len(b.lines)
	}
	b.lines = b.lines[n:]
}

func (b *Buffer) Len() int     { b.mu.Lock(); defer b.mu.Unlock(); return len(b.lines) }
func (b *Buffer) Dropped() int { b.mu.Lock(); defer b.mu.Unlock(); return b.dropped }

// tailer follows one file across appends, truncation and rotation (rename/create).
type tailer struct {
	path    string
	f       *os.File
	info    os.FileInfo
	offset  int64
	partial []byte
}

var levelRe = regexp.MustCompile(`(?i)\b(trace|debug|info|notice|warn(?:ing)?|err(?:or)?|crit(?:ical)?|fatal|panic)\b`)

// ParseLine turns raw text into a Line. JSON lines contribute message/level/timestamp when present.
func ParseLine(text, service, host string, now time.Time) Line {
	l := Line{Timestamp: now.UTC().Format(time.RFC3339Nano), Message: text, Service: service, Host: host}
	if strings.HasPrefix(text, "{") {
		var m map[string]any
		if json.Unmarshal([]byte(text), &m) == nil {
			for _, k := range []string{"message", "msg"} {
				if s, ok := m[k].(string); ok && s != "" {
					l.Message = s
					break
				}
			}
			for _, k := range []string{"level", "severity"} {
				if s, ok := m[k].(string); ok {
					l.Level = s
					break
				}
			}
			for _, k := range []string{"timestamp", "time", "ts"} {
				if s, ok := m[k].(string); ok {
					if _, err := time.Parse(time.RFC3339Nano, s); err == nil {
						l.Timestamp = s
					}
					break
				}
			}
			if l.Level != "" {
				return l
			}
		}
	}
	if m := levelRe.FindString(l.Message); m != "" {
		l.Level = strings.ToLower(m)
	}
	return l
}

// Shipper owns the tailers, the buffer and the sender loop.
type Shipper struct {
	cfg     Config
	buf     *Buffer
	tailers map[string]*tailer
	started map[string]bool // files that existed before we began (tailed from EOF)
}

func New(cfg Config) *Shipper {
	cfg.defaults()
	return &Shipper{cfg: cfg, buf: NewBuffer(cfg.BufferLines), tailers: map[string]*tailer{}, started: map[string]bool{}}
}

// Start runs until ctx is cancelled. It is a no-op returning immediately when no globs are configured.
func (s *Shipper) Start(ctx context.Context) {
	if len(s.cfg.Globs) == 0 {
		return
	}
	first := true
	poll := time.NewTicker(s.cfg.PollInterval)
	flush := time.NewTicker(s.cfg.FlushEvery)
	defer poll.Stop()
	defer flush.Stop()
	backoff := time.Duration(0)
	var retryAt time.Time
	for {
		select {
		case <-ctx.Done():
			s.closeAll()
			return
		case <-poll.C:
			s.scan(first)
			first = false
			s.readAll()
		case <-flush.C:
			if time.Now().Before(retryAt) {
				continue
			}
			if err := s.flushOnce(ctx); err != nil {
				if backoff == 0 {
					backoff = 2 * time.Second
				} else if backoff < time.Minute {
					backoff *= 2
				}
				retryAt = time.Now().Add(backoff)
				s.cfg.Logf("log shipping failed (retry in %s, %d buffered, %d dropped): %v", backoff, s.buf.Len(), s.buf.Dropped(), err)
			} else {
				backoff = 0
			}
		}
	}
}

// scan expands globs and opens tailers for new files. Files present at startup are tailed from the end
// (no history flood); files that appear later are read from the beginning.
func (s *Shipper) scan(initial bool) {
	for _, g := range s.cfg.Globs {
		matches, err := filepath.Glob(g)
		if err != nil {
			s.cfg.Logf("bad log glob %q: %v", g, err)
			continue
		}
		for _, p := range matches {
			if _, ok := s.tailers[p]; ok {
				continue
			}
			st, err := os.Stat(p)
			if err != nil || !st.Mode().IsRegular() {
				continue
			}
			t := &tailer{path: p}
			if err := t.open(initial); err != nil {
				s.cfg.Logf("cannot tail %s: %v", p, err)
				continue
			}
			s.tailers[p] = t
		}
	}
}

func (t *tailer) open(fromEnd bool) error {
	f, err := os.Open(t.path)
	if err != nil {
		return err
	}
	info, err := f.Stat()
	if err != nil {
		f.Close()
		return err
	}
	t.f, t.info, t.offset, t.partial = f, info, 0, nil
	if fromEnd {
		t.offset = info.Size()
		if _, err := f.Seek(t.offset, io.SeekStart); err != nil {
			f.Close()
			t.f = nil
			return err
		}
	}
	return nil
}

func (s *Shipper) readAll() {
	for path, t := range s.tailers {
		svc := s.cfg.Service
		if svc == "" {
			svc = strings.TrimSuffix(filepath.Base(path), filepath.Ext(path))
		}
		for _, text := range t.poll(s.cfg.MaxLineBytes, s.cfg.Logf) {
			s.buf.Push(ParseLine(text, svc, s.cfg.Host, time.Now()))
		}
	}
}

// poll returns complete new lines, handling truncation and rotation.
func (t *tailer) poll(maxLine int, logf func(string, ...any)) []string {
	var out []string
	if t.f == nil {
		if t.open(false) != nil {
			return nil
		}
	}
	out = append(out, t.drain(maxLine)...)
	cur, err := os.Stat(t.path)
	switch {
	case err != nil:
		// file moved away and not yet recreated: keep the old handle (drained above) and wait
	case !os.SameFile(t.info, cur):
		// rotated: the old handle was drained above, now follow the new file from its start
		t.f.Close()
		if err := t.open(false); err != nil {
			logf("reopen after rotation failed for %s: %v", t.path, err)
			t.f = nil
			return out
		}
		out = append(out, t.drain(maxLine)...)
	case cur.Size() < t.offset:
		// truncated in place (copytruncate)
		t.offset, t.partial = 0, nil
		if _, err := t.f.Seek(0, io.SeekStart); err == nil {
			out = append(out, t.drain(maxLine)...)
		}
	}
	return out
}

func (t *tailer) drain(maxLine int) []string {
	var out []string
	chunk := make([]byte, 64*1024)
	for {
		n, err := t.f.Read(chunk)
		if n > 0 {
			t.offset += int64(n)
			t.partial = append(t.partial, chunk[:n]...)
			for {
				i := bytes.IndexByte(t.partial, '\n')
				if i < 0 {
					break
				}
				if line := strings.TrimRight(string(t.partial[:i]), "\r"); strings.TrimSpace(line) != "" {
					out = append(out, truncate(line, maxLine))
				}
				t.partial = t.partial[i+1:]
			}
			if len(t.partial) > maxLine { // an unterminated giant line must not grow forever
				out = append(out, truncate(string(t.partial), maxLine))
				t.partial = nil
			}
		}
		if err != nil || n == 0 {
			return out
		}
	}
}

func truncate(s string, max int) string {
	if len(s) > max {
		return s[:max]
	}
	return s
}

func (s *Shipper) closeAll() {
	for _, t := range s.tailers {
		if t.f != nil {
			t.f.Close()
		}
	}
}

// flushOnce sends buffered lines in batches; lines are removed only after the server accepted them.
func (s *Shipper) flushOnce(ctx context.Context) error {
	for s.buf.Len() > 0 {
		batch := s.buf.Peek(s.cfg.BatchLines)
		if err := s.send(ctx, batch); err != nil {
			return err
		}
		s.buf.Ack(len(batch))
	}
	return nil
}

func (s *Shipper) send(ctx context.Context, batch []Line) error {
	body, err := json.Marshal(map[string]any{"lines": batch})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(s.cfg.URL, "/")+"/api/logs/ingest", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+s.cfg.Credential)
	req.Header.Set("Content-Type", "application/json")
	resp, err := s.cfg.HTTPClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<20))
	switch {
	case resp.StatusCode >= 200 && resp.StatusCode < 300:
		return nil
	case resp.StatusCode == http.StatusBadRequest || resp.StatusCode == http.StatusRequestEntityTooLarge:
		// A batch the server will never accept must not block the queue forever: drop it loudly.
		s.cfg.Logf("server rejected a log batch (%d); dropping %d lines", resp.StatusCode, len(batch))
		return nil
	default:
		return fmt.Errorf("ingest returned HTTP %d", resp.StatusCode)
	}
}
