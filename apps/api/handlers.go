package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
)

type Server struct {
	cfg      Config
	store    ArchiveStore
	objects  ObjectStore
	signer   URLSigner
	verifier TokenVerifier
	limiter  *UIDRateLimiter
	nowFn    func() time.Time
}

func NewServer(cfg Config, store ArchiveStore, objects ObjectStore, signer URLSigner, verifier TokenVerifier) *Server {
	return &Server{
		cfg:      cfg,
		store:    store,
		objects:  objects,
		signer:   signer,
		verifier: verifier,
		limiter:  NewUIDRateLimiter(cfg.InitPerHour, cfg.InitBurst),
		nowFn:    time.Now,
	}
}

func (s *Server) Router() http.Handler {
	r := chi.NewRouter()
	r.Use(middleware.Recoverer)
	r.Use(middleware.RealIP)
	r.Use(CORSMiddleware(s.cfg.CORSAllowedOrigins))

	r.Get("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	// Cloud Run reserves /healthz on *.a.run.app at the Google Frontend layer.
	r.Get("/health", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})

	r.Route("/api", func(r chi.Router) {
		r.Use(AuthMiddleware(s.verifier, s.cfg.AllowedUIDs))
		r.Get("/collections", s.handleListCollections)
		r.Post("/collections", s.handleCreateCollection)
		r.Patch("/collections/{id}", s.handleUpdateCollection)
		r.Delete("/collections/{id}", s.handleDeleteCollection)
		r.Post("/archives/init", s.handleInit)
		r.Post("/archives/{id}/complete", s.handleComplete)
		r.Get("/archives", s.handleList)
		r.Patch("/archives/{id}", s.handleUpdateArchive)
		r.Get("/archives/{id}/manifest", s.handleManifest)
		r.Post("/archives/{id}/sign-assets", s.handleSignAssets)
		r.Post("/archives/{id}/pin", s.handlePin)
		r.Post("/archives/{id}/unpin", s.handleUnpin)
		r.Put("/archives/{id}/progress", s.handleProgress)
		r.Delete("/archives/{id}", s.handleDelete)
	})

	return r
}

type InitFileReq struct {
	Path string `json:"path"`
	Size int64  `json:"size"`
	MIME string `json:"mime"`
}

type InitArchiveReq struct {
	Title        string        `json:"title"`
	CollectionID string        `json:"collection_id"`
	Files        []InitFileReq `json:"files"`
}

func (s *Server) handleInit(w http.ResponseWriter, r *http.Request) {
	uid := UIDFromContext(r.Context())
	if !s.limiter.Allow(uid) {
		writeError(w, http.StatusTooManyRequests, "rate limit exceeded for archive initialization")
		return
	}

	var req InitArchiveReq
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}

	title := strings.TrimSpace(req.Title)
	if title == "" {
		title = "untitled"
	}
	if len(title) > 200 {
		title = title[:200]
	}

	files, totalBytes, err := ValidateArchiveFiles(req.Files, s.cfg.MaxFiles, s.cfg.MaxTotalBytes, s.cfg.MaxFileBytes)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	collectionID, err := s.resolveCollectionID(r.Context(), uid, req.CollectionID)
	if err != nil {
		if errors.Is(err, ErrNotFound) || errors.Is(err, ErrForbidden) {
			writeError(w, http.StatusBadRequest, "collection not found")
			return
		}
		log.Printf("resolve collection %s: %v", req.CollectionID, err)
		writeError(w, http.StatusInternalServerError, "failed to resolve collection")
		return
	}

	now := s.nowFn().UTC()
	id, err := NewArchiveID(now)
	if err != nil {
		log.Printf("generate archive id: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to generate archive id")
		return
	}

	expiresAt := now.Add(time.Duration(s.cfg.TTLDays) * 24 * time.Hour)
	prefix := "temp/" + id + "/"
	entryFile := SelectEntryFile(files, "")

	archive := &Archive{
		ID:           id,
		UID:          uid,
		Title:        title,
		CollectionID: collectionID,
		EntryFile:    entryFile,
		GCSPrefix:    prefix,
		IsPinned:     false,
		Status:       "uploading",
		FileCount:    len(files),
		TotalBytes:   totalBytes,
		Files:        files,
		CreatedAt:    now,
		ExpiresAt:    &expiresAt,
	}

	if err := s.store.CreateArchive(r.Context(), archive); err != nil {
		log.Printf("create archive %s: %v", id, err)
		writeError(w, http.StatusInternalServerError, "failed to create archive record")
		return
	}

	uploads, err := s.signer.SignPutBatch(r.Context(), prefix, files, s.cfg.MaxFileBytes)
	if err != nil {
		log.Printf("sign put urls %s: %v", id, err)
		writeError(w, http.StatusInternalServerError, "failed to sign upload URLs")
		return
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"archive_id": id,
		"gcs_prefix": prefix,
		"expires_at": expiresAt,
		"uploads":    uploads,
	})
}

