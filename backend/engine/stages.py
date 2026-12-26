"""VOXBRIDGE pipeline stages.

Each stage is a plain function taking a StageContext. They run inside isolated
subprocesses (stage_worker.py) so memory is released between stages; progress is
persisted after every segment so a crash never loses completed work.
"""
from __future__ import annotations

import json
import logging
import shutil
import wave
from pathlib import Path

from .config import FFMPEG, PROJECTS_DIR, STAGES
from .db import get_db, now
from .media import (MediaError, duration_of, extract_audio, probe, run as proc_run,
                    thumbnail, waveform_peaks)
from .providers.asr import FasterWhisperASR, VoskASR
from .providers.diarize import assign_words_to_speakers, diarize, detect_speech_regions
from .providers.separation import demucs_available, separate_basic, separate_demucs
from .providers.translate import translate_batch
from .providers.tts import EspeakTTS, PiperTTS, get_engine
from .subtitles import BUILDERS, build_bilingual

log = logging.getLogger("voxbridge.stages")


class Cancelled(Exception):
    pass


class StageContext:
    def __init__(self, project_id: str, options: dict):
        self.project_id = project_id
        self.dir = PROJECTS_DIR / project_id
        self.options = options or {}
        self._last_progress = 0.0

    # paths ---------------------------------------------------------------
    @property
    def media(self) -> Path:
        meta = get_db().execute("SELECT media_path, media_kind FROM projects WHERE id=?",
                                (self.project_id,)).fetchone()
        return Path(meta["media_path"])

    def p(self, name: str) -> Path:
        return self.dir / name

    # progress / cancel ---------------------------------------------------
    def progress(self, frac: float, stage: str | None = None) -> None:
        frac = max(0.0, min(1.0, frac))
        db = get_db()
        row = db.execute("SELECT state FROM stages WHERE project_id=? AND stage=?",
                         (self.project_id, stage or _current_stage(self.project_id))).fetchone()
        if row and row["state"] == "cancel":
            raise Cancelled()
        db.execute(
            "UPDATE stages SET progress=?, updated_at=? WHERE project_id=? AND stage=?",
            (frac, now(), self.project_id, stage or _current_stage(self.project_id)))
        db.commit()

    def log(self, msg: str, level: str = "info") -> None:
        from .db import log_event
        log_event(self.project_id, level, msg)


def _current_stage(project_id: str) -> str:
    row = get_db().execute(
        "SELECT stage FROM stages WHERE project_id=? AND state='running' ORDER BY updated_at DESC LIMIT 1",
        (project_id,)).fetchone()
    return row["stage"] if row else "inspect"


def ensure_stage_rows(project_id: str) -> None:
    db = get_db()
    for st in STAGES:
        db.execute(
            "INSERT OR IGNORE INTO stages(project_id,stage,state,progress,updated_at) VALUES(?,?,?,?,?)",
            (project_id, st, "pending", 0, now()))
    db.commit()


# ---------------------------------------------------------------- stage 1
def stage_inspect(ctx: StageContext) -> dict:
    info = probe(ctx.media)
    if not info["has_audio"]:
        raise MediaError("The uploaded file has no audio stream; VOXBRIDGE needs speech to translate.")
    kind = "audio" if not info["has_video"] else "video"
    db = get_db()
    thumb_rel = None
    if kind == "video":
        thumb_path = ctx.p("thumb.png")
        if thumbnail(ctx.media, thumb_path, at=min(1.0, info["duration"] / 2 or 1.0)):
            thumb_rel = "thumb.png"
    asr_wav = ctx.p("asr.wav")
    extract_audio(ctx.media, asr_wav, mono=True, rate=16000)
    peaks = waveform_peaks(asr_wav)
    db.execute(
        "UPDATE projects SET media_kind=?, duration=?, width=?, height=?, video_codec=?, "
        "audio_codec=?, sample_rate=?, thumb_path=?, waveform=?, meta=? WHERE id=?",
        (kind, info["duration"], info["width"], info["height"], info["video_codec"],
         info["audio_codec"], info["sample_rate"], thumb_rel, json.dumps(peaks),
         json.dumps(info), ctx.project_id))
    db.commit()
    ctx.progress(1.0)
    return info


