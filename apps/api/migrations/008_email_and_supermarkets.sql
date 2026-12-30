-- Changes to phase 1, decided by Joseph on 30 December 2026: codes and links go by email, a phone
-- is optional, and the only kind of business is a supermarket. Older rows are left as they are;
-- new ones are checked.

alter table person alter column phone drop not null;
alter table person add constraint person_has_email check (email is not null) not valid;
alter table business add constraint business_kind_supermarket check (kind = 'supermarket') not valid;

create or replace function create_business(p_owner uuid, p_business uuid, p_name text, p_kind text, p_branch_name text)
  returns void
  language plpgsql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$
declare
  v_branch uuid := gen_random_uuid();
begin
  if p_kind <> 'supermarket' then
    raise exception 'unknown business kind' using errcode = '22023';
  end if;
  -- The insert also makes the default category, "Other" (migration 007).
  insert into business (id, name, kind) values (p_business, p_name, p_kind);
  insert into branch (id, business_id, name) values (v_branch, p_business, p_branch_name);
  insert into till (id, business_id, branch_id, number) values (gen_random_uuid(), p_business, v_branch, 1);
  insert into membership (id, business_id, person_id, roles) values (gen_random_uuid(), p_business, p_owner, array['owner']);
  insert into role_setting (business_id, role, discount_limit_percent) values
    (p_business, 'cashier', 5), (p_business, 'stock_keeper', null), (p_business, 'manager', null),
    (p_business, 'owner', null), (p_business, 'onboarding_helper', null);
end $$;

-- A person without a phone must not match every invitation: the comparison now treats a missing
-- phone or email as different, never as unknown.
create or replace function invitation_accept(p_token_hash bytea, p_person uuid)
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
  if not found or (p.phone is distinct from i.contact and p.email is distinct from i.contact) then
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

-- create or replace keeps owners and grants, but say it out loud.
alter function create_business(uuid, uuid, text, text, text) owner to jumlisha_definer;
alter function invitation_accept(bytea, uuid) owner to jumlisha_definer;
revoke execute on function create_business(uuid, uuid, text, text, text), invitation_accept(bytea, uuid) from public;
grant execute on function create_business(uuid, uuid, text, text, text), invitation_accept(bytea, uuid) to jumlisha_app;
