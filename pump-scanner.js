(() => {
"use strict";

const $ = id => document.getElementById(id);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const MIN_QUOTE_VOLUME = 10_000_000;
const MAX_SYMBOLS = 140;
const KLINE_LIMIT = 1000;
const REQUEST_GAP = 1150;
let symbols = [];
let started = false;
let scanning = false;
let lastRequestAt = 0;
let requestQueue = Promise.resolve();
let latestResults = [];
let scanGeneration = 0;

function setStatus(value) {
  const node = $("pumpHistoryStatus");
  if (node) node.textContent = value;
}

function binance(path) {
  const task = requestQueue.then(async () => {
    const delay = Math.max(0, REQUEST_GAP - (Date.now() - lastRequestAt));
    if (delay) await wait(delay);
    lastRequestAt = Date.now();
    const base = location.hostname === "localhost" || location.hostname === "127.0.0.1"
      ? "/api/binance"
      : "https://fapi.binance.com";
    const response = await fetch(base + path, { cache: "no-store" });
    const body = await response.text();
    if (!response.ok) throw new Error("Binance HTTP " + response.status + (body ? ": " + body.slice(0, 160) : ""));
    return JSON.parse(body);
  });
  requestQueue = task.catch(() => {});
  return task;
}

function candle(row) {
  return { t: Number(row[0]), o: Number(row[1]), h: Number(row[2]), l: Number(row[3]), c: Number(row[4]), q: Number(row[7]), closed: Number(row[6]) < Date.now() };
}

function findDailyContext(rows) {
  const bars = rows.map(candle).filter(x => x.closed);
  if (!bars.length) return null;
  const low = Math.min(...bars.map(x => x.l));
  const last = bars[bars.length - 1].c;
  return { low, last, distancePercent: (last - low) / low * 100, days: bars.length };
}

function detectPumpShelf(source, currentPrice, daily) {
  const bars = source.map(candle).filter(x => x.closed);
  if (bars.length < 80) return null;
  let best = null;

  // Search historical upward impulses followed by a compact shelf.
  // Thresholds are scanner heuristics for candidate discovery, not lesson rules.
  for (let start = Math.max(0, bars.length - 850); start < bars.length - 20; start++) {
    const base = bars[start].l;
    if (!(base > 0)) continue;
    const maxEnd = Math.min(bars.length - 8, start + 24);
    let peakIndex = -1;
    let peak = base;
    for (let end = start + 3; end <= maxEnd; end++) {
      if (bars[end].h > peak) { peak = bars[end].h; peakIndex = end; }
      const rise = (peak - base) / base * 100;
      if (rise < 8) continue;

      // Shelf is expected after the impulse peak; inspect compact windows.
      for (let shelfLen = 4; shelfLen <= 18 && end + shelfLen < bars.length; shelfLen++) {
        const shelf = bars.slice(end + 1, end + 1 + shelfLen);
        if (shelf.length !== shelfLen) continue;
        const shelfLow = Math.min(...shelf.map(x => x.l));
        const shelfHigh = Math.max(...shelf.map(x => x.h));
        const shelfWidth = (shelfHigh - shelfLow) / base * 100;
        const pullback = (peak - shelfLow) / Math.max(peak - base, 1e-12);
        if (shelfWidth > rise * 0.48 || pullback > 0.58 || pullback < -0.08) continue;

        const tolerance = Math.max((shelfHigh - shelfLow) * 0.18, shelfLow * 0.0015);
        const supportTests = shelf.filter(x => Math.abs(x.l - shelfLow) <= tolerance || (x.l <= shelfLow + tolerance && x.c > shelfLow)).length;
        if (supportTests < 2) continue;
        const overlaps = shelf.slice(1).filter((bar, i) => bar.l <= shelf[i].h && bar.h >= shelf[i].l).length;
        if (overlaps < Math.max(1, Math.floor(shelfLen * 0.25))) continue;

        const lastShelf = shelf[shelf.length - 1];
        const currentVsShelf = currentPrice < shelfLow ? "Ниже полочки" : currentPrice > shelfHigh ? "Выше полочки" : "В диапазоне полочки";
        const candidate = {
          pumpPercent: rise,
          shelfLow,
          shelfHigh,
          supportTests,
          pullbackPercent: pullback * 100,
          currentVsShelf,
          shelfTime: lastShelf.t,
          impulseTime: bars[peakIndex >= 0 ? peakIndex : end].t,
          dailyDistancePercent: daily?.distancePercent ?? null,
          score: Math.round(Math.min(100, 35 + Math.min(30, rise * 1.2) + supportTests * 5 + Math.min(15, overlaps * 2) - pullback * 18)),
          shelfBars: shelfLen
        };
        if (!best || candidate.score > best.score || (candidate.score === best.score && candidate.shelfTime > best.shelfTime)) best = candidate;
      }
    }
  }
  return best;
}

function formatPrice(value) {
  return Number(value).toLocaleString("ru-RU", { maximumFractionDigits: value >= 1000 ? 2 : value >= 1 ? 5 : 8 });
}
function formatPercent(value) {
  return Number(value).toLocaleString("ru-RU", { maximumFractionDigits: 2 }) + "%";
}

function render() {
  const body = $("pumpHistoryBody");
  if (!body) return;
  const query = ($("pumpHistorySearch")?.value || "").trim().toUpperCase();
  const sort = $("pumpHistorySort")?.value || "score";
  const rows = latestResults.filter(x => x.symbol.includes(query));
  rows.sort((a, b) => sort === "pump" ? b.pumpPercent - a.pumpPercent : sort === "recent" ? b.shelfTime - a.shelfTime : b.score - a.score);
  body.innerHTML = "";
  if (!rows.length) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 7;
    td.className = "volume-empty";
    td.textContent = scanning ? "Сканирование продолжается..." : "Подходящих исторических конструкций пока не найдено.";
    tr.appendChild(td); body.appendChild(tr);
  }
  for (const item of rows) {
    const tr = document.createElement("tr");
    const values = [
      item.symbol,
      "+" + formatPercent(item.pumpPercent),
      formatPrice(item.shelfLow) + " – " + formatPrice(item.shelfHigh) + " · " + item.shelfBars + " свечей",
      String(item.supportTests),
      formatPercent(item.pullbackPercent),
      item.dailyDistancePercent == null ? "Нет данных" : formatPercent(item.dailyDistancePercent),
      item.currentVsShelf,
      String(item.score) + " / 100"
    ];
    values.forEach((value, index) => {
      const td = document.createElement("td");
      td.textContent = value;
      if (index === 0) td.style.fontWeight = "700";
      if (index === 5) td.className = "pump-state";
      tr.appendChild(td);
    });
    body.appendChild(tr);
  }
  const count = $("pumpHistoryCount");
  if (count) count.textContent = "Найдено конструкций: " + rows.length + " · из " + latestResults.length;
}

async function scan() {
  if (scanning || !symbols.length) return;
  scanning = true;
  const generation = ++scanGeneration;
  latestResults = [];
  render();
  try {
    setStatus("Получаем обороты фьючерсов...");
    const tickers = await binance("/fapi/v1/ticker/24hr");
    const liquid = (Array.isArray(tickers) ? tickers : [])
      .filter(x => symbols.includes(x.symbol) && Number(x.quoteVolume) >= MIN_QUOTE_VOLUME)
      .sort((a, b) => Number(b.quoteVolume) - Number(a.quoteVolume))
      .slice(0, MAX_SYMBOLS);
    let completed = 0;
    const results = [];
    // Keep request pressure low: each asset needs one daily-history and one 5m-history request.
    for (const ticker of liquid) {
      if (generation !== scanGeneration) return;
      try {
        const [dailyRows, intradayRows] = await Promise.all([
          binance("/fapi/v1/klines?symbol=" + ticker.symbol + "&interval=1d&limit=240"),
          binance("/fapi/v1/klines?symbol=" + ticker.symbol + "&interval=5m&limit=" + KLINE_LIMIT)
        ]);
        const daily = findDailyContext(dailyRows);
        const structure = detectPumpShelf(intradayRows, Number(ticker.lastPrice), daily);
        if (structure) results.push({ symbol: ticker.symbol, quoteVolume: Number(ticker.quoteVolume), ...structure });
      } catch (error) {
        console.warn("Historical pump scan failed:", ticker.symbol, error);
      }
      completed++;
      if (completed % 5 === 0 || completed === liquid.length) {
        setStatus("Проверено " + completed + " / " + liquid.length + " ликвидных пар · найдено " + results.length);
        latestResults = [...results];
        render();
      }
    }
    latestResults = results;
    const updated = $("pumpHistoryUpdated");
    if (updated) updated.textContent = "Обновлено: " + new Date().toLocaleString("ru-RU") + " · оборот от 10 млн USDT · максимум " + MAX_SYMBOLS + " пар";
    setStatus("Сканирование завершено · проверено " + completed + " пар · найдено " + results.length + " конструкций");
    render();
  } catch (error) {
    console.error("Historical pump scan failed:", error);
    setStatus("Ошибка сканирования: " + error.message);
  } finally {
    scanning = false;
    render();
  }
}

function start(list) {
  if (started || !Array.isArray(list) || !list.length) return;
  started = true;
  symbols = [...new Set(list)];
  setStatus("Список пар загружен · открой вкладку для запуска сканирования");
}

window.addEventListener("cryptochart:symbols-ready", event => start(event.detail?.symbols || []));
$("pumpHistoryRefresh")?.addEventListener("click", scan);
$("pumpHistorySearch")?.addEventListener("input", render);
$("pumpHistorySort")?.addEventListener("change", render);
document.querySelector('[data-main-tab="pumpHistory"]')?.addEventListener("click", () => {
  if (!latestResults.length && !scanning) scan();
});
})();