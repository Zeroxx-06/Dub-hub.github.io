"""TTS providers.

Real engines available on this machine:
  * EspeakNG  — formant synthesis, ~100 languages incl. Nepali. Honest quality label:
                "compatibility voice" (robotic). Never presented as neural TTS.
Gated adapters (implemented, activated when weights are present on the machine):
  * Piper     — neural TTS from models/piper/*.onnx (Hugging Face checkpoints).
  * VoxCPM2   — adapter stub honouring settings-provided checkpoint dir; unavailable
                unless the owner installs it. No fabricated output when unavailable.
  * Cloning   — requires an installed cloning backend + explicit user authorization.
"""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

from ..config import ESPEAK, MODELS_DIR
from ..media import run as proc_run


class SynthResult(dict):
    """{path, duration, engine}"""


class EspeakTTS:
    name = "espeak"
    quality = "compatibility"  # honest label surfaced in the UI

    def list_voices(self, lang: str | None = None) -> list[dict]:
        try:
            proc = subprocess.run([ESPEAK, "--voices"], capture_output=True, text=True,
                                  timeout=30, env={"LC_ALL": "C", "PATH": "/usr/local/bin:/usr/bin:/bin"})
        except Exception:
            return []
        voices = []
        for line in proc.stdout.splitlines()[1:]:
            parts = line.split()
            if len(parts) >= 3:
                langcode = parts[1]
                voice_id = parts[3] if len(parts) > 3 else parts[2]
                if lang is None or langcode == lang or langcode.startswith(lang + "-") or langcode.split("_")[0] == lang:
                    voices.append({"id": voice_id, "lang": langcode, "engine": "espeak"})
        return voices

    def supports(self, lang: str) -> bool:
        return bool(self.list_voices(lang))

    def synth(self, text: str, out_wav: Path, lang: str = "en", voice: str | None = None,
              speed: float = 1.0, pitch: float = 1.0, volume: float = 1.0) -> SynthResult:
        out_wav.parent.mkdir(parents=True, exist_ok=True)
        words_per_min = max(80, min(450, int(175 * max(0.4, min(2.5, speed)))))
        pitch_val = max(0, min(99, int((pitch - 1.0) * 50)))
        amplitude = max(0, min(200, int(volume * 100)))
        args = [ESPEAK, "-v", voice or lang, "-s", str(words_per_min),
                "-p", str(pitch_val), "-a", str(amplitude), "-w", str(out_wav), text]
        proc = proc_run(args, timeout=600)
        if proc.returncode != 0 or not out_wav.exists() or out_wav.stat().st_size == 0:
            raise RuntimeError(f"espeak-ng synthesis failed: {proc.stderr[:300]}")
        return SynthResult(path=str(out_wav), engine="espeak")


class PiperTTS:
    name = "piper"
    quality = "neural"

    def list_voices(self, lang: str | None = None) -> list[dict]:
        base = MODELS_DIR / "piper"
        voices = []
        if base.exists():
            for f in sorted(base.glob("*.onnx")):
                stem = f.stem
                langtag = stem.split("-")[0]
                code = langtag.split("_")[0].lower()
                if lang is None or code == lang:
                    voices.append({"id": stem, "lang": langtag, "engine": "piper",
                                   "path": str(f.with_suffix(".onnx"))})
        return voices

    def supports(self, lang: str) -> bool:
        return bool(self.list_voices(lang))

    def synth(self, text: str, out_wav: Path, lang: str = "en", voice: str | None = None,
              speed: float = 1.0, pitch: float = 1.0, volume: float = 1.0) -> SynthResult:
        candidates = self.list_voices(lang)
        if not candidates:
            raise RuntimeError(
                f"No Piper voice installed for '{lang}'. Place a <lang>_XX-*.onnx (+ .onnx.json) "
                "voice in models/piper/ to enable neural speech for this language.")
        chosen = next((v for v in candidates if voice and v["id"] == voice), candidates[0])
        out_wav.parent.mkdir(parents=True, exist_ok=True)
        try:
            from piper import PiperVoice  # type: ignore
            v = PiperVoice.load(chosen["path"])
            with wave.open(str(out_wav), "wb") as wf:
                v.synthesize_wav(text, wf, syn_config=None)
        except Exception as e:
            raise RuntimeError(f"Piper synthesis failed: {e}. "
                               "Check the voice files in models/piper/.") from e
        return SynthResult(path=str(out_wav), engine="piper")


class VoxCPM2TTS:
    name = "voxcpm2"
    quality = "neural"

    def __init__(self) -> None:
        from ..db import get_setting
        self.ckpt = (get_setting("voxcpm2_path") or "") and Path(str(get_setting("voxcpm2_path")))

    def list_voices(self, lang: str | None = None) -> list[dict]:
        # VoxCPM2 supports a limited language set; only report when checkpoint present.
        if not (self.ckpt and self.ckpt.exists()):
            return []
        meta = self.ckpt / "languages.json"
        if meta.exists():
            try:
                langs = json.loads(meta.read_text())
                return [{"id": f"voxcpm2:{l}", "lang": l, "engine": "voxcpm2"}
                        for l in (langs if isinstance(langs, list) else [])]
            except Exception:
                pass
        return [{"id": "voxcpm2:default", "lang": lang or "zh", "engine": "voxcpm2"}]

    def supports(self, lang: str) -> bool:
        return False  # conservative: not runnable in this deployment; owner installs separately

    def synth(self, *a, **kw):  # pragma: no cover - requires owner-installed checkpoint
        raise RuntimeError(
            "VoxCPM2 is not installed on this machine. Configure its checkpoint path in "
            "Model settings on a machine with enough RAM/GPU. Refusing to fabricate speech.")


def get_engine(name: str):
    if name == "espeak":
        return EspeakTTS()
    if name == "piper":
        return PiperTTS()
    if name == "voxcpm2":
        return VoxCPM2TTS()
    raise RuntimeError(f"unknown tts engine {name}")


import json  # noqa: E402  (used by VoxCPM2 metadata read)
