import "dotenv/config";
import { createClient } from "@supabase/supabase-js";

// ============================================================
// CryptoChart — Telegram alerts
// Manual drawings + automatic trendlines + support/resistance
// ============================================================

const SUPABASE_URL = process.env.SUPABASE_URL!;
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY!;
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN!;
const ALERTS_CRON_SECRET = process.env.ALERTS_CRON_SECRET ?? "";

type RunMode = "DRY_RUN" | "BASELINE_ONLY" | "LIVE";

// Пока оставляем безопасный тестовый режим.
const RUN_MODE: RunMode = "DRY_RUN";

// Все режимы, кроме LIVE, блокируют отправку сообщений.
const DRY_RUN = ["DRY_RUN", "BASELINE_ONLY"].includes(RUN_MODE);

const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

const VALID_INTERVALS = ["1m", "5m", "15m", "1h", "4h", "1d"];

// ============================================================
// AUTOMATIC TREND CONFIG
// ============================================================

const AUTO_TREND_CONFIG = {
  enabled: true,
  interval: "15m",

  minLength: 200,
  maxLength: 2000,

  pivotLeft: 2,
  pivotRight: 2,

  minDistance: 24,
  minMovePercent: 0.3,
  minMovePercentPer24h: 0.25,
  minTouches: 3,
  localAscendingMinTouches: 2,
  primaryMinDistance: 96,
  primaryMinTouches: 5,
  touchTolerancePercent: 0.15,
  breakoutPercent: 0.75,

  maxCandidates: 60,
  historyLimit: 2500,
};

// ============================================================
// SUPPORT / RESISTANCE CONFIG
// ============================================================

const SUPPORT_RESISTANCE_CONFIG = {
  enabled: true,

  sourceInterval: "1h",

  pivotLeft: 2,
  pivotRight: 2,

  clusterPercent: 0.25,
  zoneHalfWidthPercent: 0.12,

  minTouches: 2,
  maxZonesPerSide: 3,

  historyLimit: 1000,
};

// ============================================================
// TYPES
// ============================================================

type DrawingPoint = {
  time: number;
  price: number;
};

type Drawing = {
  id: string;
  type: "horizontal" | "trend" | "ray";
  points: DrawingPoint[];
  interval?: string | null;
};

type Candle = {
  openTime: number;
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

type SwingPoint = {
  index: number;
  time: number;
  price: number;
};

type Trend = {
  first: SwingPoint;
  second: SwingPoint;
  touches: number;
  breakout?: {
    index: number;
    time: number;
    candleClose: number;
    trendlinePrice: number;
    direction: "above" | "below";
  };
};

type PriceZone = {
  center: number;
  lower: number;
  upper: number;
  touches: number;
};

type DrawingRow = {
  user_id: string;
  symbol: string;
  interval: string;
  drawings: Drawing[] | string;
};

type TelegramConnection = {
  user_id: string;
  chat_id: string;
};

type AlertDirection = "above" | "below";

type AlertStats = {
  checked: number;
  sent: number;
  skipped: number;
  diagnostics: unknown[];
};

type AutoStats = {
  checked: number;
  sent: number;
  skipped: number;
  diagnostics: unknown[];
};

// ============================================================
// RESPONSE
// ============================================================

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// ============================================================
// DRAWINGS
// ============================================================

function parseDrawings(value: Drawing[] | string): Drawing[] {
  try {
    const parsed = typeof value === "string"
      ? JSON.parse(value)
      : value;

    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function validDrawing(drawing: Drawing): boolean {
  if (!drawing || typeof drawing !== "object") return false;

  if (!["horizontal", "trend", "ray"].includes(drawing.type)) {
    return false;
  }

  if (!drawing.id || !Array.isArray(drawing.points)) {
    return false;
  }

  if (
    drawing.type === "horizontal" &&
    drawing.points.length < 1
  ) {
    return false;
  }

  if (
    drawing.type !== "horizontal" &&
    drawing.points.length !== 2
  ) {
    return false;
  }

  return drawing.points.every((p) =>
    Number.isFinite(Number(p.time)) &&
    Number.isFinite(Number(p.price))
  );
}

// ============================================================
// MANUAL LINE PRICE
// ============================================================

function getLinePrice(
  drawing: Drawing,
  timeSeconds: number,
): number | null {
  const points = drawing.points;

  if (drawing.type === "horizontal") {
    return Number(points[0].price);
  }

  const p1 = points[0];
  const p2 = points[1];

  const t1 = Number(p1.time);
  const t2 = Number(p2.time);

  const price1 = Number(p1.price);
  const price2 = Number(p2.price);

  if (t1 === t2) return null;

  if (drawing.type === "trend") {
    const minTime = Math.min(t1, t2);
    const maxTime = Math.max(t1, t2);

    if (timeSeconds < minTime || timeSeconds > maxTime) {
      return null;
    }
  }

  if (drawing.type === "ray") {
    if (t2 > t1 && timeSeconds < t2) return null;
    if (t2 < t1 && timeSeconds > t2) return null;
  }

  const ratio = (timeSeconds - t1) / (t2 - t1);

  return price1 + ratio * (price2 - price1);
}

// ============================================================
// CANDLES
// ============================================================

function parseCandles(
  raw: unknown[][],
  now: number,
): Candle[] {
  return raw
    .map((k) => ({
      openTime: Number(k[0]),
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4]),
      volume: Number(k[5]),
      closeTime: Number(k[6]),
    }))
    .filter((c) =>
      Number.isFinite(c.openTime) &&
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close) &&
      Number.isFinite(c.volume) &&
      Number.isFinite(c.closeTime) &&
      c.closeTime < now
    )
    .sort((a, b) => a.openTime - b.openTime);
}

// Получаем последние N закрытых свечей.
// Binance запрашивается порциями по 1000 свечей.

async function getCandles(
  symbol: string,
  interval: string,
  requestedLimit = 1000,
): Promise<Candle[]> {
  const result = new Map<number, Candle>();

  let endTime: number | null = null;

  while (result.size < requestedLimit) {
    const remaining = requestedLimit - result.size;
    const pageLimit = Math.min(1000, remaining);

    const url = new URL(
      "https://fapi.binance.com/fapi/v1/klines",
    );

    url.searchParams.set("symbol", symbol);
    url.searchParams.set("interval", interval);
    url.searchParams.set("limit", String(pageLimit));

    if (endTime !== null) {
      url.searchParams.set("endTime", String(endTime));
    }

    const response = await fetch(url);

    if (!response.ok) {
      const errorBody = await response.text();

      throw new Error(
        `Binance ${symbol} ${interval}: HTTP ${response.status}: ${errorBody.slice(0, 300)}`,
      );
    }

    const raw = await response.json() as unknown[][];

    if (!raw.length) break;

    const parsed = parseCandles(raw, Date.now());

    for (const candle of parsed) {
      result.set(candle.openTime, candle);
    }

    const oldestOpenTime = Number(raw[0][0]);

    if (
      !Number.isFinite(oldestOpenTime) ||
      oldestOpenTime <= 0 ||
      raw.length < pageLimit
    ) {
      break;
    }

    endTime = oldestOpenTime - 1;
  }

  return [...result.values()]
    .sort((a, b) => a.openTime - b.openTime)
    .slice(-requestedLimit);
}

// ============================================================
// CANDLE CACHE
// ============================================================

async function getCachedCandles(
  symbol: string,
  interval: string,
  limit: number,
  cache: Map<string, Candle[]>,
): Promise<Candle[]> {
  const cacheKey = `${symbol}:${interval}:${limit}`;

  const cached = cache.get(cacheKey);

  if (cached) return cached;

  const candles = await getCandles(
    symbol,
    interval,
    limit,
  );

  cache.set(cacheKey, candles);

  return candles;
}

// ============================================================
// SUPABASE PAGINATION
// ============================================================

async function getAllRows<T>(
  table: string,
  query: string,
): Promise<T[]> {
  const result: T[] = [];
  const pageSize = 1000;

  for (
    let offset = 0;
    ;
    offset += pageSize
  ) {
    const url = new URL(
      `${SUPABASE_URL}/rest/v1/${table}`,
    );

    url.search = `${query}&limit=${pageSize}&offset=${offset}`;

    const response = await fetch(url, {
      headers: {
        apikey: SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
      },
    });

    if (!response.ok) {
      throw new Error(
        `Supabase read ${table}: ${response.status} ${await response.text()}`,
      );
    }

    const rows = await response.json() as T[];

    result.push(...rows);

    if (rows.length < pageSize) break;
  }

  return result;
}

// ============================================================
// ALERT STATE
// ============================================================