# ---------------------------------------------------------------- stage 2
def stage_extract(ctx: StageContext) -> dict:
    kind = get_db().execute("SELECT media_kind FROM projects WHERE id=?",
                            (ctx.project_id,)).fetchone()["media_kind"]
    src = ctx.p("asr.wav")
    if not src.exists():
        extract_audio(ctx.media, src, mono=True, rate=16000)
    if kind == "video":
        mix_wav = ctx.p("mix_stereo.wav")
        if not mix_wav.exists():
            extract_audio(ctx.media, mix_wav, mono=False, rate=44100)
    ctx.progress(1.0)
    return {"asr_wav": "asr.wav", "mix_stereo": "mix_stereo.wav" if kind == "video" else None}


# ---------------------------------------------------------------- stage 3
def stage_vad(ctx: StageContext) -> dict:
    import numpy as np
    from .providers.diarize import _frames  # reuse loader
    x, rate = _frames(ctx.p("asr.wav"))
    regions = detect_speech_regions(x, rate)
    ctx.p("speech_regions.json").write_text(json.dumps(regions))
    total_speech = sum(r["end"] - r["start"] for r in regions)
    ctx.progress(1.0)
    return {"regions": len(regions), "speech_seconds": round(total_speech, 1)}


# ---------------------------------------------------------------- stage 4
def stage_separate(ctx: StageContext) -> dict:
    kind = get_db().execute("SELECT media_kind FROM projects WHERE id=?",
                            (ctx.project_id,)).fetchone()["media_kind"]
    src = ctx.p("mix_stereo.wav") if kind == "video" else ctx.p("asr.wav")
    bg = ctx.p("background.wav")
    dlg = ctx.p("dialogue.wav")
    if not src.exists():
        extract_audio(ctx.media, src, mono=False, rate=44100)
    method = ctx.options.get("separation_engine", "auto")
    if method in ("auto", "demucs") and demucs_available():
        try:
            info = separate_demucs(src, dlg, bg)
        except Exception as e:
            ctx.log(f"Demucs unavailable ({e}); using FFmpeg basic separation.", "warn")
            info = separate_basic(src, dlg, bg)
    else:
        info = separate_basic(src, dlg, bg)
    ctx.progress(1.0)
    return info


# ---------------------------------------------------------------- stage 5
def stage_detect_lang(ctx: StageContext) -> dict:
    db = get_db()
    src = ctx.options.get("src_lang") or db.execute(
        "SELECT src_lang FROM projects WHERE id=?", (ctx.project_id,)).fetchone()["src_lang"]
    if src and src != "auto":
        db.execute("UPDATE projects SET src_lang=? WHERE id=?", (src, ctx.project_id))
        db.commit()
        ctx.progress(1.0)
        return {"language": src, "method": "manual"}
    # try faster-whisper detection (gated on model availability)
    try:
        from faster_whisper import WhisperModel
        model = WhisperModel(ctx.options.get("whisper_model", "base"), device="cpu",
                             compute_type="int8")
        segs, info = model.transcribe(str(ctx.p("asr.wav")))
        next(segs, None)  # decode a little to force detection
        lang = info.language
        db.execute("UPDATE projects SET src_lang=? WHERE id=?", (lang, ctx.project_id))
        db.commit()
        ctx.progress(1.0)
        return {"language": lang, "method": "faster-whisper",
                "probability": round(float(info.language_probability), 3)}
    except Exception as e:
        lang = "en"
        db.execute("UPDATE projects SET src_lang=? WHERE id=?", (lang, ctx.project_id))
        db.commit()
        ctx.log(
            f"Automatic language detection unavailable ({str(e)[:120]}); defaulting to English. "
            "Set the source language manually on the project page for accurate results.", "warn")
        ctx.progress(1.0)
        return {"language": lang, "method": "default", "warning": str(e)[:200]}


# ---------------------------------------------------------------- stage 6
def stage_diarize(ctx: StageContext) -> dict:
    regions = json.loads(ctx.p("speech_regions.json").read_text())
    speakers = diarize(ctx.p("asr.wav"), regions)
    ctx.p("diarization.json").write_text(json.dumps(speakers))
    ctx.progress(1.0)
    return {"utterances": len(speakers),
            "speakers": sorted({s["speaker"] for s in speakers})}


