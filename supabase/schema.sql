-- Neden Ağlıyor: family sync. Run once in the Supabase SQL editor.
-- The table is closed to the public key (RLS on, no policies). Clients read and
-- write only through the two functions, and only rows of the family code they hold.

create table if not exists public.na_events (
  family_id  text not null check (char_length(family_id) between 18 and 64),
  id         text not null check (char_length(id) <= 40),
  type       text not null check (type in ('feed','sleep','wake','diaper','burp','cry','label','settings','del')),
  at         timestamptz not null,
  data       jsonb not null default '{}'::jsonb check (pg_column_size(data) < 16000),
  created_at timestamptz not null default clock_timestamp(),
  primary key (family_id, id)
);
create index if not exists na_events_family_created on public.na_events (family_id, created_at);
alter table public.na_events enable row level security;

create or replace function public.na_push(p_family text, p_events jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare n integer;
begin
  if p_family !~ '^[a-z0-9]{18,64}$' then raise exception 'bad family code'; end if;
  if jsonb_typeof(p_events) <> 'array' or jsonb_array_length(p_events) > 500 then raise exception 'bad batch'; end if;
  insert into na_events (family_id, id, type, at, data)
  select p_family, e->>'id', e->>'type', (e->>'at')::timestamptz, coalesce(e->'data', '{}'::jsonb)
  from jsonb_array_elements(p_events) as e
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end
$$;

create or replace function public.na_pull(p_family text, p_since timestamptz)
returns table (id text, type text, at timestamptz, data jsonb, created_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select e.id, e.type, e.at, e.data, e.created_at
  from na_events e
  where e.family_id = p_family and e.created_at > p_since
  order by e.created_at
  limit 1000;
$$;

revoke all on table public.na_events from anon, authenticated;
revoke all on function public.na_push(text, jsonb) from public;
revoke all on function public.na_pull(text, timestamptz) from public;
grant execute on function public.na_push(text, jsonb) to anon, authenticated;
grant execute on function public.na_pull(text, timestamptz) to anon, authenticated;
