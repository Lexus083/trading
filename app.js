
(() => {
  "use strict";

  // ============================================================
  // CryptoChart — Binance USDⓈ-M Futures + Supabase
  // ============================================================

  const SUPABASE_URL = "https://dgpsvbhheykvgycrprsg.supabase.co";
  const SUPABASE_KEY =
    "sb_publishable_IjDlevkVW9K06LR7-0C5rg_qfqaYYeT";

  const BINANCE_HOSTS = [
    "https://fapi.binance.com",
    "https://fapi1.binance.com",
    "https://fapi2.binance.com",
    "https://fapi3.binance.com"
  ];

  const INTERVALS = ["1m", "5m", "15m", "1h", "4h", "1d"];
  const HISTORY_LIMIT = 500;
  const UPDATE_INTERVAL = 15000;
  const DRAWINGS_INTERVAL = "ALL";

  const $ = (id) => document.getElementById(id);

  // ============================================================
  // Application state
  // ============================================================

  let supabaseClient = null;
  let currentUser = null;

  let chart = null;
  let candleSeries = null;
  let volumeSeries = null;

  let currentSymbol = "BTCUSDT";
  let currentInterval = "1h";

  let symbols = [];
  let candles = [];

  let drawings = [];
  let renderedDrawingSeries = [];
  let activeTool = null;
  let drawingStart = null;

  let isLoadingMarket = false;
  let isLoadingDrawings = false;
  let marketTimer = null;

  let currentTheme = "dark";
  let lastCandleTime = null;

  let chartReady = false;
  let authInitialized = false;

  // ============================================================
  // Storage
  // ============================================================

  const STORAGE = {
    preferences: "cryptoChartPreferences",
    theme: "cryptoChartTheme",
    drawings: "cryptoChartDrawings"
  };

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

  function savePreferences() {
    saveJSON(STORAGE.preferences, {
      symbol: currentSymbol,
      interval: currentInterval
    });
  }

  function loadPreferences() {
    const preferences = readJSON(STORAGE.preferences, {});

    if (preferences.symbol) {
      currentSymbol = preferences.symbol;
    }

    if (
      preferences.interval &&
      INTERVALS.includes(preferences.interval)
    ) {
      currentInterval = preferences.interval;
    }

    const savedTheme = localStorage.getItem(STORAGE.theme);

    if (savedTheme === "light" || savedTheme === "dark") {
      currentTheme = savedTheme;
    }
  }

  function drawingsStorageKey(symbol) {
    return `${STORAGE.drawings}_${symbol}_${DRAWINGS_INTERVAL}`;
  }

  function getLocalDrawings(symbol = currentSymbol) {
    return readJSON(drawingsStorageKey(symbol), []);
  }

  function saveLocalDrawings() {
    saveJSON(drawingsStorageKey(currentSymbol), drawings);
  }

  // ============================================================
  // Utilities
  // ============================================================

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

  function setText(id, value) {
    const element = $(id);
    if (element) element.textContent = value;
  }

  function formatPrice(value) {
    if (!Number.isFinite(Number(value))) return "—";

    return Number(value).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 8
    });
  }

  function formatVolume(value) {
    const number = Number(value);

    if (!Number.isFinite(number)) return "—";

    if (number >= 1e9) return (number / 1e9).toFixed(2) + "B";
    if (number >= 1e6) return (number / 1e6).toFixed(2) + "M";
    if (number >= 1e3) return (number / 1e3).toFixed(2) + "K";

    return number.toFixed(2);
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

  function generateId() {
    return (
      Date.now().toString(36) +
      Math.random().toString(36).slice(2, 9)
    );
  }

  function showConnectionStatus(message, connected = false) {
    const element = $("connectionStatus");
    if (!element) return;

    element.textContent = message;
    element.classList.toggle("connected", connected);
    element.classList.toggle("disconnected", !connected);
  }

  // ============================================================
  // Supabase initialization
  // ============================================================

  function initSupabase() {
    if (!window.supabase || !window.supabase.createClient) {
      console.error("Supabase JS library is not loaded.");
      showToast("Не загружена библиотека Supabase.");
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
  // Binance Futures API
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
          throw new Error(
            `Binance API: HTTP ${response.status}`
          );
        }

        return await response.json();
      } catch (error) {
        lastError = error;
        console.warn("Binance host failed:", host, error);
      }
    }

    throw lastError || new Error("Binance API unavailable");
  }

  async function loadSymbols() {
    try {
      const data = await binanceRequest(
        "/fapi/v1/exchangeInfo"
      );

      symbols = data.symbols.filter((item) => {
        return (
          item.status === "TRADING" &&
          item.contractType === "PERPETUAL" &&
          ["USDT", "USDC"].includes(item.quoteAsset)
        );
      }).map((item) => item.symbol);

      symbols.sort();

      renderSymbols();

      if (!symbols.includes(currentSymbol)) {
        currentSymbol = symbols.includes("BTCUSDT")
          ? "BTCUSDT"
          : symbols[0];
      }

      updateSymbolInterface();

    } catch (error) {
      console.error("Cannot load symbols:", error);
      showToast("Не удалось загрузить список фьючерсов Binance.");
    }
  }

  function renderSymbols(filter = "") {
    const select = $("symbolSelect");
    if (!select) return;

    const normalizedFilter = filter.toUpperCase().trim();

    const filtered = symbols.filter((symbol) =>
      symbol.includes(normalizedFilter)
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
  // Chart theme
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
      background: "#131722",
      text: "#d1d4dc",
      grid: "#1e222d",
      border: "#2a2e39",
      up: "#089981",
      down: "#f23645",
      volumeUp: "rgba(8,153,129,0.35)",
      volumeDown: "rgba(242,54,69,0.35)"
    };
  }

  function applyTheme() {
    const theme = getChartTheme();

    document.documentElement.dataset.theme = currentTheme;
    document.body.dataset.theme = currentTheme;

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

    if (volumeSeries) {
      volumeSeries.applyOptions({
        priceFormat: {
          type: "volume"
        }
      });
    }

    const button = $("themeToggle");

    if (button) {
      button.textContent =
        currentTheme === "dark" ? "☀" : "☾";
      button.title =
        currentTheme === "dark"
          ? "Светлая тема"
          : "Тёмная тема";
    }

    localStorage.setItem(STORAGE.theme, currentTheme);
  }

  function toggleTheme() {
    currentTheme =
      currentTheme === "dark" ? "light" : "dark";

    applyTheme();
  }

  // ============================================================
  // Chart initialization
  // ============================================================

  function initChart() {
    const container = $("chart");

    if (!container) {
      console.error('Element with id="chart" not found.');
      return;
    }

    if (!window.LightweightCharts) {
      console.error("Lightweight Charts library is not loaded.");
      showToast("Не загружена библиотека графика.");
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
        priceFormat: {
          type: "volume"
        },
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
      const resizeObserver = new ResizeObserver(() => {
        if (!chart || !container) return;

        chart.applyOptions({
          width: container.clientWidth,
          height: container.clientHeight || 600
        });
      });

      resizeObserver.observe(container);
    }

    chart.subscribeClick(handleChartClick);
  }

  // ============================================================
  // Load historical candles
  // ============================================================

  async function loadMarketData() {
    if (!chartReady || isLoadingMarket) return;

    isLoadingMarket = true;
    
const loadingElement = $("chartLoading");

if (loadingElement) {
  loadingElement.style.display = "none";
}
    
    showConnectionStatus("Загрузка...", false);

    try {
      const query =
        `/fapi/v1/klines?symbol=${encodeURIComponent(currentSymbol)}` +
        `&interval=${encodeURIComponent(currentInterval)}` +
        `&limit=${HISTORY_LIMIT}`;

      const data = await binanceRequest(query);

      if (!Array.isArray(data) || data.length === 0) {
        throw new Error("Binance returned empty candle data.");
      }

      candles = data.map((item) => ({
        time: Math.floor(Number(item[0]) / 1000),
        open: Number(item[1]),
        high: Number(item[2]),
        low: Number(item[3]),
        close: Number(item[4]),
        volume: Number(item[5])
      }));

      candles = candles.filter((item) =>
        Number.isFinite(item.time) &&
        Number.isFinite(item.open) &&
        Number.isFinite(item.high) &&
        Number.isFinite(item.low) &&
        Number.isFinite(item.close)
      );

      candles.sort((a, b) => a.time - b.time);

      // Remove duplicate timestamps.
      candles = candles.filter((item, index, array) =>
        index === 0 || item.time > array[index - 1].time
      );

      candleSeries.setData(candles.map((item) => ({
        time: item.time,
        open: item.open,
        high: item.high,
        low: item.low,
        close: item.close
      })));

      volumeSeries.setData(candles.map((item) => ({
        time: item.time,
        value: item.volume,
        color:
          item.close >= item.open
            ? getChartTheme().volumeUp
            : getChartTheme().volumeDown
      })));

      lastCandleTime = candles[candles.length - 1].time;

      const loadingElement = $("chartLoading");

if (loadingElement) {
  loadingElement.style.display = "none";
  loadingElement.classList.remove("active");
}
      
      chart.timeScale().fitContent();

      updateMarketInfo();

      showConnectionStatus("Binance Futures", true);

      setText(
        "lastUpdate",
        new Date().toLocaleTimeString()
      );

      // Redraw saved drawings after loading candles.
      renderDrawings();

    } catch (error) {
      console.error("Market data error:", error);
      showConnectionStatus("Ошибка подключения", false);
      showToast("Не удалось загрузить рыночные данные.");
    } finally {
      isLoadingMarket = false;
    }
  }

  // ============================================================
  // Live market update
  // ============================================================

  async function refreshMarket() {
    if (!chartReady || isLoadingMarket || !lastCandleTime) {
      return;
    }

    try {
      const query =
        `/fapi/v1/klines?symbol=${encodeURIComponent(currentSymbol)}` +
        `&interval=${encodeURIComponent(currentInterval)}` +
        "&limit=2";

      const data = await binanceRequest(query);

      if (!Array.isArray(data) || data.length === 0) {
        return;
      }

      // Use only the newest candle.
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
        !Number.isFinite(candle.close)
      ) {
        return;
      }

      // IMPORTANT:
      // Never update a candle older than the latest candle
      // already present in the series.
      if (candle.time < lastCandleTime) {
        return;
      }

      candleSeries.update({
        time: candle.time,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close
      });

      volumeSeries.update({
        time: candle.time,
        value: candle.volume,
        color:
          candle.close >= candle.open
            ? getChartTheme().volumeUp
            : getChartTheme().volumeDown
      });

      if (candle.time > lastCandleTime) {
        lastCandleTime = candle.time;
        candles.push(candle);

        if (candles.length > HISTORY_LIMIT) {
          candles.shift();
        }
      } else {
        const index = candles.findIndex(
          (entry) => entry.time === candle.time
        );

        if (index !== -1) {
          candles[index] = candle;
        }
      }

      updateMarketInfo();

      setText(
        "lastUpdate",
        new Date().toLocaleTimeString()
      );

      showConnectionStatus("Binance Futures", true);

    } catch (error) {
      console.error("Live update error:", error);
      showConnectionStatus("Ожидание данных...", false);
    }
  }

  function startMarketUpdates() {
    if (marketTimer) {
      clearInterval(marketTimer);
    }

    marketTimer = setInterval(
      refreshMarket,
      UPDATE_INTERVAL
    );
  }

  // ============================================================
  // Market information
  // ============================================================

  function updateMarketInfo() {
    if (!candles.length) return;

    const candle = candles[candles.length - 1];

    setText("lastPrice", formatPrice(candle.close));

    const ohlc = $("ohlc");

    if (ohlc) {
      ohlc.textContent =
        `O: ${formatPrice(candle.open)}  ` +
        `H: ${formatPrice(candle.high)}  ` +
        `L: ${formatPrice(candle.low)}  ` +
        `C: ${formatPrice(candle.close)}`;
    }
  }

  // ============================================================
  // Drawing data
  // ============================================================

  function normalizeDrawing(drawing) {
    if (!drawing || typeof drawing !== "object") {
      return null;
    }

    const type = drawing.type;

    if (!["horizontal", "trend", "ray"].includes(type)) {
      return null;
    }

    const result = {
      id: String(drawing.id || generateId()),
      type,
      color: drawing.color || "#2962ff",
      points: Array.isArray(drawing.points)
        ? drawing.points.map((point) => ({
            time: Number(point.time),
            price: Number(point.price)
          }))
        : [],
      createdAt: Number(drawing.createdAt) || Date.now()
    };

    if (result.points.some((point) =>
      !Number.isFinite(point.time) ||
      !Number.isFinite(point.price)
    )) {
      return null;
    }

    if (type === "horizontal" && result.points.length >= 1) {
      result.points = [result.points[0]];
    } else if (result.points.length > 2) {
      result.points = result.points.slice(0, 2);
    }

    return result;
  }

  function normalizeDrawings(list) {
    if (!Array.isArray(list)) return [];

    return list
      .map(normalizeDrawing)
      .filter(Boolean);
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
  // Migrate old local drawings to common storage
  // ============================================================

  function migrateOldLocalDrawings() {
    const allDrawings = getLocalDrawings(currentSymbol);

    for (const interval of INTERVALS) {
      const oldKey =
        `${STORAGE.drawings}_${currentSymbol}_${interval}`;

      const oldDrawings = readJSON(oldKey, []);

      if (Array.isArray(oldDrawings) && oldDrawings.length) {
        const normalized = normalizeDrawings(oldDrawings);

        for (const drawing of normalized) {
          if (!allDrawings.some((item) => item.id === drawing.id)) {
            allDrawings.push(drawing);
          }
        }

        // Preserve old data while migrating.
        saveJSON(oldKey, normalized);
      }
    }

    saveJSON(
      drawingsStorageKey(currentSymbol),
      allDrawings
    );

    return allDrawings;
  }

  // ============================================================
  // Load drawings from localStorage and Supabase
  // ============================================================

  async function loadDrawings() {
    if (isLoadingDrawings) return;

    isLoadingDrawings = true;

    try {
      const localDrawings = migrateOldLocalDrawings();

      drawings = normalizeDrawings(localDrawings);

      if (currentUser && supabaseClient) {
        const { data, error } = await supabaseClient
          .from("chart_drawings")
          .select("drawings")
          .eq("user_id", currentUser.id)
          .eq("symbol", currentSymbol)
          .eq("interval", DRAWINGS_INTERVAL)
          .maybeSingle();

        if (error) {
          console.error("Supabase load drawings error:", error);
          showToast("Не удалось загрузить рисунки из Supabase.");
        } else if (data && Array.isArray(data.drawings)) {
          drawings = mergeDrawings(
            localDrawings,
            data.drawings
          );
        }
      }

      saveLocalDrawings();
      renderDrawings();
      renderDrawingList();

    } catch (error) {
      console.error("Load drawings error:", error);
      showToast("Ошибка загрузки рисунков.");
    } finally {
      isLoadingDrawings = false;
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
          console.error("Supabase save drawings error:", error);
          showToast(
            "Рисунки сохранены локально, но ошибка Supabase: " +
            error.message
          );
          return;
        }

      } catch (error) {
        console.error("Supabase save error:", error);
        showToast("Ошибка сохранения в Supabase.");
        return;
      }
    }

    if (showMessage) {
      showToast("Рисунки сохранены.");
    }
  }

  // ============================================================
  // Remove old rendered drawing series
  // ============================================================

  function clearRenderedDrawings() {
    if (!chart) return;

    renderedDrawingSeries.forEach((series) => {
      try {
        chart.removeSeries(series);
      } catch (error) {
        console.warn("Cannot remove drawing series:", error);
      }
    });

    renderedDrawingSeries = [];
  }

  // ============================================================
  // Render drawings
  // ============================================================

  function renderDrawings() {
    if (!chart || !candleSeries) return;

    clearRenderedDrawings();

    const theme = getChartTheme();

    drawings.forEach((drawing) => {
      if (!drawing.points || !drawing.points.length) return;

      try {
        if (drawing.type === "horizontal") {
          const priceLine = candleSeries.createPriceLine({
            price: drawing.points[0].price,
            color: drawing.color || "#2962ff",
            lineWidth: 2,
            lineStyle: LightweightCharts.LineStyle.Solid,
            axisLabelVisible: true,
            title: " "
          });

          renderedDrawingSeries.push({
            priceLine: true,
            series: candleSeries,
            line: priceLine
          });

        } else if (
          drawing.type === "trend" ||
          drawing.type === "ray"
        ) {
          if (drawing.points.length < 2) return;

          const points = [...drawing.points].sort(
            (a, b) => a.time - b.time
          );

          const lineSeries = chart.addSeries(
            LightweightCharts.LineSeries,
            {
              color: drawing.color || "#2962ff",
              lineWidth: 2,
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

          renderedDrawingSeries.push(lineSeries);
        }

      } catch (error) {
        console.error("Drawing render error:", error);
      }
    });

    setText("drawingCount", String(drawings.length));
    renderDrawingList();
  }

  // ============================================================
  // Drawing list
  // ============================================================

  function renderDrawingList() {
    const container = $("drawingList");
    if (!container) return;

    container.innerHTML = "";

    drawings.forEach((drawing) => {
      const item = document.createElement("div");

      item.className = "drawing-item";

      const typeName = {
        horizontal: "Горизонтальная линия",
        trend: "Линия тренда",
        ray: "Луч"
      }[drawing.type] || "Рисунок";

      const price = drawing.points[0]
        ? formatPrice(drawing.points[0].price)
        : "";

      item.innerHTML = `
        <span
          class="drawing-color"
          style="background:${escapeHTML(drawing.color)}"
        ></span>
        <span class="drawing-name">
          ${escapeHTML(typeName)} ${escapeHTML(price)}
        </span>
        <button
          type="button"
          class="drawing-delete"
          data-delete-drawing="${escapeHTML(drawing.id)}"
          title="Удалить"
        >×</button>
      `;

      container.appendChild(item);
    });

    container.querySelectorAll("[data-delete-drawing]")
      .forEach((button) => {
        button.addEventListener("click", async () => {
          const id = button.dataset.deleteDrawing;

          drawings = drawings.filter(
            (drawing) => drawing.id !== id
          );

          renderDrawings();
          await saveDrawings();
        });
      });

    setText("drawingCount", String(drawings.length));
  }

  // ============================================================
  // Drawing tools
  // ============================================================

  function setActiveTool(tool) {
    activeTool = tool;
    drawingStart = null;

    document.querySelectorAll("[data-tool]").forEach((button) => {
      button.classList.toggle(
        "active",
        button.dataset.tool === tool
      );
    });

    if (tool) {
      showToast("Выберите точку на графике.");
    }
  }

  function getSelectedDrawingColor() {
    const element = $("drawColor");

    return element && element.value
      ? element.value
      : "#2962ff";
  }

  function getChartPoint(param) {
    if (!param || !param.time || !param.point) {
      return null;
    }

    const price = candleSeries.coordinateToPrice(
      param.point.y
    );

    if (!Number.isFinite(price)) {
      return null;
    }

    let time = param.time;

    if (typeof time !== "number") {
      return null;
    }

    return {
      time,
      price
    };
  }

  async function handleChartClick(param) {
    if (!activeTool || !chart || !candleSeries) return;

    const point = getChartPoint(param);

    if (!point) return;

    if (activeTool === "horizontal") {
      drawings.push({
        id: generateId(),
        type: "horizontal",
        color: getSelectedDrawingColor(),
        points: [point],
        createdAt: Date.now()
      });

      setActiveTool(null);

      renderDrawings();
      await saveDrawings();

      return;
    }

    if (activeTool === "trend" || activeTool === "ray") {
      if (!drawingStart) {
        drawingStart = point;
        showToast("Теперь выберите вторую точку.");
        return;
      }

      drawings.push({
        id: generateId(),
        type: activeTool,
        color: getSelectedDrawingColor(),
        points: [drawingStart, point],
        createdAt: Date.now()
      });

      drawingStart = null;
      setActiveTool(null);

      renderDrawings();
      await saveDrawings();
    }
  }

  // ============================================================
  // Drawing controls
  // ============================================================

  async function undoDrawing() {
    if (!drawings.length) {
      showToast("Нет рисунков для отмены.");
      return;
    }

    drawings.pop();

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

    renderDrawings();
    await saveDrawings();

    showToast("Все рисунки удалены.");
  }

  function fitChart() {
    if (chart) {
      chart.timeScale().fitContent();
    }
  }

  // ============================================================
  // Change symbol
  // ============================================================

  async function changeSymbol(symbol) {
    if (!symbol || symbol === currentSymbol) return;

    currentSymbol = symbol;

    savePreferences();
    updateSymbolInterface();

    drawings = [];
    clearRenderedDrawings();

    await loadMarketData();
    await loadDrawings();
  }

  // ============================================================
  // Change interval
  // ============================================================

  async function changeInterval(interval) {
    if (
      !INTERVALS.includes(interval) ||
      interval === currentInterval
    ) {
      return;
    }

    currentInterval = interval;

    savePreferences();

    document.querySelectorAll("[data-interval]")
      .forEach((button) => {
        button.classList.toggle(
          "active",
          button.dataset.interval === interval
        );
      });

    // Drawings use interval ALL, so they are not deleted
    // when switching timeframes.
    await loadMarketData();
    renderDrawings();
  }

  // ============================================================
  // Authentication interface
  // ============================================================

  function updateAuthButton() {
    const button = $("authOpen");

    if (!button) return;

    button.textContent = currentUser
      ? "Выйти"
      : "Войти";
  }

  function openAuthModal() {
    const modal = $("authModal");

    if (modal) {
      modal.classList.add("active");
      modal.style.display = "flex";
    }
  }

  function closeAuthModal() {
    const modal = $("authModal");

    if (modal) {
      modal.classList.remove("active");
      modal.style.display = "none";
    }
  }

  function setAuthMessage(message, isError = false) {
    const element = $("authMessage");

    if (!element) return;

    element.textContent = message;
    element.style.color = isError ? "#f23645" : "";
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
      // Redirect to the actual GitHub Pages website,
      // not localhost.
      const redirectUrl = window.location.origin + "/";

      const { data, error } = await supabaseClient.auth.signUp({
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

      renderDrawings();

      showToast("Вы вышли из аккаунта.");

    } catch (error) {
      console.error("Logout error:", error);
      showToast("Ошибка выхода из аккаунта.");
    }
  }

  // ============================================================
  // Authentication initialization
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

      supabaseClient.auth.onAuthStateChange(
        async (event, session) => {
          currentUser = session?.user || null;

          updateAuthButton();

          if (
            event === "SIGNED_IN" ||
            event === "TOKEN_REFRESHED"
          ) {
            await loadDrawings();
          }

          if (event === "SIGNED_OUT") {
            drawings = getLocalDrawings();
            renderDrawings();
          }
        }
      );

      if (currentUser) {
        await loadDrawings();
      }

    } catch (error) {
      console.error("Auth initialization error:", error);
    }
  }

  // ============================================================
  // Event listeners
  // ============================================================

  function initEvents() {
    const symbolSelect = $("symbolSelect");

    if (symbolSelect) {
      symbolSelect.addEventListener("change", (event) => {
        changeSymbol(event.target.value);
      });
    }

    const symbolSearch = $("symbolSearch");

    if (symbolSearch) {
      symbolSearch.addEventListener("input", (event) => {
        renderSymbols(event.target.value);
      });

      symbolSearch.addEventListener("change", (event) => {
        const value = event.target.value.toUpperCase().trim();

        if (symbols.includes(value)) {
          changeSymbol(value);
        }
      });

      symbolSearch.addEventListener("keydown", (event) => {
        if (event.key !== "Enter") return;

        const value = event.target.value.toUpperCase().trim();

        if (symbols.includes(value)) {
          changeSymbol(value);
        } else {
          showToast("Такой фьючерс не найден.");
        }
      });
    }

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
            activeTool === tool ? null : tool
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
  }

  // ============================================================
  // Initial interface state
  // ============================================================

  function initializeInterface() {
    loadPreferences();

    applyTheme();

    document.querySelectorAll("[data-interval]")
      .forEach((button) => {
        button.classList.toggle(
          "active",
          button.dataset.interval === currentInterval
        );
      });

    updateSymbolInterface();
    updateAuthButton();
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

    await loadSymbols();

    if (symbols.length && !symbols.includes(currentSymbol)) {
      currentSymbol = symbols.includes("BTCUSDT")
        ? "BTCUSDT"
        : symbols[0];
    }

    updateSymbolInterface();

    await loadMarketData();

    await initAuth();

    // Load local drawings even when user is not logged in.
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