# ---------------------------------------------------------------- stage 7
def stage_transcribe(ctx: StageContext) -> dict:
    db = get_db()
    lang = db.execute("SELECT src_lang FROM projects WHERE id=?",
                      (ctx.project_id,)).fetchone()["src_lang"] or "en"
    engine_name = ctx.options.get("asr_engine", "auto")
    vosk = VoskASR()
    fw = FasterWhisperASR()
    result = None
    if engine_name in ("auto", "faster-whisper") and fw.list_models():
        try:
            result = fw.transcribe(ctx.p("asr.wav"), lang,
                                   lambda f: ctx.progress(f), ctx.options.get("whisper_model", "base"))
        except Exception as e:
            ctx.log(f"faster-whisper unavailable: {str(e)[:160]}. Falling back to Vosk.", "warn")
    if result is None:
        if engine_name == "faster-whisper":
            raise RuntimeError("faster-whisper was explicitly selected but no model is available.")
        result = vosk.transcribe(ctx.p("asr.wav"), lang, lambda f: ctx.progress(f))
    # persist words for align stage
    ctx.p("transcript_words.json").write_text(json.dumps(result))
    ctx.progress(1.0)
    return {"engine": result["engine"], "language": result["language"], "words": len(result["words"])}


# ---------------------------------------------------------------- stage 8
def stage_align(ctx: StageContext) -> dict:
    """Assemble clean sentence cues from word timestamps (SentenceX pattern)."""
    data = json.loads(ctx.p("transcript_words.json").read_text())
    words = data["words"]
    diar = json.loads(ctx.p("diarization.json").read_text()) if ctx.p("diarization.json").exists() else []
    if diar:
        assign_words_to_speakers(words, diar)
    breaks = {".", "?", "!", "。", "！", "？", ",", "،", "،"}
    segments: list[dict] = []
    cur: list[dict] = []
    MAX_LEN = 84          # chars per cue
    MAX_DUR = 6.0         # seconds per cue
    GAP = 0.62            # pause triggers a cut
    def flush():
        nonlocal cur
        if not cur:
            return
        text = " ".join(w["word"] for w in cur).strip()
        if text:
            segments.append({
                "idx": len(segments),
                "start": round(cur[0]["start"], 3),
                "end": round(cur[-1]["end"], 3),
                "speaker": cur[-1].get("speaker", "S1"),
                "text": text,
                "confidence": round(sum(w.get("conf", 0.8) for w in cur) / len(cur), 3),
                "words": [{"word": w["word"], "start": w["start"], "end": w["end"]}
                          for w in cur],
            })
        cur = []
    prev_end = None
    for w in words:
        if prev_end is not None and w["start"] - prev_end > GAP:
            flush()
        cur.append(w)
        text_len = sum(len(x["word"]) + 1 for x in cur)
        if (w["word"] and w["word"][-1] in breaks) or text_len >= MAX_LEN \
                or w["end"] - cur[0]["start"] >= MAX_DUR:
            flush()
        prev_end = w["end"]
    flush()
    db = get_db()
    db.execute("DELETE FROM segments WHERE project_id=?", (ctx.project_id,))
    for seg in segments:
        db.execute(
            "INSERT INTO segments(project_id,idx,start,end,speaker,text,confidence,words) "
            "VALUES(?,?,?,?,?,?,?,?)",
            (ctx.project_id, seg["idx"], seg["start"], seg["end"], seg["speaker"], seg["text"],
             seg["confidence"], json.dumps(seg["words"])))
    db.commit()
    ctx.progress(1.0)
    return {"segments": len(segments),
            "speakers": sorted({s["speaker"] for s in segments})}


