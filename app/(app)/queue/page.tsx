"use client";
// Processing Queue: live task control — pause/resume/cancel/retry/reprocess/delete.
import { useState } from "react";
import Link from "next/link";
import { Badge, Card, Empty, PageHeader, Progress, Thumb, Toast, useToast, Confirm } from "@/components/ui";
import { api, fmtDuration, STATUS_BADGE, usePoll, useEvents, type Project } from "@/lib/client";

type Detail = {
  project: Project;
  stages: { stage: string; state: string; progress: number; error: string | null; attempts: number }[];
  tasks: { id: string; state: string; stage: string | null; progress: number; error: string | null }[];
};

export default function QueuePage() {
  const { data, refresh } = usePoll<{ projects: Project[] }>("/engine/projects", 2000);
  const events = useEvents();
  const { toast, show } = useToast();
  const [delTarget, setDelTarget] = useState<Project | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const projects = (data?.projects || []).filter((p) =>
    ["queued", "processing", "paused", "failed", "cancelled"].includes(p.status));

  async function act(pid: string, action: string, label: string) {
    setBusyId(pid + action);
    try {
      if (action === "reset") {
        await api(`/engine/projects/${pid}/reset`, { method: "POST", body: JSON.stringify({}) });
      } else {
        // latest task for the project
        const d = await api<Detail>(`/engine/projects/${pid}`);
        const task = d.tasks?.[0];
        if (!task) throw new Error("no task for this project");
        await api(`/engine/tasks/${task.id}/${action}`, { method: "POST", body: JSON.stringify({}) });
      }
      show(label);
      await refresh();
    } catch (e) {
      show((e as Error).message, "bad");
    } finally {
      setBusyId(null);
    }
  }

  async function retryFailedStage(pid: string) {
    setBusyId(pid + "retry");
    try {
      const d = await api<Detail>(`/engine/projects/${pid}`);
      const failedStage = d.stages.find((s) => s.state === "failed");
      if (!failedStage) throw new Error("no failed stage");
      await api(`/engine/projects/${pid}/retry`, {
        method: "POST", body: JSON.stringify({ stage: failedStage.stage }),
      });
      show(`Reprocessing stage “${failedStage.stage}” — upstream results preserved.`);
      await refresh();
    } catch (e) {
      show((e as Error).message, "bad");
    } finally {
      setBusyId(null);
    }
  }

  async function remove(p: Project) {
    await api(`/engine/projects/${p.id}`, { method: "DELETE" });
    setDelTarget(null);
    show("Project deleted.");
  }

  const liveEvents = events.slice(0, 6);

  return (
    <div>
      <PageHeader title="Processing Queue" subtitle="Every task with live stage, percentage, elapsed state and controls." />
      {projects.length === 0 ? (
        <Empty icon="≡" title="Queue is empty" hint="Start a project from the dashboard or the New Project wizard."
          action={<Link href="/projects/new" className="vx-btn vx-btn-primary">New project</Link>} />
      ) : (
        <div className="space-y-4">
          {projects.map((p) => (
            <QueueCard key={p.id} pid={p.id} busy={busyId === p.id}
              onAct={act} onRetry={retryFailedStage} onDelete={() => setDelTarget(p)} />
          ))}
        </div>
      )}
      {liveEvents.length > 0 && (
        <Card className="mt-6">
          <h2 className="font-semibold mb-3">Live engine events</h2>
          <div className="space-y-1.5 text-xs font-mono">
            {liveEvents.map((e) => (
              <div key={e.id} className="flex gap-2">
                <span className={e.level === "error" ? "text-red-300" : e.level === "warn" ? "text-amber-300" : "text-emerald-300"}>
                  {e.level}
                </span>
                <span className="text-[--color-mist]">{new Date(e.ts * 1000).toLocaleTimeString()}</span>
                <span className="truncate">{e.message}</span>
              </div>
            ))}
          </div>
        </Card>
      )}
      <Confirm open={!!delTarget} danger title="Delete project?"
        body="Removes all media, intermediates and exports permanently."
        onCancel={() => setDelTarget(null)} onConfirm={() => delTarget && remove(delTarget)} />
      {toast && <div className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl text-sm border backdrop-blur-xl ${toast.tone === "bad" ? "bg-red-950/80 border-red-500/40 text-red-200" : "bg-emerald-950/80 border-emerald-500/40 text-emerald-200"}`}>{toast.msg}</div>}
    </div>
  );
}

function QueueCard({ pid, busy, onAct, onRetry, onDelete }: {
  pid: string; busy: boolean;
  onAct: (pid: string, action: string, label: string) => void;
  onRetry: (pid: string) => void;
  onDelete: () => void;
}) {
  const { data } = usePoll<Detail>(`/engine/projects/${pid}`, 1500);
  if (!data) return <Card><Progress value={0.2} /></Card>;
  const { project: p, stages, tasks } = data;
  const task = tasks[0];
  const doneStages = stages.filter((s) => s.state === "done").length;
  const failed = stages.find((s) => s.state === "failed");
  const overall = stages.length ? doneStages / stages.length : 0;

  return (
    <Card>
      <div className="flex items-start gap-4">
        <Thumb pid={p.id} path={p.thumb_path} kind={p.media_kind} className="w-28 h-16 rounded-lg overflow-hidden shrink-0" />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <Link href={`/projects/${p.id}`} className="font-semibold hover:underline">{p.title}</Link>
            <span className={STATUS_BADGE[p.status] || "vx-badge vx-badge-mute"}>{p.status}</span>
            <span className="text-xs text-[--color-mist]">
              {p.src_lang || "?"} → {p.target_langs.join(", ") || "—"} · {fmtDuration(p.duration)}
            </span>
          </div>
          <div className="mt-2 flex items-center gap-3">
            <div className="flex-1"><Progress value={overall} /></div>
            <span className="text-xs text-[--color-mist] shrink-0">
              {doneStages}/{stages.length} stages · current: {task?.stage || "—"}
            </span>
          </div>
          {failed?.error && (
            <div className="mt-2 text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2 max-h-24 overflow-y-auto vx-scroll">
              <b>{failed.stage} failed</b> (attempt {failed.attempts}): {failed.error}
            </div>
          )}
          {task?.state === "paused" && task.error && (
            <div className="mt-2 text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">{task.error}</div>
          )}
          <div className="mt-3 flex flex-wrap gap-1.5">
            {task?.state === "running" && (
              <button className="vx-btn vx-btn-ghost text-xs" disabled={busy}
                onClick={() => onAct(p.id, "pause", "Paused after the current stage.")}>Pause</button>
            )}
            {(p.status === "paused" || task?.state === "paused" || p.status === "cancelled") && (
              <button className="vx-btn vx-btn-primary text-xs" disabled={busy}
                onClick={() => onAct(p.id, "resume", "Task resumed.")}>Resume</button>
            )}
            {["queued", "processing", "paused"].includes(p.status) && (
              <button className="vx-btn vx-btn-danger text-xs" disabled={busy}
                onClick={() => onAct(p.id, "cancel", "Cancel requested — the current stage stops safely.")}>Cancel</button>
            )}
            {p.status === "failed" && failed && (
              <button className="vx-btn vx-btn-primary text-xs" disabled={busy}
                onClick={() => onRetry(p.id)}>Reprocess “{failed.stage}”</button>
            )}
            {(p.status === "done" || p.status === "failed") && (
              <button className="vx-btn vx-btn-ghost text-xs" disabled={busy}
                onClick={() => onAct(p.id, "reset", "Full reprocess queued.")}>Reprocess all</button>
            )}
            <Link href={`/projects/${p.id}`} className="vx-btn vx-btn-ghost text-xs">Details</Link>
            <button className="vx-btn vx-btn-danger text-xs" disabled={busy} onClick={onDelete}>Delete</button>
          </div>
          <div className="mt-3 flex flex-wrap gap-1">
            {stages.map((s) => (
              <span key={s.stage} title={`${s.stage}: ${s.state} (${Math.round(s.progress * 100)}%)${s.error ? " — " + s.error.slice(0, 80) : ""}`}
                className={`px-2 py-0.5 rounded-md text-[10px] font-medium ${
                  s.state === "done" ? "bg-emerald-500/15 text-emerald-300" :
                  s.state === "running" ? "bg-violet-500/25 text-violet-200" :
                  s.state === "failed" ? "bg-red-500/20 text-red-300" : "bg-white/5 text-[--color-mist]"}`}>
                {s.stage}
              </span>
            ))}
          </div>
        </div>
      </div>
    </Card>
  );
}
