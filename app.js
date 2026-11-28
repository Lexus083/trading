
/* =========================================================
   CRYPTOCHART — BINANCE USD-M FUTURES
   Lightweight Charts v5 + Supabase
   ========================================================= */

/* =========================
   1. CONFIGURATION
   ========================= */

const SUPABASE_URL =
  "https://dgpsvbhheykvgycrprsg.supabase.co";

const SUPABASE_KEY =
  "sb_publishable_IjDlevkVW9K06LR7-0C5rg_qfqaYYeT";

const FUTURES_API = [
  "https://fapi.binance.com",
  "https://fapi1.binance.com",
  "https://fapi2.binance.com",
  "https://fapi3.binance.com"
];

const DEFAULT_SYMBOL = "BTCUSDT";
const DEFAULT_INTERVAL = "1h";

const CANDLE_LIMIT = 500;
const REFRESH_INTERVAL = 15000;

const SUPABASE_TABLE = "chart_drawings";

const INTERVALS = [
  "1m",
  "5m",
  "15m",
  "1h",
  "4h",
  "1d"
];

const LOCAL_STORAGE_KEY = "cryptoChartDrawings";


/* =========================
   2. DOM ELEMENTS
   ========================= */

const $ = id => document.getElementById(id);

const chartEl = $("chart");
const canvas = $("drawingCanvas");
const ctx = canvas?.getContext("2d");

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


/* =========================
   3. STATE
   ========================= */

let chart = null;
let candleSeries = null;
let volumeSeries = null;

let supabaseClient = null;
let currentUser = null;

let currentSymbol = DEFAULT_SYMBOL;
let currentInterval = DEFAULT_INTERVAL;

let availableSymbols = [];

let candles = [];
let drawings = [];
let undoStack = [];

let activeTool = null;
let drawingInProgress = null;

let pointerDown = false;
let isLoading = false;
let marketRequestId = 0;

let refreshTimer = null;
let saveTimer = null;


/* =========================
   4. HELPERS
   ========================= */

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
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }

  return Date.now().toString(36) +
    Math.random().toString(36).slice(2);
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


/* =========================
   5. BINANCE FUTURES SYMBOLS
   ========================= */

async function fetchFromFuturesAPI(path) {
  let lastError = null;

  for (const baseUrl of FUTURES_API) {
    try {
      const response = await fetch(
        `${baseUrl}${path}`,
        { cache: "no-store" }
      );

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      return await response.json();

    } catch (error) {
      lastError = error;
      console.warn("Futures API error:", baseUrl, error);
    }
  }

  throw lastError || new Error("Binance Futures API unavailable");
}


async function loadFuturesSymbols() {
  setStatus("Загрузка списка фьючерсов...");

  try {
    const info = await fetchFromFuturesAPI(
      "/fapi/v1/exchangeInfo"
    );

    if (!info.symbols || !Array.isArray(info.symbols)) {
      throw new Error("Некорректный список торговых пар");
    }

    availableSymbols = info.symbols
      .filter(item =>
        item.status === "TRADING" &&
        item.contractType === "PERPETUAL" &&
        ["USDT", "USDC"].includes(item.quoteAsset)
      )
      .map(item => item.symbol)
      .sort();

    if (!availableSymbols.length) {
      throw new Error("Активные фьючерсные пары не найдены");
    }

    if (!availableSymbols.includes(currentSymbol)) {
      currentSymbol = availableSymbols.includes(DEFAULT_SYMBOL)
        ? DEFAULT_SYMBOL
        : availableSymbols[0];
    }

    populateSymbolSelects();

    console.log(
      `Загружено фьючерсных пар: ${availableSymbols.length}`
    );

    return true;

  } catch (error) {
    console.error("Futures symbols error:", error);

    showToast(
      "Не удалось загрузить список пар Binance Futures.",
      6000
    );

    // Запасной список, если exchangeInfo временно недоступен.
    availableSymbols = [
      "BTCUSDT",
      "ETHUSDT",
      "BNBUSDT",
      "SOLUSDT",
      "XRPUSDT",
      "DOGEUSDT",
      "ADAUSDT",
      "LINKUSDT"
    ];

    populateSymbolSelects();

    return false;
  }
}


