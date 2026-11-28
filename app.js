
/* =====================================================
   CRYPTOCHART
   TradingView-style cryptocurrency chart
   Binance API + Supabase
===================================================== */

// SUPABASE CONFIGURATION
const SUPABASE_URL = "https://dgpsvbhheykvgycrprsg.supabase.co";

const SUPABASE_ANON_KEY =
  "sb_publishable_IjDlevkVW9K06LR7-0C5rg_qfqaYYeT";

// =====================================================
// INITIALIZATION
// =====================================================

const $ = (id) => document.getElementById(id);

const chartEl = $("chart");
const canvas = $("drawingCanvas");
const ctx = canvas.getContext("2d");

const supabaseConfigured =
  SUPABASE_URL.startsWith("https://") &&
  !SUPABASE_URL.includes("YOUR-PROJECT") &&
  !SUPABASE_ANON_KEY.includes("YOUR_");

const supabase =
  supabaseConfigured && window.supabase
    ? window.supabase.createClient(
        SUPABASE_URL,
        SUPABASE_ANON_KEY
      )
    : null;

// =====================================================
// GLOBAL VARIABLES
// =====================================================

let symbol = "BTCUSDT";
let interval = "1d";

let candles = [];
let drawings = [];

let activeTool = "cursor";
let pendingPoint = null;
let previewPoint = null;

let currentColor = "#f0b90b";

let user = null;

let series;
let volumeSeries;
let chart;

let saveTimer = null;

const intervalLabels = {
  "1m": "1м",
  "5m": "5м",
  "15m": "15м",
  "1h": "1ч",
  "4h": "4ч",
  "1d": "1Д"
};

const names = {
  BTCUSDT: "Bitcoin / TetherUS",
  ETHUSDT: "Ethereum / TetherUS",
  BNBUSDT: "BNB / TetherUS",
  SOLUSDT: "Solana / TetherUS",
  XRPUSDT: "XRP / TetherUS",
  DOGEUSDT: "Dogecoin / TetherUS",
  ADAUSDT: "Cardano / TetherUS",
  LINKUSDT: "Chainlink / TetherUS"
};

// =====================================================
// NOTIFICATIONS
// =====================================================

function toast(message) {
  const el = $("toast");

  el.textContent = message;
  el.classList.add("show");

  setTimeout(() => {
    el.classList.remove("show");
  }, 2600);
}

function setStatus(text, good = false) {
  $("connectionStatus").textContent = text;

  $("connectionStatus").style.color =
    good ? "#0ecb81" : "#848e9c";
}

// =====================================================
// PRICE FORMATTING
// =====================================================

