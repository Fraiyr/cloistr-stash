package metadata

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/coder/websocket"
	"github.com/nbd-wtf/go-nostr"
)

// hangUpRelay takes an EVENT and closes the connection without an OK, `times`
// times, and after that says OK. got returns the ids it was sent.
func hangUpRelay(t *testing.T, times int) (url string, got func() []string) {
	t.Helper()
	var mu sync.Mutex
	var ids []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer func() { _ = c.CloseNow() }()
		for {
			_, data, err := c.Read(r.Context())
			if err != nil {
				return
			}
			var msg []json.RawMessage
			var ev nostr.Event
			if json.Unmarshal(data, &msg) != nil || len(msg) < 2 || string(msg[0]) != `"EVENT"` || json.Unmarshal(msg[1], &ev) != nil {
				continue
			}
			mu.Lock()
			ids = append(ids, ev.ID)
			n := len(ids)
			mu.Unlock()
			if n <= times {
				return
			}
			b, _ := json.Marshal([]any{"OK", ev.ID, true, ""})
			_ = c.Write(r.Context(), websocket.MessageText, b)
		}
	}))
	t.Cleanup(srv.Close)
	return "ws" + strings.TrimPrefix(srv.URL, "http"), func() []string {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(ids)
	}
}

func signedFileEvent(t *testing.T) *nostr.Event {
	t.Helper()
	ev := &nostr.Event{Kind: KindFileMetadata, CreatedAt: nostr.Now(), Tags: nostr.Tags{{"d", "file-1"}}, Content: "{}"}
	if err := ev.Sign(nostr.GeneratePrivateKey()); err != nil {
		t.Fatal(err)
	}
	return ev
}

// A relay that hangs up before its OK may have the record or not. go-nostr up to
// v0.52.3-cloistr.5.1 reported that as a success, so the file was called saved.
func TestNoOKIsNotSaved(t *testing.T) {
	publishers := map[string]func(*Store, context.Context, *nostr.Event) error{
		"file": (*Store).PublishFile, "folder": (*Store).PublishFolder, "share": (*Store).PublishShare, "deletion": (*Store).DeleteFile,
	}
	for name, publish := range publishers {
		t.Run(name, func(t *testing.T) {
			url, got := hangUpRelay(t, 99)
			ev := signedFileEvent(t)
			err := publish(connectedStore(t, url), context.Background(), ev)
			if !errors.Is(err, nostr.ErrNoOK) {
				t.Fatalf("err = %v, want ErrNoOK: nothing confirmed it", err)
			}
			if ids := got(); !slices.Equal(ids, []string{ev.ID, ev.ID}) {
				t.Errorf("sent %v, want the same event twice and no more", ids)
			}
		})
	}
}

func TestTheSameEventIsSentAgain(t *testing.T) {
	url, got := hangUpRelay(t, 1)
	ev := signedFileEvent(t)
	if err := connectedStore(t, url).PublishFile(context.Background(), ev); err != nil {
		t.Fatalf("the relay took it the second time: %v", err)
	}
	if ids := got(); !slices.Equal(ids, []string{ev.ID, ev.ID}) {
		t.Errorf("sent %v, want the same event twice", ids)
	}
}

func TestARefusedEventIsNotSentAgain(t *testing.T) {
	var sent int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer func() { _ = c.CloseNow() }()
		for {
			_, data, err := c.Read(r.Context())
			if err != nil {
				return
			}
			var msg []json.RawMessage
			var ev nostr.Event
			_ = json.Unmarshal(data, &msg)
			_ = json.Unmarshal(msg[1], &ev)
			sent++
			b, _ := json.Marshal([]any{"OK", ev.ID, false, "blocked: no"})
			_ = c.Write(r.Context(), websocket.MessageText, b)
		}
	}))
	t.Cleanup(srv.Close)
	s := NewStore("ws"+strings.TrimPrefix(srv.URL, "http"), slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err := s.Connect(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := s.PublishFile(context.Background(), signedFileEvent(t)); err == nil || errors.Is(err, nostr.ErrNoOK) {
		t.Fatalf("err = %v, want the refusal", err)
	}
	if sent != 1 {
		t.Errorf("sent %d times, want once", sent)
	}
}