async function getAlertState(
  userId: string,
  symbol: string,
  interval: string,
  drawingId: string,
): Promise<number | null> {
  const params = new URLSearchParams({
    select: "last_candle_open_time",
    user_id: `eq.${userId}`,
    symbol: `eq.${symbol}`,
    interval: `eq.${interval}`,
    drawing_id: `eq.${drawingId}`,
    limit: "1",
  });

  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/telegram_alert_state?${params}`,
    {
      headers: {
        apikey: SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
      },
    },
  );

  if (!response.ok) {
    throw new Error(
      `Read alert state: ${await response.text()}`,
    );
  }

  const rows = await response.json();

  if (!rows.length) return null;

  return Number(rows[0].last_candle_open_time);
}

async function saveAlertState(
  userId: string,
  symbol: string,
  interval: string,
  drawingId: string,
  candleOpenTime: number,
): Promise<void> {
if (RUN_MODE === "DRY_RUN") {
  console.log(
    `[DRY RUN] State not saved: ${symbol} ${interval} ${drawingId}`,
  );
  return;
}

  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/telegram_alert_state?on_conflict=user_id,symbol,interval,drawing_id`,
    {
      method: "POST",
      headers: {
        apikey: SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify({
        user_id: userId,
        symbol,
        interval,
        drawing_id: drawingId,
        last_candle_open_time: candleOpenTime,
        updated_at: new Date().toISOString(),
      }),
    },
  );

  if (!response.ok) {
    throw new Error(
      `Save alert state: ${await response.text()}`,
    );
  }
}

// ============================================================
// ALERT EVENTS
// ============================================================

async function getOrCreateEvent(
  userId: string,
  symbol: string,
  interval: string,
  drawingId: string,
  candleOpenTime: number,
  direction: AlertDirection,
): Promise<{ id: number; status: string }> {

  if (DRY_RUN) {
    throw new Error(
      "DRY_RUN protection: event creation is disabled",
    );
  }

  const query = new URLSearchParams({
    on_conflict:
      "user_id,symbol,interval,drawing_id,candle_open_time,direction",
  });

  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/telegram_alert_events?${query}`,
    {
      method: "POST",
      headers: {
        apikey: SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
        "Content-Type": "application/json",
        Prefer: "resolution=ignore-duplicates,return=representation",
      },
      body: JSON.stringify({
        user_id: userId,
        symbol,
        interval,
        drawing_id: drawingId,
        candle_open_time: candleOpenTime,
        direction,
        status: "pending",
      }),
    },
  );

  if (!response.ok) {
    throw new Error(
      `Create alert event: ${await response.text()}`,
    );
  }

  const inserted = await response.json();

  if (inserted.length) {
    return {
      id: Number(inserted[0].id),
      status: inserted[0].status,
    };
  }

  const params = new URLSearchParams({
    select: "id,status",
    user_id: `eq.${userId}`,
    symbol: `eq.${symbol}`,
    interval: `eq.${interval}`,
    drawing_id: `eq.${drawingId}`,
    candle_open_time: `eq.${candleOpenTime}`,
    direction: `eq.${direction}`,
    limit: "1",
  });

  const existingResponse = await fetch(
    `${SUPABASE_URL}/rest/v1/telegram_alert_events?${params}`,
    {
      headers: {
        apikey: SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
      },
    },
  );

  if (!existingResponse.ok) {
    throw new Error(
      `Read alert event: ${await existingResponse.text()}`,
    );
  }

  const existing = await existingResponse.json();

  if (!existing.length) {
    throw new Error(
      "Alert event not found after duplicate insert",
    );
  }

  return {
    id: Number(existing[0].id),
    status: existing[0].status,
  };
}

async function updateEventLineData(
  eventId: number,
  lineData: {
    type: "trend";
    color: string;
    points: Array<{ time: number; price: number }>;
  },
): Promise<void> {
  if (DRY_RUN) return;

  const params = new URLSearchParams({ id: `eq.${eventId}` });
  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/telegram_alert_events?${params}`,
    {
      method: "PATCH",
      headers: {
        apikey: SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ line_data: lineData }),
    },
  );

  if (!response.ok) {
    throw new Error(`Save alert trendline: ${await response.text()}`);
  }
}

async function updateEvent(
  eventId: number,
  status: "pending" | "sent" | "failed",
  errorMessage: string | null = null,
): Promise<void> {
  if (DRY_RUN) {
    console.log(
      `[DRY RUN] Event not updated: id=${eventId}, status=${status}`,
    );
    return;
  }

  const params = new URLSearchParams({
    id: `eq.${eventId}`,
  });

  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/telegram_alert_events?${params}`,
    {
      method: "PATCH",
      headers: {
        apikey: SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status,
        error_message: errorMessage,
        sent_at: status === "sent"
          ? new Date().toISOString()
          : null,
      }),
    },
  );

  if (!response.ok) {
    throw new Error(
      `Update event: ${await response.text()}`,
    );
  }
}

// ============================================================
// TELEGRAM
// ============================================================

function formatPrice(value: number): string {
  return Number(value.toPrecision(10)).toString();
}

async function sendTelegramText(
  chatId: string,
  message: string,
): Promise<void> {
  if (DRY_RUN) {
    console.log("================================");
    console.log("[DRY RUN] Telegram message NOT sent");
    console.log("Chat ID:", chatId);
    console.log("Message:", message);
    console.log("================================");
    return;
  }

  const response = await fetch(
    `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        chat_id: chatId,
        text: message,
      }),
    },
  );

  const result = await response.json();

  if (!response.ok || !result.ok) {
    throw new Error(
      `Telegram error: ${JSON.stringify(result)}`,
    );
  }
}

// Существующий формат уведомлений о ручных рисунках.

async function sendTelegram(
  chatId: string,
  symbol: string,
  interval: string,
  direction: AlertDirection,
  candle: Candle,
  linePrice: number,
  analysisCandles: Candle[] = [],
  chartCandles: Candle[] = [],
  drawing?: Drawing,
): Promise<void> {
  const directionText = direction === "above"
    ? "ПРОБИЛА ЛИНИЮ ВВЕРХ"
    : "ПРОБИЛА ЛИНИЮ ВНИЗ";

  const emoji = direction === "above" ? "🟢" : "🔴";

  const textMessage = [
    `${emoji} CryptoChart — уведомление`,
    "",
    `Пара: ${symbol}`,
    `Таймфрейм: ${interval}`,
    `Событие: ${directionText}`,
    "",
    `Цена закрытия: ${formatPrice(candle.close)}`,
    `Цена линии: ${formatPrice(linePrice)}`,
    "",
    `Свеча закрылась: ${new Date(candle.closeTime).toISOString()}`,
    "",
    buildTechnicalAnalysis(analysisCandles, candle.closeTime, candle.close),
  ].join("\n");

  const chartLine = drawing && drawing.type !== "horizontal"
    ? {
        point1Time: Number(drawing.points[0].time) * 1000,
        point1Price: Number(drawing.points[0].price),
        point2Time: Number(drawing.points[1].time) * 1000,
        point2Price: Number(drawing.points[1].price),
      }
    : undefined;
  const signalIndex = chartCandles.findIndex(
    (item) => item.openTime === candle.openTime,
  );
  const chartCandlesToSignal = signalIndex >= 0
    ? chartCandles.slice(0, signalIndex + 1)
    : chartCandles;

  await sendTelegramWithChartFallback(
    chatId,
    textMessage,
    symbol,
    interval,
    chartCandlesToSignal,
    chartLine,
    candle.close,
  );
}

// Новый формат автоматических сигналов.

async function sendAutomaticTelegram(
  chatId: string,
  symbol: string,
  interval: string,
  direction: AlertDirection,
  candle: Candle,
  levelPrice: number,
  signalName: string,
  deviationPercent?: number,
  analysisCandles: Candle[] = [],
  chartCandles?: Candle[],
  trend?: Trend,
  breakoutIndex?: number,
): Promise<void> {
  const emoji = direction === "above" ? "🟢" : "🔴";

  const directionText = direction === "above"
    ? "ПРОБОЙ ВВЕРХ"
    : "ПРОБОЙ ВНИЗ";

  const lines = [
    `${emoji} CryptoChart — автоматический сигнал`,
    "",
    `Пара: ${symbol}`,
    `Таймфрейм: ${interval}`,
    `Тип сигнала: ${signalName}`,
    `Событие: ${directionText}`,
    "",
    `Цена закрытия: ${formatPrice(candle.close)}`,
    `Граница уровня / цена линии: ${formatPrice(levelPrice)}`,
  ];

  if (deviationPercent !== undefined) {
    lines.push(
      `Отклонение: ${deviationPercent.toFixed(3)}%`,
    );
  }

  lines.push(
    "",
    `Свеча закрылась: ${new Date(candle.closeTime).toISOString()}`,
    "",
    buildTechnicalAnalysis(analysisCandles, candle.closeTime, candle.close),
  );

  const chartLine = trend && breakoutIndex !== undefined && chartCandles?.length
    ? {
        point1Time: chartCandles[trend.first.index].openTime,
        point1Price: trend.first.price,
        point2Time: chartCandles[trend.second.index].openTime,
        point2Price: trend.second.price,
      }
    : undefined;

  const chartCandlesToSignal = chartCandles && breakoutIndex !== undefined
    ? chartCandles.slice(0, breakoutIndex + 1)
    : chartCandles;

  await sendTelegramWithChartFallback(
    chatId,
    lines.join("\n"),
    symbol,
    interval,
    chartCandlesToSignal,
    chartLine,
    candle.close,
  );
}

