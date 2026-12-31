-- What the owner sees about each device: the system it runs, and when it was made a till.
-- A device the business removed stays removed under its id; the person signs in again on it as a
-- new device (the app makes a new id), so it can be made a till again.
alter table device add column system text check (char_length(system) <= 80);
alter table device add column till_at timestamptz;
update device set till_at = created_at where till_id is not null and till_at is null;

grant update (system, till_at) on device to jumlisha_app;

-- The businesses that removed this device, for the person signed in on it, so the app can offer to
-- set it up again as a new device. It tells nothing about any other device.
create function device_removed_from(p_device uuid) returns setof uuid
  language sql stable security definer set search_path = pg_catalog, public, pg_temp
  as $$ select d.business_id from device d where d.id = p_device and d.removed_at is not null $$;

alter function device_removed_from(uuid) owner to jumlisha_definer;
revoke execute on function device_removed_from(uuid) from public;
grant execute on function device_removed_from(uuid) to jumlisha_app;
