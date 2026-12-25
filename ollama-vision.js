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
    const width = candles.length > 180 ? 2600 : 1800;
    const height = candles.length > 180 ? 900 : 1000;
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:-30000px;top:0;width:" + width + "px;height:" + height + "px;background:#fff;";
    document.body.appendChild(host);
    const chart = LightweightCharts.createChart(host, {
      width,
      height,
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
        minimumWidth: 110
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
      wickDownColor: "#dc2626",
      priceLineVisible: false,
      lastValueVisible: false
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

      const overviewPrompt = "STAGE 1 — OVERVIEW SCAN. Inspect the entire 500-candle chart from left to right. You are not allowed to forecast, speculate, recommend trades, or decide what price may do next. Identify ONLY visible candidate regions that deserve closer inspection for these formation categories: trend, repeated independent approaches to a horizontal level, consolidation near a level, impulse, false breakout, retest, stepwise movement, accumulation/range. Do not use the current-price line or label as a level. Do not claim a formation is confirmed at this stage. Return JSON only: chart_description (factual), candidate_windows (array; each item has category, start_index, end_index, reason). Indices are candle positions from 1 to " + candles.length + ", counted left to right. Select up to 6 distinct windows, usually 35–100 candles each, with enough surrounding context; windows may overlap when justified. Cover visually important areas across the full chart, not just the right edge. Also return categories_not_located (array).";
      setStatus("Этап 1/2 · обзор всей истории · " + candles.length + " свечей…");
      const overviewResponse = await fetch("/api/ollama", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: MODEL, stream: false, format: "json",
          options: { temperature: 0, num_predict: 900, num_ctx: 4096 },
          messages: [{ role: "user", content: overviewPrompt, images: [png.slice(png.indexOf(",") + 1)] }]
        })
      });
      const overviewData = await overviewResponse.json().catch(() => ({}));
      if (!overviewResponse.ok) throw new Error(overviewData.error || overviewData.detail || ("Overview HTTP " + overviewResponse.status));
      const overviewText = overviewData.message?.content || overviewData.response || "";
      if (!overviewText) throw new Error("Ollama не вернула обзор графика.");
      let overview;
      try { overview = JSON.parse(overviewText); }
      catch { throw new Error("Некорректный JSON на первом этапе: " + overviewText.slice(0, 300)); }

      const windows = (Array.isArray(overview.candidate_windows) ? overview.candidate_windows : [])
        .slice(0, 6)
        .map(item => {
          const from = Math.max(1, Math.min(candles.length, Math.floor(Number(item.start_index) || 1)));
          const to = Math.max(from, Math.min(candles.length, Math.floor(Number(item.end_index) || from)));
          return { category: String(item.category || "formation"), reason: String(item.reason || ""), from, to };
        })
        .filter(item => item.to - item.from >= 12);
      if (!windows.length) {
        result.textContent = JSON.stringify({
          stage_1_overview: overview,
          stage_2_detail: "Модель не выделила участков для увеличенного просмотра."
        }, null, 2);
        setStatus("Анализ завершён · участки для второго этапа не выделены.");
        return;
      }

      setStatus("Этап 2/2 · детальная проверка " + windows.length + " участков…");
      const zoomImages = [];
      const zoomLabels = [];
      for (let index = 0; index < windows.length; index++) {
        const windowInfo = windows[index];
        const from = Math.max(0, windowInfo.from - 1);
        const zoomCandles = candles.slice(from, windowInfo.to);
        const zoom = createCleanChart(zoomCandles);
        try {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const zoomCanvas = zoom.chart.takeScreenshot();
          if (!zoomCanvas || typeof zoomCanvas.toDataURL !== "function") continue;
          const zoomPng = zoomCanvas.toDataURL("image/png");
          zoomImages.push(zoomPng.slice(zoomPng.indexOf(",") + 1));
          zoomLabels.push("Участок " + (index + 1) + ": " + windowInfo.category +
            ", свечи " + windowInfo.from + "–" + windowInfo.to +
            ", " + zoomCandles.length + " свечей. " + windowInfo.reason);
        } finally {
          zoom.chart.remove();
          zoom.host.remove();
        }
      }
      if (!zoomImages.length) throw new Error("Не удалось сформировать увеличенные графики.");
      const detailPrompt = "STAGE 2 — DETAIL VERIFICATION. The first image is the full-history overview. The following images are enlarged candidate windows selected during stage 1. Inspect each enlarged image carefully and verify formations only from visible candle structure. Do not forecast, speculate, recommend trades, assign confidence, or infer future movement. Check: trend (swing structure / movement along a line); repeated approaches (count independent approaches only, not several candles in one approach); bounded consolidation near a level; separate impulse legs; false breakout only with visible exit beyond a prior boundary and return; retest only of a previously established and crossed level; stepwise movement only with distinct legs separated by pauses/pullbacks; accumulation/range boundaries. The current-price line/label is absent and must never be invented as a level. Correct any mistaken stage-1 candidate: it may be not_detected. Read prices from the visible right price scale and time from the bottom axis; if unreadable, say insufficient_data rather than guessing. For each window report category, detected/not_detected/insufficient_data, approximate time span, price boundaries/level, candle count, independent approach count when applicable, and concrete visible evidence. Return JSON only with keys: stage_1_overview (brief factual summary), stage_2_details (array of objects with window, category, status, time_span, price_level_or_bounds, candle_count, approach_count, observations), and additional_formations (array for clearly visible formations not covered by candidate windows). No forecasts or trading conclusions. Window order: " + zoomLabels.join(" | ");
      const detailResponse = await fetch("/api/ollama", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: MODEL, stream: false, format: "json",
          options: { temperature: 0, num_predict: 1400, num_ctx: 8192 },
          messages: [{ role: "user", content: detailPrompt, images: zoomImages }]
        })
      });
      const detailData = await detailResponse.json().catch(() => ({}));
      if (!detailResponse.ok) throw new Error(detailData.error || detailData.detail || ("Detail HTTP " + detailResponse.status));
      const detailText = detailData.message?.content || detailData.response || "";
      if (!detailText) throw new Error("Ollama не вернула детальный анализ.");
      try {
        result.textContent = JSON.stringify({
          overview: overview,
          detailed_analysis: JSON.parse(detailText)
        }, null, 2);
      } catch {
        result.textContent = detailText;
      }
      setStatus("Двухэтапный анализ завершён · " + signal.symbol + " · " + new Date().toLocaleTimeString());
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
