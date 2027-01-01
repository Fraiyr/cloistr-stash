package server

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"git.aegis-hq.xyz/coldforge/cloistr-stash/internal/blossom"
)

// The server asks the file server from inside, where pages answer that are
// closed to the outside. What stood in place of the hash was asked for as it
// was, so its /metrics could be read through a download (found 2027-01-01).
func TestOnlyAHashReachesTheFileServer(t *testing.T) {
	s := setupTestServer(t)
	var asked []string
	b := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.URL.String())
		_, _ = w.Write([]byte("internal"))
	}))
	t.Cleanup(b.Close)
	s.blossom = blossom.NewClient(b.URL)
	for _, name := range []string{
		"metrics", "api%2Fstats", "..%2Fmetrics", "metrics%3Fa=b", realHash + "%2F..%2Fmetrics", realHash + "%0A", realHash[:63], realHash + "0",
	} {
		for _, p := range []string{"/api/files/" + name + "/download", "/api/files/" + name, "/public/" + name, "/api/public/" + name} {
			w := httptest.NewRecorder()
			s.mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, p, nil))
			if w.Code < 400 || w.Code >= 500 {
				t.Errorf("GET %s = %d, want it refused", p, w.Code)
			}
		}
	}
	if len(asked) > 0 {
		t.Errorf("the file server was asked for %q", asked)
	}
	w := httptest.NewRecorder()
	s.mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/files/"+realHash+"/download", nil))
	if w.Code != http.StatusOK || len(asked) != 1 {
		t.Errorf("a real hash: %d after %q, want 200 after one request", w.Code, asked)
	}
}

// An answer of the file server that points elsewhere is not followed: it could
// lead to any address inside. It reads as storage that does not answer.
func TestARedirectIsNotFollowed(t *testing.T) {
	s := setupTestServer(t)
	followed := false
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		followed = true
		_, _ = w.Write([]byte("internal"))
	}))
	t.Cleanup(other.Close)
	b := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other.URL+"/metrics", http.StatusTemporaryRedirect)
	}))
	t.Cleanup(b.Close)
	s.blossom = blossom.NewClient(b.URL)
	for _, p := range []string{"/api/files/" + realHash + "/download", "/public/" + realHash} {
		w := httptest.NewRecorder()
		s.mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, p, nil))
		if w.Code != http.StatusBadGateway || followed {
			t.Errorf("GET %s = %d, followed: %v; want 502 and not followed", p, w.Code, followed)
		}
	}
}
