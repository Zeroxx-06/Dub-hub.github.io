"""Task runner: subprocess-isolated stage execution with retry, cancel, resume.

The runner lives in the FastAPI process; each stage runs as its own Python child
process (`stage_worker.py`) so heavy model memory is reclaimed between stages —
the same isolation pattern the upstream project uses in its DAG engine.
"""
from __future__ import annotations

import json
import subprocess
import sys
import threading
import time
import traceback
from pathlib import Path

from .config import PROJECTS_DIR, ROOT
from .db import get_db, log_event, now, uid
from .stages import Cancelled, ReviewPending, ensure_stage_rows

ENGINE_PY = sys.executable
WORKER = str(ROOT / "backend" / "engine" / "stage_worker.py")


class Runner:
    def __init__(self) -> None:
        self._thread: threading.Thread | None = None
        self._lock = threading.Lock()
        self._cancel_requested: dict[str, bool] = {}     # task_id -> True
        self._pause_requested: dict[str, bool] = {}

    # ------------------------------------------------------------------
    def create_task(self, project_id: str, options: dict) -> str:
        db = get_db()
        task_id = uid()
        db.execute(
            "INSERT INTO tasks(id,project_id,state,stage,progress,options,created_at,updated_at)"
            " VALUES(?,?,?,?,?,?,?,?)",
            (task_id, project_id, "queued", None, 0, json.dumps(options), now(), now()))
        ensure_stage_rows(project_id)
        db.execute("UPDATE projects SET status='queued', updated_at=? WHERE id=?",
                   (now(), project_id))
        db.commit()
        return task_id

    def request_pause(self, task_id: str) -> None:
        self._pause_requested[task_id] = True

    def request_cancel(self, task_id: str) -> None:
        self._cancel_requested[task_id] = True
        db = get_db()
        row = db.execute("SELECT project_id FROM tasks WHERE id=?", (task_id,)).fetchone()
        if row:
            db.execute("UPDATE stages SET state='cancel' WHERE project_id=? AND state='running'",
                       (row["project_id"],))
        db.commit()

    def retry_stage(self, project_id: str, stage: str, options: dict | None = None) -> str | None:
        """Reset a single stage (and everything downstream) and queue a resume task.
        Creates a fresh task when the project has none yet."""
        db = get_db()
        order = _stage_order()
        if stage not in order:
            return None
        idx = order.index(stage)
        for st in order[idx:]:
            db.execute("UPDATE stages SET state='pending', progress=0, error=NULL, updated_at=? "
                       "WHERE project_id=? AND stage=? AND state!='running'", (now(), project_id, st))
        row = db.execute("SELECT id, options FROM tasks WHERE project_id=? "
                         "ORDER BY created_at DESC LIMIT 1", (project_id,)).fetchone()
        if row is None:
            task_id = self.create_task(project_id, options or {})
        else:
            task_id = row["id"]
            db.execute("UPDATE tasks SET state='queued', error=NULL, updated_at=? WHERE id=?",
                       (now(), task_id))
            if options:
                db.execute("UPDATE tasks SET options=? WHERE id=?",
                           (json.dumps(options), task_id))
        db.commit()
        return task_id

    def resume(self, task_id: str) -> None:
        db = get_db()
        db.execute("UPDATE tasks SET state='queued', error=NULL, updated_at=? WHERE id=?",
                   (now(), task_id))
        row = db.execute("SELECT project_id FROM tasks WHERE id=?", (task_id,)).fetchone()
        if row:
            ensure_stage_rows(row["project_id"])
            db.execute("UPDATE projects SET status='queued', updated_at=? WHERE id=?",
                       (now(), row["project_id"]))
        db.commit()

    # ------------------------------------------------------------------
    def recover_interrupted(self) -> None:
        """On engine start: mark crashed work honestly and make it resumable."""
        db = get_db()
        db.execute("UPDATE stages SET state='pending', progress=0 WHERE state IN ('running','cancel')")
        rows = db.execute("SELECT id, project_id FROM tasks WHERE state='running'").fetchall()
        for r in rows:
            db.execute("UPDATE tasks SET state='failed', error='Interrupted by engine restart — "
                       "resume to continue from the last completed stage.', updated_at=? WHERE id=?",
                       (now(), r["id"]))
            log_event(r["project_id"], "warn",
                      "Engine restarted: the running task was interrupted and can be resumed.")
        db.execute("UPDATE projects SET status='failed' WHERE status='processing'")
        db.commit()

    # ------------------------------------------------------------------
    def ensure_loop(self) -> None:
        with self._lock:
            if self._thread and self._thread.is_alive():
                return
            self._thread = threading.Thread(target=self._loop, name="voxbridge-runner", daemon=True)
            self._thread.start()

    def _loop(self) -> None:
        while True:
            db = get_db()
            task = db.execute(
                "SELECT * FROM tasks WHERE state='queued' ORDER BY created_at LIMIT 1").fetchone()
            if not task:
                time.sleep(1.0)
                continue
            try:
                self._run_task(dict(task))
            except Exception:
                log_event(None, "error", "runner loop error: " + traceback.format_exc()[-500:])
                time.sleep(1.0)

    def _run_task(self, task: dict) -> None:
        db = get_db()
        task_id, project_id = task["id"], task["project_id"]
        options = json.loads(task["options"] or "{}")
        db.execute("UPDATE tasks SET state='running', started_at=?, updated_at=? WHERE id=?",
                   (now(), now(), task_id))
        db.execute("UPDATE projects SET status='processing', updated_at=? WHERE id=?",
                   (now(), project_id))
        log_event(project_id, "info", "Task started.")
        try:
            while True:
                if self._cancel_requested.get(task_id):
                    raise Cancelled()
                if self._pause_requested.get(task_id):
                    db.execute("UPDATE tasks SET state='paused', updated_at=? WHERE id=?",
                               (now(), task_id))
                    log_event(project_id, "info", "Task paused — resume to continue.")
                    return
                pending = db.execute(
                    "SELECT stage FROM stages WHERE project_id=? AND state='pending' "
                    "ORDER BY _rowid_ LIMIT 1", (project_id,)).fetchone()
                if not pending:
                    break
                stage = pending["stage"]
                db.execute(
                    "UPDATE stages SET state='running', progress=0, attempts=attempts+1, error=NULL,"
                    " updated_at=? WHERE project_id=? AND stage=?", (now(), project_id, stage))
                db.execute("UPDATE tasks SET stage=?, updated_at=? WHERE id=?",
                           (stage, now(), task_id))
                db.commit()
                try:
                    self._run_stage_subprocess(project_id, stage)
                    row = db.execute("SELECT state FROM stages WHERE project_id=? AND stage=?",
                                     (project_id, stage)).fetchone()
                    if row and row["state"] == "cancel":
                        raise Cancelled()
                    db.execute(
                        "UPDATE stages SET state='done', progress=1, updated_at=? "
                        "WHERE project_id=? AND stage=?", (now(), project_id, stage))
                    db.commit()
                    log_event(project_id, "info", f"Stage '{stage}' completed.")
                except ReviewPending:
                    db.execute(
                        "UPDATE stages SET state='pending', progress=0, error='Awaiting human review "
                        "(approve translations, then resume).', updated_at=? WHERE project_id=? AND stage=?",
                        (now(), project_id, stage))
                    db.execute("UPDATE tasks SET state='paused', error='Awaiting human review.', "
                               "updated_at=? WHERE id=?", (now(), task_id))
                    db.execute("UPDATE projects SET status='paused', updated_at=? WHERE id=?",
                               (now(), project_id))
                    log_event(project_id, "warn", "Review gate reached — task paused for approval.")
                    return
                except Cancelled:
                    db.execute(
                        "UPDATE stages SET state='pending', progress=0, updated_at=? "
                        "WHERE project_id=? AND stage=?", (now(), project_id, stage))
                    db.execute("UPDATE tasks SET state='cancelled', finished_at=?, updated_at=? WHERE id=?",
                               (now(), now(), task_id))
                    db.execute("UPDATE projects SET status='cancelled', updated_at=? WHERE id=?",
                               (now(), project_id))
                    log_event(project_id, "warn", "Task cancelled by owner.")
                    return
        except Exception as e:
            err = _friendly_error(e)
            cur_stage = _running_stage(project_id)
            db.execute(
                "UPDATE stages SET state='failed', error=?, updated_at=? WHERE project_id=? AND stage=?",
                (err, now(), project_id, cur_stage))
            db.execute("UPDATE tasks SET state='failed', error=?, finished_at=?, updated_at=? WHERE id=?",
                       (err, now(), now(), task_id))
            db.execute("UPDATE projects SET status='failed', updated_at=? WHERE id=?",
                       (now(), project_id))
            log_event(project_id, "error", f"Stage '{cur_stage}' failed: {err}")
            return
        # success
        db.execute("UPDATE tasks SET state='done', progress=1, finished_at=?, updated_at=? WHERE id=?",
                   (now(), now(), task_id))
        db.execute("UPDATE projects SET status='done', updated_at=? WHERE id=?",
                   (now(), project_id))
        log_event(project_id, "info", "Task completed.")

    def _run_stage_subprocess(self, project_id: str, stage: str) -> None:
        proc = subprocess.run(
            [ENGINE_PY, WORKER, "--project", project_id, "--stage", stage],
            capture_output=True, text=True, timeout=7200,
            cwd=str(ROOT / "backend"),
            env={"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": str(Path.home()),
                 "VOXBRIDGE_STORAGE": str(PROJECTS_DIR.parent), "PYTHONUNBUFFERED": "1"},
        )
        if proc.returncode != 0:
            err = (proc.stderr or proc.stdout or "unknown error")[-900:]
            raise RuntimeError(err.strip() or f"stage {stage} exited with {proc.returncode}")


def _running_stage(project_id: str) -> str:
    row = get_db().execute(
        "SELECT stage FROM stages WHERE project_id=? AND state='running' LIMIT 1",
        (project_id,)).fetchone()
    if row:
        return row["stage"]
    row = get_db().execute(
        "SELECT stage FROM stages WHERE project_id=? AND state='failed' ORDER BY updated_at DESC LIMIT 1",
        (project_id,)).fetchone()
    return row["stage"] if row else "unknown"


def _friendly_error(e: Exception) -> str:
    msg = str(e)
    if "No translation provider" in msg:
        return msg
    if "No transcription model" in msg:
        return msg
    if "No speech engine supports" in msg:
        return msg
    return msg[-600:] or e.__class__.__name__


def _stage_order() -> list[str]:
    from .config import STAGES
    return list(STAGES)


runner = Runner()
