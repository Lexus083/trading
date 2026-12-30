
(() => {
  "use strict";

  // ============================================================
  // CryptoChart — Binance Futures + Supabase
  // Lightweight Charts v5
  // ============================================================

  const SUPABASE_URL =
    "https://dgpsvbhheykvgycrprsg.supabase.co";

  const SUPABASE_KEY =
    "sb_publishable_IjDlevkVW9K06LR7-0C5rg_qfqaYYeT";

  const BINANCE_HOSTS = [
    "https://fapi.binance.com",
    "https://fapi1.binance.com",
    "https://fapi2.binance.com",
    "https://fapi3.binance.com"
  ];

  const INTERVALS = ["1m", "5m", "15m", "30m", "1h", "2h", "4h", "1d"];
  const HISTORY_LIMIT = 2500;
  const UPDATE_INTERVAL = 15000;
  const DRAWINGS_INTERVAL = "ALL";

  const STORAGE = {
    preferences: "cryptoChartPreferences",
    theme: "cryptoChartTheme",
    drawings: "cryptoChartDrawings"
  };

  const $ = (id) => document.getElementById(id);
  
// ============================================================
// Automatic trendlines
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

  // Для локальной восходящей линии достаточно двух опорных точек.
  localAscendingMinTouches: 2,

  primaryMinDistance: 96,
  primaryMinTouches: 5,
  touchTolerancePercent: 0.15,
  breakoutPercent: 0.75,
  
  descendingColor: "#ff5252",
  ascendingColor: "#00c853",

  lineWidth: 2
};

  const SUPPORT_RESISTANCE_CONFIG = {
  enabled: true,

  sourceInterval: "1h",
  historyLimit: 1000,

  pivotLeft: 2,
  pivotRight: 2,

  // Допустимое расстояние между экстремумами
  // внутри первичного кластера
  clusterPercent: 0.25,

  // Объединение уже найденных близких уровней отображения.
  // Полный ценовой разброс объединённой группы не превышает этот процент.
  mergeNearbyLevelsPercent: 2.0,

  // Ширина области относительно её центральной цены (оставлено для совместимости)
  zoneHalfWidthPercent: 0.12,

  // Минимальное количество касаний
  minTouches: 2,

  // Максимальное количество зон каждого типа
  maxZonesPerSide: 3,

  supportColor: "#00c853",
  resistanceColor: "#ff5252"
};

let automaticTrendSeries = [];
  // Состояние последних подтверждённых трендовых линий
let automaticTrendState = {
  descending: null,
  ascending: null
};

  // Храним отдельные ключи для каждого пробоя.
  let automaticBreakoutKeys = new Set();

  window.getCryptoChartTrendDiagnostics = function () {
  return {
    symbol: currentSymbol,
    interval: currentInterval,

    breakoutPercent: AUTO_TREND_CONFIG.breakoutPercent,
trendEnabled: AUTO_TREND_CONFIG.enabled,
configuredInterval: AUTO_TREND_CONFIG.interval,
    
    descending: automaticTrendState.descending,
    ascending: automaticTrendState.ascending,

    invalidated: [
      ...automaticInvalidatedTrendKeys
    ],

    breakoutKeys: [
      ...automaticBreakoutKeys
    ],

    renderedLines: automaticTrendSeries.length,
    combatTrend: {
      rule: "Свечи движутся вдоль линии; количество подходов не учитывается",
      minimumBars: COMBAT_TREND_MIN_BARS,
      maxWickPiercePercent: 1,
      ascending: automaticTrendState.ascending
        ? evaluateCombatTrend(
            automaticTrendState.ascending,
            "ascending",
            candles.slice(0, -1),
            1
          )
        : null,
      descending: automaticTrendState.descending
        ? evaluateCombatTrend(
            automaticTrendState.descending,
            "descending",
            candles.slice(0, -1),
            1
          )
        : null
    }
  };
};
  
  let automaticInvalidatedTrendKeys = new Set();
  // Сохранённые пробитые автоматические трендовые линии
const AUTO_BROKEN_TRENDS_STORAGE =
  "cryptoChartBrokenTrendlines";

let automaticBrokenTrends = null;
let automaticTrendMarkers = null;
let combatTrendMarkers = null;

    function getAutomaticTrendKey(trend, type) {
  if (!trend || !trend.first || !trend.second) {
    return null;
  }

  return [
    currentSymbol,
    AUTO_TREND_CONFIG.interval,
    type,
    trend.first.time,
    trend.second.time
  ].join("_");
}
  
// ============================================================
// Combat trend assessment (separate from touch-count validation)
// ============================================================
// A combat trend is assessed by price behaviour along the line, not by
// counting touches. Temporary distance from the line is allowed.
// A wick may pierce the line by at most 1%; a candle close beyond the
// line invalidates the current candidate.
function evaluateCombatTrend(trend, type, sourceCandles, maxPiercePercent = 1) {
  if (
    !trend?.first ||
    !trend?.second ||
    !Array.isArray(sourceCandles) ||
    !sourceCandles.length ||
    !Number.isFinite(maxPiercePercent) ||
    maxPiercePercent < 0
  ) {
    return { status: "unavailable", reason: "Недостаточно данных" };
  }

  const barsBetween = trend.second.index - trend.first.index;
  if (barsBetween <= 0) {
    return { status: "unavailable", reason: "Некорректные опорные точки" };
  }

  const slope = (trend.second.price - trend.first.price) / barsBetween;
  const isAscending = type === "ascending";
  let maxWickPiercePercent = 0;
  let firstViolation = null;

  for (let i = trend.second.index + 1; i < sourceCandles.length; i++) {
    const candle = sourceCandles[i];
    const linePrice = trend.first.price + slope * (i - trend.first.index);
    if (
      !candle ||
      !Number.isFinite(linePrice) ||
      linePrice <= 0 ||
      !Number.isFinite(candle.close)
    ) continue;

    const closeBeyondLine = isAscending
      ? candle.close < linePrice
      : candle.close > linePrice;

    const adverseExtreme = isAscending ? candle.low : candle.high;
    const favorableExtreme = isAscending ? candle.high : candle.low;
    const wickPiercePercent = Number.isFinite(adverseExtreme)
      ? Math.max(0, (isAscending
          ? linePrice - adverseExtreme
          : adverseExtreme - linePrice) / linePrice * 100)
      : 0;
    const distanceAwayPercent = Number.isFinite(favorableExtreme)
      ? Math.max(0, (isAscending
          ? favorableExtreme - linePrice
          : linePrice - favorableExtreme) / linePrice * 100)
      : 0;

    maxWickPiercePercent = Math.max(
      maxWickPiercePercent,
      wickPiercePercent
    );

    if (
      closeBeyondLine ||
      wickPiercePercent > maxPiercePercent ||
      distanceAwayPercent > COMBAT_TREND_MAX_DISTANCE_PERCENT
    ) {
      firstViolation = {
        index: i,
        time: candle.time,
        close: candle.close,
        trendlinePrice: linePrice,
        wickPiercePercent: Number(wickPiercePercent.toFixed(4)),
        distanceAwayPercent: Number(distanceAwayPercent.toFixed(4)),
        reason: closeBeyondLine
          ? "Закрытие свечи за трендовой"
          : wickPiercePercent > maxPiercePercent
            ? "Прокол трендовой больше допустимого 1%"
            : "Отход от трендовой больше допустимого 1%: боевой тренд завершён"
      };
      break;
    }
  }

  if (firstViolation) {
    return {
      status: "invalidated",
      direction: type,
      maxAllowedWickPiercePercent: maxPiercePercent,
      maxObservedWickPiercePercent: Number(maxWickPiercePercent.toFixed(4)),
      maxAllowedDistancePercent: COMBAT_TREND_MAX_DISTANCE_PERCENT,
      firstViolation
    };
  }

  // Ищем возвраты по всей истории после второй опорной точки.
  // Последняя свеча не обязана находиться рядом с линией: цена может
  // временно отходить и возвращаться через любое количество свечей.
  let returnCount = 0;
  let lastReturnIndex = null;
  let lastReturnDistancePercent = null;

  for (let i = trend.second.index + 1; i < sourceCandles.length; i++) {
    const candle = sourceCandles[i];
    const linePrice = trend.first.price + slope * (i - trend.first.index);
    if (
      !candle ||
      !Number.isFinite(linePrice) ||
      linePrice <= 0
    ) continue;

    // Для восходящей линии оцениваем нижнюю тень, для нисходящей — верхнюю.
    // Пересечение/касание линии считается взаимодействием; удаление
    // в благоприятную сторону должно быть не более 0,15%.
    const approachExtreme = isAscending ? candle.low : candle.high;
    if (!Number.isFinite(approachExtreme)) continue;

    const distancePercent = Math.max(
      0,
      (isAscending
        ? approachExtreme - linePrice
        : linePrice - approachExtreme) / linePrice * 100
    );

    if (distancePercent <= COMBAT_TREND_RETURN_TOLERANCE_PERCENT) {
      returnCount++;
      lastReturnIndex = i;
      lastReturnDistancePercent = distancePercent;
    }
  }

  const lastIndex = sourceCandles.length - 1;
  const lastCandle = sourceCandles[lastIndex];
  const lastLinePrice =
    trend.first.price + slope * (lastIndex - trend.first.index);
  const latestExtreme = isAscending ? lastCandle?.low : lastCandle?.high;
  const latestDistancePercent =
    lastCandle && Number.isFinite(lastLinePrice) && lastLinePrice > 0 &&
    Number.isFinite(latestExtreme)
      ? Math.max(0, (isAscending
          ? latestExtreme - lastLinePrice
          : lastLinePrice - latestExtreme) / lastLinePrice * 100)
      : Infinity;

  return {
    status: returnCount >= COMBAT_TREND_MIN_RETURNS ? "candidate" : "waiting_return",
    direction: type,
    maxAllowedWickPiercePercent: maxPiercePercent,
    maxObservedWickPiercePercent: Number(maxWickPiercePercent.toFixed(4)),
    maxAllowedDistancePercent: COMBAT_TREND_MAX_DISTANCE_PERCENT,
    latestDistancePercent: Number(latestDistancePercent.toFixed(4)),
    returnCount,
    lastReturnIndex,
    lastReturnDistancePercent: lastReturnDistancePercent === null
      ? null
      : Number(lastReturnDistancePercent.toFixed(4)),
    barsSinceLastReturn: lastReturnIndex === null ? null : lastIndex - lastReturnIndex,
    returnTolerancePercent: COMBAT_TREND_RETURN_TOLERANCE_PERCENT,
    firstViolation: null
  };
}

window.evaluateCryptoChartCombatTrend = function(trend, direction, sourceCandles) {
  return evaluateCombatTrend(
    trend,
    direction,
    sourceCandles,
    1
  );
};

// Минимальная длина боевого тренда: 12 свечей, включая первую опорную
// и последнюю закрытую свечу на 15-минутном графике.
const COMBAT_TREND_MIN_BARS = 12;
// Возврат свечи к трендовой для подтверждения актуального движения.
const COMBAT_TREND_RETURN_TOLERANCE_PERCENT = 0.15;
// Для подтверждения боевого тренда нужны минимум три возврата к линии.
const COMBAT_TREND_MIN_RETURNS = 3;
// Максимальный отход цены в благоприятную сторону; превышение завершает боевой тренд.
const COMBAT_TREND_MAX_DISTANCE_PERCENT = 1.0;
// Боевой тренд временно скрыт; алгоритм и настройки сохранены для дальнейшей работы.
const COMBAT_TREND_DISPLAY_ENABLED = true;

function hasMinimumCombatTrendLength(trend, sourceCandles) {
  if (!trend?.first || !Array.isArray(sourceCandles)) return false;
  const firstIndex = Number(trend.first.index);
  if (!Number.isInteger(firstIndex) || firstIndex < 0 || firstIndex >= sourceCandles.length) {
    return false;
  }
  // Количество свечей считаем включительно: последняя закрытая - первая опорная + 1.
  return sourceCandles.length - firstIndex >= COMBAT_TREND_MIN_BARS;
}

// ============================================================
// GLOBAL: Detect confirmed automatic trendline breakouts
// ============================================================

function detectAutomaticTrendlineBreakout(
  closedCandle,
  closedCandleIndex
) {
  if (
    !closedCandle ||
    !Number.isFinite(closedCandle.close) ||
    !Number.isFinite(closedCandle.time)
  ) {
    return [];
  }

  const trends = automaticTrendState;

  const breakoutTolerance =
    AUTO_TREND_CONFIG.breakoutPercent / 100;

  const events = [];

  function checkTrend(trend, type) {
    if (!trend) return;

    const { first, second } = trend;

    if (!first || !second) return;

    if (closedCandleIndex <= second.index) return;

    const distance = second.index - first.index;

    if (distance <= 0) return;

    const slope =
      (second.price - first.price) / distance;

    const expectedPrice =
      first.price +
      slope * (closedCandleIndex - first.index);

    if (
      !Number.isFinite(expectedPrice) ||
      expectedPrice <= 0
    ) {
      return;
    }

    let direction = null;

    if (
      type === "descending" &&
      closedCandle.close >=
        expectedPrice * (1 + breakoutTolerance)
    ) {
      direction = "BULLISH";
    }

    if (
      type === "ascending" &&
      closedCandle.close <=
        expectedPrice * (1 - breakoutTolerance)
    ) {
      direction = "BEARISH";
    }

    if (!direction) return;

    const key =
      `${currentSymbol}_${type}_${closedCandle.time}`;

    if (automaticBreakoutKeys.has(key)) return;

    automaticBreakoutKeys.add(key);

    if (automaticBreakoutKeys.size > 1000) {
      const oldestKey =
        automaticBreakoutKeys.values().next().value;

      automaticBreakoutKeys.delete(oldestKey);
    }

    // Помечаем именно эту структуру как пробитую.
    const trendKey =
      getAutomaticTrendKey(trend, type);

    if (trendKey) {
      automaticInvalidatedTrendKeys.add(trendKey);
    }

    // Ограничиваем размер хранилища.
    if (automaticInvalidatedTrendKeys.size > 1000) {
      const oldestKey =
        automaticInvalidatedTrendKeys.values().next().value;

      automaticInvalidatedTrendKeys.delete(oldestKey);
    }

    const deviationPercent =
      (
        (closedCandle.close - expectedPrice) /
        expectedPrice
      ) * 100;

    const event = {
      symbol: currentSymbol,
      interval: AUTO_TREND_CONFIG.interval,
      type,
      direction,
      candleTime: closedCandle.time,
      candleClose: closedCandle.close,
      trendlinePrice: expectedPrice,
      deviationPercent,
      requiredBreakoutPercent:
        AUTO_TREND_CONFIG.breakoutPercent
    };

    // Сохраняем геометрию пробитой линии.
    if (trendKey) {
      loadAutomaticBrokenTrends();

      const brokenItem = {
        key: trendKey,
        symbol: currentSymbol,
        interval: AUTO_TREND_CONFIG.interval,
        type,

        trend: {
          first: {
            index: first.index,
            time: first.time,
            price: first.price
          },
          second: {
            index: second.index,
            time: second.time,
            price: second.price
          }
        },

        event: {
          candleTime: closedCandle.time,
          candleClose: closedCandle.close,
          trendlinePrice: expectedPrice,
          deviationPercent,
          direction
        },

        createdAt: Date.now()
      };

      const existingIndex =
        automaticBrokenTrends.findIndex(
          (item) => item.key === trendKey
        );

      if (existingIndex >= 0) {
        automaticBrokenTrends[existingIndex] = brokenItem;
      } else {
        automaticBrokenTrends.push(brokenItem);
      }

      saveAutomaticBrokenTrends();

      console.log(
        "BROKEN TRENDLINE SAVED",
        brokenItem
      );
    }

    events.push(event);

    console.warn(
      "AUTOMATIC TRENDLINE BREAKOUT CONFIRMED",
      event
    );
  }

  checkTrend(trends.descending, "descending");
  checkTrend(trends.ascending, "ascending");

  // Перестраиваем линии только после подтверждённого пробоя.
  if (events.length > 0) {
    renderAutomaticTrendlines();
  }

  return events;
}

  // ============================================================
  // State
  // ============================================================

  let supabaseClient = null;
  let currentUser = null;

  let chart = null;
  let candleSeries = null;
  let volumeSeries = null;

  let currentSymbol = "BTCUSDT";
  let currentInterval = "1h";
  let currentTheme = "dark";

  let symbols = [];
  let candles = [];
  const symbolPriceFormats = new Map();
  let drawings = [];
  let hourlyCandles = [];
  let supportResistanceLines = [];
  let showSupportResistance = true;
  let dailyMarketLines = [];
  let dailyMarketMarkers = null;
  let dailyMarketContext = null;
  let dailyMarketRequestId = 0;
  let hourlyLevelsRequestId = 0;
  let hourlyLevelsTimer = null;
  let renderedDrawingSeries = [];
  let formationOverlaySeries = [];
  let formationOverlayLines = [];
  let formationConsolidationOverlay = null;

  function updateFormationConsolidationOverlay() {
    const overlay = formationConsolidationOverlay;
    if (!overlay || !chart || !candleSeries || !overlay.box?.isConnected) return;
    const x1 = chart.timeScale().timeToCoordinate(overlay.startTime);
    const x2 = chart.timeScale().timeToCoordinate(overlay.endTime);
    const y1 = candleSeries.priceToCoordinate(overlay.upper);
    const y2 = candleSeries.priceToCoordinate(overlay.lower);
    if (![x1, x2, y1, y2].every(Number.isFinite)) {
      overlay.box.style.display = "none";
      return;
    }
    overlay.box.style.display = "block";
    Object.assign(overlay.box.style, {
      left: Math.min(x1, x2) + "px",
      top: Math.min(y1, y2) + "px",
      width: Math.max(2, Math.abs(x2 - x1)) + "px",
      height: Math.max(2, Math.abs(y2 - y1)) + "px"
    });
  }

let activeTool = "cursor";
let drawingStart = null;
let selectedDrawingId = null;
let drawingDragState = null;

// Ruler measurement
let rulerStart = null;
let rulerEnd = null;
let rulerSvg = null;
let rulerElements = null;

  let isLoadingMarket = false;
  let isLoadingDrawings = false;
  let drawingsRequestId = 0;
  let chartReady = false;
  let authInitialized = false;
  let telegramStatusTimer = null;

  let activeMainTab = "chart";
  let alertChartsPage = 0;
  let alertChartsTotal = 0;
  let alertChartsLoading = false;
  let alertMiniCharts = [];
  let volumeSurgesLoading = false;
  let volumeSurgesTimer = null;
  let volumeSurgesLastResults = [];
  let volumeSurgesLastScanAt = 0;
  let volumeSurgesHasBaseline = false;
  let volumeSurgesSeenKeys = new Set();
  let volumeSignalTitleTimer = null;
  let volumeSignalTitleVisible = false;
  let pendingVolumeSignalCount = 0;
  const BASE_DOCUMENT_TITLE = document.title || "CryptoChart";

  let marketTimer = null;
  let lastCandleTime = null;
  let marketRequestId = 0;

  // ============================================================
  // Utilities
  // ============================================================

  function setText(id, value) {
    const element = $(id);
    if (element) element.textContent = value;
  }

  function readJSON(key, fallback) {
    try {
      const value = localStorage.getItem(key);
      return value ? JSON.parse(value) : fallback;
    } catch (error) {
      console.warn("Storage read error:", error);
      return fallback;
    }
  }

  function saveJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      console.warn("Storage save error:", error);
    }
  }

  
function loadAutomaticBrokenTrends() {
  if (automaticBrokenTrends !== null) return;

  const saved = readJSON(
    AUTO_BROKEN_TRENDS_STORAGE,
    []
  );

  automaticBrokenTrends = Array.isArray(saved)
    ? saved.filter((item) => (
        item &&
        typeof item.key === "string" &&
        typeof item.symbol === "string" &&
        item.trend?.first &&
        item.trend?.second &&
        item.event?.candleTime
      )).slice(-200)
    : [];

  automaticBrokenTrends.forEach((item) => {
    automaticInvalidatedTrendKeys.add(item.key);
  });
}

function saveAutomaticBrokenTrends() {
  if (!Array.isArray(automaticBrokenTrends)) return;

  automaticBrokenTrends =
    automaticBrokenTrends.slice(-200);

  saveJSON(
    AUTO_BROKEN_TRENDS_STORAGE,
    automaticBrokenTrends
  );
}

