"use client";
// New Translation Project wizard: pick media → languages → pipeline options → start.
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Card, PageHeader, Progress, useToast } from "@/components/ui";
import { api, fmtDuration, usePoll, type Project, type Capabilities } from "@/lib/client";
import { LanguagePicker } from "@/components/language-picker";
import { bumpFrequent, getFrequent } from "@/lib/frequent";

export default function NewProjectPage() {
  const router = useRouter();
  const { data: proj } = usePoll<{ projects: Project[] }>("/engine/projects", 3000);
  const { data: caps } = usePoll<Capabilities>("/engine/capabilities", 60000);
  const { toast, show } = useToast();
  const [step, setStep] = useState(1);
  const [mediaId, setMediaId] = useState<string | null>(null);
  const [srcLang, setSrcLang] = useState("auto");
  const [targets, setTargets] = useState<string[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
  const [style, setStyle] = useState("conversational");
  const [tone, setTone] = useState("");
  const [secondPass, setSecondPass] = useState(true);
  const [backTranslation, setBackTranslation] = useState(false);
  const [requireReview, setRequireReview] = useState(false);
  const [asrEngine, setAsrEngine] = useState("auto");
  const [bgVolume, setBgVolume] = useState(0.9);
  const [ducking, setDucking] = useState(true);
  const [keepOriginal, setKeepOriginal] = useState(true);
  const [subtitlesOnly, setSubtitlesOnly] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);

  const projects = proj?.projects || [];
  const media = projects.find((p) => p.id === mediaId) || null;
  const engines = caps?.engines || {};

  useEffect(() => setRecent(getFrequent()), []);
  useEffect(() => {
    const stored = sessionStorage.getItem("voxbridge_new_media");
    if (stored && projects.some((p) => p.id === stored)) setMediaId(stored);
  }, [projects]);

  const hasProvider = !!(engines.translation as { configured?: boolean } | undefined)?.configured;
  const styleOptions = ["documentary", "educational", "comedy", "conversational"];

  const unsupportedVoices = useMemo(() => {
    const out: Record<string, boolean> = {};
    for (const t of targets) {
      const l = caps?.languages[t];
      out[t] = !(l?.speech.espeak?.length || l?.speech.piper?.length);
    }
    return out;
  }, [targets, caps]);

  async function start() {
    if (!media) return;
    if (targets.length === 0) { show("Select at least one target language.", "bad"); return; }
    setBusy(true);
    try {
      bumpFrequent(targets);
      await api(`/engine/projects/${media.id}/meta`, {
        method: "POST", body: JSON.stringify({ src_lang: srcLang, target_langs: targets }),
      });
      const renderTargets = targets;
      await api(`/engine/projects/${media.id}/start`, {
        method: "POST",
        body: JSON.stringify({
          src_lang: srcLang, target_langs: renderTargets, style, tone_note: tone,
          second_pass: secondPass, back_translation: backTranslation, require_review: requireReview,
          asr_engine: asrEngine, bg_volume: bgVolume, ducking, keep_original_track: keepOriginal,
        }),
      });
      show("Project queued — track it in the Processing Queue.");
      router.push(`/projects/${media.id}`);
    } catch (e) {
      show((e as Error).message, "bad");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <PageHeader title="New Translation Project" subtitle="Four quick steps: media, languages, quality options, start." />
      <div className="flex gap-2 mb-6">
        {["Media", "Languages", "Quality", "Launch"].map((s, i) => (
          <div key={s} className={`flex-1 rounded-lg px-3 py-2 text-xs font-semibold border ${step === i + 1 ? "border-violet-500/60 bg-violet-500/15 text-white" : "border-white/10 text-[--color-mist]"}`}>
            {i + 1}. {s}
          </div>
        ))}
      </div>

      {step === 1 && (
        <Card>
          <h2 className="font-semibold mb-1">Choose the source media</h2>
          <p className="text-sm text-[--color-mist] mb-4">Uploaded files land here automatically. Need to add one? <a href="/upload" className="text-[--color-violet-soft] hover:underline">Open the Upload Center</a>.</p>
          <div className="grid md:grid-cols-2 gap-3 max-h-96 overflow-y-auto vx-scroll">
            {projects.map((p) => (
              <button key={p.id} onClick={() => setMediaId(p.id)}
                className={`text-left p-4 rounded-xl border transition-all ${mediaId === p.id ? "border-violet-500 bg-violet-500/10" : "border-white/10 hover:border-violet-500/40"}`}>
                <div className="font-medium text-sm truncate">{p.title}</div>
                <div className="text-xs text-[--color-mist] mt-1">
                  {p.media_kind} · {fmtDuration(p.duration)} · {p.filename}
                </div>
                <div className="text-xs mt-1 text-[--color-mist]">{p.status}</div>
              </button>
            ))}
            {projects.length === 0 && <div className="text-sm text-[--color-mist]">No uploaded media yet.</div>}
          </div>
          <div className="flex justify-end mt-4">
            <button className="vx-btn vx-btn-primary" disabled={!mediaId}
              onClick={() => { setStep(2); if (mediaId) sessionStorage.setItem("voxbridge_new_media", mediaId); }}>
              Continue
            </button>
          </div>
        </Card>
      )}

      {step === 2 && media && (
        <Card>
          <h2 className="font-semibold mb-1">Source & target languages</h2>
          <p className="text-sm text-[--color-mist] mb-4">
            “Automatic” tries neural language detection when a Whisper model is available;
            otherwise choose manually. Multiple target languages run in one pass.
          </p>
          <div className="grid lg:grid-cols-2 gap-6">
            <div>
              <div className="text-xs uppercase tracking-wider text-[--color-mist] mb-2">Source language</div>
              <select className="vx-select mb-1" value={srcLang} onChange={(e) => setSrcLang(e.target.value)}>
                <option value="auto">Automatic detection (needs Whisper model)</option>
                {Object.values(caps?.languages || {}).map((l) => (
                  <option key={l.code} value={l.code}>{l.name} · {l.native}</option>
                ))}
              </select>
              <div className="text-[11px] text-[--color-mist] mb-6">You can change this later on the project page.</div>
              <div className="text-xs uppercase tracking-wider text-[--color-mist] mb-2">Target languages</div>
              <LanguagePicker caps={caps} value={targets} onChange={setTargets} recent={recent} />
            </div>
            <div>
              <div className="text-xs uppercase tracking-wider text-[--color-mist] mb-2">Speech availability check</div>
              <div className="space-y-2">
                {targets.length === 0 && <div className="text-sm text-[--color-mist]">Select targets to see their capabilities.</div>}
                {targets.map((t) => {
                  const l = caps?.languages[t];
                  return (
                    <div key={t} className="border border-white/10 rounded-xl p-3 text-sm">
                      <div className="flex items-center justify-between">
                        <span className="font-medium">{l?.name || t} · {l?.native || ""}</span>
                        {unsupportedVoices[t] && (
                          <label className="flex items-center gap-2 text-xs text-amber-300">
                            <input type="checkbox" checked={subtitlesOnly[t] || false}
                              onChange={(e) => setSubtitlesOnly((prev) => ({ ...prev, [t]: e.target.checked }))} />
                            subtitles-only
                          </label>
                        )}
                      </div>
                      <div className="text-[11px] text-[--color-mist] mt-1">
                        {unsupportedVoices[t]
                          ? "No installed voice speaks this language. Choose subtitles-only, or install a voice (see Languages page). VOXBRIDGE refuses to fabricate incorrectly pronounced speech."
                          : `Speech ready via ${l?.speech.piper?.length ? "Piper" : "eSpeak NG"}`}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
          <div className="flex justify-between mt-4">
            <button className="vx-btn vx-btn-ghost" onClick={() => setStep(1)}>Back</button>
            <button className="vx-btn vx-btn-primary" disabled={targets.length === 0}
              onClick={() => setStep(3)}>Continue</button>
          </div>
        </Card>
      )}

      {step === 3 && media && (
        <Card>
          <h2 className="font-semibold mb-1">Translation quality & audio options</h2>
          <p className="text-sm text-[--color-mist] mb-4">
            AI output is never guaranteed error-free — the review gate lets you approve every line before speech is generated.
          </p>
          <div className="grid lg:grid-cols-2 gap-6">
            <div className="space-y-3">
              <div className="text-xs uppercase tracking-wider text-[--color-mist]">Translation style</div>
              <div className="grid grid-cols-2 gap-2">
                {styleOptions.map((s) => (
                  <button key={s} onClick={() => setStyle(s)}
                    className={`rounded-xl border px-3 py-2.5 text-sm capitalize transition-all ${style === s ? "border-violet-500 bg-violet-500/15" : "border-white/10 hover:border-violet-500/40"}`}>
                    {s}
                  </button>
                ))}
              </div>
              <div>
                <div className="text-xs text-[--color-mist] mb-1.5">Tone guidance (optional)</div>
                <input className="vx-input" placeholder="e.g. warm and respectful narration" value={tone} onChange={(e) => setTone(e.target.value)} />
              </div>
              <label className="flex items-start gap-2 text-sm cursor-pointer">
                <input type="checkbox" checked={secondPass} onChange={(e) => setSecondPass(e.target.checked)} className="mt-0.5" />
                <span>Second-pass review — the provider re-checks the whole batch and fixes real errors.</span>
              </label>
              <label className="flex items-start gap-2 text-sm cursor-pointer">
                <input type="checkbox" checked={backTranslation} onChange={(e) => setBackTranslation(e.target.checked)} className="mt-0.5" />
                <span>Back-translation checks — translate a sample back and flag meaning drift.</span>
              </label>
              <label className="flex items-start gap-2 text-sm cursor-pointer">
                <input type="checkbox" checked={requireReview} onChange={(e) => setRequireReview(e.target.checked)} className="mt-0.5" />
                <span>Require human approval of translations before speech generation.</span>
              </label>
              {!hasProvider && (
                <div className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
                  No translation provider configured yet. The pipeline will run transcription and stop at the
                  translate stage until you add a provider in <b>Models & Providers</b>. Nothing will be fabricated.
                </div>
              )}
            </div>
            <div className="space-y-3">
              <div className="text-xs uppercase tracking-wider text-[--color-mist]">Audio & mixing</div>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={ducking} onChange={(e) => setDucking(e.target.checked)} /> Duck background under dialogue</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={keepOriginal} onChange={(e) => setKeepOriginal(e.target.checked)} /> Keep original audio as a second track</label>
              <div>
                <div className="text-xs text-[--color-mist] mb-1.5">Background volume: {bgVolume.toFixed(1)}</div>
                <input type="range" min="0" max="1.5" step="0.05" value={bgVolume}
                  onChange={(e) => setBgVolume(parseFloat(e.target.value))} className="w-full accent-violet-500" />
              </div>
              <div className="text-xs uppercase tracking-wider text-[--color-mist] pt-2">Speech recognition engine</div>
              <select className="vx-select" value={asrEngine} onChange={(e) => setAsrEngine(e.target.value)}>
                <option value="auto">Auto (best available)</option>
                <option value="vosk">Vosk (local models)</option>
                <option value="faster-whisper">faster-whisper (needs model)</option>
              </select>
            </div>
          </div>
          <div className="flex justify-between mt-4">
            <button className="vx-btn vx-btn-ghost" onClick={() => setStep(2)}>Back</button>
            <button className="vx-btn vx-btn-primary" onClick={() => setStep(4)}>Continue</button>
          </div>
        </Card>
      )}

      {step === 4 && media && (
        <Card>
          <h2 className="font-semibold mb-1">Review & launch</h2>
          <div className="grid md:grid-cols-2 gap-6 mt-4">
            <div className="space-y-2 text-sm">
              <Row k="Media" v={media.title} />
              <Row k="Source" v={srcLang === "auto" ? "auto-detect" : srcLang} />
              <Row k="Targets" v={targets.join(", ")} />
              <Row k="Style" v={style} />
              <Row k="Second pass" v={secondPass ? "yes" : "no"} />
              <Row k="Back-translation" v={backTranslation ? "yes" : "no"} />
              <Row k="Review gate" v={requireReview ? "required" : "automatic"} />
              <Row k="ASR" v={asrEngine} />
              <Row k="Background volume" v={String(bgVolume)} />
              <Row k="Ducking" v={ducking ? "on" : "off"} />
            </div>
            <div className="border border-white/10 rounded-xl p-4 text-sm text-[--color-mist]">
              <div className="font-medium text-white mb-2">What happens next</div>
              18 real stages run with per-stage retry: inspection → extraction → speech detection →
              separation → language detection → diarization → transcription → sentence alignment →
              translation → QA → review → voice assignment & speech → timing → mixing → subtitles →
              rendering → verification. Every intermediate result is stored, so failures resume
              without redoing completed work.
            </div>
          </div>
          <div className="flex justify-between mt-5">
            <button className="vx-btn vx-btn-ghost" onClick={() => setStep(3)}>Back</button>
            <button className="vx-btn vx-btn-primary" disabled={busy} onClick={start}>
              {busy ? "Queuing…" : "Start pipeline"}
            </button>
          </div>
          {busy && <div className="mt-3"><Progress value={0.3} /></div>}
        </Card>
      )}
      {toast && <div className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl text-sm border backdrop-blur-xl ${toast.tone === "bad" ? "bg-red-950/80 border-red-500/40 text-red-200" : "bg-emerald-950/80 border-emerald-500/40 text-emerald-200"}`}>{toast.msg}</div>}
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between gap-4 border-b border-white/5 pb-1.5">
      <span className="text-[--color-mist]">{k}</span><span className="text-right">{v}</span>
    </div>
  );
}
