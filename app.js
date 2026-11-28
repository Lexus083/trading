
(() => {
  "use strict";

  // =========================================================
  // НАСТРОЙКИ
  // =========================================================

  const SUPABASE_URL = "https://dgpsvbhheykvgycrprsg.supabase.co";
  const SUPABASE_ANON_KEY = "sb_publishable_IjDlevkVW9K06LR7-0C5rg_qfqaYYeT";

  const FUTURES_APIS = [
    "https://fapi.binance.com",
    "https://fapi1.binance.com",
    "https://fapi2.binance.com",
    "https://fapi3.binance.com"
  ];

  const INTERVALS = ["1m", "5m", "15m", "1h", "4h", "1d"];
  const KLINE_LIMIT = 500;
  const REFRESH_INTERVAL = 15000;

  const DRAWINGS_KEY = "cryptoChartDrawings";
  const PREFERENCES_KEY = "cryptoChartPreferences";
  const THEME_KEY = "cryptoChartTheme";

  const THEMES = {
    dark: {
      background: "#0b0e11",
      text: "#eaecef",
      grid: "#252a32",
      border: "#2b3139",
      crosshair: "#75808d",
      volumeUp: "rgba(14,203,129,0.45)",
      volumeDown: "rgba(246,70,93,0.45)"
    },
    light: {
      background: "#ffffff",
      text: "#1e2329",
      grid: "#edf0f3",
      border: "#dce0e5",
      crosshair: "#8a929c",
      volumeUp: "rgba(14,171,112,0.40)",
      volumeDown: "rgba(226,65,83,0.40)"
    }
  };

  // =========================================================
  // DOM
  // =========================================================

  const $ = (id) => document.getElementById(id);

  const chartElement = $("chart");
  const symbolSelect = $("symbolSelect");
  const symbolSearch = $("symbolSearch");
  const chartSymbolElement = $("chartSymbol");
  const chartIntervalElement = $("chartInterval");
  const connectionStatus = $("connectionStatus");
  const lastPriceElement = $("lastPrice");
  const ohlcElement = $("ohlc");
  const chartLoading = $("chartLoading");
  const drawingCountElement = $("drawingCount");
  const drawingListElement = $("drawingList");
  const drawColorElement = $("drawColor");
  const toastElement = $("toast");

  if (!chartElement || !window.LightweightCharts) {
    console.error("Не найден график или библиотека Lightweight Charts.");
    return;
  }

  // =========================================================
  // СОСТОЯНИЕ
  // =========================================================

  let chart = null;
  let candleSeries = null;
  let volumeSeries = null;

  let currentSymbol = "BTCUSDT";
  let currentInterval = "1h";
  let currentTheme = "dark";

  let availableSymbols = [];
  let candles = [];
  let drawings = [];
  let drawingSeries = [];

  let activeTool = "cursor";
  let drawingStartPoint = null;

  let supabaseClient = null;
  let currentUser = null;

  let refreshTimer = null;
  let toastTimer = null;
  let isChangingMarket = false;

  // =========================================================
  // ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ
  // =========================================================

  function showToast(message) {
    if (!toastElement) return;

    toastElement.textContent = message;
    toastElement.classList.add("show");

    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastElement.classList.remove("show");
    }, 3000);
  }

  function setConnectionStatus(text, state = "") {
    if (!connectionStatus) return;

    connectionStatus.className = "status " + state;
    connectionStatus.innerHTML =
      '<span class="status-dot"></span>' + text;
  }

  function setLoading(value) {
    if (!chartLoading) return;
    chartLoading.classList.toggle("hidden", !value);
  }

  function formatPrice(value) {
    if (!Number.isFinite(value)) return "—";

    if (value >= 1000) {
      return value.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      });
    }

    if (value >= 1) {
      return value.toFixed(4);
    }

    if (value >= 0.01) {
      return value.toFixed(5);
    }

    return value.toFixed(8);
  }

  function getStorageKey() {
    return `${currentSymbol}_ALL`;
  }

  function safeJSONParse(value, fallback) {
    try {
      return JSON.parse(value);
    } catch {
      return fallback;
    }
  }

  async function fetchWithTimeout(url, timeout = 12000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);

    try {
      const response = await fetch(url, {
        signal: controller.signal,
        cache: "no-store"
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchFromFutures(path) {
    let lastError = null;

    for (const base of FUTURES_APIS) {
      try {
        return await fetchWithTimeout(base + path);
      } catch (error) {
        lastError = error;
      }
    }

    throw lastError || new Error("Binance Futures недоступен");
  }

  // =========================================================
  // ПОЛЬЗОВАТЕЛЬСКИЕ НАСТРОЙКИ
  // =========================================================

  function loadSavedPreferences() {
    const preferences = safeJSONParse(
      localStorage.getItem(PREFERENCES_KEY),
      {}
    );

    if (preferences && typeof preferences === "object") {
      if (typeof preferences.symbol === "string") {
        currentSymbol = preferences.symbol;
      }

      if (INTERVALS.includes(preferences.interval)) {
        currentInterval = preferences.interval;
      }
    }

    const savedTheme = localStorage.getItem(THEME_KEY);

    if (savedTheme === "light" || savedTheme === "dark") {
      currentTheme = savedTheme;
    }
  }

  function savePreferences() {
    localStorage.setItem(
      PREFERENCES_KEY,
      JSON.stringify({
        symbol: currentSymbol,
        interval: currentInterval
      })
    );

    localStorage.setItem(THEME_KEY, currentTheme);
  }

  // =========================================================
  // ТЕМА
  // =========================================================

  function applyTheme() {
    const theme = THEMES[currentTheme];

    document.body.classList.toggle(
      "dark-theme",
      currentTheme === "dark"
    );

    document.body.classList.toggle(
      "light-theme",
      currentTheme === "light"
    );

    if (chart) {
      chart.applyOptions({
        layout: {
          background: {
            type: "solid",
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
        },
        crosshair: {
          vertLine: {
            color: theme.crosshair
          },
          horzLine: {
            color: theme.crosshair
          }
        }
      });

      if (volumeSeries) {
        volumeSeries.applyOptions({
          priceFormat: {
            type: "volume"
          }
        });
      }
    }

    const button = $("themeToggle");

    if (button) {
      button.textContent =
        currentTheme === "dark"
          ? "☀ Светлая тема"
          : "☾ Тёмная тема";
    }

    localStorage.setItem(THEME_KEY, currentTheme);
  }

  function toggleTheme() {
    currentTheme = currentTheme === "dark" ? "light" : "dark";
    applyTheme();
    savePreferences();
  }

  // =========================================================
  // СОЗДАНИЕ ГРАФИКА
  // =========================================================

  function initChart() {
    const theme = THEMES[currentTheme];

    chart = LightweightCharts.createChart(chartElement, {
      width: chartElement.clientWidth,
      height: chartElement.clientHeight,

      layout: {
        background: {
          type: "solid",
          color: theme.background
        },
        textColor: theme.text,
        attributionLogo: false
      },

      grid: {
        vertLines: { color: theme.grid },
        horzLines: { color: theme.grid }
      },

      crosshair: {
        mode: LightweightCharts.CrosshairMode.Normal,
        vertLine: { color: theme.crosshair },
        horzLine: { color: theme.crosshair }
      },

      rightPriceScale: {
        borderColor: theme.border
      },

      timeScale: {
        borderColor: theme.border,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 8
      },

      localization: {
        locale: "ru-RU"
      },

      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: true
      },

      handleScale: {
        axisPressedMouseMove: true,
        mouseWheel: true,
        pinch: true
      }
    });

    candleSeries = chart.addSeries(
      LightweightCharts.CandlestickSeries,
      {
        upColor: "#0ecb81",
        downColor: "#f6465d",
        borderUpColor: "#0ecb81",
        borderDownColor: "#f6465d",
        wickUpColor: "#0ecb81",
        wickDownColor: "#f6465d",
        priceLineVisible: true,
        lastValueVisible: true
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

    applyTheme();

    const resizeObserver = new ResizeObserver(() => {
      if (!chart) return;

      chart.applyOptions({
        width: chartElement.clientWidth,
        height: chartElement.clientHeight
      });
    });

    resizeObserver.observe(chartElement);

    chart.subscribeClick(handleChartClick);
  }

  // =========================================================
  // ЗАГРУЗКА СПИСКА ФЬЮЧЕРСНЫХ ПАР
  // =========================================================

  async function loadFuturesSymbols() {
    setConnectionStatus("Загрузка списка пар...");

    try {
      const data = await fetchFromFutures(
        "/fapi/v1/exchangeInfo"
      );

      availableSymbols = data.symbols
        .filter((item) => {
          return (
            item.status === "TRADING" &&
            item.contractType === "PERPETUAL" &&
            ["USDT", "USDC"].includes(item.quoteAsset)
          );
        })
        .map((item) => item.symbol)
        .sort((a, b) => a.localeCompare(b));

      if (!availableSymbols.length) {
        throw new Error("Binance не вернул список фьючерсных пар");
      }

      if (!availableSymbols.includes(currentSymbol)) {
        currentSymbol = availableSymbols.includes("BTCUSDT")
          ? "BTCUSDT"
          : availableSymbols[0];
      }

      renderSymbolOptions();
      savePreferences();

      setConnectionStatus(
        `Фьючерсы: ${availableSymbols.length} пар`,
        "connected"
      );

    } catch (error) {
      console.error("Ошибка загрузки списка пар:", error);

      availableSymbols = [
        "BTCUSDT",
        "ETHUSDT",
        "BNBUSDT",
        "SOLUSDT",
        "XRPUSDT",
        "DOGEUSDT"
      ];

      if (!availableSymbols.includes(currentSymbol)) {
        currentSymbol = "BTCUSDT";
      }

      renderSymbolOptions();

      setConnectionStatus("Резервный список пар", "error");
      showToast("Не удалось получить полный список пар Binance.");
    }
  }

  function renderSymbolOptions(filter = "") {
    if (!symbolSelect) return;

    const query = filter.trim().toUpperCase();

    const filtered = availableSymbols.filter((symbol) => {
      return symbol.includes(query);
    });

    symbolSelect.innerHTML = "";

    if (!filtered.length) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "Пары не найдены";
      symbolSelect.appendChild(option);
      return;
    }

    const fragment = document.createDocumentFragment();

    filtered.forEach((symbol) => {
      const option = document.createElement("option");
      option.value = symbol;
      option.textContent = symbol;
      fragment.appendChild(option);
    });

    symbolSelect.appendChild(fragment);

    if (filtered.includes(currentSymbol)) {
      symbolSelect.value = currentSymbol;
    } else if (!query && availableSymbols.includes(currentSymbol)) {
      symbolSelect.value = currentSymbol;
    }
  }

  // =========================================================
  // ЗАГРУЗКА СВЕЧЕЙ BINANCE FUTURES
  // =========================================================

  async function loadMarket() {
    setLoading(true);

    try {
      const params = new URLSearchParams({
        symbol: currentSymbol,
        interval: currentInterval,
        limit: String(KLINE_LIMIT)
      });

      const data = await fetchFromFutures(
        "/fapi/v1/klines?" + params.toString()
      );

      if (!Array.isArray(data) || !data.length) {
        throw new Error("Binance вернул пустой список свечей");
      }

      candles = data.map((item) => ({
        time: Math.floor(Number(item[0]) / 1000),
        open: Number(item[1]),
        high: Number(item[2]),
        low: Number(item[3]),
        close: Number(item[4]),
        volume: Number(item[5])
      }));

      candleSeries.setData(
        candles.map((candle) => ({
          time: candle.time,
          open: candle.open,
          high: candle.high,
          low: candle.low,
          close: candle.close
        }))
      );

      const theme = THEMES[currentTheme];

      volumeSeries.setData(
        candles.map((candle) => ({
          time: candle.time,
          value: candle.volume,
          color:
            candle.close >= candle.open
              ? theme.volumeUp
              : theme.volumeDown
        }))
      );

      updateMarketHeader();
      chart.timeScale().fitContent();

      setConnectionStatus("Binance Futures подключен", "connected");

      const updateElement = $("lastUpdate");

      if (updateElement) {
        updateElement.textContent =
          "Обновлено: " + new Date().toLocaleTimeString("ru-RU");
      }

    } catch (error) {
      console.error("Ошибка загрузки графика:", error);
      setConnectionStatus("Ошибка загрузки данных", "error");
      showToast("Не удалось загрузить свечи. Проверьте подключение.");
    } finally {
      setLoading(false);
    }
  }

  function updateMarketHeader() {
    if (!candles.length) return;

    const last = candles[candles.length - 1];

    if (chartSymbolElement) {
      chartSymbolElement.textContent = currentSymbol;
    }

    if (chartIntervalElement) {
      const names = {
        "1m": "1 минута",
        "5m": "5 минут",
        "15m": "15 минут",
        "1h": "1 час",
        "4h": "4 часа",
        "1d": "1 день"
      };

      chartIntervalElement.textContent =
        `${names[currentInterval]} · Бессрочный фьючерс`;
    }

    if (lastPriceElement) {
      lastPriceElement.textContent = formatPrice(last.close);
      lastPriceElement.style.color =
        last.close >= last.open ? "#0ecb81" : "#f6465d";
    }

    if (ohlcElement) {
      ohlcElement.textContent =
        `Откр. ${formatPrice(last.open)}  ` +
        `Макс. ${formatPrice(last.high)}  ` +
        `Мин. ${formatPrice(last.low)}  ` +
        `Закр. ${formatPrice(last.close)}`;
    }

    if (symbolSelect) {
      symbolSelect.value = currentSymbol;
    }

    document.querySelectorAll("[data-interval]").forEach((button) => {
      button.classList.toggle(
        "active",
        button.dataset.interval === currentInterval
      );
    });
  }

  // =========================================================
  // РИСОВАНИЕ
  // =========================================================

  function setActiveTool(tool) {
    activeTool = tool;
    drawingStartPoint = null;

    document.querySelectorAll("[data-tool]").forEach((button) => {
      button.classList.toggle(
        "active",
        button.dataset.tool === tool
      );
    });

    if (chartElement) {
      chartElement.style.cursor =
        tool === "cursor" ? "default" : "crosshair";
    }
  }

  function getChartPoint(param) {
    if (!param || !param.point || !param.time) {
      return null;
    }

    const price = candleSeries.coordinateToPrice(param.point.y);

    if (price === null || !Number.isFinite(price)) {
      return null;
    }

    const time = Number(param.time);

    if (!Number.isFinite(time)) {
      return null;
    }

    return {
      time,
      price
    };
  }

  function handleChartClick(param) {
    if (!param || !param.point) return;

    const point = getChartPoint(param);

    if (!point) return;

    if (activeTool === "cursor") return;

    if (activeTool === "delete") {
      deleteNearestDrawing(point);
      return;
    }

    if (activeTool === "horizontal") {
      addDrawing({
        id: crypto.randomUUID(),
        type: "horizontal",
        color: drawColorElement?.value || "#f0b90b",
        points: [
          point,
          {
            time: candles[candles.length - 1]?.time || point.time,
            price: point.price
          }
        ]
      });

      setActiveTool("cursor");
      return;
    }

    if (!drawingStartPoint) {
      drawingStartPoint = point;
      showToast("Выберите вторую точку линии.");
      return;
    }

    const type = activeTool;

    addDrawing({
      id: crypto.randomUUID(),
      type,
      color: drawColorElement?.value || "#f0b90b",
      points: [
        drawingStartPoint,
        point
      ]
    });

    drawingStartPoint = null;
    setActiveTool("cursor");
  }

  function getDrawingData(drawing) {
    if (!drawing.points || drawing.points.length < 2) {
      return [];
    }

    let first = drawing.points[0];
    let second = drawing.points[1];

    if (drawing.type === "horizontal") {
      const startTime = candles[0]?.time ?? first.time;
      const endTime = candles[candles.length - 1]?.time ?? second.time;

      return [
        { time: startTime, value: first.price },
        { time: endTime, value: first.price }
      ];
    }

    if (drawing.type === "ray" && candles.length) {
      const lastTime = candles[candles.length - 1].time;

      if (second.time !== first.time) {
        const slope =
          (second.price - first.price) /
          (second.time - first.time);

        second = {
          time: lastTime,
          price: first.price + slope * (lastTime - first.time)
        };
      }
    }

    const points = [first, second].sort((a, b) => a.time - b.time);

    if (points[0].time === points[1].time) {
      return [
        { time: points[0].time, value: points[0].price },
        {
          time: points[0].time + 1,
          value: points[1].price
        }
      ];
    }

    return points.map((point) => ({
      time: point.time,
      value: point.price
    }));
  }

  function clearDrawingSeries() {
    drawingSeries.forEach((series) => {
      try {
        chart.removeSeries(series);
      } catch (error) {
        console.warn("Не удалось удалить серию рисунка:", error);
      }
    });

    drawingSeries = [];
  }

  function renderDrawings() {
    if (!chart || !candles.length) return;

    clearDrawingSeries();

    drawings.forEach((drawing) => {
      const data = getDrawingData(drawing);

      if (data.length < 2) return;

      const series = chart.addSeries(
        LightweightCharts.LineSeries,
        {
          color: drawing.color || "#f0b90b",
          lineWidth: 2,
          lineStyle: LightweightCharts.LineStyle.Solid,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          pointMarkersVisible: false
        }
      );

      series.setData(data);
      drawingSeries.push(series);
    });

    renderDrawingList();
  }

  function addDrawing(drawing) {
    drawings.push(drawing);
    renderDrawings();
    saveDrawings(false);
    showToast("Линия добавлена.");
  }

  function deleteDrawing(id) {
    drawings = drawings.filter((drawing) => drawing.id !== id);
    renderDrawings();
    saveDrawings(false);
  }

  function deleteNearestDrawing(point) {
    if (!drawings.length) return;

    let nearest = null;
    let nearestDistance = Infinity;

    drawings.forEach((drawing) => {
      const p = drawing.points?.[0];
      if (!p) return;

      const y1 = candleSeries.priceToCoordinate(p.price);
      const y2 = candleSeries.priceToCoordinate(point.price);

      if (y1 === null || y2 === null) return;

      const distance = Math.abs(y1 - y2);

      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = drawing;
      }
    });

    if (nearest && nearestDistance < 30) {
      deleteDrawing(nearest.id);
      showToast("Линия удалена.");
    } else {
      showToast("Рядом нет линии для удаления.");
    }
  }

  function renderDrawingList() {
    if (!drawingListElement) return;

    drawingListElement.innerHTML = "";

    if (drawingCountElement) {
      drawingCountElement.textContent =
        `${drawings.length} объектов`;
    }

    if (!drawings.length) {
      const empty = document.createElement("span");
      empty.className = "empty-message";
      empty.textContent = "Пока нет нарисованных линий";
      drawingListElement.appendChild(empty);
      return;
    }

    drawings.forEach((drawing, index) => {
      const item = document.createElement("div");
      item.className = "drawing-item";

      const color = document.createElement("span");
      color.className = "drawing-color";
      color.style.background = drawing.color || "#f0b90b";

      const name = document.createElement("span");

      const labels = {
        horizontal: "Горизонтальная линия",
        trend: "Линия тренда",
        ray: "Луч"
      };

      name.textContent =
        `${index + 1}. ${labels[drawing.type] || "Линия"}`;

      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "×";
      remove.title = "Удалить линию";
      remove.addEventListener("click", () => {
        deleteDrawing(drawing.id);
      });

      item.append(color, name, remove);
      drawingListElement.appendChild(item);
    });
  }

  // =========================================================
  // СОХРАНЕНИЕ РИСУНКОВ
  // =========================================================

  function readLocalDrawings() {
    const all = safeJSONParse(
      localStorage.getItem(DRAWINGS_KEY),
      {}
    );

    return all && typeof all === "object" ? all : {};
  }


function saveLocalDrawings() {
  const all = readLocalDrawings();
  const merged = new Map();

  // Переносим старые рисунки, сохранённые отдельно по таймфреймам.
  INTERVALS.forEach((interval) => {
    const oldKey = `${currentSymbol}_${interval}`;
    const oldDrawings = all[oldKey];

    if (Array.isArray(oldDrawings)) {
      oldDrawings.forEach((drawing) => {
        if (drawing && drawing.id) {
          merged.set(drawing.id, drawing);
        }
      });
    }
  });

  // Добавляем общий набор рисунков.
  const currentDrawings = all[getStorageKey()];

  if (Array.isArray(currentDrawings)) {
    currentDrawings.forEach((drawing) => {
      if (drawing && drawing.id) {
        merged.set(drawing.id, drawing);
      }
    });
  }

  // Текущие изменения имеют приоритет.
  drawings.forEach((drawing) => {
    if (drawing && drawing.id) {
      merged.set(drawing.id, drawing);
    }
  });

  all[getStorageKey()] = Array.from(merged.values());

  INTERVALS.forEach((interval) => {
  delete all[`${currentSymbol}_${interval}`];
});
  
  localStorage.setItem(
    DRAWINGS_KEY,
    JSON.stringify(all)
  );
}



async function saveDrawings(showMessage = true) {
  saveLocalDrawings();

  if (supabaseClient && currentUser) {
    try {
      const payload = {
        user_id: currentUser.id,
        symbol: currentSymbol,
        interval: "ALL",
        drawings: drawings,
        updated_at: new Date().toISOString()
      };

      const { error } = await supabaseClient
        .from("chart_drawings")
        .upsert(payload, {
          onConflict: "user_id,symbol,interval"
        });

      if (error) throw error;

    } catch (error) {
      console.error("Ошибка сохранения рисунков:", error);

      if (showMessage) {
        showToast("Локально сохранено, ошибка синхронизации Supabase.");
      }

      return false;
    }
  }

  if (showMessage) {
    showToast("Рисунки сохранены для всех таймфреймов.");
  }

  return true;
}



async function loadDrawings() {
  const all = readLocalDrawings();
  const merged = new Map();

  // Загружаем старые локальные рисунки всех таймфреймов.
  INTERVALS.forEach((interval) => {
    const oldKey = `${currentSymbol}_${interval}`;
    const oldDrawings = all[oldKey];

    if (Array.isArray(oldDrawings)) {
      oldDrawings.forEach((drawing) => {
        if (drawing && drawing.id) {
          merged.set(drawing.id, drawing);
        }
      });
    }
  });

  // Загружаем общий локальный набор.
  const sharedDrawings = all[getStorageKey()];

  if (Array.isArray(sharedDrawings)) {
    sharedDrawings.forEach((drawing) => {
      if (drawing && drawing.id) {
        merged.set(drawing.id, drawing);
      }
    });
  }

  // Загружаем рисунки Supabase для этой пары со всех таймфреймов.
  if (supabaseClient && currentUser) {
    try {
      const { data, error } = await supabaseClient
        .from("chart_drawings")
        .select("drawings, interval")
        .eq("user_id", currentUser.id)
        .eq("symbol", currentSymbol);

      if (error) throw error;

      if (Array.isArray(data)) {
        data.forEach((row) => {
          if (Array.isArray(row.drawings)) {
            row.drawings.forEach((drawing) => {
              if (drawing && drawing.id) {
                merged.set(drawing.id, drawing);
              }
            });
          }
        });
      }
    } catch (error) {
      console.error("Ошибка загрузки рисунков Supabase:", error);
    }
  }

  drawings = Array.from(merged.values());

  // Сохраняем объединённый набор локально.
  all[getStorageKey()] = drawings;

  localStorage.setItem(
    DRAWINGS_KEY,
    JSON.stringify(all)
  );

  renderDrawings();
}


  async function clearAllDrawings() {
    if (!drawings.length) {
      showToast("Нет линий для удаления.");
      return;
    }

    if (!confirm("Удалить все линии для этой пары и таймфрейма?")) {
      return;
    }

    drawings = [];
    renderDrawings();
    await saveDrawings(false);
    showToast("Все линии удалены.");
  }

  async function undoLastDrawing() {
    if (!drawings.length) return;

    drawings.pop();
    renderDrawings();
    await saveDrawings(false);
    showToast("Последняя линия отменена.");
  }

  // =========================================================
  // ПЕРЕКЛЮЧЕНИЕ ПАРЫ И ТАЙМФРЕЙМА
  // =========================================================

  async function changeMarket(symbol, interval) {
    if (isChangingMarket) return;

    if (!availableSymbols.includes(symbol)) {
      showToast("Эта фьючерсная пара недоступна.");
      return;
    }

    if (!INTERVALS.includes(interval)) return;

    if (
      symbol === currentSymbol &&
      interval === currentInterval
    ) {
      return;
    }

    isChangingMarket = true;

    try {
      // Сохраняем рисунки старого инструмента до переключения.
      await saveDrawings(false);

      currentSymbol = symbol;
      currentInterval = interval;

      savePreferences();

      candles = [];
      drawings = [];
      drawingStartPoint = null;

      clearDrawingSeries();

      updateMarketHeader();

      await loadMarket();
      await loadDrawings();

    } finally {
      isChangingMarket = false;
    }
  }

  // =========================================================
  // SUPABASE И АВТОРИЗАЦИЯ
  // =========================================================

  async function initSupabase() {
    if (
      !window.supabase ||
      !window.supabase.createClient
    ) {
      console.warn("Библиотека Supabase не загружена.");
      return;
    }

    try {
      supabaseClient = window.supabase.createClient(
        SUPABASE_URL,
        SUPABASE_ANON_KEY
      );

      const { data, error } =
        await supabaseClient.auth.getSession();

      if (error) throw error;

      currentUser = data.session?.user || null;
      updateAuthButton();

      if (currentUser) {
        await loadDrawings();
      }

      supabaseClient.auth.onAuthStateChange(
        async (_event, session) => {
          currentUser = session?.user || null;
          updateAuthButton();

          if (currentUser) {
            await loadDrawings();
          }
        }
      );

    } catch (error) {
      console.error("Ошибка инициализации Supabase:", error);
      showToast("Supabase пока недоступен. Рисунки сохраняются локально.");
    }
  }

  function updateAuthButton() {
    const button = $("authOpen");
    if (!button) return;

    button.textContent = currentUser
      ? "Выйти"
      : "Войти";
  }

  function openAuthModal() {
    $("authModal")?.classList.remove("hidden");
    $("authMessage").textContent = "";
  }

  function closeAuthModal() {
    $("authModal")?.classList.add("hidden");
  }

  async function signIn() {
    if (!supabaseClient) {
      showToast("Supabase не подключен.");
      return;
    }

    const email = $("emailInput").value.trim();
    const password = $("passwordInput").value;

    if (!email || !password) {
      $("authMessage").textContent =
        "Введите почту и пароль.";
      return;
    }

    const { error } = await supabaseClient.auth.signInWithPassword({
      email,
      password
    });

    if (error) {
      $("authMessage").textContent = error.message;
      return;
    }

    closeAuthModal();
    showToast("Вы вошли в аккаунт.");
    await loadDrawings();
  }


async function signUp() {
  if (!supabaseClient) {
    showToast("Supabase не подключен.");
    return;
  }

  const email = $("emailInput").value.trim();
  const password = $("passwordInput").value;

  if (!email || !password) {
    $("authMessage").textContent =
      "Введите почту и пароль.";
    return;
  }

  if (password.length < 6) {
    $("authMessage").textContent =
      "Пароль должен содержать минимум 6 символов.";
    return;
  }

  $("authMessage").textContent = "Отправка письма...";

  try {
    const redirectUrl = window.location.origin + "/";

    const { data, error } = await supabaseClient.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: redirectUrl
      }
    });

    if (error) {
      throw error;
    }

    if (data.session) {
      currentUser = data.user;
      updateAuthButton();
      closeAuthModal();
      await loadDrawings();
      showToast("Регистрация выполнена успешно.");
    } else {
      $("authMessage").textContent =
        "Письмо отправлено. Откройте его и подтвердите регистрацию.";
    }

  } catch (error) {
    console.error("Ошибка регистрации:", error);

    $("authMessage").textContent =
      error.message || "Не удалось зарегистрировать пользователя.";
  }
}

  // =========================================================
  // ОБНОВЛЕНИЕ ПОСЛЕДНЕЙ СВЕЧИ
  // =========================================================

  async function refreshMarket() {
    if (isChangingMarket || !candles.length) return;

    try {
      const params = new URLSearchParams({
        symbol: currentSymbol,
        interval: currentInterval,
        limit: "2"
      });

      const data = await fetchFromFutures(
        "/fapi/v1/klines?" + params.toString()
      );

      if (!Array.isArray(data) || !data.length) return;

      const theme = THEMES[currentTheme];

      data.forEach((item) => {
        const candle = {
          time: Math.floor(Number(item[0]) / 1000),
          open: Number(item[1]),
          high: Number(item[2]),
          low: Number(item[3]),
          close: Number(item[4]),
          volume: Number(item[5])
        };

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
              ? theme.volumeUp
              : theme.volumeDown
        });

        const existingIndex = candles.findIndex(
          (item) => item.time === candle.time
        );

        if (existingIndex >= 0) {
          candles[existingIndex] = candle;
        } else {
          candles.push(candle);
        }
      });

      updateMarketHeader();

    } catch (error) {
      console.warn("Не удалось обновить последнюю свечу:", error);
    }
  }

  function startAutoRefresh() {
    clearInterval(refreshTimer);

    refreshTimer = setInterval(
      refreshMarket,
      REFRESH_INTERVAL
    );
  }

  // =========================================================
  // СОБЫТИЯ ИНТЕРФЕЙСА
  // =========================================================

  function initEvents() {
    symbolSelect?.addEventListener("change", () => {
      if (symbolSelect.value) {
        changeMarket(symbolSelect.value, currentInterval);
      }
    });

    symbolSearch?.addEventListener("input", () => {
      renderSymbolOptions(symbolSearch.value);
    });

    document.querySelectorAll("[data-interval]").forEach((button) => {
      button.addEventListener("click", () => {
        changeMarket(currentSymbol, button.dataset.interval);
      });
    });

    document.querySelectorAll("[data-tool]").forEach((button) => {
      button.addEventListener("click", () => {
        setActiveTool(button.dataset.tool);
      });
    });

    $("themeToggle")?.addEventListener("click", toggleTheme);

    $("saveButton")?.addEventListener("click", () => {
      saveDrawings(true);
    });

    $("clearButton")?.addEventListener("click", clearAllDrawings);

    $("undoButton")?.addEventListener("click", undoLastDrawing);

    $("fitButton")?.addEventListener("click", () => {
      chart.timeScale().fitContent();
    });

    $("authOpen")?.addEventListener("click", () => {
      if (currentUser) {
        signOut();
      } else {
        openAuthModal();
      }
    });

    $("authClose")?.addEventListener("click", closeAuthModal);

    $("authModal")?.addEventListener("click", (event) => {
      if (event.target === $("authModal")) {
        closeAuthModal();
      }
    });

    $("loginButton")?.addEventListener("click", signIn);
    $("signupButton")?.addEventListener("click", signUp);

    window.addEventListener("beforeunload", () => {
      saveLocalDrawings();
      savePreferences();
    });
  }

  // =========================================================
  // ЗАПУСК
  // =========================================================

  async function initApp() {
    console.log("CryptoChart запускается...");

    loadSavedPreferences();
    applyTheme();

    initChart();
    initEvents();

    await loadFuturesSymbols();

    if (symbolSelect) {
      symbolSelect.value = currentSymbol;
    }

    await loadMarket();

    await initSupabase();

    await loadDrawings();

    startAutoRefresh();

    setActiveTool("cursor");

    console.log("CryptoChart готов.");
  }

  initApp().catch((error) => {
    console.error("Ошибка запуска CryptoChart:", error);
    setConnectionStatus("Ошибка запуска", "error");
    showToast("Не удалось запустить CryptoChart.");
  });
})();
