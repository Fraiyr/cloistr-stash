package server

import (
	"net/http/httptest"
	"strings"
	"testing"
)

// The app and the embed run only scripts this server serves, and WebAssembly.
func TestAppPagesHaveAScriptPolicy(t *testing.T) {
	s := setupTestServer(t)
	for _, p := range []string{"/", "/files", "/embed/files"} {
		w := httptest.NewRecorder()
		s.setFrameHeaders(w, httptest.NewRequest("GET", p, nil).URL)
		csp := w.Header().Get("Content-Security-Policy")
		if !strings.Contains(csp, "script-src 'self' 'wasm-unsafe-eval'") || strings.Contains(csp, "unsafe-inline") || strings.Contains(csp, "'unsafe-eval'") {
			t.Errorf("GET %s: policy %q", p, csp)
		}
		if !strings.HasPrefix(csp, "frame-ancestors ") {
			t.Errorf("GET %s: framing rule lost: %q", p, csp)
		}
	}
}
