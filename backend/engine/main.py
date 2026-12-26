"""VOXBRIDGE engine — FastAPI control plane (loopback only).

Every request must carry the engine secret (injected by the Next.js proxy after
the owner session is validated). The engine itself is never exposed.
"""
from __future__ import annotations

import asyncio
import json
import shutil
import time
from pathlib import Path

from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse

from .config import (DEFAULT_MAX_UPLOAD_BYTES, FFPROBE, PROJECTS_DIR, STAGES, STORAGE)
from .db import get_db, init_db, jlog, log_event, now, uid
from .langcap import capabilities
from .runner import runner
from . import exporter

app = FastAPI(title="VOXBRIDGE engine", docs_url=None, redoc_url=None)


@app.on_event("startup")
def _startup() -> None:
    from .config import ENGINE_SECRET_FILE
    import secrets as _secrets
    if not ENGINE_SECRET_FILE.exists():
        ENGINE_SECRET_FILE.write_text(_secrets.token_urlsafe(32))
    init_db()
    runner.recover_interrupted()
    runner.ensure_loop()


# ---------------------------------------------------------------- security
def check_secret(x_engine_secret: str | None = Header(default=None)) -> None:
    from .config import ENGINE_SECRET_FILE
    expected = ""
    if ENGINE_SECRET_FILE.exists():
        expected = ENGINE_SECRET_FILE.read_text().strip()
    if not expected:
        import secrets
        expected = secrets.token_urlsafe(32)
        ENGINE_SECRET_FILE.write_text(expected)
    if x_engine_secret != expected:
        raise HTTPException(403, "engine secret mismatch")


@app.middleware("http")
async def _guard(request: Request, call_next):
    from .config import ENGINE_SECRET_FILE
    expected = ENGINE_SECRET_FILE.read_text().strip() if ENGINE_SECRET_FILE.exists() else ""
    if expected and request.headers.get("x-engine-secret") != expected:
        return JSONResponse({"error": "forbidden"}, status_code=403)
    return await call_next(request)


@app.get("/engine/health")
async def health():
    return {"ok": True, "time": now()}


@app.post("/engine/media/inspect")
async def media_inspect(req: Request):
    """FFprobe validation for staged uploads (path must be inside storage)."""
    from .media import probe, MediaError
    body = await req.json()
    path = Path(str(body.get("path", ""))).resolve()
    allowed_roots = [STORAGE.resolve()]
    if not any(root in path.parents or root == path for root in allowed_roots):
        return JSONResponse({"error": "path outside private storage"}, status_code=400)
    if not path.exists():
        return JSONResponse({"error": "file not found"}, status_code=404)
    try:
        info = probe(path)
    except MediaError as e:
        return JSONResponse({"error": str(e)[:300]}, status_code=415)
    return JSONResponse(info)


@app.post("/engine/test-provider")
async def test_provider(req: Request):
    """Real connectivity test for a translation provider."""
    from .providers.translate import OpenAICompatProvider, GeminiProvider, OllamaProvider
    body = await req.json()
    key = body.get("provider", "")
    cfgs = get_setting("translation_providers", {}) or {}
    cfg = cfgs.get(key) or {}
    try:
        if key == "openai":
            p = OpenAICompatProvider(cfg)
        elif key == "gemini":
            p = GeminiProvider(cfg)
        elif key == "ollama":
            p = OllamaProvider(cfg)
        else:
            return JSONResponse({"ok": False, "detail": "unknown provider"}, status_code=400)
        reply = p.translate(
            "You are a connection test. Reply with the single word: BRIDGE",
            "Reply with the single word: BRIDGE")
        ok = "BRIDGE" in reply.upper()
        return {"ok": ok, "detail": reply.strip()[:120] or "empty reply"}
    except Exception as e:
        return JSONResponse({"ok": False, "detail": str(e)[:280]}, status_code=200)


# ---------------------------------------------------------------- capabilities
@app.get("/engine/capabilities")
async def get_capabilities():
    return capabilities()


# ---------------------------------------------------------------- projects
def _project_dict(row) -> dict:
    d = dict(row)
    d["target_langs"] = json.loads(d.get("target_langs") or "[]")
    try:
        d["waveform"] = json.loads(d.get("waveform") or "null")
    except Exception:
        d["waveform"] = None
    if d.get("waveform"):
        d["waveform_preview"] = d["waveform"][::4]
    return d


