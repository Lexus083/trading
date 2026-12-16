// Supabase Edge Function: track-entry-signals
// Collects closed 15m candles for 24 hours after each saved signal.
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ALERTS_CRON_SECRET = Deno.env.get("ALERTS_CRON_SECRET")!;
const headers = {
  apikey: SERVICE_ROLE_KEY,
  Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
  "Content-Type": "application/json",
  Prefer: "return=minimal",
};
const OBSERVATION_MS = 24 * 60 * 60 * 1000;
const INTERVAL_MS = 15 * 60 * 1000;

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
async function patchEvent(id: number, values: Record<string, unknown>) {
  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/entry_signal_events?id=eq.${id}`,
    { method: "PATCH", headers, body: JSON.stringify(values) },
  );
  if (!response.ok) throw new Error(`Update event ${id}: ${await response.text()}`);
}
function pct(value: number) { return Number(value.toFixed(6)); }

Deno.serve(async (request) => {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY || !ALERTS_CRON_SECRET) {
    return json({ error: "Missing server secrets" }, 500);
  }
  if (request.headers.get("x-alert-secret") !== ALERTS_CRON_SECRET) {
    return json({ error: "Unauthorized" }, 401);
  }

  try {
    const response = await fetch(
      `${SUPABASE_URL}/rest/v1/entry_signal_events?select=id,symbol,side,entry_price,signal_time,level,level_lower,level_upper,tracking_last_candle_time,tracking_candles_count,mae_percent,mfe_percent,max_favorable_price,max_adverse_price,first_retest_at,retest_held&tracking_status=eq.active&order=signal_time.asc&limit=200`,
      { headers },
    );
    if (!response.ok) throw new Error(await response.text());
    const events = await response.json();
    let updated = 0, completed = 0, failed = 0, candlesProcessed = 0;
    const now = Date.now();

    for (const event of events) {
      try {
        const entry = Number(event.entry_price);
        const signalTime = new Date(event.signal_time).getTime();
        if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(signalTime)) {
          await patchEvent(Number(event.id), { tracking_status: "error", tracking_error: "Invalid entry price or signal time" });
          failed++; continue;
        }
        const age = now - signalTime;
        if (age >= OBSERVATION_MS) {
          await patchEvent(Number(event.id), {
            tracking_status: "complete", tracking_completed_at: new Date().toISOString(),
            tracking_updated_at: new Date().toISOString(), tracking_error: null,
          });
          completed++; continue;
        }

        const startTime = Number(event.tracking_last_candle_time) > 0
          ? Number(event.tracking_last_candle_time) + 1
          : signalTime;
        const url = new URL("https://fapi.binance.com/fapi/v1/klines");
        url.searchParams.set("symbol", event.symbol);
        url.searchParams.set("interval", "15m");
        url.searchParams.set("startTime", String(startTime));
        url.searchParams.set("endTime", String(now));
        url.searchParams.set("limit", "1000");
        const candlesResponse = await fetch(url.toString(), { headers: { "Accept": "application/json" } });
        if (!candlesResponse.ok) throw new Error(`Binance HTTP ${candlesResponse.status}: ${await candlesResponse.text()}`);
        const raw = await candlesResponse.json();
        const candles = raw.filter((row: unknown[]) => Number(row[6]) < now);
        let mae = Number(event.mae_percent ?? 0);
        let mfe = Number(event.mfe_percent ?? 0);
        let maxFavorablePrice = event.max_favorable_price == null ? null : Number(event.max_favorable_price);
        let maxAdversePrice = event.max_adverse_price == null ? null : Number(event.max_adverse_price);
        let lastCandleTime = Number(event.tracking_last_candle_time) || null;
        let count = Number(event.tracking_candles_count || 0);
        let firstRetestAt = event.first_retest_at;
        let retestHeld = event.retest_held;

        const level = Number(event.level);
        const lower = Number.isFinite(Number(event.level_lower)) ? Number(event.level_lower) : level;
        const upper = Number.isFinite(Number(event.level_upper)) ? Number(event.level_upper) : level;
        for (let i = 0; i < candles.length; i++) {
          const row = candles[i];
          const openTime = Number(row[0]);
          const high = Number(row[2]);
          const low = Number(row[3]);
          const close = Number(row[4]);
          if (![openTime, high, low, close].every(Number.isFinite)) continue;
          const isLong = event.side === "LONG";
          const favorable = isLong ? (high - entry) / entry * 100 : (entry - low) / entry * 100;
          const adverse = isLong ? (entry - low) / entry * 100 : (high - entry) / entry * 100;
          if (favorable > mfe) { mfe = favorable; maxFavorablePrice = isLong ? high : low; }
          if (adverse > mae) { mae = adverse; maxAdversePrice = isLong ? low : high; }

          if (!firstRetestAt && Number.isFinite(lower) && Number.isFinite(upper) && lower > 0 &&
              low <= upper && high >= lower) {
            firstRetestAt = new Date(openTime).toISOString();
          } else if (firstRetestAt && retestHeld !== true) {
            const held = isLong ? close > upper : close < lower;
            if (held) retestHeld = true;
          }
          lastCandleTime = openTime;
          count++;
        }

        const patch: Record<string, unknown> = {
          tracking_started_at: event.tracking_started_at || new Date(signalTime).toISOString(),
          tracking_updated_at: new Date().toISOString(),
          tracking_last_candle_time: lastCandleTime,
          tracking_candles_count: count,
          mae_percent: pct(Math.max(0, mae)),
          mfe_percent: pct(Math.max(0, mfe)),
          max_favorable_price: maxFavorablePrice,
          max_adverse_price: maxAdversePrice,
          first_retest_at: firstRetestAt,
          retest_held: retestHeld,
          tracking_error: null,
        };
        if (age >= OBSERVATION_MS) {
          patch.tracking_status = "complete";
          patch.tracking_completed_at = new Date().toISOString();
          completed++;
        }
        await patchEvent(Number(event.id), patch);
        updated++;
        candlesProcessed += candles.length;
      } catch (error) {
        console.error("Tracking event failed:", event.id, error);
        await patchEvent(Number(event.id), {
          tracking_updated_at: new Date().toISOString(),
          tracking_error: String(error).slice(0, 1000),
        }).catch(() => {});
        failed++;
      }
    }
    return json({ ok: true, selected: events.length, updated, completed, failed, candlesProcessed, observationHours: 24 });
  } catch (error) {
    console.error("track-entry-signals:", error);
    return json({ error: String(error) }, 500);
  }
});
