import { NextRequest, NextResponse } from "next/server";
import {
  setupOwner, loginOwner, createSession, destroySession, readAuth,
  setPin, clearPin, verifyPin, setLockState,
} from "@/lib/auth";

const COOKIE = "vx_session";
const COOKIE_OPTS = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: false, // preview gateway terminates TLS; cookie still same-origin
  path: "/",
};

export async function GET(req: NextRequest) {
  const { pathname } = new URL(req.url);
  if (pathname.endsWith("/status")) {
    const auth = readAuth();
    return NextResponse.json({ initialized: auth.initialized, pin_enabled: !!auth.pin });
  }
  return NextResponse.json({ error: "unknown endpoint" }, { status: 404 });
}

export async function POST(req: NextRequest) {
  const { pathname } = new URL(req.url);
  let body: Record<string, string> = {};
  try { body = await req.json(); } catch { /* empty */ }

  if (pathname.endsWith("/setup")) {
    const auth = readAuth();
    if (auth.initialized) {
      return NextResponse.json({ error: "Owner account already exists." }, { status: 409 });
    }
    try {
      setupOwner(body.password || "");
    } catch (e: unknown) {
      return NextResponse.json({ error: (e as Error).message }, { status: 400 });
    }
    const token = createSession();
    const res = NextResponse.json({ ok: true });
    res.cookies.set(COOKIE, token, COOKIE_OPTS);
    return res;
  }
  if (pathname.endsWith("/login")) {
    if (!loginOwner(body.password || "")) {
      return NextResponse.json({ error: "Incorrect password." }, { status: 401 });
    }
    const token = createSession();
    const res = NextResponse.json({ ok: true });
    res.cookies.set(COOKIE, token, COOKIE_OPTS);
    return res;
  }
  if (pathname.endsWith("/logout")) {
    destroySession(req.cookies.get(COOKIE)?.value);
    const res = NextResponse.json({ ok: true });
    res.cookies.set(COOKIE, "", { ...COOKIE_OPTS, maxAge: 0 });
    return res;
  }
  if (pathname.endsWith("/lock")) {
    setLockState(req.cookies.get(COOKIE)?.value, true);
    return NextResponse.json({ ok: true });
  }
  if (pathname.endsWith("/unlock")) {
    if (!verifyPin(body.pin || "")) {
      return NextResponse.json({ error: "Incorrect PIN." }, { status: 401 });
    }
    setLockState(req.cookies.get(COOKIE)?.value, false);
    return NextResponse.json({ ok: true });
  }
  if (pathname.endsWith("/pin")) {
    if (body.action === "set") {
      try { setPin(body.pin || ""); } catch (e: unknown) {
        return NextResponse.json({ error: (e as Error).message }, { status: 400 });
      }
      return NextResponse.json({ ok: true });
    }
    if (body.action === "clear") {
      clearPin();
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: "unknown action" }, { status: 400 });
  }
  return NextResponse.json({ error: "unknown endpoint" }, { status: 404 });
}
