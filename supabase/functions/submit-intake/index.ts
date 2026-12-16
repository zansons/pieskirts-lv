// submit-intake: public endpoint for the landing page form (primary path; form.js falls back to Web3Forms on any failure).
import brand from "../_shared/brand.json" with { type: "json" };
import rulesJson from "../_shared/rules/pieskirts.json" with { type: "json" };
import { corsHeaders, allowedOrigin } from "../_shared/cors.ts";
import { cleanAnswers, evaluate, type Rules } from "../_shared/eligibility.ts";
import { adminClient, EMAIL_RE, HttpError, ipHash, json, randomHex, rateLimit, readJson, sha256Hex, str } from "../_shared/util.ts";

const rules = rulesJson as unknown as Rules;

export async function handle(req: Request): Promise<Response> {
  const cors = corsHeaders(req);
  if (req.method === "OPTIONS") return new Response(null, { status: allowedOrigin(req) ? 204 : 403, headers: cors });
  if (req.method !== "POST") return json({ ok: false, error: "method" }, 405, cors);
  if (!allowedOrigin(req)) return json({ ok: false, error: "origin" }, 403, cors);
  try {
    const body = await readJson(req);
    const db = adminClient();
    const action = str(body.action, 20) || "submit";
    if (action === "step2") return await step2(db, body, cors);
    if (action !== "submit") throw new HttpError(400, "invalid");

    // Honeypot and time trap: answer like a success, store nothing, send nothing.
    const elapsed = Number(body.elapsed_ms);
    if (str(body.website, 500) !== "" || !Number.isFinite(elapsed) || elapsed < 3000) {
      return json({ ok: true, id: null, result: null, questions: [] }, 200, cors);
    }
    const p = {
      name: str(body.name, 200), company: str(body.company, 200), regno: str(body.regno, 11), email: str(body.email, 254).toLowerCase(),
      phone: str(body.phone, 50), service: str(body.service, 120), link: str(body.link, 1000), deadline: str(body.deadline, 10),
      message: str(body.message, 4000), page_language: str(body.page_language, 2),
    };
    const consent = body.consent === true || str(body.consent, 10) === "jā";
    if (!p.name || !p.company || !EMAIL_RE.test(p.email) || !consent) throw new HttpError(400, "invalid");
    if (p.regno && !/^[0-9]{11}$/.test(p.regno)) throw new HttpError(400, "invalid");
    if (p.deadline && !/^\d{4}-\d{2}-\d{2}$/.test(p.deadline)) throw new HttpError(400, "invalid");
    if (!brand.services.includes(p.service)) throw new HttpError(400, "invalid");

    const ip = await ipHash(req);
    const okIp = await rateLimit(db, "intake:ip:" + ip, 3600, 5);
    const okEmail = await rateLimit(db, "intake:email:" + p.email, 86400, 3);
    const okGlobal = await rateLimit(db, "intake:global", 86400, 200);
    // fallback:false tells form.js not to resend through Web3Forms.
    if (!okIp || !okEmail || !okGlobal) return json({ ok: false, error: "rate_limited", fallback: false }, 429, cors);

    const result = evaluate(rules, p.service, {});
    const token = randomHex(32);
    const { data: row, error } = await db.from("intakes").insert({
      source: "portal", payload: p, result, email: p.email, consent_text_version: brand.consent_text_version, ip_hash: ip,
      step2_token_hash: await sha256Hex(token), step2_expires_at: new Date(Date.now() + 24 * 3600 * 1000).toISOString(), status: "acked",
    }).select("id").single();
    if (error) throw error;
    const id = row.id as string;
    await db.from("case_events").insert({ intake_id: id, type: "intake", actor: "client:intake", payload: { service: p.service } });
    // The client's own confirmation and our internal notice go out at once (direct answer to the visitor's action).
    await db.rpc("queue_mail", { p_to: p.email, p_template: "pieteikums_sanemts", p_case: null, p_vars: {}, p_dedupe: "intake-ack:" + id, p_quiet: false });
    await db.rpc("queue_mail", { p_to: Deno.env.get("INTERNAL_NOTIFY_EMAIL") || brand.info_email, p_template: "iekseja_pieteikums", p_case: null,
      p_vars: { intake_id: id, payload: p, result }, p_dedupe: "intake-internal:" + id, p_quiet: false });
    return json({ ok: true, id, step2_token: token, result, questions: rules.step2 }, 200, cors);
  } catch (e) {
    if (e instanceof HttpError) return json({ ok: false, error: e.code }, e.status, cors);
    console.error("submit-intake", e instanceof Error ? e.message : e);
    return json({ ok: false, error: "server" }, 500, cors);
  }
}

async function step2(db: ReturnType<typeof adminClient>, body: Record<string, unknown>, cors: Record<string, string>): Promise<Response> {
  const id = str(body.id, 36), token = str(body.token, 64);
  if (!/^[0-9a-f-]{36}$/.test(id) || !/^[0-9a-f]{64}$/.test(token)) throw new HttpError(400, "invalid");
  const { data: row, error } = await db.from("intakes").select("id, payload, step2_token_hash, step2_expires_at").eq("id", id).maybeSingle();
  if (error) throw error;
  if (!row || row.step2_token_hash !== await sha256Hex(token) || new Date(row.step2_expires_at as string) < new Date()) {
    throw new HttpError(403, "expired");
  }
  const answers = cleanAnswers(rules, body.answers);
  const result = evaluate(rules, (row.payload as { service: string }).service, answers);
  const { error: e2 } = await db.from("intakes").update({ extra: answers, result }).eq("id", id);
  if (e2) throw e2;
  await db.from("case_events").insert({ intake_id: id, type: "intake_update", actor: "client:intake", payload: { fields: Object.keys(answers) } });
  return json({ ok: true, result }, 200, cors);
}

if (import.meta.main) Deno.serve(handle);