@app.get("/engine/projects")
async def list_projects():
    rows = get_db().execute(
        "SELECT id,title,filename,media_kind,size_bytes,duration,src_lang,target_langs,thumb_path,"
        "sha256,status,favorite,created_at,updated_at FROM projects ORDER BY created_at DESC").fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["target_langs"] = json.loads(d["target_langs"] or "[]")
        out.append(d)
    return {"projects": out}


@app.post("/engine/projects")
async def create_project(req: Request):
    body = await req.json()
    path = Path(body["path"]).resolve()
    if not path.exists() or PROJECTS_DIR.resolve() not in path.parents and \
            STORAGE.resolve() not in path.parents:
        raise HTTPException(400, "media file must live inside the private storage area")
    title = body.get("title") or path.stem
    pid = uid()
    pdir = PROJECTS_DIR / pid
    pdir.mkdir(parents=True, exist_ok=True)
    dest = pdir / ("original" + path.suffix.lower())
    shutil.move(str(path), str(dest))
    db = get_db()
    db.execute(
        "INSERT INTO projects(id,title,filename,media_path,media_kind,size_bytes,sha256,src_lang,"
        "target_langs,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        (pid, title, body.get("filename") or path.name, str(dest),
         "video" if body.get("kind") == "video" else "audio",
         body.get("size_bytes", dest.stat().st_size), body.get("sha256"),
         body.get("src_lang") or "auto", json.dumps(body.get("target_langs") or []),
         "created", now(), now()))
    db.commit()
    log_event(pid, "info", f"Project created: {title}")
    row = db.execute("SELECT * FROM projects WHERE id=?", (pid,)).fetchone()
    return {"project": _project_dict(row)}


@app.get("/engine/projects/{pid}")
async def get_project(pid: str):
    db = get_db()
    row = db.execute("SELECT * FROM projects WHERE id=?", (pid,)).fetchone()
    if not row:
        raise HTTPException(404, "project not found")
    stages = [dict(r) for r in db.execute(
        "SELECT stage,state,progress,error,attempts,artifact,updated_at FROM stages "
        "WHERE project_id=? ORDER BY _rowid_", (pid,))]
    for s in stages:
        if s["artifact"]:
            try:
                s["artifact"] = json.loads(s["artifact"])
            except Exception:
                pass
    tasks = [dict(r) for r in db.execute(
        "SELECT id,state,stage,progress,error,created_at,updated_at,finished_at FROM tasks "
        "WHERE project_id=? ORDER BY created_at DESC LIMIT 3", (pid,))]
    exports = [dict(r) for r in db.execute(
        "SELECT id,tgt_lang,kind,format,path,size_bytes,verified,state,created_at FROM exports "
        "WHERE project_id=? ORDER BY created_at DESC", (pid,))]
    for e in exports:
        e["verified"] = json.loads(e["verified"] or "null")
    return {"project": _project_dict(row), "stages": stages, "tasks": tasks, "exports": exports}


@app.delete("/engine/projects/{pid}")
async def delete_project(pid: str):
    db = get_db()
    row = db.execute("SELECT id FROM projects WHERE id=?", (pid,)).fetchone()
    if not row:
        raise HTTPException(404, "not found")
    db.execute("DELETE FROM segments WHERE project_id=?", (pid,))
    db.execute("DELETE FROM translations WHERE project_id=?", (pid,))
    db.execute("DELETE FROM stages WHERE project_id=?", (pid,))
    db.execute("DELETE FROM tasks WHERE project_id=?", (pid,))
    db.execute("DELETE FROM exports WHERE project_id=?", (pid,))
    db.execute("DELETE FROM speaker_voices WHERE project_id=?", (pid,))
    db.execute("DELETE FROM events WHERE project_id=?", (pid,))
    db.execute("DELETE FROM projects WHERE id=?", (pid,))
    db.commit()
    shutil.rmtree(PROJECTS_DIR / pid, ignore_errors=True)
    return {"ok": True}


