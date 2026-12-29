package server

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"git.aegis-hq.xyz/coldforge/cloistr-stash/internal/blossom"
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
