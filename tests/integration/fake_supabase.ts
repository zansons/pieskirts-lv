// LOCAL TEST ONLY: a tiny stand-in for the Supabase API gateway so the real Edge Functions, SQL and box
// scripts can be tested end to end without Docker. REST goes to a real PostgREST on the real migrated
// schema; Auth and Storage are minimal fakes (Storage RLS is enforced by running the INSERT as the user).
import pg from "npm:pg@8.13.1";
import { handle as submitIntake } from "../../supabase/functions/submit-intake/index.ts";
import { handle as requestLogin } from "../../supabase/functions/request-login/index.ts";
import { handle as botApi } from "../../supabase/functions/bot-api/index.ts";
import { handle as sendMail } from "../../supabase/functions/send-mail/index.ts";
import { handle as retention } from "../../supabase/functions/retention/index.ts";

const E = (k: string) => Deno.env.get(k) || "";
export const SECRET = E("TEST_SECRET_KEY"), PUB = E("TEST_PUBLISHABLE_KEY"), JWT_SECRET = E("TEST_JWT_SECRET");
export const pool = new pg.Pool({ host: E("PGHOST"), user: "postgres", database: "postgres", max: 4 });
export const otpSent: string[] = [];
const blobs = new Map<string, Uint8Array>();
const usedHashes = new Set<string>();

const b64url = (b: Uint8Array | string) => btoa(typeof b === "string" ? b : String.fromCharCode(...b)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
export async function jwt(claims: Record<string, unknown>): Promise<string> {
  const head = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64url(new TextEncoder().encode(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, ...claims })));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(JWT_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(head + "." + body)));
  return head + "." + body + "." + b64url(sig);
}
function who(req: Request): { role: string; sub: string } {
  const bearer = (req.headers.get("authorization") || "").replace(/^Bearer /, "");
  const tok = bearer || req.headers.get("apikey") || "";
  if (tok.split(".").length === 3) {
    const p = JSON.parse(atob(tok.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return { role: p.role, sub: p.sub || "" };
  }
  if (tok === SECRET) return { role: "service_role", sub: "" };
  if (tok === PUB) return { role: "anon", sub: "" };
  return { role: "none", sub: "" };
}
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });

async function rest(req: Request, path: string): Promise<Response> {
  const w = who(req);
  if (w.role === "none") return J({ message: "no key" }, 401);
  const h = new Headers();
  for (const k of ["content-type", "accept", "prefer", "range", "range-unit", "accept-profile", "content-profile"]) { const v = req.headers.get(k); if (v) h.set(k, v); }
  h.set("authorization", "Bearer " + await jwt({ role: w.role, sub: w.sub || undefined }));
  const url = new URL(req.url);
  const r = await fetch(E("PGRST_URL") + path + url.search, { method: req.method, headers: h, body: ["GET", "HEAD"].includes(req.method) ? undefined : await req.arrayBuffer() });
  const out = new Headers();
  for (const k of ["content-type", "content-range"]) { const v = r.headers.get(k); if (v) out.set(k, v); }
  const buf = await r.arrayBuffer();
  return new Response([204, 205, 304].includes(r.status) ? null : buf, { status: r.status, headers: out });
}

async function storageInsert(name: string, size: number, w: { role: string; sub: string }) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    if (w.role !== "service_role") {
      await c.query("select set_config('role', $1, true), set_config('request.jwt.claim.sub', $2, true)", [w.role === "authenticated" ? "authenticated" : "anon", w.sub]);
    }
    await c.query("insert into storage.objects (bucket_id, name, metadata) values ('case-files', $1, $2)", [name, JSON.stringify({ size })]);
    await c.query("commit");
  } catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
}

