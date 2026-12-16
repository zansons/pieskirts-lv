/// <reference lib="dom" />
// Pretend client test (validator review 16.12.2026): four personas from real Latvian companies with public data, in a real
// Chrome against the static site (production CSP), the fake Supabase gateway and the real Edge Function code. Contacts are
// Žanis's own Gmail with plus tags. LOCAL TEST ONLY: nothing is sent (send-mail is never called here, and run_e2e.sh points
// SMTP at 127.0.0.1:1). Screenshots go to SHOT_DIR (default /workspace/portal/test-screens).
import { assert, assertEquals } from "jsr:@std/assert@1.0.13";
import puppeteer from "npm:puppeteer-core@26.1.0";
import { gateway, pool, PUB } from "./fake_supabase.ts";

const PORT = Number(Deno.env.get("FAKE_PORT"));
const SITE_PORT = Number(Deno.env.get("SITE_PORT")) + 7;
const GW = "http://127.0.0.1:" + PORT;
const SITE = "http://127.0.0.1:" + SITE_PORT;
const TMP = Deno.env.get("E2E_TMP")!;
const SHOTS = Deno.env.get("SHOT_DIR") || "/workspace/portal/test-screens";
const CHROME = Deno.env.get("CHROME_BIN") || "/usr/bin/google-chrome";
const BOT_KEY = "test-bot-key-persona-" + crypto.randomUUID().replaceAll("-", "");
await Deno.mkdir(SHOTS, { recursive: true });

const P = {
  robologic: { name: "Žanis Peiners", company: "SIA \"Robologic\"", regno: "40103716947", email: "zanis.peiners+robologic@gmail.com" },
  elmi: { name: "Žanis Peiners", company: "SIA \"ELMI\"", regno: "40003005832", email: "zanis.peiners+elmi@gmail.com" },
  rimi: { name: "Žanis Peiners", company: "SIA \"Rimi Latvia\"", regno: "40003053029", email: "zanis.peiners+rimi@gmail.com" },
  naco: { name: "Žanis Peiners", company: "SIA \"Naco Technologies\"", regno: "44103139724", email: "zanis.peiners+naco@gmail.com" },
};
type Who = typeof P.robologic;
const XSS = "<img src=x onerror=\"window.__xss=1\">";

