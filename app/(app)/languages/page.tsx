"use client";
// Language capability registry page: shows real support vs limitations, never overclaims.
import { Card, PageHeader } from "@/components/ui";
import { usePoll, type Capabilities } from "@/lib/client";
import { LanguagePicker } from "@/components/language-picker";
import { useEffect, useState } from "react";

const FREQ_KEY = "voxbridge_frequent_langs";

export function bumpFrequent(codes: string[]) {
  if (typeof window === "undefined") return;
  const cur: string[] = JSON.parse(localStorage.getItem(FREQ_KEY) || "[]");
  const next = [...codes, ...cur.filter((c) => !codes.includes(c))].slice(0, 8);
  localStorage.setItem(FREQ_KEY, JSON.stringify(next));
}

export function getFrequent(): string[] {
  if (typeof window === "undefined") return [];
  return JSON.parse(localStorage.getItem(FREQ_KEY) || "[]");
}

export default function LanguagesPage() {
  const { data: caps } = usePoll<Capabilities>("/engine/capabilities", 60000);
  const [sel, setSel] = useState<string[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => setRecent(getFrequent()), []);

  const engines = caps?.engines || {};

  return (
    <div>
      <PageHeader
        title="Language Selection"
        subtitle="What each language can actually do on THIS machine — transcription, translation, speech. No overclaiming."
      />
      <div className="grid lg:grid-cols-3 gap-4">
        <Card className="lg:col-span-2">
          <h2 className="font-semibold mb-3">Pick languages to inspect capability</h2>
          <LanguagePicker caps={caps} value={sel} onChange={(v) => { setSel(v); bumpFrequent(v); }} recent={recent} />
        </Card>
        <Card>
          <h2 className="font-semibold mb-3">Installed engines</h2>
          <div className="space-y-3 text-sm">
            <EngineRow name="Vosk (speech recognition)"
              ok={!!engines.vosk?.["available"]}
              note={`models: ${Object.keys((engines.vosk?.["models"] as Record<string, unknown>) || {}).length || 0}`} />
            <EngineRow name="faster-whisper (neural ASR)"
              ok={!!((engines.faster_whisper as { local_models?: string[] })?.local_models || []).length}
              note={(engines.faster_whisper as { note?: string })?.note || "adapter ready"} />
            <EngineRow name="eSpeak NG (compatibility TTS)"
              ok={!!engines.espeak?.["available"]}
              note={`${(engines.espeak as { voices_count?: number })?.voices_count || 0} voices installed`} />
            <EngineRow name="Piper (neural TTS)"
              ok={Object.keys((engines.piper as { voices?: Record<string, unknown> })?.voices || {}).length > 0}
              note="place .onnx voices in models/piper/" />
            <EngineRow name="Demucs (separation)"
              ok={!!engines.demucs?.["available"]}
              note="FFmpeg basic separation used meanwhile" />
            <EngineRow name="Translation provider"
              ok={!!(engines.translation as { configured?: boolean })?.configured}
              note="configure in Models & Providers" />
          </div>
        </Card>
      </div>

      {sel.length > 0 && (
        <Card className="mt-6">
          <h2 className="font-semibold mb-4">Capability details</h2>
          <div className="grid md:grid-cols-2 gap-4">
            {sel.map((code) => {
              const l = caps?.languages[code];
              if (!l) return null;
              return (
                <div key={code} className="border border-white/10 rounded-xl p-4">
                  <div className="flex justify-between mb-2">
                    <div className="font-medium">{l.name} · {l.native}</div>
                    <span className="font-mono text-xs text-[--color-mist]">{l.code}</span>
                  </div>
                  <div className="text-xs space-y-1.5 text-[--color-mist]">
                    <div>Transcription: {l.transcription.vosk
                      ? <span className="text-emerald-300">Vosk model ready ({l.transcription.vosk.name})</span>
                      : <span className="text-amber-300">no local model — install one to transcribe</span>}
                    </div>
                    <div>Translation: depends on a configured provider (any language pair).</div>
                    <div>Speech: {l.speech.piper?.length
                      ? <span className="text-emerald-300">Piper voices: {l.speech.piper.map((v) => v.id).join(", ")}</span>
                      : l.speech.espeak?.length
                        ? <span className="text-emerald-300">eSpeak voices: {l.speech.espeak.slice(0, 3).map((v) => v.id).join(", ")}{l.speech.espeak.length > 3 ? "…" : ""} (robotic quality)</span>
                        : <span className="text-amber-300">none — subtitles-only output for this language</span>}
                    </div>
                    {l.variants.length > 0 && <div>Regional variants: {l.variants.join(", ")}</div>}
                    {l.limitations.map((lim, i) => (
                      <div key={i} className="text-amber-300/90">⚠ {lim}</div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
          <p className="text-xs text-[--color-mist] mt-4">
            VOXBRIDGE never generates speech in a language no installed voice supports —
            it offers subtitles-only output instead. AI output always receives human review;
            it is never guaranteed error-free.
          </p>
        </Card>
      )}
    </div>
  );
}

function EngineRow({ name, ok, note }: { name: string; ok: boolean; note?: string }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div>
        <div>{name}</div>
        {note && <div className="text-[11px] text-[--color-mist]">{note}</div>}
      </div>
      <span className={`vx-badge shrink-0 ${ok ? "vx-badge-good" : "vx-badge-mute"}`}>{ok ? "ready" : "off"}</span>
    </div>
  );
}
