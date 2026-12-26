"use client";
// Project Details: preview, pipeline stages, logs, artifacts, verification report.
import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Badge, Card, PageHeader, Progress, Stat, Thumb, Waveform } from "@/components/ui";
import { api, fmtBytes, fmtDuration, STATUS_BADGE, usePoll } from "@/lib/client";

type Detail = {
  project: {
    id: string; title: string; filename: string; media_kind: string; size_bytes: number;
    duration: number; src_lang: string; target_langs: string[]; thumb_path: string | null;
    waveform: number[] | null; status: string; meta: string; created_at: number;
  };
  stages: { stage: string; state: string; progress: number; error: string | null; attempts: number; artifact: unknown }[];
  tasks: { id: string; state: string; stage: string | null; progress: number; error: string | null; created_at: number; finished_at: number | null }[];
  exports: { id: string; tgt_lang: string | null; kind: string; format: string; size_bytes: number; verified: { ok?: boolean; duration?: number; sha256?: string } | null }[];
};

export default function ProjectDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { data, refresh } = usePoll<Detail>(`/engine/projects/${id}`, 2000);
  const { data: logs } = usePoll<{ logs: { ts: number; level: string; message: string }[] }>(`/engine/projects/${id}/logs`, 3000);
  const { data: artifacts } = usePoll<{ files: { path: string; size: number }[] }>(`/engine/projects/${id}/artifacts`, 5000);
  const { data: verification } = usePoll<{ report: Record<string, unknown> | null }>(`/engine/projects/${id}/verification`, 8000);
  const [elapsed, setElapsed] = useState<number | null>(null);
  const p = data?.project;
  const task = data?.tasks?.[0];

  useEffect(() => {
    if (!task) return;
    const t = setInterval(() => {
      if (task.state === "running" && task.created_at) {
        setElapsed(Date.now() / 1000 - task.created_at);
      }
    }, 1000);
    return () => clearInterval(t);
  }, [task]);

  if (!p) return <Card><Progress value={0.3} /></Card>;
  const doneStages = (data?.stages || []).filter((s) => s.state === "done").length;
  const info = (() => { try { return JSON.parse(p.meta || "{}"); } catch { return {}; } })();

  return (
    <div>
      <PageHeader
        title={p.title}
        subtitle={`${p.media_kind === "video" ? "Video" : "Audio"} · ${p.filename} · ${fmtDuration(p.duration)} · ${fmtBytes(p.size_bytes)}`}
        right={
          <>
            <Link href={`/projects/${p.id}/translation`} className="vx-btn vx-btn-ghost">Translation</Link>
            <Link href={`/projects/${p.id}/voice`} className="vx-btn vx-btn-ghost">Voice Studio</Link>
            <Link href={`/projects/${p.id}/subtitles`} className="vx-btn vx-btn-ghost">Subtitles</Link>
            <Link href={`/projects/${p.id}/export`} className="vx-btn vx-btn-primary">Export Center</Link>
          </>
        }
      />

      <div className="grid lg:grid-cols-3 gap-4 mb-6">
        <Card className="lg:col-span-2">
          <div className="grid md:grid-cols-2 gap-4">
            <div className="space-y-3">
              <Thumb pid={p.id} path={p.thumb_path} kind={p.media_kind} className="w-full rounded-xl h-40" />
              <Waveform peaks={p.waveform?.filter((_, i) => i % 4 === 0) || null} className="h-12" />
              <video
                src={`/api/media/${p.id}/original${p.filename.substring(p.filename.lastIndexOf("."))}`}
                controls className="w-full rounded-xl bg-black/40"
                style={{ display: p.media_kind === "video" ? "block" : "none" }} />
            </div>
            <div className="space-y-2 text-sm">
              <Row k="Status" v={<span className={STATUS_BADGE[p.status]}>{p.status}</span>} />
              <Row k="Source language" v={p.src_lang || "not detected yet"} />
              <Row k="Targets" v={p.target_langs.join(", ") || "—"} />
              <Row k="Video codec" v={info.video_codec || "—"} />
              <Row k="Audio codec" v={`${info.audio_codec || "—"} @ ${info.sample_rate || "—"} Hz`} />
              <Row k="Resolution" v={info.width ? `${info.width}×${info.height}` : "—"} />
              <Row k="Format" v={info.format || "—"} />
              <Row k="Task" v={task ? `${task.state} · stage: ${task.stage || "—"}` : "no task yet"} />
              <Row k="Elapsed" v={elapsed ? `${Math.floor(elapsed / 60)}m ${Math.floor(elapsed % 60)}s` : "—"} />
              {task?.error && (
                <div className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">{task.error}</div>
              )}
            </div>
          </div>
        </Card>
        <div className="space-y-4">
          <Stat label="Pipeline" value={`${doneStages}/${data?.stages.length || 18}`} hint="stages completed" />
          <Card>
            <h2 className="font-semibold mb-2">Processing stages</h2>
            <div className="space-y-1 max-h-72 overflow-y-auto vx-scroll">
              {(data?.stages || []).map((s) => (
                <div key={s.stage} className={`vx-stage vx-stage-${s.state}`}>
                  <span className="w-4 text-center">
                    {s.state === "done" ? "✓" : s.state === "running" ? "◐" : s.state === "failed" ? "✕" : "·"}
                  </span>
                  <span className="flex-1">{s.stage}</span>
                  {s.state === "running" && <span className="text-[10px]">{Math.round(s.progress * 100)}%</span>}
                  {s.attempts > 1 && <span className="text-[10px] opacity-70">×{s.attempts}</span>}
                </div>
              ))}
            </div>
            {data?.stages.find((s) => s.state === "failed")?.error && (
              <div className="mt-3 text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2 max-h-28 overflow-y-auto vx-scroll">
                {(data?.stages.find((s) => s.state === "failed") || { error: "" }).error}
              </div>
            )}
          </Card>
        </div>
      </div>

      <div className="grid lg:grid-cols-2 gap-4">
        <Card>
          <h2 className="font-semibold mb-3">Engine log</h2>
          <div className="space-y-1 text-xs font-mono max-h-64 overflow-y-auto vx-scroll">
            {(logs?.logs || []).slice(-80).map((l, i) => (
              <div key={i} className="flex gap-2">
                <span className={l.level === "error" ? "text-red-300" : l.level === "warn" ? "text-amber-300" : "text-emerald-300"}>{l.level}</span>
                <span className="text-[--color-mist] shrink-0">{new Date(l.ts * 1000).toLocaleTimeString()}</span>
                <span className="break-all">{l.message}</span>
              </div>
            ))}
            {(logs?.logs || []).length === 0 && <div className="text-[--color-mist]">No events yet.</div>}
          </div>
        </Card>
        <Card>
          <h2 className="font-semibold mb-3">Artifacts</h2>
          <div className="text-xs space-y-1 max-h-40 overflow-y-auto vx-scroll">
            {(artifacts?.files || []).map((f) => (
              <div key={f.path} className="flex justify-between">
                <a className="text-[--color-violet-soft] hover:underline truncate"
                  href={`/api/media/${p.id}/${f.path}`}>{f.path}</a>
                <span className="text-[--color-mist]">{fmtBytes(f.size)}</span>
              </div>
            ))}
            {(artifacts?.files || []).length === 0 && <div className="text-[--color-mist]">No artifacts yet.</div>}
          </div>
          {verification?.report && (
            <div className="mt-4 pt-3 border-t border-white/5">
              <h3 className="text-sm font-semibold mb-2 flex items-center gap-2">
                Verification report
                <Badge tone={(verification.report as { ok?: boolean }).ok ? "good" : "bad"}>
                  {(verification.report as { ok?: boolean }).ok ? "verified" : "issues found"}
                </Badge>
              </h3>
              <div className="text-xs font-mono text-[--color-mist] max-h-40 overflow-y-auto vx-scroll">
                <pre className="whitespace-pre-wrap">{JSON.stringify(verification.report, null, 1).slice(0, 1800)}</pre>
              </div>
            </div>
          )}
          <div className="mt-4 flex gap-2">
            <button className="vx-btn vx-btn-ghost text-xs" onClick={() => refresh()}>Refresh</button>
            <Link href="/queue" className="vx-btn vx-btn-ghost text-xs">Open queue controls</Link>
          </div>
        </Card>
      </div>
    </div>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 border-b border-white/5 pb-1.5">
      <span className="text-[--color-mist] shrink-0">{k}</span><span className="text-right">{v}</span>
    </div>
  );
}