@app.post("/engine/projects/{pid}/favorite")
async def toggle_favorite(pid: str):
    db = get_db()
    db.execute("UPDATE projects SET favorite = 1 - favorite, updated_at=? WHERE id=?",
               (now(), pid))
    db.commit()
    return {"ok": True}


@app.post("/engine/projects/{pid}/meta")
async def update_project_meta(pid: str, req: Request):
    body = await req.json()
    db = get_db()
    if "title" in body:
        db.execute("UPDATE projects SET title=?, updated_at=? WHERE id=?",
                   (str(body["title"])[:200], now(), pid))
    if "src_lang" in body:
        db.execute("UPDATE projects SET src_lang=?, updated_at=? WHERE id=?",
                   (body["src_lang"], now(), pid))
    if "target_langs" in body:
        db.execute("UPDATE projects SET target_langs=?, updated_at=? WHERE id=?",
                   (json.dumps(body["target_langs"]), now(), pid))
    db.commit()
    return {"ok": True}


# ---------------------------------------------------------------- pipeline control
@app.post("/engine/projects/{pid}/start")
async def start_pipeline(pid: str, req: Request):
    body = await req.json()
    db = get_db()
    row = db.execute("SELECT status FROM projects WHERE id=?", (pid,)).fetchone()
    if not row:
        raise HTTPException(404, "project not found")
    if row["status"] in ("processing", "queued"):
        raise HTTPException(409, "a task is already running for this project")
    opts = {
        "src_lang": body.get("src_lang") or "auto",
        "target_langs": body.get("target_langs") or [],
        "asr_engine": body.get("asr_engine", "auto"),
        "whisper_model": body.get("whisper_model", "base"),
        "separation_engine": body.get("separation_engine", "auto"),
        "style": body.get("style", "conversational"),
        "tone_note": body.get("tone_note", ""),
        "second_pass": bool(body.get("second_pass", False)),
        "back_translation": bool(body.get("back_translation", False)),
        "require_review": bool(body.get("require_review", False)),
        "bg_volume": float(body.get("bg_volume", 0.9)),
        "ducking": bool(body.get("ducking", True)),
        "denoise": bool(body.get("denoise", False)),
        "normalize": bool(body.get("normalize", True)),
        "keep_stereo": bool(body.get("keep_stereo", True)),
        "keep_original_track": bool(body.get("keep_original_track", True)),
        "render_container": body.get("render_container", "mp4"),
        "subtitle_style": body.get("subtitle_style", {}),
    }
    if not opts["target_langs"]:
        raise HTTPException(400, "select at least one target language")
    db.execute("UPDATE projects SET src_lang=CASE WHEN ?!='auto' THEN ? ELSE src_lang END, "
               "target_langs=?, updated_at=? WHERE id=?",
               (opts["src_lang"], opts["src_lang"], json.dumps(opts["target_langs"]), now(), pid))
    db.commit()
    task_id = runner.create_task(pid, opts)
    runner.ensure_loop()
    return {"task_id": task_id}


@app.post("/engine/tasks/{task_id}/pause")
async def task_pause(task_id: str):
    runner.request_pause(task_id)
    return {"ok": True}


@app.post("/engine/tasks/{task_id}/resume")
async def task_resume(task_id: str):
    runner.resume(task_id)
    runner.ensure_loop()
    return {"ok": True}


@app.post("/engine/tasks/{task_id}/cancel")
async def task_cancel(task_id: str):
    runner.request_cancel(task_id)
    return {"ok": True}


@app.post("/engine/projects/{pid}/retry")
async def project_retry(pid: str, req: Request):
    body = await req.json()
    stage = body.get("stage")
    if not stage:
        raise HTTPException(400, "stage required")
    task_id = runner.retry_stage(pid, stage, body.get("options"))
    runner.ensure_loop()
    return {"task_id": task_id}


@app.post("/engine/projects/{pid}/reset")
async def project_reset(pid: str):
    """Full reprocess: clear stage states and create a fresh task with same options."""
    db = get_db()
    row = db.execute("SELECT * FROM tasks WHERE project_id=? ORDER BY created_at DESC LIMIT 1",
                     (pid,)).fetchone()
    for t in ("segments", "translations"):
        db.execute(f"DELETE FROM {t} WHERE project_id=?", (pid,))
    get_db().execute("DELETE FROM stages WHERE project_id=?", (pid,))
    get_db().commit()
    options = json.loads(row["options"]) if row else {}
    task_id = runner.create_task(pid, options)
    runner.ensure_loop()
    return {"task_id": task_id}


