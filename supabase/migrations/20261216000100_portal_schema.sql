-- Klienta portāls v1: schema (Piešķirts and Iesniegts share this schema; brand data is in the brand migration).
-- All times are timestamptz (UTC); the UI renders Europe/Riga.

create schema if not exists extensions;
create extension if not exists citext with schema extensions;
create extension if not exists pgcrypto with schema extensions;
-- Already granted on Supabase; repeated here so the schema also works on plain Postgres.
grant usage on schema extensions to anon, authenticated, service_role;

-- Internal helpers live in a schema that is NOT exposed through the Data API.
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

-- Nothing new in public is reachable by anon/authenticated unless granted explicitly below.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges in schema private revoke execute on functions from public;

create table public.stages (
  code text primary key,
  label_lv text not null,
  sort int not null,
  side boolean not null default false              -- side states (aptur, atteikts) are not part of the tracker
);

create table public.requirement_templates (
  template_code text not null,
  code text not null,
  label_lv text not null,
  help_lv text,
  kind text not null default 'file' check (kind in ('file','text')),
  required boolean not null default true,
  sort int not null default 0,
  primary key (template_code, code)
);

create table public.clients (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  reg_no text check (reg_no is null or reg_no ~ '^[0-9]{11}$'),
  legal_form text,
  internal_note text,
  created_at timestamptz not null default now()
);

create table public.contacts (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients on delete cascade,
  email extensions.citext not null unique,
  full_name text,
  phone text,
  auth_user_id uuid unique,
  consent_text_version text,
  consent_at timestamptz,
  last_login_at timestamptz,
  created_at timestamptz not null default now()
);
create index contacts_client_idx on public.contacts (client_id);

create table public.intakes (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  source text not null default 'portal' check (source in ('portal','web3forms','manual')),
  payload jsonb not null,
  extra jsonb,
  result jsonb,
  email extensions.citext not null,
  consent_text_version text not null,
  ip_hash text,
  step2_token_hash text,
  step2_expires_at timestamptz,
  status text not null default 'new' check (status in ('new','acked','converted','rejected','spam')),
  client_id uuid references public.clients on delete set null,
  delete_after timestamptz not null default (now() + interval '6 months')
);

create table public.cases (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients on delete cascade,
  intake_id uuid references public.intakes on delete set null,
  programme text not null,
  title text not null check (length(title) between 1 and 200),
  stage text not null references public.stages (code),
  stage_note_lv text check (stage_note_lv is null or length(stage_note_lv) <= 500),
  external_ref text,
  authority_deadline date,
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  delete_after timestamptz,
  liaa_decision_date date,                          -- LIAA (or other EU funded) support decision; keeps project documents 10 years from it
  ai_processing_allowed boolean not null default false, -- client's written consent that AI assistants may read uploaded document contents
  updated_at timestamptz not null default now()
);
create index cases_client_idx on public.cases (client_id);

create table public.case_deadlines (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases on delete cascade,
  due_date date not null,
  label_lv text not null check (length(label_lv) <= 200),
  kind text not null default 'client' check (kind in ('client','us','authority')),
  done boolean not null default false
);
create index case_deadlines_case_idx on public.case_deadlines (case_id);

create table public.case_requirements (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases on delete cascade,
  code text not null,
  label_lv text not null,
  help_lv text,
  kind text not null default 'file' check (kind in ('file','text')),
  required boolean not null default true,
  status text not null default 'missing' check (status in ('missing','uploaded','accepted','rejected','not_needed')),
  answer_text text check (answer_text is null or length(answer_text) <= 500),
  reject_reason_lv text check (reject_reason_lv is null or length(reject_reason_lv) <= 500),
  due_date date,
  sort int not null default 0,
  unique (case_id, code)
);

create table public.documents (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases on delete cascade,
  requirement_id uuid references public.case_requirements on delete set null,
  direction text not null check (direction in ('from_client','to_client')),
  storage_path text not null unique,
  original_name text not null check (length(original_name) <= 255),
  mime text,
  size_bytes bigint,
  sha256 text,
  uploaded_by_contact uuid references public.contacts on delete set null,
  status text not null default 'new' check (status in ('new','seen','accepted','rejected')),
  scan_status text not null default 'pending' check (scan_status in ('pending','clean','infected','skipped')),
  visible_to_client boolean not null default true,
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  purged_at timestamptz                              -- storage object removed by the retention worker
);
create index documents_case_idx on public.documents (case_id);
create index documents_requirement_idx on public.documents (requirement_id);
create index documents_contact_idx on public.documents (uploaded_by_contact);

create table public.case_events (
  id bigint generated always as identity primary key,
  case_id uuid references public.cases on delete cascade,
  intake_id uuid references public.intakes on delete cascade,
  type text not null check (type in ('intake','intake_update','upload','text_answer','requirement_status','stage_change','login','doc_published','doc_deleted','case_closed')),
  actor text not null,
  payload jsonb not null default '{}',
  client_visible boolean not null default false,
  created_at timestamptz not null default now()
);
create index case_events_case_idx on public.case_events (case_id);
create index case_events_intake_idx on public.case_events (intake_id);

create table public.bot_keys (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  key_hash text not null unique,                     -- hex sha256 of the key; the key itself is never stored
  scopes text[] not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create table public.bot_cursors (
  name text primary key,
  last_event_id bigint not null default 0,
  updated_at timestamptz default now()
);

create table public.mail_outbox (
  id uuid primary key default gen_random_uuid(),
  to_email extensions.citext not null,
  template text not null,
  case_id uuid references public.cases on delete cascade,
  vars jsonb not null default '{}',
  send_after timestamptz not null default now(),
  status text not null default 'queued' check (status in ('queued','sending','sent','failed','skipped')),
  attempts int not null default 0,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  sent_at timestamptz,
  last_error text,
  dedupe_key text unique
);
create index mail_outbox_due_idx on public.mail_outbox (send_after) where status = 'queued';
create index mail_outbox_case_idx on public.mail_outbox (case_id);

create table public.email_suppressions (             -- opt-outs and bounces; outbox skips these
  email extensions.citext primary key,
  reason text not null,
  created_at timestamptz not null default now()
);

create table public.rate_limits (
  key text not null,
  window_start timestamptz not null,
  count int not null default 0,
  primary key (key, window_start)
);

create table public.access_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor text,
  action text not null,
  case_id uuid,
  document_id uuid,
  detail jsonb
);

-- RLS on every table. Tables without client policies are service role only.
alter table public.stages enable row level security;
alter table public.requirement_templates enable row level security;
alter table public.clients enable row level security;
alter table public.contacts enable row level security;
alter table public.intakes enable row level security;
alter table public.cases enable row level security;
alter table public.case_deadlines enable row level security;
alter table public.case_requirements enable row level security;
alter table public.documents enable row level security;
alter table public.case_events enable row level security;
alter table public.bot_keys enable row level security;
alter table public.bot_cursors enable row level security;
alter table public.mail_outbox enable row level security;
alter table public.email_suppressions enable row level security;
alter table public.rate_limits enable row level security;
alter table public.access_log enable row level security;

create or replace function private.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;
create trigger cases_touch before update on public.cases
  for each row execute function private.touch_updated_at();