function saveDetectedHistoricalTrend(trend, type) {
  if (
    !trend ||
    !trend.first ||
    !trend.second ||
    !trend.breakout
  ) {
    return;
  }

  const breakout = trend.breakout;
  const expectedPrice = Number(breakout.trendlinePrice);
  const candleClose = Number(breakout.candleClose);

  if (
    !Number.isFinite(breakout.time) ||
    !Number.isFinite(expectedPrice) ||
    expectedPrice <= 0 ||
    !Number.isFinite(candleClose)
  ) {
    return;
  }

  loadAutomaticBrokenTrends();

  const key = getAutomaticTrendKey(trend, type);

  if (!key) return;

  const brokenItem = {
    key,
    symbol: currentSymbol,
    interval: AUTO_TREND_CONFIG.interval,
    type,

    trend: {
      first: {
        index: trend.first.index,
        time: trend.first.time,
        price: trend.first.price
      },
      second: {
        index: trend.second.index,
        time: trend.second.time,
        price: trend.second.price
      }
    },

    event: {
      candleTime: breakout.time,
      candleClose,
      trendlinePrice: expectedPrice,
      deviationPercent:
        ((candleClose - expectedPrice) / expectedPrice) * 100,
      direction: breakout.direction
    },

    createdAt: Date.now()
  };

  const existingIndex =
    automaticBrokenTrends.findIndex(
      (item) => item.key === key
    );

  if (existingIndex >= 0) {
    automaticBrokenTrends[existingIndex] = brokenItem;
  } else {
    automaticBrokenTrends.push(brokenItem);
  }

  saveAutomaticBrokenTrends();

  console.log(
    "HISTORICAL BROKEN TREND SAVED",
    brokenItem
  );
}

  function generateId() {
    return (
      Date.now().toString(36) +
      Math.random().toString(36).slice(2, 9)
    );
  }

  function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#039;"
    })[char]);
  }

  function formatPrice(value) {
    const number = Number(value);

    if (!Number.isFinite(number)) return "—";

    return number.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 8
    });
  }

  function showToast(message) {
    const element = $("toast");

    if (!element) {
      console.log(message);
      return;
    }

    element.textContent = message;
    element.classList.add("show");

    clearTimeout(showToast.timer);

    showToast.timer = setTimeout(() => {
      element.classList.remove("show");
    }, 3000);
  }

  function setConnectionStatus(message, status = "error") {
    const element = $("connectionStatus");
    if (!element) return;

    element.classList.remove("connected", "error");

    if (status === "connected") {
      element.classList.add("connected");
    } else if (status === "error") {
      element.classList.add("error");
    }

    const dot = element.querySelector(".status-dot");

    if (dot) {
      element.textContent = "";
      element.appendChild(dot);
      element.appendChild(document.createTextNode(" " + message));
    } else {
      element.textContent = message;
    }
  }

  function setChartLoading(visible, message) {
    const element = $("chartLoading");
    if (!element) return;

    if (message) element.textContent = message;

    element.classList.toggle("hidden", !visible);
  }

  // ============================================================
  // Preferences
  // ============================================================

  function loadPreferences() {
    const preferences = readJSON(STORAGE.preferences, {});

    if (preferences.symbol) {
      currentSymbol = preferences.symbol;
    }

    if (INTERVALS.includes(preferences.interval)) {
      currentInterval = preferences.interval;
    }

    const savedTheme = localStorage.getItem(STORAGE.theme);

    if (savedTheme === "light" || savedTheme === "dark") {
      currentTheme = savedTheme;
    }
  }

  function savePreferences() {
    saveJSON(STORAGE.preferences, {
      symbol: currentSymbol,
      interval: currentInterval
    });
  }

  // ============================================================
  // Drawing storage
  // ============================================================

  function drawingsStorageKey(symbol = currentSymbol) {
    return `${STORAGE.drawings}_${symbol}_${DRAWINGS_INTERVAL}`;
  }

  function getLocalDrawings(symbol = currentSymbol) {
    return readJSON(drawingsStorageKey(symbol), []);
  }

  function saveLocalDrawings() {
    saveJSON(drawingsStorageKey(), drawings);
  }

  // ============================================================
  // Theme
  // ============================================================

  function getChartTheme() {
    if (currentTheme === "light") {
      return {
        background: "#ffffff",
        text: "#333333",
        grid: "#eeeeee",
        border: "#d8d8d8",
        up: "#089981",
        down: "#f23645",
        volumeUp: "rgba(8,153,129,0.35)",
        volumeDown: "rgba(242,54,69,0.35)"
      };
    }

    return {
      background: "#151a21",
      text: "#eaecef",
      grid: "#1e2329",
      border: "#2b3139",
      up: "#089981",
      down: "#f23645",
      volumeUp: "rgba(8,153,129,0.35)",
      volumeDown: "rgba(242,54,69,0.35)"
    };
  }

  function applyTheme() {
    const theme = getChartTheme();

    document.body.classList.toggle(
      "light-theme",
      currentTheme === "light"
    );

    document.body.classList.toggle(
      "dark-theme",
      currentTheme === "dark"
    );

    if (chart) {
      chart.applyOptions({
        layout: {
          background: {
            type: LightweightCharts.ColorType.Solid,
            color: theme.background
          },
          textColor: theme.text
        },
        grid: {
          vertLines: { color: theme.grid },
          horzLines: { color: theme.grid }
        },
        rightPriceScale: {
          borderColor: theme.border
        },
        timeScale: {
          borderColor: theme.border
        }
      });
    }

    if (candleSeries) {
      candleSeries.applyOptions({
        upColor: theme.up,
        downColor: theme.down,
        borderUpColor: theme.up,
        borderDownColor: theme.down,
        wickUpColor: theme.up,
        wickDownColor: theme.down
      });
    }

    if (volumeSeries && candles.length) {
      volumeSeries.setData(
        candles.map((item) => ({
          time: item.time,
          value: item.volume,
          color: item.close >= item.open
            ? theme.volumeUp
            : theme.volumeDown
        }))
      );
    }

    const button = $("themeToggle");

    if (button) {
      button.textContent = currentTheme === "dark"
        ? "☀ Светлая тема"
        : "☾ Тёмная тема";
    }

    localStorage.setItem(STORAGE.theme, currentTheme);
  }

  function toggleTheme() {
    currentTheme =
      currentTheme === "dark" ? "light" : "dark";

    applyTheme();
  }

  // ============================================================
  // Supabase
  // ============================================================

  function initSupabase() {
    if (
      !window.supabase ||
      typeof window.supabase.createClient !== "function"
    ) {
      console.error("Supabase library is not loaded.");
      showToast("Библиотека Supabase не загружена.");
      return;
    }

    try {
      supabaseClient = window.supabase.createClient(
        SUPABASE_URL,
        SUPABASE_KEY,
        {
          auth: {
            autoRefreshToken: true,
            persistSession: true,
            detectSessionInUrl: true
          }
        }
      );
      // Shared Supabase client for optional modules (e.g. entry-point notifications).
      window.cryptoChartSupabase = supabaseClient;
    } catch (error) {
      console.error("Supabase initialization error:", error);
      showToast("Ошибка подключения Supabase.");
    }
  }

  // ============================================================
  // Binance API
  // ============================================================

  async function binanceRequest(path) {
    let lastError = null;

    const parseResponse = async (response, source) => {
      const body = await response.text();
      if (!body || !body.trim()) {
        throw new Error(source + ": Binance вернул пустой ответ.");
      }
      try {
        return JSON.parse(body);
      } catch (error) {
        throw new Error(source + ": неполный или некорректный JSON от Binance (" + error.message + ").");
      }
    };

    // При локальном запуске используем same-origin proxy, чтобы избежать CORS Binance.
    if (location.hostname === "localhost" || location.hostname === "127.0.0.1") {
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const response = await fetch("/api/binance" + path, {
            method: "GET",
            cache: "no-store"
          });
          if (!response.ok) {
            throw new Error(`Local Binance proxy HTTP ${response.status}`);
          }
          return await parseResponse(response, "Local Binance proxy");
        } catch (error) {
          lastError = error;
          if (attempt < 3) {
            await new Promise(resolve => setTimeout(resolve, 400 * attempt));
          }
        }
      }
      throw lastError || new Error("Local Binance proxy unavailable");
    }

    for (const host of BINANCE_HOSTS) {
      try {
        const response = await fetch(host + path, {
          method: "GET",
          cache: "no-store"
        });

        if (!response.ok) {
          if (response.status === 418 || response.status === 429) {
            throw new Error(`Binance API HTTP ${response.status}; REST requests paused by Binance`);
          }
          throw new Error(`Binance API HTTP ${response.status}`);
        }

        return await parseResponse(response, host);

      } catch (error) {
        lastError = error;
        console.warn("Binance host error:", host, error);
        if (/HTTP 418|HTTP 429|REST requests paused/.test(String(error?.message || error))) {
          throw error;
        }
      }
    }

    throw lastError || new Error("Binance API unavailable");
  }

  // ============================================================
  // Trading pairs
  // ============================================================

  async function loadSymbols() {
    try {
      const data = await binanceRequest(
        "/fapi/v1/exchangeInfo"
      );
      symbolPriceFormats.clear();

data.symbols.forEach((item) => {
  const priceFilter = item.filters?.find(
    (filter) => filter.filterType === "PRICE_FILTER"
  );

  const tickSize = Number(priceFilter?.tickSize);

  if (!Number.isFinite(tickSize) || tickSize <= 0) {
    return;
  }

  const tickText = String(priceFilter.tickSize);
  const precision = tickText.includes("e-")
    ? Number(tickText.split("e-")[1])
    : (tickText.split(".")[1] || "").replace(/0+$/, "").length;

  symbolPriceFormats.set(item.symbol, {
    precision,
    minMove: tickSize
  });
});

      symbols = data.symbols
        .filter((item) => (
          item.status === "TRADING" &&
          item.contractType === "PERPETUAL" &&
          item.quoteAsset === "USDT"
        ))
        .map((item) => item.symbol)
        .sort();

      window.dispatchEvent(new CustomEvent("cryptochart:symbols-ready", {
        detail: { symbols: [...symbols] }
      }));

      if (!symbols.length) {
        throw new Error("No trading pairs returned.");
      }

      if (!symbols.includes(currentSymbol)) {
        currentSymbol = symbols.includes("BTCUSDT")
          ? "BTCUSDT"
          : symbols[0];
      }

      renderSymbols();
      if (candleSeries) {
  const priceFormat = symbolPriceFormats.get(currentSymbol);

  if (priceFormat) {
    candleSeries.applyOptions({
      priceFormat: {
        type: "price",
        precision: priceFormat.precision,
        minMove: priceFormat.minMove
      }
    });
  }
}
      updateSymbolInterface();

    } catch (error) {
      console.error("Symbols loading error:", error);
      showToast("Не удалось загрузить список фьючерсов.");
    }
  }

  function renderSymbols(filter = "") {
    const select = $("symbolSelect");
    if (!select) return;

    const query = filter.toUpperCase().trim();

    const filtered = symbols.filter((symbol) =>
      symbol.includes(query)
    );

    select.innerHTML = "";

    filtered.forEach((symbol) => {
      const option = document.createElement("option");
      option.value = symbol;
      option.textContent = symbol;
      select.appendChild(option);
    });

    if (filtered.includes(currentSymbol)) {
      select.value = currentSymbol;
    }
  }

  function updateSymbolInterface() {
    setText("chartSymbol", currentSymbol);

    const select = $("symbolSelect");

    if (select && symbols.includes(currentSymbol)) {
      select.value = currentSymbol;
    }

    const search = $("symbolSearch");

    if (search) {
      search.value = currentSymbol;
    }
  }

  // ============================================================
  // Timeframes
  // ============================================================

  function updateIntervalInterface() {
    const labels = {
      "1m": "1 минута",
      "5m": "5 минут",
      "15m": "15 минут",
      "30m": "30 минут",
      "1h": "1 час",
      "2h": "2 часа",
      "4h": "4 часа",
      "1d": "1 день"
    };

    setText(
      "chartInterval",
      `${labels[currentInterval]} · Бессрочный фьючерс`
    );

    document.querySelectorAll("[data-interval]")
      .forEach((button) => {
        button.classList.toggle(
          "active",
          button.dataset.interval === currentInterval
        );
      });
  }

  // ============================================================
  // Chart initialization
  // ============================================================

  function initChart() {
    const container = $("chart");

    if (!container) {
      console.error('Element "chart" not found.');
      return;
    }

    if (!window.LightweightCharts) {
      console.error("Lightweight Charts is not loaded.");
      setChartLoading(true, "Библиотека графика не загружена.");
      return;
    }

    const theme = getChartTheme();

    chart = LightweightCharts.createChart(container, {
      width: container.clientWidth,
      height: container.clientHeight || 600,

      layout: {
        background: {
          type: LightweightCharts.ColorType.Solid,
          color: theme.background
        },
        textColor: theme.text
      },

      grid: {
        vertLines: { color: theme.grid },
        horzLines: { color: theme.grid }
      },

      rightPriceScale: {
        borderColor: theme.border
      },

      timeScale: {
        borderColor: theme.border,
        timeVisible: true,
        secondsVisible: false
      },

      crosshair: {
        mode: LightweightCharts.CrosshairMode.Normal
      },

      handleScroll: true,
      handleScale: true
    });

const priceFormat = symbolPriceFormats.get(currentSymbol);

candleSeries = chart.addSeries(
  LightweightCharts.CandlestickSeries,
  {
    upColor: theme.up,
    downColor: theme.down,
    borderUpColor: theme.up,
    borderDownColor: theme.down,
    wickUpColor: theme.up,
    wickDownColor: theme.down,
    ...(priceFormat ? {
      priceFormat: {
        type: "price",
        precision: priceFormat.precision,
        minMove: priceFormat.minMove
      }
    } : {})
  }
);

    volumeSeries = chart.addSeries(
      LightweightCharts.HistogramSeries,
      {
        priceFormat: { type: "volume" },
        priceScaleId: ""
      }
    );

    volumeSeries.priceScale().applyOptions({
      scaleMargins: {
        top: 0.82,
        bottom: 0
      }
    });

    chartReady = true;

    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(() => {
        if (!chart || !container) return;

        chart.applyOptions({
          width: container.clientWidth,
          height: container.clientHeight || 600
        });
        updateFormationConsolidationOverlay();
      });

      observer.observe(container);
    }

chart.subscribeClick(handleChartClick);
chart.timeScale().subscribeVisibleLogicalRangeChange(updateFormationConsolidationOverlay);

chart.subscribeCrosshairMove((param) => {
  updateRulerPreview(param);
});

applyTheme();
  }

// ============================================================
// Market data
// ============================================================

async function loadMarketData() {
  if (!chartReady || isLoadingMarket) return;

  isLoadingMarket = true;

  const requestId = ++marketRequestId;
  const symbolAtRequest = currentSymbol;
  const intervalAtRequest = currentInterval;

  setChartLoading(true, "Загрузка рыночных данных...");
  setConnectionStatus("Загрузка...", "error");

  try {
    // Первый запрос: последние 1500 свечей
    const firstQuery =
      `/fapi/v1/klines?symbol=${encodeURIComponent(symbolAtRequest)}` +
      `&interval=${encodeURIComponent(intervalAtRequest)}` +
      "&limit=1500";

    const firstData = await binanceRequest(firstQuery);

    if (requestId !== marketRequestId) return;

    if (!Array.isArray(firstData) || !firstData.length) {
      throw new Error("Empty candle data.");
    }

    let allData = [...firstData];

    // Второй запрос: ещё 1000 более старых свечей
    if (allData.length > 0 && allData.length < HISTORY_LIMIT) {
      const earliestTime = Number(allData[0][0]);

      const remaining = HISTORY_LIMIT - allData.length;

      const secondQuery =
        `/fapi/v1/klines?symbol=${encodeURIComponent(symbolAtRequest)}` +
        `&interval=${encodeURIComponent(intervalAtRequest)}` +
        `&endTime=${earliestTime - 1}` +
        `&limit=${Math.min(remaining, 1500)}`;

      const secondData = await binanceRequest(secondQuery);

      if (requestId !== marketRequestId) return;

      if (Array.isArray(secondData)) {
        allData = [...secondData, ...allData];
      }
    }

    if (requestId !== marketRequestId) return;

    if (
      symbolAtRequest !== currentSymbol ||
      intervalAtRequest !== currentInterval
    ) {
      return;
    }

    // Преобразование свечей
    candles = allData
      .map((item) => ({
        time: Math.floor(Number(item[0]) / 1000),
        open: Number(item[1]),
        high: Number(item[2]),
        low: Number(item[3]),
        close: Number(item[4]),
        volume: Number(item[5])
      }))
      .filter((item) => (
        Number.isFinite(item.time) &&
        Number.isFinite(item.open) &&
        Number.isFinite(item.high) &&
        Number.isFinite(item.low) &&
        Number.isFinite(item.close) &&
        Number.isFinite(item.volume)
      ))
      .sort((a, b) => a.time - b.time)
      .filter((item, index, array) => (
        index === 0 ||
        item.time > array[index - 1].time
      ));

    // Ограничиваем историю
    if (candles.length > HISTORY_LIMIT) {
      candles = candles.slice(-HISTORY_LIMIT);
    }

    if (!candles.length) {
      throw new Error("No valid candles.");
    }

    // Свечи
    candleSeries.setData(
      candles.map((item) => ({
        time: item.time,
        open: item.open,
        high: item.high,
        low: item.low,
        close: item.close
      }))
    );

    // Объёмы
    const theme = getChartTheme();

    volumeSeries.setData(
      candles.map((item) => ({
        time: item.time,
        value: item.volume,
        color: item.close >= item.open
          ? theme.volumeUp
          : theme.volumeDown
      }))
    );

    lastCandleTime = candles[candles.length - 1].time;

    updateMarketInfo();

    chart.timeScale().fitContent();

    renderDrawings();
    if (window.pendingCryptoFormation) renderFormationOverlay(window.pendingCryptoFormation);

    setChartLoading(false);
    setConnectionStatus("Binance Futures", "connected");

    setText("lastUpdate", new Date().toLocaleTimeString());

    console.log(
      `Loaded ${candles.length} candles: ${symbolAtRequest} ${intervalAtRequest}`
    );

  } catch (error) {
    if (requestId !== marketRequestId) return;

    console.error("Market data error:", error);

    setChartLoading(
      true,
      "Ошибка загрузки данных. Попробуйте обновить страницу."
    );

    setConnectionStatus("Ошибка подключения", "error");

    showToast("Не удалось загрузить рыночные данные.");

  } finally {
    if (requestId === marketRequestId) {
      isLoadingMarket = false;
    }
  }
}

// ============================================================
// Load independent 1H candles for support/resistance
// ============================================================

async function loadHourlyCandles() {
  if (!chartReady) return;

  const requestId = ++hourlyLevelsRequestId;
  const symbolAtRequest = currentSymbol;

  try {
    const query =
      `/fapi/v1/klines?symbol=${encodeURIComponent(symbolAtRequest)}` +
      `&interval=1h&limit=${SUPPORT_RESISTANCE_CONFIG.historyLimit + 1}`;

    const data = await binanceRequest(query);

    if (requestId !== hourlyLevelsRequestId) return;
    if (symbolAtRequest !== currentSymbol) return;

    if (!Array.isArray(data) || !data.length) {
      throw new Error("Empty 1H candle data");
    }

    hourlyCandles = data.map((item) => ({
      time: Math.floor(Number(item[0]) / 1000),
      open: Number(item[1]),
      high: Number(item[2]),
      low: Number(item[3]),
      close: Number(item[4]),
      volume: Number(item[5])
    })).filter((item) => (
      Number.isFinite(item.time) &&
      Number.isFinite(item.high) &&
      Number.isFinite(item.low) &&
      Number.isFinite(item.close)
    ));

    renderSupportResistance();
    loadDailyMarketOverlay();

    console.log("1H SUPPORT/RESISTANCE DATA", {
      symbol: symbolAtRequest,
      candles: hourlyCandles.length
    });

  } catch (error) {
    console.error("Hourly candles loading error:", error);
  }
}
  

// ============================================================
// Daily market structure overlay (independent from 1H S/R levels)
// ============================================================

function clearDailyMarketOverlay() {
  if (candleSeries) {
    dailyMarketLines.forEach((line) => {
      try { candleSeries.removePriceLine(line); }
      catch (error) { console.warn("Cannot remove daily market line:", error); }
    });
  }
  dailyMarketLines = [];
  if (dailyMarketMarkers) {
    try { dailyMarketMarkers.setMarkers([]); }
    catch (error) { console.warn("Cannot clear daily market markers:", error); }
    dailyMarketMarkers = null;
  }
}

function analyzeDailyMarketContext(source) {
  const bars = (source || []).filter(x => x.closed).slice(-240);
  if (bars.length < 60) return null;
  const structural = bars.slice(-180), n = structural.length;
  const getDirection=(items)=>{
    const hs=[],ls=[];
    for(let i=2;i<items.length-2;i++){
      const b=items[i];
      if(b.high>=items[i-1].high&&b.high>=items[i-2].high&&b.high>=items[i+1].high&&b.high>=items[i+2].high)hs.push({value:b.high});
      if(b.low<=items[i-1].low&&b.low<=items[i-2].low&&b.low<=items[i+1].low&&b.low<=items[i+2].low)ls.push({value:b.low});
    }
    if(hs.length<2||ls.length<2)return "Не определён";
    const h1=hs[hs.length-2].value,h2=hs[hs.length-1].value,l1=ls[ls.length-2].value,l2=ls[ls.length-1].value;
    return h2>h1&&l2>l1?"Восходящий":h2<h1&&l2<l1?"Нисходящий":"Боковой / переходный";
  };
  const quantile = (values, q) => {
    const sorted = values.filter(Number.isFinite).sort((a,b) => a-b);
    return sorted.length ? sorted[Math.max(0, Math.min(sorted.length-1, Math.round((sorted.length-1)*q)))] : null;
  };
  const episodesFor = (base, level, side) => {
    const near = side === "upper"
      ? x => x.high >= level*.975 && x.high <= level*1.04
      : x => x.low <= level*1.025 && x.low >= level*.96;
    const episodes = [];
    for (let i=0;i<base.length;i++) {
      if (!near(base[i])) continue;
      const prev = episodes[episodes.length-1];
      if (prev && i-prev.end<=2) { prev.end=i; prev.bars++; }
      else episodes.push({start:i,end:i,bars:1});
    }
    let reactions=0;
    for (const episode of episodes) {
      const later=base.slice(episode.end+1,Math.min(base.length,episode.end+7));
      if (!later.length) continue;
      const reactionOffset = later.findIndex(x => side==="upper"
        ? x.close<level*.99 && Math.min(...later.slice(0, later.indexOf(x)+1).map(y=>y.close))<=level*.975
        : x.close>level*1.01 && Math.max(...later.slice(0, later.indexOf(x)+1).map(y=>y.close))>=level*1.025);
      const reacted = reactionOffset >= 0;
      if (reacted) {
        episode.reaction=true;
        episode.reactionIndex=episode.end+1+reactionOffset;
        reactions++;
      }
    }
    return {episodes,reactions};
  };
  const boundaryState = (base, level, side) => {
    const last=base[base.length-1],recent=base.slice(-6);
    if (side==="upper" && last.close>level*1.015) return "Пробой верхней границы";
    if (side==="lower" && last.close<level*.985) return "Пробой нижней границы";
    const touched=recent.map((x,i)=>({x,i})).filter(z=>side==="upper"?z.x.high>=level*.975:z.x.low<=level*1.025).at(-1);
    if (!touched) return "Ожидание подхода";
    const after=recent.slice(touched.i+1);
    if (after.length>=2) {
      const retreated=side==="upper"
        ? after.every(x=>x.close<level*.99)&&Math.min(...after.map(x=>x.close))<=level*.975
        : after.every(x=>x.close>level*1.01)&&Math.max(...after.map(x=>x.close))>=level*1.025;
      if (retreated) return "Подтверждённый отбой от "+(side==="upper"?"верхней":"нижней")+" границы";
    }
    const lastRecent=recent[recent.length-1];
    const rejected=side==="upper"
      ? lastRecent.high>=level*.975&&lastRecent.close<level*.99
      : lastRecent.low<=level*1.025&&lastRecent.close>level*1.01;
    if (rejected) return "Возможный отбой от "+(side==="upper"?"верхней":"нижней")+" границы";
    return "Подход к "+(side==="upper"?"верхней":"нижней")+" границе";
  };

  let best=null, forming=null;
  for (let start=Math.max(20,n-120);start<=n-20;start++) {
    const base=structural.slice(start),length=base.length;
    if (length<20||length>120) continue;
    const pre=structural.slice(Math.max(0,start-40),start);
    if (pre.length<10) continue;
    const preHigh=Math.max(...pre.map(x=>x.high));
    const drop=(preHigh-base[0].open)/preHigh;
    if (drop<.15) continue;
    // Ищем зоны реакции: тела свечей имеют больший вес, хвосты импульсов — дополнительный.
    const buildBoundary = (side) => {
      const candidates = [];
      for(let index=2;index<base.length-2;index++){
        const bar=base[index],value=side==="upper"?bar.high:bar.low;
        const isPivot=side==="upper"
          ?value>=base[index-1].high&&value>=base[index-2].high&&value>=base[index+1].high&&value>=base[index+2].high
          :value<=base[index-1].low&&value<=base[index-2].low&&value<=base[index+1].low&&value<=base[index+2].low;
        if(!isPivot)continue;
        const body=side==="upper"?Math.max(bar.open,bar.close):Math.min(bar.open,bar.close);
        candidates.push({price:body,index,kind:"body"},{price:value,index,kind:"wick"});
      }
      if(!candidates.length){
        const extremes=base.map((bar,index)=>({bar,index,value:side==="upper"?bar.high:bar.low}))
          .sort((a,b)=>side==="upper"?b.value-a.value:a.value-b.value).slice(0,12);
        extremes.forEach(({bar,index,value})=>{
          candidates.push({price:side==="upper"?Math.max(bar.open,bar.close):Math.min(bar.open,bar.close),index,kind:"body"});
          candidates.push({price:value,index,kind:"wick"});
        });
      }
      candidates.sort((a,b)=>a.price-b.price);
      const compactCandidates=candidates.filter((x,i)=>i===0||Math.abs(x.price-candidates[i-1].price)/x.price>.002);
      const seeds=compactCandidates.length>40?compactCandidates.filter((x,i)=>i%Math.ceil(compactCandidates.length/40)===0):compactCandidates;
      let best=null;
      for(const seed of seeds){
        const level=seed.price;
        const observations=[];
        for(let i=0;i<base.length;i++){
          const bar=base[i],body=side==="upper"?Math.max(bar.open,bar.close):Math.min(bar.open,bar.close);
          const wick=side==="upper"?bar.high:bar.low;
          const bodyNear=Math.abs(body-level)/level<=.004;
          const wickNear=Math.abs(wick-level)/level<=.004;
          if(bodyNear||wickNear) observations.push({index:i,weight:bodyNear?2:0.8,bodyNear,wickNear,bodyPrice:body,wickPrice:wick});
        }
        const indexes=[...new Set(observations.map(x=>x.index))];
        const episodes=[];
        for(const index of indexes){
          const prev=episodes[episodes.length-1];
          if(prev&&index-prev.end<=2){prev.end=index;prev.bars++;}
          else episodes.push({start:index,end:index,bars:1});
        }
        let reactions=0,impulseTouches=0;
        for(const episode of episodes){
          const later=base.slice(episode.end+1,Math.min(base.length,episode.end+7));
          if(later.length){
            const reactionOffset=later.findIndex(x=>side==="upper"
              ?x.close<level*.99&&Math.min(...later.slice(0,later.indexOf(x)+1).map(y=>y.close))<=level*.975
              :x.close>level*1.01&&Math.max(...later.slice(0,later.indexOf(x)+1).map(y=>y.close))>=level*1.025);
            if(reactionOffset>=0){episode.reaction=true;episode.reactionIndex=episode.end+1+reactionOffset;reactions++;}
          }
          const touch=base[episode.start];
          const prev=base.slice(Math.max(0,episode.start-20),episode.start);
          if(touch&&prev.length>=10){
            const avgRange=prev.reduce((s,x)=>s+x.high-x.low,0)/prev.length;
            const avgVolume=prev.reduce((s,x)=>s+(x.volume||0),0)/prev.length;
            const range=touch.high-touch.low;
            const relevantTail=side==="upper"?touch.high-Math.max(touch.open,touch.close):Math.min(touch.open,touch.close)-touch.low;
            if(avgRange>0&&avgVolume>0&&range>=avgRange*3&&(touch.volume||0)>=avgVolume*1.2&&relevantTail>=range*.35)impulseTouches++;
          }
        }
        if(episodes.length<2)continue;
        const matched=observations.filter(x=>indexes.includes(x.index));
        const weightTotal=matched.reduce((s,x)=>s+x.weight,0);
        const weightedLevel=matched.reduce((s,x)=>s+(x.bodyNear?x.bodyPrice:x.wickPrice)*x.weight,0)/Math.max(weightTotal,1e-9);
        const score=episodes.length*2.5+reactions*4+impulseTouches*2+weightTotal*.25;
        if(!best||score>best.score)best={level:weightedLevel,episodes,reactions,score,impulseTouches,bodyTouches:observations.filter(x=>x.bodyNear).length};
      }
      return best;
    };
    const upperZone=buildBoundary("upper"),lowerZone=buildBoundary("lower");
    if(!upperZone||!lowerZone)continue;
    const high=upperZone.level,low=lowerZone.level;
    if(!(low>0&&high>low))continue;
    const width=(high-low)/low;
    if(width>.75||width>drop*3.2)continue;
    const inside=base.filter(x=>x.close>=low*.97&&x.close<=high*1.03).length/length;
    if(inside<.80)continue;
    const upper={episodes:upperZone.episodes,reactions:upperZone.reactions,bodyTouches:upperZone.bodyTouches,impulseTouches:upperZone.impulseTouches};
    const lower={episodes:lowerZone.episodes,reactions:lowerZone.reactions,bodyTouches:lowerZone.bodyTouches,impulseTouches:lowerZone.impulseTouches};
    const score=Math.min(length,120)*.2+Math.min(drop,.60)*35+(upper.reactions+lower.reactions)*5-width*10+(upperZone.impulseTouches+lowerZone.impulseTouches)*1.5;
    const item={base,low,high,upper,lower,score};
    if (length>=30&&upper.episodes.length>=3&&lower.episodes.length>=3&&upper.reactions>=3&&lower.reactions>=3) {
      if (!best||score>best.score) best=item;
    } else if (!forming||score>forming.score) forming=item;
  }
  // Сначала проверяем широкий боковик на последних 90 D-свечах.
  // Это отдельный сценарий: сильные старые импульсы не должны заставлять
  // классификатор объявлять текущую фазу восходящим/нисходящим трендом.
  {
    const recent=structural.slice(-90);
    const quantile=(values,q)=>{const a=values.filter(Number.isFinite).sort((x,y)=>x-y);return a.length?a[Math.round((a.length-1)*q)]:null;};
    const rangeLow=quantile(recent.map(x=>x.low),.10),rangeHigh=quantile(recent.map(x=>x.high),.90);
    if(recent.length>=60&&rangeLow>0&&rangeHigh>rangeLow&&(rangeHigh-rangeLow)/rangeLow<=1.50){
      const inside=recent.filter(x=>x.close>=rangeLow*.97&&x.close<=rangeHigh*1.03).length/recent.length;
      const countEpisodes=(side,level)=>{
        const episodes=[];
        recent.forEach((bar,i)=>{
          const hit=side==="upper"?bar.high>=level*.96&&bar.high<=level*1.06:bar.low<=level*1.04&&bar.low>=level*.94;
          if(!hit)return;
          const prev=episodes[episodes.length-1];
          if(prev&&i-prev.end<=4){prev.end=i;prev.bars++;}
          else episodes.push({start:i,end:i,bars:1});
        });
        let reactions=0;
        for(const episode of episodes){
          const later=recent.slice(episode.end+1,episode.end+10);
          const reactionIndex=later.findIndex(x=>side==="upper"?x.close<=level*.95:x.close>=level*1.05);
          if(reactionIndex>=0){episode.reaction=true;episode.reactionIndex=episode.end+1+reactionIndex;reactions++;}
        }
        return {episodes,reactions};
      };
      const upper=countEpisodes("upper",rangeHigh),lower=countEpisodes("lower",rangeLow);
      if(inside>=.70&&upper.episodes.length>=2&&lower.episodes.length>=2&&(upper.reactions+lower.reactions)>=2){
        const prior=structural.slice(Math.max(0,structural.length-120),Math.max(0,structural.length-90));
        const priorHigh=prior.length?Math.max(...prior.map(x=>x.high)):null;
        const afterDrop=priorHigh&&((priorHigh-rangeHigh)/priorHigh)>=.15;
        const markers=[];
        const addRangeMarkers=(episodes,side)=>{
          episodes.forEach((episode,index)=>{
            const approach=recent[episode.start];
            if(approach)markers.push({time:approach.time,position:side==="upper"?"aboveBar":"belowBar",color:side==="upper"?"#ff8a65":"#26a69a",shape:side==="upper"?"arrowDown":"arrowUp",text:(side==="upper"?"Верх D ":"Низ D ")+(index+1),size:1});
            if(episode.reaction&&recent[episode.reactionIndex])markers.push({time:recent[episode.reactionIndex].time,position:side==="upper"?"belowBar":"aboveBar",color:side==="upper"?"#f0b90b":"#00a878",shape:"circle",text:"Отбой D",size:1});
          });
        };
        addRangeMarkers(upper.episodes,"upper");addRangeMarkers(lower.episodes,"lower");
        markers.sort((a,b)=>a.time-b.time);
        const localDirection=getDirection(recent);
        return {
          state:afterDrop?"daily_range_after_decline":"daily_range",
          label:afterDrop?"Дневной боковик после снижения":"Дневной боковик",
          detail:"Диапазон D: "+rangeLow.toPrecision(6)+" — "+rangeHigh.toPrecision(6)+". Верх: "+upper.episodes.length+" подхода / "+upper.reactions+" реакции. Низ: "+lower.episodes.length+" подхода / "+lower.reactions+" реакции. Локальное движение: "+localDirection.toLowerCase()+". Выход не подтверждён.",
          primaryDirection:"Боковой / переходный",localDirection,
          high:rangeHigh,low:rangeLow,
          upperState:"Боковая граница",lowerState:"Боковая граница",
          upperApproaches:upper.episodes.length,upperReactions:upper.reactions,
          lowerApproaches:lower.episodes.length,lowerReactions:lower.reactions,
          markers:markers.slice(-24)
        };
      }
    }
  }
  const chosen=best||forming;
  if (!chosen) {
    // Проверяем широкий дневной диапазон по повторным реакциям от обеих границ.
    const recent=structural.slice(-90);
    const quantile=(values,q)=>{const a=values.filter(Number.isFinite).sort((x,y)=>x-y);return a.length?a[Math.round((a.length-1)*q)]:null;};
    const rangeLow=quantile(recent.map(x=>x.low),.10),rangeHigh=quantile(recent.map(x=>x.high),.90);
    if(recent.length>=60&&rangeLow>0&&rangeHigh>rangeLow&&(rangeHigh-rangeLow)/rangeLow<=1.50){
      const inside=recent.filter(x=>x.close>=rangeLow*.97&&x.close<=rangeHigh*1.03).length/recent.length;
      const countEpisodes=(side,level)=>{
        const episodes=[];
        recent.forEach((bar,i)=>{
          const hit=side==="upper"?bar.high>=level*.96&&bar.high<=level*1.06:bar.low<=level*1.04&&bar.low>=level*.94;
          if(!hit)return;
          const prev=episodes[episodes.length-1];
          if(prev&&i-prev.end<=4)prev.end=i;else episodes.push({start:i,end:i});
        });
        let reactions=0;
        for(const e of episodes){
          const later=recent.slice(e.end+1,e.end+10);
          if(later.some(x=>side==="upper"?x.close<=level*.95:x.close>=level*1.05))reactions++;
        }
        return {touches:episodes.length,reactions};
      };
      const upper=countEpisodes("upper",rangeHigh),lower=countEpisodes("lower",rangeLow);
      const recentSwing=getDirection(recent);
      if(inside>=.70&&upper.touches>=2&&lower.touches>=2&&(upper.reactions+lower.reactions)>=2){
        const prior=structural.slice(Math.max(0,structural.length-120),Math.max(0,structural.length-90));
        const priorHigh=prior.length?Math.max(...prior.map(x=>x.high)):null;
        const afterDrop=priorHigh&&((priorHigh-rangeHigh)/priorHigh)>=.15;
        const localDirection=getDirection(recent);
        return {state:afterDrop?"daily_range_after_decline":"daily_range",label:afterDrop?"Дневной боковик после снижения":"Дневной боковик",detail:"Цена удерживается внутри диапазона "+rangeLow.toPrecision(6)+" — "+rangeHigh.toPrecision(6)+". Повторные подходы: верх "+upper.touches+" (реакций "+upper.reactions+"), низ "+lower.touches+" (реакций "+lower.reactions+"). Локальное движение: "+localDirection.toLowerCase()+". Выход из диапазона пока не подтверждён.",primaryDirection:"Боковой / переходный",localDirection,high:rangeHigh,low:rangeLow,upperState:"Боковая граница",lowerState:"Боковая граница",upperApproaches:upper.touches,upperReactions:upper.reactions,lowerApproaches:lower.touches,lowerReactions:lower.reactions,markers:[]};
      }
    }
    // Если диапазон не подтверждён, классифицируем структуру по swing-точкам.
    const pivotPoints = (key, isHigh) => {
      const points = [];
      for (let i=Math.max(2,n-90);i<=n-3;i++) {
        let valid=true;
        for (let j=i-2;j<=i+2;j++) {
          if (i===j) continue;
          if (isHigh ? structural[j][key]>structural[i][key] : structural[j][key]<structural[i][key]) {
            valid=false; break;
          }
        }
        if (valid) points.push({index:i,value:structural[i][key]});
      }
      return points;
    };
    const highs=pivotPoints("high",true), lows=pivotPoints("low",false);
  
    const primaryBars=structural.slice(0,Math.max(0,structural.length-45)),localBars=structural.slice(-60);
    const primaryDirection=getDirection(primaryBars),localDirection=getDirection(localBars);
    let state="range",label="Дневная структура не определена",detail="Недостаточно подтверждённых swing-точек.";
    if(primaryDirection==="Восходящий"||primaryDirection==="Нисходящий"){
      if(localDirection===primaryDirection){
        state=primaryDirection==="Восходящий"?"uptrend":"downtrend";
        label="Основная дневная структура: "+primaryDirection.toLowerCase();
        detail="Основное и локальное направления D совпадают ("+primaryDirection.toLowerCase()+").";
      }else if(localDirection==="Восходящий"||localDirection==="Нисходящий"){
        state="countertrend_move";
        label=localDirection==="Восходящий"?"Восстановление внутри основной нисходящей структуры":"Коррекция внутри основной восходящей структуры";
        detail="Основная структура D: "+primaryDirection.toLowerCase()+". Локальная структура D: "+localDirection.toLowerCase()+". Смена основного направления не подтверждена.";
      }else{
        state="primary_trend_pause";
        label="Пауза внутри основной "+(primaryDirection==="Восходящий"?"восходящей":"нисходящей")+" структуры";
        detail="Основное направление D: "+primaryDirection.toLowerCase()+". Локальные swing-точки пока не подтверждают продолжение или разворот.";
      }
    }else if(localDirection==="Восходящий"||localDirection==="Нисходящий"){
      state="local_only";
      label="Локальная структура D: "+localDirection.toLowerCase()+"; основная D не определена";
      detail="Это направление последних дневных swing-точек, а не текущего движения на 5m/15m. Для определения основной структуры D недостаточно swing-подтверждений.";
    }
    return {state,label,detail,primaryDirection,localDirection,high:null,low:null,upperState:"—",lowerState:"—",upperApproaches:0,upperReactions:0,lowerApproaches:0,lowerReactions:0,markers:[]};
  }
  const getDailyDirection=(bars)=>{
    const hs=[],ls=[];
    for(let i=2;i<bars.length-2;i++){
      const b=bars[i];
      if(b.high>=bars[i-1].high&&b.high>=bars[i-2].high&&b.high>=bars[i+1].high&&b.high>=bars[i+2].high)hs.push(b.high);
      if(b.low<=bars[i-1].low&&b.low<=bars[i-2].low&&b.low<=bars[i+1].low&&b.low<=bars[i+2].low)ls.push(b.low);
    }
    if(hs.length<2||ls.length<2)return "Не определён";
    const h1=hs[hs.length-2],h2=hs[hs.length-1],l1=ls[ls.length-2],l2=ls[ls.length-1];
    return h2>h1&&l2>l1?"Восходящий":h2<h1&&l2<l1?"Нисходящий":"Боковой / переходный";
  };
  const primaryDirection=getDailyDirection(structural.slice(0,Math.max(0,structural.length-45)));
  const localDirection=getDailyDirection(structural.slice(-60));
  const markers = [];
  const addBoundaryMarkers = (side, level, episodes, label, color, position, shape) => {
    episodes.forEach((episode, index) => {
      const touchBar = chosen.base[episode.start];
      if (!touchBar) return;
      markers.push({
        time: touchBar.time,
        position,
        color,
        shape,
        text: label + (index + 1) + (episode.reaction ? " ✓" : ""),
        size: 1
      });
      if (episode.reaction && Number.isFinite(episode.reactionIndex)) {
        const reactionBar = chosen.base[episode.reactionIndex];
        if (reactionBar) markers.push({
          time: reactionBar.time,
          position: side === "upper" ? "belowBar" : "aboveBar",
          color,
          shape: "circle",
          text: "Отбой D",
          size: 1
        });
      }
    });
  };
  addBoundaryMarkers("upper", chosen.high, chosen.upper.episodes, "DВ", "#ff8a65", "aboveBar", "arrowDown");
  addBoundaryMarkers("lower", chosen.low, chosen.lower.episodes, "DН", "#26a69a", "belowBar", "arrowUp");

  // Отмечаем исторические выходы за дневные границы и возвраты обратно.
  let outsideBoundary = null;
  chosen.base.forEach(bar => {
    if (!outsideBoundary && bar.close > chosen.high*1.015) {
      outsideBoundary = "upper";
      markers.push({time:bar.time,position:"aboveBar",color:"#ff8a65",shape:"arrowUp",text:"Пробой D↑",size:1});
    } else if (!outsideBoundary && bar.close < chosen.low*.985) {
      outsideBoundary = "lower";
      markers.push({time:bar.time,position:"belowBar",color:"#26a69a",shape:"arrowDown",text:"Пробой D↓",size:1});
    } else if (outsideBoundary === "upper" && bar.close < chosen.high*.99) {
      markers.push({time:bar.time,position:"belowBar",color:"#f0b90b",shape:"circle",text:"Возврат D",size:1});
      outsideBoundary = null;
    } else if (outsideBoundary === "lower" && bar.close > chosen.low*1.01) {
      markers.push({time:bar.time,position:"aboveBar",color:"#f0b90b",shape:"circle",text:"Возврат D",size:1});
      outsideBoundary = null;
    }
  });
  markers.sort((a,b) => a.time-b.time);
  const visibleMarkers = markers.slice(-24);
  return {
    state:best?"consolidation":"forming_base",
    label:best?"Дневная проторговка после снижения":"Формируется дневная база",
    primaryDirection,localDirection,
    low:chosen.low,high:chosen.high,
    upperState:boundaryState(chosen.base,chosen.high,"upper"),
    lowerState:boundaryState(chosen.base,chosen.low,"lower"),
    upperApproaches:chosen.upper.episodes.length,
    upperReactions:chosen.upper.reactions,
    upperBodyTouches:chosen.upper.bodyTouches||0,
    lowerApproaches:chosen.lower.episodes.length,
    lowerReactions:chosen.lower.reactions,
    lowerBodyTouches:chosen.lower.bodyTouches||0,
    markers:visibleMarkers,
    candles:chosen.base.length
  };
}

