package main

import (
	"context"
	"fmt"
	"sync"
	"time"

	credentials "cloud.google.com/go/iam/credentials/apiv1"
	"cloud.google.com/go/iam/credentials/apiv1/credentialspb"
	"cloud.google.com/go/storage"
)

const (
	putURLExpiry     = 15 * time.Minute
	getURLExpiry     = 2 * time.Hour
	signConcurrency  = 10
)

type SignedUpload struct {
	Path    string            `json:"path"`
	URL     string            `json:"url"`
	Headers map[string]string `json:"headers"`
}

type URLSigner interface {
	SignPutBatch(ctx context.Context, prefix string, files []ArchiveFile, maxFileBytes int64) ([]SignedUpload, error)
	SignGetBatch(ctx context.Context, prefix string, paths []string) (map[string]string, error)
}

type IAMBlobSigner struct {
	bucket      string
	signerEmail string
	iamClient   *credentials.IamCredentialsClient
}

func NewIAMBlobSigner(bucket, signerEmail string, iamClient *credentials.IamCredentialsClient) *IAMBlobSigner {
	return &IAMBlobSigner{
		bucket:      bucket,
		signerEmail: signerEmail,
		iamClient:   iamClient,
	}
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
	expires := time.Now().Add(putURLExpiry)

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
	expires := time.Now().Add(getURLExpiry)

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	sem := make(chan struct{}, signConcurrency)
	var wg sync.WaitGroup
	var mu sync.Mutex
	var errOnce sync.Once
	var firstErr error

	for _, p := range paths {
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
			mu.Unlock()
		}(p)
	}
	wg.Wait()
	if firstErr != nil {
		return nil, firstErr
	}
	return out, nil
}
