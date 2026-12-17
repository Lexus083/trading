import "dotenv/config";
import { open, readFile, unlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
  console.error("Missing SUPABASE_URL or SERVICE_ROLE_KEY in .env");
  process.exit(1);
}

const REST_HEADERS = {
  apikey: SERVICE_ROLE_KEY,
  Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
  "Content-Type": "application/json",
};
const OBSERVATION_MS = 24 * 60 * 60 * 1000;
const LOCK_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), ".track-entry-signals-local.lock");

async function acquireLock() {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(LOCK_PATH, "wx");
      await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
      await handle.close();
      return true;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;

      let owner = null;
      try {
        owner = JSON.parse(await readFile(LOCK_PATH, "utf8"));
      } catch {}

      if (owner?.pid && Number.isInteger(Number(owner.pid))) {
        try {
          process.kill(Number(owner.pid), 0);
          return false;
        } catch (checkError) {
          if (checkError.code === "EPERM") return false;
          if (checkError.code !== "ESRCH") throw checkError;
        }
      }

      try {
        await unlink(LOCK_PATH);
      } catch (removeError) {
        if (removeError.code !== "ENOENT") throw removeError;
      }
    }
  }

  return false;
}

async function releaseLock() {
  try {
    const owner = JSON.parse(await readFile(LOCK_PATH, "utf8"));
    if (Number(owner.pid) === process.pid) await unlink(LOCK_PATH);
  } catch (error) {
    if (error.code !== "ENOENT") console.error("Could not release tracker lock:", error);
  }
}

const INTERVAL = "15m";
const MAX_CONCURRENCY = 6;

function pct(value) {
  return Number(value.toFixed(6));
}

async function readActiveEvents() {
  const url = new URL(`${SUPABASE_URL}/rest/v1/entry_signal_events`);
  url.search = new URLSearchParams({
    select: "id,symbol,side,entry_price,signal_time,created_at,tracking_started_at,level,level_lower,level_upper,invalidation_level,scenario_status,scenario_invalidated_at,scenario_invalidation_price,scenario_result_percent,tracking_last_candle_time,tracking_candles_count,mae_percent,mfe_percent,max_favorable_price,max_adverse_price,first_retest_at,retest_held",
    tracking_status: "eq.active",
    order: "signal_time.asc",
    limit: "500",
  }).toString();

  const response = await fetch(url, { headers: REST_HEADERS });
  if (!response.ok) {
    throw new Error(`Supabase read failed: HTTP ${response.status}: ${await response.text()}`);
  }
  return await response.json();
}