# ---------------------------------------------------------------- transcripts / translations
@app.get("/engine/projects/{pid}/segments")
async def get_segments(pid: str):
    rows = get_db().execute(
        "SELECT idx,start,end,speaker,text,confidence,words FROM segments WHERE project_id=? "
        "ORDER BY idx", (pid,)).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["words"] = json.loads(d["words"] or "[]")
        out.append(d)
    return {"segments": out}


@app.put("/engine/projects/{pid}/segments/{idx}")
async def edit_segment(pid: str, idx: int, req: Request):
    body = await req.json()
    db = get_db()
    db.execute("UPDATE segments SET text=? WHERE project_id=? AND idx=?",
               (str(body.get("text", ""))[:2000], pid, idx))
    db.commit()
    return {"ok": True}


@app.get("/engine/projects/{pid}/translations")
async def get_translations(pid: str, lang: str):
    rows = get_db().execute(
        "SELECT t.idx,t.text,t.status,t.warnings,t.provider,t.model,t.updated_at,s.text AS source,"
        "s.start,s.end,s.speaker FROM translations t LEFT JOIN segments s "
        "ON s.project_id=t.project_id AND s.idx=t.idx WHERE t.project_id=? AND t.tgt_lang=? ORDER BY t.idx",
        (pid, lang)).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["warnings"] = json.loads(d["warnings"] or "[]")
        out.append(d)
    return {"translations": out}


@app.put("/engine/projects/{pid}/translations")
async def edit_translation(pid: str, req: Request):
    body = await req.json()
    lang = body["lang"]
    idx = int(body["idx"])
    text = str(body.get("text", ""))
    status = body.get("status")
    db = get_db()
    exists = db.execute("SELECT 1 FROM translations WHERE project_id=? AND tgt_lang=? AND idx=?",
                        (pid, lang, idx)).fetchone()
    if exists:
        if status == "approved":
            db.execute("UPDATE translations SET text=?, status='approved', updated_at=? "
                       "WHERE project_id=? AND tgt_lang=? AND idx=?", (text, now(), pid, lang, idx))
        else:
            db.execute("UPDATE translations SET text=?, status='translated', updated_at=? "
                       "WHERE project_id=? AND tgt_lang=? AND idx=?", (text, now(), pid, lang, idx))
    else:
        db.execute("INSERT INTO translations(project_id,tgt_lang,idx,text,status,updated_at)"
                   " VALUES(?,?,?,?,?,?)", (pid, lang, idx, text, status or "approved", now()))
    db.commit()
    return {"ok": True}


@app.post("/engine/projects/{pid}/approve-all")
async def approve_all(pid: str, req: Request):
    body = await req.json()
    db = get_db()
    db.execute("UPDATE translations SET status='approved' WHERE project_id=? AND tgt_lang=?",
               (pid, body["lang"]))
    db.commit()
    return {"ok": True}


