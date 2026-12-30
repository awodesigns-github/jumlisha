-- Phase 2: Products. Categories, variants, units, barcodes and price changes.
--
-- Each new row carries the business, an id made on the device, who made it, on which device and
-- when. References to another row always go through (business_id, id), so a row can never point
-- into another business, even though foreign keys look past row-level security.

-- ---- Categories ----
create table category (
  id uuid primary key,
  -- Deleting a business takes its categories with it. jumlisha_app can never delete a business.
  business_id uuid not null references business on delete cascade,
  name text not null check (name <> '' and length(name) <= 60),
  position integer not null default 0 check (position >= 0),
  is_default boolean not null default false,
  created_by uuid references person,
  device_id uuid,
  device_time timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, id)
);
-- At most one default for each business. A trigger below makes it, and nothing may remove it.
create unique index category_one_default on category (business_id) where is_default;
create unique index category_name on category (business_id, lower(name));

-- Every business starts with "Other", also one made outside the registration function.
create function business_add_default_category() returns trigger
  language plpgsql volatile set search_path = pg_catalog, public, pg_temp
  as $$
begin
  insert into category (id, business_id, name, position, is_default) values (gen_random_uuid(), new.id, 'Other', 0, true);
  return null;
end $$;
create trigger add_default_category after insert on business
  for each row execute function business_add_default_category();

insert into category (id, business_id, name, position, is_default)
select gen_random_uuid(), b.id, 'Other', 0, true from business b
where not exists (select from category c where c.business_id = b.id and c.is_default);

-- ---- Products ----
alter table product add constraint product_business_id unique (business_id, id);
alter table product add column category_id uuid;
alter table product add column updated_at timestamptz not null default now();
update product p set category_id = c.id from category c where c.business_id = p.business_id and c.is_default;
alter table product alter column category_id set not null;
alter table product add constraint product_category foreign key (business_id, category_id) references category (business_id, id);
create index product_changes on product (business_id, updated_at, id);
create index on product (business_id, category_id);

-- A product added without a category goes to the default.
create function product_default_category() returns trigger
  language plpgsql volatile set search_path = pg_catalog, public, pg_temp
  as $$
begin
  if new.category_id is null then
    select c.id into new.category_id from category c where c.business_id = new.business_id and c.is_default;
  end if;
  return new;
end $$;
create trigger default_category before insert on product
  for each row execute function product_default_category();

-- ---- Variants ----
create table variant (
  id uuid primary key,
  business_id uuid not null references business,
  product_id uuid not null,
  -- {} for a product without options, for example {"Size": "500 ml"} otherwise.
  option_values jsonb not null default '{}' check (jsonb_typeof(option_values) = 'object'),
  -- Whole shillings, per piece, or per kilogram or litre for weighed items.
  price integer not null check (price >= 0),
  cost integer check (cost >= 0),
  -- The order the device sent them in.
  position integer not null default 0 check (position >= 0),
  created_by uuid references person,
  device_id uuid,
  device_time timestamptz,
  created_at timestamptz not null default now(),
  unique (business_id, id),
  foreign key (business_id, product_id) references product (business_id, id)
);
create index on variant (business_id, product_id);
create unique index variant_options on variant (product_id, option_values);

-- A product without options has exactly one variant: a variant with no options stands alone.
create function variant_alone_check() returns trigger
  language plpgsql volatile set search_path = pg_catalog, public, pg_temp
  as $$
begin
  if exists (select from variant v where v.product_id = new.product_id and v.option_values = '{}'::jsonb)
     and (select count(*) from variant v where v.product_id = new.product_id) > 1 then
    raise exception 'a product without options has exactly one variant' using errcode = '23514';
  end if;
  return null;
end $$;
create constraint trigger variant_alone after insert or update on variant
  deferrable initially deferred for each row execute function variant_alone_check();

