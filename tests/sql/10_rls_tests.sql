-- RLS and RPC tests for the portal schema. Run by tests/run_db_tests.sh on a throwaway local Postgres.
-- Every check raises an exception on failure; the script prints PASS lines.
\set ON_ERROR_STOP on
\pset tuples_only on
\pset format unaligned
create schema test;
grant usage on schema test to public;

create function test.as_user(p uuid) returns void language plpgsql as $$
begin perform set_config('role', 'authenticated', false); perform set_config('request.jwt.claim.sub', p::text, false); end $$;
create function test.as_anon() returns void language plpgsql as $$
begin perform set_config('role', 'anon', false); perform set_config('request.jwt.claim.sub', '', false); end $$;
create function test.as_service() returns void language plpgsql as $$
begin perform set_config('role', 'service_role', false); perform set_config('request.jwt.claim.sub', '', false); end $$;
create function test.fails(p_sql text, p_label text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then raise notice 'PASS (blocked: %) %', sqlerrm, p_label; return; end;
  raise exception 'FAIL expected an error: %', p_label;
end $$;
create function test.count_is(p_sql text, p_n bigint, p_label text) returns void language plpgsql as $$
declare v bigint;
begin
  execute 'select count(*) from (' || p_sql || ') q' into v;
  if v is distinct from p_n then raise exception 'FAIL %: expected % rows, got %', p_label, p_n, v; end if;
  raise notice 'PASS %', p_label;
end $$;
create function test.ok(p_cond boolean, p_label text) returns void language plpgsql as $$
begin if not coalesce(p_cond, false) then raise exception 'FAIL %', p_label; end if; raise notice 'PASS %', p_label; end $$;
grant execute on all functions in schema test to public;

-- ---------- fixtures (superuser) ----------
insert into auth.users (id, email) values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'a@tests-levi.invalid'),
  ('bbbbbbbb-0000-4000-8000-000000000001', 'b@tests-levi.invalid');
insert into public.clients (id, name, reg_no, internal_note) values
  ('aaaaaaaa-0000-4000-8000-0000000000c1', '[TESTS-LEVI] Klients A', '40000000001', 'slepena piezime A'),
  ('bbbbbbbb-0000-4000-8000-0000000000c1', '[TESTS-LEVI] Klients B', '40000000002', 'slepena piezime B');
insert into public.contacts (id, client_id, email, auth_user_id) values
  ('aaaaaaaa-0000-4000-8000-0000000000d1', 'aaaaaaaa-0000-4000-8000-0000000000c1', 'a@tests-levi.invalid', 'aaaaaaaa-0000-4000-8000-000000000001'),
  ('bbbbbbbb-0000-4000-8000-0000000000d1', 'bbbbbbbb-0000-4000-8000-0000000000c1', 'b@tests-levi.invalid', 'bbbbbbbb-0000-4000-8000-000000000001');
insert into public.cases (id, client_id, programme, title, stage) values
  ('aaaaaaaa-0000-4000-8000-0000000000e1', 'aaaaaaaa-0000-4000-8000-0000000000c1', 'liaa_export_plan', '[TESTS-LEVI] A eksports', 'dokumenti'),
  ('bbbbbbbb-0000-4000-8000-0000000000e1', 'bbbbbbbb-0000-4000-8000-0000000000c1', 'liaa_voucher', '[TESTS-LEVI] B vaučers', 'dokumenti');
select private.apply_template('aaaaaaaa-0000-4000-8000-0000000000e1', 'liaa_export_plan');
select private.apply_template('bbbbbbbb-0000-4000-8000-0000000000e1', 'liaa_voucher');
insert into storage.objects (bucket_id, name, metadata) values
  ('case-files', 'bbbbbbbb-0000-4000-8000-0000000000c1/bbbbbbbb-0000-4000-8000-0000000000e1/bbbbbbbb-0000-4000-8000-0000000000f1__b.pdf', '{"size": 1000}'),
  ('case-files', 'aaaaaaaa-0000-4000-8000-0000000000c1/aaaaaaaa-0000-4000-8000-0000000000e1/aaaaaaaa-0000-4000-8000-0000000000f9__hidden.pdf', '{"size": 1000}');
