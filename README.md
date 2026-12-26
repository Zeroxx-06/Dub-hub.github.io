# VOXBRIDGE — Private AI Translation & Dubbing Studio

**Every Voice. Every Language.**

VOXBRIDGE is a private, single-user web studio that turns your videos and audio into
other languages: it transcribes the speech, translates it with context awareness, keeps
speakers and background sound alive, generates dubbed speech, and exports real,
verified media files. Everything runs on your machine.

Built on the architecture patterns of [YouDub-Desktop](https://github.com/liuzhao1225/YouDub-Desktop)
(Apache-2.0) — DAG stage execution with subprocess isolation, SQLite WAL persistence,
SSE event streaming, checkpointed context translation, word-timestamp sentence assembly —
re-implemented here as an original browser-first application. See
[docs/STAGE0_AUDIT.md](docs/STAGE0_AUDIT.md) for the full audit and
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for attribution.

## What actually runs (honest capability matrix)

VOXBRIDGE never fakes progress, never fabricates translations or speech, and never shows
a download button for an unverified file. What is genuinely available depends on what is
installed on **your** machine — the app detects this and tells you the truth:

| Stage | Works out of the box here | Needs owner setup |
| --- | --- | --- |
| Media inspection, audio extraction, waveform, thumbnails | FFmpeg / FFprobe 7.1 | — |
| Speech recognition | Vosk (word-level timestamps; models in `models/vosk/`) | faster-whisper (download a model or place one in `models/faster-whisper/`) |
| Language detection | manual selection | faster-whisper auto-detect |
| Speaker diarization | heuristic pause/energy + spectral clustering (labeled *basic*) | pyannote-class models |
| Background separation | FFmpeg centre-channel split (labeled *basic*) | Demucs (PyTorch + weights in `models/demucs/`) |
| Translation | LLM provider — configure OpenAI-compatible / Gemini / Ollama in **Settings → Models** | any of those; a local CLI provider is used in the bundled deployment |
| Speech synthesis | eSpeak NG (100+ languages incl. Nepali — honest *compatibility quality*) | Piper voices (`.onnx` in `models/piper/`), VoxCPM2 (configure checkpoint path) |
| Mixing, ducking, normalization | FFmpeg | — |
| Subtitles | SRT / VTT / ASS / TXT / JSON, bilingual | — |
| Export + verification | FFmpeg + FFprobe validation of every output | — |

If no installed voice supports a target language, VOXBRIDGE offers subtitles-only output
instead of producing badly pronounced speech. AI output is never described as
guaranteed error-free — the Translation Workspace exists precisely because review matters.

## The pipeline

18 stages, each independently retryable, each checkpointed on disk so a failure never
forces a restart from zero:

```
inspect → extract → vad → separate → detect_lang → diarize → transcribe → align
        → translate → qa → review → synthesize → fit_timing → mix
        → subtitles → render → verify
```

The queue supports pause / resume / cancel / retry-single-stage / full reprocess, and
recovers cleanly after an engine restart (interrupted stages reset to pending, completed
stages keep their artifacts).

## Running

```bash
# 1. Python dependencies (into a venv)
pip install -r backend/requirements.txt

# 2. Engine (loopback only; started automatically by the web layer too)
bash scripts/start-engine.sh

# 3. Web app
npm install
npm run dev            # http://localhost:3000
```

First visit asks you to create the single owner account (scrypt-hashed password stored
locally). There is no registration, no social login, no indexing.

### Optional engines

```bash
# Nepali-capable ASR alternative: faster-whisper (downloads weights on first use)
pip install faster-whisper
# Neural TTS voices (e.g. Nepali, when published for your target language)
# place *.onnx + *.onnx.json into models/piper/
# More Vosk languages: https://alphacephei.com/vosk/models  → unzip into models/vosk/
```

## Tests

```bash
cd backend
VOXBRIDGE_STORAGE=/tmp/vxbtest/storage VOXBRIDGE_MODELS=$PWD/../models \
  python -m pytest tests/ -q
```

17 tests cover upload validation, ffprobe inspection, the full 18-stage pipeline with a
real OpenAI-compatible provider (mocked HTTP server), every export format's verification
report, engine-secret enforcement, task pause/cancel/recovery and the honesty of the
language capability registry.

## Layout

```
app/                 Next.js 16 + React 19 + Tailwind 4 (16 pages, auth middleware)
app/api/             auth, chunked uploads, engine proxy, private media streaming
backend/engine/      FastAPI control plane, stage runner, providers, exporter
models/              vosk/, piper/, faster-whisper/, demucs/ (all optional, all configurable)
storage/            projects/, uploads/, voxbridge.db (SQLite WAL), secrets
scripts/             start-engine.sh, e2e_test.sh
docs/                STAGE0_AUDIT.md, PRIVACY.md
```

## License

Apache-2.0 (kept from the upstream project). Third-party notices in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
