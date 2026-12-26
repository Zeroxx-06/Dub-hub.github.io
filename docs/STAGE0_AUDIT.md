# VOXBRIDGE — STAGE 0: Repository Audit & Architecture Plan

Date: 2026-12-26
Status: Audit complete. No core pipeline code modified yet. This document records the actual
architecture of the upstream foundation and the verified capabilities of this deployment
environment, followed by the implementation plan for VOXBRIDGE.

---

## 1. Upstream audit — liuzhao1225/YouDub-Desktop

YouDub-Desktop (Apache-2.0) is an open-source video localization workspace. The default
branch ships three layers:

| Layer | Path | What it actually does |
| --- | --- | --- |
| Desktop shell | `apps/desktop` | Thin Electron main process: single-instance lock, OS keychain (`safeStorage`) credential bridge, Python backend supervision, native window chrome, auto-update |
| Web SPA | `apps/web` | Vite 8 + React 19 + Tailwind CSS v4. Owns the UI: workflow canvas built on `@xyflow/react`, node-level review editors, settings modal, task library |
| Runtime | `backend/app/server` | FastAPI control plane: `/api/*` REST, single-channel SSE at `/api/events`, SQLite (WAL) persistence, DAG execution engine, multi-protocol LLM client, ResourceManager |
| ML core | `backend/app/v1` | Whisper, `SentenceX` (sentence segmentation built on Whisper word timestamps), Demucs (source separation, vendored as a git submodule), Qwen forced aligner, VoxCPM2 speech synthesis, FFmpeg |

Key engineering facts verified from the source tree:

- **DAG + subprocess isolation.** `dag.py` (~82 KB) orchestrates workflow graphs;
  `stage_worker.py` runs each heavy ML stage as an isolated Python child process so GPU/RAM
  is released between stages. This is the pattern VOXBRIDGE adopts.
- **Translation with checkpoints.** `llm.py` speaks OpenAI, Anthropic and Gemini protocols
  with rolling sentence context and per-sentence checkpoint recovery — a long translation can
  resume after a crash without re-translating completed sentences.
- **Segmentation.** `whisper_resegment.py` re-cuts raw Whisper output into clean sentence
  cues while preserving word-level timing (the "SentenceX" idea).
- **Task model.** Tasks carry covers, step progress, errors and artifacts; UI supports
  cancel / retry / rerun / play / download. SSE streams progress to the SPA.
- **Inputs.** Local video plus yt-dlp URL import (YouTube, Shorts, Bilibili).
- **Setup model.** First launch prepares FFmpeg, yt-dlp, Python packages and local models
  (Whisper defaults to `large-v3-turbo`) via a ResourceManager; LLM providers are configured
  by the user in Settings — no keys ship with the project.
- **Testing.** `backend/tests` (pytest); requirements are grouped: base / media / download /
  whisper / voxcpm / demucs / qwen_forced_aligner.
- **Notices.** Apache-2.0 `LICENSE` + `THIRD_PARTY_NOTICES.md` covering DeepSeek design-token
  adaptation (MIT) and Tabler Icons (MIT).

### FFmpeg agent skill (kajisho5/ffmpeg-skill)

A Rust CLI/MCP plugin packaging FFmpeg expertise for agents. Inside VOXBRIDGE the engine
invokes the system FFmpeg 7.1.5 / FFprobe binaries directly with argument-array subprocess
 calls (never shell strings), which fulfils the same role in this codebase; the Rust plugin
itself is not a runtime dependency.

### Reuse decision

The Electron shell is intentionally dropped (browser-only deployment was requested). The Vite
SPA and the upstream ML core are not copied wholesale into this sandbox because (a) the
preview gateway serves exactly one port and (b) their heaviest dependencies (PyTorch, Demucs,
VoxCPM2 checkpoints) require far more RAM/disk than verified available here, and the Hugging
Face CDN is network-blocked from this environment (verified below). What is reused is the
*proven architecture*: DAG stage runner with subprocess isolation, SQLite WAL persistence,
SSE event streaming, checkpointed context translation, word-timestamp sentence assembly, and
the task lifecycle. VOXBRIDGE re-implements these patterns as an original web-first
application, keeps the Apache-2.0 license and third-party notice structure, and credits the
upstream project in `THIRD_PARTY_NOTICES.md`.

---

## 2. Deployment environment — verified capabilities

Verified on this machine (not assumed):

| Capability | Result |
| --- | --- |
| FFmpeg / FFprobe | 7.1.5 (Debian) — full codec set incl. libass subtitles, loudnorm, sidechain |
| Python | 3.12 with FastAPI 0.128, uvicorn, sse-starlette, pydantic 2 |
| Node | 24.x with Next.js 16.5 / React 19 / Tailwind 4 scaffolded |
| RAM / CPU | 4 GB, 2 vCPU — no GPU (CPU inference only) |
| faster-whisper 1.2.1 + ctranslate2 4.9.5 | Installed. **Model weights download from Hugging Face, which is network-blocked here (HTTP 429 verified).** Adapter is complete; on the owner's machine with normal internet, Whisper models download automatically. |
| Piper TTS 1.9.2 + onnxruntime | Installed. Voice checkpoints also live on Hugging Face → availability-gated the same way. |
| Vosk 0.3.x ASR | Installed and **verified working**: model downloaded from alphacephei.com (reachable), word-level timestamps confirmed in a live test. |
| eSpeak-NG 1.52 TTS | System binary present. **Verified synthesizing English and Nepali speech** in this sandbox. Robotic formant quality — exposed honestly as "compatibility voice", not as neural TTS. |
| Scientific stack | numpy / scipy / librosa / soundfile / scikit-learn — audio analysis, waveform peaks, heuristic diarization |
| LLM translation | No API key exists in the sandbox. Providers (OpenAI-compatible, Gemini, Ollama/LM Studio) are configured by the owner at runtime; until one is configured the translation stage reports "awaiting provider" instead of producing fabricated text. |

