"use client";
// Audio & Voice Studio: per-speaker voice profiles, speed/pitch/volume, previews,
// A/B comparison, per-line speech regeneration.
import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Badge, Card, Empty, PageHeader, Toast, useToast } from "@/components/ui";
import { api, usePoll, type Capabilities } from "@/lib/client";

type Speaker = { speaker: string; lines: number; first: number; last: number };
type Assignment = { speaker: string; profile_id: string | null; speed: number; pitch: number; volume: number };
type VoiceProfile = { id: string; name: string; engine: string; lang: string; voice_id: string };

export default function VoiceStudioPage() {
  const { id } = useParams<{ id: string }>();
  const { data: proj } = usePoll<{ project: { title: string; target_langs: string[] } }>(`/engine/projects/${id}`, 4000);
  const { data: caps } = usePoll<Capabilities>("/engine/capabilities", 60000);
  const { toast, show } = useToast();
  const [lang, setLang] = useState("");
  const [assignments, setAssignments] = useState<Record<string, Assignment>>({});
  const [saving, setSaving] = useState(false);
  const [previewText, setPreviewText] = useState("This is how the dubbed voice will sound in your project.");
  const [busy, setBusy] = useState(false);

  const { data: speakers } = usePoll<{ speakers: Speaker[] }>(`/engine/projects/${id}/speakers`, 4000);
  const { data: sv } = usePoll<{ assignments: Assignment[] }>(
    lang ? `/engine/projects/${id}/speaker-voices?lang=${lang}` : "/engine/projects/x", 3000, !!lang);
  const { data: profiles } = usePoll<{ profiles: VoiceProfile[] }>("/engine/voice-profiles", 8000);

  useEffect(() => {
    const targets = proj?.project.target_langs || [];
    if (targets.length && !targets.includes(lang)) setLang(targets[0]);
  }, [proj, lang]);

  useEffect(() => {
    const map: Record<string, Assignment> = {};
    for (const s of speakers?.speakers || []) {
      map[s.speaker] = { speaker: s.speaker, profile_id: null, speed: 1, pitch: 1, volume: 1 };
    }
    for (const a of sv?.assignments || []) map[a.speaker] = a;
    setAssignments(map);
  }, [speakers, sv]);

  function patch(speaker: string, fields: Partial<Assignment>) {
    setAssignments((prev) => ({
      ...prev,
      [speaker]: { ...(prev[speaker] || { speaker, profile_id: null, speed: 1, pitch: 1, volume: 1 }), ...fields } as Assignment,
    }));
  }

  async function save() {
    setSaving(true);
    try {
      await api(`/engine/projects/${id}/speaker-voices`, {
        method: "POST",
        body: JSON.stringify({ assignments: Object.values(assignments).map((a) => ({ ...a, lang })) }),
      });
      show("Speaker voice assignments saved. Reprocess the synthesize stage to hear them.");
    } catch (e) {
      show((e as Error).message, "bad");
    } finally {
      setSaving(false);
    }
  }

  async function preview(engine: string, voiceId: string, a?: Assignment) {
    setBusy(true);
    try {
      const res = await api<{ audio_b64: string; engine: string }>("/engine/tts/preview", {
        method: "POST",
        body: JSON.stringify({
          lang, engine, voice: voiceId, text: previewText,
          speed: a?.speed ?? 1, pitch: a?.pitch ?? 1, volume: a?.volume ?? 1,
        }),
      });
      const bin = Uint8Array.from(atob(res.audio_b64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bin], { type: "audio/wav" }));
      new Audio(url).play();
    } catch (e) {
      show((e as Error).message, "bad");
    } finally {
      setBusy(false);
    }
  }

  const langVoices = caps?.languages[lang];
  const espeakVoices = langVoices?.speech.espeak || [];
  const piperVoices = langVoices?.speech.piper || [];
  const availableProfiles = (profiles?.profiles || []).filter((p) => p.lang === lang);

  if (!proj) return <Card><div className="animate-pulse h-4 w-1/3 bg-white/10 rounded" /></Card>;
  if (!(speakers?.speakers || []).length) {
    return (
      <div>
        <PageHeader title="Audio & Voice Studio" subtitle={proj.project.title} />
        <Empty icon="◉" title="No speakers detected yet"
          hint="Diarization runs in the pipeline. Once processing reaches the diarize stage, each speaker appears here with an editable voice profile."
          action={<Link href={`/projects/${id}`} className="vx-btn vx-btn-primary">Open project</Link>} />
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Audio & Voice Studio"
        subtitle={`${proj.project.title} — identity is preserved per speaker across the whole project.`}
        right={
          <select className="vx-select w-40" value={lang} onChange={(e) => setLang(e.target.value)}>
            {proj.project.target_langs.map((t) => (
              <option key={t} value={t}>{caps?.languages[t]?.name || t}</option>
            ))}
          </select>
        }
      />

      <Card className="mb-5">
        <h2 className="font-semibold mb-3">Preview text</h2>
        <input className="vx-input" value={previewText} onChange={(e) => setPreviewText(e.target.value)} />
      </Card>

      <div className="space-y-4">
        {(speakers?.speakers || []).map((sp) => {
          const a = assignments[sp.speaker] || { speaker: sp.speaker, profile_id: null, speed: 1, pitch: 1, volume: 1 };
          return (
            <Card key={sp.speaker}>
              <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
                <div className="flex items-center gap-2">
                  <div className="w-9 h-9 rounded-full bg-gradient-to-br from-violet-600 to-blue-500 flex items-center justify-center font-bold text-sm">
                    {sp.speaker}
                  </div>
                  <div>
                    <div className="font-semibold">{sp.speaker}</div>
                    <div className="text-xs text-[--color-mist]">
                      {sp.lines} lines · active {sp.first.toFixed(1)}s – {sp.last.toFixed(1)}s
                    </div>
                  </div>
                </div>
                <div className="flex gap-2">
                  <button className="vx-btn vx-btn-ghost text-xs" disabled={busy}
                    onClick={() => preview("espeak", espeakVoices[0]?.id || lang, a)}>
                    Preview eSpeak
                  </button>
                  {piperVoices.length > 0 && (
                    <button className="vx-btn vx-btn-ghost text-xs" disabled={busy}
                      onClick={() => preview("piper", piperVoices[0].id, a)}>Preview Piper</button>
                  )}
                </div>
              </div>
              <div className="grid md:grid-cols-4 gap-3">
                <div>
                  <label className="text-xs text-[--color-mist] block mb-1">Voice profile</label>
                  <select className="vx-select" value={a.profile_id || ""}
                    onChange={(e) => patch(sp.speaker, { profile_id: e.target.value || null })}>
                    <option value="">Default ({piperVoices.length ? "Piper" : "eSpeak"})</option>
                    {availableProfiles.map((p) => (
                      <option key={p.id} value={p.id}>{p.name} ({p.engine})</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-xs text-[--color-mist] block mb-1">Speed ×{a.speed.toFixed(2)}</label>
                  <input type="range" min="0.6" max="1.6" step="0.05" value={a.speed}
                    className="w-full accent-violet-500"
                    onChange={(e) => patch(sp.speaker, { speed: parseFloat(e.target.value) })} />
                </div>
                <div>
                  <label className="text-xs text-[--color-mist] block mb-1">Pitch ×{a.pitch.toFixed(2)}</label>
                  <input type="range" min="0.6" max="1.5" step="0.05" value={a.pitch}
                    className="w-full accent-violet-500"
                    onChange={(e) => patch(sp.speaker, { pitch: parseFloat(e.target.value) })} />
                </div>
                <div>
                  <label className="text-xs text-[--color-mist] block mb-1">Volume ×{a.volume.toFixed(2)}</label>
                  <input type="range" min="0.4" max="1.6" step="0.05" value={a.volume}
                    className="w-full accent-violet-500"
                    onChange={(e) => patch(sp.speaker, { volume: parseFloat(e.target.value) })} />
                </div>
              </div>
            </Card>
          );
        })}
      </div>

      <div className="flex justify-end gap-2 mt-4">
        <button className="vx-btn vx-btn-ghost" onClick={save} disabled={saving}>{saving ? "Saving…" : "Save assignments"}</button>
        <Link href={`/projects/${id}/translation`} className="vx-btn vx-btn-primary">Review translations →</Link>
      </div>

      <Card className="mt-6">
        <h2 className="font-semibold mb-2">Voices available for {caps?.languages[lang]?.name || lang}</h2>
        <div className="flex flex-wrap gap-2">
          {piperVoices.map((v) => <Badge key={v.id} tone="good">Piper · {v.id}</Badge>)}
          {espeakVoices.slice(0, 8).map((v) => <Badge key={v.id} tone="blue">eSpeak · {v.id}</Badge>)}
          {!(piperVoices.length || espeakVoices.length) && (
            <span className="text-sm text-amber-300">
              No installed voice for this language — subtitles-only output will be used. VOXBRIDGE does not fabricate speech.
            </span>
          )}
        </div>
        <p className="text-xs text-[--color-mist] mt-3">
          Voice cloning requires an installed cloning backend plus your explicit authorization —
          manage clones in the Voice Library. eSpeak voices are real synthesis but robotic; label
          outputs accordingly. Neural quality needs a Piper (or gated VoxCPM2) voice installed.
        </p>
      </Card>
      {toast && <div className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl text-sm border backdrop-blur-xl ${toast.tone === "bad" ? "bg-red-950/80 border-red-500/40 text-red-200" : "bg-emerald-950/80 border-emerald-500/40 text-emerald-200"}`}>{toast.msg}</div>}
    </div>
  );
}
