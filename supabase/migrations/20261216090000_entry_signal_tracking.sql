-- Persistent post-signal tracking for CryptoChart entry setups.
-- Existing events are deliberately marked complete: tracking starts only for new signals.
alter table public.entry_signal_events
  add column if not exists level numeric,
  add column if not exists level_lower numeric,
  add column if not exists level_upper numeric,
  add column if not exists invalidation_level numeric,
  add column if not exists room_min_percent numeric,
  add column if not exists protection_risk_percent numeric,
  add column if not exists tracking_status text not null default 'complete',
  add column if not exists tracking_started_at timestamptz,
  add column if not exists tracking_updated_at timestamptz,
  add column if not exists tracking_last_candle_time bigint,
  add column if not exists tracking_candles_count integer not null default 0,
  add column if not exists mae_percent numeric,
  add column if not exists mfe_percent numeric,
  add column if not exists max_favorable_price numeric,
  add column if not exists max_adverse_price numeric,
  add column if not exists first_retest_at timestamptz,
  add column if not exists retest_held boolean,
  add column if not exists tracking_error text,
  add column if not exists tracking_completed_at timestamptz;

create index if not exists entry_signal_events_tracking_idx
  on public.entry_signal_events (tracking_status, signal_time)
  where tracking_status = 'active';

comment on column public.entry_signal_events.mae_percent is
  'Maximum adverse excursion from entry, percent, calculated from closed 15m candles.';
comment on column public.entry_signal_events.mfe_percent is
  'Maximum favorable excursion from entry, percent, calculated from closed 15m candles.';
comment on column public.entry_signal_events.tracking_status is
  'active while collecting 15m candles for 24 hours after signal; complete when observation ends.';
