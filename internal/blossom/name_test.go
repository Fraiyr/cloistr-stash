package blossom

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

// Every call that names a blob takes its hash and nothing else, whoever asks.
func TestOnlyAHashNamesABlob(t *testing.T) {
	asked := 0
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { asked++ }))
	defer srv.Close()
	c := NewClient(srv.URL)
	for _, name := range []string{"metrics", "metrics#", "../metrics", "metrics?a", "", "admin/login"} {
		if _, _, err := c.Download(context.Background(), name, nil); !errors.Is(err, ErrNotFound) {
			t.Errorf("Download(%q): %v", name, err)
		}
		if ok, err := c.Exists(context.Background(), name); ok || err != nil {
			t.Errorf("Exists(%q) = %v, %v", name, ok, err)
		}
		if err := c.Delete(context.Background(), name, "Nostr x"); !errors.Is(err, ErrNotFound) {
			t.Errorf("Delete(%q): %v", name, err)
		}
	}
	if asked != 0 {
		t.Errorf("the file server was asked %d times", asked)
	}
}
