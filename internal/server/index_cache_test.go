package server

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

// The page names the scripts of one release. Kept by a browser, it showed the
// release before (stash !212).
func TestThePageIsAskedForEachTime(t *testing.T) {
	s := setupTestServer(t)
	s.webDir = t.TempDir()
	if err := os.WriteFile(filepath.Join(s.webDir, "index.html"), []byte("<!doctype html>"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/", "/index.html", "/folder/abc"} {
		w := httptest.NewRecorder()
		s.handleStatic(w, httptest.NewRequest("GET", path, nil))
		if got := w.Header().Get("Cache-Control"); got != "no-cache" {
			t.Errorf("%s: Cache-Control %q, want no-cache", path, got)
		}
	}
}
