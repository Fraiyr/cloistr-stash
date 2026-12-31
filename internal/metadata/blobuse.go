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

	sha256 = strings.ToLower(sha256)
	seen := map[string]*nostr.Event{}
	// add keeps the page's events and reports how many were new, and the oldest.
	add := func(page []*nostr.Event) (added int, oldest nostr.Timestamp) {
		for i, ev := range page {
			if i == 0 || ev.CreatedAt < oldest {
				oldest = ev.CreatedAt
			}
			if seen[ev.ID] == nil {
				seen[ev.ID] = ev
				added++
			}
		}
		return added, oldest
	}
	read := func(f nostr.Filter) ([]*nostr.Event, error) {
		page, err := s.queryUntilEOSE(ctx, f)
		if err != nil {
			return nil, fmt.Errorf("failed to read file records: %w", err)
		}
		return page, nil
	}

	// Asked for by hash first: a record that names the blob is then found even
	// if paging cannot reach it (one second holding more than an answer does).
	for _, tag := range []string{"x", "v"} {
		page, err := read(nostr.Filter{Kinds: []int{KindFileMetadata}, Authors: []string{pubkey}, Tags: nostr.TagMap{tag: {sha256}}})
		if err != nil {
			return BlobUse{}, err
		}
		add(page)
	}

	filter := nostr.Filter{Kinds: []int{KindFileMetadata, nostr.KindDeletion}, Authors: []string{pubkey}, Limit: blobUsePage}
	last, relayCap := 0, 0 // relayCap: a page this long is known to be cut short
	paged := map[string]bool{}
	for {
		page, err := read(filter)
		if err != nil {
			return BlobUse{}, err
		}
		_, oldest := add(page)
		fresh := 0
		for _, ev := range page {
			if !paged[ev.ID] {
				paged[ev.ID] = true
				fresh++
			}
		}
		if fresh == 0 {
			if len(page) == 0 {
				break
			}
			cut := len(page) >= blobUsePage || (relayCap > 0 && len(page) >= relayCap)
			if !cut {
				// The relay's own cap may be lower than the page asked for.
				before := oldest - 1
				filter.Until = &before
				older, err := read(filter)
				if err != nil {
					return BlobUse{}, err
				}
				for _, ev := range older {
					cut = cut || !paged[ev.ID]
				}
			}
			if cut {
				return BlobUse{}, fmt.Errorf("%w: more records share one second than one answer holds", ErrRelayNoAnswer)
			}
			break
		}
		// The page before this one was followed by more, so its length is a
		// cap, unless this page is longer: then a record arrived in between,
		// which proves nothing either way.
		if len(page) <= last {
			relayCap = max(relayCap, last)
		}
		last = len(page)
		// Inclusive, so records sharing the oldest second are not skipped.
		filter.Until = &oldest
	}
	return blobUse(seen, pubkey, sha256), nil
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
