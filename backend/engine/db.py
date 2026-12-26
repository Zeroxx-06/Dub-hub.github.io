"""SQLite (WAL) persistence for the VOXBRIDGE engine."""
from __future__ import annotations

import json
import sqlite3
import threading
import time
import uuid
from typing import Any

from .config import DB_PATH

_local = threading.local()


def get_db() -> sqlite3.Connection:
    conn = getattr(_local, "conn", None)
    if conn is None:
        conn = sqlite3.connect(DB_PATH, timeout=30)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute("PRAGMA foreign_keys=ON")
        _local.conn = conn
    return conn


def init_db() -> None:
    db = get_db()
    db.executescript(
        """
        CREATE TABLE IF NOT EXISTS settings(
            key TEXT PRIMARY KEY, value TEXT
        );
        CREATE TABLE IF NOT EXISTS projects(
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            filename TEXT NOT NULL,
            media_path TEXT NOT NULL,
            media_kind TEXT NOT NULL DEFAULT 'video',
            size_bytes INTEGER DEFAULT 0,
            sha256 TEXT,
            duration REAL DEFAULT 0,
            width INTEGER, height INTEGER,
            video_codec TEXT, audio_codec TEXT,
            sample_rate INTEGER,
            src_lang TEXT,
            target_langs TEXT DEFAULT '[]',   -- JSON array
            thumb_path TEXT,
            waveform TEXT,                    -- JSON peaks
            status TEXT DEFAULT 'created',    -- created|queued|processing|done|failed|cancelled
            favorite INTEGER DEFAULT 0,
            meta TEXT DEFAULT '{}',
            created_at REAL, updated_at REAL
        );
        CREATE TABLE IF NOT EXISTS stages(
            project_id TEXT NOT NULL,
            stage TEXT NOT NULL,
            state TEXT DEFAULT 'pending',     -- pending|running|done|failed|skipped
            progress REAL DEFAULT 0,
            error TEXT,
            attempts INTEGER DEFAULT 0,
            artifact TEXT,                    -- JSON summary
            updated_at REAL,
            PRIMARY KEY(project_id, stage)
        );
        CREATE TABLE IF NOT EXISTS segments(
            project_id TEXT NOT NULL,
            idx INTEGER NOT NULL,
            start REAL NOT NULL,
            end REAL NOT NULL,
            speaker TEXT DEFAULT 'S1',
            text TEXT DEFAULT '',
            confidence REAL,
            words TEXT DEFAULT '[]',          -- JSON word timings
            PRIMARY KEY(project_id, idx)
        );
        CREATE TABLE IF NOT EXISTS translations(
            project_id TEXT NOT NULL,
            tgt_lang TEXT NOT NULL,
            idx INTEGER NOT NULL,
            text TEXT DEFAULT '',
            status TEXT DEFAULT 'pending',    -- pending|translated|approved|warn
            warnings TEXT DEFAULT '[]',
            provider TEXT, model TEXT,
            updated_at REAL,
            PRIMARY KEY(project_id, tgt_lang, idx)
        );
        CREATE TABLE IF NOT EXISTS voice_profiles(
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            engine TEXT NOT NULL,
            lang TEXT NOT NULL,
            voice_id TEXT NOT NULL,           -- engine-specific voice identifier
            params TEXT DEFAULT '{}',
            authorization INTEGER DEFAULT 0,  -- cloning authorization ack
            created_at REAL
        );
        CREATE TABLE IF NOT EXISTS speaker_voices(
            project_id TEXT NOT NULL,
            tgt_lang TEXT NOT NULL,
            speaker TEXT NOT NULL,
            profile_id TEXT,
            speed REAL DEFAULT 1.0,
            pitch REAL DEFAULT 1.0,
            volume REAL DEFAULT 1.0,
            PRIMARY KEY(project_id, tgt_lang, speaker)
        );
        CREATE TABLE IF NOT EXISTS glossary(
            id TEXT PRIMARY KEY,
            term TEXT NOT NULL,
            translation TEXT NOT NULL,
            lang_pair TEXT NOT NULL,          -- e.g. 'en>zh'
            note TEXT DEFAULT '',
            created_at REAL
        );
        CREATE TABLE IF NOT EXISTS presets(
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            config TEXT DEFAULT '{}',
            created_at REAL
        );
        CREATE TABLE IF NOT EXISTS translation_memory(
            id TEXT PRIMARY KEY,
            lang_pair TEXT NOT NULL,
            src_hash TEXT NOT NULL,
            src_text TEXT NOT NULL,
            tgt_text TEXT NOT NULL,
            provider TEXT,
            created_at REAL
        );
        CREATE TABLE IF NOT EXISTS exports(
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL,
            tgt_lang TEXT,
            kind TEXT NOT NULL,               -- dubbed_video|audio|subtitles|multitrack|bundle|burned
            format TEXT NOT NULL,
            path TEXT,
            size_bytes INTEGER DEFAULT 0,
            verified TEXT,                    -- JSON verification report
            state TEXT DEFAULT 'ready',
            created_at REAL
        );
        CREATE TABLE IF NOT EXISTS events(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ts REAL,
            project_id TEXT,
            level TEXT DEFAULT 'info',
            message TEXT
        );
        CREATE TABLE IF NOT EXISTS tasks(
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL,
            state TEXT DEFAULT 'queued',      -- queued|running|paused|done|failed|cancelled
            stage TEXT,
            progress REAL DEFAULT 0,
            error TEXT,
            options TEXT DEFAULT '{}',        -- JSON: target langs, engines, styles, export plan
            created_at REAL, updated_at REAL,
            started_at REAL, finished_at REAL
        );
        """
    )
    db.commit()


def now() -> float:
    return time.time()


def uid() -> str:
    return uuid.uuid4().hex[:20]


def get_setting(key: str, default: Any = None) -> Any:
    row = get_db().execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    if row is None:
        return default
    try:
        return json.loads(row["value"])
    except Exception:
        return row["value"]


def set_setting(key: str, value: Any) -> None:
    get_db().execute(
        "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (key, json.dumps(value)),
    )
    get_db().commit()


def log_event(project_id: str | None, level: str, message: str) -> None:
    get_db().execute(
        "INSERT INTO events(ts,project_id,level,message) VALUES(?,?,?,?)",
        (now(), project_id, level, message[:2000]),
    )
    get_db().commit()


def jlog(project_id: str | None, level: str, message: str) -> str:
    """Log and return the event id."""
    cur = get_db().execute(
        "INSERT INTO events(ts,project_id,level,message) VALUES(?,?,?,?)",
        (now(), project_id, level, message[:2000]),
    )
    get_db().commit()
    return str(cur.lastrowid)


def rows_as_dict(row: sqlite3.Row) -> dict:
    return {k: row[k] for k in row.keys()}


def rows_to_dicts(rows: list[sqlite3.Row]) -> list[dict]:
    return [rows_as_dict(r) for r in rows]