async function storage(req: Request, path: string): Promise<Response> {
  const w = who(req);
  const url = new URL(req.url);
  let m;
  if (req.method === "GET" && (m = /^\/bucket\/(.+)$/.exec(path))) return J({ id: m[1], name: m[1], public: false });
  if (req.method === "POST" && (m = /^\/object\/sign\/case-files\/(.+)$/.exec(path))) {
    if (w.role !== "service_role") {
      const c = await pool.connect();
      try {
        await c.query("begin");
        await c.query("select set_config('role', 'authenticated', true), set_config('request.jwt.claim.sub', $1, true)", [w.sub]);
        const r = await c.query("select 1 from storage.objects where bucket_id = 'case-files' and name = $1", [m[1]]);
        await c.query("rollback");
        if (!r.rowCount) return J({ message: "Object not found" }, 400);
      } finally { c.release(); }
    }
    if (!blobs.has(m[1])) return J({ message: "Object not found" }, 400);
    return J({ signedURL: "/object/sign/case-files/" + m[1] + "?token=t" });
  }
  if (req.method === "GET" && (m = /^\/object\/sign\/case-files\/(.+)$/.exec(path))) {
    const b = blobs.get(decodeURIComponent(m[1]));
    return b ? new Response(b as unknown as BodyInit) : J({ message: "not found" }, 404);
  }
  if (req.method === "POST" && (m = /^\/object\/upload\/sign\/case-files\/(.+)$/.exec(path))) {
    if (w.role !== "service_role") return J({ message: "forbidden" }, 403);
    return J({ url: "/object/upload/sign/case-files/" + m[1] + "?token=up" });
  }
  if (req.method === "PUT" && (m = /^\/object\/upload\/sign\/case-files\/(.+)$/.exec(path)) && url.searchParams.get("token") === "up") {
    const name = decodeURIComponent(m[1]);
    const data = new Uint8Array(await req.arrayBuffer());
    await storageInsert(name, data.length, { role: "service_role", sub: "" });
    blobs.set(name, data);
    return J({ Key: "case-files/" + name });
  }
  if (req.method === "POST" && (m = /^\/object\/case-files\/(.+)$/.exec(path))) { // client upload with RLS
    const name = decodeURIComponent(m[1]);
    let data: Uint8Array;
    if ((req.headers.get("content-type") || "").startsWith("multipart/form-data")) { // storage-js sends Blobs as multipart
      // Deno's formData() drops parts with an empty name, which is what storage-js sends, so parse by hand.
      const raw = new Uint8Array(await req.arrayBuffer());
      const s = Array.from(raw, (b) => String.fromCharCode(b)).join("");
      const boundary = "--" + (req.headers.get("content-type") || "").split("boundary=")[1];
      const part = s.split(boundary).find((p) => p.includes("filename=")) || "";
      const body = part.slice(part.indexOf("\r\n\r\n") + 4, part.lastIndexOf("\r\n"));
      data = Uint8Array.from(body, (ch) => ch.charCodeAt(0));
    } else data = new Uint8Array(await req.arrayBuffer());
    try { await storageInsert(name, data.length, w); } catch (e) { return J({ statusCode: "403", error: "Unauthorized", message: (e as Error).message }, 400); }
    blobs.set(name, data);
    return J({ Key: "case-files/" + name, Id: crypto.randomUUID() });
  }
  if (req.method === "DELETE" && path === "/object/case-files") {
    if (w.role !== "service_role") return J({ message: "forbidden" }, 403);
    const { prefixes } = await req.json();
    const done = [];
    for (const p of prefixes as string[]) { blobs.delete(p); await pool.query("delete from storage.objects where bucket_id = 'case-files' and name = $1", [p]); done.push({ name: p }); }
    return J(done);
  }
  return J({ message: "fake storage: no route " + req.method + " " + path }, 404);
}

