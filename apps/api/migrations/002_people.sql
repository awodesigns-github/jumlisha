-- Phase 1: People. Branches, tills, devices, sessions, invitations, sign-in codes and tries,
-- role settings and the audit trail.
--
-- Registering, signing in and opening an invitation happen before any business is known.
-- jumlisha_app gets no broad rights for that. It calls the few narrow functions below instead.
-- They are owned by the admin role, run as their owner, and each does one thing.

-- ---- What a person chooses for themselves ----
alter table person add column text_size text not null default 'normal' check (text_size in ('normal', 'large'));
alter table person add column look text not null default 'system' check (look in ('system', 'light', 'dark'));

-- A manager or owner who accepted an invitation waits until an owner confirms.
alter table membership drop constraint membership_status_check;
alter table membership add constraint membership_status_check
  check (status in ('active', 'waiting', 'removed')) not valid;
alter table membership validate constraint membership_status_check;

-- ---- Business tables ----
create table branch (
  id uuid primary key,
  business_id uuid not null references business,
  name text not null check (name <> ''),
  created_at timestamptz not null default now()
);
create index on branch (business_id);

create table till (
  id uuid primary key,
  business_id uuid not null references business,
  branch_id uuid not null references branch,
  number integer not null check (number > 0),
  created_at timestamptz not null default now(),
  unique (business_id, number)
);
create index on till (branch_id);

-- A device as one business knows it. The id is made on the device.
create table device (
  id uuid not null,
  business_id uuid not null references business,
  name text,
  till_id uuid references till,
  last_sent_at timestamptz,
  removed_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (business_id, id)
);

create table invitation (
  id uuid primary key,
  business_id uuid not null references business,
  -- +255 and 9 digits, or an email in lower case.
  contact text not null check (contact <> ''),
  roles text[] not null check (
    cardinality(roles) > 0
    and roles <@ array['cashier', 'stock_keeper', 'manager', 'owner', 'onboarding_helper']
  ),
  ends_at timestamptz,
  token_hash bytea not null unique,
  expires_at timestamptz not null,
  sent_by uuid not null references person,
  used_at timestamptz,
  used_by uuid references person,
  cancelled_at timestamptz,
  created_at timestamptz not null default now()
);
create index on invitation (business_id, contact);

create table role_setting (
  business_id uuid not null references business,
  role text not null check (role in ('cashier', 'stock_keeper', 'manager', 'owner', 'onboarding_helper')),
  discount_limit_percent integer check (discount_limit_percent between 0 and 100),
  primary key (business_id, role)
);

-- Only ever added.
create table audit_event (
  id uuid primary key,
  business_id uuid not null references business,
  action text not null check (action <> ''),
  target_id uuid,
  before jsonb,
  after jsonb,
  created_by uuid references person,
  device_id uuid,
  address inet,
  created_at timestamptz not null default now()
);
create index on audit_event (business_id, created_at);

-- ---- Tables reached only through the functions below ----
create table session (
  id uuid primary key,
  -- sha256 of the cookie token. The token itself is never stored.
  token_hash bytea not null unique,
  person_id uuid not null references person,
  device_id uuid not null,
  business_id uuid references business,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  ended_at timestamptz
);
create index on session (person_id);

-- Devices a person has finished signing in on. A new one needs an SMS code.
create table person_device (
  person_id uuid not null references person,
  device_id uuid not null,
  first_at timestamptz not null default now(),
  primary key (person_id, device_id)
);

create table sign_in_code (
  id uuid primary key,
  purpose text not null check (purpose in ('register', 'new_device', 'invitation')),
  -- The phone or email the code went to.
  sent_to text not null,
  code_hash bytea not null,
  -- What the code finishes: registration details, or the person and device.
  payload jsonb not null,
  tries integer not null default 0,
  expires_at timestamptz not null,
  checked_at timestamptz,
  used_at timestamptz,
  address inet,
  created_at timestamptz not null default now()
);
create index on sign_in_code (sent_to, created_at);
create index on sign_in_code (address, created_at);

create table sign_in_try (
  id bigint generated always as identity primary key,
  -- 'p:<person id>' when the login belongs to someone, otherwise 'l:<login>'.
  account text not null,
  device_id uuid not null,
  address inet,
  ok boolean not null,
  -- Set on the try that started a pause.
  paused_until timestamptz,
  created_at timestamptz not null default now()
);
create index on sign_in_try (account, device_id, created_at);
create index on sign_in_try (account, created_at);
create index on sign_in_try (address, created_at);

