package server

import (
	"bytes"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"git.aegis-hq.xyz/coldforge/cloistr-stash/internal/blossom"
)

// Found with a 60 MB file on staging, 2027-01-02: it said "Upload failed" and no more.
func TestAFullStorageIsSaid(t *testing.T) {
	for name, answer := range map[string]struct {
		status int
		body   string
		want   int
	}{
		"as Blossom says it": {http.StatusBadRequest, `{"code":"UPLOAD_FAILED","message":"quota check: storage quota exceeded"}`, http.StatusInsufficientStorage},
		"by its code":        {http.StatusPaymentRequired, `{"code":"QUOTA_EXCEEDED","message":"no room"}`, http.StatusInsufficientStorage},
		"asks for a payment": {http.StatusPaymentRequired, `{"code":"PAYMENT_REQUIRED","message":"payment required: 21 sats"}`, http.StatusInternalServerError},
		"another failure":    {http.StatusBadRequest, `{"code":"UPLOAD_FAILED","message":"no"}`, http.StatusInternalServerError},
	} {
		t.Run(name, func(t *testing.T) {
			b := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_, _ = io.Copy(io.Discard, r.Body)
				w.WriteHeader(answer.status)
				_, _ = w.Write([]byte(answer.body))
			}))
			defer b.Close()
			s := setupTestServer(t)
			s.blossom = blossom.NewClient(b.URL)
			var form bytes.Buffer
			mw := multipart.NewWriter(&form)
			part, _ := mw.CreateFormFile("file", "blob")
			_, _ = part.Write([]byte("x"))
			_ = mw.Close()
			r := httptest.NewRequest(http.MethodPost, "/api/files", &form)
			r.Header.Set("Content-Type", mw.FormDataContentType())
			w := httptest.NewRecorder()
			s.handleUploadFile(w, r)
			if w.Code != answer.want {
				t.Fatalf("status %d (%s), want %d", w.Code, w.Body, answer.want)
			}
			if full := strings.Contains(w.Body.String(), "Your storage is full"); full != (answer.want == http.StatusInsufficientStorage) {
				t.Errorf("said %q", w.Body)
			}
		})
	}
}
