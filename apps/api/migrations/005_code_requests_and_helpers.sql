-- Every request for a code is counted, also one answered phone_in_use, so registering cannot be
-- used to check phone numbers in bulk. The count and the check are one locked step.
create table code_request (
  id bigint generated always as identity primary key,
  sent_to text not null,
  address inet,
  created_at timestamptz not null default now()
);
create index on code_request (sent_to, created_at);
create index on code_request (address, created_at);
alter table code_request enable row level security;
alter table code_request force row level security;
grant select, insert on code_request to jumlisha_definer;

-- True and counted, or false when the contact or the address has asked too often in the window.
create function code_request_allow(p_to text, p_address inet, p_to_limit integer, p_address_limit integer, p_minutes integer)
  returns boolean
  language plpgsql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$
declare
  v_since timestamptz := now() - make_interval(mins => p_minutes);
begin
  -- Always in this order: the address, then the contact.
  if p_address is not null then perform pg_advisory_xact_lock(72153, hashtext(host(p_address))); end if;
  perform pg_advisory_xact_lock(72154, hashtext(p_to));
  if (select count(*) from code_request where sent_to = p_to and created_at > v_since) >= p_to_limit then return false; end if;
  if p_address is not null
     and (select count(*) from code_request where address = p_address and created_at > v_since) >= p_address_limit then
    return false;
  end if;
  insert into code_request (sent_to, address) values (p_to, p_address);
  return true;
end $$;
alter function code_request_allow(text, inet, integer, integer, integer) owner to jumlisha_definer;
revoke execute on function code_request_allow(text, inet, integer, integer, integer) from public;
grant execute on function code_request_allow(text, inet, integer, integer, integer) to jumlisha_app;

-- An onboarding helper always has an end. Older rows are left alone, new ones are checked.
alter table membership add constraint helper_has_end
  check (not ('onboarding_helper' = any(roles)) or ends_at is not null) not valid;
alter table invitation add constraint helper_has_end
  check (not ('onboarding_helper' = any(roles)) or ends_at is not null) not valid;
grant update (ends_at) on membership, invitation to jumlisha_app;