// ============================================================
// MANUAL DRAWING PROCESSOR
// ============================================================

async function processDrawing(
  row: DrawingRow,
  drawing: Drawing,
  chatId: string | undefined,
  candleCache: Map<string, Candle[]>,
  stats: AlertStats,
): Promise<void> {
  const userId = row.user_id;
  const symbol = row.symbol;
  const interval = drawing.interval!;

  const state = await getAlertState(
    userId,
    symbol,
    interval,
    drawing.id,
  );

  const candles = await getCachedCandles(
    symbol,
    interval,
    1000,
    candleCache,
  );

  if (!candles.length) return;
  // ============================================================
  // BASELINE ONLY — MANUAL DRAWINGS
  // Обновляем состояние без поиска пробоев.
  // ============================================================

  if (RUN_MODE === "BASELINE_ONLY") {
    const latest = candles[candles.length - 1];

    await saveAlertState(
      userId,
      symbol,
      interval,
      drawing.id,
      latest.openTime,
    );

    console.log(
      `[BASELINE ONLY] Manual: ${symbol} ${interval} ` +
      `${drawing.id} -> ${new Date(latest.openTime).toISOString()}`,
    );

    return;
  }

  // In DRY_RUN, inspect only the latest closed candle
  // without changing the saved alert state.
  const effectiveState = DRY_RUN
    ? candles.length >= 2
      ? candles[candles.length - 2].openTime
      : null
    : state;

  if (effectiveState === null) {
    await saveAlertState(
      userId,
      symbol,
      interval,
      drawing.id,
      candles[candles.length - 1].openTime,
    );

    stats.skipped++;
    return;
  }

    if (effectiveState < candles[0].openTime) {
    await saveAlertState(
      userId,
      symbol,
      interval,
      drawing.id,
      candles[candles.length - 1].openTime,
    );

    stats.skipped++;
    return;
  }

  const stateIndex = candles.findIndex(
    (c) => c.openTime === effectiveState,
  );

  if (stateIndex === -1) {
    const latest = candles[candles.length - 1];

    if (latest.openTime > effectiveState) {
      await saveAlertState(
        userId,
        symbol,
        interval,
        drawing.id,
        latest.openTime,
      );
    }

    stats.skipped++;
    return;
  }

  for (
    let i = stateIndex + 1;
    i < candles.length;
    i++
  ) {
    const previous = candles[i - 1];
    const current = candles[i];

    const previousLine = getLinePrice(
      drawing,
      previous.closeTime / 1000,
    );

    const currentLine = getLinePrice(
      drawing,
      current.closeTime / 1000,
    );

    if (
      previousLine === null ||
      currentLine === null
    ) {
      await saveAlertState(
        userId,
        symbol,
        interval,
        drawing.id,
        current.openTime,
      );

      continue;
    }

    let direction: AlertDirection | null = null;

    if (
      previous.close <= previousLine &&
      current.close > currentLine
    ) {
      direction = "above";
    } else if (
      previous.close >= previousLine &&
      current.close < currentLine
    ) {
      direction = "below";
    }

    if (
      i >= Math.max(stateIndex + 1, candles.length - 5)
    ) {
      stats.diagnostics.push({
        symbol,
        interval,
        drawing_id: drawing.id,
        previous_close: previous.close,
        previous_line_price: previousLine,
        current_close: current.close,
        current_line_price: currentLine,
        detected_direction: direction,
      });
    }

    if (direction && chatId) {
      if (DRY_RUN) {
        const diagnostic = {
          mode: "DRY_RUN",
          type: "MANUAL",
          userId,
          symbol,
          interval,
          drawingId: drawing.id,
          direction,
          candleOpenTime: current.openTime,
          candleClose: current.close,
          linePrice: currentLine,
        };

        stats.diagnostics.push(diagnostic);

        console.log(
          "[DRY RUN] Manual signal detected:",
          JSON.stringify(diagnostic, null, 2),
        );
      } else {
        const event = await getOrCreateEvent(
          userId,
          symbol,
          interval,
          drawing.id,
          current.openTime,
          direction,
        );

        if (event.status !== "sent") {
          try {
            await updateEvent(event.id, "pending");

            const analysisCandles = interval === "1h"
              ? candles
              : await getCachedCandles(
                  symbol,
                  "1h",
                  SUPPORT_RESISTANCE_CONFIG.historyLimit,
                  candleCache,
                );

            await sendTelegram(
              chatId,
              symbol,
              interval,
              direction,
              current,
              currentLine,
              analysisCandles,
              candles,
              drawing,
            );

            await updateEvent(event.id, "sent");

            stats.sent++;
          } catch (error) {
            await updateEvent(
              event.id,
              "failed",
              String(error),
            );

            throw error;
          }
        }
      }
    }

    await saveAlertState(
      userId,
      symbol,
      interval,
      drawing.id,
      current.openTime,
    );

    stats.checked++;
  }
}

// ============================================================
// SWING POINTS
// ============================================================

function findSwingPoints(
  sourceCandles: Candle[],
  pivotLeft: number,
  pivotRight: number,
): {
  highs: SwingPoint[];
  lows: SwingPoint[];
} {
  const highs: SwingPoint[] = [];
  const lows: SwingPoint[] = [];

  for (
    let i = pivotLeft;
    i < sourceCandles.length - pivotRight;
    i++
  ) {
    const current = sourceCandles[i];

    let isHigh = true;
    let isLow = true;

    for (
      let j = i - pivotLeft;
      j <= i + pivotRight;
      j++
    ) {
      if (j === i) continue;

      if (sourceCandles[j].high >= current.high) {
        isHigh = false;
      }

      if (sourceCandles[j].low <= current.low) {
        isLow = false;
      }

      if (!isHigh && !isLow) break;
    }

    if (isHigh) {
      highs.push({
        index: i,
        time: current.openTime / 1000,
        price: current.high,
      });
    }

    if (isLow) {
      lows.push({
        index: i,
        time: current.openTime / 1000,
        price: current.low,
      });
    }
  }

  return { highs, lows };
}

// ============================================================
// VALIDATE AUTOMATIC TRENDLINE TOUCHES
// ============================================================


function validateTrendTouches(
  first: SwingPoint,
  second: SwingPoint,
  sourceCandles: Candle[],
  type: "high" | "low",
  minTouches: number = AUTO_TREND_CONFIG.minTouches,
): {
  valid: boolean;
  touches: number;
  broken: boolean;
  breakStage: "between_pivots" | "after_second" | null;
  breakout: {
    index: number;
    time: number;
    candleClose: number;
    trendlinePrice: number;
    direction: "above" | "below";
  } | null;
} {
  const distance = second.index - first.index;

  if (distance <= 0) {
    return {
      valid: false,
      touches: 0,
      broken: false,
      breakStage: null,
      breakout: null,
    };
  }

  const slope =
    (second.price - first.price) / distance;

  const tolerance =
    AUTO_TREND_CONFIG.touchTolerancePercent / 100;

  const breakoutTolerance =
    AUTO_TREND_CONFIG.breakoutPercent / 100;

  let touches = 2;
  let lastTouchIndex = second.index;

  // Проверяем участок между опорными точками.
  for (
    let i = first.index + 1;
    i < second.index;
    i++
  ) {
    const candle = sourceCandles[i];
    if (!candle) continue;

    const expectedPrice =
      first.price + slope * (i - first.index);

    if (
      !Number.isFinite(expectedPrice) ||
      expectedPrice <= 0
    ) {
      continue;
    }

    const broken =
      type === "high"
        ? candle.close >= expectedPrice * (1 + breakoutTolerance)
        : candle.close <= expectedPrice * (1 - breakoutTolerance);

    if (broken) {
      return {
        valid: false,
        touches,
        broken: true,
        breakStage: "between_pivots",
        breakout: null,
      };
    }
  }

  // Проверяем касания после второй опорной точки.
  for (
    let i = second.index + 1;
    i < sourceCandles.length;
    i++
  ) {
    const candle = sourceCandles[i];
    if (!candle) continue;

    const expectedPrice =
      first.price + slope * (i - first.index);

    if (
      !Number.isFinite(expectedPrice) ||
      expectedPrice <= 0
    ) {
      continue;
    }

    const broken =
      type === "high"
        ? candle.close >= expectedPrice * (1 + breakoutTolerance)
        : candle.close <= expectedPrice * (1 - breakoutTolerance);

    if (broken) {
      return {
        valid: false,
        touches,
        broken: true,
        breakStage: "after_second",
        breakout: {
          index: i,
          time: candle.openTime,
          candleClose: candle.close,
          trendlinePrice: expectedPrice,
          direction: type === "high" ? "above" : "below",
        },
      };
    }

    const touchPrice =
      type === "high" ? candle.high : candle.low;

    const deviation =
      Math.abs(touchPrice - expectedPrice) / expectedPrice;

    if (
      deviation <= tolerance &&
      i - lastTouchIndex >= 3
    ) {
      touches++;
      lastTouchIndex = i;
    }
  }

  return {
    valid: touches >= minTouches,
    touches,
    broken: false,
    breakStage: null,
    breakout: null,
  };
}


