
(() => {
  "use strict";

  // =========================================================
  // 1. НАСТРОЙКИ
  // =========================================================

  const SUPABASE_URL =
    "https://dgpsvbhheykvgycrprsg.supabase.co";

  const SUPABASE_ANON_KEY =
    "sb_publishable_IjDlevkVW9K06LR7-0C5rg_qfqaYYeT";

  const FUTURES_APIS = [
    "https://fapi.binance.com",
    "https://fapi1.binance.com",
    "https://fapi2.binance.com",
    "https://fapi3.binance.com"
  ];

  const INTERVALS = [
    "1m",
    "5m",
    "15m",
    "1h",
    "4h",
    "1d"
  ];

  const KLINE_LIMIT = 500;
  const REFRESH_INTERVAL = 15000;

  const DRAWINGS_KEY = "cryptoChartDrawings";
  const PREFERENCES_KEY = "cryptoChartPreferences";
  const THEME_KEY = "cryptoChartTheme";

  // Общий набор рисунков для всех таймфреймов одной пары.
  const SHARED_INTERVAL = "ALL";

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
  // 2. DOM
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
    console.error(
      "CryptoChart: не найден график или Lightweight Charts."
    );
    return;
  }

  // =========================================================
  // 3. СОСТОЯНИЕ ПРИЛОЖЕНИЯ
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

  // Ссылки на созданные линии графика.
  let drawingSeries = [];

  let activeTool = "cursor";
  let drawingStartPoint = null;

  let supabaseClient = null;
  let currentUser = null;

  let refreshTimer = null;
  let toastTimer = null;

  let isChangingMarket = false;
  let isLoadingDrawings = false;

  // =========================================================
  // 4. ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ
  // =========================================================

  function createId() {
    if (
      window.crypto &&
      typeof window.crypto.randomUUID === "function"
    ) {
      return window.crypto.randomUUID();
    }

    return (
      Date.now().toString(36) +
      Math.random().toString(36).slice(2)
    );
  }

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

  function safeJSONParse(value, fallback) {
    try {
      return JSON.parse(value);
    } catch (error) {
      return fallback;
    }
  }

  function getStorageKey() {
    return `${currentSymbol}_${SHARED_INTERVAL}`;
  }

  function getLegacyStorageKey(interval) {
    return `${currentSymbol}_${interval}`;
  }

  async function fetchWithTimeout(url, timeout = 12000) {
    const controller = new AbortController();

    const timer = setTimeout(() => {
      controller.abort();
    }, timeout);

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

    throw lastError || new Error(
      "Binance Futures недоступен."
    );
  }

  // =========================================================
  // 5. ПОЛЬЗОВАТЕЛЬСКИЕ НАСТРОЙКИ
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

    if (
      savedTheme === "light" ||
      savedTheme === "dark"
    ) {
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

    localStorage.setItem(
      THEME_KEY,
      currentTheme
    );
  }

  // =========================================================
  // 6. СВЕТЛАЯ И ТЁМНАЯ ТЕМА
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
          vertLines: {
            color: theme.grid
          },
          horzLines: {
            color: theme.grid
          }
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

      updateVolumeColors();
    }

    const button = $("themeToggle");

    if (button) {
      button.textContent =
        currentTheme === "dark"
          ? "☀ Светлая тема"
          : "☾ Тёмная тема";
    }

    localStorage.setItem(
      THEME_KEY,
      currentTheme
    );
  }

  function toggleTheme() {
    currentTheme =
      currentTheme === "dark"
        ? "light"
        : "dark";

    applyTheme();
    savePreferences();
  }

  // =========================================================
  // 7. СОЗДАНИЕ ГРАФИКА
  // =========================================================

  function initChart() {
    const theme = THEMES[currentTheme];

    chart = LightweightCharts.createChart(
      chartElement,
      {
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
          vertLines: {
            color: theme.grid
          },

          horzLines: {
            color: theme.grid
          }
        },

        crosshair: {
          mode: LightweightCharts.CrosshairMode.Normal,

          vertLine: {
            color: theme.crosshair
          },

          horzLine: {
            color: theme.crosshair
          }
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
      }
    );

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
  // 8. ОБНОВЛЕНИЕ ЦВЕТОВ ОБЪЁМОВ
  // =========================================================

  function updateVolumeColors() {
    if (!volumeSeries || !candles.length) return;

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
  }

  // =========================================================
  // 9. ЗАГРУЗКА СПИСКА ФЬЮЧЕРСНЫХ ПАР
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
        throw new Error(
          "Binance не вернул список торговых пар."
        );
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
      console.error(
        "Ошибка загрузки списка пар:",
        error
      );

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

      setConnectionStatus(
        "Резервный список пар",
        "error"
      );

      showToast(
        "Не удалось загрузить полный список Binance."
      );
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
    }
  }

  // =========================================================
  // 10. ЗАГРУЗКА СВЕЧЕЙ BINANCE FUTURES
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
        throw new Error(
          "Binance вернул пустой список свечей."
        );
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

      updateVolumeColors();

      updateMarketHeader();

      chart.timeScale().fitContent();

      setConnectionStatus(
        "Binance Futures подключен",
        "connected"
      );

      const updateElement = $("lastUpdate");

      if (updateElement) {
        updateElement.textContent =
          "Обновлено: " +
          new Date().toLocaleTimeString("ru-RU");
      }

    } catch (error) {
      console.error(
        "Ошибка загрузки графика:",
        error
      );

      setConnectionStatus(
        "Ошибка загрузки данных",
        "error"
      );

      showToast(
        "Не удалось загрузить свечи. Проверьте подключение."
      );

    } finally {
      setLoading(false);
    }
  }

  // =========================================================
  // 11. ИНФОРМАЦИЯ О РЫНКЕ
  // =========================================================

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
      lastPriceElement.textContent =
        formatPrice(last.close);

      lastPriceElement.style.color =
        last.close >= last.open
          ? "#0ecb81"
          : "#f6465d";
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
  // 12. ИНСТРУМЕНТЫ РИСОВАНИЯ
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
        tool === "cursor"
          ? "default"
          : "crosshair";
    }
  }

  function getChartPoint(param) {
    if (
      !param ||
      !param.point ||
      !param.time
    ) {
      return null;
    }

    const price = candleSeries.coordinateToPrice(
      param.point.y
    );

    if (
      price === null ||
      !Number.isFinite(price)
    ) {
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

    if (activeTool === "cursor") {
      return;
    }

    if (activeTool === "delete") {
      deleteNearestDrawing(point, param.point.y);
      return;
    }

    if (activeTool === "horizontal") {
      addDrawing({
        id: createId(),

        type: "horizontal",

        color:
          drawColorElement?.value || "#f0b90b",

        points: [
          point,
          {
            time:
              candles[candles.length - 1]?.time ||
              point.time,

            price: point.price
          }
        ]
      });

      setActiveTool("cursor");
      return;
    }

    if (!drawingStartPoint) {
      drawingStartPoint = point;

      showToast(
        "Выберите вторую точку линии."
      );

      return;
    }

    const type = activeTool;

    addDrawing({
      id: createId(),

      type,

      color:
        drawColorElement?.value || "#f0b90b",

      points: [
        drawingStartPoint,
        point
      ]
    });

    drawingStartPoint = null;

    setActiveTool("cursor");
  }

  // =========================================================
  // 13. ПОДГОТОВКА ДАННЫХ ЛИНИЙ
  // =========================================================

  function getDrawingData(drawing) {
    if (
      !drawing.points ||
      drawing.points.length < 2
    ) {
      return [];
    }

    const first = drawing.points[0];
    const second = drawing.points[1];

    if (
      !Number.isFinite(Number(first.time)) ||
      !Number.isFinite(Number(second.time)) ||
      !Number.isFinite(Number(first.price)) ||
      !Number.isFinite(Number(second.price))
    ) {
      return [];
    }

    let p1 = {
      time: Number(first.time),
      price: Number(first.price)
    };

    let p2 = {
      time: Number(second.time),
      price: Number(second.price)
    };

    const points = [p1, p2].sort(
      (a, b) => a.time - b.time
    );

    p1 = points[0];
    p2 = points[1];

    if (p1.time === p2.time) {
      return [
        {
          time: p1.time,
          value: p1.price
        },
        {
          time: p1.time + 1,
          value: p2.price
        }
      ];
    }

    if (
      drawing.type === "ray" &&
      candles.length
    ) {
      const lastTime =
        candles[candles.length - 1].time;

      if (lastTime > p2.time) {
        const slope =
          (p2.price - p1.price) /
          (p2.time - p1.time);

        p2 = {
          time: lastTime,
          price:
            p1.price +
            slope * (lastTime - p1.time)
        };
      }
    }

    return [
      {
        time: p1.time,
        value: p1.price
      },
      {
        time: p2.time,
        value: p2.price
      }
    ];
  }

  // =========================================================
  // 14. ОЧИСТКА НАРИСОВАННЫХ СЕРИЙ
  // =========================================================

  function clearDrawingSeries() {
    if (!chart) return;

    drawingSeries.forEach((item) => {
      try {
        if (item.type === "horizontal") {
          candleSeries.removePriceLine(
            item.priceLine
          );
        } else if (item.series) {
          chart.removeSeries(item.series);
        }
      } catch (error) {
        console.warn(
          "Ошибка удаления рисунка:",
          error
        );
      }
    });

    drawingSeries = [];
  }

  // =========================================================
  // 15. ОТОБРАЖЕНИЕ ЛИНИЙ НА ГРАФИКЕ
  // =========================================================

  function renderDrawings() {
    if (!chart || !candleSeries) return;

    clearDrawingSeries();

    drawings.forEach((drawing) => {
      if (
        !drawing ||
        !drawing.points ||
        drawing.points.length < 2
      ) {
        return;
      }

      const color =
        drawing.color || "#f0b90b";

      // Горизонтальные линии создаются через PriceLine.
      // Они сохраняют ценовой уровень при смене таймфрейма.
      if (drawing.type === "horizontal") {
        const price = Number(
          drawing.points[0].price
        );

        if (!Number.isFinite(price)) return;

        const priceLine = candleSeries.createPriceLine({
          price,
          color,
          lineWidth: 2,
          lineStyle: LightweightCharts.LineStyle.Solid,
          axisLabelVisible: true,
          title: ""
        });

        drawingSeries.push({
          type: "horizontal",
          priceLine
        });

        return;
      }

      // Линии тренда и лучи используют LineSeries.
      const data = getDrawingData(drawing);

      if (data.length < 2) return;

      const series = chart.addSeries(
        LightweightCharts.LineSeries,
        {
          color,
          lineWidth: 2,

          lineStyle:
            LightweightCharts.LineStyle.Solid,

          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          pointMarkersVisible: false
        }
      );

      series.setData(data);

      drawingSeries.push({
        type: drawing.type,
        series
      });
    });

    renderDrawingList();
  }

  // =========================================================
  // 16. ДОБАВЛЕНИЕ И УДАЛЕНИЕ ЛИНИЙ
  // =========================================================

  function addDrawing(drawing) {
    drawings.push(drawing);

    renderDrawings();

    saveDrawings(false);

    showToast(
      "Линия добавлена для всех таймфреймов этой пары."
    );
  }

  function deleteDrawing(id) {
    drawings = drawings.filter(
      (drawing) => drawing.id !== id
    );

    renderDrawings();

    saveDrawings(false);
  }

  function deleteNearestDrawing(point, clickY) {
    if (!drawings.length) return;

    let nearest = null;
    let nearestDistance = Infinity;

    drawings.forEach((drawing) => {
      if (!drawing.points?.length) return;

      const first = drawing.points[0];

      const y = candleSeries.priceToCoordinate(
        Number(first.price)
      );

      if (y === null) return;

      const distance = Math.abs(y - clickY);

      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = drawing;
      }
    });

    if (
      nearest &&
      nearestDistance < 30
    ) {
      deleteDrawing(nearest.id);

      showToast("Линия удалена.");

    } else {
      showToast(
        "Рядом нет линии для удаления."
      );
    }
  }

  // =========================================================
  // 17. СПИСОК РИСУНКОВ
  // =========================================================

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
      empty.textContent =
        "Пока нет нарисованных линий";

      drawingListElement.appendChild(empty);
      return;
    }

    drawings.forEach((drawing, index) => {
      const item = document.createElement("div");

      item.className = "drawing-item";

      const color = document.createElement("span");

      color.className = "drawing-color";
      color.style.background =
        drawing.color || "#f0b90b";

      const name = document.createElement("span");

      const labels = {
        horizontal: "Горизонтальная линия",
        trend: "Линия тренда",
        ray: "Луч"
      };

      name.textContent =
        `${index + 1}. ` +
        (labels[drawing.type] || "Линия");

      const remove = document.createElement("button");

      remove.type = "button";
      remove.textContent = "×";
      remove.title = "Удалить линию";

      remove.addEventListener("click", () => {
        deleteDrawing(drawing.id);
      });

      item.append(
        color,
        name,
        remove
      );

      drawingListElement.appendChild(item);
    });
  }

  // =========================================================
  // 18. ЛОКАЛЬНОЕ ХРАНИЛИЩЕ
  // =========================================================

  function readLocalDrawings() {
    const all = safeJSONParse(
      localStorage.getItem(DRAWINGS_KEY),
      {}
    );

    return (
      all &&
      typeof all === "object" &&
      !Array.isArray(all)
    )
      ? all
      : {};
  }

  // Собираем старые рисунки из отдельных таймфреймов.
  // Новые рисунки хранятся только в общем наборе ALL.
  function collectLocalDrawings() {
    const all = readLocalDrawings();

    const merged = new Map();

    // Старые записи 1m, 5m, 15m, 1h, 4h, 1d.
    INTERVALS.forEach((interval) => {
      const oldKey =
        getLegacyStorageKey(interval);

      const oldDrawings = all[oldKey];

      if (Array.isArray(oldDrawings)) {
        oldDrawings.forEach((drawing) => {
          if (drawing && drawing.id) {
            merged.set(drawing.id, drawing);
          }
        });
      }
    });

    // Общий набор ALL.
    const sharedDrawings = all[getStorageKey()];

    if (Array.isArray(sharedDrawings)) {
      sharedDrawings.forEach((drawing) => {
        if (drawing && drawing.id) {
          merged.set(drawing.id, drawing);
        }
      });
    }

    return Array.from(merged.values());
  }

  // Сохраняем текущий набор без повторного объединения
  // с удалёнными старыми рисунками.
  function saveLocalDrawings() {
    const all = readLocalDrawings();

    all[getStorageKey()] = drawings;

    // Удаляем старые ключи только после переноса.
    INTERVALS.forEach((interval) => {
      delete all[getLegacyStorageKey(interval)];
    });

    localStorage.setItem(
      DRAWINGS_KEY,
      JSON.stringify(all)
    );
  }

  // =========================================================
  // 19. СОХРАНЕНИЕ В SUPABASE
  // =========================================================


