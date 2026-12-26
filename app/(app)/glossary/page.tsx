"use client";
// Glossary Manager: protected terminology for translation, per language pair.
import { useEffect, useState } from "react";
import { Badge, Card, Empty, PageHeader, Toast, useToast } from "@/components/ui";
import { api, usePoll, type Capabilities } from "@/lib/client";

type Entry = { id: string; term: string; translation: string; lang_pair: string; note: string };

export default function GlossaryPage() {
  const { data: caps } = usePoll<Capabilities>("/engine/capabilities", 60000);
  const { data: glossary, refresh } = usePoll<{ glossary: Entry[] }>("/engine/glossary", 5000);
  const { toast, show } = useToast();
  const [term, setTerm] = useState("");
  const [translation, setTranslation] = useState("");
  const [pair, setPair] = useState("en>zh");
  const [note, setNote] = useState("");

  const pairs = Object.keys(caps?.languages || {}).flatMap((src) =>
    Object.keys(caps?.languages || {}).map((tgt) => `${src}>${tgt}`));

  useEffect(() => {
    if (!pair && caps) setPair(`en>${Object.keys(caps.languages)[0]}`);
  }, [caps, pair]);

  async function add() {
    if (!term.trim() || !translation.trim()) { show("Term and translation are both required.", "bad"); return; }
    await api("/engine/glossary", {
      method: "POST", body: JSON.stringify({ term, translation, lang_pair: pair, note }),
    });
    setTerm(""); setTranslation(""); setNote("");
    show("Protected term added — future translations will use it.");
    refresh();
  }

  async function remove(id: string) {
    await api(`/engine/glossary/${id}`, { method: "DELETE" });
    refresh();
  }

  const entries = glossary?.glossary || [];

  return (
    <div>
      <PageHeader
        title="Glossary Manager"
        subtitle="Names, technical vocabulary and fixed translations the translator must respect."
      />
      <Card className="mb-5">
        <div className="grid md:grid-cols-5 gap-3 items-end">
          <div className="md:col-span-1">
            <label className="text-xs text-[--color-mist] block mb-1">Term</label>
            <input className="vx-input" placeholder="e.g. Sagarmatha" value={term} onChange={(e) => setTerm(e.target.value)} />
          </div>
          <div className="md:col-span-1">
            <label className="text-xs text-[--color-mist] block mb-1">Translation</label>
            <input className="vx-input" placeholder="fixed target wording" value={translation} onChange={(e) => setTranslation(e.target.value)} />
          </div>
          <div className="md:col-span-1">
            <label className="text-xs text-[--color-mist] block mb-1">Language pair</label>
            <select className="vx-select" value={pair} onChange={(e) => setPair(e.target.value)}>
              <option value="">— choose —</option>
              {pairs.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </div>
          <div className="md:col-span-1">
            <label className="text-xs text-[--color-mist] block mb-1">Note (optional)</label>
            <input className="vx-input" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <button className="vx-btn vx-btn-primary" onClick={add}>Add term</button>
        </div>
      </Card>

      {entries.length === 0 ? (
        <Empty icon="字" title="Glossary is empty"
          hint="Add names, product names, technical terms or stylistic rules. The translation engine injects these as protected terminology in every prompt." />
      ) : (
        <Card>
          <table className="vx-table">
            <thead>
              <tr><th>Term</th><th>Translation</th><th>Pair</th><th>Note</th><th></th></tr>
            </thead>
            <tbody>
              {entries.map((g) => (
                <tr key={g.id}>
                  <td className="font-medium">{g.term}</td>
                  <td>{g.translation}</td>
                  <td><Badge tone="blue">{g.lang_pair}</Badge></td>
                  <td className="text-xs text-[--color-mist]">{g.note || "—"}</td>
                  <td><button className="vx-btn vx-btn-danger text-xs px-3 py-1.5" onClick={() => remove(g.id)}>Delete</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {toast && <div className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl text-sm border backdrop-blur-xl ${toast.tone === "bad" ? "bg-red-950/80 border-red-500/40 text-red-200" : "bg-emerald-950/80 border-emerald-500/40 text-emerald-200"}`}>{toast.msg}</div>}
    </div>
  );
}