// ============================================================
// FIND AUTOMATIC TRENDLINES
// ============================================================


function findAutomaticTrend(
  highs: SwingPoint[],
  lows: SwingPoint[],
  sourceCandles: Candle[],
): {
  descending: Trend | null;
  ascending: Trend | null;
  brokenDescending: Trend | null;
  brokenAscending: Trend | null;
  descendingPrimary: Trend | null;
  descendingLocal: Trend | null;
  ascendingPrimary: Trend | null;
  ascendingLocal: Trend | null;
  descendingDebug: {
    pairsChecked: number;
    directionPassed: number;
    distancePassed: number;
    movementPassed: number;
    validationChecked: number;
    validationPassed: number;
    rejectedByTouches: number;
    rejectedByBreak: number;
    primaryPassed: number;
    primaryDistancePassed: number;
    primaryTouchesPassed: number;
    primaryValidationSamples: Array<{
      distance: number;
      touches: number;
      valid: boolean;
      broken: boolean;
      breakStage: "between_pivots" | "after_second" | null;
      firstPrice: number;
      secondPrice: number;
    }>;
    primaryTopTouchSamples: Array<{
      distance: number;
      touches: number;
      valid: boolean;
      broken: boolean;
      breakStage: "between_pivots" | "after_second" | null;
      firstPrice: number;
      secondPrice: number;
    }>;
    localPassed: number;
    validatedCandidates: Array<{
      distance: number;
      touches: number;
      firstPrice: number;
      secondPrice: number;
    }>;
    maxTouches: number;
    maxDistance: number;
  };
} {
  let descending: Trend | null = null;
  let ascending: Trend | null = null;
  let brokenDescending: Trend | null = null;
  let brokenAscending: Trend | null = null;

  let bestBrokenDescendingScore = -Infinity;
  let bestBrokenAscendingScore = -Infinity;

  let descendingPrimary: Trend | null = null;
  let descendingLocal: Trend | null = null;
  let ascendingPrimary: Trend | null = null;
  let ascendingLocal: Trend | null = null;

  let bestDescendingScore = -Infinity;
  let bestAscendingScore = -Infinity;

  const maxCandidates = AUTO_TREND_CONFIG.maxCandidates;

  const descendingPrimaryCandidates: Array<{
    trend: Trend;
    score: number;
  }> = [];

  const descendingLocalCandidates: Array<{
    trend: Trend;
    score: number;
  }> = [];
  const descendingDebug = {
    pairsChecked: 0,
    directionPassed: 0,
    distancePassed: 0,
    movementPassed: 0,
    validationChecked: 0,
    validationPassed: 0,
    rejectedByTouches: 0,
    rejectedByBreak: 0,
    primaryPassed: 0,
    primaryDistancePassed: 0,
    primaryTouchesPassed: 0,
    primaryValidationSamples: [] as Array<{
      distance: number;
      touches: number;
      valid: boolean;
      broken: boolean;
      breakStage: "between_pivots" | "after_second" | null;
      firstPrice: number;
      secondPrice: number;
    }>,
    primaryTopTouchSamples: [] as Array<{
      distance: number;
      touches: number;
      valid: boolean;
      broken: boolean;
      breakStage: "between_pivots" | "after_second" | null;
      firstPrice: number;
      secondPrice: number;
    }>,
    localPassed: 0,
    validatedCandidates: [] as Array<{
      distance: number;
      touches: number;
      firstPrice: number;
      secondPrice: number;
    }>,
    maxTouches: 0,
    maxDistance: 0,
  };
  const ascendingPrimaryCandidates: Array<{
    trend: Trend;
    score: number;
  }> = [];

  const ascendingLocalCandidates: Array<{
    trend: Trend;
    score: number;
  }> = [];

  // Проверка, являются ли две линии практически одинаковыми.
  function areDuplicateTrends(a: Trend, b: Trend): boolean {
    const sharedFirst =
      a.first.index === b.first.index;

    const sharedSecond =
      a.second.index === b.second.index;

    const aDistance =
      a.second.index - a.first.index;

    const bDistance =
      b.second.index - b.first.index;

    if (aDistance <= 0 || bDistance <= 0) {
      return false;
    }

    const slopeA =
      (a.second.price - a.first.price) / aDistance;

    const slopeB =
      (b.second.price - b.first.price) / bDistance;

    const slopeDifference =
      Math.abs(slopeA - slopeB) /
      Math.max(
        Math.abs(slopeA),
        Math.abs(slopeB),
        1e-12,
      );

    const overlapStart = Math.max(
      a.first.index,
      b.first.index,
    );

    const overlapEnd = Math.min(
      a.second.index,
      b.second.index,
    );

    const overlapLength = Math.max(
      0,
      overlapEnd - overlapStart,
    );

    const overlapRatio =
      overlapLength / Math.min(aDistance, bDistance);

    return (
      (sharedFirst || sharedSecond) &&
      slopeDifference <= 0.05 &&
      overlapRatio >= 0.8
    );
  }

  // Классификация линии по правилам сайта.
  function getTrendClass(
    distance: number,
    touches: number,
  ): "primary" | "local" {
    return (
      distance >= AUTO_TREND_CONFIG.primaryMinDistance &&
      touches >= AUTO_TREND_CONFIG.primaryMinTouches
    )
      ? "primary"
      : "local";
  }

  // ============================================================
  // DESCENDING — Lower Highs
  // ============================================================

  const recentHighs = highs.slice(-maxCandidates);

  for (
    let i = recentHighs.length - 1;
    i >= 1;
    i--
  ) {
      const second = recentHighs[i];

      for (let j = i - 1; j >= 0; j--) {
        const first = recentHighs[j];

        descendingDebug.pairsChecked++;

      const distance =
        second.index - first.index;

      if (
        distance < AUTO_TREND_CONFIG.minDistance ||
        distance > AUTO_TREND_CONFIG.maxLength
      ) {
        continue;
      }

      descendingDebug.distancePassed++;
      descendingDebug.maxDistance = Math.max(
        descendingDebug.maxDistance,
        distance,
      );

      if (second.price >= first.price) {
        continue;
      }

      descendingDebug.directionPassed++;

      const movePercent =
        ((first.price - second.price) / first.price) * 100;

      if (
        movePercent < AUTO_TREND_CONFIG.minMovePercent
      ) {
        continue;
      }

      const elapsedHours =
        (second.time - first.time) / 3600;

      if (
        !Number.isFinite(elapsedHours) ||
        elapsedHours <= 0
      ) {
        continue;
      }

      const movePercentPer24h =
        (movePercent * 24) / elapsedHours;

      if (
        movePercentPer24h <
        AUTO_TREND_CONFIG.minMovePercentPer24h
      ) {
        continue;
      }

      descendingDebug.movementPassed++;
      descendingDebug.validationChecked++;

      const validation = validateTrendTouches(
        first,
        second,
        sourceCandles,
        "high",
      );

      if (
        distance >= AUTO_TREND_CONFIG.primaryMinDistance &&
        descendingDebug.primaryValidationSamples.length < 20
      ) {
        descendingDebug.primaryValidationSamples.push({
          distance,
          touches: validation.touches,
          valid: validation.valid,
          broken: validation.broken,
          breakStage: validation.breakStage,
          firstPrice: first.price,
          secondPrice: second.price,
        });
      }

      if (distance >= AUTO_TREND_CONFIG.primaryMinDistance) {
        descendingDebug.primaryTopTouchSamples.push({
          distance,
          touches: validation.touches,
          valid: validation.valid,
          broken: validation.broken,
          breakStage: validation.breakStage,
          firstPrice: first.price,
          secondPrice: second.price,
        });
        descendingDebug.primaryTopTouchSamples.sort(
          (a, b) => b.touches - a.touches || b.distance - a.distance,
        );
        if (descendingDebug.primaryTopTouchSamples.length > 10) {
          descendingDebug.primaryTopTouchSamples.pop();
        }
      }

      descendingDebug.maxTouches = Math.max(
        descendingDebug.maxTouches,
        validation.touches,
      );

      if (!validation.valid) {
        if (validation.broken) {
          descendingDebug.rejectedByBreak++;

          // Как и сайт, сохраняем пробитую линию отдельно от активных.
          // Внутренний пробой между опорными точками исторической линией
          // не считается: для него breakout остаётся null.
          if (
            validation.breakStage === "after_second" &&
            validation.breakout &&
            validation.touches >= AUTO_TREND_CONFIG.minTouches
          ) {
            const brokenCandidate: Trend = {
              first,
              second,
              touches: validation.touches,
              breakout: validation.breakout,
            };
            const brokenScore =
              validation.touches * 10 +
              second.index / sourceCandles.length;

            if (brokenScore > bestBrokenDescendingScore) {
              bestBrokenDescendingScore = brokenScore;
              brokenDescending = brokenCandidate;
            }
          }
        } else {
          descendingDebug.rejectedByTouches++;
        }
        continue;
      }

      descendingDebug.validationPassed++;

      if (distance >= AUTO_TREND_CONFIG.primaryMinDistance) {
        descendingDebug.primaryDistancePassed++;
      }
      if (validation.touches >= AUTO_TREND_CONFIG.primaryMinTouches) {
        descendingDebug.primaryTouchesPassed++;
      }
      descendingDebug.validatedCandidates.push({
        distance,
        touches: validation.touches,
        firstPrice: first.price,
        secondPrice: second.price,
      });

      const recency =
        second.index / sourceCandles.length;

      const score =
        validation.touches * 10 + recency;

      const candidate: Trend = {
        first,
        second,
        touches: validation.touches,
      };

      if (score > bestDescendingScore) {
        bestDescendingScore = score;
        descending = candidate;
      }

      const trendClass = getTrendClass(
        distance,
        validation.touches,
      );

      if (trendClass === "primary") {
        descendingDebug.primaryPassed++;
        descendingPrimaryCandidates.push({
          trend: candidate,
          score,
        });
      } else {
        descendingDebug.localPassed++;
        descendingLocalCandidates.push({
          trend: candidate,
          score,
        });
      }
    }
  }

  // ============================================================
  // ASCENDING — Higher Lows
  // ============================================================

  const recentLows = lows.slice(-maxCandidates);

  for (
    let i = recentLows.length - 1;
    i >= 1;
    i--
  ) {
    const second = recentLows[i];

    for (let j = i - 1; j >= 0; j--) {
      const first = recentLows[j];

      const distance =
        second.index - first.index;

      if (
        distance < AUTO_TREND_CONFIG.minDistance ||
        distance > AUTO_TREND_CONFIG.maxLength
      ) {
        continue;
      }

      if (second.price <= first.price) {
        continue;
      }

      const movePercent =
        ((second.price - first.price) / first.price) * 100;

      if (
        movePercent < AUTO_TREND_CONFIG.minMovePercent
      ) {
        continue;
      }

      const elapsedHours =
        (second.time - first.time) / 3600;

      if (
        !Number.isFinite(elapsedHours) ||
        elapsedHours <= 0
      ) {
        continue;
      }

      const movePercentPer24h =
        (movePercent * 24) / elapsedHours;

      if (
        movePercentPer24h <
        AUTO_TREND_CONFIG.minMovePercentPer24h
      ) {
        continue;
      }

      const validation = validateTrendTouches(
        first,
        second,
        sourceCandles,
        "low",
        AUTO_TREND_CONFIG.localAscendingMinTouches,
      );

      if (!validation.valid) {
        if (
          validation.broken &&
          validation.breakStage === "after_second" &&
          validation.breakout &&
          validation.touches >= AUTO_TREND_CONFIG.minTouches
        ) {
          const brokenCandidate: Trend = {
            first,
            second,
            touches: validation.touches,
            breakout: validation.breakout,
          };
          const brokenScore =
            validation.touches * 10 +
            second.index / sourceCandles.length;

          if (brokenScore > bestBrokenAscendingScore) {
            bestBrokenAscendingScore = brokenScore;
            brokenAscending = brokenCandidate;
          }
        }
        continue;
      }

      const recency =
        second.index / sourceCandles.length;

      const score =
        validation.touches * 10 + recency;

      const candidate: Trend = {
        first,
        second,
        touches: validation.touches,
      };

      if (score > bestAscendingScore) {
        bestAscendingScore = score;
        ascending = candidate;
      }

      const trendClass = getTrendClass(
        distance,
        validation.touches,
      );

      if (trendClass === "primary") {
        ascendingPrimaryCandidates.push({
          trend: candidate,
          score,
        });
      } else {
        ascendingLocalCandidates.push({
          trend: candidate,
          score,
        });
      }
    }
  }

  // ============================================================
  // SELECT PRIMARY AND LOCAL TRENDS
  // ============================================================

  descendingPrimaryCandidates.sort(
    (a, b) => b.score - a.score,
  );

  descendingLocalCandidates.sort(
    (a, b) => b.score - a.score,
  );

  ascendingPrimaryCandidates.sort(
    (a, b) => b.score - a.score,
  );

  ascendingLocalCandidates.sort(
    (a, b) => b.score - a.score,
  );

  descendingPrimary =
    descendingPrimaryCandidates[0]?.trend ?? null;

  ascendingPrimary =
    ascendingPrimaryCandidates[0]?.trend ?? null;

  // Локальная линия не должна дублировать основную.
  descendingLocal =
    descendingLocalCandidates.find(
      (item) =>
        !descendingPrimary ||
        !areDuplicateTrends(
          item.trend,
          descendingPrimary,
        ),
    )?.trend ?? null;

  ascendingLocal =
    ascendingLocalCandidates.find(
      (item) =>
        !ascendingPrimary ||
        !areDuplicateTrends(
          item.trend,
          ascendingPrimary,
        ),
    )?.trend ?? null;

  return {
    descending,
    ascending,
    brokenDescending,
    brokenAscending,
    descendingPrimary,
    descendingLocal,
    ascendingPrimary,
    ascendingLocal,
    descendingDebug,
  };
}


