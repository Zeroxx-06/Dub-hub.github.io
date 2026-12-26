// Authenticated proxy to the loopback-only FastAPI engine.
// Pages and the frontend never talk to the engine directly.
import { NextRequest, NextResponse } from "next/server";
import { engineSecret } from "@/lib/auth";

async function handler(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const target = `http://127.0.0.1:8765/engine/${path.join("/")}${req.nextUrl.search}`;
  const secret = engineSecret();
  if (!secret) {
    return NextResponse.json({ error: "engine not reachable" }, { status: 503 });
  }
  const headers: Record<string, string> = { "X-Engine-Secret": secret };
  let body: ArrayBuffer | undefined;
  if (!["GET", "HEAD"].includes(req.method)) {
    body = await req.arrayBuffer();
    headers["Content-Type"] = req.headers.get("content-type") || "application/json";
  }
  const upstream = await fetch(target, {
    method: req.method,
    headers,
    body,
    cache: "no-store",
  });
  // SSE / streaming pass-through
  const ct = upstream.headers.get("content-type") || "";
  const resHeaders = new Headers();
  resHeaders.set("Content-Type", ct || "application/json");
  resHeaders.set("Cache-Control", "no-store");
  resHeaders.set("X-Robots-Tag", "noindex");
  if (ct.includes("text/event-stream")) {
    return new NextResponse(upstream.body, { status: upstream.status, headers: resHeaders });
  }
  const data = await upstream.arrayBuffer();
  return new NextResponse(data, { status: upstream.status, headers: resHeaders });
}

export const GET = handler;
export const POST = handler;
export const PUT = handler;
export const DELETE = handler;
export const PATCH = handler;