function fmt(value) {
  return Number(value).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

// =====================================================
// CREATE CHART
// =====================================================

function initChart() {
  chart = LightweightCharts.createChart(chartEl, {
    autoSize: true,

    layout: {
      background: {
        type: "solid",
        color: "#0b0e11"
      },
      textColor: "#aeb5c2",
      fontSize: 11
    },

    grid: {
      vertLines: {
        color: "#202630"
      },
      horzLines: {
        color: "#202630"
      }
    },

    rightPriceScale: {
      borderColor: "#303744",
      scaleMargins: {
        top: 0.08,
        bottom: 0.22
      }
    },

    timeScale: {
      borderColor: "#303744",
      timeVisible: true,
      secondsVisible: false,
      rightOffset: 5
    },

    crosshair: {
      vertLine: {
        color: "#596273",
        width: 1,
        style: 2
      },

      horzLine: {
        color: "#596273",
        width: 1,
        style: 2
      }
    },

    localization: {
      locale: "ru-RU"
    }
  });

  series = chart.addSeries(
    LightweightCharts.CandlestickSeries,
    {
      upColor: "#0ecb81",
      downColor: "#f6465d",

      borderUpColor: "#0ecb81",
      borderDownColor: "#f6465d",

      wickUpColor: "#0ecb81",
      wickDownColor: "#f6465d"
    }
  );

  volumeSeries = chart.addSeries(
    LightweightCharts.HistogramSeries,
    {
      priceFormat: {
        type: "volume"
      },

      priceScaleId: "volume",

      lastValueVisible: false,
      priceLineVisible: false
    }
  );

  chart.priceScale("volume").applyOptions({
    scaleMargins: {
      top: 0.82,
      bottom: 0
    },
    visible: false
  });

  chart.subscribeCrosshairMove((param) => {
    if (
      !param ||
      !param.time ||
      !param.seriesData
    ) {
      return;
    }

    const d = param.seriesData.get(series);

    if (!d) return;

    $("ohlc").textContent =
      `О ${fmt(d.open)}  ` +
      `М ${fmt(d.high)}  ` +
      `М ${fmt(d.low)}  ` +
      `З ${fmt(d.close)}`;
  });

  new ResizeObserver(() => {
    resizeCanvas();
  }).observe(chartEl);

  resizeCanvas();
}

// =====================================================
// CANVAS RESIZE
// =====================================================

function resizeCanvas() {
  const rect = chartEl.getBoundingClientRect();

  const dpr = window.devicePixelRatio || 1;

  canvas.width = Math.max(
    1,
    Math.floor(rect.width * dpr)
  );

  canvas.height = Math.max(
    1,
    Math.floor(rect.height * dpr)
  );

  canvas.style.width = rect.width + "px";
  canvas.style.height = rect.height + "px";

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  drawAll();
}

// =====================================================
// BINANCE MARKET DATA
// =====================================================

async function loadMarket() {
  $("chartLoading").classList.remove("hidden");

  try {
    const url =
      `https://api.binance.com/api/v3/klines` +
      `?symbol=${symbol}` +
      `&interval=${interval}` +
      `&limit=500`;

    const response = await fetch(url);

    if (!response.ok) {
      throw new Error(
        `Binance HTTP ${response.status}`
      );
    }

    const raw = await response.json();

    candles = raw.map((k) => ({
      time: Math.floor(k[0] / 1000),
      open: +k[1],
      high: +k[2],
      low: +k[3],
      close: +k[4],
      volume: +k[5]
    }));

    series.setData(candles);

    volumeSeries.setData(
      candles.map((c) => ({
        time: c.time,
        value: c.volume,

        color:
          c.close >= c.open
            ? "#0ecb8155"
            : "#f6465d55"
      }))
    );

    chart.timeScale().fitContent();

    const last = candles[candles.length - 1];
    const first = candles[0];

    $("lastPrice").textContent = fmt(last.close);

    const change =
      ((last.close - first.open) / first.open) * 100;

    $("priceChange").textContent =
      `${change >= 0 ? "+" : ""}${change.toFixed(2)}%`;

    $("priceChange").style.color =
      change >= 0 ? "#0ecb81" : "#f6465d";

    $("symbolTitle").textContent = symbol;

    $("chartSymbol").textContent =
      names[symbol] || symbol;

    $("chartInterval").textContent =
      intervalLabels[interval];

    $("ohlc").textContent =
      `О ${fmt(last.open)}  ` +
      `М ${fmt(last.high)}  ` +
      `М ${fmt(last.low)}  ` +
      `З ${fmt(last.close)}`;

    setStatus("Binance подключён", true);

  } catch (error) {
    console.error(error);

    setStatus("Ошибка загрузки данных");

    toast(
      "Не удалось получить данные Binance. Проверьте соединение или доступность API."
    );

  } finally {
    $("chartLoading").classList.add("hidden");

    drawAll();
  }
}

// =====================================================
// CHART COORDINATES
// =====================================================

function pointFromEvent(event) {
  const rect = canvas.getBoundingClientRect();

  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;

  const time = chart.timeScale().coordinateToTime(x);
  const price = series.coordinateToPrice(y);

  if (time == null || price == null) {
    return null;
  }

  return {
    time:
      typeof time === "number"
        ? time
        : time.timestamp ?? time,

    price
  };
}

function xy(point) {
  if (!point) return null;

  const x = chart.timeScale().timeToCoordinate(
    point.time
  );

  const y = series.priceToCoordinate(
    point.price
  );

  if (x == null || y == null) {
    return null;
  }

  return { x, y };
}

// =====================================================
// DRAWING FUNCTIONS
// =====================================================

function drawLine(a, b, color, width = 2, dash = []) {
  const A = xy(a);
  const B = xy(b);

  if (!A || !B) return;

  ctx.save();

  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash(dash);

  ctx.beginPath();

  ctx.moveTo(A.x, A.y);
  ctx.lineTo(B.x, B.y);

  ctx.stroke();

  ctx.restore();
}

function drawOne(d) {
  const color = d.color || "#f0b90b";

  ctx.save();

  ctx.strokeStyle = color;
  ctx.fillStyle = color;

  // HORIZONTAL LINE

  if (d.type === "horizontal") {
    const y = series.priceToCoordinate(
      d.a.price
    );

    if (y !== null) {
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);

      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(canvas.clientWidth, y);
      ctx.stroke();

      ctx.setLineDash([]);

      ctx.font = "11px Arial";

      ctx.fillText(
        d.a.price.toFixed(2),
        8,
        y - 5
      );
    }
  }

  // TREND LINE

  else if (d.type === "trend") {
    drawLine(d.a, d.b, color, 2);
  }

  // RAY

  else if (d.type === "ray") {
    drawLine(d.a, d.b, color, 2, [5, 4]);
  }

  // RECTANGLE

  else if (d.type === "rectangle") {
    const A = xy(d.a);
    const B = xy(d.b);

    if (A && B) {
      ctx.globalAlpha = 0.13;

      ctx.fillRect(
        A.x,
        A.y,
        B.x - A.x,
        B.y - A.y
      );

      ctx.globalAlpha = 1;

      ctx.lineWidth = 1.5;

      ctx.strokeRect(
        A.x,
        A.y,
        B.x - A.x,
        B.y - A.y
      );
    }
  }

  ctx.restore();
}