// ============================================================
// SUPPORT / RESISTANCE ZONES
// ============================================================

function buildPriceZones(
  points: SwingPoint[],
  side: "support" | "resistance",
  currentPrice: number,
): PriceZone[] {
  if (
    !points.length ||
    !Number.isFinite(currentPrice) ||
    currentPrice <= 0
  ) {
    return [];
  }

  const sorted = [...points].sort(
    (a, b) => a.price - b.price,
  );

  const clusters: {
    total: number;
    count: number;
    points: SwingPoint[];
  }[] = [];

  sorted.forEach((point) => {
    let cluster = clusters.find((item) => {
      const average = item.total / item.count;

      const distance =
        Math.abs(point.price - average) / average * 100;

      return distance <=
        SUPPORT_RESISTANCE_CONFIG.clusterPercent;
    });

    if (!cluster) {
      cluster = {
        total: 0,
        count: 0,
        points: [],
      };

      clusters.push(cluster);
    }

    cluster.total += point.price;
    cluster.count++;
    cluster.points.push(point);
  });

  const zones = clusters
    .filter((cluster) =>
      cluster.count >= SUPPORT_RESISTANCE_CONFIG.minTouches
    )
    .map((cluster) => {
      const center = cluster.total / cluster.count;

      const halfWidth =
        center *
        SUPPORT_RESISTANCE_CONFIG.zoneHalfWidthPercent /
        100;

      return {
        center,
        lower: center - halfWidth,
        upper: center + halfWidth,
        touches: cluster.count,
      };
    });

  let filtered: PriceZone[];

  if (side === "support") {
    filtered = zones
      .filter((zone) => zone.center < currentPrice)
      .sort((a, b) => b.center - a.center);
  } else {
    filtered = zones
      .filter((zone) => zone.center > currentPrice)
      .sort((a, b) => a.center - b.center);
  }

  return filtered.slice(
    0,
    SUPPORT_RESISTANCE_CONFIG.maxZonesPerSide,
  );
}

function calculateSupportResistance(
  sourceCandles: Candle[],
  currentPrice: number,
): {
  supports: PriceZone[];
  resistances: PriceZone[];
} {
  if (
    sourceCandles.length < 20 ||
    !Number.isFinite(currentPrice)
  ) {
    return {
      supports: [],
      resistances: [],
    };
  }

  const { highs, lows } = findSwingPoints(
    sourceCandles,
    SUPPORT_RESISTANCE_CONFIG.pivotLeft,
    SUPPORT_RESISTANCE_CONFIG.pivotRight,
  );

  const supports = buildPriceZones(
    lows,
    "support",
    currentPrice,
  );

  const resistances = buildPriceZones(
    highs,
    "resistance",
    currentPrice,
  );

  return {
    supports,
    resistances,
  };
}


// ============================================================
// TELEGRAM CHART + SHORT TECHNICAL ANALYSIS
// ============================================================

type ChartTrendline = {
  point1Time: number;
  point1Price: number;
  point2Time: number;
  point2Price: number;
};

function compactVolume(value: number): string {
  if (!Number.isFinite(value)) return "н/д";
  if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (value >= 1e3) return `${(value / 1e3).toFixed(2)}K`;
  return value.toFixed(2);
}

