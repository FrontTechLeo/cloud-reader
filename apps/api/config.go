package main

import (
	"fmt"
	"os"
	"strconv"
	"strings"
)

const (
	defaultPort          = "8080"
	defaultMaxFiles      = 500
	defaultMaxTotalBytes = 100 * 1024 * 1024 // 100 MiB
	defaultMaxFileBytes  = 20 * 1024 * 1024  // 20 MiB
	defaultInitRateHour  = 30
	defaultInitBurst     = 10
	defaultSignMaxInline = 150
	defaultTTLDays       = 7
)

type Config struct {
	Port               string
	ProjectID          string
	GCSBucket          string
	SignerEmail        string
	AllowedUIDs        map[string]struct{}
	CORSAllowedOrigins []string
	MaxFiles           int
	MaxTotalBytes      int64
	MaxFileBytes       int64
	InitPerHour        int
	InitBurst          int
	SignMaxInline      int
	TTLDays            int
}

func LoadConfig() (Config, error) {
	cfg := Config{
		Port:          envOr("PORT", defaultPort),
		ProjectID:     strings.TrimSpace(os.Getenv("GCP_PROJECT_ID")),
		GCSBucket:     strings.TrimSpace(os.Getenv("GCS_BUCKET")),
		SignerEmail:   strings.TrimSpace(os.Getenv("SIGNER_EMAIL")),
		AllowedUIDs:   parseCSVSet(os.Getenv("ALLOWED_UIDS")),
		MaxFiles:      envIntOr("MAX_FILES", defaultMaxFiles),
		MaxTotalBytes: int64(envIntOr("MAX_TOTAL_BYTES", defaultMaxTotalBytes)),
		MaxFileBytes:  int64(envIntOr("MAX_FILE_BYTES", defaultMaxFileBytes)),
		InitPerHour:   envIntOr("INIT_RATE_PER_HOUR", defaultInitRateHour),
		InitBurst:     envIntOr("INIT_RATE_BURST", defaultInitBurst),
		SignMaxInline: envIntOr("SIGN_MAX_INLINE", defaultSignMaxInline),
		TTLDays:       envIntOr("TTL_DAYS", defaultTTLDays),
	}

	if cfg.ProjectID == "" {
		return cfg, fmt.Errorf("GCP_PROJECT_ID is required")
	}
	if cfg.GCSBucket == "" {
		return cfg, fmt.Errorf("GCS_BUCKET is required")
	}
	if len(cfg.AllowedUIDs) == 0 {
		return cfg, fmt.Errorf("ALLOWED_UIDS is required (comma-separated Firebase UIDs)")
	}
	if cfg.SignerEmail == "" {
		return cfg, fmt.Errorf("SIGNER_EMAIL is required for IAM SignBlob V4 signing")
	}

	defaultOrigins := []string{
		fmt.Sprintf("https://%s.web.app", cfg.ProjectID),
		fmt.Sprintf("https://%s.firebaseapp.com", cfg.ProjectID),
		"https://localhost",
		"capacitor://localhost",
		"http://localhost:5173",
	}
	extra := parseCSVList(os.Getenv("CORS_ALLOWED_ORIGINS"))
	seen := make(map[string]struct{}, len(defaultOrigins)+len(extra))
	for _, o := range append(defaultOrigins, extra...) {
		if _, ok := seen[o]; ok {
			continue
		}
		seen[o] = struct{}{}
		cfg.CORSAllowedOrigins = append(cfg.CORSAllowedOrigins, o)
	}

	return cfg, nil
}

func envOr(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func envIntOr(key string, fallback int) int {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	n, err := strconv.Atoi(v)
	if err != nil || n <= 0 {
		return fallback
	}
	return n
}

func parseCSVSet(raw string) map[string]struct{} {
	out := make(map[string]struct{})
	for _, item := range parseCSVList(raw) {
		out[item] = struct{}{}
	}
	return out
}

func parseCSVList(raw string) []string {
	var out []string
	for _, part := range strings.Split(raw, ",") {
		p := strings.TrimSpace(part)
		if p != "" {
			out = append(out, p)
		}
	}
	return out
}
