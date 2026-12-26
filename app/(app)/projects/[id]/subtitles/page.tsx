"use client";
// Subtitle Studio: bilingual editing, format downloads, styling for burn-in, sync preview.
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Badge, Card, Empty, PageHeader, Toast, useToast } from "@/components/ui";
import { api, fmtBytes, usePoll, type Capabilities } from "@/lib/client";

type Seg = { idx: number; start: number; end: number; speaker: string; text: string };
type Trans = { idx: number; text: string; status: string; warnings: string[]; source: string | null; start: number | null; end: number | null };

const FORMATS = ["srt", "vtt", "ass", "txt", "json"] as const;

export default function SubtitleEditorPage() {
  const { id } = useParams<{ id: string }>();
  const { data: proj } = usePoll<{ project: { title: string; target_langs: string[]; src_lang: string; media_kind: string } }>(`/engine/projects/${id}`, 5000);
  const { data: caps } = usePoll<Capabilities>("/engine/capabilities", 60000);
  const { toast, show } = useToast();
  const [lang, setLang] = useState("");
  const [mode, setMode] = useState<"translated" | "bilingual" | "original">("bilingual");
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [style, setStyle] = useState({ font: "Noto Sans", size: 44, color: "&H00FFFFFF", outline: 2, margin_v: 40, align: 2 });
  const [artifacts, setArtifacts] = useState<{ files: { path: string; size: number }[] }>({ files: [] });

  const { data: segs, refresh: refreshSegs } = usePoll<{ segments: Seg[] }>(`/engine/projects/${id}/segments`, 6000);
  const { data: trans, refresh: refreshTrans } = usePoll<{ translations: Trans[] }>(
    lang ? `/engine/projects/${id}/translations?lang=${lang}` : "/engine/projects/x", 4000, !!lang);
  const { data: videoMeta } = usePoll<{ project: { thumb_path: string | null } }>(`/engine/projects/${id}`, 10000);

  useEffect(() => {
    const targets = proj?.project.target_langs || [];
    if (targets.length && !targets.includes(lang)) setLang(targets[0]);
  }, [proj, lang]);

  useEffect(() => {
    api<{ files: { path: string; size: number }[] }>(`/engine/projects/${id}/artifacts`)
      .then((d) => setArtifacts(d)).catch(() => {});
  }, [id, trans]);

  const tmap = useMemo(() => new Map((trans?.translations || []).map((t) => [t.idx, t])), [trans]);

  const cues = useMemo(() => {
    return (segs?.segments || []).map((s) => {
      const t = tmap.get(s.idx);
      const tgtText = edits[s.idx] !== undefined ? edits[s.idx] : t?.text || "";
      const display = mode === "original" ? s.text
        : mode === "bilingual" ? (tgtText ? `${s.text}\n${tgtText}` : s.text)
        : tgtText || s.text;
      return { ...s, display, tgtText };
    });
  }, [segs, tmap, mode, edits]);

  function download(path: string) {
    const a = document.createElement("a");
    a.href = `/api/media/${id}/${path}`;
    a.download = path.split("/").pop() || "subtitles";
    a.click();
  }

  async function saveLine(idx: number) {
    const text = edits[idx];
    if (text === undefined) return;
    try {
      await api(`/engine/projects/${id}/translations`, {
        method: "PUT", body: JSON.stringify({ lang, idx, text, status: "approved" }),
      });
      setEdits((prev) => { const n = { ...prev }; delete n[idx]; return n; });
      await refreshTrans();
      show("Subtitle line saved and approved.");
    } catch (e) {
      show((e as Error).message, "bad");
    }
  }

  if (!proj) return <Card><div className="animate-pulse h-4 w-1/3 bg-white/10 rounded" /></Card>;
  if (!segs?.segments?.length) {
    return (
      <div>
        <PageHeader title="Subtitle Studio" subtitle={proj.project.title} />
        <Empty icon="⌗" title="No cues yet"
          hint="Subtitles are generated from the transcript. Run the pipeline first."
          action={<Link href={`/projects/${id}`} className="vx-btn vx-btn-primary">Open project</Link>} />
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Subtitle Studio"
        subtitle={`${proj.project.title} — edit, style and export in SRT · VTT · ASS · TXT · JSON`}
        right={
          <>
            <select className="vx-select w-40" value={lang} onChange={(e) => setLang(e.target.value)}>
              <option value="original-only">Original only</option>
              {proj.project.target_langs.map((t) => (
                <option key={t} value={t}>{caps?.languages[t]?.name || t}</option>
              ))}
            </select>
            <select className="vx-select w-36" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
              <option value="bilingual">Bilingual</option>
              <option value="translated">Translated</option>
              <option value="original">Original</option>
            </select>
          </>
        }
      />

      <div className="grid lg:grid-cols-3 gap-4">
        <Card className="lg:col-span-2">
          <div className="flex items-center gap-3 mb-3 flex-wrap">
            <h2 className="font-semibold">Timeline</h2>
            <span className="text-xs text-[--color-mist]">{cues.length} cues · word-level timestamps preserved</span>
          </div>
          <div className="space-y-2 max-h-[560px] overflow-y-auto vx-scroll pr-1">
            {cues.map((c) => (
              <div key={c.idx} className="flex gap-3 items-start p-2.5 rounded-lg hover:bg-white/5 border border-transparent hover:border-white/10">
                <div className="text-[10px] font-mono text-[--color-mist] w-28 shrink-0 pt-1.5">
                  {c.start.toFixed(2)} → {c.end.toFixed(2)}
                  <div className="mt-1"><Badge tone="mute">{c.speaker}</Badge></div>
                </div>
                <div className="flex-1 min-w-0">
                  {edits[c.idx] !== undefined ? (
                    <div>
                      <textarea className="vx-textarea" rows={2} value={edits[c.idx]}
                        onChange={(e) => setEdits((prev) => ({ ...prev, [c.idx]: e.target.value }))} />
                      <div className="flex gap-2 mt-1.5">
                        <button className="vx-btn vx-btn-primary text-xs px-3 py-1" onClick={() => saveLine(c.idx)}>Save</button>
                        <button className="vx-btn vx-btn-ghost text-xs px-3 py-1"
                          onClick={() => setEdits((prev) => { const n = { ...prev }; delete n[c.idx]; return n; })}>Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <div className="text-sm whitespace-pre-line cursor-pointer"
                      onDoubleClick={() => setEdits((prev) => ({ ...prev, [c.idx]: c.tgtText || c.text }))}>
                      {c.display}
                      {mode !== "original" && (
                        <div className="text-[10px] text-[--color-mist] mt-1">double-click to edit translated line</div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>

        <div className="space-y-4">
          <Card>
            <h2 className="font-semibold mb-3">Burn-in styling (ASS)</h2>
            <div className="space-y-2.5 text-sm">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[--color-mist] text-xs">Font size</span>
                <input type="range" min="20" max="80" value={style.size}
                  onChange={(e) => setStyle({ ...style, size: parseInt(e.target.value) })}
                  className="w-40 accent-violet-500" />
                <span className="w-8 text-right">{style.size}</span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-[--color-mist] text-xs">Outline</span>
                <input type="range" min="0" max="5" value={style.outline}
                  onChange={(e) => setStyle({ ...style, outline: parseInt(e.target.value) })}
                  className="w-40 accent-violet-500" />
                <span className="w-8 text-right">{style.outline}</span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-[--color-mist] text-xs">Position (margin V)</span>
                <input type="range" min="10" max="200" value={style.margin_v}
                  onChange={(e) => setStyle({ ...style, margin_v: parseInt(e.target.value) })}
                  className="w-40 accent-violet-500" />
                <span className="w-8 text-right">{style.margin_v}</span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-[--color-mist] text-xs">Alignment</span>
                <select className="vx-select w-40" value={style.align}
                  onChange={(e) => setStyle({ ...style, align: parseInt(e.target.value) })}>
                  <option value={2}>Bottom centre</option>
                  <option value={8}>Top centre</option>
                  <option value={1}>Bottom left</option>
                  <option value={3}>Bottom right</option>
                </select>
              </div>
              <div className="rounded-lg border border-white/10 bg-black/60 p-6 text-center relative overflow-hidden"
                style={{ minHeight: 110 }}>
                <div className="absolute inset-0 bg-gradient-to-br from-slate-800 to-slate-900 opacity-40" />
                <div className="relative" style={{
                  fontSize: style.size / 2.2,
                  textShadow: `${style.outline}px ${style.outline}px 0 #000, 0 0 ${style.outline * 2}px #000`,
                  position: "absolute", bottom: style.margin_v / 2,
                  left: "50%", transform: "translateX(-50%)", width: "max-content", maxWidth: "100%",
                }}>
                  {cues[0]?.display.split("\n").slice(0, 2).map((line, i) => <div key={i}>{line}</div>)}
                </div>
              </div>
            </div>
          </Card>

          <Card>
            <h2 className="font-semibold mb-3">Generated subtitle files</h2>
            <div className="text-xs space-y-1.5">
              {artifacts.files.filter((f) => f.path.startsWith("subtitles/")).map((f) => (
                <div key={f.path} className="flex items-center justify-between gap-2">
                  <button className="text-[--color-violet-soft] hover:underline truncate text-left"
                    onClick={() => download(f.path)}>{f.path.replace("subtitles/", "")}</button>
                  <span className="text-[--color-mist] shrink-0">{fmtBytes(f.size)}</span>
                </div>
              ))}
              {artifacts.files.filter((f) => f.path.startsWith("subtitles/")).length === 0 && (
                <div className="text-[--color-mist]">
                  Subtitles appear after the pipeline reaches the subtitles stage.
                </div>
              )}
            </div>
            <p className="text-[11px] text-[--color-mist] mt-3">
              Burned-in subtitles export from the Export Center (video with hard-coded captions);
              soft subtitles can be muxed as selectable tracks in multi-track MKV exports.
            </p>
          </Card>
        </div>
      </div>
      {toast && <div className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl text-sm border backdrop-blur-xl ${toast.tone === "bad" ? "bg-red-950/80 border-red-500/40 text-red-200" : "bg-emerald-950/80 border-emerald-500/40 text-emerald-200"}`}>{toast.msg}</div>}
    </div>
  );
}