-- ---- The wall ----
alter table branch enable row level security;
alter table branch force row level security;
alter table till enable row level security;
alter table till force row level security;
alter table device enable row level security;
alter table device force row level security;
alter table invitation enable row level security;
alter table invitation force row level security;
alter table role_setting enable row level security;
alter table role_setting force row level security;
alter table audit_event enable row level security;
alter table audit_event force row level security;
-- No policy: jumlisha_app sees nothing here, and goes through the functions.
alter table session enable row level security;
alter table session force row level security;
alter table person_device enable row level security;
alter table person_device force row level security;
alter table sign_in_code enable row level security;
alter table sign_in_code force row level security;
alter table sign_in_try enable row level security;
alter table sign_in_try force row level security;

create policy one_business on branch using (business_id = current_business());
create policy one_business on till using (business_id = current_business());
create policy one_business on device using (business_id = current_business());
create policy one_business on invitation using (business_id = current_business());
create policy one_business on role_setting using (business_id = current_business());
create policy one_business on audit_event using (business_id = current_business());

grant select on branch, till, role_setting to jumlisha_app;
grant update (discount_limit_percent) on role_setting to jumlisha_app;
grant select, insert on device to jumlisha_app;
grant select, insert on audit_event to jumlisha_app;
-- token_hash is written, never read back.
grant insert on invitation to jumlisha_app;
grant select (id, business_id, contact, roles, ends_at, expires_at, sent_by, used_at, used_by, cancelled_at, created_at)
  on invitation to jumlisha_app;
grant update (roles, cancelled_at) on invitation to jumlisha_app;
grant update (roles, status) on membership to jumlisha_app;

-- ---- Functions for the steps before a business is known ----

-- The person a login belongs to, with the password hash to check. Login is +255… or a lower-case email.
create function sign_in_person(p_login text)
  returns table (id uuid, password_hash text, phone text)
  language sql stable security definer set search_path = pg_catalog, public, pg_temp
  as $$ select p.id, p.password_hash, p.phone from person p where p.phone = p_login or p.email = p_login limit 1 $$;

create function person_password_hash(p_person uuid) returns text
  language sql stable security definer set search_path = pg_catalog, public, pg_temp
  as $$ select password_hash from person where id = p_person $$;

create function person_profile(p_person uuid)
  returns table (id uuid, full_name text, phone text, email text, language text)
  language sql stable security definer set search_path = pg_catalog, public, pg_temp
  as $$ select id, full_name, phone, email, language from person where id = p_person $$;

create function person_exists(p_phone text, p_email text) returns boolean
  language sql stable security definer set search_path = pg_catalog, public, pg_temp
  as $$ select exists (select from person where phone = p_phone or (p_email is not null and email = p_email)) $$;

create function create_person(p_id uuid, p_full_name text, p_phone text, p_email text, p_language text, p_password_hash text)
  returns void
  language sql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$ insert into person (id, full_name, phone, email, language, password_hash)
        values (p_id, p_full_name, p_phone, p_email, p_language, p_password_hash) $$;

-- A new business with its owner, one branch, till 1 and the role settings.
create function create_business(p_owner uuid, p_business uuid, p_name text, p_kind text, p_branch_name text)
  returns void
  language plpgsql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$
declare
  v_branch uuid := gen_random_uuid();
begin
  if p_kind not in ('supermarket', 'mini_market', 'shop', 'cafe') then
    raise exception 'unknown business kind' using errcode = '22023';
  end if;
  insert into business (id, name, kind) values (p_business, p_name, p_kind);
  insert into branch (id, business_id, name) values (v_branch, p_business, p_branch_name);
  insert into till (id, business_id, branch_id, number) values (gen_random_uuid(), p_business, v_branch, 1);
  insert into membership (id, business_id, person_id, roles) values (gen_random_uuid(), p_business, p_owner, array['owner']);
  insert into role_setting (business_id, role, discount_limit_percent) values
    (p_business, 'cashier', 5), (p_business, 'stock_keeper', null), (p_business, 'manager', null),
    (p_business, 'owner', null), (p_business, 'onboarding_helper', null);
end $$;

-- Every business the person belongs to, with roles. Removed and ended memberships are left out.
create function person_businesses(p_person uuid)
  returns table (id uuid, name text, kind text, is_live boolean, roles text[], status text)
  language sql stable security definer set search_path = pg_catalog, public, pg_temp
  as $$
    select b.id, b.name, b.kind, b.is_live, m.roles, m.status
    from membership m join business b on b.id = m.business_id
    where m.person_id = p_person and m.status in ('active', 'waiting')
      and (m.ends_at is null or m.ends_at > now())
    order by b.name, b.id
  $$;

-- ---- Sessions ----
create function session_start(p_id uuid, p_token_hash bytea, p_person uuid, p_device uuid, p_business uuid, p_days integer)
  returns void
  language plpgsql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$
begin
  if p_business is not null and not exists (
    select from membership where business_id = p_business and person_id = p_person and status = 'active'
  ) then
    p_business := null;
  end if;
  insert into session (id, token_hash, person_id, device_id, business_id, expires_at)
  values (p_id, p_token_hash, p_person, p_device, p_business, now() + make_interval(days => p_days));
  insert into person_device (person_id, device_id) values (p_person, p_device) on conflict do nothing;
