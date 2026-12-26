"use client";
// Model & Provider Settings: translation providers (keys stay server-side), engines, tests.
import { useEffect, useState } from "react";
import { Badge, Card, PageHeader, Toast, useToast } from "@/components/ui";
import { api, usePoll } from "@/lib/client";

type Providers = Record<string, { enabled?: boolean; api_key?: string; base_url?: string; model?: string }>;

export default function ModelSettingsPage() {
  const { data: caps, refresh: refreshCaps } = usePoll<Record<string, unknown>>("/engine/capabilities", 30000);
  const { data: settings, refresh } = usePoll<{
    translation_providers: Providers;
    voxcpm2_path: string;
    max_upload_bytes: number;
  }>("/engine/settings", 5000);
  const { toast, show } = useToast();
  const [draft, setDraft] = useState<Providers>({});
  const [testing, setTesting] = useState<string | null>(null);
  const [voxcpm, setVoxcpm] = useState("");

  useEffect(() => {
    if (settings) setDraft(settings.translation_providers || {});
  }, [settings]);
  useEffect(() => { if (settings) setVoxcpm(settings.voxcpm2_path || ""); }, [settings]);

  const providers: Array<{ key: string; label: string; hint: string; keyLabel: string; needsKey: boolean }> = [
    { key: "openai", label: "OpenAI-compatible", hint: "OpenAI, vLLM, LiteLLM, LM Studio (http://localhost:1234/v1), Ollama /v1", keyLabel: "API key", needsKey: false },
    { key: "gemini", label: "Google Gemini", hint: "uses generativelanguage.googleapis.com", keyLabel: "API key", needsKey: true },
    { key: "ollama", label: "Ollama (local)", hint: "http://127.0.0.1:11434 — fully local, no key needed", keyLabel: "API key (optional)", needsKey: false },
  ];

  async function saveProviders() {
    // keys are sent to the engine only, stored server-side, never echoed back
    await api("/engine/settings/translation-providers", {
      method: "PUT", body: JSON.stringify(draft),
    });
    show("Providers saved server-side. Keys never appear in frontend code or URLs.");
    refresh();
    refreshCaps();
  }

  async function testProvider(key: string) {
    setTesting(key);
    try {
      await saveProviders();
      const res = await api<{ ok: boolean; detail: string }>("/engine/test-provider", {
        method: "POST", body: JSON.stringify({ provider: key }),
      });
      show(res.ok ? `Connection OK — ${res.detail}` : `Test failed — ${res.detail}`, res.ok ? "good" : "bad");
    } catch (e) {
      show((e as Error).message, "bad");
    } finally {
      setTesting(null);
    }
  }

  async function saveGeneral() {
    await api("/engine/settings/general", {
      method: "PUT",
      body: JSON.stringify({ voxcpm2_path: voxcpm, max_upload_bytes: settings?.max_upload_bytes }),
    });
    show("Engine settings saved.");
    refresh();
  }

  const engines = (caps?.engines || {}) as Record<string, Record<string, unknown>>;

  return (
    <div>
      <PageHeader title="Model & Provider Settings"
        subtitle="Swap engines without rewriting the pipeline. API keys are stored on this machine only." />

      <Card className="mb-5">
        <h2 className="font-semibold mb-1">Translation providers</h2>
        <p className="text-xs text-[--color-mist] mb-4">
          Without a configured provider the translation stage reports “awaiting provider” and the pipeline
          stops there — VOXBRIDGE never fabricates translations. Keys are kept server-side and are never
          rendered back in full.
        </p>
        <div className="space-y-4">
          {providers.map((p) => {
            const cfg = draft[p.key] || {};
            const masked = cfg.api_key ? `${cfg.api_key.slice(0, 4)}••••${cfg.api_key.slice(-4)}` : "";
            return (
              <div key={p.key} className="border border-white/10 rounded-xl p-4">
                <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
                  <div className="font-medium">{p.label}</div>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={!!cfg.enabled}
                      onChange={(e) => setDraft({ ...draft, [p.key]: { ...cfg, enabled: e.target.checked } })} />
                    Enabled
                  </label>
                </div>
                <div className="text-xs text-[--color-mist] mb-3">{p.hint}</div>
                <div className="grid md:grid-cols-3 gap-3">
                  <div>
                    <label className="text-xs text-[--color-mist] block mb-1">{p.keyLabel}</label>
                    <input className="vx-input" type="password" placeholder={masked || (p.needsKey ? "required" : "optional")}
                      value={cfg.api_key || ""}
                      onChange={(e) => setDraft({ ...draft, [p.key]: { ...cfg, api_key: e.target.value } })} />
                  </div>
                  <div>
                    <label className="text-xs text-[--color-mist] block mb-1">Base URL</label>
                    <input className="vx-input" placeholder={p.key === "openai" ? "https://api.openai.com/v1" : p.key === "ollama" ? "http://127.0.0.1:11434" : "—"}
                      value={cfg.base_url || ""}
                      onChange={(e) => setDraft({ ...draft, [p.key]: { ...cfg, base_url: e.target.value } })} />
                  </div>
                  <div>
                    <label className="text-xs text-[--color-mist] block mb-1">Model</label>
                    <input className="vx-input" placeholder={p.key === "gemini" ? "gemini-2.0-flash" : p.key === "ollama" ? "llama3.1" : "gpt-4o-mini"}
                      value={cfg.model || ""}
                      onChange={(e) => setDraft({ ...draft, [p.key]: { ...cfg, model: e.target.value } })} />
                  </div>
                </div>
                <div className="mt-3">
                  <button className="vx-btn vx-btn-ghost text-xs" disabled={testing === p.key}
                    onClick={() => testProvider(p.key)}>
                    {testing === p.key ? "Testing…" : "Test connection"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
        <div className="flex justify-end mt-4">
          <button className="vx-btn vx-btn-primary" onClick={saveProviders}>Save providers</button>
        </div>
      </Card>

      <div className="grid lg:grid-cols-2 gap-4">
        <Card>
          <h2 className="font-semibold mb-3">Installed engines & models</h2>
          <div className="space-y-3 text-sm">
            {[
              ["vosk", "Vosk ASR", Object.keys((engines.vosk?.["models"] as Record<string, unknown>) || {}).length + " model(s) in models/vosk/"],
              ["faster_whisper", "faster-whisper", (engines.faster_whisper as { note?: string })?.note?.slice(0, 90)],
              ["espeak", "eSpeak NG", (engines.espeak as { voices_count?: number })?.voices_count + " voices"],
              ["piper", "Piper", Object.keys((engines.piper as { voices?: Record<string, unknown> })?.voices || {}).length + " voice language(s) — drop .onnx voices into models/piper/"],
              ["demucs", "Demucs", (engines.demucs as { note?: string })?.note?.slice(0, 100)],
            ].map(([k, name, note]) => (
              <div key={k as string} className="flex items-start justify-between gap-3 border-b border-white/5 pb-2">
                <div>
                  <div>{name as string}</div>
                  <div className="text-[11px] text-[--color-mist]">{note as string}</div>
                </div>
                <Badge tone={engines[k as string]?.["available"] || (engines[k as string]?.["installed"]) ? "good" : "mute"}>
                  {engines[k as string]?.["available"] || (engines[k as string]?.["installed"]) ? "ready" : "gated"}
                </Badge>
              </div>
            ))}
          </div>
        </Card>
        <Card>
          <h2 className="font-semibold mb-3">Optional model paths</h2>
          <div className="space-y-3">
            <div>
              <label className="text-xs text-[--color-mist] block mb-1">VoxCPM2 checkpoint directory</label>
              <input className="vx-input" placeholder="/path/to/voxcpm2 (leave empty if not installed)"
                value={voxcpm} onChange={(e) => setVoxcpm(e.target.value)} />
              <div className="text-[11px] text-[--color-mist] mt-1">
                VOXBRIDGE reads only what you configure here — no hardcoded model paths.
                VoxCPM2 stays “gated” until its checkpoint exists on this machine.
              </div>
            </div>
            <div className="text-xs text-[--color-mist]">
              Device requirements: this machine runs CPU inference. Whisper and Piper adapters
              automatically use CPU with int8 compute. GPU is detected automatically when present.
            </div>
            <button className="vx-btn vx-btn-primary text-xs" onClick={saveGeneral}>Save</button>
          </div>
        </Card>
      </div>
      {toast && <div className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl text-sm border backdrop-blur-xl ${toast.tone === "bad" ? "bg-red-950/80 border-red-500/40 text-red-200" : "bg-emerald-950/80 border-emerald-500/40 text-emerald-200"}`}>{toast.msg}</div>}
    </div>
  );
}
