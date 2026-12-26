"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

export default function LockPage() {
  const router = useRouter();
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch("/api/auth/unlock", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin }),
    });
    if (!res.ok) {
      setError("Incorrect PIN.");
      setPin("");
      return;
    }
    router.push("/dashboard");
    router.refresh();
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div className="vx-card w-full max-w-sm p-8 text-center vx-fade-in">
        <div className="mx-auto vx-logo-mark mb-4">VX</div>
        <h1 className="text-lg font-bold mb-1">Studio locked</h1>
        <p className="text-sm text-[--color-mist] mb-6">Enter your local PIN to continue.</p>
        <form onSubmit={submit} className="space-y-4">
          <input type="password" inputMode="numeric" className="vx-input text-center text-lg tracking-[0.4em]"
            placeholder="••••" value={pin} onChange={(e) => setPin(e.target.value)} autoFocus />
          {error && <div className="text-sm text-red-300">{error}</div>}
          <button className="vx-btn vx-btn-primary w-full">Unlock</button>
        </form>
      </div>
    </div>
  );
}
