-- A person removed from a business keeps no roles there (Joseph, 31 December 2026). Status already
-- stops them; an empty list makes sure nothing that reads roles alone can still give them a right.
-- The roles they had stay in the audit of their removal.
alter table membership drop constraint membership_roles_check;
alter table membership add constraint membership_roles_check check (
  (cardinality(roles) > 0 or status = 'removed')
  and roles <@ array['cashier', 'stock_keeper', 'manager', 'owner', 'onboarding_helper']
);
update membership set roles = '{}', ends_at = null where status = 'removed' and (cardinality(roles) > 0 or ends_at is not null);
