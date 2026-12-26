"use client";
// Root gate: answers 200 directly and routes the owner to the right place.
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import AuthPanel from "@/components/auth-panel";

export default function RootGate() {
  const router = useRouter();
  const [initialized, setInitialized] = useState<boolean | null>(null);

  useEffect(() => {
    fetch("/api/auth/status").then((r) => r.json()).then((d) => {
      setInitialized(!!d.initialized);
    }).catch(() => setInitialized(false));
  }, []);

  useEffect(() => {
    if (initialized) router.replace("/login");
  }, [initialized, router]);

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      {initialized === null ? (
        <div className="text-[--color-mist] text-sm">Checking studio…</div>
      ) : initialized ? (
        <AuthPanel mode="login" />
      ) : (
        <AuthPanel mode="setup" />
      )}
    </div>
  );
}
