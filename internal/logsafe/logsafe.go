// Package logsafe is the server's logger. Whatever a line is given, it writes no
// whole hash, key or id, no token, no e-mail address and no whole internet
// address, wherever that stands: in a field, in the message, or inside an error
// text from a library or another server (a URL, a relay filter). Done here and
// not where each line is written, so that a new line cannot forget it.
package logsafe

import (
	"fmt"
	"io"
	"log/slog"
	"net/netip"
	"regexp"
	"strings"
)

// Keep is how much of an id a line shows.
const Keep = 8

// maxError is how much of an error text a line shows; others write them.
const maxError = 300

var masks = []struct {
	re *regexp.Regexp
	to func(string) string
}{
	// A signed token or a Nostr authorisation: base64 of a JSON object.
	{regexp.MustCompile(`eyJ[A-Za-z0-9+/=_.\-]{8,}`), fixed("(token)")},
	{regexp.MustCompile(`(?i)\b(bearer|basic) +[A-Za-z0-9+/=_.\-]{8,}`), fixed("(token)")},
	{regexp.MustCompile(`\bnsec1[a-z0-9]{6,}`), fixed("(key)")},
	// user:password@ in an address.
	{regexp.MustCompile(`://[^/\s@"']+@`), fixed("://…@")},
	{regexp.MustCompile(`[\pL\pN._%+\-]+@[\pL\pN\-]+(\.[\pL\pN\-]+)+`), fixed("(e-mail)")},
	{regexp.MustCompile(`\bn(pub|ote|profile|event|addr)1[a-z0-9]{10,}`), func(s string) string { return s[:strings.IndexByte(s, '1')+5] + "…" }},
	// Hex of 16 characters or more: file hashes, public keys, event, folder and
	// share ids, and the shorter pieces of them that some lines cut themselves.
	{regexp.MustCompile(`[0-9a-fA-F]{16,}`), func(s string) string { return s[:Keep] + "…" }},
	{regexp.MustCompile(`\b\d{1,3}(\.\d{1,3}){3}\b`), network},
	{regexp.MustCompile(`[0-9a-fA-F:]*:[0-9a-fA-F:]*:[0-9a-fA-F:.]*`), network},
}

func fixed(to string) func(string) string { return func(string) string { return to } }

// network keeps the /24 or /48 of an address, and leaves what is not one.
func network(s string) string {
	a, err := netip.ParseAddr(s)
	if err != nil || a.IsLoopback() || a.IsUnspecified() {
		return s
	}
	bits := 48
	if a.Is4() {
		bits = 24
	}
	p, _ := a.Prefix(bits)
	return p.String()
}

// Shorten masks what must not stand whole in a line.
func Shorten(s string) string {
	for _, m := range masks {
		s = m.re.ReplaceAllStringFunc(s, m.to)
	}
	return s
}

// Level reads LOG_LEVEL: debug, info, warn or error. Empty is info.
func Level(name string) (slog.Level, error) {
	var l slog.Level
	if name == "" {
		return slog.LevelInfo, nil
	}
	if err := l.UnmarshalText([]byte(name)); err != nil {
		return slog.LevelInfo, fmt.Errorf("LOG_LEVEL %q is not debug, info, warn or error; using info", name)
	}
	return l, nil
}

// New returns a JSON logger that writes to w.
func New(w io.Writer, level slog.Level) *slog.Logger {
	return slog.New(slog.NewJSONHandler(w, &slog.HandlerOptions{
		Level: level,
		ReplaceAttr: func(groups []string, a slog.Attr) slog.Attr {
			if len(groups) == 0 && (a.Key == slog.TimeKey || a.Key == slog.LevelKey) {
				return a
			}
			a.Key = Shorten(a.Key)
			switch v := a.Value.Resolve(); v.Kind() {
			case slog.KindString:
				a.Value = slog.StringValue(Shorten(v.String()))
			case slog.KindAny:
				if err, ok := v.Any().(error); ok {
					a.Value = slog.StringValue(cut(Shorten(err.Error())))
				} else if s := fmt.Sprint(v.Any()); Shorten(s) != s {
					a.Value = slog.StringValue(Shorten(s)) // as text, only when something had to go
				}
			}
			return a
		},
	}))
}

func cut(s string) string {
	if r := []rune(s); len(r) > maxError {
		return string(r[:maxError]) + "…"
	}
	return s
}