function buildTechnicalAnalysis(
  sourceCandles: Candle[],
  referenceTime: number,
  referencePrice: number,
): string {
  const candles = sourceCandles
    .filter((c) => c.closeTime <= referenceTime)
    .slice(-SUPPORT_RESISTANCE_CONFIG.historyLimit);

  if (candles.length < 20) {
    return [
      "Краткий теханализ (1h):",
      "Недостаточно закрытых часовых свечей для оценки.",
    ].join("\n");
  }

  // Глобальная структура оценивается по всей доступной истории (до 1000 1h свечей),
  // текущая — по последним 60 закрытым 1h свечам.
  function detectStructureTrend(history: Candle[]): string {
    if (history.length < 20) return "недостаточно данных";

    const { highs, lows } = findSwingPoints(history, 2, 2);
    const lastHighs = highs.slice(-2);
    const lastLows = lows.slice(-2);

    if (lastHighs.length !== 2 || lastLows.length !== 2) {
      return "боковое / смешанное движение";
    }

    const higherHighs = lastHighs[1].price > lastHighs[0].price;
    const higherLows = lastLows[1].price > lastLows[0].price;
    const lowerHighs = lastHighs[1].price < lastHighs[0].price;
    const lowerLows = lastLows[1].price < lastLows[0].price;

    if (higherHighs && higherLows) return "восходящий";
    if (lowerHighs && lowerLows) return "нисходящий";
    return "боковой / смешанный";
  }

  const globalTrend = detectStructureTrend(candles);
  const currentTrend = detectStructureTrend(candles.slice(-60));

  const zones = calculateSupportResistance(candles, referencePrice);
  const supportText = zones.supports.length
    ? zones.supports.slice(0, 2).map((z) =>
        `${formatPrice(z.lower)}–${formatPrice(z.upper)}`
      ).join("; ")
    : "рядом не выявлена";

  const resistanceText = zones.resistances.length
    ? zones.resistances.slice(0, 2).map((z) =>
        `${formatPrice(z.lower)}–${formatPrice(z.upper)}`
      ).join("; ")
    : "рядом не выявлено";

  const latest = candles[candles.length - 1];
  const previousVolumes = candles.slice(-21, -1)
    .map((c) => c.volume)
    .filter((v) => Number.isFinite(v) && v > 0);
  let volumeText = `последняя 1h свеча: ${compactVolume(latest.volume)}`;

  if (previousVolumes.length >= 5 && latest.volume > 0) {
    const average = previousVolumes.reduce((sum, v) => sum + v, 0) /
      previousVolumes.length;
    const ratio = latest.volume / average;
    const comparison = ratio >= 1.2
      ? `выше среднего на ${((ratio - 1) * 100).toFixed(0)}%`
      : ratio <= 0.8
        ? `ниже среднего на ${((1 - ratio) * 100).toFixed(0)}%`
        : "около среднего";
    volumeText += `; ${comparison} за предыдущие ${previousVolumes.length} свечей`;
  }

  return [
    "Краткий теханализ (1h):",
    `Тренд (глобальный): ${globalTrend}`,
    `Тренд (текущий, последние 60 часов): ${currentTrend}`,
    `Поддержка: ${supportText}`,
    `Сопротивление: ${resistanceText}`,
    `Объём: ${volumeText}`,
  ].join("\n");
}

async function sendTelegramPhoto(
  chatId: string,
  caption: string,
  symbol: string,
  interval: string,
  sourceCandles: Candle[],
  trendline: ChartTrendline,
  breakoutPrice: number,
): Promise<void> {
  const candles = sourceCandles.slice(-64);
  if (candles.length < 5) {
    throw new Error("Not enough candles to render breakout chart");
  }

  const firstTime = trendline.point1Time;
  const secondTime = trendline.point2Time;
  if (firstTime === secondTime) {
    throw new Error("Invalid trendline timestamps");
  }

  const slope =
    (trendline.point2Price - trendline.point1Price) /
    (secondTime - firstTime);

  const priceAt = (time: number) =>
    trendline.point1Price + slope * (time - firstTime);

  const visibleStart = candles[0].openTime;
  const visibleEnd = candles[candles.length - 1].closeTime;
  const lineEndTime = Math.min(
    visibleEnd,
    Math.max(candles[candles.length - 1].openTime, trendline.point2Time),
  );
  const lineStartTime = Math.min(
    lineEndTime,
    Math.max(visibleStart, Math.min(firstTime, secondTime)),
  );

  const chartConfig = {
    type: "candlestick",
    data: {
      datasets: [
        {
          label: symbol,
          data: candles.map((c) => ({
            x: c.openTime,
            o: c.open,
            h: c.high,
            l: c.low,
            c: c.close,
          })),
          color: {
            up: "#16a34a",
            down: "#ef4444",
            unchanged: "#94a3b8",
          },
          borderColor: {
            up: "#16a34a",
            down: "#ef4444",
            unchanged: "#94a3b8",
          },
        },
        {
          type: "line",
          label: "Пробитая трендовая",
          data: [
            { x: lineStartTime, y: priceAt(lineStartTime) },
            { x: lineEndTime, y: priceAt(lineEndTime) },
          ],
          borderColor: "#f59e0b",
          borderWidth: 3,
          pointRadius: 0,
          fill: false,
        },
        {
          type: "scatter",
          label: "Свеча пробоя",
          data: [{ x: candles[candles.length - 1].openTime, y: breakoutPrice }],
          backgroundColor: "#38bdf8",
          borderColor: "#ffffff",
          borderWidth: 2,
          pointRadius: 7,
        },
      ],
    },
    options: {
      responsive: false,
      animation: false,
      parsing: false,
      plugins: {
        legend: {
          display: true,
          labels: { color: "#e5e7eb", font: { size: 13 } },
        },
        title: {
          display: true,
          text: `${symbol} · ${interval} · пробой трендовой линии`,
          color: "#f9fafb",
          font: { size: 20, weight: "bold" },
        },
      },
      scales: {
        x: {
          type: "timeseries",
          time: { unit: interval === "1d" ? "month" : "hour" },
          ticks: { color: "#cbd5e1", maxTicksLimit: 8 },
          grid: { color: "rgba(148,163,184,0.12)" },
        },
        y: {
          position: "right",
          grid: { color: "rgba(148,163,184,0.18)" },
          ticks: { color: "#cbd5e1" },
        },
      },
    },
  };

  const chartResponse = await fetch("https://quickchart.io/chart", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chart: chartConfig,
      width: 1200,
      height: 760,
      devicePixelRatio: 1,
      backgroundColor: "#0b1220",
      format: "png",
      version: "4",
    }),
  });

  if (!chartResponse.ok) {
    throw new Error(
      `QuickChart HTTP ${chartResponse.status}: ${(await chartResponse.text()).slice(0, 300)}`,
    );
  }

  const imageBytes = await chartResponse.arrayBuffer();
  const form = new FormData();
  form.append("chat_id", chatId);
  form.append(
    "photo",
    new Blob([imageBytes], { type: "image/png" }),
    `${symbol}-${interval}-breakout.png`,
  );
  form.append("caption", caption);

  const telegramResponse = await fetch(
    `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendPhoto`,
    { method: "POST", body: form },
  );

  const result = await telegramResponse.json();
  if (!telegramResponse.ok || !result.ok) {
    throw new Error(
      `Telegram sendPhoto error: ${JSON.stringify(result)}`,
    );
  }
}

async function sendTelegramWithChartFallback(
  chatId: string,
  message: string,
  symbol: string,
  interval: string,
  chartCandles?: Candle[],
  trendline?: ChartTrendline,
  breakoutPrice?: number,
): Promise<void> {
  if (chartCandles?.length && trendline && Number.isFinite(breakoutPrice)) {
    try {
      await sendTelegramPhoto(
        chatId,
        message,
        symbol,
        interval,
        chartCandles,
        trendline,
        Number(breakoutPrice),
      );
      return;
    } catch (error) {
      console.error(
        `Chart attachment failed for ${symbol}; sending text alert instead:`,
        error,
      );
    }
  }

  await sendTelegramText(chatId, message);
}

// ============================================================
// AUTOMATIC EVENT SENDER
// ============================================================

async function sendAutomaticEvent(
  userId: string,
  chatId: string,
  symbol: string,
  interval: string,
  drawingId: string,
  direction: AlertDirection,
  candle: Candle,
  levelPrice: number,
  signalName: string,
  stats: AutoStats,
  deviationPercent?: number,
  analysisCandles: Candle[] = [],
  chartCandles?: Candle[],
  trend?: Trend,
  breakoutIndex?: number,
): Promise<void> {
  if (DRY_RUN) {
    const diagnostic = {
      mode: "DRY_RUN",
      userId,
      symbol,
      interval,
      drawingId,
      direction,
      candleOpenTime: candle.openTime,
      candleClose: candle.close,
      levelPrice,
      signalName,
      deviationPercent,
    };

    stats.diagnostics.push(diagnostic);

    console.log(
      "[DRY RUN] Automatic signal detected:",
      JSON.stringify(diagnostic, null, 2),
    );

    return;
  }

  const event = await getOrCreateEvent(
    userId,
    symbol,
    interval,
    drawingId,
    candle.openTime,
    direction,
  );

  if (event.status === "sent") return;

  try {
    if (
      trend &&
      interval === AUTO_TREND_CONFIG.interval &&
      trend.first.time > 0 &&
      trend.second.time > 0
    ) {
      await updateEventLineData(event.id, {
        type: "trend",
        color: drawingId.startsWith("AUTO_TREND_DESCENDING")
          ? "#ef4444"
          : "#22c55e",
        points: [
          {
            time: Math.floor(trend.first.time),
            price: trend.first.price,
          },
          {
            time: Math.floor(trend.second.time),
            price: trend.second.price,
          },
        ],
      });
    }

    await updateEvent(event.id, "pending");

    await sendAutomaticTelegram(
      chatId,
      symbol,
      interval,
      direction,
      candle,
      levelPrice,
      signalName,
      deviationPercent,
      analysisCandles,
      chartCandles,
      trend,
      breakoutIndex,
    );

    await updateEvent(event.id, "sent");

    stats.sent++;
  } catch (error) {
    await updateEvent(
      event.id,
      "failed",
      String(error),
    );

    throw error;
  }
}