insert into public.documents (id, case_id, direction, storage_path, original_name, size_bytes, status, visible_to_client) values
  ('bbbbbbbb-0000-4000-8000-0000000000f1', 'bbbbbbbb-0000-4000-8000-0000000000e1', 'from_client',
   'bbbbbbbb-0000-4000-8000-0000000000c1/bbbbbbbb-0000-4000-8000-0000000000e1/bbbbbbbb-0000-4000-8000-0000000000f1__b.pdf', 'b.pdf', 1000, 'new', true),
  ('aaaaaaaa-0000-4000-8000-0000000000f9', 'aaaaaaaa-0000-4000-8000-0000000000e1', 'to_client',
   'aaaaaaaa-0000-4000-8000-0000000000c1/aaaaaaaa-0000-4000-8000-0000000000e1/aaaaaaaa-0000-4000-8000-0000000000f9__hidden.pdf', 'hidden.pdf', 1000, 'new', false);
insert into public.case_events (case_id, type, actor, client_visible) values
  ('aaaaaaaa-0000-4000-8000-0000000000e1', 'stage_change', 'staff', true),
  ('aaaaaaaa-0000-4000-8000-0000000000e1', 'requirement_status', 'staff', false),
  ('bbbbbbbb-0000-4000-8000-0000000000e1', 'stage_change', 'staff', true);
insert into public.case_requirements (id, case_id, code, label_lv) values ('bbbbbbbb-0000-4000-8000-0000000000b9', 'bbbbbbbb-0000-4000-8000-0000000000e1', 'b_extra', 'B papildu');
insert into public.intakes (payload, email, consent_text_version) values ('{"company":"x"}', 'x@tests-levi.invalid', 'v1');
insert into public.bot_keys (name, key_hash, scopes) values ('test', repeat('0', 64), '{all}');

-- ---------- anonymous ----------
select test.as_anon();
select test.count_is('select * from public.stages', 13, 'anon can read stage labels');
select test.fails('select id from public.cases', 'anon cannot read cases');
select test.fails('select id from public.clients', 'anon cannot read clients');
select test.fails('select id from public.intakes', 'anon cannot read intakes');
select test.fails('select id from public.documents', 'anon cannot read documents');
select test.count_is('select * from storage.objects', 0, 'anon cannot list storage objects');
select test.fails($q$insert into storage.objects (bucket_id, name, metadata) values ('case-files', 'aaaaaaaa-0000-4000-8000-0000000000c1/aaaaaaaa-0000-4000-8000-0000000000e1/aaaaaaaa-0000-4000-8000-0000000000aa__x.pdf', '{"size":1}')$q$, 'anon cannot upload');
select test.fails($q$select public.register_upload('aaaaaaaa-0000-4000-8000-0000000000e1', null, 'x', 'x.pdf', 1, null, null)$q$, 'anon cannot call register_upload');
select test.fails($q$select public.hit_rate_limit('k', 60, 5)$q$, 'anon cannot call service RPC');

-- ---------- client A: reads ----------
select test.as_user('aaaaaaaa-0000-4000-8000-000000000001');
select test.count_is('select id from public.cases', 1, 'A sees exactly 1 case');
select test.count_is($q$select id from public.cases where id = 'bbbbbbbb-0000-4000-8000-0000000000e1'$q$, 0, 'A cannot see case of B');
select test.count_is('select id, name from public.clients', 1, 'A sees only own client');
select test.fails('select internal_note from public.clients', 'A cannot read internal_note');
select test.fails('select storage_path from public.documents', 'A cannot read storage_path column');
select test.count_is('select id from public.contacts', 1, 'A sees only own contact row');
select test.count_is($q$select id from public.case_requirements where case_id = 'bbbbbbbb-0000-4000-8000-0000000000e1'$q$, 0, 'A cannot see requirements of B');
select test.count_is('select id from public.case_requirements', 7, 'A sees own 7 requirements');
select test.count_is('select id from public.documents', 0, 'A sees no hidden or foreign documents');
select test.count_is('select id from public.case_events', 1, 'A sees only own client_visible events');
select test.count_is('select name from storage.objects', 0, 'A cannot list B or hidden objects');
select test.fails('select id from public.intakes', 'A cannot read intakes');
select test.fails('select id from public.mail_outbox', 'A cannot read mail_outbox');
select test.fails('select id from public.bot_keys', 'A cannot read bot_keys');
select test.fails('select id from public.access_log', 'A cannot read access_log');