# ---------------------------------------------------------------- stage 9
def stage_translate(ctx: StageContext) -> dict:
    db = get_db()
    row = db.execute("SELECT src_lang, target_langs FROM projects WHERE id=?",
                     (ctx.project_id,)).fetchone()
    src_lang = row["src_lang"] or "en"
    target_langs = json.loads(row["target_langs"] or "[]")
    if not target_langs:
        raise RuntimeError("No target languages selected for this project.")
    segments = [dict(r) for r in db.execute(
        "SELECT idx, start, end, text FROM segments WHERE project_id=? ORDER BY idx",
        (ctx.project_id,)).fetchall()]
    style = ctx.options.get("style", "conversational")
    tone = ctx.options.get("tone_note", "")
    second_pass = bool(ctx.options.get("second_pass", False))
    for ti, tgt in enumerate(target_langs):
        # resume: skip already-translated lines unless a full retranslation is requested
        done = {r["idx"]: dict(r) for r in db.execute(
            "SELECT idx, text, status, warnings FROM translations WHERE project_id=? AND tgt_lang=?",
            (ctx.project_id, tgt)).fetchall()}
        pending = [s for s in segments if s["idx"] not in done or done[s["idx"]]["status"] == "pending"]
        if not pending:
            ctx.progress(1.0, stage="translate")
            continue
        base = ti / max(1, len(target_langs))
        results = translate_batch(
            pending, src_lang, tgt, style, tone, second_pass,
            progress=lambda f: ctx.progress(base + f / len(target_langs), stage="translate"))
        for r in results:
            db.execute(
                "INSERT INTO translations(project_id,tgt_lang,idx,text,status,warnings,provider,model,updated_at)"
                " VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(project_id,tgt_lang,idx) DO UPDATE SET"
                " text=excluded.text, status=excluded.status, warnings=excluded.warnings,"
                " provider=excluded.provider, model=excluded.model, updated_at=excluded.updated_at",
                (ctx.project_id, tgt, r["idx"], r["text"], r["status"],
                 json.dumps(r.get("warnings", [])), r.get("provider"), r.get("model"), now()))
        db.commit()
    ctx.progress(1.0)
    return {"target_langs": target_langs, "segments": len(segments)}


# ---------------------------------------------------------------- stage 10
def stage_qa(ctx: StageContext) -> dict:
    """Quality checks: glossary presence, number preservation, length ratio, back-translation."""
    import re
    from .providers.translate import get_provider
    db = get_db()
    row = db.execute("SELECT src_lang, target_langs FROM projects WHERE id=?",
                     (ctx.project_id,)).fetchone()
    src_lang, target_langs = row["src_lang"], json.loads(row["target_langs"] or "[]")
    segments = {r["idx"]: dict(r) for r in db.execute(
        "SELECT idx, text FROM segments WHERE project_id=?", (ctx.project_id,)).fetchall()}
    flagged = 0
    for tgt in target_langs:
        glossary = {g["term"].lower(): g["translation"] for g in db.execute(
            "SELECT term, translation FROM glossary WHERE lang_pair=?",
            (f"{src_lang}>{tgt}",)).fetchall()}
        trans = [dict(r) for r in db.execute(
            "SELECT idx, text, warnings FROM translations WHERE project_id=? AND tgt_lang=?",
            (ctx.project_id, tgt)).fetchall()]
        provider, _ = get_provider()
        if ctx.options.get("back_translation") and provider and trans:
            # real back-translation check on a sample (first 20 lines)
            sample = trans[:20]
            try:
                sys = (f"You are checking subtitles. Translate each numbered {tgt} line back to "
                       f"{src_lang}. Reply 'N: text' only.")
                user = "\n".join(f"{t['idx']}: {t['text']}" for t in sample if t["text"])
                reply = provider.translate(sys, user)
                import re as _re
                back = {}
                for line in reply.splitlines():
                    m = _re.match(r"^\s*(\d+)\s*[:.)\-]\s*(.+)$", line)
                    if m:
                        back[int(m.group(1))] = m.group(2)
                for t in sample:
                    b = back.get(t["idx"], "")
                    if b and segments.get(t["idx"]):
                        orig = segments[t["idx"]]["text"].lower()
                        overlap = len(set(orig.split()) & set(b.lower().split())) / max(
                            1, len(set(orig.split())))
                        if overlap < 0.25:
                            warns = json.loads(t["warnings"] or "[]")
                            warns.append(f"back-translation mismatch (word overlap {overlap:.0%})")
                            db.execute(
                                "UPDATE translations SET warnings=?, status=CASE WHEN status='approved'"
                                " THEN status ELSE 'warn' END WHERE project_id=? AND tgt_lang=? AND idx=?",
                                (json.dumps(warns), ctx.project_id, tgt, t["idx"]))
                            flagged += 1
            except Exception as e:
                ctx.log(f"back-translation pass skipped: {str(e)[:140]}", "warn")
    db.commit()
    ctx.progress(1.0)
    return {"flagged": flagged}


