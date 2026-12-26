"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

export default function SetupPage() {
  const router = useRouter();
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (pw !== pw2) { setError("Passwords do not match."); return; }
    if (pw.length < 8) { setError("Use at least 8 characters."); return; }
    setBusy(true);
    const res = await fetch("/api/auth/setup", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: pw }),
    });
    setBusy(false);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { setError(data.error || "Setup failed."); return; }
    router.push("/dashboard");
    router.refresh();
  }

  const strength = Math.min(4, Math.floor(pw.length / 4) + (/[A-Z]/.test(pw) ? 1 : 0) + (/[0-9\W]/.test(pw) ? 1 : 0) - (pw.length >= 8 ? 1 : 0));

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div className="vx-card w-full max-w-md p-8 vx-fade-in">
        <div className="flex items-center gap-3 mb-2">
          <div className="vx-logo-mark">VX</div>
          <div>
            <div className="font-bold text-lg tracking-tight">VOXBRIDGE</div>
            <div className="text-[10px] tracking-[0.2em] text-[--color-mist]">PRIVATE AI TRANSLATION STUDIO</div>
          </div>
        </div>
        <h1 className="text-xl font-bold mt-6 mb-1">Create your owner account</h1>
        <p className="text-sm text-[--color-mist] mb-6">
          This studio belongs to a single owner. There is no registration and no social login —
          only this password, hashed locally with scrypt.
        </p>
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="text-xs text-[--color-mist] block mb-1.5">Owner password</label>
            <input type="password" className="vx-input" value={pw} onChange={(e) => setPw(e.target.value)}
              placeholder="At least 8 characters" autoFocus />
            <div className="flex gap-1 mt-2">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className={`h-1 flex-1 rounded ${i < strength ? "bg-gradient-to-r from-violet-500 to-blue-400" : "bg-white/10"}`} />
              ))}
            </div>
          </div>
          <div>
            <label className="text-xs text-[--color-mist] block mb-1.5">Confirm password</label>
            <input type="password" className="vx-input" value={pw2} onChange={(e) => setPw2(e.target.value)} />
          </div>
          {error && <div className="text-sm text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">{error}</div>}
          <button className="vx-btn vx-btn-primary w-full" disabled={busy}>
            {busy ? "Creating…" : "Create account & enter studio"}
          </button>
          <p className="text-[11px] text-[--color-mist] text-center">
            Passwords are hashed with scrypt (N=16384) and never leave this machine.
          </p>
        </form>
      </div>
    </div>
  );
}