@app.post("/engine/projects/{pid}/regenerate")
async def regenerate_segment(pid: str, req: Request):
    """Re-generate speech for one segment after an edit (per-language)."""
    body = await req.json()
    lang = body["lang"]
    idx = int(body["idx"])
    db = get_db()
    seg = db.execute("SELECT idx,start,end,speaker FROM segments WHERE project_id=? AND idx=?",
                     (pid, idx)).fetchone()
    if not seg:
        raise HTTPException(404, "segment not found")
    tr = db.execute("SELECT text FROM translations WHERE project_id=? AND tgt_lang=? AND idx=?",
                    (pid, lang, idx)).fetchone()
    if not tr or not tr["text"].strip():
        raise HTTPException(400, "segment has no translation text")
    pdir = PROJECTS_DIR / pid
    gen = pdir / f"speech/{lang}"
    fit = pdir / f"speech/{lang}_fit"
    gen.mkdir(parents=True, exist_ok=True)
    fit.mkdir(parents=True, exist_ok=True)
    from .providers.tts import EspeakTTS, PiperTTS
    from .media import duration_of, run as proc_run
    from .config import FFMPEG
    sv = db.execute("SELECT profile_id, speed, pitch, volume FROM speaker_voices "
                    "WHERE project_id=? AND tgt_lang=? AND speaker=?",
                    (pid, lang, seg["speaker"])).fetchone()
    speed, pitch, volume = (sv["speed"], sv["pitch"], sv["volume"]) if sv else (1.0, 1.0, 1.0)
    voice_pref = None
    if sv and sv["profile_id"]:
        prof = db.execute("SELECT engine, voice_id FROM voice_profiles WHERE id=?",
                          (sv["profile_id"],)).fetchone()
        if prof:
            voice_pref = f"{prof['engine']}:{prof['voice_id']}"
    engines = {"espeak": EspeakTTS(), "piper": PiperTTS()}
    engine, voice = None, None
    if voice_pref:
        name, v = voice_pref.split(":", 1)
        engine = engines.get(name)
        voice = v
    if engine is None:
        for name in ("piper", "espeak"):
            e = engines[name]
            if e.supports(lang):
                engine, voice = e, None
                break
    if engine is None:
        raise HTTPException(409, f"no speech engine supports '{lang}' on this machine")
    out = gen / f"{idx:05d}.wav"
    engine.synth(tr["text"], out, lang=lang, voice=voice, speed=speed, pitch=pitch, volume=volume)
    # refit timing for this clip
    slot = max(0.4, seg["end"] - seg["start"])
    gen_dur = duration_of(out)
    dst = fit / f"{idx:05d}.wav"
    factor = gen_dur / (slot * 0.95)
    if factor > 1.08:
        tempo = min(1.45, factor)
        proc_run([FFMPEG, "-y", "-i", str(out), "-filter:a", f"atempo={tempo:.4f}", str(dst)],
                 timeout=300)
    else:
        shutil.copy(out, dst)
    return {"ok": True, "duration": round(duration_of(dst), 3)}


@app.get("/engine/projects/{pid}/ab/{lang}/{idx}")
async def ab_compare(pid: str, lang: str, idx: int):
    """Serve original clip and generated clip paths for A/B listening."""
    db = get_db()
    seg = db.execute("SELECT idx,start,end FROM segments WHERE project_id=? AND idx=?",
                     (pid, idx)).fetchone()
    if not seg:
        raise HTTPException(404, "segment not found")
    pdir = PROJECTS_DIR / pid
    gen = pdir / f"speech/{lang}_fit/{idx:05d}.wav"
    if not gen.exists():
        gen = pdir / f"speech/{lang}/{idx:05d}.wav"
    orig = pdir / f"ab_{lang}_{idx}_orig.wav"
    from .config import FFMPEG
    from .media import run as proc_run
    if not orig.exists():
        proc_run([FFMPEG, "-y", "-ss", str(seg["start"]), "-to", str(seg["end"]),
                  "-i", str(pdir / "asr.wav"), "-ac", "1", "-ar", "44100", str(orig)], timeout=120)
    return {"original": orig.name if orig.exists() else None,
            "generated": gen.name if gen.exists() else None,
            "dir": f"projects/{pid}"}


@app.post("/engine/projects/{pid}/speaker-voices")
async def set_speaker_voice(pid: str, req: Request):
    body = await req.json()
    db = get_db()
    for item in body.get("assignments", []):
        db.execute(
            "INSERT INTO speaker_voices(project_id,tgt_lang,speaker,profile_id,speed,pitch,volume)"
            " VALUES(?,?,?,?,?,?,?) ON CONFLICT(project_id,tgt_lang,speaker) DO UPDATE SET"
            " profile_id=excluded.profile_id, speed=excluded.speed, pitch=excluded.pitch,"
            " volume=excluded.volume",
            (pid, item["lang"], item["speaker"], item.get("profile_id"),
             float(item.get("speed", 1.0)), float(item.get("pitch", 1.0)),
             float(item.get("volume", 1.0))))
    db.commit()
    return {"ok": True}


@app.get("/engine/projects/{pid}/speaker-voices")
async def get_speaker_voices(pid: str, lang: str):
    rows = get_db().execute(
        "SELECT speaker, profile_id, speed, pitch, volume FROM speaker_voices "
        "WHERE project_id=? AND tgt_lang=?", (pid, lang)).fetchall()
    return {"assignments": [dict(r) for r in rows]}


