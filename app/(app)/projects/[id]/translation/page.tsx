"use client";
// Translation Workspace: source text beside translation, inline edit, approve,
// warnings, per-line regenerate, low-confidence flags.
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Badge, Card, Empty, PageHeader, Toast, useToast } from "@/components/ui";
import { api, usePoll, type Capabilities } from "@/lib/client";

type Seg = { idx: number; start: number; end: number; speaker: string; text: string; confidence: number };
type Trans = {
  idx: number; text: string; status: string; warnings: string[];
  provider: string | null; model: string | null; source: string | null;
  start: number | null; end: number | null; speaker: string | null;
};

export default function TranslationWorkspacePage() {
  const { id } = useParams<{ id: string }>();
  const { data: proj, refresh: refreshProj } = usePoll<{
    project: { title: string; src_lang: string; target_langs: string[]; status: string };
  }>(`/engine/projects/${id}`, 3000);
  const { data: caps } = usePoll<Capabilities>("/engine/capabilities", 60000);
  const { toast, show } = useToast();
  const [lang, setLang] = useState<string>("");
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [busyIdx, setBusyIdx] = useState<number | null>(null);
  const [filter, setFilter] = useState("all");

  const { data: segs, refresh: refreshSegs } = usePoll<{ segments: Seg[] }>(`/engine/projects/${id}/segments`, 5000);
  const { data: trans, refresh: refreshTrans } = usePoll<{ translations: Trans[] }>(
    lang ? `/engine/projects/${id}/translations?lang=${lang}` : "/engine/projects/x", 3000, !!lang);

  useEffect(() => {
    const targets = proj?.project.target_langs || [];
    if (targets.length && !targets.includes(lang)) setLang(targets[0]);
  }, [proj, lang]);

  const languages = caps?.languages || {};
  const rows = useMemo(() => {
    const tmap = new Map((trans?.translations || []).map((t) => [t.idx, t]));
    return (segs?.segments || []).map((s) => ({ seg: s, tr: tmap.get(s.idx) }));
  }, [segs, trans]);

  const shown = rows.filter(({ tr }) => {
    if (filter === "warn") return tr?.warnings?.length;
    if (filter === "pending") return !tr || !tr.text;
    if (filter === "approved") return tr?.status === "approved";
    return true;
  });
  const counts = {
    total: rows.length,
    pending: rows.filter(({ tr }) => !tr || !tr.text).length,
    warn: rows.filter(({ tr }) => tr?.warnings?.length).length,
    approved: rows.filter(({ tr }) => tr?.status === "approved").length,
  };

  async function saveEdit(idx: number, approve: boolean) {
    const text = edits[idx];
    if (text === undefined) return;
    setBusyIdx(idx);
    try {
      await api(`/engine/projects/${id}/translations`, {
        method: "PUT", body: JSON.stringify({ lang, idx, text, status: approve ? "approved" : "translated" }),
      });
      setEdits((prev) => { const n = { ...prev }; delete n[idx]; return n; });
      await refreshTrans();
      show(approve ? "Saved and approved." : "Saved.");
    } catch (e) {
      show((e as Error).message, "bad");
    } finally {
      setBusyIdx(null);
    }
  }

  async function approveAll() {
    await api(`/engine/projects/${id}/approve-all`, { method: "POST", body: JSON.stringify({ lang }) });
    await refreshTrans();
    show(`All ${lang} lines approved.`);
  }

  async function regenerate(idx: number) {
    setBusyIdx(idx);
    try {
      await api(`/engine/projects/${id}/regenerate`, {
        method: "POST", body: JSON.stringify({ lang, idx }),
      });
      show("Speech regenerated for this line with the new text.");
    } catch (e) {
      show((e as Error).message, "bad");
    } finally {
      setBusyIdx(null);
    }
  }

  async function resumeTask() {
    try {
      const d = await api<{ tasks: { id: string }[] }>(`/engine/projects/${id}`);
      const taskId = d.tasks[0]?.id;
      if (!taskId) throw new Error("no task");
      await api(`/engine/tasks/${taskId}/resume`, { method: "POST", body: JSON.stringify({}) });
      show("Pipeline resumed.");
      refreshProj();
    } catch (e) {
      show((e as Error).message, "bad");
    }
  }

  if (!proj) return <Card><div className="animate-pulse h-4 w-1/3 bg-white/10 rounded" /></Card>;
  if (!segs?.segments?.length) {
    return (
      <div>
        <PageHeader title="Translation Workspace" subtitle={proj.project.title} />
        <Empty icon="✎" title="No transcript yet"
          hint="Run the pipeline first — transcription must complete before lines appear here."
          action={<Link href={`/projects/${id}`} className="vx-btn vx-btn-primary">Project pipeline</Link>} />
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Translation Workspace"
        subtitle={`${proj.project.title} — ${proj.project.src_lang} → ${lang}. AI output always needs your review; nothing here is guaranteed error-free.`}
        right={
          <>
            <select className="vx-select w-40" value={lang} onChange={(e) => setLang(e.target.value)}>
              {proj.project.target_langs.map((t) => (
                <option key={t} value={t}>{languages[t]?.name || t} · {languages[t]?.native || t}</option>
              ))}
            </select>
            <button className="vx-btn vx-btn-ghost" onClick={approveAll}>Approve all</button>
            <button className="vx-btn vx-btn-primary" onClick={resumeTask}>Resume pipeline</button>
          </>
        }
      />
      <div className="flex gap-2 mb-4">
        {(["all", "pending", "warn", "approved"] as const).map((f) => (
          <button key={f} onClick={() => setFilter(f)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${filter === f ? "border-violet-500 bg-violet-500/15" : "border-white/10 text-[--color-mist]"}`}>
            {f} ({counts[f === "all" ? "total" : f]})
          </button>
        ))}
      </div>

      <div className="space-y-3">
        {shown.map(({ seg, tr }) => {
          const editing = edits[seg.idx] !== undefined;
          const value = editing ? edits[seg.idx] : tr?.text || "";
          return (
            <Card key={seg.idx} className="p-4">
              <div className="flex items-center gap-2 mb-2 text-xs text-[--color-mist] flex-wrap">
                <span className="font-mono">#{seg.idx + 1}</span>
                <span>{seg.start.toFixed(2)}s – {seg.end.toFixed(2)}s</span>
                <Badge tone="mute">{seg.speaker}</Badge>
                {seg.confidence < 0.75 && <Badge tone="warn">low ASR confidence {(seg.confidence * 100).toFixed(0)}%</Badge>}
                {tr?.provider && <Badge tone="blue">{tr.provider}</Badge>}
                {tr?.warnings?.map((w, i) => <Badge key={i} tone="bad">{w}</Badge>)}
                {tr?.status === "approved" && <Badge tone="good">approved</Badge>}
                <span className="flex-1" />
                {tr && tr.text && (
                  <button className="hover:text-red-300" title="A/B compare original vs generated speech"
                    onClick={async () => {
                      const d = await api<{ original: string | null; generated: string | null }>(
                        `/engine/projects/${id}/ab/${lang}/${seg.idx}`);
                      if (d.original) new Audio(`/api/media/${id}/ab_${lang}_${seg.idx}_orig.wav`).play();
                      if (d.generated) setTimeout(() => new Audio(`/api/media/${id}/${d.generated}`).play(), 1200);
                    }}>A/B</button>
                )}
                {tr && tr.text && (
                  <button className={`hover:text-violet-300 ${busyIdx === seg.idx ? "opacity-50" : ""}`}
                    onClick={() => regenerate(seg.idx)} title="Regenerate speech for this line">
                    {busyIdx === seg.idx ? "…" : "↻ speech"}
                  </button>
                )}
              </div>
              <div className="grid md:grid-cols-2 gap-3">
                <div className="text-sm text-[--color-frost] bg-black/20 rounded-lg p-3 border border-white/5">
                  <div className="text-[10px] uppercase tracking-wider text-[--color-mist] mb-1">Original ({proj.project.src_lang})</div>
                  {seg.text}
                </div>
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-[--color-mist] mb-1">Translation ({lang})</div>
                  <textarea className="vx-textarea" rows={2}
                    value={value}
                    onChange={(e) => setEdits((prev) => ({ ...prev, [seg.idx]: e.target.value }))}
                    placeholder="Translation appears here after the translate stage completes…"
                    style={{ background: editing ? "rgba(139,92,246,.08)" : undefined }} />
                  <div className="flex gap-2 mt-2">
                    <button className="vx-btn vx-btn-ghost text-xs px-3 py-1.5" disabled={busyIdx === seg.idx}
                      onClick={() => saveEdit(seg.idx, false)}>Save</button>
                    <button className="vx-btn vx-btn-primary text-xs px-3 py-1.5" disabled={busyIdx === seg.idx}
                      onClick={() => saveEdit(seg.idx, true)}>Save & approve</button>
                    <button className="vx-btn vx-btn-ghost text-xs px-3 py-1.5" onClick={() => refreshTrans()}>↻</button>
                  </div>
                </div>
              </div>
            </Card>
          );
        })}
      </div>
      {toast && <div className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl text-sm border backdrop-blur-xl ${toast.tone === "bad" ? "bg-red-950/80 border-red-500/40 text-red-200" : "bg-emerald-950/80 border-emerald-500/40 text-emerald-200"}`}>{toast.msg}</div>}
    </div>
  );
}
