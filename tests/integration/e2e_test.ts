// End to end test: real migrations + PostgREST + the real Edge Function handlers + the box scripts.
// Started by tests/run_e2e.sh (which provides Postgres, PostgREST and the env). LOCAL TEST ONLY.
import { assert, assertEquals } from "jsr:@std/assert@1.0.13";
import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { blobStore, gateway, jwt, otpSent, pool, PUB, SECRET } from "./fake_supabase.ts";

const PORT = Number(Deno.env.get("FAKE_PORT"));
const GW = "http://127.0.0.1:" + PORT;
const TMP = Deno.env.get("E2E_TMP")!;
const ORIGIN = "https://pieskirts.lv";
const BOT_KEY = "test-bot-key-" + crypto.randomUUID().replaceAll("-", "");

type Extra = { ip?: string; origin?: string; headers?: Record<string, string> };
const post = (fn: string, body: unknown, x: Extra = {}) => fetch(GW + "/functions/v1/" + fn, {
  method: "POST", body: JSON.stringify(body),
  headers: { "content-type": "application/json", origin: x.origin ?? ORIGIN, "x-forwarded-for": x.ip ?? "10.0.0.1", apikey: PUB, ...(x.headers ?? {}) },
});
const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;
async function py(args: string[]): Promise<{ code: number; out: string; err: string }> {
  const env = { PORTAL_SECRETS_DIR: TMP + "/secrets", PORTAL_STATE_DIR: TMP + "/portal/state", PORTAL_CLIENTS_ROOT_PIESKIRTS: TMP + "/clients", PORTAL_TEST_NOT_QUIET: "1" };
  const o = await new Deno.Command("python3", { args, env, cwd: Deno.cwd() }).output();
  return { code: o.code, out: new TextDecoder().decode(o.stdout), err: new TextDecoder().decode(o.stderr) };
}
const cli = async (...a: string[]) => { const r = await py(["bot/portal_cli.py", "--brand", "pieskirts", ...a]); if (r.code !== 0) throw new Error("cli " + a.join(" ") + ": " + r.err); return JSON.parse(r.out); };
const sha = async (b: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource))).map((x) => x.toString(16).padStart(2, "0")).join("");

const form = { action: "submit", elapsed_ms: 5000, website: "", name: "Tests Levi", company: "[TESTS-LEVI] SIA Paraugs", regno: "40000000009",
  email: "paraugs@tests-levi.invalid", phone: "", service: "LIAA eksporta atbalsta darbību plāns", link: "", deadline: "", message: "", consent: "jā", page_language: "lv" };

