"""Language capability registry.

Static language metadata (names, native names, regional variants) combined with
*runtime-detected* engine capabilities. Nothing here claims an engine supports
a language unless that engine genuinely reports support on this machine.
"""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

from .config import ESPEAK, MODELS_DIR

# code -> [english name, native name, regional variants]
LANGUAGES: dict[str, list] = {
    "en": ["English", "English", ["en-US", "en-GB", "en-IN", "en-AU"]],
    "zh": ["Chinese", "中文", ["zh-CN", "zh-TW", "zh-HK"]],
    "es": ["Spanish", "Español", ["es-ES", "es-MX", "es-AR"]],
    "fr": ["French", "Français", ["fr-FR", "fr-CA"]],
    "de": ["German", "Deutsch", ["de-DE", "de-AT", "de-CH"]],
    "hi": ["Hindi", "हिन्दी", ["hi-IN"]],
    "ne": ["Nepali", "नेपाली", ["ne-NP"]],
    "ja": ["Japanese", "日本語", ["ja-JP"]],
    "ko": ["Korean", "한국어", ["ko-KR"]],
    "pt": ["Portuguese", "Português", ["pt-BR", "pt-PT"]],
    "ru": ["Russian", "Русский", ["ru-RU"]],
    "ar": ["Arabic", "العربية", ["ar-SA", "ar-EG"]],
    "it": ["Italian", "Italiano", ["it-IT"]],
    "nl": ["Dutch", "Nederlands", ["nl-NL"]],
    "tr": ["Turkish", "Türkçe", ["tr-TR"]],
    "pl": ["Polish", "Polski", ["pl-PL"]],
    "vi": ["Vietnamese", "Tiếng Việt", ["vi-VN"]],
    "th": ["Thai", "ไทย", ["th-TH"]],
    "id": ["Indonesian", "Bahasa Indonesia", ["id-ID"]],
    "bn": ["Bengali", "বাংলা", ["bn-IN", "bn-BD"]],
    "ta": ["Tamil", "தமிழ்", ["ta-IN"]],
    "te": ["Telugu", "తెలుగు", ["te-IN"]],
    "ur": ["Urdu", "اردو", ["ur-PK"]],
    "fa": ["Persian", "فارسی", ["fa-IR"]],
    "sw": ["Swahili", "Kiswahili", ["sw-KE"]],
    "uk": ["Ukrainian", "Українська", ["uk-UA"]],
    "cs": ["Czech", "Čeština", ["cs-CZ"]],
    "el": ["Greek", "Ελληνικά", ["el-GR"]],
    "he": ["Hebrew", "עברית", ["he-IL"]],
    "ms": ["Malay", "Bahasa Melayu", ["ms-MY"]],
    "fi": ["Finnish", "Suomi", ["fi-FI"]],
    "sv": ["Swedish", "Svenska", ["sv-SE"]],
    "no": ["Norwegian", "Norsk", ["nb-NO"]],
    "da": ["Danish", "Dansk", ["da-DK"]],
    "ro": ["Romanian", "Română", ["ro-RO"]],
    "hu": ["Hungarian", "Magyar", ["hu-HU"]],
    "ca": ["Catalan", "Català", ["ca-ES"]],
    "si": ["Sinhala", "සිංහල", ["si-LK"]],
    "my": ["Burmese", "ဗမာစာ", []],
    "km": ["Khmer", "ខ្មែរ", []],
    "tl": ["Filipino", "Filipino", ["fil-PH"]],
}


def espeak_voices() -> dict[str, list[dict]]:
    """Real voice list from the installed espeak-ng binary: lang -> voices."""
    out: dict[str, list[dict]] = {}
    if not shutil.which(ESPEAK) and not Path(ESPEAK).exists():
        return out
    try:
        proc = subprocess.run(
            [ESPEAK, "--voices"], capture_output=True, text=True, timeout=30,
            env={"LC_ALL": "C", "PATH": "/usr/local/bin:/usr/bin:/bin"},
        )
        for line in proc.stdout.splitlines()[1:]:
            parts = line.split()
            if len(parts) >= 3:
                lang = parts[1]
                name = parts[3] if len(parts) > 3 else parts[2]
                out.setdefault(lang, []).append({"id": name, "lang": lang})
    except Exception:
        pass
    return out


