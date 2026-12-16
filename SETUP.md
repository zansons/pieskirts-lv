# Piešķirts klienta portāls: setup (v1)

Everything that has to be done by hand to take the portal from this branch to production, in order.
Nothing here has been done yet. No Supabase project exists. Secrets never go into this repo: they go into
Supabase (function secrets, Vault, Auth SMTP), Netlify (environment variables) or /home/box/secrets on the box.

Cost note: the Supabase Free plan is enough to build and test, but it pauses after a week without traffic,
has no backups and allows 2 active projects. Move to Pro (about 25 USD per month, recheck on supabase.com/pricing)
**before the first real client uploads a real document**. That is a payment and needs Žanis's approval.

## 0. What you need

- Supabase account (Levi's or Žanis's, decided by Žanis) and the Supabase CLI (`npx supabase` works).
- Zoho app specific password for info@pieskirts.lv (already in /home/box/secrets; Levi loads it, it is never pasted into the repo or a chat).
- Netlify access for site strong-pastelito-6cfe66 (pieskirts.lv).
- On the box: python3 (stdlib only), optional clamav (`clamscan`).

## 1. Create the project (Frankfurt)

1. supabase.com > New project. Name `pieskirts-portal`, region **Central EU (Frankfurt), eu-central-1**, Free plan for now.
   Generate a strong database password and store it in the vault (do not reuse it anywhere).
2. Organization settings > Legal documents: accept/sign the **DPA** (GDPR data processing agreement).
3. Note the project ref (`<ref>`). The URL is `https://<ref>.supabase.co`.
4. Project Settings > API Keys: use the **new keys**. Create/copy the `sb_publishable_...` key (public, goes to Netlify)
   and a `sb_secret_...` key (server only, never in the browser, never in Netlify). Legacy anon/service_role JWT keys
   are not needed (functions read SUPABASE_SECRET_KEYS / SUPABASE_PUBLISHABLE_KEYS which Supabase injects automatically,
   and fall back to the legacy names).

## 2. Data API settings

Project Settings > Data API:
- Exposed schemas: **public only** (never add `private`).
- Extra search path: `public, extensions`.
- Leave "Enable Data API" on. Max rows 1000.

## 3. Run the migrations

From this repo checkout:

```sh
npx supabase login                      # browser login
npx supabase link --project-ref <ref>   # asks for the DB password
npx supabase db push                    # runs supabase/migrations/*.sql in order
```

Alternative without the CLI: open SQL editor and run, in this order, the three files in supabase/migrations/
(`..._portal_schema.sql`, `..._portal_rls_rpc.sql`, `..._brand_pieskirts.sql`).

Checks after running (SQL editor):
```sql
select tablename, rowsecurity from pg_tables where schemaname = 'public' order by 1;   -- all true
select id, public, file_size_limit from storage.buckets;                                -- case-files | false | 26214400
select count(*) from public.stages;                                                     -- 13
```

## 4. Storage bucket

The migration creates the private bucket `case-files` (25 MB per file, private, policies for signed in clients only,
paths `<client_id>/<case_id>/<uuid>__<name>`). Check in Dashboard > Storage that:
- `case-files` exists and is **not public**;
- under Policies it has exactly the two portal policies (insert + select for authenticated);
- Settings > Storage global upload limit is at least 25 MB (Free plan max is 50 MB).
Do not create other buckets. Do not make the bucket public.

## 5. Auth

Dashboard > Authentication:
1. **Sign In / Providers > Email**: enabled. "Allow new users to sign up": **off**. Confirm email: off (accounts are made by the bot).
   Email OTP length: **6**. Email OTP expiration: **900** seconds. Every other provider off, anonymous sign ins off.
2. **URL Configuration**: Site URL `https://pieskirts.lv/portals/`, redirect URLs `https://pieskirts.lv/portals/` only
   (add a deploy preview URL only while testing).
