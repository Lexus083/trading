(() => {
  "use strict";

  const MODEL = "qwen3-vl:4b-instruct";
  const TIMEFRAME = "1h";
  const TARGET_CANDLES = 500;
  const sent = new Set();
  let busy = false;
  let queued = null;
  let lastImageUrl = null;

  const byId = (id) => document.getElementById(id);
  const status = byId("ollamaVisionStatus");
  const meta = byId("ollamaVisionMeta");
  const preview = byId("ollamaVisionPreview");
  const result = byId("ollamaVisionResult");
  const openImage = byId("ollamaVisionOpenImage");

  function setStatus(message) {
    if (status) status.textContent = message;
  }

  function showImage(dataUrl) {
    if (lastImageUrl) URL.revokeObjectURL(lastImageUrl);
    const image = document.createElement("img");
    image.alt = "Точный PNG графика, переданный Ollama";
    image.src = dataUrl;
    preview.replaceChildren(image);
    openImage.href = dataUrl;
    openImage.classList.remove("hidden");
  }

  function createCleanChart(candles) {
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:-20000px;top:0;width:1200px;height:680px;background:#fff;";
    document.body.appendChild(host);
    const chart = LightweightCharts.createChart(host, {
      width: 1200,
      height: 680,
      layout: {
        background: { type: LightweightCharts.ColorType.Solid, color: "#ffffff" },
        textColor: "#222222",
        fontFamily: "Arial, sans-serif"
      },
      grid: {
        vertLines: { color: "#eeeeee", visible: true },
        horzLines: { color: "#eeeeee", visible: true }
      },
      rightPriceScale: {
        visible: true,
        borderColor: "#aaaaaa",
        minimumWidth: 90
      },
      timeScale: {
        visible: true,
        borderColor: "#aaaaaa",
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 3
      },
      crosshair: { mode: LightweightCharts.CrosshairMode.Hidden },
      handleScroll: false,
      handleScale: false
    });
    const minPrice = Math.min(...candles.flatMap(c => [c.low, c.high]).filter(v => Number.isFinite(v) && v > 0));
    const precision = Number.isFinite(minPrice)
      ? Math.max(2, Math.min(8, Math.ceil(-Math.log10(minPrice)) + 2))
      : 8;
    const series = chart.addSeries(LightweightCharts.CandlestickSeries, {
      priceFormat: { type: "price", precision, minMove: Math.pow(10, -precision) },
      upColor: "#16a34a",
      downColor: "#dc2626",
      borderUpColor: "#16a34a",
      borderDownColor: "#dc2626",
      wickUpColor: "#16a34a",
      wickDownColor: "#dc2626"
    });
    series.setData(candles);
    chart.timeScale().fitContent();
    return { host, chart };
  }

  async function loadVisionHistory(symbol, fallbackCandles) {
    const query = "/api/binance/fapi/v1/klines?symbol=" +
      encodeURIComponent(symbol) + "&interval=1h&limit=" + TARGET_CANDLES;
    const response = await fetch(query, { method: "GET", cache: "no-store" });
    if (!response.ok) throw new Error("Binance history HTTP " + response.status);
    const raw = await response.json();
    if (!Array.isArray(raw)) throw new Error("Binance вернула некорректную историю.");
    const now = Date.now();
    const candles = raw
      .filter(row => Array.isArray(row) && Number(row[6]) < now)
      .map(row => ({
        time: Math.floor(Number(row[0]) / 1000),
        open: Number(row[1]),
        high: Number(row[2]),
        low: Number(row[3]),
        close: Number(row[4])
      }))
      .filter(c => Number.isFinite(c.time) &&
        [c.open, c.high, c.low, c.close].every(v => Number.isFinite(v) && v > 0))
      .sort((a, b) => a.time - b.time);
    if (candles.length >= 30) return candles.slice(-TARGET_CANDLES);
    if (Array.isArray(fallbackCandles) && fallbackCandles.length >= 30) {
      return fallbackCandles.slice(-TARGET_CANDLES);
    }
    throw new Error("Недостаточно закрытых часовых свечей: " + candles.length);
  }

  async function processSignal(signal) {
    if (!signal || !signal.symbol) return;
    const key = [signal.symbol, signal.signalTime].join("|");
    if (sent.has(key)) return;
    sent.add(key);

    const candles = await loadVisionHistory(signal.symbol, signal.candles);
    const { host, chart } = createCleanChart(candles);
    try {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const canvas = chart.takeScreenshot();
      if (!canvas || typeof canvas.toDataURL !== "function") throw new Error("Lightweight Charts не смог создать PNG.");
      const png = canvas.toDataURL("image/png");
      showImage(png);
      const bytes = Math.round((png.length * 3) / 4);
      if (meta) meta.textContent =
        signal.symbol + " · " + TIMEFRAME + " · " + candles.length +
        " закрытых часовых свечей · PNG " + (bytes / 1024).toFixed(1) +
        " КБ · белый фон · только OHLC · без объёма и разметки CryptoChart.";
      setStatus("График сформирован · отправка в Ollama…");
      if (result) result.textContent = "Ожидание ответа " + MODEL + "…";

      const prompt = "You are a visual chart-pattern detector for a trading research tool. Your task is ONLY to identify and describe formations that are visibly present in this candlestick chart. Do NOT forecast, speculate, infer what price may do next, assign probabilities or confidence, recommend a trade, or choose LONG/SHORT. Do NOT describe a possible reversal or continuation unless an actual visible formation is already present; never turn a visual observation into a prediction. Detect and report only observable structures such as: repeated independent approaches to one horizontal level (count separate approaches; candles within one approach are not separate; nearby extrema from one wave count as one approach; report a count only when visually clear), consolidation/trading range near a level (describe visible boundaries), trend and price movement along its trendline, false breakout only when price visibly exits a level and returns, retest, impulse (visible start and end), stepwise movement, and accumulation structure. Do not invent levels or treat chart UI elements such as the current-price dotted line or price-scale labels as support/resistance. If a formation is not clearly visible, omit it or mark it unclear. For every detected formation provide its type, approximate time span, approximate price boundaries/level when readable, and the specific visible candle behavior that establishes it. Return JSON only with keys: chart_description (brief factual description), formations (array of objects with type, time_span, price_level_or_bounds, observations, approach_count), unclear_observations (array of strings). No candidates, direction forecasts, confidence scores, evidence-for/against scenarios, or conclusion about future price movement.";
      const response = await fetch("/api/ollama", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: MODEL,
          stream: false,
          format: "json",
          options: { temperature: 0, num_predict: 900, num_ctx: 4096 },
          messages: [{ role: "user", content: prompt, images: [png.slice(png.indexOf(",") + 1)] }]
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || data.detail || ("HTTP " + response.status));
      const content = data.message?.content || data.response || "";
      if (!content) throw new Error("Ollama вернула пустой ответ.");
      try {
        const parsed = JSON.parse(content);
        result.textContent = JSON.stringify(parsed, null, 2);
      } catch {
        result.textContent = content;
      }
      setStatus("Анализ завершён · " + signal.symbol + " · " + new Date().toLocaleTimeString());
    } catch (error) {
      setStatus("Ошибка визуального анализа · " + signal.symbol);
      if (result) result.textContent = error.message || String(error);
      console.error("[CryptoChart Ollama]", error);
    } finally {
      chart.remove();
      host.remove();
      busy = false;
      if (queued) {
        const next = queued;
        queued = null;
        void processSignal(next);
      }
    }
  }

  window.addEventListener("cryptochart:ollama-confirmed-entry", event => {
    if (location.hostname !== "localhost" && location.hostname !== "127.0.0.1") {
      setStatus("Ollama доступна только при локальном запуске CryptoChart.");
      return;
    }
    const signal = event.detail;
    if (!signal) return;
    const key = [signal.symbol, signal.signalTime].join("|");
    if (sent.has(key)) return;
    if (busy) {
      queued = signal;
      return;
    }
    busy = true;
    void processSignal(signal);
  });

  if (location.hostname !== "localhost" && location.hostname !== "127.0.0.1") {
    setStatus("Локальная Ollama не подключена: открой CryptoChart через node dev-server.cjs.");
  }
})();
