// request-login: invite only. Always the same answer, so nobody can test which emails are registered.
import { corsHeaders, allowedOrigin } from "../_shared/cors.ts";
import { adminClient, EMAIL_RE, ipHash, json, publicClient, rateLimit, readJson, str } from "../_shared/util.ts";

export const LOGIN_RESPONSE_LV = "Ja šī adrese ir reģistrēta pie mums, esam nosūtījuši 6 ciparu kodu. Kods derīgs 15 minūtes.";

export async function handle(req: Request): Promise<Response> {
  const cors = corsHeaders(req);
  if (req.method === "OPTIONS") return new Response(null, { status: allowedOrigin(req) ? 204 : 403, headers: cors });
  if (req.method !== "POST" || !allowedOrigin(req)) return json({ ok: false }, 403, cors);
  const started = Date.now();
  try {
    const body = await readJson(req, 2000);
    const email = str(body.email, 254).toLowerCase();
    if (EMAIL_RE.test(email)) {
      const db = adminClient();
      const ip = await ipHash(req);
      const okEmail = await rateLimit(db, "login:email:" + email, 3600, 5);
      const okIp = await rateLimit(db, "login:ip:" + ip, 3600, 5);
      if (okEmail && okIp) {
        const { data: contact } = await db.from("contacts").select("id, auth_user_id").eq("email", email).maybeSingle();
        if (contact?.auth_user_id) {
          // Supabase Auth sends the code with the "Magic link" template through the Zoho SMTP set in Auth settings.
          const { error } = await publicClient().auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
          await db.from("access_log").insert({ actor: "client:" + contact.id, action: error ? "login_code_error" : "login_code_sent", detail: error ? { code: error.code ?? error.message } : null });
        }
      }
    }
  } catch (e) {
    console.error("request-login", e instanceof Error ? e.message : e);
  }
  // Flatten timing so known and unknown addresses look the same.
  const wait = 700 - (Date.now() - started);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  return json({ ok: true, message: LOGIN_RESPONSE_LV }, 200, cors);
}

if (import.meta.main) Deno.serve(handle);
