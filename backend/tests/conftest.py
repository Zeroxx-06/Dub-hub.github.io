"""Shared fixtures: isolated storage, sample media, live engine app."""
import json
import os
import shutil
import subprocess
import threading
import time
from pathlib import Path

import pytest

TEST_ROOT = Path("/tmp/vxbtest")
STORAGE = TEST_ROOT / "storage"
MODELS = Path("/home/z/my-project/voxbridge/models")
BACKEND = Path("/home/z/my-project/voxbridge/backend")

os.environ["VOXBRIDGE_STORAGE"] = str(STORAGE)
os.environ["VOXBRIDGE_MODELS"] = str(MODELS)

if STORAGE.exists():
    shutil.rmtree(STORAGE)
STORAGE.mkdir(parents=True, exist_ok=True)


@pytest.fixture(scope="session")
def sample_video() -> Path:
    """A real 320x240 video with real (espeak-ng) English speech, ~9 s."""
    out = TEST_ROOT / "sample.mp4"
    wav = TEST_ROOT / "speech.wav"
    out.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run([
        "espeak-ng", "-v", "en-us", "-s", "150", "-w", str(wav),
        "Welcome to Voxbridge. This is a sample used to test the dubbing pipeline. "
        "The mountain is very tall. Thank you for listening.",
    ], check=True, capture_output=True)
    subprocess.run([
        "ffmpeg", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=15",
        "-i", str(wav), "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac",
        "-shortest", str(out),
    ], check=True, capture_output=True)
    return out


@pytest.fixture(scope="session")
def client(sample_video):
    """FastAPI TestClient with the engine app + a local OpenAI-compatible mock."""
    import sys
    sys.path.insert(0, str(BACKEND))
    from fastapi.testclient import TestClient
    from engine.main import app
    from engine.db import init_db, set_setting
    from engine.config import ENGINE_SECRET_FILE

    class SecretClient(TestClient):
        def request(self, method, url, **kwargs):
            headers = dict(kwargs.pop("headers") or {})
            headers.setdefault("X-Engine-Secret", ENGINE_SECRET_FILE.read_text().strip())
            return super().request(method, url, **kwargs, headers=headers)

    init_db()
    with SecretClient(app) as c:
        # register a REAL OpenAI-compatible translation provider backed by a mock server
        mock = _start_mock_provider()
        set_setting("translation_providers", {
            "openai": {"enabled": True, "base_url": mock["url"], "model": "mock-translate",
                       "api_key": "test-key-not-secret"},
        })
        yield c
        mock["server"].shutdown()


class _MockHandler:
    protocol = "HTTP/1.1"


def _start_mock_provider() -> dict:
    """Minimal OpenAI /chat/completions mock: deterministic numbered translations."""
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    class H(BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("content-length", 0))
            body = self.rfile.read(length).decode("utf-8")
            user = ""
            try:
                payload = json.loads(body)
                user = payload["messages"][-1]["content"]
            except Exception:
                pass
            # echo numbered lines back in a translated-looking deterministic form
            lines = []
            for line in user.splitlines():
                if ":" in line and line.split(":", 1)[0].strip().isdigit():
                    n, text = line.split(":", 1)
                    lines.append(f"{n.strip()}: [ne] {text.strip()}")
            reply = "\n".join(lines) or "0: [ne] no numbered input"
            resp = json.dumps({
                "choices": [{"message": {"content": reply}}],
            }).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(resp)))
            self.end_headers()
            self.wfile.write(resp)

        def log_message(self, *a):  # silence
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), H)
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    return {"url": f"http://127.0.0.1:{server.server_port}/v1", "server": server}


@pytest.fixture()
def project(client, sample_video) -> dict:
    """A project with the sample media registered."""
    import shutil
    dest = STORAGE / "uploads" / "fixture-sample.mp4"
    shutil.copy(sample_video, dest)
    r = client.post("/engine/projects", json={
        "path": str(dest), "title": "Fixture project", "filename": "fixture-sample.mp4",
        "kind": "video", "sha256": "fixture-sha-000",
        "target_langs": ["ne"],
    })
    assert r.status_code == 200, r.text
    pid = r.json()["project"]["id"]
    # run the pre-translation stages inline (fast on the fixture)
    for stage in ("inspect", "extract", "vad", "separate", "detect_lang", "diarize",
                  "transcribe", "align"):
        rr = client.post(f"/engine/projects/{pid}/retry", json={"stage": stage})
        assert rr.status_code == 200
        _wait_done(client, pid, stage, timeout=240)
    return {"id": pid}


def _wait_done(client, pid: str, stage: str, timeout: int = 240) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        d = client.get(f"/engine/projects/{pid}").json()
        row = next((s for s in d["stages"] if s["stage"] == stage), None)
        if row and row["state"] == "done":
            return
        if row and row["state"] == "failed":
            raise AssertionError(f"stage {stage} failed: {row['error']}")
        time.sleep(1.0)
    raise TimeoutError(f"stage {stage} did not finish in {timeout}s")


def wait_project_status(client, pid: str, statuses: tuple[str, ...], timeout: int = 420):
    deadline = time.time() + timeout
    last = ""
    while time.time() < deadline:
        d = client.get(f"/engine/projects/{pid}").json()
        last = d["project"]["status"]
        if last in statuses:
            return d
        time.sleep(2.0)
    raise TimeoutError(f"project status stuck at {last}")
