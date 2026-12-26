"use client";
// Shared owner credential panel used by /, /setup and /login.
import { useState } from "react";
import { useRouter } from "next/navigation";

export default function AuthPanel({ mode }: { mode: "setup" | "login" }) {
  const router = useRouter();
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (mode === "setup") {
      if (pw !== pw2) { setError("Passwords do not match."); return; }
      if (pw.length < 8) { setError("Use at least 8 characters."); return; }
    }
    setBusy(true);
    const res = await fetch(`/api/auth/${mode}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: pw }),
    });
    setBusy(false);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data.error || (mode === "setup" ? "Setup failed." : "Incorrect password."));
      return;
    }
    router.push("/dashboard");
    router.refresh();
  }

  const strength = Math.min(4, Math.floor(pw.length / 4)
    + (/[A-Z]/.test(pw) ? 1 : 0) + (/[0-9\W]/.test(pw) ? 1 : 0) - (pw.length >= 8 ? 1 : 0));

  return (
    <div className="vx-card w-full max-w-md p-8 vx-fade-in">
      <div className="flex items-center gap-3 mb-2">
        <div className="vx-logo-mark">VX</div>
        <div>
          <div className="font-bold text-lg tracking-tight">VOXBRIDGE</div>
          <div className="text-[10px] tracking-[0.2em] text-[--color-mist]">PRIVATE AI TRANSLATION STUDIO</div>
        </div>
      </div>
      <h1 className="text-xl font-bold mt-6 mb-1">
        {mode === "setup" ? "Create your owner account" : "Welcome back"}
      </h1>
      <p className="text-sm text-[--color-mist] mb-6">
        {mode === "setup"
          ? "This studio belongs to a single owner. There is no registration and no social login — only this password, hashed locally with scrypt."
          : "Every Voice. Every Language."}
      </p>
      <form onSubmit={submit} className="space-y-4">
        <input type="password" className="vx-input" autoFocus
          placeholder={mode === "setup" ? "At least 8 characters" : "Owner password"}
          value={pw} onChange={(e) => setPw(e.target.value)} />
        {mode === "setup" && (
          <>
            <div className="flex gap-1">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className={`h-1 flex-1 rounded ${i < strength ? "bg-gradient-to-r from-violet-500 to-blue-400" : "bg-white/10"}`} />
              ))}
            </div>
            <input type="password" className="vx-input" placeholder="Confirm password"
              value={pw2} onChange={(e) => setPw2(e.target.value)} />
          </>
        )}
        {error && <div className="text-sm text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">{error}</div>}
        <button className="vx-btn vx-btn-primary w-full" disabled={busy}>
          {busy ? "Working…" : mode === "setup" ? "Create account & enter studio" : "Enter studio"}
        </button>
      </form>
      <p className="text-[11px] text-[--color-mist] mt-6 text-center">
        Private single-user installation · no public registration · no indexing · scrypt-hashed password
      </p>
    </div>
  );
}
