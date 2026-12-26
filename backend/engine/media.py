"""FFmpeg/FFprobe helpers. All subprocess calls use argument arrays — never shell strings."""
from __future__ import annotations

import hashlib
import json
import subprocess
import wave
from pathlib import Path

import numpy as np

from .config import FFMPEG, FFPROBE, THUMB_DIR_NAME


class MediaError(Exception):
    pass


def run(args: list[str], timeout: int | None = None) -> subprocess.CompletedProcess:
    proc = subprocess.run(
        args, capture_output=True, text=True, timeout=timeout,
        env={"LC_ALL": "C", "PATH": "/usr/local/bin:/usr/bin:/bin"},
    )
    return proc


def probe(path: Path) -> dict:
    """Return normalized ffprobe information for a media file."""
    proc = run([FFPROBE, "-v", "error", "-print_format", "json",
                "-show_format", "-show_streams", str(path)])
    if proc.returncode != 0:
        raise MediaError(f"ffprobe failed: {proc.stderr[:500]}")
    data = json.loads(proc.stdout or "{}")
    fmt = data.get("format", {})
    streams = data.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    has_subtitle = any(s.get("codec_type") == "subtitle" for s in streams)
    info: dict = {
        "format": fmt.get("format_name"),
        "duration": float(fmt.get("duration") or 0),
        "size_bytes": int(fmt.get("size") or 0),
        "bit_rate": int(fmt.get("bit_rate") or 0),
        "has_video": video is not None,
        "has_audio": audio is not None,
        "has_subtitle_stream": has_subtitle,
        "video_codec": video.get("codec_name") if video else None,
        "width": video.get("width") if video else None,
        "height": video.get("height") if video else None,
        "fps": _fps(video) if video else None,
        "audio_codec": audio.get("codec_name") if audio else None,
        "sample_rate": int(audio.get("sample_rate") or 0) if audio else None,
        "channels": audio.get("channels") if audio else None,
    }
    return info


def _fps(video_stream: dict) -> float | None:
    fr = video_stream.get("avg_frame_rate") or video_stream.get("r_frame_rate")
    if fr and "/" in fr:
        num, den = fr.split("/")
        try:
            if float(den) > 0:
                return round(float(num) / float(den), 3)
        except Exception:
            return None
    return None


def extract_audio(src: Path, out_wav: Path, mono: bool = True, rate: int = 16000) -> None:
    args = [FFMPEG, "-y", "-i", str(src), "-vn", "-ac", "1" if mono else "2",
            "-ar", str(rate), "-c:a", "pcm_s16le", str(out_wav)]
    proc = run(args, timeout=1800)
    if proc.returncode != 0:
        raise MediaError(f"audio extraction failed: {proc.stderr[-600:]}")


def thumbnail(src: Path, out_png: Path, at: float = 1.0) -> bool:
    out_png.parent.mkdir(parents=True, exist_ok=True)
    proc = run([FFMPEG, "-y", "-ss", str(at), "-i", str(src), "-frames:v", "1",
                "-vf", "scale=480:-2", str(out_png)], timeout=120)
    return proc.returncode == 0 and out_png.exists()


def waveform_peaks(wav_path: Path, buckets: int = 900) -> list[float]:
    """Compute normalized RMS peaks from a 16-bit WAV for UI waveforms."""
    with wave.open(str(wav_path), "rb") as wf:
        n = wf.getnframes()
        raw = wf.readframes(n)
        rate = wf.getframerate()
    samples = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if samples.size == 0:
        return [0.0]
    bsize = max(1, samples.size // buckets)
    peaks = []
    for i in range(buckets):
        chunk = samples[i * bsize:(i + 1) * bsize]
        peaks.append(float(np.sqrt(np.mean(chunk ** 2))) if chunk.size else 0.0)
    m = max(peaks) or 1.0
    return [round(p / m, 4) for p in peaks]


def duration_of(path: Path) -> float:
    proc = run([FFPROBE, "-v", "error", "-show_entries", "format=duration",
                "-of", "default=nw=1:nk=1", str(path)])
    try:
        return float((proc.stdout or "0").strip())
    except Exception:
        return 0.0


def sha256_file(path: Path, chunk: int = 1 << 20) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            b = f.read(chunk)
            if not b:
                break
            h.update(b)
    return h.hexdigest()
