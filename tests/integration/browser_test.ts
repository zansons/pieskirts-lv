/// <reference lib="dom" />
// Browser test: real Chrome (puppeteer-core) against the static site served with the production CSP from _headers,
// the fake Supabase gateway and the real Edge Function code. Started by tests/run_e2e.sh after the API test. LOCAL TEST ONLY.
import { assert, assertEquals } from "jsr:@std/assert@1.0.13";
import puppeteer from "npm:puppeteer-core@26.1.0";
import { gateway, pool, PUB } from "./fake_supabase.ts";

const PORT = Number(Deno.env.get("FAKE_PORT"));
const SITE_PORT = Number(Deno.env.get("SITE_PORT"));
const GW = "http://127.0.0.1:" + PORT;
const SITE = "http://127.0.0.1:" + SITE_PORT;
const TMP = Deno.env.get("E2E_TMP")!;
const CHROME = Deno.env.get("CHROME_BIN") || "/usr/bin/google-chrome";
const BOT_KEY = "test-bot-key-browser-" + crypto.randomUUID().replaceAll("-", "");
let mode: "portal" | "placeholder" | "broken" = "portal";

// Static server with the same headers Netlify would send (connect-src gets the local gateway instead of https://<ref>.supabase.co).
const headersFile = await Deno.readTextFile("_headers");
const csp = (headersFile.match(/Content-Security-Policy: (.+)/) || [])[1]!.replace("https://PORTAL_SUPABASE_HOST", GW);
const types: Record<string, string> = { html: "text/html; charset=utf-8", js: "text/javascript", css: "text/css", svg: "image/svg+xml", png: "image/png", ico: "image/x-icon", txt: "text/plain", json: "application/json", webp: "image/webp", jpg: "image/jpeg" };
async function site(req: Request): Promise<Response> {
  let p = decodeURIComponent(new URL(req.url).pathname);
  const h = new Headers({ "content-security-policy": csp, "x-frame-options": "DENY", "x-content-type-options": "nosniff" });
  if (p === "/portals/config.js") {
    h.set("content-type", "text/javascript");
    const url = mode === "portal" ? GW : mode === "broken" ? GW + "/broken" : "https://YOUR-PROJECT-REF.supabase.co";
    const key = mode === "placeholder" ? "sb_publishable_REPLACE_ME" : PUB;
    return new Response("window.PORTAL_CONFIG = " + JSON.stringify({ supabaseUrl: url, publishableKey: key }) + ";\n", { headers: h });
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
async function cli(...a: string[]) {
  const env = { PORTAL_SECRETS_DIR: TMP + "/bsecrets", PORTAL_STATE_DIR: TMP + "/bstate", PORTAL_CLIENTS_ROOT_PIESKIRTS: TMP + "/bclients", PORTAL_TEST_NOT_QUIET: "1" };
  const o = await new Deno.Command("python3", { args: ["bot/portal_cli.py", "--brand", "pieskirts", ...a], env }).output();
  if (o.code !== 0) throw new Error("cli " + a.join(" ") + ": " + new TextDecoder().decode(o.stderr));
  return JSON.parse(new TextDecoder().decode(o.stdout));
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

Deno.test({ name: "portal in a real browser", sanitizeOps: false, sanitizeResources: false, fn: async (t) => {
  const gwServer = Deno.serve({ port: PORT, hostname: "127.0.0.1", onListen() {} }, gateway);
  const siteServer = Deno.serve({ port: SITE_PORT, hostname: "127.0.0.1", onListen() {} }, site);
  await Deno.mkdir(TMP + "/bsecrets", { recursive: true });
  await Deno.writeTextFile(TMP + "/bsecrets/portal_pieskirts.json", JSON.stringify({ url: GW + "/functions/v1/bot-api", key: BOT_KEY }));
  await q("insert into public.bot_keys (name, key_hash, scopes) values ('browser', encode(extensions.digest($1, 'sha256'), 'hex'), '{read,write,delete}')", [BOT_KEY]);
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--disable-gpu", "--no-first-run"] });
  const problems: string[] = [];
  async function newPage(width = 1200) {
    const ctx = await browser.createBrowserContext(); // fresh storage per page
    const page = await ctx.newPage();
    await page.setViewport({ width, height: 900 });
    page.on("console", (m) => { const tx = m.text(); if (/Content Security Policy|Refused to|Uncaught|TypeError|ReferenceError/i.test(tx)) problems.push(tx); });
    page.on("pageerror", (e) => problems.push("pageerror " + String(e)));
    await page.setRequestInterception(true);
    page.on("request", (r) => {
      if (r.url().startsWith("https://api.web3forms.com")) {
        const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, OPTIONS" };
        if (r.method() === "OPTIONS") { r.respond({ status: 204, headers: cors, body: "" }); return; }
        web3Posts.push(r.postData() || ""); r.respond({ status: 200, contentType: "application/json", headers: cors, body: JSON.stringify({ success: true }) });
      }
      else if (r.url().startsWith("http://127.0.0.1")) r.continue();
      else r.respond({ status: 404, body: "" }); // no real network in tests
    });
    return page;
  }
  const web3Posts: string[] = [];
  let caseId = "", reqId = "";
  try {
    await t.step("landing page: portal intake shows provisional result and step 2, no Web3Forms call", async () => {
      mode = "portal";
      const page = await newPage();
      await page.goto(SITE + "/index.html", { waitUntil: "networkidle0" });
      await page.type("#f-name", "Tests Levi");
      await page.type("#f-company", "[TESTS-LEVI] SIA Pārlūks");
      await page.type("#f-email", "parluks@tests-levi.invalid");
      await page.select("#f-service", await page.$eval("#f-service", (s) => (s as HTMLSelectElement).options[1].value));
      await page.click("input[name=consent]");
      await sleep(3200); // the time trap needs at least 3 s on the page
      await page.click("#order-form [type=submit]");
      await page.waitForFunction(() => { const r = document.getElementById("intake-result"); return r && !r.hidden && r.textContent!.includes("Provizorisks"); }, { timeout: 10000 });
      const txt = await page.$eval("#intake-result", (n) => n.textContent || "");
      assert(txt.includes("Provizorisks atbilstības rezultāts"), txt);
      assertEquals(web3Posts.length, 0);
      await (await page.$("#intake-result"))!.screenshot({ path: (Deno.env.get("SHOT_DIR") || TMP) + "/intake_result.png" });
      assertEquals((await q("select count(*)::int n from intakes where email = 'parluks@tests-levi.invalid'"))[0].n, 1);
      const step2 = await page.$("#intake-result form");
      if (step2) {
        const sel = await page.$$("#intake-result form select");
        for (const s of sel) await s.evaluate((x) => { const e = x as HTMLSelectElement; e.selectedIndex = e.options.length > 1 ? 1 : 0; e.dispatchEvent(new Event("change")); });
        const radios = await page.$$("#intake-result form input[type=radio]");
        if (radios.length) await radios[0].click();
        await page.click("#intake-result form [type=submit]");
        await page.waitForFunction(() => document.getElementById("intake-result")!.textContent!.includes("Rezultāts atjaunināts") || document.getElementById("intake-result")!.textContent!.includes("Neizdevās"), { timeout: 10000 });
        const t2 = await page.$eval("#intake-result", (n) => n.textContent || "");
        assert(t2.includes("Rezultāts atjaunināts"), t2);
      }
      await page.close();
    });

    await t.step("landing page: broken portal falls back to Web3Forms; placeholder config behaves as before", async () => {
      for (const m of ["broken", "placeholder"] as const) {
        mode = m; const before = web3Posts.length;
        const page = await newPage();
        await page.goto(SITE + "/index.html", { waitUntil: "networkidle0" });
        await page.type("#f-name", "Tests Levi");
        await page.type("#f-company", "[TESTS-LEVI] SIA Rezerve");
        await page.type("#f-email", "rezerve@tests-levi.invalid");
        await page.select("#f-service", await page.$eval("#f-service", (s) => (s as HTMLSelectElement).options[1].value));
        await page.click("input[name=consent]");
        await sleep(3200);
        await page.click("#order-form [type=submit]");
        await page.waitForFunction(() => /\b(ok|err)\b/.test(document.getElementById("form-status")!.className), { timeout: 20000 });
        assert(await page.$eval("#form-status", (n) => n.className.includes("ok")), m + ": " + await page.$eval("#form-status", (n) => n.textContent));
        assertEquals(web3Posts.length, before + 1, m);
        assert(await page.$eval("#intake-result", (n) => (n as HTMLElement).hidden), "no portal result in " + m + " mode");
        await page.close();
      }
      mode = "portal";
    });

    await t.step("portal: placeholder config shows the 'not open yet' view", async () => {
      mode = "placeholder";
      const page = await newPage();
      await page.goto(SITE + "/portals/", { waitUntil: "networkidle0" });
      assert(await page.$eval("#v-off", (n) => !(n as HTMLElement).hidden));
      await page.close(); mode = "portal";
    });

    await t.step("portal: code login, case list, case page, upload, text answer, delete, logout (320 px wide)", async () => {
      const c = await cli("new-case", "--email", "parluks@tests-levi.invalid", "--client-name", "[TESTS-LEVI] SIA Pārlūks", "--programme", "liaa_export_plan", "--title", "[TESTS-LEVI] Pārlūka lieta", "--template", "liaa_export_plan");
      caseId = c.case_id || c.id || c.case?.id;
      assert(caseId, JSON.stringify(c));
      await cli("deadline", "add", caseId, "2027-02-01", "Iesniegt rēķinus", "--kind", "client");
      await cli("req", "add", caseId, "--code", "apgrozijums", "--label", "Apgrozījums 2025. gadā", "--kind", "text");
      const page = await newPage(320);
      await page.goto(SITE + "/portals/", { waitUntil: "networkidle0" });
      await page.type("#i-email", "parluks@tests-levi.invalid");
      await page.click("#f-email [type=submit]");
      await page.waitForSelector("#f-code:not([hidden])", { timeout: 10000 });
      await page.type("#i-code", "000000");
      await page.click("#f-code [type=submit]");
      await page.waitForFunction(() => document.getElementById("msg")!.className.includes("err"), { timeout: 5000 });
      await page.$eval("#i-code", (n) => { (n as HTMLInputElement).value = ""; });
      await page.type("#i-code", "123456");
      await page.click("#f-code [type=submit]");
      await page.waitForSelector("#cases a.case-card", { timeout: 10000 });
      const cards = await page.$$eval("#cases a.case-card", (a) => a.map((x) => x.textContent || ""));
      assertEquals(cards.length, 1); assert(cards[0].includes("Pārlūka lieta"), cards[0]);
      await page.click("#cases a.case-card");
      await page.waitForFunction(() => document.getElementById("case-body")!.textContent!.includes("Iesniegt rēķinus"), { timeout: 10000 });
      const fileInputs = await page.$$("#case-body input[type=file]");
      assert(fileInputs.length > 0);
      reqId = (await fileInputs[0].evaluate((n) => n.id)).replace(/^up-/, "");
      await Deno.writeFile(TMP + "/rekins.pdf", new TextEncoder().encode("%PDF-1.4\n% test rekins\n"));
      await Deno.writeFile(TMP + "/virus.exe", new TextEncoder().encode("MZ fake"));
      await (fileInputs[0] as unknown as { uploadFile(p: string): Promise<void> }).uploadFile(TMP + "/virus.exe");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#case-body .status.err")).some((s) => s.textContent!.length > 0), { timeout: 5000 });
      const fi = await page.$("#up-" + reqId);
      await (fi as unknown as { uploadFile(p: string): Promise<void> }).uploadFile(TMP + "/rekins.pdf");
      await page.waitForFunction(() => document.getElementById("case-body")!.textContent!.includes("rekins.pdf"), { timeout: 10000 });
      assertEquals(await page.$eval("#msg", (n) => n.textContent), "Fails saņemts. Paldies!");
      const docs = await q("select original_name, sha256, size_bytes from documents where case_id = $1", [caseId]);
      assertEquals(docs.length, 1); assertEquals(docs[0].original_name, "rekins.pdf");
      const tx = await page.$("#case-body input[type=text]");
      assert(tx, "text answer field");
      await tx!.type("1 200 000 EUR");
      await page.evaluate(() => { const f = document.querySelector("#case-body input[type=text]")!.closest("form")!; f.requestSubmit(); });
      await page.waitForFunction(() => document.getElementById("msg")!.textContent!.includes("Saglabāts"), { timeout: 10000 });
      const ans = await q("select answer_text from case_requirements where case_id = $1 and kind = 'text' and answer_text is not null", [caseId]);
      assertEquals(ans.length, 1);
      const sw = await page.evaluate(() => document.documentElement.scrollWidth);
      assert(sw <= 330, "horizontal overflow at 320 px: " + sw);
      await page.screenshot({ path: (Deno.env.get("SHOT_DIR") || TMP) + "/case_320.png", fullPage: true });
      page.on("dialog", (d) => d.accept());
      const delBtn = await page.$$("#case-body button.ghost");
      if (delBtn.length) {
        await delBtn[0].click();
        await page.waitForFunction(() => !document.getElementById("case-body")!.textContent!.includes("rekins.pdf"), { timeout: 10000 });
        assertEquals((await q("select count(*)::int n from documents where case_id = $1 and deleted_at is null", [caseId]))[0].n, 0);
      }
      await page.click("#logout");
      await page.waitForSelector("#v-login:not([hidden])", { timeout: 5000 });
      await page.close();
    });

    await t.step("portal: email link (token_hash) logs in with one button press", async () => {
      const page = await newPage();
      await page.goto(SITE + "/portals/?token_hash=" + encodeURIComponent("testhash:parluks@tests-levi.invalid") + "&type=email", { waitUntil: "networkidle0" });
      await page.waitForSelector("#v-link:not([hidden])", { timeout: 5000 });
      await page.click("#b-link");
      await page.waitForSelector("#cases a.case-card", { timeout: 10000 });
      assertEquals(new URL(page.url()).search, "");
      await page.close();
    });

    await t.step("no CSP violations or script errors in any page", () => {
      assertEquals(problems, []);
    });
  } finally {
    await browser.close();
    await gwServer.shutdown(); await siteServer.shutdown();
    await pool.end();
  }
} });
