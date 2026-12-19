# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in `cloud-reader`, please **do not** open a public issue containing exploit details or secrets.

Use GitHub Private Vulnerability Reporting (Security tab → Report a vulnerability) or contact the repository maintainer privately.

## Security Model Notes

- Never commit Firebase API keys for private deployments, service account JSON keys, `.jks`/`.keystore` files, or personal UIDs to this repository.
- Always keep `Enable create (sign-up)` disabled in Firebase Auth, keep Firestore rules set to `allow read, write: if false;`, and keep GCS Public Access Prevention enabled.
- GitHub Actions uses Workload Identity Federation (OIDC) rather than long-lived static GCP keys.