async function saveDrawings(showMessage = true) {
  // Локальное сохранение
  try {
    saveLocalDrawings();
  } catch (error) {
    console.error("Ошибка localStorage:", error);
    showToast("Ошибка локального сохранения.");
    return false;
  }

  if (!supabaseClient || !currentUser) {
    if (showMessage) {
      showToast("Сохранено в браузере. Войдите в аккаунт для синхронизации.");
    }
    return true;
  }

  try {
    const payload = {
      user_id: currentUser.id,
      symbol: currentSymbol,
      interval: "ALL",
      drawings: drawings,
      updated_at: new Date().toISOString()
    };

    const { data, error } = await supabaseClient
      .from("chart_drawings")
      .upsert(payload, {
        onConflict: "user_id,symbol,interval"
      })
      .select();

    if (error) {
      console.error("SUPABASE SAVE ERROR:", {
        message: error.message,
        details: error.details,
        hint: error.hint,
        code: error.code
      });

      if (showMessage) {
        showToast(
          "Ошибка Supabase: " +
          error.message +
          " (код: " + error.code + ")"
        );
      }

      return false;
    }

    console.log("Рисунки успешно сохранены в Supabase:", data);

    if (showMessage) {
      showToast("Рисунки синхронизированы с Supabase.");
    }

    return true;

  } catch (error) {
    console.error("SUPABASE SAVE EXCEPTION:", error);

    if (showMessage) {
      showToast("Ошибка Supabase: " + error.message);
    }

    return false;
  }
}


  // =========================================================
  // 20. ЗАГРУЗКА И МИГРАЦИЯ РИСУНКОВ
  // =========================================================

  async function loadDrawings() {
    if (isLoadingDrawings) return;

    isLoadingDrawings = true;

    try {
      const merged = new Map();

      // -----------------------------------------------------
      // ЛОКАЛЬНЫЕ СТАРЫЕ РИСУНКИ
      // -----------------------------------------------------

      const localDrawings = collectLocalDrawings();

      localDrawings.forEach((drawing) => {
        if (drawing && drawing.id) {
          merged.set(drawing.id, drawing);
        }
      });

      // -----------------------------------------------------
      // SUPABASE
      // -----------------------------------------------------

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
              if (!Array.isArray(row.drawings)) {
                return;
              }

              row.drawings.forEach((drawing) => {
                if (drawing && drawing.id) {
                  merged.set(drawing.id, drawing);
                }
              });
            });
          }

        } catch (error) {
          console.error(
            "Ошибка загрузки Supabase:",
            error
          );
        }
      }

      // -----------------------------------------------------
      // ФОРМИРУЕМ ОБЩИЙ НАБОР
      // -----------------------------------------------------

      drawings = Array.from(merged.values());

      // Сохраняем единый набор в браузере.
      saveLocalDrawings();

      // -----------------------------------------------------
      // МИГРАЦИЯ В SUPABASE
      // -----------------------------------------------------

      if (supabaseClient && currentUser) {
        try {
          const payload = {
            user_id: currentUser.id,
            symbol: currentSymbol,
            interval: SHARED_INTERVAL,
            drawings: drawings,
            updated_at: new Date().toISOString()
          };

          const { error } = await supabaseClient
            .from("chart_drawings")
            .upsert(payload, {
              onConflict: "user_id,symbol,interval"
            });

          if (error) throw error;

          // Удаляем старые записи по отдельным таймфреймам
          // только после успешной записи общего набора.
          const { error: deleteError } = await supabaseClient
            .from("chart_drawings")
            .delete()
            .eq("user_id", currentUser.id)
            .eq("symbol", currentSymbol)
            .neq("interval", SHARED_INTERVAL);

          if (deleteError) {
            console.warn(
              "Не удалось удалить старые записи:",
              deleteError
            );
          }

        } catch (error) {
          console.error(
            "Ошибка миграции рисунков:",
            error
          );
        }
      }

      renderDrawings();

    } finally {
      isLoadingDrawings = false;
    }
  }

  // =========================================================
  // 21. УДАЛЕНИЕ ВСЕХ ЛИНИЙ
  // =========================================================

  async function clearAllDrawings() {
    if (!drawings.length) {
      showToast("Нет линий для удаления.");
      return;
    }

    const confirmed = confirm(
      "Удалить все линии для этой торговой пары на всех таймфреймах?"
    );

    if (!confirmed) return;

    drawings = [];

    renderDrawings();

    await saveDrawings(false);

    showToast(
      "Все линии этой пары удалены."
    );
  }

  // =========================================================
  // 22. ОТМЕНА ПОСЛЕДНЕЙ ЛИНИИ
  // =========================================================

  async function undoLastDrawing() {
    if (!drawings.length) {
      showToast("Нет линий для отмены.");
      return;
    }

    drawings.pop();

    renderDrawings();

    await saveDrawings(false);

    showToast("Последняя линия отменена.");
  }

  // =========================================================
  // 23. ПЕРЕКЛЮЧЕНИЕ ПАРЫ И ТАЙМФРЕЙМА
  // =========================================================

  async function changeMarket(symbol, interval) {
    if (isChangingMarket) return;

    if (!availableSymbols.includes(symbol)) {
      showToast(
        "Эта фьючерсная пара недоступна."
      );
      return;
    }

    if (!INTERVALS.includes(interval)) {
      return;
    }

    if (
      symbol === currentSymbol &&
      interval === currentInterval
    ) {
      return;
    }

    isChangingMarket = true;

    try {
      // Сохраняем рисунки предыдущей пары.
      // Они останутся в её общем наборе ALL.
      await saveDrawings(false);

      currentSymbol = symbol;
      currentInterval = interval;

      savePreferences();

      candles = [];
      drawingStartPoint = null;

      // Загружаем свечи нового инструмента.
      await loadMarket();

      // Загружаем ВСЕ линии этой пары,
      // независимо от таймфрейма, на котором они были созданы.
      await loadDrawings();

      updateMarketHeader();

    } finally {
      isChangingMarket = false;
    }
  }

  // =========================================================
  // 24. ИНИЦИАЛИЗАЦИЯ SUPABASE
  // =========================================================

  async function initSupabase() {
    if (
      !window.supabase ||
      !window.supabase.createClient
    ) {
      console.warn(
        "Библиотека Supabase не загружена."
      );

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

      supabaseClient.auth.onAuthStateChange(
        async (_event, session) => {
          currentUser = session?.user || null;

          updateAuthButton();

          if (currentUser) {
            await loadDrawings();
          }
        }
      );

      if (currentUser) {
        await loadDrawings();
      }

    } catch (error) {
      console.error(
        "Ошибка инициализации Supabase:",
        error
      );

      showToast(
        "Supabase недоступен. Рисунки сохраняются локально."
      );
    }
  }

  // =========================================================
  // 25. АВТОРИЗАЦИЯ
  // =========================================================

  function updateAuthButton() {
    const button = $("authOpen");

    if (!button) return;

    button.textContent = currentUser
      ? "Выйти"
      : "Войти";
  }

  function openAuthModal() {
    $("authModal")?.classList.remove("hidden");

    const message = $("authMessage");

    if (message) {
      message.textContent = "";
    }
  }

  function closeAuthModal() {
    $("authModal")?.classList.add("hidden");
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

    $("authMessage").textContent =
      "Отправка письма...";

    try {
      const redirectUrl =
        window.location.origin + "/";

      const { data, error } =
        await supabaseClient.auth.signUp({
          email,
          password,

          options: {
            emailRedirectTo: redirectUrl
          }
        });

      if (error) throw error;

      if (data.session) {
        currentUser = data.user;

        updateAuthButton();

        closeAuthModal();

        await loadDrawings();

        showToast(
          "Регистрация выполнена успешно."
        );

      } else {
        $("authMessage").textContent =
          "Письмо отправлено. Откройте его и подтвердите регистрацию.";
      }

    } catch (error) {
      console.error(
        "Ошибка регистрации:",
        error
      );

      $("authMessage").textContent =
        error.message ||
        "Не удалось зарегистрировать пользователя.";
    }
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

    $("authMessage").textContent =
      "Выполняется вход...";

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

      showToast("Вы вошли в аккаунт.");

    } catch (error) {
      console.error(
        "Ошибка входа:",
        error
      );

      $("authMessage").textContent =
        error.message || "Ошибка входа.";
    }
  }

  async function signOut() {
    if (!supabaseClient || !currentUser) {
      return;
    }

    await saveDrawings(false);

    const { error } =
      await supabaseClient.auth.signOut();

    if (error) {
      showToast("Не удалось выйти из аккаунта.");
      return;
    }

    currentUser = null;

    updateAuthButton();

    showToast("Вы вышли из аккаунта.");
  }

  // =========================================================
  // 26. ОБНОВЛЕНИЕ ПОСЛЕДНИХ СВЕЧЕЙ
  // =========================================================

  async function refreshMarket() {
    if (
      isChangingMarket ||
      !candles.length
    ) {
      return;
    }

    try {
      const params = new URLSearchParams({
        symbol: currentSymbol,
        interval: currentInterval,
        limit: "2"
      });

      const data = await fetchFromFutures(
        "/fapi/v1/klines?" + params.toString()
      );

      if (
        !Array.isArray(data) ||
        !data.length
      ) {
        return;
      }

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

      candles.sort(
        (a, b) => a.time - b.time
      );

      updateMarketHeader();

      // Обновляем лучи, чтобы они продолжались
      // до последней доступной свечи.
      if (
        drawings.some((drawing) => drawing.type === "ray")
      ) {
        renderDrawings();
      }

    } catch (error) {
      console.warn(
        "Не удалось обновить последнюю свечу:",
        error
      );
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
  // 27. СОБЫТИЯ ИНТЕРФЕЙСА
  // =========================================================

  function initEvents() {
    // Выбор торговой пары.
    symbolSelect?.addEventListener("change", () => {
      if (symbolSelect.value) {
        changeMarket(
          symbolSelect.value,
          currentInterval
        );
      }
    });

    // Поиск торговой пары.
    symbolSearch?.addEventListener("input", () => {
      renderSymbolOptions(
        symbolSearch.value
      );
    });

    // Переключение таймфрейма.
    document.querySelectorAll("[data-interval]").forEach((button) => {
      button.addEventListener("click", () => {
        changeMarket(
          currentSymbol,
          button.dataset.interval
        );
      });
    });

    // Инструменты рисования.
    document.querySelectorAll("[data-tool]").forEach((button) => {
      button.addEventListener("click", () => {
        setActiveTool(
          button.dataset.tool
        );
      });
    });

    // Тема.
    $("themeToggle")?.addEventListener(
      "click",
      toggleTheme
    );

    // Сохранение.
    $("saveButton")?.addEventListener(
      "click",
      () => {
        saveDrawings(true);
      }
    );

    // Удаление всех линий.
    $("clearButton")?.addEventListener(
      "click",
      clearAllDrawings
    );

    // Отмена последней линии.
    $("undoButton")?.addEventListener(
      "click",
      undoLastDrawing
    );

    // Масштаб графика.
    $("fitButton")?.addEventListener(
      "click",
      () => {
        chart.timeScale().fitContent();
      }
    );

    // Авторизация.
    $("authOpen")?.addEventListener(
      "click",
      () => {
        if (currentUser) {
          signOut();
        } else {
          openAuthModal();
        }
      }
    );

    $("authClose")?.addEventListener(
      "click",
      closeAuthModal
    );

    $("authModal")?.addEventListener(
      "click",
      (event) => {
        if (event.target === $("authModal")) {
          closeAuthModal();
        }
      }
    );

    $("loginButton")?.addEventListener(
      "click",
      signIn
    );

    $("signupButton")?.addEventListener(
      "click",
      signUp
    );

    // Сохраняем настройки и рисунки при закрытии страницы.
    window.addEventListener("beforeunload", () => {
      saveLocalDrawings();
      savePreferences();
    });
  }

  // =========================================================
  // 28. ЗАПУСК ПРИЛОЖЕНИЯ
  // =========================================================

  async function initApp() {
    console.log("CryptoChart запускается...");

    loadSavedPreferences();

    initChart();

    applyTheme();

    initEvents();

    // Загружаем список доступных фьючерсных пар.
    await loadFuturesSymbols();

    if (symbolSelect) {
      symbolSelect.value = currentSymbol;
    }

    // Загружаем свечи выбранного инструмента.
    await loadMarket();

    // Подключаем Supabase и загружаем рисунки.
    await initSupabase();

    // Загружаем общий набор рисунков текущей пары.
    await loadDrawings();

    // Запускаем обновление рынка.
    startAutoRefresh();

    setActiveTool("cursor");

    console.log("CryptoChart готов.");
  }

  initApp().catch((error) => {
    console.error(
      "Ошибка запуска CryptoChart:",
      error
    );

    setConnectionStatus(
      "Ошибка запуска",
      "error"
    );

    showToast(
      "Не удалось запустить CryptoChart."
    );
  });

})();