-- ---- Units ----
create table unit (
  id uuid primary key,
  business_id uuid not null references business,
  variant_id uuid not null,
  name text not null check (name <> '' and length(name) <= 60),
  -- How many base units it holds: a carton of 24 has 24.
  contains integer not null check (contains > 0),
  price integer not null check (price >= 0),
  position integer not null default 0 check (position >= 0),
  created_by uuid references person,
  device_id uuid,
  device_time timestamptz,
  created_at timestamptz not null default now(),
  unique (business_id, id),
  unique (business_id, variant_id, id),
  foreign key (business_id, variant_id) references variant (business_id, id)
);

-- ---- Barcodes ----
-- The same rule as readBarcode: 8 or 13 digits with the right last digit. A 12 digit code is
-- stored with a leading 0, so it is 13 here.
create function barcode_is_valid(p_code text) returns boolean
  language sql immutable parallel safe set search_path = pg_catalog
  as $$
    select case when p_code ~ '^([0-9]{8}|[0-9]{13})$' then
      (10 - (select sum(substr(p_code, i, 1)::integer * case when (length(p_code) - i) % 2 = 1 then 3 else 1 end)
             from generate_series(1, length(p_code) - 1) i) % 10) % 10 = substr(p_code, length(p_code), 1)::integer
    else false end
  $$;

create table barcode (
  id uuid primary key,
  business_id uuid not null references business,
  -- Text, never a number, so leading zeros stay.
  code text not null check (barcode_is_valid(code)),
  variant_id uuid not null,
  -- Null for the base unit, or the unit the code is printed on.
  unit_id uuid,
  created_by uuid references person,
  device_id uuid,
  device_time timestamptz,
  created_at timestamptz not null default now(),
  -- One code means one thing in a business, across all its products, variants and units.
  unique (business_id, code),
  foreign key (business_id, variant_id) references variant (business_id, id),
  foreign key (business_id, variant_id, unit_id) references unit (business_id, variant_id, id)
);
create index on barcode (business_id, variant_id);

-- ---- Price changes: only ever added ----
create table price_change (
  id uuid primary key,
  business_id uuid not null references business,
  variant_id uuid not null,
  old_price integer not null check (old_price >= 0),
  new_price integer not null check (new_price >= 0),
  old_cost integer check (old_cost >= 0),
  new_cost integer check (new_cost >= 0),
  reason text check (length(reason) <= 200),
  created_by uuid references person,
  device_id uuid,
  device_time timestamptz,
  created_at timestamptz not null default now(),
  foreign key (business_id, variant_id) references variant (business_id, id)
);
create index on price_change (business_id, variant_id, created_at);

-- ---- The wall ----
alter table category enable row level security;
alter table category force row level security;
alter table variant enable row level security;
alter table variant force row level security;
alter table unit enable row level security;
alter table unit force row level security;
alter table barcode enable row level security;
alter table barcode force row level security;
alter table price_change enable row level security;
alter table price_change force row level security;

create policy one_business on category using (business_id = current_business());
-- The default category can never be deleted, whatever the server asks.
create policy keep_default on category as restrictive for delete using (not is_default);
create policy one_business on variant using (business_id = current_business());
create policy one_business on unit using (business_id = current_business());
create policy one_business on barcode using (business_id = current_business());
create policy one_business on price_change using (business_id = current_business());

-- is_default is neither written nor changed by the server: only the trigger above sets it.
grant select on category to jumlisha_app;
grant insert (id, business_id, name, position, created_by, device_id, device_time) on category to jumlisha_app;
grant update (name, position, updated_at) on category to jumlisha_app;
grant delete on category to jumlisha_app;
grant select, insert on variant to jumlisha_app;
-- The price changes only together with a new price_change row.
grant update (price, cost) on variant to jumlisha_app;
grant select, insert on unit to jumlisha_app;
grant select, insert, delete on barcode to jumlisha_app;
-- No update and no delete: price changes are only ever added.
grant select, insert on price_change to jumlisha_app;

-- Registering inserts the business as jumlisha_definer, which fires the trigger above.
grant select, insert on category to jumlisha_definer;

revoke execute on function business_add_default_category(), product_default_category(), variant_alone_check(),
  barcode_is_valid(text) from public;
grant execute on function barcode_is_valid(text) to jumlisha_app, jumlisha_definer;
