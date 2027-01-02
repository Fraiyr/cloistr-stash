package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"git.aegis-hq.xyz/coldforge/cloistr-common/logsafe"
	"git.aegis-hq.xyz/coldforge/cloistr-stash/internal/auth"
	"git.aegis-hq.xyz/coldforge/cloistr-stash/internal/blossom"
	"git.aegis-hq.xyz/coldforge/cloistr-stash/internal/metadata"
	"github.com/nbd-wtf/go-nostr"
)

type lockedBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}
func (l *lockedBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

// Every line that one upload, one share, one download and one deletion write,
// when they work and when the file server fails, searched for the file's name,
// its whole hash, the keys of the people, a token and an internet address; also at
// debug level.
func TestLogLinesNameNoFileHashOrPerson(t *testing.T) {
	sk, friend := nostr.GeneratePrivateKey(), pub(nostr.GeneratePrivateKey())
	me := pub(sk)
	body := []byte("what is in the file")
	sum := sha256.Sum256(body)
	hash := hex.EncodeToString(sum[:])
	const name, folderName = "Payslip-Zebra.pdf", "Divorce-Zebra"

	signed := func(kind int, content string, tags ...nostr.Tag) *nostr.Event {
		e := &nostr.Event{Kind: kind, CreatedAt: nostr.Now(), Tags: tags, Content: content}
		if err := e.Sign(sk); err != nil {
			t.Fatal(err)
		}
		return e
	}
	header := func(verb string) string {
		raw, _ := json.Marshal(signed(24242, "", nostr.Tag{"t", verb}, nostr.Tag{"x", hash}, nostr.Tag{"expiration", fmt.Sprint(time.Now().Unix() + 300)}))
		return "Nostr " + base64.StdEncoding.EncodeToString(raw)
	}

	for _, mode := range []string{"works", "refuses", "gone away"} {
		t.Run(mode, func(t *testing.T) {
			b := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if mode == "refuses" { // and says which file, whose and what it is called
					http.Error(w, "no-room: "+name+" by "+friend+", "+hash+" of "+me+" "+r.Header.Get("Authorization")+r.Header.Get("X-Blossom-Auth")+" from 203.0.113.77", http.StatusInternalServerError)
					return
				}
				switch r.Method {
				case http.MethodPut:
					_, _ = io.Copy(io.Discard, r.Body)
					_ = json.NewEncoder(w).Encode(map[string]any{"sha256": hash, "size": len(body), "url": "http://x/" + hash})
				case http.MethodGet:
					_, _ = w.Write(body)
				}
			}))
			defer b.Close()
			if mode == "gone away" {
				b.Close()
			}
			out := &lockedBuffer{}
			logger := slog.New(logsafe.New(out, slog.LevelDebug))
			s := setupTestServer(t)
			s.logger = logger
			s.authMiddle = auth.NewAuthMiddleware(s.whitelist, "", logger)
			s.mux = http.NewServeMux()
			s.registerRoutes()
			s.blossom = blossom.NewClient(b.URL)
			st := metadata.NewStore(newRelayStub(t, "accept").URL, logger)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			if err := st.Connect(ctx); err != nil {
				t.Fatal(err)
			}
			s.metadata = st

			do := func(method, path, verb, ctype string, b io.Reader) {
				r := httptest.NewRequest(method, path, b)
				if verb != "" {
					r.Header.Set("X-Blossom-Auth", header(verb))
				}
				if ctype != "" {
					r.Header.Set("Content-Type", ctype)
				}
				w := httptest.NewRecorder()
				s.mux.ServeHTTP(w, r)
				if want := mode == "works"; want != (w.Code < 300) && strings.Contains(path, "/files") {
					t.Errorf("%s %s: status %d (%s)", method, path, w.Code, w.Body.String())
				}
			}
			var form bytes.Buffer
			mw := multipart.NewWriter(&form)
			part, _ := mw.CreateFormFile("file", name)
			_, _ = part.Write(body)
			_ = mw.Close()
			do("POST", "/api/files", "upload", mw.FormDataContentType(), &form)
			do("GET", "/api/files/"+hash+"/download?public=1", "", "", nil)
			share, _ := json.Marshal(signed(metadata.KindFileShare, name, nostr.Tag{"d", hash[:32]}, nostr.Tag{"p", friend}))
			s.handleCreateShare(httptest.NewRecorder(), httptest.NewRequest("POST", "/api/shares", bytes.NewReader(share)))
			folder, _ := json.Marshal(signed(metadata.KindFolderMetadata, `{"name":"`+folderName+`"}`, nostr.Tag{"d", hash[:32]}))
			s.handleCreateFolder(httptest.NewRecorder(), httptest.NewRequest("POST", "/api/folders", bytes.NewReader(folder)))
			do("DELETE", "/api/files/"+hash, "delete", "", nil)

			lines := out.String()
			t.Log("\n" + lines)
			for what, secret := range map[string]string{
				"the file's name": name, "the folder's name": folderName, "the file's hash": hash[:9], "the owner's key": me[:9], "the other person's key": friend[:8], "a token": "eyJ", "an address": "203.0.113.77",
			} {
				if strings.Contains(lines, secret) {
					t.Errorf("%s is in the log", what)
				}
			}
			// The lines are there, or this proves nothing.
			want := map[string][]string{
				"works":     {"file uploaded", "public link download", "share created", "folder created", "file deleted"},
				"refuses":   {"failed to upload to blossom", "failed to download file", "failed to delete file", "status 500 (no-room)"},
				"gone away": {"failed to upload to blossom", "failed to download file", "failed to delete file", `"sha256":"` + hash[:8] + `..."`},
			}[mode]
			for _, w := range want {
				if !strings.Contains(lines, w) {
					t.Errorf("no line with %q", w)
				}
			}
		})
	}
}

// A share without a recipient used to end in a panic while its line was written.
func TestAShareWithoutARecipientDoesNotPanic(t *testing.T) {
	s := setupTestServer(t)
	s.metadata = storeFor(t, newRelayStub(t, "accept").URL, true)
	e := &nostr.Event{Kind: metadata.KindFileShare, CreatedAt: nostr.Now(), Tags: nostr.Tags{{"d", "x"}}}
	if err := e.Sign(nostr.GeneratePrivateKey()); err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(e)
	w := httptest.NewRecorder()
	s.handleCreateShare(w, httptest.NewRequest("POST", "/api/shares", bytes.NewReader(raw)))
	if w.Code != http.StatusOK {
		t.Errorf("status %d", w.Code)
	}
}
