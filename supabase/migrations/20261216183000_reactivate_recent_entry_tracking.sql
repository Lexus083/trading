-- Activate observation for recent signal rows that were inserted before the
-- browser-side upsert could set tracking_status='active'.
-- Older historical rows remain complete and are not tracked retroactively.
update public.entry_signal_events
set tracking_status = 'active',
    tracking_started_at = coalesce(tracking_started_at, signal_time),
    tracking_error = null,
    tracking_completed_at = null
where signal_time >= now() - interval '24 hours'
  and tracking_status = 'complete'
  and tracking_candles_count = 0
  and tracking_updated_at is null;