type CompleteArchiveReq struct {
	EntryFile string `json:"entry_file"`
}

func (s *Server) handleComplete(w http.ResponseWriter, r *http.Request) {
	uid := UIDFromContext(r.Context())
	id := chi.URLParam(r, "id")

	a, err := s.loadOwnedArchive(r.Context(), uid, id, false)
	if err != nil {
		s.handleDomainErr(w, err)
		return
	}

	var req CompleteArchiveReq
	if r.ContentLength > 0 {
		if err := decodeJSON(r, &req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid JSON payload")
			return
		}
	}

	entryFile := SelectEntryFile(a.Files, req.EntryFile)
	if entryFile == "" {
		writeError(w, http.StatusBadRequest, "archive has no entry file")
		return
	}

	// Verify entry object (and up to 2 more files) landed on GCS before marking ready.
	checkPaths := []string{entryFile}
	for _, f := range a.Files {
		if len(checkPaths) >= 3 {
			break
		}
		if f.Path != entryFile {
			checkPaths = append(checkPaths, f.Path)
		}
	}
	for _, p := range checkPaths {
		ok, err := s.objects.ObjectExists(r.Context(), a.GCSPrefix+p)
		if err != nil {
			log.Printf("verify object %s: %v", a.GCSPrefix+p, err)
			writeError(w, http.StatusInternalServerError, "failed to verify uploaded objects")
			return
		}
		if !ok {
			writeError(w, http.StatusBadRequest, "missing uploaded object: "+p)
			return
		}
	}

	if err := s.store.MarkArchiveReady(r.Context(), id, entryFile); err != nil {
		log.Printf("mark ready %s: %v", id, err)
		writeError(w, http.StatusInternalServerError, "failed to finalize archive")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"archive_id": id,
		"status":     "ready",
		"entry_file": entryFile,
	})
}

type ArchiveListItem struct {
	ID               string     `json:"id"`
	Title            string     `json:"title"`
	CollectionID     string     `json:"collection_id"`
	EntryFile        string     `json:"entry_file"`
	IsPinned         bool       `json:"is_pinned"`
	FileCount        int        `json:"file_count"`
	TotalBytes       int64      `json:"total_bytes"`
	CreatedAt        time.Time  `json:"created_at"`
	PinnedAt         *time.Time `json:"pinned_at,omitempty"`
	ExpiresAt        *time.Time `json:"expires_at,omitempty"`
	RemainingSeconds *int64     `json:"remaining_seconds,omitempty"`
}