@app.get("/engine/projects/{pid}/speakers")
async def get_speakers(pid: str):
    rows = get_db().execute(
        "SELECT speaker, COUNT(*) AS lines, MIN(start) AS first, MAX(end) AS last FROM segments "
        "WHERE project_id=? GROUP BY speaker", (pid,)).fetchall()
    return {"speakers": [dict(r) for r in rows]}


# ---------------------------------------------------------------- artifacts / logs
@app.get("/engine/projects/{pid}/artifacts")
async def artifacts(pid: str):
    pdir = PROJECTS_DIR / pid
    if not pdir.exists():
        return {"files": []}
    files = []
    for f in sorted(pdir.rglob("*")):
        if f.is_file() and not f.name.startswith("ab_"):
            rel = str(f.relative_to(pdir))
            if rel in ("asr.wav", "mix_stereo.wav"):
                continue  # intermediates served on demand only
            files.append({"path": rel, "size": f.stat().st_size,
                          "mtime": f.stat().st_mtime})
    return {"files": files}


@app.get("/engine/projects/{pid}/verification")
async def verification(pid: str):
    f = PROJECTS_DIR / pid / "verification.json"
    if not f.exists():
        return {"report": None}
    return {"report": json.loads(f.read_text())}


@app.get("/engine/projects/{pid}/logs")
async def project_logs(pid: str):
    rows = get_db().execute(
        "SELECT ts, level, message FROM events WHERE project_id=? ORDER BY ts DESC LIMIT 200",
        (pid,)).fetchall()
    return {"logs": [dict(r) for r in rows][::-1]}


# ---------------------------------------------------------------- exports
@app.post("/engine/exports")
async def create_export(req: Request):
    body = await req.json()
    pid = body["project_id"]
    kind = body["kind"]
    tgt = body.get("tgt_lang")
    fmt = body["format"]
    q = body.get("options", {})
    try:
        if kind == "dubbed_video":
            res = exporter.export_dubbed_video(pid, tgt, fmt, q)
        elif kind == "burned":
            res = exporter.export_burned_subtitles(pid, tgt, fmt, body.get("sub_format", "ass"))
        elif kind == "multitrack":
            res = exporter.export_multitrack(pid, tgt, fmt if fmt in ("mkv", "mp4") else "mkv")
        elif kind == "audio":
            res = exporter.export_audio(pid, tgt, fmt, q.get("audio_bitrate", "192k"),
                                        q.get("stereo", True), q.get("source", "dubbed"))
        elif kind == "voice_only":
            res = exporter.export_voice_only(pid, tgt)
        elif kind == "subtitles":
            res = exporter.export_subtitles(pid, tgt, fmt, body.get("bilingual", False))
        elif kind == "bundle":
            res = exporter.export_bundle(pid)
        else:
            raise HTTPException(400, f"unknown export kind {kind}")
    except RuntimeError as e:
        raise HTTPException(409, str(e))
    return res


@app.get("/engine/exports")
async def list_exports(pid: str | None = None):
    db = get_db()
    if pid:
        rows = db.execute("SELECT * FROM exports WHERE project_id=? ORDER BY created_at DESC",
                          (pid,)).fetchall()
    else:
        rows = db.execute("SELECT * FROM exports ORDER BY created_at DESC LIMIT 100").fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["verified"] = json.loads(d["verified"] or "null")
        out.append(d)
    return {"exports": out}


# ---------------------------------------------------------------- voice library / glossary / presets
@app.get("/engine/voice-profiles")
async def list_voice_profiles():
    rows = get_db().execute("SELECT * FROM voice_profiles ORDER BY created_at DESC").fetchall()
    return {"profiles": [dict(r) for r in rows]}


@app.post("/engine/voice-profiles")
async def create_voice_profile(req: Request):
    body = await req.json()
    db = get_db()
    vid = uid()
    db.execute(
        "INSERT INTO voice_profiles(id,name,engine,lang,voice_id,params,authorization,created_at)"
        " VALUES(?,?,?,?,?,?,?,?)",
        (vid, body["name"], body["engine"], body["lang"], body["voice_id"],
         json.dumps(body.get("params", {})), 1 if body.get("authorization") else 0, now()))
    db.commit()
    return {"id": vid}


