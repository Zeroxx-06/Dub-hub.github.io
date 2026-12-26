import { NextRequest, NextResponse } from "next/server";
import { readSession } from "@/lib/auth";

const PUBLIC_PREFIXES = ["/api/auth", "/setup", "/login", "/lock", "/"];

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const isPublic = PUBLIC_PREFIXES.some((p) => pathname.startsWith(p));
  const sess = readSession(req.cookies.get("vx_session")?.value);
  const res = NextResponse.next();

  // privacy hardening: never allow indexing
  res.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("Referrer-Policy", "no-referrer");

  if (isPublic) return res;
  if (!sess.valid) {
    if (pathname.startsWith("/api/")) {
      return new NextResponse(JSON.stringify({ error: "authentication required" }), {
        status: 401,
        headers: { "Content-Type": "application/json", "X-Robots-Tag": "noindex" },
      });
    }
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }
  if (sess.locked && pathname !== "/lock") {
    const url = req.nextUrl.clone();
    url.pathname = "/lock";
    return NextResponse.redirect(url);
  }
  return res;
}

export const config = {
  runtime: "nodejs",
  matcher: ["/((?!_next|favicon.ico|robots.txt).*)"],
};
