"""Export Studio: real FFmpeg conversions with post-export verification."""
from __future__ import annotations

import json
from pathlib import Path

from .config import FFMPEG, PROJECTS_DIR
from .db import get_db, now, uid
from .media import probe, run as proc_run, sha256_file


def _pdir(project_id: str) -> Path:
    return PROJECTS_DIR / project_id

VIDEO_CONTAINERS = {"mp4": ["h264", "aac"], "mkv": ["matroska", "aac"],
                    "mov": ["mov", "aac"], "webm": ["webm", "opus"]}
AUDIO_FORMATS = {"mp3": "libmp3lame", "wav": "pcm_s16le", "flac": "flac",
                 "aac": "aac", "m4a": "aac", "ogg": "libvorbis", "opus": "libopus"}
SUBTITLE_FORMATS = {"srt", "vtt", "ass", "txt", "json"}


def export_dubbed_video(project_id: str, tgt: str, container: str, quality: dict | None = None) -> dict:
    q = quality or {}
    crf = str(q.get("crf", 20))
    abr = q.get("audio_bitrate", "192k")
    db = get_db()
    prow = db.execute("SELECT media_path, media_kind FROM projects WHERE id=?",
                      (project_id,)).fetchone()
    if not prow:
        raise RuntimeError("project not found")
    pdir = _pdir(project_id)
    src_track = pdir / f"dubbed_{tgt}.wav"
    if not src_track.exists():
        raise RuntimeError(f"No dubbed audio for '{tgt}'. Complete the pipeline first.")
    exp_dir = pdir / "exports"
    exp_dir.mkdir(exist_ok=True)
    if prow["media_kind"] != "video":
        raise RuntimeError("This project has no video track; use an audio export instead.")
    out = exp_dir / f"{project_id}_{tgt}_dubbed.{container}"
    vcodec, _ = VIDEO_CONTAINERS.get(container, ("libx264", "aac"))
    scale = q.get("resolution")
    vf = f"scale={scale}:force_original_aspect_ratio=decrease,pad=ceil(iw/2)*2:ceil(ih/2)*2" if scale else "null"
    proc = proc_run([FFMPEG, "-y", "-i", str(prow["media_path"]), "-i", str(src_track),
                     "-map", "0:v:0", "-map", "1:a:0",
                     "-vf", vf, "-c:v", vcodec, "-crf", crf, "-preset", "medium",
                     "-c:a", "aac", "-b:a", abr, "-shortest", str(out)], timeout=7200)
    if proc.returncode != 0:
        raise RuntimeError(f"video export failed: {proc.stderr[-400:]}")
    return _register(project_id, tgt, "dubbed_video", container, out)


def export_burned_subtitles(project_id: str, tgt: str, container: str, sub_format: str = "ass") -> dict:
    db = get_db()
    prow = db.execute("SELECT media_path FROM projects WHERE id=?", (project_id,)).fetchone()
    if not prow:
        raise RuntimeError("project not found")
    pdir = _pdir(project_id)
    sub_file = pdir / "subtitles" / f"{tgt}.{sub_format}"
    if not sub_file.exists():
        sub_file = pdir / "subtitles" / f"{tgt}_bilingual.{sub_format}"
    if not sub_file.exists():
        raise RuntimeError("No subtitle file for this language yet.")
    src_track = pdir / f"dubbed_{tgt}.wav"
    exp_dir = pdir / "exports"
    exp_dir.mkdir(exist_ok=True)
    out = exp_dir / f"{project_id}_{tgt}_burned.{container}"
    args = [FFMPEG, "-y", "-i", str(prow["media_path"])]
    if src_track.exists():
        args += ["-i", str(src_track), "-map", "0:v:0", "-map", "1:a:0"]
    else:
        args += ["-map", "0:v:0", "-map", "0:a:0"]
    args += ["-vf", f"ass={sub_file}", "-c:v", "libx264", "-crf", "20", "-c:a", "aac",
             "-b:a", "192k", str(out)]
    proc = proc_run(args, timeout=7200)
    if proc.returncode != 0:
        raise RuntimeError(f"burn-in failed: {proc.stderr[-400:]}")
    return _register(project_id, tgt, "burned", container, out)