def vosk_models() -> dict[str, dict]:
    """Downloaded vosk models under models/vosk: base lang -> {path, name}."""
    out: dict[str, dict] = {}
    base = MODELS_DIR / "vosk"
    if base.exists():
        for d in sorted(base.iterdir()):
            if d.is_dir() and ((d / "am").exists() or (d / "final.mdl").exists()):
                name = d.name  # e.g. vosk-model-small-en-us-0.15
                lang = (name.replace("vosk-model-small-", "")
                            .replace("vosk-model-", "").split("-")[0])
                out.setdefault(lang, {"path": str(d), "name": name})
    return out


def piper_voices() -> dict[str, list[dict]]:
    """Downloaded piper .onnx voices under models/piper."""
    out: dict[str, list[dict]] = {}
    base = MODELS_DIR / "piper"
    if base.exists():
        for f in sorted(base.glob("*.onnx")):
            stem = f.stem  # e.g. ne_NP-voice-low
            parts = stem.split("-")
            langtag = parts[0] if parts else stem
            lang = langtag.split("_")[0].lower()
            out.setdefault(lang, []).append({"id": stem, "lang": langtag, "path": str(f)})
    return out


def faster_whisper_status() -> dict:
    """Honest availability of the faster-whisper engine on THIS machine."""
    try:
        import faster_whisper  # noqa: F401
        installed = True
    except Exception:
        installed = False
    model_dir = MODELS_DIR / "faster-whisper"
    local_models = [d.name for d in model_dir.iterdir()] if model_dir.exists() else []
    return {
        "installed": installed,
        "local_models": local_models,
        "note": ("Model weights download from Hugging Face at first use. If this machine has "
                 "internet access to huggingface.co, models are fetched automatically; place "
                 "pre-downloaded models in models/faster-whisper/<name> otherwise."),
    }


def piper_status() -> dict:
    try:
        import piper  # noqa: F401
        installed = True
    except Exception:
        installed = False
    return {"installed": installed, "voices": piper_voices()}


def translation_provider_status() -> dict:
    import shutil
    from .db import get_setting
    providers = get_setting("translation_providers", {})
    configured = bool(providers and any(
        (p.get("enabled") and p.get("api_key")) or (p.get("enabled") and p.get("base_url"))
        for p in providers.values()
    ))
    zai = shutil.which("z-ai") is not None
    return {
        "configured": configured or zai,
        "active": "zai (deployment default)" if not configured and zai else
                  ("owner-configured" if configured else "none"),
        "providers": {**{k: {"enabled": bool(v.get("enabled")), "has_key": bool(v.get("api_key")),
                             "base_url": v.get("base_url") or "", "model": v.get("model") or ""}
                        for k, v in (providers or {}).items()},
                      "zai": {"enabled": True, "has_key": False, "base_url": "", "model": ""}},
        "note": ("Translation runs through an LLM provider. This deployment uses the locally "
                 "installed z-ai CLI by default; owners can configure their own OpenAI-compatible, "
                 "Gemini or Ollama endpoints. AI output always requires human review."),
    }


def capabilities() -> dict:
    """Full runtime capability report served to the UI language selectors."""
    esp = espeak_voices()
    vosk = vosk_models()
    pip = piper_voices()
    langs = {}
    for code, (name, native, variants) in LANGUAGES.items():
        espeak_langs = [l for l in esp if l == code or l.startswith(code + "-")]
        langs[code] = {
            "code": code, "name": name, "native": native, "variants": variants,
            "transcription": {
                "vosk": vosk.get(code),
                "faster_whisper": None,   # filled below by engine presence
            },
            "speech": {
                "espeak": espeak_langs and [{"id": v["id"], "lang": l}
                                            for l in espeak_langs for v in esp[l]],
                "piper": pip.get(code),
            },
            "limitations": [],
        }
        if not vosk.get(code):
            langs[code]["limitations"].append(
                "No local transcription model for this language is installed; "
                "install a matching Vosk model or a faster-whisper model to transcribe it.")
        if not (espeak_langs or pip.get(code)):
            langs[code]["limitations"].append(
                "No local speech generator supports this language yet — subtitles-only output "
                "is available, speech generation will be skipped rather than fabricate audio.")
    fw = faster_whisper_status()
    return {
        "languages": langs,
        "engines": {
            "vosk": {"available": bool(vosk), "models": vosk},
            "faster_whisper": fw,
            "espeak": {"available": bool(esp), "voices_count": sum(len(v) for v in esp.values())},
            "piper": piper_status(),
            "demucs": {"available": (MODELS_DIR / "demucs").exists(),
                       "note": "Requires PyTorch + Demucs weights on a machine with more RAM/GPU. "
                               "Until then the pipeline uses a real FFmpeg centre-channel split, "
                               "labelled as basic separation."},
            "translation": translation_provider_status(),
        },
    }
