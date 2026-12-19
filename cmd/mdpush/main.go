package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/mdp/qrterminal/v3"
)

var version = "dev"

var ignoredDirs = map[string]bool{
	".git":         true,
	"node_modules": true,
	"__MACOSX":     true,
}

var ignoredFiles = map[string]bool{
	".DS_Store": true,
	"Thumbs.db": true,
}

type localFile struct {
	RelPath string
	AbsPath string
	Size    int64
	MIME    string
}

type initFile struct {
	Path string `json:"path"`
	Size int64  `json:"size"`
	MIME string `json:"mime"`
}

type initResp struct {
	ArchiveID string `json:"archive_id"`
	Uploads   []struct {
		Path    string            `json:"path"`
		URL     string            `json:"url"`
		Headers map[string]string `json:"headers"`
	} `json:"uploads"`
}

func shouldIgnore(rel string) bool {
	slash := filepath.ToSlash(rel)
	parts := strings.Split(slash, "/")
	for i, p := range parts {
		if p == "" || ignoredDirs[p] {
			return true
		}
		if i == len(parts)-1 && ignoredFiles[p] {
			return true
		}
	}
	return false
}

func detectMIME(p string) string {
	ext := strings.ToLower(filepath.Ext(p))
	if ext == ".md" || ext == ".markdown" || ext == ".mdx" {
		return "text/markdown"
	}
	if m := mime.TypeByExtension(ext); m != "" {
		return strings.Split(m, ";")[0]
	}
	return "application/octet-stream"
}

func collectFiles(root string) ([]localFile, int64, error) {
	info, err := os.Stat(root)
	if err != nil {
		return nil, 0, err
	}
	if !info.IsDir() {
		return []localFile{{
			RelPath: filepath.Base(root),
			AbsPath: root,
			Size:    info.Size(),
			MIME:    detectMIME(root),
		}}, info.Size(), nil
	}

	var files []localFile
	var total int64
	err = filepath.WalkDir(root, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		rel, err := filepath.Rel(root, p)
		if err != nil || rel == "." {
			return nil
		}
		if d.IsDir() {
			if ignoredDirs[d.Name()] {
				return filepath.SkipDir
			}
			return nil
		}
		if shouldIgnore(rel) {
			return nil
		}
		fi, err := d.Info()
		if err != nil {
			return err
		}
		files = append(files, localFile{
			RelPath: filepath.ToSlash(rel),
			AbsPath: p,
			Size:    fi.Size(),
			MIME:    detectMIME(rel),
		})
		total += fi.Size()
		return nil
	})
	return files, total, err
}