func (s *Server) handleList(w http.ResponseWriter, r *http.Request) {
	uid := UIDFromContext(r.Context())
	tab := r.URL.Query().Get("tab")
	if tab != "pinned" {
		tab = "temp"
	}

	now := s.nowFn().UTC()
	archives, err := s.store.ListArchives(r.Context(), uid, tab, now)
	if err != nil {
		log.Printf("list archives tab=%s: %v", tab, err)
		writeError(w, http.StatusInternalServerError, "failed to list archives")
		return
	}

	collectionFilter := strings.TrimSpace(r.URL.Query().Get("collection_id"))
	if collectionFilter == "all" {
		collectionFilter = ""
	}

	items := make([]ArchiveListItem, 0, len(archives))
	for _, a := range archives {
		cid := normalizeCollectionID(a.CollectionID)
		if collectionFilter != "" && cid != collectionFilter {
			continue
		}
		items = append(items, ArchiveListItem{
			ID:               a.ID,
			Title:            a.Title,
			CollectionID:     cid,
			EntryFile:        a.EntryFile,
			IsPinned:         a.IsPinned,
			FileCount:        a.FileCount,
			TotalBytes:       a.TotalBytes,
			CreatedAt:        a.CreatedAt,
			PinnedAt:         a.PinnedAt,
			ExpiresAt:        a.ExpiresAt,
			RemainingSeconds: RemainingSeconds(a.ExpiresAt, now),
		})
	}
	var lastRead *LastRead
	lr, lrErr := s.store.GetLastRead(r.Context(), uid)
	if lrErr != nil {
		log.Printf("get last read uid=%s: %v", uid, lrErr)
	} else if lr != nil && lr.ArchiveID != "" {
		if a, err := s.loadOwnedArchive(r.Context(), uid, lr.ArchiveID, true); err == nil {
			lr.Title = a.Title
			lastRead = lr
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"tab":       tab,
		"items":     items,
		"last_read": lastRead,
	})
}

func (s *Server) handleManifest(w http.ResponseWriter, r *http.Request) {
	uid := UIDFromContext(r.Context())
	id := chi.URLParam(r, "id")

	a, err := s.loadOwnedArchive(r.Context(), uid, id, true)
	if err != nil {
		s.handleDomainErr(w, err)
		return
	}

	progress, err := s.store.GetProgress(r.Context(), uid, id)
	if err != nil {
		log.Printf("get progress %s: %v", id, err)
	}

	assetURLs := map[string]string{}
	var pathsToSign []string
	if len(a.Files) <= s.cfg.SignMaxInline {
		pathsToSign = make([]string, 0, len(a.Files))
		for _, f := range a.Files {
			pathsToSign = append(pathsToSign, f.Path)
		}
	} else {
		// Always pre-sign the target entry file (or last-read file) so the reader opens in 1 round-trip.
		if progress != nil && progress.CurrentFile != "" {
			pathsToSign = append(pathsToSign, progress.CurrentFile)
		}
		if a.EntryFile != "" && (progress == nil || progress.CurrentFile != a.EntryFile) {
			pathsToSign = append(pathsToSign, a.EntryFile)
		}
	}
	if len(pathsToSign) > 0 {
		signed, err := s.signer.SignGetBatch(r.Context(), a.GCSPrefix, pathsToSign)
		if err != nil {
			log.Printf("sign get manifest %s: %v", id, err)
			writeError(w, http.StatusInternalServerError, "failed to sign asset URLs")
			return
		}
		assetURLs = signed
	}

	now := s.nowFn().UTC()
	writeJSON(w, http.StatusOK, map[string]any{
		"archive": map[string]any{
			"id":                a.ID,
			"title":             a.Title,
			"collection_id":     normalizeCollectionID(a.CollectionID),
			"entry_file":        a.EntryFile,
			"is_pinned":         a.IsPinned,
			"file_count":        a.FileCount,
			"total_bytes":       a.TotalBytes,
			"files":             a.Files,
			"created_at":        a.CreatedAt,
			"pinned_at":         a.PinnedAt,
			"expires_at":        a.ExpiresAt,
			"remaining_seconds": RemainingSeconds(a.ExpiresAt, now),
		},
		"progress":   progress,
		"asset_urls": assetURLs,
	})
}

