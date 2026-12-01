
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

  const INTERVALS = ["1m", "5m", "15m", "1h", "4h", "1d"];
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

  minDistance: 10,
  minMovePercent: 0.3,
  minTouches: 2,
  touchTolerancePercent: 0.15,
  breakoutPercent: 0.75,
  
  descendingColor: "#ff5252",
  ascendingColor: "#00c853",

  lineWidth: 2
};

  const SUPPORT_RESISTANCE_CONFIG = {
  enabled: true,

  sourceInterval: "1h",

  pivotLeft: 2,
  pivotRight: 2,

  // Допустимое расстояние между экстремумами
  // для объединения их в одну область
  clusterPercent: 0.25,

  // Ширина области относительно её центральной цены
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

// Защита от повторной регистрации одного пробоя
let lastAutomaticBreakoutKey = "";
  // Храним отдельные ключи для каждого пробоя.
let automaticBreakoutKeys = new Set();
  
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

      // Пробой нисходящей линии вверх.
      if (
        type === "descending" &&
        closedCandle.close >=
          expectedPrice * (1 + breakoutTolerance)
      ) {
        direction = "BULLISH";
      }

      // Пробой восходящей линии вниз.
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

// Проверяем, регистрировался ли этот пробой ранее.
if (automaticBreakoutKeys.has(key)) return;

// Запоминаем пробой отдельно от остальных.
automaticBreakoutKeys.add(key);

// Ограничиваем размер хранилища.
if (automaticBreakoutKeys.size > 1000) {
  const oldestKey = automaticBreakoutKeys.values().next().value;
  automaticBreakoutKeys.delete(oldestKey);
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

      events.push(event);

      console.warn(
        "AUTOMATIC TRENDLINE BREAKOUT CONFIRMED",
        event
      );
    }

    checkTrend(trends.descending, "descending");
    checkTrend(trends.ascending, "ascending");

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
  let drawings = [];
  let hourlyCandles = [];
  let supportResistanceLines = [];
  let hourlyLevelsRequestId = 0;
  let hourlyLevelsTimer = null;
  let renderedDrawingSeries = [];

  let activeTool = "cursor";
  let drawingStart = null;

  let selectedDrawingId = null;
  let drawingDragState = null;

  let isLoadingMarket = false;
  let isLoadingDrawings = false;
  let drawingsRequestId = 0;
  let chartReady = false;
  let authInitialized = false;
  let telegramStatusTimer = null;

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

    for (const host of BINANCE_HOSTS) {
      try {
        const response = await fetch(host + path, {
          method: "GET",
          cache: "no-store"
        });

        if (!response.ok) {
          throw new Error(`Binance API HTTP ${response.status}`);
        }

        return await response.json();

      } catch (error) {
        lastError = error;
        console.warn("Binance host error:", host, error);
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

      symbols = data.symbols
        .filter((item) => (
          item.status === "TRADING" &&
          item.contractType === "PERPETUAL" &&
          ["USDT", "USDC"].includes(item.quoteAsset)
        ))
        .map((item) => item.symbol)
        .sort();

      if (!symbols.length) {
        throw new Error("No trading pairs returned.");
      }

      if (!symbols.includes(currentSymbol)) {
        currentSymbol = symbols.includes("BTCUSDT")
          ? "BTCUSDT"
          : symbols[0];
      }

      renderSymbols();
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
      "1h": "1 час",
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

    candleSeries = chart.addSeries(
      LightweightCharts.CandlestickSeries,
      {
        upColor: theme.up,
        downColor: theme.down,
        borderUpColor: theme.up,
        borderDownColor: theme.down,
        wickUpColor: theme.up,
        wickDownColor: theme.down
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
      });

      observer.observe(container);
    }

    chart.subscribeClick(handleChartClick);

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
      `&interval=1h&limit=1000`;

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

    console.log("1H SUPPORT/RESISTANCE DATA", {
      symbol: symbolAtRequest,
      candles: hourlyCandles.length
    });

  } catch (error) {
    console.error("Hourly candles loading error:", error);
  }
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

function findSwingPoints(sourceCandles) {
  const highs = [];
  const lows = [];

  const left = AUTO_TREND_CONFIG.pivotLeft;
  const right = AUTO_TREND_CONFIG.pivotRight;

  for (
    let i = left;
    i < sourceCandles.length - right;
    i++
  ) {
    const current = sourceCandles[i];

    let isHigh = true;
    let isLow = true;

    for (let j = i - left; j <= i + right; j++) {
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
        time: current.time,
        price: current.high
      });
    }

    if (isLow) {
      lows.push({
        index: i,
        time: current.time,
        price: current.low
      });
    }
  }

  return { highs, lows };
}