func firebaseSignIn(ctx context.Context, client *http.Client, apiKey, email, password string) (string, error) {
	endpoint := "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=" + apiKey
	payload, _ := json.Marshal(map[string]any{
		"email":             email,
		"password":          password,
		"returnSecureToken": true,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode >= 300 {
		return "", fmt.Errorf("firebase auth failed (%d): %s", resp.StatusCode, string(body))
	}
	var out struct {
		IDToken string `json:"idToken"`
	}
	if err := json.Unmarshal(body, &out); err != nil || out.IDToken == "" {
		return "", fmt.Errorf("invalid firebase auth response")
	}
	return out.IDToken, nil
}

func uploadFile(ctx context.Context, client *http.Client, url string, headers map[string]string, absPath string) error {
	for attempt := 1; attempt <= 3; attempt++ {
		data, err := os.ReadFile(absPath)
		if err != nil {
			return err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPut, url, bytes.NewReader(data))
		if err != nil {
			return err
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		resp, err := client.Do(req)
		if err == nil {
			_ = resp.Body.Close()
			if resp.StatusCode < 300 {
				return nil
			}
			err = fmt.Errorf("upload returned %d", resp.StatusCode)
		}
		if attempt == 3 {
			return err
		}
		time.Sleep(time.Duration(attempt*400) * time.Millisecond)
	}
	return nil
}

func main() {
	var (
		apiURL   = flag.String("api", os.Getenv("CLOUD_READER_API"), "Cloud Reader API base URL (env CLOUD_READER_API)")
		token    = flag.String("token", os.Getenv("CLOUD_READER_TOKEN"), "Firebase ID token (env CLOUD_READER_TOKEN)")
		fbKey    = flag.String("firebase-key", os.Getenv("FIREBASE_API_KEY"), "Firebase Web API key for email/password login")
		email    = flag.String("email", os.Getenv("CLOUD_READER_EMAIL"), "Login email (used when --token is empty)")
		password = flag.String("password", os.Getenv("CLOUD_READER_PASSWORD"), "Login password (used when --token is empty)")
		title    = flag.String("title", "", "Archive title (defaults to directory name)")
		showVer  = flag.Bool("version", false, "Print version and exit")
	)
	flag.Parse()

	if *showVer {
		fmt.Printf("mdpush %s\n", version)
		return
	}

	target := "."
	if flag.NArg() > 0 {
		target = flag.Arg(0)
	}
	baseURL := strings.TrimRight(strings.TrimSpace(*apiURL), "/")
	if baseURL == "" {
		fmt.Fprintln(os.Stderr, "error: --api or CLOUD_READER_API is required")
		os.Exit(1)
	}

	files, totalBytes, err := collectFiles(target)
	if err != nil {
		fmt.Fprintf(os.Stderr, "error collecting files: %v\n", err)
		os.Exit(1)
	}
	if len(files) == 0 {
		fmt.Fprintln(os.Stderr, "error: no files found to upload")
		os.Exit(1)
	}
	if len(files) > 500 || totalBytes > 100*1024*1024 {
		fmt.Fprintf(os.Stderr, "error: bundle exceeds limits (%d files, %d bytes)\n", len(files), totalBytes)
		os.Exit(1)
	}

	archiveTitle := strings.TrimSpace(*title)
	if archiveTitle == "" {
		abs, _ := filepath.Abs(target)
		archiveTitle = filepath.Base(abs)
	}

	ctx := context.Background()
	client := &http.Client{Timeout: 60 * time.Second}

	idToken := strings.TrimSpace(*token)
	if idToken == "" {
		if *fbKey == "" || *email == "" || *password == "" {
			fmt.Fprintln(os.Stderr, "error: provide --token or (--firebase-key, --email, --password)")
			os.Exit(1)
		}
		idToken, err = firebaseSignIn(ctx, client, *fbKey, *email, *password)
		if err != nil {
			fmt.Fprintf(os.Stderr, "auth error: %v\n", err)
			os.Exit(1)
		}
	}

	initFiles := make([]initFile, len(files))
	fileMap := make(map[string]localFile, len(files))
	for i, f := range files {
		initFiles[i] = initFile{Path: f.RelPath, Size: f.Size, MIME: f.MIME}
		fileMap[f.RelPath] = f
	}

	initBody, _ := json.Marshal(map[string]any{"title": archiveTitle, "files": initFiles})
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/api/archives/init", bytes.NewReader(initBody))
	req.Header.Set("Authorization", "Bearer "+idToken)
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		fmt.Fprintf(os.Stderr, "init error: %v\n", err)
		os.Exit(1)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode >= 300 {
		fmt.Fprintf(os.Stderr, "init failed (%d): %s\n", resp.StatusCode, string(body))
		os.Exit(1)
	}

	var initRes initResp
	if err := json.Unmarshal(body, &initRes); err != nil {
		fmt.Fprintf(os.Stderr, "parse init response: %v\n", err)
		os.Exit(1)
	}

	fmt.Printf("Uploading %d files (%d bytes) as %q ...\n", len(files), totalBytes, archiveTitle)
	sem := make(chan struct{}, 6)
	var wg sync.WaitGroup
	var errOnce sync.Once
	var firstErr error
	for _, u := range initRes.Uploads {
		lf, ok := fileMap[u.Path]
		if !ok {
			continue
		}
		wg.Add(1)
		go func(rel, url string, headers map[string]string, abs string) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			if err := uploadFile(ctx, client, url, headers, abs); err != nil {
				errOnce.Do(func() { firstErr = fmt.Errorf("%s: %w", rel, err) })
			}
		}(u.Path, u.URL, u.Headers, lf.AbsPath)
	}
	wg.Wait()
	if firstErr != nil {
		fmt.Fprintf(os.Stderr, "upload error: %v\n", firstErr)
		os.Exit(1)
	}

	creq, _ := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/api/archives/"+initRes.ArchiveID+"/complete", bytes.NewReader([]byte("{}")))
	creq.Header.Set("Authorization", "Bearer "+idToken)
	creq.Header.Set("Content-Type", "application/json")
	cresp, err := client.Do(creq)
	if err != nil {
		fmt.Fprintf(os.Stderr, "complete error: %v\n", err)
		os.Exit(1)
	}
	cbody, _ := io.ReadAll(cresp.Body)
	_ = cresp.Body.Close()
	if cresp.StatusCode >= 300 {
		fmt.Fprintf(os.Stderr, "complete failed (%d): %s\n", cresp.StatusCode, string(cbody))
		os.Exit(1)
	}

	readerURL := fmt.Sprintf("%s/?archive=%s", baseURL, initRes.ArchiveID)
	fmt.Printf("\nDone! Open:\n  %s\n\n", readerURL)
	qrterminal.GenerateHalfBlock(readerURL, qrterminal.L, os.Stdout)
}