// =====================================================
// RENDER ALL DRAWINGS
// =====================================================

function drawAll() {
  if (!ctx || !chart) return;

  ctx.clearRect(
    0,
    0,
    canvas.clientWidth,
    canvas.clientHeight
  );

  drawings.forEach((drawing) => {
    drawOne(drawing);
  });

  // PREVIEW

  if (pendingPoint && previewPoint) {
    const preview = {
      type: activeTool,
      a: pendingPoint,
      b: previewPoint,
      color: currentColor
    };

    if (activeTool === "horizontal") {
      drawOne({
        type: "horizontal",
        a: pendingPoint,
        color: currentColor
      });
    } else {
      drawOne(preview);
    }
  }
}

// =====================================================
// DRAWING TOOL SELECTION
// =====================================================

function setTool(tool) {
  activeTool = tool;

  pendingPoint = null;
  previewPoint = null;

  document
    .querySelectorAll(".draw-tool[data-tool]")
    .forEach((button) => {
      button.classList.toggle(
        "active",
        button.dataset.tool === tool
      );
    });

  canvas.style.pointerEvents =
    tool === "cursor" ? "none" : "auto";

  canvas.style.cursor =
    tool === "cursor" ? "default" : "crosshair";

  drawAll();
}

// =====================================================
// CANVAS EVENTS
// =====================================================

canvas.addEventListener("pointermove", (event) => {
  if (!pendingPoint) return;

  previewPoint = pointFromEvent(event);

  drawAll();
});

canvas.addEventListener("pointerdown", (event) => {
  if (activeTool === "cursor") return;

  const point = pointFromEvent(event);

  if (!point) return;

  // HORIZONTAL LINE

  if (activeTool === "horizontal") {
    drawings.push({
      id: crypto.randomUUID(),
      type: "horizontal",
      a: point,
      color: currentColor
    });

    finishDrawing();

    return;
  }

  // FIRST POINT

  if (!pendingPoint) {
    pendingPoint = point;
    previewPoint = point;

    drawAll();

    return;
  }

  // SECOND POINT

  drawings.push({
    id: crypto.randomUUID(),
    type: activeTool,
    a: pendingPoint,
    b: point,
    color: currentColor
  });

  finishDrawing();
});

// =====================================================
// FINISH DRAWING
// =====================================================

function finishDrawing() {
  pendingPoint = null;
  previewPoint = null;

  drawAll();

  renderDrawingList();

  scheduleSave();
}

// =====================================================
// DRAWING OBJECT LIST
// =====================================================

