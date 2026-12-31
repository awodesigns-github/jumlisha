-- From the phase 5 security review. Every approval is bound to its amount: the sale's discount,
-- the payment whose reference was used before, the money going out of a return, or a closing
-- difference (counted − expected, so it may be below zero). Null on approvals made before this.
alter table approval add column amount integer;
