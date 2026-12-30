package server

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"testing"
	"time"

	"git.aegis-hq.xyz/coldforge/cloistr-stash/internal/blossom"
	"github.com/coder/websocket"
	"github.com/nbd-wtf/go-nostr"
)

// relayWith answers every REQ with these events (honouring until), then EOSE.
func relayWith(t *testing.T, events ...*nostr.Event) string {
	t.Helper()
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
			if json.Unmarshal(data, &msg) != nil || len(msg) < 3 || string(msg[0]) != `"REQ"` {
				continue
			}
			for _, ev := range events {
				b, _ := json.Marshal([]any{"EVENT", msg[1], ev})
				_ = c.Write(r.Context(), websocket.MessageText, b)
			}
			b, _ := json.Marshal([]any{"EOSE", msg[1]})
			_ = c.Write(r.Context(), websocket.MessageText, b)
		}
	}))
	t.Cleanup(srv.Close)
	return "ws" + strings.TrimPrefix(srv.URL, "http")
}

// strictRelay answers as a real relay does: only what the filter matches,
// newest first, and never more than max events however many are asked for.
func strictRelay(t *testing.T, max int, events ...*nostr.Event) string {
	return growingRelay(t, max, func(int) []*nostr.Event { return events })
}

// growingRelay is a strictRelay whose events may differ per REQ (counted from 1).
func growingRelay(t *testing.T, max int, at func(req int) []*nostr.Event) string {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer func() { _ = c.CloseNow() }()
		reqs := 0
		for {
			_, data, err := c.Read(r.Context())
			if err != nil {
				return
			}
			var msg []json.RawMessage
			var f nostr.Filter
			if json.Unmarshal(data, &msg) != nil || len(msg) < 3 || string(msg[0]) != `"REQ"` || json.Unmarshal(msg[2], &f) != nil {
				continue
			}
			reqs++
			var hits []*nostr.Event
			for _, ev := range at(reqs) {
				if f.Matches(ev) {
					hits = append(hits, ev)
				}
			}
			sort.SliceStable(hits, func(i, j int) bool { return hits[i].CreatedAt > hits[j].CreatedAt })
			for i, ev := range hits {
				if i == max {
					break
				}
				b, _ := json.Marshal([]any{"EVENT", msg[1], ev})
				_ = c.Write(r.Context(), websocket.MessageText, b)
			}
			b, _ := json.Marshal([]any{"EOSE", msg[1]})
			_ = c.Write(r.Context(), websocket.MessageText, b)
		}
	}))
	t.Cleanup(srv.Close)
	return "ws" + strings.TrimPrefix(srv.URL, "http")
}

// noticeRelay fails every lookup the way khatru does: NOTICE, then EOSE.
func noticeRelay(t *testing.T) string {
	t.Helper()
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
			if json.Unmarshal(data, &msg) != nil || len(msg) < 2 || string(msg[0]) != `"REQ"` {
				continue
			}
			_ = c.Write(r.Context(), websocket.MessageText, []byte(`["NOTICE","failed to fetch events"]`))
			b, _ := json.Marshal([]any{"EOSE", msg[1]})
			_ = c.Write(r.Context(), websocket.MessageText, b)
		}
	}))
	t.Cleanup(srv.Close)
	return "ws" + strings.TrimPrefix(srv.URL, "http")
}

