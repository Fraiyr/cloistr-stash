package metadata

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/nbd-wtf/go-nostr"
)

// BlobUse says what an owner's live file records tell us about one blob.
type BlobUse struct {
	// Listed: a live record names the blob as its contents or as a kept
	// version. A file in Trash is still live.
	Listed bool
	// Sealed: the owner has sealed records, whose blob is encrypted, so
	// Listed == false proves nothing.
	Sealed bool
}

const blobUsePage = 500

// BlobUse reads every file record and deletion of pubkey. It errors unless the
// relay answered in full: "could not read" must never look like "not used".
func (s *Store) BlobUse(ctx context.Context, pubkey, sha256 string) (BlobUse, error) {
	if err := s.ensureConnected(); err != nil {
		return BlobUse{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	seen := map[string]*nostr.Event{}
	filter := nostr.Filter{Kinds: []int{KindFileMetadata, nostr.KindDeletion}, Authors: []string{pubkey}, Limit: blobUsePage}
	for {
		page, err := s.queryUntilEOSE(ctx, filter)
		if err != nil {
			return BlobUse{}, fmt.Errorf("failed to read file records: %w", err)
		}
		added := 0
		oldest := nostr.Now()
		for _, ev := range page {
			if ev.CreatedAt < oldest {
				oldest = ev.CreatedAt
			}
			if seen[ev.ID] == nil {
				seen[ev.ID] = ev
				added++
			}
		}
		if added == 0 {
			if len(page) >= blobUsePage {
				return BlobUse{}, fmt.Errorf("%w: more records share one second than one answer holds", ErrRelayNoAnswer)
			}
			break
		}
		// Inclusive, so records sharing the oldest second are not skipped.
		filter.Until = &oldest
	}
	return blobUse(seen, pubkey, strings.ToLower(sha256)), nil
}

func blobUse(events map[string]*nostr.Event, pubkey, sha256 string) BlobUse {
	latest := map[string]*nostr.Event{}
	deletedAt := map[string]nostr.Timestamp{}
	deletedID := map[string]bool{}
	for _, ev := range events {
		if ev.PubKey != pubkey {
			continue
		}
		switch ev.Kind {
		case KindFileMetadata:
			d := ev.Tags.GetD()
			if cur := latest[d]; cur == nil || ev.CreatedAt > cur.CreatedAt || (ev.CreatedAt == cur.CreatedAt && ev.ID < cur.ID) {
				latest[d] = ev
			}
		case nostr.KindDeletion:
			prefix := fmt.Sprintf("%d:%s:", KindFileMetadata, pubkey)
			for _, t := range ev.Tags {
				if len(t) < 2 {
					continue
				}
				if t[0] == "e" {
					deletedID[t[1]] = true
				}
				if d, ok := strings.CutPrefix(t[1], prefix); t[0] == "a" && ok && ev.CreatedAt > deletedAt[d] {
					deletedAt[d] = ev.CreatedAt
				}
			}
		}
	}
	var use BlobUse
	for d, ev := range latest {
		if deletedID[ev.ID] || (deletedAt[d] != 0 && deletedAt[d] >= ev.CreatedAt) {
			continue
		}
		for _, t := range ev.Tags {
			if len(t) < 2 {
				continue
			}
			switch t[0] {
			case "x", "v", "current":
				if strings.EqualFold(t[1], sha256) {
					use.Listed = true
				}
			case "q":
				use.Sealed = true
			}
		}
	}
	return use
}
