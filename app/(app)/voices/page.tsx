"use client";
// Voice Library: saved voice profiles, live previews, cloning authorization gate.
import { useEffect, useState } from "react";
import { Badge, Card, Empty, PageHeader, Toast, useToast } from "@/components/ui";
import { api, usePoll, type Capabilities } from "@/lib/client";

type Profile = { id: string; name: string; engine: string; lang: string; voice_id: string; authorization: number };

export default function VoiceLibraryPage() {
  const { data: caps } = usePoll<Capabilities>("/engine/capabilities", 60000);
  const { data: profiles, refresh } = usePoll<{ profiles: Profile[] }>("/engine/voice-profiles", 6000);
  const { toast, show } = useToast();
  const [name, setName] = useState("");
  const [lang, setLang] = useState("en");
  const [engine, setEngine] = useState("espeak");
  const [voiceId, setVoiceId] = useState("");
  const [previewText, setPreviewText] = useState("Every voice. Every language. This is a VOXBRIDGE preview.");
  const [busy, setBusy] = useState(false);
  const [cloneAck, setCloneAck] = useState(false);

  const voicesForLang = caps?.languages[lang];
  const espeak = voicesForLang?.speech.espeak || [];
  const piper = voicesForLang?.speech.piper || [];

  useEffect(() => {
    const list = engine === "piper" ? piper : espeak;
    if (list.length) setVoiceId(list[0].id);
  }, [engine, lang, piper, espeak]);

  async function preview() {
    setBusy(true);
    try {
      const res = await api<{ audio_b64: string }>("/engine/tts/preview", {
        method: "POST",
        body: JSON.stringify({ lang, engine, voice: voiceId, text: previewText }),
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

  async function save() {
    if (!name.trim()) { show("Give the profile a name.", "bad"); return; }
    try {
      await api("/engine/voice-profiles", {
        method: "POST",
        body: JSON.stringify({ name, engine, lang, voice_id: voiceId, authorization: cloneAck }),
      });
      setName("");
      show("Voice profile saved to the library.");
      refresh();
    } catch (e) {
      show((e as Error).message, "bad");
    }
  }

  async function remove(id: string) {
    await api(`/engine/voice-profiles/${id}`, { method: "DELETE" });
    refresh();
    show("Profile removed.");
  }

  return (
    <div>
      <PageHeader title="Voice Library" subtitle="Reusable voice profiles stored locally — assign them per speaker in any project." />
      <div className="grid lg:grid-cols-2 gap-4">
        <Card>
          <h2 className="font-semibold mb-3">Create a profile</h2>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-[--color-mist] block mb-1">Profile name</label>
                <input className="vx-input" placeholder="e.g. Narrator warm" value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div>
                <label className="text-xs text-[--color-mist] block mb-1">Language</label>
                <select className="vx-select" value={lang} onChange={(e) => setLang(e.target.value)}>
                  {Object.values(caps?.languages || {})
                    .filter((l) => (l.speech.espeak?.length || l.speech.piper?.length))
                    .map((l) => <option key={l.code} value={l.code}>{l.name} · {l.native}</option>)}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-[--color-mist] block mb-1">Engine</label>
                <select className="vx-select" value={engine} onChange={(e) => setEngine(e.target.value)}>
                  <option value="espeak">eSpeak NG (compatibility)</option>
                  <option value="piper" disabled={!piper.length}>Piper (neural{!piper.length ? " — no voices installed" : ""})</option>
                </select>
              </div>
              <div>
                <label className="text-xs text-[--color-mist] block mb-1">Voice</label>
                <select className="vx-select" value={voiceId} onChange={(e) => setVoiceId(e.target.value)}>
                  {(engine === "piper" ? piper : espeak).map((v) => (
                    <option key={v.id} value={v.id}>{v.id}</option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label className="text-xs text-[--color-mist] block mb-1">Preview text</label>
              <input className="vx-input" value={previewText} onChange={(e) => setPreviewText(e.target.value)} />
            </div>
            <div className="flex gap-2">
              <button className="vx-btn vx-btn-ghost flex-1" disabled={busy} onClick={preview}>
                {busy ? "Synthesizing…" : "Preview voice"}
              </button>
              <button className="vx-btn vx-btn-primary flex-1" onClick={save}>Save profile</button>
            </div>
          </div>
        </Card>

        <Card>
          <h2 className="font-semibold mb-3">Voice cloning</h2>
          <p className="text-sm text-[--color-mist] mb-3">
            Cloning requires a compatible local model installed on this machine (none is installed in
            this deployment). When you enable it, VOXBRIDGE requires an explicit authorization
            statement that you own or have permission to use the reference voice — stored with the profile.
          </p>
          <div className="border border-white/10 rounded-xl p-4 text-sm">
            <label className="flex items-start gap-2 cursor-pointer">
              <input type="checkbox" checked={cloneAck} onChange={(e) => setCloneAck(e.target.checked)} className="mt-1" />
              <span>I confirm I have the legal right to clone voices I upload, and I will not use
                cloned speech to impersonate anyone without consent.</span>
            </label>
            <div className="mt-3 text-xs text-[--color-mist]">
              Status: <Badge tone="mute">no cloning backend installed</Badge> — adapters are ready and
              will activate once a backend is present in Model settings.
            </div>
          </div>
        </Card>
      </div>

      <Card className="mt-6">
        <h2 className="font-semibold mb-3">Saved profiles</h2>
        {(profiles?.profiles || []).length === 0 ? (
          <Empty icon="◉" title="No profiles yet" hint="Create one above — profiles appear as choices in every project's Voice Studio." />
        ) : (
          <div className="grid md:grid-cols-3 gap-3">
            {profiles!.profiles.map((p) => (
              <div key={p.id} className="border border-white/10 rounded-xl p-4">
                <div className="font-medium">{p.name}</div>
                <div className="text-xs text-[--color-mist] mt-1">
                  {p.engine} · {p.voice_id} · {caps?.languages[p.lang]?.name || p.lang}
                </div>
                <div className="flex gap-2 mt-3">
                  <button className="vx-btn vx-btn-ghost text-xs flex-1"
                    onClick={async () => {
                      try {
                        const res = await api<{ audio_b64: string }>("/engine/tts/preview", {
                          method: "POST",
                          body: JSON.stringify({ lang: p.lang, engine: p.engine, voice: p.voice_id, text: previewText }),
                        });
                        const bin = Uint8Array.from(atob(res.audio_b64), (c) => c.charCodeAt(0));
                        new Audio(URL.createObjectURL(new Blob([bin], { type: "audio/wav" }))).play();
                      } catch (e) {
                        show((e as Error).message, "bad");
                      }
                    }}>Preview</button>
                  <button className="vx-btn vx-btn-danger text-xs" onClick={() => remove(p.id)}>Delete</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
      {toast && <div className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl text-sm border backdrop-blur-xl ${toast.tone === "bad" ? "bg-red-950/80 border-red-500/40 text-red-200" : "bg-emerald-950/80 border-emerald-500/40 text-emerald-200"}`}>{toast.msg}</div>}
    </div>
  );
}
