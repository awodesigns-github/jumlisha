-- Sign-in tries sent at the same moment were each checked before any was counted. Now a try is
-- reserved first, as a wrong one, in the same locked step that checks the pause. The server then
-- checks the password, and marks the try right only if it was. A burst gets five checks at most.

grant update (ok, paused_until) on sign_in_try to jumlisha_definer;

-- Returns the reserved try, or the end of the pause and no try.
create function sign_in_try_reserve(
  p_account text, p_device uuid, p_address inet,
  p_tries integer, p_pause_minutes integer,
  p_account_limit integer, p_address_limit integer, p_window_minutes integer
) returns table (try_id bigint, paused_until timestamptz)
  language plpgsql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$
declare
  v_until timestamptz;
  v_mark timestamptz;
  v_fails integer;
  v_id bigint;
begin
  -- One account, and one address, reserve one try at a time. Always in this order.
  perform pg_advisory_xact_lock(72151, hashtext(p_account));
  if p_address is not null then perform pg_advisory_xact_lock(72152, hashtext(host(p_address))); end if;

  v_until := sign_in_paused_until(p_account, p_device, p_address, p_account_limit, p_address_limit, p_window_minutes);
  if v_until is not null then return query select null::bigint, v_until; return; end if;

  -- Wrong tries count from the last right one, or the end of the last pause.
  select greatest(
    (select max(t.created_at) from sign_in_try t where t.account = p_account and t.device_id = p_device and t.ok),
    (select max(t.paused_until) from sign_in_try t where t.account = p_account and t.device_id = p_device and t.paused_until <= now())
  ) into v_mark;
  select count(*) + 1 into v_fails from sign_in_try t
  where t.account = p_account and t.device_id = p_device and not t.ok and (v_mark is null or t.created_at > v_mark);
  if v_fails >= p_tries then v_until := now() + make_interval(mins => p_pause_minutes); end if;

  insert into sign_in_try (account, device_id, address, ok, paused_until)
  values (p_account, p_device, p_address, false, v_until) returning id into v_id;
  return query select v_id, null::timestamptz;
end $$;

-- A reserved try whose password was right. It no longer counts as wrong, and starts no pause.
create function sign_in_try_right(p_try bigint) returns void
  language sql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$ update sign_in_try set ok = true, paused_until = null where id = p_try $$;

-- A session may take a business only where the person is active and the device is not removed.
create or replace function session_set_business(p_session uuid, p_business uuid) returns boolean
  language plpgsql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$
begin
  update session s set business_id = p_business
  where s.id = p_session and s.ended_at is null and s.expires_at > now()
    and exists (
      select from membership m where m.business_id = p_business and m.person_id = s.person_id
        and m.status = 'active' and (m.ends_at is null or m.ends_at > now())
    )
    and not exists (select from device d where d.business_id = p_business and d.id = s.device_id and d.removed_at is not null);
  return found;
end $$;

-- Now answers the business it kept, so the server never works in one the session did not get.
drop function session_start(uuid, bytea, uuid, uuid, uuid, integer);
create function session_start(p_id uuid, p_token_hash bytea, p_person uuid, p_device uuid, p_business uuid, p_days integer)
  returns uuid
  language plpgsql volatile security definer set search_path = pg_catalog, public, pg_temp
  as $$
begin
  if p_business is not null and (
    not exists (
      select from membership where business_id = p_business and person_id = p_person
        and status = 'active' and (ends_at is null or ends_at > now())
    )
    or exists (select from device where business_id = p_business and id = p_device and removed_at is not null)
  ) then
    p_business := null;
  end if;
  insert into session (id, token_hash, person_id, device_id, business_id, expires_at)
  values (p_id, p_token_hash, p_person, p_device, p_business, now() + make_interval(days => p_days));
  insert into person_device (person_id, device_id) values (p_person, p_device) on conflict do nothing;
  return p_business;
end $$;

grant select (id, business_id, removed_at) on device to jumlisha_definer;

alter function sign_in_try_reserve(text, uuid, inet, integer, integer, integer, integer, integer) owner to jumlisha_definer;
alter function sign_in_try_right(bigint) owner to jumlisha_definer;
alter function session_start(uuid, bytea, uuid, uuid, uuid, integer) owner to jumlisha_definer;
revoke execute on function session_start(uuid, bytea, uuid, uuid, uuid, integer) from public;
grant execute on function session_start(uuid, bytea, uuid, uuid, uuid, integer) to jumlisha_app;
revoke execute on function sign_in_try_reserve(text, uuid, inet, integer, integer, integer, integer, integer), sign_in_try_right(bigint) from public;
grant execute on function sign_in_try_reserve(text, uuid, inet, integer, integer, integer, integer, integer), sign_in_try_right(bigint) to jumlisha_app;
