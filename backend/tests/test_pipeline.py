"""Media pipeline unit + integration tests (real ffmpeg, real vosk, real espeak)."""
from pathlib import Path

import pytest

from tests.conftest import wait_project_status


def test_probe_rejects_non_media(tmp_path):
    import sys
    sys.path.insert(0, "/home/z/my-project/voxbridge/backend")
    from engine.media import probe, MediaError
    bad = tmp_path / "bad.mp4"
    bad.write_bytes(b"this is not a video at all" * 100)
    with pytest.raises(MediaError):
        probe(bad)


def test_subtitles_all_formats():
    import sys
    sys.path.insert(0, "/home/z/my-project/voxbridge/backend")
    from engine.subtitles import build_srt, build_vtt, build_ass, build_txt, build_json, build_bilingual
    segs = [{"idx": 0, "start": 0.0, "end": 1.5, "text": "Hello world"},
            {"idx": 1, "start": 2.0, "end": 3.0, "text": "Second line"}]
    srt = build_srt(segs)
    assert "00:00:00,000 --> 00:00:01,500" in srt and "Hello world" in srt
    vtt = build_vtt(segs)
    assert vtt.startswith("WEBVTT") and "00:00:02.000 --> 00:00:03.000" in vtt
    ass = build_ass(segs, {"size": 44})
    assert "[Script Info]" in ass and "Dialogue: 0" in ass
    assert "Hello world" in build_txt(segs)
    import json as _json
    assert len(_json.loads(build_json(segs))) == 2
    bi = build_bilingual(segs, [{"idx": 0, "text": "नमस्ते"}])
    assert bi[0]["text"] == "Hello world\nनमस्ते"
    assert bi[1]["text"] == "Second line"  # untouched when no translation


def test_translation_numbering_parser():
    import sys
    sys.path.insert(0, "/home/z/my-project/voxbridge/backend")
    from engine.providers.translate import parse_numbered_reply, build_prompt
    reply = "1: first\n2: second\njunk line\n3: third"
    parsed = parse_numbered_reply(reply)
    assert parsed == {1: "first", 2: "second", 3: "third"}
    sys_prompt, user = build_prompt("en", "ne",
                                    [{"idx": 5, "text": "Hello there"}],
                                    "documentary",
                                    [{"term": "Sagarmatha", "translation": "सगरमाथा"}],
                                    "prev", "next", "calm")
    assert "documentary" in sys_prompt and "Sagarmatha" in user and "5: Hello there" in user


def test_provider_required_honest_error(monkeypatch):
    import sys
    sys.path.insert(0, "/home/z/my-project/voxbridge/backend")
    from engine.db import init_db, set_setting, get_setting
    init_db()
    import shutil
    import engine.providers.translate as T
    monkeypatch.setattr(shutil, "which", lambda name: None)  # no z-ai CLI in this scenario
    saved_providers = get_setting("translation_providers", {})
    saved_order = get_setting("translation_provider_order", ["zai", "openai", "gemini", "ollama"])
    set_setting("translation_providers", {})  # no provider configured
    set_setting("translation_provider_order", [])  # disable deployment default too
    from engine.providers.translate import translate_batch
    try:
        with pytest.raises(RuntimeError, match="provider"):
            translate_batch([{"idx": 0, "text": "Hello"}], "en", "ne", "conversational")
    finally:
        set_setting("translation_provider_order", saved_order)
        set_setting("translation_providers", saved_providers)


def test_upload_validation_rejects_junk(client):
    from engine.config import STORAGE
    # a path outside private storage is rejected outright (security boundary)
    r = client.post("/engine/media/inspect", json={"path": "/tmp/definitely-missing.mp4"})
    assert r.status_code == 400
    # a corrupt file inside storage fails ffprobe validation -> 415
    junk = STORAGE / "uploads" / "not-media.mp4"
    junk.write_bytes(b"junk" * 1000)
    r = client.post("/engine/media/inspect", json={"path": str(junk)})
    assert r.status_code == 415


