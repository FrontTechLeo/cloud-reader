package main

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"sync"
	"time"

	"cloud.google.com/go/firestore"
	"cloud.google.com/go/storage"
	"google.golang.org/api/iterator"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

var (
	ErrNotFound         = errors.New("not found")
	ErrForbidden        = errors.New("forbidden")
	ErrExpired          = errors.New("archive expired")
	ErrConflict         = errors.New("conflict")
	ErrInvalidOperation = errors.New("invalid operation")
)

const (
	DefaultCollectionID   = "default"
	DefaultCollectionName = "默认"
)

type Collection struct {
	ID          string    `firestore:"-" json:"id"`
	UID         string    `firestore:"uid" json:"uid"`
	Name        string    `firestore:"name" json:"name"`
	Description string    `firestore:"description,omitempty" json:"description,omitempty"`
	CreatedAt   time.Time `firestore:"created_at" json:"created_at"`
	UpdatedAt   time.Time `firestore:"updated_at" json:"updated_at"`
}

type ArchiveFile struct {
	Path string `firestore:"path" json:"path"`
	MIME string `firestore:"mime" json:"mime"`
	Size int64  `firestore:"size" json:"size"`
	IsMD bool   `firestore:"is_md" json:"is_md"`
}

type Archive struct {
	ID           string        `firestore:"-" json:"id"`
	UID          string        `firestore:"uid" json:"uid"`
	Title        string        `firestore:"title" json:"title"`
	CollectionID string        `firestore:"collection_id,omitempty" json:"collection_id,omitempty"`
	EntryFile    string        `firestore:"entry_file" json:"entry_file"`
	GCSPrefix  string        `firestore:"gcs_prefix" json:"gcs_prefix"`
	IsPinned   bool          `firestore:"is_pinned" json:"is_pinned"`
	Status     string        `firestore:"status" json:"status"`
	FileCount  int           `firestore:"file_count" json:"file_count"`
	TotalBytes int64         `firestore:"total_bytes" json:"total_bytes"`
	Files      []ArchiveFile `firestore:"files" json:"files"`
	CreatedAt  time.Time     `firestore:"created_at" json:"created_at"`
	PinnedAt   *time.Time    `firestore:"pinned_at,omitempty" json:"pinned_at,omitempty"`
	ExpiresAt  *time.Time    `firestore:"expires_at,omitempty" json:"expires_at,omitempty"`
}

type ReadingPosition struct {
	HeadingID   string  `firestore:"heading_id" json:"heading_id"`
	ScrollRatio float64 `firestore:"scroll_ratio" json:"scroll_ratio"`
}

type ReadingProgress struct {
	UID         string                     `firestore:"uid" json:"uid"`
	ArchiveID   string                     `firestore:"archive_id" json:"archive_id"`
	CurrentFile string                     `firestore:"current_file" json:"current_file"`
	Positions   map[string]ReadingPosition `firestore:"positions" json:"positions"`
	UpdatedAt   time.Time                  `firestore:"updated_at" json:"updated_at"`
	ExpiresAt   *time.Time                 `firestore:"expires_at,omitempty" json:"expires_at,omitempty"`
}

type LastRead struct {
	ArchiveID   string    `firestore:"archive_id" json:"archive_id"`
	Title       string    `firestore:"title" json:"title"`
	FilePath    string    `firestore:"file_path" json:"file_path"`
	HeadingID   string    `firestore:"heading_id" json:"heading_id"`
	ScrollRatio float64   `firestore:"scroll_ratio" json:"scroll_ratio"`
	UpdatedAt   time.Time `firestore:"updated_at" json:"updated_at"`
}

type ArchiveStore interface {
	CreateArchive(ctx context.Context, a *Archive) error
	GetArchive(ctx context.Context, id string) (*Archive, error)
	MarkArchiveReady(ctx context.Context, id, entryFile string) error
	ListArchives(ctx context.Context, uid, tab string, now time.Time) ([]Archive, error)
	SetPinnedState(ctx context.Context, uid, id, newPrefix string, pinned bool, now time.Time, expiresAt *time.Time) error
	DeleteArchive(ctx context.Context, uid, id string) error
	GetProgress(ctx context.Context, uid, archiveID string) (*ReadingProgress, error)
	UpsertProgress(ctx context.Context, p *ReadingProgress) error
	GetLastRead(ctx context.Context, uid string) (*LastRead, error)
	UpsertLastRead(ctx context.Context, uid string, lr *LastRead) error
	DeleteLastReadIfArchive(ctx context.Context, uid, archiveID string) error
	ListCollections(ctx context.Context, uid string) ([]Collection, error)
	GetCollection(ctx context.Context, id string) (*Collection, error)
	CreateCollection(ctx context.Context, c *Collection) error
	UpdateCollection(ctx context.Context, id, name, description string, now time.Time) error
	DeleteCollection(ctx context.Context, uid, id string) error
	SetArchiveCollection(ctx context.Context, uid, archiveID, collectionID string) error
}

