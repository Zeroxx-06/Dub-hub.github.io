"""ASR providers: Vosk (works here, verified) and faster-whisper (adapter, model-gated).

Both return word-level timing so the align stage can build sentence cues
(the SentenceX pattern reused from the upstream project's architecture).
"""
from __future__ import annotations

import json
import logging
import wave
from pathlib import Path

log = logging.getLogger("voxbridge.asr")


class ASRResult(dict):
    pass


class VoskASR:
    name = "vosk"
    available: bool

    def __init__(self) -> None:
        self.model_dir: Path | None = None

    def list_models(self) -> dict[str, str]:
        from ..config import MODELS_DIR
        out = {}
        base = MODELS_DIR / "vosk"
        if base.exists():
            for d in base.iterdir():
                if d.is_dir() and ((d / "final.mdl").exists() or (d / "am" / "final.mdl").exists()):
                    out[d.name] = str(d)
        return out

    def check(self, lang: str | None = None) -> str | None:
        models = self.list_models()
        if not models:
            return None
        if lang:
            pref = f"vosk-model-{lang}"  # e.g. vosk-model-small-en-us / vosk-model-en-us
            for name, path in models.items():
                if name.startswith(pref) or name.startswith(f"vosk-model-small-{lang}"):
                    return path
            # Hindi covers Devanagari scripts reasonably when no exact model exists
            if lang == "ne":
                for name, path in models.items():
                    if name.startswith(("vosk-model-small-hi", "vosk-model-hi")):
                        return path
            return None
        return next(iter(models.values()))

    def transcribe(self, wav16k: Path, lang: str | None, progress=None) -> ASRResult:
        model_path = self.check(lang)
        if not model_path:
            raise RuntimeError(
                f"No transcription model available for language '{lang}'. "
                "Install a matching model in models/vosk/ (see Language page for download names).")
        from vosk import Model, KaldiRecognizer  # type: ignore
        log.info("vosk: loading %s", model_path)
        model = Model(model_path)
        with wave.open(str(wav16k), "rb") as wf:
            rec = KaldiRecognizer(model, wf.getframerate())
            rec.SetWords(True)
            words: list[dict] = []
            total_frames = wf.getnframes()
            rate = wf.getframerate()
            seen = 0
            while True:
                data = wf.readframes(8000)
                if not data:
                    break
                seen += len(data) // 2
                if rec.AcceptWaveform(data):
                    words += json.loads(rec.Result()).get("result", [])
                if progress and total_frames:
                    progress(min(0.95, seen / max(1, total_frames) * 0.95))
            words += json.loads(rec.FinalResult()).get("result", [])
        for w in words:
            w["conf"] = w.get("conf", 0.8)
        text = " ".join(w["word"] for w in words)
        return ASRResult(text=text, words=words, language=lang or "unknown", engine="vosk")


class FasterWhisperASR:
    name = "faster-whisper"
    """Neural ASR with word timestamps. Requires model weights (Hugging Face or local dir)."""

    def list_models(self) -> list[str]:
        from ..config import MODELS_DIR
        base = MODELS_DIR / "faster-whisper"
        return [d.name for d in base.iterdir()] if base.exists() else []

    def transcribe(self, wav16k: Path, lang: str | None, progress=None,
                   model_size: str = "base") -> ASRResult:
        try:
            from faster_whisper import WhisperModel
        except Exception as e:  # pragma: no cover
            raise RuntimeError("faster-whisper is not installed on this machine.") from e
        try:
            model = WhisperModel(model_size, device="cpu", compute_type="int8")
        except Exception as e:
            raise RuntimeError(
                f"Could not load Whisper model '{model_size}': {e}. "
                "This usually means the model weights are not reachable (e.g. huggingface.co "
                "unreachable). Download them once or place them in models/faster-whisper/.") from e
        segments, info = model.transcribe(str(wav16k), word_timestamps=True,
                                          language=lang, vad_filter=True)
        words: list[dict] = []
        segs: list[dict] = []
        for seg in segments:
            s_words = seg.words or []
            for w in s_words:
                words.append({"word": w.word.strip(), "start": round(w.start, 3),
                              "end": round(w.end, 3), "conf": round(w.probability, 3)})
            segs.append({"start": seg.start, "end": seg.end, "text": seg.text.strip()})
            if progress:
                progress(min(0.95, seg.end / max(0.001, info.duration) * 0.95))
        text = " ".join(w["word"] for w in words)
        return ASRResult(text=text, words=words, language=info.language, engine="faster-whisper",
                         language_probability=round(float(info.language_probability), 3))
