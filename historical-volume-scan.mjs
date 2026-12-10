// CryptoChart — historical volume surge scan (last 90 days)
// Standalone utility. Does not modify the website or Telegram alert runner.
// Requires Node.js 18+ (built-in fetch).

import fs from "node:fs";
import path from "node:path";

const BASE_URL = "https://fapi.binance.com";
const DAYS_BACK = 90;
const MIN_24H_QUOTE_VOLUME = 10_000_000;
const GROWTH_THRESHOLDS = [100, 500, 1000];
const WORKERS = 5;
const REQUEST_TIMEOUT_MS = 20_000;
const OUTPUT_DIR = path.resolve("historical-volume-results");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function requestJson(url, attempt = 1) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": "CryptoChart-HistoricalVolumeScanner/1.0" }
    });
    if (response.status === 429 || response.status === 418 || response.status >= 500) {
      if (attempt >= 7) throw new Error(`HTTP ${response.status}: ${url}`);
      const retryAfter = Number(response.headers.get("retry-after") || 0);
      await sleep(Math.max(retryAfter * 1000, Math.min(30_000, attempt * 2_000)));
      return requestJson(url, attempt + 1);
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function csvCell(value) {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

function formatUtc(ms) {
  return new Date(ms).toISOString().replace(".000Z", "Z");
}

async function fetchHourlyKlines(symbol, startTime, endTime) {
  const all = [];
  let cursor = startTime;
  while (cursor < endTime) {
    const url = `${BASE_URL}/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=1h&startTime=${cursor}&endTime=${endTime}&limit=1500`;
    const batch = await requestJson(url);
    if (!Array.isArray(batch) || batch.length === 0) break;
    all.push(...batch);
    const next = Number(batch[batch.length - 1][6]) + 1;
    if (!Number.isFinite(next) || next <= cursor) break;
    cursor = next;
    if (batch.length < 1500) break;
    await sleep(120);
  }
  return all;
}

function analyzeSymbol(symbol, quoteAsset, candles, scanEnd) {
  const byOpenTime = new Map();
  for (const candle of candles) {
    const openTime = Number(candle[0]);
    const closeTime = Number(candle[6]);
    if (closeTime >= scanEnd) continue;
    byOpenTime.set(openTime, {
      openTime,
      closeTime,
      quoteVolume: Number(candle[7] || 0),
      close: Number(candle[4] || 0)
    });
  }

  const hours = [...byOpenTime.values()].sort((a, b) => a.openTime - b.openTime);
  const signals = [];
  for (let i = 24; i < hours.length; i++) {
    const current = hours[i];
    const previous = hours[i - 1];

    // Only compare truly consecutive closed hourly candles.
    if (
      current.openTime - previous.openTime !== 3_600_000 ||
      hours[i - 24].openTime !== current.openTime - 24 * 3_600_000
    ) continue;

    let rolling24h = 0;
    let continuous = true;
    for (let j = i - 23; j <= i; j++) {
      if (j > i - 23 && hours[j].openTime - hours[j - 1].openTime !== 3_600_000) {
        continuous = false;
        break;
      }
      rolling24h += hours[j].quoteVolume;
    }
    if (!continuous || rolling24h < MIN_24H_QUOTE_VOLUME || previous.quoteVolume <= 0) continue;

    const growthPercent = ((current.quoteVolume - previous.quoteVolume) / previous.quoteVolume) * 100;
    if (growthPercent <= 100) continue;

    const matchedThresholds = GROWTH_THRESHOLDS.filter((threshold) => growthPercent > threshold);
    if (!matchedThresholds.length) continue;

    signals.push({
      symbol,
      quoteAsset,
      signalTime: current.openTime,
      currentHourVolume: current.quoteVolume,
      previousHourVolume: previous.quoteVolume,
      volume24h: rolling24h,
      growthPercent,
      closePrice: current.close,
      matchedThresholds
    });
  }
  return signals;
}

async function main() {
  const scanEnd = Date.now();
  const scanStart = scanEnd - DAYS_BACK * 24 * 60 * 60 * 1000;
  console.log("CryptoChart — historical volume scan");
  console.log(`Period: ${formatUtc(scanStart)} — ${formatUtc(scanEnd)} (last ${DAYS_BACK} days)`);
  console.log("Rules: current closed 1h quote volume > previous closed 1h by 100/500/1000%; rolling 24h quote volume >= 10M USDT.");
  console.log("USDC quote volume is treated as approximately equal to USDT.");
  console.log("Note: scans symbols currently listed as TRADING PERPETUAL on Binance USD-M Futures.");

  const exchangeInfo = await requestJson(`${BASE_URL}/fapi/v1/exchangeInfo`);
  const symbols = (exchangeInfo.symbols || [])
    .filter((item) =>
      item.status === "TRADING" &&
      item.contractType === "PERPETUAL" &&
      ["USDT", "USDC"].includes(item.quoteAsset)
    )
    .map((item) => ({ symbol: item.symbol, quoteAsset: item.quoteAsset }));

  console.log(`Eligible current contracts: ${symbols.length}`);
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  const allSignals = [];
  let nextIndex = 0;
  let completed = 0;
  let failed = 0;

  const worker = async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= symbols.length) return;
      const item = symbols[index];
      try {
        const candles = await fetchHourlyKlines(item.symbol, scanStart, scanEnd);
        allSignals.push(...analyzeSymbol(item.symbol, item.quoteAsset, candles, scanEnd));
      } catch (error) {
        failed++;
        console.error(`[ERROR] ${item.symbol}: ${error.message}`);
      } finally {
        completed++;
        if (completed % 10 === 0 || completed === symbols.length) {
          console.log(`Progress: ${completed}/${symbols.length}; signals: ${allSignals.length}; errors: ${failed}`);
        }
        await sleep(150);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(WORKERS, symbols.length) }, () => worker()));

  allSignals.sort((a, b) => a.signalTime - b.signalTime || a.symbol.localeCompare(b.symbol));
  const header = [
    "symbol", "quoteAsset", "signalTimeUTC", "growthPercent",
    "currentHourQuoteVolume", "previousHourQuoteVolume", "rolling24hQuoteVolume",
    "closePrice", "over100", "over500", "over1000"
  ];
  const rows = allSignals.map((signal) => [
    signal.symbol,
    signal.quoteAsset,
    formatUtc(signal.signalTime),
    signal.growthPercent.toFixed(2),
    signal.currentHourVolume.toFixed(2),
    signal.previousHourVolume.toFixed(2),
    signal.volume24h.toFixed(2),
    signal.closePrice,
    signal.matchedThresholds.includes(100) ? "YES" : "",
    signal.matchedThresholds.includes(500) ? "YES" : "",
    signal.matchedThresholds.includes(1000) ? "YES" : ""
  ].map(csvCell).join(","));

  const csvPath = path.join(OUTPUT_DIR, "historical-volume-signals.csv");
  fs.writeFileSync(csvPath, [header.join(","), ...rows].join("\n"), "utf8");

  const uniqueSymbols = new Set(allSignals.map((item) => item.symbol));
  const summary = GROWTH_THRESHOLDS.map((threshold) => {
    const matched = allSignals.filter((item) => item.growthPercent > threshold);
    return {
      threshold,
      signalCount: matched.length,
      uniqueSymbols: new Set(matched.map((item) => item.symbol)).size
    };
  });

  const summaryText = [
    "CryptoChart — historical volume scan summary",
    `Period UTC: ${formatUtc(scanStart)} — ${formatUtc(scanEnd)}`,
    `Eligible current contracts: ${symbols.length}`,
    `Successfully scanned: ${symbols.length - failed}`,
    `Failed symbols: ${failed}`,
    `Symbols with at least one signal (>100%): ${uniqueSymbols.size}`,
    "",
    "Growth threshold | Signal count | Unique symbols",
    ...summary.map((item) => `>${item.threshold}% | ${item.signalCount} | ${item.uniqueSymbols}`),
    "",
    `Detailed CSV: ${csvPath}`,
    "Historical 24h volume is calculated as the sum of the 24 hourly quote-volume candles ending at each signal hour."
  ].join("\n");

  const summaryPath = path.join(OUTPUT_DIR, "historical-volume-summary.txt");
  fs.writeFileSync(summaryPath, summaryText, "utf8");
  console.log("\n" + summaryText);
}

main().catch((error) => {
  console.error("Historical scan failed:", error);
  process.exitCode = 1;
});
