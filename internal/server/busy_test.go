package server

import (
	"bytes"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"git.aegis-hq.xyz/coldforge/cloistr-stash/internal/blossom"
)

func uploadThrough(t *testing.T, status int, header map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	s := setupTestServer(t)
	b := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		for k, v := range header {
			w.Header().Set(k, v)
		}
		http.Error(w, "internal detail 10.0.0.1", status)
	}))
	t.Cleanup(b.Close)
	s.blossom = blossom.NewClient(b.URL)

	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	part, err := mw.CreateFormFile("file", "blob")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = part.Write([]byte("abc"))
	_ = mw.Close()
	r := httptest.NewRequest(http.MethodPost, "/api/files", &body)
	r.Header.Set("Content-Type", mw.FormDataContentType())
	w := httptest.NewRecorder()
	s.handleUploadFile(w, r)
	return w
}

// Too many in a minute is the same to a person as too many at once: wait, and
// try again. It read as "Upload failed".
func TestTooManyRequestsIsBusy(t *testing.T) {
	w := uploadThrough(t, http.StatusTooManyRequests, map[string]string{"Retry-After": "9"})
	if w.Code != http.StatusServiceUnavailable || w.Header().Get("Retry-After") != "9" {
		t.Errorf("status %d, Retry-After %q; want 503 and 9", w.Code, w.Header().Get("Retry-After"))
	}
}

// The file server saves two files at a time and answers the next one 503 with
// Retry-After. That used to reach the browser as 500 "Upload failed", which it
// cannot tell from a real failure.
func TestUploadPassesOnThatTheFileServerIsBusy(t *testing.T) {
	w := uploadThrough(t, http.StatusServiceUnavailable, map[string]string{"Retry-After": "7"})
	if w.Code != http.StatusServiceUnavailable || w.Header().Get("Retry-After") != "7" {
		t.Errorf("status %d, Retry-After %q; want 503 and 7", w.Code, w.Header().Get("Retry-After"))
	}
	if strings.Contains(w.Body.String(), "10.0.0.1") {
		t.Error("the file server's own text reached the client")
	}

	// Only a number of seconds is passed on.
	for _, sent := range []string{"", "soon", "-1"} {
		w = uploadThrough(t, http.StatusServiceUnavailable, map[string]string{"Retry-After": sent})
		if w.Code != http.StatusServiceUnavailable || w.Header().Get("Retry-After") != "2" {
			t.Errorf("sent %q: status %d, Retry-After %q; want 503 and 2", sent, w.Code, w.Header().Get("Retry-After"))
		}
	}

	if w = uploadThrough(t, http.StatusInternalServerError, nil); w.Code != http.StatusInternalServerError {
		t.Errorf("a real failure answers %d, want 500", w.Code)
	}
}

// A relay that does not answer is not "this file has no record": the link was
// served without the file's name, so it was saved as "download".
func TestPublicLinkSaysTryAgainWhenTheRelayDoesNotAnswer(t *testing.T) {
	get := func(mode string) *httptest.ResponseRecorder {
		s := setupTestServer(t)
		everyBlobServer(t, s)
		s.metadata = storeFor(t, newRelayStub(t, mode).URL, true)
		w := httptest.NewRecorder()
		s.mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/public/"+realHash, nil))
		return w
	}
	if w := get("silent"); w.Code != http.StatusServiceUnavailable || w.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("relay silent: status %d, Cache-Control %q; want 503, no-store", w.Code, w.Header().Get("Cache-Control"))
	}
	// Sealed files have no record that names their hash: the link still works.
	if w := get("none"); w.Code != http.StatusOK {
		t.Errorf("no record: status %d, want 200", w.Code)
	}
}