async function getClosedCandles(symbol, startTime, now) {
  const url = new URL("https://fapi.binance.com/fapi/v1/klines");
  url.searchParams.set("symbol", symbol);
  url.searchParams.set("interval", INTERVAL);
  url.searchParams.set("startTime", String(startTime));
  url.searchParams.set("endTime", String(now));
  url.searchParams.set("limit", "1000");

  const response = await fetch(url, { headers: { Accept: "application/json" } });
  if (!response.ok) {
    throw new Error(`Binance ${symbol}: HTTP ${response.status}: ${(await response.text()).slice(0, 500)}`);
  }

  const rows = await response.json();
  return rows
    .filter((row) => Number(row[6]) < now)
    .map((row) => ({
      openTime: Number(row[0]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
    }))
    .filter((c) => [c.openTime, c.high, c.low, c.close].every(Number.isFinite))
    .sort((a, b) => a.openTime - b.openTime);
}

async function patchEvent(id, values) {
  const url = new URL(`${SUPABASE_URL}/rest/v1/entry_signal_events`);
  url.searchParams.set("id", `eq.${id}`);
  const response = await fetch(url, {
    method: "PATCH",
    headers: { ...REST_HEADERS, Prefer: "return=minimal" },
    body: JSON.stringify(values),
  });
  if (!response.ok) {
    throw new Error(`Supabase update event ${id} failed: HTTP ${response.status}: ${await response.text()}`);
  }
}

function calculateEvent(event, candles, now) {
  const entry = Number(event.entry_price);
  const signalTime = new Date(event.signal_time).getTime();
  const createdAt = new Date(event.created_at || event.signal_time).getTime();
  const observationStart = createdAt;

  if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(signalTime) || !Number.isFinite(observationStart)) {
    return {
      tracking_status: "error",
      tracking_error: "Invalid entry price or signal time",
      tracking_updated_at: new Date(now).toISOString(),
    };
  }

  let mae = Number(event.mae_percent ?? 0);
  let mfe = Number(event.mfe_percent ?? 0);
  let maxFavorablePrice = event.max_favorable_price == null ? null : Number(event.max_favorable_price);
  let maxAdversePrice = event.max_adverse_price == null ? null : Number(event.max_adverse_price);
  let lastCandleTime = Number(event.tracking_last_candle_time) || null;
  let count = Number(event.tracking_candles_count || 0);
  let firstRetestAt = event.first_retest_at;
  let retestHeld = event.retest_held;
  let scenarioStatus = event.scenario_status || "active";
  let scenarioInvalidatedAt = event.scenario_invalidated_at;
  let scenarioInvalidationPrice = event.scenario_invalidation_price == null ? null : Number(event.scenario_invalidation_price);
  let scenarioResultPercent = event.scenario_result_percent == null ? null : Number(event.scenario_result_percent);

  const invalidationLevel = Number(event.invalidation_level);
  if (scenarioStatus === "active" && (!Number.isFinite(invalidationLevel) || invalidationLevel <= 0)) {
    scenarioStatus = "unavailable";
  }

  const level = Number(event.level);
  const lowerValue = Number(event.level_lower);
  const upperValue = Number(event.level_upper);
  const lower = Number.isFinite(lowerValue) ? lowerValue : level;
  const upper = Number.isFinite(upperValue) ? upperValue : level;
  const isLong = event.side === "LONG";

  for (const candle of candles) {
    if (lastCandleTime != null && candle.openTime <= lastCandleTime) continue;
    // Учитываем только свечи, открывшиеся не раньше фактического создания сигнала.\n    // Свеча, уже шедшая в момент создания записи, исключается целиком.\n    if (candle.openTime < Math.ceil(observationStart / (15 * 60 * 1000)) * (15 * 60 * 1000)) continue;

    // Отдельно фиксируем первое закрытие 15m за уровнем отмены сценария.
    // Это расчётная отмена по цене закрытия свечи, не подтверждение биржевого исполнения стопа.
    if (scenarioStatus === "active" && Number.isFinite(invalidationLevel) && invalidationLevel > 0) {
      const invalidated = isLong ? candle.close < invalidationLevel : candle.close > invalidationLevel;
      if (invalidated) {
        scenarioStatus = "invalidated";
        scenarioInvalidatedAt = new Date(candle.openTime + 15 * 60 * 1000).toISOString();
        scenarioInvalidationPrice = candle.close;
        scenarioResultPercent = pct(isLong
          ? (candle.close - entry) / entry * 100
          : (entry - candle.close) / entry * 100);
      }
    }

    const favorable = isLong
      ? (candle.high - entry) / entry * 100
      : (entry - candle.low) / entry * 100;
    const adverse = isLong
      ? (entry - candle.low) / entry * 100
      : (candle.high - entry) / entry * 100;

    if (favorable > mfe) {
      mfe = favorable;
      maxFavorablePrice = isLong ? candle.high : candle.low;
    }
    if (adverse > mae) {
      mae = adverse;
      maxAdversePrice = isLong ? candle.low : candle.high;
    }

    if (!firstRetestAt && Number.isFinite(lower) && Number.isFinite(upper) &&
        lower > 0 && candle.low <= upper && candle.high >= lower) {
      firstRetestAt = new Date(candle.openTime).toISOString();
    } else if (firstRetestAt && retestHeld !== true) {
      const held = isLong ? candle.close > upper : candle.close < lower;
      if (held) retestHeld = true;
    }

    lastCandleTime = candle.openTime;
    count++;
  }

  const patch = {
    tracking_started_at: event.tracking_started_at || new Date(observationStart).toISOString(),
    tracking_updated_at: new Date(now).toISOString(),
    tracking_last_candle_time: lastCandleTime,
    tracking_candles_count: count,
    mae_percent: pct(Math.max(0, mae)),
    mfe_percent: pct(Math.max(0, mfe)),
    max_favorable_price: maxFavorablePrice,
    max_adverse_price: maxAdversePrice,
    first_retest_at: firstRetestAt,
    retest_held: retestHeld,
    scenario_status: scenarioStatus,
    scenario_invalidated_at: scenarioInvalidatedAt,
    scenario_invalidation_price: scenarioInvalidationPrice,
    scenario_result_percent: scenarioResultPercent,
    tracking_error: null,
  };

  if (now - observationStart >= OBSERVATION_MS) {
    patch.tracking_status = "complete";
    patch.tracking_completed_at = new Date(now).toISOString();
  }

  return patch;
}