3. **Emails > SMTP Settings** (custom SMTP, Zoho US data centre):
   - Host: `smtppro.zoho.com`, port **465** (SSL). Settled 16.12.2026: pieskirts.lv is a paid Zoho organisation on the
     US data centre (Zoho help: smtppro for paid organisation users; smtp.zoho.com only for personal and free organisation
     users, which is iesniegts.lv). See PORTAL.md, Decisions 7.
   - Username: `info@pieskirts.lv`. Password: the Zoho **app specific password** (not the account password).
   - Sender email `info@pieskirts.lv`, sender name `Piešķirts`.
   - Rate limit: emails sent per hour 30.
4. **Emails > Templates > Magic Link**: subject and body from supabase/templates/login_code.html (draft text, Žanis approves).
   It contains the code `{{ .Token }}` and the link `https://pieskirts.lv/portals/?token_hash={{ .TokenHash }}&type=email`.
   The link only opens a page with a button, so mail scanners that prefetch links do not burn the code.
5. **Rate Limits**: token verifications 30 per 5 min per IP (default is fine), email sends as above.
6. After the Pro upgrade: Sessions > time box 30 days, inactivity timeout 7 days.

With the CLI, steps 1, 2, 4 and the SMTP block can instead be pushed from supabase/config.toml:
```sh
PORTAL_SMTP_HOST=smtppro.zoho.com PORTAL_SMTP_PASS='<app password>' npx supabase config push
```
(read the diff it prints before confirming).

## 6. Edge Functions: secrets and deploy

Secrets (Dashboard > Edge Functions > Secrets, or CLI). SUPABASE_URL and the keys are injected automatically.

| Name | Value |
|---|---|
| ALLOWED_ORIGINS | `https://pieskirts.lv` (add `https://deploy-preview-*--strong-pastelito-6cfe66.netlify.app` only while testing previews) |
| CRON_SECRET | random 48+ chars (same value goes into Vault in step 7) |
| IP_HASH_SALT | random 48+ chars (IP addresses are stored only as a daily salted hash, removed after 30 days) |
| SMTP_HOST | `smtppro.zoho.com` (same as Auth) |
| SMTP_PORT | `465` (Edge Functions block outbound 25 and 587) |
| SMTP_USER | `info@pieskirts.lv` |
| SMTP_PASS | Zoho app specific password |
| MAIL_FROM | `info@pieskirts.lv` |
| INTERNAL_NOTIFY_EMAIL | `info@pieskirts.lv` (where "[PORTĀLS] Jauns pieteikums" goes) |

```sh
openssl rand -base64 48 | tr -d '/+=' | head -c 48   # for CRON_SECRET and IP_HASH_SALT
npx supabase secrets set --env-file /home/box/secrets/portal_pieskirts_functions.env   # chmod 600 file, never in git
npx supabase functions deploy submit-intake request-login bot-api send-mail retention
```
config.toml sets verify_jwt = false for all five: each one checks its own credentials (origin + rate limits,
bot key, or cron secret).

## 7. Scheduled jobs (send-mail every minute, retention nightly)

Dashboard > Integrations: enable **pg_cron** and **pg_net** (or let the script do it). Then open
supabase/sql/schedule_jobs.sql in the SQL editor, replace the two placeholders (project URL, CRON_SECRET) **in the editor
only**, and run it. Check with `select jobname, schedule, active from cron.job;`.

## 8. Netlify

Site configuration > Environment variables (scope: Builds):
- `PORTAL_SUPABASE_URL` = `https://<ref>.supabase.co`
- `PORTAL_SUPABASE_PUBLISHABLE_KEY` = `sb_publishable_...`

The build (tools/netlify-build.sh) writes portals/config.js and puts the Supabase host into the CSP connect-src in _headers.
It refuses `sb_secret_` keys. Without the variables the build strips the placeholder and the site behaves
exactly as today (form posts to Web3Forms, /portals/ says the portal is not open yet). So the order is: set up Supabase
first, then set these two variables, then deploy. Deploys are Žanis's decision (merging this PR to main deploys).

## 9. Bot key and the box

