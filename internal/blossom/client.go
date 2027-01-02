package blossom

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"

	"git.aegis-hq.xyz/coldforge/cloistr-stash/internal/reason"
)

// ErrNotFound is returned only when Blossom says it does not have the blob
// (404 or 410). Any other failure says nothing about whether the blob exists.
var ErrNotFound = errors.New("blob not found")

// ErrStorageFull: the file does not fit into what the person may store.
var ErrStorageFull = errors.New("storage is full")

// BusyError is a 503 or 429: Blossom stores a few files at a time, and so many a
// minute, and asks to be tried again. RetryAfter is in seconds.
type BusyError struct{ RetryAfter int }

func (e *BusyError) Error() string {
	return fmt.Sprintf("blossom is busy, retry after %d s", e.RetryAfter)
}

const defaultRetryAfter = 2

// A blob is named by its SHA-256. Anything else is not a blob, and must never
// become a path: this client talks to Blossom from inside, where pages answer
// that are closed to the outside (its /metrics was readable through a download).
var blobHash = regexp.MustCompile(`^[0-9a-fA-F]{64}$`)

func (c *Client) blobURL(sha256 string) (string, error) {
	if !blobHash.MatchString(sha256) {
		return "", fmt.Errorf("%w: not a SHA-256", ErrNotFound)
	}
	return c.baseURL + "/" + sha256, nil
}

func isGone(status int) bool {
	return status == http.StatusNotFound || status == http.StatusGone
}

// Client is an HTTP client for communicating with a Blossom server
type Client struct {
	baseURL    string
	httpClient *http.Client
}

// UploadResult contains the result of a successful upload
type UploadResult struct {
	URL            string `json:"url"`
	SHA256         string `json:"sha256"`
	Size           int64  `json:"size"`
	EncryptionMode string `json:"encryption_mode,omitempty"`
}

// FileInfo contains metadata about a file
type FileInfo struct {
	SHA256   string `json:"sha256"`
	Size     int64  `json:"size"`
	MimeType string `json:"mime_type,omitempty"`
	// Status is 200 for the whole file, 206 for the part asked for, or 416 when
	// the file has no such part. Header holds what belongs to that answer.
	Status int         `json:"-"`
	Header http.Header `json:"-"`
}

// rangeAnswer are the headers of an answer to a Range request, and those a
// client needs to make one.
var rangeAnswer = []string{"Accept-Ranges", "Content-Range", "ETag", "Last-Modified"}

// NewClient creates a new Blossom client
func NewClient(baseURL string) *Client {
	return &Client{
		baseURL: baseURL,
		httpClient: &http.Client{
			// No global timeout - rely on context cancellation for large uploads
			// Individual operations can set their own timeouts via context
			Timeout: 0,
			// No answer of the file server may send this client to another address.
			// (Its own cdn.redirect setting, off, would need another way for Stash.)
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
}

// Upload sends a file to the Blossom server
// encryptionMode can be "none", "server", or "e2e" to indicate the encryption state
func (c *Client) Upload(ctx context.Context, reader io.Reader, contentType string, authHeader string, encryptionMode string) (*UploadResult, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, c.baseURL+"/upload", reader)
	if err != nil {
		return nil, fmt.Errorf("failed to create request: %w", err)
	}

	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	} else {
		req.Header.Set("Content-Type", "application/octet-stream")
	}

	// Add Blossom auth header if provided
	if authHeader != "" {
		req.Header.Set("Authorization", authHeader)
	}

	// Add encryption mode header if provided
	if encryptionMode != "" {
		req.Header.Set("X-Encryption", encryptionMode)
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("failed to upload: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode == http.StatusServiceUnavailable || resp.StatusCode == http.StatusTooManyRequests {
		after, err := strconv.Atoi(resp.Header.Get("Retry-After"))
		if err != nil || after <= 0 {
			after = defaultRetryAfter
		}
		return nil, &BusyError{RetryAfter: after}
	}

	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		// By its code, or as an upload says it now, in words only: "quota check: storage
		// quota exceeded", as a 400. Not by the status: a 402 also asks for a payment.
		var said struct{ Code string }
		_ = json.Unmarshal(body, &said)
		if said.Code == "QUOTA_EXCEEDED" || bytes.Contains(body, []byte("quota exceeded")) {
			return nil, ErrStorageFull
		}
		return nil, fmt.Errorf("upload failed with status %d (%s)", resp.StatusCode, reason.Body(body))
	}

	var result UploadResult
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, fmt.Errorf("failed to decode response: %w", err)
	}

	return &result, nil
}