Deno.test({ name: "portal end to end", sanitizeOps: false, sanitizeResources: false, fn: async (t) => {
  const server = Deno.serve({ port: PORT, hostname: "127.0.0.1", onListen() {} }, gateway);
  await Deno.mkdir(TMP + "/secrets", { recursive: true });
  await Deno.writeTextFile(TMP + "/secrets/portal_pieskirts.json", JSON.stringify({ url: GW + "/functions/v1/bot-api", key: BOT_KEY }));
  await q("insert into public.bot_keys (name, key_hash, scopes) values ('pieskirts', encode(extensions.digest($1, 'sha256'), 'hex'), '{read,write,delete}')", [BOT_KEY]);
  let intakeId = "", step2Token = "", caseA = "", caseB = "", userA = "", userB = "", clientA = "";

  await t.step("intake: CORS, honeypot and time trap", async () => {
    const bad = await post("submit-intake", form, { origin: "https://evil.example" });
    assertEquals(bad.status, 403); await bad.body?.cancel();
    const pre = await fetch(GW + "/functions/v1/submit-intake", { method: "OPTIONS", headers: { origin: ORIGIN } });
    assertEquals(pre.status, 204); assertEquals(pre.headers.get("access-control-allow-origin"), ORIGIN); await pre.body?.cancel();
    const hp = await (await post("submit-intake", { ...form, website: "spam" })).json();
    const fast = await (await post("submit-intake", { ...form, elapsed_ms: 1200 })).json();
    assertEquals([hp.ok, hp.id, fast.ok, fast.id], [true, null, true, null]);
    assertEquals((await q("select count(*)::int n from intakes"))[0].n, 0);
    assertEquals((await q("select count(*)::int n from mail_outbox"))[0].n, 0);
  });

  await t.step("intake: valid submit stores row, queues ack + internal notice, returns provisional result", async () => {
    const r = await (await post("submit-intake", form)).json();
    assert(r.ok, JSON.stringify(r));
    intakeId = r.id; step2Token = r.step2_token;
    assertEquals(r.result.programmes.length, 1);
    assertEquals(r.result.programmes[0].verdict, "unclear"); // stale checked_on forces jāprecizē
    assert(r.result.disclaimer_lv.startsWith("Šis ir provizorisks rezultāts"));
    const rows = await q("select template, to_email, vars from mail_outbox order by template");
    assertEquals(rows.map((x: { template: string }) => x.template), ["iekseja_pieteikums", "pieteikums_sanemts"]);
    const ev = await q("select type from case_events where intake_id = $1", [intakeId]);
    assertEquals(ev.length, 1);
    const ip = await q("select ip_hash from intakes where id = $1", [intakeId]);
    assert(/^[0-9a-f]{64}$/.test(ip[0].ip_hash) && !ip[0].ip_hash.includes("10.0.0.1"));
  });

  await t.step("intake: step 2 updates the result; bad token rejected; invalid input 400", async () => {
    const bad = await post("submit-intake", { action: "step2", id: intakeId, token: "0".repeat(64), answers: {} });
    assertEquals(bad.status, 403); await bad.body?.cancel();
    const r = await (await post("submit-intake", { action: "step2", id: intakeId, token: step2Token, answers: { employees: "250 un vairāk", activities: "nē, tikai plānotas", hacker: "x" } })).json();
    assertEquals(r.result.programmes[0].verdict, "fail");
    const extra = (await q("select extra from intakes where id = $1", [intakeId]))[0].extra;
    assertEquals(Object.keys(extra).sort(), ["activities", "employees"]);
    const inv = await post("submit-intake", { ...form, regno: "123" });
    assertEquals(inv.status, 400); await inv.body?.cancel();
  });

  await t.step("intake: rate limits trip with fallback:false", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await post("submit-intake", { ...form, email: "limit@tests-levi.invalid" }, { ip: "10.0.1." + i });
      statuses.push(r.status);
      if (r.status === 429) assertEquals((await r.json()).fallback, false); else await r.body?.cancel();
    }
    assertEquals(statuses, [200, 200, 200, 429]);
    await q("delete from rate_limits");
  });

  await t.step("bot-api: auth required", async () => {
    const r1 = await fetch(GW + "/functions/v1/bot-api/health");
    const r2 = await fetch(GW + "/functions/v1/bot-api/health", { headers: { authorization: "Bearer " + "x".repeat(40) } });
    assertEquals([r1.status, r2.status], [401, 401]); await r1.body?.cancel(); await r2.body?.cancel();
    const h = await cli("health");
    assertEquals([h.db_ok, h.storage_ok, h.stages], [true, true, 13]);
  });

  await t.step("request-login: unknown email gets the same answer and no code", async () => {
    const r = await (await post("request-login", { email: "paraugs@tests-levi.invalid" })).json();
    assertEquals(r.message, "Ja šī adrese ir reģistrēta pie mums, esam nosūtījuši 6 ciparu kodu. Kods derīgs 15 minūtes.");
    assertEquals(otpSent.length, 0);
  });

  await t.step("promote intake via CLI creates client, contact, auth user, case and checklist", async () => {
    const res = await cli("promote", intakeId, "--programme", "liaa_export_plan", "--title", "[TESTS-LEVI] LIAA eksporta plāns", "--template", "liaa_export_plan", "--folder", TMP + "/clients/paraugs");
    caseA = res.case_id; clientA = res.client_id;
    assertEquals(res.requirements_added, 7);
    userA = (await q("select auth_user_id from contacts where email = 'paraugs@tests-levi.invalid'"))[0].auth_user_id;
    assert(userA);
    const again = await py(["bot/portal_cli.py", "--brand", "pieskirts", "promote", intakeId, "--programme", "x", "--title", "x"]);
    assert(again.code !== 0 && again.err.includes("already_converted"));
    const r = await (await post("request-login", { email: "paraugs@tests-levi.invalid" })).json();
    assert(r.ok); assertEquals(otpSent, ["paraugs@tests-levi.invalid"]);
    const caseB2 = await cli("new-case", "--email", "otrs@tests-levi.invalid", "--client-name", "[TESTS-LEVI] SIA Otrs", "--programme", "liaa_voucher", "--title", "[TESTS-LEVI] Vaučers", "--template", "liaa_voucher");
    caseB = caseB2.case_id;
    userB = (await q("select auth_user_id from contacts where email = 'otrs@tests-levi.invalid'"))[0].auth_user_id;
  });

  await t.step("CLI refuses dashes in client text", async () => {
    const r = await py(["bot/portal_cli.py", "--brand", "pieskirts", "stage", caseA, "dokumenti", "--note", "Gaidām dokumentus \u2013 lūdzu"]);
    assert(r.code !== 0 && r.err.includes("dashes"));
  });

  await t.step("bot updates: stage with notify, deadline, reject with reason", async () => {
    const s = await cli("stage", caseA, "dokumenti", "--note", "Gaidām MVK deklarāciju un rēķinus.", "--notify");
    assertEquals(s.emails_queued, 1);
    const s2 = await cli("stage", caseA, "gatavosana", "--notify");
    assertEquals(s2.emails_queued, 0); // max one stage email per case per day
    await cli("stage", caseA, "dokumenti");
    await cli("deadline", "add", caseA, "2027-01-15", "Iesniegt dokumentus", "--kind", "client");
    const c = await cli("case", caseA);
    const reqId = c.requirements.find((x: { code: string }) => x.code === "rekini").id;
    const rej = await py(["bot/portal_cli.py", "--brand", "pieskirts", "req", "set", reqId, "rejected"]);
    assert(rej.code !== 0 && rej.err.includes("reason_required"));
    await cli("req", "set", reqId, "rejected", "--reason", "Rēķinā nav redzams datums.");
    const st = await q("select send_after > now() + interval '1 minute' as later, extract(hour from send_after at time zone 'Europe/Riga')::int h from mail_outbox where template = 'statuss'");
    assertEquals(st.length, 1);
  });

  const files = { pdf: new TextEncoder().encode("%PDF-1.4 test file\n%%EOF"), fake: new TextEncoder().encode("MZ this is not a pdf") };

  await t.step("client A: sees only own data, uploads, answers text", async () => {
    const tokA = await jwt({ role: "authenticated", sub: userA });
    const A = createClient(GW, PUB, { accessToken: async () => tokA });
    const cs = await A.from("cases").select("id, title, stage");
    assertEquals(cs.data?.length, 1); assertEquals(cs.data?.[0].id, caseA);
    const other = await A.from("cases").select("id").eq("id", caseB);
    assertEquals(other.data?.length, 0);
    const note = await A.from("clients").select("internal_note");
    assert(note.error, "internal_note must not be readable");
    const reqs = (await A.from("case_requirements").select("id, code, status, reject_reason_lv").eq("case_id", caseA)).data!;
    assertEquals(reqs.find((x) => x.code === "rekini")!.reject_reason_lv, "Rēķinā nav redzams datums.");
    const mvk = reqs.find((x) => x.code === "mvk_deklaracija")!.id;
    // upload into the other client's folder is refused by storage RLS
    const badPath = (await q("select client_id from cases where id = $1", [caseB]))[0].client_id + "/" + caseB + "/" + crypto.randomUUID() + "__x.pdf";
    const bad = await A.storage.from("case-files").upload(badPath, new Blob([files.pdf]), { contentType: "application/pdf" });
    assert(bad.error, "upload into B must fail");
    for (const [name, data, req] of [["MVK deklarācija.pdf", files.pdf, mvk], ["rēķins.pdf", files.fake, null]] as const) {
      const path = clientA + "/" + caseA + "/" + crypto.randomUUID() + "__" + name.normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g, "_");
      const up = await A.storage.from("case-files").upload(path, new Blob([data]), { contentType: "application/pdf" });
      assert(!up.error, JSON.stringify(up.error));
      const reg = await A.rpc("register_upload", { p_case: caseA, p_requirement: req, p_path: path, p_name: name, p_size: data.length, p_sha256: await sha(data), p_mime: "application/pdf" });
      assert(!reg.error, JSON.stringify(reg.error));
    }
    const dm = reqs.find((x) => x.code === "de_minimis_nr")!.id;
    assert(!(await A.rpc("save_answer", { p_requirement: dm, p_text: "EDS-123456" })).error);
    const docs = await A.from("documents").select("id, original_name, status");
    assertEquals(docs.data?.length, 2);
    const tokB = await jwt({ role: "authenticated", sub: userB });
    const B = createClient(GW, PUB, { accessToken: async () => tokB });
    assertEquals((await B.from("documents").select("id").eq("case_id", caseA)).data?.length, 0);
    assert((await B.rpc("register_upload", { p_case: caseA, p_requirement: null, p_path: "x", p_name: "x.pdf", p_size: 1, p_sha256: null, p_mime: null })).error);
    const outbox = await q("select count(*)::int n from mail_outbox where template = 'dokuments_sanemts'");
    assertEquals(outbox[0].n, 1); // one upload email per case per day
  });

  await t.step("portal_sync downloads, verifies SHA-256, flags wrong file type, marks seen, wakes once per case", async () => {
    const r = await py(["bot/portal_sync.py", "--brand", "pieskirts", "--notify", "print"]);
    assertEquals(r.code, 0, r.err);
    const lines = r.out.trim().split("\n");
    const summary = JSON.parse(lines[lines.length - 1]);
    const wakes = lines.slice(0, -1).map((l) => JSON.parse(l));
    assertEquals(summary.woke, wakes.length);
    assertEquals(wakes.filter((w) => w.subject.includes("Jaunumi lietā")).length, 1, r.out + r.err); // 2 uploads + text answer: ONE wake for case A
    assert(wakes.every((w) => w.subject.startsWith("[TESTS-LEVI]") || w.subject.includes("Jauns pieteikums")));
    const seen = await q("select status, scan_status from documents where case_id = $1 and direction = 'from_client'", [caseA]);
    assertEquals(seen.map((d: { status: string }) => d.status).sort(), ["rejected", "seen"]); // the fake pdf is rejected at once
    const dl: string[] = [];
    for await (const day of Deno.readDir(TMP + "/clients/paraugs/portal_uploads")) for await (const f of Deno.readDir(TMP + "/clients/paraugs/portal_uploads/" + day.name)) dl.push(day.name + "/" + f.name);
    assertEquals(dl.length, 2);
    const log = await Deno.readTextFile(TMP + "/portal/events.log");
    assert(log.includes("saturs neatbilst paplašinājumam .pdf"), "magic bytes flag");
    const again = JSON.parse((await py(["bot/portal_sync.py", "--brand", "pieskirts", "--notify", "print"])).out.trim());
    assertEquals([again.handled, again.woke], [0, 0]);
  });

  await t.step("publish a prepared document; client can see it and get a download path", async () => {
    await Deno.writeTextFile(TMP + "/plans.pdf", "%PDF-1.4 plans\n%%EOF");
    const r = await cli("publish", caseA, TMP + "/plans.pdf", "--name", "Eksporta plāna melnraksts.pdf");
    assertEquals(r.visible_to_client, true);
    const tokA = await jwt({ role: "authenticated", sub: userA });
    const A = createClient(GW, PUB, { accessToken: async () => tokA });
    const d = (await A.from("documents").select("id, direction").eq("direction", "to_client")).data!;
    assertEquals(d.length, 1);
    const p = await A.rpc("document_download_path", { p_document: d[0].id });
    assert(!p.error && String(p.data).startsWith(clientA));
    const s = await A.storage.from("case-files").createSignedUrl(String(p.data), 300);
    assert(!s.error, JSON.stringify(s.error));
    assertEquals((await q("select count(*)::int n from access_log where action = 'signed_url' and actor like 'client:%'"))[0].n, 1);
  });

  await t.step("remind, export, send-mail retry path, retention, delete-case", async () => {
    const rem = await cli("remind", caseA);
    assertEquals(rem.emails_queued, 1);
    const ex = await cli("export-case", caseA, "--out", TMP + "/export");
    assertEquals(ex.documents, 3);
    const unauth = await fetch(GW + "/functions/v1/send-mail", { method: "POST" });
    assertEquals(unauth.status, 401); await unauth.body?.cancel();
    const sm = await (await fetch(GW + "/functions/v1/send-mail", { method: "POST", headers: { "x-cron-secret": Deno.env.get("CRON_SECRET")! } })).json();
    assert(sm.ok && sm.failed >= 2 && sm.sent === 0, JSON.stringify(sm)); // no SMTP server in tests: rows go back to the queue
    const ack = await q("select status, attempts, last_error from mail_outbox where template = 'pieteikums_sanemts' order by attempts desc limit 1");
    assertEquals([ack[0].status, ack[0].attempts], ["queued", 1]); assert(ack[0].last_error);
    await cli("close", caseB, "--months", "0");
    const ret = await (await fetch(GW + "/functions/v1/retention", { method: "POST", headers: { "x-cron-secret": Deno.env.get("CRON_SECRET")! } })).json();
    assert(ret.ok, JSON.stringify(ret)); assertEquals(ret.summary.cases_deleted, 1);
    assertEquals((await q("select count(*)::int n from cases where id = $1", [caseB]))[0].n, 0);
    const blobsBefore = [...blobStore.keys()].filter((k) => k.includes(caseA)).length;
    assertEquals(blobsBefore, 3);
    const del = await cli("delete-case", caseA, "--yes");
    assertEquals(del.files_removed, 3);
    assertEquals(del.local_removed.length, 2);
    assertEquals([...blobStore.keys()].filter((k) => k.includes(caseA)).length, 0);
    assertEquals((await q("select count(*)::int n from cases"))[0].n, 0);
  });

  await server.shutdown();
  await pool.end();
} });