function populateOneSelect(select) {
  if (!select) return;

  const previousValue = select.value;

  select.innerHTML = "";

  availableSymbols.forEach(symbol => {
    const option = document.createElement("option");

    option.value = symbol;
    option.textContent = symbol;

    select.appendChild(option);
  });

  select.value = availableSymbols.includes(previousValue)
    ? previousValue
    : currentSymbol;
}


function populateSymbolSelects() {
  populateOneSelect(symbolSelect);
  populateOneSelect(chartSymbolSelect);

  if (symbolSelect) {
    symbolSelect.value = currentSymbol;
  }

  if (chartSymbolSelect) {
    chartSymbolSelect.value = currentSymbol;
  }
}


/* =========================
   6. SUPABASE
   ========================= */

function initSupabase() {
  if (!window.supabase?.createClient) {
    console.warn("Supabase library not found.");
    return;
  }

  supabaseClient = window.supabase.createClient(
    SUPABASE_URL,
    SUPABASE_KEY
  );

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
}


function updateAuthInterface() {
  if (!authOpenButton) return;

  authOpenButton.textContent = currentUser
    ? "Аккаунт"
    : "Войти";
}


/* =========================
   7. CHART INITIALIZATION
   ========================= */

function initChart() {
  if (!chartEl) {
    console.error("Element #chart not found.");
    return;
  }

  if (!window.LightweightCharts) {
    showToast("Библиотека Lightweight Charts не загружена.");
    return;
  }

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
      vertLines: { color: "#1e222d" },
      horzLines: { color: "#1e222d" }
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
    canvas.style.pointerEvents = "none";
    canvas.style.zIndex = "5";

    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);
  }

  chart.timeScale().subscribeVisibleTimeRangeChange(drawAll);
  chart.timeScale().subscribeVisibleLogicalRangeChange(drawAll);

  const observer = new ResizeObserver(resizeChart);
  observer.observe(chartEl);

  resizeChart();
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


/* =========================
   8. FUTURES CANDLE DATA
   ========================= */

async function fetchCandles(symbol, interval) {
  const params = new URLSearchParams({
    symbol,
    interval,
    limit: String(CANDLE_LIMIT)
  });

  const result = await fetchFromFuturesAPI(
    `/fapi/v1/klines?${params}`
  );

  if (!Array.isArray(result)) {
    throw new Error(
      result?.msg || "Некорректные данные свечей"
    );
  }

  return result.map(item => ({
    time: Math.floor(Number(item[0]) / 1000),
    open: Number(item[1]),
    high: Number(item[2]),
    low: Number(item[3]),
    close: Number(item[4]),
    volume: Number(item[5])
  }));
}


async function loadMarket() {
  if (!candleSeries || !volumeSeries) return;

  const requestId = ++marketRequestId;

  setLoading(true);
  setStatus("Загрузка фьючерсных данных...");

  try {
    const data = await fetchCandles(
      currentSymbol,
      currentInterval
    );

    // Не применяем ответ старого запроса,
    // если пользователь уже сменил пару или таймфрейм.
    if (requestId !== marketRequestId) return;

    if (!data.length) {
      throw new Error("Свечи не найдены");
    }

    candles = data;

    candleSeries.setData(
      data.map(c => ({
        time: c.time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close
      }))
    );

    volumeSeries.setData(
      data.map(c => ({
        time: c.time,
        value: c.volume,
        color: c.close >= c.open
          ? "rgba(8,153,129,0.45)"
          : "rgba(242,54,69,0.45)"
      }))
    );

    updateMarketInfo();

    chart.timeScale().fitContent();

    setStatus("Binance Futures подключен", true);

    drawAll();

  } catch (error) {
    if (requestId !== marketRequestId) return;

    console.error("Futures market loading error:", error);

    setStatus("Ошибка загрузки");

    showToast(
      "Ошибка загрузки Binance Futures: " + error.message,
      6000
    );

  } finally {
    if (requestId === marketRequestId) {
      setLoading(false);
    }
  }
}