**Policy (hard requirement of this build):** no fake progress bars, no fabricated translation
or speech, no placeholder downloads. Every stage either runs a real engine or reports its
availability status truthfully in the UI.

---

## 3. VOXBRIDGE architecture

```
Browser ──(HTTPS, same origin, port 3000)──▶ Next.js 16 (React 19 + Tailwind 4)
   │                                            │  pages, auth middleware, session cookies
   │                                            │  /api/auth/*, /api/upload/*, /api/media/*
   │                                            │  /api/engine/*  ── proxy + owner-session check ──┐
   │                                            ▼                                                  │
   └─────────────── SSE /polling ◀──────── Next route handlers                                  │
                                                │ loopback only (127.0.0.1:8765) ◀──────────────┘
                                                ▼
                                    FastAPI engine (backend/engine)
                                      SQLite WAL ─ projects, tasks, stages, transcripts,
                                                   translations, voices, glossary, presets
                                      StageRunner ─ asyncio queue, subprocess-isolated stages,
                                                   retry / cancel / resume / crash recovery
                                      providers/  ─ asr (Vosk, faster-whisper), tts (eSpeak-NG,
                                                   Piper), translation (OpenAI-compat, Gemini,
                                                   Ollama, LM Studio), separation (FFmpeg,
                                                   Demucs-gated), diarization (heuristic)
                                      ffmpeg.py   ─ probe/extract/mix/render/export (arg arrays)
```

Security model:

- Engine binds to `127.0.0.1` only. The single public surface is Next.js, which enforces the
  owner session (HMAC-signed, httpOnly, SameSite=Lax, expiring) before proxying.
- First run → owner password setup (scrypt), no registration, no social login. Optional local
  PIN lock adds a screen-lock state. All state in SQLite on the local disk; no cloud buckets.
- Uploaded media is served only through authenticated `/api/media/*` routes — never a public
  static path. Filenames are treated as opaque data; all subprocess calls use argument arrays.
- `robots: noindex` meta + `X-Robots-Tag` header + login page is the root.
- Remote-access mode (reverse proxy on the owner's own server) ships disabled by default with
  documented cookie/TLS requirements.

---

## 4. Stage plan (maps the 18 pipeline steps)

| # | Stage | Engine used here | Gated alternative |
| --- | --- | --- | --- |
| 1 | Media inspection | FFprobe (real) | — |
| 2 | Audio extraction | FFmpeg 16 kHz mono (ASR) + stereo (mix) | — |
| 3 | Speech detection | energy VAD (numpy/scipy) | faster-whisper VAD when model present |
| 4 | Separation | FFmpeg center-channel dialogue/background split (labeled basic) | Demucs adapter (gated) |
| 5 | Language detection | configured or Vosk/Vosk-language-model probe; Whisper detect when present | — |
| 6 | Speaker diarization | pause/energy turn-splitting + KMeans on spectral stats (labeled basic) | pyannote adapter (gated) |
| 7 | Transcription | Vosk (real, word timestamps) | faster-whisper (gated on model) |
| 8 | Alignment | word timestamps → sentence assembly (SentenceX pattern) | Qwen aligner (gated) |
| 9 | Translation | provider system (OpenAI-compat / Gemini / Ollama / LM Studio) with rolling context, glossary, styles, checkpoints | offline Argos adapter if owner installs it |
| 10 | Translation QA | numeric/name preservation, length-ratio, empty checks, optional back-translation pass | — |
| 11 | Review | bilingual editor API, per-line approve/edit | — |
| 12 | Voice assignment | per-speaker profiles from the voice library | cloning adapter (authorization-gated) |
| 13 | Speech generation | eSpeak-NG (real, many languages incl. Nepali) | Piper / VoxCPM2 / OmniVoice adapters (gated) |
| 14 | Timing adjustment | FFmpeg atempo / silence-fit per segment | — |
| 15 | Mixing | FFmpeg amix + sidechain ducking + loudnorm, bg preservation | — |
| 16 | Subtitles | SRT / VTT / ASS / TXT / JSON generators (real) | — |
| 17 | Rendering | FFmpeg mux / burn-in | — |
| 18 | Verification | FFprobe validation + checksum + verification report | — |

Intermediate artifacts are stored per project under `storage/projects/<id>/`, so any failed
stage can be retried without redoing upstream work, and a killed engine resumes on restart.

## 5. Development stages

STAGE 1 shell/auth → STAGE 2 upload/inspection → STAGE 3 transcription → STAGE 4
translation/review → STAGE 5 voices/speech → STAGE 6 mixing → STAGE 7 subtitles →
STAGE 8 export → STAGE 9 history/recovery/privacy → STAGE 10 integration tests and
polish. Each stage ends with runnable tests before advancing.
