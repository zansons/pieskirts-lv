// retention: nightly cleanup (pg_cron). Removes storage objects first, then rows (see retention_finish in SQL).
import { adminClient, env, json, timingSafeEqual } from "../_shared/util.ts";

export async function handle(req: Request): Promise<Response> {
  if (req.method !== "POST" || !timingSafeEqual(req.headers.get("x-cron-secret") || "", env("CRON_SECRET"))) return json({ ok: false }, 401);
  const db = adminClient();
  const { data: rows, error } = await db.rpc("retention_paths", { p_limit: 1000 });
  if (error) return json({ ok: false, error: error.message }, 500);
  const paths = ((rows || []) as { path: string }[]).map((r) => r.path);
  const removed: string[] = [];
  for (let i = 0; i < paths.length; i += 100) {
    const chunk = paths.slice(i, i + 100);
    const r = await db.storage.from("case-files").remove(chunk);
    if (!r.error) removed.push(...chunk);
  }
  const fin = await db.rpc("retention_finish", { p_purged: removed });
  if (fin.error) return json({ ok: false, error: fin.error.message }, 500);
  return json({ ok: true, listed: paths.length, removed: removed.length, summary: fin.data });
}

if (import.meta.main) Deno.serve(handle);