end $$;

create function session_find(p_token_hash bytea)
  returns table (id uuid, person_id uuid, device_id uuid, business_id uuid)
  language plpgsql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$
begin
  update session s set last_seen_at = now()
  where s.token_hash = p_token_hash and s.ended_at is null and s.expires_at > now()
    and s.last_seen_at < now() - interval '1 minute';
  return query
    select s.id, s.person_id, s.device_id, s.business_id from session s
    where s.token_hash = p_token_hash and s.ended_at is null and s.expires_at > now();
end $$;

-- Only to a business where the person is active. Returns false otherwise.
create function session_set_business(p_session uuid, p_business uuid) returns boolean
  language plpgsql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$
begin
  update session s set business_id = p_business
  where s.id = p_session and s.ended_at is null and exists (
    select from membership m where m.business_id = p_business and m.person_id = s.person_id
      and m.status = 'active' and (m.ends_at is null or m.ends_at > now())
  );
  return found;
end $$;

create function session_end(p_token_hash bytea) returns void
  language sql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$ update session set ended_at = now() where token_hash = p_token_hash and ended_at is null $$;

create function device_known(p_person uuid, p_device uuid) returns boolean
  language sql stable security definer set search_path = pg_catalog, public, pg_temp
  as $$ select exists (select from person_device where person_id = p_person and device_id = p_device) $$;

-- ---- SMS codes ----
-- How many codes went to this contact, and from this address, since a moment.
create function codes_sent_since(p_to text, p_address inet, p_since timestamptz)
  returns table (to_contact integer, from_address integer)
  language sql stable security definer set search_path = pg_catalog, public, pg_temp
  as $$
    select (select count(*)::integer from sign_in_code where sent_to = p_to and created_at > p_since),
           (select count(*)::integer from sign_in_code where p_address is not null and address = p_address and created_at > p_since)
  $$;

create function code_create(p_id uuid, p_purpose text, p_to text, p_code_hash bytea, p_payload jsonb, p_minutes integer, p_address inet)
  returns void
  language sql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$ insert into sign_in_code (id, purpose, sent_to, code_hash, payload, expires_at, address)
        values (p_id, p_purpose, p_to, p_code_hash, p_payload, now() + make_interval(mins => p_minutes), p_address) $$;

-- Checks a code once. result: ok, wrong, expired, used, unknown, exhausted.
-- p_use marks it used when it is right, so it finishes only one thing.
create function code_check(p_id uuid, p_code_hash bytea, p_use boolean, p_max_tries integer)
  returns table (result text, purpose text, payload jsonb)
  language plpgsql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$
declare
  c sign_in_code;
begin
  select * into c from sign_in_code where id = p_id for update;
  if not found then return query select 'unknown', null::text, null::jsonb; return; end if;
  if c.used_at is not null then return query select 'used', c.purpose, null::jsonb; return; end if;
  if c.expires_at <= now() then return query select 'expired', c.purpose, null::jsonb; return; end if;
  if c.tries >= p_max_tries then return query select 'exhausted', c.purpose, null::jsonb; return; end if;
  if c.code_hash <> p_code_hash then
    update sign_in_code set tries = tries + 1 where id = p_id;
    return query select case when c.tries + 1 >= p_max_tries then 'exhausted' else 'wrong' end, c.purpose, null::jsonb;
    return;
  end if;
  update sign_in_code set checked_at = coalesce(checked_at, now()), used_at = case when p_use then now() end where id = p_id;
  return query select 'ok', c.purpose, c.payload;
end $$;

-- ---- Sign-in tries ----
-- When tries may start again, or null. One account on one device, one account anywhere,
-- and one network address each have a limit.
create function sign_in_paused_until(
  p_account text, p_device uuid, p_address inet,
  p_account_limit integer, p_address_limit integer, p_window_minutes integer
) returns timestamptz
  language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp
  as $$
declare
  v_until timestamptz;
  v_since timestamptz := now() - make_interval(mins => p_window_minutes);
  v_count integer;
  v_first timestamptz;
begin
  select max(paused_until) into v_until from sign_in_try
  where account = p_account and device_id = p_device and paused_until > now();
  if v_until is not null then return v_until; end if;

  select count(*), min(created_at) into v_count, v_first from sign_in_try
  where account = p_account and not ok and created_at > v_since;
  if v_count >= p_account_limit then return v_first + make_interval(mins => p_window_minutes); end if;

  if p_address is not null then
    select count(*), min(created_at) into v_count, v_first from sign_in_try
    where address = p_address and not ok and created_at > v_since;
    if v_count >= p_address_limit then return v_first + make_interval(mins => p_window_minutes); end if;
  end if;
  return null;
