
(() => {
  "use strict";

  // Защита от повторной инициализации приложения
  if (window.__cryptoChartAppInitialized) {
    console.warn("Crypto Chart уже инициализирован.");
    return;
  }

  window.__cryptoChartAppInitialized = true;

  /* =====================================================
     1. НАСТРОЙКИ
     ===================================================== */

  const SUPABASE_URL =
    "https://dgpsvbhheykvgycrprsg.supabase.co";

  const SUPABASE_KEY =
    "sb_publishable_IjDlevkVW9K06LR7-0C5rg_qfqaYYeT";

  const BINANCE_APIS = [
    "https://data-api.binance.vision",
    "https://api.binance.com"
  ];

  const SUPABASE_TABLE = "chart_drawings";

  const DEFAULT_SYMBOL = "BTCUSDT";
  const DEFAULT_INTERVAL = "1h";

  const CANDLE_LIMIT = 500;
  const REFRESH_INTERVAL = 15000;

  const SYMBOLS = [
    "BTCUSDT",
    "ETHUSDT",
    "BNBUSDT",
    "SOLUSDT",
    "XRPUSDT",
    "DOGEUSDT",
    "ADAUSDT",
    "LINKUSDT"
  ];

  const INTERVALS = [
    "1m",
    "5m",
    "15m",
    "1h",
    "4h",
    "1d"
  ];

  const LOCAL_STORAGE_KEY = "cryptoChartDrawings";


  /* =====================================================
     2. ПЕРЕМЕННЫЕ ПРИЛОЖЕНИЯ
     ===================================================== */

  const $ = id => document.getElementById(id);

  const chartEl = $("chart");
  const canvas = $("drawingCanvas");
  const ctx = canvas ? canvas.getContext("2d") : null;

  const toastEl = $("toast");
  const statusEl = $("connectionStatus");
  const loadingEl = $("chartLoading");

  const ohlcEl = $("ohlc");
  const lastPriceEl = $("lastPrice");
  const priceChangeEl = $("priceChange");
  const symbolTitleEl = $("symbolTitle");

  const symbolSelect = $("symbolSelect");
  const chartSymbolSelect = $("chartSymbol");
  const chartIntervalSelect = $("chartInterval");

  const drawingCountEl = $("drawingCount");
  const drawingListEl = $("drawingList");

  const colorInput = $("drawColor");

  const saveButton = $("saveButton");
  const clearButton = $("clearButton");
  const undoButton = $("undoButton");
  const fitButton = $("fitButton");

  const authOpenButton = $("authOpen");
  const authModal = $("authModal");
  const authCloseButton = $("authClose");

  const emailInput = $("emailInput");
  const passwordInput = $("passwordInput");
  const authMessage = $("authMessage");

  const loginButton = $("loginButton");
  const signupButton = $("signupButton");

  let chart = null;
  let candleSeries = null;
  let volumeSeries = null;

  // Важно: используем отдельное имя, не supabase
  let supabaseClient = null;

  let currentUser = null;

  let currentSymbol = DEFAULT_SYMBOL;
  let currentInterval = DEFAULT_INTERVAL;

  let candles = [];
  let drawings = [];
  let undoStack = [];

  let activeTool = null;
  let drawingInProgress = null;

  let pointerDown = false;
  let isLoading = false;

  let refreshTimer = null;
  let saveTimer = null;

  let marketRequestId = 0;


  /* =====================================================
     3. ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ
     ===================================================== */

  function showToast(message, duration = 3000) {
    if (!toastEl) {
      console.log(message);
      return;
    }

    toastEl.textContent = message;
    toastEl.classList.add("show");

    setTimeout(() => {
      toastEl.classList.remove("show");
    }, duration);
  }


  function setStatus(message, connected = false) {
    if (!statusEl) return;

    statusEl.textContent = message;

    statusEl.classList.toggle("connected", connected);
    statusEl.classList.toggle("disconnected", !connected);
  }


  function setLoading(value) {
    isLoading = value;

    if (loadingEl) {
      loadingEl.style.display = value ? "block" : "none";
    }
  }


  function formatPrice(value) {
    if (!Number.isFinite(value)) return "—";

    if (value >= 1000) {
      return value.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      });
    }

    if (value >= 1) return value.toFixed(4);
    if (value >= 0.0001) return value.toFixed(6);

    return value.toFixed(8);
  }


  function formatVolume(value) {
    if (!Number.isFinite(value)) return "—";

    return value.toLocaleString("en-US", {
      maximumFractionDigits: 2
    });
  }


  function makeId() {
    if (window.crypto?.randomUUID) {
      return window.crypto.randomUUID();
    }

    return (
      Date.now().toString(36) +
      Math.random().toString(36).slice(2)
    );
  }


  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }


  function getStorageKey() {
    return `${currentSymbol}_${currentInterval}`;
  }


  function getDrawingColor() {
    return colorInput?.value || "#2962ff";
  }


  /* =====================================================
     4. SUPABASE
     ===================================================== */

  function initSupabase() {
    if (!window.supabase?.createClient) {
      console.error("Библиотека Supabase не найдена.");
      return;
    }

    try {
      supabaseClient = window.supabase.createClient(
        SUPABASE_URL,
        SUPABASE_KEY
      );

      console.log("Supabase client initialized.");

      supabaseClient.auth.getSession().then(({ data, error }) => {
        if (error) {
          console.error("Supabase session error:", error);
          return;
        }

        currentUser = data.session?.user || null;

        updateAuthInterface();
        loadDrawings();
      });

      supabaseClient.auth.onAuthStateChange((event, session) => {
        currentUser = session?.user || null;

        updateAuthInterface();

        if (event === "SIGNED_IN" || event === "SIGNED_OUT") {
          loadDrawings();
        }
      });

    } catch (error) {
      console.error("Supabase initialization error:", error);
    }
  }


  function updateAuthInterface() {
    if (authOpenButton) {
      authOpenButton.textContent = currentUser
        ? "Аккаунт"
        : "Войти";
    }
  }


  /* =====================================================
     5. ИНИЦИАЛИЗАЦИЯ ГРАФИКА
     ===================================================== */

  function initChart() {
    if (!chartEl) {
      console.error("Не найден элемент #chart.");
      showToast("Не найден контейнер графика.");
      return false;
    }

    if (!window.LightweightCharts) {
      console.error("Lightweight Charts не загружена.");
      showToast("Не загружена библиотека графика.");
      return false;
    }

    try {
      chart = LightweightCharts.createChart(chartEl, {
        width: chartEl.clientWidth || 800,
        height: chartEl.clientHeight || 500,

        layout: {
          background: {
            type: "solid",
            color: "#131722"
          },
          textColor: "#d1d4dc"
        },

        grid: {
          vertLines: {
            color: "#1e222d"
          },
          horzLines: {
            color: "#1e222d"
          }
        },

        crosshair: {
          mode: LightweightCharts.CrosshairMode.Normal
        },

        rightPriceScale: {
          borderColor: "#2a2e39"
        },

        timeScale: {
          borderColor: "#2a2e39",
          timeVisible: true,
          secondsVisible: false,
          rightOffset: 5
        },

        localization: {
          priceFormatter: formatPrice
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
          upColor: "#089981",
          downColor: "#f23645",
          borderUpColor: "#089981",
          borderDownColor: "#f23645",
          wickUpColor: "#089981",
          wickDownColor: "#f23645",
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

      if (canvas) {
        canvas.style.position = "absolute";
        canvas.style.inset = "0";
        canvas.style.width = "100%";
        canvas.style.height = "100%";
        canvas.style.zIndex = "5";
        canvas.style.pointerEvents = "auto";

        canvas.addEventListener("pointerdown", onPointerDown);
        canvas.addEventListener("pointermove", onPointerMove);
        canvas.addEventListener("pointerup", onPointerUp);
        canvas.addEventListener("pointercancel", onPointerUp);
      }

      chart.timeScale().subscribeVisibleTimeRangeChange(drawAll);
      chart.timeScale().subscribeVisibleLogicalRangeChange(drawAll);

      if (window.ResizeObserver) {
        const observer = new ResizeObserver(resizeChart);
        observer.observe(chartEl);
      } else {
        window.addEventListener("resize", resizeChart);
      }

      resizeChart();

      return true;

    } catch (error) {
      console.error("Chart initialization error:", error);
      showToast("Ошибка инициализации графика.");
      return false;
    }
  }


  function resizeChart() {
    if (!chart || !chartEl) return;

    chart.applyOptions({
      width: chartEl.clientWidth,
      height: chartEl.clientHeight
    });

    resizeCanvas();
  }


  function resizeCanvas() {
    if (!canvas || !ctx || !chartEl) return;

    const rect = chartEl.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;

    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);

    canvas.style.width = `${rect.width}px`;
    canvas.style.height = `${rect.height}px`;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    drawAll();
  }


  /* =====================================================
     6. ЗАГРУЗКА РЫНОЧНЫХ ДАННЫХ BINANCE
     ===================================================== */

  async function fetchCandles(symbol, interval) {
    let lastError = null;

    for (const baseUrl of BINANCE_APIS) {
      try {
        const params = new URLSearchParams({
          symbol: symbol,
          interval: interval,
          limit: String(CANDLE_LIMIT)
        });

        const url =
          `${baseUrl}/api/v3/klines?${params.toString()}`;

        console.log("Загрузка свечей:", url);

        const response = await fetch(url, {
          method: "GET",
          cache: "no-store"
        });

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const result = await response.json();

        if (!Array.isArray(result)) {
          throw new Error(
            result?.msg || "Некорректный ответ Binance"
          );
        }

        if (!result.length) {
          throw new Error("Binance не вернул свечи.");
        }

        return result.map(item => ({
          time: Math.floor(Number(item[0]) / 1000),
          open: Number(item[1]),
          high: Number(item[2]),
          low: Number(item[3]),
          close: Number(item[4]),
          volume: Number(item[5])
        }));

      } catch (error) {
        lastError = error;

        console.warn(
          `Ошибка API ${baseUrl}:`,
          error.message
        );
      }
    }

    throw lastError || new Error("Binance API недоступен.");
  }


  async function loadMarket() {
    if (!candleSeries || !volumeSeries) return;

    const requestId = ++marketRequestId;

    setLoading(true);
    setStatus("Загрузка данных...");

    try {
      const data = await fetchCandles(
        currentSymbol,
        currentInterval
      );

      // Не применять устаревший ответ после переключения пары
      if (requestId !== marketRequestId) return;

      candles = data;

      candleSeries.setData(
        data.map(candle => ({
          time: candle.time,
          open: candle.open,
          high: candle.high,
          low: candle.low,
          close: candle.close
        }))
      );

      volumeSeries.setData(
        data.map(candle => ({
          time: candle.time,
          value: candle.volume,
          color:
            candle.close >= candle.open
              ? "rgba(8,153,129,0.45)"
              : "rgba(242,54,69,0.45)"
        }))
      );

      updateMarketInfo();

      chart.timeScale().fitContent();

      setStatus("Binance подключен", true);

      drawAll();

      console.log(
        `Загружено свечей: ${data.length}`,
        currentSymbol,
        currentInterval
      );

    } catch (error) {
      if (requestId !== marketRequestId) return;

      console.error("Ошибка загрузки рынка:", error);

      setStatus("Ошибка загрузки");

      showToast(
        "Не удалось загрузить данные Binance: " +
        error.message,
        6000
      );

    } finally {
      if (requestId === marketRequestId) {
        setLoading(false);
      }
    }
  }


  /* =====================================================
     7. ОБНОВЛЕНИЕ РЫНОЧНЫХ ДАННЫХ
     ===================================================== */

  async function refreshMarket() {
    if (!candles.length || !candleSeries) return;

    try {
      const data = await fetchCandles(
        currentSymbol,
        currentInterval
      );

      if (!data.length) return;

      const latest = data[data.length - 1];
      const last = candles[candles.length - 1];

      if (!last || latest.time > last.time) {
        candles.push(latest);

        if (candles.length > CANDLE_LIMIT) {
          candles.shift();
        }
      } else {
        candles[candles.length - 1] = latest;
      }

      candleSeries.update({
        time: latest.time,
        open: latest.open,
        high: latest.high,
        low: latest.low,
        close: latest.close
      });

      volumeSeries.update({
        time: latest.time,
        value: latest.volume,
        color:
          latest.close >= latest.open
            ? "rgba(8,153,129,0.45)"
            : "rgba(242,54,69,0.45)"
      });

      updateMarketInfo();

      setStatus("Binance подключен", true);

    } catch (error) {
      console.warn("Ошибка обновления рынка:", error);
      setStatus("Ожидание соединения");
    }
  }


  function startLiveUpdates() {
    stopLiveUpdates();

    refreshTimer = setInterval(
      refreshMarket,
      REFRESH_INTERVAL
    );
  }


  function stopLiveUpdates() {
    if (refreshTimer) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
  }


  /* =====================================================
     8. ИНФОРМАЦИЯ О РЫНКЕ
     ===================================================== */

  function updateMarketInfo() {
    if (!candles.length) return;

    const current = candles[candles.length - 1];

    const previous = candles.length > 1
      ? candles[candles.length - 2]
      : current;

    const change = previous.close
      ? ((current.close - previous.close) / previous.close) * 100
      : 0;

    if (lastPriceEl) {
      lastPriceEl.textContent = formatPrice(current.close);
    }

    if (priceChangeEl) {
      priceChangeEl.textContent =
        `${change >= 0 ? "+" : ""}${change.toFixed(2)}%`;

      priceChangeEl.style.color =
        change >= 0 ? "#089981" : "#f23645";
    }

    if (ohlcEl) {
      ohlcEl.textContent =
        `O ${formatPrice(current.open)}  ` +
        `H ${formatPrice(current.high)}  ` +
        `L ${formatPrice(current.low)}  ` +
        `C ${formatPrice(current.close)}  ` +
        `V ${formatVolume(current.volume)}`;
    }

    if (symbolTitleEl) {
      symbolTitleEl.textContent = currentSymbol;
    }
  }


  /* =====================================================
     9. ПЕРЕКЛЮЧЕНИЕ ПАРЫ И ТАЙМФРЕЙМА
     ===================================================== */

  async function changeMarket(symbol, interval) {
    if (!SYMBOLS.includes(symbol)) {
      symbol = DEFAULT_SYMBOL;
    }

    if (!INTERVALS.includes(interval)) {
      interval = DEFAULT_INTERVAL;
    }

    currentSymbol = symbol;
    currentInterval = interval;

    candles = [];

    if (symbolSelect) symbolSelect.value = symbol;
    if (chartSymbolSelect) chartSymbolSelect.value = symbol;
    if (chartIntervalSelect) chartIntervalSelect.value = interval;

    document.querySelectorAll("[data-interval]").forEach(button => {
      button.classList.toggle(
        "active",
        button.dataset.interval === interval
      );
    });

    await loadMarket();
    await loadDrawings();
  }


  /* =====================================================
     10. КООРДИНАТЫ РИСОВАНИЯ
     ===================================================== */

  function pointFromEvent(event) {
    if (!canvas || !chart || !candleSeries) return null;

    const rect = canvas.getBoundingClientRect();

    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;

    const time = chart.timeScale().coordinateToTime(x);
    const price = candleSeries.coordinateToPrice(y);

    if (time === null || price === null) return null;

    if (typeof time !== "number") return null;

    return {
      time,
      price
    };
  }


  function pointToCoordinate(point) {
    if (!chart || !candleSeries || !point) return null;

    const x = chart.timeScale().timeToCoordinate(point.time);
    const y = candleSeries.priceToCoordinate(point.price);

    if (x === null || y === null) return null;

    return { x, y };
  }


  /* =====================================================
     11. ИНСТРУМЕНТЫ РИСОВАНИЯ
     ===================================================== */

  function setActiveTool(tool) {
    activeTool = tool;

    document.querySelectorAll("[data-tool]").forEach(button => {
      button.classList.toggle(
        "active",
        button.dataset.tool === tool
      );
    });

    if (canvas) {
      canvas.style.cursor = tool ? "crosshair" : "default";
    }
  }


  document.querySelectorAll("[data-tool]").forEach(button => {
    button.addEventListener("click", () => {
      setActiveTool(button.dataset.tool);
    });
  });


  /* =====================================================
     12. СОБЫТИЯ РИСОВАНИЯ
     ===================================================== */

  function onPointerDown(event) {
    if (!activeTool || !canvas) return;

    const point = pointFromEvent(event);

    if (!point) return;

    event.preventDefault();

    pointerDown = true;

    try {
      canvas.setPointerCapture(event.pointerId);
    } catch (_) {}

    drawingInProgress = {
      id: makeId(),
      type: activeTool,
      a: point,
      b: point,
      color: getDrawingColor()
    };

    drawAll();
  }


  function onPointerMove(event) {
    if (!pointerDown || !drawingInProgress) return;

    const point = pointFromEvent(event);

    if (!point) return;

    drawingInProgress.b = point;

    drawAll();
  }


  function onPointerUp() {
    if (!pointerDown || !drawingInProgress) return;

    pointerDown = false;

    undoStack.push(clone(drawings));

    drawings.push(drawingInProgress);

    drawingInProgress = null;

    drawAll();
    updateDrawingList();

    scheduleSave();
  }


  /* =====================================================
     13. ОТРИСОВКА ОБЪЕКТОВ
     ===================================================== */

  function drawAll() {
    if (!canvas || !ctx || !chartEl) return;

    const rect = canvas.getBoundingClientRect();

    ctx.clearRect(0, 0, rect.width, rect.height);

    drawings.forEach(drawOne);

    if (drawingInProgress) {
      drawOne(drawingInProgress);
    }
  }


  function drawOne(drawing) {
    if (!drawing?.a || !drawing?.b) return;

    const a = pointToCoordinate(drawing.a);
    const b = pointToCoordinate(drawing.b);

    if (!a || !b) return;

    ctx.save();

    ctx.strokeStyle = drawing.color || "#2962ff";
    ctx.fillStyle = drawing.color || "#2962ff";
    ctx.lineWidth = 2;

    if (drawing.type === "horizontal") {
      ctx.beginPath();
      ctx.moveTo(0, a.y);
      ctx.lineTo(canvas.clientWidth, a.y);
      ctx.stroke();
    }

    if (drawing.type === "trend") {
      drawLine(a, b);
    }

    if (drawing.type === "ray") {
      drawRay(a, b);
    }

    if (drawing.type === "rectangle") {
      drawRectangle(a, b);
    }

    ctx.restore();
  }


  function drawLine(a, b) {
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }


  function drawRay(a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;

    const width = canvas.clientWidth;
    const height = canvas.clientHeight;

    if (Math.abs(dx) < 0.001) {
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(
        a.x,
        dy >= 0 ? height : 0
      );
      ctx.stroke();
      return;
    }

    const slope = dy / dx;
    const candidates = [];

    function addCandidate(x, y) {
      if (
        x >= 0 && x <= width &&
        y >= 0 && y <= height
      ) {
        candidates.push({ x, y });
      }
    }

    addCandidate(0, a.y - a.x * slope);
    addCandidate(width, a.y + (width - a.x) * slope);

    if (Math.abs(slope) > 0.000001) {
      addCandidate(a.x - a.y / slope, 0);
      addCandidate(a.x + (height - a.y) / slope, height);
    }

    const forward = candidates
      .filter(point => {
        const projection =
          (point.x - a.x) * dx +
          (point.y - a.y) * dy;

        return projection >= 0;
      })
      .sort((p1, p2) => {
        const d1 = Math.hypot(p1.x - a.x, p1.y - a.y);
        const d2 = Math.hypot(p2.x - a.x, p2.y - a.y);

        return d2 - d1;
      });

    const end = forward[0] || b;

    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();
  }


  function drawRectangle(a, b) {
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);

    const width = Math.abs(b.x - a.x);
    const height = Math.abs(b.y - a.y);

    ctx.globalAlpha = 0.15;
    ctx.fillRect(x, y, width, height);

    ctx.globalAlpha = 1;
    ctx.strokeRect(x, y, width, height);
  }


  /* =====================================================
     14. СПИСОК РИСУНКОВ
     ===================================================== */

  function updateDrawingList() {
    if (drawingCountEl) {
      drawingCountEl.textContent = drawings.length;
    }

    if (!drawingListEl) return;

    drawingListEl.innerHTML = "";

    const names = {
      horizontal: "Горизонтальная линия",
      trend: "Трендовая линия",
      ray: "Луч",
      rectangle: "Прямоугольник"
    };

    drawings.forEach((drawing, index) => {
      const item = document.createElement("div");

      item.className = "drawing-item";

      const name = document.createElement("span");

      name.textContent =
        names[drawing.type] || drawing.type;

      const deleteButton = document.createElement("button");

      deleteButton.textContent = "×";
      deleteButton.type = "button";

      deleteButton.addEventListener("click", () => {
        undoStack.push(clone(drawings));

        drawings.splice(index, 1);

        drawAll();
        updateDrawingList();

        scheduleSave();
      });

      item.appendChild(name);
      item.appendChild(deleteButton);

      drawingListEl.appendChild(item);
    });
  }


  /* =====================================================
     15. ОТМЕНА И ОЧИСТКА
     ===================================================== */

  function undoDrawing() {
    if (!undoStack.length) return;

    drawings = undoStack.pop();

    drawAll();
    updateDrawingList();

    scheduleSave();
  }


  function clearDrawings() {
    if (!drawings.length) return;

    undoStack.push(clone(drawings));

    drawings = [];

    drawAll();
    updateDrawingList();

    scheduleSave();
  }


  if (undoButton) {
    undoButton.addEventListener("click", undoDrawing);
  }

  if (clearButton) {
    clearButton.addEventListener("click", clearDrawings);
  }

  if (fitButton) {
    fitButton.addEventListener("click", () => {
      chart?.timeScale().fitContent();
      drawAll();
    });
  }


  /* =====================================================
     16. ЛОКАЛЬНОЕ СОХРАНЕНИЕ
     ===================================================== */

  function saveLocalDrawings() {
    try {
      const all = JSON.parse(
        localStorage.getItem(LOCAL_STORAGE_KEY) || "{}"
      );

      all[getStorageKey()] = drawings;

      localStorage.setItem(
        LOCAL_STORAGE_KEY,
        JSON.stringify(all)
      );

    } catch (error) {
      console.error("Local storage save error:", error);
    }
  }


  function loadLocalDrawings() {
    try {
      const all = JSON.parse(
        localStorage.getItem(LOCAL_STORAGE_KEY) || "{}"
      );

      drawings = all[getStorageKey()] || [];

    } catch (error) {
      console.error("Local storage load error:", error);
      drawings = [];
    }

    drawAll();
    updateDrawingList();
  }


  /* =====================================================
     17. ЗАГРУЗКА РИСУНКОВ ИЗ SUPABASE
     ===================================================== */

  async function loadDrawings() {
    if (!currentUser || !supabaseClient) {
      loadLocalDrawings();
      return;
    }

    try {
      const { data, error } = await supabaseClient
        .from(SUPABASE_TABLE)
        .select("drawings")
        .eq("user_id", currentUser.id)
        .eq("symbol", currentSymbol)
        .eq("interval", currentInterval)
        .maybeSingle();

      if (error) throw error;

      drawings = data?.drawings || [];

      undoStack = [];

      drawAll();
      updateDrawingList();

    } catch (error) {
      console.error("Supabase load drawings error:", error);

      loadLocalDrawings();

      showToast("Не удалось загрузить рисунки из облака.");
    }
  }


  /* =====================================================
     18. СОХРАНЕНИЕ РИСУНКОВ В SUPABASE
     ===================================================== */

  async function saveDrawings(showMessage = true) {
    saveLocalDrawings();

    if (!currentUser || !supabaseClient) {
      if (showMessage) {
        showToast("Рисунки сохранены на этом устройстве.");
      }

      return;
    }

    try {
      const payload = {
        user_id: currentUser.id,
        symbol: currentSymbol,
        interval: currentInterval,
        drawings: drawings,
        updated_at: new Date().toISOString()
      };

      const { error } = await supabaseClient
        .from(SUPABASE_TABLE)
        .upsert(payload, {
          onConflict: "user_id,symbol,interval"
        });

      if (error) throw error;

      if (showMessage) {
        showToast("Рисунки сохранены в облаке.");
      }

    } catch (error) {
      console.error("Supabase save drawings error:", error);

      if (showMessage) {
        showToast("Ошибка сохранения рисунков.");
      }
    }
  }


  function scheduleSave() {
    saveLocalDrawings();

    if (saveTimer) {
      clearTimeout(saveTimer);
    }

    saveTimer = setTimeout(() => {
      saveDrawings(false);
    }, 800);
  }


  if (saveButton) {
    saveButton.addEventListener("click", () => {
      saveDrawings(true);
    });
  }


  /* =====================================================
     19. АВТОРИЗАЦИЯ
     ===================================================== */

  function openAuthModal() {
    if (authModal) {
      authModal.style.display = "flex";
    }
  }


  function closeAuthModal() {
    if (authModal) {
      authModal.style.display = "none";
    }
  }


  if (authOpenButton) {
    authOpenButton.addEventListener("click", openAuthModal);
  }

  if (authCloseButton) {
    authCloseButton.addEventListener("click", closeAuthModal);
  }


  async function signIn() {
    if (!supabaseClient) {
      showToast("Supabase не подключён.");
      return;
    }

    const email = emailInput?.value.trim();
    const password = passwordInput?.value;

    if (!email || !password) {
      if (authMessage) {
        authMessage.textContent = "Введите email и пароль.";
      }
      return;
    }

    try {
      const { error } = await supabaseClient.auth.signInWithPassword({
        email,
        password
      });

      if (error) throw error;

      if (authMessage) {
        authMessage.textContent = "Вход выполнен.";
      }

      closeAuthModal();

      showToast("Вы вошли в аккаунт.");

    } catch (error) {
      console.error("Sign in error:", error);

      if (authMessage) {
        authMessage.textContent = error.message;
      }
    }
  }


  async function signUp() {
    if (!supabaseClient) {
      showToast("Supabase не подключён.");
      return;
    }

    const email = emailInput?.value.trim();
    const password = passwordInput?.value;

    if (!email || !password) {
      if (authMessage) {
        authMessage.textContent = "Введите email и пароль.";
      }
      return;
    }

    if (password.length < 6) {
      if (authMessage) {
        authMessage.textContent =
          "Пароль должен содержать минимум 6 символов.";
      }
      return;
    }

    try {
      const { data, error } = await supabaseClient.auth.signUp({
        email,
        password
      });

      if (error) throw error;

      if (authMessage) {
        authMessage.textContent = data.session
          ? "Регистрация выполнена."
          : "Проверьте почту для подтверждения регистрации.";
      }

    } catch (error) {
      console.error("Sign up error:", error);

      if (authMessage) {
        authMessage.textContent = error.message;
      }
    }
  }


  async function signOut() {
    if (!supabaseClient) return;

    const { error } = await supabaseClient.auth.signOut();

    if (error) {
      console.error("Sign out error:", error);
      showToast("Ошибка выхода из аккаунта.");
      return;
    }

    currentUser = null;

    updateAuthInterface();
    loadLocalDrawings();

    showToast("Вы вышли из аккаунта.");
  }


  if (loginButton) {
    loginButton.addEventListener("click", signIn);
  }

  if (signupButton) {
    signupButton.addEventListener("click", signUp);
  }


  /* =====================================================
     20. ПЕРЕКЛЮЧЕНИЕ ПАР И ТАЙМФРЕЙМОВ
     ===================================================== */

  if (symbolSelect) {
    symbolSelect.addEventListener("change", () => {
      changeMarket(
        symbolSelect.value,
        currentInterval
      );
    });
  }

  if (chartSymbolSelect) {
    chartSymbolSelect.addEventListener("change", () => {
      changeMarket(
        chartSymbolSelect.value,
        currentInterval
      );
    });
  }

  if (chartIntervalSelect) {
    chartIntervalSelect.addEventListener("change", () => {
      changeMarket(
        currentSymbol,
        chartIntervalSelect.value
      );
    });
  }

  document.querySelectorAll("[data-interval]").forEach(button => {
    button.addEventListener("click", () => {
      changeMarket(
        currentSymbol,
        button.dataset.interval
      );
    });
  });


  /* =====================================================
     21. ЗАПУСК ПРИЛОЖЕНИЯ
     ===================================================== */

  async function initApp() {
    console.log("Crypto Chart initializing...");

    if (!chartEl) {
      console.error("Не найден элемент #chart.");
      return;
    }

    const chartInitialized = initChart();

    if (!chartInitialized) return;

    initSupabase();

    if (symbolSelect) {
      symbolSelect.value = currentSymbol;
    }

    if (chartSymbolSelect) {
      chartSymbolSelect.value = currentSymbol;
    }

    if (chartIntervalSelect) {
      chartIntervalSelect.value = currentInterval;
    }

    await loadMarket();

    await loadDrawings();

    startLiveUpdates();

    console.log("Crypto Chart initialized successfully.");
  }


  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initApp, {
      once: true
    });
  } else {
    initApp();
  }

})();
