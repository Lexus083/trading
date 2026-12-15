-- CryptoChart: Telegram notifications for entry-point signals.
create table if not exists public.entry_signal_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  symbol text not null,
  side text not null check (side in ('LONG','SHORT')),
  signal_type text not null check (signal_type in ('confirmed','early_impulse')),
  formation text not null,
  entry_price numeric not null check (entry_price > 0),
  score integer not null check (score between 0 and 100),
  daily_direction text,
  hourly_direction text,
  reason text not null default '',
  signal_time timestamptz not null,
  status text not null default 'pending' check (status in ('pending','sent','failed')),
  error_message text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);

create unique index if not exists entry_signal_events_dedupe
on public.entry_signal_events (user_id, symbol, side, formation, signal_time);

alter table public.entry_signal_events enable row level security;

drop policy if exists "Users can add their own entry signals" on public.entry_signal_events;
create policy "Users can add their own entry signals"
on public.entry_signal_events for insert to authenticated
with check (auth.uid() = user_id);

grant insert on public.entry_signal_events to authenticated;
grant usage, select on sequence public.entry_signal_events_id_seq to authenticated;

-- New independent schedule. The old check-line-alerts job remains disabled.
select cron.schedule(
  'entry-point-telegram',
  '* * * * *',
  $job$
    select net.http_post(
      url := (
        select decrypted_secret from vault.decrypted_secrets where name = 'project_url'
      ) || '/functions/v1/entry-point-telegram',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-alert-secret', (
          select decrypted_secret from vault.decrypted_secrets where name = 'alerts_cron_secret'
        )
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 10000
    );
  $job$
);
