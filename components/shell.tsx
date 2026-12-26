"use client";
// VOXBRIDGE app shell: cinematic sidebar navigation + topbar with lock/logout.
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { api, useEvents } from "@/lib/client";

const NAV = [
  { group: "Studio", items: [
    { href: "/dashboard", label: "Dashboard", icon: "◈" },
    { href: "/upload", label: "Upload Center", icon: "⬆" },
    { href: "/projects/new", label: "New Project", icon: "✦" },
    { href: "/languages", label: "Languages", icon: "◎" },
  ]},
  { group: "Work", items: [
    { href: "/queue", label: "Processing Queue", icon: "≡" },
    { href: "/history", label: "Project History", icon: "▤" },
  ]},
  { group: "Library", items: [
    { href: "/voices", label: "Voice Library", icon: "◉" },
    { href: "/glossary", label: "Glossary", icon: "字" },
  ]},
  { group: "System", items: [
    { href: "/settings/models", label: "Models & Providers", icon: "⚙" },
    { href: "/settings/privacy", label: "Privacy & Storage", icon: "⛨" },
  ]},
];

export default function Shell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const events = useEvents();
  const recent = events[0];

  async function logout() {
    await api("/api/auth/logout", { method: "POST", body: JSON.stringify({}) });
    router.push("/login");
    router.refresh();
  }
  async function lock() {
    await api("/api/auth/lock", { method: "POST", body: JSON.stringify({}) });
    router.push("/lock");
    router.refresh();
  }

  return (
    <div className="flex min-h-screen">
      <aside className={`fixed lg:sticky top-0 h-screen w-60 shrink-0 z-40 flex flex-col border-r border-white/5 bg-[#080d1f]/90 backdrop-blur-xl transition-transform duration-300 ${open ? "translate-x-0" : "-translate-x-full lg:translate-x-0"}`}>
        <div className="flex items-center gap-3 px-5 py-5">
          <div className="vx-logo-mark">VX</div>
          <div>
            <div className="font-bold tracking-tight text-[15px] leading-none">VOXBRIDGE</div>
            <div className="text-[9.5px] text-[--color-mist] tracking-[0.18em] mt-1">PRIVATE AI STUDIO</div>
          </div>
        </div>
        <nav className="flex-1 overflow-y-auto vx-scroll px-3 pb-4">
          {NAV.map((g) => (
            <div key={g.group} className="mb-4">
              <div className="px-2 mb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-[--color-mist]/60">{g.group}</div>
              {g.items.map((it) => {
                const active = pathname === it.href || (it.href !== "/dashboard" && pathname.startsWith(it.href));
                return (
                  <Link key={it.href} href={it.href} onClick={() => setOpen(false)}
                    className={`vx-sidebar-link ${active ? "active" : ""}`}>
                    <span className="w-4 text-center opacity-80">{it.icon}</span>{it.label}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>
        <div className="px-3 pb-4 space-y-1.5">
          {recent && (
            <div className="text-[11px] text-[--color-mist] px-2 truncate" title={recent.message}>
              <span className={`inline-block w-1.5 h-1.5 rounded-full mr-1.5 ${recent.level === "error" ? "bg-red-400" : recent.level === "warn" ? "bg-amber-400" : "bg-emerald-400"}`} />
              {recent.message.slice(0, 40)}
            </div>
          )}
          <div className="flex gap-2">
            <button className="vx-btn vx-btn-ghost flex-1 text-xs" onClick={lock}>Lock</button>
            <button className="vx-btn vx-btn-ghost flex-1 text-xs" onClick={logout}>Logout</button>
          </div>
        </div>
      </aside>
      {open && <div className="fixed inset-0 bg-black/60 z-30 lg:hidden" onClick={() => setOpen(false)} />}
      <div className="flex-1 min-w-0">
        <header className="sticky top-0 z-20 flex items-center gap-3 px-4 lg:px-8 py-3 border-b border-white/5 bg-[#060a18]/80 backdrop-blur-xl">
          <button className="lg:hidden vx-btn vx-btn-ghost px-3" onClick={() => setOpen(!open)} aria-label="Menu">☰</button>
          <div className="flex-1" />
          <div className="hidden md:flex items-center gap-2 text-xs text-[--color-mist]">
            <span className="vx-pulse-dot" /> Engine online
          </div>
        </header>
        <main className="px-4 lg:px-8 py-6 max-w-[1400px] mx-auto vx-fade-in">{children}</main>
      </div>
    </div>
  );
}
