"""Recovery, task control and system tests."""
import json
import time

from tests.conftest import wait_project_status, _wait_done


def test_runner_recovery_marks_interrupted_resumable(client, project):
    """A task left 'running' by a crash must become honestly 'failed' and resumable."""
    pid = project["id"]
    from engine.db import get_db
    from engine.runner import runner
    # simulate a crash mid-run
    get_db().execute("UPDATE tasks SET state='running', stage='mix' WHERE project_id=?", (pid,))
    get_db().execute("UPDATE stages SET state='running' WHERE project_id=? AND stage='mix'", (pid,))
    get_db().commit()
    runner.recover_interrupted()
    d = client.get(f"/engine/projects/{pid}").json()
    task = d["tasks"][0]
    assert task["state"] == "failed"
    assert "Interrupted" in (task["error"] or "")
    mix_row = next(s for s in d["stages"] if s["stage"] == "mix")
    assert mix_row["state"] == "pending", "interrupted stage must be resumable"


def test_cancel_task(client, project):
    pid = project["id"]
    d = client.get(f"/engine/projects/{pid}").json()
    task_id = d["tasks"][0]["id"]
    client.post(f"/engine/tasks/{task_id}/pause")
    time.sleep(0.2)
    r = client.post(f"/engine/tasks/{task_id}/resume")
    assert r.status_code == 200
    r = client.post(f"/engine/tasks/{task_id}/cancel")
    assert r.status_code == 200


def test_delete_project_removes_everything(client, project):
    pid = project["id"]
    assert client.delete(f"/engine/projects/{pid}").status_code == 200
    assert client.get(f"/engine/projects/{pid}").status_code == 404
    from engine.config import PROJECTS_DIR
    assert not (PROJECTS_DIR / pid).exists()


def test_capabilities_honest(client):
    caps = client.get("/engine/capabilities").json()
    assert len(caps["languages"]) >= 30
    en = caps["languages"]["en"]
    assert en["name"] == "English" and en["native"] == "English"
    assert en["transcription"]["vosk"], "vosk en model is installed"
    assert en["speech"]["espeak"], "espeak speaks english"
    # every language without a voice must carry an explicit limitation note
    for code, lang in caps["languages"].items():
        has_voice = bool(lang["speech"]["espeak"] or lang["speech"]["piper"])
        if not has_voice:
            assert lang["limitations"], f"{code} lacks both voice and warning"


def test_translation_provider_settings_roundtrip(client):
    prov = {"openai": {"enabled": True, "base_url": "http://127.0.0.1:1/v1", "model": "x",
                       "api_key": "k"}}
    r = client.put("/engine/settings/translation-providers", json=prov)
    assert r.status_code == 200
    s = client.get("/engine/settings").json()
    assert s["translation_providers"]["openai"]["model"] == "x"


def test_glossary_and_memory(client):
    r = client.post("/engine/glossary", json={
        "term": "Sagarmatha", "translation": "सगरमाथा", "lang_pair": "en>ne", "note": "Everest"})
    assert r.status_code == 200
    g = client.get("/engine/glossary").json()["glossary"]
    assert any(x["term"] == "Sagarmatha" for x in g)
    gid = next(x["id"] for x in g if x["term"] == "Sagarmatha")
    assert client.delete(f"/engine/glossary/{gid}").status_code == 200


def test_voice_profiles_crud(client):
    r = client.post("/engine/voice-profiles", json={
        "name": "Test narrator", "engine": "espeak", "lang": "en", "voice_id": "en-us"})
    assert r.status_code == 200
    vid = r.json()["id"]
    assert any(p["id"] == vid for p in client.get("/engine/voice-profiles").json()["profiles"])
    assert client.delete(f"/engine/voice-profiles/{vid}").status_code == 200


def test_system_status_and_events(client):
    sysinfo = client.get("/engine/system").json()
    assert "cpu_load" in sysinfo and "storage_used" in sysinfo
    # HEAD verifies the SSE endpoint responds correctly without holding an
    # infinite event stream open inside the test process
    r = client.head("/engine/events")
    assert r.status_code == 200
    assert "text/event-stream" in r.headers["content-type"]
