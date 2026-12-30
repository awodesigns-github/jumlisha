-- The server signs in as jumlisha_app. It owns nothing, so row-level security always applies to it.
do $$ begin
  if not exists (select from pg_roles where rolname = 'jumlisha_app') then
    create role jumlisha_app nologin nosuperuser nobypassrls nocreatedb nocreaterole;
  end if;
end $$;

-- The business of the current transaction. Empty means none, and then nothing is visible.
create function current_business() returns uuid
  language sql stable
  as $$ select nullif(current_setting('app.business_id', true), '')::uuid $$;

create table business (
  id uuid primary key,
  name text not null check (name <> ''),
  kind text not null,
  tin text,
  is_live boolean not null default false,
  created_at timestamptz not null default now()
);

create table person (
  id uuid primary key,
  full_name text not null check (full_name <> ''),
  phone text not null unique,
  email text unique,
  password_hash text,
  language text not null default 'en' check (language in ('en', 'sw')),
  created_at timestamptz not null default now()
);

create table membership (
  id uuid primary key,
  business_id uuid not null references business,
  person_id uuid not null references person,
  roles text[] not null check (
    cardinality(roles) > 0
    and roles <@ array['cashier', 'stock_keeper', 'manager', 'owner', 'onboarding_helper']
  ),
  status text not null default 'active' check (status in ('active', 'removed')),
  ends_at timestamptz,
  created_at timestamptz not null default now(),
  unique (business_id, person_id)
);
create index on membership (person_id);

create table product (
  id uuid primary key,
  business_id uuid not null references business,
  name text not null check (name <> ''),
  low_at integer check (low_at >= 0),
  is_counted boolean not null default true,
  base_unit text not null default 'piece' check (base_unit in ('piece', 'gram', 'millilitre')),
  tax_category text,
  status text not null default 'needs_price' check (status in ('ready', 'needs_price', 'not_found')),
  created_by uuid references person,
  device_id uuid,
  device_time timestamptz,
  created_at timestamptz not null default now()
);
create index on product (business_id);

alter table business enable row level security;
alter table business force row level security;
alter table person enable row level security;
alter table person force row level security;
alter table membership enable row level security;
alter table membership force row level security;
alter table product enable row level security;
alter table product force row level security;

create policy one_business on business using (id = current_business());
create policy one_business on membership using (business_id = current_business());
create policy one_business on product using (business_id = current_business());
-- A person can belong to several businesses. Each business sees only its own people.
create policy one_business on person using (
  exists (select from membership m where m.person_id = person.id and m.business_id = current_business())
);

-- Rights are added when a journey needs them. Registering and inviting arrive in phase 1.
-- password_hash is left out on purpose: no ordinary query may read it.
grant usage on schema public to jumlisha_app;
grant select on business, membership to jumlisha_app;
grant select (id, full_name, phone, email, language, created_at) on person to jumlisha_app;
grant select, insert, update on product to jumlisha_app;