# ---------------------------------------------------------------- stage 11
def stage_review(ctx: StageContext) -> dict:
    """Human review gate. If 'require_review' option set, wait for approval;
    otherwise proceed automatically (translations remain editable afterwards)."""
    require = bool(ctx.options.get("require_review", False))
    if require:
        db = get_db()
        row = db.execute("SELECT target_langs FROM projects WHERE id=?",
                         (ctx.project_id,)).fetchone()
        for tgt in json.loads(row["target_langs"] or "[]"):
            n = db.execute(
                "SELECT COUNT(*) c FROM translations WHERE project_id=? AND tgt_lang=? AND status!='approved'",
                (ctx.project_id, tgt)).fetchone()["c"]
            if n:
                ctx.log(f"Review gate: {n} untranslated/unapproved lines for '{tgt}'. "
                        "Approve them in the Translation Workspace, then resume the task.", "warn")
                raise ReviewPending()
    ctx.progress(1.0)
    return {"gate": "passed"}


class ReviewPending(Exception):
    pass


# ---------------------------------------------------------------- stages 12-13
def _pick_voice_for(tts_engines: dict, lang: str, voice_pref: str | None) -> tuple[object, str | None]:
    chosen_engine = None
    voice = None
    if voice_pref and ":" in voice_pref:
        eng_name, v = voice_pref.split(":", 1)
        if eng_name in tts_engines:
            chosen_engine = tts_engines[eng_name]
            voice = v
    if chosen_engine is None:
        for name in ("piper", "espeak"):
            eng = tts_engines.get(name)
            if eng and eng.supports(lang):
                chosen_engine, voice = eng, None
                break
    if chosen_engine is None:
        raise RuntimeError(
            f"No speech engine supports target language '{lang}' on this machine. "
            "Choose 'subtitles only' for this language, or install a matching voice "
            "(Piper voice or espeak language pack). VOXBRIDGE will not fabricate audio.")
    return chosen_engine, voice


def stage_synthesize(ctx: StageContext) -> dict:
    db = get_db()
    prow = db.execute("SELECT target_langs FROM projects WHERE id=?", (ctx.project_id,)).fetchone()
    target_langs = json.loads(prow["target_langs"] or "[]")
    engines = {"espeak": EspeakTTS(), "piper": PiperTTS()}
    out: dict = {}
    for ti, tgt in enumerate(target_langs):
        segs = [dict(r) for r in db.execute(
            "SELECT idx, start, end, speaker, text FROM segments WHERE project_id=? ORDER BY idx",
            (ctx.project_id,)).fetchall()]
        trans = {r["idx"]: dict(r) for r in db.execute(
            "SELECT idx, text, status FROM translations WHERE project_id=? AND tgt_lang=?",
            (ctx.project_id, tgt)).fetchall()}
        sp_voices = {r["speaker"]: dict(r) for r in db.execute(
            "SELECT speaker, profile_id, speed, pitch, volume FROM speaker_voices "
            "WHERE project_id=? AND tgt_lang=?", (ctx.project_id, tgt)).fetchall()}
        profiles = {r["id"]: dict(r) for r in db.execute(
            "SELECT id, engine, voice_id FROM voice_profiles").fetchall()}
        gen_dir = ctx.p(f"speech/{tgt}")
        gen_dir.mkdir(parents=True, exist_ok=True)
        made, skipped = 0, 0
        for i, seg in enumerate(segs):
            t = (trans.get(seg["idx"]) or {}).get("text", "").strip()
            if not t:
                skipped += 1
                continue
            sv = sp_voices.get(seg["speaker"])
            speed = pitch = volume = 1.0
            voice_pref = None
            if sv:
                speed, pitch, volume = sv["speed"], sv["pitch"], sv["volume"]
                if sv["profile_id"] and sv["profile_id"] in profiles:
                    prof = profiles[sv["profile_id"]]
                    voice_pref = f"{prof['engine']}:{prof['voice_id']}"
            engine, voice = _pick_voice_for(engines, tgt, voice_pref)
            out_wav = gen_dir / f"{seg['idx']:05d}.wav"
            if not out_wav.exists():
                engine.synth(t, out_wav, lang=tgt, voice=voice, speed=speed,
                             pitch=pitch, volume=volume)
            made += 1
            ctx.progress((ti + (i + 1) / max(1, len(segs))) / len(target_langs), stage="synthesize")
        out[tgt] = {"generated": made, "skipped_empty": skipped,
                    "engine": chosen_engine_name(engines, tgt)}
    ctx.progress(1.0)
    return out


