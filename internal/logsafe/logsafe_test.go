package logsafe

import (
	"bytes"
	"errors"
	"fmt"
	"log"
	"log/slog"
	"strings"
	"testing"
)

const id = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

func TestNoLineShowsAWholeID(t *testing.T) {
	var out bytes.Buffer
	l := New(&out, slog.LevelInfo)
	l.Info("about "+id, "sha256", id, "short", id[:16]+"...", "folder", id[:32])
	l.Error("failed", "error", fmt.Errorf("get: %w", errors.New(`Get "http://files/`+id+`": refused`)))
	l.Warn("relay", "error", fmt.Errorf("couldn't subscribe to %v", []any{map[string]any{"authors": []string{id}}}))
	l.With("owner", id).WithGroup("g").Info("x", "list", []string{id, "b"}, slog.Group("in", "pubkey", id), "upper", strings.ToUpper(id))
	if s := strings.ToLower(out.String()); strings.Contains(s, id[:Keep+1]) {
		t.Errorf("more than %d characters of an id:\n%s", Keep, s)
	}
	if n := strings.Count(strings.ToLower(out.String()), id[:Keep]+"…"); n != 10 {
		t.Errorf("%d shortened ids, want 10:\n%s", n, out.String())
	}
}

// Lines that do not come from our own calls: libraries and net/http use log.Print.
func TestTheStandardLoggerIsShortenedToo(t *testing.T) {
	var out bytes.Buffer
	old := slog.Default()
	flags, w := log.Flags(), log.Writer()
	t.Cleanup(func() { slog.SetDefault(old); log.SetFlags(flags); log.SetOutput(w) })
	slog.SetDefault(New(&out, slog.LevelInfo))
	log.Printf("http: panic serving: %s", id)
	if s := out.String(); !strings.Contains(s, id[:Keep]+"…") || strings.Contains(s, id[:Keep+1]) {
		t.Errorf("got %s", s)
	}
}

func TestOrdinaryTextStaysAsItIs(t *testing.T) {
	for _, s := range []string{"application/octet-stream", "http://cloistr-blossom.cloistr.svc:8085", "deadbeef", "1735689600", ""} {
		if got := Shorten(s); got != s {
			t.Errorf("Shorten(%q) = %q", s, got)
		}
	}
	var out bytes.Buffer
	New(&out, slog.LevelInfo).Info("n", "count", 1234567890123456789, "error", errors.New("plain"))
	if s := out.String(); !strings.Contains(s, `"count":1234567890123456789`) || !strings.Contains(s, `"error":"plain"`) {
		t.Errorf("got %s", s)
	}
}

func TestTokensMailAndAddressesAreMasked(t *testing.T) {
	for in, want := range map[string]string{
		"Authorization: Nostr eyJpZCI6IjAxMjM0NTY3ODkifQ==":              "Authorization: Nostr (token)",
		"bad Bearer abcdef.ghijkl-mnop":                                  "bad (token)",
		"nsec1qqqqqqqqqqqqq":                                             "(key)",
		"npub1qwertyuiopasdfgh":                                          "npub1qwer…",
		"postgres://drive:hunter22@db:5432/x":                            "postgres://…@db:5432/x",
		"no mailbox for zebra.quill@example.org here":                    "no mailbox for (e-mail) here",
		"read tcp 10.0.0.169:443->203.0.113.77:51234: reset":             "read tcp 10.0.0.0/24:443->203.0.113.0/24:51234: reset",
		"http: panic serving [2001:db8:1:2:3:4:5:6]:80":                  "http: panic serving [2001:db8:1::/48]:80",
		"dial tcp 127.0.0.1:8085: refused at 12:30:45, 2026-12-31T10:20": "dial tcp 127.0.0.1:8085: refused at 12:30:45, 2026-12-31T10:20",
	} {
		if got := Shorten(in); got != want {
			t.Errorf("Shorten(%q)\n got %q\nwant %q", in, got, want)
		}
	}
}

func TestAnErrorTextIsCut(t *testing.T) {
	var out bytes.Buffer
	New(&out, slog.LevelInfo).Error("x", "error", errors.New(strings.Repeat("ä ", 5000)))
	if out.Len() > 1000 {
		t.Errorf("%d bytes", out.Len())
	}
}

func TestLevel(t *testing.T) {
	for name, want := range map[string]slog.Level{"": slog.LevelInfo, "debug": slog.LevelDebug, "WARN": slog.LevelWarn, "error": slog.LevelError} {
		l, err := Level(name)
		if err != nil || l != want {
			t.Errorf("Level(%q) = %v, %v", name, l, err)
		}
		var out bytes.Buffer
		New(&out, l).Info("here")
		if shown := out.Len() > 0; shown != (want <= slog.LevelInfo) {
			t.Errorf("LOG_LEVEL=%q: an info line shown = %v", name, shown)
		}
	}
	if l, err := Level("loud"); err == nil || l != slog.LevelInfo {
		t.Errorf("a wrong name: %v, %v", l, err)
	}
}