// ============================================================
// Support / Resistance calculations from 1H candles
// ============================================================

function buildPriceZones(points, side, currentPrice) {
  if (!points.length || !Number.isFinite(currentPrice)) {
    return [];
  }

  const sorted = [...points].sort(
    (a, b) => a.price - b.price
  );

  const clusters = [];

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
        points: []
      };

      clusters.push(cluster);
    }

    cluster.total += point.price;
    cluster.count++;
    cluster.points.push(point);
  });

  const zones = clusters
    .filter((cluster) => (
      cluster.count >= SUPPORT_RESISTANCE_CONFIG.minTouches
    ))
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
        touches: cluster.count
      };
    });

  let filtered;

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
    SUPPORT_RESISTANCE_CONFIG.maxZonesPerSide
  );
}

function calculateSupportResistance() {
  if (hourlyCandles.length < 20 || !candles.length) {
    return {
      supports: [],
      resistances: []
    };
  }

  // Последняя часовая свеча может быть незакрытой.
  const closedHourlyCandles = hourlyCandles.slice(0, -1);

  const { highs, lows } =
    findSwingPoints(closedHourlyCandles);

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
    const lowerLine = candleSeries.createPriceLine({
      price: zone.lower,
      color,
      lineWidth: 1,
      lineStyle: LightweightCharts.LineStyle.Dashed,
      axisLabelVisible: true,
      title: `${label} нижняя`
    });

    const upperLine = candleSeries.createPriceLine({
      price: zone.upper,
      color,
      lineWidth: 1,
      lineStyle: LightweightCharts.LineStyle.Dashed,
      axisLabelVisible: true,
      title: `${label} верхняя`
    });

    supportResistanceLines.push(lowerLine, upperLine);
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

function validateTrendTouches(first, second, sourceCandles, type) {
  const distance = second.index - first.index;

  if (distance <= 0) {
    return {
      valid: false,
      touches: 0,
      broken: false
    };
  }

  const slope =
    (second.price - first.price) / distance;

  const tolerance =
    AUTO_TREND_CONFIG.touchTolerancePercent / 100;

  const breakoutTolerance =
    AUTO_TREND_CONFIG.breakoutPercent / 100;

  // Обе опорные точки считаем касаниями
  let touches = 2;
  let lastTouchIndex = second.index;
  let broken = false;

  // Проверяем только свечи ПОСЛЕ второй опорной точки
  for (
    let i = second.index + 1;
    i < sourceCandles.length;
    i++
  ) {
    const candle = sourceCandles[i];

    const expectedPrice =
      first.price + slope * (i - first.index);

    if (
      !Number.isFinite(expectedPrice) ||
      expectedPrice <= 0
    ) {
      continue;
    }

    // Пробой нисходящей линии сопротивления
    if (
      type === "high" &&
      candle.close >= expectedPrice * (1 + breakoutTolerance)
    ) {
      broken = true;
      break;
    }

    // Пробой восходящей линии поддержки
    if (
      type === "low" &&
      candle.close <= expectedPrice * (1 - breakoutTolerance)
    ) {
      broken = true;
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
      !broken &&
      touches >= AUTO_TREND_CONFIG.minTouches,
    touches,
    broken
  };
}
  
// ============================================================
// Render automatic trendlines
// ============================================================

function clearAutomaticTrendlines() {
  if (!chart) return;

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

  automaticTrendSeries = [];
}

function renderAutomaticTrendlines() {
  clearAutomaticTrendlines();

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
    return;
  }

  // Последняя свеча может быть незакрытой.
  // Для поиска экстремумов используем только закрытые свечи.
  const analysisCandles = candles.slice(0, -1);

  const { highs, lows } =
    findSwingPoints(analysisCandles);

  const trends = findAutomaticTrend(
    highs,
    lows,
    analysisCandles
  );
  
  // Сохраняем линии для проверки пробоя
  // при закрытии следующей свечи
  automaticTrendState = {
    descending: trends.descending,
    ascending: trends.ascending
  };
  
// ============================================================
// Detect confirmed automatic trendline breakouts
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

    // Закрытие выше нисходящей линии сопротивления
    if (
      type === "descending" &&
      closedCandle.close >=
        expectedPrice * (1 + breakoutTolerance)
    ) {
      direction = "BULLISH";
    }

    // Закрытие ниже восходящей линии поддержки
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

    if (key === lastAutomaticBreakoutKey) return;

    lastAutomaticBreakoutKey = key;

    const deviationPercent =
      ((closedCandle.close - expectedPrice) /
        expectedPrice) * 100;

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

    events.push(event);

    console.warn(
      "AUTOMATIC TRENDLINE BREAKOUT CONFIRMED",
      event
    );
  }

  checkTrend(trends.descending, "descending");
  checkTrend(trends.ascending, "ascending");

  return events;
}

