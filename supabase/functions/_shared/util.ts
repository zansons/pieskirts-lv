import { createClient, type SupabaseClient } from "./deps.ts";

export const MAX_BODY_BYTES = 100_000;

export function env(name: string, fallback?: string): string {
  const v = Deno.env.get(name);
  if (v === undefined || v === "") {
    if (fallback !== undefined) return fallback;
    throw new Error("missing env " + name);
  }
  return v;
}

// New API keys (sb_secret_...) are injected as SUPABASE_SECRET_KEYS; legacy projects have SUPABASE_SERVICE_ROLE_KEY.
export function secretKey(): string {
  const keys = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (keys) { try { const k = JSON.parse(keys); if (k["default"]) return k["default"]; } catch (_) { /* fall through */ } }
  return env("SUPABASE_SERVICE_ROLE_KEY");
}
export function publishableKey(): string {
  const keys = Deno.env.get("SUPABASE_PUBLISHABLE_KEYS");
  if (keys) { try { const k = JSON.parse(keys); if (k["default"]) return k["default"]; } catch (_) { /* fall through */ } }
  return env("SUPABASE_ANON_KEY");
}

export function adminClient(): SupabaseClient {
  return createClient(env("SUPABASE_URL"), secretKey(), { auth: { persistSession: false, autoRefreshToken: false } });
}
export function publicClient(): SupabaseClient {
  return createClient(env("SUPABASE_URL"), publishableKey(), { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const data = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const buf = await crypto.subtle.digest("SHA-256", data as BufferSource);
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomHex(bytes = 32): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return Array.from(a).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function timingSafeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a), eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

export async function readJson(req: Request, limit = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  const len = Number(req.headers.get("content-length") || "0");
  if (len > limit) throw new HttpError(413, "too_large");
  const text = await req.text();
  if (new TextEncoder().encode(text).length > limit) throw new HttpError(413, "too_large");
  if (!text) return {};
  try {
    const v = JSON.parse(text);
    if (v === null || typeof v !== "object" || Array.isArray(v)) throw new Error("not an object");
    return v as Record<string, unknown>;
  } catch (_) { throw new HttpError(400, "bad_json"); }
}

export class HttpError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers },
  });
}

export function str(v: unknown, max: number): string {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") throw new HttpError(400, "invalid");
  const s = String(v).trim();
  if (s.length > max) throw new HttpError(400, "invalid");
  return s;
}

export const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[A-Za-z]{2,}$/;

export function clientIp(req: Request): string {
  return (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || req.headers.get("cf-connecting-ip") || "0.0.0.0";
}

// Daily salted IP hash: the raw IP is never stored.
export async function ipHash(req: Request): Promise<string> {
  const day = new Date().toISOString().slice(0, 10);
  return await sha256Hex(env("IP_HASH_SALT", "change-me") + ":" + day + ":" + clientIp(req));
}

export function rigaDate(d = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Riga", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export async function rateLimit(db: SupabaseClient, key: string, windowSeconds: number, max: number): Promise<boolean> {
  const { data, error } = await db.rpc("hit_rate_limit", { p_key: key, p_window_seconds: windowSeconds, p_max: max });
  if (error) throw error;
  return data === true;
}
