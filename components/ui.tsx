"use client";
// Small shared UI primitives for VOXBRIDGE.
import { useEffect, useRef, useState } from "react";

export function PageHeader({ title, subtitle, right }: {
  title: string; subtitle?: string; right?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
        {subtitle && <p className="text-sm text-[--color-mist] mt-1">{subtitle}</p>}
      </div>
      {right && <div className="flex gap-2">{right}</div>}
    </div>
  );
}

export function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`vx-card p-5 ${className}`}>{children}</div>;
}

export function Badge({ children, tone = "mute" }: { children: React.ReactNode; tone?: string }) {
  return <span className={`vx-badge vx-badge-${tone}`}>{children}</span>;
}

export function Progress({ value }: { value: number }) {
  return (
    <div className="vx-progress">
      <div style={{ width: `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%` }} />
    </div>
  );
}

export function Stat({ label, value, hint, tone = "violet" }: {
  label: string; value: React.ReactNode; hint?: string; tone?: string;
}) {
  return (
    <Card className="min-w-0">
      <div className="text-[11px] uppercase tracking-[0.12em] text-[--color-mist] mb-2">{label}</div>
      <div className={`text-2xl font-bold vx-${tone === "violet" ? "glow-text" : "glow-text"}`}>{value}</div>
      {hint && <div className="text-xs text-[--color-mist] mt-1">{hint}</div>}
    </Card>
  );
}

export function Toast({ msg, tone }: { msg: string | null; tone?: "bad" | "good" }) {
  if (!msg) return null;
  return (
    <div className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl text-sm border backdrop-blur-xl max-w-md ${tone === "bad" ? "bg-red-950/80 border-red-500/40 text-red-200" : "bg-emerald-950/80 border-emerald-500/40 text-emerald-200"}`}>
      {msg}
    </div>
  );
}

export function useToast() {
  const [toast, setToast] = useState<{ msg: string; tone: "bad" | "good" } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function show(msg: string, tone: "bad" | "good" = "good") {
    setToast({ msg, tone });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), 4200);
  }
  return { toast, show };
}

export function Waveform({ peaks, className = "h-16" }: { peaks: number[] | null; className?: string }) {
  if (!peaks || peaks.length === 0) {
    return <div className={`${className} rounded-lg bg-white/5`} />;
  }
  const n = peaks.length;
  const bars = 96;
  const step = Math.max(1, Math.floor(n / bars));
  const vals: number[] = [];
  for (let i = 0; i < bars; i++) {
    let m = 0;
    for (let j = i * step; j < Math.min(n, (i + 1) * step); j++) m = Math.max(m, peaks[j]);
    vals.push(m);
  }
  return (
    <div className={`${className} flex items-center gap-[2px]`}>
      {vals.map((v, i) => (
        <div key={i} className="flex-1 rounded-sm min-h-[2px]"
          style={{
            height: `${Math.max(6, v * 100)}%`,
            background: `linear-gradient(180deg, #8b5cf6, #4f8dff)`,
            opacity: 0.35 + v * 0.65,
          }} />
      ))}
    </div>
  );
}

export function Thumb({ pid, path, kind, className = "" }: {
  pid: string; path: string | null; kind: string; className?: string;
}) {
  const rel = path ? path.split("/").pop() : null;
  if (kind === "audio") {
    return (
      <div className={`flex items-center justify-center bg-gradient-to-br from-[#141a3a] to-[#0c1230] ${className}`}>
        <span className="text-2xl opacity-60">♪</span>
      </div>
    );
  }
  return rel
    // eslint-disable-next-line @next/next/no-img-element
    ? <img src={`/api/media/${pid}/${rel}`} alt="thumbnail" className={`object-cover ${className}`} loading="lazy" />
    : <div className={`bg-gradient-to-br from-[#141a3a] to-[#0c1230] ${className}`} />;
}

export function Empty({ icon, title, hint, action }: {
  icon: string; title: string; hint?: string; action?: React.ReactNode;
}) {
  return (
    <Card className="text-center py-12">
      <div className="text-4xl mb-3 opacity-50">{icon}</div>
      <div className="font-semibold mb-1">{title}</div>
      {hint && <div className="text-sm text-[--color-mist] mb-4 max-w-md mx-auto">{hint}</div>}
      {action}
    </Card>
  );
}

export function Confirm({ open, title, body, onConfirm, onCancel, danger }: {
  open: boolean; title: string; body: string;
  onConfirm: () => void; onCancel: () => void; danger?: boolean;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onCancel}>
      <div className="vx-card p-6 max-w-md w-full" onClick={(e) => e.stopPropagation()}>
        <h3 className="font-bold mb-2">{title}</h3>
        <p className="text-sm text-[--color-mist] mb-5">{body}</p>
        <div className="flex justify-end gap-2">
          <button className="vx-btn vx-btn-ghost" onClick={onCancel}>Cancel</button>
          <button className={`vx-btn ${danger ? "vx-btn-danger" : "vx-btn-primary"}`} onClick={onConfirm}>
            Confirm
          </button>
        </div>
      </div>
    </div>
  );
}

export function useNow(intervalMs = 1000) {
  const [t, setT] = useState(Date.now());
  useEffect(() => {
    const x = setInterval(() => setT(Date.now()), intervalMs);
    return () => clearInterval(x);
  }, [intervalMs]);
  return t;
}