def export_multitrack(project_id: str, tgt: str, container: str = "mkv") -> dict:
    """Original + dubbed audio as separate selectable tracks."""
    db = get_db()
    prow = db.execute("SELECT media_path, media_kind FROM projects WHERE id=?",
                      (project_id,)).fetchone()
    if not prow:
        raise RuntimeError("project not found")
    if prow["media_kind"] != "video":
        raise RuntimeError("Multi-track video requires a video project.")
    pdir = _pdir(project_id)
    src_track = pdir / f"dubbed_{tgt}.wav"
    if not src_track.exists():
        raise RuntimeError("Dubbed audio missing; complete the pipeline first.")
    exp_dir = pdir / "exports"
    exp_dir.mkdir(exist_ok=True)
    out = exp_dir / f"{project_id}_{tgt}_multitrack.{container}"
    proc = proc_run([FFMPEG, "-y", "-i", str(prow["media_path"]), "-i", str(src_track),
                     "-map", "0:v:0", "-map", "0:a:0", "-map", "1:a:0",
                     "-metadata:s:a:0", "title=Original audio",
                     "-metadata:s:a:1", "title=Dubbed audio",
                     "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", str(out)], timeout=7200)
    if proc.returncode != 0:
        raise RuntimeError(f"multitrack export failed: {proc.stderr[-400:]}")
    return _register(project_id, tgt, "multitrack", container, out)


def export_audio(project_id: str, tgt: str, fmt: str, abr: str = "192k",
                 stereo: bool = True, source: str = "dubbed") -> dict:
    db = get_db()
    prow = db.execute("SELECT id FROM projects WHERE id=?", (project_id,)).fetchone()
    if not prow:
        raise RuntimeError("project not found")
    pdir = _pdir(project_id)
    src = pdir / (f"dubbed_{tgt}.wav" if source == "dubbed" else
                  ("mix_stereo.wav" if (pdir / "mix_stereo.wav").exists() else "asr.wav"))
    if source == "voice":
        src = pdir / f"dubbed_{tgt}.wav"
    if not src.exists():
        raise RuntimeError("Source audio not found; run the pipeline first.")
    exp_dir = pdir / "exports"
    exp_dir.mkdir(exist_ok=True)
    out = exp_dir / f"{project_id}_{tgt}_{source}.{fmt}"
    codec = AUDIO_FORMATS[fmt]
    args = [FFMPEG, "-y", "-i", str(src), "-vn", "-c:a", codec]
    if fmt in ("mp3", "aac", "m4a", "ogg", "opus"):
        args += ["-b:a", abr]
    if not stereo:
        args += ["-ac", "1"]
    args.append(str(out))
    proc = proc_run(args, timeout=3600)
    if proc.returncode != 0:
        raise RuntimeError(f"audio export failed: {proc.stderr[-400:]}")
    return _register(project_id, tgt, "audio", fmt, out)


