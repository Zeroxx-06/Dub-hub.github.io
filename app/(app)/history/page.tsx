"use client";
// Project History: search, filter, favourites, archive of finished work.
import { useMemo, useState } from "react";
import Link from "next/link";
import { Badge, Card, Empty, PageHeader, Thumb, Toast, useToast, Confirm } from "@/components/ui";
import { fmtBytes, fmtDuration, STATUS_BADGE, usePoll, api, type Project } from "@/lib/client";

export default function HistoryPage() {
  const { data, refresh } = usePoll<{ projects: Project[] }>("/engine/projects", 4000);
  const { toast, show } = useToast();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("all");
  const [favsOnly, setFavsOnly] = useState(false);
  const [delTarget, setDelTarget] = useState<Project | null>(null);

  const projects = useMemo(() => {
    let list = data?.projects || [];
    if (status !== "all") list = list.filter((p) => p.status === status);
    if (favsOnly) list = list.filter((p) => p.favorite);
    if (q.trim()) {
      const needle = q.toLowerCase();
      list = list.filter((p) =>
        p.title.toLowerCase().includes(needle) || p.filename.toLowerCase().includes(needle) ||
        (p.src_lang || "").includes(needle) || p.target_langs.join(",").includes(needle));
    }
    return list;
  }, [data, q, status, favsOnly]);

  async function fav(p: Project) {
    await api(`/engine/projects/${p.id}/favorite`, { method: "POST", body: JSON.stringify({}) });
    refresh();
  }
  async function remove(p: Project) {
    await api(`/engine/projects/${p.id}`, { method: "DELETE" });
    setDelTarget(null);
    show("Project deleted from history.");
  }

  return (
    <div>
      <PageHeader title="Project History" subtitle="Everything you have processed — searchable and filterable." />
      <Card className="mb-5">
        <div className="flex flex-wrap gap-3 items-center">
          <input className="vx-input flex-1 min-w-52" placeholder="Search title, filename, language…"
            value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="vx-select w-44" value={status} onChange={(e) => setStatus(e.target.value)}>
            {["all", "done", "failed", "processing", "paused", "cancelled", "created"].map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
          <label className="flex items-center gap-2 text-sm cursor-pointer">
            <input type="checkbox" checked={favsOnly} onChange={(e) => setFavsOnly(e.target.checked)} />
            Favourites only
          </label>
        </div>
      </Card>

      {projects.length === 0 ? (
        <Empty icon="◫" title="Nothing matches" hint="Adjust the filters, or process a new project." />
      ) : (
        <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
          {projects.map((p) => (
            <Card key={p.id} className="p-0 overflow-hidden">
              <Link href={`/projects/${p.id}`} className="block">
                <Thumb pid={p.id} path={p.thumb_path} kind={p.media_kind} className="w-full h-36" />
              </Link>
              <div className="p-4">
                <div className="flex items-start justify-between gap-2">
                  <Link href={`/projects/${p.id}`} className="font-semibold text-sm hover:underline truncate">{p.title}</Link>
                  <button onClick={() => fav(p)} className={`text-lg leading-none ${p.favorite ? "text-amber-300" : "text-[--color-mist]/40 hover:text-amber-300"}`} title="Favourite">
                    {p.favorite ? "★" : "☆"}
                  </button>
                </div>
                <div className="text-xs text-[--color-mist] mt-1">
                  {new Date(p.created_at * 1000).toLocaleDateString()} · {fmtDuration(p.duration)} · {fmtBytes(p.size_bytes)}
                </div>
                <div className="flex items-center gap-2 mt-2 flex-wrap">
                  <span className={STATUS_BADGE[p.status] || "vx-badge vx-badge-mute"}>{p.status}</span>
                  <Badge tone="blue">{p.src_lang || "?"} → {p.target_langs.join(", ") || "—"}</Badge>
                </div>
                <div className="flex gap-2 mt-3">
                  <Link href={`/projects/${p.id}/export`} className="vx-btn vx-btn-ghost text-xs flex-1">Exports</Link>
                  <button className="vx-btn vx-btn-danger text-xs" onClick={() => setDelTarget(p)}>Delete</button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
      <Confirm open={!!delTarget} danger title="Delete project?"
        body="Removes all media, intermediates and exports permanently."
        onCancel={() => setDelTarget(null)} onConfirm={() => delTarget && remove(delTarget)} />
      {toast && <div className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl text-sm border backdrop-blur-xl ${toast.tone === "bad" ? "bg-red-950/80 border-red-500/40 text-red-200" : "bg-emerald-950/80 border-emerald-500/40 text-emerald-200"}`}>{toast.msg}</div>}
    </div>
  );
}
