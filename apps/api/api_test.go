package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

type fakeVerifier struct {
	tokens map[string]string
}

func (f *fakeVerifier) VerifyIDToken(_ context.Context, tok string) (string, error) {
	if uid, ok := f.tokens[tok]; ok {
		return uid, nil
	}
	return "", errors.New("invalid token")
}

type fakeSigner struct {
	invalidated []string
}

func (f *fakeSigner) SignPutBatch(_ context.Context, prefix string, files []ArchiveFile, maxFileBytes int64) ([]SignedUpload, error) {
	out := make([]SignedUpload, len(files))
	for i, file := range files {
		out[i] = SignedUpload{
			Path: file.Path,
			URL:  "https://storage.example/" + prefix + file.Path + "?sig=put",
			Headers: map[string]string{
				"Content-Type":                file.MIME,
				"x-goog-content-length-range": "0,20971520",
			},
		}
	}
	return out, nil
}

func (f *fakeSigner) SignGetBatch(_ context.Context, prefix string, paths []string) (map[string]string, error) {
	out := make(map[string]string, len(paths))
	for _, p := range paths {
		out[p] = "https://storage.example/" + prefix + p + "?sig=get"
	}
	return out, nil
}

func (f *fakeSigner) InvalidatePrefix(prefix string) {
	f.invalidated = append(f.invalidated, prefix)
}

type memStore struct {
	archives map[string]*Archive
	progress map[string]*ReadingProgress
}

func newMemStore() *memStore {
	return &memStore{
		archives: map[string]*Archive{},
		progress: map[string]*ReadingProgress{},
	}
}

func (m *memStore) CreateArchive(_ context.Context, a *Archive) error {
	cp := *a
	m.archives[a.ID] = &cp
	return nil
}

func (m *memStore) GetArchive(_ context.Context, id string) (*Archive, error) {
	a, ok := m.archives[id]
	if !ok {
		return nil, ErrNotFound
	}
	cp := *a
	return &cp, nil
}

func (m *memStore) MarkArchiveReady(_ context.Context, id, entry string) error {
	a, ok := m.archives[id]
	if !ok {
		return ErrNotFound
	}
	a.Status = "ready"
	a.EntryFile = entry
	return nil
}

func (m *memStore) ListArchives(_ context.Context, uid, tab string, now time.Time) ([]Archive, error) {
	var out []Archive
	for _, a := range m.archives {
		if a.UID != uid || a.Status != "ready" {
			continue
		}
		if tab == "pinned" && a.IsPinned {
			out = append(out, *a)
		}
		if tab != "pinned" && !a.IsPinned && a.ExpiresAt != nil && a.ExpiresAt.After(now) {
			out = append(out, *a)
		}
	}
	return out, nil
}

func (m *memStore) SetPinnedState(_ context.Context, uid, id, newPrefix string, pinned bool, now time.Time, expiresAt *time.Time) error {
	a, ok := m.archives[id]
	if !ok {
		return ErrNotFound
	}
	if a.UID != uid {
		return ErrForbidden
	}
	a.IsPinned = pinned
	a.GCSPrefix = newPrefix
	if pinned {
		a.PinnedAt = &now
		a.ExpiresAt = nil
	} else {
		a.PinnedAt = nil
		a.ExpiresAt = expiresAt
	}
	return nil
}

func (m *memStore) DeleteArchive(_ context.Context, uid, id string) error {
	delete(m.archives, id)
	delete(m.progress, uid+"_"+id)
	return nil
}

func (m *memStore) GetProgress(_ context.Context, uid, id string) (*ReadingProgress, error) {
	p, ok := m.progress[uid+"_"+id]
	if !ok {
		return nil, nil
	}
	cp := *p
	return &cp, nil
}

func (m *memStore) UpsertProgress(_ context.Context, p *ReadingProgress) error {
	cp := *p
	m.progress[p.UID+"_"+p.ArchiveID] = &cp
	return nil
}

type fakeObjects struct {
	existing map[string]bool
}

func (o *fakeObjects) ObjectExists(_ context.Context, key string) (bool, error) {
	return o.existing[key], nil
}

func (o *fakeObjects) CopyPrefix(_ context.Context, src, dst string, paths []string) error {
	for _, p := range paths {
		o.existing[dst+p] = true
	}
	return nil
}

func (o *fakeObjects) DeletePrefix(_ context.Context, prefix string) error {
	return nil
}

func TestValidateRelativePath(t *testing.T) {
	valid := []string{"README.md", "docs/intro.md", "img/中文 图片.png"}
	for _, p := range valid {
		got, err := ValidateRelativePath(p)
		if err != nil || got != p {
			t.Fatalf("expected valid %q, got %q err=%v", p, got, err)
		}
	}

	invalid := []string{"", "/etc/passwd", "../secret.md", "docs/../../a.md", `a\b.md`, "a//b.md", "./a.md", "a\x00b"}
	for _, p := range invalid {
		if _, err := ValidateRelativePath(p); err == nil {
			t.Fatalf("expected error for invalid path %q", p)
		}
	}
}

