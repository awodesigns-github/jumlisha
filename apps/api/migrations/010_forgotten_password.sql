-- Phase 3, journey C3: a forgotten password, a new code after a minute, declining an invitation,
-- and signing out everywhere. Added by Joseph on 31 December 2026.
--
-- As in 002, jumlisha_app gets no broad rights: each step is one narrow function, owned by
-- jumlisha_definer.

-- ---- Codes ----
alter table sign_in_code drop constraint sign_in_code_purpose_check;
alter table sign_in_code add constraint sign_in_code_purpose_check
  check (purpose in ('register', 'new_device', 'invitation', 'reset')) not valid;
alter table sign_in_code validate constraint sign_in_code_purpose_check;

-- When the code now in the row was sent. A new code may be asked for a minute after it.
alter table sign_in_code add column sent_at timestamptz not null default now();

grant update (code_hash, tries, expires_at, checked_at, sent_at) on sign_in_code to jumlisha_definer;

-- A new code for the same challenge. result: ok, wait (with retry_at), used, unknown.
-- Locks the challenge, so two requests at the same moment send one code. The caller counts the
-- request against the code limits in the same transaction, before it sends.
create function code_again(p_id uuid, p_code_hash bytea, p_minutes integer, p_wait_seconds integer)
  returns table (result text, purpose text, sent_to text, payload jsonb, retry_at timestamptz)
  language plpgsql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$
declare
  c sign_in_code;
begin
  select * into c from sign_in_code where id = p_id for update;
  if not found then return query select 'unknown', null::text, null::text, null::jsonb, null::timestamptz; return; end if;
  if c.used_at is not null then return query select 'used', c.purpose, null::text, null::jsonb, null::timestamptz; return; end if;
  if c.sent_at > now() - make_interval(secs => p_wait_seconds) then
    return query select 'wait', c.purpose, null::text, null::jsonb, c.sent_at + make_interval(secs => p_wait_seconds);
    return;
  end if;
  update sign_in_code set code_hash = p_code_hash, tries = 0, checked_at = null, sent_at = now(),
    expires_at = now() + make_interval(mins => p_minutes)
  where id = p_id;
  return query select 'ok', c.purpose, c.sent_to, c.payload, null::timestamptz;
end $$;

-- ---- Passwords and sessions ----
grant update (password_hash) on person to jumlisha_definer;

create function person_set_password(p_person uuid, p_password_hash text) returns void
  language sql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$ update person set password_hash = p_password_hash where id = p_person $$;

-- Ends every open session of the person but p_keep, which may be null to end them all.
-- Returns how many ended.
create function session_end_others(p_person uuid, p_keep uuid) returns integer
  language plpgsql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$
declare
  v_count integer;
begin
  update session set ended_at = now()
  where person_id = p_person and ended_at is null and (p_keep is null or id <> p_keep);
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- ---- Declining an invitation ----
-- Kept apart from cancelled_at, which the business sets. Declining sets both, so the link stops
-- working everywhere it is checked.
alter table invitation add column declined_at timestamptz;
grant select (declined_at) on invitation to jumlisha_app;
grant update (cancelled_at, declined_at) on invitation to jumlisha_definer;

-- result: ok, declined (already, so the same request answers the same), used, expired, unknown.
create function invitation_decline(p_token_hash bytea)
  returns table (result text, invitation_id uuid, business_id uuid)
  language plpgsql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$
declare
  i invitation;
begin
  select * into i from invitation where token_hash = p_token_hash for update;
  if not found then return query select 'unknown', null::uuid, null::uuid; return; end if;
  if i.declined_at is not null then return query select 'declined', i.id, i.business_id; return; end if;
  if i.used_at is not null or i.cancelled_at is not null then return query select 'used', i.id, i.business_id; return; end if;
  if i.expires_at <= now() then return query select 'expired', i.id, i.business_id; return; end if;
  update invitation set declined_at = now(), cancelled_at = now() where id = i.id;
  return query select 'ok', i.id, i.business_id;
end $$;

alter function code_again(uuid, bytea, integer, integer) owner to jumlisha_definer;
alter function person_set_password(uuid, text) owner to jumlisha_definer;
alter function session_end_others(uuid, uuid) owner to jumlisha_definer;
alter function invitation_decline(bytea) owner to jumlisha_definer;
revoke execute on function code_again(uuid, bytea, integer, integer), person_set_password(uuid, text),
  session_end_others(uuid, uuid), invitation_decline(bytea) from public;
grant execute on function code_again(uuid, bytea, integer, integer), person_set_password(uuid, text),
  session_end_others(uuid, uuid), invitation_decline(bytea) to jumlisha_app;
