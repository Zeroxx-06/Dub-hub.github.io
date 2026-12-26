// Authenticated private media streaming with HTTP Range support (video seeking).
// Serves ONLY files under storage/projects — never a public static route.
import { NextRequest, NextResponse } from "next/server";
import { createReadStream, existsSync, statSync } from "fs";
import path from "path";
import { PROJECTS_DIR } from "@/lib/auth";

const MIME: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mkv": "video/x-matroska", ".mov": "video/quicktime",
  ".m4a": "audio/mp4", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg",
  ".opus": "audio/ogg", ".flac": "audio/flac",
  ".srt": "text/plain; charset=utf-8", ".vtt": "text/vtt; charset=utf-8",
  ".ass": "text/plain; charset=utf-8", ".txt": "text/plain; charset=utf-8",
  ".json": "application/json", ".zip": "application/zip",
};

export async function GET(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path: parts } = await ctx.params;
  if (parts.length < 2) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  const pid = parts[0];
  if (!/^[a-z0-9]{6,24}$/.test(pid)) {
    return NextResponse.json({ error: "bad project id" }, { status: 400 });
  }
  const rel = parts.slice(1).join("/");
  const pdir = path.join(PROJECTS_DIR, pid);
  const target = path.resolve(pdir, rel);
  if (!target.startsWith(path.resolve(pdir) + path.sep)) {
    return NextResponse.json({ error: "forbidden path" }, { status: 403 });
  }
  if (!existsSync(target) || !statSync(target).isFile()) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  const size = statSync(target).size;
  const mime = MIME[path.extname(target).toLowerCase()] || "application/octet-stream";
  const range = req.headers.get("range");
  const baseHeaders: Record<string, string> = {
    "Content-Type": mime,
    "Cache-Control": "private, max-age=3600",
    "Accept-Ranges": "bytes",
    "X-Robots-Tag": "noindex",
  };
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m && m[1] ? parseInt(m[1]) : 0;
    let end = m && m[2] ? parseInt(m[2]) : size - 1;
    if (isNaN(start) || start < 0) start = 0;
    if (isNaN(end) || end >= size) end = size - 1;
    if (start > end || start >= size) {
      return new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    }
    const stream = createReadStream(target, { start, end });
    return new NextResponse(stream as unknown as ReadableStream, {
      status: 206,
      headers: {
        ...baseHeaders,
        "Content-Range": `bytes ${start}-${end}/${size}`,
        "Content-Length": String(end - start + 1),
      },
    });
  }
  const stream = createReadStream(target);
  return new NextResponse(stream as unknown as ReadableStream, {
    status: 200,
    headers: { ...baseHeaders, "Content-Length": String(size) },
  });
}
