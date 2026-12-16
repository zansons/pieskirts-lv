// send-mail: outbox worker, called every minute by pg_cron (see supabase/sql/schedule_jobs.sql).
// Sends through Zoho SMTP on port 465 (SSL). Supabase blocks outbound 25 and 587, so 465 is required.
import nodemailer from "npm:nodemailer@10.6.6";
import brand from "../_shared/brand.json" with { type: "json" };
import { render } from "../_shared/templates.ts";
import { adminClient, env, json, timingSafeEqual } from "../_shared/util.ts";

export async function handle(req: Request): Promise<Response> {
  if (req.method !== "POST" || !timingSafeEqual(req.headers.get("x-cron-secret") || "", env("CRON_SECRET"))) return json({ ok: false }, 401);
  const db = adminClient();
  await db.rpc("requeue_stuck_outbox");
  const { data: rows, error } = await db.rpc("claim_outbox", { p_limit: 20 });
  if (error) return json({ ok: false, error: error.message }, 500);
  if (!rows || rows.length === 0) return json({ ok: true, sent: 0 });
  const transport = nodemailer.createTransport({
    host: env("SMTP_HOST", "smtppro.zoho.com"), port: Number(env("SMTP_PORT", "465")), secure: true,
    auth: { user: env("SMTP_USER"), pass: env("SMTP_PASS") },
  });
  const from = '"' + brand.name + '" <' + env("MAIL_FROM", brand.info_email) + ">";
  let sent = 0, failed = 0;
  for (const row of rows as { id: string; to_email: string; template: string; vars: Record<string, unknown> }[]) {
    try {
      const mail = render(row.template, row.vars || {});
      await transport.sendMail({ from, to: row.to_email, replyTo: brand.info_email, subject: mail.subject, text: mail.text,
        headers: { "Auto-Submitted": "auto-generated", "X-Portal-Template": row.template } });
      await db.rpc("finish_outbox", { p_id: row.id, p_ok: true, p_error: null });
      sent++;
    } catch (e) {
      await db.rpc("finish_outbox", { p_id: row.id, p_ok: false, p_error: e instanceof Error ? e.message : String(e) });
      failed++;
    }
  }
  return json({ ok: true, sent, failed });
}

if (import.meta.main) Deno.serve(handle);
