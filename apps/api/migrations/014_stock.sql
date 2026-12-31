-- Phase 4: Stock and bringing in a shop. Deliveries, counts, imports, shelf checks, price
-- suggestions, the switch, and practice sales with their own numbers.
--
-- As in 012, deliveries, their lines, shelf checks and stock movements are only ever added. The one
-- exception is undoing an import: import_undo below removes what that import added, and nothing
-- else. jumlisha_app itself still may never delete a stock movement.

-- ---- Stock movements: "How many now" when adding a product ----
alter table stock_movement drop constraint stock_movement_reason_check;
alter table stock_movement add constraint stock_movement_reason_check
  check (reason in ('sale', 'return', 'delivery', 'count', 'damage', 'correction', 'import', 'opening')) not valid;
alter table stock_movement validate constraint stock_movement_reason_check;
-- One opening for each variant.
create unique index stock_movement_one_opening on stock_movement (business_id, variant_id) where reason = 'opening';
-- A count compares with the movements up to a moment.
create index stock_movement_at on stock_movement (business_id, variant_id, device_time);

-- ---- Practice sales have their own numbers (decision 6) ----
create unique index sale_number on sale (business_id, till_id, is_practice, number);
alter table sale drop constraint sale_business_id_till_id_number_key;

-- ---- Deliveries ----
create table delivery (
  id uuid primary key,
  business_id uuid not null references business,
  branch_id uuid not null,
  supplier_name text check (supplier_name <> '' and length(supplier_name) <= 120),
  created_by uuid not null references person,
  device_id uuid,
  device_time timestamptz not null,
  created_at timestamptz not null default now(),
  unique (business_id, id),
  foreign key (business_id, branch_id) references branch (business_id, id)
);

create table delivery_line (
  id uuid primary key,
  business_id uuid not null references business,
  delivery_id uuid not null,
  variant_id uuid not null,
  unit_id uuid,
  -- In the unit received; base_quantity in base units.
  quantity integer not null check (quantity > 0),
  base_quantity integer not null check (base_quantity > 0),
  -- Whole shillings for one of the unit received: a carton, or the amount the price is for.
  unit_cost integer check (unit_cost >= 0),
  created_at timestamptz not null default now(),
  unique (business_id, id),
  foreign key (business_id, delivery_id) references delivery (business_id, id),
  foreign key (business_id, variant_id) references variant (business_id, id),
  foreign key (business_id, variant_id, unit_id) references unit (business_id, variant_id, id)
);
create index on delivery_line (business_id, delivery_id);
create index on delivery_line (business_id, variant_id);

-- ---- Counts ----
create table stock_count (
  id uuid primary key,
  business_id uuid not null references business,
  -- A category, or null for the whole shop.
  category_id uuid,
  opened_by uuid not null references person,
  device_id uuid,
  device_time timestamptz not null,
  created_at timestamptz not null default now(),
  -- Set once, when accepted.
  accepted_by uuid references person,
  accepted_at timestamptz,
  -- No foreign key: deleting a category must still work. The server checks it is the business's own.
  unique (business_id, id)
);
create index on stock_count (business_id, accepted_at);

-- One line for each variant of a count. A later countedAt replaces an earlier one until accepted.
create table count_line (
  id uuid primary key,
  business_id uuid not null references business,
  count_id uuid not null,
  variant_id uuid not null,
  counted integer not null check (counted >= 0),
  counted_at timestamptz not null,
  -- Set when the count is accepted.
  expected integer,
  created_by uuid not null references person,
  device_id uuid,
  created_at timestamptz not null default now(),
  unique (business_id, id),
  unique (count_id, variant_id),
  foreign key (business_id, count_id) references stock_count (business_id, id),
  foreign key (business_id, variant_id) references variant (business_id, id)
);
create index on count_line (business_id, variant_id);

-- ---- Imports ----
create table import_batch (
  id uuid primary key,
  business_id uuid not null references business,
  file_name text not null check (file_name <> '' and length(file_name) <= 200),
  mapping jsonb not null check (jsonb_typeof(mapping) = 'object'),
  created_by uuid not null references person,
  device_id uuid,
  created_at timestamptz not null default now(),
  undone_at timestamptz,
  undone_by uuid references person,
  unique (business_id, id)
);
create index on import_batch (business_id, created_at);

-- Every row sent. A row with a problem waits in "Needs a look" until it is fixed.
create table import_row (
  business_id uuid not null references business,
  batch_id uuid not null,
  file_row integer not null check (file_row > 0),
  -- The values as the file had them, as text.
  cells jsonb not null check (jsonb_typeof(cells) = 'object'),
  problem text check (problem in ('name_missing', 'price_missing', 'price_not_whole', 'barcode_invalid', 'barcode_in_use',
                                  'barcode_twice_in_file', 'stock_not_whole', 'too_long')),
  product_id uuid,
  fixed_at timestamptz,
  primary key (batch_id, file_row),
  foreign key (business_id, batch_id) references import_batch (business_id, id)
);
create index import_row_waiting on import_row (business_id, batch_id) where problem is not null;

-- What an import added, so undo can find it and nothing else.
alter table product add column import_id uuid;
alter table category add column import_id uuid;
create index product_import on product (business_id, import_id) where import_id is not null;
grant insert (import_id) on category to jumlisha_app;