type SignAssetsReq struct {
	Paths []string `json:"paths"`
}

func (s *Server) handleSignAssets(w http.ResponseWriter, r *http.Request) {
	uid := UIDFromContext(r.Context())
	id := chi.URLParam(r, "id")

	a, err := s.loadOwnedArchive(r.Context(), uid, id, true)
	if err != nil {
		s.handleDomainErr(w, err)
		return
	}

	var req SignAssetsReq
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if len(req.Paths) == 0 || len(req.Paths) > s.cfg.SignMaxInline {
		writeError(w, http.StatusBadRequest, "paths length out of allowed range")
		return
	}

	known := make(map[string]struct{}, len(a.Files))
	for _, f := range a.Files {
		known[f.Path] = struct{}{}
	}
	cleanPaths := make([]string, 0, len(req.Paths))
	for _, raw := range req.Paths {
		p, err := ValidateRelativePath(raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if _, ok := known[p]; !ok {
			writeError(w, http.StatusBadRequest, "unknown asset path: "+p)
			return
		}
		cleanPaths = append(cleanPaths, p)
	}

	signed, err := s.signer.SignGetBatch(r.Context(), a.GCSPrefix, cleanPaths)
	if err != nil {
		log.Printf("sign assets %s: %v", id, err)
		writeError(w, http.StatusInternalServerError, "failed to sign asset URLs")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"asset_urls": signed})
}

func (s *Server) handlePin(w http.ResponseWriter, r *http.Request) {
	s.togglePin(w, r, true)
}

func (s *Server) handleUnpin(w http.ResponseWriter, r *http.Request) {
	s.togglePin(w, r, false)
}

func (s *Server) togglePin(w http.ResponseWriter, r *http.Request, pin bool) {
	uid := UIDFromContext(r.Context())
	id := chi.URLParam(r, "id")

	a, err := s.loadOwnedArchive(r.Context(), uid, id, !pin)
	if err != nil {
		s.handleDomainErr(w, err)
		return
	}
	if pin && a.IsPinned {
		writeJSON(w, http.StatusOK, map[string]any{"archive_id": id, "is_pinned": true, "pinned_at": a.PinnedAt})
		return
	}
	if !pin && !a.IsPinned {
		writeJSON(w, http.StatusOK, map[string]any{"archive_id": id, "is_pinned": false, "expires_at": a.ExpiresAt})
		return
	}

	oldPrefix := a.GCSPrefix
	newPrefix := "temp/" + id + "/"
	if pin {
		newPrefix = "pinned/" + id + "/"
	}

	paths := make([]string, 0, len(a.Files))
	for _, f := range a.Files {
		paths = append(paths, f.Path)
	}
	if err := s.objects.CopyPrefix(r.Context(), oldPrefix, newPrefix, paths); err != nil {
		log.Printf("copy prefix %s -> %s: %v", oldPrefix, newPrefix, err)
		writeError(w, http.StatusInternalServerError, "failed to copy archive objects")
		return
	}

	now := s.nowFn().UTC()
	var expiresAt *time.Time
	if !pin {
		exp := now.Add(time.Duration(s.cfg.TTLDays) * 24 * time.Hour)
		expiresAt = &exp
	}

	if err := s.store.SetPinnedState(r.Context(), uid, id, newPrefix, pin, now, expiresAt); err != nil {
		s.handleDomainErr(w, err)
		return
	}

	s.signer.InvalidatePrefix(oldPrefix)

	// Run bounded synchronous cleanup before returning so Cloud Run CPU throttling does not drop it.
	cleanupCtx, cleanupCancel := context.WithTimeout(r.Context(), 15*time.Second)
	if err := s.objects.DeletePrefix(cleanupCtx, oldPrefix); err != nil {
		log.Printf("cleanup prefix %s incomplete: %v", oldPrefix, err)
	}
	cleanupCancel()

	resp := map[string]any{
		"archive_id": id,
		"is_pinned":  pin,
	}
	if pin {
		resp["pinned_at"] = now
	} else {
		resp["expires_at"] = expiresAt
	}
	writeJSON(w, http.StatusOK, resp)
}