// DELETE /api/files/{sha256} removes bytes, not the record that lists them.
// Space offered it on Stash files, which left files that could not be opened
// (cloistr-space 2026-12-29, spec R51).
func TestDeleteRefusesBytesStashStillLists(t *testing.T) {
	sk := nostr.GeneratePrivateKey()
	me := pub(sk)
	other := strings.Repeat("f", 64)
	ev := func(key string, kind int, at int64, tags ...nostr.Tag) *nostr.Event {
		e := &nostr.Event{Kind: kind, CreatedAt: nostr.Timestamp(at), Tags: tags, Content: "{}"}
		if err := e.Sign(key); err != nil {
			t.Fatal(err)
		}
		return e
	}
	file := func(at int64, tags ...nostr.Tag) *nostr.Event {
		return ev(sk, 30078, at, append(nostr.Tags{{"d", "f1"}}, tags...)...)
	}
	listed := file(100, nostr.Tag{"x", realHash})
	del := func(at int64) *nostr.Event { return ev(sk, 5, at, nostr.Tag{"a", fmt.Sprintf("30078:%s:f1", me)}) }

	// n records of other files, all in one second.
	burst := func(n int, at int64) (out []*nostr.Event) {
		for i := 0; i < n; i++ {
			out = append(out, ev(sk, 30078, at, nostr.Tag{"d", fmt.Sprint("b", i)}, nostr.Tag{"x", other}))
		}
		return out
	}

	for _, tc := range []struct {
		name    string
		relay   func(t *testing.T) string
		handled bool
		want    int
	}{
		{"no record names it", func(t *testing.T) string { return relayWith(t, file(100, nostr.Tag{"x", other})) }, false, 200},
		{"a live record names it", func(t *testing.T) string { return relayWith(t, listed) }, false, 409},
		{"in Trash", func(t *testing.T) string {
			return relayWith(t, file(100, nostr.Tag{"x", realHash}, nostr.Tag{"deleted_at", "90"}))
		}, false, 409},
		{"kept as an earlier version", func(t *testing.T) string {
			return relayWith(t, file(100, nostr.Tag{"x", other}, nostr.Tag{"v", realHash, "1"}))
		}, false, 409},
		{"the record was withdrawn", func(t *testing.T) string { return relayWith(t, listed, del(101)) }, false, 200},
		{"withdrawn, then written again", func(t *testing.T) string { return relayWith(t, del(99), listed) }, false, 409},
		{"a newer record no longer names it", func(t *testing.T) string {
			return relayWith(t, listed, file(105, nostr.Tag{"x", other}))
		}, false, 200},
		{"someone else's record", func(t *testing.T) string {
			return relayWith(t, ev(nostr.GeneratePrivateKey(), 30078, 100, nostr.Tag{"d", "z"}, nostr.Tag{"x", realHash}))
		}, false, 200},
		{"a sealed drive: cannot tell", func(t *testing.T) string { return relayWith(t, file(100, nostr.Tag{"q", "abc"})) }, false, 409},
		{"the relay never answers", func(t *testing.T) string { return newRelayStub(t, "silent").URL }, false, 503},
		{"the relay's lookup fails: NOTICE, then EOSE", noticeRelay, false, 503},
		{"named by a record paging cannot reach, in a second longer than an answer", func(t *testing.T) string {
			return strictRelay(t, 20, append(burst(30, 100), listed)...)
		}, false, 409},
		{"a second longer than an answer, with older records behind it", func(t *testing.T) string {
			return strictRelay(t, 20, append(burst(30, 200), file(100, nostr.Tag{"x", other}))...)
		}, false, 503},
		{"a record written while the records are read", func(t *testing.T) string {
			first := file(100, nostr.Tag{"x", other})
			late := ev(sk, 30078, 100, nostr.Tag{"d", "late"}, nostr.Tag{"x", other})
			return growingRelay(t, 500, func(req int) []*nostr.Event {
				if req < 4 { // by hash twice, then the first page
					return []*nostr.Event{first}
				}
				return []*nostr.Event{first, late}
			})
		}, false, 200},
		{"many short pages, read to the end", func(t *testing.T) string {
			var evs []*nostr.Event
			for i := int64(0); i < 5; i++ {
				evs = append(evs, ev(sk, 30078, 100+i, nostr.Tag{"d", fmt.Sprint("p", i)}, nostr.Tag{"x", other}))
			}
			return strictRelay(t, 2, evs...)
		}, false, 200},
		{"stash-core handles the record", func(t *testing.T) string { return relayWith(t, listed) }, true, 200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if tc.want == 503 {
				t.Parallel() // may wait for the query timeout
			}
			s := setupTestServer(t)
			deleted := 0
			b := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == http.MethodDelete {
					deleted++
				}
			}))
			t.Cleanup(b.Close)
			s.blossom = blossom.NewClient(b.URL)
			s.metadata = storeFor(t, tc.relay(t), true)
			auth := ev(sk, 24242, time.Now().Unix(), nostr.Tag{"t", "delete"}, nostr.Tag{"x", realHash},
				nostr.Tag{"expiration", fmt.Sprint(time.Now().Unix() + 300)})
			raw, _ := json.Marshal(auth)
			r := httptest.NewRequest(http.MethodDelete, "/api/files/"+realHash, nil)
			r.Header.Set("X-Blossom-Auth", "Nostr "+base64.StdEncoding.EncodeToString(raw))
			if tc.handled {
				r.Header.Set("X-Stash-Record-Handled", "1")
			}
			w := httptest.NewRecorder()
			s.mux.ServeHTTP(w, r)
			if w.Code != tc.want {
				t.Errorf("status %d (%s), want %d", w.Code, strings.TrimSpace(w.Body.String()), tc.want)
			}
			if gone := deleted > 0; gone != (tc.want == 200) {
				t.Errorf("bytes deleted = %v with status %d", gone, w.Code)
			}
		})
	}
}