end $$;

-- Records a try. After p_tries wrong ones in a row on one device, pauses that account there.
-- Returns the end of the pause it started, or null.
create function sign_in_try_add(p_account text, p_device uuid, p_address inet, p_ok boolean, p_tries integer, p_pause_minutes integer)
  returns timestamptz
  language plpgsql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$
declare
  v_mark timestamptz;
  v_fails integer;
  v_until timestamptz;
begin
  -- Two tries at the same moment count one after the other.
  perform pg_advisory_xact_lock(hashtext(p_account), hashtext(p_device::text));
  if p_ok then
    insert into sign_in_try (account, device_id, address, ok) values (p_account, p_device, p_address, true);
    return null;
  end if;
  -- Wrong tries count from the last right one, or the end of the last pause.
  select greatest(
    (select max(created_at) from sign_in_try where account = p_account and device_id = p_device and ok),
    (select max(paused_until) from sign_in_try where account = p_account and device_id = p_device and paused_until <= now())
  ) into v_mark;
  select count(*) + 1 into v_fails from sign_in_try
  where account = p_account and device_id = p_device and not ok and (v_mark is null or created_at > v_mark);
  if v_fails >= p_tries then v_until := now() + make_interval(mins => p_pause_minutes); end if;
  insert into sign_in_try (account, device_id, address, ok, paused_until) values (p_account, p_device, p_address, false, v_until);
  return v_until;
end $$;

-- ---- Invitations ----
create function invitation_find(p_token_hash bytea)
  returns table (id uuid, business_id uuid, business_name text, contact text, roles text[],
                 expires_at timestamptz, used_at timestamptz, cancelled_at timestamptz, has_account boolean)
  language sql stable security definer set search_path = pg_catalog, public, pg_temp
  as $$
    select i.id, i.business_id, b.name, i.contact, i.roles, i.expires_at, i.used_at, i.cancelled_at,
           exists (select from person p where p.phone = i.contact or p.email = i.contact)
    from invitation i join business b on b.id = i.business_id
    where i.token_hash = p_token_hash
  $$;

-- The person joins. result: ok, unknown, used, expired, not_yours, member.
-- A manager or owner role waits for an owner to confirm.
create function invitation_accept(p_token_hash bytea, p_person uuid)
  returns table (result text, business_id uuid, membership_id uuid, status text)
  language plpgsql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$
declare
  i invitation;
  p person;
  m membership;
  v_status text;
  v_id uuid;
begin
  select * into i from invitation where token_hash = p_token_hash for update;
  if not found then return query select 'unknown', null::uuid, null::uuid, null::text; return; end if;
  if i.used_at is not null or i.cancelled_at is not null then
    return query select 'used', null::uuid, null::uuid, null::text; return;
  end if;
  if i.expires_at <= now() then return query select 'expired', null::uuid, null::uuid, null::text; return; end if;
  select * into p from person where id = p_person;
  if not found or (p.phone <> i.contact and p.email is distinct from i.contact) then
    return query select 'not_yours', null::uuid, null::uuid, null::text; return;
  end if;
  v_status := case when i.roles && array['manager', 'owner'] then 'waiting' else 'active' end;
  select * into m from membership where membership.business_id = i.business_id and person_id = p_person for update;
  if found and m.status <> 'removed' then
    return query select 'member', i.business_id, m.id, m.status; return;
  elsif found then
    update membership set roles = i.roles, status = v_status, ends_at = i.ends_at where id = m.id;
    v_id := m.id;
  else
    v_id := gen_random_uuid();
    insert into membership (id, business_id, person_id, roles, status, ends_at)
    values (v_id, i.business_id, p_person, i.roles, v_status, i.ends_at);
  end if;
  update invitation set used_at = now(), used_by = p_person where id = i.id;
  return query select 'ok', i.business_id, v_id, v_status;
end $$;

-- Functions run for everyone by default. Only jumlisha_app may run these.
revoke execute on all functions in schema public from public;
grant execute on function
  current_business(),
  sign_in_person(text), person_password_hash(uuid), person_profile(uuid), person_exists(text, text),
  create_person(uuid, text, text, text, text, text), create_business(uuid, uuid, text, text, text),
  person_businesses(uuid),
  session_start(uuid, bytea, uuid, uuid, uuid, integer), session_find(bytea), session_set_business(uuid, uuid),
  session_end(bytea), device_known(uuid, uuid),
  codes_sent_since(text, inet, timestamptz), code_create(uuid, text, text, bytea, jsonb, integer, inet),
  code_check(uuid, bytea, boolean, integer),
  sign_in_paused_until(text, uuid, inet, integer, integer, integer),
  sign_in_try_add(text, uuid, inet, boolean, integer, integer),
  invitation_find(bytea), invitation_accept(bytea, uuid)
to jumlisha_app;