-- ---------- client A: writes that must fail ----------
select test.fails($q$update public.cases set stage = 'pabeigts'$q$, 'A cannot set stage');
select test.fails($q$update public.case_requirements set status = 'accepted'$q$, 'A cannot set requirement status');
select test.fails($q$insert into public.case_deadlines (case_id, due_date, label_lv) values ('aaaaaaaa-0000-4000-8000-0000000000e1', '2027-01-01', 'x')$q$, 'A cannot add deadlines');
select test.fails($q$update public.documents set visible_to_client = true$q$, 'A cannot change visible_to_client');
select test.fails($q$insert into public.documents (case_id, direction, storage_path, original_name) values ('aaaaaaaa-0000-4000-8000-0000000000e1', 'to_client', 'p', 'n')$q$, 'A cannot insert documents directly');
select test.fails($q$delete from public.cases$q$, 'A cannot delete cases');
select test.fails($q$select public.promote_intake(null, 'z@x.lv', null, 'X', null, 'p', 't', null, null, null, 'x')$q$, 'A cannot call promote_intake');
select test.fails($q$select * from public.claim_outbox(10)$q$, 'A cannot call claim_outbox');
select test.fails($q$select private.queue_mail('z@x.lv', 't', null, '{}', null, true)$q$, 'A cannot call private.queue_mail');

-- ---------- client A: uploads ----------
select test.fails($q$insert into storage.objects (bucket_id, name, metadata) values ('case-files', 'bbbbbbbb-0000-4000-8000-0000000000c1/bbbbbbbb-0000-4000-8000-0000000000e1/aaaaaaaa-0000-4000-8000-0000000000a1__x.pdf', '{"size":1}')$q$, 'A cannot upload into B folder');
select test.fails($q$insert into storage.objects (bucket_id, name, metadata) values ('case-files', 'aaaaaaaa-0000-4000-8000-0000000000c1/bbbbbbbb-0000-4000-8000-0000000000e1/aaaaaaaa-0000-4000-8000-0000000000a1__x.pdf', '{"size":1}')$q$, 'A cannot upload into B case under own client prefix');
select test.fails($q$insert into storage.objects (bucket_id, name, metadata) values ('case-files', 'aaaaaaaa-0000-4000-8000-0000000000c1/aaaaaaaa-0000-4000-8000-0000000000e1/../x.pdf', '{"size":1}')$q$, 'A cannot upload with a bad path');
insert into storage.objects (bucket_id, name, metadata) values
  ('case-files', 'aaaaaaaa-0000-4000-8000-0000000000c1/aaaaaaaa-0000-4000-8000-0000000000e1/aaaaaaaa-0000-4000-8000-0000000000a1__mvk.xlsx', '{"size": 2048}'),
  ('case-files', 'aaaaaaaa-0000-4000-8000-0000000000c1/aaaaaaaa-0000-4000-8000-0000000000e1/aaaaaaaa-0000-4000-8000-0000000000a2__rekins.pdf', '{"size": 4096}'),
  ('case-files', 'aaaaaaaa-0000-4000-8000-0000000000c1/aaaaaaaa-0000-4000-8000-0000000000e1/aaaaaaaa-0000-4000-8000-0000000000a3__virus.exe', '{"size": 10}'),
  ('case-files', 'aaaaaaaa-0000-4000-8000-0000000000c1/aaaaaaaa-0000-4000-8000-0000000000e1/aaaaaaaa-0000-4000-8000-0000000000a4__big.pdf', '{"size": 30000000}');