-- ---- Shelf checks ----
create table shelf_check (
  id uuid primary key,
  business_id uuid not null references business,
  -- The shelf is a category.
  category_id uuid not null,
  -- The item checked; for a new one, the variant the server added.
  variant_id uuid,
  barcode text check (barcode_is_valid(barcode)),
  result text not null check (result in ('right', 'price_different', 'new')),
  seen_price integer check (seen_price >= 0),
  name text check (name <> '' and length(name) <= 120),
  checked_by uuid not null references person,
  device_id uuid,
  device_time timestamptz not null,
  created_at timestamptz not null default now(),
  -- No foreign key to the category, as for counts: deleting a category must still work.
  unique (business_id, id),
  foreign key (business_id, variant_id) references variant (business_id, id)
);
create index on shelf_check (business_id, category_id);
create index on shelf_check (business_id, variant_id, created_at);

-- ---- Price suggestions: decided once by the owner ----
create table price_suggestion (
  id uuid primary key,
  business_id uuid not null references business,
  shelf_check_id uuid,
  variant_id uuid not null,
  old_price integer check (old_price >= 0),
  new_price integer not null check (new_price >= 0),
  suggested_by uuid not null references person,
  created_at timestamptz not null default now(),
  decision text check (decision in ('accept', 'refuse')),
  decided_by uuid references person,
  decided_at timestamptz,
  unique (business_id, id),
  foreign key (business_id, shelf_check_id) references shelf_check (business_id, id),
  foreign key (business_id, variant_id) references variant (business_id, id),
  check ((decision is null) = (decided_at is null) and (decision is null) = (decided_by is null))
);
create index price_suggestion_waiting on price_suggestion (business_id, created_at) where decision is null;
create index on price_suggestion (business_id, variant_id);

-- ---- The wall ----
alter table delivery enable row level security;
alter table delivery force row level security;
alter table delivery_line enable row level security;
alter table delivery_line force row level security;
alter table stock_count enable row level security;
alter table stock_count force row level security;
alter table count_line enable row level security;
alter table count_line force row level security;
alter table import_batch enable row level security;
alter table import_batch force row level security;
alter table import_row enable row level security;
alter table import_row force row level security;
alter table shelf_check enable row level security;
alter table shelf_check force row level security;
alter table price_suggestion enable row level security;
alter table price_suggestion force row level security;

create policy one_business on delivery using (business_id = current_business());
create policy one_business on delivery_line using (business_id = current_business());
create policy one_business on stock_count using (business_id = current_business());
create policy one_business on count_line using (business_id = current_business());
create policy one_business on import_batch using (business_id = current_business());
create policy one_business on import_row using (business_id = current_business());
create policy one_business on shelf_check using (business_id = current_business());
create policy one_business on price_suggestion using (business_id = current_business());

-- Only ever added.
grant select, insert on delivery, delivery_line, shelf_check to jumlisha_app;
-- A count is accepted once; its lines are replaced until then.
grant select, insert on stock_count, count_line to jumlisha_app;
grant update (accepted_by, accepted_at) on stock_count to jumlisha_app;
grant update (id, counted, counted_at, expected, created_by, device_id) on count_line to jumlisha_app;
grant select, insert on import_batch, import_row to jumlisha_app;
grant update (problem, product_id, fixed_at, cells) on import_row to jumlisha_app;
grant select, insert, update (decision, decided_by, decided_at) on price_suggestion to jumlisha_app;
-- Start selling.
grant update (is_live) on business to jumlisha_app;

-- ---- Undoing an import ----
-- Removes what one import of the transaction's business added: its products with their variants,
-- units and barcodes, the categories it made that are empty afterwards, and its import movements.
-- Refused after the business's first real sale, and when anything else was recorded against those
-- products since (a sale line, a delivery, a count, another movement, a price change, a shelf
-- check or a price suggestion), because those stay in the history.
-- Answers done, already, real_sale, in_use or not_found.
grant select, delete on product, variant, unit, barcode, category, stock_movement to jumlisha_definer;
grant select on import_batch, sale, sale_line, delivery_line, count_line, price_change, shelf_check, price_suggestion to jumlisha_definer;
grant update (undone_at, undone_by) on import_batch to jumlisha_definer;

create function import_undo(p_batch uuid, p_person uuid) returns text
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
  -- The products stay as they are while this runs.
  perform 1 from product p where p.business_id = v_business and p.import_id = b.id for update;
  select coalesce(array_agg(v.id), '{}') into v_variants from variant v join product p on p.id = v.product_id
  where p.business_id = v_business and v.business_id = v_business and p.import_id = b.id;
  if exists (select from sale_line l where l.business_id = v_business and l.variant_id = any(v_variants))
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
  delete from unit u where u.business_id = v_business and u.variant_id = any(v_variants);
  delete from variant v where v.business_id = v_business and v.id = any(v_variants);
  delete from product p where p.business_id = v_business and p.import_id = b.id;
  delete from category c where c.business_id = v_business and c.import_id = b.id and not c.is_default
    and not exists (select from product p where p.category_id = c.id)
    and not exists (select from stock_count s where s.category_id = c.id)
    and not exists (select from shelf_check s where s.category_id = c.id);
  update import_batch set undone_at = now(), undone_by = p_person where id = b.id;
  return 'done';
end $$;
alter function import_undo(uuid, uuid) owner to jumlisha_definer;
revoke execute on function import_undo(uuid, uuid) from public;
grant execute on function import_undo(uuid, uuid) to jumlisha_app;
