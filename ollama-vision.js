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

  function normalizeAndValidateAnalysis(analysis, cropCandles, sourceWindow) {
    const problems = [];
    if (!analysis || typeof analysis !== "object" || Array.isArray(analysis)) {
      return { ok: false, problems: ["Ответ второго этапа не является JSON-объектом."], analysis: null };
    }
    if (!Array.isArray(analysis.observations)) problems.push("Нет массива observations.");
    if (!Array.isArray(analysis.category_checks)) problems.push("Нет массива category_checks.");
    if (!Array.isArray(analysis.formations)) problems.push("Нет массива formations.");
    if (problems.length) return { ok: false, problems, analysis };

    const pad = value => String(value).padStart(2, "0");
    const formatTimestamp = timestamp => {
      const d = new Date(timestamp * 1000);
      return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
        " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
    };
    const allowedStatuses = new Set(["detected", "not_detected", "insufficient_data"]);
    analysis.category_checks = analysis.category_checks.map(check => {
      if (!check || typeof check.category !== "string" || !allowedStatuses.has(check.status)) {
        problems.push("Некорректная запись category_checks.");
        return { ...(check || {}), verification_status: "invalid" };
      }
      return { ...check, verification_status: "valid" };
    });

    analysis.formations = analysis.formations.map((formation, formationIndex) => {
      const itemProblems = [];
      if (!formation || typeof formation !== "object") {
        problems.push("Формация " + (formationIndex + 1) + ": неверный формат.");
        return { type: "unknown", verification_status: "invalid", verification_problems: ["Неверный формат записи."] };
      }
      const first = Number(formation.start_candle);
      const last = Number(formation.end_candle);
      if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first || last > cropCandles.length) {
        itemProblems.push("Границы свечей вне локального диапазона 1–" + cropCandles.length + ".");
      }
      if (typeof formation.type !== "string" || !formation.type.trim()) itemProblems.push("Не указан тип формации.");
      if (typeof formation.observations !== "string" || formation.observations.trim().length < 12) {
        itemProblems.push("Нет конкретного наблюдаемого объяснения.");
      }
      const type = String(formation.type || "").toLowerCase();
      if (type.includes("repeated") || type.includes("approach") || type.includes("подход")) {
        const visits = Array.isArray(formation.visits) ? formation.visits : [];
        if (visits.length < 2) itemProblems.push("Для повторных подходов не указаны минимум два отдельных визита (visits).");
        for (const visit of visits) {
          const a = Number(visit.start_candle), b = Number(visit.end_candle);
          if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < a || b > cropCandles.length) {
            itemProblems.push("Диапазон одного из подходов невалиден.");
            break;
          }
        }
      }
      if (type.includes("false") || type.includes("ложн")) {
        const evidence = formation.evidence || {};
        if (![evidence.prior_boundary, evidence.excursion_beyond, evidence.return_inside].every(v => typeof v === "string" && v.trim())) {
          itemProblems.push("Ложный пробой не доказан: нужны граница до пробоя, выход за неё и возврат внутрь.");
        }
      }
      if (type.includes("retest") || type.includes("ретест")) {
        const evidence = formation.evidence || {};
        if (![evidence.prior_level_event, evidence.return_approach, evidence.approach_side].every(v => typeof v === "string" && v.trim())) {
          itemProblems.push("Ретест не доказан: нужны предыдущее событие у уровня, повторный подход и сторона подхода.");
        }
      }
      if (type.includes("stepwise") || type.includes("ступен")) {
        const legs = Array.isArray(formation.legs) ? formation.legs : [];
        if (legs.length < 2) itemProblems.push("Для ступенчатого движения нужны минимум две отдельные ноги с паузой/откатом между ними.");
      }
      if (itemProblems.length) problems.push("Формация " + (formationIndex + 1) + ": " + itemProblems.join(" "));
      const validRange = Number.isInteger(first) && Number.isInteger(last) && first >= 1 && last >= first && last <= cropCandles.length;
      return {
        ...formation,
        ...(validRange ? {
          start_candle: first,
          end_candle: last,
          start_time: formatTimestamp(cropCandles[first - 1].time),
          end_time: formatTimestamp(cropCandles[last - 1].time),
          candle_count: last - first + 1
        } : {}),
        verification_status: itemProblems.length ? "needs_review" : "verified",
        verification_problems: itemProblems
      };
    });

    for (const check of analysis.category_checks) {
      if (check.status === "detected" && !analysis.formations.some(f =>
        String(f.type || "").toLowerCase().includes(String(check.category).toLowerCase().split(" ")[0]))) {
        problems.push("Категория «" + check.category + "» отмечена detected, но соответствующая формация не найдена.");
      }
    }
    return { ok: problems.length === 0, problems, analysis };
  }

  function renderVisualFindings(overviewPng, overview, detailedResults, zoomImages, zoomCandlesMeta) {
    const root = byId("ollamaVisionFindings");
    if (!root) return;
    root.replaceChildren();
    const make = (tag, className, text) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    };
    const overviewCard = make("section", "ollama-finding-card");
    overviewCard.appendChild(make("h3", "", "Общий график · участки, выбранные на первом этапе"));
    const overviewFrame = make("div", "ollama-finding-image-frame");
    const overviewImg = make("img");
    overviewImg.src = overviewPng;
    overviewImg.alt = "Общий график с выбранными Ollama участками";
    overviewFrame.appendChild(overviewImg);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 1000 400");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.classList.add("ollama-finding-overlay");
    (Array.isArray(overview?.candidate_windows) ? overview.candidate_windows : []).slice(0, 6).forEach((w, i) => {
      const x = Math.max(0, Math.min(1000, Number(w.start_x)));
      const right = Math.max(x, Math.min(1000, Number(w.end_x)));
      if (!Number.isFinite(x) || !Number.isFinite(right)) return;
      const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      rect.setAttribute("x", String(x));
      rect.setAttribute("y", "4");
      rect.setAttribute("width", String(Math.max(2, right - x)));
      rect.setAttribute("height", "392");
      rect.setAttribute("fill", "rgba(240,185,11,0.10)");
      rect.setAttribute("stroke", "#d49b00");
      rect.setAttribute("stroke-width", "2");
      svg.appendChild(rect);
      const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
      label.setAttribute("x", String(Math.min(x + 5, 920)));
      label.setAttribute("y", "22");
      label.setAttribute("font-size", "15");
      label.setAttribute("font-weight", "bold");
      label.setAttribute("fill", "#8a5a00");
      label.textContent = String(i + 1);
      svg.appendChild(label);
    });
    overviewFrame.appendChild(svg);
    overviewCard.appendChild(overviewFrame);
    root.appendChild(overviewCard);

    detailedResults.forEach((entry, index) => {
      const card = make("section", "ollama-finding-card");
      card.appendChild(make("h3", "", "Участок " + (index + 1) + " · " + (entry.candidate || "без названия")));
      if (entry.error || !entry.analysis) {
        card.appendChild(make("p", "ollama-finding-warning", "Участок не обработан: " + (entry.error || "нет анализа")));
        root.appendChild(card);
        return;
      }
      const imageFrame = make("div", "ollama-finding-image-frame");
      const img = make("img");
      img.src = "data:image/png;base64," + (zoomImages[index] || "");
      img.alt = "Увеличенный график участка " + (index + 1);
      imageFrame.appendChild(img);
      const overlay = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      overlay.setAttribute("viewBox", "0 0 1000 400");
      overlay.setAttribute("preserveAspectRatio", "none");
      overlay.classList.add("ollama-finding-overlay");
      (entry.analysis.formations || []).forEach((formation, fIndex) => {
        const a = Number(formation.start_candle), b = Number(formation.end_candle);
        const count = zoomCandlesMeta[index]?.length || 1;
        if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < a || b > count) return;
        const x = 38 + ((a - 1) / count) * 910;
        const width = Math.max(4, ((b - a + 1) / count) * 910);
        const verified = formation.verification_status === "verified";
        const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        rect.setAttribute("x", String(x));
        rect.setAttribute("y", "4");
        rect.setAttribute("width", String(Math.min(width, 958 - x)));
        rect.setAttribute("height", "392");
        rect.setAttribute("fill", verified ? "rgba(14,203,129,0.13)" : "rgba(240,185,11,0.14)");
        rect.setAttribute("stroke", verified ? "#0a9f68" : "#c58b00");
        rect.setAttribute("stroke-width", "2");
        rect.setAttribute("stroke-dasharray", verified ? "none" : "7 4");
        overlay.appendChild(rect);
        const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
        label.setAttribute("x", String(Math.min(x + 4, 900)));
        label.setAttribute("y", String(20 + (fIndex % 5) * 17));
        label.setAttribute("font-size", "13");
        label.setAttribute("font-weight", "bold");
        label.setAttribute("fill", verified ? "#08764f" : "#8a5a00");
        label.textContent = String(fIndex + 1);
        overlay.appendChild(label);
      });
      imageFrame.appendChild(overlay);
      card.appendChild(imageFrame);
      (entry.analysis.formations || []).forEach((formation, fIndex) => {
        const statusText = formation.verification_status === "verified" ? "Проверка структуры пройдена" : "Требует проверки";
        const detail = make("div", "ollama-finding-detail");
        detail.appendChild(make("strong", "", (fIndex + 1) + ". " + (formation.type || "Формация") + " · " + statusText));
        detail.appendChild(make("p", "", "Свечи " + (formation.start_candle ?? "?") + "–" + (formation.end_candle ?? "?") +
          (formation.start_time ? " · " + formation.start_time + " — " + formation.end_time : "")));
        detail.appendChild(make("p", "", formation.observations || "Модель не дала описания."));
        if (formation.verification_problems?.length) detail.appendChild(make("p", "ollama-finding-warning", formation.verification_problems.join(" ")));
        card.appendChild(detail);
      });
      if (!entry.analysis.formations?.length) card.appendChild(make("p", "ollama-finding-muted", "Модель не обнаружила формаций в этом участке."));
      root.appendChild(card);
    });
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
      archiveSessionId = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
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
            ", локальные свечи 1–" + zoomCandles.length +
            ", временные границы " + formatCandleTime(zoomCandles[0]) + " — " +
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
        const detailPrompt = "Crop candle count: " + zoomCandlesMeta[index].length + ". Candidate window: " + zoomLabels[index] + ". " + "STAGE 2: inspect ONLY this enlarged crop. Use LOCAL candle indexes only: first visible candle = 1, last visible candle = the crop candle count stated above. Never use indexes from the full chart or overview. Describe visible structures only. No forecasts, trading advice, direction predictions, or confidence scores. Do not force the candidate category: confirm it only when defining visual evidence is present; otherwise mark not_detected or insufficient_data. Check categories independently. TREND: sustained sequence of higher highs/higher lows or lower highs/lower lows, or a clearly sustained directional path; distinguish a trend from one impulse leg. IMPULSE: one clearly directional, relatively fast price leg compared with nearby candles; mark only the leg, not the surrounding trend. STEPWISE MOVEMENT: at least two distinct directional legs in the same general progression, separated by visible pullbacks or pauses; one impulse plus its immediate pause is insufficient. REPEATED APPROACHES: at least two independent visits to the SAME approximate horizontal price band; each visit must be separated by a visible departure. Count visits, not candles. State the local candle range of each visit. CONSOLIDATION NEAR A LEVEL: multiple candles remain in a bounded narrow area and show repeated reactions near the same boundary; a few small candles alone are insufficient. RANGE/ACCUMULATION: repeated oscillation between identifiable upper and lower boundaries; do not call every sideways pause accumulation. FALSE BREAKOUT: identify the pre-existing boundary, excursion beyond it, and return inside; without all three, do not detect. RETEST: identify a prior break or departure from a level, then a later approach to that same level from the opposite side; a generic pullback is not a retest. Do not confuse false breakout with retest. Separate different structures into separate entries; do not label one structure with several synonyms. For every detected formation give exact local start_candle and end_candle, approximate price level/bounds if readable, and one concise evidence sentence referring to visible candle behavior. Repeated approaches must include approach_count and distinct visit ranges in observations; other types set approach_count null. Impulse and stepwise movement may include leg_count; otherwise leg_count null. Do not invent price values; use null if unreadable. Every detected category must have at least one matching formation entry. If evidence is insufficient, do not fabricate a formation. Return JSON only: window, observations (max 5 concise factual items), category_checks (category, status exactly detected/not_detected/insufficient_data, reason), formations (type, start_candle, end_candle, price_level_or_bounds, approach_count, leg_count, observations), unclear_observations. No time_span, no global candle indexes, no dates/times in formation positions.";
        try {
          let detailText = "";
          let lastDetailError = null;
          for (let attempt = 1; attempt <= 3; attempt++) {
            try {
              const detailResponse = await fetch("/api/ollama", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  model: MODEL, stream: false, format: "json",
                  options: { temperature: 0, num_predict: 1200, num_ctx: 12288 },
                  messages: [{ role: "user", content: detailPrompt, images: [zoomImages[index]] }]
                })
              });
              const detailData = await detailResponse.json().catch(() => ({}));
              if (!detailResponse.ok) throw new Error([detailData.error, detailData.detail].filter(Boolean).join(" | ") || ("Detail HTTP " + detailResponse.status));
              detailText = detailData.message?.content || detailData.response || "";
              if (!detailText) throw new Error("Пустой ответ Ollama.");
              break;
            } catch (error) {
              lastDetailError = error;
              if (attempt < 3) await new Promise(resolve => setTimeout(resolve, attempt * 1500));
            }
          }
          if (!detailText) throw lastDetailError || new Error("Пустой ответ Ollama после трёх попыток.");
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
              // Strictly accept crop-local candle indexes only; never guess or remap global indexes.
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
