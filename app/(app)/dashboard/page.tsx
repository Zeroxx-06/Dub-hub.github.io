"use client";
import Link from "next/link";
import { Badge, Card, Empty, PageHeader, Progress, Stat, Thumb, Waveform, useToast, Confirm } from "@/components/ui";
import { api, fmtBytes, fmtDuration, STATUS_BADGE, usePoll, type Project } from "@/lib/client";
import { useState } from "react";

type SystemInfo = {
  cpu_load: number; mem_total: number; mem_available: number;
  gpu: { present: boolean; note: string };
  storage_used: number; storage_by_dir: Record<string, number>;
};

export default function DashboardPage() {
  const { data: proj } = usePoll<{ projects: Project[] }>("/engine/projects", 4000);
  const { data: sys } = usePoll<SystemInfo>("/engine/system", 5000);
  const { data: caps } = usePoll<{ engines: Record<string, Record<string, unknown>> }>("/engine/capabilities", 30000);
  const { toast, show } = useToast();
  const [delTarget, setDelTarget] = useState<Project | null>(null);

  const projects = proj?.projects || [];
  const active = projects.filter((p) => ["queued", "processing", "paused"].includes(p.status));
  const done = projects.filter((p) => p.status === "done");
  const failed = projects.filter((p) => p.status === "failed");
  const engines = caps?.engines || {};

  async function remove(p: Project) {
    await api(`/engine/projects/${p.id}`, { method: "DELETE" });
    setDelTarget(null);
    show(`Deleted project “${p.title}”.`);
  }
  async function fav(p: Project) {
    await api(`/engine/projects/${p.id}/favorite`, { method: "POST", body: JSON.stringify({}) });
  }

  function engineTone(v: unknown): string {
    return v ? "good" : "mute";
  }

  return (
    <div>
      <PageHeader
        title="Dashboard"
        subtitle="Every Voice. Every Language. — your private studio at a glance."
        right={
          <>
            <Link href="/upload" className="vx-btn vx-btn-ghost">Upload media</Link>
            <Link href="/projects/new" className="vx-btn vx-btn-primary">New project</Link>
          </>
        }
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <Stat label="Active jobs" value={active.length} hint="running, queued or paused" />
        <Stat label="Completed" value={done.length} hint="ready to download" />
        <Stat label="Needs attention" value={failed.length} hint="failed stages can be retried" />
        <Stat label="Storage used" value={fmtBytes(sys?.storage_used)} hint="projects + uploads" />
      </div>

      <div className="grid lg:grid-cols-3 gap-4 mb-6">
        <Card className="lg:col-span-2">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-semibold">Recent projects</h2>
            <Link href="/history" className="text-xs text-[--color-violet-soft] hover:underline">View all →</Link>
          </div>
          {projects.length === 0 ? (
            <Empty icon="🎬" title="No projects yet"
              hint="Drag a video or audio file into the Upload Center and VOXBRIDGE will guide you through transcription, translation, dubbing and export."
              action={<Link href="/upload" className="vx-btn vx-btn-primary">Start with an upload</Link>} />
          ) : (
            <div className="space-y-3">
              {projects.slice(0, 5).map((p) => (
                <Link key={p.id} href={`/projects/${p.id}`}
                  className="flex items-center gap-3 p-2.5 rounded-xl hover:bg-white/5 transition-colors">
                  <Thumb pid={p.id} path={p.thumb_path} kind={p.media_kind}
                    className="w-24 h-14 rounded-lg overflow-hidden shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium text-sm truncate">{p.title}</div>
                    <div className="text-xs text-[--color-mist]">
                      {fmtDuration(p.duration)} · {fmtBytes(p.size_bytes)} · {p.src_lang || "?"}
                      {p.target_langs.length ? ` → ${p.target_langs.join(", ")}` : ""}
                    </div>
                    <div className="mt-1.5"><Badge tone="violet">{p.status}</Badge></div>
                  </div>
                  <div className="flex gap-1">
                    <button title="Favourite" onClick={(e) => { e.preventDefault(); fav(p); }}
                      className={`vx-btn vx-btn-ghost px-2.5 py-1.5 text-sm ${p.favorite ? "" : "opacity-50"}`}>
                      {p.favorite ? "★" : "☆"}
                    </button>
                    <button title="Delete" onClick={(e) => { e.preventDefault(); setDelTarget(p); }}
                      className="vx-btn vx-btn-danger px-2.5 py-1.5 text-sm">✕</button>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </Card>

        <div className="space-y-4">
          <Card>
            <h2 className="font-semibold mb-3">Engine status</h2>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between"><span className="text-[--color-mist]">CPU load</span><span>{sys?.cpu_load ?? "—"}</span></div>
              <div className="flex justify-between">
                <span className="text-[--color-mist]">Memory free</span>
                <span>{sys ? fmtBytes(sys.mem_available) : "—"}</span>
              </div>
              <div className="flex justify-between"><span className="text-[--color-mist]">GPU</span>
                <span className="text-xs">{sys?.gpu.note?.slice(0, 34) || "—"}</span></div>
            </div>
            <div className="mt-4 pt-3 border-t border-white/5 space-y-2">
              {[
                ["FFprobe", true],
                ["Vosk ASR", engines.vosk?.["available"]],
                ["faster-whisper", !!(engines.faster_whisper as { local_models?: string[] } | undefined)?.local_models?.length],
                ["eSpeak voices", engines.espeak?.["available"]],
                ["Piper voices", !!(engines.piper as { voices?: unknown } | undefined)?.voices && Object.keys((engines.piper as { voices?: Record<string, unknown> }).voices || {}).length > 0],
                ["Translation provider", !!(engines.translation as { configured?: boolean } | undefined)?.configured],
              ].map(([name, ok]) => (
                <div key={name as string} className="flex items-center justify-between text-sm">
                  <span className="text-[--color-mist]">{name as string}</span>
                  <Badge tone={engineTone(ok)}>{ok ? "ready" : "off"}</Badge>
                </div>
              ))}
            </div>
          </Card>
          <Card>
            <h2 className="font-semibold mb-3">Latest waveform</h2>
            {projects[0]?.waveform_preview
              ? <Waveform peaks={projects[0].waveform_preview} className="h-20" />
              : <div className="text-sm text-[--color-mist]">Upload a file to see its audio profile.</div>}
            <div className="text-xs text-[--color-mist] mt-2 truncate">{projects[0]?.title || "—"}</div>
          </Card>
        </div>
      </div>

      {active.length > 0 && (
        <Card>
          <h2 className="font-semibold mb-4">Working right now</h2>
          <div className="space-y-4">
            {active.map((p) => (
              <div key={p.id}>
                <div className="flex justify-between text-sm mb-1.5">
                  <span className="truncate">{p.title}</span>
                  <span className="text-[--color-mist]">{p.status}</span>
                </div>
                <Progress value={p.status === "processing" ? 0.5 : 0.1} />
              </div>
            ))}
          </div>
        </Card>
      )}

      <Confirm
        open={!!delTarget} danger
        title="Delete this project?"
        body="This permanently removes the uploaded media, all intermediate files and every export. It cannot be undone."
        onCancel={() => setDelTarget(null)}
        onConfirm={() => delTarget && remove(delTarget)}
      />
      {toast && <div className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl text-sm border backdrop-blur-xl ${toast.tone === "bad" ? "bg-red-950/80 border-red-500/40 text-red-200" : "bg-emerald-950/80 border-emerald-500/40 text-emerald-200"}`}>{toast.msg}</div>}
    </div>
  );
}
