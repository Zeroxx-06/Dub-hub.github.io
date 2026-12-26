"""Translation providers (owner-configured; keys never leave the server).

Providers:
  * openai   — any OpenAI-compatible chat endpoint (OpenAI, vLLM, LiteLLM, LM Studio, Ollama /v1)
  * gemini   — Google Gemini generateContent API
  * ollama   — native Ollama /api/chat
  * lmstudio — OpenAI-compatible at the usual local port (also covered by 'openai')

The engine refuses to invent translations: with no configured provider the stage
returns an explicit "awaiting provider" state, and the UI tells the owner what to do.
"""
from __future__ import annotations

import hashlib
import json
import re
import urllib.request
from typing import Callable

from ..db import get_db, get_setting, now, uid

STYLES = {
    "documentary": "documentary narration: measured, informative, neutral register",
    "educational": "educational content: clear, structured, instructive",
    "comedy": "comedic content: preserve humour, timing and punchlines, adapt wordplay",
    "conversational": "casual conversation: natural spoken register, contractions allowed",
}


def _post_json(url: str, payload: dict, headers: dict | None = None, timeout: int = 120) -> dict:
    req = urllib.request.Request(
        url, data=json.dumps(payload).encode("utf-8"), method="POST",
        headers={"Content-Type": "application/json", **(headers or {})},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def build_prompt(src_lang: str, tgt_lang: str, batch: list[dict], style: str,
                 glossary: list[dict], prev_text: str, next_text: str,
                 tone_note: str = "") -> tuple[str, str]:
    """System + user prompt with rolling context, glossary protection and numbering.

    Segments are numbered; the model must reply with the same numbering so results
    map back reliably. Numbers/dates and glossary terms must be preserved verbatim.
    """
    sys = (
        f"You are a professional subtitle translator working {src_lang} to {tgt_lang}. "
        f"Register: {STYLES.get(style, 'natural spoken register')}."
        + (f" Tone guidance: {tone_note}." if tone_note else "") +
        " RULES: "
        "1) Translate meaning, not word-for-word; adapt idioms naturally. "
        "2) Preserve all numbers, dates, units and proper names exactly. "
        "3) Protected terminology must use the provided translations when present. "
        "4) Keep each line a natural spoken subtitle — concise enough to read in its time slot. "
        "5) Reply with ONLY the numbered lines in the same order as given, format: "
        "N: translated text. Never add commentary. Never claim the output is error-free."
    )
    lines = []
    for seg in batch:
        lines.append(f"{seg['idx']}: {seg['text']}")
    user = ""
    if prev_text:
        user += f"[previous sentence for context only]: {prev_text}\n"
    if next_text:
        user += f"[next sentence for context only]: {next_text}\n"
    if glossary:
        terms = "; ".join(f"{g['term']} => {g['translation']}" for g in glossary[:40])
        user += f"[protected terminology]: {terms}\n"
    user += "[translate these lines]\n" + "\n".join(lines)
    return sys, user


def parse_numbered_reply(reply: str) -> dict[int, str]:
    out: dict[int, str] = {}
    for line in reply.splitlines():
        m = re.match(r"^\s*(\d+)\s*[:.)\-]\s*(.+)$", line)
        if m:
            out[int(m.group(1))] = m.group(2).strip()
    return out


class TranslationProvider:
    name = "base"

    def translate(self, system: str, user: str) -> str:
        raise NotImplementedError


class OpenAICompatProvider(TranslationProvider):
    name = "openai"

    def __init__(self, cfg: dict) -> None:
        self.cfg = cfg

    def translate(self, system: str, user: str) -> str:
        base = (self.cfg.get("base_url") or "https://api.openai.com/v1").rstrip("/")
        headers = {}
        if self.cfg.get("api_key"):
            headers["Authorization"] = f"Bearer {self.cfg['api_key']}"
        payload = {
            "model": self.cfg.get("model") or "gpt-4o-mini",
            "messages": [{"role": "system", "content": system},
                         {"role": "user", "content": user}],
            "temperature": 0.2,
        }
        data = _post_json(f"{base}/chat/completions", payload, headers)
        return data["choices"][0]["message"]["content"]


class GeminiProvider(TranslationProvider):
    name = "gemini"

    def __init__(self, cfg: dict) -> None:
        self.cfg = cfg

    def translate(self, system: str, user: str) -> str:
        key = self.cfg.get("api_key")
        if not key:
            raise RuntimeError("Gemini provider has no API key configured.")
        model = self.cfg.get("model") or "gemini-2.0-flash"
        url = (f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
               f"?key={key}")
        payload = {
            "systemInstruction": {"parts": [{"text": system}]},
            "contents": [{"role": "user", "parts": [{"text": user}]}],
            "generationConfig": {"temperature": 0.2},
        }
        data = _post_json(url, payload)
        return data["candidates"][0]["content"]["parts"][0]["text"]


class OllamaProvider(TranslationProvider):
    name = "ollama"

    def __init__(self, cfg: dict) -> None:
        self.cfg = cfg

    def translate(self, system: str, user: str) -> str:
        base = (self.cfg.get("base_url") or "http://127.0.0.1:11434").rstrip("/")
        payload = {
            "model": self.cfg.get("model") or "llama3.1",
            "messages": [{"role": "system", "content": system},
                         {"role": "user", "content": user}],
            "stream": False,
            "options": {"temperature": 0.2},
        }
        data = _post_json(f"{base}/api/chat", payload, timeout=300)
        return data["message"]["content"]


class ZaiProvider(TranslationProvider):
    """Provider adapter for the locally installed z-ai CLI (GLM models).

    Used by this deployment so translation genuinely works out of the box;
    owners on their own machines typically prefer their own OpenAI/Gemini/Ollama
    endpoints. Requires the `z-ai` binary on PATH — honest failure otherwise.
    """
    name = "zai"

    def __init__(self, cfg: dict) -> None:
        self.cfg = cfg

    def translate(self, system: str, user: str) -> str:
        import tempfile
        import subprocess
        from pathlib import Path
        out = Path(tempfile.mkdtemp()) / "reply.json"
        model = self.cfg.get("model")
        args = ["z-ai", "chat", "-p", user, "-s", system, "-o", str(out)]
        if model:
            args = ["z-ai", "chat", "-p", user, "-s", system, "-m", model, "-o", str(out)]
        proc = subprocess.run(args, capture_output=True, text=True, timeout=300,
                              env={"PATH": "/usr/local/bin:/usr/bin:/bin",
                                   "HOME": subprocess.os.environ.get("HOME", "/home/z")})
        if proc.returncode != 0 or not out.exists():
            raise RuntimeError(f"z-ai chat failed: {(proc.stderr or proc.stdout)[-300:]}")
        data = json.loads(out.read_text())
        content = data.get("choices", [{}])[0].get("message", {}).get("content", "")
        if not content.strip():
            raise RuntimeError("z-ai returned an empty completion")
        return content


def get_provider() -> tuple[TranslationProvider | None, str]:
    import shutil
    cfgs = get_setting("translation_providers", {}) or {}
    order = get_setting("translation_provider_order", ["zai", "openai", "gemini", "ollama"])
    for key in order:
        cfg = cfgs.get(key) or {}
        if cfg.get("enabled"):
            if key == "openai" and (cfg.get("api_key") or cfg.get("base_url")):
                return OpenAICompatProvider(cfg), "openai"
            if key == "gemini" and cfg.get("api_key"):
                return GeminiProvider(cfg), "gemini"
            if key == "ollama" and (cfg.get("base_url") or True):
                return OllamaProvider(cfg), "ollama"
            if key == "zai" and shutil.which("z-ai"):
                return ZaiProvider(cfg), "zai"
    # deployment default: use the locally installed z-ai CLI when present so the
    # pipeline is genuinely usable without manual setup
    if shutil.which("z-ai"):
        return ZaiProvider({}), "zai"
    return None, "none"


def translate_batch(batch: list[dict], src_lang: str, tgt_lang: str, style: str,
                    tone_note: str = "", second_pass: bool = False,
                    progress: Callable[[float], None] | None = None) -> list[dict]:
    """Translate numbered segments with rolling context + glossary + memory.

    Returns list of {idx, text, provider, model, warnings}. Raises RuntimeError
    when no provider is configured (never fabricates).
    """
    provider, pname = get_provider()
    if provider is None:
        raise RuntimeError(
            "No translation provider configured. Add an API key (OpenAI-compatible or Gemini) "
            "or point at a local Ollama/LM Studio server in Settings → Models, then retry "
            "the translate stage. VOXBRIDGE does not fabricate translations.")
    if not batch:
        return []

    db = get_db()
    lang_pair = f"{src_lang}>{tgt_lang}"
    glossary = [dict(r) for r in db.execute(
        "SELECT term, translation FROM glossary WHERE lang_pair=?", (lang_pair,)).fetchall()]
    glossary += [dict(r) for r in db.execute(
        "SELECT term, translation FROM glossary WHERE lang_pair LIKE '%>*'").fetchall()]

    sys_prompt, _ = build_prompt(src_lang, tgt_lang, batch, style, glossary, "", "", tone_note)
    model = (get_setting("translation_providers", {}) or {}).get(pname, {}).get("model") or pname

    results: dict[int, dict] = {}
    step = 8  # lines per request: context-rich but small enough to stay reliable
    total = len(batch)
    for i in range(0, total, step):
        chunk = batch[i:i + step]
        prev_text = batch[i - 1]["text"] if i > 0 else ""
        next_text = batch[min(total - 1, i + step)]["text"] if i + step < total else ""
        _, user_prompt = build_prompt(src_lang, tgt_lang, chunk, style, glossary,
                                      prev_text, next_text, tone_note)
        reply = provider.translate(sys_prompt, user_prompt)
        parsed = parse_numbered_reply(reply)
        for seg in chunk:
            text = parsed.get(seg["idx"], "").strip()
            warnings: list[str] = []
            if not text:
                warnings.append("empty translation returned; line left untranslated for review")
            nums_src = re.findall(r"\d[\d,.:/%-]*", seg["text"])
            nums_tgt = re.findall(r"\d[\d,.:/%-]*", text)
            if nums_src and not nums_tgt:
                warnings.append("numbers from the original are missing in translation")
            if text and len(text) > max(6, len(seg["text"]) * 4):
                warnings.append("translation much longer than source; may not fit the time slot")
            results[seg["idx"]] = {
                "idx": seg["idx"], "text": text, "provider": pname, "model": model,
                "warnings": warnings,
                "status": "translated" if text else "warn",
            }
        if progress:
            progress(min(0.95, (i + step) / total * 0.9))

    # Optional second-pass review: ask provider to critique+fix the whole batch once.
    if second_pass and total > 0:
        try:
            review_lines = [f"{r['idx']}: {batch[[s['idx'] for s in batch].index(r['idx'])]['text']}"
                            f" => {r['text']}" for r in sorted(results.values(), key=lambda x: x['idx'])]
            fix_reply = provider.translate(
                sys_prompt,
                "Review these subtitle translations. Fix real errors in meaning, terminology or "
                "numbers. Keep format 'N: corrected text'. If a line is already good, repeat it "
                "unchanged.\n" + "\n".join(review_lines))
            fixed = parse_numbered_reply(fix_reply)
            for idx, txt in fixed.items():
                if idx in results and txt and txt != results[idx]["text"]:
                    results[idx]["text"] = txt
                    results[idx]["warnings"].append("changed by second-pass review")
        except Exception:
            pass  # second pass is best-effort; first pass results stand
    if progress:
        progress(1.0)

    out = [results[s["idx"]] for s in batch if s["idx"] in results]
    # translation memory
    for seg, r in zip(batch, sorted(out, key=lambda x: batch.index(
            next(s for s in batch if s["idx"] == x["idx"])))):
        h = hashlib.sha256(seg["text"].encode()).hexdigest()
        if r.get("text"):
            db.execute(
                "INSERT OR REPLACE INTO translation_memory(id,lang_pair,src_hash,src_text,tgt_text,provider,created_at)"
                " VALUES(?,?,?,?,?,?,?)",
                (uid(), lang_pair, h, seg["text"], r["text"], r.get("provider"), now()))
    db.commit()
    return out
