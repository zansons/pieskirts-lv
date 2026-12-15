-- Scheduled jobs for the portal (run once in the SQL editor AFTER the migrations and AFTER the functions are deployed).
-- Replace the two placeholders below in the editor only. Do NOT commit real values.
-- send-mail: every minute (outbox worker, quiet hours are handled in SQL).
-- retention: nightly at 01:30 UTC (03:30 Riga in winter, 04:30 in summer).

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

-- Secrets live in Supabase Vault, not in the job text.
select vault.create_secret('https://YOUR-PROJECT-REF.supabase.co', 'portal_project_url', 'Portal project URL for cron');
select vault.create_secret('REPLACE_WITH_THE_SAME_CRON_SECRET_AS_THE_FUNCTION_SECRET', 'portal_cron_secret', 'x-cron-secret for send-mail and retention');

create or replace function private.call_portal_function(p_name text) returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'portal_project_url') || '/functions/v1/' || p_name,
    headers := jsonb_build_object('content-type', 'application/json',
                                  'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'portal_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000)
$$;
revoke all on function private.call_portal_function(text) from public, anon, authenticated;

select cron.unschedule(jobname) from cron.job where jobname in ('portal-send-mail', 'portal-retention');
select cron.schedule('portal-send-mail', '* * * * *', $$ select private.call_portal_function('send-mail') $$);
select cron.schedule('portal-retention', '30 1 * * *', $$ select private.call_portal_function('retention') $$);

-- Check: select jobname, schedule, active from cron.job;
-- Recent runs: select * from cron.job_run_details order by start_time desc limit 20;
-- HTTP results: select id, status_code, left(content, 200) from net._http_response order by id desc limit 20;
