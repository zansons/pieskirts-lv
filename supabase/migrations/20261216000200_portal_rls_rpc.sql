-- Klienta portāls v1: helpers, RLS policies, client RPCs, service RPCs, storage bucket and policies.

-- ---------- helpers (private schema, not exposed) ----------
create or replace function private.my_client_ids() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select c.client_id from public.contacts c where c.auth_user_id = (select auth.uid())
$$;

create or replace function private.my_contact_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select c.id from public.contacts c where c.auth_user_id = (select auth.uid())
$$;

create or replace function private.owns_case(p_case uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.cases k
    join public.contacts c on c.client_id = k.client_id
    where k.id = p_case and c.auth_user_id = (select auth.uid())
  )
$$;

create or replace function private.allowed_extensions() returns text[]
language sql immutable set search_path = '' as $$
  select array['pdf','doc','docx','xls','xlsx','csv','jpg','jpeg','png','txt','edoc','asice','asics']
$$;

create or replace function private.riga_date(p timestamptz default now()) returns date
language sql stable set search_path = '' as $$ select (p at time zone 'Europe/Riga')::date $$;

-- Quiet hours 22:00 to 07:00 Europe/Riga: returns the next allowed send time.
create or replace function private.next_send_time(p timestamptz default now()) returns timestamptz
language sql stable set search_path = '' as $$
  select case
    when extract(hour from (p at time zone 'Europe/Riga')) >= 22
      then ((((p at time zone 'Europe/Riga')::date + 1) + time '07:00') at time zone 'Europe/Riga')
    when extract(hour from (p at time zone 'Europe/Riga')) < 7
      then ((((p at time zone 'Europe/Riga')::date) + time '07:00') at time zone 'Europe/Riga')
    else p end
$$;

create or replace function private.queue_mail(p_to text, p_template text, p_case uuid, p_vars jsonb,
  p_dedupe text, p_quiet boolean default true) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if p_to is null then return null; end if;
  if exists (select 1 from public.email_suppressions s where s.email = p_to::extensions.citext) then
    insert into public.mail_outbox (to_email, template, case_id, vars, status, dedupe_key, last_error)
    values (p_to, p_template, p_case, coalesce(p_vars, '{}'), 'skipped', p_dedupe, 'suppressed')
    on conflict (dedupe_key) do nothing;
    return null;
  end if;
  insert into public.mail_outbox (to_email, template, case_id, vars, send_after, dedupe_key)
  values (p_to, p_template, p_case, coalesce(p_vars, '{}'),
          case when p_quiet then private.next_send_time(now()) else now() end, p_dedupe)
  on conflict (dedupe_key) do nothing
  returning id into v_id;
  return v_id;
end $$;

create or replace function private.can_upload_path(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare v_client uuid; v_case uuid;
begin
  if p_name !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}__[A-Za-z0-9._-]{1,120}$' then return false; end if;
  v_client := split_part(p_name, '/', 1)::uuid;
  v_case := split_part(p_name, '/', 2)::uuid;
  return exists (
    select 1 from public.cases k
    join public.contacts c on c.client_id = k.client_id
    where k.id = v_case and k.client_id = v_client and k.closed_at is null
      and c.auth_user_id = (select auth.uid())
  );
end $$;

create or replace function private.can_read_path(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.documents d
    join public.cases k on k.id = d.case_id
    join public.contacts c on c.client_id = k.client_id
    where d.storage_path = p_name and d.visible_to_client and d.deleted_at is null
      and c.auth_user_id = (select auth.uid())
  )
$$;

create or replace function private.apply_template(p_case uuid, p_template text) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  insert into public.case_requirements (case_id, code, label_lv, help_lv, kind, required, sort)
  select p_case, t.code, t.label_lv, t.help_lv, t.kind, t.required, t.sort
  from public.requirement_templates t where t.template_code = p_template
  on conflict (case_id, code) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on all functions in schema private from public;
grant execute on function private.my_client_ids(), private.my_contact_id(), private.owns_case(uuid),
  private.can_upload_path(text), private.can_read_path(text) to authenticated;
grant execute on all functions in schema private to service_role;

-- ---------- RLS policies (clients see only their own company) ----------
create policy stages_read on public.stages for select to anon, authenticated using (true);
create policy clients_select_own on public.clients for select to authenticated
  using (id in (select private.my_client_ids()));
create policy contacts_select_self on public.contacts for select to authenticated
  using (auth_user_id = (select auth.uid()));
