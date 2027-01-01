package server

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"git.aegis-hq.xyz/coldforge/cloistr-stash/internal/blossom"
)

// A player that jumps forward in a video asks for a part of the file. The part,
// and every header that describes it, comes from the file server.
func TestDownloadPassesOnAPart(t *testing.T) {
	const etag = `"v1"`
	ranges := true
	var got http.Header
	s := setupTestServer(t)
	b := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Header.Clone()
		if !ranges { // a file server that knows no Range sends the whole file
			_, _ = w.Write([]byte("0123456789"))
			return
		}
		w.Header().Set("ETag", etag)
		w.Header().Set("X-Internal", "secret")
		http.ServeContent(w, r, "", time.Time{}, bytes.NewReader([]byte("0123456789")))
	}))
	t.Cleanup(b.Close)
	s.blossom = blossom.NewClient(b.URL)

	for _, tc := range []struct {
		name, query, rng, ifRange string
		noRanges                  bool
		status                    int
		body, contentRange        string
	}{
		{name: "whole", status: 200, body: "0123456789"},
		{name: "middle", rng: "bytes=2-4", status: 206, body: "234", contentRange: "bytes 2-4/10"},
		{name: "from there on", rng: "bytes=7-", status: 206, body: "789", contentRange: "bytes 7-9/10"},
		{name: "same version", rng: "bytes=2-4", ifRange: etag, status: 206, body: "234", contentRange: "bytes 2-4/10"},
		{name: "another version", rng: "bytes=2-4", ifRange: `"old"`, status: 200, body: "0123456789"},
		{name: "past the end", rng: "bytes=50-", status: 416, contentRange: "bytes */10"},
		{name: "counted link", query: "?public", rng: "bytes=2-4", status: 200, body: "0123456789"},
		{name: "limited link", query: "?max_downloads=9", rng: "bytes=2-4", status: 200, body: "0123456789"},
		{name: "file server without Range", noRanges: true, rng: "bytes=2-4", status: 200, body: "0123456789"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ranges = !tc.noRanges
			r := httptest.NewRequest(http.MethodGet, "/api/files/"+realHash+"/download"+tc.query, nil)
			if tc.rng != "" {
				r.Header.Set("Range", tc.rng)
			}
			if tc.ifRange != "" {
				r.Header.Set("If-Range", tc.ifRange)
			}
			r.Header.Set("Cookie", "session=x")
			w := httptest.NewRecorder()
			s.mux.ServeHTTP(w, r)
			if w.Code != tc.status || w.Header().Get("Content-Range") != tc.contentRange {
				t.Errorf("got %d, Content-Range %q; want %d, %q", w.Code, w.Header().Get("Content-Range"), tc.status, tc.contentRange)
			}
			if tc.status != 416 && w.Body.String() != tc.body {
				t.Errorf("body %q, want %q", w.Body, tc.body)
			}
			if w.Header().Get("X-Internal") != "" || got.Get("Cookie") != "" {
				t.Error("a header that is not about the part was passed on")
			}
		})
	}
}
