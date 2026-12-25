(() => {
  "use strict";

  const MODEL = "qwen3-vl:4b-instruct";
  const TIMEFRAME = "1h";
  const MAX_CANDLES = 160;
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
    const series = chart.addSeries(LightweightCharts.CandlestickSeries, {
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

  async function processSignal(signal) {
    if (!signal || !Array.isArray(signal.candles) || signal.candles.length < 30) return;
    const key = [signal.symbol, signal.signalTime].join("|");
    if (sent.has(key)) return;
    sent.add(key);

    const candles = signal.candles.slice(-MAX_CANDLES);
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
        " закрытых свечей · PNG " + (bytes / 1024).toFixed(1) +
        " КБ · белый фон · только OHLC · без объёма и разметки CryptoChart.";
      setStatus("График сформирован · отправка в Ollama…");
      if (result) result.textContent = "Ожидание ответа " + MODEL + "…";

      const prompt = "Independently analyze this clean candlestick chart. The chart contains only price candles and time/price axes. Describe the visible market structure and current price behavior. Identify any technically meaningful scenario only when supported by visible evidence. Give arguments supporting it and evidence against it or uncertainties. Do not assume a trade direction, do not invent unseen levels, and do not give financial advice. If the chart does not support a reliable conclusion, say so. Return JSON with keys: chart_description (string), market_structure (string), candidates (array of objects with type, direction, evidence_for (array of strings), evidence_against (array of strings), confidence (low|medium|high)), uncertainties (array of strings), conclusion (string).";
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