create policy cases_select_own on public.cases for select to authenticated
  using (client_id in (select private.my_client_ids()));
create policy deadlines_select_own on public.case_deadlines for select to authenticated
  using ((select private.owns_case(case_id)));
create policy requirements_select_own on public.case_requirements for select to authenticated
  using ((select private.owns_case(case_id)));
create policy documents_select_own on public.documents for select to authenticated
  using (visible_to_client and deleted_at is null and (select private.owns_case(case_id)));
create policy events_select_own on public.case_events for select to authenticated
  using (client_visible and case_id is not null and (select private.owns_case(case_id)));
-- No INSERT/UPDATE/DELETE policies for clients anywhere: writes go through the RPCs below.

-- Column level grants: staff-only columns (internal_note, delete_after, storage_path, sha256, ...) are not readable.
revoke all on all tables in schema public from anon, authenticated;
grant select on public.stages to anon, authenticated;
grant select (id, name, reg_no, legal_form) on public.clients to authenticated;
grant select (id, client_id, email, full_name, last_login_at) on public.contacts to authenticated;
grant select (id, client_id, programme, title, stage, stage_note_lv, external_ref, authority_deadline,
  opened_at, closed_at, updated_at, ai_processing_allowed) on public.cases to authenticated;
grant select (id, case_id, due_date, label_lv, kind, done) on public.case_deadlines to authenticated;
grant select (id, case_id, code, label_lv, help_lv, kind, required, status, answer_text, reject_reason_lv,
  due_date, sort) on public.case_requirements to authenticated;
grant select (id, case_id, requirement_id, direction, original_name, mime, size_bytes, status, created_at,
  uploaded_by_contact) on public.documents to authenticated;
grant select (id, case_id, type, payload, created_at) on public.case_events to authenticated;
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

-- ---------- client RPCs (security definer, explicit ownership checks) ----------
create or replace function public.portal_touch_login() returns void
language plpgsql security definer set search_path = '' as $$
declare v_contact uuid := private.my_contact_id();
begin
  if v_contact is null then raise exception 'not_allowed' using errcode = '42501'; end if;
  update public.contacts set last_login_at = now() where id = v_contact;
  insert into public.access_log (actor, action) values ('client:' || v_contact, 'login');
end $$;

create or replace function public.register_upload(p_case uuid, p_requirement uuid, p_path text, p_name text,
  p_size bigint, p_sha256 text, p_mime text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_contact uuid; v_client uuid; v_email text; v_title text; v_ext text; v_obj_size bigint;
  v_size bigint; v_count int; v_total bigint; v_doc uuid;
begin
  select c.id, c.client_id, c.email into v_contact, v_client, v_email
    from public.contacts c where c.auth_user_id = (select auth.uid());
  if v_contact is null then raise exception 'not_allowed' using errcode = '42501'; end if;
  select k.title into v_title from public.cases k
    where k.id = p_case and k.client_id = v_client and k.closed_at is null;
  if v_title is null then raise exception 'not_allowed' using errcode = '42501'; end if;
  if p_requirement is not null and not exists (
      select 1 from public.case_requirements r where r.id = p_requirement and r.case_id = p_case and r.kind = 'file') then
    raise exception 'bad_requirement' using errcode = '22023';
  end if;
  if p_path is null or p_path !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}__[A-Za-z0-9._-]{1,120}$'
     or split_part(p_path, '/', 1) <> v_client::text or split_part(p_path, '/', 2) <> p_case::text then
    raise exception 'bad_path' using errcode = '22023';
  end if;
  v_ext := lower(substring(p_name from '\.([A-Za-z0-9]+)$'));
  if v_ext is null or not (v_ext = any (private.allowed_extensions()))
     or lower(substring(p_path from '\.([A-Za-z0-9]+)$')) is distinct from v_ext then
    raise exception 'bad_type' using errcode = '22023';
  end if;
  if p_name is null or length(p_name) > 255 then raise exception 'bad_name' using errcode = '22023'; end if;
  if p_sha256 is not null and p_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'bad_hash' using errcode = '22023'; end if;
  select (o.metadata ->> 'size')::bigint into v_obj_size
    from storage.objects o where o.bucket_id = 'case-files' and o.name = p_path;
  if not found then raise exception 'object_missing' using errcode = '22023'; end if;
  v_size := coalesce(v_obj_size, p_size);
  if v_size is null or v_size <= 0 or v_size > 26214400 then raise exception 'too_large' using errcode = '22023'; end if;
  select count(*), coalesce(sum(d.size_bytes), 0) into v_count, v_total
    from public.documents d where d.case_id = p_case and d.deleted_at is null and d.direction = 'from_client';
  if v_count >= 200 or v_total + v_size > 524288000 then raise exception 'quota' using errcode = '22023'; end if;

  insert into public.documents (case_id, requirement_id, direction, storage_path, original_name, mime, size_bytes,
    sha256, uploaded_by_contact)
  values (p_case, p_requirement, 'from_client', p_path, p_name, left(p_mime, 100), v_size, p_sha256, v_contact)
  returning id into v_doc;
  if p_requirement is not null then
    update public.case_requirements set status = 'uploaded'
      where id = p_requirement and status in ('missing', 'rejected');
  end if;
  insert into public.case_events (case_id, type, actor, payload, client_visible)
  values (p_case, 'upload', 'client:' || v_contact,
          jsonb_build_object('document_id', v_doc, 'requirement_id', p_requirement, 'name', p_name, 'size', v_size), true);
  perform private.queue_mail(v_email, 'dokuments_sanemts', p_case, jsonb_build_object('case_title', v_title),
    'upload:' || p_case || ':' || private.riga_date());
  return v_doc;
