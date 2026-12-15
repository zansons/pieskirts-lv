# Box scripts for the client portal

Model free Python 3 (stdlib only). They talk to the bot-api Edge Function with a bot key; they never touch the
database directly. They run on Levi's box from **/workspace/portal/box/** (copies or symlinks of these files, see SETUP.md
step 9), not from this checkout.

| File | What it does |
|---|---|
| portal_api.py | Small client: reads /home/box/secrets/portal_<brand>.json (`{"url": ..., "key": ...}`, chmod 600), retries, refuses client facing text with em/en dashes or over 500 chars, logs to /workspace/portal/events.log. |
| portal_sync.py | Run every 5 min from the poller loop: reads new events after the saved cursor, downloads uploads (SHA-256 check, magic bytes, optional clamscan), saves them under the mapped client folder `portal_uploads/<date>/` or /workspace/portal/inbox/<brand>/<case>/, marks them seen, and wakes the brand bot once per case (`--notify outbox` uses /workspace/mail/poller notification_outbox under poller.lock; `print` only prints; `none`). Lock file, 90 s hard timeout, cursor advances only after success. |
| portal_cli.py | Everything the bots do: health, events, intakes, intake, promote, new-case, add-contact, cases, case, stage [--notify], req set/add/template, deadline add/replace, publish, remind, close, export-case, delete-case --yes, map, suppress. Output is JSON. |

Examples:

```sh
B=/workspace/portal/box
python3 $B/portal_cli.py --brand pieskirts intakes
python3 $B/portal_cli.py --brand pieskirts promote <intake_id> --programme liaa_export_plan --title "LIAA eksporta plāns" --template liaa_export_plan --folder /workspace/granti/clients/<slug>
python3 $B/portal_cli.py --brand pieskirts stage <case_id> dokumenti --note "Gaidām MVK deklarāciju." --notify
python3 $B/portal_cli.py --brand pieskirts req set <req_id> rejected --reason "Rēķinā nav redzams datums."
python3 $B/portal_cli.py --brand pieskirts publish <case_id> plans.pdf --name "Eksporta plāna melnraksts.pdf"
python3 $B/portal_sync.py --brand pieskirts --notify print
```

Environment overrides (used by the tests): PORTAL_SECRETS_DIR, PORTAL_STATE_DIR, PORTAL_CLIENTS_ROOT_<BRAND>,
PORTAL_POLLER_DIR, PORTAL_TEST_NOT_QUIET.

Rules for bots: client facing text in Latvian, no em or en dashes; test data only with `[TESTS-LEVI]` names and
Žanis's own Gmail; `delete-case` and `suppress` are irreversible for the client and need a reason in the case log.