function renderDrawingList() {
  $("drawingCount").textContent =
    `Рисунков: ${drawings.length}`;

  const list = $("drawingList");

  list.innerHTML = "";

  if (!drawings.length) {
    list.innerHTML =
      '<p class="muted small">Пока нет рисунков</p>';

    return;
  }

  drawings.forEach((drawing, index) => {
    const row = document.createElement("div");

    row.className = "drawing-item";

    const swatch = document.createElement("span");

    swatch.className = "drawing-swatch";
    swatch.style.background = drawing.color;

    const name = document.createElement("span");

    name.className = "drawing-name";

    const labels = {
      horizontal: "Горизонтальная",
      trend: "Трендовая",
      ray: "Луч",
      rectangle: "Зона"
    };

    name.textContent =
      `${index + 1}. ${labels[drawing.type] || drawing.type}`;

    const del = document.createElement("button");

    del.className = "drawing-delete";
    del.textContent = "×";
    del.title = "Удалить";

    del.onclick = () => {
      drawings = drawings.filter(
        (item) => item.id !== drawing.id
      );

      renderDrawingList();

      drawAll();

      scheduleSave();
    };

    row.append(swatch, name, del);

    list.append(row);
  });
}

// =====================================================
// AUTOSAVE
// =====================================================

function scheduleSave() {
  clearTimeout(saveTimer);

  saveTimer = setTimeout(() => {
    saveDrawings(false);
  }, 900);
}

// =====================================================
// LOCAL STORAGE KEY
// =====================================================

function localKey() {
  return (
    `cryptochart:${symbol}:${interval}:` +
    `${user?.id || "guest"}`
  );
}

// =====================================================
// LOAD DRAWINGS
// =====================================================

async function loadDrawings() {
  drawings = [];

  if (supabase && user) {
    const { data, error } = await supabase
      .from("chart_drawings")
      .select("drawings")
      .eq("user_id", user.id)
      .eq("symbol", symbol)
      .eq("interval", interval)
      .maybeSingle();

    if (error) {
      console.error(error);

      toast(
        "Не удалось загрузить рисунки из Supabase"
      );

    } else if (data?.drawings) {
      drawings = data.drawings;
    }

  } else {
    try {
      drawings = JSON.parse(
        localStorage.getItem(localKey()) || "[]"
      );

    } catch {
      drawings = [];
    }
  }

  renderDrawingList();

  drawAll();
}

// =====================================================
// SAVE DRAWINGS
// =====================================================

async function saveDrawings(showMessage = true) {
  if (supabase && user) {
    const { error } = await supabase
      .from("chart_drawings")
      .upsert(
        {
          user_id: user.id,
          symbol,
          interval,
          drawings,
          updated_at: new Date().toISOString()
        },
        {
          onConflict: "user_id,symbol,interval"
        }
      );

    if (error) {
      console.error(error);

      toast(
        "Ошибка сохранения: " + error.message
      );

      return;
    }

    if (showMessage) {
      toast("Рисунки сохранены в Supabase");
    }

  } else {
    localStorage.setItem(
      localKey(),
      JSON.stringify(drawings)
    );

    if (showMessage) {
      toast(
        "Сохранено локально. Войдите в аккаунт для облачного хранения."
      );
    }
  }
}

// =====================================================
// AUTHENTICATION
// =====================================================

function openAuth() {
  $("authModal").classList.remove("hidden");
}

function closeAuth() {
  $("authModal").classList.add("hidden");
}

async function auth(action) {
  if (!supabase) {
    $("authMessage").textContent =
      "Проверьте настройки Supabase в app.js.";

    return;
  }

  const email = $("emailInput").value.trim();

  const password = $("passwordInput").value;

  if (!email || password.length < 6) {
    $("authMessage").textContent =
      "Введите email и пароль (не менее 6 символов).";

    return;
  }

  const result =
    action === "login"
      ? await supabase.auth.signInWithPassword({
          email,
          password
        })
      : await supabase.auth.signUp({
          email,
          password
        });

  if (result.error) {
    $("authMessage").textContent =
      result.error.message;

    return;
  }

  user = result.data.user;

  $("authMessage").textContent =
    action === "signup" && !result.data.session
      ? "Проверьте почту для подтверждения регистрации."
      : "Успешно!";

  updateAuthUI();

  await loadDrawings();

  setTimeout(closeAuth, 700);
}