@app.delete("/engine/voice-profiles/{vid}")
async def delete_voice_profile(vid: str):
    db = get_db()
    db.execute("DELETE FROM voice_profiles WHERE id=?", (vid,))
    db.execute("UPDATE speaker_voices SET profile_id=NULL WHERE profile_id=?", (vid,))
    db.commit()
    return {"ok": True}


@app.post("/engine/tts/preview")
async def tts_preview(req: Request):
    body = await req.json()
    from .providers.tts import EspeakTTS, PiperTTS
    lang = body.get("lang", "en")
    engine_name = body.get("engine") or ("piper" if PiperTTS().supports(lang) else "espeak")
    engine = {"espeak": EspeakTTS(), "piper": PiperTTS()}.get(engine_name)
    if engine is None or not engine.supports(lang):
        raise HTTPException(409, f"no speech engine supports '{lang}' — check the Language page")
    import tempfile
    from pathlib import Path as _P
    tmp = _P(tempfile.mkdtemp()) / "preview.wav"
    engine.synth(body.get("text", "This is a VOXBRIDGE voice preview."), tmp, lang=lang,
                 voice=body.get("voice"), speed=float(body.get("speed", 1.0)),
                 pitch=float(body.get("pitch", 1.0)), volume=float(body.get("volume", 1.0)))
    import base64
    return {"audio_b64": base64.b64encode(tmp.read()).decode(), "engine": engine_name}


@app.get("/engine/glossary")
async def list_glossary():
    rows = get_db().execute("SELECT * FROM glossary ORDER BY created_at DESC").fetchall()
    return {"glossary": [dict(r) for r in rows]}


@app.post("/engine/glossary")
async def add_glossary(req: Request):
    body = await req.json()
    db = get_db()
    db.execute("INSERT INTO glossary(id,term,translation,lang_pair,note,created_at) VALUES(?,?,?,?,?,?)",
               (uid(), body["term"], body["translation"], body["lang_pair"],
                body.get("note", ""), now()))
    db.commit()
    return {"ok": True}


@app.delete("/engine/glossary/{gid}")
async def delete_glossary(gid: str):
    db = get_db()
    db.execute("DELETE FROM glossary WHERE id=?", (gid,))
    db.commit()
    return {"ok": True}


@app.get("/engine/presets")
async def list_presets():
    rows = get_db().execute("SELECT * FROM presets ORDER BY created_at DESC").fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["config"] = json.loads(d["config"] or "{}")
        out.append(d)
    return {"presets": out}


@app.post("/engine/presets")
async def add_preset(req: Request):
    body = await req.json()
    db = get_db()
    db.execute("INSERT INTO presets(id,name,config,created_at) VALUES(?,?,?,?)",
               (uid(), body["name"], json.dumps(body["config"]), now()))
    db.commit()
    return {"ok": True}


@app.delete("/engine/presets/{presid}")
async def delete_preset(presid: str):
    db = get_db()
    db.execute("DELETE FROM presets WHERE id=?", (presid,))
    db.commit()
    return {"ok": True}


# ---------------------------------------------------------------- settings
@app.get("/engine/settings")
async def get_settings():
    from .db import get_setting
    return {
        "max_upload_bytes": get_setting("max_upload_bytes", DEFAULT_MAX_UPLOAD_BYTES),
        "translation_providers": get_setting("translation_providers", {}),
        "translation_provider_order": get_setting("translation_provider_order",
                                                  ["openai", "gemini", "ollama"]),
        "voxcpm2_path": get_setting("voxcpm2_path", ""),
        "cleanup_days": get_setting("cleanup_days", 30),
        "cleanup_enabled": get_setting("cleanup_enabled", False),
    }


@app.put("/engine/settings/translation-providers")
async def set_translation_providers(req: Request):
    body = await req.json()
    # keys stay server-side only; never echoed back in full
    from .db import set_setting
    set_setting("translation_providers", body)
    return {"ok": True}


