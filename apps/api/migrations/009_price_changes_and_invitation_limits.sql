-- From the phase 2 security review.
--
-- A variant's price and cost change only together with a price_change row. The server may no
-- longer update them itself; it calls variant_price_change, which writes both in one step.

revoke update (price, cost) on variant from jumlisha_app;

grant select, update (price, cost) on variant to jumlisha_definer;
grant insert on price_change to jumlisha_definer;
grant select (id, business_id), update (updated_at) on product to jumlisha_definer;
grant execute on function current_business() to jumlisha_definer;

-- Only in the transaction's business. Returns no row when the variant is not there, and
-- changed = false when price and cost are already as asked, so a request sent twice adds one row.
-- p_keep_cost keeps the cost as it is; otherwise p_cost replaces it, also with null.
create function variant_price_change(
  p_variant uuid, p_price integer, p_cost integer, p_keep_cost boolean, p_reason text, p_person uuid, p_device uuid
) returns table (product_id uuid, changed boolean)
  language plpgsql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$
declare
  v variant;
  v_cost integer;
begin
  if current_business() is null then
    raise exception 'no business in this transaction' using errcode = '42501';
  end if;
  select * into v from variant where id = p_variant and business_id = current_business() for update;
  if not found then return; end if;
  v_cost := case when p_keep_cost then v.cost else p_cost end;
  if v.price = p_price and v.cost is not distinct from v_cost then
    return query select v.product_id, false;
    return;
  end if;
  update variant set price = p_price, cost = v_cost where id = v.id;
  insert into price_change (id, business_id, variant_id, old_price, new_price, old_cost, new_cost, reason, created_by, device_id)
  values (gen_random_uuid(), v.business_id, v.id, v.price, p_price, v.cost, v_cost, p_reason, p_person, p_device);
  -- The device copies fetch the product again.
  update product set updated_at = now() where id = v.product_id and business_id = v.business_id;
  return query select v.product_id, true;
end $$;
alter function variant_price_change(uuid, integer, integer, boolean, text, uuid, uuid) owner to jumlisha_definer;
revoke execute on function variant_price_change(uuid, integer, integer, boolean, text, uuid, uuid) from public;
grant execute on function variant_price_change(uuid, integer, integer, boolean, text, uuid, uuid) to jumlisha_app;

-- Invitations are counted for each business and each person sending.
create index invitation_sent on invitation (business_id, created_at);
create index invitation_sent_by on invitation (sent_by, created_at);
