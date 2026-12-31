-- Phase 5: Money control. Returns and swaps, cash in and out, counting and closing a shift,
-- business details for the slip, and removing a device.
--
-- Like sales, returns, refunds, cash movements, counts and closes are only ever added: jumlisha_app
-- may select and insert them, and never update or delete. A shift is never updated either: its
-- count and its close are rows of their own. References go through (business_id, id), so a row
-- can never point into another business.

-- ---- Approvals for a refund and for closing a shift ----
-- The target of a refund approval is the return, and of a close the shift.
alter table approval drop constraint approval_action_check;
alter table approval add constraint approval_action_check
  check (action in ('discount_above_limit', 'reference_used_before', 'refund', 'close_shift')) not valid;
alter table approval validate constraint approval_action_check;

-- ---- Returns ----
create table sale_return (
  id uuid primary key,
  business_id uuid not null references business,
  original_sale_id uuid not null,
  -- The till and shift the return was made on, which may differ from the sale's.
  till_id uuid not null,
  shift_id uuid not null,
  person_id uuid not null references person,
  reason text not null check (reason <> '' and length(reason) <= 200),
  -- What was really paid for what came back. Whole shillings.
  value integer not null check (value >= 0),
  -- The part of the value used to pay the swap sale; 0 when it is not a swap.
  swap_credit integer not null check (swap_credit >= 0 and swap_credit <= value),
  -- The swap sale arrives after the return, so this is not a foreign key; the sale points back.
  swap_sale_id uuid,
  flags text[] not null default '{}',
  device_id uuid not null,
  device_time timestamptz not null,
  created_at timestamptz not null default now(),
  unique (business_id, id),
  check ((swap_credit > 0) = (swap_sale_id is not null)),
  foreign key (business_id, original_sale_id) references sale (business_id, id),
  foreign key (business_id, till_id) references till (business_id, id),
  foreign key (business_id, shift_id) references shift (business_id, id)
);
create index on sale_return (business_id, original_sale_id);
create index on sale_return (business_id, shift_id);
create index on sale_return (business_id, device_time);

create table return_line (
  id uuid primary key,
  business_id uuid not null references business,
  return_id uuid not null,
  sale_line_id uuid not null,
  -- In the unit sold.
  quantity integer not null check (quantity > 0),
  base_quantity integer not null check (base_quantity > 0),
  goes_to text not null check (goes_to in ('shelf', 'damaged')),
  value integer not null check (value >= 0),
  created_at timestamptz not null default now(),
  unique (business_id, id),
  foreign key (business_id, return_id) references sale_return (business_id, id),
  foreign key (business_id, sale_line_id) references sale_line (business_id, id)
);
create index on return_line (business_id, return_id);
create index on return_line (business_id, sale_line_id);

-- Money going out for a return. Cash refunds lower the till's expected cash.
create table return_refund (
  id uuid primary key,
  business_id uuid not null references business,
  return_id uuid not null,
  method text not null check (method in ('cash', 'mobile_money', 'card', 'bank')),
  amount integer not null check (amount > 0),
  reference text check (reference <> '' and length(reference) <= 60),
  created_at timestamptz not null default now(),
  unique (business_id, id),
  foreign key (business_id, return_id) references sale_return (business_id, id),
  check (method <> 'cash' or reference is null)
);
create index on return_refund (business_id, return_id);

-- ---- The sale of a swap is paid in part from its return, once ----
alter table sale add column credit_return_id uuid;
alter table sale add column credit_amount integer not null default 0 check (credit_amount >= 0);
alter table sale add constraint sale_credit_return
  foreign key (business_id, credit_return_id) references sale_return (business_id, id);
alter table sale add constraint sale_credit_both check ((credit_amount > 0) = (credit_return_id is not null));
create unique index sale_credit_once on sale (business_id, credit_return_id) where credit_return_id is not null;
-- Today and the sales list read by the time the sale was made.
create index on sale (business_id, device_time);

-- ---- Cash in and out of a till ----
create table cash_movement (
  id uuid primary key,
  business_id uuid not null references business,
  shift_id uuid not null,
  direction text not null check (direction in ('in', 'out')),
  amount integer not null check (amount > 0),
  reason text not null check (reason <> '' and length(reason) <= 200),
  person_id uuid not null references person,
  flags text[] not null default '{}',
  device_id uuid not null,
  device_time timestamptz not null,
  created_at timestamptz not null default now(),
  unique (business_id, id),
  foreign key (business_id, shift_id) references shift (business_id, id)
);
create index on cash_movement (business_id, shift_id);