// Download retrieves a file from the Blossom server by its SHA256 hash, or the
// part of it that the Range and If-Range headers in `part` ask for.
func (c *Client) Download(ctx context.Context, sha256 string, part http.Header) (io.ReadCloser, *FileInfo, error) {
	url, err := c.blobURL(sha256)
	if err != nil {
		return nil, nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, nil, fmt.Errorf("failed to create request: %w", err)
	}
	asked := part.Get("Range") != ""
	if asked {
		req.Header.Set("Range", part.Get("Range"))
		if v := part.Get("If-Range"); v != "" {
			req.Header.Set("If-Range", v)
		}
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, nil, fmt.Errorf("failed to download: %w", err)
	}

	if isGone(resp.StatusCode) {
		_ = resp.Body.Close()
		return nil, nil, fmt.Errorf("%w: %s", ErrNotFound, sha256)
	}

	partial := asked && (resp.StatusCode == http.StatusPartialContent || resp.StatusCode == http.StatusRequestedRangeNotSatisfiable)
	if resp.StatusCode != http.StatusOK && !partial {
		body, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		return nil, nil, fmt.Errorf("download failed with status %d (%s)", resp.StatusCode, reason.Body(body))
	}

	info := &FileInfo{
		SHA256:   sha256,
		Size:     resp.ContentLength,
		MimeType: resp.Header.Get("Content-Type"),
		Status:   resp.StatusCode,
		Header:   http.Header{},
	}
	for _, name := range rangeAnswer {
		if v := resp.Header.Get(name); v != "" {
			info.Header.Set(name, v)
		}
	}

	return resp.Body, info, nil
}

// Exists reports whether the Blossom server has a file. An answer other than
// "yes" or "gone" is an error, never "no".
func (c *Client) Exists(ctx context.Context, sha256 string) (bool, error) {
	url, err := c.blobURL(sha256)
	if err != nil {
		return false, nil // no blob has such a name
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, url, nil)
	if err != nil {
		return false, fmt.Errorf("failed to create request: %w", err)
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return false, fmt.Errorf("failed to check existence: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	if isGone(resp.StatusCode) {
		return false, nil
	}
	if resp.StatusCode != http.StatusOK {
		return false, fmt.Errorf("existence check failed with status %d", resp.StatusCode)
	}
	return true, nil
}

// Delete removes a file from the Blossom server
func (c *Client) Delete(ctx context.Context, sha256 string, authHeader string) error {
	url, err := c.blobURL(sha256)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, url, nil)
	if err != nil {
		return fmt.Errorf("failed to create request: %w", err)
	}

	// Add Blossom auth header if provided
	if authHeader != "" {
		req.Header.Set("Authorization", authHeader)
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("failed to delete: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone {
			return fmt.Errorf("%w: %s", ErrNotFound, sha256)
		}
		body, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("delete failed with status %d (%s)", resp.StatusCode, reason.Body(body))
	}

	return nil
}

// Health checks if the Blossom server is healthy
func (c *Client) Health(ctx context.Context) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/.well-known/health", nil)
	if err != nil {
		return fmt.Errorf("failed to create request: %w", err)
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("blossom server unreachable: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("blossom server unhealthy: status %d", resp.StatusCode)
	}

	return nil
}

// Info retrieves server information from the Blossom server
func (c *Client) Info(ctx context.Context) (*ServerInfo, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/info", nil)
	if err != nil {
		return nil, fmt.Errorf("failed to create request: %w", err)
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("failed to get info: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		return nil, fmt.Errorf("failed to get info: status %d (%s)", resp.StatusCode, reason.Body(body))
	}

	var info ServerInfo
	if err := json.NewDecoder(resp.Body).Decode(&info); err != nil {
		return nil, fmt.Errorf("failed to decode response: %w", err)
	}

	return &info, nil
}