func TestSelectEntryFile(t *testing.T) {
	files := []ArchiveFile{
		{Path: "notes/a.md", IsMD: true},
		{Path: "index.md", IsMD: true},
		{Path: "docs/README.md", IsMD: true},
		{Path: "README.md", IsMD: true},
	}
	if got := SelectEntryFile(files, ""); got != "README.md" {
		t.Fatalf("want README.md, got %s", got)
	}
	if got := SelectEntryFile(files, "notes/a.md"); got != "notes/a.md" {
		t.Fatalf("want preferred notes/a.md, got %s", got)
	}
}

func TestAuthAndCORSAndInitCompleteFlow(t *testing.T) {
	cfg := Config{
		ProjectID:          "test-proj",
		GCSBucket:          "test-bucket",
		SignerEmail:        "signer@test.iam.gserviceaccount.com",
		AllowedUIDs:        map[string]struct{}{"allowed-uid": {}},
		CORSAllowedOrigins: []string{"https://localhost"},
		MaxFiles:           500,
		MaxTotalBytes:      100 * 1024 * 1024,
		MaxFileBytes:       20 * 1024 * 1024,
		InitPerHour:        30,
		InitBurst:          10,
		SignMaxInline:      150,
		TTLDays:            7,
	}
	store := newMemStore()
	objs := &fakeObjects{existing: map[string]bool{}}
	verifier := &fakeVerifier{tokens: map[string]string{
		"good":  "allowed-uid",
		"other": "stranger-uid",
	}}
	srv := NewServer(cfg, store, objs, &fakeSigner{}, verifier)
	router := srv.Router()

	// CORS preflight for Capacitor Android origin
	req := httptest.NewRequest(http.MethodOptions, "/api/archives", nil)
	req.Header.Set("Origin", "https://localhost")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent || rec.Header().Get("Access-Control-Allow-Origin") != "https://localhost" {
		t.Fatalf("unexpected CORS preflight response: code=%d origin=%q", rec.Code, rec.Header().Get("Access-Control-Allow-Origin"))
	}

	// Non-allowlisted UID -> 403
	req = httptest.NewRequest(http.MethodGet, "/api/archives", nil)
	req.Header.Set("Authorization", "Bearer other")
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("want 403 for stranger UID, got %d", rec.Code)
	}

	// Init archive -> 201
	body := `{"title":"demo","files":[{"path":"README.md","size":12,"mime":"text/markdown"}]}`
	req = httptest.NewRequest(http.MethodPost, "/api/archives/init", bytes.NewBufferString(body))
	req.Header.Set("Authorization", "Bearer good")
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("want 201 init, got %d: %s", rec.Code, rec.Body.String())
	}
	var initResp struct {
		ArchiveID string `json:"archive_id"`
		GCSPrefix string `json:"gcs_prefix"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &initResp); err != nil {
		t.Fatal(err)
	}
	objs.existing[initResp.GCSPrefix+"README.md"] = true

	// Complete -> 200
	req = httptest.NewRequest(http.MethodPost, "/api/archives/"+initResp.ArchiveID+"/complete", nil)
	req.Header.Set("Authorization", "Bearer good")
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("want 200 complete, got %d: %s", rec.Code, rec.Body.String())
	}

	// List temp -> 1 item
	req = httptest.NewRequest(http.MethodGet, "/api/archives?tab=temp", nil)
	req.Header.Set("Authorization", "Bearer good")
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("want 200 list, got %d", rec.Code)
	}
	var listResp struct {
		Items []ArchiveListItem `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &listResp); err != nil {
		t.Fatal(err)
	}
	if len(listResp.Items) != 1 || listResp.Items[0].RemainingSeconds == nil {
		t.Fatalf("expected 1 temp item with remaining_seconds, got %+v", listResp.Items)
	}

	// Pin -> 200 and invalidates old prefix cache
	req = httptest.NewRequest(http.MethodPost, "/api/archives/"+initResp.ArchiveID+"/pin", nil)
	req.Header.Set("Authorization", "Bearer good")
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("want 200 pin, got %d: %s", rec.Code, rec.Body.String())
	}
}

func TestSignerCacheAndInvalidate(t *testing.T) {
	s := NewIAMBlobSigner("bucket", "signer@test.iam.gserviceaccount.com", nil)
	now := time.Date(2026, 12, 20, 0, 0, 0, 0, time.UTC)
	s.nowFn = func() time.Time { return now }

	s.putCached(map[string]string{
		"temp/abc/README.md": "https://signed/readme",
		"temp/xyz/README.md": "https://signed/other",
	}, now)

	got, err := s.SignGetBatch(context.Background(), "temp/abc/", []string{"README.md"})
	if err != nil || got["README.md"] != "https://signed/readme" {
		t.Fatalf("expected cache hit, got %v err=%v", got, err)
	}

	s.InvalidatePrefix("temp/abc/")
	if _, ok := s.getCached("temp/abc/README.md", now); ok {
		t.Fatal("expected invalidated prefix entry to be removed")
	}
	if _, ok := s.getCached("temp/xyz/README.md", now); !ok {
		t.Fatal("expected unrelated prefix entry to remain cached")
	}
}
