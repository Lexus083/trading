-- Persist the full entry-card snapshot so active cards can be restored after refresh.
alter table public.entry_signal_events
  add column if not exists entry_snapshot jsonb;

create index if not exists entry_signal_events_active_cards_idx
  on public.entry_signal_events (user_id, signal_time desc)
  where scenario_status = 'active';

-- The browser restores only the signed-in user's own active signals.
drop policy if exists "Users can read their own entry signals" on public.entry_signal_events;
create policy "Users can read their own entry signals"
on public.entry_signal_events
for select
to authenticated
using (auth.uid() = user_id);

grant select on public.entry_signal_events to authenticated;
