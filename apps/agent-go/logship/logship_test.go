package logship

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSplitGlobs(t *testing.T) {
	got := SplitGlobs(" /a/*.log, /b/x.log;;/c ")
	if len(got) != 3 || got[0] != "/a/*.log" || got[2] != "/c" {
		t.Fatalf("unexpected %v", got)
	}
}

func TestBufferDropsOldest(t *testing.T) {
	b := NewBuffer(2)
	b.Push(Line{Message: "1"})
	b.Push(Line{Message: "2"})
	b.Push(Line{Message: "3"})
	if b.Len() != 2 || b.Dropped() != 1 || b.Peek(1)[0].Message != "2" {
		t.Fatalf("len=%d dropped=%d", b.Len(), b.Dropped())
	}
	b.Ack(1)
	if b.Len() != 1 {
		t.Fatal("ack failed")
	}
}

func TestParseLine(t *testing.T) {
	l := ParseLine(`{"level":"error","msg":"boom","time":"2026-12-10T10:00:00Z"}`, "api", "h", time.Now())
	if l.Level != "error" || l.Message != "boom" || l.Timestamp != "2026-12-10T10:00:00Z" {
		t.Fatalf("%+v", l)
	}
	if got := ParseLine("2026 WARNING disk almost full", "s", "h", time.Now()); got.Level != "warning" {
		t.Fatalf("%+v", got)
	}
}

func TestTailHandlesAppendRotationAndTruncation(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "app.log")
	if err := os.WriteFile(p, []byte("old line\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	tl := &tailer{path: p}
	if err := tl.open(true); err != nil { // existing history is skipped
		t.Fatal(err)
	}
	noop := func(string, ...any) {}
	if got := tl.poll(1024, noop); len(got) != 0 {
		t.Fatalf("history shipped: %v", got)
	}
	f, _ := os.OpenFile(p, os.O_APPEND|os.O_WRONLY, 0o600)
	f.WriteString("a\npart")
	f.Close()
	if got := tl.poll(1024, noop); len(got) != 1 || got[0] != "a" {
		t.Fatalf("append: %v", got)
	}
	// finish the partial line, then rotate (rename + new file)
	f, _ = os.OpenFile(p, os.O_APPEND|os.O_WRONLY, 0o600)
	f.WriteString("ial\n")
	f.Close()
	if err := os.Rename(p, p+".1"); err != nil {
		t.Skip("rename of open file unsupported here:", err)
	}
	os.WriteFile(p, []byte("fresh\n"), 0o600)
	got := tl.poll(1024, noop)
	if len(got) != 2 || got[0] != "partial" || got[1] != "fresh" {
		t.Fatalf("rotation: %v", got)
	}
	// truncate in place
	os.WriteFile(p, []byte("x\n"), 0o600)
	if got := tl.poll(1024, noop); len(got) != 1 || got[0] != "x" {
		t.Fatalf("truncate: %v", got)
	}
}