async function loadDailyMarketOverlay() {
  if (!chartReady||!candleSeries) return;
  const requestId=++dailyMarketRequestId,symbolAtRequest=currentSymbol;
  try {
    const query="/fapi/v1/klines?symbol="+encodeURIComponent(symbolAtRequest)+"&interval=1d&limit=240";
    const data=await binanceRequest(query);
    if (requestId!==dailyMarketRequestId||symbolAtRequest!==currentSymbol) return;
    if (!Array.isArray(data)) throw new Error("Empty daily candles");
    const now=Date.now();
    const daily=data.map(item=>({
      time:Math.floor(Number(item[0])/1000),
      open:Number(item[1]),high:Number(item[2]),low:Number(item[3]),close:Number(item[4]),
      volume:Number(item[7]),closed:Number(item[6])<now
    })).filter(x=>Number.isFinite(x.time)&&Number.isFinite(x.open)&&Number.isFinite(x.high)&&Number.isFinite(x.low)&&Number.isFinite(x.close));
    dailyMarketContext=analyzeDailyMarketContext(daily);
    renderDailyMarketOverlay();
    console.log("DAILY MARKET CONTEXT",symbolAtRequest,dailyMarketContext);
  } catch(error) {
    console.warn("Daily market context loading error:",error);
    clearDailyMarketOverlay();
    dailyMarketContext=null;
  }
}

function renderDailyMarketOverlay() {
  clearDailyMarketOverlay();
  const container=$("chart")?.parentElement;
  let status=container?.querySelector("#daily-market-status");
  if (!container) return;
  if (!status) {
    status=document.createElement("div");
    status.id="daily-market-status";
    status.className="daily-market-status";
    container.appendChild(status);
  }
  if (!chart||!candleSeries||!dailyMarketContext) {
    status.classList.add("hidden");
    status.textContent="";
    return;
  }
  const context=dailyMarketContext;
  if (["uptrend","downtrend","uptrend_weakening","downtrend_weakening","transition","range","countertrend_move","primary_trend_pause","local_only"].includes(context.state)) {
    status.className="daily-market-status neutral";
    status.innerHTML="";
    const title=document.createElement("strong");
    title.textContent=context.label;
    const meta=document.createElement("span");
    meta.textContent=context.detail;
    status.append(title,meta);
    return;
  }
  const upperBroken=context.upperState.includes("Пробой");
  const lowerBroken=context.lowerState.includes("Пробой");
  const upperColor=upperBroken?"#9298a1":
    context.upperState.includes("отбой")?"#f0b90b":"#ff8a65";
  const lowerColor=lowerBroken?"#9298a1":
    context.lowerState.includes("отбой")?"#0ecb81":"#26a69a";
  const upperLine=candleSeries.createPriceLine({
    price:context.high,color:upperColor,lineWidth:upperBroken?1:2,
    lineStyle:upperBroken?LightweightCharts.LineStyle.Dotted:LightweightCharts.LineStyle.Dashed,
    axisLabelVisible:false,title:"D верх · "+context.upperState
  });
  const lowerLine=candleSeries.createPriceLine({
    price:context.low,color:lowerColor,lineWidth:lowerBroken?1:2,
    lineStyle:lowerBroken?LightweightCharts.LineStyle.Dotted:LightweightCharts.LineStyle.Dashed,
    axisLabelVisible:false,title:"D низ · "+context.lowerState
  });
  dailyMarketLines.push(upperLine,lowerLine);
  if (typeof LightweightCharts.createSeriesMarkers === "function") {
    dailyMarketMarkers = LightweightCharts.createSeriesMarkers(candleSeries, context.markers || []);
  } else {
    console.warn("Daily history markers unavailable: Lightweight Charts marker API is missing.");
  }
  const stateClass=context.state==="consolidation"?"confirmed":context.state==="forming_base"?"forming":"neutral";
  status.className="daily-market-status "+stateClass;
  status.innerHTML="";
  const title=document.createElement("strong");
  title.textContent=context.label;
  const meta=document.createElement("span");
  meta.textContent="Основная D: "+(context.primaryDirection||"—")+" · Локальная D: "+(context.localDirection||"—")+" · Верх: "+context.upperState+" ("+(context.upperApproaches||0)+" подхода / "+(context.upperReactions||0)+" реакции) · Низ: "+context.lowerState+" ("+(context.lowerApproaches||0)+" / "+(context.lowerReactions||0)+")";
  status.append(title,meta);
  console.log("DAILY MARKET OVERLAY",{
    state:context.label,upper:context.high,upperState:context.upperState,
    lower:context.low,lowerState:context.lowerState
  });
}

// ============================================================
// Live updates
// ============================================================

async function refreshMarket() {
  if (
    !chartReady ||
    isLoadingMarket ||
    !lastCandleTime
  ) {
    return;
  }

  const symbolAtRequest = currentSymbol;
  const intervalAtRequest = currentInterval;

  try {
    const query =
      `/fapi/v1/klines?symbol=${encodeURIComponent(symbolAtRequest)}` +
      `&interval=${encodeURIComponent(intervalAtRequest)}` +
      "&limit=2";

    const data = await binanceRequest(query);

    // Проверяем, не изменились ли инструмент или таймфрейм.
    if (
      symbolAtRequest !== currentSymbol ||
      intervalAtRequest !== currentInterval
    ) {
      return;
    }

    if (!Array.isArray(data) || !data.length) {
      return;
    }

    // Последняя свеча из ответа Binance.
    const item = data[data.length - 1];

    const candle = {
      time: Math.floor(Number(item[0]) / 1000),
      open: Number(item[1]),
      high: Number(item[2]),
      low: Number(item[3]),
      close: Number(item[4]),
      volume: Number(item[5])
    };

    if (
      !Number.isFinite(candle.time) ||
      !Number.isFinite(candle.open) ||
      !Number.isFinite(candle.high) ||
      !Number.isFinite(candle.low) ||
      !Number.isFinite(candle.close) ||
      !Number.isFinite(candle.volume)
    ) {
      return;
    }

    // Игнорируем устаревшие данные.
    if (candle.time < lastCandleTime) {
      return;
    }

    // Обновляем свечу на графике.
    candleSeries.update({
      time: candle.time,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close
    });

    // Обновляем объём.
    const theme = getChartTheme();

    volumeSeries.update({
      time: candle.time,
      value: candle.volume,
      color: candle.close >= candle.open
        ? theme.volumeUp
        : theme.volumeDown
    });

    let newCandleStarted = false;

    // ========================================================
    // Новая свеча
    // ========================================================

    if (candle.time > lastCandleTime) {

      newCandleStarted = true;

      console.log("NEW CANDLE DETECTED", {
        symbol: currentSymbol,
        interval: currentInterval,
        time: new Date(candle.time * 1000).toLocaleString(),
        previousTime: new Date(lastCandleTime * 1000).toLocaleString()
      });

      // ======================================================
      // Проверяем пробой предыдущей ЗАКРЫТОЙ свечой.
      // Проверка выполняется до добавления новой свечи.
      // ======================================================

      if (
        currentInterval === AUTO_TREND_CONFIG.interval &&
        AUTO_TREND_CONFIG.enabled &&
        candles.length > 0
      ) {
        const closedCandle = candles[candles.length - 1];

        const closedCandleIndex = candles.length - 1;

        detectAutomaticTrendlineBreakout(
          closedCandle,
          closedCandleIndex
        );
      }

      // Запоминаем время новой свечи.
      lastCandleTime = candle.time;

      // Добавляем новую формирующуюся свечу.
      candles.push(candle);

      if (candles.length > HISTORY_LIMIT) {
        candles.shift();
      }

    } else if (candle.time === lastCandleTime) {

      // ======================================================
      // Обновляем текущую свечу.
      // Это НЕ новая свеча.
      // ======================================================

      const index = candles.findIndex(
        entry => entry.time === candle.time
      );

      if (index !== -1) {
        candles[index] = candle;
      }

    } else {
      // Время свечи меньше последней известной.
      return;
    }

    // Обновляем информацию о рынке.
    updateMarketInfo();

    // ========================================================
    // Перестраиваем трендовые линии ТОЛЬКО при новой свече 15m.
    // ========================================================

    if (
      newCandleStarted &&
      currentInterval === AUTO_TREND_CONFIG.interval &&
      AUTO_TREND_CONFIG.enabled
    ) {
      renderAutomaticTrendlines();

      console.log("AUTO TRENDLINES UPDATED", {
        symbol: currentSymbol,
        interval: currentInterval,
        time: new Date(candle.time * 1000).toLocaleString()
      });
    }

    // Время последнего обновления.
    setText(
      "lastUpdate",
      new Date().toLocaleTimeString()
    );

    setConnectionStatus(
      "Binance Futures",
      "connected"
    );

  } catch (error) {
    console.error("Live update error:", error);

    setConnectionStatus(
      "Ожидание данных...",
      "error"
    );
  }
}


// ============================================================
// Start market updates
// ============================================================

function startMarketUpdates() {

  if (marketTimer) {
    clearInterval(marketTimer);
  }

  marketTimer = setInterval(
    refreshMarket,
    UPDATE_INTERVAL
  );

  // Обновляем уровни поддержки и сопротивления
  // по часовым свечам каждые 5 минут.

  if (hourlyLevelsTimer) {
    clearInterval(hourlyLevelsTimer);
  }

  hourlyLevelsTimer = setInterval(
    loadHourlyCandles,
    5 * 60 * 1000
  );
}
  
  // ============================================================
  // Market information
  // ============================================================

  function updateMarketInfo() {
    if (!candles.length) return;

    const candle = candles[candles.length - 1];

    setText("lastPrice", formatPrice(candle.close));

    setText(
      "ohlc",
      `О: ${formatPrice(candle.open)} ` +
      `H: ${formatPrice(candle.high)} ` +
      `L: ${formatPrice(candle.low)} ` +
      `C: ${formatPrice(candle.close)}`
    );
  }

  // ============================================================
  // Drawing normalization
  // ============================================================

  function normalizeDrawing(drawing) {
    if (!drawing || typeof drawing !== "object") {
      return null;
    }

    if (!["horizontal", "trend", "ray"].includes(drawing.type)) {
      return null;
    }

    if (!Array.isArray(drawing.points)) return null;

    const points = drawing.points.map((point) => ({
      time: Number(point.time),
      price: Number(point.price)
    }));

    if (!points.length || points.length > 2) return null;

    if (points.some((point) => (
      !Number.isFinite(point.time) ||
      !Number.isFinite(point.price)
    ))) {
      return null;
    }

    if (
      drawing.type !== "horizontal" &&
      points.length !== 2
    ) {
      return null;
    }

    return {
      id: String(drawing.id || generateId()),
      type: drawing.type,
      color: drawing.color || "#f0b90b",
      points: drawing.type === "horizontal"
        ? [points[0]]
        : points,
      createdAt: Number(drawing.createdAt) || Date.now(),

      // Старые рисунки не имеют interval — для них уведомления отключены.
      // Новые рисунки сохраняют таймфрейм, на котором были созданы.
      interval: INTERVALS.includes(drawing.interval)
        ? drawing.interval
        : null
    };
  }

  function normalizeDrawings(list) {
    if (!Array.isArray(list)) return [];

    return list.map(normalizeDrawing).filter(Boolean);
  }

  function mergeDrawings(local, remote) {
    const map = new Map();

    normalizeDrawings(local).forEach((drawing) => {
      map.set(drawing.id, drawing);
    });

    normalizeDrawings(remote).forEach((drawing) => {
      const existing = map.get(drawing.id);

      if (
        !existing ||
        drawing.createdAt >= existing.createdAt
      ) {
        map.set(drawing.id, drawing);
      }
    });

    return Array.from(map.values());
  }

  // ============================================================
  // Migrate old drawings
  // ============================================================

  function migrateOldLocalDrawings() {
    const result = getLocalDrawings();

    for (const interval of INTERVALS) {
      const oldKey =
        `${STORAGE.drawings}_${currentSymbol}_${interval}`;

      const oldData = readJSON(oldKey, []);

      if (!Array.isArray(oldData)) continue;

      normalizeDrawings(oldData).forEach((drawing) => {
        if (!result.some((item) => item.id === drawing.id)) {
          result.push(drawing);
        }
      });
    }

    const normalized = normalizeDrawings(result);

    saveJSON(drawingsStorageKey(), normalized);

    return normalized;
  }

  // ============================================================
  // Load drawings
  // ============================================================

async function loadDrawings() {
  const requestId = ++drawingsRequestId;

  const symbolAtStart = currentSymbol;
  const userAtStart = currentUser?.id || null;

  isLoadingDrawings = true;

  try {
    const localDrawings = migrateOldLocalDrawings();

    // Показываем локальные рисунки для выбранного инструмента
    if (
      requestId !== drawingsRequestId ||
      symbolAtStart !== currentSymbol ||
      userAtStart !== (currentUser?.id || null)
    ) {
      return;
    }

    drawings = localDrawings;

    if (currentUser && supabaseClient) {
      const { data, error } = await supabaseClient
        .from("chart_drawings")
        .select("drawings")
        .eq("user_id", currentUser.id)
        .eq("symbol", symbolAtStart)
        .eq("interval", "ALL")
        .maybeSingle();

      // Проверяем, не началась ли более новая загрузка
      if (
        requestId !== drawingsRequestId ||
        symbolAtStart !== currentSymbol ||
        userAtStart !== (currentUser?.id || null)
      ) {
        return;
      }

      if (error) {
        console.error("Ошибка загрузки рисунков:", error);
      } else if (data && Array.isArray(data.drawings)) {
        drawings = data.drawings
          .map(normalizeDrawing)
          .filter(Boolean);
      }
    }

    if (
      requestId !== drawingsRequestId ||
      symbolAtStart !== currentSymbol ||
      userAtStart !== (currentUser?.id || null)
    ) {
      return;
    }

    selectedDrawingId = null;

    saveLocalDrawings();
    renderDrawings();

  } catch (error) {
    console.error("Ошибка loadDrawings():", error);

  } finally {
    if (requestId === drawingsRequestId) {
      isLoadingDrawings = false;
    }
  }
}

  // ============================================================
  // Save drawings
  // ============================================================

  async function saveDrawings(showMessage = true) {
    drawings = normalizeDrawings(drawings);

    saveLocalDrawings();

    if (currentUser && supabaseClient) {
      try {
        const { error } = await supabaseClient
          .from("chart_drawings")
          .upsert({
            user_id: currentUser.id,
            symbol: currentSymbol,
            interval: DRAWINGS_INTERVAL,
            drawings: drawings
          }, {
            onConflict: "user_id,symbol,interval"
          });

        if (error) {
          console.error("Supabase save error:", error);

          showToast(
            "Сохранено локально. Ошибка Supabase: " +
            error.message
          );

          return;
        }

      } catch (error) {
        console.error("Save drawings error:", error);
        showToast("Ошибка сохранения рисунков.");
        return;
      }
    }

    if (showMessage) {
      showToast("Рисунки сохранены.");
    }
  }

  // ============================================================
  // Render drawings
  // ============================================================

  function clearRenderedDrawings() {
    if (!chart) return;

    renderedDrawingSeries.forEach((item) => {
      try {
        if (item.type === "priceLine") {
          item.series.removePriceLine(item.line);
        } else {
          chart.removeSeries(item.series);
        }
      } catch (error) {
        console.warn("Cannot remove drawing:", error);
      }
    });

    renderedDrawingSeries = [];
  }

  function renderDrawings() {
    if (!chart || !candleSeries) return;

    clearRenderedDrawings();

    drawings.forEach((drawing) => {
      if (!drawing.points.length) return;

      const isSelected = drawing.id === selectedDrawingId;
      const displayColor = isSelected ? "#00bfff" : drawing.color;

      try {
        if (drawing.type === "horizontal") {
          const line = candleSeries.createPriceLine({
            price: drawing.points[0].price,
            color: displayColor,
            lineWidth: isSelected ? 3 : 2,
            lineStyle: LightweightCharts.LineStyle.Solid,
            axisLabelVisible: true,
            title: isSelected ? "Выбрана" : " "
          });

          renderedDrawingSeries.push({
            type: "priceLine",
            series: candleSeries,
            line
          });
        }

        if (
          drawing.type === "trend" ||
          drawing.type === "ray"
        ) {
          if (drawing.points.length !== 2) return;

          const points = [...drawing.points].sort(
            (a, b) => a.time - b.time
          );

          const lineSeries = chart.addSeries(
            LightweightCharts.LineSeries,
            {
              color: displayColor,
              lineWidth: isSelected ? 3 : 2,
              lineStyle: LightweightCharts.LineStyle.Solid,
              crosshairMarkerVisible: true,
              lastValueVisible: false,
              priceLineVisible: false
            }
          );

          lineSeries.setData(
            points.map((point) => ({
              time: point.time,
              value: point.price
            }))
          );

          renderedDrawingSeries.push({
            type: "series",
            series: lineSeries
          });
        }

      } catch (error) {
        console.error("Drawing rendering error:", error);
      }
    });

    renderDrawingList();
    renderAutomaticTrendlines();
    renderSupportResistance();
  }