-- ---- Counting and closing a shift: one of each, never changed ----
create table shift_count (
  -- Made by the server.
  id uuid primary key,
  business_id uuid not null references business,
  shift_id uuid not null,
  by_note jsonb not null check (jsonb_typeof(by_note) = 'array'),
  counted integer not null check (counted >= 0),
  -- The server's expected cash when the count arrived. Never sent before this row exists.
  expected integer not null,
  -- What the device expected from its own records, when it said.
  device_expected integer,
  counted_by uuid not null references person,
  device_id uuid not null,
  device_time timestamptz not null,
  created_at timestamptz not null default now(),
  unique (business_id, id),
  unique (business_id, shift_id),
  foreign key (business_id, shift_id) references shift (business_id, id)
);

create table shift_close (
  id uuid primary key,
  business_id uuid not null references business,
  shift_id uuid not null,
  -- Worked out again by the server at the close.
  expected integer not null,
  counted integer not null check (counted >= 0),
  explanation text check (explanation <> '' and length(explanation) <= 500),
  closed_by uuid not null references person,
  flags text[] not null default '{}',
  device_id uuid not null,
  device_time timestamptz not null,
  created_at timestamptz not null default now(),
  unique (business_id, id),
  unique (business_id, shift_id),
  foreign key (business_id, shift_id) references shift (business_id, id),
  check (explanation is not null or counted = expected)
);

-- ---- Business details printed on the slip ----
alter table business add column phone text check (phone <> '' and length(phone) <= 20);
alter table business add column address text check (address <> '' and length(address) <= 200);
alter table business add column slip_footer text check (slip_footer <> '' and length(slip_footer) <= 200);
alter table business add constraint business_tin_length check (tin <> '' and length(tin) <= 20) not valid;
alter table business validate constraint business_tin_length;
grant update (name, phone, address, tin, slip_footer) on business to jumlisha_app;

-- ---- Removing a device ----
grant update (removed_at) on device to jumlisha_app;
grant select (id, person_id, device_id, business_id, last_seen_at, ended_at) on session to jumlisha_definer;
grant delete on device_key to jumlisha_definer;

-- When each device of the transaction's business was last seen there.
create function device_last_seen() returns table (device_id uuid, last_seen timestamptz)
  language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp
  as $$
begin
  if current_business() is null then
    raise exception 'no business in this transaction' using errcode = '42501';
  end if;
  return query select s.device_id, max(s.last_seen_at) from session s
    where s.business_id = current_business() group by s.device_id;
end $$;

-- Ends the device's sessions in the transaction's business, and the keys its people keep on it
-- for offline approvals. Only for a device the business has removed.
create function device_remove_access(p_device uuid) returns void
  language plpgsql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$
declare
  v_business uuid := current_business();
begin
  if v_business is null then
    raise exception 'no business in this transaction' using errcode = '42501';
  end if;
  if not exists (select from device d where d.business_id = v_business and d.id = p_device and d.removed_at is not null) then
    raise exception 'the device is not removed' using errcode = '42501';
  end if;
  update session set ended_at = now()
    where device_id = p_device and business_id = v_business and ended_at is null;
  delete from device_key k where k.device_id = p_device
    and k.person_id in (select m.person_id from membership m where m.business_id = v_business);
end $$;

alter function device_last_seen() owner to jumlisha_definer;
alter function device_remove_access(uuid) owner to jumlisha_definer;
revoke execute on function device_last_seen(), device_remove_access(uuid) from public;
grant execute on function device_last_seen(), device_remove_access(uuid) to jumlisha_app;

-- ---- The wall ----
alter table sale_return enable row level security;
alter table sale_return force row level security;
alter table return_line enable row level security;
alter table return_line force row level security;
alter table return_refund enable row level security;
alter table return_refund force row level security;
alter table cash_movement enable row level security;
alter table cash_movement force row level security;
alter table shift_count enable row level security;
alter table shift_count force row level security;
alter table shift_close enable row level security;
alter table shift_close force row level security;

create policy one_business on sale_return using (business_id = current_business());
create policy one_business on return_line using (business_id = current_business());
create policy one_business on return_refund using (business_id = current_business());
create policy one_business on cash_movement using (business_id = current_business());
create policy one_business on shift_count using (business_id = current_business());
create policy one_business on shift_close using (business_id = current_business());

-- Only ever added.
grant select, insert on sale_return, return_line, return_refund, cash_movement, shift_count, shift_close to jumlisha_app;
