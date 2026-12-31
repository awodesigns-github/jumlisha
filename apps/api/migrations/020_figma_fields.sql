-- Phase 5: the fields drawn in Figma (Joseph, 31 December 2026). All added, none changed after.

-- ---- The mobile money network, and why a discount was given ----
-- Null on sales made before, and on sales still waiting on devices that do not send them yet.
alter table payment add column provider text
  check (provider in ('mpesa', 'mixx', 'airtel_money', 'halopesa', 'other'));
alter table payment add constraint payment_provider_mobile check (provider is null or method = 'mobile_money');
alter table sale add column discount_reason text
  check (discount_reason in ('regular_customer', 'damaged_item', 'bulk', 'price_match', 'other'));
alter table sale add column discount_note text check (discount_note <> '' and length(discount_note) <= 200);
alter table sale add constraint sale_discount_note check (discount_reason = 'other' or discount_note is null);

-- ---- Why a count found a difference, asked only after it was accepted ----
create table count_reason (
  id uuid primary key,
  business_id uuid not null references business,
  count_line_id uuid not null,
  reason text not null check (reason in ('damaged', 'expired', 'stolen', 'not_recorded', 'miscounted_before', 'other')),
  note text check (note <> '' and length(note) <= 200),
  given_by uuid not null references person,
  device_id uuid,
  created_at timestamptz not null default now(),
  unique (business_id, id),
  -- Once for each line.
  unique (business_id, count_line_id),
  foreign key (business_id, count_line_id) references count_line (business_id, id),
  check (reason <> 'other' or note is not null)
);

-- ---- "Mark as seen" and "Mark as checked" on Needs your attention ----
create table attention_seen (
  id uuid primary key,
  business_id uuid not null references business,
  -- The attention item's id, such as own_refund:<return id>.
  item_id text not null check (item_id ~ '^[a-z_]+:[0-9a-f-]{36}$'),
  seen_by uuid not null references person,
  device_id uuid,
  created_at timestamptz not null default now(),
  unique (business_id, id),
  unique (business_id, item_id)
);

alter table count_reason enable row level security;
alter table count_reason force row level security;
alter table attention_seen enable row level security;
alter table attention_seen force row level security;
create policy one_business on count_reason using (business_id = current_business());
create policy one_business on attention_seen using (business_id = current_business());
-- Only ever added.
grant select, insert on count_reason, attention_seen to jumlisha_app;