select test.ok(true, 'A can upload into own case folder');
select test.fails($q$select public.register_upload('bbbbbbbb-0000-4000-8000-0000000000e1', null, 'bbbbbbbb-0000-4000-8000-0000000000c1/bbbbbbbb-0000-4000-8000-0000000000e1/bbbbbbbb-0000-4000-8000-0000000000f1__b.pdf', 'b.pdf', 1000, null, null)$q$, 'A cannot register a file in case B');
select test.fails($q$select public.register_upload('aaaaaaaa-0000-4000-8000-0000000000e1', null, 'aaaaaaaa-0000-4000-8000-0000000000c1/aaaaaaaa-0000-4000-8000-0000000000e1/aaaaaaaa-0000-4000-8000-0000000000a3__virus.exe', 'virus.exe', 10, null, null)$q$, 'A cannot register .exe');
select test.fails($q$select public.register_upload('aaaaaaaa-0000-4000-8000-0000000000e1', null, 'aaaaaaaa-0000-4000-8000-0000000000c1/aaaaaaaa-0000-4000-8000-0000000000e1/aaaaaaaa-0000-4000-8000-0000000000a4__big.pdf', 'big.pdf', 1, null, null)$q$, 'A cannot register a file over 25 MB (size from storage metadata)');
select test.fails($q$select public.register_upload('aaaaaaaa-0000-4000-8000-0000000000e1', null, 'aaaaaaaa-0000-4000-8000-0000000000c1/aaaaaaaa-0000-4000-8000-0000000000e1/aaaaaaaa-0000-4000-8000-0000000000a9__nav.pdf', 'nav.pdf', 1, null, null)$q$, 'A cannot register a file that is not in storage');
select test.fails($q$select public.register_upload('aaaaaaaa-0000-4000-8000-0000000000e1', 'bbbbbbbb-0000-4000-8000-0000000000b9', 'aaaaaaaa-0000-4000-8000-0000000000c1/aaaaaaaa-0000-4000-8000-0000000000e1/aaaaaaaa-0000-4000-8000-0000000000a1__mvk.xlsx', 'mvk.xlsx', 2048, null, null)$q$, 'A cannot attach upload to a requirement of B');
select test.ok(public.register_upload('aaaaaaaa-0000-4000-8000-0000000000e1',
  (select id from public.case_requirements where code = 'mvk_deklaracija'),
  'aaaaaaaa-0000-4000-8000-0000000000c1/aaaaaaaa-0000-4000-8000-0000000000e1/aaaaaaaa-0000-4000-8000-0000000000a1__mvk.xlsx', 'MVK deklarācija.xlsx', 2048,
  repeat('a', 64), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') is not null, 'A registers own upload');
select test.ok(public.register_upload('aaaaaaaa-0000-4000-8000-0000000000e1', null,
  'aaaaaaaa-0000-4000-8000-0000000000c1/aaaaaaaa-0000-4000-8000-0000000000e1/aaaaaaaa-0000-4000-8000-0000000000a2__rekins.pdf', 'rekins.pdf', 4096, null, 'application/pdf') is not null, 'A registers second upload');
select test.count_is($q$select id from public.case_requirements where code = 'mvk_deklaracija' and status = 'uploaded'$q$, 1, 'requirement becomes uploaded');
select test.count_is('select id from public.documents', 2, 'A sees own 2 uploads');
select test.count_is('select name from storage.objects', 2, 'A can read own registered objects only');
select test.count_is($q$select id from public.case_events where type = 'upload'$q$, 2, 'upload events visible to A');

-- text answers
select test.fails($q$select public.save_answer((select id from public.case_requirements where code = 'mvk_deklaracija'), 'x')$q$, 'A cannot save text into a file requirement');
select public.save_answer((select id from public.case_requirements where code = 'de_minimis_nr'), '  123456  ');
select test.count_is($q$select id from public.case_requirements where code = 'de_minimis_nr' and answer_text = '123456' and status = 'uploaded'$q$, 1, 'A saves text answer');
select test.fails($q$select public.save_answer((select id from public.case_requirements where code = 'de_minimis_nr'), repeat('x', 501))$q$, 'text answer max 500 chars');

-- downloads and deletes
select test.fails($q$select public.document_download_path('bbbbbbbb-0000-4000-8000-0000000000f1')$q$, 'A cannot get download path of B document');
select test.fails($q$select public.document_download_path('aaaaaaaa-0000-4000-8000-0000000000f9')$q$, 'A cannot get download path of a hidden document');
select test.ok(public.document_download_path((select id from public.documents where original_name = 'rekins.pdf')) like 'aaaaaaaa-%', 'A gets own download path');
select test.fails($q$select public.delete_my_document('bbbbbbbb-0000-4000-8000-0000000000f1')$q$, 'A cannot delete B document');
select public.delete_my_document((select id from public.documents where original_name = 'MVK deklarācija.xlsx'));
select test.count_is('select id from public.documents', 1, 'A deleted own new document');
select test.count_is($q$select id from public.case_requirements where code = 'mvk_deklaracija' and status = 'missing'$q$, 1, 'requirement back to missing after delete');

-- ---------- client B sees none of A ----------
select test.as_user('bbbbbbbb-0000-4000-8000-000000000001');
select test.count_is($q$select id from public.cases where client_id = 'aaaaaaaa-0000-4000-8000-0000000000c1'$q$, 0, 'B cannot see A cases');
select test.count_is($q$select id from public.documents where case_id = 'aaaaaaaa-0000-4000-8000-0000000000e1'$q$, 0, 'B cannot see A documents');
select test.count_is($q$select name from storage.objects where name like 'aaaaaaaa-%'$q$, 0, 'B cannot read A storage objects');
select test.fails($q$select public.delete_my_document('aaaaaaaa-0000-4000-8000-0000000000f9')$q$, 'B cannot delete A document');

-- ---------- service role (bot API) ----------
select test.as_service();
select test.ok((select count(*) from public.access_log where action = 'signed_url') = 1, 'download writes access_log');
select test.ok((select count(*) from public.mail_outbox where template = 'dokuments_sanemts') = 1, 'only one upload email per case per day');
select test.ok((public.set_case_stage('aaaaaaaa-0000-4000-8000-0000000000e1', 'gatavosana', 'Gatavojam pieteikumu.', true, 'bot:pieskirts') ->> 'emails_queued')::int = 1, 'stage change queues 1 email');
select test.ok((public.set_case_stage('aaaaaaaa-0000-4000-8000-0000000000e1', 'parbaude', null, true, 'bot:pieskirts') ->> 'emails_queued')::int = 0, 'second stage email same day is deduped');
select test.fails($q$select public.set_case_stage('aaaaaaaa-0000-4000-8000-0000000000e1', 'nav_tada', null, false, 'bot')$q$, 'unknown stage rejected');
select test.ok((public.notify_missing('aaaaaaaa-0000-4000-8000-0000000000e1', 'bot:pieskirts') ->> 'emails_queued')::int = 1, 'missing documents email queued');
select test.ok(public.hit_rate_limit('t', 3600, 2) and public.hit_rate_limit('t', 3600, 2) and not public.hit_rate_limit('t', 3600, 2), 'rate limit trips on the 3rd hit');
select test.ok(private.next_send_time('2026-12-16 23:30+02') = '2026-12-17 07:00+02', 'quiet hours: 23:30 waits to 07:00');
select test.ok(private.next_send_time('2026-12-16 05:00+02') = '2026-12-16 07:00+02', 'quiet hours: 05:00 waits to 07:00');
select test.ok(private.next_send_time('2026-12-16 12:00+02') = '2026-12-16 12:00+02', 'daytime sends now');
select test.ok(private.next_send_time('2026-07-16 06:59+03') = '2026-07-16 07:00+03', 'quiet hours in summer time');
insert into public.email_suppressions (email, reason) values ('a@tests-levi.invalid', 'test');
select test.ok(public.queue_mail('a@tests-levi.invalid', 'statuss', null, '{}', 'supp-test', false) is null, 'suppressed address is not queued');
delete from public.email_suppressions;
select test.ok((select count(*) from public.claim_outbox(50)) >= 0, 'claim_outbox runs');
select test.ok((public.promote_intake((select id from public.intakes limit 1), 'c@tests-levi.invalid', 'C Tests', '[TESTS-LEVI] Klients C', '40000000003',
  'liaa_voucher', '[TESTS-LEVI] C vaučers', 'pieteikums', 'liaa_voucher', null, 'bot:pieskirts') ->> 'requirements_added')::int = 8, 'promote creates client, contact, case and 8 requirements');
select test.fails($q$select public.promote_intake(null, 'a@tests-levi.invalid', null, 'X', '40000000002', 'p', 't', null, null, null, 'bot')$q$, 'email of client A cannot be attached to client B');
select test.ok((select status from public.intakes limit 1) = 'converted', 'intake marked converted');

-- retention
select public.close_case('aaaaaaaa-0000-4000-8000-0000000000e1', 12, 'bot:pieskirts');
update public.cases set delete_after = now() - interval '1 day' where id = 'aaaaaaaa-0000-4000-8000-0000000000e1';
update public.documents set deleted_at = now() - interval '2 days' where original_name = 'MVK deklarācija.xlsx';
select test.ok((select count(*) from public.retention_paths(500) where reason = 'case_expired') = 3, 'retention lists expired case files');
select test.ok((public.retention_finish(array(select path from public.retention_paths(500))) ->> 'cases_deleted')::int = 1, 'retention deletes the expired case after its files are purged');
select test.count_is($q$select id from public.cases where id = 'aaaaaaaa-0000-4000-8000-0000000000e1'$q$, 0, 'expired case gone');
select test.ok((select count(*) from public.access_log where action = 'retention_run') = 1, 'retention writes access_log summary');
select test.count_is($q$select id from public.cases where id = 'bbbbbbbb-0000-4000-8000-0000000000e1'$q$, 1, 'other case untouched');

-- LIAA funded projects: documents kept 10 years from the decision (validator review 16.12.2026)
select test.ok((public.close_case('bbbbbbbb-0000-4000-8000-0000000000e1', 12, 'bot:pieskirts', '2026-06-01') ->> 'delete_after')::timestamptz::date = '2036-06-01', 'funded case: kept 10 years from the LIAA decision');
update public.cases set delete_after = now() - interval '1 day' where id = 'bbbbbbbb-0000-4000-8000-0000000000e1';
select test.ok((select count(*) from public.retention_paths(500) where reason = 'case_expired') = 0, 'funded case: files not purged inside the 10 year window even if delete_after is wrong');
select public.retention_finish('{}');
select test.count_is($q$select id from public.cases where id = 'bbbbbbbb-0000-4000-8000-0000000000e1'$q$, 1, 'funded case: row not deleted inside the 10 year window');
select public.close_case((select id from public.cases where title = '[TESTS-LEVI] C vaučers'), 12, 'bot:pieskirts');
select test.ok((public.set_funding_decision((select id from public.cases where title = '[TESTS-LEVI] C vaučers'), '2026-01-10', 'bot:pieskirts') ->> 'delete_after')::timestamptz::date = '2036-01-10', 'decision recorded after closing extends retention');
select test.ok((public.set_funding_decision((select id from public.cases where title = '[TESTS-LEVI] C vaučers'), '2025-01-10', 'bot:pieskirts') ->> 'delete_after')::timestamptz::date = '2036-01-10', 'retention is never shortened');
select test.fails($q$select public.set_funding_decision((select id from public.cases where title = '[TESTS-LEVI] C vaučers'), '2099-01-01', 'bot')$q$, 'future decision date rejected');
select test.ok((select delete_after::date from public.cases where title = '[TESTS-LEVI] C vaučers') = '2036-01-10', 'nothing changed by the rejected call');
-- AI flag: default off, visible to the client, not writable by the client; staff only columns stay hidden
select test.as_user('bbbbbbbb-0000-4000-8000-000000000001');
select test.ok((select ai_processing_allowed from public.cases where id = 'bbbbbbbb-0000-4000-8000-0000000000e1') = false, 'client sees the AI flag, default off');
select test.fails($q$update public.cases set ai_processing_allowed = true where id = 'bbbbbbbb-0000-4000-8000-0000000000e1'$q$, 'client cannot switch AI processing on');
select test.fails($q$select liaa_decision_date from public.cases$q$, 'client cannot read liaa_decision_date');
select test.fails($q$select delete_after from public.cases$q$, 'client cannot read delete_after');
select test.count_is($q$select id from public.cases where title = '[TESTS-LEVI] C vaučers'$q$, 0, 'client B cannot see client C case');
reset role;
\echo ALL DB TESTS PASSED
