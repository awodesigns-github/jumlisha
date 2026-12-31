-- From the phase 3 security review.

-- ---- Price changes record new variants and units, and unit sizes ----
-- A new variant or unit has no old price.
alter table price_change alter column old_price drop not null;
alter table price_change add column old_contains integer check (old_contains > 0);
alter table price_change add column new_contains integer check (new_contains > 0);

-- A unit's size changes only together with a price_change row, like its price.
revoke update (contains) on unit from jumlisha_app;
grant update (contains) on unit to jumlisha_definer;

-- Only in the transaction's business. Changes the price, the size or both, with one price_change
-- row. No row when the unit is not there; changed = false when both are already as asked.
create function unit_change(p_unit uuid, p_price integer, p_contains integer, p_reason text, p_person uuid, p_device uuid)
  returns table (product_id uuid, changed boolean)
  language plpgsql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$
declare
  u unit;
  v_product uuid;
begin
  if current_business() is null then
    raise exception 'no business in this transaction' using errcode = '42501';
  end if;
  select * into u from unit where id = p_unit and business_id = current_business() for update;
  if not found then return; end if;
  select v.product_id into v_product from variant v where v.id = u.variant_id and v.business_id = u.business_id;
  if u.price = p_price and u.contains = p_contains then
    return query select v_product, false;
    return;
  end if;
  update unit set price = p_price, contains = p_contains where id = u.id;
  insert into price_change (id, business_id, variant_id, unit_id, old_price, new_price, old_contains, new_contains,
                            reason, created_by, device_id)
  values (gen_random_uuid(), u.business_id, u.variant_id, u.id, u.price, p_price, u.contains, p_contains,
          p_reason, p_person, p_device);
  update product set updated_at = now() where id = v_product and business_id = u.business_id;
  return query select v_product, true;
end $$;
alter function unit_change(uuid, integer, integer, text, uuid, uuid) owner to jumlisha_definer;
revoke execute on function unit_change(uuid, integer, integer, text, uuid, uuid) from public;
grant execute on function unit_change(uuid, integer, integer, text, uuid, uuid) to jumlisha_app;

-- ---- Device keys for offline approvals ----
-- One per person and device. Kept encrypted by the server with a key from its settings; only the
-- functions below reach the table.
create table device_key (
  -- Goes with the person. jumlisha_app can never delete a person.
  person_id uuid not null references person on delete cascade,
  device_id uuid not null,
  key_cipher bytea not null,
  created_at timestamptz not null default now(),
  primary key (person_id, device_id)
);
alter table device_key enable row level security;
alter table device_key force row level security;
grant select, insert, update (key_cipher, created_at) on device_key to jumlisha_definer;

-- A new key replaces the old one.
create function device_key_put(p_person uuid, p_device uuid, p_cipher bytea) returns void
  language sql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$
    insert into device_key (person_id, device_id, key_cipher) values (p_person, p_device, p_cipher)
    on conflict (person_id, device_id) do update set key_cipher = excluded.key_cipher, created_at = now()
  $$;

create function device_key_find(p_person uuid, p_device uuid) returns bytea
  language sql stable security definer set search_path = pg_catalog, public, pg_temp
  as $$ select key_cipher from device_key where person_id = p_person and device_id = p_device $$;

alter function device_key_put(uuid, uuid, bytea) owner to jumlisha_definer;
alter function device_key_find(uuid, uuid) owner to jumlisha_definer;
revoke execute on function device_key_put(uuid, uuid, bytea), device_key_find(uuid, uuid) from public;
grant execute on function device_key_put(uuid, uuid, bytea), device_key_find(uuid, uuid) to jumlisha_app;

-- ---- Codes ----
-- Who a challenge's tries count against: the person for a reset of a real account, otherwise the
-- login as typed. Read before the code is checked.
create function code_account(p_id uuid) returns text
  language sql stable security definer set search_path = pg_catalog, public, pg_temp
  as $$
    select case when purpose = 'reset' and payload ->> 'personId' is not null then 'r:p:' || (payload ->> 'personId')
                when purpose = 'reset' then 'r:l:' || coalesce(payload ->> 'login', sent_to)
                else null end
    from sign_in_code where id = p_id
  $$;
alter function code_account(uuid) owner to jumlisha_definer;
revoke execute on function code_account(uuid) from public;
grant execute on function code_account(uuid) to jumlisha_app;

-- A new code keeps the wrong tries already made on the challenge.
create or replace function code_again(p_id uuid, p_code_hash bytea, p_minutes integer, p_wait_seconds integer)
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
  update sign_in_code set code_hash = p_code_hash, checked_at = null, sent_at = now(),
    expires_at = now() + make_interval(mins => p_minutes)
  where id = p_id;
  return query select 'ok', c.purpose, c.sent_to, c.payload, null::timestamptz;
end $$;
alter function code_again(uuid, bytea, integer, integer) owner to jumlisha_definer;
revoke execute on function code_again(uuid, bytea, integer, integer) from public;
grant execute on function code_again(uuid, bytea, integer, integer) to jumlisha_app;
