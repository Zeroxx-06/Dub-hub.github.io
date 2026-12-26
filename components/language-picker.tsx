"use client";
// Searchable multilingual language selector with native names, capability badges
// and honest availability data from the engine's capability registry.
import { useMemo, useState } from "react";
import type { Capabilities } from "@/lib/client";

type Lang = Capabilities["languages"][string];

export function LanguagePicker({
  caps, value, onChange, placeholder = "Search languages…", single = false,
  recent = [], filter,
}: {
  caps: Capabilities | null;
  value: string[];
  onChange: (v: string[]) => void;
  placeholder?: string;
  single?: boolean;
  recent?: string[];
  filter?: (l: Lang) => boolean;
}) {
  const [query, setQuery] = useState("");
  const langs = useMemo(() => Object.values(caps?.languages || {}), [caps]);
  const byCode = useMemo(() => new Map(langs.map((l) => [l.code, l])), [langs]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = langs;
    if (filter) list = list.filter(filter);
    if (q) {
      list = list.filter((l) =>
        l.name.toLowerCase().includes(q) || l.native.toLowerCase().includes(q) ||
        l.code.includes(q) || l.variants.some((v) => v.toLowerCase().includes(q)));
    }
    // frequent first
    return [...list].sort((a, b) => {
      const ai = recent.indexOf(a.code), bi = recent.indexOf(b.code);
      return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi) || a.name.localeCompare(b.name);
    });
  }, [langs, query, recent, filter]);

  function toggle(code: string) {
    if (single) { onChange([code]); return; }
    onChange(value.includes(code) ? value.filter((c) => c !== code) : [...value, code]);
  }

  return (
    <div>
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-3">
          {value.map((code) => {
            const l = byCode.get(code);
            return (
              <span key={code} className="vx-badge vx-badge-violet cursor-pointer" onClick={() => toggle(code)}>
                {l ? `${l.name} · ${l.native}` : code} ✕
              </span>
            );
          })}
          {!single && (
            <button className="text-xs text-[--color-mist] hover:text-red-300 px-1"
              onClick={() => onChange([])}>clear all</button>
          )}
        </div>
      )}
      <input className="vx-input mb-3" placeholder={placeholder}
        value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="max-h-72 overflow-y-auto vx-scroll rounded-xl border border-white/5 divide-y divide-white/5">
        {filtered.length === 0 && (
          <div className="p-4 text-sm text-[--color-mist]">No languages match “{query}”.</div>
        )}
        {filtered.map((l) => {
          const selected = value.includes(l.code);
          const hasTTS = !!(l.speech.espeak?.length || l.speech.piper?.length);
          const hasASR = !!(l.transcription.vosk);
          return (
            <button key={l.code} onClick={() => toggle(l.code)}
              className={`w-full text-left px-4 py-2.5 flex items-center gap-3 transition-colors ${selected ? "bg-violet-500/15" : "hover:bg-white/5"}`}>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium">
                  {l.name} <span className="text-[--color-mist] font-normal">· {l.native}</span>
                </div>
                <div className="text-[11px] text-[--color-mist] mt-0.5 flex flex-wrap gap-1.5">
                  <span className={hasASR ? "text-emerald-300" : "text-[--color-mist]/60"}>
                    {hasASR ? "✓ transcription" : "✗ no local transcription model"}
                  </span>
                  <span className={hasTTS ? "text-emerald-300" : "text-amber-300"}>
                    {hasTTS ? "✓ speech available" : "✗ subtitles-only (no local voice)"}
                  </span>
                </div>
              </div>
              <span className="font-mono text-xs text-[--color-mist]">{l.code}</span>
              {selected && <span className="text-[--color-violet-soft]">✓</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