// ============================================================
// Automatic trendline calculations
// ============================================================

function findSwingPoints(
  sourceCandles,
  left = AUTO_TREND_CONFIG.pivotLeft,
  right = AUTO_TREND_CONFIG.pivotRight,
  options = {}
) {
  const highs = [];
  const lows = [];
  const allowPlateau = options.allowPlateau === true;

  for (let i = left; i < sourceCandles.length - right; i++) {
    const current = sourceCandles[i];
    const from = i - left;
    const to = i + right;
    let isHigh = true;
    let isLow = true;
    let hasLowerHighNeighbor = false;
    let hasHigherLowNeighbor = false;
    const equalHighIndices = [];
    const equalLowIndices = [];

    for (let j = from; j <= to; j++) {
      if (j === i) continue;
      const neighbor = sourceCandles[j];

      if (neighbor.high > current.high) isHigh = false;
      if (neighbor.high < current.high) hasLowerHighNeighbor = true;
      if (neighbor.high === current.high) equalHighIndices.push(j);

      if (neighbor.low < current.low) isLow = false;
      if (neighbor.low > current.low) hasHigherLowNeighbor = true;
      if (neighbor.low === current.low) equalLowIndices.push(j);
    }

    if (allowPlateau) {
      // Equal-height/equal-low plateaus produce one central swing point,
      // rather than losing the whole extremum because adjacent candles tie.
      const highPlateau = [i, ...equalHighIndices].sort((a, b) => a - b);
      const lowPlateau = [i, ...equalLowIndices].sort((a, b) => a - b);
      const isPlateauHighCenter = highPlateau[Math.floor(highPlateau.length / 2)] === i;
      const isPlateauLowCenter = lowPlateau[Math.floor(lowPlateau.length / 2)] === i;
      isHigh = isHigh && hasLowerHighNeighbor && isPlateauHighCenter;
      isLow = isLow && hasHigherLowNeighbor && isPlateauLowCenter;
    } else {
      // Preserve the original strict-pivot behavior for trendline detection.
      isHigh = isHigh && equalHighIndices.length === 0;
      isLow = isLow && equalLowIndices.length === 0;
    }

    if (isHigh) highs.push({ index: i, time: current.time, price: current.high });
    if (isLow) lows.push({ index: i, time: current.time, price: current.low });
  }

  return { highs, lows };
}

// Add the absolute high/low of the analyzed history independently
// from local swing detection. A major crash/reversal wick must not be lost
// merely because it is not a strict local pivot.
function includeAbsoluteHistoricalExtremes(sourceCandles, highs, lows) {
  if (!Array.isArray(sourceCandles) || !sourceCandles.length) return { highs, lows };
  let highest = null;
  let lowest = null;
  sourceCandles.forEach((candle, index) => {
    if (!Number.isFinite(candle.high) || !Number.isFinite(candle.low)) return;
    if (!highest || candle.high > highest.price) highest = { index, time: candle.time, price: candle.high };
    if (!lowest || candle.low < lowest.price) lowest = { index, time: candle.time, price: candle.low };
  });
  const resultHighs = [...highs];
  const resultLows = [...lows];
  if (highest && !resultHighs.some(point => point.index === highest.index)) resultHighs.push(highest);
  if (lowest && !resultLows.some(point => point.index === lowest.index)) resultLows.push(lowest);
  return { highs: resultHighs, lows: resultLows };
}

// ============================================================
// Support / Resistance calculations from 1H candles
// ============================================================

function buildPriceZones(points, side, currentPrice, options = {}) {
  if (!points.length || !Number.isFinite(currentPrice)) {
    return [];
  }
  const filterByCurrent = options.filterByCurrent !== false;
  const maxZones = options.maxZones === Infinity
    ? Infinity
    : Number.isFinite(options.maxZones)
      ? Math.max(0, options.maxZones)
      : SUPPORT_RESISTANCE_CONFIG.maxZonesPerSide;

  const sorted = [...points].sort(
    (a, b) => a.price - b.price
  );

  // Cluster only extrema whose complete price span remains inside
  // the configured tolerance. This prevents chain-merging distant peaks.
  const clusters = [];
  sorted.forEach((point) => {
    let cluster = clusters.find((item) => {
      const candidateMin = Math.min(item.minPrice, point.price);
      const candidateMax = Math.max(item.maxPrice, point.price);
      const reference = (candidateMin + candidateMax) / 2;
      return reference > 0 &&
        (candidateMax - candidateMin) / reference * 100 <=
          SUPPORT_RESISTANCE_CONFIG.clusterPercent;
    });

    if (!cluster) {
      cluster = { total: 0, count: 0, minPrice: point.price, maxPrice: point.price, points: [] };
      clusters.push(cluster);
    }
    cluster.total += point.price;
    cluster.count++;
    cluster.minPrice = Math.min(cluster.minPrice, point.price);
    cluster.maxPrice = Math.max(cluster.maxPrice, point.price);
    cluster.points.push(point);
  });

  const globalExtreme = points.reduce((best, point) => {
    if (!best) return point;
    return side === "resistance"
      ? (point.price > best.price ? point : best)
      : (point.price < best.price ? point : best);
  }, null);

  const zones = clusters
    .map((cluster) => {
      const center = cluster.total / cluster.count;
      const indices = cluster.points.map(point => point.index).filter(Number.isFinite);
      const firstIndex = indices.length ? Math.min(...indices) : null;
      const lastIndex = indices.length ? Math.max(...indices) : null;
      const isGlobalExtreme = !!globalExtreme &&
        cluster.points.some(point => point.index === globalExtreme.index);
      // A single highest/lowest swing of the full analysed history is retained
      // as an important historical level even without a second touch.
      if (cluster.count < SUPPORT_RESISTANCE_CONFIG.minTouches && !isGlobalExtreme) {
        return null;
      }
      return {
        center,
        lower: center,
        upper: center,
        touches: cluster.count,
        isHistoricalExtreme: isGlobalExtreme,
        firstIndex,
        lastIndex,
        timeSpan: firstIndex !== null && lastIndex !== null ? lastIndex - firstIndex : 0,
        extrema: cluster.points.map(point => ({
          index: point.index,
          time: point.time,
          price: point.price
        }))
      };
    })
    .filter(Boolean);

  // Merge nearby candidate levels for display. The full span of a merged
  // group must stay within the configured percentage (no chain merging).
  const mergeSorted = [...zones].sort((a, b) => a.center - b.center);
  const mergedZones = [];
  mergeSorted.forEach(zone => {
    const last = mergedZones[mergedZones.length - 1];
    if (last) {
      const minPrice = Math.min(last.minPrice, zone.center);
      const maxPrice = Math.max(last.maxPrice, zone.center);
      const midpoint = (minPrice + maxPrice) / 2;
      const spanPercent = midpoint > 0 ? (maxPrice - minPrice) / midpoint * 100 : Infinity;
      if (spanPercent <= SUPPORT_RESISTANCE_CONFIG.mergeNearbyLevelsPercent) {
        const combinedTouches = last.touches + zone.touches;
        last.center = (last.center * last.touches + zone.center * zone.touches) / combinedTouches;
        last.touches = combinedTouches;
        last.minPrice = minPrice;
        last.maxPrice = maxPrice;
        last.isHistoricalExtreme = last.isHistoricalExtreme || zone.isHistoricalExtreme;
        last.firstIndex = last.firstIndex === null ? zone.firstIndex
          : zone.firstIndex === null ? last.firstIndex : Math.min(last.firstIndex, zone.firstIndex);
        last.lastIndex = last.lastIndex === null ? zone.lastIndex
          : zone.lastIndex === null ? last.lastIndex : Math.max(last.lastIndex, zone.lastIndex);
        last.timeSpan = last.firstIndex !== null && last.lastIndex !== null
          ? last.lastIndex - last.firstIndex : 0;
        last.extrema.push(...zone.extrema);
        return;
      }
    }
    mergedZones.push({ ...zone, minPrice: zone.center, maxPrice: zone.center, extrema: [...zone.extrema] });
  });

  // Filter by current price, then number from the nearest level outward:
  // R1/S1 are nearest; R2/S2 and R3/S3 are progressively farther away.
  const filtered = filterByCurrent
    ? mergedZones.filter(zone => side === "support"
        ? zone.center < currentPrice
        : zone.center > currentPrice)
    : mergedZones;

  filtered.sort((a, b) => side === "support"
    ? b.center - a.center
    : a.center - b.center
  );

  if (maxZones === Infinity || filtered.length <= maxZones) {
    return filtered;
  }

  const selected = filtered.slice(0, maxZones);
  // Keep the absolute historical extreme visible even when it is farther
  // away than the nearest-level display limit. Replace the farthest regular
  // level, preserving the nearest levels and the historical extreme.
  const historicalExtreme = filtered.find(zone => zone.isHistoricalExtreme);
  if (historicalExtreme && !selected.includes(historicalExtreme) && selected.length) {
    selected[selected.length - 1] = historicalExtreme;
    selected.sort((a, b) => side === "support"
      ? b.center - a.center
      : a.center - b.center
    );
  }

  return selected;
}

// Shared S/R calculator used by the chart and entry scanner.
// Input bars: {time, high, low, close}; output matches chart zone objects.
window.calculateCryptoChartSupportResistance = function(sourceCandles,currentPrice,options={}) {
  if(!Array.isArray(sourceCandles)||sourceCandles.length<20||!Number.isFinite(currentPrice)){
    return {supports:[],resistances:[]};
  }
  const swings = findSwingPoints(sourceCandles,SUPPORT_RESISTANCE_CONFIG.pivotLeft,SUPPORT_RESISTANCE_CONFIG.pivotRight,{allowPlateau:true});
  const { highs, lows } = includeAbsoluteHistoricalExtremes(sourceCandles, swings.highs, swings.lows);
  const zoneOptions=options.allZones
    ?{filterByCurrent:false,maxZones:Infinity}
    :{};
  return {
    supports:buildPriceZones(lows,"support",currentPrice,zoneOptions),
    resistances:buildPriceZones(highs,"resistance",currentPrice,zoneOptions)
  };
};

function calculateSupportResistance() {
  if (hourlyCandles.length < 20 || !candles.length) {
    return {
      supports: [],
      resistances: []
    };
  }

  // Последняя часовая свеча может быть незакрытой.
  const closedHourlyCandles = hourlyCandles.slice(0, -1);

  const swings = findSwingPoints(
    closedHourlyCandles,
    SUPPORT_RESISTANCE_CONFIG.pivotLeft,
    SUPPORT_RESISTANCE_CONFIG.pivotRight,
    { allowPlateau: true }
  );
  const { highs, lows } = includeAbsoluteHistoricalExtremes(
    closedHourlyCandles,
    swings.highs,
    swings.lows
  );

  const currentPrice = candles[candles.length - 1].close;

  const supports = buildPriceZones(
    lows,
    "support",
    currentPrice
  );

  const resistances = buildPriceZones(
    highs,
    "resistance",
    currentPrice
  );

  return {
    supports,
    resistances
  };
}

// ============================================================
// Render support and resistance zones
// ============================================================

function clearSupportResistance() {
  if (!candleSeries) return;

  supportResistanceLines.forEach((item) => {
    try {
      candleSeries.removePriceLine(item);
    } catch (error) {
      console.warn(
        "Cannot remove support/resistance line:",
        error
      );
    }
  });

  supportResistanceLines = [];
}

function renderSupportResistance() {
  clearSupportResistance();

  if (
    !SUPPORT_RESISTANCE_CONFIG.enabled ||
    !showSupportResistance ||
    !chart ||
    !candleSeries ||
    !hourlyCandles.length ||
    !candles.length
  ) {
    return;
  }

  const { supports, resistances } =
    calculateSupportResistance();

  function drawZone(zone, color, label) {
    const line = candleSeries.createPriceLine({
      price: zone.center,
      color,
      lineWidth: 1,
      lineStyle: LightweightCharts.LineStyle.Dashed,
      axisLabelVisible: true,
      title: label
    });
    supportResistanceLines.push(line);
  }

  supports.forEach((zone, index) => {
    drawZone(
      zone,
      SUPPORT_RESISTANCE_CONFIG.supportColor,
      `S${index + 1}`
    );
  });

  resistances.forEach((zone, index) => {
    drawZone(
      zone,
      SUPPORT_RESISTANCE_CONFIG.resistanceColor,
      `R${index + 1}`
    );
  });

  console.log("SUPPORT / RESISTANCE", {
    supports,
    resistances
  });
}
  
// ============================================================
// Validate automatic trendline touches
// ============================================================


