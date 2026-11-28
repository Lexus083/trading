-- Run this SQL in Supabase SQL Editor.
create table if not exists public.chart_drawings (
  user_id uuid not null references auth.users(id) on delete cascade,
  symbol text not null,
  interval text not null,
  drawings jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, symbol, interval)
);

alter table public.chart_drawings enable row level security;

create policy "Users can read their own chart drawings"
on public.chart_drawings for select
to authenticated
using (auth.uid() = user_id);

create policy "Users can insert their own chart drawings"
on public.chart_drawings for insert
to authenticated
with check (auth.uid() = user_id);

create policy "Users can update their own chart drawings"
on public.chart_drawings for update
to authenticated
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

create policy "Users can delete their own chart drawings"
on public.chart_drawings for delete
to authenticated
using (auth.uid() = user_id);

create index if not exists chart_drawings_updated_at_idx
on public.chart_drawings(updated_at desc);
