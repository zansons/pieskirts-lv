# Piešķirts klienta portāls (v1): overview

Spec: /workspace/portal/SPEC.md on Levi's box. Setup steps: SETUP.md. Box scripts: bot/README.md.

**Status: draft.** All client facing Latvian text is a MELNRAKSTS for Žanis's approval (banner on /portals/).

## What is in this branch

| Area | Files |
|---|---|
| Database (Postgres, RLS on every table, explicit grants only, helpers in unexposed `private` schema) | supabase/migrations/*.sql |
| Private storage bucket `case-files` (25 MB, per client paths, quota 200 files / 500 MB per case) | migration 2 |
| Edge Functions: submit-intake, request-login, bot-api, send-mail, retention | supabase/functions/ |
| Eligibility rules (Piešķirts programmes, checked_on dates, step 2 questions, disclaimer) | supabase/functions/_shared/rules/pieskirts.json |
| Email texts (4 client types + internal notice) | supabase/functions/_shared/templates.ts, supabase/templates/login_code.html |
| Cron (send-mail every minute, retention nightly) | supabase/sql/schedule_jobs.sql |
| Portal pages | portals/index.html, portal.js, portal.css, config.js (placeholder), vendor/supabase-js 2.120.0 |
| Landing form: portal first, Web3Forms fallback, then mailto | form.js, index.html (result box), en.html / ru.html (nav link only) |
| Netlify build + headers | tools/netlify-build.sh, netlify.toml, _headers |
| Box scripts (poll, CLI) | bot/ |
| Tests | tests/ |

### How it behaves

- **Landing form** (pieskirts.lv, LV page): sends to submit-intake. The visitor immediately sees a provisional
  result per programme (atbilst / jāprecizē / neatbilst, with reasons and the official source link) and optional
  step 2 questions. If the portal is down, slow (10 s) or not configured, the form silently falls back to Web3Forms
  exactly as before, then to a mailto link. EN and RU pages keep Web3Forms behaviour but can also use the portal
  (they get no result box; v1 copy is Latvian only).
- A programme whose checked_on date is older than 30 days (or whose status is not open) is never shown as atbilst:
  a pass becomes **jāprecizē** (rules must be rechecked on the official pages and the date updated). Today all are
  stale (checked_on 2026-11-03), so no visitor can get atbilst yet.
- **Login** is invite only: the bot creates the client account when it promotes an intake to a case. The client types
  their email, gets a 6 digit code (15 min) or a link, and sees only their own company's cases. Unknown emails get
  the same response and no email.
- **Case page**: stage tracker, deadlines, checklist (files and short text answers, reasons for rejected items),
  upload (allowed types: pdf, doc, docx, xls, xlsx, csv, jpg, jpeg, png, txt, edoc, asice, asics; 25 MB), list of uploads
  with delete (until the bot has seen the file), documents we publish for the client, download via short signed URLs.
- **Emails**: pieteikums_sanemts (after the form), trukst_dokumenti (reminder, when the bot runs `remind`),
  statuss (stage change with `--notify`), dokuments_sanemts (at most once per case per day), plus the internal
  "[PORTĀLS] Jauns pieteikums" to info@. Client emails respect quiet hours 22:00 to 07:00 Riga; the form confirmation
  and the internal notice go out immediately. Suppressed (opt out, bounced) addresses get nothing.
- **Bots**: portal_sync.py polls the bot API every 5 minutes, downloads new uploads into the client folder with SHA-256
  check, magic byte check and optional clamscan, marks them seen and wakes the Piešķirts bot once per case.
  portal_cli.py does everything else (promote, stage, requirements, deadlines, publish, remind, close, export, delete).
- **Retention**: intakes without a case 6 months; closed cases 12 months after closing (configurable per case);
  client deleted files after 1 day; orphan storage objects after 1 day; IP hashes after 30 days; access log 12 months;
  sent mail rows 90 days. Files are removed from Storage before their rows.

## Deviations from the spec

- Code lives in zansons/pieskirts-lv (not a separate zansons/portal repo), as Žanis asked. Netlify does not publish
  /supabase, /bot, /tests, /tools or the .md files (404 redirects in netlify.toml).
- netlify.toml now has a build command (sh tools/netlify-build.sh). Without the two env vars it changes nothing.
- The form confirmation and internal notice ignore quiet hours (a client who just submitted expects the email now);
  all other client emails wait until 07:00 Riga.
- Supabase JS is vendored (portals/vendor) instead of loaded from a CDN, so the CSP stays `script-src 'self'`.

## Copy and decisions for Žanis (draft, needs approval)

1. All Latvian text in portals/index.html, portal.js (T object), form.js (result box and step 2), templates.ts,
   login_code.html, stage labels (migration 3), checklist templates (migration 3) and rules/pieskirts.json.
2. Legal: data controller details for the privacy policy (Žanis Peiners as a natural person? address?), and the
   privacy policy section below.
3. GDPR and AI: may client documents uploaded to the portal be processed by AI assistants (Levi / Piešķirts bot)?
   That needs to be stated in the privacy policy and probably in the contract.
4. Retention periods above (especially 12 months after a case closes; LIAA projects may need documents longer).
5. Supabase Pro (about 25 USD per month) before real documents; DPA signature.
6. Programme rules: recheck the official pages and update checked_on, otherwise everything stays jāprecizē.

### Draft privacy policy section (MELNRAKSTS, not yet on the site)

> **Klienta portāls.** Ja izmantojat pieteikuma formu vai klienta portālu, mēs apstrādājam jūsu vārdu, e-pasta adresi,
> uzņēmuma nosaukumu un reģistrācijas numuru, jūsu atbildes uz atbilstības jautājumiem un dokumentus, kurus augšupielādējat.
> Mērķis: izvērtēt atbilstību atbalsta programmām un sagatavot pieteikumu pēc jūsu pasūtījuma. Tiesiskais pamats: līguma
> noslēgšana un izpilde. Dati glabājas Supabase (datu centrs Frankfurtē, Vācijā), e-pasti tiek sūtīti caur Zoho Mail.
> Pieteikumus bez noslēgta līguma dzēšam pēc 6 mēnešiem, lietas datus un dokumentus 12 mēnešus pēc lietas slēgšanas,
> rezerves kopijās tie var saglabāties vēl līdz 7 dienām. Jūs varat jebkurā laikā lūgt piekļuvi saviem datiem, to
> labošanu vai dzēšanu, rakstot uz info@pieskirts.lv. [Jāpapildina: pārzinis un adrese; vai dokumentu apstrādē tiek
> izmantoti mākslīgā intelekta rīki.]

## Porting to iesniegts.lv (not started)

1. New Supabase project in Frankfurt (one per brand), same migrations 1 and 2, a new brand migration with the Iesniegts
   stages and checklist templates (tender_full, tender_espd, monitoring), and setup steps 1 to 9 with info@iesniegts.lv
   (Zoho host smtp.zoho.com:465).
2. supabase/functions/_shared/brand.json and rules/iesniegts.json (procurement eligibility is different: tender link,
   deadline, CPV, ESPD questions), templates.ts wording, ALLOWED_ORIGINS=https://iesniegts.lv.
3. Copy portals/, form.js changes and the box scripts (they already take --brand iesniegts; mailbox name iesniegts).
4. Hosting: iesniegts.lv is on GitHub Pages from zansons/iesniegts-lv, which cannot set headers and has no build step.
   Either (recommended) move it to Netlify like pieskirts (DNS change at NIC.lv, needs Žanis's approval), or keep
   GitHub Pages with a committed portals/config.js (publishable key is public anyway), a
   `<meta http-equiv="Content-Security-Policy">` on every page (cannot express frame-ancestors) and a JS frame buster on /portals/.