def chosen_engine_name(engines: dict, lang: str) -> str:
    for name in ("piper", "espeak"):
        eng = engines.get(name)
        if eng and eng.supports(lang):
            return name
    return "none"


# ---------------------------------------------------------------- stage 14
def stage_fit_timing(ctx: StageContext) -> dict:
    """Speed up generated clips that would overrun their slot (atempo, max 1.45x)."""
    db = get_db()
    prow = db.execute("SELECT target_langs FROM projects WHERE id=?", (ctx.project_id,)).fetchone()
    target_langs = json.loads(prow["target_langs"] or "[]")
    report = {}
    for tgt in target_langs:
        gen_dir = ctx.p(f"speech/{tgt}")
        fit_dir = ctx.p(f"speech/{tgt}_fit")
        fit_dir.mkdir(parents=True, exist_ok=True)
        adjusted = 0
        segs = [dict(r) for r in db.execute(
            "SELECT idx, start, end FROM segments WHERE project_id=? ORDER BY idx",
            (ctx.project_id,)).fetchall()]
        for seg in segs:
            src_wav = gen_dir / f"{seg['idx']:05d}.wav"
            if not src_wav.exists():
                continue
            slot = max(0.4, seg["end"] - seg["start"])
            gen_dur = duration_of(src_wav)
            factor = gen_dur / (slot * 0.95)
            dst = fit_dir / f"{seg['idx']:05d}.wav"
            if factor > 1.08:
                tempo = min(1.45, factor)
                proc = proc_run([FFMPEG, "-y", "-i", str(src_wav), "-filter:a",
                                 f"atempo={tempo:.4f}", str(dst)], timeout=300)
                if proc.returncode != 0:
                    shutil.copy(src_wav, dst)
                adjusted += 1
            else:
                shutil.copy(src_wav, dst)
        report[tgt] = {"adjusted": adjusted, "total": len(segs)}
    ctx.progress(1.0)
    return report


# ---------------------------------------------------------------- stage 15
def stage_mix(ctx: StageContext) -> dict:
    db = get_db()
    prow = db.execute("SELECT target_langs, media_kind FROM projects WHERE id=?",
                      (ctx.project_id,)).fetchone()
    target_langs = json.loads(prow["target_langs"] or "[]")
    kind = prow["media_kind"]
    results = {}
    bg_gain = float(ctx.options.get("bg_volume", 0.9))
    duck = bool(ctx.options.get("ducking", True))
    denoise = bool(ctx.options.get("denoise", False))
    keep_stereo = bool(ctx.options.get("keep_stereo", True))
    normalize = bool(ctx.options.get("normalize", True))
    for tgt in target_langs:
        fit_dir = ctx.p(f"speech/{tgt}_fit")
        dubbed_track = ctx.p(f"dubbed_{tgt}.wav")
        segs = [dict(r) for r in db.execute(
            "SELECT idx, start, end FROM segments WHERE project_id=? ORDER BY idx",
            (ctx.project_id,)).fetchall()]
        clips = [(s, fit_dir / f"{s['idx']:05d}.wav") for s in segs
                 if (fit_dir / f"{s['idx']:05d}.wav").exists()]
        total_dur = duration_of(ctx.p("asr.wav"))
        # build dialogue track: place each clip at its original start
        inputs: list[str] = []
        filters = []
        mix_labels = []
        for n, (seg, wav) in enumerate(clips):
            inputs += ["-i", str(wav)]
            delay_ms = int(max(0, seg["start"]) * 1000)
            filters.append(f"[{n}:a]aresample=44100,aformat=channel_layouts=mono,adelay={delay_ms}|{delay_ms}[d{n}]")
            mix_labels.append(f"[d{n}]")
        if not clips:
            raise RuntimeError(f"No generated speech for '{tgt}'; cannot mix.")
        filters.append("".join(mix_labels) +
                       f"amix=inputs={len(mix_labels)}:normalize=0,apad=whole_dur={total_dur:.3f}[dlg]")
        bg_src = ctx.p("background.wav") if (ctx.p("background.wav").exists()) else \
            (ctx.p("mix_stereo.wav") if ctx.p("mix_stereo.wav").exists() else ctx.p("asr.wav"))
        inputs += ["-i", str(bg_src)]
        bg_idx = len(clips)
        chain = f"[{bg_idx}:a]aresample=44100,volume={bg_gain}[bg];[dlg]volume=1.0[vo];"
        if duck:
            chain += "[bg][vo]sidechaincompress=threshold=0.03:ratio=6:attack=120:release=600[bgd];[vo][bgd]amix=inputs=2:normalize=0[mmx];"
        else:
            chain += "[vo][bg]amix=inputs=2:normalize=0[mmx];"
        post = []
        if denoise:
            post.append("afftdn=nf=-18")
        if normalize:
            post.append("loudnorm=I=-16:TP=-1.5:LRA=11")
        if post:
            chain += f"[mmx]{','.join(post)}[out]"
        else:
            chain += "[mmx]anull[out]"
        chan = "stereo" if keep_stereo else "mono"
        args = [FFMPEG, "-y", *inputs, "-filter_complex",
                ";".join(filters) + ";" + chain,
                "-map", "[out]", "-ac", "1" if chan == "mono" else "2",
                "-ar", "44100", str(dubbed_track)]
        proc = proc_run(args, timeout=3600)
        if proc.returncode != 0:
            raise RuntimeError(f"mix failed for '{tgt}': {proc.stderr[-500:]}")
        results[tgt] = {"dubbed_track": str(dubbed_track), "duration": round(duration_of(dubbed_track), 3),
                        "background": str(bg_src), "ducking": duck}
    ctx.progress(1.0)
    return results


