# Piešķirts klienta portāls (v1): overview

Spec: /workspace/portal/SPEC.md on Levi's box. Setup steps: SETUP.md. Box scripts: bot/README.md.

**Status: draft PR, not live.** Copy, rules and policies validated 16.12.2026 (see Decisions). Waiting for Supabase, payment and DPA.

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

## Decisions (validator review, 16.12.2026)

Žanis delegated the copy, rules and policy approvals to Levi on 16.12.2026 ("do the approvals yourself as validator").
Payment (Supabase Pro, about 25 USD per month) and the Supabase DPA signature stay with Žanis. The portal is still not live.

1. **Copy**: all Latvian text was reviewed for grammar, clarity and house style (no em or en dashes; tools/check_dashes.py).
   The MELNRAKSTS banner and markers are removed. Changes: login hint wording, reminder email wording, stage label
   "Atskaites un maksājuma pieprasījumi", disclaimer ("uzvaras garantiju" was tender wording; now "Atbalsta piešķiršanu
   negarantējam"), checklists aligned with liaa.business.gov.lv (export plan: cost justification and self check score;
   voucher: product description, 3 offer price survey, conflict of interest certificate required since 12.11.2026).
2. **Programme rules** rechecked 16.12.2026 on liaa.business.gov.lv (checked_on updated, so verdicts can be "atbilst"):
   - Export plan: SMEs only; up to 40 000 EUR per year (de minimis), 60 %, max 30 % of last closed year's net turnover;
     applications until 31.12.2027 or while funds last; payment requests by 31 March of the next year (31.03.2028 for 2027);
     self check score at least 9; newly founded companies or no turnover in the last closed year cannot apply (was "warn",
     now "fail"); excluded sectors trade, financial intermediation (except fintech), gambling, tobacco, primary agriculture,
     fishing and aquaculture (new step 2 question "sector").
   - Innovation voucher: SMEs only (new "fail" check); 10 000 EUR (100 %), 25 000 EUR (85 %), design 5 000 EUR (85 %),
     highly qualified staff 25 000 EUR (45 %); while funds last, implementation 12 months, not after 29.02.2028.
   - EK project preparation: now up to 15 000 EUR (was 10 000 EUR), 50 %; costs only after applying to LIAA; payment request
     by 31.08.2029; large companies only together with SMEs (warn).
   - Digitalisation and AI programme: closed since 07.11.2025, LIAA does not plan to reopen it (stays hidden).
   - Tax debt: LIAA limit is 150 EUR (EK projects 1 000 EUR); kept as "warn".
3. **Pricing**: the landing page (LV, EN, RU), the provisional result and the case page (stages lemums, atskaites,
   pabeigts) say that reports and payment requests are not included in the fixed fee or the success fee in any option and
   cost 100 to 200 EUR each, agreed before work starts (Žanis, 09.12.2026).
4. **Data controller**: Žanis Peiners, natural person, brand Piešķirts, no registration number (business not registered),
   contact info@pieskirts.lv, exactly as the live privacy policy and footer already state. No postal address is published;
   GDPR art. 13 is met with the email contact. Add an address only if Žanis wants one (single item for him, not a blocker).
5. **AI processing (conservative default)**: the eligibility check is rules, not AI. Uploaded document contents are reviewed
   by a person only; AI assistants get metadata only (file name, type, size, checklist status). AI reading of document
   contents needs the client's written consent (contract or email), recorded per case with
   `portal_cli.py ai <case> allow|deny` (column cases.ai_processing_allowed, default false, readable but not writable by the
   client, shown on the case page). Until then portal_sync adds "(MI: saturu nelasīt, pārskata Žanis)" to the wake subject.
   Client data is never used for model training (contract clause 5.5). Stated in privacy policy section 5.a.
6. **Retention**: intakes without a case 6 months; closed cases 12 months after closing; for a project with a LIAA support
   decision the documents are kept 10 years from the decision date, because the support recipient must keep them that long
   (LIAA support contract clause 10.1 and 10.2, de minimis Regulation (EU) 2023/2831 art. 6(3); the EU funds rule, Regulation
   (EU) 2021/1060 art. 82, is 5 years from 31 December of the last payment year, so 10 years covers both). Record it with
   `portal_cli.py funding <case> YYYY-MM-DD` or `close <case> --liaa-decision YYYY-MM-DD`. SQL: cases.liaa_decision_date,
   private.case_keep_until(), set_funding_decision(); retention_paths/retention_finish never purge a funded case inside the
   10 year window. A client's erasure request (delete-case) still works: we keep the copy for the client, not for LIAA.
7. **SMTP**: `smtppro.zoho.com:465` (SSL) for info@pieskirts.lv. The Zoho Mail API shows a domain based account on the
   US data centre in the paid organisation (IMAP host imappro), and Zoho's help page lists smtppro for paid organisation
   users and smtp.zoho.com for personal and free organisation users. iesniegts.lv (free org, imap.zoho.com) uses
   `smtp.zoho.com:465`. A live SMTP login could not be tested from the box (outbound SMTP is cut during the TLS handshake on
   465 and 587 for every Zoho host) and the box has no SMTP password (only Mail API OAuth). send-mail now defaults to smtppro.
8. **Privacy policy**: privatuma-politika.html has the portal data, purposes, retention, Supabase Frankfurt, section 5.a on
   AI and the localStorage session; privacy-en.html and privacy-ru.html have a short summary section.

Still with Žanis: connect Supabase (OAuth), approve Supabase Pro (Pay tap) and sign the Supabase DPA before real client
documents; optionally add the AI consent clause to the contract template (/workspace/granti/contract_template.md 5.5).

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