1. Create a key and store only its hash in the database:
```sh
umask 077; KEY=$(openssl rand -hex 32)
printf '{"url": "https://<ref>.supabase.co/functions/v1/bot-api", "key": "%s"}
' "$KEY" > /home/box/secrets/portal_pieskirts.json
printf %s "$KEY" | sha256sum | cut -d' ' -f1    # copy this hash
unset KEY
```
   SQL editor: `insert into public.bot_keys (name, key_hash, scopes) values ('pieskirts', '<hash>', '{read,write,delete}');`
   Check: `python3 bot/portal_cli.py --brand pieskirts health`.
2. Install the scripts where the box expects them (no build, stdlib only):
```sh
mkdir -p /workspace/portal/box && cp bot/portal_api.py bot/portal_sync.py bot/portal_cli.py /workspace/portal/box/
```
   (or symlink to a checkout of main after merge). State goes to /workspace/portal/state, the log to /workspace/portal/events.log,
   files for unmapped cases to /workspace/portal/inbox/pieskirts/<case_id>/. Map a case to a client folder with
   `portal_cli.py --brand pieskirts map <case_id> /workspace/granti/clients/<slug>`.
3. Poller integration (Levi, box tech, not part of this PR):
   - add to /workspace/mail/poller/run_loop.sh, every 5 minutes:
     `python3 /workspace/portal/box/portal_sync.py --brand pieskirts --notify outbox` (it takes poller.lock itself,
     has a 90 s hard timeout, and also keeps a Free project from pausing);
   - teach classify_kind / the bot wake router the two new kinds `portal_intake` and `portal_upload`
     (subjects start with `[PORTĀLS]`, from info@pieskirts.lv);
   - auto_ack must ignore `[PORTĀLS]` subjects (the client already got the portal confirmation email).
   Until then run with `--notify print` (default) to see what it would wake.
4. Optional: `sudo apt-get install clamav` so uploads are virus scanned on download.

## 10. Smoke test in production (with test data only)

Use only `[TESTS-LEVI]` company names and Žanis's own Gmail as the contact. Never a real company's address.
1. Submit the form on https://pieskirts.lv with company `[TESTS-LEVI] SIA Paraugs`: you should see the provisional result;
   info@ gets "[TESTS-LEVI] [PORTĀLS] Jauns pieteikums"; the contact gets "Jūsu pieteikums ir saņemts".
2. `portal_cli.py --brand pieskirts intakes`, then `promote <intake_id> --programme liaa_export_plan --title '[TESTS-LEVI] ...' --template liaa_export_plan`.
3. Log in at https://pieskirts.lv/portals/ with that Gmail, upload a PDF, run portal_sync, check the file arrives and the hash matches.
4. `delete-case <id> --yes` when done.

## 11. Local testing (no Docker, no Supabase account needed)

```sh
sudo apt-get install -y postgresql-17          # server binaries only, the script starts its own throwaway cluster
# PostgREST v12+ static binary on PATH or POSTGREST_BIN=/workspace/portal/tools/postgrest
# Deno 2 (~/.deno/bin/deno), python3, optional google-chrome for the browser test
tests/run_db_tests.sh      # 83 SQL checks: RLS, grants, RPC rules, quotas, retention
tests/run_e2e.sh           # API end to end + real browser test (skipped if no Chrome)
```
run_e2e.sh starts Postgres and PostgREST on random local ports, applies the migrations on top of
tests/sql/00_local_supabase_stubs.sql (minimal auth/storage schemas), and runs the real Edge Function code behind a
small fake gateway (tests/integration/fake_supabase.ts) plus the real bot/*.py scripts. The browser test serves the site
with the production CSP from _headers. Login code in tests is `123456`. Everything is deleted afterwards.

What the local tests do **not** cover: real Supabase Auth (OTP emails, rate limits), real Storage (signed URLs,
MIME sniffing), Zoho SMTP delivery, pg_cron/pg_net/Vault, Netlify build on Netlify's servers.

To click through the UI locally against the test stack, run the static site with any server
(`python3 -m http.server 8080`) and put a local URL and key into portals/config.js (do not commit that change).

## 12. Rollback

- Remove the two Netlify variables and redeploy: the site returns to Web3Forms only, /portals/ shows "not open yet".
- Pause or delete the Supabase project (deleting removes all client data; export first with `portal_cli.py export-case`).