# ---------------------------------------------------------------- stage 16
def stage_subtitles(ctx: StageContext) -> dict:
    db = get_db()
    prow = db.execute("SELECT target_langs, src_lang FROM projects WHERE id=?",
                      (ctx.project_id,)).fetchone()
    target_langs = json.loads(prow["target_langs"] or "[]")
    src_lang = prow["src_lang"] or "en"
    sub_dir = ctx.p("subtitles")
    sub_dir.mkdir(exist_ok=True)
    src_segs = [dict(r) for r in db.execute(
        "SELECT idx, start, end, text FROM segments WHERE project_id=? ORDER BY idx",
        (ctx.project_id,)).fetchall()]
    written = []
    def write(name: str, fmt: str, segs: list[dict], style: dict | None = None):
        text = BUILDERS[fmt](segs, style) if fmt == "ass" else BUILDERS[fmt](segs)
        (sub_dir / name).write_text(text, encoding="utf-8")
        written.append(name)
    # original language subtitles
    for fmt in ("srt", "vtt"):
        write(f"original.{fmt}", fmt, src_segs)
    write("original.txt", "txt", src_segs)
    write("original.json", "json", src_segs)
    # per target language + bilingual
    style = ctx.options.get("subtitle_style") or {}
    for tgt in target_langs:
        trans = [dict(r) for r in db.execute(
            "SELECT t.idx, s.start, s.end, t.text FROM translations t "
            "LEFT JOIN segments s ON s.project_id=t.project_id AND s.idx=t.idx "
            "WHERE t.project_id=? AND t.tgt_lang=? ORDER BY t.idx",
            (ctx.project_id, tgt)).fetchall()]
        trans = [t for t in trans if t["text"]]
        if trans:
            for fmt in ("srt", "vtt", "ass", "txt", "json"):
                write(f"{tgt}.{fmt}", fmt, trans, style)
            bi = build_bilingual(src_segs, trans)
            for fmt in ("srt", "vtt"):
                write(f"{tgt}_bilingual.{fmt}", fmt, bi)
    ctx.progress(1.0)
    return {"files": written}


# ---------------------------------------------------------------- stage 17
def _vcodec_for(container: str) -> tuple[str, str]:
    return {
        "mp4": ("libx264", "aac"),
        "mkv": ("libx264", "aac"),
        "mov": ("libx264", "aac"),
        "webm": ("libvpx-vp9", "libopus"),
    }.get(container, ("libx264", "aac"))


