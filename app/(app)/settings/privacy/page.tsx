"use client";
// Privacy & Storage: PIN lock, session, retention, storage dashboard, remote access.
import { useEffect, useState } from "react";
import { Badge, Card, PageHeader, Toast, useToast } from "@/components/ui";
import { api, fmtBytes, usePoll, useEvents } from "@/lib/client";

export default function PrivacySettingsPage() {
  const { data: sys, refresh } = usePoll<{
    cpu_load: number; mem_total: number; mem_available: number;
    gpu: { present: boolean; note: string };
    storage_used: number; storage_by_dir: Record<string, number>;
  }>("/engine/system", 4000);
  const { data: settings, refresh: refreshSettings } = usePoll<{
    cleanup_days: number; cleanup_enabled: boolean; max_upload_bytes: number;
  }>("/engine/settings", 5000);
  const events = useEvents();
  const { toast, show } = useToast();
  const [pin, setPin] = useState("");
  const [pinEnabled, setPinEnabled] = useState(false);
  const [cleanupDays, setCleanupDays] = useState(30);
  const [cleanupEnabled, setCleanupEnabled] = useState(false);
  const [maxUpload, setMaxUpload] = useState(2);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/auth/status").then((r) => r.json()).then((d) => setPinEnabled(!!d.pin_enabled));
  }, []);
  useEffect(() => {
    if (settings) {
      setCleanupDays(settings.cleanup_days || 30);
      setCleanupEnabled(!!settings.cleanup_enabled);
      setMaxUpload((settings.max_upload_bytes || 2 * 1024 ** 3) / 1024 ** 3);
    }
  }, [settings]);

  async function savePin(action: "set" | "clear") {
    const res = await fetch("/api/auth/pin", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, pin }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { show(data.error || "Failed.", "bad"); return; }
    setPin("");
    setPinEnabled(action === "set");
    show(action === "set" ? "PIN lock enabled." : "PIN lock removed.");
  }

  async function saveRetention() {
    setBusy(true);
    try {
      await api("/engine/settings/general", {
        method: "POST",
        body: JSON.stringify({ cleanup_days: cleanupDays, cleanup_enabled: cleanupEnabled,
          max_upload_bytes: Math.round(maxUpload * 1024 ** 3) }),
      });
      show("Retention settings saved.");
      refreshSettings();
    } catch (e) {
      show((e as Error).message, "bad");
    } finally {
      setBusy(false);
    }
  }

  async function runCleanup() {
    const res = await api<{ removed: number }>("/engine/maintenance/cleanup", {
      method: "POST", body: JSON.stringify({}),
    });
    show(`Cleanup finished — ${res.removed} intermediate files removed.`);
    refresh();
  }

  const logs = events.slice(0, 10);

  return (
    <div>
      <PageHeader title="Privacy & Storage" subtitle="Your studio stays on your machine. Configure locking, retention and capacity here." />
      <div className="grid lg:grid-cols-2 gap-4">
        <Card>
          <h2 className="font-semibold mb-3">Local PIN lock</h2>
          <p className="text-sm text-[--color-mist] mb-3">
            A quick secondary lock for when you step away. The full password remains the root of security;
            sessions expire after 12 hours regardless.
          </p>
          {pinEnabled && <Badge tone="good">PIN enabled</Badge>}
          <div className="flex gap-2 mt-3">
            <input className="vx-input" type="password" inputMode="numeric" placeholder="4+ digits"
              value={pin} onChange={(e) => setPin(e.target.value)} />
            <button className="vx-btn vx-btn-primary" onClick={() => savePin("set")} disabled={!pin}>Set</button>
            {pinEnabled && (
              <button className="vx-btn vx-btn-danger" onClick={() => savePin("clear")}>Remove</button>
            )}
          </div>
        </Card>

        <Card>
          <h2 className="font-semibold mb-3">Storage usage</h2>
          <div className="space-y-2 text-sm">
            <Row k="Total" v={fmtBytes(sys?.storage_used)} />
            <Row k="Projects (incl. exports)" v={fmtBytes(sys?.storage_by_dir?.projects)} />
            <Row k="Upload staging" v={fmtBytes(sys?.storage_by_dir?.uploads)} />
            <Row k="CPU load" v={String(sys?.cpu_load ?? "—")} />
            <Row k="Memory free" v={fmtBytes(sys?.mem_available)} />
            <Row k="GPU" v={<span className="text-xs">{sys?.gpu.note}</span>} />
          </div>
          <button className="vx-btn vx-btn-ghost text-xs mt-3" onClick={runCleanup}>Run cleanup now</button>
        </Card>

        <Card>
          <h2 className="font-semibold mb-3">Retention & limits</h2>
          <div className="space-y-3 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={cleanupEnabled} onChange={(e) => setCleanupEnabled(e.target.checked)} />
              Automatic cleanup of intermediate WAV files older than
              <input type="number" min="1" max="365" value={cleanupDays}
                onChange={(e) => setCleanupDays(parseInt(e.target.value) || 30)}
                className="vx-input w-20" /> days
            </label>
            <div>
              <label className="text-xs text-[--color-mist] block mb-1">Maximum upload size (GiB)</label>
              <input type="number" min="0.1" max="100" step="0.1" value={maxUpload}
                onChange={(e) => setMaxUpload(parseFloat(e.target.value) || 2)} className="vx-input w-32" />
            </div>
            <button className="vx-btn vx-btn-primary text-xs" disabled={busy} onClick={saveRetention}>Save retention</button>
            <p className="text-[11px] text-[--color-mist]">
              Transcripts, translations and exports are never auto-deleted — only bulky intermediate audio.
            </p>
          </div>
        </Card>

        <Card>
          <h2 className="font-semibold mb-3">Remote access (disabled by default)</h2>
          <div className="text-sm text-[--color-mist] space-y-2">
            <p>The engine listens on <span className="font-mono text-xs">127.0.0.1</span> only and the web
              server binds localhost by default. To use VOXBRIDGE from another device, place it behind a
              TLS reverse proxy you control, keep the owner password strong, and enable a PIN.</p>
            <ul className="list-disc pl-5 text-xs space-y-1">
              <li>No public registration, no public file URLs — every media request is session-checked.</li>
              <li>Uploaded files are never executed; filenames are treated as opaque data.</li>
              <li>Search engines are told not to index anything (headers + metadata).</li>
              <li>API keys for providers are stored only in the server-side database.</li>
            </ul>
          </div>
        </Card>
      </div>

      <Card className="mt-4">
        <h2 className="font-semibold mb-3">Recent engine activity</h2>
        <div className="text-xs font-mono space-y-1 max-h-48 overflow-y-auto vx-scroll">
          {logs.map((e) => (
            <div key={e.id} className="flex gap-2">
              <span className={e.level === "error" ? "text-red-300" : e.level === "warn" ? "text-amber-300" : "text-emerald-300"}>{e.level}</span>
              <span className="text-[--color-mist]">{new Date(e.ts * 1000).toLocaleTimeString()}</span>
              <span className="truncate">{e.message}</span>
            </div>
          ))}
          {logs.length === 0 && <div className="text-[--color-mist]">Quiet for now.</div>}
        </div>
      </Card>
      {toast && <div className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl text-sm border backdrop-blur-xl ${toast.tone === "bad" ? "bg-red-950/80 border-red-500/40 text-red-200" : "bg-emerald-950/80 border-emerald-500/40 text-emerald-200"}`}>{toast.msg}</div>}
    </div>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 border-b border-white/5 pb-1.5">
      <span className="text-[--color-mist]">{k}</span><span className="text-right">{v}</span>
    </div>
  );
}
