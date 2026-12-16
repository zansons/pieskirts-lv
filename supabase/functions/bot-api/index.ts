// bot-api: authenticated API for the box scripts (portal_sync.py, portal_cli.py). Not callable from browsers.
// Auth: "Authorization: Bearer <bot key>"; the key's SHA-256 must be in bot_keys and not revoked.
import { adminClient, HttpError, json, readJson, sha256Hex, str, EMAIL_RE } from "../_shared/util.ts";
import type { SupabaseClient } from "../_shared/deps.ts";

const VERSION = "portal-v1-2026-12-16";
const BUCKET = "case-files";
type Ctx = { db: SupabaseClient; actor: string; scopes: string[]; params: URLSearchParams };
type Body = Record<string, unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const uuid = (v: string) => { if (!UUID.test(v)) throw new HttpError(400, "bad_id"); return v; };
const sanitizeName = (n: string) => (n.normalize("NFKD").replace(/[^\x00-\x7F]/g, "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+/, "").slice(-120) || "fails");
const need = (ctx: Ctx, scope: string) => { if (!ctx.scopes.includes(scope) && !ctx.scopes.includes("all")) throw new HttpError(403, "scope"); };
const must = <T>(r: { data: T; error: unknown }) => { if (r.error) throw r.error; return r.data; };

async function auth(req: Request, db: SupabaseClient): Promise<{ actor: string; scopes: string[] }> {
  const h = req.headers.get("authorization") || "";
  const key = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  if (key.length < 32 || key.length > 200) throw new HttpError(401, "unauthorized");
  const hash = await sha256Hex(key);
  const { data } = await db.from("bot_keys").select("id, name, scopes, revoked_at").eq("key_hash", hash).maybeSingle();
  if (!data || data.revoked_at) throw new HttpError(401, "unauthorized");
  await db.from("bot_keys").update({ last_used_at: new Date().toISOString() }).eq("id", data.id);
  return { actor: "bot:" + data.name, scopes: data.scopes as string[] };
}

async function caseFull(db: SupabaseClient, id: string) {
  const c = must(await db.from("cases").select("*, clients(id, name, reg_no)").eq("id", id).maybeSingle());
  if (!c) throw new HttpError(404, "not_found");
  const [reqs, docs, dls, contacts] = await Promise.all([
    db.from("case_requirements").select("*").eq("case_id", id).order("sort"),
    db.from("documents").select("*").eq("case_id", id).order("created_at"),
    db.from("case_deadlines").select("*").eq("case_id", id).order("due_date"),
    db.from("contacts").select("id, email, full_name, last_login_at").eq("client_id", (c as { client_id: string }).client_id),
  ]);
  return { ...c, requirements: must(reqs), documents: must(docs), deadlines: must(dls), contacts: must(contacts) };
}

async function ensureAuthUser(db: SupabaseClient, email: string): Promise<string> {
  const existing = must(await db.from("contacts").select("auth_user_id").eq("email", email).maybeSingle()) as { auth_user_id: string | null } | null;
  if (existing?.auth_user_id) return existing.auth_user_id;
  const created = await db.auth.admin.createUser({ email, email_confirm: true, app_metadata: { portal: true } });
  if (created.data?.user) return created.data.user.id;
  // Already registered in Auth (for example after a contact row was removed): find it.
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    const u = data.users.find((x) => (x.email || "").toLowerCase() === email);
    if (u) return u.id;
    if (data.users.length < 200) break;
  }
  throw created.error ?? new Error("auth user not created");
}

async function removePaths(db: SupabaseClient, paths: string[]): Promise<string[]> {
  const done: string[] = [];
  for (let i = 0; i < paths.length; i += 100) {
    const chunk = paths.slice(i, i + 100);
    const { error } = await db.storage.from(BUCKET).remove(chunk);
    if (!error) done.push(...chunk);
  }
  return done;
}

async function route(req: Request, ctx: Ctx, parts: string[]): Promise<unknown> {
  const m = req.method, db = ctx.db;
  const body: Body = m === "GET" || m === "DELETE" ? {} : await readJson(req, 200_000);
  const [a, b, c] = parts;

  if (m === "GET" && a === "health") {
    const stages = await db.from("stages").select("code", { count: "exact", head: true });
    const bucket = await db.storage.getBucket(BUCKET);
    const backlog = await db.from("mail_outbox").select("id", { count: "exact", head: true }).eq("status", "queued").lt("send_after", new Date(Date.now() - 10 * 60000).toISOString());
    const failed = await db.from("mail_outbox").select("id", { count: "exact", head: true }).eq("status", "failed");
    const unseen = await db.from("documents").select("id", { count: "exact", head: true }).eq("status", "new").eq("direction", "from_client").is("deleted_at", null).lt("created_at", new Date(Date.now() - 12 * 3600000).toISOString());
    return { version: VERSION, db_ok: !stages.error, stages: stages.count, storage_ok: !bucket.error && bucket.data?.public === false,
      outbox_backlog: backlog.count ?? null, outbox_failed: failed.count ?? null, unseen_uploads_over_12h: unseen.count ?? null };
  }
  if (m === "GET" && a === "events") {
    const after = Number(ctx.params.get("after") || "0"), limit = Math.min(Number(ctx.params.get("limit") || "100"), 500);
    return must(await db.from("case_events").select("id, type, case_id, intake_id, actor, payload, created_at").gt("id", after).order("id").limit(limit));
  }
  if (a === "cursor" && b) { // server-side copy of the sync cursor (the box state file is the primary copy)
    if (m === "GET") return must(await db.from("bot_cursors").select("*").eq("name", b).maybeSingle());
    if (m === "PUT") { need(ctx, "write"); return must(await db.from("bot_cursors").upsert({ name: b, last_event_id: Number(body.last_event_id), updated_at: new Date().toISOString() }).select().single()); }
  }
  if (m === "GET" && a === "intakes" && !b) {
    const status = ctx.params.get("status") || "acked";
    return must(await db.from("intakes").select("id, created_at, status, email, payload, result, extra").eq("status", status).order("created_at", { ascending: false }).limit(100));
  }
  if (m === "GET" && a === "intakes" && b) {
    const r = must(await db.from("intakes").select("id, created_at, source, status, email, payload, extra, result, client_id, consent_text_version").eq("id", uuid(b)).maybeSingle());
    if (!r) throw new HttpError(404, "not_found");
    return r;
  }
  if (m === "POST" && ((a === "intakes" && b && c === "promote") || (a === "cases" && !b))) {
    need(ctx, "write");
    const intakeId = a === "intakes" ? uuid(b) : null;
    let p: Record<string, string> = {};
    if (intakeId) {
      const it = must(await db.from("intakes").select("payload, status").eq("id", intakeId).maybeSingle()) as { payload: Record<string, string>; status: string } | null;
      if (!it) throw new HttpError(404, "not_found");
      if (it.status === "converted" && body.allow_again !== true) throw new HttpError(409, "already_converted");
      p = it.payload;
    }
    const email = (str(body.email, 254) || p.email || "").toLowerCase();
    if (!EMAIL_RE.test(email)) throw new HttpError(400, "bad_email");
    const programme = str(body.programme, 60), title = str(body.title, 200);
    if (!programme || !title) throw new HttpError(400, "programme_and_title_required");
    const authId = await ensureAuthUser(db, email);
    const r = await db.rpc("promote_intake", {
      p_intake: intakeId, p_email: email, p_full_name: str(body.full_name, 200) || p.name || null,
      p_client_name: str(body.client_name, 200) || p.company || "Klients", p_reg_no: str(body.reg_no, 11) || p.regno || null,
      p_programme: programme, p_title: title, p_stage: str(body.stage, 40) || "pieteikums", p_template: str(body.template, 60) || null,
      p_auth_user_id: authId, p_actor: ctx.actor,
    });
    if (r.error) throw new HttpError(409, r.error.message);
    return r.data;
  }
  if (m === "POST" && a === "contacts") {
    need(ctx, "write");
    const email = str(body.email, 254).toLowerCase();
    if (!EMAIL_RE.test(email)) throw new HttpError(400, "bad_email");
    const authId = await ensureAuthUser(db, email);
    return must(await db.from("contacts").insert({ client_id: uuid(str(body.client_id, 36)), email, full_name: str(body.full_name, 200) || null, auth_user_id: authId }).select("id, client_id, email").single());
  }
  if (m === "GET" && a === "cases" && !b) {
    let q = db.from("cases").select("id, client_id, title, programme, stage, external_ref, authority_deadline, updated_at, closed_at, ai_processing_allowed, liaa_decision_date, clients(name)").order("updated_at", { ascending: false }).limit(500);
    const since = ctx.params.get("updated_since");
    if (since) q = q.gte("updated_at", since);
    return must(await q);
  }
  if (a === "cases" && b) {
    const id = uuid(b);
    if (m === "GET" && !c) return await caseFull(db, id);
    if (m === "PATCH" && !c) {
      need(ctx, "write");
      const patch: Record<string, unknown> = {};
      if ("authority_deadline" in body) patch.authority_deadline = str(body.authority_deadline, 10) || null;
      if ("external_ref" in body) patch.external_ref = str(body.external_ref, 100) || null;
      if ("title" in body) patch.title = str(body.title, 200);
      if ("ai_processing_allowed" in body) {
        if (typeof body.ai_processing_allowed !== "boolean") throw new HttpError(400, "ai_processing_allowed_must_be_boolean");
        patch.ai_processing_allowed = body.ai_processing_allowed;
      }
      if ("liaa_decision_date" in body) {
        const d = str(body.liaa_decision_date, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new HttpError(400, "bad_decision_date");
        const r = await db.rpc("set_funding_decision", { p_case: id, p_decision: d, p_actor: ctx.actor });
        if (r.error) throw new HttpError(400, r.error.message);
      }
      if (Object.keys(patch).length) must(await db.from("cases").update(patch).eq("id", id).select("id"));
      if ("stage" in body || "stage_note_lv" in body) {
        const r = await db.rpc("set_case_stage", { p_case: id, p_stage: str(body.stage, 40) || null, p_note: "stage_note_lv" in body ? str(body.stage_note_lv, 500) : null, p_notify: body.notify === true, p_actor: ctx.actor });
        if (r.error) throw new HttpError(400, r.error.message);
        return r.data;
      }
      return { case_id: id, updated: Object.keys(patch) };
    }
    if (m === "PUT" && c === "requirements") {
      need(ctx, "write");
      let added = 0;
      if (body.template) { const r = await db.rpc("apply_template", { p_case: id, p_template: str(body.template, 60) }); if (r.error) throw r.error; added += r.data as number; }
      const items = Array.isArray(body.items) ? body.items as Body[] : [];
      for (const it of items) {
        must(await db.from("case_requirements").upsert({ case_id: id, code: str(it.code, 60), label_lv: str(it.label_lv, 200), help_lv: str(it.help_lv, 500) || null,
          kind: it.kind === "text" ? "text" : "file", required: it.required !== false, sort: Number(it.sort ?? 100), due_date: str(it.due_date, 10) || null }, { onConflict: "case_id,code" }).select("id"));
        added++;
      }
      return { case_id: id, upserted: added };
    }
    if (m === "PUT" && c === "deadlines") {
      need(ctx, "write");
      const items = (Array.isArray(body.items) ? body.items as Body[] : []).map((it) => ({ case_id: id, due_date: str(it.due_date, 10), label_lv: str(it.label_lv, 200), kind: ["client", "us", "authority"].includes(String(it.kind)) ? String(it.kind) : "client", done: it.done === true }));
      if (body.replace === true) must(await db.from("case_deadlines").delete().eq("case_id", id).select("id"));
      if (items.length) must(await db.from("case_deadlines").insert(items).select("id"));
      return { case_id: id, deadlines: items.length };
    }
    if (m === "POST" && c === "documents") { // publish a prepared document to the client: step 1, signed upload URL
      need(ctx, "write");
      const k = must(await db.from("cases").select("client_id").eq("id", id).maybeSingle()) as { client_id: string } | null;
      if (!k) throw new HttpError(404, "not_found");
      const name = str(body.name, 255);
      if (!name) throw new HttpError(400, "name_required");
      const docId = crypto.randomUUID();
      const path = k.client_id + "/" + id + "/" + docId + "__" + sanitizeName(name);
      const up = await db.storage.from(BUCKET).createSignedUploadUrl(path);
      if (up.error) throw up.error;
      must(await db.from("documents").insert({ id: docId, case_id: id, requirement_id: str(body.requirement_id, 36) || null, direction: "to_client", storage_path: path,
        original_name: name, mime: str(body.mime, 100) || null, size_bytes: Number(body.size) || null, sha256: str(body.sha256, 64) || null,
        status: "accepted", scan_status: "skipped", visible_to_client: false }).select("id"));
      return { document_id: docId, path, signed_url: up.data.signedUrl, token: up.data.token };
    }
    if (m === "POST" && c === "notify") {
      need(ctx, "write");
      const t = str(body.template, 40);
      if (t === "trukst_dokumenti") { const r = await db.rpc("notify_missing", { p_case: id, p_actor: ctx.actor }); if (r.error) throw new HttpError(400, r.error.message); return r.data; }
      throw new HttpError(400, "use PATCH /cases/:id with notify=true for statuss");
    }
    if (m === "POST" && c === "close") {
      need(ctx, "write");
      const dec = body.liaa_decision_date ? str(body.liaa_decision_date, 10) : null;
      if (dec && !/^\d{4}-\d{2}-\d{2}$/.test(dec)) throw new HttpError(400, "bad_decision_date");
      const r = await db.rpc("close_case", { p_case: id, p_months: Number(body.months ?? 12), p_actor: ctx.actor, p_decision: dec });
      if (r.error) throw new HttpError(400, r.error.message);
      return r.data;
    }
    if (m === "GET" && c === "export") {
      const full = await caseFull(db, id) as Record<string, unknown> & { documents: { id: string; storage_path: string; original_name: string; purged_at: string | null }[] };
      const urls: Record<string, string> = {};
      for (const d of full.documents) {
        if (d.purged_at) continue;
        const s = await db.storage.from(BUCKET).createSignedUrl(d.storage_path, 300, { download: d.original_name });
        if (s.data) urls[d.id] = s.data.signedUrl;
      }
      const events = must(await db.from("case_events").select("*").eq("case_id", id).order("id"));
      await db.from("access_log").insert({ actor: ctx.actor, action: "export_case", case_id: id });
      return { case: full, events, download_urls: urls };
    }
    if (m === "DELETE" && !c) { // erasure on the client's request: files, rows, events
      need(ctx, "delete");
      const docs = must(await db.from("documents").select("storage_path").eq("case_id", id)) as { storage_path: string }[];
      const paths = docs.map((d) => d.storage_path);
      const removed = await removePaths(db, paths);
      if (removed.length !== paths.length) throw new HttpError(502, "storage_remove_incomplete");
      must(await db.from("cases").delete().eq("id", id).select("id"));
      await db.from("access_log").insert({ actor: ctx.actor, action: "delete_case", case_id: id, detail: { files: removed.length } });
      return { case_id: id, deleted: true, files_removed: removed.length };
    }
  }
  if (a === "requirements" && b && m === "PATCH") {
    need(ctx, "write");
    const id = uuid(b);
    const patch: Record<string, unknown> = {};
    if (body.status !== undefined) {
      const s = str(body.status, 20);
      if (!["missing", "uploaded", "accepted", "rejected", "not_needed"].includes(s)) throw new HttpError(400, "bad_status");
      patch.status = s;
    }
    if ("reject_reason_lv" in body) patch.reject_reason_lv = str(body.reject_reason_lv, 500) || null;
    if ("due_date" in body) patch.due_date = str(body.due_date, 10) || null;
    if (patch.status === "rejected" && !patch.reject_reason_lv) throw new HttpError(400, "reason_required");
    const r = must(await db.from("case_requirements").update(patch).eq("id", id).select("id, case_id, code, status").single()) as { case_id: string; code: string; status: string };
    await db.from("case_events").insert({ case_id: r.case_id, type: "requirement_status", actor: ctx.actor, payload: { requirement_id: id, code: r.code, status: r.status }, client_visible: true });
    return r;
  }
  if (a === "documents" && b) {
    const id = uuid(b);
    const d = must(await db.from("documents").select("*").eq("id", id).maybeSingle()) as Record<string, string | boolean | null> | null;
    if (!d) throw new HttpError(404, "not_found");
    if (m === "GET" && c === "url") {
      if (d.purged_at) throw new HttpError(410, "purged");
      const s = await db.storage.from(BUCKET).createSignedUrl(String(d.storage_path), 300, { download: String(d.original_name) });
      if (s.error) throw s.error;
      await db.from("access_log").insert({ actor: ctx.actor, action: "signed_url", case_id: d.case_id, document_id: id });
      return { url: s.data.signedUrl, expires_in: 300, sha256: d.sha256, size_bytes: d.size_bytes, original_name: d.original_name, mime: d.mime, requirement_id: d.requirement_id };
    }
    if (m === "PATCH" && !c) {
      need(ctx, "write");
      const patch: Record<string, unknown> = {};
      if (body.status !== undefined) { const s = str(body.status, 20); if (!["new", "seen", "accepted", "rejected"].includes(s)) throw new HttpError(400, "bad_status"); patch.status = s; }
      if (body.scan_status !== undefined) { const s = str(body.scan_status, 20); if (!["pending", "clean", "infected", "skipped"].includes(s)) throw new HttpError(400, "bad_scan_status"); patch.scan_status = s; }
      if (body.scan_status === "infected") patch.visible_to_client = false;
      return must(await db.from("documents").update(patch).eq("id", id).select("id, status, scan_status").single());
    }
    if (m === "POST" && c === "confirm") { // publish step 2: the file is uploaded, show it to the client
      need(ctx, "write");
      if (d.direction !== "to_client") throw new HttpError(400, "not_published_doc");
      must(await db.from("documents").update({ visible_to_client: true }).eq("id", id).select("id"));
      await db.from("case_events").insert({ case_id: d.case_id, type: "doc_published", actor: ctx.actor, payload: { document_id: id, name: d.original_name }, client_visible: true });
      return { document_id: id, visible_to_client: true };
    }
  }
  if (m === "POST" && a === "suppressions") {
    need(ctx, "write");
    const email = str(body.email, 254).toLowerCase();
    if (!EMAIL_RE.test(email)) throw new HttpError(400, "bad_email");
    return must(await db.from("email_suppressions").upsert({ email, reason: str(body.reason, 100) || "optout" }).select().single());
  }
  throw new HttpError(404, "no_route");
}

export async function handle(req: Request): Promise<Response> {
  try {
    const db = adminClient();
    const url = new URL(req.url);
    const idx = url.pathname.indexOf("/bot-api");
    const parts = (idx >= 0 ? url.pathname.slice(idx + 8) : url.pathname).split("/").filter(Boolean);
    const who = await auth(req, db);
    return json({ ok: true, data: await route(req, { db, ...who, params: url.searchParams }, parts) });
  } catch (e) {
    if (e instanceof HttpError) return json({ ok: false, error: e.code }, e.status);
    console.error("bot-api", e instanceof Error ? e.message : e);
    return json({ ok: false, error: "server" }, 500);
  }
}

if (import.meta.main) Deno.serve(handle);