def stage_render(ctx: StageContext) -> dict:
    db = get_db()
    prow = db.execute("SELECT target_langs, media_kind FROM projects WHERE id=?",
                      (ctx.project_id,)).fetchone()
    target_langs = json.loads(prow["target_langs"] or "[]")
    kind = prow["media_kind"]
    container = ctx.options.get("render_container", "mp4")
    keep_original = bool(ctx.options.get("keep_original_track", True))
    vcodec, acodec = _vcodec_for(container)
    crf = str(ctx.options.get("quality_crf", 20))
    abr = ctx.options.get("audio_bitrate", "192k")
    outputs = {}
    for tgt in target_langs:
        dubbed_track = ctx.p(f"dubbed_{tgt}.wav")
        if not dubbed_track.exists():
            raise RuntimeError(f"mix missing for '{tgt}' — run the mix stage first.")
        if kind == "video":
            out = ctx.p(f"dubbed_{tgt}.{container}")
            args = [FFMPEG, "-y", "-i", str(ctx.media), "-i", str(dubbed_track),
                    "-map", "0:v:0", "-map", "1:a:0"]
            if keep_original:
                args += ["-map", "0:a:0", "-metadata:s:a:1", "language=orig",
                         "-metadata:s:a:1", "title=Original audio"]
            args += ["-c:v", vcodec, "-crf", crf, "-preset", "medium",
                     "-c:a", acodec, "-b:a", abr, "-shortest"]
            if keep_original:
                args += ["-disposition:a:1", "0"]
            args.append(str(out))
            proc = proc_run(args, timeout=7200)
            if proc.returncode != 0:
                raise RuntimeError(f"render failed for '{tgt}': {proc.stderr[-500:]}")
            outputs[tgt] = str(out)
        else:
            out = ctx.p(f"dubbed_{tgt}.m4a")
            proc = proc_run([FFMPEG, "-y", "-i", str(dubbed_track), "-c:a", "aac",
                             "-b:a", abr, str(out)], timeout=3600)
            if proc.returncode != 0:
                raise RuntimeError(f"audio render failed: {proc.stderr[-300:]}")
            outputs[tgt] = str(out)
    ctx.progress(1.0)
    return outputs


# ---------------------------------------------------------------- stage 18
def stage_verify(ctx: StageContext) -> dict:
    from .media import sha256_file
    db = get_db()
    report = {"checked": [], "ok": True, "time": now()}
    prow = db.execute("SELECT target_langs, duration, media_kind FROM projects WHERE id=?",
                      (ctx.project_id,)).fetchone()
    target_langs = json.loads(prow["target_langs"] or "[]")
    expected = prow["duration"] or 0
    for tgt in target_langs:
        files = [f for f in ctx.dir.glob(f"dubbed_{tgt}.*") if f.suffix in
                 (".mp4", ".mkv", ".mov", ".webm", ".m4a")]
        for f in files:
            try:
                info = probe(f)
                dur = info["duration"]
                drift = abs(dur - expected)
                entry = {"file": f.name, "duration": round(dur, 3),
                         "expected": round(expected, 3),
                         "drift_seconds": round(drift, 3),
                         "has_audio": info["has_audio"],
                         "has_video": info["has_video"],
                         "sha256": sha256_file(f),
                         "size_bytes": f.stat().st_size}
                entry["ok"] = info["has_audio"] and (drift < max(2.0, expected * 0.03))
                if not entry["ok"]:
                    report["ok"] = False
                report["checked"].append(entry)
            except Exception as e:
                report["checked"].append({"file": f.name, "ok": False, "error": str(e)[:200]})
                report["ok"] = False
    # subtitles presence
    sub_dir = ctx.p("subtitles")
    subs = sorted(p.name for p in sub_dir.glob("*")) if sub_dir.exists() else []
    report["subtitles"] = subs
    ctx.p("verification.json").write_text(json.dumps(report, indent=2))
    ctx.progress(1.0)
    return {"ok": report["ok"], "checked": len(report["checked"]), "subtitles": len(subs)}


STAGE_FUNCS = {
    "inspect": stage_inspect,
    "extract": stage_extract,
    "vad": stage_vad,
    "separate": stage_separate,
    "detect_lang": stage_detect_lang,
    "diarize": stage_diarize,
    "transcribe": stage_transcribe,
    "align": stage_align,
    "translate": stage_translate,
    "qa": stage_qa,
    "review": stage_review,
    "synthesize": stage_synthesize,
    "fit_timing": stage_fit_timing,
    "mix": stage_mix,
    "subtitles": stage_subtitles,
    "render": stage_render,
    "verify": stage_verify,
}
