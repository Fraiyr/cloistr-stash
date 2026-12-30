package server

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"git.aegis-hq.xyz/coldforge/cloistr-stash/internal/blossom"
	"github.com/nbd-wtf/go-nostr"
)

// A 404 tells the app, and a public link's reader, that a file is gone for
// good. Every Blossom failure used to be answered with it, so a storage outage
// read as deleted files (found 2026-12-29 while building spec R49).
func TestOnlyAMissingBlobIsNotFound(t *testing.T) {
	const gone, down = http.StatusNotFound, http.StatusBadGateway
	for _, tc := range []struct{ blossom, want int }{
		{http.StatusNotFound, gone},
		{http.StatusGone, gone},
		{http.StatusInternalServerError, down},
		{http.StatusServiceUnavailable, down},
		{http.StatusTooManyRequests, down},
	} {
		s := setupTestServer(t)
		b := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(tc.blossom) }))
		t.Cleanup(b.Close)
		s.blossom = blossom.NewClient(b.URL)
		for _, p := range []string{"/api/files/" + realHash + "/download", "/public/" + realHash, "/api/public/" + realHash} {
			w := httptest.NewRecorder()
			s.mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, p, nil))
			if cc := w.Header().Get("Cache-Control"); cc != "no-store" {
				t.Errorf("GET %s = %d with Cache-Control %q, want no-store", p, w.Code, cc)
			}
			if w.Code != tc.want {
				t.Errorf("storage answered %d: GET %s = %d, want %d", tc.blossom, p, w.Code, tc.want)
			}
		}
	}
}

func TestUnreachableStorageIsNotNotFound(t *testing.T) {
	s := setupTestServer(t)
	b := httptest.NewServer(http.NotFoundHandler())
	b.Close()
	s.blossom = blossom.NewClient(b.URL)
	w := httptest.NewRecorder()
	s.mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/files/"+realHash+"/download", nil))
	if w.Code != http.StatusBadGateway {
		t.Errorf("unreachable storage: %d, want 502", w.Code)
	}
}

// A delete whose answer was lost is asked again. "Delete failed" for bytes that
// are already gone left a revoke unfinished for ever (cloistr-audit 2026-12-30).
func TestDeletingAMissingBlobIsNotFound(t *testing.T) {
	sk := nostr.GeneratePrivateKey()
	for _, tc := range []struct{ blossom, want int }{
		{http.StatusNotFound, http.StatusNotFound},
		{http.StatusGone, http.StatusNotFound},
		{http.StatusInternalServerError, http.StatusInternalServerError},
		{http.StatusBadRequest, http.StatusInternalServerError},
	} {
		s := setupTestServer(t)
		b := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(tc.blossom) }))
		t.Cleanup(b.Close)
		s.blossom = blossom.NewClient(b.URL)
		now := time.Now().Unix()
		auth := nostr.Event{Kind: 24242, CreatedAt: nostr.Timestamp(now), Tags: nostr.Tags{{"t", "delete"}, {"x", realHash}, {"expiration", fmt.Sprint(now + 300)}}}
		if err := auth.Sign(sk); err != nil {
			t.Fatal(err)
		}
		raw, _ := json.Marshal(auth)
		r := httptest.NewRequest(http.MethodDelete, "/api/files/"+realHash, nil)
		r.Header.Set("X-Blossom-Auth", "Nostr "+base64.StdEncoding.EncodeToString(raw))
		r.Header.Set("X-Stash-Record-Handled", "1")
		w := httptest.NewRecorder()
		s.mux.ServeHTTP(w, r)
		if w.Code != tc.want {
			t.Errorf("storage answered %d: DELETE = %d, want %d", tc.blossom, w.Code, tc.want)
		}
	}
}