// ============================================================
// Find automatic descending and ascending trendlines
// ============================================================

function findAutomaticTrend(highs, lows, sourceCandles) {
  let descending = null;
  let ascending = null;

  const maxCandidates = 60;

  // ----------------------------------------------------------
  // Find best descending trendline — Lower Highs
  // ----------------------------------------------------------

  const recentHighs = highs.slice(-maxCandidates);

  let bestDescendingScore = -Infinity;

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

      // Второй максимум должен быть ниже первого
      if (second.price >= first.price) {
        continue;
      }

      const movePercent =
        ((first.price - second.price) / first.price) * 100;

      if (
        movePercent < AUTO_TREND_CONFIG.minMovePercent
      ) {
        continue;
      }

      const validation = validateTrendTouches(
        first,
        second,
        sourceCandles,
        "high"
      );

      if (!validation.valid) {
        continue;
      }

      // Оцениваем количество касаний и актуальность линии
      const recency =
        second.index / sourceCandles.length;

      const score =
        validation.touches * 10 + recency;

      if (score > bestDescendingScore) {
        bestDescendingScore = score;

        descending = {
          first,
          second,
          touches: validation.touches
        };
      }
    }
  }

  // ----------------------------------------------------------
  // Find best ascending trendline — Higher Lows
  // ----------------------------------------------------------

  const recentLows = lows.slice(-maxCandidates);

  let bestAscendingScore = -Infinity;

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

      // Второй минимум должен быть выше первого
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

      const validation = validateTrendTouches(
        first,
        second,
        sourceCandles,
        "low"
      );

      if (!validation.valid) {
        continue;
      }

      const recency =
        second.index / sourceCandles.length;

      const score =
        validation.touches * 10 + recency;

      if (score > bestAscendingScore) {
        bestAscendingScore = score;

        ascending = {
          first,
          second,
          touches: validation.touches
        };
      }
    }
  }

  return {
    descending,
    ascending
  };
}
  console.log("AUTO TREND DIAGNOSTICS", {
    interval: currentInterval,
    candles: analysisCandles.length,
    swingHighs: highs.length,
    swingLows: lows.length,
    descendingFound: Boolean(trends.descending),
    ascendingFound: Boolean(trends.ascending),
    descending: trends.descending,
    ascending: trends.ascending,
    descendingTouches: trends.descending?.touches || 0,
    ascendingTouches: trends.ascending?.touches || 0
  });

  function drawTrend(trend, color) {
    if (!trend) return;

    const { first, second } = trend;

    const barsBetween = second.index - first.index;

    if (
      barsBetween < AUTO_TREND_CONFIG.minDistance ||
      barsBetween > AUTO_TREND_CONFIG.maxLength
    ) {
      return;
    }

    // Наклон цены на один бар
    const slope =
      (second.price - first.price) / barsBetween;

    // Фактическая длительность одного бара
    // между двумя опорными экстремумами
    const secondsPerBar =
      (second.time - first.time) / barsBetween;

    if (
      !Number.isFinite(secondsPerBar) ||
      secondsPerBar <= 0
    ) {
      return;
    }

    const availableBars =
      analysisCandles.length - first.index;

    const lineLength = Math.min(
      AUTO_TREND_CONFIG.maxLength,
      Math.max(
        AUTO_TREND_CONFIG.minLength,
        availableBars
      )
    );

    // Продолжаем линию строго по тому же наклону
    const endTime =
      first.time + lineLength * secondsPerBar;

    const endPrice =
      first.price + slope * lineLength;

    if (
      !Number.isFinite(endPrice) ||
      endPrice <= 0
    ) {
      return;
    }

    const lineSeries = chart.addSeries(
      LightweightCharts.LineSeries,
      {
        color,
        lineWidth: AUTO_TREND_CONFIG.lineWidth,
        lineStyle: LightweightCharts.LineStyle.Solid,
        crosshairMarkerVisible: false,
        lastValueVisible: false,
        priceLineVisible: false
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

  drawTrend(
    trends.descending,
    AUTO_TREND_CONFIG.descendingColor
  );

  drawTrend(
    trends.ascending,
    AUTO_TREND_CONFIG.ascendingColor
  );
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

  function setActiveTool(tool) {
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

    if (tool && tool !== "cursor" && tool !== "delete") {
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
    
    currentSymbol = symbol;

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

      supabaseClient.auth.onAuthStateChange(
        (event, session) => {
          currentUser = session?.user || null;

          updateAuthButton();

          if (event === "SIGNED_IN") {
            setTimeout(() => {
              loadDrawings();
              loadTelegramStatus();
            }, 0);
          }

          if (event === "SIGNED_OUT") {
            stopTelegramStatusPolling();

            drawings = getLocalDrawings();
            selectedDrawingId = null;
            renderDrawings();

            setTimeout(() => loadTelegramStatus(), 0);
          }
        }
      );

    } catch (error) {
      console.error("Auth initialization error:", error);
    }
  }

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

window.testCryptoChartBreakouts = function () {
  const originalState = automaticTrendState;
  const originalKey = lastAutomaticBreakoutKey;

  const testIndex = candles.length;
  const testTime = Math.floor(Date.now() / 1000);

  function runTest(type, direction, offset) {
    const trend = originalState[type];

    if (!trend || !trend.first || !trend.second) {
      console.warn("Линия не найдена:", type);
      return null;
    }

    const distance = trend.second.index - trend.first.index;

    if (distance <= 0 || testIndex <= trend.second.index) {
      console.warn("Некорректные индексы:", type);
      return null;
    }

    const slope =
      (trend.second.price - trend.first.price) / distance;

    const expectedPrice =
      trend.first.price +
      slope * (testIndex - trend.first.index);

    const close = direction === "BULLISH"
      ? expectedPrice * 1.01
      : expectedPrice * 0.99;

    automaticTrendState = {
      descending: type === "descending" ? trend : null,
      ascending: type === "ascending" ? trend : null
    };

    lastAutomaticBreakoutKey = "";

    return detectAutomaticTrendlineBreakout(
      {
        time: testTime + offset,
        close
      },
      testIndex
    );
  }

  try {
    const bullish = runTest("descending", "BULLISH", 1);
    const bearish = runTest("ascending", "BEARISH", 2);

    console.log("РЕЗУЛЬТАТ БЫЧЬЕГО ТЕСТА:", bullish);
    console.log("РЕЗУЛЬТАТ МЕДВЕЖЬЕГО ТЕСТА:", bearish);

    return { bullish, bearish };
  } finally {
    automaticTrendState = originalState;
    lastAutomaticBreakoutKey = originalKey;
  }
};

  
window.testCryptoChartBreakoutThreshold = function () {
  const originalState = automaticTrendState;
  const originalKey = lastAutomaticBreakoutKey;

  const testIndex = candles.length;
  const testTime = Math.floor(Date.now() / 1000);

  const testCases = [
    { type: "descending", direction: "BULLISH", percent: 0.50, expected: false },
    { type: "descending", direction: "BULLISH", percent: 0.74, expected: false },
    { type: "descending", direction: "BULLISH", percent: 0.76, expected: true },

    { type: "ascending", direction: "BEARISH", percent: 0.50, expected: false },
    { type: "ascending", direction: "BEARISH", percent: 0.74, expected: false },
    { type: "ascending", direction: "BEARISH", percent: 0.76, expected: true }
  ];

  const results = [];

  try {
    console.log("===== THRESHOLD TEST START =====");

    for (let i = 0; i < testCases.length; i++) {
      const test = testCases[i];
      const trend = originalState[test.type];

      if (!trend || !trend.first || !trend.second) {
        throw new Error("Трендовая линия не найдена: " + test.type);
      }

      const distance = trend.second.index - trend.first.index;

      if (distance <= 0 || testIndex <= trend.second.index) {
        throw new Error("Некорректные индексы линии: " + test.type);
      }

      const slope =
        (trend.second.price - trend.first.price) / distance;

      const linePrice =
        trend.first.price +
        slope * (testIndex - trend.first.index);

      const deviation = test.percent / 100;

      const close = test.direction === "BULLISH"
        ? linePrice * (1 + deviation)
        : linePrice * (1 - deviation);

      automaticTrendState = {
        descending: test.type === "descending" ? trend : null,
        ascending: test.type === "ascending" ? trend : null
      };

      lastAutomaticBreakoutKey = "";

      const events = detectAutomaticTrendlineBreakout(
        {
          time: testTime + i + 10,
          close
        },
        testIndex
      );

      const detected = events.length > 0;
      const passed = detected === test.expected;

      const result = {
        line: test.type,
        direction: test.direction,
        deviation: test.percent + "%",
        expectedBreakout: test.expected,
        actualBreakout: detected,
        test: passed ? "PASS" : "FAIL"
      };

      results.push(result);
      console.log("THRESHOLD TEST:", result);
    }

    const allPassed = results.every(item => item.test === "PASS");

    console.log("===== THRESHOLD TEST SUMMARY =====");
    console.table(results);
    console.log(
      allPassed
        ? "ALL TESTS PASSED"
        : "SOME TESTS FAILED"
    );

    return { allPassed, results };

  } finally {
    automaticTrendState = originalState;
    lastAutomaticBreakoutKey = originalKey;
  }
};

  
window.testCryptoChartBreakoutDuplicates = function () {
  const originalState = automaticTrendState;
  const originalKey = lastAutomaticBreakoutKey;

  const testIndex = candles.length;
  const testTime = Math.floor(Date.now() / 1000) + 100;

  const results = [];

  function getTestCandle(type, time) {
    const trend = originalState[type];

    if (!trend || !trend.first || !trend.second) {
      throw new Error("Линия не найдена: " + type);
    }

    const distance = trend.second.index - trend.first.index;

    if (distance <= 0 || testIndex <= trend.second.index) {
      throw new Error("Некорректные индексы: " + type);
    }

    const slope =
      (trend.second.price - trend.first.price) / distance;

    const linePrice =
      trend.first.price +
      slope * (testIndex - trend.first.index);

    return {
      time,
      close: type === "descending"
        ? linePrice * 1.01
        : linePrice * 0.99
    };
  }

  function checkSingleLine(type) {
    automaticTrendState = {
      descending: type === "descending"
        ? originalState.descending : null,
      ascending: type === "ascending"
        ? originalState.ascending : null
    };

    lastAutomaticBreakoutKey = "";

    const candle = getTestCandle(type, testTime + 1);

    const first = detectAutomaticTrendlineBreakout(
      candle, testIndex
    );

    const second = detectAutomaticTrendlineBreakout(
      candle, testIndex
    );

    const passed = first.length === 1 && second.length === 0;

    results.push({
      test: "Повтор одного пробоя: " + type,
      firstCall: first.length,
      secondCall: second.length,
      result: passed ? "PASS" : "FAIL"
    });
  }

  try {
    console.log("===== DUPLICATE TEST START =====");

    checkSingleLine("descending");
    checkSingleLine("ascending");

    // Проверяем две линии на одной и той же свече.
    automaticTrendState = originalState;
    lastAutomaticBreakoutKey = "";

    const sameCandle = {
      time: testTime + 10
    };

    const descendingCandle = getTestCandle(
      "descending", sameCandle.time
    );

    const ascendingCandle = getTestCandle(
      "ascending", sameCandle.time
    );

    const bothFirst = detectAutomaticTrendlineBreakout(
      {
        time: sameCandle.time,
        close: descendingCandle.close
      },
      testIndex
    );

    const bothSecond = detectAutomaticTrendlineBreakout(
      {
        time: sameCandle.time,
        close: ascendingCandle.close
      },
      testIndex
    );

    const bothRepeat = detectAutomaticTrendlineBreakout(
      {
        time: sameCandle.time,
        close: descendingCandle.close
      },
      testIndex
    );

    const combinedPassed =
      bothFirst.length === 1 &&
      bothSecond.length === 1 &&
      bothRepeat.length === 0;

    results.push({
      test: "Две линии и повтор на одной свече",
      firstCall: bothFirst.length,
      secondCall: bothSecond.length,
      repeatedCall: bothRepeat.length,
      result: combinedPassed ? "PASS" : "FAIL"
    });

    console.table(results);

    const allPassed = results.every(
      item => item.result === "PASS"
    );

    console.log(
      allPassed
        ? "ALL DUPLICATE TESTS PASSED"
        : "DUPLICATE PROTECTION NEEDS IMPROVEMENT"
    );

    return { allPassed, results };

  } finally {
    automaticTrendState = originalState;
    lastAutomaticBreakoutKey = originalKey;
  }
};

console.log("CryptoChart breakout test loaded");

})();