// =====================================================
// UPDATE AUTH INTERFACE
// =====================================================

function updateAuthUI() {
  $("authOpen").textContent =
    user ? "Аккаунт" : "Войти";

  setStatus(
    user
      ? `Вход: ${user.email}`
      : "Гостевой режим",
    !!user
  );
}

// =====================================================
// UI EVENT HANDLERS
// =====================================================

// SYMBOL CHANGE

$("symbolSelect").addEventListener(
  "change",
  async (event) => {
    symbol = event.target.value;

    await loadMarket();

    await loadDrawings();
  }
);

// TIMEFRAME CHANGE

$("timeframes").addEventListener(
  "click",
  async (event) => {
    const button = event.target.closest(
      "button[data-interval]"
    );

    if (!button) return;

    interval = button.dataset.interval;

    document
      .querySelectorAll("#timeframes button")
      .forEach((item) => {
        item.classList.toggle(
          "active",
          item === button
        );
      });

    await loadMarket();

    await loadDrawings();
  }
);

// DRAWING TOOLS

document
  .querySelectorAll(".draw-tool[data-tool]")
  .forEach((button) => {
    button.addEventListener("click", () => {
      setTool(button.dataset.tool);
    });
  });

// COLOR PICKER

$("drawColor").addEventListener(
  "input",
  (event) => {
    currentColor = event.target.value;
  }
);

// SAVE

$("saveButton").onclick = () => {
  saveDrawings(true);
};

// CLEAR DRAWINGS

$("clearButton").onclick = () => {
  if (
    !confirm(
      "Удалить все рисунки на этом графике?"
    )
  ) {
    return;
  }

  drawings = [];

  renderDrawingList();

  drawAll();

  scheduleSave();
};

// UNDO

$("undoButton").onclick = () => {
  drawings.pop();

  renderDrawingList();

  drawAll();

  scheduleSave();
};

// FIT CHART

$("fitButton").onclick = () => {
  chart.timeScale().fitContent();
};

// OPEN AUTH

$("authOpen").onclick = () => {
  if (user) {
    toast(`Вы вошли как ${user.email}`);
  } else {
    openAuth();
  }
};

// CLOSE AUTH

$("authClose").onclick = closeAuth;

$("authModal").addEventListener(
  "click",
  (event) => {
    if (event.target === $("authModal")) {
      closeAuth();
    }
  }
);

// LOGIN AND REGISTRATION

$("loginButton").onclick = () => {
  auth("login");
};

$("signupButton").onclick = () => {
  auth("signup");
};

// =====================================================
// BINANCE LIVE UPDATE
// =====================================================

async function refreshCurrentCandle() {
  try {
    const response = await fetch(
      `https://api.binance.com/api/v3/klines` +
      `?symbol=${symbol}` +
      `&interval=${interval}` +
      `&limit=2`
    );

    if (!response.ok) {
      throw new Error("Binance API error");
    }

    const data = await response.json();

    const k = data[data.length - 1];

    const candle = {
      time: Math.floor(k[0] / 1000),
      open: +k[1],
      high: +k[2],
      low: +k[3],
      close: +k[4],
      volume: +k[5]
    };

    series.update(candle);

    volumeSeries.update({
      time: candle.time,
      value: candle.volume,

      color:
        candle.close >= candle.open
          ? "#0ecb8155"
          : "#f6465d55"
    });

    $("lastPrice").textContent =
      fmt(candle.close);

  } catch (error) {
    console.debug(
      "Ticker refresh failed:",
      error
    );
  }
}

// =====================================================
// APPLICATION START
// =====================================================

async function start() {
  initChart();

  await loadMarket();

  if (supabase) {
    const { data } =
      await supabase.auth.getSession();

    user = data.session?.user || null;

    supabase.auth.onAuthStateChange(
      async (_event, session) => {
        user = session?.user || null;

        updateAuthUI();

        await loadDrawings();
      }
    );
  }

  updateAuthUI();

  await loadDrawings();

  // Refresh candle every 15 seconds

  setInterval(
    refreshCurrentCandle,
    15000
  );
}

// =====================================================
// RUN
// =====================================================

start();