end $$;

create or replace function public.save_answer(p_requirement uuid, p_text text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_contact uuid := private.my_contact_id(); v_case uuid; v_text text := btrim(p_text);
begin
  if v_contact is null then raise exception 'not_allowed' using errcode = '42501'; end if;
  select r.case_id into v_case from public.case_requirements r
    join public.cases k on k.id = r.case_id
    where r.id = p_requirement and r.kind = 'text' and k.closed_at is null and private.owns_case(r.case_id);
  if v_case is null then raise exception 'not_allowed' using errcode = '42501'; end if;
  if v_text is null or length(v_text) = 0 or length(v_text) > 500 then raise exception 'bad_text' using errcode = '22023'; end if;
  update public.case_requirements
    set answer_text = v_text, status = 'uploaded', reject_reason_lv = null
    where id = p_requirement;
  insert into public.case_events (case_id, type, actor, payload, client_visible)
  values (v_case, 'text_answer', 'client:' || v_contact, jsonb_build_object('requirement_id', p_requirement), true);
end $$;

create or replace function public.delete_my_document(p_document uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_contact uuid := private.my_contact_id(); d record;
begin
  if v_contact is null then raise exception 'not_allowed' using errcode = '42501'; end if;
  select * into d from public.documents x
    where x.id = p_document and x.uploaded_by_contact = v_contact and x.status = 'new'
      and x.deleted_at is null and x.direction = 'from_client' and private.owns_case(x.case_id);
  if d.id is null then raise exception 'not_allowed' using errcode = '42501'; end if;
  update public.documents set deleted_at = now(), visible_to_client = false where id = d.id;
  if d.requirement_id is not null and not exists (
      select 1 from public.documents y where y.requirement_id = d.requirement_id and y.deleted_at is null
        and y.direction = 'from_client') then
    update public.case_requirements set status = 'missing' where id = d.requirement_id and status = 'uploaded';
  end if;
  insert into public.case_events (case_id, type, actor, payload, client_visible)
  values (d.case_id, 'doc_deleted', 'client:' || v_contact, jsonb_build_object('document_id', d.id, 'name', d.original_name), true);
  insert into public.access_log (actor, action, case_id, document_id) values ('client:' || v_contact, 'delete', d.case_id, d.id);
end $$;

-- Returns the storage path for a document the caller may download and logs the access.
-- The browser then asks Storage for a 5 minute signed URL (Storage checks the SELECT policy again).
create or replace function public.document_download_path(p_document uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_contact uuid := private.my_contact_id(); d record;
begin
  if v_contact is null then raise exception 'not_allowed' using errcode = '42501'; end if;
  select x.id, x.case_id, x.storage_path into d from public.documents x
    where x.id = p_document and x.visible_to_client and x.deleted_at is null and private.owns_case(x.case_id);
  if d.id is null then raise exception 'not_allowed' using errcode = '42501'; end if;
  insert into public.access_log (actor, action, case_id, document_id) values ('client:' || v_contact, 'signed_url', d.case_id, d.id);
  return d.storage_path;
end $$;

-- ---------- service role RPCs (Edge Functions only) ----------
create or replace function public.hit_rate_limit(p_key text, p_window_seconds int, p_max int) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_start timestamptz; v_count int;
begin
  v_start := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into public.rate_limits (key, window_start, count) values (p_key, v_start, 1)
  on conflict (key, window_start) do update set count = public.rate_limits.count + 1
  returning count into v_count;
  return v_count <= p_max;
end $$;

create or replace function public.queue_mail(p_to text, p_template text, p_case uuid, p_vars jsonb,
  p_dedupe text, p_quiet boolean default true) returns uuid
language sql security definer set search_path = '' as $$
  select private.queue_mail(p_to, p_template, p_case, p_vars, p_dedupe, p_quiet)
$$;

create or replace function public.claim_outbox(p_limit int default 20) returns setof public.mail_outbox
language sql security definer set search_path = '' as $$
  update public.mail_outbox m set status = 'sending', attempts = m.attempts + 1, claimed_at = now()
  where m.id in (select o.id from public.mail_outbox o where o.status = 'queued' and o.send_after <= now()
                 order by o.send_after limit p_limit for update skip locked)
  returning m.*
$$;

create or replace function public.finish_outbox(p_id uuid, p_ok boolean, p_error text default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_ok then
    update public.mail_outbox set status = 'sent', sent_at = now(), last_error = null where id = p_id;
  else
    update public.mail_outbox set
      status = case when attempts >= 5 then 'failed' else 'queued' end,
      send_after = private.next_send_time(now() + make_interval(mins => (2 ^ least(attempts, 6))::int)),
      last_error = left(p_error, 300)
    where id = p_id;
  end if;
end $$;

-- Requeue rows stuck in 'sending' (worker crash) after 15 minutes.
create or replace function public.requeue_stuck_outbox() returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  update public.mail_outbox set status = 'queued' where status = 'sending' and claimed_at < now() - interval '15 minutes';
  get diagnostics n = row_count; return n;
end $$;

create or replace function public.promote_intake(p_intake uuid, p_email text, p_full_name text, p_client_name text,
  p_reg_no text, p_programme text, p_title text, p_stage text, p_template text, p_auth_user_id uuid,
  p_actor text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_client uuid; v_contact uuid; v_case uuid; v_other uuid; v_n int := 0;
begin
  select c.client_id, c.id into v_other, v_contact from public.contacts c where c.email = p_email::extensions.citext;
  if p_reg_no is not null then
    select id into v_client from public.clients where reg_no = p_reg_no limit 1;
  end if;
  if v_other is not null and v_client is not null and v_other <> v_client then
    raise exception 'email_belongs_to_other_client' using errcode = '22023';
  end if;
  v_client := coalesce(v_client, v_other);
  if v_client is null then
    insert into public.clients (name, reg_no) values (p_client_name, p_reg_no) returning id into v_client;
  end if;
  if v_contact is null then
    insert into public.contacts (client_id, email, full_name, auth_user_id, consent_text_version, consent_at)
    values (v_client, p_email, p_full_name, p_auth_user_id,
            (select i.consent_text_version from public.intakes i where i.id = p_intake),
            (select i.created_at from public.intakes i where i.id = p_intake))
    returning id into v_contact;
  else
    update public.contacts set auth_user_id = coalesce(auth_user_id, p_auth_user_id) where id = v_contact;
  end if;
  insert into public.cases (client_id, intake_id, programme, title, stage)
  values (v_client, p_intake, p_programme, p_title, coalesce(p_stage, 'pieteikums'))
  returning id into v_case;
  if p_template is not null then v_n := private.apply_template(v_case, p_template); end if;
  if p_intake is not null then
    update public.intakes set status = 'converted', client_id = v_client where id = p_intake;
  end if;
  insert into public.case_events (case_id, intake_id, type, actor, payload, client_visible)
  values (v_case, p_intake, 'stage_change', p_actor, jsonb_build_object('stage', coalesce(p_stage, 'pieteikums')), true);
  return jsonb_build_object('client_id', v_client, 'contact_id', v_contact, 'case_id', v_case, 'requirements_added', v_n);
end $$;

create or replace function public.apply_template(p_case uuid, p_template text) returns int
language sql security definer set search_path = '' as $$ select private.apply_template(p_case, p_template) $$;

create or replace function public.set_case_stage(p_case uuid, p_stage text, p_note text, p_notify boolean, p_actor text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_old text; v_title text; v_label text; v_queued int := 0; r record;
begin
  select stage, title into v_old, v_title from public.cases where id = p_case for update;
  if v_old is null then raise exception 'not_found' using errcode = 'P0002'; end if;
  select label_lv into v_label from public.stages where code = coalesce(p_stage, v_old);
  if v_label is null then raise exception 'bad_stage' using errcode = '22023'; end if;
  update public.cases set stage = coalesce(p_stage, stage), stage_note_lv = coalesce(p_note, stage_note_lv) where id = p_case;
  if p_stage is not null and p_stage <> v_old then
    insert into public.case_events (case_id, type, actor, payload, client_visible)
    values (p_case, 'stage_change', p_actor, jsonb_build_object('from', v_old, 'stage', p_stage, 'label', v_label), true);
    if p_notify then
      for r in select c.email from public.contacts c join public.cases k on k.client_id = c.client_id where k.id = p_case loop
        if private.queue_mail(r.email, 'statuss', p_case, jsonb_build_object('case_title', v_title, 'stage_label', v_label),
             'stage:' || p_case || ':' || private.riga_date() || ':' || r.email) is not null then
          v_queued := v_queued + 1;
        end if;
      end loop;
    end if;
  end if;
  return jsonb_build_object('case_id', p_case, 'stage', coalesce(p_stage, v_old), 'emails_queued', v_queued);
end $$;

create or replace function public.notify_missing(p_case uuid, p_actor text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_title text; v_items jsonb; v_queued int := 0; r record;
begin
  select title into v_title from public.cases where id = p_case and closed_at is null;
  if v_title is null then raise exception 'not_found' using errcode = 'P0002'; end if;
  select coalesce(jsonb_agg(q.label_lv order by q.sort), '[]'::jsonb) into v_items from public.case_requirements q
    where q.case_id = p_case and q.required and q.status in ('missing', 'rejected');
  if jsonb_array_length(v_items) = 0 then return jsonb_build_object('emails_queued', 0, 'open_items', 0); end if;
  for r in select c.email from public.contacts c join public.cases k on k.client_id = c.client_id where k.id = p_case loop
    if private.queue_mail(r.email, 'trukst_dokumenti', p_case, jsonb_build_object('case_title', v_title, 'items', v_items),
         'missing:' || p_case || ':' || private.riga_date() || ':' || r.email) is not null then
      v_queued := v_queued + 1;
    end if;
  end loop;
  return jsonb_build_object('emails_queued', v_queued, 'open_items', jsonb_array_length(v_items), 'actor', p_actor);
end $$;

-- Retention period of a closed case: p_months after closing (default 12). For a project with a LIAA (EU funded)
-- support decision the documents are kept at least 10 years from the decision date: the support recipient must keep
-- them that long (LIAA support contract clause 10, de minimis Regulation (EU) 2023/2831 art. 6(3)), and we keep our
-- copy for the client for the same period.
create or replace function private.case_keep_until(p_closed timestamptz, p_months int, p_decision date) returns timestamptz
language sql immutable set search_path = '' as $$
  select greatest(p_closed + make_interval(months => coalesce(p_months, 12)),
                  case when p_decision is null then null else (p_decision + interval '10 years')::timestamptz end)
$$;

create or replace function public.close_case(p_case uuid, p_months int, p_actor text, p_decision date default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_until timestamptz;
begin
  update public.cases set closed_at = now(), liaa_decision_date = coalesce(p_decision, liaa_decision_date),
         delete_after = private.case_keep_until(now(), p_months, coalesce(p_decision, liaa_decision_date))
    where id = p_case and closed_at is null
    returning delete_after into v_until;
  if not found then raise exception 'not_found_or_closed' using errcode = 'P0002'; end if;
  insert into public.case_events (case_id, type, actor, payload, client_visible)
  values (p_case, 'case_closed', p_actor, jsonb_build_object('delete_after_months', coalesce(p_months, 12), 'delete_after', v_until), false);
  return jsonb_build_object('case_id', p_case, 'closed', true, 'delete_after', v_until);
end $$;

-- Record a LIAA support decision (open or closed case). A closed case's retention is extended, never shortened.
create or replace function public.set_funding_decision(p_case uuid, p_decision date, p_actor text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_until timestamptz;
begin
  if p_decision is null or p_decision > current_date then raise exception 'bad_decision_date' using errcode = '22023'; end if;
  update public.cases set liaa_decision_date = p_decision,
         delete_after = case when closed_at is null then delete_after
                             else greatest(delete_after, (p_decision + interval '10 years')::timestamptz) end
    where id = p_case returning delete_after into v_until;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  insert into public.access_log (actor, action, case_id, detail)
  values (p_actor, 'funding_decision', p_case, jsonb_build_object('decision', p_decision, 'delete_after', v_until));
  return jsonb_build_object('case_id', p_case, 'liaa_decision_date', p_decision, 'delete_after', v_until);
end $$;

-- Retention: step 1 lists storage paths to remove; the worker removes them via the Storage API;
-- step 2 marks them purged and deletes expired rows. Rows with unpurged files are kept for the next run.
create or replace function public.retention_paths(p_limit int default 500) returns table (path text, reason text)
language sql security definer set search_path = '' as $$
  (select d.storage_path, 'case_expired' from public.documents d join public.cases k on k.id = d.case_id
     where k.delete_after < now() and d.purged_at is null
       and (k.liaa_decision_date is null or k.liaa_decision_date + interval '10 years' < now()))
  union all
  (select d.storage_path, 'client_deleted' from public.documents d
     where d.deleted_at is not null and d.deleted_at < now() - interval '1 day' and d.purged_at is null)
  union all
  (select o.name, 'orphan' from storage.objects o
     where o.bucket_id = 'case-files' and o.created_at < now() - interval '1 day'
       and not exists (select 1 from public.documents d where d.storage_path = o.name))
  limit p_limit
$$;

create or replace function public.retention_finish(p_purged text[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_docs int; v_cases int; v_intakes int; v_logs int; v_limits int; v_mail int;
begin
  update public.documents set purged_at = now() where storage_path = any (coalesce(p_purged, '{}')) and purged_at is null;
  get diagnostics v_docs = row_count;
  delete from public.cases k where k.delete_after < now()
    and (k.liaa_decision_date is null or k.liaa_decision_date + interval '10 years' < now())
    and not exists (select 1 from public.documents d where d.case_id = k.id and d.purged_at is null);
  get diagnostics v_cases = row_count;
  delete from public.intakes i where i.delete_after < now()
    and not exists (select 1 from public.cases k where k.intake_id = i.id);
  get diagnostics v_intakes = row_count;
  update public.intakes set ip_hash = null where ip_hash is not null and created_at < now() - interval '30 days';
  delete from public.access_log where at < now() - interval '12 months';
  get diagnostics v_logs = row_count;
  delete from public.rate_limits where window_start < now() - interval '2 days';
  get diagnostics v_limits = row_count;
  delete from public.mail_outbox where status in ('sent', 'skipped', 'failed') and created_at < now() - interval '90 days';
  get diagnostics v_mail = row_count;
  insert into public.access_log (actor, action, detail) values ('system:retention', 'retention_run',
    jsonb_build_object('files_purged', v_docs, 'cases_deleted', v_cases, 'intakes_deleted', v_intakes,
                       'access_log_deleted', v_logs, 'rate_limits_deleted', v_limits, 'mail_deleted', v_mail));
  return jsonb_build_object('files_purged', v_docs, 'cases_deleted', v_cases, 'intakes_deleted', v_intakes,
                            'access_log_deleted', v_logs, 'mail_deleted', v_mail);
end $$;

revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.portal_touch_login(), public.register_upload(uuid, uuid, text, text, bigint, text, text),
  public.save_answer(uuid, text), public.delete_my_document(uuid), public.document_download_path(uuid) to authenticated;
grant execute on all functions in schema public to service_role;

-- ---------- Storage: private bucket and policies ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('case-files', 'case-files', false, 26214400, null)
on conflict (id) do update set public = false, file_size_limit = 26214400;
-- allowed_mime_types stays null on purpose: browsers report .edoc/.asice/.xlsx with inconsistent MIME types.
-- Type checks are done by extension in the browser, in register_upload() and by magic bytes in portal_sync.py.

create policy case_files_client_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'case-files' and (select private.can_upload_path(name)));
create policy case_files_client_select on storage.objects for select to authenticated
  using (bucket_id = 'case-files' and (select private.can_read_path(name)));
-- No UPDATE or DELETE policy: clients cannot overwrite or remove objects; deletion goes through
-- delete_my_document() and the retention worker. No policy for anon at all.
