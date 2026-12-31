-- Phase 4 fixes to 014.
-- import_undo keeps a category a count still names, so it reads counts too.
grant select on stock_count to jumlisha_definer;

-- A shelf check of a known item has no barcode, and barcode_is_valid(null) is false.
alter table shelf_check drop constraint shelf_check_barcode_check;
alter table shelf_check add constraint shelf_check_barcode_check check (barcode is null or barcode_is_valid(barcode)) not valid;
alter table shelf_check validate constraint shelf_check_barcode_check;
