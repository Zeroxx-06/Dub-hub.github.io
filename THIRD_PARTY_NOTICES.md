# Third-Party Notices

VOXBRIDGE includes the following attributions. These notices do not replace the
VOXBRIDGE license (Apache-2.0) or the licenses distributed with installed dependencies.

## YouDub-Desktop — architecture foundation

Upstream project: [liuzhao1225/YouDub-Desktop](https://github.com/liuzhao1225/YouDub-Desktop),
licensed under the Apache License 2.0 (see `LICENSE`).

VOXBRIDGE reuses the *architectural patterns* proven by that project rather than copying
its code: a FastAPI control plane with SQLite (WAL) persistence, DAG-style stage
execution in isolated subprocesses, single-channel SSE event streaming, checkpointed
rolling-context LLM translation, sentence assembly from word-level timestamps, and a
task lifecycle with per-stage retry. The stage audit that led to this design is in
`docs/STAGE0_AUDIT.md`. Concepts and interfaces inspired by the upstream project are
credited here; all VOXBRIDGE source is original.

## FFmpeg / FFprobe

FFmpeg is invoked as an external binary (system package, Debian). FFmpeg is licensed
under LGPL-2.1/GPL depending on build configuration; the binary is not distributed by
this repository. See https://ffmpeg.org/legal.html.

## Vosk (speech recognition)

Python package `vosk` (Apache-2.0) and models from https://alphacephei.com/vosk/models
(downloaded into `models/vosk/` by the owner). Model licenses accompany each model
package.

## eSpeak NG (speech synthesis)

System binary `espeak-ng` (GPL-3.0). Invoked as an external process; not redistributed
by this repository. Voice data ships with the system package.

## faster-whisper / ctranslate2 / Piper / Demucs / VoxCPM2 (gated adapters)

Adapters are included as source and activate only when the owner installs the
corresponding package and weights:

- faster-whisper — MIT, model weights: Whisper (MIT) via Hugging Face
- ctranslate2 — MIT
- Piper — MIT, voices under their per-voice licenses on Hugging Face
- Demucs — MIT (weights: Meta AI research license), vendored upstream as a submodule
- VoxCPM2 — per its upstream license; the owner supplies checkpoint paths themselves

These packages are **not** dependencies of a default install and no weights are
redistributed here.

## Frontend stack

- Next.js, React, Tailwind CSS — MIT (their installed packages)
- Geist font family (via `next/font`) — SIL OFL 1.1

## AI-generated content

Translation and speech output are produced by the configured models at run time.
VOXBRIDGE never claims this output is guaranteed error-free; the UI surfaces warnings,
confidence and review states so the owner stays in control of what ships.
