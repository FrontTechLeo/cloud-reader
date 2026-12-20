# cloud-reader

Self-hosted personal temporary Markdown online reader built on **Google Cloud Serverless** (Cloud Run + Cloud Firestore Native + Cloud Storage + Firebase Hosting + Firebase Auth) with a single web core targeting **Desktop / Mobile / PWA / Capacitor Android (phone & tablet)** and a minimal Go CLI (`mdpush`).

## Key Design Decisions

- **Private single-owner by default**: Firebase Auth (Email/Password, public sign-up disabled in console), Firestore rules deny all client access (`allow read, write: if false`), Go API enforces Firebase ID Token + `ALLOWED_UIDS` allowlist.
- **Zero-ops 7-day expiry + Pin/Unpin**: Dual GCS prefixes (`temp/` with 7-day Lifecycle deletion, `pinned/` exempt) and Firestore Native TTL on `expires_at`.
- **Zero static service account keys**: Uses **IAM `SignBlob`** for V4 Signed URLs (compatible with GCP org policy `iam.disableServiceAccountKeyCreation=true`) and **Workload Identity Federation (OIDC)** for GitHub Actions.
- **Always Free friendly**: Defaults to single-region US locations (`us-west1`, `us-central1`, or `us-east1`) where Cloud Run and Cloud Storage Always Free quotas apply.
- **Android tablet ready**: Responsive breakpoints (phone / tablet portrait / tablet landscape), no forced portrait lock, `resizeableActivity="true"`, edge-to-edge safe areas, keyboard shortcuts, and pinch-to-zoom for Mermaid/Lightbox.

## Repository Layout

```text
cloud-reader/
├── apps/
│   ├── api/                 # Go Cloud Run API control plane
│   └── web/                 # React + Vite + pnpm + Capacitor Android
├── cmd/
│   └── mdpush/              # Go CLI for pushing local Markdown folders
└── infra/
    ├── firebase.json.example
    ├── firestore.rules
    ├── firestore.indexes.json
    ├── gcs-lifecycle.json
    ├── gcs-cors.json.example
    └── setup-gcp.sh.example
```

## Self-Hosting Quick Start

1. Create or reuse a GCP project (enable billing for Always Free quotas) and attach it to Firebase.
2. In Firebase Console:
   - Enable **Email/Password** sign-in.
   - Disable **Enable create (sign-up)** under Authentication → Settings → User actions.
   - Manually add your user account and record its UID.
   - Register a Web app and record `apiKey`, `authDomain`, `projectId`, `appId`.
3. Copy `infra/setup-gcp.sh.example`, `infra/firebase.json.example`, `infra/gcs-cors.json.example`, and `apps/web/.env.example`, filling in your own project/region/bucket values (these instance-specific files are gitignored).
4. Configure GitHub Repository Variables & Secrets for `.github/workflows/deploy-gcp.yml`:
   - **Variables**: `GCP_PROJECT_ID`, `GCP_REGION`, `GCS_BUCKET`, `AR_REPO`, `CLOUD_RUN_SERVICE`, `API_RUNTIME_SA`, `WIF_PROVIDER`, `WIF_SERVICE_ACCOUNT`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID`, `FIREBASE_APP_ID`
   - **Secrets**: `ALLOWED_UIDS`, `FIREBASE_API_KEY` (and optional `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` for signed Android releases)

## Local Development

- **Package manager**: `pnpm`
- **Go**: 1.24+
- **Node**: 22+
- **Android debugging**: Supports remote `adb connect <host>:<port>` without requiring a full local Android SDK when APKs are built via GitHub Actions.
  - **PR Debug APK (coexists with Release)**: Debug builds use `applicationIdSuffix ".debug"` and display as **Cloud Reader Debug**, so they can be installed side-by-side with the signed release app. Every PR automatically uploads `cloud-reader-android-debug` as a workflow artifact.
  - **Live H5 Debug Shell (no rebuild for frontend edits)**: Trigger **Build Android (Capacitor)** via `workflow_dispatch` with `server_url` (e.g. `https://<your-site>.web.app` or `http://localhost:5173` via `adb reverse`) to produce `cloud-reader-android-live-debug`. Release tag builds always force `CAPACITOR_BUILD_MODE=release` and ignore `CAPACITOR_SERVER_URL`.

## License

[MIT](./LICENSE)