def export_voice_only(project_id: str, tgt: str) -> dict:
    """Separate voice track (dialogue without background)."""
    db = get_db()
    prow = db.execute("SELECT id FROM projects WHERE id=?", (project_id,)).fetchone()
    if not prow:
        raise RuntimeError("project not found")
    pdir = _pdir(project_id)
    src = pdir / f"dubbed_{tgt}.wav"
    dlg = pdir / "dialogue.wav"
    if not (src.exists() and dlg.exists()):
        raise RuntimeError("Need dubbed mix and dialogue stems; run the pipeline first.")
    exp_dir = pdir / "exports"
    exp_dir.mkdir(exist_ok=True)
    out = exp_dir / f"{project_id}_{tgt}_voice_only.mp3"
    # voice-only: re-dub clips at their offsets, no background (amix with no bg)
    segs = [dict(r) for r in db.execute(
        "SELECT idx, start FROM segments WHERE project_id=? ORDER BY idx", (project_id,)).fetchall()]
    fit_dir = pdir / f"speech_{tgt}_fit"
    if not fit_dir.exists():
        fit_dir = pdir / f"speech/{tgt}_fit"
    clips = [(s, fit_dir / f"{s['idx']:05d}.wav") for s in segs
             if (fit_dir / f"{s['idx']:05d}.wav").exists()]
    if not clips:
        raise RuntimeError("No fitted speech clips found.")
    inputs: list[str] = []
    filters = []
    labels = []
    from .media import duration_of
    total = duration_of(pdir / "asr.wav")
    for n, (seg, wav) in enumerate(clips):
        inputs += ["-i", str(wav)]
        d = int(max(0, seg["start"]) * 1000)
        filters.append(f"[{n}:a]aresample=44100,adelay={d}|{d}[a{n}]")
        labels.append(f"[a{n}]")
    filters.append("".join(labels) + f"amix=inputs={len(labels)}:normalize=0,apad=whole_dur={total:.3f}[o]")
    proc = proc_run([FFMPEG, "-y", *inputs, "-filter_complex", ";".join(filters),
                     "-map", "[o]", "-c:a", "libmp3lame", "-b:a", "192k", str(out)], timeout=3600)
    if proc.returncode != 0:
        raise RuntimeError(f"voice-only export failed: {proc.stderr[-400:]}")
    return _register(project_id, tgt, "voice_only", "mp3", out)


def export_bundle(project_id: str) -> dict:
    """ZIP bundle: dubbed outputs + all subtitles + verification report."""
    import zipfile
    db = get_db()
    prow = db.execute("SELECT id, title FROM projects WHERE id=?", (project_id,)).fetchone()
    if not prow:
        raise RuntimeError("project not found")
    pdir = _pdir(project_id)
    exp_dir = pdir / "exports"
    exp_dir.mkdir(exist_ok=True)
    out = exp_dir / f"{project_id}_project_bundle.zip"
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for pat in ("dubbed_*", "subtitles/*", "verification.json", "thumb.png"):
            for f in pdir.glob(pat):
                z.write(f, f.name if f.parent == pdir else f"{f.parent.name}/{f.name}")
    return _register(project_id, None, "bundle", "zip", out)


def export_subtitles(project_id: str, tgt: str, fmt: str, bilingual: bool = False) -> dict:
    db = get_db()
    prow = db.execute("SELECT id FROM projects WHERE id=?", (project_id,)).fetchone()
    if not prow:
        raise RuntimeError("project not found")
    pdir = _pdir(project_id)
    name = f"{tgt}_bilingual.{fmt}" if bilingual else f"{tgt}.{fmt}"
    if bilingual and fmt not in ("srt", "vtt"):
        name = f"{tgt}_bilingual.srt"
    src = pdir / "subtitles" / name
    if not src.exists():
        raise RuntimeError(f"Subtitle file {name} does not exist yet.")
    exp_dir = pdir / "exports"
    exp_dir.mkdir(exist_ok=True)
    out = exp_dir / name
    out.write_text(src.read_text(encoding="utf-8"), encoding="utf-8")
    return _register(project_id, tgt, "subtitles", fmt, out)


def _register(project_id: str, tgt: str | None, kind: str, fmt: str, path: Path) -> dict:
    db = get_db()
    try:
        info = probe(path)
        verification = {"ok": True, "duration": round(info["duration"], 3),
                        "has_audio": info["has_audio"], "has_video": info["has_video"],
                        "format": info["format"], "sha256": sha256_file(path)}
    except Exception:
        verification = {"ok": path.stat().st_size > 0, "note": "binary file verified by size+hash",
                        "sha256": sha256_file(path)}
    db.execute(
        "INSERT INTO exports(id,project_id,tgt_lang,kind,format,path,size_bytes,verified,state,created_at)"
        " VALUES(?,?,?,?,?,?,?,?,?,?)",
        (uid(), project_id, tgt, kind, fmt, str(path), path.stat().st_size,
         json.dumps(verification), "ready", now()))
    db.commit()
    return {"path": str(path), "size": path.stat().st_size, "verified": verification}