def test_full_pipeline_to_verified_outputs(client, project):
    """STAGE 3-8 integration: translate -> synthesize -> mix -> render -> verify."""
    pid = project["id"]
    d = client.get(f"/engine/projects/{pid}").json()
    assert d["project"]["src_lang"] in ("en",), "language detected or defaulted"
    assert len(client.get(f"/engine/projects/{pid}/segments").json()["segments"]) >= 2

    # translation through the real OpenAI-compatible provider path (mock server)
    client.post(f"/engine/projects/{pid}/retry", json={"stage": "translate"})
    from tests.conftest import _wait_done
    _wait_done(client, pid, "translate", timeout=120)
    trans = client.get(f"/engine/projects/{pid}/translations?lang=ne").json()["translations"]
    assert trans and all(t["text"].startswith("[ne]") for t in trans), \
        "mock provider returned numbered translations"

    # finish the pipeline
    client.post(f"/engine/projects/{pid}/retry", json={"stage": "synthesize"})
    _wait_done(client, pid, "synthesize", timeout=300)
    for stage in ("fit_timing", "mix", "subtitles", "render", "verify"):
        client.post(f"/engine/projects/{pid}/retry", json={"stage": stage})
        _wait_done(client, pid, stage, timeout=300)

    d = client.get(f"/engine/projects/{pid}").json()
    assert d["project"]["status"] == "done"
    # rendered dubbed video really exists and is verified
    ver = client.get(f"/engine/projects/{pid}/verification").json()["report"]
    assert ver["ok"] is True
    mp4 = next(c for c in ver["checked"] if c["file"].endswith(".mp4"))
    assert mp4["has_audio"] and mp4["has_video"]
    # subtitle files for target language + bilingual exist
    files = client.get(f"/engine/projects/{pid}/artifacts").json()["files"]
    names = {f["path"] for f in files}
    for expected in ("subtitles/ne.srt", "subtitles/ne.vtt", "subtitles/ne.ass",
                     "subtitles/ne.txt", "subtitles/ne.json", "subtitles/ne_bilingual.srt",
                     "dubbed_ne.mp4", "dubbed_ne.wav", "thumb.png"):
        assert expected in names, f"missing artifact {expected}"


def test_exports_all_formats_verified(client, project):
    pid = project["id"]
    from tests.conftest import _wait_done
    client.post(f"/engine/projects/{pid}/retry", json={"stage": "mix"})
    _wait_done(client, pid, "mix", timeout=300)
    results = {}
    for kind, fmt, extra in [
        ("audio", "mp3", {}), ("audio", "wav", {}), ("audio", "flac", {}),
        ("audio", "ogg", {}), ("audio", "opus", {}), ("audio", "m4a", {}),
        ("multitrack", "mkv", {}), ("burned", "mp4", {"sub_format": "ass"}),
        ("subtitles", "srt", {"bilingual": True}), ("bundle", "zip", {}),
    ]:
        body = {"project_id": pid, "tgt_lang": "ne", "kind": kind, "format": fmt, **extra}
        r = client.post("/engine/exports", json=body)
        assert r.status_code == 200, f"{kind}/{fmt}: {r.text[:200]}"
        data = r.json()
        assert data["verified"]["ok"] is True, f"{kind}/{fmt} failed verification"
        results[f"{kind}/{fmt}"] = data["size"]
    assert results["audio/mp3"] > 1000
    assert results["bundle/zip"] > results["subtitles/srt"]


def test_stage_retry_preserves_upstream(client, project):
    """Retrying a failed downstream stage must not redo upstream stages."""
    pid = project["id"]
    d = client.get(f"/engine/projects/{pid}").json()
    inspect_attempts = next(s["attempts"] for s in d["stages"] if s["stage"] == "inspect")
    client.post(f"/engine/projects/{pid}/retry", json={"stage": "subtitles"})
    d2 = client.get(f"/engine/projects/{pid}").json()
    inspect_attempts2 = next(s["attempts"] for s in d2["stages"] if s["stage"] == "inspect")
    assert inspect_attempts2 == inspect_attempts, "upstream stage was re-run"


def test_engine_secret_guard():
    """Direct engine access without the secret is rejected."""
    import httpx
    r = httpx.get("http://127.0.0.1:8765/engine/health", timeout=5)
    assert r.status_code == 403
