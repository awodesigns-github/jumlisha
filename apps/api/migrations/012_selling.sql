-- Phase 3: Selling. Tills, shifts, approvals, sales, their lines and payments, stock movements
-- and parked sales.
--
-- Sales, lines, payments, stock movements and approvals are only ever added: jumlisha_app may
-- select and insert them, and never update or delete. As in 007, a reference to another row always
-- goes through (business_id, id), so a row can never point into another business.

-- ---- Tills ----
alter table till add column name text check (name <> '' and length(name) <= 60);
alter table till add constraint till_business_id unique (business_id, id);
alter table branch add constraint branch_business_id unique (business_id, id);
-- One till for each device, and one device for each till.
create unique index device_one_till on device (business_id, till_id) where till_id is not null;

grant insert (id, business_id, branch_id, number, name), update (name) on till to jumlisha_app;
grant update (till_id, name) on device to jumlisha_app;

-- ---- Shifts: opened here, closed in phase 5 ----
create table shift (
  id uuid primary key,
  business_id uuid not null references business,
  till_id uuid not null,
  opened_by uuid not null references person,
  opening_cash integer not null check (opening_cash >= 0),
  -- Set when the person sending it no longer had the right, so the owner looks at it.
  flags text[] not null default '{}',
  device_id uuid,
  device_time timestamptz,
  created_at timestamptz not null default now(),
  unique (business_id, id),
  foreign key (business_id, till_id) references till (business_id, id)
);
create index on shift (business_id, till_id, created_at);

-- ---- Approvals ----
-- Online: added when the manager or owner signs, for one action on one sale. Offline: added with
-- the sale, as the device recorded it, and the sale is flagged for the owner.
create table approval (
  id uuid primary key,
  business_id uuid not null references business,
  action text not null check (action in ('discount_above_limit', 'reference_used_before')),
  -- The sale it is for.
  target_id uuid not null,
  asked_by uuid not null references person,
  approved_by uuid not null references person,
  method text not null check (method in ('online', 'offline')),
  device_id uuid,
  device_time timestamptz,
  created_at timestamptz not null default now(),
  unique (business_id, id)
);
create index on approval (business_id, target_id);

-- ---- Sales ----
create table sale (
  id uuid primary key,
  business_id uuid not null references business,
  till_id uuid not null,
  shift_id uuid not null,
  -- Counts up on each till. A sale is found by till and number.
  number integer not null check (number > 0),
  person_id uuid not null references person,
  status text not null default 'completed' check (status in ('completed', 'cancelled')),
  -- A practice sale never touches stock, money or reports.
  is_practice boolean not null default false,
  -- Whole shillings. subtotal is the lines before any discount.
  subtotal integer not null check (subtotal >= 0),
  sale_discount integer not null check (sale_discount >= 0),
  total integer not null check (total >= 0),
  change integer not null check (change >= 0),
  parked_sale_id uuid,
  -- What the owner should look at, such as an offline approval. Empty when nothing.
  flags text[] not null default '{}',
  device_id uuid not null,
  device_time timestamptz not null,
  created_at timestamptz not null default now(),
  unique (business_id, id),
  unique (business_id, till_id, number),
  foreign key (business_id, till_id) references till (business_id, id),
  foreign key (business_id, shift_id) references shift (business_id, id)
);
create index on sale (business_id, created_at);
create index on sale (business_id, shift_id);

