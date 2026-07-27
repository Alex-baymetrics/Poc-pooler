create table if not exists public.bench_items (
  id bigserial primary key,
  payload text not null,
  created_at timestamptz not null default now()
);

insert into public.bench_items (payload)
select 'seed-' || g from generate_series(1, 50) g
where not exists (select 1 from public.bench_items);
