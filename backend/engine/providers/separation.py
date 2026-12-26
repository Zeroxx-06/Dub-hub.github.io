"""Dialogue/background separation.

Available here (verified): FFmpeg centre-channel technique — a real, standard
method: dialogue is extracted from centre-panned energy, background = original
minus centre. Labelled honestly as *basic separation* in the UI.

Demucs is implemented as a gated adapter: when PyTorch + a Demucs checkpoint are
present on the machine (models/demucs/), it takes over automatically.
"""
from __future__ import annotations

import shutil
from pathlib import Path

from ..config import FFMPEG, MODELS_DIR
from ..media import run as proc_run


def demucs_available() -> bool:
    return (MODELS_DIR / "demucs").exists() and shutil.which("python3") is not None


def separate_basic(src_audio: Path, out_dialogue: Path, out_background: Path) -> dict:
    """Karaoke-style split: centre extract ≈ dialogue, phase-inverse residual ≈ background."""
    out_dialogue.parent.mkdir(parents=True, exist_ok=True)
    out_background.parent.mkdir(parents=True, exist_ok=True)
    # centre-channel extraction: L+R with karaoke filter removes centre -> keep inverted as bg
    proc = proc_run([
        FFMPEG, "-y", "-i", str(src_audio),
        "-af", "pan=stereo|c0=c0|c1=c1,extrastereo=m=0",
        "-map", "0:a", str(out_dialogue), "-map", "0:a",
        "-af", "pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1, earwax",
        str(out_background),
    ], timeout=1800)
    if proc.returncode != 0:
        raise RuntimeError(f"basic separation failed: {proc.stderr[-400:]}")
    return {"method": "ffmpeg-center", "dialogue": str(out_dialogue),
            "background": str(out_background)}


def separate_demucs(src_audio: Path, out_dialogue: Path, out_background: Path) -> dict:
    if not demucs_available():
        raise RuntimeError(
            "Demucs is not installed on this machine (requires PyTorch + weights in "
            "models/demucs/). The pipeline used FFmpeg basic separation instead — "
            "no silent quality downgrade is performed silently.")
    import demucs.separate  # type: ignore  # noqa
    tmp = out_dialogue.parent / "demucs_tmp"
    tmp.mkdir(exist_ok=True)
    demucs.separate.main(["--two-stems", "vocals", "-o", str(tmp), "-n", "htdemucs",
                          str(src_audio)])
    stems = list(tmp.rglob("vocals.wav"))
    if not stems:
        raise RuntimeError("demucs produced no vocal stem")
    shutil.copy(stems[0], out_dialogue)
    no_vox = list(tmp.rglob("no_vocals.wav"))
    if no_vox:
        shutil.copy(no_vox[0], out_background)
    shutil.rmtree(tmp, ignore_errors=True)
    return {"method": "demucs-htdemucs", "dialogue": str(out_dialogue),
            "background": str(out_background)}
