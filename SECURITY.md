# VOXBRIDGE — Security Model

VOXBRIDGE is built for one owner. This document states exactly what protects it.

## Authentication

- **Single owner account.** Created on first run; there is no registration, no social
  login, no password reset by email (the owner manages files locally).
- **Password hashing.** scrypt (N=16384, r=8, p=1, 64-byte key) with a random 16-byte
  salt, stored in `storage/auth.json` (mode 0600). Plaintext passwords are never stored
  or logged.
- **Sessions.** Random 256-bit tokens, HMAC-SHA256-signed cookie payload, httpOnly,
  SameSite=Lax, 12-hour expiry, server-side revocation on logout. Session records live
  in `storage/sessions.json` (mode 0600).
- **Optional PIN lock.** Secondary screen lock; the PIN is scrypt-hashed like the
  password and checked by the server, not the client.

## Network exposure

- The FastAPI engine binds **127.0.0.1 only**. Every engine request must carry the
  shared engine secret (generated at startup, stored in `storage/engine-secret`,
  mode 0600); requests without it get HTTP 403.
- The Next.js server is the single public surface. Every page and API route passes the
  auth middleware; `/api/engine/*` proxies validate the owner session *before* adding
  the engine secret.
- **No public file URLs.** Uploaded media, intermediates and exports are served only
  through `/api/media/*`, which checks the owner session and constrains paths to
  `storage/projects/<id>/…` (traversal-safe). There are no public static routes to user data.
- **No cloud storage.** Nothing leaves the machine unless the owner configures an LLM
  translation provider — in which case only transcript text is sent to that provider.

## Input handling

- Uploads are restricted to registered video/audio extensions and configurable size
  limits, reassembled from 4 MiB chunks, then validated by FFprobe; failing files are
  deleted automatically.
- Filenames are treated as opaque data: sanitized with an allow-list before touching the
  filesystem, never interpolated into shell strings. All FFmpeg/FFprobe/eSpeak/Vosk
  invocations use argument-array subprocess calls.
- Path parameters (project ids, artifact names, upload ids) are validated against
  pattern allow-lists and resolved-path containment checks.
- Provider API keys are stored server-side only, masked in every API response, and never
  embedded in frontend code or URLs.

## Privacy hardening

- `X-Robots-Tag: noindex, nofollow, noarchive` on every response plus
  `<meta name="robots" content="noindex">`; login is the public root.
- `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer`.
- Remote access is possible only by the owner placing the app behind a TLS reverse proxy
  they control; the shipped configuration is localhost-only.

## Reporting

If you find a vulnerability in your own deployment, you own the fix — the code is small
and meant to be read. Start with `lib/auth.ts`, `app/api/engine/[...path]/route.ts` and
`backend/engine/main.py` (the guard middleware).