const headersFile = await Deno.readTextFile("_headers");
const csp = (headersFile.match(/Content-Security-Policy: (.+)/) || [])[1]!.replace("https://PORTAL_SUPABASE_HOST", GW);
const types: Record<string, string> = { html: "text/html; charset=utf-8", js: "text/javascript", css: "text/css", svg: "image/svg+xml", png: "image/png", ico: "image/x-icon", json: "application/json" };
async function site(req: Request): Promise<Response> {
  let p = decodeURIComponent(new URL(req.url).pathname);
  const h = new Headers({ "content-security-policy": csp, "x-frame-options": "DENY", "x-content-type-options": "nosniff" });
  if (p === "/portals/config.js") {
    h.set("content-type", "text/javascript");
    return new Response("window.PORTAL_CONFIG = " + JSON.stringify({ supabaseUrl: GW, publishableKey: PUB }) + ";\n", { headers: h });
  }
  if (p.endsWith("/")) p += "index.html";
  if (p.includes("..") || /^\/(supabase|bot|tests|tools)\//.test(p)) return new Response("nope", { status: 404 });
  try {
    const body = await Deno.readFile("." + p);
    h.set("content-type", types[p.split(".").pop() || ""] || "application/octet-stream");
    return new Response(body, { headers: h });
  } catch { return new Response("404", { status: 404, headers: h }); }
}

const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;
const ENV = { PORTAL_SECRETS_DIR: TMP + "/psecrets", PORTAL_STATE_DIR: TMP + "/pstate", PORTAL_CLIENTS_ROOT_PIESKIRTS: TMP + "/pclients", PORTAL_TEST_NOT_QUIET: "1" };
async function run(args: string[]) {
  const o = await new Deno.Command("python3", { args, env: ENV }).output();
  return { code: o.code, out: new TextDecoder().decode(o.stdout), err: new TextDecoder().decode(o.stderr) };
}
async function cli(...a: string[]) {
  const r = await run(["bot/portal_cli.py", "--brand", "pieskirts", ...a]);
  if (r.code !== 0) throw new Error("cli " + a.join(" ") + ": " + r.err);
  return JSON.parse(r.out);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function reqIds(caseId: string): Promise<Record<string, string>> {
  const rows = await q("select code, id from case_requirements where case_id = $1", [caseId]);
  return Object.fromEntries(rows.map((r: { code: string; id: string }) => [r.code, r.id]));
}
async function tokenFor(email: string): Promise<string> {
  const r = await fetch(GW + "/auth/v1/verify", { method: "POST", headers: { apikey: PUB, "content-type": "application/json" }, body: JSON.stringify({ type: "email", email, token: "123456" }) });
  return (await r.json()).access_token;
}
function asUser(tok: string, path: string, init: RequestInit = {}) {
  const extra = (init.headers || {}) as Record<string, string>;
  return fetch(GW + path, { ...init, headers: { apikey: PUB, authorization: "Bearer " + tok, "content-type": "application/json", ...extra } });
}

Deno.test({ name: "pretend clients (4 personas)", sanitizeOps: false, sanitizeResources: false, fn: async (t) => {
  const gwServer = Deno.serve({ port: PORT, hostname: "127.0.0.1", onListen() {} }, gateway);
  const siteServer = Deno.serve({ port: SITE_PORT, hostname: "127.0.0.1", onListen() {} }, site);
  await Deno.mkdir(TMP + "/psecrets", { recursive: true });
  await Deno.mkdir(TMP + "/pstate", { recursive: true });
  await Deno.writeTextFile(TMP + "/psecrets/portal_pieskirts.json", JSON.stringify({ url: GW + "/functions/v1/bot-api", key: BOT_KEY }));
  await q("insert into public.bot_keys (name, key_hash, scopes) values ('persona', encode(extensions.digest($1, 'sha256'), 'hex'), '{read,write,delete}')", [BOT_KEY]);
  await q("delete from public.rate_limits");
  // Start this poller after the earlier tests' events, so only persona events are handled.
  const last = (await q("select coalesce(max(id), 0)::int n from case_events"))[0].n;
  await Deno.writeTextFile(TMP + "/pstate/pieskirts.json", JSON.stringify({ cursor: last, pending: {}, last_wake_at: 0, retries: {}, failed: [] }));
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--disable-gpu", "--no-first-run"] });
  const problems: string[] = [];
  async function newPage(width = 1280, height = 900, mobile = false) {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width, height, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
    page.on("console", (m) => { const tx = m.text(); if (/Content Security Policy|Refused to|Uncaught|TypeError|ReferenceError/i.test(tx)) problems.push(tx); });
    page.on("pageerror", (e) => problems.push("pageerror " + String(e)));
    page.on("dialog", (d) => d.accept());
    await page.setRequestInterception(true);
    page.on("request", (r) => { if (r.url().startsWith("http://127.0.0.1")) r.continue(); else r.respond({ status: 404, body: "" }); });
    return page;
  }
  type Page = Awaited<ReturnType<typeof newPage>>;
  async function intake(page: Page, who: Who, service: string, link: string, message: string, answers: Record<string, string>) {
    await page.goto(SITE + "/index.html", { waitUntil: "networkidle0" });
    await page.type("#f-name", who.name); await page.type("#f-company", who.company); await page.type("#f-regno", who.regno);
    await page.type("#f-email", who.email); await page.type("#f-link", link); await page.type("#f-message", message);
    await page.select("#f-service", service);
    await page.click("input[name=consent]");
    await sleep(3200);
    await page.click("#order-form [type=submit]");
    await page.waitForFunction(() => { const r = document.getElementById("intake-result"); return r && !r.hidden && r.textContent!.includes("Provizorisks"); }, { timeout: 10000 });
    for (const [f, v] of Object.entries(answers)) await page.select("#intake-result form select[name=" + f + "]", v);
    await page.click("#intake-result form [type=submit]");
    await page.waitForFunction(() => document.getElementById("intake-result")!.textContent!.includes("Rezultāts atjaunināts"), { timeout: 10000 });
    return await page.$$eval("#intake-result .card", (cs) => cs.map((c) => ({ verdict: c.querySelector(".verdict")?.textContent || "", text: c.textContent || "" })));
  }
  async function portalLogin(page: Page, email: string) {
    await page.goto(SITE + "/portals/", { waitUntil: "networkidle0" });
    await page.type("#i-email", email);
    await page.click("#f-email [type=submit]");
    await page.waitForSelector("#f-code:not([hidden])", { timeout: 10000 });
    await page.type("#i-code", "123456");
    await page.click("#f-code [type=submit]");
    await page.waitForSelector("#cases a.case-card", { timeout: 10000 });
  }
  async function uploadTo(page: Page, reqId: string, file: string) {
    const fi = await page.$("#up-" + reqId);
    assert(fi, "upload input for " + reqId);
    await (fi as unknown as { uploadFile(p: string): Promise<void> }).uploadFile(file);
  }
  async function bodyHas(page: Page, text: string) {
    await page.waitForFunction((n: string) => document.getElementById("case-body")!.textContent!.includes(n), { timeout: 10000 }, text);
  }
  async function pdf(name: string) { const p = TMP + "/" + name; await Deno.writeFile(p, new TextEncoder().encode("%PDF-1.4\n% " + name + "\n%%EOF\n")); return p; }
  async function xlsx(name: string) { const p = TMP + "/" + name; await Deno.writeFile(p, new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0])); return p; }
  async function noOverflow(page: Page, w: number) { const sw = await page.evaluate(() => document.documentElement.scrollWidth); assert(sw <= w + 2, "horizontal overflow at " + w + " px: " + sw); }
  let robologicCase = "", elmiCase = "", nacoCase = "";
  try {
    await t.step("persona 1 Robologic (happy path): eligible for the export plan, case, all documents on a phone", async () => {
      const page = await newPage(1280, 900);
      const res = await intake(page, P.robologic, "LIAA eksporta atbalsta darbību plāns", "Dalība izstādē Automatica 2027, Minhene",
        "Industriālās robotizācijas inženierija, 32 darbinieki, plānojam stendu izstādē Vācijā un mārketinga video.",
        { sector: "ražošana", employees: "10 līdz 49", turnover: "1 līdz 10 milj. EUR", company_age: "vairāk par gadu", finance_target: "izstādes ārvalstīs",
          planned_cost: "10 līdz 50 tūkst. EUR", activities: "nē, tikai plānotas", de_minimis: "nē", tax_debt: "nē" });
      assertEquals(res.length, 1, JSON.stringify(res));
      assertEquals(res[0].verdict, "visticamāk atbilst", res[0].text);
      assert(res[0].text.includes("40 000 EUR"), "programme facts shown");
      assert((await page.$eval("#intake-result", (n) => n.textContent || "")).includes("100 līdz 200 EUR"), "post award pricing note shown");
      await (await page.$("#intake-result"))!.screenshot({ path: SHOTS + "/p1_robologic_result_desktop.png" });
      await page.close();
      const intakeId = (await q("select id from intakes where email = $1", [P.robologic.email]))[0].id;
      const pr = await cli("promote", intakeId, "--programme", "liaa_export_plan", "--title", "LIAA eksporta plāns 2027", "--template", "liaa_export_plan", "--folder", TMP + "/pclients/robologic");
      robologicCase = pr.case_id;
      assertEquals(pr.requirements_added, 7);
      await cli("deadline", "add", robologicCase, "2027-01-15", "Iesūtīt cenu aptauju izstādes stendam", "--kind", "client");
      const m = await newPage(375, 812, true);
      await portalLogin(m, P.robologic.email);
      await noOverflow(m, 375);
      await m.screenshot({ path: SHOTS + "/p1_robologic_list_mobile.png", fullPage: true });
      await m.click("#cases a.case-card");
      await bodyHas(m, "Iesūtīt cenu aptauju");
      const ids = await reqIds(robologicCase);
      const files: [string, string][] = [["ligums", await pdf("Ligums_Robologic.pdf")], ["mvk_deklaracija", await xlsx("MVK_deklaracija.xlsx")],
        ["gada_parskats", await pdf("Gada_parskats_2025.pdf")], ["rekini", await pdf("Cenu_aptauja_stends.pdf")]];
      for (const [code, f] of files) { await uploadTo(m, ids[code], f); await bodyHas(m, f.split("/").pop()!); }
      const vals = ["DM-2026-123456", "11 punkti"];
      assertEquals((await m.$$("#case-body input[type=text]")).length, 2);
      for (let i = 0; i < vals.length; i++) {
        const box = (await m.$$("#case-body input[type=text]"))[i];
        await box.type(vals[i]);
        await box.evaluate((n) => (n as HTMLInputElement).closest("form")!.requestSubmit());
        await m.waitForFunction(() => document.getElementById("msg")!.textContent!.includes("Saglabāts"), { timeout: 10000 });
        await m.evaluate(() => { document.getElementById("msg")!.textContent = ""; });
        await sleep(300);
      }
      const st = await q("select code, status from case_requirements where case_id = $1 and required order by sort", [robologicCase]);
      assertEquals(st.filter((r: { status: string }) => r.status === "missing").length, 0, JSON.stringify(st));
      assert((await m.$eval("#case-body", (n) => n.textContent || "")).includes("tiem neizmantojam bez jūsu rakstiskas piekrišanas"), "AI default shown to the client");
      await noOverflow(m, 375);
      await m.screenshot({ path: SHOTS + "/p1_robologic_case_mobile.png", fullPage: true });
      const sync = await run(["bot/portal_sync.py", "--brand", "pieskirts", "--notify", "print"]);
      assertEquals(sync.code, 0, sync.err);
      assert(sync.out.includes("(MI: saturu nelasīt, pārskata Žanis)"), "wake says no AI reading: " + sync.out);
      assertEquals((await q("select count(*)::int n from documents where case_id = $1 and status = 'seen'", [robologicCase]))[0].n, 4);
      await cli("stage", robologicCase, "lemums", "--note", "LIAA lēmums saņemts, atbalsts piešķirts.");
      await m.reload({ waitUntil: "networkidle0" });
      await bodyHas(m, "100 līdz 200 EUR");
      await m.screenshot({ path: SHOTS + "/p1_robologic_decision_mobile.png", fullPage: true });
      await m.close();
      const fund = await cli("funding", robologicCase, "2026-12-15");
      assert(JSON.stringify(fund).includes(robologicCase), JSON.stringify(fund));
      const closed = await cli("close", robologicCase);
      assert(String(closed.delete_after).startsWith("2036-12-1"), "funded case kept 10 years: " + JSON.stringify(closed));
    });

    await t.step("persona 2 ELMI (missing documents): partial upload, rejected item, reminder queued but not sent", async () => {
      const c = await cli("new-case", "--email", P.elmi.email, "--client-name", P.elmi.company, "--reg-no", P.elmi.regno, "--programme", "liaa_voucher", "--title", "Inovāciju vaučers: jaunas centrifūgas prototips", "--template", "liaa_voucher");
      elmiCase = c.case_id;
      const ids = await reqIds(elmiCase);
      assertEquals(Object.keys(ids).length, 8);
      const page = await newPage(1280, 900);
      await portalLogin(page, P.elmi.email);
      await page.click("#cases a.case-card");
      await page.waitForSelector("#case-body .tracker", { timeout: 10000 });
      await uploadTo(page, ids.mvk_deklaracija, await xlsx("ELMI_MVK.xlsx"));
      await bodyHas(page, "ELMI_MVK.xlsx");
      await uploadTo(page, ids.cenu_piedavajumi, await pdf("ELMI_piedavajums_1.pdf"));
      await bodyHas(page, "ELMI_piedavajums_1.pdf");
      await cli("req", "set", ids.cenu_piedavajumi, "rejected", "--reason", "Vajag vismaz 3 salīdzināmus piedāvājumus, saņemts tikai 1.");
      const rem = await cli("remind", elmiCase);
      assertEquals(rem.emails_queued, 1, JSON.stringify(rem));
      const mail = await q("select to_email, status, vars from mail_outbox where case_id = $1 and template = 'trukst_dokumenti'", [elmiCase]);
      assertEquals(mail.length, 1); assertEquals(mail[0].status, "queued"); assertEquals(mail[0].to_email, P.elmi.email);
      const items: string[] = mail[0].vars.items;
      assertEquals(items.length, 5, JSON.stringify(items));
      assert(items.some((x) => x.includes("interešu konflikta")) && items.some((x) => x.startsWith("Cenu aptauja")), JSON.stringify(items));
      assertEquals((await q("select count(*)::int n from mail_outbox where status = 'sent'"))[0].n, 0);
      await page.reload({ waitUntil: "networkidle0" });
      await bodyHas(page, "Jālabo: Vajag vismaz 3");
      await page.screenshot({ path: SHOTS + "/p2_elmi_missing_desktop.png", fullPage: true });
      await page.goto(SITE + "/portals/#/", { waitUntil: "networkidle0" });
      await page.waitForSelector("#cases a.case-card", { timeout: 10000 });
      const card = await page.$eval("#cases a.case-card", (n) => n.textContent || "");
      assert(card.includes("Trūkst dokumentu: 5"), card);
      await page.close();
    });

    await t.step("persona 3 Rimi Latvia (ineligible): large retailer gets 'visticamāk neatbilst' with reasons", async () => {
      const page = await newPage(390, 844, true);
      const res = await intake(page, P.rimi, "LIAA eksporta atbalsta darbību plāns", "Mārketings Lietuvā un Igaunijā",
        "Mazumtirdzniecība, vairāk nekā 250 darbinieku.", { sector: "tirdzniecība", employees: "250 un vairāk", turnover: "virs 10 milj. EUR", company_age: "vairāk par gadu", finance_target: "mārketings ārvalstīs", tax_debt: "nē" });
      assertEquals(res[0].verdict, "visticamāk neatbilst", res[0].text);
      assert(res[0].text.includes("mazajiem un vidējiem") && res[0].text.includes("Tirdzniecības"), res[0].text);
      await noOverflow(page, 390);
      await (await page.$("#intake-result"))!.screenshot({ path: SHOTS + "/p3_rimi_ineligible_mobile.png" });
      await page.close();
    });

    await t.step("persona 4 Naco Technologies (bad files): exe, 26 MB, fake pdf, path tricks; the server refuses what a browser could skip", async () => {
      const c = await cli("new-case", "--email", P.naco.email, "--client-name", P.naco.company, "--reg-no", P.naco.regno, "--programme", "liaa_voucher", "--title", "Inovāciju vaučers: pārklājuma testēšana", "--template", "liaa_voucher", "--folder", TMP + "/pclients/naco");
      nacoCase = c.case_id;
      const ids = await reqIds(nacoCase);
      const page = await newPage(1280, 900);
      await portalLogin(page, P.naco.email);
      await page.click("#cases a.case-card");
      await page.waitForSelector("#case-body .tracker", { timeout: 10000 });
      const exe = TMP + "/setup.exe"; await Deno.writeFile(exe, new TextEncoder().encode("MZ not a document"));
      await uploadTo(page, ids.ligums, exe);
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#case-body .status.err")).some((s) => s.textContent!.includes("Šāda veida failu")), { timeout: 5000 });
      const big = TMP + "/liels.pdf"; const buf = new Uint8Array(26 * 1024 * 1024); buf.set(new TextEncoder().encode("%PDF-1.4\n")); await Deno.writeFile(big, buf);
      await uploadTo(page, ids.ligums, big);
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#case-body .status.err")).some((s) => s.textContent!.includes("par lielu")), { timeout: 10000 });
      await page.screenshot({ path: SHOTS + "/p4_naco_bad_upload.png" });
      const fake = TMP + "/ligums.pdf"; await Deno.writeFile(fake, new TextEncoder().encode("MZ this is really an exe renamed to pdf"));
      await uploadTo(page, ids.ligums, fake);
      await bodyHas(page, "ligums.pdf");
      const weird = TMP + "/..%2F..%2Fetc passwd ļoti garš nosaukums.pdf"; await Deno.writeFile(weird, new TextEncoder().encode("%PDF-1.4\n"));
      await uploadTo(page, ids.produkta_apraksts, weird);
      await bodyHas(page, "passwd");
      const paths = await q("select storage_path from documents where case_id = $1", [nacoCase]);
      assert(paths.every((r: { storage_path: string }) => /^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}__[A-Za-z0-9._-]+$/.test(r.storage_path)), JSON.stringify(paths));
      assertEquals((await q("select count(*)::int n from documents where case_id = $1", [nacoCase]))[0].n, 2, "only 2 files stored by the browser");
      const tok = await tokenFor(P.naco.email);
      const client = (await q("select client_id from cases where id = $1", [nacoCase]))[0].client_id;
      const exePath = client + "/" + nacoCase + "/" + crypto.randomUUID() + "__evil.exe";
      await q("insert into storage.objects (bucket_id, name, metadata) values ('case-files', $1, $2)", [exePath, JSON.stringify({ size: 10 })]);
      const r1 = await asUser(tok, "/rest/v1/rpc/register_upload", { method: "POST", body: JSON.stringify({ p_case: nacoCase, p_requirement: null, p_path: exePath, p_name: "evil.exe", p_size: 10, p_sha256: null, p_mime: "application/x-msdownload" }) });
      assert(r1.status >= 400, "exe refused by register_upload: " + r1.status);
      await r1.body?.cancel();
      const bigPath = client + "/" + nacoCase + "/" + crypto.randomUUID() + "__liels.pdf";
      await q("insert into storage.objects (bucket_id, name, metadata) values ('case-files', $1, $2)", [bigPath, JSON.stringify({ size: 26 * 1024 * 1024 })]);
      const r2 = await asUser(tok, "/rest/v1/rpc/register_upload", { method: "POST", body: JSON.stringify({ p_case: nacoCase, p_requirement: null, p_path: bigPath, p_name: "liels.pdf", p_size: 1000, p_sha256: null, p_mime: "application/pdf" }) });
      const r2t = await r2.text();
      assert(r2.status >= 400 && r2t.includes("too_large"), "26 MB object refused even when the client lies about the size: " + r2.status + " " + r2t);
      // A hostile original name sent straight to the RPC must not escape the client folder on the box.
      const tPath = client + "/" + nacoCase + "/" + crypto.randomUUID() + "__evil.pdf";
      const tBody = new TextEncoder().encode("%PDF-1.4\n");
      const tUp = await asUser(tok, "/storage/v1/object/case-files/" + tPath, { method: "POST", body: tBody, headers: { "content-type": "application/pdf" } });
      assert(tUp.ok, "own folder upload: " + tUp.status); await tUp.body?.cancel();
      const r3 = await asUser(tok, "/rest/v1/rpc/register_upload", { method: "POST", body: JSON.stringify({ p_case: nacoCase, p_requirement: null, p_path: tPath, p_name: "../../../../tmp/evil.pdf", p_size: tBody.length, p_sha256: null, p_mime: "application/pdf" }) });
      assert(r3.ok, "register_upload own file: " + r3.status + " " + await r3.text());
      const sync = await run(["bot/portal_sync.py", "--brand", "pieskirts", "--notify", "print"]);
      assertEquals(sync.code, 0, sync.err);
      const filesIdx = JSON.parse(await Deno.readTextFile(TMP + "/pstate/pieskirts_files.json")) as Record<string, { path: string }>;
      const local = Object.values(filesIdx).map((v) => v.path);
      assert(local.length > 0 && local.every((x) => (x.startsWith(TMP + "/pclients/") || x.startsWith(TMP + "/inbox/pieskirts/")) && !x.includes("/../")), "files stay in the client folders: " + JSON.stringify(local));
      assert(local.some((x) => x.endsWith("__tmp_evil.pdf")), JSON.stringify(local));
      const seen = await q("select original_name, status from documents where case_id = $1 order by original_name", [nacoCase]);
      assertEquals(seen.filter((r: { status: string }) => r.status === "rejected").map((r: { original_name: string }) => r.original_name), ["ligums.pdf"], JSON.stringify(seen));
      const lr = (await q("select status, reject_reason_lv from case_requirements where id = $1", [ids.ligums]))[0];
      assertEquals(lr.status, "rejected"); assert(String(lr.reject_reason_lv).startsWith("Faila saturs neatbilst tā veidam (.pdf)"), lr.reject_reason_lv);
      await page.reload({ waitUntil: "networkidle0" });
      await bodyHas(page, "Jālabo: Faila saturs neatbilst");
      await page.screenshot({ path: SHOTS + "/p4_naco_fake_pdf_rejected.png", fullPage: true });
      const log = await Deno.readTextFile(TMP + "/events.log");
      assert(log.includes("saturs neatbilst paplašinājumam .pdf"), "fake pdf flagged for the bot");
      await page.close();
    });

    await t.step("security: XSS in form fields, labels, notes and file names is shown as text, never run", async () => {
      const page = await newPage(1280, 900);
      await page.goto(SITE + "/index.html", { waitUntil: "networkidle0" });
      await page.type("#f-name", XSS); await page.type("#f-company", "SIA " + XSS); await page.type("#f-email", "zanis.peiners+xss@gmail.com");
      await page.type("#f-link", "javascript:alert(1)"); await page.type("#f-message", "<script>window.__xss=1<\/script>");
      await page.select("#f-service", "LIAA inovāciju vaučers");
      await page.click("input[name=consent]"); await sleep(3200);
      await page.click("#order-form [type=submit]");
      await page.waitForFunction(() => { const r = document.getElementById("intake-result"); return r && !r.hidden; }, { timeout: 10000 });
      assertEquals(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss), undefined);
      const row = (await q("select payload from intakes where email = 'zanis.peiners+xss@gmail.com'"))[0];
      assert(row.payload.company.includes("<img"), "stored as plain text");
      await page.close();
      await cli("stage", nacoCase, "dokumenti", "--note", "Piezīme " + XSS);
      await cli("req", "add", nacoCase, "--code", "xss", "--label", "Pielikums " + XSS, "--help-text", "<script>window.__xss=1<\/script>");
      const x = TMP + "/x\"onerror=alert(1).pdf"; await Deno.writeFile(x, new TextEncoder().encode("%PDF-1.4\n"));
      const p2 = await newPage(1280, 900);
      await portalLogin(p2, P.naco.email);
      await p2.click("#cases a.case-card");
      await bodyHas(p2, "Pielikums <img");
      const ids = await reqIds(nacoCase);
      await uploadTo(p2, ids.xss, x);
      await bodyHas(p2, "onerror=alert(1).pdf");
      await sleep(500);
      assertEquals(await p2.evaluate(() => (window as unknown as { __xss?: number }).__xss), undefined);
      assertEquals(await p2.$$eval("#case-body img, #case-body script", (n) => n.length), 0);
      await p2.screenshot({ path: SHOTS + "/sec_xss_rendered_as_text.png", fullPage: true });
      await p2.close();
    });

    await t.step("security: Robologic cannot read or touch ELMI's case through the API (RLS)", async () => {
      const tok = await tokenFor(P.robologic.email);
      const get = async (p: string) => { const r = await asUser(tok, p); return { s: r.status, b: await r.text() }; };
      for (const p of ["/rest/v1/cases?select=id,title&id=eq." + elmiCase, "/rest/v1/case_requirements?select=id,label_lv&case_id=eq." + elmiCase,
        "/rest/v1/documents?select=id,original_name&case_id=eq." + elmiCase, "/rest/v1/case_deadlines?select=id&case_id=eq." + elmiCase,
        "/rest/v1/case_events?select=id,type&case_id=eq." + elmiCase, "/rest/v1/cases?select=id,title&title=ilike.*centrif*"]) {
        const r = await get(p); assertEquals(r.s, 200, p); assertEquals(r.b, "[]", p + " leaked " + r.b);
      }
      for (const p of ["/rest/v1/clients?select=id,name", "/rest/v1/contacts?select=email"]) {
        const r = await get(p); assert(!r.b.includes("ELMI") && !r.b.includes("+elmi"), p + " leaked " + r.b);
      }
      for (const p of ["/rest/v1/intakes", "/rest/v1/mail_outbox", "/rest/v1/access_log", "/rest/v1/bot_keys", "/rest/v1/cases?select=delete_after", "/rest/v1/cases?select=liaa_decision_date"]) {
        const r = await get(p); assert(r.s >= 400, p + " should be refused, got " + r.s + " " + r.b.slice(0, 100));
      }
      const elmiDoc = (await q("select id, storage_path from documents where case_id = $1 limit 1", [elmiCase]))[0];
      const elmiReq = (await q("select id from case_requirements where case_id = $1 and kind = 'text' limit 1", [elmiCase]))[0];
      const rpc = async (fn: string, body: unknown) => { const r = await asUser(tok, "/rest/v1/rpc/" + fn, { method: "POST", body: JSON.stringify(body) }); await r.body?.cancel(); return r.status; };
      assert(await rpc("document_download_path", { p_document: elmiDoc.id }) >= 400, "download path of other client");
      assert(await rpc("delete_my_document", { p_document: elmiDoc.id }) >= 400, "delete other client's file");
      assert(await rpc("save_answer", { p_requirement: elmiReq.id, p_text: "hack" }) >= 400, "answer on other client's case");
      const elmiClient = (await q("select client_id from cases where id = $1", [elmiCase]))[0].client_id;
      const sp = elmiClient + "/" + elmiCase + "/" + crypto.randomUUID() + "__x.pdf";
      const up = await asUser(tok, "/storage/v1/object/case-files/" + sp, { method: "POST", body: "%PDF-1.4", headers: { "content-type": "application/pdf" } });
      assert(up.status >= 400, "upload into other client's folder: " + up.status); await up.body?.cancel();
      const sign = await asUser(tok, "/storage/v1/object/sign/case-files/" + elmiDoc.storage_path, { method: "POST", body: JSON.stringify({ expiresIn: 60 }) });
      assert(sign.status >= 400, "signed URL for other client's file: " + sign.status); await sign.body?.cancel();
      const patch = await asUser(tok, "/rest/v1/cases?id=eq." + robologicCase, { method: "PATCH", body: JSON.stringify({ ai_processing_allowed: true }) });
      assert(patch.status >= 400, "client cannot switch AI on: " + patch.status); await patch.body?.cancel();
      assertEquals((await q("select ai_processing_allowed from cases where id = $1", [robologicCase]))[0].ai_processing_allowed, false);
      assertEquals((await q("select count(*)::int n from case_requirements where case_id = $1 and answer_text = 'hack'", [elmiCase]))[0].n, 0);
      const anon = await fetch(GW + "/rest/v1/cases", { headers: { apikey: PUB } });
      const anonBody = await anon.text();
      assert(anon.status >= 400 || anonBody === "[]", "anon sees no cases: " + anonBody.slice(0, 100));
    });

    await t.step("login link: reused and expired links are refused with a clear message; wrong code too", async () => {
      const page = await newPage(375, 812, true);
      const link = SITE + "/portals/?token_hash=" + encodeURIComponent("testhash:" + P.elmi.email) + "&type=email";
      await page.goto(link, { waitUntil: "networkidle0" });
      await page.click("#b-link");
      await page.waitForSelector("#cases a.case-card", { timeout: 10000 });
      await page.click("#logout"); await page.waitForSelector("#v-login:not([hidden])", { timeout: 5000 });
      const p2 = await newPage(375, 812, true);
      await p2.goto(link, { waitUntil: "networkidle0" });
      await p2.click("#b-link");
      await p2.waitForFunction(() => document.getElementById("msg")!.textContent!.includes("Saite nav derīga"), { timeout: 10000 });
      assert(await p2.$eval("#v-login", (n) => !(n as HTMLElement).hidden), "back to the email form");
      await p2.screenshot({ path: SHOTS + "/login_link_reused_mobile.png" });
      const p3 = await newPage(375, 812, true);
      await p3.goto(SITE + "/portals/?token_hash=" + encodeURIComponent("expiredhash:" + P.elmi.email) + "&type=email", { waitUntil: "networkidle0" });
      await p3.click("#b-link");
      await p3.waitForFunction(() => document.getElementById("msg")!.textContent!.includes("Saite nav derīga"), { timeout: 10000 });
      assertEquals(new URL(p3.url()).search, "", "token removed from the address bar");
      await p3.type("#i-email", P.elmi.email); await p3.click("#f-email [type=submit]");
      await p3.waitForSelector("#f-code:not([hidden])", { timeout: 10000 });
      await p3.type("#i-code", "000000"); await p3.click("#f-code [type=submit]");
      await p3.waitForFunction(() => document.getElementById("msg")!.textContent!.includes("Kods nav derīgs"), { timeout: 5000 });
      await p3.screenshot({ path: SHOTS + "/login_wrong_code_mobile.png" });
      for (const p of [page, p2, p3]) await p.close();
      assert(/otp_expiry = 900/.test(await Deno.readTextFile("supabase/config.toml")), "15 minute code and link expiry in config.toml");
    });

    await t.step("landing page, privacy page and portal login on a phone (375 px), no overflow", async () => {
      const page = await newPage(375, 812, true);
      await page.goto(SITE + "/index.html", { waitUntil: "networkidle0" });
      await noOverflow(page, 375);
      const pr = await page.$("#cenas");
      if (pr) await pr.screenshot({ path: SHOTS + "/landing_pricing_mobile.png" });
      await page.goto(SITE + "/portals/", { waitUntil: "networkidle0" });
      await noOverflow(page, 375);
      await page.screenshot({ path: SHOTS + "/portal_login_mobile.png" });
      await page.goto(SITE + "/privatuma-politika.html", { waitUntil: "networkidle0" });
      await noOverflow(page, 375);
      await page.close();
    });

    await t.step("no CSP violations or script errors; nothing was sent", async () => {
      assertEquals(problems, []);
      assertEquals((await q("select count(*)::int n from mail_outbox where status = 'sent'"))[0].n, 0);
    });
  } finally {
    await browser.close();
    await gwServer.shutdown(); await siteServer.shutdown();
    await pool.end();
  }
} });
