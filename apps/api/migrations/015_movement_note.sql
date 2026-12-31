-- Phase 4: a correction or damage by hand carries the reason the person wrote.
alter table stock_movement add column note text check (note <> '' and length(note) <= 200);
