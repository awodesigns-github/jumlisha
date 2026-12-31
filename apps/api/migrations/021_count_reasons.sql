-- Figma 7.5: two more reasons for a count difference.
alter table count_reason drop constraint count_reason_reason_check;
alter table count_reason add constraint count_reason_reason_check
  check (reason in ('damaged', 'expired', 'stolen', 'used_in_shop', 'not_recorded', 'miscounted_before', 'unknown', 'other')) not valid;
alter table count_reason validate constraint count_reason_reason_check;