type ProgressReq struct {
	FilePath    string  `json:"file_path"`
	HeadingID   string  `json:"heading_id"`
	ScrollRatio float64 `json:"scroll_ratio"`
}

func (s *Server) handleProgress(w http.ResponseWriter, r *http.Request) {
	uid := UIDFromContext(r.Context())
	id := chi.URLParam(r, "id")

	a, err := s.loadOwnedArchive(r.Context(), uid, id, true)
	if err != nil {
		s.handleDomainErr(w, err)
		return
	}

	var req ProgressReq
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	cleanPath, err := ValidateRelativePath(req.FilePath)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if req.ScrollRatio < 0 {
		req.ScrollRatio = 0
	}
	if req.ScrollRatio > 1 {
		req.ScrollRatio = 1
	}

	existing, err := s.store.GetProgress(r.Context(), uid, id)
	if err != nil {
		log.Printf("load progress %s: %v", id, err)
		writeError(w, http.StatusInternalServerError, "failed to load progress")
		return
	}
	if existing == nil {
		existing = &ReadingProgress{
			UID:       uid,
			ArchiveID: id,
			Positions: map[string]ReadingPosition{},
		}
	}
	if existing.Positions == nil {
		existing.Positions = map[string]ReadingPosition{}
	}
	existing.CurrentFile = cleanPath
	existing.Positions[cleanPath] = ReadingPosition{
		HeadingID:   req.HeadingID,
		ScrollRatio: req.ScrollRatio,
	}
	existing.UpdatedAt = s.nowFn().UTC()
	existing.ExpiresAt = a.ExpiresAt

	if err := s.store.UpsertProgress(r.Context(), existing); err != nil {
		log.Printf("upsert progress %s: %v", id, err)
		writeError(w, http.StatusInternalServerError, "failed to save progress")
		return
	}
	if err := s.store.UpsertLastRead(r.Context(), uid, &LastRead{
		ArchiveID:   id,
		Title:       a.Title,
		FilePath:    cleanPath,
		HeadingID:   req.HeadingID,
		ScrollRatio: req.ScrollRatio,
		UpdatedAt:   existing.UpdatedAt,
	}); err != nil {
		log.Printf("upsert last read %s: %v", id, err)
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "saved", "updated_at": existing.UpdatedAt})
}

func (s *Server) handleDelete(w http.ResponseWriter, r *http.Request) {
	uid := UIDFromContext(r.Context())
	id := chi.URLParam(r, "id")

	a, err := s.loadOwnedArchive(r.Context(), uid, id, false)
	if err != nil {
		s.handleDomainErr(w, err)
		return
	}

	if err := s.store.DeleteArchive(r.Context(), uid, id); err != nil {
		log.Printf("delete archive %s: %v", id, err)
		writeError(w, http.StatusInternalServerError, "failed to delete archive")
		return
	}
	if err := s.store.DeleteLastReadIfArchive(r.Context(), uid, id); err != nil {
		log.Printf("delete last read %s: %v", id, err)
	}

	s.signer.InvalidatePrefix(a.GCSPrefix)

	// Bounded synchronous cleanup prevents Cloud Run CPU throttling from leaving orphan objects.
	cleanupCtx, cleanupCancel := context.WithTimeout(r.Context(), 15*time.Second)
	if err := s.objects.DeletePrefix(cleanupCtx, a.GCSPrefix); err != nil {
		log.Printf("delete prefix %s incomplete: %v", a.GCSPrefix, err)
	}
	cleanupCancel()

	writeJSON(w, http.StatusOK, map[string]any{"archive_id": id, "deleted": true})
}