type ObjectStore interface {
	ObjectExists(ctx context.Context, key string) (bool, error)
	CopyPrefix(ctx context.Context, srcPrefix, dstPrefix string, paths []string) error
	DeletePrefix(ctx context.Context, prefix string) error
}

type FirestoreStore struct {
	client *firestore.Client
}

func NewFirestoreStore(client *firestore.Client) *FirestoreStore {
	return &FirestoreStore{client: client}
}

func (s *FirestoreStore) archiveDoc(id string) *firestore.DocumentRef {
	return s.client.Collection("archives").Doc(id)
}

func (s *FirestoreStore) progressDoc(uid, archiveID string) *firestore.DocumentRef {
	return s.client.Collection("reading_progress").Doc(uid + "_" + archiveID)
}

func (s *FirestoreStore) lastReadDoc(uid string) *firestore.DocumentRef {
	return s.client.Collection("reading_state").Doc(uid)
}

func (s *FirestoreStore) collectionDoc(id string) *firestore.DocumentRef {
	return s.client.Collection("collections").Doc(id)
}

func (s *FirestoreStore) CreateArchive(ctx context.Context, a *Archive) error {
	_, err := s.archiveDoc(a.ID).Set(ctx, a)
	return err
}

func (s *FirestoreStore) GetArchive(ctx context.Context, id string) (*Archive, error) {
	snap, err := s.archiveDoc(id).Get(ctx)
	if err != nil {
		if status.Code(err) == codes.NotFound {
			return nil, ErrNotFound
		}
		return nil, err
	}
	var a Archive
	if err := snap.DataTo(&a); err != nil {
		return nil, err
	}
	a.ID = snap.Ref.ID
	return &a, nil
}

func (s *FirestoreStore) MarkArchiveReady(ctx context.Context, id, entryFile string) error {
	_, err := s.archiveDoc(id).Update(ctx, []firestore.Update{
		{Path: "status", Value: "ready"},
		{Path: "entry_file", Value: entryFile},
	})
	return err
}

func (s *FirestoreStore) ListArchives(ctx context.Context, uid, tab string, now time.Time) ([]Archive, error) {
	var q firestore.Query
	if tab == "pinned" {
		q = s.client.Collection("archives").
			Where("uid", "==", uid).
			Where("status", "==", "ready").
			Where("is_pinned", "==", true).
			OrderBy("pinned_at", firestore.Desc)
	} else {
		// Inequality on expires_at requires ordering by expires_at first in Firestore.
		q = s.client.Collection("archives").
			Where("uid", "==", uid).
			Where("status", "==", "ready").
			Where("is_pinned", "==", false).
			Where("expires_at", ">", now).
			OrderBy("expires_at", firestore.Desc).
			OrderBy("created_at", firestore.Desc)
	}

	iter := q.Documents(ctx)
	defer iter.Stop()

	var out []Archive
	for {
		snap, err := iter.Next()
		if errors.Is(err, iterator.Done) {
			break
		}
		if err != nil {
			return nil, err
		}
		var a Archive
		if err := snap.DataTo(&a); err != nil {
			return nil, err
		}
		a.ID = snap.Ref.ID
		out = append(out, a)
	}

	// Keep temp tab sorted by newest created_at first on the shelf.
	if tab != "pinned" {
		sort.Slice(out, func(i, j int) bool {
			return out[i].CreatedAt.After(out[j].CreatedAt)
		})
	}
	return out, nil
}

