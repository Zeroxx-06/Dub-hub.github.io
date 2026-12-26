"""VOXBRIDGE engine configuration.

All paths are derived from the project root; no model paths are hardcoded —
model directories are configurable through the settings table.
"""
from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]          # .../voxbridge
STORAGE = Path(os.environ.get("VOXBRIDGE_STORAGE", ROOT / "storage"))
MODELS_DIR = Path(os.environ.get("VOXBRIDGE_MODELS", ROOT / "models"))
UPLOAD_DIR = STORAGE / "uploads"
PROJECTS_DIR = STORAGE / "projects"
EXPORTS_DIR = STORAGE / "exports"                    # final deliverables per project live in project dir
DB_PATH = STORAGE / "voxbridge.db"
ENGINE_SECRET_FILE = STORAGE / "engine-secret"
THUMB_DIR_NAME = "thumbs"

for _d in (STORAGE, MODELS_DIR, UPLOAD_DIR, PROJECTS_DIR):
    _d.mkdir(parents=True, exist_ok=True)

FFMPEG = os.environ.get("VOXBRIDGE_FFMPEG", "ffmpeg")
FFPROBE = os.environ.get("VOXBRIDGE_FFPROBE", "ffprobe")
ESPEAK = os.environ.get("VOXBRIDGE_ESPEAK", "espeak-ng")

ENGINE_PORT = int(os.environ.get("VOXBRIDGE_ENGINE_PORT", "8765"))
ENGINE_HOST = "127.0.0.1"                            # loopback only, never exposed

# Upload limits (configurable via settings table at runtime)
DEFAULT_MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024    # 2 GiB
DEFAULT_CHUNK_SIZE = 4 * 1024 * 1024                  # 4 MiB

VIDEO_EXTS = {".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v"}
AUDIO_EXTS = {".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".opus"}
SUPPORTED_EXTS = VIDEO_EXTS | AUDIO_EXTS

# Pipeline stage order (single linear DAG; retry/resume operates per stage)
STAGES = [
    "inspect",        # 1  ffprobe inspection + thumbnail + waveform
    "extract",        # 2  audio extraction (asr mono + mix stereo)
    "vad",            # 3  speech detection
    "separate",       # 4  dialogue/background separation
    "detect_lang",    # 5  source language detection
    "diarize",        # 6  speaker diarization
    "transcribe",     # 7  word-level transcription
    "align",          # 8  sentence assembly from word timestamps
    "translate",      # 9  context-aware translation (per target language)
    "qa",             # 10 translation quality checks
    "review",         # 11 human review gate (auto-passes unless required)
    "synthesize",     # 12+13 voice assignment + speech generation
    "fit_timing",     # 14 timing adjustment per segment
    "mix",            # 15 background mixing + ducking + normalize
    "subtitles",      # 16 subtitle files
    "render",         # 17 video/audio rendering
    "verify",         # 18 final output verification
]
