-- A request may be counted for its address alone, before the server says whether a phone is in
-- use, and for its contact only once a code is really sent. A null side is neither checked nor counted.
create or replace function code_request_allow(p_to text, p_address inet, p_to_limit integer, p_address_limit integer, p_minutes integer)
  returns boolean
  language plpgsql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$
declare
  v_since timestamptz := now() - make_interval(mins => p_minutes);
begin
  -- Always in this order: the address, then the contact.
  if p_address is not null then perform pg_advisory_xact_lock(72153, hashtext(host(p_address))); end if;
  if p_to is not null then perform pg_advisory_xact_lock(72154, hashtext(p_to)); end if;
  if p_to is not null
     and (select count(*) from code_request where sent_to = p_to and created_at > v_since) >= p_to_limit then
    return false;
  end if;
  if p_address is not null
     and (select count(*) from code_request where address = p_address and created_at > v_since) >= p_address_limit then
    return false;
  end if;
  -- An empty contact never matches a real one.
  insert into code_request (sent_to, address) values (coalesce(p_to, ''), p_address);
  return true;
end $$;