/* =========================
   9. LIVE FUTURES UPDATES
   ========================= */

async function refreshMarket() {
  if (!candles.length || !candleSeries) return;

  const symbol = currentSymbol;
  const interval = currentInterval;

  try {
    const data = await fetchCandles(symbol, interval);

    if (
      symbol !== currentSymbol ||
      interval !== currentInterval ||
      !data.length
    ) {
      return;
    }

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
      color: latest.close >= latest.open
        ? "rgba(8,153,129,0.45)"
        : "rgba(242,54,69,0.45)"
    });

    updateMarketInfo();

    setStatus("Binance Futures подключен", true);

  } catch (error) {
    console.warn("Futures update error:", error);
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


/* =========================
   10. MARKET INFORMATION
   ========================= */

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
    symbolTitleEl.textContent =
      `${currentSymbol} · USDⓈ-M PERPETUAL`;
  }
}


/* =========================
   11. CHANGE SYMBOL / INTERVAL
   ========================= */

async function changeMarket(symbol, interval) {
  if (!availableSymbols.includes(symbol)) {
    showToast("Эта фьючерсная пара недоступна.");
    return;
  }

  if (!INTERVALS.includes(interval)) {
    return;
  }

  currentSymbol = symbol;
  currentInterval = interval;

  candles = [];
  undoStack = [];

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


/* =========================
   12. DRAWING COORDINATES
   ========================= */

function pointFromEvent(event) {
  if (!canvas || !chart || !candleSeries) return null;

  const rect = canvas.getBoundingClientRect();

  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;

  const time = chart.timeScale().coordinateToTime(x);
  const price = candleSeries.coordinateToPrice(y);

  if (time === null || price === null) return null;

  if (typeof time !== "number") return null;

  return { time, price };
}


function pointToCoordinate(point) {
  if (!chart || !candleSeries || !point) return null;

  const x = chart.timeScale().timeToCoordinate(point.time);
  const y = candleSeries.priceToCoordinate(point.price);

  if (x === null || y === null) return null;

  return { x, y };
}


/* =========================
   13. DRAWING TOOL SELECTION
   ========================= */

function setActiveTool(tool) {
  activeTool = tool;

  document.querySelectorAll("[data-tool]").forEach(button => {
    button.classList.toggle(
      "active",
      button.dataset.tool === tool
    );
  });

  if (canvas) {
    canvas.style.pointerEvents = tool ? "auto" : "none";
    canvas.style.cursor = tool ? "crosshair" : "default";
  }
}


document.querySelectorAll("[data-tool]").forEach(button => {
  button.addEventListener("click", () => {
    setActiveTool(button.dataset.tool);
  });
});


/* =========================
   14. DRAWING EVENTS
   ========================= */

function onPointerDown(event) {
  if (!activeTool || !canvas) return;

  const point = pointFromEvent(event);

  if (!point) return;

  event.preventDefault();

  pointerDown = true;

  canvas.setPointerCapture?.(event.pointerId);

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


/* =========================
   15. DRAWING RENDERING
   ========================= */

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

  if (Math.abs(dx) < 0.001) {
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(
      a.x,
      dy >= 0 ? canvas.clientHeight : 0
    );
    ctx.stroke();
    return;
  }

  const width = canvas.clientWidth;
  const height = canvas.clientHeight;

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

    addCandidate(
      a.x + (height - a.y) / slope,
      height
    );
  }

  const forward = candidates
    .filter(point =>
      (point.x - a.x) * dx +
      (point.y - a.y) * dy >= 0
    )
    .sort((p1, p2) =>
      Math.hypot(p2.x - a.x, p2.y - a.y) -
      Math.hypot(p1.x - a.x, p1.y - a.y)
    );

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


/* =========================
   16. DRAWING LIST
   ========================= */

function updateDrawingList() {
  if (drawingCountEl) {
    drawingCountEl.textContent = drawings.length;
  }

  if (!drawingListEl) return;

  drawingListEl.innerHTML = "";

  drawings.forEach((drawing, index) => {
    const item = document.createElement("div");
    item.className = "drawing-item";

    const names = {
      horizontal: "Горизонтальная линия",
      trend: "Трендовая линия",
      ray: "Луч",
      rectangle: "Прямоугольник"
    };

    const name = document.createElement("span");
    name.textContent = names[drawing.type] || drawing.type;

    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.textContent = "×";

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


/* =========================
   17. UNDO / CLEAR
   ========================= */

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


/* =========================
   18. LOCAL STORAGE
   ========================= */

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
    console.error("Local storage error:", error);
  }
}


function loadLocalDrawings() {
  try {
    const all = JSON.parse(
      localStorage.getItem(LOCAL_STORAGE_KEY) || "{}"
    );

    drawings = all[getStorageKey()] || [];

  } catch (error) {
    console.error("Local storage error:", error);
    drawings = [];
  }

  drawAll();
  updateDrawingList();
}


/* =========================
   19. SUPABASE DRAWINGS
   ========================= */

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
    console.error("Supabase load error:", error);

    loadLocalDrawings();

    showToast("Не удалось загрузить рисунки из облака.");
  }
}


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
      drawings,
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
    console.error("Supabase save error:", error);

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


