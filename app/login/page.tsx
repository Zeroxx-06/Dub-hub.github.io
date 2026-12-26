"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

export default function LoginPage() {
  const router = useRouter();
  const [pw, setPw] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [initialized, setInitialized] = useState<boolean | null>(null);

  useEffect(() => {
    fetch("/api/auth/status").then((r) => r.json()).then((d) => {
      setInitialized(d.initialized);
      if (!d.initialized) router.replace("/setup");
    });
  }, [router]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    const res = await fetch("/api/auth/login", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: pw }),
    });
    setBusy(false);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data.error || "Login failed.");
      return;
    }
    router.push("/dashboard");
    router.refresh();
  }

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
        <h1 className="text-xl font-bold mt-6 mb-1">Welcome back</h1>
        <p className="text-sm text-[--color-mist] mb-6">Every Voice. Every Language.</p>
        {initialized === null ? (
          <div className="text-sm text-[--color-mist]">Checking studio…</div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <input type="password" className="vx-input" placeholder="Owner password"
              value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
            {error && <div className="text-sm text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">{error}</div>}
            <button className="vx-btn vx-btn-primary w-full" disabled={busy}>
              {busy ? "Unlocking…" : "Enter studio"}
            </button>
          </form>
        )}
        <p className="text-[11px] text-[--color-mist] mt-6 text-center">
          Private single-user installation · no public registration · no indexing
        </p>
      </div>
    </div>
  );
}
