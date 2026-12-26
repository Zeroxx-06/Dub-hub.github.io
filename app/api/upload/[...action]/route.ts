// Chunked, resumable, validated uploads. Files never leave local storage.
import { NextRequest, NextResponse } from "next/server";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "fs";
import path from "path";
import {
  UPLOAD_TMP, PROJECTS_DIR, engineSecret, safeName, readAuth,
} from "@/lib/auth";

const VIDEO_EXT = new Set([".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v"]);
const AUDIO_EXT = new Set([".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".opus"]);
const CHUNK = 4 * 1024 * 1024;

function settings() {
  try {
    const secret = engineSecret();
    return fetch("http://127.0.0.1:8765/engine/settings", {
      headers: { "X-Engine-Secret": secret }, cache: "no-store",
    });
  } catch {
    return null;
  }
}

async function maxUploadBytes(): Promise<number> {
  try {
    const res = await settings();
    if (res && res.ok) {
      const data = await res.json();
      return data.max_upload_bytes || 2 * 1024 * 1024 * 1024;
    }
  } catch { /* default */ }
  return 2 * 1024 * 1024 * 1024;
}

async function engineJson(pathname: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const res = await fetch(`http://127.0.0.1:8765${pathname}`, {
    ...init,
    headers: { "X-Engine-Secret": engineSecret(), ...(init?.headers || {}) },
    cache: "no-store",
  });
  return res.json();
}

export async function POST(req: NextRequest) {
  const { pathname } = new URL(req.url);
  const body = await req.json().catch(() => ({}));

  if (pathname.endsWith("/init")) {
    const rawName = String(body.name || "");
    const ext = path.extname(rawName).toLowerCase();
    const size = Number(body.size || 0);
    if (!VIDEO_EXT.has(ext) && !AUDIO_EXT.has(ext)) {
      return NextResponse.json(
        { error: `Unsupported file type '${ext || "unknown"}'. Supported: video ${[...VIDEO_EXT].join(", ")}; audio ${[...AUDIO_EXT].join(", ")}.` },
        { status: 415 });
    }
    const max = await maxUploadBytes();
    if (size > max) {
      return NextResponse.json(
        { error: `File exceeds the configured upload limit of ${(max / (1 << 30)).toFixed(1)} GiB.` },
        { status: 413 });
    }
    if (size <= 0) {
      return NextResponse.json({ error: "Empty file." }, { status: 400 });
    }
    const uploadId = Math.random().toString(36).slice(2, 14) + Date.now().toString(36);
    mkdirSync(path.join(UPLOAD_TMP, uploadId), { recursive: true });
    writeFileSync(path.join(UPLOAD_TMP, uploadId, "meta.json"), JSON.stringify({
      name: safeName(rawName), size, ext, kind: VIDEO_EXT.has(ext) ? "video" : "audio",
    }));
    return NextResponse.json({ uploadId, chunkSize: CHUNK });
  }

  if (pathname.endsWith("/status")) {
    const dir = path.join(UPLOAD_TMP, String(body.uploadId || ""));
    if (!existsSync(dir)) return NextResponse.json({ error: "unknown upload" }, { status: 404 });
    const parts = readdirSync(dir).filter((f) => f.startsWith("part-")).length;
    return NextResponse.json({ parts, chunkSize: CHUNK });
  }

  if (pathname.endsWith("/cancel")) {
    rmSync(path.join(UPLOAD_TMP, String(body.uploadId || "")), { recursive: true, force: true });
    return NextResponse.json({ ok: true });
  }

  if (pathname.endsWith("/finish")) {
    const dir = path.join(UPLOAD_TMP, String(body.uploadId || ""));
    if (!existsSync(dir)) return NextResponse.json({ error: "unknown upload" }, { status: 404 });
    const meta = JSON.parse(readFileSync(path.join(dir, "meta.json"), "utf8"));
    const parts = readdirSync(dir).filter((f) => f.startsWith("part-")).sort(
      (a, b) => parseInt(a.split("-")[1]) - parseInt(b.split("-")[1]));
    const expected = Math.max(1, Math.ceil(meta.size / CHUNK));
    if (parts.length !== expected) {
      return NextResponse.json(
        { error: `Incomplete upload: received ${parts.length}/${expected} chunks. Resume to finish.`, incomplete: true, received: parts.length, expected },
        { status: 409 });
    }
    // assemble
    const finalName = `${Date.now().toString(36)}-${meta.name}`;
    const finalPath = path.join(UPLOAD_TMP, finalName);
    const { createHash } = await import("crypto");
    const hash = createHash("sha256");
    const ws = (await import("fs")).createWriteStream(finalPath);
    for (const part of parts) {
      const buf = readFileSync(path.join(dir, part));
      hash.update(buf);
      ws.write(buf);
    }
    await new Promise<void>((resolve) => ws.end(() => resolve()));
    const sha256 = hash.digest("hex");
    const written = (await import("fs")).statSync(finalPath).size;
    // duplicate detection against existing project media
    const dup = await engineJson("/engine/projects");
    const projects = (dup.projects as Array<{ sha256?: string; id: string; title: string }>) || [];
    const existing = projects.find((p) => p.sha256 === sha256);
    // probe with ffprobe via engine inspect
    const probeRes = await fetch("http://127.0.0.1:8765/engine/media/inspect", {
      method: "POST",
      headers: { "X-Engine-Secret": engineSecret(), "Content-Type": "application/json" },
      body: JSON.stringify({ path: finalPath }),
    });
    if (!probeRes.ok) {
      rmSync(finalPath, { force: true });
      rmSync(dir, { recursive: true, force: true });
      const err = await probeRes.json().catch(() => ({ error: "probe failed" }));
      return NextResponse.json(
        { error: `Media validation failed: ${(err as { error?: string }).error || "corrupt or unsupported file"}` },
        { status: 415 });
    }
    const info = (await probeRes.json()) as {
      has_audio: boolean; duration: number; width: number | null; height: number | null;
      video_codec: string | null; audio_codec: string | null; sample_rate: number | null;
    };
    if (!info.has_audio) {
      rmSync(finalPath, { force: true });
      rmSync(dir, { recursive: true, force: true });
      return NextResponse.json({ error: "File has no audio stream — VOXBRIDGE needs speech to translate." },
        { status: 415 });
    }
    rmSync(dir, { recursive: true, force: true });
    if (existing) {
      rmSync(finalPath, { force: true });
      return NextResponse.json({
        duplicate: true, project_id: existing.id, title: existing.title,
        message: "This exact file was already uploaded (checksum match).",
      });
    }
    return NextResponse.json({
      ok: true, path: finalPath, filename: meta.name, kind: meta.kind,
      size_bytes: written, sha256, info,
    });
  }
  return NextResponse.json({ error: "unknown endpoint" }, { status: 404 });
}

export async function PUT(req: NextRequest) {
  const url = new URL(req.url);
  const uploadId = url.searchParams.get("uploadId") || "";
  const index = parseInt(url.searchParams.get("index") || "0");
  const dir = path.join(UPLOAD_TMP, uploadId);
  if (!existsSync(dir)) return NextResponse.json({ error: "unknown upload" }, { status: 404 });
  const buf = Buffer.from(await req.arrayBuffer());
  writeFileSync(path.join(dir, `part-${index}`), buf);
  return NextResponse.json({ ok: true, received: buf.length, index });
}

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const uploadId = url.searchParams.get("uploadId");
  if (!uploadId) return NextResponse.json({ error: "uploadId required" }, { status: 400 });
  const dir = path.join(UPLOAD_TMP, uploadId);
  if (!existsSync(dir)) return NextResponse.json({ error: "unknown upload" }, { status: 404 });
  const parts = readdirSync(dir).filter((f) => f.startsWith("part-")).length;
  return NextResponse.json({ parts, chunkSize: CHUNK });
}
