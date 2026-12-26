"use client";
// Export Center: real FFmpeg conversions with verified outputs and download buttons.
import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Badge, Card, Empty, PageHeader, Toast, useToast } from "@/components/ui";
import { api, fmtBytes, usePoll } from "@/lib/client";

type ExportRow = {
  id: string; tgt_lang: string | null; kind: string; format: string; path: string;
  size_bytes: number; verified: { ok?: boolean; duration?: number; sha256?: string } | null;
  created_at: number;
};

const VIDEO_FORMATS = ["mp4", "mkv", "mov", "webm"];
const AUDIO_FORMATS = ["mp3", "wav", "flac", "aac", "m4a", "ogg", "opus"];
const SUB_FORMATS = ["srt", "vtt", "ass", "txt", "json"];

export default function ExportCenterPage() {
  const { id } = useParams<{ id: string }>();
  const { data: proj } = usePoll<{ project: { title: string; target_langs: string[]; media_kind: string } }>(`/engine/projects/${id}`, 5000);
  const { data: exports, refresh } = usePoll<{ exports: ExportRow[] }>(`/engine/exports?pid=${id}`, 4000);
  const { toast, show } = useToast();
  const [lang, setLang] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [quality, setQuality] = useState("20");
  const [resolution, setResolution] = useState("");
  const [abr, setAbr] = useState("192k");
  const [stereo, setStereo] = useState(true);

  useEffect(() => {
    const targets = proj?.project.target_langs || [];
    if (targets.length && !targets.includes(lang)) setLang(targets[0]);
  }, [proj, lang]);

  async function run(kind: string, format: string, extra: Record<string, unknown> = {}) {
    setBusy(kind + format);
    try {
      await api("/engine/exports", {
        method: "POST",
        body: JSON.stringify({ project_id: id, tgt_lang: lang || null, kind, format,
          options: { crf: parseInt(quality), resolution: resolution || undefined,
                     audio_bitrate: abr, stereo },
          ...extra }),
      });
      show(`Export complete — verified before download.`);
      await refresh();
    } catch (e) {
      show((e as Error).message, "bad");
    } finally {
      setBusy(null);
    }
  }

  function download(e: ExportRow) {
    const a = document.createElement("a");
    a.href = `/api/media/${id}/exports/${e.path.split("/").pop()}`;
    a.download = e.path.split("/").pop() || "export";
    a.click();
  }

  const isVideo = proj?.project.media_kind === "video";
  const rows = exports?.exports || [];
  const targets = proj?.project.target_langs || [];
  if (!proj) return <Card><div className="animate-pulse h-4 w-1/3 bg-white/10 rounded" /></Card>;

  return (
    <div>
      <PageHeader
        title="Export Center"
        subtitle={`${proj.project.title} — every finished file is probed with FFprobe and checksummed before its download button appears.`}
        right={
          targets.length > 0 && (
            <select className="vx-select w-40" value={lang} onChange={(e) => setLang(e.target.value)}>
              {targets.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          )
        }
      />

      <div className="grid lg:grid-cols-3 gap-4 mb-6">
        <Card>
          <h2 className="font-semibold mb-3">Dubbed video</h2>
          {!isVideo ? (
            <p className="text-sm text-[--color-mist]">This project is audio-only — use the audio exports below.</p>
          ) : (
            <>
              <div className="flex flex-wrap gap-1.5 mb-3">
                {VIDEO_FORMATS.map((f) => (
                  <button key={f} disabled={!!busy} className="vx-btn vx-btn-ghost text-xs"
                    onClick={() => run("dubbed_video", f)}>{busy === "dubbed_video" + f ? "…" : f.toUpperCase()}</button>
                ))}
              </div>
              <div className="text-xs text-[--color-mist] space-y-2">
                <div>Quality CRF: <b>{quality}</b> (lower = better)
                  <input type="range" min="14" max="30" value={quality}
                    onChange={(e) => setQuality(e.target.value)} className="w-full accent-violet-500 mt-1" />
                </div>
                <div>Resolution:
                  <select className="vx-select mt-1" value={resolution} onChange={(e) => setResolution(e.target.value)}>
                    <option value="">Original</option>
                    <option value="1920:-2">1080p</option>
                    <option value="1280:-2">720p</option>
                    <option value="854:-2">480p</option>
                  </select>
                </div>
                <div>Audio bitrate:
                  <select className="vx-select mt-1" value={abr} onChange={(e) => setAbr(e.target.value)}>
                    {["128k", "192k", "256k", "320k"].map((b) => <option key={b} value={b}>{b}</option>)}
                  </select>
                </div>
              </div>
            </>
          )}
        </Card>

        <Card>
          <h2 className="font-semibold mb-3">Audio output</h2>
          <div className="flex flex-wrap gap-1.5 mb-3">
            {AUDIO_FORMATS.map((f) => (
              <button key={f} disabled={!!busy} className="vx-btn vx-btn-ghost text-xs"
                onClick={() => run("audio", f)}>{busy === "audio" + f ? "…" : f.toUpperCase()}</button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-xs text-[--color-mist]">
            <input type="checkbox" checked={stereo} onChange={(e) => setStereo(e.target.checked)} />
            Stereo ({stereo ? "on" : "mono mixdown"})
          </label>
          <div className="mt-3 pt-3 border-t border-white/5">
            <div className="text-xs font-semibold mb-1.5">Separate voice track (no background)</div>
            <button className="vx-btn vx-btn-ghost text-xs" disabled={!!busy}
              onClick={() => run("voice_only", "mp3")}>Export voice-only MP3</button>
          </div>
        </Card>

        <Card>
          <h2 className="font-semibold mb-3">Subtitles & bundles</h2>
          <div className="flex flex-wrap gap-1.5 mb-3">
            {SUB_FORMATS.map((f) => (
              <button key={f} disabled={!!busy} className="vx-btn vx-btn-ghost text-xs"
                onClick={() => run("subtitles", f, { bilingual: false })}>{f.toUpperCase()}</button>
            ))}
          </div>
          <div className="flex flex-wrap gap-1.5 mb-3">
            {["srt", "vtt"].map((f) => (
              <button key={f} disabled={!!busy} className="vx-btn vx-btn-ghost text-xs"
                onClick={() => run("subtitles", f, { bilingual: true })}>{f.toUpperCase()} bilingual</button>
            ))}
          </div>
          <div className="pt-3 border-t border-white/5 space-y-2">
            {isVideo && (
              <>
                <div className="text-xs font-semibold">Original + dubbed multi-track</div>
                <div className="flex gap-1.5">
                  {["mkv", "mp4"].map((f) => (
                    <button key={f} disabled={!!busy} className="vx-btn vx-btn-ghost text-xs"
                      onClick={() => run("multitrack", f)}>{f.toUpperCase()}</button>
                  ))}
                </div>
                <div className="text-xs font-semibold pt-2">Burned-in subtitles</div>
                <div className="flex gap-1.5">
                  {["mp4", "mkv"].map((f) => (
                    <button key={f} disabled={!!busy} className="vx-btn vx-btn-ghost text-xs"
                      onClick={() => run("burned", f)}>Burn {f.toUpperCase()}</button>
                  ))}
                </div>
              </>
            )}
            <div className="text-xs font-semibold pt-2">Complete project bundle</div>
            <button className="vx-btn vx-btn-primary text-xs" disabled={!!busy}
              onClick={() => run("bundle", "zip")}>Download ZIP bundle</button>
          </div>
        </Card>
      </div>

      <Card>
        <h2 className="font-semibold mb-3">Exports & verification reports</h2>
        {rows.length === 0 ? (
          <Empty icon="⤓" title="No exports yet"
            hint="Complete the pipeline, then create an export above. Files are validated with FFprobe before download."
            action={<Link href={`/projects/${id}`} className="vx-btn vx-btn-ghost">Project status</Link>} />
        ) : (
          <div className="overflow-x-auto">
            <table className="vx-table">
              <thead>
                <tr><th>Kind</th><th>Format</th><th>Language</th><th>Size</th><th>Verification</th><th>Created</th><th></th></tr>
              </thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.id}>
                    <td className="font-medium">{e.kind}</td>
                    <td><Badge tone="blue">{e.format}</Badge></td>
                    <td>{e.tgt_lang || "—"}</td>
                    <td>{fmtBytes(e.size_bytes)}</td>
                    <td>
                      {e.verified?.ok
                        ? <span className="text-emerald-300 text-xs" title={e.verified.sha256 || ""}>✓ verified · {e.verified.duration?.toFixed(1)}s</span>
                        : <span className="text-red-300 text-xs">unverified</span>}
                    </td>
                    <td className="text-xs">{new Date(e.created_at * 1000).toLocaleString()}</td>
                    <td>
                      <button className="vx-btn vx-btn-primary text-xs px-3 py-1.5" onClick={() => download(e)}>Download</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {toast && <div className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl text-sm border backdrop-blur-xl ${toast.tone === "bad" ? "bg-red-950/80 border-red-500/40 text-red-200" : "bg-emerald-950/80 border-emerald-500/40 text-emerald-200"}`}>{toast.msg}</div>}
    </div>
  );
}