// ============================================================
// AUTOMATIC TREND PROCESSOR
// ============================================================


async function processAutomaticTrend(
  userId: string,
  symbol: string,
  chatId: string,
  type: "descending" | "ascending",
  candles: Candle[],
  analysisCandles: Candle[],
  stats: AutoStats,
): Promise<void> {
  if (!AUTO_TREND_CONFIG.enabled) return;

  if (candles.length < 30) {
    stats.skipped++;
    return;
  }

  const interval = AUTO_TREND_CONFIG.interval;

  // Общий идентификатор состояния обработки свечей.
  const stateDrawingId = type === "descending"
    ? "AUTO_TREND_DESCENDING"
    : "AUTO_TREND_ASCENDING";

  const state = await getAlertState(
    userId,
    symbol,
    interval,
    stateDrawingId,
  );

  const latest = candles[candles.length - 1];

  // DRY_RUN: проверяем только последнюю закрытую свечу.
  const effectiveState = DRY_RUN
    ? candles.length >= 2
      ? candles[candles.length - 2].openTime
      : null
    : state;

  // Первый запуск — только baseline.
  if (effectiveState === null) {
    await saveAlertState(
      userId,
      symbol,
      interval,
      stateDrawingId,
      latest.openTime,
    );

    stats.skipped++;
    return;
  }

  if (effectiveState < candles[0].openTime) {
    await saveAlertState(
      userId,
      symbol,
      interval,
      stateDrawingId,
      latest.openTime,
    );

    stats.skipped++;
    return;
  }

  const stateIndex = candles.findIndex(
    (c) => c.openTime === effectiveState,
  );

  if (stateIndex === -1) {
    if (
      state !== null &&
      latest.openTime > state
    ) {
      await saveAlertState(
        userId,
        symbol,
        interval,
        stateDrawingId,
        latest.openTime,
      );
    }

    stats.skipped++;
    return;
  }

  // Проверяем каждую новую закрытую свечу.
  for (
    let i = stateIndex + 1;
    i < candles.length;
    i++
  ) {
    const current = candles[i];

    // Для поиска линии используем только свечи,
    // закрывшиеся ДО проверяемой свечи.
    const sourceCandles = candles.slice(0, i);

    if (sourceCandles.length < 30) {
      await saveAlertState(
        userId,
        symbol,
        interval,
        stateDrawingId,
        current.openTime,
      );

      continue;
    }

    const { highs, lows } = findSwingPoints(
      sourceCandles,
      AUTO_TREND_CONFIG.pivotLeft,
      AUTO_TREND_CONFIG.pivotRight,
    );

    const trends = findAutomaticTrend(
      highs,
      lows,
      sourceCandles,
    );

    // Отдельно фиксируем исторические линии, которые сайт тоже
    // сохраняет после пробоя. Они не участвуют в поиске нового сигнала:
    // сигнал текущей закрытой свечи по-прежнему проверяется ниже
    // только относительно активных, ещё не пробитых линий.
    const historicalBrokenTrend = type === "descending"
      ? trends.brokenDescending
      : trends.brokenAscending;

    // Получаем обе линии нужного направления.
    const candidates: Array<{
      trend: Trend;
      lineClass: "primary" | "local";
      drawingId: string;
    }> = type === "descending"
      ? [
          {
            trend: trends.descendingPrimary,
            lineClass: "primary",
            drawingId: "AUTO_TREND_DESCENDING_PRIMARY",
          },
          {
            trend: trends.descendingLocal,
            lineClass: "local",
            drawingId: "AUTO_TREND_DESCENDING_LOCAL",
          },
        ].filter(
          (
            item,
          ): item is {
            trend: Trend;
            lineClass: "primary" | "local";
            drawingId: string;
          } => item.trend !== null,
        )
      : [
          {
            trend: trends.ascendingPrimary,
            lineClass: "primary",
            drawingId: "AUTO_TREND_ASCENDING_PRIMARY",
          },
          {
            trend: trends.ascendingLocal,
            lineClass: "local",
            drawingId: "AUTO_TREND_ASCENDING_LOCAL",
          },
        ].filter(
          (
            item,
          ): item is {
            trend: Trend;
            lineClass: "primary" | "local";
            drawingId: string;
          } => item.trend !== null,
        );

    const breakoutTolerance =
      AUTO_TREND_CONFIG.breakoutPercent / 100;

    // Проверяем каждую найденную линию отдельно.
    for (const candidate of candidates) {
      const trend = candidate.trend;

      let direction: AlertDirection | null = null;
      let expectedPrice = 0;
      let deviationPercent = 0;

      const distance =
        trend.second.index - trend.first.index;

      if (
        distance > 0 &&
        i > trend.second.index
      ) {
        const slope =
          (trend.second.price - trend.first.price) /
          distance;

        expectedPrice =
          trend.first.price +
          slope * (i - trend.first.index);

        if (
          Number.isFinite(expectedPrice) &&
          expectedPrice > 0
        ) {
          deviationPercent =
            ((current.close - expectedPrice) / expectedPrice) * 100;

          if (
            type === "descending" &&
            current.close >=
              expectedPrice * (1 + breakoutTolerance)
          ) {
            direction = "above";
          }

          if (
            type === "ascending" &&
            current.close <=
              expectedPrice * (1 - breakoutTolerance)
          ) {
            direction = "below";
          }
        }
      }

      // Диагностика последних свечей.
      if (
        i >= Math.max(
          stateIndex + 1,
          candles.length - 3,
        )
      ) {
        stats.diagnostics.push({
          symbol,
          interval,
          type,
          trend_class: candidate.lineClass,
          trend_id: candidate.drawingId,
          candle_open_time: current.openTime,
          candle_close: current.close,
          trend_found: true,
          first: trend.first,
          second: trend.second,
          expected_price: expectedPrice || null,
          deviation_percent: deviationPercent,
          detected_direction: direction,
        });
      }

      // Отправляем событие с отдельным ID линии.
      if (direction) {
        const signalName = type === "descending"
          ? candidate.lineClass === "primary"
            ? "Пробой основной нисходящей трендовой линии"
            : "Пробой локальной нисходящей трендовой линии"
          : candidate.lineClass === "primary"
            ? "Пробой основной восходящей трендовой линии"
            : "Пробой локальной восходящей трендовой линии";

        await sendAutomaticEvent(
          userId,
          chatId,
          symbol,
          interval,
          candidate.drawingId,
          direction,
          current,
          expectedPrice,
          signalName,
          stats,
          deviationPercent,
          analysisCandles,
          candles,
          trend,
          i,
        );
      }
    }

    // Если ни одной линии нет, тоже сохраняем диагностику.
    if (
      candidates.length === 0 &&
      i >= Math.max(
        stateIndex + 1,
        candles.length - 3,
      )
    ) {
      stats.diagnostics.push({
        symbol,
        interval,
        type,
        trend_class: null,
        trend_id: null,
        candle_open_time: current.openTime,
        candle_close: current.close,
        trend_found: false,
        first: null,
        second: null,
        expected_price: null,
        deviation_percent: 0,
        detected_direction: null,
      });
    }

    // Состояние обновляем после проверки обеих линий.
    await saveAlertState(
      userId,
      symbol,
      interval,
      stateDrawingId,
      current.openTime,
    );

    stats.checked++;
  }
}


// ============================================================
// AUTOMATIC SUPPORT / RESISTANCE PROCESSOR
// ============================================================

