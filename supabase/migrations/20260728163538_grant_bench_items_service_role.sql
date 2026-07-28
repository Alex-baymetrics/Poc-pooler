-- The qc-supabase-client function (POC 2) hits bench_items through PostgREST
-- using the service_role key. This Supabase stack defaults new tables to NOT
-- auto-exposed (no implicit grants), so service_role needs explicit grants
-- even though it bypasses RLS.
grant select, insert, update, delete on public.bench_items to service_role;
grant usage, select on sequence public.bench_items_id_seq to service_role;