@app.put("/engine/settings/general")
async def set_general_settings(req: Request):
    body = await req.json()
    from .db import set_setting
    for key in ("max_upload_bytes", "voxcpm2_path", "cleanup_days", "cleanup_enabled"):
        if key in body:
            set_setting(key, body[key])
    return {"ok": True}


# ---------------------------------------------------------------- system / maintenance
@app.get("/engine/system")
async def system_status():
    import os
    load1 = os.getloadavg()[0]
    mem = {}
    try:
        with open("/proc/meminfo") as f:
            for line in f:
                k, v = line.split(":")
                if k in ("MemTotal", "MemAvailable"):
                    mem[k] = int(v.strip().split()[0]) * 1024
    except Exception:
        pass
    gpu = {"present": False, "note": "No NVIDIA/AMD GPU detected — CPU inference mode."}
    if shutil.which("nvidia-smi"):
        gpu = {"present": True, "note": "GPU present"}
    usage = 0
    for f in STORAGE.rglob("*"):
        try:
            if f.is_file():
                usage += f.stat().st_size
        except Exception:
            pass
    per_dir = {}
    for d, key in ((PROJECTS_DIR, "projects"), (STORAGE / "uploads", "uploads"),
                   (STORAGE / "models_cache", "models_cache")):
        sz = 0
        if d.exists():
            for f in d.rglob("*"):
                if f.is_file():
                    sz += f.stat().st_size
        per_dir[key] = sz
    return {"cpu_load": round(load1, 2), "mem_total": mem.get("MemTotal"),
            "mem_available": mem.get("MemAvailable"), "gpu": gpu,
            "storage_used": usage, "storage_by_dir": per_dir}


@app.post("/engine/maintenance/cleanup")
async def cleanup():
    """Delete intermediate artifacts older than the configured retention window."""
    from .db import get_setting
    days = int(get_setting("cleanup_days", 30))
    cutoff = time.time() - days * 86400
    removed = 0
    for pdir in PROJECTS_DIR.iterdir():
        if not pdir.is_dir():
            continue
        for f in list(pdir.glob("*.wav")):
            try:
                if f.stat().st_mtime < cutoff and f.name not in ("asr.wav",):
                    f.unlink()
                    removed += 1
            except Exception:
                pass
        if (pdir / "transcript_words.json").exists() and \
                (pdir / "transcript_words.json").stat().st_mtime < cutoff:
            # keep transcripts; only drop bulk wavs (already handled above)
            pass
    return {"removed": removed, "cutoff_days": days}


@app.get("/engine/intermediate")
async def get_intermediate(pid: str, name: str):
    """Authenticated access to project intermediates (asr.wav, mix_stereo.wav, ab_*)."""
    pdir = (PROJECTS_DIR / pid).resolve()
    if not pdir.exists():
        raise HTTPException(404, "project not found")
    target = (pdir / name).resolve()
    if pdir not in target.parents or not target.exists():
        raise HTTPException(404, "file not found")
    def gen():
        with open(target, "rb") as f:
            while True:
                b = f.read(1 << 20)
                if not b:
                    break
                yield b
    media_type = "audio/wav" if target.suffix == ".wav" else "application/octet-stream"
    return StreamingResponse(gen(), media_type=media_type,
                             headers={"Cache-Control": "private, no-store"})


# ---------------------------------------------------------------- SSE
@app.api_route("/engine/events", methods=["GET", "HEAD"])
async def events(request: Request):
    from starlette.responses import Response as _Resp
    if request.method == "HEAD":
        # health probes get headers only; never iterate the infinite stream
        return _Resp(status_code=200, media_type="text/event-stream",
                     headers={"Cache-Control": "no-store"})
    async def gen():
        last_id = 0
        while True:
            rows = get_db().execute(
                "SELECT id, ts, project_id, level, message FROM events WHERE id>? ORDER BY id LIMIT 50",
                (last_id,)).fetchall()
            payload = []
            for r in rows:
                payload.append({"id": r["id"], "ts": r["ts"], "project_id": r["project_id"],
                                "level": r["level"], "message": r["message"]})
                last_id = r["id"]
            if payload:
                yield f"data: {json.dumps(payload)}\n\n"
            else:
                yield ": keepalive\n\n"
            await asyncio.sleep(1.5)
    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})
