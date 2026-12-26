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

  async function saveArchive(symbol, sessionId, files) {
    try {
      const response = await fetch("/api/ollama/archive", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ symbol, sessionId, files }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || data.error || ("Archive HTTP " + response.status));
      if (!data.ok || !Array.isArray(data.saved) || !data.saved.length) throw new Error("Archive did not save files: " + JSON.stringify(data));
      return data;
    } catch (error) { console.error("[CryptoChart Ollama archive]", error); return { ok: false, error: error.message || String(error) }; }
  }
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
    let archiveSessionId = null;
    let archiveDirectory = null;

    let host = null;
    let chart = null;
    try {
      const candles = await loadVisionHistory(signal.symbol, signal.candles);
      const createdChart = createCleanChart(candles);
      host = createdChart.host;
      chart = createdChart.chart;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const canvas = chart.takeScreenshot();
      if (!canvas || typeof canvas.toDataURL !== "function") throw new Error("Lightweight Charts не смог создать PNG.");
      const png = canvas.toDataURL("image/png");
      archiveSessionId = new Date().toISOString().replace(/[-:]/g, "").replace(/\\.\\d{3}Z$/, "Z");
      archiveDirectory = signal.symbol + "/" + archiveSessionId;
      await saveArchive(signal.symbol, archiveSessionId, [
        { name: "overview.png", encoding: "base64", content: png.slice(png.indexOf(",") + 1) },
        { name: "metadata.json", content: JSON.stringify({ symbol: signal.symbol, timeframe: TIMEFRAME, model: MODEL, signalTime: signal.signalTime || null, candleCount: candles.length, createdAt: new Date().toISOString() }, null, 2) }
      ]);
      showImage(png);
      const bytes = Math.round((png.length * 3) / 4);
      if (meta) meta.textContent =
        signal.symbol + " · " + TIMEFRAME + " · " + candles.length +
        " закрытых часовых свечей · PNG " + (bytes / 1024).toFixed(1) +
        " КБ · белый фон · только OHLC · без объёма и разметки CryptoChart.";
      setStatus("График сформирован · отправка в Ollama…");
      if (result) result.textContent = "Ожидание ответа " + MODEL + "…";

      const overviewPrompt = "STAGE 1 — OVERVIEW SCAN. Inspect the entire chart from left to right. Do not forecast, speculate, recommend trades, or decide what price may do next. Identify up to 6 candidate regions for closer inspection: trend, repeated independent approaches to a horizontal level, consolidation near a level, impulse, false breakout, retest, stepwise movement, accumulation/range. Do not use the current-price line or label as a level. Do not confirm formations yet. IMPORTANT COORDINATE RULE: Do NOT report candle numbers, dates, day labels, times, or price values as horizontal positions. For each candidate, estimate its horizontal start and end position across the CANDLE PLOT AREA only, from left edge = 0 to right edge = 1000. Return start_x and end_x as integers from 0 to 1000. Each window should cover a meaningful region about 7%–25% of the chart width (roughly 35–125 candles), including surrounding context. If unsure, estimate the visual horizontal position; never substitute axis date labels. Return JSON only: chart_description (factual), candidate_windows (array with category, start_x, end_x, reason), categories_not_located (array).";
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
      if (!overviewResponse.ok) throw new Error([overviewData.error, overviewData.detail].filter(Boolean).join(" | ") || ("Overview HTTP " + overviewResponse.status));
      const overviewText = overviewData.message?.content || overviewData.response || "";
      if (!overviewText) throw new Error("Ollama не вернула обзор графика.");
      let overview;
      try { overview = JSON.parse(overviewText); }
      catch {
        await saveArchive(signal.symbol, archiveSessionId, [{ name: "stage-1-raw.txt", content: overviewText }]);
        throw new Error("Некорректный JSON на первом этапе: " + overviewText.slice(0, 300));
      }
      await saveArchive(signal.symbol, archiveSessionId, [{ name: "stage-1.json", content: JSON.stringify(overview, null, 2) }]);

      const windows = (Array.isArray(overview.candidate_windows) ? overview.candidate_windows : [])
        .slice(0, 6)
        .map(item => {
          const startX = Math.max(0, Math.min(1000, Number(item.start_x)));
          const endX = Math.max(0, Math.min(1000, Number(item.end_x)));
          if (!Number.isFinite(startX) || !Number.isFinite(endX)) return null;
          const left = Math.min(startX, endX);
          const right = Math.max(startX, endX);
          let from = Math.max(1, Math.floor(left / 1000 * candles.length) + 1);
          let to = Math.min(candles.length, Math.ceil(right / 1000 * candles.length));
          if (to - from + 1 < 35) {
            const center = Math.round((from + to) / 2);
            from = Math.max(1, center - 17);
            to = Math.min(candles.length, from + 34);
            from = Math.max(1, to - 34);
          }
          if (to - from + 1 < 20) return null;
          return { category: String(item.category || "formation"), reason: String(item.reason || ""), from, to };
        })
        .filter(Boolean);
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
      const zoomCandlesMeta = [];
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
          await saveArchive(signal.symbol, archiveSessionId, [{
            name: "region-" + String(index + 1).padStart(2, "0") + ".png",
            encoding: "base64",
            content: zoomPng.slice(zoomPng.indexOf(",") + 1)
          }]);
          const formatCandleTime = candle => {
            const d = new Date(Number(candle.time) * 1000);
            const pad = value => String(value).padStart(2, "0");
            return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
              " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
          };
          zoomLabels.push("Участок " + (index + 1) + ": " + windowInfo.category +
            ", исходные свечи " + windowInfo.from + "–" + windowInfo.to +
            ", " + zoomCandles.length + " свечей, временные границы участка " +
            formatCandleTime(zoomCandles[0]) + " — " +
            formatCandleTime(zoomCandles[zoomCandles.length - 1]) +
            ". " + windowInfo.reason);
          zoomCandlesMeta.push(zoomCandles);
        } finally {
          zoom.chart.remove();
          zoom.host.remove();
        }
      }
      if (!zoomImages.length) throw new Error("Не удалось сформировать увеличенные графики.");
      const detailedResults = [];
      for (let index = 0; index < zoomImages.length; index++) {
        setStatus("Этап 2/2 · проверка участка " + (index + 1) + " из " + zoomImages.length + "…");
        const detailPrompt = "STAGE 2 — STRUCTURAL VISUAL INVENTORY. Inspect this ONE enlarged candidate window carefully from left to right. Candidate label and exact source candle timestamps: " + zoomLabels[index] + ". Do not forecast, speculate, recommend trades, assign confidence, or infer future movement. Your task is to DESCRIBE visible price structures, not to find reasons to reject them. Do not require a perfect textbook pattern or a single straight trendline. Identify every clearly visible local structure within this crop, even if it lasts only part of the crop. First describe observable facts briefly, then classify them. Do not write long generic explanations. Keep observations to at most 5 concise items and formations to at most 6 entries. If a directional leg is clearly visible, classify it as impulse even if the full surrounding trend is unclear. A sequence of multiple directional legs separated by pauses/pullbacks can be stepwise movement even if the overall direction changes. Check independently: (1) trend — sequence of higher highs/higher lows or lower highs/lower lows, and/or sustained movement along a visible direction; a trend need not be a straight line; (2) repeated approaches — at least two DISTINCT approaches to the SAME approximate horizontal price area, separated by a departure; do not count adjacent candles in one visit; (3) consolidation near a level — several candles clustered in a bounded area with repeated reactions; (4) impulse — a clearly directional, relatively fast leg compared with nearby movement; mark each leg separately; (5) false breakout — price visibly exits a previously formed boundary and returns inside; (6) retest — a previously crossed/left level is approached again from the other side; (7) stepwise movement — multiple directional legs separated by pauses or pullbacks; (8) accumulation/range — repeated oscillation between recognizable upper/lower boundaries. The current-price line/label is absent and must never be invented as a level. IMPORTANT COUNTING: approach_count is ONLY independent approaches to the SAME horizontal level. Never use it for impulse legs, candles, swings, or steps. For impulses and steps use separate formation entries and leg_count; approach_count must be null when not applicable. Do not combine different structures into one formation. Use local candle positions in THIS crop only: start_candle and end_candle must be integers between 1 and " + zoomCandlesMeta[index].length + ". Never use positions from the full chart or from another crop. If exact boundaries are uncertain, estimate within this range. Keep each formation observations to one short sentence. Do not guess dates/times; the application converts candle positions into exact calendar timestamps. Price values are optional: if scale values are unclear, set price_level_or_bounds to null but STILL describe the visible formation using candle positions. Do not mark a formation not_detected merely because exact prices cannot be read. For each category return status exactly one of detected, not_detected, insufficient_data (key must be named status, never status_detected). If a category is visible, provide at least one formation entry with its candle range and concrete visual evidence. Do not return all categories as not_detected when your observations describe a visible directional leg, pause, bounded sideways cluster, repeated reaction, or sharp excursion/return. Return JSON only with keys: window, observations (short factual bullets), category_checks (array with category, status, reason), formations (array with type, start_candle, end_candle, price_level_or_bounds, approach_count, leg_count, observations), unclear_observations. No time_span field, no forecasts, no trading conclusions.";
        try {
          const detailResponse = await fetch("/api/ollama", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              model: MODEL, stream: false, format: "json",
              options: { temperature: 0, num_predict: 1400, num_ctx: 8192 },
              messages: [{ role: "user", content: detailPrompt, images: [zoomImages[index]] }]
            })
          });
          const detailData = await detailResponse.json().catch(() => ({}));
          if (!detailResponse.ok) throw new Error([detailData.error, detailData.detail].filter(Boolean).join(" | ") || ("Detail HTTP " + detailResponse.status));
          const detailText = detailData.message?.content || detailData.response || "";
          if (!detailText) throw new Error("Пустой ответ Ollama.");
          const analysis = JSON.parse(detailText);
          const cropCandles = zoomCandlesMeta[index];
          const formatTimestamp = timestamp => {
            const d = new Date(timestamp * 1000);
            const pad = value => String(value).padStart(2, "0");
            return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
              " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
          };
          if (Array.isArray(analysis.formations)) {
            analysis.formations = analysis.formations.map(formation => {
              let rawFirst = Number(formation.start_candle);
              let rawLast = Number(formation.end_candle);
              // Some model replies reuse the full-chart candle indexes. Convert them
              // to this crop's local indexes only when both endpoints fit its source range.
              if (Number.isInteger(rawFirst) && Number.isInteger(rawLast) &&
                  (rawFirst < 1 || rawLast > cropCandles.length) &&
                  rawFirst >= windows[index].from && rawLast <= windows[index].to) {
                rawFirst -= windows[index].from - 1;
                rawLast -= windows[index].from - 1;
              }
              if (!Number.isInteger(rawFirst) || !Number.isInteger(rawLast) ||
                  rawFirst < 1 || rawLast < rawFirst || rawLast > cropCandles.length) {
                return { ...formation, timestamp_error: "Invalid candle positions; crop range 1–" + cropCandles.length + ", source range " + windows[index].from + "–" + windows[index].to };
              }
              return {
                ...formation,
                start_candle: rawFirst,
                end_candle: rawLast,
                start_time: formatTimestamp(cropCandles[rawFirst - 1].time),
                end_time: formatTimestamp(cropCandles[rawLast - 1].time),
                candle_count: rawLast - rawFirst + 1
              };
            });
          }
          detailedResults.push({ candidate: zoomLabels[index], analysis });
          await saveArchive(signal.symbol, archiveSessionId, [{ name: "region-" + String(index + 1).padStart(2, "0") + ".json", content: JSON.stringify({ candidate: zoomLabels[index], rawResponse: detailText, analysis }, null, 2) }]);
        } catch (error) {
          const failure = { candidate: zoomLabels[index], error: error.message || String(error) };
          detailedResults.push(failure);
          await saveArchive(signal.symbol, archiveSessionId, [{ name: "region-" + String(index + 1).padStart(2, "0") + ".json", content: JSON.stringify(failure, null, 2) }]);
        }
        if (result) result.textContent = JSON.stringify({
          overview: overview,
          detailed_analysis: detailedResults,
          progress: (index + 1) + "/" + zoomImages.length
        }, null, 2);
      }
            const archiveSummary = { symbol: signal.symbol, timeframe: TIMEFRAME, model: MODEL, sessionId: archiveSessionId, overview, detailed_analysis: detailedResults, completedAt: new Date().toISOString() };
      await saveArchive(signal.symbol, archiveSessionId, [{ name: "summary.json", content: JSON.stringify(archiveSummary, null, 2) }]);
      setStatus("Двухэтапный анализ завершён · " + signal.symbol + " · архив: ollama-archive/" + archiveDirectory);
    } catch (error) {
      if (archiveSessionId) await saveArchive(signal.symbol, archiveSessionId, [{ name: "error.json", content: JSON.stringify({ symbol: signal.symbol, error: error.message || String(error), at: new Date().toISOString() }, null, 2) }]);
      setStatus("Ошибка визуального анализа · " + signal.symbol);
      if (result) result.textContent = error.message || String(error);
      console.error("[CryptoChart Ollama]", error);
    } finally {
      if (chart) chart.remove();
      if (host) host.remove();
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
