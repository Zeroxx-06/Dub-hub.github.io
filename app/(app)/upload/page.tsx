"use client";
// Upload Center: drag-drop, multi-file, chunked + resumable, cancel, ffprobe inspection.
import { useCallback, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Card, PageHeader, Progress, Toast, useToast } from "@/components/ui";
import { fmtBytes } from "@/lib/client";

type UploadState = {
  id: string; file: File; received: number; size: number;
  status: "waiting" | "uploading" | "finishing" | "done" | "error" | "duplicate" | "cancelled";
  error?: string; result?: UploadResult;
};

type MediaInfo = {
  duration: number; width: number | null; height: number | null;
  video_codec: string | null; audio_codec: string | null; sample_rate: number | null;
  format: string | null;
};

type UploadResult = {
  ok?: boolean; duplicate?: boolean; project_id?: string; title?: string;
  path?: string; filename?: string; kind?: string; size_bytes?: number;
  message?: string; info?: MediaInfo; error?: string;
};

const CHUNK = 4 * 1024 * 1024;

export default function UploadPage() {
  const router = useRouter();
  const [items, setItems] = useState<UploadState[]>([]);
  const [over, setOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelMap = useRef<Record<string, boolean>>({});
  const { toast, show } = useToast();

  const patch = useCallback((id: string, fields: Partial<UploadState>) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...fields } : it)));
  }, []);

  async function uploadOne(state: UploadState) {
    const { file, id } = state;
    try {
      cancelMap.current[id] = false;
      const initRes = await fetch("/api/upload/init", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: file.name, size: file.size }),
      });
      const initData = await initRes.json();
      if (!initRes.ok) { patch(id, { status: "error", error: initData.error }); return; }
      patch(id, { id: initData.uploadId });
      // resume support: ask how much is already there
      const statusRes = await fetch(`/api/upload/status?uploadId=${initData.uploadId}`);
      const statusData = await statusRes.json().catch(() => ({ parts: 0 }));
      let part = statusData.parts || 0;
      const total = Math.ceil(file.size / CHUNK);
      while (part < total) {
        if (cancelMap.current[id]) {
          await fetch("/api/upload/cancel", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ uploadId: initData.uploadId }),
          });
          patch(id, { status: "cancelled" });
          return;
        }
        const start = part * CHUNK;
        const end = Math.min(file.size, start + CHUNK);
        const blob = file.slice(start, end);
        const res = await fetch(`/api/upload/chunk?uploadId=${initData.uploadId}&index=${part}`, {
          method: "PUT", body: blob,
        });
        if (!res.ok) { patch(id, { status: "error", error: "chunk upload failed" }); return; }
        part++;
        patch(id, { status: "uploading", received: end });
      }
      patch(id, { status: "finishing" });
      const finRes = await fetch("/api/upload/finish", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uploadId: initData.uploadId }),
      });
      const finData: UploadResult = await finRes.json();
      if (!finRes.ok) {
        patch(id, { status: "error", error: finData.error || "validation failed" });
        return;
      }
      patch(id, { status: finData.duplicate ? "duplicate" : "done", result: finData });
    } catch (e) {
      patch(id, { status: "error", error: (e as Error).message });
    }
  }

  function addFiles(files: FileList | File[]) {
    const next: UploadState[] = Array.from(files).map((file, i) => ({
      id: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 8)}`,
      file, received: 0, size: file.size, status: "waiting",
    }));
    setItems((prev) => [...prev, ...next]);
    next.forEach((st) => uploadOne(st));
  }

  return (
    <div>
      <PageHeader
        title="Upload Center"
        subtitle="MP4 · MOV · MKV · WebM · AVI · M4V · MP3 · WAV · M4A · AAC · FLAC · OGG · OPUS — validated with FFprobe."
        right={<Link href="/projects/new" className="vx-btn vx-btn-primary">Continue to project setup →</Link>}
      />

      <div
        data-over={over}
        className="vx-dropzone p-10 mb-6 text-center cursor-pointer"
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); addFiles(e.dataTransfer.files); }}
      >
        <input ref={inputRef} type="file" multiple className="hidden" accept="video/*,audio/*"
          onChange={(e) => e.target.files && addFiles(e.target.files)} />
        <div className="text-4xl mb-3">⬆</div>
        <div className="font-semibold mb-1">Drop files here, or click to choose</div>
        <div className="text-sm text-[--color-mist]">
          Multiple files supported · large files upload in 4 MiB chunks and can resume ·
          duplicates detected by checksum
        </div>
      </div>

      {items.length > 0 && (
        <Card>
          <h2 className="font-semibold mb-4">Transfer queue</h2>
          <div className="space-y-4">
            {items.map((it) => {
              const pct = it.size ? Math.min(1, it.received / it.size) : 0;
              return (
                <div key={it.id} className="border border-white/5 rounded-xl p-4">
                  <div className="flex items-center justify-between gap-3 mb-2">
                    <div className="min-w-0">
                      <div className="text-sm font-medium truncate">{it.file.name}</div>
                      <div className="text-xs text-[--color-mist]">
                        {fmtBytes(it.size)} ·{" "}
                        {it.status === "uploading"
                          ? `${fmtBytes(it.received)} / ${fmtBytes(it.size)}`
                          : it.status}
                        {it.result?.info && (
                          <>
                            {" · "}{Math.round(it.result.info.duration)}s
                            {it.result.info.width ? ` · ${it.result.info.width}×${it.result.info.height}` : ""}
                            {it.result.info.video_codec ? ` · ${it.result.info.video_codec}` : ""}
                            {it.result.info.audio_codec ? ` · ${it.result.info.audio_codec}` : ""}
                          </>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {["waiting", "uploading", "finishing"].includes(it.status) && (
                        <button className="vx-btn vx-btn-danger text-xs px-3"
                          onClick={() => { cancelMap.current[it.id] = true; }}>Cancel</button>
                      )}
                      {it.status === "done" && (
                        <button className="vx-btn vx-btn-primary text-xs px-3"
                          onClick={() => router.push("/projects/new")}>New project →</button>
                      )}
                      {(it.status === "error") && (
                        <button className="vx-btn vx-btn-ghost text-xs px-3"
                          onClick={() => { patch(it.id, { status: "waiting", error: undefined }); uploadOne(it); }}>
                          Retry
                        </button>
                      )}
                      <button className="vx-btn vx-btn-ghost text-xs px-3"
                        onClick={() => setItems((prev) => prev.filter((x) => x !== it))}>✕</button>
                    </div>
                  </div>
                  {["uploading", "finishing"].includes(it.status) && <Progress value={it.status === "finishing" ? 1 : pct} />}
                  {it.status === "duplicate" && (
                    <div className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
                      {it.result?.message} It is already in your library.
                    </div>
                  )}
                  {it.status === "error" && (
                    <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">
                      {it.error}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </Card>
      )}

      <Card className="mt-6">
        <h2 className="font-semibold mb-2">How upload validation works</h2>
        <p className="text-sm text-[--color-mist]">
          Every finished transfer is inspected with <span className="font-mono text-xs">ffprobe</span> before
          it enters your library: the container, codecs, duration, resolution and the presence of an
          audio stream are verified, and a SHA-256 checksum is compared against existing projects.
          Files that fail validation are deleted automatically — nothing broken ever reaches the pipeline.
          Uploaded media is stored privately and served only through authenticated routes.
        </p>
      </Card>
      <Toast msg={toast?.msg || null} tone={toast?.tone} />
    </div>
  );
}
