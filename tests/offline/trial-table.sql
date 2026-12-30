-- Only for the offline trial. The real sale tables arrive in phase 3.
drop table if exists trial_sale;
create table trial_sale (
  id uuid not null,
  business_id uuid not null references business,
  till text not null,
  number integer not null,
  total bigint not null,
  device_time timestamptz not null,
  arrival bigint generated always as identity,
  primary key (business_id, id),
  unique (business_id, till, number)
);
alter table trial_sale enable row level security;
alter table trial_sale force row level security;
create policy one_business on trial_sale using (business_id = current_business());
grant select, insert on trial_sale to jumlisha_app;
