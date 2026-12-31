-- Phase 3: a product's options and units can change after saving, decided by Joseph on
-- 31 December 2026. One taken away stops being sold but stays, because sales point at it.
-- Nothing is deleted: retired_at is set instead.

alter table variant add column retired_at timestamptz;
alter table unit add column retired_at timestamptz;

-- Two variants of a product may not have the same options, unless one of them is retired.
create unique index variant_options_live on variant (product_id, option_values) where retired_at is null;
drop index variant_options;

-- A product without options has exactly one variant still sold.
create or replace function variant_alone_check() returns trigger
  language plpgsql volatile set search_path = pg_catalog, public, pg_temp
  as $$
begin
  if exists (select from variant v where v.product_id = new.product_id and v.option_values = '{}'::jsonb and v.retired_at is null)
     and (select count(*) from variant v where v.product_id = new.product_id and v.retired_at is null) > 1 then
    raise exception 'a product without options has exactly one variant' using errcode = '23514';
  end if;
  -- And every product keeps at least one.
  if not exists (select from variant v where v.product_id = new.product_id and v.retired_at is null) then
    raise exception 'a product keeps at least one variant' using errcode = '23514';
  end if;
  return null;
end $$;

-- Options, order and retiring change with the right to add products. Price and cost do not:
-- they change only through variant_price_change (009) and unit_price_change below.
grant update (option_values, position, retired_at) on variant to jumlisha_app;
grant update (name, contains, position, retired_at) on unit to jumlisha_app;

-- A unit's price changes like a variant's: with a price_change row, in one step.
alter table price_change add column unit_id uuid;
alter table price_change add constraint price_change_unit
  foreign key (business_id, variant_id, unit_id) references unit (business_id, variant_id, id);

grant select, update (price) on unit to jumlisha_definer;

-- Only in the transaction's business. No row when the unit is not there; changed = false when
-- the price is already as asked.
create function unit_price_change(p_unit uuid, p_price integer, p_reason text, p_person uuid, p_device uuid)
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
  if u.price = p_price then
    return query select v_product, false;
    return;
  end if;
  update unit set price = p_price where id = u.id;
  insert into price_change (id, business_id, variant_id, unit_id, old_price, new_price, reason, created_by, device_id)
  values (gen_random_uuid(), u.business_id, u.variant_id, u.id, u.price, p_price, p_reason, p_person, p_device);
  update product set updated_at = now() where id = v_product and business_id = u.business_id;
  return query select v_product, true;
end $$;
alter function unit_price_change(uuid, integer, text, uuid, uuid) owner to jumlisha_definer;
revoke execute on function unit_price_change(uuid, integer, text, uuid, uuid) from public;
grant execute on function unit_price_change(uuid, integer, text, uuid, uuid) to jumlisha_app;
