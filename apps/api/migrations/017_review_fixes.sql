-- From the phase 4 security review.

-- ---- A variant waits for its price on its own ----
-- Set when a helper adds it, cleared when someone who may change prices gives it one. A product is
-- ready only when none of its live variants waits, and a waiting variant is never sold.
alter table variant add column needs_price boolean not null default false;
update variant v set needs_price = true from product p
where p.id = v.product_id and p.status = 'needs_price' and v.retired_at is null
  and not exists (select from price_change c where c.variant_id = v.id);
grant update (needs_price) on variant to jumlisha_app;

-- ---- jumlisha_app changes only the product columns it needs ----
-- Not business_id, created_by, base_unit or import_id.
revoke update on product from jumlisha_app;
grant update (name, category_id, is_counted, low_at, tax_category, status, updated_at) on product to jumlisha_app;

-- ---- Undo removes only what nobody changed since ----
-- An import's products, variants and barcodes are made in one transaction, so they share
-- created_at. A product changed since (renamed, moved, a new barcode, a unit, a variant changed or
-- retired: every one of those touches updated_at) is in use, and so is a barcode added later.
grant select on audit_event to jumlisha_definer;

create or replace function import_undo(p_batch uuid, p_person uuid) returns text
  language plpgsql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$
declare
  b import_batch;
  v_business uuid := current_business();
  v_variants uuid[];
begin
  if v_business is null then
    raise exception 'no business in this transaction' using errcode = '42501';
  end if;
  select * into b from import_batch where id = p_batch and business_id = v_business for update;
  if not found then return 'not_found'; end if;
  if b.undone_at is not null then return 'already'; end if;
  if exists (select from sale s where s.business_id = v_business and not s.is_practice) then return 'real_sale'; end if;
  perform 1 from product p where p.business_id = v_business and p.import_id = b.id for update;
  select coalesce(array_agg(v.id), '{}') into v_variants from variant v join product p on p.id = v.product_id
  where p.business_id = v_business and v.business_id = v_business and p.import_id = b.id;
  if exists (select from product p where p.business_id = v_business and p.import_id = b.id and p.updated_at <> p.created_at)
     or exists (select from variant v join product p on p.id = v.product_id
                where v.business_id = v_business and v.id = any(v_variants)
                  and (v.created_at <> p.created_at or v.retired_at is not null or v.needs_price))
     or exists (select from barcode c join variant v on v.id = c.variant_id join product p on p.id = v.product_id
                where c.business_id = v_business and c.variant_id = any(v_variants) and c.created_at <> p.created_at)
     or exists (select from unit u where u.business_id = v_business and u.variant_id = any(v_variants))
     or exists (select from audit_event e where e.business_id = v_business and e.created_at > b.created_at
                and e.action in ('product_changed', 'barcode_added', 'barcode_removed')
                and (e.target_id = any(v_variants)
                     or e.target_id in (select p.id from product p where p.business_id = v_business and p.import_id = b.id)))
     or exists (select from sale_line l where l.business_id = v_business and l.variant_id = any(v_variants))
     or exists (select from delivery_line l where l.business_id = v_business and l.variant_id = any(v_variants))
     or exists (select from count_line l where l.business_id = v_business and l.variant_id = any(v_variants))
     or exists (select from price_change c where c.business_id = v_business and c.variant_id = any(v_variants))
     or exists (select from shelf_check c where c.business_id = v_business and c.variant_id = any(v_variants))
     or exists (select from price_suggestion s where s.business_id = v_business and s.variant_id = any(v_variants))
     or exists (select from stock_movement m where m.business_id = v_business and m.variant_id = any(v_variants)
                and not (m.reason = 'import' and m.source_id = b.id)) then
    return 'in_use';
  end if;
  delete from stock_movement m where m.business_id = v_business and m.variant_id = any(v_variants);
  delete from barcode c where c.business_id = v_business and c.variant_id = any(v_variants);
  delete from variant v where v.business_id = v_business and v.id = any(v_variants);
  delete from product p where p.business_id = v_business and p.import_id = b.id;
  delete from category c where c.business_id = v_business and c.import_id = b.id and not c.is_default
    and not exists (select from product p where p.category_id = c.id)
    and not exists (select from stock_count s where s.category_id = c.id)
    and not exists (select from shelf_check s where s.category_id = c.id);
  update import_batch set undone_at = now(), undone_by = p_person where id = b.id;
  return 'done';
end $$;