func (s *Server) loadOwnedArchive(ctx context.Context, uid, id string, checkExpiry bool) (*Archive, error) {
	a, err := s.store.GetArchive(ctx, id)
	if err != nil {
		return nil, err
	}
	if a.UID != uid {
		return nil, ErrForbidden
	}
	if checkExpiry && !a.IsPinned && a.ExpiresAt != nil && !a.ExpiresAt.After(s.nowFn().UTC()) {
		return nil, ErrExpired
	}
	return a, nil
}

func (s *Server) handleDomainErr(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrNotFound):
		writeError(w, http.StatusNotFound, "resource not found")
	case errors.Is(err, ErrForbidden):
		writeError(w, http.StatusForbidden, "forbidden")
	case errors.Is(err, ErrExpired):
		writeError(w, http.StatusGone, "archive has expired")
	case errors.Is(err, ErrConflict):
		writeError(w, http.StatusConflict, "resource already exists")
	case errors.Is(err, ErrInvalidOperation):
		writeError(w, http.StatusBadRequest, "invalid operation")
	default:
		log.Printf("internal error: %v", err)
		writeError(w, http.StatusInternalServerError, "internal server error")
	}
}

func normalizeCollectionID(id string) string {
	trimmed := strings.TrimSpace(id)
	if trimmed == "" {
		return DefaultCollectionID
	}
	return trimmed
}

func (s *Server) resolveCollectionID(ctx context.Context, uid, raw string) (string, error) {
	cid := normalizeCollectionID(raw)
	if cid == DefaultCollectionID {
		return DefaultCollectionID, nil
	}
	col, err := s.store.GetCollection(ctx, cid)
	if err != nil {
		return "", err
	}
	if col.UID != uid {
		return "", ErrForbidden
	}
	return cid, nil
}

type CollectionReq struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

func validateCollectionReq(req CollectionReq) (string, string, error) {
	name := strings.TrimSpace(req.Name)
	if name == "" {
		return "", "", errors.New("collection name is required")
	}
	if len([]rune(name)) > 40 {
		return "", "", errors.New("collection name must be at most 40 characters")
	}
	if strings.EqualFold(name, DefaultCollectionName) || strings.EqualFold(name, DefaultCollectionID) {
		return "", "", errors.New("collection name is reserved")
	}
	desc := strings.TrimSpace(req.Description)
	if len([]rune(desc)) > 200 {
		return "", "", errors.New("collection description must be at most 200 characters")
	}
	return name, desc, nil
}