func (s *FirestoreStore) SetPinnedState(ctx context.Context, uid, id, newPrefix string, pinned bool, now time.Time, expiresAt *time.Time) error {
	aRef := s.archiveDoc(id)
	pRef := s.progressDoc(uid, id)

	return s.client.RunTransaction(ctx, func(ctx context.Context, tx *firestore.Transaction) error {
		snap, err := tx.Get(aRef)
		if err != nil {
			if status.Code(err) == codes.NotFound {
				return ErrNotFound
			}
			return err
		}
		var a Archive
		if err := snap.DataTo(&a); err != nil {
			return err
		}
		if a.UID != uid {
			return ErrForbidden
		}

		pSnap, pErr := tx.Get(pRef)
		hasProgress := pErr == nil && pSnap.Exists()
		if pErr != nil && status.Code(pErr) != codes.NotFound {
			return pErr
		}

		if pinned {
			if err := tx.Update(aRef, []firestore.Update{
				{Path: "is_pinned", Value: true},
				{Path: "gcs_prefix", Value: newPrefix},
				{Path: "pinned_at", Value: now},
				{Path: "expires_at", Value: firestore.Delete},
			}); err != nil {
				return err
			}
			if hasProgress {
				if err := tx.Update(pRef, []firestore.Update{
					{Path: "expires_at", Value: firestore.Delete},
				}); err != nil {
					return err
				}
			}
		} else {
			if err := tx.Update(aRef, []firestore.Update{
				{Path: "is_pinned", Value: false},
				{Path: "gcs_prefix", Value: newPrefix},
				{Path: "pinned_at", Value: firestore.Delete},
				{Path: "expires_at", Value: *expiresAt},
			}); err != nil {
				return err
			}
			if hasProgress {
				if err := tx.Update(pRef, []firestore.Update{
					{Path: "expires_at", Value: *expiresAt},
				}); err != nil {
					return err
				}
			}
		}
		return nil
	})
}

func (s *FirestoreStore) DeleteArchive(ctx context.Context, uid, id string) error {
	return s.client.RunTransaction(ctx, func(_ context.Context, tx *firestore.Transaction) error {
		if err := tx.Delete(s.archiveDoc(id)); err != nil {
			return err
		}
		return tx.Delete(s.progressDoc(uid, id))
	})
}

func (s *FirestoreStore) GetProgress(ctx context.Context, uid, archiveID string) (*ReadingProgress, error) {
	snap, err := s.progressDoc(uid, archiveID).Get(ctx)
	if err != nil {
		if status.Code(err) == codes.NotFound {
			return nil, nil
		}
		return nil, err
	}
	var p ReadingProgress
	if err := snap.DataTo(&p); err != nil {
		return nil, err
	}
	return &p, nil
}

func (s *FirestoreStore) UpsertProgress(ctx context.Context, p *ReadingProgress) error {
	_, err := s.progressDoc(p.UID, p.ArchiveID).Set(ctx, p)
	return err
}

func (s *FirestoreStore) GetLastRead(ctx context.Context, uid string) (*LastRead, error) {
	snap, err := s.lastReadDoc(uid).Get(ctx)
	if err != nil {
		if status.Code(err) == codes.NotFound {
			return nil, nil
		}
		return nil, err
	}
	var lr LastRead
	if err := snap.DataTo(&lr); err != nil {
		return nil, err
	}
	if lr.ArchiveID == "" {
		return nil, nil
	}
	return &lr, nil
}

func (s *FirestoreStore) UpsertLastRead(ctx context.Context, uid string, lr *LastRead) error {
	_, err := s.lastReadDoc(uid).Set(ctx, lr)
	return err
}

func (s *FirestoreStore) DeleteLastReadIfArchive(ctx context.Context, uid, archiveID string) error {
	ref := s.lastReadDoc(uid)
	return s.client.RunTransaction(ctx, func(_ context.Context, tx *firestore.Transaction) error {
		snap, err := tx.Get(ref)
		if err != nil {
			if status.Code(err) == codes.NotFound {
				return nil
			}
			return err
		}
		var lr LastRead
		if err := snap.DataTo(&lr); err != nil {
			return err
		}
		if lr.ArchiveID == archiveID {
			return tx.Delete(ref)
		}
		return nil
	})
}

func (s *FirestoreStore) ListCollections(ctx context.Context, uid string) ([]Collection, error) {
	// Single-field equality avoids requiring any custom Firestore composite index.
	iter := s.client.Collection("collections").Where("uid", "==", uid).Documents(ctx)
	defer iter.Stop()

	var out []Collection
	for {
		snap, err := iter.Next()
		if errors.Is(err, iterator.Done) {
			break
		}
		if err != nil {
			return nil, err
		}
		var c Collection
		if err := snap.DataTo(&c); err != nil {
			return nil, err
		}
		c.ID = snap.Ref.ID
		out = append(out, c)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].CreatedAt.Before(out[j].CreatedAt)
	})
	return out, nil
}

func (s *FirestoreStore) GetCollection(ctx context.Context, id string) (*Collection, error) {
	snap, err := s.collectionDoc(id).Get(ctx)
	if err != nil {
		if status.Code(err) == codes.NotFound {
			return nil, ErrNotFound
		}
		return nil, err
	}
	var c Collection
	if err := snap.DataTo(&c); err != nil {
		return nil, err
	}
	c.ID = snap.Ref.ID
	return &c, nil
}

