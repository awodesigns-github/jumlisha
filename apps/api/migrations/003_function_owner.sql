-- The functions of 002 run as their owner. Until now that was the migration user, which only
-- works while it is a superuser. Here they move to jumlisha_definer: it cannot sign in, steps
-- around row-level security, and may touch only what those functions need.
do $$ begin
  if not exists (select from pg_roles where rolname = 'jumlisha_definer') then
    create role jumlisha_definer nologin nosuperuser bypassrls nocreatedb nocreaterole noinherit;
  end if;
end $$;
-- The migration user must belong to the role to hand functions to it.
grant jumlisha_definer to current_user;

grant usage on schema public to jumlisha_definer;
grant select, insert on person, business to jumlisha_definer;
grant insert on branch, till, role_setting to jumlisha_definer;
grant select, insert, update (roles, status, ends_at) on membership to jumlisha_definer;
grant select, update (used_at, used_by) on invitation to jumlisha_definer;
grant select, insert, update (last_seen_at, business_id, ended_at) on session to jumlisha_definer;
grant select, insert on person_device to jumlisha_definer;
grant select, insert, update (tries, checked_at, used_at) on sign_in_code to jumlisha_definer;
grant select, insert on sign_in_try to jumlisha_definer;

alter function sign_in_person(text) owner to jumlisha_definer;
alter function person_password_hash(uuid) owner to jumlisha_definer;
alter function person_profile(uuid) owner to jumlisha_definer;
alter function person_exists(text, text) owner to jumlisha_definer;
alter function create_person(uuid, text, text, text, text, text) owner to jumlisha_definer;
alter function create_business(uuid, uuid, text, text, text) owner to jumlisha_definer;
alter function person_businesses(uuid) owner to jumlisha_definer;
alter function session_start(uuid, bytea, uuid, uuid, uuid, integer) owner to jumlisha_definer;
alter function session_find(bytea) owner to jumlisha_definer;
alter function session_set_business(uuid, uuid) owner to jumlisha_definer;
alter function session_end(bytea) owner to jumlisha_definer;
alter function device_known(uuid, uuid) owner to jumlisha_definer;
alter function codes_sent_since(text, inet, timestamptz) owner to jumlisha_definer;
alter function code_create(uuid, text, text, bytea, jsonb, integer, inet) owner to jumlisha_definer;
alter function code_check(uuid, bytea, boolean, integer) owner to jumlisha_definer;
alter function sign_in_paused_until(text, uuid, inet, integer, integer, integer) owner to jumlisha_definer;
alter function sign_in_try_add(text, uuid, inet, boolean, integer, integer) owner to jumlisha_definer;
alter function invitation_find(bytea) owner to jumlisha_definer;
alter function invitation_accept(bytea, uuid) owner to jumlisha_definer;

-- An owner may always run its own functions. Only jumlisha_app is given them, as in 002.
revoke execute on all functions in schema public from public;
