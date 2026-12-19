package main

import (
	"crypto/rand"
	"encoding/binary"
	"fmt"
	"path"
	"strings"
	"time"
)

const crockford = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

// NewArchiveID generates a 26-character lexicographically sortable ULID-like ID.
func NewArchiveID(now time.Time) (string, error) {
	var b [16]byte
	ms := uint64(now.UnixMilli())
	var ts [8]byte
	binary.BigEndian.PutUint64(ts[:], ms)
	copy(b[0:6], ts[2:8])
	if _, err := rand.Read(b[6:16]); err != nil {
		return "", err
	}

	var out [26]byte
	// Timestamp (48 bits -> 10 base32 chars)
	out[0] = crockford[(b[0]&224)>>5]
	out[1] = crockford[b[0]&31]
	out[2] = crockford[(b[1]&248)>>3]
	out[3] = crockford[((b[1]&7)<<2)|((b[2]&192)>>6)]
	out[4] = crockford[(b[2]&62)>>1]
	out[5] = crockford[((b[2]&1)<<4)|((b[3]&240)>>4)]
	out[6] = crockford[((b[3]&15)<<1)|((b[4]&128)>>7)]
	out[7] = crockford[(b[4]&124)>>2]
	out[8] = crockford[((b[4]&3)<<3)|((b[5]&224)>>5)]
	out[9] = crockford[b[5]&31]

	// Randomness (80 bits -> 16 base32 chars)
	out[10] = crockford[(b[6]&248)>>3]
	out[11] = crockford[((b[6]&7)<<2)|((b[7]&192)>>6)]
	out[12] = crockford[(b[7]&62)>>1]
	out[13] = crockford[((b[7]&1)<<4)|((b[8]&240)>>4)]
	out[14] = crockford[((b[8]&15)<<1)|((b[9]&128)>>7)]
	out[15] = crockford[(b[9]&124)>>2]
	out[16] = crockford[((b[9]&3)<<3)|((b[10]&224)>>5)]
	out[17] = crockford[b[10]&31]
	out[18] = crockford[(b[11]&248)>>3]
	out[19] = crockford[((b[11]&7)<<2)|((b[12]&192)>>6)]
	out[20] = crockford[(b[12]&62)>>1]
	out[21] = crockford[((b[12]&1)<<4)|((b[13]&240)>>4)]
	out[22] = crockford[((b[13]&15)<<1)|((b[14]&128)>>7)]
	out[23] = crockford[(b[14]&124)>>2]
	out[24] = crockford[((b[14]&3)<<3)|((b[15]&224)>>5)]
	out[25] = crockford[b[15]&31]
	return string(out[:]), nil
}

// ValidateRelativePath normalizes a POSIX relative path and rejects traversal or invalid segments.
func ValidateRelativePath(raw string) (string, error) {
	if raw == "" {
		return "", fmt.Errorf("empty file path")
	}
	if strings.ContainsRune(raw, 0) {
		return "", fmt.Errorf("path contains null byte")
	}
	if strings.Contains(raw, `\`) {
		return "", fmt.Errorf("path must use forward slashes")
	}
	if strings.HasPrefix(raw, "/") {
		return "", fmt.Errorf("absolute paths are not allowed")
	}
	for _, seg := range strings.Split(raw, "/") {
		if seg == "" || seg == "." || seg == ".." {
			return "", fmt.Errorf("invalid path segment in %q", raw)
		}
	}
	clean := path.Clean(raw)
	if clean == "." || clean == ".." || strings.HasPrefix(clean, "../") || strings.HasPrefix(clean, "/") {
		return "", fmt.Errorf("path escapes root: %q", raw)
	}
	return clean, nil
}

func IsMarkdownPath(p string) bool {
	lower := strings.ToLower(p)
	return strings.HasSuffix(lower, ".md") || strings.HasSuffix(lower, ".markdown") || strings.HasSuffix(lower, ".mdx")
}

func NormalizeMIME(mime, filePath string) string {
	m := strings.TrimSpace(strings.Split(mime, ";")[0])
	if m != "" {
		return m
	}
	if IsMarkdownPath(filePath) {
		return "text/markdown"
	}
	return "application/octet-stream"
}

func ValidateArchiveFiles(files []InitFileReq, maxFiles int, maxTotalBytes, maxFileBytes int64) ([]ArchiveFile, int64, error) {
	if len(files) == 0 {
		return nil, 0, fmt.Errorf("files must not be empty")
	}
	if len(files) > maxFiles {
		return nil, 0, fmt.Errorf("too many files: %d (max %d)", len(files), maxFiles)
	}

	seen := make(map[string]struct{}, len(files))
	out := make([]ArchiveFile, 0, len(files))
	var total int64

	for _, f := range files {
		clean, err := ValidateRelativePath(f.Path)
		if err != nil {
			return nil, 0, err
		}
		if _, dup := seen[clean]; dup {
			return nil, 0, fmt.Errorf("duplicate file path: %s", clean)
		}
		seen[clean] = struct{}{}

		if f.Size < 0 {
			return nil, 0, fmt.Errorf("negative file size for %s", clean)
		}
		if f.Size > maxFileBytes {
			return nil, 0, fmt.Errorf("file %s exceeds max size (%d > %d)", clean, f.Size, maxFileBytes)
		}
		total += f.Size
		if total > maxTotalBytes {
			return nil, 0, fmt.Errorf("archive exceeds max total size (%d > %d)", total, maxTotalBytes)
		}

		out = append(out, ArchiveFile{
			Path: clean,
			MIME: NormalizeMIME(f.MIME, clean),
			Size: f.Size,
			IsMD: IsMarkdownPath(clean),
		})
	}
	return out, total, nil
}

// SelectEntryFile chooses README.md -> index.md -> first markdown file (preferring root-level).
func SelectEntryFile(files []ArchiveFile, preferred string) string {
	if preferred != "" {
		if clean, err := ValidateRelativePath(preferred); err == nil {
			for _, f := range files {
				if f.Path == clean && f.IsMD {
					return f.Path
				}
			}
		}
	}

	// Priority 1: root README.md
	for _, f := range files {
		if f.IsMD && strings.EqualFold(f.Path, "README.md") {
			return f.Path
		}
	}
	// Priority 2: any README.md
	for _, f := range files {
		if f.IsMD && strings.EqualFold(path.Base(f.Path), "README.md") {
			return f.Path
		}
	}
	// Priority 3: root index.md
	for _, f := range files {
		if f.IsMD && strings.EqualFold(f.Path, "index.md") {
			return f.Path
		}
	}
	// Priority 4: any index.md
	for _, f := range files {
		if f.IsMD && strings.EqualFold(path.Base(f.Path), "index.md") {
			return f.Path
		}
	}
	// Priority 5: first markdown file
	for _, f := range files {
		if f.IsMD {
			return f.Path
		}
	}
	if len(files) > 0 {
		return files[0].Path
	}
	return ""
}

func RemainingSeconds(expiresAt *time.Time, now time.Time) *int64 {
	if expiresAt == nil {
		return nil
	}
	secs := int64(expiresAt.Sub(now).Seconds())
	if secs < 0 {
		secs = 0
	}
	return &secs
}