function validateTrendTouches(
  first,
  second,
  sourceCandles,
  type,
  minTouches = AUTO_TREND_CONFIG.minTouches
) {
  const distance = second.index - first.index;

  if (distance <= 0) {
    return {
      valid: false,
      touches: 0,
      broken: false,
      breakout: null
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
  let breakout = null;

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

    if (!Number.isFinite(expectedPrice) || expectedPrice <= 0) {
      continue;
    }

    const brokenBeforeSecond =
      type === "high"
        ? candle.close >= expectedPrice * (1 + breakoutTolerance)
        : candle.close <= expectedPrice * (1 - breakoutTolerance);

    if (brokenBeforeSecond) {
      return {
        valid: false,
        touches,
        broken: false,
        breakout: null
      };
    }
  }

  // Ищем касания и первый подтверждённый пробой.
  for (
    let i = second.index + 1;
    i < sourceCandles.length;
    i++
  ) {
    const candle = sourceCandles[i];
    if (!candle) continue;

    const expectedPrice =
      first.price + slope * (i - first.index);

    if (!Number.isFinite(expectedPrice) || expectedPrice <= 0) {
      continue;
    }

    let direction = null;

    if (
      type === "high" &&
      candle.close >= expectedPrice * (1 + breakoutTolerance)
    ) {
      direction = "BULLISH";
    }

    if (
      type === "low" &&
      candle.close <= expectedPrice * (1 - breakoutTolerance)
    ) {
      direction = "BEARISH";
    }

    if (direction) {
      breakout = {
        index: i,
        time: candle.time,
        candleClose: candle.close,
        trendlinePrice: expectedPrice,
        direction
      };

      break;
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
    valid:
      !breakout &&
      touches >= minTouches,
    touches,
    broken: Boolean(breakout),
    breakout
  };
}

  
// ============================================================
// Render automatic trendlines
// ============================================================

function clearAutomaticTrendlines() {
  if (chart) {
    automaticTrendSeries.forEach((series) => {
      try {
        chart.removeSeries(series);
      } catch (error) {
        console.warn(
          "Cannot remove automatic trendline:",
          error
        );
      }
    });
  }

  automaticTrendSeries = [];

  if (automaticTrendMarkers) {
    try {
      automaticTrendMarkers.setMarkers([]);
    } catch (error) {
      console.warn(
        "Cannot clear automatic trend markers:",
        error
      );
    }
  }

  if (combatTrendMarkers) {
    try {
      combatTrendMarkers.setMarkers([]);
    } catch (error) {
      console.warn("Cannot clear combat trend markers:", error);
    }
  }
}

function drawSavedBrokenAutomaticTrendlines() {
  if (
    !chart ||
    !candleSeries ||
    currentInterval !== AUTO_TREND_CONFIG.interval
  ) {
    return;
  }

  loadAutomaticBrokenTrends();

  const availableTimes = new Set(
    candles.map((candle) => candle.time)
  );

  const items = automaticBrokenTrends.filter(
    (item) =>
      item.symbol === currentSymbol &&
      item.interval === currentInterval
  );

  const markers = [];

  items.forEach((item) => {
    const first = item.trend.first;
    const second = item.trend.second;
    const event = item.event;

    const firstTime = Number(first.time);
    const secondTime = Number(second.time);
    const eventTime = Number(event.candleTime);

    const firstPrice = Number(first.price);
    const secondPrice = Number(second.price);
    const eventPrice = Number(event.trendlinePrice);

    if (
      !Number.isFinite(firstTime) ||
      !Number.isFinite(secondTime) ||
      !Number.isFinite(eventTime) ||
      !Number.isFinite(firstPrice) ||
      !Number.isFinite(secondPrice) ||
      !Number.isFinite(eventPrice) ||
      !(firstTime < secondTime && secondTime < eventTime) ||
      !availableTimes.has(eventTime)
    ) {
      return;
    }

    const color =
      item.type === "descending"
        ? AUTO_TREND_CONFIG.descendingColor
        : AUTO_TREND_CONFIG.ascendingColor;

    const lineSeries = chart.addSeries(
      LightweightCharts.LineSeries,
      {
        color,
        lineWidth: 2,
        lineStyle: LightweightCharts.LineStyle.Dashed,
        crosshairMarkerVisible: false,
        lastValueVisible: false,
        priceLineVisible: false
      }
    );

    lineSeries.setData([
      {
        time: firstTime,
        value: firstPrice
      },
      {
        time: secondTime,
        value: secondPrice
      },
      {
        time: eventTime,
        value: eventPrice
      }
    ]);

    automaticTrendSeries.push(lineSeries);

    const bullish = event.direction === "BULLISH";

    markers.push({
      time: eventTime,
      position: bullish ? "belowBar" : "aboveBar",
      color: bullish ? "#00c853" : "#ff5252",
      shape: bullish ? "arrowUp" : "arrowDown",
      text: "ПРОБИТА"
    });
  });

  markers.sort((a, b) => a.time - b.time);

  if (
    typeof LightweightCharts.createSeriesMarkers ===
    "function"
  ) {
    if (automaticTrendMarkers) {
      automaticTrendMarkers.setMarkers(markers);
    } else if (markers.length) {
      automaticTrendMarkers =
        LightweightCharts.createSeriesMarkers(
          candleSeries,
          markers
        );
    }
  } else if (markers.length) {
    console.warn(
      "Series markers plugin is unavailable."
    );
  }

  console.log("BROKEN TRENDLINES RENDERED", {
    symbol: currentSymbol,
    count: items.length,
    visibleMarkers: markers.length
  });
}



function updateCombatTrendStatus() {
  const container = $("combatTrendStatus");
  if (!container) return;
  if (!COMBAT_TREND_DISPLAY_ENABLED) {
    container.replaceChildren();
    container.style.display = "none";
    return;
  }
  container.style.display = "";
  container.replaceChildren();

  const title = document.createElement("strong");
  title.className = "combat-trend-title";
  title.textContent = "Боевой тренд";
  container.appendChild(title);

  if (currentInterval !== AUTO_TREND_CONFIG.interval) {
    const note = document.createElement("span");
    note.className = "combat-trend-note";
    note.textContent = "Проверка выполняется на 15м";
    container.appendChild(note);
    return;
  }

  const closedCandles = candles.slice(0, -1);
  const entries = [
    { trend: automaticTrendState.ascending, direction: "ascending", label: "Восходящий" },
    { trend: automaticTrendState.descending, direction: "descending", label: "Нисходящий" }
  ].filter((item) => item.trend);

  const eligible = entries
    .filter((item) => hasMinimumCombatTrendLength(item.trend, closedCandles))
    .map((item) => ({
      ...item,
      result: evaluateCombatTrend(item.trend, item.direction, closedCandles, 1)
    }))
    .filter((item) => item.result.status === "candidate" || item.result.status === "waiting_return");

  if (!eligible.length) {
    const note = document.createElement("span");
    note.className = "combat-trend-note";
    note.textContent = "Боевой тренд не обнаружен: нет линии длиной от 12 свечей без нарушения.";
    container.appendChild(note);
    return;
  }

  eligible.forEach((item) => {
    const result = item.result;
    const row = document.createElement("span");
    row.className = "combat-trend-row";
    const direction = document.createElement("b");
    direction.textContent = item.label + ": ";
    const status = document.createElement("span");
    const trendBars = closedCandles.length - item.trend.first.index;
    if (result.status === "candidate") {
      status.className = "combat-trend-valid";
      status.textContent =
        trendBars + " свечей; возвратов к линии: " + result.returnCount +
        " (минимум " + COMBAT_TREND_MIN_RETURNS + "); последний " +
        result.barsSinceLastReturn + " свечей назад; допуск " +
        COMBAT_TREND_RETURN_TOLERANCE_PERCENT.toFixed(2) +
        "%; прокол до " +
        result.maxObservedWickPiercePercent.toFixed(2) + "%.";
    } else {
      status.className = "combat-trend-note";
      status.textContent =
        trendBars + " свечей; подтверждено возвратов: " + result.returnCount +
        "/" + COMBAT_TREND_MIN_RETURNS + "; нужно ещё " +
        Math.max(0, COMBAT_TREND_MIN_RETURNS - result.returnCount) +
        ". Допуск " + COMBAT_TREND_RETURN_TOLERANCE_PERCENT.toFixed(2) +
        "%; текущая дистанция " + result.latestDistancePercent.toFixed(2) +
        "%. Интервалы между возвратами не ограничены.";
    }
    row.append(direction, status);
    container.appendChild(row);
  });
}

// ============================================================
// Automatic trendline rendering
// ============================================================

function renderAutomaticTrendlines() {
  clearAutomaticTrendlines();
  loadAutomaticBrokenTrends();

  automaticTrendState = {
    descending: null,
    ascending: null
  };

  if (
    !chart ||
    !candleSeries ||
    currentInterval !== AUTO_TREND_CONFIG.interval ||
    !AUTO_TREND_CONFIG.enabled ||
    candles.length < AUTO_TREND_CONFIG.minLength + 1
  ) {
    updateCombatTrendStatus();
    return;
  }

  // Используем только закрытые свечи.
  const analysisCandles = candles.slice(0, -1);

  const { highs, lows } =
    findSwingPoints(analysisCandles);

  const trends = findAutomaticTrend(
    highs,
    lows,
    analysisCandles
  );

  // Исключаем уже пробитые линии.
  function getValidTrend(trend, type) {
    if (!trend) return null;

    const key = getAutomaticTrendKey(trend, type);

    if (automaticInvalidatedTrendKeys.has(key)) {
      return null;
    }

    return trend;
  }

  // Основные нисходящие и восходящие линии.
  const descendingPrimary =
    getValidTrend(trends.descendingPrimary, "descending");

  const ascendingPrimary =
    getValidTrend(trends.ascendingPrimary, "ascending");

  // Локальные нисходящие и восходящие линии.
  const descendingLocal =
    getValidTrend(trends.descendingLocal, "descending");

  const ascendingLocal =
    getValidTrend(trends.ascendingLocal, "ascending");

  // Сохраняем прежние ссылки для логики автоматических сигналов.
  const descending =
    getValidTrend(trends.descending, "descending");

  const ascending =
    getValidTrend(trends.ascending, "ascending");

  automaticTrendState = {
    descending,
    ascending
  };

  updateCombatTrendStatus();

function describeTrend(trend) {
  if (!trend) return null;

  return {
    first: {
      time: new Date(trend.first.time * 1000).toISOString(),
      price: trend.first.price
    },
    second: {
      time: new Date(trend.second.time * 1000).toISOString(),
      price: trend.second.price
    },
    bars: trend.second.index - trend.first.index,
    touches: trend.touches,
    trendClass: trend.trendClass
  };
}

console.log("AUTO TREND CLASS DETAILS", {
  symbol: currentSymbol,
  interval: currentInterval,
  descendingPrimary: describeTrend(descendingPrimary),
  descendingLocal: describeTrend(descendingLocal),
  ascendingPrimary: describeTrend(ascendingPrimary),
  ascendingLocal: describeTrend(ascendingLocal)
});


  function drawTrend(trend, color, trendClass, isCombatCandidate = false) {
    if (!trend) return;

    const { first, second } = trend;

    const barsBetween =
      second.index - first.index;

    if (
      barsBetween < AUTO_TREND_CONFIG.minDistance ||
      barsBetween > AUTO_TREND_CONFIG.maxLength
    ) {
      return;
    }

    const slope =
      (second.price - first.price) / barsBetween;

    const secondsPerBar =
      (second.time - first.time) / barsBetween;

    if (
      !Number.isFinite(secondsPerBar) ||
      secondsPerBar <= 0
    ) {
      return;
    }

    // Заканчиваем линию на последней закрытой свече.
    // Не продлеваем локальные тренды в будущее искусственно.
    const availableBars =
      analysisCandles.length - 1 - first.index;

    if (availableBars <= 0) return;

    const lastClosedCandle =
      analysisCandles[analysisCandles.length - 1];

    const endTime = lastClosedCandle.time;

    const endPrice =
      first.price + slope * availableBars;

    if (
      !Number.isFinite(endPrice) ||
      endPrice <= 0
    ) {
      return;
    }

    const lineSeries = chart.addSeries(
      LightweightCharts.LineSeries,
      {
        color: isCombatCandidate ? "#f0b90b" : color,
        lineWidth: isCombatCandidate ? 4 : (trendClass === "primary" ? 3 : 2),
        lineStyle: LightweightCharts.LineStyle.Solid,
        crosshairMarkerVisible: false,
        lastValueVisible: false,
        priceLineVisible: false,
        title: isCombatCandidate ? "КАНДИДАТ БОЕВОГО ТРЕНДА — оценить движение свечей вдоль линии" : ""
      }
    );

    lineSeries.setData([
      {
        time: first.time,
        value: first.price
      },
      {
        time: endTime,
        value: endPrice
      }
    ]);

    automaticTrendSeries.push(lineSeries);
  }

  const combatCandidates = COMBAT_TREND_DISPLAY_ENABLED ? [
    { trend: ascending, direction: "ascending" },
    { trend: descending, direction: "descending" }
  ].filter((item) => item.trend &&
    hasMinimumCombatTrendLength(item.trend, analysisCandles) &&
    evaluateCombatTrend(item.trend, item.direction, analysisCandles, 1).status === "candidate") : [];
  // Сопоставляем линии по временным и ценовым координатам опорных точек,
  // а не по ссылке на объект: выбранная основная линия может быть копией кандидата.
  const isCandidate = (trend) => {
    if (!COMBAT_TREND_DISPLAY_ENABLED || !trend?.first || !trend?.second) return false;
    return combatCandidates.some((item) => {
      const candidate = item.trend;
      if (!candidate?.first || !candidate?.second) return false;
      return (
        candidate.first.time === trend.first.time &&
        candidate.second.time === trend.second.time &&
        Math.abs(candidate.first.price - trend.first.price) < 1e-10 &&
        Math.abs(candidate.second.price - trend.second.price) < 1e-10
      );
    });
  };

  // Формально целые линии выделяются отдельно; это только кандидаты для визуальной оценки.
  drawTrend(descendingPrimary, AUTO_TREND_CONFIG.descendingColor, "primary", isCandidate(descendingPrimary));
  drawTrend(ascendingPrimary, AUTO_TREND_CONFIG.ascendingColor, "primary", isCandidate(ascendingPrimary));
  drawTrend(descendingLocal, AUTO_TREND_CONFIG.descendingColor, "local", isCandidate(descendingLocal));
  drawTrend(ascendingLocal, AUTO_TREND_CONFIG.ascendingColor, "local", isCandidate(ascendingLocal));

  if (!COMBAT_TREND_DISPLAY_ENABLED && combatTrendMarkers) {
    combatTrendMarkers.setMarkers([]);
  }

  if (COMBAT_TREND_DISPLAY_ENABLED && combatCandidates.length && typeof LightweightCharts.createSeriesMarkers === "function") {
    const last = analysisCandles[analysisCandles.length - 1];
    const markers = combatCandidates.map((item) => ({
      time: last.time,
      position: item.direction === "ascending" ? "belowBar" : "aboveBar",
      color: "#f0b90b",
      shape: "circle",
      text: "КАНДИДАТ БОЕВОГО ТРЕНДА — оценить движение вдоль линии"
    }));
    if (combatTrendMarkers) combatTrendMarkers.setMarkers(markers);
    else combatTrendMarkers = LightweightCharts.createSeriesMarkers(candleSeries, markers);
  }

  // Исторические пробитые линии остаются пунктирными.
  drawSavedBrokenAutomaticTrendlines();
}

// ============================================================
// Find automatic descending and ascending trendlines
// ============================================================


function findAutomaticTrend(highs, lows, sourceCandles) {
  let descending = null;
  let ascending = null;
  
  let descendingPrimary = null;
  let descendingLocal = null;

  let ascendingPrimary = null;
  let ascendingLocal = null;
  
  let brokenDescending = null;
  let brokenAscending = null;

  const maxCandidates = 60;

let bestDescendingScore = -Infinity;
let bestAscendingScore = -Infinity;

let bestPrimaryDescendingScore = -Infinity;
let bestLocalDescendingScore = -Infinity;

let bestPrimaryAscendingScore = -Infinity;
let bestLocalAscendingScore = -Infinity;

let bestBrokenDescendingScore = -Infinity;
let bestBrokenAscendingScore = -Infinity;
const descendingPrimaryCandidates = [];
const descendingLocalCandidates = [];

const ascendingPrimaryCandidates = [];
const ascendingLocalCandidates = [];
  
  function getTrendClass(distance, touches) {
  return (
    distance >= AUTO_TREND_CONFIG.primaryMinDistance &&
    touches >= AUTO_TREND_CONFIG.primaryMinTouches
  )
    ? "primary"
    : "local";
}
  function areDuplicateTrends(firstTrend, secondTrend) {
  if (!firstTrend || !secondTrend) return false;

  const a = firstTrend;
  const b = secondTrend;

  const sharedFirst =
    a.first.index === b.first.index;

  const sharedSecond =
    a.second.index === b.second.index;

  const aDistance = a.second.index - a.first.index;
  const bDistance = b.second.index - b.first.index;

  if (aDistance <= 0 || bDistance <= 0) {
    return false;
  }

  const slopeA =
    (a.second.price - a.first.price) / aDistance;

  const slopeB =
    (b.second.price - b.first.price) / bDistance;

  const slopeDifference =
    Math.abs(slopeA - slopeB) /
    Math.max(Math.abs(slopeA), Math.abs(slopeB), 1e-12);

  const overlapStart = Math.max(
    a.first.index,
    b.first.index
  );

  const overlapEnd = Math.min(
    a.second.index,
    b.second.index
  );

  const overlapLength = Math.max(
    0,
    overlapEnd - overlapStart
  );

  const overlapRatio =
    overlapLength / Math.min(aDistance, bDistance);

  return (
    (sharedFirst || sharedSecond) &&
    slopeDifference <= 0.05 &&
    overlapRatio >= 0.8
  );
}
  


  
  const candidateDiagnostics = {
    descending: [],
    ascending: []
  };

  function addTrendDiagnostic(
    side,
    first,
    second,
    distance,
    movePercent,
    movePercentPer24h,
    validation,
    score
  ) {
    candidateDiagnostics[side].push({
      firstTime: new Date(first.time * 1000).toISOString(),
      secondTime: new Date(second.time * 1000).toISOString(),
      firstPrice: first.price,
      secondPrice: second.price,
      bars: distance,
      touches: validation.touches,
      movePercent: Number(movePercent.toFixed(3)),
      speed24h: Number(movePercentPer24h.toFixed(3)),
      score: Number(score.toFixed(3)),
      status: validation.valid
        ? "active"
        : validation.broken
          ? "broken"
          : "rejected",
      breakoutTime: validation.breakout
        ? new Date(
            validation.breakout.time * 1000
          ).toISOString()
        : null
    });
  }


  // Сохраняем историческую линию после подтверждённого пробоя.
  function saveBrokenCandidate(candidate, type) {
    if (!candidate || !candidate.breakout) return;

    loadAutomaticBrokenTrends();

    const key = getAutomaticTrendKey(candidate, type);

    if (!key) return;

    // Не сохраняем одну и ту же линию повторно.
    if (
      automaticBrokenTrends.some(
        (item) => item.key === key
      )
    ) {
      return;
    }

    const breakout = candidate.breakout;

    const deviationPercent =
      (
        (breakout.candleClose - breakout.trendlinePrice) /
        breakout.trendlinePrice
      ) * 100;

    const item = {
      key,
      symbol: currentSymbol,
      interval: AUTO_TREND_CONFIG.interval,
      type,

      trend: {
        first: {
          index: candidate.first.index,
          time: candidate.first.time,
          price: candidate.first.price
        },
        second: {
          index: candidate.second.index,
          time: candidate.second.time,
          price: candidate.second.price
        }
      },

      event: {
        candleTime: breakout.time,
        candleClose: breakout.candleClose,
        trendlinePrice: breakout.trendlinePrice,
        deviationPercent,
        direction: breakout.direction
      },

      createdAt: Date.now()
    };

    automaticBrokenTrends.push(item);
    saveAutomaticBrokenTrends();

    console.log(
      "HISTORICAL BROKEN TREND SAVED",
      item
    );
  }

  // ==========================================================
  // DESCENDING — Lower Highs
  // ==========================================================

  const recentHighs = highs.slice(-maxCandidates);

  for (let i = recentHighs.length - 1; i >= 1; i--) {
    const second = recentHighs[i];

    for (let j = i - 1; j >= 0; j--) {
      const first = recentHighs[j];

      const distance = second.index - first.index;

      if (
        distance < AUTO_TREND_CONFIG.minDistance ||
        distance > AUTO_TREND_CONFIG.maxLength
      ) {
        continue;
      }

      if (second.price >= first.price) continue;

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

      const validation = validateTrendTouches(
        first,
        second,
        sourceCandles,
        "high"
      );

      const recency =
        second.index / sourceCandles.length;

      const score =
        validation.touches * 10 + recency;
addTrendDiagnostic(
  "descending",
  first,
  second,
  distance,
  movePercent,
  movePercentPer24h,
  validation,
  score
);
      
if (validation.valid) {
  const trendClass = getTrendClass(
    distance,
    validation.touches
  );

  const candidate = {
    first,
    second,
    touches: validation.touches,
    trendClass
  };

  if (score > bestDescendingScore) {
    bestDescendingScore = score;
    descending = candidate;
  }

  if (trendClass === "primary") {
    descendingPrimaryCandidates.push({
      ...candidate,
      score
    });
  } else {
    descendingLocalCandidates.push({
      ...candidate,
      score
    });
  }
} 
      else if (
        validation.broken &&
        validation.breakout &&
        validation.touches >= AUTO_TREND_CONFIG.minTouches
      ) {
        if (score > bestBrokenDescendingScore) {
          bestBrokenDescendingScore = score;

          brokenDescending = {
            first,
            second,
            touches: validation.touches,
            breakout: validation.breakout
          };
        }
      }
    }
  }

  // ==========================================================
  // ASCENDING — Higher Lows
  // ==========================================================

  const recentLows = lows.slice(-maxCandidates);

  for (let i = recentLows.length - 1; i >= 1; i--) {
    const second = recentLows[i];

    for (let j = i - 1; j >= 0; j--) {
      const first = recentLows[j];

      const distance = second.index - first.index;

      if (
        distance < AUTO_TREND_CONFIG.minDistance ||
        distance > AUTO_TREND_CONFIG.maxLength
      ) {
        continue;
      }

      if (second.price <= first.price) continue;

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
        AUTO_TREND_CONFIG.localAscendingMinTouches
      );

      const recency =
        second.index / sourceCandles.length;

      const score =
        validation.touches * 10 + recency;
addTrendDiagnostic(
  "ascending",
  first,
  second,
  distance,
  movePercent,
  movePercentPer24h,
  validation,
  score
);
      
if (validation.valid) {
  const trendClass = getTrendClass(
    distance,
    validation.touches
  );

  const candidate = {
    first,
    second,
    touches: validation.touches,
    trendClass
  };

  if (score > bestAscendingScore) {
    bestAscendingScore = score;
    ascending = candidate;
  }

  if (trendClass === "primary") {
    ascendingPrimaryCandidates.push({
      ...candidate,
      score
    });
  } else {
    ascendingLocalCandidates.push({
      ...candidate,
      score
    });
  }
} else if (
        validation.broken &&
        validation.breakout &&
        validation.touches >= AUTO_TREND_CONFIG.minTouches
      ) {
        if (score > bestBrokenAscendingScore) {
          bestBrokenAscendingScore = score;

          brokenAscending = {
            first,
            second,
            touches: validation.touches,
            breakout: validation.breakout
          };
        }
      }
    }
  }

  // Сохраняем лучшие исторические линии отдельно.
  

if (currentSymbol === "BLUAIUSDT") {
  const rows = candidateDiagnostics.ascending;
  
const activeAscending = rows
  .filter(item => item.status === "active")
  .sort((a, b) => b.score - a.score)
  .slice(0, 10);

console.log(
  "ACTIVE ASCENDING COUNT:",
  rows.filter(item => item.status === "active").length
);

console.log(
  "TOP ACTIVE ASCENDING",
  JSON.stringify(activeAscending, null, 2)
);
  
  const compact = (item) => ({
    firstTime: item.firstTime,
    secondTime: item.secondTime,
    firstPrice: item.firstPrice,
    secondPrice: item.secondPrice,
    bars: item.bars,
    touches: item.touches,
    movePercent: item.movePercent,
    speed24h: item.speed24h,
    score: item.score,
    status: item.status,
    breakoutTime: item.breakoutTime
  });

  const byScore = [...rows]
    .sort((a, b) => b.score - a.score)
    .slice(0, 10)
    .map(compact);

  const bySpeed = [...rows]
    .sort((a, b) => b.speed24h - a.speed24h)
    .slice(0, 10)
    .map(compact);

  console.log(
    "ASCENDING CANDIDATES FULL DATA",
    JSON.stringify({
      byScore,
      bySpeed
    }, null, 2)
  );
}


  // ============================================================
  // Выбор основных и локальных трендовых линий
  // Исключаем локальную линию, если она дублирует основную
  // ============================================================

  descendingPrimaryCandidates.sort((a, b) => b.score - a.score);
  descendingLocalCandidates.sort((a, b) => b.score - a.score);

  ascendingPrimaryCandidates.sort((a, b) => b.score - a.score);
  ascendingLocalCandidates.sort((a, b) => b.score - a.score);

  // Нисходящие линии
  descendingPrimary = descendingPrimaryCandidates[0] || null;

  descendingLocal =
    descendingLocalCandidates.find(
      candidate => !areDuplicateTrends(descendingPrimary, candidate)
    ) || null;

  // Восходящие линии
  ascendingPrimary = ascendingPrimaryCandidates[0] || null;

  ascendingLocal =
    ascendingLocalCandidates.find(
      candidate => !areDuplicateTrends(ascendingPrimary, candidate)
    ) || null;

  saveBrokenCandidate(brokenDescending, "descending");
  saveBrokenCandidate(brokenAscending, "ascending");

return {
  descending,
  ascending,

  descendingPrimary,
  descendingLocal,

  ascendingPrimary,
  ascendingLocal
};
}

  
  // ============================================================
  // Drawing list
  // ============================================================

  function renderDrawingList() {
    const container = $("drawingList");
    if (!container) return;

    container.innerHTML = "";

    setText("drawingCount", `${drawings.length} объектов`);

    if (!drawings.length) {
      const empty = document.createElement("span");
      empty.className = "empty-message";
      empty.textContent = "Пока нет нарисованных линий";
      container.appendChild(empty);
      return;
    }

    drawings.forEach((drawing) => {
      const item = document.createElement("div");

      item.className = "drawing-item";

      if (drawing.id === selectedDrawingId) {
        item.style.border = "1px solid #f0b90b";
        item.style.background = "rgba(240,185,11,0.08)";
      }

      const names = {
        horizontal: "Горизонтальная линия",
        trend: "Линия тренда",
        ray: "Луч"
      };

      const price = drawing.points[0]
        ? formatPrice(drawing.points[0].price)
        : "";

      item.innerHTML = `
        <span
          class="drawing-color"
          style="background:${escapeHTML(drawing.color)}"
        ></span>

        <span class="drawing-name">
          ${escapeHTML(names[drawing.type])}
          ${escapeHTML(price)}
        </span>

        <button
          type="button"
          data-delete-drawing="${escapeHTML(drawing.id)}"
          title="Удалить"
        >×</button>
      `;

      // Clicking the item selects the drawing.
      item.addEventListener("click", (event) => {
        if (event.target.closest("[data-delete-drawing]")) return;

        selectedDrawingId = drawing.id;
        setActiveTool("cursor");
        renderDrawings();
      });

      container.appendChild(item);
    });

    container.querySelectorAll("[data-delete-drawing]")
      .forEach((button) => {
        button.addEventListener("click", async (event) => {
          event.stopPropagation();

          const id = button.dataset.deleteDrawing;

          drawings = drawings.filter(
            (drawing) => drawing.id !== id
          );

          if (selectedDrawingId === id) {
            selectedDrawingId = null;
          }

          renderDrawings();
          await saveDrawings();
        });
      });
  }

  // ============================================================
  // Drawing selection and dragging
  // ============================================================

  function distanceToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;

    if (dx === 0 && dy === 0) {
      return Math.hypot(px - x1, py - y1);
    }

    const t = Math.max(
      0,
      Math.min(
        1,
        ((px - x1) * dx + (py - y1) * dy) /
        (dx * dx + dy * dy)
      )
    );

    const x = x1 + t * dx;
    const y = y1 + t * dy;

    return Math.hypot(px - x, py - y);
  }

  function getDrawingCoordinates(drawing) {
    return drawing.points.map((point) => ({
      x: chart.timeScale().timeToCoordinate(point.time),
      y: candleSeries.priceToCoordinate(point.price)
    }));
  }

  function findNearestDrawing(x, y) {
    let nearest = null;
    let minDistance = Infinity;

    drawings.forEach((drawing) => {
      const coordinates = getDrawingCoordinates(drawing);

      if (coordinates.some((point) => (
        point.x === null ||
        point.y === null ||
        !Number.isFinite(point.x) ||
        !Number.isFinite(point.y)
      ))) {
        return;
      }

      if (drawing.type === "horizontal") {
        const distance = Math.abs(y - coordinates[0].y);

        if (distance < minDistance && distance <= 12) {
          minDistance = distance;
          nearest = {
            id: drawing.id,
            handle: "whole"
          };
        }

        return;
      }

      // Check endpoints first.
      coordinates.forEach((point, index) => {
        const distance = Math.hypot(
          x - point.x,
          y - point.y
        );

        if (distance < minDistance && distance <= 13) {
          minDistance = distance;

          nearest = {
            id: drawing.id,
            handle: index === 0 ? "p0" : "p1"
          };
        }
      });

      // Check the line body.
      if (coordinates.length === 2) {
        const distance = distanceToSegment(
          x,
          y,
          coordinates[0].x,
          coordinates[0].y,
          coordinates[1].x,
          coordinates[1].y
        );

        if (distance < minDistance && distance <= 10) {
          minDistance = distance;

          nearest = {
            id: drawing.id,
            handle: "whole"
          };
        }
      }
    });

    return nearest;
  }

  function getChartCoordinates(event) {
    const container = $("chart");

    if (!container || !chart || !candleSeries) {
      return null;
    }

    const rect = container.getBoundingClientRect();

    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;

    const time = chart.timeScale().coordinateToTime(x);
    const price = candleSeries.coordinateToPrice(y);

    if (
      typeof time !== "number" ||
      !Number.isFinite(time) ||
      !Number.isFinite(price)
    ) {
      return null;
    }

    return { x, y, time, price };
  }

  function startDrawingDrag(event) {
    if (
      activeTool !== "cursor" ||
      event.button !== 0 ||
      drawingDragState
    ) {
      return;
    }

    const point = getChartCoordinates(event);
    if (!point) return;

    const nearest = findNearestDrawing(point.x, point.y);

    if (!nearest) {
      selectedDrawingId = null;
      renderDrawingList();
      return;
    }

    const drawing = drawings.find(
      (item) => item.id === nearest.id
    );

    if (!drawing) return;

    selectedDrawingId = drawing.id;

    drawingDragState = {
      id: drawing.id,
      handle: nearest.handle,
      startTime: point.time,
      startPrice: point.price,
      originalPoints: drawing.points.map((item) => ({
        time: item.time,
        price: item.price
      }))
    };

    const container = $("chart");

    if (container) {
      container.style.cursor = "grabbing";

      try {
        container.setPointerCapture(event.pointerId);
      } catch (_) {}
    }

    event.preventDefault();
    event.stopPropagation();

    renderDrawingList();
  }

  function moveDrawing(event) {
    if (!drawingDragState) return;

    const point = getChartCoordinates(event);
    if (!point) return;

    const state = drawingDragState;

    const drawing = drawings.find(
      (item) => item.id === state.id
    );

    if (!drawing) return;

    const deltaTime = point.time - state.startTime;
    const deltaPrice = point.price - state.startPrice;

    if (state.handle === "whole") {
      drawing.points = state.originalPoints.map((original) => ({
        time: original.time + deltaTime,
        price: original.price + deltaPrice
      }));
    } else {
      const index = state.handle === "p0" ? 0 : 1;

      drawing.points = state.originalPoints.map(
        (original, i) => {
          if (i !== index) return { ...original };

          return {
            time: point.time,
            price: point.price
          };
        }
      );
    }

    renderDrawings();

    event.preventDefault();
    event.stopPropagation();
  }

  async function finishDrawingDrag(event) {
    if (!drawingDragState) return;

    drawingDragState = null;

    const container = $("chart");

    if (container) {
      container.style.cursor = "default";

      try {
        if (container.hasPointerCapture(event.pointerId)) {
          container.releasePointerCapture(event.pointerId);
        }
      } catch (_) {}
    }

    await saveDrawings(false);

    showToast("Положение рисунка сохранено.");
  }

  function initDrawingDrag() {
    const container = $("chart");
    if (!container) return;

    container.addEventListener(
      "pointerdown",
      startDrawingDrag,
      true
    );

    container.addEventListener(
      "pointermove",
      moveDrawing,
      true
    );

    container.addEventListener(
      "pointerup",
      finishDrawingDrag,
      true
    );

    container.addEventListener(
      "pointercancel",
      finishDrawingDrag,
      true
    );
  }

  async function deleteSelectedDrawing() {
    if (!selectedDrawingId) {
      showToast("Сначала выберите рисунок.");
      return;
    }

    drawings = drawings.filter(
      (drawing) => drawing.id !== selectedDrawingId
    );

    selectedDrawingId = null;

    renderDrawings();
    await saveDrawings(false);

    showToast("Выбранный рисунок удалён.");
  }

  // ============================================================
  // Drawing tools
  // ============================================================

  function getSelectedDrawingColor() {
    return $("drawColor")?.value || "#f0b90b";
  }

// ============================================================
// Ruler measurement
// ============================================================

function clearRuler() {
  rulerStart = null;
  rulerEnd = null;

  if (rulerSvg) {
    rulerSvg.remove();
    rulerSvg = null;
  }

  rulerElements = null;

  const label = $("rulerLabel");
  if (label) {
    label.classList.add("hidden");
    label.textContent = "";
  }
}

function createRulerOverlay() {
  const container = $("chart");
  if (!container) return false;

  if (rulerSvg && rulerSvg.isConnected) {
    return true;
  }

  const ns = "http://www.w3.org/2000/svg";

  rulerSvg = document.createElementNS(ns, "svg");
  rulerSvg.setAttribute("class", "ruler-overlay");

  const line = document.createElementNS(ns, "line");

  const startCircle = document.createElementNS(ns, "circle");
  startCircle.setAttribute("r", "4");

  const endCircle = document.createElementNS(ns, "circle");
  endCircle.setAttribute("r", "4");

  rulerSvg.appendChild(line);
  rulerSvg.appendChild(startCircle);
  rulerSvg.appendChild(endCircle);

  container.appendChild(rulerSvg);

  rulerElements = {
    line,
    startCircle,
    endCircle
  };

  return true;
}

function formatRulerDuration(seconds) {
  let remaining = Math.max(0, Math.floor(seconds));

  const days = Math.floor(remaining / 86400);
  remaining %= 86400;

  const hours = Math.floor(remaining / 3600);
  remaining %= 3600;

  const minutes = Math.floor(remaining / 60);

  const parts = [];

  if (days) parts.push(`${days}д`);
  if (hours) parts.push(`${hours}ч`);
  if (minutes) parts.push(`${minutes}м`);

  if (!parts.length) {
    return `${Math.floor(seconds)}с`;
  }

  return parts.join(" ");
}

function getRulerBarDistance(start, end) {
  const firstIndex = candles.findIndex(
    (candle) => candle.time === start.time
  );

  const secondIndex = candles.findIndex(
    (candle) => candle.time === end.time
  );

  if (firstIndex < 0 || secondIndex < 0) {
    return "—";
  }

  return String(Math.abs(secondIndex - firstIndex));
}

function renderRuler() {
  if (!rulerStart || !rulerEnd || !chart || !candleSeries) {
    return;
  }

  if (!createRulerOverlay()) return;

  const container = $("chart");

  const x1 = chart.timeScale().timeToCoordinate(
    rulerStart.time
  );

  const x2 = chart.timeScale().timeToCoordinate(
    rulerEnd.time
  );

  const y1 = candleSeries.priceToCoordinate(
    rulerStart.price
  );

  const y2 = candleSeries.priceToCoordinate(
    rulerEnd.price
  );

  if (
    !Number.isFinite(x1) ||
    !Number.isFinite(x2) ||
    !Number.isFinite(y1) ||
    !Number.isFinite(y2)
  ) {
    return;
  }

  rulerSvg.setAttribute(
    "width",
    String(container.clientWidth)
  );

  rulerSvg.setAttribute(
    "height",
    String(container.clientHeight)
  );

  rulerSvg.setAttribute(
    "viewBox",
    `0 0 ${container.clientWidth} ${container.clientHeight}`
  );

  rulerElements.line.setAttribute("x1", x1);
  rulerElements.line.setAttribute("y1", y1);
  rulerElements.line.setAttribute("x2", x2);
  rulerElements.line.setAttribute("y2", y2);

  rulerElements.startCircle.setAttribute("cx", x1);
  rulerElements.startCircle.setAttribute("cy", y1);

  rulerElements.endCircle.setAttribute("cx", x2);
  rulerElements.endCircle.setAttribute("cy", y2);

  const priceDifference =
    rulerEnd.price - rulerStart.price;

  const percentDifference =
    rulerStart.price !== 0
      ? (priceDifference / rulerStart.price) * 100
      : 0;

  const timeDifference = Math.abs(
    rulerEnd.time - rulerStart.time
  );

  const barDistance = getRulerBarDistance(
    rulerStart,
    rulerEnd
  );

  const priceSign = priceDifference > 0 ? "+" : "";

  const percentSign = percentDifference > 0 ? "+" : "";

  const label = $("rulerLabel");

  if (!label) return;

  label.textContent =
    `Δ цены: ${priceSign}${formatPrice(priceDifference)}` +
    ` (${percentSign}${percentDifference.toFixed(2)}%)` +
    ` · Свечей: ${barDistance}` +
    ` · Время: ${formatRulerDuration(timeDifference)}`;

  label.classList.remove("hidden");

  const labelLeft = Math.max(
    4,
    Math.min(
      container.clientWidth - label.offsetWidth - 4,
      x2 + 12
    )
  );

  const labelTop = Math.max(
    4,
    Math.min(
      container.clientHeight - label.offsetHeight - 4,
      y2 + 12
    )
  );

  label.style.left = `${labelLeft}px`;
  label.style.top = `${labelTop}px`;
}

function updateRulerPreview(param) {
  if (
    activeTool !== "ruler" ||
    !rulerStart ||
    !param ||
    !param.point ||
    !param.time
  ) {
    return;
  }

  const point = getChartPoint(param);

  if (!point) return;

  rulerEnd = point;
  renderRuler();
}
  

