"use client";
// Shared VOXBRIDGE client helpers: typed fetch, SSE, hooks.
import { useCallback, useEffect, useRef, useState } from "react";

export async function api<T = Record<string, unknown>>(
  path: string, init?: RequestInit,
): Promise<T> {
  const url = path.startsWith("/api/") || path.startsWith("http")
    ? path
    : path.startsWith("/engine/")
      ? `/api${path}`
      : `/api/engine/${path.replace(/^\/+/, "")}`;
  const res = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `request failed (${res.status})`);
  }
  return data as T;
}

export type StageRow = {
  stage: string; state: string; progress: number; error: string | null;
  attempts: number; artifact: unknown; updated_at: number;
};

export type Project = {
  id: string; title: string; filename: string; media_kind: string;
  size_bytes: number; duration: number; src_lang: string; target_langs: string[];
  thumb_path: string | null; waveform: number[] | null;
  waveform_preview?: number[] | null;
  status: string; favorite: number; created_at: number; updated_at: number;
};

export type Capabilities = {
  languages: Record<string, {
    code: string; name: string; native: string; variants: string[];
    transcription: { vosk: { path: string; name: string } | null; faster_whisper: null };
    speech: { espeak: { id: string; lang: string }[] | null; piper: { id: string; lang: string; path: string }[] | null };
    limitations: string[];
  }>;
  engines: Record<string, Record<string, unknown>>;
};

export function usePoll<T>(path: string, intervalMs = 2500, enabled = true) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    try {
      setData(await api<T>(path));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [path]);
  useEffect(() => {
    if (!enabled) return;
    refresh();
    const t = setInterval(refresh, intervalMs);
    return () => clearInterval(t);
  }, [refresh, intervalMs, enabled]);
  return { data, error, refresh };
}

export function useEvents() {
  const [events, setEvents] = useState<Array<{
    id: number; ts: number; project_id: string | null; level: string; message: string;
  }>>([]);
  const esRef = useRef<EventSource | null>(null);
  useEffect(() => {
    const es = new EventSource("/api/engine/events");
    esRef.current = es;
    es.onmessage = (m) => {
      try {
        const rows = JSON.parse(m.data);
        setEvents((prev) => [...rows.reverse(), ...prev].slice(0, 200));
      } catch { /* ignore */ }
    };
    es.onerror = () => { /* EventSource auto-reconnects */ };
    return () => es.close();
  }, []);
  return events;
}

export function fmtBytes(n: number | null | undefined): string {
  if (!n && n !== 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function fmtDuration(s: number | null | undefined): string {
  if (!s && s !== 0) return "—";
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  const h = Math.floor(m / 60);
  return h > 0 ? `${h}h ${m % 60}m ${sec}s` : m > 0 ? `${m}m ${sec}s` : `${sec}s`;
}

export const STATUS_BADGE: Record<string, string> = {
  done: "vx-badge vx-badge-good", created: "vx-badge vx-badge-mute",
  queued: "vx-badge vx-badge-blue", processing: "vx-badge vx-badge-violet",
  paused: "vx-badge vx-badge-warn", failed: "vx-badge vx-badge-bad",
  cancelled: "vx-badge vx-badge-mute",
};