func (s *FirestoreStore) CreateCollection(ctx context.Context, c *Collection) error {
	_, err := s.collectionDoc(c.ID).Set(ctx, c)
	return err
}

func (s *FirestoreStore) UpdateCollection(ctx context.Context, id, name, description string, now time.Time) error {
	_, err := s.collectionDoc(id).Update(ctx, []firestore.Update{
		{Path: "name", Value: name},
		{Path: "description", Value: description},
		{Path: "updated_at", Value: now},
	})
	return err
}

func (s *FirestoreStore) DeleteCollection(ctx context.Context, uid, id string) error {
	// Reassign any archives belonging to this collection back to the default collection.
	iter := s.client.Collection("archives").Where("uid", "==", uid).Documents(ctx)
	defer iter.Stop()

	batch := s.client.Batch()
	batchCount := 0
	for {
		snap, err := iter.Next()
		if errors.Is(err, iterator.Done) {
			break
		}
		if err != nil {
			return err
		}
		var a Archive
		if err := snap.DataTo(&a); err != nil {
			return err
		}
		if a.CollectionID == id {
			batch.Update(snap.Ref, []firestore.Update{
				{Path: "collection_id", Value: DefaultCollectionID},
			})
			batchCount++
			if batchCount >= 400 {
				if _, err := batch.Commit(ctx); err != nil {
					return err
				}
				batch = s.client.Batch()
				batchCount = 0
			}
		}
	}
	batch.Delete(s.collectionDoc(id))
	_, err := batch.Commit(ctx)
	return err
}

func (s *FirestoreStore) SetArchiveCollection(ctx context.Context, uid, archiveID, collectionID string) error {
	ref := s.archiveDoc(archiveID)
	return s.client.RunTransaction(ctx, func(ctx context.Context, tx *firestore.Transaction) error {
		snap, err := tx.Get(ref)
		if err != nil {
			if status.Code(err) == codes.NotFound {
				return ErrNotFound
			}
			return err
		}
		var a Archive
		if err := snap.DataTo(&a); err != nil {
			return err
		}
		if a.UID != uid {
			return ErrForbidden
		}
		return tx.Update(ref, []firestore.Update{
			{Path: "collection_id", Value: collectionID},
		})
	})
}

type GCSObjectStore struct {
	bucket *storage.BucketHandle
}

func NewGCSObjectStore(client *storage.Client, bucketName string) *GCSObjectStore {
	return &GCSObjectStore{bucket: client.Bucket(bucketName)}
}

func (g *GCSObjectStore) ObjectExists(ctx context.Context, key string) (bool, error) {
	_, err := g.bucket.Object(key).Attrs(ctx)
	if err != nil {
		if errors.Is(err, storage.ErrObjectNotExist) {
			return false, nil
		}
		return false, err
	}
	return true, nil
}

func (g *GCSObjectStore) CopyPrefix(ctx context.Context, srcPrefix, dstPrefix string, paths []string) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	sem := make(chan struct{}, 8)
	var wg sync.WaitGroup
	var errOnce sync.Once
	var firstErr error

	for _, rel := range paths {
		wg.Add(1)
		go func(p string) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				return
			}
			src := g.bucket.Object(srcPrefix + p)
			dst := g.bucket.Object(dstPrefix + p)
			if _, err := dst.CopierFrom(src).Run(ctx); err != nil {
				errOnce.Do(func() {
					firstErr = fmt.Errorf("copy %s: %w", p, err)
					cancel()
				})
			}
		}(rel)
	}
	wg.Wait()
	return firstErr
}

func (g *GCSObjectStore) DeletePrefix(ctx context.Context, prefix string) error {
	it := g.bucket.Objects(ctx, &storage.Query{Prefix: prefix})
	var keys []string
	for {
		attrs, err := it.Next()
		if errors.Is(err, iterator.Done) {
			break
		}
		if err != nil {
			return err
		}
		keys = append(keys, attrs.Name)
	}

	sem := make(chan struct{}, 8)
	var wg sync.WaitGroup
	var errOnce sync.Once
	var firstErr error
	for _, key := range keys {
		wg.Add(1)
		go func(k string) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			if err := g.bucket.Object(k).Delete(ctx); err != nil && !errors.Is(err, storage.ErrObjectNotExist) {
				errOnce.Do(func() {
					firstErr = fmt.Errorf("delete %s: %w", k, err)
				})
			}
		}(key)
	}
	wg.Wait()
	return firstErr
}