/* =========================
   20. AUTHENTICATION
   ========================= */

function openAuthModal() {
  if (authModal) authModal.style.display = "flex";
}


function closeAuthModal() {
  if (authModal) authModal.style.display = "none";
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
    const { error } =
      await supabaseClient.auth.signInWithPassword({
        email,
        password
      });

    if (error) throw error;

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
    showToast("Ошибка выхода.");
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


/* =========================
   21. SYMBOL / INTERVAL EVENTS
   ========================= */

if (symbolSelect) {
  symbolSelect.addEventListener("change", () => {
    changeMarket(symbolSelect.value, currentInterval);
  });
}

if (chartSymbolSelect) {
  chartSymbolSelect.addEventListener("change", () => {
    changeMarket(chartSymbolSelect.value, currentInterval);
  });
}

if (chartIntervalSelect) {
  chartIntervalSelect.addEventListener("change", () => {
    changeMarket(currentSymbol, chartIntervalSelect.value);
  });
}

document.querySelectorAll("[data-interval]").forEach(button => {
  button.addEventListener("click", () => {
    changeMarket(currentSymbol, button.dataset.interval);
  });
});


/* =========================
   22. APPLICATION START
   ========================= */

async function initApp() {
  console.log("CryptoChart Futures initializing...");

  if (!chartEl) {
    console.error("Missing #chart element.");
    return;
  }

  if (!window.LightweightCharts) {
    showToast("Не найдена библиотека Lightweight Charts.");
    return;
  }

  initChart();

  initSupabase();

  await loadFuturesSymbols();

  if (chartSymbolSelect) {
    chartSymbolSelect.value = currentSymbol;
  }

  if (symbolSelect) {
    symbolSelect.value = currentSymbol;
  }

  if (chartIntervalSelect) {
    chartIntervalSelect.value = currentInterval;
  }

  await loadMarket();

  await loadDrawings();

  startLiveUpdates();

  console.log("CryptoChart Futures initialized.");
}


if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initApp);
} else {
  initApp();
}


/* =========================================================
   END
   ========================================================= */