func (s *Server) handleListCollections(w http.ResponseWriter, r *http.Request) {
	uid := UIDFromContext(r.Context())
	custom, err := s.store.ListCollections(r.Context(), uid)
	if err != nil {
		log.Printf("list collections uid=%s: %v", uid, err)
		writeError(w, http.StatusInternalServerError, "failed to list collections")
		return
	}
	items := make([]Collection, 0, len(custom)+1)
	items = append(items, Collection{
		ID:          DefaultCollectionID,
		UID:         uid,
		Name:        DefaultCollectionName,
		Description: "未指定集合的文档默认保存在这里",
	})
	items = append(items, custom...)
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleCreateCollection(w http.ResponseWriter, r *http.Request) {
	uid := UIDFromContext(r.Context())
	var req CollectionReq
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	name, desc, err := validateCollectionReq(req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	existing, err := s.store.ListCollections(r.Context(), uid)
	if err != nil {
		log.Printf("list collections before create uid=%s: %v", uid, err)
		writeError(w, http.StatusInternalServerError, "failed to check existing collections")
		return
	}
	for _, c := range existing {
		if strings.EqualFold(c.Name, name) {
			writeError(w, http.StatusConflict, "collection name already exists")
			return
		}
	}

	now := s.nowFn().UTC()
	rawID, err := NewArchiveID(now)
	if err != nil {
		log.Printf("generate collection id: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to generate collection id")
		return
	}
	col := &Collection{
		ID:          "col_" + rawID,
		UID:         uid,
		Name:        name,
		Description: desc,
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	if err := s.store.CreateCollection(r.Context(), col); err != nil {
		log.Printf("create collection %s: %v", col.ID, err)
		writeError(w, http.StatusInternalServerError, "failed to create collection")
		return
	}
	writeJSON(w, http.StatusCreated, col)
}

func (s *Server) handleUpdateCollection(w http.ResponseWriter, r *http.Request) {
	uid := UIDFromContext(r.Context())
	id := chi.URLParam(r, "id")
	if id == DefaultCollectionID {
		writeError(w, http.StatusBadRequest, "default collection cannot be modified")
		return
	}
	col, err := s.store.GetCollection(r.Context(), id)
	if err != nil {
		s.handleDomainErr(w, err)
		return
	}
	if col.UID != uid {
		writeError(w, http.StatusForbidden, "forbidden")
		return
	}

	var req CollectionReq
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	name, desc, err := validateCollectionReq(req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	existing, err := s.store.ListCollections(r.Context(), uid)
	if err != nil {
		log.Printf("list collections before update uid=%s: %v", uid, err)
		writeError(w, http.StatusInternalServerError, "failed to check existing collections")
		return
	}
	for _, c := range existing {
		if c.ID != id && strings.EqualFold(c.Name, name) {
			writeError(w, http.StatusConflict, "collection name already exists")
			return
		}
	}

	now := s.nowFn().UTC()
	if err := s.store.UpdateCollection(r.Context(), id, name, desc, now); err != nil {
		log.Printf("update collection %s: %v", id, err)
		writeError(w, http.StatusInternalServerError, "failed to update collection")
		return
	}
	col.Name = name
	col.Description = desc
	col.UpdatedAt = now
	writeJSON(w, http.StatusOK, col)
}

func (s *Server) handleDeleteCollection(w http.ResponseWriter, r *http.Request) {
	uid := UIDFromContext(r.Context())
	id := chi.URLParam(r, "id")
	if id == DefaultCollectionID {
		writeError(w, http.StatusBadRequest, "default collection cannot be deleted")
		return
	}
	col, err := s.store.GetCollection(r.Context(), id)
	if err != nil {
		s.handleDomainErr(w, err)
		return
	}
	if col.UID != uid {
		writeError(w, http.StatusForbidden, "forbidden")
		return
	}
	if err := s.store.DeleteCollection(r.Context(), uid, id); err != nil {
		log.Printf("delete collection %s: %v", id, err)
		writeError(w, http.StatusInternalServerError, "failed to delete collection")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": id, "deleted": true})
}

type UpdateArchiveReq struct {
	CollectionID string `json:"collection_id"`
}

func (s *Server) handleUpdateArchive(w http.ResponseWriter, r *http.Request) {
	uid := UIDFromContext(r.Context())
	id := chi.URLParam(r, "id")
	if _, err := s.loadOwnedArchive(r.Context(), uid, id, false); err != nil {
		s.handleDomainErr(w, err)
		return
	}
	var req UpdateArchiveReq
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	cid, err := s.resolveCollectionID(r.Context(), uid, req.CollectionID)
	if err != nil {
		if errors.Is(err, ErrNotFound) || errors.Is(err, ErrForbidden) {
			writeError(w, http.StatusBadRequest, "collection not found")
			return
		}
		log.Printf("resolve collection for archive %s: %v", id, err)
		writeError(w, http.StatusInternalServerError, "failed to resolve collection")
		return
	}
	if err := s.store.SetArchiveCollection(r.Context(), uid, id, cid); err != nil {
		s.handleDomainErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"archive_id": id, "collection_id": cid})
}

func decodeJSON(r *http.Request, dst any) error {
	dec := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20))
	return dec.Decode(dst)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}