function setActiveTool(tool) {
  const previousTool = activeTool;

  if (previousTool === "ruler" && tool !== "ruler") {
    clearRuler();
  }

  if (tool === "ruler") {
    clearRuler();
  }

  activeTool = tool;
  drawingStart = null;
  drawingDragState = null;

  document.querySelectorAll("[data-tool]")
    .forEach((button) => {
      button.classList.toggle(
        "active",
        button.dataset.tool === tool
      );
    });

  const container = $("chart");

  if (container) {
    container.style.cursor =
      tool === "cursor" ? "default" : "crosshair";
  }

  if (tool === "cursor") {
    showToast("Выбор и перемещение рисунков.");
  }

  if (tool === "ruler") {
    showToast("Линейка: выберите первую точку.");
  } else if (tool && tool !== "cursor" && tool !== "delete") {
    selectedDrawingId = null;
    showToast("Выберите точку на графике.");
  }
}

  function getChartPoint(param) {
    if (!param || !param.point || !param.time) {
      return null;
    }

    const price = candleSeries.coordinateToPrice(
      param.point.y
    );

    if (!Number.isFinite(price)) return null;
    if (typeof param.time !== "number") return null;

    return {
      time: param.time,
      price
    };
  }


async function handleChartClick(param) {
  if (!activeTool || !chart || !candleSeries) return;

  const point = getChartPoint(param);
  if (!point) return;

  if (activeTool === "cursor") return;

  if (activeTool === "delete") {
    deleteNearestDrawing(point);
    return;
  }

  // Ruler: select two points without saving a drawing
  if (activeTool === "ruler") {
    if (!rulerStart) {
      if (rulerSvg) {
        rulerSvg.remove();
        rulerSvg = null;
        rulerElements = null;
      }

      rulerStart = point;
      rulerEnd = point;

      renderRuler();
      showToast("Линейка: выберите вторую точку.");
      return;
    }

    rulerEnd = point;
    renderRuler();

    setActiveTool("cursor");

    showToast("Измерение готово. Нажмите линейку, чтобы измерить снова.");
    return;
  }

  if (activeTool === "horizontal") {
    drawings.push({
      id: generateId(),
      type: "horizontal",
      color: getSelectedDrawingColor(),
      points: [point],
      createdAt: Date.now(),
      interval: currentInterval
    });

    setActiveTool("cursor");

    renderDrawings();
    await saveDrawings();

    return;
  }

  if (activeTool === "trend" || activeTool === "ray") {
    if (!drawingStart) {
      drawingStart = point;
      showToast("Выберите вторую точку.");
      return;
    }

    drawings.push({
      id: generateId(),
      type: activeTool,
      color: getSelectedDrawingColor(),
      points: [drawingStart, point],
      createdAt: Date.now(),
      interval: currentInterval
    });

    drawingStart = null;

    setActiveTool("cursor");

    renderDrawings();
    await saveDrawings();
  }
}

  function deleteNearestDrawing(point) {
    if (!drawings.length) {
      showToast("Нет рисунков для удаления.");
      return;
    }

    let nearestIndex = -1;
    let nearestDistance = Infinity;

    const visibleRange = chart.timeScale().getVisibleRange();

    const timeRange = visibleRange
      ? Math.abs(visibleRange.to - visibleRange.from)
      : 3600;

    const recentCandles = candles.slice(-100);

    const priceRange = recentCandles.length
      ? Math.max(...recentCandles.map((c) => c.high)) -
        Math.min(...recentCandles.map((c) => c.low))
      : point.price * 0.01;

    const maxTimeDistance = timeRange * 0.04;
    const maxPriceDistance = priceRange * 0.04;

    drawings.forEach((drawing, index) => {
      const first = drawing.points[0];

      let distance;

      if (drawing.type === "horizontal") {
        distance =
          Math.abs(point.price - first.price) /
          Math.max(maxPriceDistance, 0.00000001);
      } else {
        const second = drawing.points[1];

        const middleTime = (first.time + second.time) / 2;
        const middlePrice = (first.price + second.price) / 2;

        const timeDistance =
          Math.abs(point.time - middleTime) /
          Math.max(maxTimeDistance, 1);

        const priceDistance =
          Math.abs(point.price - middlePrice) /
          Math.max(maxPriceDistance, 0.00000001);

        distance = Math.sqrt(
          timeDistance * timeDistance +
          priceDistance * priceDistance
        );
      }

      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestIndex = index;
      }
    });

    if (nearestIndex !== -1 && nearestDistance <= 2) {
      const removed = drawings.splice(nearestIndex, 1)[0];

      if (removed?.id === selectedDrawingId) {
        selectedDrawingId = null;
      }

      renderDrawings();
      saveDrawings();

      showToast("Рисунок удалён.");
    } else {
      showToast("Рядом с курсором нет рисунков.");
    }
  }

  // ============================================================
  // Drawing actions
  // ============================================================

  async function undoDrawing() {
    if (!drawings.length) {
      showToast("Нет рисунков для отмены.");
      return;
    }

    drawings.pop();
    selectedDrawingId = null;

    renderDrawings();
    await saveDrawings();
  }

  async function clearAllDrawings() {
    if (!drawings.length) {
      showToast("Нет рисунков.");
      return;
    }

    if (!confirm("Удалить все рисунки для этой пары?")) {
      return;
    }

    drawings = [];
    selectedDrawingId = null;

    renderDrawings();
    await saveDrawings();
  }

  function fitChart() {
    if (chart) chart.timeScale().fitContent();
  }

  // ============================================================
  // Symbol change
  // ============================================================

  async function changeSymbol(symbol) {
    if (!symbol || symbol === currentSymbol) return;

    if (!symbols.includes(symbol)) {
      showToast("Неизвестная торговая пара.");
      return;
    }
    
    // Отменяем актуальность предыдущего запроса Binance
    marketRequestId++;
    isLoadingMarket = false;
    // Отменяем предыдущую загрузку рисунков
    drawingsRequestId++;
    isLoadingDrawings = false;
    
    lastCandleTime = null;

    // Не переносим отметки формации предыдущего актива на новый график.
    // При переходе из карточки точки входа symbol совпадает, поэтому
    // целевая формация сохраняется и отображается после загрузки свечей.
    if (window.pendingCryptoFormation &&
        window.pendingCryptoFormation.symbol &&
        window.pendingCryptoFormation.symbol !== symbol) {
      window.pendingCryptoFormation = null;
      clearFormationOverlay();
    }

    currentSymbol = symbol;
    dailyMarketContext = null;
    clearDailyMarketOverlay();

    savePreferences();
    updateSymbolInterface();

    drawings = [];
    selectedDrawingId = null;
    clearRenderedDrawings();

    await loadMarketData();
    await loadHourlyCandles();
    await loadDrawings();
  }

  // ============================================================
  // Interval change
  // ============================================================

  async function changeInterval(interval) {
    if (
      !INTERVALS.includes(interval) ||
      interval === currentInterval
    ) {
      return;
    }

    // Отменяем актуальность предыдущего запроса Binance
    marketRequestId++;
    isLoadingMarket = false;
    lastCandleTime = null;
    
    currentInterval = interval;

    savePreferences();
    updateIntervalInterface();

    // Drawings are shared between timeframes.
    await loadMarketData();
    renderDrawings();
  }


  // ============================================================
  // Telegram connection
  // ============================================================

  // ============================================================
  // Telegram alert chart gallery
  // ============================================================

  const ALERT_CHARTS_PAGE_SIZE = 6;
  const ALERT_CHART_INTERVAL_MS = {
    "1m": 60_000,
    "5m": 300_000,
    "15m": 900_000,
    "1h": 3_600_000,
    "4h": 14_400_000,
    "1d": 86_400_000
  };

  function clearAlertMiniCharts() {
    alertMiniCharts.forEach((item) => {
      try { item.chart.remove(); } catch (error) {
        console.warn("Alert chart cleanup error:", error);
      }
    });
    alertMiniCharts = [];
  }

  function isVolumeTab(tab = activeMainTab) {
    return tab === "volume500";
  }

  function getVolumeThreshold(tab = activeMainTab) {
    return 500;
  }

  function stopVolumeSignalTitleAlert() {
    if (volumeSignalTitleTimer) {
      clearInterval(volumeSignalTitleTimer);
      volumeSignalTitleTimer = null;
    }
    volumeSignalTitleVisible = false;
    pendingVolumeSignalCount = 0;
    document.title = BASE_DOCUMENT_TITLE;
  }

  function startVolumeSignalTitleAlert(count) {
    pendingVolumeSignalCount = Math.max(pendingVolumeSignalCount, count);
    if (volumeSignalTitleTimer) return;

    const alertTitle = () => `🔔 Новый сигнал (${pendingVolumeSignalCount}) — CryptoChart`;
    volumeSignalTitleVisible = true;
    document.title = alertTitle();

    volumeSignalTitleTimer = setInterval(() => {
      volumeSignalTitleVisible = !volumeSignalTitleVisible;
      document.title = volumeSignalTitleVisible
        ? alertTitle()
        : BASE_DOCUMENT_TITLE;
    }, 1000);
  }

  function markCurrentVolumeSignalsSeen() {
    volumeSurgesLastResults.forEach((item) => {
      volumeSurgesSeenKeys.add(`${item.symbol}:${item.signalHourTime}`);
    });
    stopVolumeSignalTitleAlert();
  }

  function startVolumeSurgesPolling() {
    if (volumeSurgesTimer) clearInterval(volumeSurgesTimer);

    scanVolumeSurges();
    volumeSurgesTimer = setInterval(() => {
      scanVolumeSurges();
    }, 10 * 60 * 1000);
  }


  // ============================================================
  // Entry signal statistics and exports
  // ============================================================
  let statisticsRows = [];
  let statisticsLoading = false;

  function getFilteredStatistics() {
    const days = $("statisticsPeriod")?.value || "30";
    const side = $("statisticsSide")?.value || "all";
    const symbol = ($("statisticsSymbol")?.value || "").trim().toUpperCase();
    const cutoff = days === "all" ? 0 : Date.now() - Number(days) * 86400000;
    return statisticsRows.filter(row =>
      (!cutoff || new Date(row.signal_time).getTime() >= cutoff) &&
      (side === "all" || row.side === side) &&
      (!symbol || String(row.symbol || "").includes(symbol))
    );
  }

  function renderStatisticsAnalytics(rows) {
    const target = $("statisticsAnalyticsBody");
    if (!target) return;
    const completed = rows.filter(row =>
      row.tracking_status === "complete" &&
      row.mae_percent != null && row.mfe_percent != null &&
      Number.isFinite(Number(row.mae_percent)) &&
      Number.isFinite(Number(row.mfe_percent))
    );
    const groups = [
      { label: "Все", rows: completed },
      { label: "LONG", rows: completed.filter(row => row.side === "LONG") },
      { label: "SHORT", rows: completed.filter(row => row.side === "SHORT") }
    ];
    const percent = value => value.toFixed(1) + "%";
    const average = (items, key) => items.length
      ? items.reduce((sum, row) => sum + Number(row[key]), 0) / items.length
      : null;
    const hitRate = (items, key, threshold) => items.length
      ? items.filter(row => Number(row[key]) >= threshold).length / items.length * 100
      : null;
    const fmt = value => value == null ? "—" : percent(value);
    target.innerHTML = "";
    if (!completed.length) {
      target.innerHTML = '<tr><td colspan="12" class="volume-empty">За выбранные фильтры пока нет завершённых наблюдений с рассчитанными MAE и MFE.</td></tr>';
      $("statisticsAnalyticsStatus").textContent = "Завершённых наблюдений: 0 · незавершённые сигналы не включаются.";
      return;
    }
    $("statisticsAnalyticsStatus").textContent =
      "Завершённых наблюдений: " + completed.length +
      " из " + rows.length + " сигналов после применения фильтров.";
    for (const group of groups) {
      const mae = average(group.rows, "mae_percent");
      const mfe = average(group.rows, "mfe_percent");
      const ratio = mae != null && mae > 0 && mfe != null ? (mfe / mae).toFixed(2) + "x" : "—";
      const values = [
        group.label, String(group.rows.length), fmt(mae), fmt(mfe),
        fmt(hitRate(group.rows, "mfe_percent", 0.5)),
        fmt(hitRate(group.rows, "mfe_percent", 1)),
        fmt(hitRate(group.rows, "mfe_percent", 2)),
        fmt(hitRate(group.rows, "mfe_percent", 3)),
        fmt(hitRate(group.rows, "mae_percent", 0.5)),
        fmt(hitRate(group.rows, "mae_percent", 1)),
        fmt(hitRate(group.rows, "mae_percent", 2)),
        ratio
      ];
      const tr = document.createElement("tr");
      values.forEach((value, index) => {
        const td = document.createElement("td");
        td.textContent = value;
        if (index === 0) td.style.fontWeight = "700";
        tr.appendChild(td);
      });
      target.appendChild(tr);
    }
  }

  function renderScenarioAnalytics(rows) {
    const target = $("statisticsScenarioBody");
    if (!target) return;
    const groups = [
      { label: "Все", rows },
      { label: "LONG", rows: rows.filter(row => row.side === "LONG") },
      { label: "SHORT", rows: rows.filter(row => row.side === "SHORT") }
    ];
    const fmt = value => value == null || !Number.isFinite(value) ? "—" : value.toFixed(2) + "%";
    target.innerHTML = "";
    if (!rows.length) {
      target.innerHTML = '<tr><td colspan="7" class="volume-empty">Нет сигналов за выбранные фильтры.</td></tr>';
      $("statisticsScenarioStatus").textContent = "Нет данных.";
      return;
    }
    for (const group of groups) {
      const active = group.rows.filter(row => row.scenario_status === "active").length;
      const invalidated = group.rows.filter(row => row.scenario_status === "invalidated").length;
      const unavailable = group.rows.filter(row => row.scenario_status === "unavailable" || !row.scenario_status).length;
      const evaluable = active + invalidated;
      const cancellationRate = evaluable ? invalidated / evaluable * 100 : null;
      const results = group.rows
        .filter(row => row.scenario_status === "invalidated" && row.scenario_result_percent != null && Number.isFinite(Number(row.scenario_result_percent)))
        .map(row => Number(row.scenario_result_percent));
      const averageResult = results.length ? results.reduce((sum, value) => sum + value, 0) / results.length : null;
      const values = [group.label, String(group.rows.length), String(active), String(invalidated), String(unavailable),
        cancellationRate == null ? "—" : cancellationRate.toFixed(1) + "%", fmt(averageResult)];
      const tr = document.createElement("tr");
      values.forEach((value, index) => {
        const td = document.createElement("td");
        td.textContent = value;
        if (index === 0) td.style.fontWeight = "700";
        tr.appendChild(td);
      });
      target.appendChild(tr);
    }
    const evaluable = rows.filter(row => row.scenario_status === "active" || row.scenario_status === "invalidated").length;
    $("statisticsScenarioStatus").textContent =
      "Сценариев с уровнем инвалидации: " + evaluable + " · без пригодных данных: " +
      rows.filter(row => row.scenario_status === "unavailable" || !row.scenario_status).length +
      ". Доля отмен не является win rate.";
  }

  function renderFormationAnalytics(rows) {
    const target = $("statisticsFormationBody");
    if (!target) return;
    const completed = rows.filter(row =>
      row.tracking_status === "complete" &&
      row.mae_percent != null && row.mfe_percent != null &&
      Number.isFinite(Number(row.mae_percent)) &&
      Number.isFinite(Number(row.mfe_percent))
    );
    target.innerHTML = "";
    if (!completed.length) {
      target.innerHTML = '<tr><td colspan="8" class="volume-empty">Пока нет завершённых 24-часовых наблюдений.</td></tr>';
      $("statisticsFormationStatus").textContent = "Для сравнения формаций нужны завершённые 24-часовые наблюдения.";
      return;
    }
    const buckets = new Map();
    for (const row of completed) {
      const key = (row.formation || "Формация не указана") + "|" + (row.side || "—");
      if (!buckets.has(key)) buckets.set(key, { formation: row.formation || "Формация не указана", side: row.side || "—", rows: [] });
      buckets.get(key).rows.push(row);
    }
    const groups = [...buckets.values()].sort((a, b) => b.rows.length - a.rows.length || a.formation.localeCompare(b.formation, "ru"));
    const avg = (items, key) => items.reduce((sum, row) => sum + Number(row[key]), 0) / items.length;
    const hit = (items, threshold) => items.filter(row => Number(row.mfe_percent) >= threshold).length / items.length * 100;
    const fmt = value => Number.isFinite(value) ? value.toFixed(2) + "%" : "—";
    for (const group of groups) {
      const mae = avg(group.rows, "mae_percent");
      const mfe = avg(group.rows, "mfe_percent");
      const values = [group.formation, group.side, String(group.rows.length), fmt(mae), fmt(mfe),
        hit(group.rows, 1).toFixed(1) + "%", hit(group.rows, 2).toFixed(1) + "%",
        mae > 0 ? (mfe / mae).toFixed(2) + "x" : "—"];
      const tr = document.createElement("tr");
      values.forEach((value, index) => {
        const td = document.createElement("td");
        td.textContent = value;
        if (index === 0) td.style.fontWeight = "700";
        tr.appendChild(td);
      });
      target.appendChild(tr);
    }
    $("statisticsFormationStatus").textContent =
      "Завершённых наблюдений: " + completed.length + " · групп формация/направление: " + groups.length +
      ". Сортировка по количеству наблюдений; учитывайте размер каждой выборки.";
  }

  function renderStatistics() {
    const rows = getFilteredStatistics();
    const longs = rows.filter(x => x.side === "LONG").length;
    const shorts = rows.filter(x => x.side === "SHORT").length;
    const scores = rows.map(x => Number(x.score)).filter(Number.isFinite);
    $("statisticsTotal").textContent = String(rows.length);
    $("statisticsLong").textContent = String(longs);
    $("statisticsShort").textContent = String(shorts);
    $("statisticsScore").textContent = scores.length ? (scores.reduce((a,b)=>a+b,0)/scores.length).toFixed(1)+"/100" : "—";
    renderStatisticsAnalytics(rows);
    renderScenarioAnalytics(rows);
    renderFormationAnalytics(rows);
    const body = $("statisticsBody");
    if (!body) return;
    body.innerHTML = "";
    if (!rows.length) {
      body.innerHTML = '<tr><td colspan="17" class="volume-empty">За выбранный период сохранённых сигналов нет.</td></tr>';
      return;
    }
    for (const item of rows) {
      const tr = document.createElement("tr");
      const trackingLabel = item.tracking_status === "active" ? "Наблюдение" : item.tracking_status === "complete" ? "Завершено" : item.tracking_status === "error" ? "Ошибка" : (item.tracking_status || "—");
      const scenarioLabel = item.scenario_status === "active" ? "Активен" : item.scenario_status === "invalidated" ? "Отменён" : item.scenario_status === "unavailable" ? "Нет уровня" : "—";
      const values = [
        item.signal_time ? new Date(item.signal_time).toLocaleString("ru-RU") : "—",
        item.symbol || "—", item.side || "—", item.formation || "—",
        item.entry_price == null ? "—" : String(item.entry_price),
        item.score == null ? "—" : String(item.score)+"/100",
        item.daily_direction || "—", item.hourly_direction || "—",
        item.mae_percent == null ? "—" : Number(item.mae_percent).toFixed(2)+"%",
        item.mfe_percent == null ? "—" : Number(item.mfe_percent).toFixed(2)+"%",
        item.first_retest_at ? new Date(item.first_retest_at).toLocaleString("ru-RU") : "—",
        item.retest_held == null ? "—" : item.retest_held ? "Удержан" : "Не подтверждён",
        trackingLabel, scenarioLabel,
        item.scenario_result_percent == null ? "—" : Number(item.scenario_result_percent).toFixed(2) + "%",
        item.status || "—", item.reason || "—"
      ];
      values.forEach((value,index) => {
        const td=document.createElement("td"); td.textContent=value;
        if(index===2)td.style.color=item.side==="LONG"?"var(--green)":"var(--red)";
        if(index===9)td.title=value;
        tr.appendChild(td);
      });
      body.appendChild(tr);
    }
  }

  async function loadStatistics() {
    if (statisticsLoading) return;
    if (!supabaseClient || !currentUser) {
      $("statisticsStatus").textContent = "Войдите в CryptoChart, чтобы загрузить сохранённые сигналы.";
      $("statisticsBody").innerHTML = '<tr><td colspan="17" class="volume-empty">Требуется авторизация.</td></tr>';
      return;
    }
    statisticsLoading = true;
    $("statisticsStatus").textContent = "Загрузка сохранённых сигналов из Supabase...";
    try {
      const all = [];
      const pageSize = 1000;
      for (let from=0; ; from+=pageSize) {
        const {data,error}=await supabaseClient.from("entry_signal_events")
          .select("id,symbol,side,signal_type,formation,entry_price,score,daily_direction,hourly_direction,reason,signal_time,status,created_at,sent_at,level,level_lower,level_upper,invalidation_level,scenario_status,scenario_invalidated_at,scenario_invalidation_price,scenario_result_percent,room_min_percent,protection_risk_percent,tracking_status,tracking_updated_at,tracking_candles_count,mae_percent,mfe_percent,first_retest_at,retest_held,tracking_error")
          .eq("user_id",currentUser.id).order("signal_time",{ascending:false})
          .range(from,from+pageSize-1);
        if(error)throw error;
        all.push(...(data||[]));
        if(!data||data.length<pageSize)break;
      }
      statisticsRows=all;
      $("statisticsStatus").textContent="Загружено сигналов: "+all.length+" · "+new Date().toLocaleTimeString("ru-RU");
      renderStatistics();
    } catch(error) {
      console.error("Statistics load failed:",error);
      $("statisticsStatus").textContent="Не удалось загрузить статистику: "+(error.message||error);
      $("statisticsBody").innerHTML='<tr><td colspan="17" class="volume-empty">Ошибка загрузки. Проверьте подключение и права доступа.</td></tr>';
    } finally { statisticsLoading=false; }
  }

  function statisticsExportRows() {
    return getFilteredStatistics().map(x=>({
      "Время сигнала":x.signal_time||"", "Актив":x.symbol||"", "Направление":x.side||"",
      "Тип сигнала":x.signal_type||"", "Формация":x.formation||"", "Цена входа":x.entry_price??"",
      "Оценка":x.score??"", "Контекст D":x.daily_direction||"", "Контекст 1H":x.hourly_direction||"",
      "Подтверждение":x.reason||"", "Уровень":x.level??"", "Нижняя граница зоны":x.level_lower??"", "Верхняя граница зоны":x.level_upper??"", "Запас хода %":x.room_min_percent??"", "Риск до защиты %":x.protection_risk_percent??"", "MAE %":x.mae_percent??"", "MFE %":x.mfe_percent??"", "Уровень инвалидации":x.invalidation_level??"", "Статус сценария":x.scenario_status||"", "Время отмены":x.scenario_invalidated_at||"", "Цена отмены":x.scenario_invalidation_price??"", "Изменение при отмене %":x.scenario_result_percent??"", "Первый ретест":x.first_retest_at||"", "Ретест удержан":x.retest_held??"", "Статус наблюдения":x.tracking_status||"", "Свечей 15m":x.tracking_candles_count??0, "Ошибка наблюдения":x.tracking_error||"", "Статус Telegram":x.status||"", "Создан":x.created_at||"", "Отправлен":x.sent_at||""
    }));
  }

  function exportStatisticsCsv() {
    const rows=statisticsExportRows();
    if(!rows.length){showToast("Нет данных для экспорта.");return;}
    const headers=Object.keys(rows[0]);
    const escape=value=>'"'+String(value??"").replace(/"/g,'""')+'"';
    const csv="\uFEFF"+[headers.map(escape).join(";"),...rows.map(row=>headers.map(key=>escape(row[key])).join(";"))].join("\r\n");
    const url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
    const link=document.createElement("a");link.href=url;link.download="cryptochart-entry-statistics.csv";link.click();URL.revokeObjectURL(url);
  }

  function exportStatisticsExcel() {
    const rows=statisticsExportRows();
    if(!rows.length){showToast("Нет данных для экспорта.");return;}
    if(!window.XLSX){showToast("Модуль Excel не загрузился. Используйте CSV.");return;}
    const summary=[{Показатель:"Всего сигналов",Значение:rows.length},
      {Показатель:"LONG",Значение:rows.filter(x=>x["Направление"]==="LONG").length},
      {Показатель:"SHORT",Значение:rows.filter(x=>x["Направление"]==="SHORT").length},
      {Показатель:"Средняя оценка",Значение:(rows.reduce((s,x)=>s+Number(x["Оценка"]||0),0)/Math.max(1,rows.filter(x=>x["Оценка"]!=null).length)).toFixed(2)}];
    const book=window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(book,window.XLSX.utils.json_to_sheet(rows),"Сигналы");
    window.XLSX.utils.book_append_sheet(book,window.XLSX.utils.json_to_sheet(summary),"Сводка");
    window.XLSX.writeFile(book,"cryptochart-entry-statistics.xlsx");
  }

  function setMainTab(tab) {
    activeMainTab = ["alerts", "volume500", "formations", "entries", "aiWorkshop", "pumpHistory", "statistics"].includes(tab)
      ? tab
      : "chart";

    // Keep exactly one main workspace visible. Inline display is intentional:
    // it prevents stale/overridden CSS from leaving inactive panels at page bottom.
    const workspaceVisibility = [
      ["chartWorkspace", activeMainTab === "chart"],
      ["alertsWorkspace", activeMainTab === "alerts"],
      ["volumeWorkspace", isVolumeTab()],
      ["formationsWorkspace", activeMainTab === "formations"],
      ["entriesWorkspace", activeMainTab === "entries"],
      ["ollamaVisionWorkspace", activeMainTab === "aiWorkshop"],
      ["pumpHistoryWorkspace", activeMainTab === "pumpHistory"],
      ["statisticsWorkspace", activeMainTab === "statistics"]
    ];
    workspaceVisibility.forEach(([id, visible]) => {
      const workspace = $(id);
      if (workspace) workspace.style.display = visible ? "" : "none";
    });

    $("chartWorkspace")?.classList.toggle(
      "hidden",
      activeMainTab !== "chart"
    );
    $("alertsWorkspace")?.classList.toggle(
      "hidden",
      activeMainTab !== "alerts"
    );
    $("volumeWorkspace")?.classList.toggle(
      "hidden",
      !isVolumeTab()
    );
    $("formationsWorkspace")?.classList.toggle(
      "hidden",
      activeMainTab !== "formations"
    );
    $("entriesWorkspace")?.classList.toggle(
      "hidden",
      activeMainTab !== "entries"
    );
    $("ollamaVisionWorkspace")?.classList.toggle("hidden", activeMainTab !== "aiWorkshop");
    if (activeMainTab === "aiWorkshop") window.dispatchEvent(new CustomEvent("cryptochart:ai-workshop-opened"));
    $("pumpHistoryWorkspace")?.classList.toggle(
      "hidden",
      activeMainTab !== "pumpHistory"
    );
    $("statisticsWorkspace")?.classList.toggle("hidden", activeMainTab !== "statistics");

    document.querySelectorAll("[data-main-tab]").forEach((button) => {
      button.classList.toggle(
        "active",
        button.dataset.mainTab === activeMainTab
      );
    });

    if (activeMainTab === "entries") {
      window.dispatchEvent(new CustomEvent("cryptochart:entries-opened"));
    }

    if (activeMainTab === "statistics") {
      loadStatistics();
    }

    if (activeMainTab === "alerts") {
      loadAlertChartsPage();
    } else if (isVolumeTab()) {
      markCurrentVolumeSignalsSeen();
      setText("volumeScanStatus", `Порог этой вкладки: рост более чем на ${getVolumeThreshold()}% за последний час. Фоновое обновление — каждые 10 минут.`);
      if (volumeSurgesLastResults.length) {
        renderVolumeSurges(volumeSurgesLastResults, volumeSurgesLastScanAt || Date.now(), symbols.length, 0);
      }
      if (!volumeSurgesLastScanAt || Date.now() - volumeSurgesLastScanAt >= 5 * 60 * 1000) {
        scanVolumeSurges();
      }
    }
  }

  function formatVolumeAmount(value, quoteAsset) {
    return `${Number(value).toLocaleString("ru-RU", {
      notation: "compact",
      maximumFractionDigits: 2
    })} ${quoteAsset}`;
  }

  function renderVolumeSurges(results, scanTime, scannedCount, failedCount) {
    const body = $("volumeSurgesBody");
    if (!body) return;

    const threshold = getVolumeThreshold();
    const visibleResults = results.filter((item) => item.growthPercent > threshold);
    body.innerHTML = "";
    setText("volumeResultsCount", `Совпадений: ${visibleResults.length}`);
    setText(
      "volumeLastScan",
      `Проверено пар: ${scannedCount}${failedCount ? ` · ошибок: ${failedCount}` : ""} · ${new Date(scanTime).toLocaleTimeString("ru-RU")}`
    );

    if (!visibleResults.length) {
      const row = document.createElement("tr");
      const cell = document.createElement("td");
      cell.colSpan = 5;
      cell.className = "volume-empty";
      cell.textContent = failedCount
        ? "Подходящих активов не найдено. Часть пар не удалось проверить — попробуйте обновить."
        : `Сейчас нет активов с ростом объёма более ${threshold}%.`;
      row.appendChild(cell);
      body.appendChild(row);
      return;
    }

    visibleResults.forEach((item) => {
      const row = document.createElement("tr");
      const symbolCell = document.createElement("td");
      symbolCell.className = "volume-symbol";
      const symbolName = document.createElement("span");
      symbolName.textContent = item.symbol;
      symbolCell.appendChild(symbolName);

      if (item.buyerSharePercent != null) {
        const dominance = document.createElement("span");
        const buyersDominate = item.buyerSharePercent > 50;
        dominance.className = `volume-dominance ${buyersDominate ? "buyers" : "sellers"}`;
        dominance.textContent = "●";
        dominance.title = `${buyersDominate ? "Преобладают покупатели" : "Преобладают продавцы"} · доля агрессивных покупок: ${item.buyerSharePercent.toLocaleString("ru-RU", { maximumFractionDigits: 1 })}% за последний закрытый час`;
        symbolCell.appendChild(dominance);
      }

      const currentCell = document.createElement("td");
      currentCell.textContent = formatVolumeAmount(item.currentVolume, item.quoteAsset);

      const previousCell = document.createElement("td");
      previousCell.textContent = formatVolumeAmount(item.previousVolume, item.quoteAsset);

      const growthCell = document.createElement("td");
      growthCell.className = "volume-growth";
      growthCell.textContent = `+${item.growthPercent.toLocaleString("ru-RU", { maximumFractionDigits: 1 })}%`;

      const priceCell = document.createElement("td");
      priceCell.textContent = formatPrice(item.lastPrice);

      row.append(symbolCell, currentCell, previousCell, growthCell, priceCell);
      row.style.cursor = "pointer";
      row.title = `Открыть график ${item.symbol}`;
      row.addEventListener("click", () => {
        setMainTab("chart");
        changeSymbol(item.symbol);
      });
      row.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        setMainTab("chart");
        changeSymbol(item.symbol);
      });
      row.tabIndex = 0;
      row.setAttribute("role", "button");
      body.appendChild(row);
    });
  }

  async function scanVolumeSurges() {
    if (volumeSurgesLoading) return;

    const body = $("volumeSurgesBody");
    if (!body) return;
    if (!symbols.length) {
      body.innerHTML = '<tr><td colspan="5" class="volume-empty">Список торговых пар ещё загружается.</td></tr>';
      return;
    }

    volumeSurgesLoading = true;
    const refreshButton = $("refreshVolumeSurges");
    if (refreshButton) refreshButton.disabled = true;

    const scanStartedAt = Date.now();
    let scanSymbols = [];
    const results = [];
    let volume24hBySymbol = new Map();
    let nextIndex = 0;
    let completed = 0;
    let failed = 0;

    setText("volumeScanStatus", `Сканирование 0 из ${scanSymbols.length} пар. Сравниваем два последовательных часа.`);
    if (body.children.length === 0 || !volumeSurgesLastResults.length) {
      body.innerHTML = '<tr><td colspan="5" class="volume-empty">Идёт проверка объёмов по всем фьючерсным парам Binance...</td></tr>';
    }

    const worker = async () => {
      while (true) {
        const index = nextIndex++;
        if (index >= scanSymbols.length) return;
        const symbol = scanSymbols[index];

        try {
          // Берём 121 минутную свечу: 120 последних закрытых минут
          // и, если она уже началась, одну текущую незакрытую свечу.
          const raw = await binanceRequest(
            `/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=1m&limit=121`
          );

          const closed = Array.isArray(raw)
            ? raw.filter((candle) => Number(candle[6]) < scanStartedAt).slice(-120)
            : [];

          if (closed.length === 120) {
            const previousHour = closed.slice(0, 60).reduce(
              (sum, candle) => sum + Number(candle[7] || 0),
              0
            );
            const currentCandles = closed.slice(60, 120);
            const currentHour = currentCandles.reduce(
              (sum, candle) => sum + Number(candle[7] || 0),
              0
            );
            // Binance kline [10] — quote-объём агрессивных покупок.
            // Остаток общего quote-объёма считаем объёмом агрессивных продаж.
            const currentHourBuyerVolume = currentCandles.reduce(
              (sum, candle) => sum + Number(candle[10] || 0),
              0
            );
            const buyerSharePercent = currentHour > 0
              ? (currentHourBuyerVolume / currentHour) * 100
              : null;

            // Минимальный оборот за последние 24 часа — 10 млн USDT.
            // Для USDC-контрактов считаем USDC приблизительно эквивалентным USDT.
            const volume24h = volume24hBySymbol.get(symbol) || 0;
            if (
              previousHour > 0 &&
              volume24h >= 10_000_000 &&
              currentHour > previousHour * 2
            ) {
              const quoteAsset = symbol.endsWith("USDC") ? "USDC" : "USDT";
              results.push({
                symbol,
                quoteAsset,
                currentVolume: currentHour,
                previousVolume: previousHour,
                growthPercent: ((currentHour - previousHour) / previousHour) * 100,
                lastPrice: Number(closed[119][4]),
                buyerSharePercent,
                signalHourTime: Math.floor(Number(closed[119][0]) / 3600000) * 3600000
              });
            }
          }
        } catch (error) {
          failed++;
          console.warn(`Volume scan failed for ${symbol}:`, error);
        } finally {
          completed++;
          if (completed % 10 === 0 || completed === scanSymbols.length) {
            setText(
              "volumeScanStatus",
              `Сканирование ${completed} из ${scanSymbols.length} пар...`
            );
          }
        }
      }
    };

    try {
      // Берём общий список 24-часовых тикеров Binance и используем quoteVolume
      // как фильтр минимального оборота за последние 24 часа.
      const tickers24h = await binanceRequest("/fapi/v1/ticker/24hr");
      volume24hBySymbol = new Map(
        (Array.isArray(tickers24h) ? tickers24h : []).map((ticker) => [
          ticker.symbol,
          Number(ticker.quoteVolume || 0)
        ])
      );
      scanSymbols = symbols.filter(symbol => (volume24hBySymbol.get(symbol) || 0) >= 10_000_000);
      setText("volumeScanStatus", "Подходят по обороту ≥10 млн USDT: " + scanSymbols.length + " из " + symbols.length + ". Проверяем часовые объёмы.");
      if (!scanSymbols.length) {
        volumeSurgesLastResults = [];
        volumeSurgesLastScanAt = scanStartedAt;
        if (isVolumeTab()) renderVolumeSurges([], scanStartedAt, 0, 0);
        return;
      }
      await Promise.all(Array.from({ length: Math.min(3, scanSymbols.length) }, () => worker()));
      results.sort((a, b) => b.growthPercent - a.growthPercent);

      let newSignalCount = 0;
      if (volumeSurgesHasBaseline) {
        for (const item of results) {
          const signalKey = `${item.symbol}:${item.signalHourTime}`;
          if (!volumeSurgesSeenKeys.has(signalKey)) {
            newSignalCount++;
          }
          volumeSurgesSeenKeys.add(signalKey);
        }
      } else {
        results.forEach((item) => {
          volumeSurgesSeenKeys.add(`${item.symbol}:${item.signalHourTime}`);
        });
        volumeSurgesHasBaseline = true;
      }

      if (volumeSurgesSeenKeys.size > 5000) {
        volumeSurgesSeenKeys = new Set(Array.from(volumeSurgesSeenKeys).slice(-3000));
      }

      volumeSurgesLastResults = results;
      volumeSurgesLastScanAt = scanStartedAt;

      if (isVolumeTab()) {
        renderVolumeSurges(results, scanStartedAt, completed, failed);
      }

      if (newSignalCount > 0 && !(isVolumeTab() && document.visibilityState === "visible")) {
        startVolumeSignalTitleAlert(newSignalCount);
      } else if (isVolumeTab() && document.visibilityState === "visible") {
        markCurrentVolumeSignalsSeen();
      }

      setText(
        "volumeScanStatus",
        "Показаны активы с ростом объёма выше выбранного порога и оборотом не менее 10 млн USDT за последние 24 часа. Рост сравнивается по двум последовательным закрытым часам. Фоновое обновление — каждые 5 минут."
      );
    } catch (error) {
      console.error("Volume surge scan error:", error);
      setText("volumeScanStatus", "Не удалось завершить сканирование. Попробуйте обновить.");
    } finally {
      volumeSurgesLoading = false;
      if (refreshButton) refreshButton.disabled = false;
    }
  }

  function renderAlertChartsMessage(message) {
    const grid = $("alertChartsGrid");
    if (!grid) return;
    clearAlertMiniCharts();
    grid.innerHTML = "";
    const empty = document.createElement("div");
    empty.className = "empty-message";
    empty.textContent = message;
    grid.appendChild(empty);
  }

  function updateAlertChartsPagination() {
    const pageCount = Math.max(
      1,
      Math.ceil(alertChartsTotal / ALERT_CHARTS_PAGE_SIZE)
    );
    setText(
      "alertChartsPage",
      `Страница ${alertChartsPage + 1} из ${pageCount}`
    );
    const previous = $("alertChartsPrev");
    const next = $("alertChartsNext");
    if (previous) previous.disabled = alertChartsPage <= 0 || alertChartsLoading;
    if (next) next.disabled =
      alertChartsPage + 1 >= pageCount || alertChartsLoading;
    setText(
      "alertChartsCount",
      `Отправлено уведомлений: ${alertChartsTotal}`
    );
  }

  function createAlertChartCard(event) {
    const card = document.createElement("article");
    card.className = "alert-chart-card";

    const header = document.createElement("div");
    header.className = "alert-chart-card-header";

    const details = document.createElement("div");
    const title = document.createElement("div");
    title.className = "alert-chart-card-title";
    title.textContent = `${event.symbol} · ${event.interval}`;

    const meta = document.createElement("div");
    meta.className = "alert-chart-card-meta";
    const signalTime = Number(event.candle_open_time);
    meta.textContent = Number.isFinite(signalTime)
      ? new Date(signalTime).toLocaleString("ru-RU")
      : (event.sent_at ? new Date(event.sent_at).toLocaleString("ru-RU") : "Время сигнала неизвестно");

    details.append(title, meta);

    const directionValue = String(event.direction || "").toLowerCase();
    const isUp = ["above", "bullish", "up", "long"].includes(directionValue);
    const direction = document.createElement("span");
    direction.className = `alert-chart-direction ${isUp ? "up" : "down"}`;
    direction.textContent = event.notification_kind === "entry"
      ? (isUp ? "ТОЧКА ВХОДА LONG" : "ТОЧКА ВХОДА SHORT")
      : (isUp ? "ПРОБОЙ ВВЕРХ" : "ПРОБОЙ ВНИЗ");
    if (event.notification_kind === "entry") {
      title.textContent = `${event.symbol} · 15m · Точка входа`;
    }

    header.append(details, direction);
    card.appendChild(header);

    const chartContainer = document.createElement("div");
    chartContainer.className = "alert-mini-chart";
    card.appendChild(chartContainer);

    return { card, chartContainer };
  }

  function buildAlertDrawingLineData(drawing, candles) {
    if (!drawing || !Array.isArray(drawing.points) || !candles.length) return [];

    const points = drawing.points
      .map((point) => ({ time: Number(point.time), price: Number(point.price) }))
      .filter((point) => Number.isFinite(point.time) && Number.isFinite(point.price));

    if (!points.length) return [];

    const firstTime = candles[0].time;
    const lastTime = candles[candles.length - 1].time;

    if (drawing.type === "horizontal") {
      const price = points[0].price;
      return [{ time: firstTime, value: price }, { time: lastTime, value: price }];
    }

    if (points.length < 2) return [];

    const [p1, p2] = points;
    if (p1.time === p2.time) return [];

    const slope = (p2.price - p1.price) / (p2.time - p1.time);
    const priceAt = (time) => p1.price + slope * (time - p1.time);
    let startTime = Math.max(firstTime, Math.min(p1.time, p2.time));
    // Протягиваем трендовую линию до последней свечи графика,
    // то есть до свечи, на которой зафиксирован сигнал пробоя.
    let endTime = lastTime;

    if (drawing.type === "ray") {
      const anchor = p1.time <= p2.time ? p1 : p2;
      startTime = Math.max(firstTime, anchor.time);
      endTime = lastTime;
    }

    if (endTime <= startTime) return [];

    return [
      { time: Math.floor(startTime), value: priceAt(startTime) },
      { time: Math.floor(endTime), value: priceAt(endTime) }
    ];
  }

  async function renderAlertMiniChart(event, container, drawing = null) {
    const intervalMs = ALERT_CHART_INTERVAL_MS[event.interval];
    const signalOpenTime = Number(event.candle_open_time ?? event.signal_time);

    if (
      !window.LightweightCharts ||
      !Number.isFinite(intervalMs) ||
      !Number.isFinite(signalOpenTime)
    ) {
      throw new Error("Не удалось определить параметры графика уведомления.");
    }

    const query =
      `/fapi/v1/klines?symbol=${encodeURIComponent(event.symbol)}` +
      `&interval=${encodeURIComponent(event.interval)}` +
      `&endTime=${signalOpenTime + intervalMs - 1}&limit=120`;

    const raw = await binanceRequest(query);
    if (!Array.isArray(raw) || !raw.length) {
      throw new Error("Binance не вернула свечи для этого сигнала.");
    }

    const candlesForChart = raw.map((item) => ({
      time: Math.floor(Number(item[0]) / 1000),
      open: Number(item[1]),
      high: Number(item[2]),
      low: Number(item[3]),
      close: Number(item[4]),
      volume: Number(item[5])
    })).filter((item) => (
      Number.isFinite(item.time) &&
      Number.isFinite(item.open) &&
      Number.isFinite(item.high) &&
      Number.isFinite(item.low) &&
      Number.isFinite(item.close)
    ));

    const theme = getChartTheme();
    const miniChart = LightweightCharts.createChart(container, {
      width: container.clientWidth || 500,
      height: 220,
      layout: {
        background: {
          type: LightweightCharts.ColorType.Solid,
          color: theme.background
        },
        textColor: theme.text,
        attributionLogo: false
      },
      grid: {
        vertLines: { color: theme.grid },
        horzLines: { color: theme.grid }
      },
      rightPriceScale: { borderColor: theme.border },
      timeScale: {
        borderColor: theme.border,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 8
      },
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
      handleScroll: true,
      handleScale: true
    });

    const candleMiniSeries = miniChart.addSeries(
      LightweightCharts.CandlestickSeries,
      {
        upColor: theme.up,
        downColor: theme.down,
        borderUpColor: theme.up,
        borderDownColor: theme.down,
        wickUpColor: theme.up,
        wickDownColor: theme.down,
        lastValueVisible: false
      }
    );

    candleMiniSeries.setData(candlesForChart);

    const volumeMiniSeries = miniChart.addSeries(
      LightweightCharts.HistogramSeries,
      {
        priceFormat: { type: "volume" },
        priceScaleId: ""
      }
    );
    volumeMiniSeries.setData(candlesForChart.map((item) => ({
      time: item.time,
      value: item.volume,
      color: item.close >= item.open ? theme.volumeUp : theme.volumeDown
    })));
    volumeMiniSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 }
    });

    const alertLine = event.line_data || drawing;
    const trendLineData = buildAlertDrawingLineData(alertLine, candlesForChart);
    if (trendLineData.length >= 2 && LightweightCharts.LineSeries) {
      const trendLineSeries = miniChart.addSeries(
        LightweightCharts.LineSeries,
        {
          color: alertLine.color || "#f0b90b",
          lineWidth: 2,
          lastValueVisible: false,
          priceLineVisible: false,
          crosshairMarkerVisible: false
        }
      );
      trendLineSeries.setData(trendLineData);
    }

    const signalTimeSeconds = Math.floor(signalOpenTime / 1000);
    const signalCandle = candlesForChart.find(
      (item) => item.time === signalTimeSeconds
    );

    if (
      signalCandle &&
      typeof LightweightCharts.createSeriesMarkers === "function"
    ) {
      const directionValue = String(event.direction || "").toLowerCase();
      const isUp = ["above", "bullish", "up", "long"].includes(directionValue);
      LightweightCharts.createSeriesMarkers(candleMiniSeries, [{
        time: signalTimeSeconds,
        position: isUp ? "belowBar" : "aboveBar",
        color: isUp ? "#0ecb81" : "#f6465d",
        shape: isUp ? "arrowUp" : "arrowDown",
        text: "СИГНАЛ"
      }]);
    }

    miniChart.timeScale().fitContent();
    miniChart.timeScale().applyOptions({ rightOffset: 8 });
    alertMiniCharts.push({ chart: miniChart, container });
  }

  async function loadAlertChartsPage() {
    if (alertChartsLoading) return;

    const grid = $("alertChartsGrid");
    if (!grid) return;

    if (!currentUser || !supabaseClient) {
      alertChartsTotal = 0;
      updateAlertChartsPagination();
      renderAlertChartsMessage("Войдите в CryptoChart, чтобы просматривать отправленные Telegram-уведомления.");
      return;
    }

    alertChartsLoading = true;
    updateAlertChartsPagination();
    renderAlertChartsMessage("Загружаем историю уведомлений...");

    try {
      const from = alertChartsPage * ALERT_CHARTS_PAGE_SIZE;
      const to = from + ALERT_CHARTS_PAGE_SIZE - 1;

      const [legacyResult, entryResult] = await Promise.all([
        supabaseClient
          .from("telegram_alert_events")
          .select("id,symbol,interval,drawing_id,candle_open_time,direction,status,sent_at,line_data", { count: "exact" })
          .eq("user_id", currentUser.id)
          .eq("status", "sent")
          .order("sent_at", { ascending: false })
          .limit(500),
        supabaseClient
          .from("entry_signal_events")
          .select("id,symbol,side,signal_type,formation,entry_price,score,reason,signal_time,status,sent_at", { count: "exact" })
          .eq("user_id", currentUser.id)
          .eq("status", "sent")
          .order("sent_at", { ascending: false })
          .limit(500)
      ]);

      if (legacyResult.error) throw legacyResult.error;
      if (entryResult.error) throw entryResult.error;

      const legacyEvents = legacyResult.data || [];
      const entryEvents = (entryResult.data || []).map(event => {
        const signalMs = new Date(event.signal_time).getTime();
        return {
          ...event,
          notification_kind: "entry",
          interval: "15m",
          candle_open_time: Number.isFinite(signalMs)
            ? Math.floor(signalMs / ALERT_CHART_INTERVAL_MS["15m"]) * ALERT_CHART_INTERVAL_MS["15m"]
            : NaN,
          direction: event.side === "LONG" ? "above" : "below",
          sent_at: event.sent_at || event.signal_time,
          line_data: null
        };
      }).filter(event => Number.isFinite(event.candle_open_time));

      const combined = [
        ...legacyEvents.map(event => ({ ...event, notification_kind: "line" })),
        ...entryEvents
      ].sort((a, b) => new Date(b.sent_at || b.signal_time || 0) - new Date(a.sent_at || a.signal_time || 0));

      alertChartsTotal = Number(legacyResult.count || 0) + Number(entryResult.count || 0);
      const data = combined.slice(from, to + 1);

      clearAlertMiniCharts();
      grid.innerHTML = "";

      if (!data.length) {
        renderAlertChartsMessage("Пока нет отправленных Telegram-уведомлений и точек входа.");
        return;
      }

      const symbols = [...new Set(data.map((event) => event.symbol).filter(Boolean))];
      const drawingByKey = new Map();

      if (symbols.length) {
        const { data: drawingRows, error: drawingsError } = await supabaseClient
          .from("chart_drawings")
          .select("symbol,drawings")
          .eq("user_id", currentUser.id)
          .eq("interval", "ALL")
          .in("symbol", symbols);

        if (drawingsError) {
          console.warn("Alert chart drawings could not be loaded:", drawingsError);
        } else {
          (drawingRows || []).forEach((row) => {
            let savedDrawings = row.drawings;
            if (typeof savedDrawings === "string") {
              try { savedDrawings = JSON.parse(savedDrawings); } catch { savedDrawings = []; }
            }
            if (!Array.isArray(savedDrawings)) return;

            savedDrawings.forEach((drawing) => {
              if (drawing?.id) {
                drawingByKey.set(`${row.symbol}:${drawing.id}`, drawing);
              }
            });
          });
        }
      }

      const cards = data.map((event) => {
        const parts = createAlertChartCard(event);
        grid.appendChild(parts.card);
        const drawing = drawingByKey.get(`${event.symbol}:${event.drawing_id}`) || null;
        return { event, drawing, container: parts.chartContainer };
      });

      await Promise.all(cards.map(async ({ event, drawing, container }) => {
        try {
          await renderAlertMiniChart(event, container, drawing);
        } catch (error) {
          console.error("Alert mini chart error:", event, error);
          const errorBox = document.createElement("div");
          errorBox.className = "alert-chart-error";
          errorBox.textContent = "Не удалось загрузить свечи для этого уведомления.";
          container.replaceWith(errorBox);
        }
      }));
    } catch (error) {
      console.error("Telegram alert history error:", error);
      renderAlertChartsMessage(
        "Не удалось загрузить историю. Проверьте доступ к telegram_alert_events в Supabase."
      );
    } finally {
      alertChartsLoading = false;
      updateAlertChartsPagination();
    }
  }

  function setTelegramStatus(message) {
    const element = $("telegramStatus");
    if (element) element.textContent = message;
  }

  function stopTelegramStatusPolling() {
    if (telegramStatusTimer) {
      clearInterval(telegramStatusTimer);
      telegramStatusTimer = null;
    }
  }

  function startTelegramStatusPolling() {
    stopTelegramStatusPolling();

    telegramStatusTimer = setInterval(async () => {
      if (!currentUser) {
        stopTelegramStatusPolling();
        return;
      }

      await loadTelegramStatus();
    }, 5000);
  }

  function showTelegramConnected(username) {
    $("telegramNotConnected")?.classList.add("hidden");
    $("telegramConnected")?.classList.remove("hidden");

    const text = $("telegramConnectedText");

    if (text) {
      text.textContent = username
        ? `Telegram подключён: @${username}`
        : "Telegram успешно подключён";
    }

    setTelegramStatus("Подключение активно");
    stopTelegramStatusPolling();
  }

  function showTelegramNotConnected() {
    $("telegramConnected")?.classList.add("hidden");
    $("telegramNotConnected")?.classList.remove("hidden");

    setTelegramStatus("Telegram не подключён");
  }

  async function loadTelegramStatus() {
    const generateButton = $("telegramGenerate");

    if (!currentUser || !supabaseClient) {
      if (generateButton) generateButton.disabled = true;

      stopTelegramStatusPolling();

      $("telegramConnected")?.classList.add("hidden");
      $("telegramNotConnected")?.classList.remove("hidden");

      setTelegramStatus("Войдите в CryptoChart для подключения");
      return;
    }

    if (generateButton) generateButton.disabled = false;

    try {
      const { data, error } = await supabaseClient
        .from("telegram_connections")
        .select("telegram_username, connected_at")
        .eq("user_id", currentUser.id)
        .maybeSingle();

      if (error) throw error;

      if (data) {
        showTelegramConnected(data.telegram_username);
      } else {
        showTelegramNotConnected();
      }

    } catch (error) {
      console.error("Telegram status error:", error);
      setTelegramStatus("Не удалось проверить подключение Telegram");
    }
  }

  function generateTelegramCode() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);

    return Array.from(bytes)
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  }

  async function createTelegramLinkCode() {
    if (!currentUser || !supabaseClient) {
      showToast("Сначала войдите в CryptoChart.");
      return;
    }

    const button = $("telegramGenerate");

    if (button) {
      button.disabled = true;
      button.textContent = "Создание кода...";
    }

    try {
      // Удаляем предыдущие коды этого пользователя.
      const { error: deleteError } = await supabaseClient
        .from("telegram_link_codes")
        .delete()
        .eq("user_id", currentUser.id);

      if (deleteError) throw deleteError;

      const code = generateTelegramCode();

const { data: timeData, error: timeError } =
  await supabaseClient.rpc("get_database_time");

if (timeError) throw timeError;

const expiresAt = new Date(
  new Date(timeData).getTime() + 30 * 60 * 1000
).toISOString();

      const { error: insertError } = await supabaseClient
        .from("telegram_link_codes")
        .insert({
          code,
          user_id: currentUser.id,
          expires_at: expiresAt
        });

      if (insertError) throw insertError;

      const command = `/start ${code}`;

      setText("telegramCommand", command);

      $("telegramCodeBlock")?.classList.remove("hidden");

      setTelegramStatus("Ожидается подтверждение в Telegram");

      startTelegramStatusPolling();

      showToast("Код подключения создан.");

    } catch (error) {
      console.error("Telegram code error:", error);

      showToast(
        "Не удалось создать код Telegram: " +
        (error.message || "ошибка Supabase")
      );

    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = "Создать новый код";
      }
    }
  }

  async function copyTelegramCommand() {
    const command = $("telegramCommand")?.textContent;

    if (!command) {
      showToast("Сначала создайте код подключения.");
      return;
    }

    try {
      await navigator.clipboard.writeText(command);
      showToast("Команда скопирована.");
    } catch (error) {
      console.error("Clipboard error:", error);
      showToast("Не удалось скопировать. Выделите команду вручную.");
    }
  }

  async function disconnectTelegram() {
    if (!currentUser || !supabaseClient) return;

    if (!confirm("Отключить Telegram от CryptoChart?")) {
      return;
    }

    try {
      const { error } = await supabaseClient
        .from("telegram_connections")
        .delete()
        .eq("user_id", currentUser.id);

      if (error) throw error;

      await supabaseClient
        .from("telegram_link_codes")
        .delete()
        .eq("user_id", currentUser.id);

      stopTelegramStatusPolling();

      $("telegramCodeBlock")?.classList.add("hidden");

      showTelegramNotConnected();

      const button = $("telegramGenerate");

      if (button) {
        button.textContent = "Получить код подключения";
      }

      showToast("Telegram отключён.");

    } catch (error) {
      console.error("Telegram disconnect error:", error);
      showToast("Не удалось отключить Telegram.");
    }
  }

  function initTelegramEvents() {
    $("telegramGenerate")?.addEventListener(
      "click",
      createTelegramLinkCode
    );

    $("telegramCopy")?.addEventListener(
      "click",
      copyTelegramCommand
    );

    $("telegramDisconnect")?.addEventListener(
      "click",
      disconnectTelegram
    );

    loadTelegramStatus();
  }

  // ============================================================
  // Authentication
  // ============================================================

  function updateAuthButton() {
    const button = $("authOpen");
    if (!button) return;

    button.textContent = currentUser ? "Выйти" : "Войти";
  }

  function openAuthModal() {
    const modal = $("authModal");
    if (!modal) return;

    modal.classList.remove("hidden");
    modal.style.display = "flex";
  }

  function closeAuthModal() {
    const modal = $("authModal");
    if (!modal) return;

    modal.classList.add("hidden");
    modal.style.display = "none";
  }

  function setAuthMessage(message, isError = false) {
    const element = $("authMessage");
    if (!element) return;

    element.textContent = message;
    element.style.color = isError ? "#f6465d" : "";
  }

  // ============================================================
  // Registration
  // ============================================================

  async function signUp() {
    if (!supabaseClient) {
      setAuthMessage("Supabase не подключен.", true);
      return;
    }

    const email = $("emailInput")?.value.trim();
    const password = $("passwordInput")?.value;

    if (!email || !password) {
      setAuthMessage("Введите почту и пароль.", true);
      return;
    }

    if (password.length < 6) {
      setAuthMessage(
        "Пароль должен содержать минимум 6 символов.",
        true
      );
      return;
    }

    setAuthMessage("Отправка письма...");

    try {
      const redirectUrl =
        window.location.origin + window.location.pathname;

      const { data, error } =
        await supabaseClient.auth.signUp({
          email,
          password,
          options: {
            emailRedirectTo: redirectUrl
          }
        });

      if (error) throw error;

      if (data.session && data.user) {
        currentUser = data.user;

        updateAuthButton();
        closeAuthModal();

        await loadDrawings();
        await loadTelegramStatus();

        showToast("Регистрация выполнена успешно.");
      } else {
        setAuthMessage(
          "Письмо отправлено. Откройте его и подтвердите регистрацию."
        );
      }

    } catch (error) {
      console.error("Registration error:", error);

      setAuthMessage(
        error.message || "Ошибка регистрации.",
        true
      );
    }
  }

  // ============================================================
  // Login
  // ============================================================

  async function signIn() {
    if (!supabaseClient) {
      setAuthMessage("Supabase не подключен.", true);
      return;
    }

    const email = $("emailInput")?.value.trim();
    const password = $("passwordInput")?.value;

    if (!email || !password) {
      setAuthMessage("Введите почту и пароль.", true);
      return;
    }

    setAuthMessage("Выполняется вход...");

    try {
      const { data, error } =
        await supabaseClient.auth.signInWithPassword({
          email,
          password
        });

      if (error) throw error;

      currentUser = data.user;

      updateAuthButton();
      closeAuthModal();

      await loadDrawings();
      await loadTelegramStatus();

      showToast("Вход выполнен.");

    } catch (error) {
      console.error("Login error:", error);

      setAuthMessage(
        error.message || "Ошибка входа.",
        true
      );
    }
  }

  // ============================================================
  // Logout
  // ============================================================

  async function signOut() {
    if (!supabaseClient || !currentUser) return;

    try {
      await saveDrawings(false);

      const { error } = await supabaseClient.auth.signOut();

      if (error) throw error;

      currentUser = null;
      updateAuthButton();

      drawings = getLocalDrawings();
      selectedDrawingId = null;

      renderDrawings();

      showToast("Вы вышли из аккаунта.");

    } catch (error) {
      console.error("Logout error:", error);
      showToast("Ошибка выхода из аккаунта.");
    }
  }


  $("refreshStatistics")?.addEventListener("click",loadStatistics);
  $("exportStatisticsCsv")?.addEventListener("click",exportStatisticsCsv);
  $("exportStatisticsExcel")?.addEventListener("click",exportStatisticsExcel);
  ["statisticsPeriod","statisticsSide"].forEach(id=>$(id)?.addEventListener("change",renderStatistics));
  $("statisticsSymbol")?.addEventListener("input",renderStatistics);

  // ============================================================
  // Auth initialization
  // ============================================================

  async function initAuth() {
    if (!supabaseClient || authInitialized) return;

    authInitialized = true;

    try {
      const { data, error } =
        await supabaseClient.auth.getSession();

      if (error) throw error;

      currentUser = data.session?.user || null;

      updateAuthButton();

      if (currentUser) {
        await loadDrawings();
      }

      await loadTelegramStatus();
      if (activeMainTab === "alerts") {
        await loadAlertChartsPage();
      }

      supabaseClient.auth.onAuthStateChange(
        (event, session) => {
          currentUser = session?.user || null;

          updateAuthButton();

          if (event === "SIGNED_IN") {
            setTimeout(() => {
              loadDrawings();
              loadTelegramStatus();
              if (activeMainTab === "alerts") loadAlertChartsPage();
              if (activeMainTab === "statistics") loadStatistics();
            }, 0);
          }

          if (event === "SIGNED_OUT") {
            stopTelegramStatusPolling();

            drawings = getLocalDrawings();
            selectedDrawingId = null;
            renderDrawings();

            alertChartsPage = 0;
            alertChartsTotal = 0;
            clearAlertMiniCharts();
            if (activeMainTab === "alerts") {
              renderAlertChartsMessage("Войдите в CryptoChart, чтобы просматривать отправленные Telegram-уведомления.");
            }
            setTimeout(() => loadTelegramStatus(), 0);
          }
        }
      );

    } catch (error) {
      console.error("Auth initialization error:", error);
    }
  }

  function clearFormationOverlay() {
    if (chart) formationOverlaySeries.forEach(series => {
      try { if (series._markerPlugin) series._markerPlugin.detach(); else chart.removeSeries(series); } catch (_) {}
    });
    formationOverlaySeries = [];
    if (candleSeries) formationOverlayLines.forEach(line => {
      try { candleSeries.removePriceLine(line); } catch (_) {}
    });
    formationOverlayLines = [];
    const consolidationBox = $("formationConsolidationBox");
    if (consolidationBox) consolidationBox.remove();
    formationConsolidationOverlay = null;
    if (window.pendingCryptoFormation) window.pendingCryptoFormation = null;
    const label = $("formationChartLabel");
    if (label) label.remove();
  }

  function renderFormationOverlay(item) {
    if (!chart || !candleSeries || !candles.length || !item) return;
    if (item.symbol && item.symbol !== currentSymbol) return;
    clearFormationOverlay();
    const formationType = String(item.type || item.kind || "Точка входа");
    const formationDir = item.type === "Многократный подход" ? "" : item.dir || (item.side === "SHORT" ? "Вниз" : item.side === "LONG" ? "Вверх" : "—");
    const formationTf = item.tf || currentInterval || "15m";
    item = { ...item, type: formationType, dir: formationDir, tf: formationTf };
    window.pendingCryptoFormation = item;
    const color = (item.type === "Боевой тренд" || item.type === "Лестничный тренд" || item.type === "Устойчивый тренд вдоль линии" || item.type === "Излом тренда") ? (item.dir === "Вниз" ? "#ff5252" : "#00c853") :
      item.type === "Пробой консолидации" ? "#00c853" :
      item.dir === "Вниз" ? "#ff5252" : "#f0b90b";
    const start = Number(item.startTime);
    const end = Number(item.endTime);
    const firstTime = Number.isFinite(start) ? start : candles[Math.max(0, candles.length - 45)].time;
    const lastTime = Number.isFinite(end) ? end : candles[candles.length - 1].time;
    const line = (points, lineColor = color, style = LightweightCharts.LineStyle.Solid, width = 3) => {
      const valid = points.filter(p => Number.isFinite(p.time) && Number.isFinite(p.value) && p.value > 0);
      if (valid.length < 2) return;
      const s = chart.addSeries(LightweightCharts.LineSeries, {
        color: lineColor, lineWidth: width, lineStyle: style,
        crosshairMarkerVisible: false, lastValueVisible: false, priceLineVisible: false
      });
      s.setData(valid.sort((x,y)=>x.time-y.time));
      formationOverlaySeries.push(s);
    };
    if (item.low != null && item.high != null) {
      line([{time:firstTime,value:Number(item.high)},{time:lastTime,value:Number(item.high)}], "#ff5252");
      line([{time:firstTime,value:Number(item.low)},{time:lastTime,value:Number(item.low)}], "#00c853");
      line([{time:firstTime,value:Number(item.low)},{time:firstTime,value:Number(item.high)}], color, LightweightCharts.LineStyle.Dashed, 2);
      line([{time:lastTime,value:Number(item.low)},{time:lastTime,value:Number(item.high)}], color, LightweightCharts.LineStyle.Dashed, 2);
    } else if (item.lineStartValue != null && item.lineEndValue != null) {
      line([{time:firstTime,value:Number(item.lineStartValue)},{time:lastTime,value:Number(item.lineEndValue)}], color, LightweightCharts.LineStyle.Solid, 3);
    } else {
      if (item.entryPrice != null && Number.isFinite(Number(item.entryPrice))) {
        const entryPrice = Number(item.entryPrice);
        const entryColor = item.side === "SHORT" ? "#ff5252" : "#00c853";
        const entryLine = candleSeries.createPriceLine({
          price: entryPrice, color: entryColor, lineWidth: 3,
          lineStyle: LightweightCharts.LineStyle.Solid,
          axisLabelVisible: true, title: "ТОЧКА ВХОДА"
        });
        formationOverlayLines.push(entryLine);
        line([{time:firstTime,value:entryPrice},{time:lastTime,value:entryPrice}], entryColor, LightweightCharts.LineStyle.Dashed, 2);
      }
      if (item.level != null && Number.isFinite(Number(item.level))) {
        const levelPrice = Number(item.level);
        const levelColor = item.type === "Многократный подход" ? "#f28c28" : item.side === "SHORT" ? "#f0b90b" : "#00c853";
        const levelLine = candleSeries.createPriceLine({
          price: levelPrice, color: levelColor, lineWidth: 2,
          lineStyle: LightweightCharts.LineStyle.Dotted,
          axisLabelVisible: true, title: item.type === "Многократный подход" ? "МНОГОКРАТНЫЙ ПОДХОД · " + (item.approaches || 0) : item.levelType || item.type.toUpperCase()
        });
        formationOverlayLines.push(levelLine);
        line([{time:firstTime,value:levelPrice},{time:lastTime,value:levelPrice}], levelColor, LightweightCharts.LineStyle.Dotted, 1);
      }
    }
    // Временные отметки формации хранятся в абсолютном времени.
    // На другом интервале привязываем их к ближайшей свече графика,
    // не выдавая исходные расчёты за пересчитанные на новом таймфрейме.
    const candleAtOrNearest = (timeValue) => {
      const target = Number(timeValue);
      if (!Number.isFinite(target) || !candles.length) return null;
      let nearest = candles[0];
      let distance = Math.abs(nearest.time - target);
      for (let i = 1; i < candles.length; i++) {
        const nextDistance = Math.abs(candles[i].time - target);
        if (nextDistance < distance) {
          nearest = candles[i];
          distance = nextDistance;
        }
      }
      return nearest;
    };
    const markerTime = Number(item.markerTime || lastTime);
    const markerCandle = candleAtOrNearest(markerTime) || candles[candles.length-1];
    if (typeof LightweightCharts.createSeriesMarkers === "function") {
      const markers = [];
      if (markerCandle && item.type !== "Многократный подход") {
        const up = item.dir === "Вверх";
        markers.push({
          time: markerCandle.time, position: up ? "belowBar" : "aboveBar",
          color, shape: up ? "arrowUp" : "arrowDown",
          text: item.type === "Пробой консолидации" ? "ПРОБОЙ" : "ФОРМАЦИЯ"
        });
      }
      if (item.type === "Многократный подход" && Array.isArray(item.levelEpisodes)) {
        item.levelEpisodes.forEach((episode, index) => {
          const approach = candleAtOrNearest(episode.startTime);
          if (!approach) return;
          markers.push({
            time: approach.time,
            position: item.levelKind === "Поддержка" ? "belowBar" : "aboveBar",
            color: "#f28c28",
            shape: "circle",
            text: "ПОДХОД " + (index + 1)
          });
        });
      }
      // Диагностика уровня: отдельная метка начала каждого подхода
      // и метка реакции, если цена действительно отошла от зоны.
      if (item.type === "Излом тренда" && Array.isArray(item.levelEpisodes)) {
        item.levelEpisodes.forEach((episode, index) => {
          const approach = candleAtOrNearest(episode.startTime);
          const reaction = episode.reaction && Number.isFinite(Number(episode.reactionTime))
            ? candleAtOrNearest(episode.reactionTime)
            : null;
          if (approach) markers.push({
            time: approach.time,
            position: item.dir === "Вверх" ? "aboveBar" : "belowBar",
            color: "#8b929c", shape: "circle",
            text: "ПОДХОД " + (index + 1)
          });
          if (reaction) markers.push({
            time: reaction.time,
            position: item.dir === "Вверх" ? "belowBar" : "aboveBar",
            color: item.dir === "Вверх" ? "#00a878" : "#e5484d",
            shape: item.dir === "Вверх" ? "arrowUp" : "arrowDown",
            text: "РЕАКЦИЯ " + (index + 1)
          });
        });
      }
      if (markers.length) {
        const markerPlugin = LightweightCharts.createSeriesMarkers(candleSeries, markers.sort((a,b)=>a.time-b.time));
        formationOverlaySeries.push({ _markerPlugin: markerPlugin });
      }
    }
    const heading = document.querySelector(".chart-heading");
    if (heading) {
      const badge = document.createElement("div");
      badge.id = "formationChartLabel";
      badge.className = "formation-chart-label";
      const sourceTf = item.tf || currentInterval;
      badge.textContent = "ФОРМАЦИЯ: " + item.type +
        (item.type === "Многократный подход" ? "" : " · " + item.dir) +
        " · график " + currentInterval + " · обнаружена на " + sourceTf;
      heading.appendChild(badge);
    }
    try {
      chart.timeScale().setVisibleRange({
        from: Math.max(candles[0].time, firstTime),
        to: Math.min(candles[candles.length-1].time, lastTime + Math.max(1, Math.round((lastTime-firstTime)*0.2)))
      });
    } catch (_) { chart.timeScale().fitContent(); }

    // Едва заметная подсветка зоны проторговки, без заливки поверх свечей.
    if (item.type === "Излом тренда" && item.consolidation &&
        Number.isFinite(Number(item.levelLower)) && Number.isFinite(Number(item.levelUpper)) &&
        Number.isFinite(Number(item.consolidationStartTime)) && Number.isFinite(Number(item.consolidationEndTime))) {
      const chartContainer = $("chart");
      const startCandle = candles.find(c => c.time >= Number(item.consolidationStartTime));
      const endCandle = [...candles].reverse().find(c => c.time <= Number(item.consolidationEndTime));
      if (chartContainer && startCandle && endCandle) {
        chartContainer.style.position = "relative";
        const x1 = chart.timeScale().timeToCoordinate(startCandle.time);
        const x2 = chart.timeScale().timeToCoordinate(endCandle.time);
        const y1 = candleSeries.priceToCoordinate(Number(item.levelUpper));
        const y2 = candleSeries.priceToCoordinate(Number(item.levelLower));
        if ([x1, x2, y1, y2].every(Number.isFinite)) {
          const box = document.createElement("div");
          box.id = "formationConsolidationBox";
          box.setAttribute("aria-hidden", "true");
          Object.assign(box.style, {
            position: "absolute",
            left: Math.min(x1, x2) + "px",
            top: Math.min(y1, y2) + "px",
            width: Math.max(2, Math.abs(x2 - x1)) + "px",
            height: Math.max(2, Math.abs(y2 - y1)) + "px",
            background: "rgba(240, 185, 11, 0.10)",
            border: "1px solid rgba(210, 155, 0, 0.48)",
            borderRadius: "3px",
            boxSizing: "border-box",
            pointerEvents: "none",
            zIndex: "2"
          });
          chartContainer.appendChild(box);
          formationConsolidationOverlay = {
            box,
            startTime: startCandle.time,
            endTime: endCandle.time,
            upper: Number(item.levelUpper),
            lower: Number(item.levelLower)
          };
          updateFormationConsolidationOverlay();
        }
      }
    }
  }

  function renderFormationDetailsBelowChart(item) {
    const panel = $("chartFormationDetails");
    const body = $("chartFormationDetailsBody");
    if (!panel || !body) return;
    body.innerHTML = "";
    if (!item) { panel.classList.add("hidden"); return; }
    panel.classList.remove("hidden");
    $("chartFormationDetailsTitle").textContent =
      (item.symbol || "Актив") + " · " + (item.side || item.dir || "Точка входа") +
      " · " + (item.formation || item.type || "Формация");
    const fields = [
      ["Стадия", item.stage || item.entryStatusLabel || "—"],
      ["Цена входа", item.entryPrice],
      ["Уровень", item.level],
      ["Контекст D", item.dailyDirection],
      ["Контекст 1H", item.hourlyDirection],
      ["Оценка", Number.isFinite(Number(item.score)) ? Number(item.score) + "/100" : "—"],
      ["Сила уровня", item.levelStrength],
      ["Запас хода", item.roomMinPercent == null ? "—" : Number(item.roomMinPercent).toFixed(2) + "%"],
      ["Риск до защиты", item.protectionRiskPercent == null ? "—" : Number(item.protectionRiskPercent).toFixed(2) + "%"]
    ];
    const grid = document.createElement("div");
    grid.className = "chart-formation-details-grid";
    for (const [label, raw] of fields) {
      const cell = document.createElement("div");
      cell.className = "chart-formation-detail";
      const name = document.createElement("div");
      name.className = "entry-field-label";
      name.textContent = label;
      const value = document.createElement("div");
      value.className = "entry-field-value";
      value.textContent = raw == null || raw === "" ? "—" : String(raw);
      cell.append(name, value); grid.appendChild(cell);
    }
    body.appendChild(grid);
    const addSection = (heading, content) => {
      if (!content) return;
      const section = document.createElement("div");
      section.className = "chart-formation-description";
      const title = document.createElement("div");
      title.className = "entry-field-label"; title.textContent = heading;
      const text = document.createElement("div");
      text.className = "chart-formation-description-text"; text.textContent = content;
      section.append(title, text); body.appendChild(section);
    };
    addSection("Подтверждение и детали", item.reason || item.methodologyText || "");
    const methodology = item.explanation?.methodology || item.methodology;
    if (methodology) {
      addSection("Методика", [methodology.state, methodology.phase,
        methodology.quality != null ? "Оценка " + methodology.quality + "/100" : ""].filter(Boolean).join(" · "));
      for (const [heading, values] of [["Поддерживает", methodology.reasons], ["Требует внимания", methodology.contradictions]]) {
        if (Array.isArray(values) && values.length) addSection(heading, values.map(x => "• " + x).join("\n"));
      }
    }
    const explanation = item.explanation || {};
    if (explanation.phase) addSection("Фаза движения", explanation.phase);
    for (const [heading, values] of [
      ["Факторы в пользу сценария", explanation.positives],
      ["Что противоречит входу", explanation.conflicts],
      ["Что ещё нужно наблюдать", explanation.watch]
    ]) if (Array.isArray(values) && values.length) addSection(heading, values.map(x => "• " + x).join("\n"));
    if (item.falseBreak?.detail) addSection("Проверка ложного пробоя · 1H",
      (item.falseBreak.label || item.falseBreak.state || "") + " · " + item.falseBreak.detail);
    if (item.btcCorrelation?.label || item.btcCorrelation?.detail)
      addSection("Связь с BTC", [item.btcCorrelation.label, item.btcCorrelation.detail].filter(Boolean).join(" · "));
  }

  window.openFormationOnChart = async function(item) {
    if (!item || !item.symbol || !item.tf) return;
    renderFormationDetailsBelowChart(item);
    window.pendingCryptoFormation = item;
    setMainTab("chart");
    if (currentSymbol !== item.symbol) await changeSymbol(item.symbol);
    if (currentInterval !== item.tf) await changeInterval(item.tf);
    if (!isLoadingMarket && candles.length) renderFormationOverlay(item);
  };

  // ============================================================
  // Event listeners
  // ============================================================

  function initEvents() {
    $("symbolSelect")?.addEventListener("change", (event) => {
      changeSymbol(event.target.value);
    });

    $("symbolSearch")?.addEventListener("input", (event) => {
      renderSymbols(event.target.value);
    });

    $("symbolSearch")?.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;

      const symbol = event.target.value.toUpperCase().trim();

      if (symbols.includes(symbol)) {
        changeSymbol(symbol);
      } else {
        showToast("Такая торговая пара не найдена.");
      }
    });

    document.querySelectorAll("[data-interval]")
      .forEach((button) => {
        button.addEventListener("click", () => {
          changeInterval(button.dataset.interval);
        });
      });

    document.querySelectorAll("[data-tool]")
      .forEach((button) => {
        button.addEventListener("click", () => {
          const tool = button.dataset.tool;

          setActiveTool(
            activeTool === tool ? "cursor" : tool
          );
        });
      });

    $("themeToggle")?.addEventListener(
      "click",
      toggleTheme
    );

    $("showSupportResistance")?.addEventListener("change", (event) => {
      showSupportResistance = !!event.target.checked;
      renderSupportResistance();
    });

    $("saveButton")?.addEventListener(
      "click",
      () => saveDrawings(true)
    );

    $("clearButton")?.addEventListener(
      "click",
      clearAllDrawings
    );

    $("undoButton")?.addEventListener(
      "click",
      undoDrawing
    );

    $("fitButton")?.addEventListener(
      "click",
      fitChart
    );

    $("authOpen")?.addEventListener("click", async () => {
      if (currentUser) {
        await signOut();
      } else {
        openAuthModal();
      }
    });

    $("authClose")?.addEventListener(
      "click",
      closeAuthModal
    );

    $("loginButton")?.addEventListener(
      "click",
      signIn
    );

    $("signupButton")?.addEventListener(
      "click",
      signUp
    );

    $("authModal")?.addEventListener("click", (event) => {
      if (event.target === $("authModal")) {
        closeAuthModal();
      }
    });

    document.addEventListener("keydown", (event) => {
      const tag = event.target?.tagName;

      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT"
      ) {
        return;
      }

      if (event.key === "Escape") {
        closeAuthModal();
        setActiveTool("cursor");
      }

      if (
        event.key === "Delete" ||
        event.key === "Backspace"
      ) {
        if (!drawingDragState) {
          deleteSelectedDrawing();
        }
      }
    });

    // Enable mouse and pointer dragging of drawings.
    initDrawingDrag();
    document.querySelectorAll("[data-main-tab]").forEach((button) => {
      button.addEventListener("click", () => {
        setMainTab(button.dataset.mainTab);
      });
    });

    $("refreshAlertCharts")?.addEventListener("click", () => {
      loadAlertChartsPage();
    });

    $("refreshVolumeSurges")?.addEventListener("click", () => {
      scanVolumeSurges();
    });

    $("alertChartsPrev")?.addEventListener("click", () => {
      if (alertChartsPage > 0) {
        alertChartsPage--;
        loadAlertChartsPage();
      }
    });

    $("alertChartsNext")?.addEventListener("click", () => {
      const pageCount = Math.ceil(alertChartsTotal / ALERT_CHARTS_PAGE_SIZE);
      if (alertChartsPage + 1 < pageCount) {
        alertChartsPage++;
        loadAlertChartsPage();
      }
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        if (isVolumeTab()) {
          markCurrentVolumeSignalsSeen();
        }
        if (!volumeSurgesLastScanAt || Date.now() - volumeSurgesLastScanAt >= 5 * 60 * 1000) {
          scanVolumeSurges();
        }
      }
    });

    window.addEventListener("focus", () => {
      if (!volumeSurgesLastScanAt || Date.now() - volumeSurgesLastScanAt >= 5 * 60 * 1000) {
        scanVolumeSurges();
      }
    });

    window.addEventListener("resize", () => {
      alertMiniCharts.forEach((item) => {
        if (item.container?.clientWidth) {
          item.chart.applyOptions({
            width: item.container.clientWidth
          });
        }
      });
    });

    initTelegramEvents();
  }

  // ============================================================
  // Initial interface
  // ============================================================

  function initializeInterface() {
    updateIntervalInterface();
    updateSymbolInterface();
    updateAuthButton();
    applyTheme();
  }

  // ============================================================
  // Application startup
  // ============================================================

  async function initApp() {
    console.log("CryptoChart starting...");

    loadPreferences();

    initSupabase();

    initializeInterface();

    initChart();

    initEvents();

    if (!chartReady) return;

    await loadSymbols();

    startVolumeSurgesPolling();

    updateSymbolInterface();
    updateIntervalInterface();

    await loadMarketData();
    await loadHourlyCandles();

    await initAuth();

    if (!currentUser) {
      await loadDrawings();
    }

    startMarketUpdates();

    console.log("CryptoChart initialized.");
  }

  // ============================================================
  // Start
  // ============================================================

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initApp);
  } else {
    initApp();
  }

})();