async function auth(req: Request, path: string): Promise<Response> {
  const w = who(req);
  if (req.method === "POST" && path === "/otp") { const b = await req.json(); otpSent.push(b.email); return J({}); }
  if (path.startsWith("/admin/users") && w.role !== "service_role") return J({ message: "forbidden" }, 403);
  if (req.method === "POST" && path === "/admin/users") {
    const b = await req.json();
    const ex = await pool.query("select id from auth.users where email = $1", [b.email]);
    if (ex.rowCount) return J({ code: 422, error_code: "email_exists", msg: "A user with this email address has already been registered" }, 422);
    const r = await pool.query("insert into auth.users (email) values ($1) returning id", [b.email]);
    return J({ id: r.rows[0].id, email: b.email, aud: "authenticated", role: "authenticated", app_metadata: b.app_metadata || {}, user_metadata: {}, created_at: new Date().toISOString() });
  }
  if (req.method === "GET" && path === "/admin/users") {
    const r = await pool.query("select id, email from auth.users order by email");
    return J({ aud: "authenticated", users: r.rows.map((u: { id: string; email: string }) => ({ ...u, aud: "authenticated", app_metadata: {}, user_metadata: {} })) });
  }
  // Browser login: code 123456 or token_hash "testhash:<email>" for any existing auth user. LOCAL TEST ONLY.
  if (req.method === "POST" && path === "/verify") {
    const b = await req.json();
    // Like GoTrue: a link (token_hash) works once; "expiredhash:<email>" stands for a link older than otp_expiry.
    const email = b.token_hash ? String(b.token_hash).replace(/^(testhash|expiredhash):/, "") : b.email;
    const ok = b.token_hash ? String(b.token_hash).startsWith("testhash:") && !usedHashes.has(String(b.token_hash)) : b.token === "123456";
    if (ok && b.token_hash) usedHashes.add(String(b.token_hash));
    const u = await pool.query("select id, email from auth.users where email = $1", [email]);
    if (!ok || !u.rowCount) return J({ code: 403, error_code: "otp_expired", msg: "Token has expired or is invalid" }, 403);
    return J(await session(u.rows[0]));
  }
  if (req.method === "POST" && path.startsWith("/token")) {
    const b = await req.json();
    const u = await pool.query("select id, email from auth.users where id::text = $1", [String(b.refresh_token || "").replace(/^rt:/, "")]);
    if (!u.rowCount) return J({ code: 400, error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" }, 400);
    return J(await session(u.rows[0]));
  }
  if (req.method === "POST" && path.startsWith("/logout")) return new Response(null, { status: 204 });
  if (req.method === "GET" && path === "/user") {
    const u = await pool.query("select id, email from auth.users where id::text = $1", [w.sub]);
    if (!u.rowCount) return J({ code: 401, msg: "invalid" }, 401);
    return J(user(u.rows[0]));
  }
  return J({ message: "fake auth: no route " + path }, 404);
}
const user = (u: { id: string; email: string }) => ({ id: u.id, email: u.email, aud: "authenticated", role: "authenticated", app_metadata: { provider: "email" }, user_metadata: {}, created_at: new Date().toISOString() });
async function session(u: { id: string; email: string }) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return { access_token: await jwt({ role: "authenticated", sub: u.id, aud: "authenticated", email: u.email, exp }), token_type: "bearer", expires_in: 3600, expires_at: exp, refresh_token: "rt:" + u.id, user: user(u) };
}

const CORS: Record<string, string> = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, apikey, content-type, x-client-info, x-upsert, cache-control, prefer, range, accept-profile, content-profile, x-supabase-api-version", "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS", "access-control-expose-headers": "content-range" };
// Like the real Supabase gateway: REST, Storage and Auth answer CORS for any origin; functions do their own CORS.
export async function gateway(req: Request): Promise<Response> {
  const p = new URL(req.url).pathname;
  if (p.startsWith("/functions/v1")) return await inner(req, p);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const r = await inner(req, p);
  const h = new Headers(r.headers); for (const [k, v] of Object.entries(CORS)) h.set(k, v);
  return new Response(r.status === 204 ? null : r.body, { status: r.status, headers: h });
}
async function inner(req: Request, p: string): Promise<Response> {
  try {
    if (p.startsWith("/rest/v1")) return await rest(req, p.slice(8));
    if (p.startsWith("/storage/v1")) return await storage(req, p.slice(11));
    if (p.startsWith("/auth/v1")) return await auth(req, p.slice(8));
    if (p.startsWith("/functions/v1/submit-intake")) return await submitIntake(req);
    if (p.startsWith("/functions/v1/request-login")) return await requestLogin(req);
    if (p.startsWith("/functions/v1/bot-api")) return await botApi(req);
    if (p.startsWith("/functions/v1/send-mail")) return await sendMail(req);
    if (p.startsWith("/functions/v1/retention")) return await retention(req);
  } catch (e) { console.error("gateway", e); return J({ message: String(e) }, 500); }
  return J({ message: "no route" }, 404);
}
export const blobStore = blobs;
