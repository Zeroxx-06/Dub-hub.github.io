// VOXBRIDGE private auth: single owner, scrypt password, HMAC session cookies, PIN lock.
// All state lives on the local disk; nothing is sent to third parties.
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "fs";
import path from "path";

export const STORAGE_DIR = path.join(process.cwd(), "storage");
const AUTH_FILE = path.join(STORAGE_DIR, "auth.json");
const SESSION_SECRET_FILE = path.join(STORAGE_DIR, "session-secret");
const SESSIONS_FILE = path.join(STORAGE_DIR, "sessions.json");
export const ENGINE_DIR = path.join(process.cwd(), "storage");
export const ENGINE_SECRET_FILE = path.join(STORAGE_DIR, "engine-secret");
export const UPLOAD_TMP = path.join(STORAGE_DIR, "uploads");
export const PROJECTS_DIR = path.join(STORAGE_DIR, "projects");

const SESSION_TTL = 60 * 60 * 12; // 12 hours

export type AuthState = {
  initialized: boolean;
  password: { salt: string; hash: string } | null;
  pin: { salt: string; hash: string } | null;
  created_at: number;
};

function ensureDirs() {
  for (const d of [STORAGE_DIR, UPLOAD_TMP, PROJECTS_DIR]) {
    if (!existsSync(d)) mkdirSync(d, { recursive: true });
  }
}

export function sessionSecret(): string {
  ensureDirs();
  if (!existsSync(SESSION_SECRET_FILE)) {
    writeFileSync(SESSION_SECRET_FILE, randomBytes(48).toString("base64url"), { mode: 0o600 });
  }
  return readFileSync(SESSION_SECRET_FILE, "utf8").trim();
}

export function readAuth(): AuthState {
  ensureDirs();
  if (!existsSync(AUTH_FILE)) {
    return { initialized: false, password: null, pin: null, created_at: 0 };
  }
  try {
    return JSON.parse(readFileSync(AUTH_FILE, "utf8"));
  } catch {
    return { initialized: false, password: null, pin: null, created_at: 0 };
  }
}

function writeAuth(state: AuthState) {
  ensureDirs();
  writeFileSync(AUTH_FILE, JSON.stringify(state), { mode: 0o600 });
}

export function hashPassword(password: string): { salt: string; hash: string } {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString("hex");
  return { salt, hash };
}

export function verifyPassword(password: string, stored: { salt: string; hash: string }): boolean {
  const test = scryptSync(password, stored.salt, 64, { N: 16384, r: 8, p: 1 });
  const ref = Buffer.from(stored.hash, "hex");
  return test.length === ref.length && timingSafeEqual(test, ref);
}

export function setupOwner(password: string): AuthState {
  if (password.length < 8) throw new Error("Password must be at least 8 characters.");
  const state: AuthState = {
    initialized: true,
    password: hashPassword(password),
    pin: null,
    created_at: Date.now(),
  };
  writeAuth(state);
  return state;
}

export function setPin(pin: string) {
  const state = readAuth();
  if (pin.length < 4) throw new Error("PIN must be at least 4 digits.");
  state.pin = hashPassword(pin);
  writeAuth(state);
}

export function clearPin() {
  const state = readAuth();
  state.pin = null;
  writeAuth(state);
}

export function loginOwner(password: string): boolean {
  const state = readAuth();
  if (!state.initialized || !state.password) return false;
  return verifyPassword(password, state.password);
}

export function verifyPin(pin: string): boolean {
  const state = readAuth();
  if (!state.pin) return false;
  return verifyPassword(pin, state.pin);
}

// ---------------------------------------------------------------- sessions
type SessionRecord = { exp: number; locked: boolean };

function sessions(): Record<string, SessionRecord> {
  ensureDirs();
  if (!existsSync(SESSIONS_FILE)) return {};
  try {
    return JSON.parse(readFileSync(SESSIONS_FILE, "utf8"));
  } catch {
    return {};
  }
}

function saveSessions(s: Record<string, SessionRecord>) {
  writeFileSync(SESSIONS_FILE, JSON.stringify(s), { mode: 0o600 });
}

function sign(value: string): string {
  return createHmac("sha256", sessionSecret()).update(value).digest("base64url");
}

export function createSession(): string {
  const token = randomBytes(32).toString("base64url");
  const rec: SessionRecord = { exp: Math.floor(Date.now() / 1000) + SESSION_TTL, locked: false };
  const s = sessions();
  // prune expired
  const t = Math.floor(Date.now() / 1000);
  for (const k of Object.keys(s)) if (s[k].exp < t) delete s[k];
  s[token] = rec;
  saveSessions(s);
  const payload = Buffer.from(JSON.stringify({ t: token, e: rec.exp })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

export function readSession(cookieValue: string | undefined): { valid: boolean; locked: boolean } {
  if (!cookieValue || !cookieValue.includes(".")) return { valid: false, locked: false };
  const [payload, sig] = cookieValue.split(".");
  if (sign(payload) !== sig) return { valid: false, locked: false };
  let token: string | null = null;
  let exp = 0;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    token = data.t;
    exp = data.e;
  } catch {
    return { valid: false, locked: false };
  }
  const s = sessions();
  const rec = token ? s[token] : undefined;
  if (!token || !rec || rec.exp < Math.floor(Date.now() / 1000) || rec.exp !== exp) {
    return { valid: false, locked: false };
  }
  return { valid: true, locked: rec.locked };
}

export function destroySession(cookieValue: string | undefined) {
  if (!cookieValue || !cookieValue.includes(".")) return;
  try {
    const [payload] = cookieValue.split(".");
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    const s = sessions();
    delete s[data.t];
    saveSessions(s);
  } catch {
    /* ignore */
  }
}

export function setLockState(cookieValue: string | undefined, locked: boolean) {
  if (!cookieValue || !cookieValue.includes(".")) return;
  try {
    const [payload] = cookieValue.split(".");
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    const s = sessions();
    if (s[data.t]) {
      s[data.t].locked = locked;
      saveSessions(s);
    }
  } catch {
    /* ignore */
  }
}

export function engineSecret(): string {
  ensureDirs();
  // the engine writes this at startup; the Next proxy reads it
  for (let i = 0; i < 50; i++) {
    if (existsSync(ENGINE_SECRET_FILE)) return readFileSync(ENGINE_SECRET_FILE, "utf8").trim();
    if (i % 10 === 0) {
      // engine not up: spawn it once via the supervisor script
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require("child_process").execSync(
          `bash ${path.join(process.cwd(), "scripts", "start-engine.sh")}`,
          { timeout: 15000, stdio: "ignore" });
      } catch {
        /* retried below */
      }
    }
    const start = Date.now();
    while (Date.now() - start < 400) { /* tiny busy wait */ }
  }
  return "";
}

export function safeName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._ -]/g, "_").replace(/\.\./g, "_").slice(0, 180) || "file";
}
