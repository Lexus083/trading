-- Record scenario invalidation separately from the 24h MAE/MFE observation.
alter table public.entry_signal_events
  add column if not exists scenario_status text not null default 'active',
  add column if not exists scenario_invalidated_at timestamptz,
  add column if not exists scenario_invalidation_price numeric,
  add column if not exists scenario_result_percent numeric;

-- Existing events without a stored invalidation level cannot be evaluated reliably.
update public.entry_signal_events
set scenario_status = 'unavailable'
where invalidation_level is null
  and scenario_status = 'active';

alter table public.entry_signal_events
  drop constraint if exists entry_signal_events_scenario_status_check;

alter table public.entry_signal_events
  add constraint entry_signal_events_scenario_status_check
  check (scenario_status in ('active', 'invalidated', 'unavailable'));