create table sale_line (
  id uuid primary key,
  business_id uuid not null references business,
  sale_id uuid not null,
  position integer not null check (position >= 0),
  variant_id uuid not null,
  unit_id uuid,
  -- In the unit sold: pieces, cartons, or grams and millilitres for weighed items.
  quantity integer not null check (quantity > 0),
  -- The same in base units: a carton of 24 is 24.
  base_quantity integer not null check (base_quantity > 0),
  unit_price integer not null check (unit_price >= 0),
  priced_per integer not null check (priced_per in (1, 1000)),
  -- The line's own discount plus its share of the sale discount.
  discount integer not null check (discount >= 0),
  total integer not null check (total >= 0),
  tax_category text,
  tax_amount integer not null default 0 check (tax_amount >= 0),
  name_at_sale text not null check (name_at_sale <> ''),
  -- The variant's cost when it was sold, for the same amount as its price: per piece, or per
  -- kilogram or litre. Null when no cost was known.
  cost_at_sale integer check (cost_at_sale >= 0),
  created_at timestamptz not null default now(),
  unique (business_id, id),
  foreign key (business_id, sale_id) references sale (business_id, id),
  foreign key (business_id, variant_id) references variant (business_id, id),
  foreign key (business_id, variant_id, unit_id) references unit (business_id, variant_id, id)
);
create index on sale_line (business_id, sale_id);
create index on sale_line (business_id, variant_id);

create table payment (
  id uuid primary key,
  business_id uuid not null references business,
  sale_id uuid not null,
  method text not null check (method in ('cash', 'mobile_money', 'card', 'bank')),
  amount integer not null check (amount > 0),
  -- The number on the message or the card machine's slip, upper case without spaces.
  reference text check (reference <> '' and length(reference) <= 60),
  -- Mobile money that confirms itself is not in the MVP.
  verified boolean not null default false,
  created_at timestamptz not null default now(),
  unique (business_id, id),
  foreign key (business_id, sale_id) references sale (business_id, id),
  check (method <> 'cash' or reference is null)
);
create index on payment (business_id, sale_id);
create index on payment (business_id, reference) where reference is not null;

-- ---- Stock ----
-- Stock on hand is the sum of these. Base units: pieces, grams or millilitres.
create table stock_movement (
  id uuid primary key,
  business_id uuid not null references business,
  branch_id uuid not null,
  variant_id uuid not null,
  -- Taken away is below zero.
  quantity integer not null check (quantity <> 0),
  reason text not null check (reason in ('sale', 'return', 'delivery', 'count', 'damage', 'correction', 'import')),
  -- The row it came from, such as a sale line.
  source_id uuid,
  created_by uuid references person,
  device_id uuid,
  device_time timestamptz,
  created_at timestamptz not null default now(),
  unique (business_id, id),
  foreign key (business_id, branch_id) references branch (business_id, id),
  foreign key (business_id, variant_id) references variant (business_id, id)
);
create index on stock_movement (business_id, variant_id);

-- ---- Parked sales: kept on the device and sent for the record ----
create table parked_sale (
  id uuid primary key,
  business_id uuid not null references business,
  till_id uuid not null,
  name text not null check (name <> '' and length(name) <= 60),
  lines jsonb not null check (jsonb_typeof(lines) = 'array'),
  parked_by uuid not null references person,
  device_id uuid,
  device_time timestamptz,
  created_at timestamptz not null default now(),
  unique (business_id, id),
  foreign key (business_id, till_id) references till (business_id, id)
);

-- ---- The wall ----
alter table shift enable row level security;
alter table shift force row level security;
alter table approval enable row level security;
alter table approval force row level security;
alter table sale enable row level security;
alter table sale force row level security;
alter table sale_line enable row level security;
alter table sale_line force row level security;
alter table payment enable row level security;
alter table payment force row level security;
alter table stock_movement enable row level security;
alter table stock_movement force row level security;
alter table parked_sale enable row level security;
alter table parked_sale force row level security;

create policy one_business on shift using (business_id = current_business());
create policy one_business on approval using (business_id = current_business());
create policy one_business on sale using (business_id = current_business());
create policy one_business on sale_line using (business_id = current_business());
create policy one_business on payment using (business_id = current_business());
create policy one_business on stock_movement using (business_id = current_business());
create policy one_business on parked_sale using (business_id = current_business());

-- Only ever added. Closing a shift comes in phase 5, with its own narrow rights.
grant select, insert on shift, approval, sale, sale_line, payment, stock_movement, parked_sale to jumlisha_app;
