package main

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"time"

	credentials "cloud.google.com/go/iam/credentials/apiv1"
	"cloud.google.com/go/iam/credentials/apiv1/credentialspb"
	"cloud.google.com/go/storage"
)

const (
	putURLExpiry     = 15 * time.Minute
	getURLExpiry     = 2 * time.Hour
	getCacheTTL      = 90 * time.Minute
	getCacheMaxItems = 2000
	signConcurrency  = 25
)

type SignedUpload struct {
	Path    string            `json:"path"`
	URL     string            `json:"url"`
	Headers map[string]string `json:"headers"`
}

type URLSigner interface {
	SignPutBatch(ctx context.Context, prefix string, files []ArchiveFile, maxFileBytes int64) ([]SignedUpload, error)
	SignGetBatch(ctx context.Context, prefix string, paths []string) (map[string]string, error)
	InvalidatePrefix(prefix string)
}

type cachedSignedURL struct {
	url       string
	expiresAt time.Time
}

type IAMBlobSigner struct {
	bucket      string
	signerEmail string
	iamClient   *credentials.IamCredentialsClient

	cacheMu sync.RWMutex
	cache   map[string]cachedSignedURL
	nowFn   func() time.Time
}

func NewIAMBlobSigner(bucket, signerEmail string, iamClient *credentials.IamCredentialsClient) *IAMBlobSigner {
	return &IAMBlobSigner{
		bucket:      bucket,
		signerEmail: signerEmail,
		iamClient:   iamClient,
		cache:       make(map[string]cachedSignedURL),
		nowFn:       time.Now,
	}
}

func (s *IAMBlobSigner) InvalidatePrefix(prefix string) {
	s.cacheMu.Lock()
	for k := range s.cache {
		if strings.HasPrefix(k, prefix) {
			delete(s.cache, k)
		}
	}
	s.cacheMu.Unlock()
}

func (s *IAMBlobSigner) getCached(key string, now time.Time) (string, bool) {
	s.cacheMu.RLock()
	entry, ok := s.cache[key]
	s.cacheMu.RUnlock()
	if !ok || !entry.expiresAt.After(now) {
		return "", false
	}
	return entry.url, true
}

func (s *IAMBlobSigner) putCached(entries map[string]string, now time.Time) {
	if len(entries) == 0 {
		return
	}
	exp := now.Add(getCacheTTL)
	s.cacheMu.Lock()
	if len(s.cache)+len(entries) > getCacheMaxItems {
		for k, v := range s.cache {
			if !v.expiresAt.After(now) {
				delete(s.cache, k)
			}
		}
		if len(s.cache)+len(entries) > getCacheMaxItems {
			clear(s.cache)
		}
	}
	for k, u := range entries {
		s.cache[k] = cachedSignedURL{url: u, expiresAt: exp}
	}
	s.cacheMu.Unlock()
}

func (s *IAMBlobSigner) signBytes(ctx context.Context, b []byte) ([]byte, error) {
	req := &credentialspb.SignBlobRequest{
		Name:    "projects/-/serviceAccounts/" + s.signerEmail,
		Payload: b,
	}
	resp, err := s.iamClient.SignBlob(ctx, req)
	if err != nil {
		return nil, fmt.Errorf("iam signBlob: %w", err)
	}
	return resp.GetSignedBlob(), nil
}

func (s *IAMBlobSigner) SignPutBatch(ctx context.Context, prefix string, files []ArchiveFile, maxFileBytes int64) ([]SignedUpload, error) {
	results := make([]SignedUpload, len(files))
	rangeHeader := fmt.Sprintf("0,%d", maxFileBytes)
	expires := s.nowFn().Add(putURLExpiry)

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	sem := make(chan struct{}, signConcurrency)
	var wg sync.WaitGroup
	var errOnce sync.Once
	var firstErr error

	for i, f := range files {
		wg.Add(1)
		go func(idx int, file ArchiveFile) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				return
			}

			opts := &storage.SignedURLOptions{
				GoogleAccessID: s.signerEmail,
				SignBytes: func(b []byte) ([]byte, error) {
					return s.signBytes(ctx, b)
				},
				Scheme:      storage.SigningSchemeV4,
				Method:      "PUT",
				Expires:     expires,
				ContentType: file.MIME,
				Headers:     []string{"x-goog-content-length-range:" + rangeHeader},
			}
			u, err := storage.SignedURL(s.bucket, prefix+file.Path, opts)
			if err != nil {
				errOnce.Do(func() {
					firstErr = fmt.Errorf("sign put %s: %w", file.Path, err)
					cancel()
				})
				return
			}
			results[idx] = SignedUpload{
				Path: file.Path,
				URL:  u,
				Headers: map[string]string{
					"Content-Type":                file.MIME,
					"x-goog-content-length-range": rangeHeader,
				},
			}
		}(i, f)
	}
	wg.Wait()
	if firstErr != nil {
		return nil, firstErr
	}
	return results, nil
}

func (s *IAMBlobSigner) SignGetBatch(ctx context.Context, prefix string, paths []string) (map[string]string, error) {
	out := make(map[string]string, len(paths))
	if len(paths) == 0 {
		return out, nil
	}

	now := s.nowFn()
	var missing []string
	for _, p := range paths {
		if u, ok := s.getCached(prefix+p, now); ok {
			out[p] = u
		} else {
			missing = append(missing, p)
		}
	}
	if len(missing) == 0 {
		return out, nil
	}

	expires := now.Add(getURLExpiry)
	fresh := make(map[string]string, len(missing))

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	sem := make(chan struct{}, signConcurrency)
	var wg sync.WaitGroup
	var mu sync.Mutex
	var errOnce sync.Once
	var firstErr error

	for _, p := range missing {
		wg.Add(1)
		go func(relPath string) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				return
			}

			opts := &storage.SignedURLOptions{
				GoogleAccessID: s.signerEmail,
				SignBytes: func(b []byte) ([]byte, error) {
					return s.signBytes(ctx, b)
				},
				Scheme:  storage.SigningSchemeV4,
				Method:  "GET",
				Expires: expires,
			}
			u, err := storage.SignedURL(s.bucket, prefix+relPath, opts)
			if err != nil {
				errOnce.Do(func() {
					firstErr = fmt.Errorf("sign get %s: %w", relPath, err)
					cancel()
				})
				return
			}
			mu.Lock()
			out[relPath] = u
			fresh[prefix+relPath] = u
			mu.Unlock()
		}(p)
	}
	wg.Wait()
	if firstErr != nil {
		return nil, firstErr
	}
	s.putCached(fresh, now)
	return out, nil
}