async function mapLimit(items, limit, worker) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      await worker(items[index]);
    }
  });
  await Promise.all(workers);
}

async function main() {
  const startedAt = new Date();
  const now = Date.now();
  console.log(`CryptoChart local signal tracker — ${startedAt.toISOString()}`);

  const events = await readActiveEvents();
  if (!events.length) {
    console.log("No active signals to track.");
    return;
  }

  const groups = new Map();
  for (const event of events) {
    const observationStart = new Date(event.created_at || event.signal_time).getTime();
    // Даже если прошло 24 часа, сначала загружаем и обрабатываем доступные
    // закрытые свечи. calculateEvent завершит наблюдение только после расчёта.
    const start = Number(event.tracking_last_candle_time) > 0
      ? Number(event.tracking_last_candle_time) + 1
      : Math.ceil(observationStart / (15 * 60 * 1000)) * (15 * 60 * 1000);
    const list = groups.get(event.symbol) || [];
    list.push({ event, start });
    groups.set(event.symbol, list);
  }

  let updated = 0;
  let failed = 0;
  let candlesProcessed = 0;

  await mapLimit([...groups.entries()], MAX_CONCURRENCY, async ([symbol, items]) => {
    try {
      const earliestStart = Math.min(...items.map((item) => item.start));
      const candles = await getClosedCandles(symbol, earliestStart, now);
      for (const { event } of items) {
        try {
          const observationStart = new Date(event.created_at || event.signal_time).getTime();
          const observationEnd = observationStart + OBSERVATION_MS;
          const eventCandles = candles.filter((c) =>
            c.openTime >= Math.ceil(observationStart / (15 * 60 * 1000)) * (15 * 60 * 1000) &&
            c.openTime < observationEnd &&
            (Number(event.tracking_last_candle_time) <= 0 ||
              c.openTime > Number(event.tracking_last_candle_time))
          );
          const patch = calculateEvent(event, eventCandles, now);
          await patchEvent(Number(event.id), patch);
          updated++;
          candlesProcessed += eventCandles.length;
          console.log(`Updated ${symbol} #${event.id}: +${eventCandles.length} candles, total ${patch.tracking_candles_count}`);
        } catch (error) {
          failed++;
          const message = String(error).slice(0, 1000);
          console.error(`Event ${symbol} #${event.id}: ${message}`);
          await patchEvent(Number(event.id), {
            tracking_updated_at: new Date(now).toISOString(),
            tracking_error: message,
          }).catch(() => {});
        }
      }
    } catch (error) {
      failed += items.length;
      const message = String(error).slice(0, 1000);
      console.error(`Symbol ${symbol}: ${message}`);
      for (const { event } of items) {
        await patchEvent(Number(event.id), {
          tracking_updated_at: new Date(now).toISOString(),
          tracking_error: message,
        }).catch(() => {});
      }
    }
  });

  console.log(JSON.stringify({
    selected: events.length,
    symbols: groups.size,
    updated,
    failed,
    candlesProcessed,
    durationMs: Date.now() - now,
  }, null, 2));
}

async function runWithLock() {
  const acquired = await acquireLock();
  if (!acquired) {
    console.log("Another tracker process is already running. Skipping this run.");
    return;
  }

  try {
    await main();
  } finally {
    await releaseLock();
  }
}

runWithLock().catch((error) => {
  console.error("Local tracker failed:", error);
  process.exitCode = 1;
});
