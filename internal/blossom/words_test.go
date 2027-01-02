package blossom

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// What the file server writes may hold a person's name, and these errors are logged.
func TestAnErrorKeepsTheStatusAndCodeOnly(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"code":"not_allowed","message":"alice@example.com may not"}`))
	}))
	defer srv.Close()
	c, ctx, sha := NewClient(srv.URL), context.Background(), strings.Repeat("a", 64)
	_, upload := c.Upload(ctx, strings.NewReader("x"), "text/plain", "", "")
	_, _, download := c.Download(ctx, sha, nil)
	for name, err := range map[string]error{"upload": upload, "download": download, "delete": c.Delete(ctx, sha, "")} {
		if err == nil || strings.Contains(err.Error(), "alice") || !strings.Contains(err.Error(), "403") || !strings.Contains(err.Error(), "not_allowed") {
			t.Errorf("%s: %v", name, err)
		}
	}
}