async function processAutomaticZone(
  userId: string,
  symbol: string,
  chatId: string,
  side: "support" | "resistance",
  candles: Candle[],
  stats: AutoStats,
): Promise<void> {
  if (!SUPPORT_RESISTANCE_CONFIG.enabled) return;

  if (candles.length < 20) {
    stats.skipped++;
    return;
  }

  const interval = SUPPORT_RESISTANCE_CONFIG.sourceInterval;

  const drawingId = side === "support"
    ? "AUTO_SR_SUPPORT"
    : "AUTO_SR_RESISTANCE";

  const state = await getAlertState(
    userId,
    symbol,
    interval,
    drawingId,
  );

  const latest = candles[candles.length - 1];

  // DRY_RUN: inspect only the latest closed candle.
  // Do not write a baseline into Supabase.
  const effectiveState = DRY_RUN
    ? candles.length >= 2
      ? candles[candles.length - 2].openTime
      : null
    : state;

  // Первый запуск — только baseline.

  if (effectiveState === null) {
    await saveAlertState(
      userId,
      symbol,
      interval,
      drawingId,
      latest.openTime,
    );

    stats.skipped++;
    return;
  }

  if (effectiveState < candles[0].openTime) {
    await saveAlertState(
      userId,
      symbol,
      interval,
      drawingId,
      latest.openTime,
    );

    stats.skipped++;
    return;
  }

  const stateIndex = candles.findIndex(
    (c) => c.openTime === effectiveState,
  );

  if (stateIndex === -1) {
    if (state !== null && latest.openTime > state) {
      await saveAlertState(
        userId,
        symbol,
        interval,
        drawingId,
        latest.openTime,
      );
    }

    stats.skipped++;
    return;
  }

  for (
    let i = stateIndex + 1;
    i < candles.length;
    i++
  ) {
    const current = candles[i];
    const previous = candles[i - 1];

    // Строим зоны только по свечам до проверяемой свечи.
    // Предыдущая цена используется для выбора ближайших зон.

    const sourceCandles = candles.slice(0, i);

    const zones = calculateSupportResistance(
      sourceCandles,
      previous.close,
    );

    let crossedZone: PriceZone | null = null;
    let direction: AlertDirection | null = null;

    if (side === "support") {
      crossedZone =
        zones.supports.find(
          (zone) =>
            previous.close >= zone.lower &&
            current.close < zone.lower,
        ) ?? null;

      if (crossedZone) {
        direction = "below";
      }
    } else {
      crossedZone =
        zones.resistances.find(
          (zone) =>
            previous.close <= zone.upper &&
            current.close > zone.upper,
        ) ?? null;

      if (crossedZone) {
        direction = "above";
      }
    }

    if (
      i >= Math.max(stateIndex + 1, candles.length - 3)
    ) {
      stats.diagnostics.push({
        symbol,
        interval,
        type: side,
        candle_open_time: current.openTime,
        previous_close: previous.close,
        current_close: current.close,
        zones: side === "support"
          ? zones.supports
          : zones.resistances,
        crossed_zone: crossedZone,
        detected_direction: direction,
      });
    }

    if (direction && crossedZone) {
      const signalName = side === "support"
        ? "Пробой зоны поддержки"
        : "Пробой зоны сопротивления";

      const boundary = side === "support"
        ? crossedZone.lower
        : crossedZone.upper;

      await sendAutomaticEvent(
        userId,
        chatId,
        symbol,
        interval,
        drawingId,
        direction,
        current,
        boundary,
        signalName,
        stats,
        undefined,
        candles,
      );
    }

    await saveAlertState(
      userId,
      symbol,
      interval,
      drawingId,
      current.openTime,
    );

    stats.checked++;
  }
}

// ============================================================
// PROCESS ALL AUTOMATIC SIGNALS FOR ONE USER / SYMBOL
// ============================================================

async function processAutomaticSignals(
  userId: string,
  symbol: string,
  chatId: string,
  candleCache: Map<string, Candle[]>,
  stats: AutoStats,
): Promise<void> {
  // 15m trendlines and 1h context for the technical analysis.

  const candles15m = await getCachedCandles(
    symbol,
    AUTO_TREND_CONFIG.interval,
    AUTO_TREND_CONFIG.historyLimit,
    candleCache,
  );

  const candles1h = await getCachedCandles(
    symbol,
    SUPPORT_RESISTANCE_CONFIG.sourceInterval,
    SUPPORT_RESISTANCE_CONFIG.historyLimit,
    candleCache,
  );

  // ============================================================
  // BASELINE ONLY — AUTOMATIC SIGNALS
  // Синхронизируем 15m и 1h без поиска пробоев.
  // ============================================================

  if (RUN_MODE === "BASELINE_ONLY") {
    const candles1h = await getCachedCandles(
      symbol,
      SUPPORT_RESISTANCE_CONFIG.sourceInterval,
      SUPPORT_RESISTANCE_CONFIG.historyLimit,
      candleCache,
    );

    const latest15m = candles15m.length
      ? candles15m[candles15m.length - 1]
      : null;

    const latest1h = candles1h.length
      ? candles1h[candles1h.length - 1]
      : null;

    if (AUTO_TREND_CONFIG.enabled && latest15m) {
      const trendIds = [
        "AUTO_TREND_DESCENDING",
        "AUTO_TREND_ASCENDING",
      ];

      for (const drawingId of trendIds) {
        await saveAlertState(
          userId,
          symbol,
          "15m",
          drawingId,
          latest15m.openTime,
        );

        console.log(
          `[BASELINE ONLY] Auto: ${symbol} 15m ${drawingId} -> ` +
          `${new Date(latest15m.openTime).toISOString()}`,
        );
      }
    }

    if (SUPPORT_RESISTANCE_CONFIG.enabled && latest1h) {
      const zoneIds = [
        "AUTO_SR_SUPPORT",
        "AUTO_SR_RESISTANCE",
      ];

      for (const drawingId of zoneIds) {
        await saveAlertState(
          userId,
          symbol,
          "1h",
          drawingId,
          latest1h.openTime,
        );

        console.log(
          `[BASELINE ONLY] Auto: ${symbol} 1h ${drawingId} -> ` +
          `${new Date(latest1h.openTime).toISOString()}`,
        );
      }
    }

    return;
  }
  
  await processAutomaticTrend(
    userId,
    symbol,
    chatId,
    "descending",
    candles15m,
    candles1h,
    stats,
  );

  await processAutomaticTrend(
    userId,
    symbol,
    chatId,
    "ascending",
    candles15m,
    candles1h,
    stats,
  );

  // 1H support / resistance

  await processAutomaticZone(
    userId,
    symbol,
    chatId,
    "support",
    candles1h,
    stats,
  );

  await processAutomaticZone(
    userId,
    symbol,
    chatId,
    "resistance",
    candles1h,
    stats,
  );
}


// ============================================================
// MAIN LOCAL RUNNER — NODE.JS
// ============================================================

async function main(): Promise<void> {
  if (
    !SUPABASE_URL ||
    !SERVICE_ROLE_KEY ||
    !TELEGRAM_BOT_TOKEN
  ) {
    throw new Error("Missing server secrets in .env");
  }

  console.log("================================");
  console.log("CryptoChart Local Alerts");
  console.log("================================");
  console.log("Mode:", RUN_MODE);
  console.log("Started:", new Date().toISOString());

  try {
    const [drawingRows, connections] = await Promise.all([
      getAllRows<DrawingRow>(
        "chart_drawings",
        "select=user_id,symbol,interval,drawings&interval=eq.ALL",
      ),

      getAllRows<TelegramConnection>(
        "telegram_connections",
        "select=user_id,chat_id",
      ),
    ]);

    const connectionMap = new Map(
      connections.map((c) => [
        c.user_id,
        c.chat_id,
      ]),
    );

    const candleCache = new Map<string, Candle[]>();

    const stats = {
      rows: drawingRows.length,

      drawings: 0,
      checked: 0,
      sent: 0,
      skipped: 0,

      diagnostics: [] as unknown[],
      errors: [] as string[],

      automatic: {
        users: 0,
        symbols: 0,
        checked: 0,
        sent: 0,
        skipped: 0,
        diagnostics: [] as unknown[],
      },
    };

    // --------------------------------------------------------
    // 1. EXISTING USER-DRAWN ALERTS
    // --------------------------------------------------------

    for (const row of drawingRows) {

      const drawings = parseDrawings(row.drawings);

      for (const drawing of drawings) {
        if (!validDrawing(drawing)) continue;
        if (!drawing.interval) continue;

        if (!VALID_INTERVALS.includes(drawing.interval)) {
          continue;
        }

        stats.drawings++;

        try {
          await processDrawing(
            row,
            drawing,
            connectionMap.get(row.user_id),
            candleCache,
            stats,
          );
        } catch (error) {
          const message =
            `${row.symbol} ${drawing.interval} ${drawing.id}: ${String(error)}`;

          stats.errors.push(message);
          console.error(message);
        }
      }
    }

    // --------------------------------------------------------
    // 2. BUILD USER -> SYMBOL LIST
    // --------------------------------------------------------

    const userSymbols = new Map<string, Set<string>>();

    for (const row of drawingRows) {

      if (!connectionMap.has(row.user_id)) continue;

      const symbol = String(row.symbol).toUpperCase();

      if (!/^[A-Z0-9]{3,30}$/.test(symbol)) {
        continue;
      }

      if (!userSymbols.has(row.user_id)) {
        userSymbols.set(
          row.user_id,
          new Set<string>(),
        );
      }

      userSymbols.get(row.user_id)!.add(symbol);
    }

    // --------------------------------------------------------
    // 3. AUTOMATIC ALERTS
    // --------------------------------------------------------

    for (const [userId, symbols] of userSymbols) {
      const chatId = connectionMap.get(userId);

      if (!chatId) continue;

      stats.automatic.users++;

		for (const symbol of symbols) {


  stats.automatic.symbols++;

        try {
          await processAutomaticSignals(
            userId,
            symbol,
            chatId,
            candleCache,
            stats.automatic,
          );
        } catch (error) {
          const message =
            `AUTO ${symbol} user ${userId}: ${String(error)}`;

          stats.errors.push(message);
          console.error(message);
        }
      }
    }

    console.log("================================");
    console.log("Line alert check completed");
    console.log(JSON.stringify(stats, null, 2));
    console.log("================================");

  } catch (error) {
    console.error("Local alert execution failed:");
    console.error(error);
    throw error;
  }
}

main().catch((error) => {
  console.error("CryptoChart Local Alerts stopped:", error);
  process.exitCode = 1;
});
