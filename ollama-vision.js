(() => {
  "use strict";

  const MODEL = "qwen3-vl:4b-instruct";
  const TIMEFRAME = "1h";
  const TARGET_CANDLES = 1000;
  const sent = new Set();
  let busy = false;
  const queue = [];
  let lastImageUrl = null;

  const byId = (id) => document.getElementById(id);
  const status = byId("ollamaVisionStatus");
  const meta = byId("ollamaVisionMeta");
  const preview = byId("ollamaVisionPreview");
  const result = byId("ollamaVisionResult");
  const promptView = byId("ollamaVisionPrompt");
  const openImage = byId("ollamaVisionOpenImage");
  const modelBadge = byId("ollamaVisionModel");

  window.testOllamaVision = (symbol, model) => {
    const normalized = String(symbol || "ADAUSDT").trim().toUpperCase();
    if (!/^[A-Z0-9]{3,30}$/.test(normalized)) throw new Error("Некорректный символ.");
    const selectedModel = model || MODEL;
    if (!["qwen3-vl:4b-instruct", "qwen3-vl:8b", "lfm3-vl:2b", "gemma3:4b", "mzfshark/axodus-trading-gemma3-4b-v2"].includes(selectedModel)) {
      throw new Error("Поддерживаются qwen3-vl:4b-instruct, qwen3-vl:8b, lfm3-vl:2b, gemma3:4b и mzfshark/axodus-trading-gemma3-4b-v2.");
    }
    window.dispatchEvent(new CustomEvent("cryptochart:ollama-confirmed-entry", {
      detail: { symbol: normalized, model: selectedModel, quickVisionTest: true, signalTime: "quick-test-" + Date.now(), candles: [] }
    }));
  };

  async function retryFetch(input, init) {
    let lastError;
    let requestInit = init;
    let repeatRecoveryUsed = false;
    const maxAttempts = 5;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const response = await fetch(input, requestInit);
        if (![429, 500, 502, 503, 504].includes(response.status) || attempt === maxAttempts) return response;
        const detail = await response.clone().text().catch(() => "");
        lastError = new Error("HTTP " + response.status + (detail ? ": " + detail.slice(0, 240) : ""));
        if (/prediction aborted|token repeat limit reached/i.test(detail)) {
          // llama.cpp can abort a generation when it detects a repeated-token loop.
          // Retry that request once with stronger anti-repetition settings instead
          // of allowing later analysis stages to continue with an empty response.
          if (!repeatRecoveryUsed && typeof requestInit?.body === "string") {
            try {
              const payload = JSON.parse(requestInit.body);
              payload.options = {
                ...(payload.options || {}),
                temperature: Math.max(0.15, Number(payload.options?.temperature) || 0),
                repeat_penalty: 1.2,
                repeat_last_n: 128
              };
              requestInit = { ...requestInit, body: JSON.stringify(payload) };
              repeatRecoveryUsed = true;
              console.warn("[CryptoChart Ollama] token repetition detected; retrying once with stronger repetition penalty.");
              continue;
            } catch (parseError) {
              console.warn("[CryptoChart Ollama] could not prepare repetition-recovery request:", parseError);
            }
          }
          throw new Error("Ollama остановила генерацию из-за повторяющихся токенов. Выполнена одна повторная попытка с усиленным repeat_penalty; проверьте модель или сократите запрос, если ошибка повторится.");
        }
        console.warn("[CryptoChart Ollama] retryable HTTP response", attempt + "/" + maxAttempts, lastError.message);
      } catch (error) {
        if (/повторяющихся токенов/.test(error.message)) throw error;
        lastError = error;
        console.warn("[CryptoChart Ollama] connection attempt " + attempt + "/" + maxAttempts + " failed:", error);
      }
      if (attempt < maxAttempts) await new Promise(resolve => setTimeout(resolve, 5000 * attempt));
    }
    throw new Error("Ollama connection failed after " + maxAttempts + " attempts: " + (lastError?.message || String(lastError)));
  }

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

  function formatUtcChartTime(time) {
    const timestamp = typeof time === "number"
      ? time
      : time && typeof time === "object" && "year" in time
        ? Date.UTC(time.year, time.month - 1, time.day) / 1000
        : NaN;
    if (!Number.isFinite(timestamp)) return "";
    const date = new Date(timestamp * 1000);
    const pad = value => String(value).padStart(2, "0");
    return date.getUTCFullYear() + "-" + pad(date.getUTCMonth() + 1) + "-" +
      pad(date.getUTCDate()) + " " + pad(date.getUTCHours()) + ":" + pad(date.getUTCMinutes()) + " UTC";
  }

  function validateVisionEvidence(taskKey, text, candles, responseData = {}, expectedLevel = null, expectedSide = null) {
    const completionIssues = responseData.done_reason === "length" ? ["Ответ оборван по лимиту токенов (done_reason=length); результат неполный и не может быть подтверждён."] : [];
    const issues = completionIssues.slice();
    const timePattern = /(?:UTC\s*)?\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?:\s*UTC)?/g;
    const normalizeTime = value => {
      const clean = value.replace(/\s+/g, " ").trim().replace(/^UTC\s*/, "").replace(/\s*UTC$/, "");
      return clean + " UTC";
    };
    const toTime = value => Date.parse(normalizeTime(value).replace(" UTC", "Z").replace(" ", "T"));
    const candleByTime = new Map(candles.map(c => [formatUtcChartTime(c.time), c]));
    const exactTimes = [...new Set((text.match(timePattern) || []).map(normalizeTime))];
    for (const value of exactTimes) {
      if (!candleByTime.has(value)) issues.push("Время " + value + " отсутствует среди свечей карты OHLC.");
    }
    if (taskKey === "false-breakouts") {
      const candidateBlocks = text.split(/(?=^\s*(?:#\s*\d+|Кандидат\s*\d+|Ложный пробой\s*\d+)\s*[;:.)-]?)/im).filter(x => /^\s*(?:#\s*\d+|Кандидат\s*\d+|Ложный пробой\s*\d+)/im.test(x));
      if (!candidateBlocks.length && !/подтверждённых ложных пробоев не обнаружено/i.test(text)) {
        issues.push("Ответ не содержит распознаваемых кандидатов или явного сообщения об отсутствии пробоев.");
      }
      candidateBlocks.forEach((block, i) => {
        const dates = [...new Set((block.match(timePattern) || []).map(normalizeTime))];
        const prices = (block.match(/\b0?\.\d{1,10}\b/g) || []).map(Number).filter(Number.isFinite);
        if (dates.length < 3) {
          issues.push("Ложный пробой " + (i + 1) + ": не указаны три отдельные временные точки — выход, возврат и подтверждение. Такой кандидат не подтверждён.");
        } else {
          const t = dates.map(toTime);
          if (!(t[0] < t[1] && t[1] < t[2])) issues.push("Ложный пробой " + (i + 1) + ": нарушен порядок выхода, возврата и подтверждения.");
        }
        if (prices.length < 2) issues.push("Ложный пробой " + (i + 1) + ": не указаны обе границы ценовой зоны.");
        if (dates.length >= 3 && prices.length >= 2) {
          const zoneLow = Math.min(prices[0], prices[1]), zoneHigh = Math.max(prices[0], prices[1]);
          const startTime = toTime(dates[0]), returnTime = toTime(dates[1]);
          const attemptCandles = candles.filter(c => c.time * 1000 >= startTime && c.time * 1000 <= returnTime);
          if (!attemptCandles.some(c => c.high > zoneHigh || c.low < zoneLow)) issues.push("Ложный пробой " + (i + 1) + ": OHLC не подтверждает выход за указанную зону.");
          const returnCandle = candleByTime.get(dates[1]);
          if (returnCandle && returnCandle.close >= zoneLow && returnCandle.close <= zoneHigh) issues.push("Ложный пробой " + (i + 1) + ": закрытие свечи возврата осталось внутри зоны.");
        }
      });
    } else if (taskKey === "repeated-approaches") {
      const levelMatch = text.match(/(?:УРОВЕНЬ|ЦЕНА УРОВНЯ)\s*:\s*([0-9]+(?:[.,][0-9]+)?)/i);
      const sideMatch = text.match(/(?:ТИП ЗОНЫ|СТОРОНА)\s*:\s*(сопротивлени[ея]|поддержк[аи])/i);
      if (!levelMatch) issues.push("Не указан один числовой уровень в поле УРОВЕНЬ.");
      if (!sideMatch) issues.push("Не указана сторона единственного уровня.");
      const level = levelMatch ? Number(levelMatch[1].replace(",", ".")) : NaN;
      const side = sideMatch ? (sideMatch[1].toLowerCase().startsWith("сопротив") ? "resistance" : "support") : null;
      if (!(level > 0)) issues.push("Цена уровня некорректна.");
      const allLevelFields = [...text.matchAll(/(?:УРОВЕНЬ|ЦЕНА УРОВНЯ)\\s*:/gi)];
      if (allLevelFields.length !== 1) issues.push("В фазе B должен присутствовать ровно один уровень.");
      if (Number.isFinite(expectedLevel) && Number.isFinite(level) && Math.abs(level - expectedLevel) > Math.max(1e-12, Math.abs(expectedLevel) * 1e-8)) {
        issues.push("Модель изменила уровень, выбранный в фазе A.");
      }
      if (expectedSide && side && side !== expectedSide) issues.push("Модель изменила тип зоны, выбранный в фазе A.");
      const visitPattern = /ВИЗИТ\s*(\d+)\s*:\s*((?:UTC\s*)?\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?:\s*UTC)?)/gi;
      const retreatPattern = /ОТХОД\s*(\d+)\s*:\s*((?:UTC\s*)?\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?:\s*UTC)?)\s*;\s*ЭКСТРЕМУМ\s*:\s*([0-9]+(?:[.,][0-9]+)?)\s*;\s*БЛИЖАЙШИЙ\s*ВИЗИТ\s*:\s*(\d+)\s*;\s*ПРИЗНАК\s*:\s*([БВ])/gi;
      const visits = [...text.matchAll(visitPattern)].map(m => ({number:Number(m[1]),time:normalizeTime(m[2])}));
      const retreats = [...text.matchAll(retreatPattern)].map(m => ({number:Number(m[1]),time:normalizeTime(m[2]),extreme:Number(m[3].replace(",", ".")),nextVisit:Number(m[4])}));
      if (visits.length < 2) issues.push("Не представлены минимум два визита к одному уровню.");
      if (visits.some((v,i) => v.number !== i+1)) issues.push("Нумерация визитов должна идти подряд.");
      if (retreats.length !== Math.max(0,visits.length-1)) issues.push("Между каждой парой соседних визитов должен быть один отход.");
      for (const visit of visits) {
        const candle=candleByTime.get(visit.time);
        if (!candle) { issues.push("Визит "+visit.number+": время отсутствует в OHLC."); continue; }
        if (side==="resistance" && candle.high < level) issues.push("Визит "+visit.number+": High свечи ниже сопротивления.");
        if (side==="support" && candle.low > level) issues.push("Визит "+visit.number+": Low свечи выше поддержки.");
      }
      for (let i=0;i<retreats.length;i++) {
        const retreat=retreats[i], from=visits[i], to=visits[i+1];
        if (!from || !to || retreat.number!==i+1 || retreat.nextVisit!==i+2) { issues.push("Отход "+(i+1)+": неверная связь с соседними визитами."); continue; }
        if (!(toTime(from.time)<toTime(retreat.time) && toTime(retreat.time)<toTime(to.time))) issues.push("Отход "+(i+1)+": нарушена последовательность визит → отход → визит.");
        const candle=candleByTime.get(retreat.time);
        if (!candle) { issues.push("Отход "+(i+1)+": время экстремума отсутствует в OHLC."); continue; }
        if (retreat.extreme<candle.low-1e-10 || retreat.extreme>candle.high+1e-10) issues.push("Отход "+(i+1)+": экстремум не совпадает с диапазоном High/Low свечи.");
        const pct=side==="resistance" ? (level-retreat.extreme)/level*100 : (retreat.extreme-level)/level*100;
        // Фактическая дистанция остаётся диагностикой, но не является порогом нового визита.
        if (side==="resistance" && retreat.extreme>=level) issues.push("Отход "+(i+1)+": экстремум не ниже сопротивления.");
        if (side==="support" && retreat.extreme<=level) issues.push("Отход "+(i+1)+": экстремум не выше поддержки.");
        const a=candleByTime.get(from.time), b=candleByTime.get(to.time);
        if (a && b && !(candles.indexOf(a)<candles.indexOf(candle) && candles.indexOf(candle)<candles.indexOf(b))) issues.push("Отход "+(i+1)+": нарушен порядок свечей в OHLC.");
      }
    } else if (taskKey === "consolidations") {
      const ranges = [...text.matchAll(/верхн(?:яя|ий)\s+границ[аы]\s+(?:диапазона)?\s*:?\s*([0-9.]+)[^\n]*?нижн(?:яя|ий)\s+границ[аы]\s+(?:диапазона)?\s*:?\s*([0-9.]+)/gi)];
      const candidateBlocks = text.split(/(?=^\s*\d+[.)])/m).filter(x => /дата-время|верхн(?:яя|ий) границ/i.test(x));
      if (!candidateBlocks.length) issues.push("Не удалось выделить отдельные участки проторговки.");
      candidateBlocks.forEach((block, i) => {
        const dates = [...new Set((block.match(timePattern) || []).map(normalizeTime))];
        if (dates.length < 2) {
          issues.push("Проторговка " + (i + 1) + ": не указаны начало и конец участка.");
          return;
        }
        const durationHours = (toTime(dates[dates.length - 1]) - toTime(dates[0])) / 3600000;
        if (!(durationHours >= 2)) issues.push("Проторговка " + (i + 1) + ": участок короче трёх часовых свечей; одной или двух свечей недостаточно для подтверждения группы.");
        const range = block.match(/верхн(?:яя|ий)\s+границ[аы]\s+(?:диапазона)?\s*:?\s*([0-9.]+)[^\n]*?нижн(?:яя|ий)\s+границ[аы]\s+(?:диапазона)?\s*:?\s*([0-9.]+)/i);
        if (!range || !(Number(range[1]) > Number(range[2]) && Number(range[2]) > 0)) {
          issues.push("Проторговка " + (i + 1) + ": верхняя и нижняя границы диапазона не заданы корректно.");
        }
      });
    }
    return {
      taskKey,
      checkedTimestamps: exactTimes.length,
      issues,
      passed: issues.length === 0,
      note: "passed означает только прохождение формальных проверок. Визуальная формация этим не доказывается."
    };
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
      localization: { timeFormatter: formatUtcChartTime },
      timeScale: {
        visible: true,
        borderColor: "#aaaaaa",
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 3,
        tickMarkFormatter: time => formatUtcChartTime(time)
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
    return { host, chart, series, width, height };
  }

  async function loadVisionHistory(symbol, fallbackCandles, requestedLimit = TARGET_CANDLES) {
    const query = "/api/binance/fapi/v1/klines?symbol=" +
      encodeURIComponent(symbol) + "&interval=1h&limit=" + Math.min(requestedLimit + 1, 1500);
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
    if (candles.length >= 30) return candles.slice(-requestedLimit);
    if (Array.isArray(fallbackCandles) && fallbackCandles.length >= 30) {
      return fallbackCandles.slice(-requestedLimit);
    }
    throw new Error("Недостаточно закрытых часовых свечей: " + candles.length);
  }

  async function loadVisualReferences(symbol, quickTest = false) {
    try {
      const response = await fetch("/api/ollama/references", { cache: "no-store" });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const data = await response.json();
      if (!data.ok || !Array.isArray(data.files)) throw new Error("Некорректный список эталонов.");
      const validFiles = data.files
        .filter(file => typeof file.base64 === "string" && file.base64.length && typeof file.name === "string");
      // Use only the matching ticker's reference. Sending the entire reference library
      // overwhelms the small local vision model's context window.
      const symbolPrefix = String(symbol || "").toUpperCase() + "_";
      const matching = validFiles.filter(file => file.name.toUpperCase().startsWith(symbolPrefix));
      return matching.slice(0, quickTest ? 1 : 1);
    } catch (error) {
      console.warn("[CryptoChart Ollama] Не удалось загрузить визуальные эталоны:", error);
      return [];
    }
  }

  // Qwen receives the methodology as a true system message. Gemma keeps its
  // existing prompt path so the historical reference behavior remains comparable.
  const QWEN_MODELS = new Set(["qwen3-vl:4b-instruct", "qwen3-vl:8b"]);
  const QWEN_SYSTEM_INSTRUCTIONS = [
    "Ты — визуальный аналитик CryptoChart. Твоя задача — объективно читать свечной график и применять правила ниже. Не давай торговых рекомендаций и не выдумывай наблюдения.",
    "МЕТОДИКА CRYPTOCHART — ОБЯЗАТЕЛЬНЫЕ ПРАВИЛА",
    "1. Структура и уровни: сначала оцени структуру движения, изломы, импульсы, откаты и боковые участки. Горизонтальное сопротивление ищи по структурному излому/реакции цены и продолжай область влево к предыдущей нисходящей структуре; поддержку определяй зеркально. Не подменяй структурный уровень ближайшим случайным максимумом или минимумом. Учитывай хвосты свечей и допустимую ширину области. Не назначай уровень только потому, что несколько экстремумов визуально близки.",
    "2. Независимые визиты — СТРОГИЙ АЛГОРИТМ: сначала зафиксируй одну горизонтальную область. Сгруппируй соседние свечи, взаимодействующие с областью, в один непрерывный эпизод — один визит. Фитили, проколы, повторные касания и колебания до самостоятельного ухода не создают новый визит. Следующий визит возможен только после (Б) самостоятельного движения от области с разворотом и возвращением ИЛИ (В) отдельной локальной структуры между визитами с последующим возвращением. Для сопротивления отход вниз подтверждается минимумом Low между визитами; для поддержки отход вверх — максимумом High. Б и В альтернативны. Не вводи фиксированный процент или обязательное число свечей. Не считай подходы только по количеству касаний.",
    "3. Ложные пробои: попытка начинается при выходе за границу уровня и продолжается до возврата на исходную сторону. Несколько свечей за границей до возврата — одна попытка. Простой ложный пробой — одна самостоятельная попытка, возврат на исходную сторону и последующее подтверждение движения от уровня. Сложный — минимум две самостоятельные попытки в рамках одного незавершённого события: между ними возвраты есть, но подтверждения движения от уровня ещё нет; после последней попытки происходит возврат и подтверждение. Если первое событие уже получило подтверждение, более поздняя попытка — новое отдельное событие, а не часть сложного.",
    "4. Возврат и подтверждение — разные факты. Подтверждением может быть уверенное движение от уровня или сильная импульсная свеча в сторону возврата. Проторговка после возврата необязательна. Без подтверждения помечай состояние как ожидающее, не называй ложный пробой завершённым.",
    "5. Симметрия: сопротивление пробивается вверх и возврат происходит вниз; поддержка пробивается вниз и возврат происходит вверх. BTC — контекст, а не обязательный фильтр фазы актива. Не используй отменённое правило 2%. Актив выбирает пользователь.",
    "6. Доказательность: анализируй только видимые свечи и предоставленные OHLC/координаты. Не придумывай цены, время, число свечей, экстремумы, подходы, уровни или подтверждения. Разделяй визуальную оценку и точные OHLC-факты. Если нельзя надёжно определить — пиши «недостаточно данных». Не выдавай предположение за факт.",
    "7. Эталоны Gemma: используй приложенные исторические эталонные изображения как примеры того, как пользователь различает структуру, уровни, повторные визиты, проторговку и ложные пробои. Эталоны не являются взаимоисключающими классами; один график может показывать несколько явлений. Не копируй с эталонов цены, даты, число свечей или события на текущий график. Название файла само по себе не является доказательством.",
    "8. Анализ: сначала обзор всего графика, затем детальный разбор выбранных участков. Для каждого вывода укажи наблюдаемые признаки и локальные номера свечей, если их можно установить. Не прогнозируй и не добавляй общие рассуждения. Отвечай по-русски."
  ].join("\\n");
  const withQwenSystem = (messages, selectedModel) =>
    QWEN_MODELS.has(selectedModel)
      ? [{ role: "system", content: QWEN_SYSTEM_INSTRUCTIONS }, ...messages]
      : messages;

  function buildVisionImages(targetImage, references, selectedModel) {
    // Qwen must inspect only the current clean chart. Reference images can
    // contaminate price/level recognition by making it copy annotations.
    if (QWEN_MODELS.has(selectedModel)) return [targetImage];
    // Preserve the historical Gemma reference set and keep the current chart last.
    return [...references.map(file => file.base64), targetImage];
  }

  function normalizeAndValidateAnalysis(analysis, cropCandles, sourceWindow) {
    const problems = [];
    if (!analysis || typeof analysis !== "object" || Array.isArray(analysis)) {
      return { ok: false, problems: ["Ответ второго этапа не является JSON-объектом."], analysis: null };
    }
    // Preserve nested Qwen horizontal regions as unverified candidates.
    const nestedRegions = analysis.observations && !Array.isArray(analysis.observations) && Array.isArray(analysis.observations.horizontal_regions)
      ? analysis.observations.horizontal_regions : [];
    const nestedNotes = analysis.observations && !Array.isArray(analysis.observations) && Array.isArray(analysis.observations.unclear_observations)
      ? analysis.observations.unclear_observations : [];
    if (nestedRegions.length) {
      analysis.level_candidates = [
        ...(Array.isArray(analysis.level_candidates) ? analysis.level_candidates : []),
        ...nestedRegions.map(region => ({
          description: String(region?.description || ""),
          price_range: region?.price_range ?? region?.price_band ?? null,
          start_candle: Number.isInteger(region?.start_candle) ? region.start_candle : null,
          end_candle: Number.isInteger(region?.end_candle) ? region.end_candle : null,
          verification_status: "unverified",
          source: "Qwen observations.horizontal_regions"
        }))
      ];
    }
    if (nestedNotes.length) {
      analysis.unclear_observations = [
        ...(Array.isArray(analysis.unclear_observations) ? analysis.unclear_observations : []),
        ...nestedNotes.map(String)
      ];
    }
    if (!Array.isArray(analysis.observations)) {
      if (typeof analysis.observations === "string" && analysis.observations.trim()) {
        analysis.observations = [analysis.observations.trim()];
      } else if (nestedRegions.length) {
        analysis.observations = nestedRegions.map(region => String(region?.description || "Кандидат горизонтального уровня без точных координат свечей."));
      } else {
        analysis.observations = [];
      }
    }
    // Qwen sometimes returns category_checks as a key/value object instead of the requested array.
    if (analysis.category_checks && !Array.isArray(analysis.category_checks) && typeof analysis.category_checks === "object") {
      analysis.category_checks = Object.entries(analysis.category_checks).map(([category, value]) => {
        if (value && typeof value === "object") return { category, ...value };
        return { category, status: String(value).toLowerCase().replace(/[ -]+/g, "_") };
      });
    }
    if (!Array.isArray(analysis.category_checks)) problems.push("Нет category_checks в поддерживаемом формате.");
    if (!Array.isArray(analysis.formations)) {
      if (analysis.formations && typeof analysis.formations === "object") analysis.formations = Object.values(analysis.formations);
      else analysis.formations = [];
    }
    if (!Array.isArray(analysis.line_annotations)) analysis.line_annotations = [];
    const unverifiedLineCandidates = Array.isArray(analysis.level_candidates) ? analysis.level_candidates.slice() : [];
    analysis.line_annotations = analysis.line_annotations.flatMap((line, index) => {
      const rawPrice = line?.price ?? line?.price_level;
      const price = rawPrice == null || rawPrice === "" ? NaN : Number(rawPrice);
      const first = line?.start_candle == null ? NaN : Number(line.start_candle);
      const last = line?.end_candle == null ? NaN : Number(line.end_candle);
      const valid = line && Number.isFinite(price) && price > 0 &&
        Number.isInteger(first) && Number.isInteger(last) && first >= 1 && last >= first && last <= cropCandles.length;
      if (!valid) {
        unverifiedLineCandidates.push({
          price_level: line?.price_level ?? line?.price ?? null,
          evidence: typeof line?.evidence === "string" ? line.evidence : "",
          reason: "Не указаны проверяемые локальные номера свечей или цена."
        });
        return [];
      }
      return [{ ...line, type: "horizontal_level", price, start_candle: first, end_candle: last, verification_status: "verified" }];
    });
    if (unverifiedLineCandidates.length) {
      analysis.unclear_observations = Array.isArray(analysis.unclear_observations) ? analysis.unclear_observations : [];
      analysis.unclear_observations.push(...unverifiedLineCandidates.map(item =>
        "Непроверенный кандидат уровня " + (item.price_level ?? "без цены") + ": " + item.reason
      ));
    }
    if (problems.length) return { ok: false, problems, analysis };

    const statusAliases = {
      detected: "detected", found: "detected", present: "detected", true: "detected",
      exactly_detected: "detected", "exactly detected": "detected", "clearly detected": "detected",
      not_detected: "not_detected", "not detected": "not_detected", "not_found": "not_detected",
      "not found": "not_detected", absent: "not_detected", false: "not_detected",
      insufficient_data: "insufficient_data", insufficient: "insufficient_data",
      unclear: "insufficient_data", uncertain: "insufficient_data", unknown: "insufficient_data"
    };
    analysis.category_checks = analysis.category_checks.map(check => {
      if (typeof check === "string") {
        const match = check.match(/^(.+?)\s*[:=]\s*(detected|not_detected|insufficient_data)$/i);
        if (match) check = { category: match[1].trim(), status: match[2].toLowerCase() };
      }
      if (check && typeof check === "object") {
        const rawValue = check.status ?? check.result ?? check.detected;
        const rawStatus = String(rawValue ?? "").toLowerCase().replace(/[ -]+/g, "_");
        const normalizedStatus = typeof rawValue === "boolean"
          ? (rawValue ? "detected" : "not_detected")
          : (statusAliases[rawStatus] || rawStatus);
        check = { ...check, status: normalizedStatus };
      }
      return check;
    });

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
      const evidence = typeof check.evidence === "string" ? check.evidence.trim() : "";
      if (check.status === "detected" && evidence.length < 12) {
        problems.push("Категория «" + check.category + "» помечена detected без содержательного evidence.");
        return { ...check, verification_status: "needs_evidence" };
      }
      return { ...check, evidence, verification_status: "valid" };
    });

    analysis.line_annotations = analysis.line_annotations.map(line => ({
      ...line,
      start_time: Number.isInteger(line.start_candle) && cropCandles[line.start_candle - 1] ? formatTimestamp(cropCandles[line.start_candle - 1].time) : null,
      end_time: Number.isInteger(line.end_candle) && cropCandles[line.end_candle - 1] ? formatTimestamp(cropCandles[line.end_candle - 1].time) : null
    }));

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
        const visitRanges = [];
        for (const visit of visits) {
          const a = Number(visit.start_candle), b = Number(visit.end_candle);
          if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < a || b > cropCandles.length) {
            itemProblems.push("Диапазон одного из подходов невалиден.");
            break;
          }
          if (typeof visit.price_band !== "string" || !visit.price_band.trim()) itemProblems.push("Для каждого подхода не указана общая ценовая область.");
          visitRanges.push([a, b]);
        }
        visitRanges.sort((a, b) => a[0] - b[0]);
        for (let i = 1; i < visitRanges.length; i++) {
          if (visitRanges[i][0] <= visitRanges[i - 1][1]) itemProblems.push("Подходы перекрываются: несколько свечей одной попытки могли быть посчитаны отдельно.");
        }
        if (Number(formation.approach_count) !== visits.length) itemProblems.push("approach_count не совпадает с количеством отдельных visits.");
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
        const legRanges = legs.map(leg => [Number(leg.start_candle), Number(leg.end_candle)]);
        if (legRanges.some(([a, b]) => !Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < a || b > cropCandles.length)) {
          itemProblems.push("У ступенчатого движения некорректные границы одной из ног.");
        }
        legRanges.sort((a, b) => a[0] - b[0]);
        for (let i = 1; i < legRanges.length; i++) if (legRanges[i][0] <= legRanges[i - 1][1]) itemProblems.push("Ноги ступенчатого движения перекрываются; разделяющая пауза не выделена.");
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
      const category = String(check.category).toLowerCase();
      const aliases = category.includes("trend") || category.includes("тренд") ? ["trend", "тренд"] :
        category.includes("approach") || category.includes("подход") ? ["approach", "подход", "касани"] :
        category.includes("consolidation") || category.includes("проторгов") ? ["consolidation", "проторгов", "консолидац"] :
        category.includes("impulse") || category.includes("импульс") ? ["impulse", "импульс"] :
        category.includes("false") || category.includes("ложн") ? ["false", "ложн"] :
        category.includes("retest") || category.includes("ретест") ? ["retest", "ретест"] :
        category.includes("stepwise") || category.includes("ступен") ? ["stepwise", "ступен"] :
        category.includes("range") || category.includes("диапазон") ? ["range", "диапазон"] : [category];
      if (check.status === "detected" && !analysis.formations.some(f => {
        const type = String(f.type || "").toLowerCase();
        return aliases.some(alias => type.includes(alias));
      })) {
        problems.push("Категория «" + check.category + "» отмечена detected, но соответствующая формация не найдена.");
      }
    }
    if (analysis.formations.length === 0 && analysis.observations.length === 0) {
      problems.push("Модель не описала ни одной наблюдаемой особенности графика; отсутствие формаций не подтверждено фактическими наблюдениями.");
    }
    if (analysis.observations.length > 8) analysis.observations = analysis.observations.slice(0, 8);
    return { ok: problems.length === 0, problems, analysis };
  }

  function renderVisualFindings(overviewPng, overview, detailedResults, zoomImages, zoomCandlesMeta, finalReview, totalCandles, fullCandles) {
    const root = byId("ollamaVisionFindings");
    if (!root) return;
    root.replaceChildren();
    const make = (tag, className, text) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    };
    const priceRange = list => {
      const values = (list || []).flatMap(c => [Number(c.low), Number(c.high)]).filter(Number.isFinite);
      return values.length ? { min: Math.min(...values), max: Math.max(...values) } : { min: 0, max: 1 };
    };
    const priceToY = (price, range) => {
      const span = Math.max(1e-12, range.max - range.min);
      return 8 + ((range.max - Number(price)) / span) * 365;
    };
    const addLevelLine = (svgNode, line, range, from, to, color) => {
      const price = Number(line.price);
      if (!Number.isFinite(price) || price <= 0) return;
      const x1 = Math.max(0, Math.min(1000, ((Number(from) - 1) / Math.max(1, totalCandles)) * 1000));
      const x2 = Math.max(x1 + 2, Math.min(1000, (Number(to) / Math.max(1, totalCandles)) * 1000));
      const y = priceToY(price, range);
      const el = document.createElementNS("http://www.w3.org/2000/svg", "line");
      el.setAttribute("x1", String(x1)); el.setAttribute("x2", String(x2));
      el.setAttribute("y1", String(y)); el.setAttribute("y2", String(y));
      el.setAttribute("stroke", color || "#d97706"); el.setAttribute("stroke-width", "2.4");
      el.setAttribute("stroke-dasharray", "8 4");
      svgNode.appendChild(el);
      const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
      label.setAttribute("x", String(Math.min(x1 + 4, 900)));
      label.setAttribute("y", String(Math.max(12, y - 5)));
      label.setAttribute("font-size", "12"); label.setAttribute("font-weight", "bold");
      label.setAttribute("fill", color || "#b45309");
      label.textContent = (line.label || "Уровень") + " · " + price;
      svgNode.appendChild(label);
    };
    const overviewCard = make("section", "ollama-finding-card");
    overviewCard.appendChild(make("h3", "", "Общий график · полное покрытие истории пятью перекрывающимися участками"));
    const overviewFrame = make("div", "ollama-finding-image-frame");
    const overviewImg = make("img");
    overviewImg.src = overviewPng;
    overviewImg.alt = "Общий график с выбранными Ollama участками";
    overviewFrame.appendChild(overviewImg);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 1000 400");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.classList.add("ollama-finding-overlay");
    detailedResults.forEach((entry, i) => {
      const x = ((Number(entry.source_from) - 1) / Math.max(1, totalCandles)) * 1000;
      const right = (Number(entry.source_to) / Math.max(1, totalCandles)) * 1000;
      if (!Number.isFinite(x) || !Number.isFinite(right)) return;
      const failed = entry.status === "not_processed";
      const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      rect.setAttribute("x", String(x));
      rect.setAttribute("y", "4");
      rect.setAttribute("width", String(Math.max(2, right - x)));
      rect.setAttribute("height", "392");
      rect.setAttribute("fill", failed ? "rgba(220,38,38,0.10)" : "rgba(240,185,11,0.08)");
      rect.setAttribute("stroke", failed ? "#dc2626" : "#d49b00");
      rect.setAttribute("stroke-width", "2");
      rect.setAttribute("stroke-dasharray", failed ? "7 4" : "none");
      svg.appendChild(rect);
      const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
      label.setAttribute("x", String(Math.min(x + 5, 920)));
      label.setAttribute("y", "22");
      label.setAttribute("font-size", "15");
      label.setAttribute("font-weight", "bold");
      label.setAttribute("fill", failed ? "#b91c1c" : "#8a5a00");
      label.textContent = String(i + 1);
      svg.appendChild(label);
    });
    (Array.isArray(finalReview?.formations) ? finalReview.formations : []).forEach((formation, i) => {
      const a = Number(formation.start_candle), b = Number(formation.end_candle);
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < a || b > totalCandles) return;
      const x = ((a - 1) / totalCandles) * 1000;
      const right = (b / totalCandles) * 1000;
      const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      rect.setAttribute("x", String(x));
      rect.setAttribute("y", "5");
      rect.setAttribute("width", String(Math.max(2, right - x)));
      rect.setAttribute("height", "390");
      rect.setAttribute("fill", "rgba(14,203,129,0.13)");
      rect.setAttribute("stroke", "#0a9f68");
      rect.setAttribute("stroke-width", "2");
      rect.setAttribute("stroke-dasharray", "5 3");
      svg.appendChild(rect);
      const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
      label.setAttribute("x", String(Math.min(x + 3, 930)));
      label.setAttribute("y", String(38 + (i % 5) * 15));
      label.setAttribute("font-size", "12");
      label.setAttribute("font-weight", "bold");
      label.setAttribute("fill", "#08764f");
      label.textContent = "F" + (i + 1);
      svg.appendChild(label);
    });
    const overviewRange = priceRange(fullCandles);
    const allLines = [
      ...(Array.isArray(finalReview?.line_annotations) ? finalReview.line_annotations : []),
      ...detailedResults.flatMap(entry => (entry.analysis?.line_annotations || []).map(line => ({
        ...line, start_candle: Number(entry.source_from) + Number(line.start_candle) - 1,
        end_candle: Number(entry.source_from) + Number(line.end_candle) - 1
      })))
    ];
    const uniqueLines = [];
    const lineKeys = new Set();
    allLines.forEach(line => {
      const key = [Number(line.price).toFixed(8), Number(line.start_candle), Number(line.end_candle)].join("|");
      if (lineKeys.has(key)) return;
      lineKeys.add(key); uniqueLines.push(line);
    });
    uniqueLines.forEach(line => addLevelLine(svg, line, overviewRange, line.start_candle, line.end_candle, "#d97706"));
    overviewFrame.appendChild(svg);
    overviewCard.appendChild(overviewFrame);
    root.appendChild(overviewCard);

    const finalCard = make("section", "ollama-finding-card");
    finalCard.appendChild(make("h3", "", "Итоговая сверка всего графика"));
    finalCard.appendChild(make("p", "", finalReview?.whole_chart_summary || "Итоговое описание не предоставлено."));
    if (Array.isArray(finalReview?.levels)) finalReview.levels.forEach((level, index) => {
      const visits = Array.isArray(level.visits) ? level.visits.length : 0;
      finalCard.appendChild(make("p", "", "Уровень " + (index + 1) + ": " + (level.price_band || "цена не определена") + " · отдельных подходов: " + visits + " · " + (level.observations || "")));
    });
    if (Array.isArray(finalReview?.unverified_periods) && finalReview.unverified_periods.length) {
      finalCard.appendChild(make("p", "ollama-finding-warning", "Непроверенные периоды: " + JSON.stringify(finalReview.unverified_periods)));
    }
    root.appendChild(finalCard);

    detailedResults.forEach((entry, index) => {
      const card = make("section", "ollama-finding-card");
      card.appendChild(make("h3", "", "Участок " + (entry.index || index + 1) + " · " + (entry.start_time || "") + " — " + (entry.end_time || "")));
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
      const localRange = priceRange(zoomCandlesMeta[index]);
      (entry.analysis.line_annotations || []).forEach(line => {
        const price = Number(line.price), first = Number(line.start_candle), last = Number(line.end_candle);
        if (!Number.isFinite(price) || !Number.isInteger(first) || !Number.isInteger(last)) return;
        const x1 = 38 + ((first - 1) / Math.max(1, zoomCandlesMeta[index].length)) * 910;
        const x2 = 38 + (last / Math.max(1, zoomCandlesMeta[index].length)) * 910;
        const y = priceToY(price, localRange);
        const el = document.createElementNS("http://www.w3.org/2000/svg", "line");
        el.setAttribute("x1", String(x1)); el.setAttribute("x2", String(x2));
        el.setAttribute("y1", String(y)); el.setAttribute("y2", String(y));
        el.setAttribute("stroke", "#d97706"); el.setAttribute("stroke-width", "2.6");
        el.setAttribute("stroke-dasharray", "8 4"); overlay.appendChild(el);
        const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
        label.setAttribute("x", String(Math.min(x1 + 4, 900)));
        label.setAttribute("y", String(Math.max(12, y - 5)));
        label.setAttribute("font-size", "12"); label.setAttribute("font-weight", "bold");
        label.setAttribute("fill", "#b45309");
        label.textContent = (line.label || "Уровень") + " · " + price;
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
      (entry.analysis.line_annotations || []).forEach(line => {
        card.appendChild(make("p", "ollama-finding-detail", "Горизонтальная линия: " + (line.label || "уровень") +
          " · цена " + line.price + " · свечи " + line.start_candle + "–" + line.end_candle +
          (line.reason ? " · " + line.reason : "")));
      });
      if (!entry.analysis.formations?.length && !(entry.analysis.line_annotations || []).length) {
        card.appendChild(make("p", "ollama-finding-muted", "В этом участке подтверждённые формации и уровни не указаны."));
      }
      root.appendChild(card);
    });
  }

  async function processSignal(signal) {
    if (!signal || !signal.symbol) return;
    const model = signal.model || MODEL;
    if (modelBadge) modelBadge.textContent = model;
    const key = [signal.symbol, signal.signalTime].join("|");
    if (!signal.manualRun && sent.has(key)) return;
    if (!signal.manualRun) sent.add(key);
    let archiveSessionId = null;
    let archiveDirectory = null;
    let overviewForArchive = null;
    let detailedResultsForArchive = [];
    let coveragePlanForArchive = [];

    let host = null;
    let chart = null;
    try {
      const candles = await loadVisionHistory(signal.symbol, signal.candles, TARGET_CANDLES);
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
        { name: "metadata.json", content: JSON.stringify({ symbol: signal.symbol, timeframe: TIMEFRAME, model: model, signalTime: signal.signalTime || null, candleCount: candles.length, createdAt: new Date().toISOString() }, null, 2) }
      ]);
      showImage(png);
      const bytes = Math.round((png.length * 3) / 4);
      if (meta) meta.textContent =
        signal.symbol + " · " + TIMEFRAME + " · " + candles.length +
        " закрытых часовых свечей · PNG " + (bytes / 1024).toFixed(1) +
        " КБ · белый фон · только OHLC · без объёма и разметки CryptoChart.";
      setStatus("Проверка совместимости · отправка короткого графика в Ollama…");
      if (result) result.textContent = "Проверка изображения моделью " + model + "…";

      const referenceImages = await loadVisualReferences(signal.symbol, Boolean(signal.quickVisionTest));
      const referenceImageSummary = referenceImages.length
        ? "Перед текущим графиком приложены " + referenceImages.length + " визуальных эталонов: " + referenceImages.map((file, index) => (index + 1) + ") " + file.name).join("; ") + ". Последнее изображение — чистый график для анализа. Используй эталоны для понимания визуальных признаков, но не переноси их уровни, цены и события на текущий график. "
        : "Визуальные эталоны не найдены; анализируй только текущий график. ";
      if (signal.quickVisionTest) {
        const requestVision = async (content, imageBase64, numPredict) => {
          const response = await retryFetch("/api/ollama", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              model, stream: false, think: false,
              options: { temperature: 0.1, top_k: 20, top_p: 0.9, repeat_penalty: 1.1, repeat_last_n: 64, num_predict: numPredict, num_ctx: 8192 },
              messages: withQwenSystem([{ role: "user", content, images: [imageBase64] }], model)
            })
          });
          const raw = await response.text();
          let data = {};
          try { data = JSON.parse(raw || "{}"); }
          catch (error) { data = { _parseError: error.message }; }
          const message = data.message && typeof data.message === "object" ? data.message : {};
          return {
            response, raw, data, message,
            text: [message.content, data.response].find(value => typeof value === "string" && value.trim()) || "",
            thinking: typeof message.thinking === "string" ? message.thinking : ""
          };
        };

        const targetImage = png.slice(png.indexOf(",") + 1);
        const reference = null; // В ИИшнице этап 1 анализирует сам выбранный график; внешний эталон не обязателен.
        const coordinateRows = candles.map((candle, index) => ({
          index: index + 1,
          time: candle.time,
          timeUtc: formatUtcChartTime(candle.time),
          open: candle.open, high: candle.high, low: candle.low, close: candle.close
        }));
        const coordinateAnchors = coordinateRows
          .filter((row, index) => index === 0 || (index + 1) % 50 === 0 || index === coordinateRows.length - 1)
          .map(row => "№" + row.index + " = " + row.timeUtc +
            " | O:" + row.open + " H:" + row.high + " L:" + row.low + " C:" + row.close)
          .join("\n");
        const coordinateGuide = "КООРДИНАТЫ ГРАФИКА: свечи пронумерованы хронологически слева направо: №1 — самая старая слева, №" +
          candles.length + " — последняя закрытая справа. Анализируй строго справа налево: от №" + candles.length + " к №1. В ответе не путай номер свечи с календарной датой. Указывай дату-время UTC, ценовой уровень и диапазон отдельно. Для выбранной вершины укажи индекс свечи, UTC-время и High из одной строки карты. Все три значения обязаны относиться к одной свече. Для привязки времени используй опорные свечи ниже. Точные OHLC даны только как временные ориентиры, не как готовые уровни. Цены формаций оценивай по правой шкале; не выдумывай. Если участок нельзя привязать к времени или цене — «недостаточно данных».\nОПОРНЫЕ СВЕЧИ (индекс | время UTC | OHLC):\n" + coordinateAnchors;
        let referenceGuide = "";
        let stage1 = null;

        // Manual Qwen workshop proceeds directly to the validated level-selection and visit stages.
        const guideForStage2 = "Один непрерывный контакт — один визит. Новый визит только после самостоятельного отхода или отдельной локальной структуры и возвращения.";
        const guideAccepted = true;
        const guideValidationIssues = [];

        // Actual chart bounds used to validate a proposed zone against all closed OHLC candles.
        const validChartPrices = candles.flatMap(candle => [Number(candle.low), Number(candle.high)]).filter(value => Number.isFinite(value) && value > 0);
        const minChartPrice = validChartPrices.length ? Math.min(...validChartPrices) : NaN;
        const maxChartPrice = validChartPrices.length ? Math.max(...validChartPrices) : NaN;

        // The reference image is never attached to any target-analysis request.
        const commonEvidenceRules = "График: " + signal.symbol + " 1H, " + candles.length + " закрытых свечей. Эталонное изображение не приложено. Анализируй только чистый график. Начинай справа от последней свечи и двигайся влево. Найди ближайший значимый локальный максимум High: перед ним должно быть движение к вершине, после него — видимая реакция цены. Для сопротивления используй структурный излом и продолжение горизонтального уровня влево к предыдущей нисходящей структуре. Не подменяй структурный анализ случайным экстремумом. Укажи время свечи High, её High, связанное сопротивление и краткое обоснование. Максимум 180 слов.\n\n" + coordinateGuide + "\n\nПАМЯТКА ЭТАПА 1:\n" + guideForStage2 + "\n\n";
        const evidenceTasks = [
          {
            key: "false-breakouts",
            title: "ЗАДАЧА 1/3 — ЛОЖНЫЕ ПРОБОИ",
            limit: 1000,
            prompt: commonEvidenceRules + "Найди только кандидатов в ложные пробои. Не анализируй подходы и проторговки как отдельные категории.\nПРАВИЛА: попытка — выход за уровень до возврата на исходную сторону; несколько свечей за границей до возврата — одна попытка. Простой ложный пробой: одна попытка, возврат и подтверждение движения от уровня. Сложный: минимум две попытки за один уровень, между ними возвраты без подтверждения, после последней — возврат и подтверждение. Если после первой попытки подтверждение уже появилось, это завершённое простое событие; не объединяй его с последующим. Возврат и подтверждение — разные факты. Проторговка необязательна. Логика симметрична для поддержки и сопротивления.\nФОРМАТ: сначала найди горизонтальный уровень по правилу пользователя (излом текущей структуры → горизонталь влево → пересечение с предыдущим нисходящим трендом для сопротивления), затем проверяй события вокруг него. Для каждого кандидата выведи отдельными строками: ID; сторона уровня; уровень одной ценой; ВЫХОД — точное время UTC и экстремум High/Low; ВОЗВРАТ — точное время UTC и Close, доказывающий закрытие на исходной стороне; ПОДТВЕРЖДЕНИЕ — более позднее точное время UTC и факт движения от уровня; итог. Времена должны быть временем реальных закрытых свечей. Если хотя бы одного звена нет — не подтверждён. Для сложного перечисли каждую попытку и промежуточные возвраты. Если кандидатов нет — так и напиши. Не подменяй уровень ближайшим локальным максимумом."
          },
          {
            key: "repeated-approaches",
            title: "ОБУЧЕНИЕ 1 — МНОГОКРАТНЫЕ ПОДХОДЫ К УРОВНЮ",
            limit: 1000,
            prompt: commonEvidenceRules + "ЭТО ЕДИНСТВЕННАЯ ЗАДАЧА ЭТАПА: исследуй ТОЛЬКО ОДИН горизонтальный уровень и всю последовательность визитов к нему. Запрещено искать или перечислять другие уровни. Выбери один наиболее отчётливый уровень по правилу пользователя: от излома текущей структуры проведи горизонталь влево до пересечения с предыдущим нисходящим трендом (для сопротивления). Не подменяй правило поиском локальных максимумов или подсчётом касаний. Если один уровень нельзя уверенно определить — напиши «недостаточно данных».\n\nДАЛЬШЕ РАБОТАЙ ТОЛЬКО С ЭТИМ УРОВНЕМ. Проследи всю историю графика, начиная анализ справа и двигаясь влево, но итоговые события перечисли по времени от старых к новым. Каждый непрерывный эпизод контакта с зоной — один визит; соседние свечи, фитили, проколы и колебания одного эпизода не разделяй. Новый визит засчитывай только после самостоятельного движения цены от области уровня или отдельной локальной структуры, а затем разворота и возвращения к той же области. Не используй фиксированный процент отхода и обязательное число свечей. Между соседними визитами укажи фактический экстремум движения и объясни структуру, которая отделяет один визит от следующего. После отхода достаточно одного признака: Б — заметное отдельное движение от зоны с возвратом ИЛИ В — отдельная локальная структура между визитами с последующим возвратом. Б и В альтернативны.\n\nОпорные свечи — только ориентиры времени, не список событий и не готовые визиты. Не перечисляй их как кандидатов. Не используй их OHLC вместо проверки непрерывного участка. Все визиты и экстремумы должны соответствовать реальным свечам. Не выдумывай время и цены. Не считай визитом свечу, чей High не достигает сопротивления или чей Low не достигает поддержки.\n\nВЕРНИ СТРОГО ТАКОЙ ФОРМАТ, без дополнительных уровней:\nТИП ЗОНЫ: сопротивление ИЛИ поддержка\nУРОВЕНЬ: одно числовое значение\nВИЗИТ 1: YYYY-MM-DD HH:MM UTC\nОТХОД 1: YYYY-MM-DD HH:MM UTC; ЭКСТРЕМУМ: цена; БЛИЖАЙШИЙ ВИЗИТ: 2; ПРИЗНАК: Б или В\nВИЗИТ 2: YYYY-MM-DD HH:MM UTC\nДалее повторяй ОТХОД 2 / ВИЗИТ 3 и т.д. Если не нашёл минимум двух визитов с доказанным самостоятельным движением и возвратом, напиши «Подтверждённых повторных подходов не обнаружено» и укажи, какого доказательства не хватает. Не создавай фиктивные визиты. Максимум один уровень и 8 визитов."
          },
          {
            key: "consolidations",
            title: "ЗАДАЧА 3/3 — ПРОТОРГОВКИ",
            limit: 1200,
            prompt: commonEvidenceRules + "Найди только участки проторговки/бокового сжатия. Не классифицируй ложные пробои и не считай повторные подходы.\nПРАВИЛО: проторговка — группа нескольких свечей с боковым движением или сжатием в ограниченном диапазоне возле зоны. Одиночная импульсная свеча или последовательность однонаправленного движения сама по себе проторговкой не является.\nФОРМАТ: для каждого кандидата: ID; точное время UTC первой и последней свечи; верхняя и нижняя границы диапазона; минимум три последовательные свечи внутри/у диапазона с их временем и OHLC; почему тела и тени показывают боковое движение/сжатие, а не направленный импульс; ближайшая зона; статус. Участок короче трёх часовых свечей не является подтверждённой проторговкой. Если границы или координаты не читаются — «недостаточно данных»."
          }
        ];
        const repeatedApproachTask = evidenceTasks.find(task => task.key === "repeated-approaches");
        evidenceTasks.splice(0, evidenceTasks.length, repeatedApproachTask);

        // Gemma-style two-stage visual search: first map the whole chart, then inspect candidate areas.
        const visualOverviewPrompt = [
          "ЭТАП 1 — ВИЗУАЛЬНЫЙ ОБЗОР ВСЕГО ГРАФИКА. Перед тобой чистый график " + signal.symbol + " 1H из " + candles.length + " закрытых свечей.",
          "Просмотри всю историю справа налево: начинай с последней свечи у правого края и последовательно двигайся к самой старой свече слева. Опиши общую структуру движения и отметь 2–5 конкретных горизонтальных ценовых областей, где видны заметные локальные вершины/впадины, развороты или реакции. Это предварительная карта наблюдений, а не окончательный выбор уровней.",
          "Не считай визиты, не требуй повторных подходов и не отбрасывай область только потому, что пока виден один яркий экстремум. Не придумывай точные цены, если шкала не позволяет их уверенно прочитать. Для каждой области укажи примерный ценовой диапазон, положение по истории (ранняя/средняя/поздняя часть графика), тип экстремумов и видимую реакцию. Не усредняй несвязанные экстремумы.",
          "Ответь по-русски короткими пунктами. Если график слишком сжат для точной цены, всё равно перечисли визуальные области и отметь, что границы приблизительные."
        ].join("\\n");
        if (promptView) promptView.textContent = "Модель: " + model + "\\nЭтап 1/2 · визуальная карта всего графика\\n\\n" + visualOverviewPrompt;
        setStatus("Этап 1/2 · визуальный обзор всей истории · " + signal.symbol + "…");
        const visualOverview = await requestVision(visualOverviewPrompt, targetImage, 420);
        if (!visualOverview.response.ok) {
          throw new Error([visualOverview.data.error, visualOverview.data.detail].filter(Boolean).join(" | ") || ("Визуальный обзор HTTP " + visualOverview.response.status));
        }
        const visualOverviewText = String(visualOverview.text || visualOverview.thinking || "").trim();
        await saveArchive(signal.symbol, archiveSessionId, [
          { name: "stage-1-visual.txt", content: visualOverviewText || "[empty visual overview]" },
          { name: "stage-1-response-diagnostic.json", content: JSON.stringify({
            model, httpStatus: visualOverview.response.status, done: visualOverview.data.done ?? null,
            done_reason: visualOverview.data.done_reason ?? null, prompt_eval_count: visualOverview.data.prompt_eval_count ?? null,
            eval_count: visualOverview.data.eval_count ?? null, responseLength: visualOverviewText.length, error: visualOverview.data.error || null
          }, null, 2) }
        ]);
        if (!visualOverviewText) throw new Error("Этап 1: Qwen не вернула визуальный обзор графика. Диагностика сохранена в архиве.");

        // Stage 2 uses the overview as a map, then verifies candidate zones on the clean chart.
        // Phase A: choose and validate one level before asking for any visits.
        const levelSelectionPrompt = [
          "ЭТАП 2 — ПРОВЕРКА ВИЗУАЛЬНЫХ ОБЛАСТЕЙ. График " + signal.symbol + " 1H, " + candles.length + " закрытых свечей. Иди строго СПРАВА НАЛЕВО.",
          "НАБЛЮДЕНИЯ ЭТАПА 1:\\n" + visualOverviewText,
          "Не угадывай цены по шкале изображения. Не пиши цены, High, Low, границы или ориентиры уровня. Все цены программа возьмёт из реальных OHLC.",
          "По каждой визуально интересной области укажи только: номер, сторону (сопротивление или поддержка), примерное время начала и конца участка по оси времени в формате YYYY-MM-DD HH:MM UTC. Время должно соответствовать видимой части графика. Начинай с самой поздней области справа и двигайся к ранним слева.",
          "Выдели до 5 областей. Не требуй нескольких визитов для признания кандидата. Не объединяй разные участки истории. Для каждой области кратко объясни видимую структуру и почему там стоит проверить экстремумы.",
          "Формат строго: КАНДИДАТ N: сторона | YYYY-MM-DD HH:MM UTC | YYYY-MM-DD HH:MM UTC; затем ОБОСНОВАНИЕ N: текст. В конце ВЫБРАННЫЙ КАНДИДАТ: номер или НЕТ. Выбирай наиболее перспективную область по визуальной структуре, а не по выдуманной цене.",
          "Не выводи ОПОРНЫЙ ЭКСТРЕМУМ и не считай визиты. Не называй ценовых значений."
        ].join("\\n");
        if (promptView) promptView.textContent = "Модель: " + model + "\\nЭТАП 2/2 · визуальные области и временные координаты\\n\\n" + levelSelectionPrompt;
        setStatus("Этап 2/2 · поиск областей справа налево · " + signal.symbol + "…");
        const levelSelection = await requestVision(levelSelectionPrompt, targetImage, 520);
        if (!levelSelection.response.ok) {
          throw new Error([levelSelection.data.error, levelSelection.data.detail].filter(Boolean).join(" | ") || ("Выбор области HTTP " + levelSelection.response.status));
        }
        const visualCandidateMatches = [...levelSelection.text.matchAll(/^КАНДИДАТ\\s+(\\d+)\\s*:\\s*(сопротивлени[ея]|поддержк[аи])\\s*\\|\\s*(\\d{4}-\\d{2}-\\d{2}\\s+\\d{2}:\\d{2})\\s*UTC\\s*\\|\\s*(\\d{4}-\\d{2}-\\d{2}\\s+\\d{2}:\\d{2})\\s*UTC/im)];
        const selectedCandidateMatch = levelSelection.text.match(/^ВЫБРАННЫЙ КАНДИДАТ\\s*:\\s*(\\d+|НЕТ)/im);
        const derivedCandidates = visualCandidateMatches.map(match => {
          const firstTime = match[3].replace(/\\s+/g, " ") + " UTC";
          const secondTime = match[4].replace(/\\s+/g, " ") + " UTC";
          const firstIndex = candles.findIndex(candle => formatUtcChartTime(candle.time) === firstTime);
          const secondIndex = candles.findIndex(candle => formatUtcChartTime(candle.time) === secondTime);
          if (firstIndex < 0 || secondIndex < 0) return null;
          const from = Math.min(firstIndex, secondIndex);
          const to = Math.max(firstIndex, secondIndex);
          const segment = candles.slice(from, to + 1);
          if (!segment.length) return null;
          const isResistance = match[2].toLowerCase().startsWith("сопротив");
          let anchorIndex = from;
          for (let index = from + 1; index <= to; index++) {
            if (isResistance ? candles[index].high > candles[anchorIndex].high : candles[index].low < candles[anchorIndex].low) anchorIndex = index;
          }
          const anchorCandle = candles[anchorIndex];
          const anchorPrice = isResistance ? anchorCandle.high : anchorCandle.low;
          const bodyEdge = isResistance ? Math.max(anchorCandle.open, anchorCandle.close) : Math.min(anchorCandle.open, anchorCandle.close);
          const zoneLow = isResistance ? bodyEdge : anchorCandle.low;
          const zoneHigh = isResistance ? anchorCandle.high : bodyEdge;
          return { number: Number(match[1]), side: isResistance ? "сопротивление" : "поддержка", zoneLow: Math.min(zoneLow, zoneHigh), zoneHigh: Math.max(zoneLow, zoneHigh), anchorIndex, anchorCandle, anchorPrice, rationale: (levelSelection.text.match(new RegExp("^ОБОСНОВАНИЕ\\\\s+" + match[1] + "[ \\t]*:[ \\t]*(.*)$", "im")) || [,"Визуальный кандидат по временному участку"])[1] };
        }).filter(Boolean);
        const chosenNumber = selectedCandidateMatch && /^\\d+$/.test(selectedCandidateMatch[1]) ? Number(selectedCandidateMatch[1]) : NaN;
        const chosenCandidate = derivedCandidates.find(candidate => candidate.number === chosenNumber) || null;
        const candidateMatch = chosenCandidate ? [null, String(chosenCandidate.number), chosenCandidate.side, String(chosenCandidate.zoneLow), String(chosenCandidate.zoneHigh), String((chosenCandidate.zoneLow + chosenCandidate.zoneHigh) / 2)] : null;
        const selectedLevel = chosenCandidate ? (chosenCandidate.zoneLow + chosenCandidate.zoneHigh) / 2 : NaN;
        const anchorMatch = chosenCandidate ? [null, String(chosenCandidate.anchorIndex + 1), formatUtcChartTime(chosenCandidate.anchorCandle.time).replace(" UTC",""), chosenCandidate.side === "сопротивление" ? "High" : "Low", String(chosenCandidate.anchorPrice)] : null;
        const reportedHighIndex = chosenCandidate ? chosenCandidate.anchorIndex + 1 : NaN;
        const reportedHighTime = chosenCandidate ? formatUtcChartTime(chosenCandidate.anchorCandle.time) : null;
        const anchorSide = chosenCandidate ? (chosenCandidate.side === "сопротивление" ? "high" : "low") : null;
        const reportedHigh = chosenCandidate ? chosenCandidate.anchorPrice : NaN;
        const normalizedLevelSelectionText = chosenCandidate ? ("КАНДИДАТ " + chosenCandidate.number + ": " + chosenCandidate.side + " | " + chosenCandidate.zoneLow + " | " + chosenCandidate.zoneHigh + " | " + selectedLevel + "\\nОБОСНОВАНИЕ " + chosenCandidate.number + ": " + chosenCandidate.rationale + "\\nРЕАКЦИИ " + chosenCandidate.number + ": экстремум из реальной OHLC-свечи\\nВЫБРАННЫЙ КАНДИДАТ: " + chosenCandidate.number + "\\nОПОРНЫЙ ЭКСТРЕМУМ: " + (chosenCandidate.anchorIndex + 1) + " | " + reportedHighTime.replace(" UTC","") + " UTC | " + (anchorSide === "high" ? "High" : "Low") + ": " + reportedHigh) : levelSelection.text;
        const matchedHighIndex = reportedHighTime ? candles.findIndex(candle => formatUtcChartTime(candle.time) === reportedHighTime) : -1;
        const matchedHighCandle = matchedHighIndex >= 0 ? candles[matchedHighIndex] : null;
        const previousHighCandles = matchedHighIndex >= 2 ? candles.slice(matchedHighIndex - 2, matchedHighIndex) : [];
        const followingHighCandles = matchedHighIndex >= 0 ? candles.slice(matchedHighIndex + 1, matchedHighIndex + 3) : [];
        const hasTwoFollowingCandles = followingHighCandles.length === 2;
        const actualAnchor = matchedHighCandle ? (anchorSide === "low" ? matchedHighCandle.low : matchedHighCandle.high) : NaN;
        const isConfirmedLocalHigh = !!matchedHighCandle && previousHighCandles.length === 2 && hasTwoFollowingCandles && previousHighCandles.every(candle => actualAnchor >= (anchorSide === "low" ? candle.low : candle.high)) && followingHighCandles.every(candle => actualAnchor >= (anchorSide === "low" ? candle.low : candle.high));
        const selectedSide = candidateMatch ? (candidateMatch[2].toLowerCase().startsWith("сопротив") ? "сопротивление" : "поддержка") : null;
        const levelSelectionIssues = [];
        if (!candidateMatch) levelSelectionIssues.push("Не найден выбранный временной участок с подходящими реальными OHLC-экстремумами.");
        if (!selectedCandidateMatch || !/^\d+$/.test(selectedCandidateMatch[1]) || Number(selectedCandidateMatch[1]) !== candidateNumber) levelSelectionIssues.push("Не выбран номер существующего кандидата.");
        if (!selectedSide) levelSelectionIssues.push("Не выбрана сторона обоснованного кандидата.");
        if (!/^ОБОСНОВАНИЕ\s+\d+[ \t]*:[ \t]*\S/im.test(levelSelection.text)) levelSelectionIssues.push("Нет структурного обоснования кандидата.");
        if (!/^РЕАКЦИИ\s+\d+[ \t]*:[ \t]*\S/im.test(levelSelection.text)) levelSelectionIssues.push("Нет конкретных исторических реакций кандидата.");
        if (!anchorMatch) levelSelectionIssues.push("Не указан опорный экстремум в новом формате.");
        if (!matchedHighCandle) levelSelectionIssues.push("Время опорного экстремума отсутствует в карте реальных закрытых свечей.");
        if (!Number.isInteger(reportedHighIndex) || reportedHighIndex !== matchedHighIndex + 1) levelSelectionIssues.push("Индекс и время опорного экстремума относятся к разным свечам.");
        if (matchedHighCandle && Number.isFinite(reportedHigh) && Math.abs(actualAnchor - reportedHigh) > Math.max(1e-10, Math.abs(actualAnchor) * 1e-7)) levelSelectionIssues.push("Опорный экстремум не совпадает с фактическим " + anchorSide + " свечи.");
        if (!(selectedLevel > 0)) levelSelectionIssues.push("Не выбран обоснованный кандидат горизонтальной области.");
        if (!Number.isFinite(candidateLow) || !Number.isFinite(candidateHigh) || candidateLow <= 0 || candidateHigh < candidateLow || !(selectedLevel >= candidateLow && selectedLevel <= candidateHigh)) levelSelectionIssues.push("Границы и ориентир выбранной области не согласованы.");
        if (Number.isFinite(selectedLevel) && (selectedLevel < minChartPrice || selectedLevel > maxChartPrice)) levelSelectionIssues.push("Уровень находится за пределами фактического диапазона OHLC графика.");
        if (levelSelection.data.done_reason === "length") levelSelectionIssues.push("Ответ выбора уровня обрезан по лимиту токенов.");
        if (levelSelectionIssues.length) {
          const failureText = "ФАЗА A — ВЫБОР ОДНОГО УРОВНЯ\n" + (levelSelection.text || "[пустой ответ]") +
            "\n\nУРОВЕНЬ НЕ ПРИНЯТ:\n" + levelSelectionIssues.map((x, i) => (i + 1) + ". " + x).join("\n") +
            "\nФаза B не запускалась: нельзя искать визиты без принятого единственного уровня.";
          const failureFiles = [
            { name: "stage1-full-chart-overview.txt", content: referenceGuide },
            { name: "level-selection.txt", content: normalizedLevelSelectionText || "[empty response]" },
            { name: "level-selection-diagnostic.json", content: JSON.stringify({
              symbol: signal.symbol, model, done_reason: levelSelection.data.done_reason,
              selectedLevel: Number.isFinite(selectedLevel) ? selectedLevel : null,
              reportedHighTime, reportedHigh: Number.isFinite(reportedHigh) ? reportedHigh : null,
              reportedHighIndex: Number.isInteger(reportedHighIndex) ? reportedHighIndex : null,
              matchedHighCandle: matchedHighCandle ? { timeUtc: formatUtcChartTime(matchedHighCandle.time), high: matchedHighCandle.high, open: matchedHighCandle.open, low: matchedHighCandle.low, close: matchedHighCandle.close } : null,
              matchedHighIndex, previousHighCandles: previousHighCandles.map(c => ({ timeUtc: formatUtcChartTime(c.time), high: c.high })),
              followingHighCandles: followingHighCandles.map(c => ({ timeUtc: formatUtcChartTime(c.time), high: c.high, close: c.close })), isConfirmedLocalHigh,
              selectedSide, issues: levelSelectionIssues, ohlcRange: { min: minChartPrice, max: maxChartPrice }
            }, null, 2) },
            { name: "candle-coordinate-map.json", content: JSON.stringify({
              symbol: signal.symbol, timeframe: TIMEFRAME, timezone: "UTC", candles: coordinateRows
            }, null, 2) }
          ];
          await saveArchive(signal.symbol, archiveSessionId, failureFiles);
          if (result) result.textContent = failureText;
          setStatus("Фаза A остановлена · уровень не принят · архив: " + archiveDirectory);
          return;
        }

        repeatedApproachTask.prompt = [
          commonEvidenceRules,
          "ФАЗА B — ИСТОРИЯ ВИЗИТОВ К УЖЕ ВЫБРАННОМУ УРОВНЮ.",
          "Единственный разрешённый уровень: " + selectedSide + " " + selectedLevel + ". Не меняй его, не округляй, не предлагай другие уровни и не ищи новый.",
          "Исследуй всю историю только относительно этой цены. Анализируй справа налево, итоговые события записывай хронологически от старых к новым.",
          "СЧИТАЙ ВИЗИТЫ ПОСЛЕДОВАТЕЛЬНО, НЕ ПО КОЛИЧЕСТВУ КАСАНИЙ. Шаг 1: отметь первый непрерывный эпизод контакта с областью — визит 1. Шаг 2: найди между ним и следующим контактом самостоятельное движение от области. Для сопротивления ищи движение вниз и минимум Low; для поддержки — движение вверх и максимум High. Шаг 3: проверь разворот и возвращение к той же области — только тогда это следующий визит. Альтернативно новый визит отделяет отдельная локальная структура с последующим возвращением. Шаг 4: если цена продолжает колебаться у области без самостоятельного отхода и отдельной структуры, это всё ещё один визит.",
          "Один непрерывный эпизод взаимодействия — один визит; соседние свечи, фитили, проколы, повторные касания и колебания одного эпизода не разделяй. Несколько свечей одной попытки не превращай в несколько визитов.",
          "Между КАЖДОЙ парой соседних визитов укажи фактический экстремум отхода: для сопротивления минимальный Low, для поддержки максимальный High. Объясни признак Б (отдельное движение) или В (отдельная структура). Не задавай процентный порог или обязательное число свечей.",
          "Для сопротивления отход вниз измеряется по минимальному Low между визитами: (уровень − Low) / уровень × 100.",
          "Для поддержки отход вверх измеряется по максимальному High: (High − уровень) / уровень × 100.",
          "После отхода достаточно одного признака: Б — отдельное движение от зоны с возвратом ИЛИ В — отдельная локальная структура с возвратом. Б и В альтернативны.",
          "Опорные свечи — только ориентиры, не готовые события. Не выдумывай времена и цены.",
          "Верни строго:",
          "ТИП ЗОНЫ: " + selectedSide,
          "УРОВЕНЬ: " + selectedLevel,
          "ВИЗИТ 1: YYYY-MM-DD HH:MM UTC",
          "ОТХОД 1: YYYY-MM-DD HH:MM UTC; ЭКСТРЕМУМ: цена; БЛИЖАЙШИЙ ВИЗИТ: 2; ПРИЗНАК: Б или В",
          "ВИЗИТ 2: YYYY-MM-DD HH:MM UTC",
          "Далее отход 2 и визит 3 и т.д.",
          "Каждый визит должен реально касаться уровня: для сопротивления High свечи не ниже уровня, для поддержки Low свечи не выше уровня.",
          "Для каждого отхода назови время реальной свечи и её экстремум. Не указывай процент — его рассчитает CryptoChart.",
          "Если минимум двух визитов с доказанным отходом не найдено, напиши: Подтверждённых повторных подходов не обнаружено. Максимум 8 визитов.",
          "Не вставляй полную таблицу OHLC в запрос: CryptoChart проверит каждое указанное время, индекс и экстремум по локальному массиву всех закрытых свечей. Указывай точное время UTC для каждого визита и отхода; не подбирай время приблизительно."
        ].join("\n") + (signal.customPrompt ? "\n\nДОПОЛНИТЕЛЬНЫЙ ПРОМТ ПОЛЬЗОВАТЕЛЯ:\n" + signal.customPrompt : "");
        const stage2Results = [];
        for (let taskIndex = 0; taskIndex < evidenceTasks.length; taskIndex++) {
          const task = evidenceTasks[taskIndex];
          if (promptView) promptView.textContent = "Модель: " + model + "\n" + task.title + " · " + candles.length + " свечей\nЭталон изучен отдельно: " + (reference ? reference.name : "нет") + "\nВ этом запросе прикреплён только чистый PNG текущего графика.\n\n" + task.prompt;
          setStatus(task.title + " · " + signal.symbol + " · запрос " + (taskIndex + 1) + "/" + evidenceTasks.length + "…");
          let response = await requestVision(task.prompt, targetImage, task.limit);
          if (!response.response.ok) {
            throw new Error([response.data.error, response.data.detail].filter(Boolean).join(" | ") || (task.title + " HTTP " + response.response.status));
          }
          let lengthRetry = false;
          if (response.data.done_reason === "length") {
            lengthRetry = true;
            setStatus(task.title + " · ответ обрезан, повтор с сокращённым числом кандидатов…");
            const retryPrompt = task.prompt +
              "\n\nПОВТОР ПОСЛЕ ОБРЫВА: предыдущий ответ достиг лимита токенов. Не меняй зафиксированный в фазе A уровень. Верни только последовательность визитов к цене " + selectedLevel + " (" + selectedSide + "). Не добавляй другие уровни. Если доказательств недостаточно, прямо укажи «недостаточно данных».";
            response = await requestVision(retryPrompt, targetImage, Math.max(task.limit + 500, 1200));
            if (!response.response.ok) {
              throw new Error([response.data.error, response.data.detail].filter(Boolean).join(" | ") || (task.title + " повтор HTTP " + response.response.status));
            }
          }
          stage2Results.push({ task, response, lengthRetry });
        }
        const evidenceAudits = stage2Results.map(({task,response}) => validateVisionEvidence(task.key, response.text || "", candles, response.data, selectedLevel, selectedSide === "сопротивление" ? "resistance" : "support"));
        const quickTextSections = [];
        for (let index = 0; index < stage2Results.length; index++) {
          const task = stage2Results[index].task;
          const response = stage2Results[index].response;
          const audit = evidenceAudits[index];
          let section = task.title + "\n";
          section += response.text || "[Модель вернула пустой ответ]";
          section += "\n\nАВТОПРОВЕРКА OHLC/ХРОНОЛОГИИ: ";
          section += audit.passed
            ? "ошибок формата не найдено; визуальная интерпретация этим не подтверждается."
            : "КАНДИДАТ НЕ ПОДТВЕРЖДЁН.";
          if (audit.issues.length) {
            section += "\n" + audit.issues.map((issue, issueIndex) => (issueIndex + 1) + ". " + issue).join("\n");
          }
          quickTextSections.push(section);
        }
        const quickText = quickTextSections.join("\n\n==============================\n\n");
        const stage2 = stage2Results[0].response;
        const diagnostics = (stage, result, imageRole, requestedNumPredict = null, retried = false) => ({
          stage, model, symbol: signal.symbol, candleCount: candles.length,
          imageRole, attachedImageCount: 1,
          httpStatus: result.response.status,
          done: result.data.done ?? null, done_reason: result.data.done_reason ?? null,
          total_duration: result.data.total_duration ?? null,
          prompt_eval_count: result.data.prompt_eval_count ?? null,
          eval_count: result.data.eval_count ?? null,
          contentLength: result.message.content?.length ?? null,
          thinkingLength: result.thinking.length,
          requestedOptions: { temperature: 0.1, top_k: 20, top_p: 0.9, repeat_penalty: 1.1, repeat_last_n: 64, num_predict: requestedNumPredict ?? null, num_ctx: 8192 },
          lengthRetry: retried,
          requestedThink: false,
          responseLength: result.text.length,
          error: result.data.error || null,
          rawResponsePreview: result.raw.slice(0, 8000),
          completedAt: new Date().toISOString()
        });
        const archiveFiles = [
          { name: "stage1-reference-guide.txt", content: referenceGuide },
          { name: "candle-coordinate-map.json", content: JSON.stringify({ symbol: signal.symbol, timeframe: TIMEFRAME, timezone: "UTC", indexDirection: "1=oldest left candle; " + candles.length + "=latest right candle", analysisDirection: "right-to-left, latest to oldest", candles: coordinateRows }, null, 2) },
          { name: "candle-coordinate-anchors.txt", content: coordinateGuide },
          { name: "stage1-guide-validation.json", content: JSON.stringify({ accepted: guideAccepted, issues: guideValidationIssues }, null, 2) },
          { name: "stage2-target-analysis.txt", content: quickText || "[empty user-facing response]" },
          { name: "stage2-evidence-validation.json", content: JSON.stringify(evidenceAudits, null, 2) },
          { name: "level-selection.txt", content: normalizedLevelSelectionText || "[empty response]" },
          { name: "level-selection-diagnostic.json", content: JSON.stringify({
            symbol: signal.symbol, model, done_reason: levelSelection.data.done_reason,
            selectedLevel, selectedSide, issues: levelSelectionIssues,
            ohlcRange: { min: minChartPrice, max: maxChartPrice }
          }, null, 2) },
          { name: "stage2-repeated-approaches.txt", content: stage2Results[0]?.response.text || "[empty response]" },
          { name: "stage1-full-chart-overview-diagnostic.json", content: JSON.stringify(stage1 ? diagnostics("full-chart-overview", stage1, "clean-target-full-chart") : { stage: "reference-study", skipped: true, reason: "matching reference not found" }, null, 2) },
          { name: "stage2-repeated-approaches-diagnostic.json", content: JSON.stringify(diagnostics("repeated-approaches", stage2Results[0].response, "clean-target-only", stage2Results[0].lengthRetry ? Math.max(stage2Results[0].task.limit + 500, 1200) : stage2Results[0].task.limit, stage2Results[0].lengthRetry), null, 2) },
          { name: "quick-test.json", content: JSON.stringify({
            model, symbol: signal.symbol, candleCount: candles.length,
            method: "full-chart-overview-then-focused-evidence-analysis",
            analysisTasks: stage2Results.map(({task,response,lengthRetry}) => ({ key: task.key, title: task.title, responseLength: response.text.length, done: response.data.done ?? null, done_reason: response.data.done_reason ?? null, lengthRetry: Boolean(lengthRetry), complete: response.data.done_reason !== "length" })),
            referenceCount: 0, referenceFiles: [],
            stage1ResponseLength: referenceGuide.length, stage1GuideAccepted: guideAccepted, stage1GuideValidationIssues: guideValidationIssues, stage2ResponseLength: quickText.length,
            stage2TaskCount: stage2Results.length,
            levelSelection: { selectedLevel, selectedSide, done_reason: levelSelection.data.done_reason, responseLength: levelSelection.text.length, issues: levelSelectionIssues },
            evidenceValidationPassed: evidenceAudits.every(a => a.passed), evidenceValidationIssues: evidenceAudits.reduce((all,a) => all.concat(a.issues), []),
            targetImageCount: 1, referenceImageAndTargetSentTogether: false,
            completedAt: new Date().toISOString()
          }, null, 2) }
        ];
        await saveArchive(signal.symbol, archiveSessionId, archiveFiles);
        if (result) result.textContent = quickText || "[Модель вернула пустой ответ]";
        setStatus("Выбор одного уровня и анализ визитов завершены · " + model + " · " + candles.length + " свечей · архив: " + archiveDirectory);
        return;
      }

      const formatCandleTime = candle => {
        const d = new Date(Number(candle.time) * 1000);
        const pad = value => String(value).padStart(2, "0");
        return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " +
          pad(d.getHours()) + ":" + pad(d.getMinutes());
      };

      const visualReferenceRules = " ПРАВИЛА АНАЛИЗА — СТРОГО СЛЕДУЙ ОПРЕДЕЛЕНИЯМ. " + referenceImageSummary + " ЭТАЛОНЫ НЕ ЯВЛЯЮТСЯ ВЗАИМОИСКЛЮЧАЮЩИМИ КАТЕГОРИЯМИ: один график может одновременно показывать многократные подходы, проторговку и один или несколько ложных пробоев. Не относить весь график только к одной категории. Рассматривай каждый видимый эпизод отдельно и допускай несколько признаков на одном графике. Не копируй цены и даты с эталонов на текущий график. " +
        "ПОВТОРНЫЕ ПОДХОДЫ К УРОВНЮ: один подход — непрерывный эпизод движения цены к зоне и взаимодействия с ней. Несколько соседних свечей, фитили, проколы и проторговка в рамках этого эпизода считаются одним подходом. Новый подход к той же зоне засчитывай только после самостоятельного движения цены от области уровня или формирования отдельной локальной структуры, а затем разворота и возвращения к той же области. Не используй фиксированный процент отхода и обязательное число свечей. После такого отхода достаточно одного признака: (Б) цена заметно отошла от зоны и затем вернулась; ИЛИ (В) между визитами сформировалась отдельная локальная структура, после которой цена вернулась к зоне. Б и В — альтернативные признаки, одновременно оба не требуются. " +
        "ЛОЖНЫЙ ПРОБОЙ — ОПРЕДЕЛЕНИЯ. Попытка пробоя начинается, когда цена выходит за границу уровня. Эта попытка заканчивается, когда цена возвращается на исходную сторону уровня. Несколько свечей за границей, повторные касания границы и колебания рядом с ней до возврата — всё ещё одна попытка. " +
        "ПРОСТОЙ ЛОЖНЫЙ ПРОБОЙ: одна попытка выхода за уровень, затем возврат на исходную сторону и подтверждение движения от уровня. " +
        "СЛОЖНЫЙ ЛОЖНЫЙ ПРОБОЙ: две или более попытки выхода за один и тот же уровень в рамках одного события. Между попытками цена возвращается на исходную сторону, но подтверждения движения от уровня ещё нет; затем цена снова выходит за уровень. После последней попытки цена возвращается на исходную сторону, и появляется подтверждение движения от уровня. " +
        "ДВА ОТДЕЛЬНЫХ ПРОСТЫХ СОБЫТИЯ: если после первого выхода цена вернулась, а движение от уровня уже получило подтверждение, это первое событие завершено. Если позже цена снова выходит за тот же уровень и снова возвращается с новым подтверждением, это второе простое событие. Не объединяй завершённые события задним числом в один сложный пробой. " +
        "ПОДТВЕРЖДЕНИЕ ПОСЛЕ ВОЗВРАТА: возврат на исходную сторону и подтверждение — два разных факта. Подтверждением может быть уверенное движение от уровня или сильная импульсная свеча в сторону возврата. Проторговка после возврата не обязательна. Если подтверждения пока нет, укажи, что событие ожидает подтверждения, и не объявляй ложный пробой завершённым. " +
        "СИММЕТРИЯ: для сопротивления выход за уровень происходит вверх, возврат — вниз; для поддержки выход происходит вниз, возврат — вверх. Применяй определения зеркально. " +
        "НЕ ПРИПИСЫВАЙ ЭТАЛОНУ ОДНУ ЕДИНСТВЕННУЮ ТЕМУ: изучай весь график и все выделенные на нём участки. Если один участок одновременно показывает несколько явлений, опиши их раздельно и свяжи между собой. Название файла помогает найти изображение, но само по себе не доказывает классификацию. " +
        "Не делай вывод по одному названию примера. Для каждого обнаруженного события перечисли видимые этапы и номера свечей. Если этапы или номера нельзя уверенно определить, укажи insufficient_data. Не выдумывай уровни, цены, подходы, попытки и подтверждения."; 
      const overviewNarrativePrompt = "ЭТАП 1 — ОБЗОР ВСЕГО ГРАФИКА. Перед тобой один график из " + candles.length + " закрытых часовых свечей. Ответь по-русски обычным текстом, без JSON, максимум 4 коротких пункта. Опиши только крупную структуру слева направо: общий характер движения, несколько заметных фаз и крупные области, где цена меняла направление или долго двигалась вбок. Не считай свечи, подходы и пробои. Не называй точные цены или номера свечей. Не делай прогноз. Если изображение слишком сжато для деталей, прямо скажи об этом. Не повторяй фразы и не добавляй общие рассуждения.";
      if (promptView) promptView.textContent = "Модель: " + model + "\nЭтап 1/3 · " + candles.length + " свечей\n\n" + overviewNarrativePrompt;
      setStatus("Этап 1/3 · краткое визуальное чтение всей истории · " + candles.length + " свечей…");
      const overviewImage = png.slice(png.indexOf(",") + 1);
      const overviewNarrativeResponse = await retryFetch("/api/ollama", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: model, stream: false, think: false,
          options: { temperature: 0.2, repeat_penalty: 1.25, repeat_last_n: 128, num_predict: 280, num_ctx: 4096 },
          messages: withQwenSystem([{ role: "user", content: overviewNarrativePrompt, images: [overviewImage] }], model) })
      });
      const overviewRawResponse = await overviewNarrativeResponse.text();
      let overviewNarrativeData = {};
      try { overviewNarrativeData = JSON.parse(overviewRawResponse || "{}"); }
      catch (parseError) { overviewNarrativeData = { _parseError: parseError.message, _rawResponse: overviewRawResponse.slice(0, 12000) }; }
      const overviewMessage = overviewNarrativeData.message && typeof overviewNarrativeData.message === "object" ? overviewNarrativeData.message : {};
      const stripModelMarkup = value => {
        let text = String(value || "");
        for (const tag of ["u", "strong", "b", "em", "i"]) {
          text = text.split("<" + tag + ">").join("").split("</" + tag + ">").join("");
          text = text.split("<" + tag.toUpperCase() + ">").join("").split("</" + tag.toUpperCase() + ">").join("");
        }
        text = text.replace(new RegExp("\\*\\*(.*?)\\*\\*", "gs"), "$1");
        text = text.replace(new RegExp("__([^_]+)__", "g"), "$1");
        text = text.replace(new RegExp("\\s+([.,;:!?])", "g"), "$1");
        text = text.replace(new RegExp("[ \\t]{2,}", "g"), " ");
        return text.trim();
      };
      const overviewNarrativeRaw = [overviewMessage.content, overviewNarrativeData.response, overviewMessage.thinking]
        .find(value => typeof value === "string" && value.trim()) || "";
      const overviewNarrative = stripModelMarkup(overviewNarrativeRaw);
      const stage1Diagnostics = {
        stage: "stage-1-vision-response", model, httpStatus: overviewNarrativeResponse.status,
        responseBytes: new TextEncoder().encode(overviewRawResponse).length,
        topLevelKeys: Object.keys(overviewNarrativeData), messageKeys: Object.keys(overviewMessage),
        done: overviewNarrativeData.done ?? null, done_reason: overviewNarrativeData.done_reason ?? null,
        total_duration: overviewNarrativeData.total_duration ?? null,
        load_duration: overviewNarrativeData.load_duration ?? null,
        prompt_eval_count: overviewNarrativeData.prompt_eval_count ?? null,
        eval_count: overviewNarrativeData.eval_count ?? null,
        contentLength: typeof overviewMessage.content === "string" ? overviewMessage.content.length : null,
        thinkingLength: typeof overviewMessage.thinking === "string" ? overviewMessage.thinking.length : null,
        responseLength: typeof overviewNarrativeData.response === "string" ? overviewNarrativeData.response.length : null,
        error: overviewNarrativeData.error || null, parseError: overviewNarrativeData._parseError || null,
        rawResponsePreview: overviewRawResponse.slice(0, 12000)
      };
      await saveArchive(signal.symbol, archiveSessionId, [{ name: "stage-1-response-diagnostic.json", content: JSON.stringify(stage1Diagnostics, null, 2) }]);
      if (!overviewNarrativeResponse.ok) throw new Error([overviewNarrativeData.error, overviewNarrativeData.detail].filter(Boolean).join(" | ") || ("Stage 1 HTTP " + overviewNarrativeResponse.status));
      if (!overviewNarrative.trim()) throw new Error("Stage 1: пустой текстовый ответ Ollama. Диагностика сохранена в stage-1-response-diagnostic.json.");
      if (overviewNarrative.trim().length < 80) console.warn("[CryptoChart Ollama] Stage 1 returned a short description; continuing to image-based classification.", overviewNarrative);
      await saveArchive(signal.symbol, archiveSessionId, [{ name: "stage-1-visual.txt", content: overviewNarrative }]);

      // Structuring the narrative is deterministic; do not spend another slow vision-model call.
      const overviewLines = overviewNarrative.split(/\\r?\\n+/).map(line => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim()).filter(line => line.length >= 18);
      const overviewSentences = overviewNarrative.split(/(?<=[.!?])\\s+/).map(line => line.trim()).filter(line => line.length >= 18);
      const overviewItems = (overviewLines.length >= 3 ? overviewLines : overviewSentences).slice(0, 6);
      const overview = {
        chart_description: overviewNarrative.trim(),
        visible_price_areas: [],
        structural_observations: overviewItems.map(description => ({ description, x_start: null, x_end: null, price_band: null, structure: "наблюдение из визуального описания" })),
        items_to_verify: [
          "Проверить на увеличенных участках повторные реакции от одинаковых ценовых областей.",
          "Проверить разделение подходов по самостоятельному движению/локальной структуре и последующему возврату.",
          "Проверить выходы за уровень, возврат и отдельное подтверждение ложного пробоя."
        ],
        _structuring: "deterministic_from_stage_1_visual_text"
      };
      const overviewQuality = value => {
        const items = Array.isArray(value?.structural_observations) ? value.structural_observations : [];
        const distinct = new Set(items.map(item => {
          const raw = typeof item === "string" ? item : JSON.stringify(item || {});
          return raw.toLowerCase().replace(/[^\\p{L}\\p{N}]+/gu, " ").trim();
        }).filter(Boolean));
        const areas = Array.isArray(value?.visible_price_areas) ? value.visible_price_areas : [];
        const distinctAreas = new Set(areas.map(item => String(typeof item === "object" ? item.price_band || item.range || JSON.stringify(item) : item).toLowerCase().replace(/\\s+/g, " ").trim()).filter(Boolean));
        return {
          ok: typeof value?.chart_description === "string" && value.chart_description.trim().length >= 60 && items.length >= 3 && distinct.size >= 3,
          problems: [
            !(typeof value?.chart_description === "string" && value.chart_description.trim().length >= 60) ? "Краткое или отсутствующее описание всего графика." : null,
            items.length < 3 || distinct.size < 3 ? "Менее трёх различных структурных наблюдений; возможны повторы одного диапазона." : null,
            areas.length > 1 && distinctAreas.size < 2 ? "Ценовые области дублируют друг друга." : null
          ].filter(Boolean)
        };
      };
      const overviewCheck = overviewQuality(overview);
      overview._quality = overviewCheck.ok ? "passed" : "needs_review";
      overview._quality_problems = overviewCheck.problems;
      overviewForArchive = overview;
      await saveArchive(signal.symbol, archiveSessionId, [{ name: "stage-1.json", content: JSON.stringify(overview, null, 2) }]);

      // Analyze the complete candle history as one continuous chart.
      // No segmentation: repeated levels, approaches and false-breakout attempts
      // must be judged in their full historical context.
      // Stage 1 reviews the complete 1000-candle chart. Stage 2 uses
      // two chronological 500-candle windows so the vision model can inspect
      // candle structure at a readable scale without dropping any history.
      const windowSize = 500;
      const coverageWindows = [];
      for (let from = 0; from < candles.length; from += windowSize) {
        const to = Math.min(from + windowSize, candles.length);
        coverageWindows.push({
          index: coverageWindows.length + 1,
          from,
          to,
          candles: candles.slice(from, to),
          startTime: formatCandleTime(candles[from]),
          endTime: formatCandleTime(candles[to - 1])
        });
      }
      // De-duplicate identical ranges on very short histories and verify there are no uncovered candles.
      const uniqueWindows = coverageWindows.filter((windowInfo, index, all) =>
        index === 0 || windowInfo.from !== all[index - 1].from || windowInfo.to !== all[index - 1].to);
      const covered = new Array(candles.length).fill(false);
      uniqueWindows.forEach(w => { for (let i = w.from; i < w.to; i++) covered[i] = true; });
      const uncoveredRanges = [];
      let gapStart = -1;
      covered.forEach((value, index) => {
        if (!value && gapStart < 0) gapStart = index;
        if (value && gapStart >= 0) { uncoveredRanges.push([gapStart + 1, index]); gapStart = -1; }
      });
      if (gapStart >= 0) uncoveredRanges.push([gapStart + 1, candles.length]);
      if (uncoveredRanges.length) throw new Error("Внутренняя ошибка покрытия истории: остались непроверяемые свечи " + JSON.stringify(uncoveredRanges));

      coveragePlanForArchive = uniqueWindows.map(w => ({ index: w.index, from_candle: w.from + 1, to_candle: w.to, start_time: w.startTime, end_time: w.endTime }));
      await saveArchive(signal.symbol, archiveSessionId, [{
        name: "coverage-plan.json",
        content: JSON.stringify({
          totalCandles: candles.length,
          segmentCount: uniqueWindows.length,
          overlapCandles: "История анализируется целиком одним непрерывным окном; сегментация отключена.",
          windows: uniqueWindows.map(w => ({ index: w.index, from_candle: w.from + 1, to_candle: w.to, start_time: w.startTime, end_time: w.endTime, candle_count: w.candles.length })),
          uncoveredRanges
        }, null, 2)
      }]);

      const normalizeVisionAnalysis = value => {
        if (!value || typeof value !== "object") return value;
        if (Array.isArray(value.category_checks)) {
          value.category_checks = value.category_checks.map(check => {
            if (!check || typeof check !== "object") return check;
            const raw = check.status ?? check.result ?? check.detected;
            let status = String(raw ?? "").toLowerCase().replace(/[ -]+/g, "_");
            if (raw === true || ["true","found","present"].includes(status)) status = "detected";
            else if (raw === false || ["false","absent","not_found"].includes(status)) status = "not_detected";
            else if (["unclear","uncertain"].includes(status)) status = "insufficient_data";
            return { ...check, status };
          });
        }
        if ((!Array.isArray(value.observations) || value.observations.length < 2) && Array.isArray(value.category_checks)) {
          const evidence = value.category_checks
            .filter(check => typeof check?.evidence === "string" && check.evidence.trim().length >= 25)
            .map(check => (check.category ? String(check.category) + ": " : "") + check.evidence.trim());
          if (evidence.length >= 2) value.observations = evidence.slice(0, 8);
        }
        return value;
      };

      const detailedResults = [];
      const zoomImages = [];
      const zoomCandlesMeta = [];
      for (let index = 0; index < uniqueWindows.length; index++) {
        const windowInfo = uniqueWindows[index];
        const zoom = createCleanChart(windowInfo.candles);
        let zoomPng = "";
        try {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const zoomCanvas = zoom.chart.takeScreenshot();
          if (!zoomCanvas || typeof zoomCanvas.toDataURL !== "function") throw new Error("Не удалось сформировать PNG участка " + windowInfo.index + ".");
          zoomPng = zoomCanvas.toDataURL("image/png");
        } finally {
          zoom.chart.remove();
          zoom.host.remove();
        }
        const imageBase64 = zoomPng.slice(zoomPng.indexOf(",") + 1);
        zoomImages.push(imageBase64);
        zoomCandlesMeta.push(windowInfo.candles);
        await saveArchive(signal.symbol, archiveSessionId, [{
          name: "region-" + String(windowInfo.index).padStart(2, "0") + ".png",
          encoding: "base64",
          content: imageBase64
        }]);
        const segmentLabel = "Участок " + windowInfo.index + " из " + uniqueWindows.length +
          "; исходные свечи " + (windowInfo.from + 1) + "–" + windowInfo.to +
          "; " + windowInfo.startTime + " — " + windowInfo.endTime +
          "; " + windowInfo.candles.length + " свечей.";
        const detailNarrativePrompt = "ЭТАП 2А — ФАКТИЧЕСКОЕ ЧТЕНИЕ УЧАСТКА. " + segmentLabel +
          " Это часть непрерывного графика. Используй локальную нумерацию свечей: первая=1, последняя=" + windowInfo.candles.length +
          ". Ответ только на русском обычным текстом, НЕ JSON. Не классифицируй формации и не делай прогноз. Перечисли 3–5 коротких конкретных наблюдений по участку слева направо. Для каждого укажи локальный диапазон свечей (если можно определить), приблизительную цену/зону, что именно видно: импульс, откат, боковое движение, повторная реакция, выход за границу, возврат, удержание за уровнем или неопределённость. Отдельно опиши возможные горизонтальные ценовые области и видимые взаимодействия с ними. Не считай подходы и попытки. Не называй обычный откат ретестом. Не выдумывай точные цены или номера свечей. На изображении нет объёма и индикаторов. " + visualReferenceRules;
        let detailText = "";
        let detailError = null;
        setStatus("Этап 2А/3 · визуальное чтение участка " + (index + 1) + "/" + uniqueWindows.length + " · " + windowInfo.startTime + " — " + windowInfo.endTime);
        try {
          const detailNarrativeResponse = await retryFetch("/api/ollama", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ model: model, stream: false, think: false,
              options: { temperature: 0, repeat_penalty: 1.25, repeat_last_n: 256, num_predict: 420, num_ctx: 8192 },
              messages: withQwenSystem([{ role: "user", content: detailNarrativePrompt, images: [imageBase64] }], model) })
          });
          const detailNarrativeData = await detailNarrativeResponse.json().catch(() => ({}));
          if (!detailNarrativeResponse.ok) throw new Error([detailNarrativeData.error, detailNarrativeData.detail].filter(Boolean).join(" | ") || ("Stage 2A HTTP " + detailNarrativeResponse.status));
          const detailNarrative = detailNarrativeData.message?.content || detailNarrativeData.response || "";
          if (!detailNarrative.trim()) throw new Error("Stage 2A: Ollama вернула пустое описание участка.");
          if (detailNarrative.trim().length < 100) console.warn("[CryptoChart Ollama] Stage 2A returned a short description; continuing to structured image analysis.", detailNarrative);
          await saveArchive(signal.symbol, archiveSessionId, [{
            name: "region-" + String(windowInfo.index).padStart(2, "0") + "-visual.txt",
            content: detailNarrative
          }]);

          const detailPrompt = "ЭТАП 2Б — КЛАССИФИКАЦИЯ И СТРУКТУРИРОВАНИЕ. " + segmentLabel +
            " Используй приложенное изображение и визуальное описание предыдущего прохода. Сверяй описание с изображением; если они расходятся, приоритет у видимых свечей. Не добавляй неподтверждённые факты. Все ответы на русском. " +
            "Тебе передано только чистое изображение текущего участка без нарисованных горизонтальных линий, цветных уровней, стрелок или маркеров CryptoChart. Не утверждай, что видишь такие линии или маркеры. Сначала выдели возможные горизонтальные области поддержки/сопротивления по повторным реакциям самих свечей. Для line_annotations указывай цену и локальные start_candle/end_candle только если можешь привязать область к видимым свечам и шкале. Если номера свечей или цена не читаются, не создавай line_annotations; опиши область в observations/unclear_observations как приблизительную и непроверенную. Затем отдельно оцени взаимодействие цены с каждой найденной областью. Для многократного подхода считай независимые визиты только после отдельного движения от области или отдельной локальной структуры и последующего возврата; один непрерывный контакт — один визит. Не объединяй разные уровни в одну формацию. Если уровень виден, но число визитов неясно, уровень всё равно сохраняй, а подходы помечай insufficient_data. Проверь категории: устойчивый тренд; многократный подход; проторговка у уровня; импульс; ложный пробой; ретест; ступенчатое движение; диапазон. Для каждой category_checks укажи category, status и конкретное evidence; status только detected/not_detected/insufficient_data. Не используй detected без фактического evidence. " +
            "МНОГОКРАТНЫЙ ПОДХОД: новый визит к той же зоне только после самостоятельного движения от области уровня или отдельной локальной структуры, а затем разворота и возврата. Фиксированный процент и обязательное число свечей не задаются. Б (отдельное движение с возвратом) и В (локальная структура с возвратом) — альтернативные признаки. Проторговка, хвосты и соседние свечи внутри контакта не создают новый подход. "
            "ЛОЖНЫЙ ПРОБОЙ: простой — одна отдельная попытка за границей, затем возврат и подтверждение; сложный — минимум две отдельные попытки, затем возврат и подтверждение. Не считать свечи одной попытки отдельными. Правила подсчёта подходов сюда не переносить. Возврат и подтверждение фиксировать отдельно. " +
            "Для каждой detected категории создай formation. Для повторных подходов включи approach_count и visits с локальными start_candle/end_candle, price_band, approach_side, reaction, separation_percent и separation_type (Б/В). Для ложного пробоя включи тип простой/сложный, уровень, сторону выхода, отдельные попытки, возврат и статус подтверждения. Для горизонтального уровня создавай line_annotations только при читаемой цене и локальных номерах свечей. Не выдумывай цены/индексы. " +
            "Верни JSON: window, observations (2–8 конкретных фактов), category_checks, formations, line_annotations, unclear_observations. ВИЗУАЛЬНОЕ ОПИСАНИЕ ПЕРВОГО ПРОХОДА: " + detailNarrative + " " + visualReferenceRules;
          setStatus("Этап 2Б/3 · классификация участка " + (index + 1) + "/" + uniqueWindows.length + "…");
          const detailResponse = await retryFetch("/api/ollama", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ model: model, stream: false, think: false, format: "json",
              options: { temperature: 0, repeat_penalty: 1.25, repeat_last_n: 256, num_predict: 1800, num_ctx: 8192 },
              messages: withQwenSystem([{ role: "user", content: detailPrompt, images: buildVisionImages(imageBase64, referenceImages, model) }], model) })
          });
          const detailData = await detailResponse.json().catch(() => ({}));
          if (!detailResponse.ok) throw new Error([detailData.error, detailData.detail].filter(Boolean).join(" | ") || ("Stage 2B HTTP " + detailResponse.status));
          detailText = detailData.message?.content || detailData.response || "";
          if (!detailText) throw new Error("Пустой ответ Ollama.");
          let parsedAnalysis;
          try {
            parsedAnalysis = normalizeVisionAnalysis(JSON.parse(detailText));
          } catch (parseError) {
            // Qwen may stop mid-JSON. Ask for a compact structural repair using
            // the original text only; do not request a new visual interpretation.
            setStatus("Этап 2Б · JSON повреждён, восстановление структуры участка " + (index + 1) + "…");
            const jsonRepairPrompt = "Восстанови только синтаксис JSON из исходного ответа ниже. Не анализируй график заново, не добавляй и не удаляй факты, не придумывай цены, номера свечей, уровни или формации. Если значение нельзя восстановить однозначно, используй null или массив []. Все category_checks должны иметь category, status (detected/not_detected/insufficient_data) и evidence. Верни компактный корректный JSON строго с ключами window, observations, category_checks, formations, line_annotations, unclear_observations. Исходный повреждённый ответ:\\n" + detailText;
            const jsonRepairResponse = await retryFetch("/api/ollama", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ model: model, stream: false, think: false, format: "json",
                options: { temperature: 0, repeat_penalty: 1.25, num_predict: 1800, num_ctx: 8192 },
                messages: withQwenSystem([{ role: "user", content: jsonRepairPrompt }], model) })
            });
            const jsonRepairData = await jsonRepairResponse.json().catch(() => ({}));
            const jsonRepairText = jsonRepairData.message?.content || jsonRepairData.response || "";
            if (!jsonRepairResponse.ok || !jsonRepairText) throw new Error("JSON repair failed: " + (jsonRepairData.error || parseError.message));
            try {
              parsedAnalysis = normalizeVisionAnalysis(JSON.parse(jsonRepairText));
              detailText = jsonRepairText;
              await saveArchive(signal.symbol, archiveSessionId, [{
                name: "region-" + String(windowInfo.index).padStart(2, "0") + "-json-repair.json",
                content: JSON.stringify({ original: detailText, repaired: jsonRepairText }, null, 2)
              }]);
            } catch (repairParseError) {
              throw new Error("Qwen вернула повреждённый JSON даже после восстановления: " + repairParseError.message);
            }
          }
          const hasUsefulObservations = value => {
            const observations = Array.isArray(value?.observations) ? value.observations : [];
            const distinct = new Set(observations.map(item => String(item || "").toLowerCase().replace(/[^\\p{L}\\p{N}]+/gu, " ").trim()).filter(item => item.length >= 18));
            const checks = Array.isArray(value?.category_checks) ? value.category_checks : [];
            return distinct.size >= 2 && checks.length >= 5;
          };
          if (!hasUsefulObservations(parsedAnalysis)) {
            setStatus("Этап 2/3 · повторная проверка участка " + (index + 1) + ": ответ слишком общий или пустой…");
            const focusedRetryPrompt = "Повторно проанализируй приложенный график этого участка. Сначала найди все различимые горизонтальные области поддержки и сопротивления, затем независимо проверь каждую область на отдельные визиты. Не начинай с подсчёта касаний. Один непрерывный контакт — один визит; новый визит только после отдельного движения от уровня ИЛИ отдельной локальной структуры и последующего возврата. Если область видна, но число визитов не доказано, сохрани уровень и поставь insufficient_data для многократного подхода. Перечисли минимум 3 разных фактических наблюдения. Для каждой категории верни объект {category,status,evidence}; status только detected/not_detected/insufficient_data. detected требует конкретного evidence. Не называй недостаток данных отсутствием формации. Не выдумывай цены, номера свечей или события. Если JSON-структура не совпадает, сохрани исходные наблюдения и исправь только структуру. Верни JSON: {window,observations,category_checks,formations,line_annotations,unclear_observations}." + visualReferenceRules;
            const focusedResponse = await retryFetch("/api/ollama", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ model: model, stream: false, think: false, format: "json",
                options: { temperature: 0.1, repeat_penalty: 1.2, repeat_last_n: 128, num_predict: 1200, num_ctx: 8192 },
                messages: withQwenSystem([{ role: "user", content: focusedRetryPrompt, images: buildVisionImages(imageBase64, referenceImages, model) }], model) })
            });
            const focusedData = await focusedResponse.json().catch(() => ({}));
            if (!focusedResponse.ok) throw new Error("Повтор Stage 2 HTTP " + focusedResponse.status);
            const focusedText = focusedData.message?.content || focusedData.response || "";
            if (focusedText) {
              try {
                const focusedAnalysis = normalizeVisionAnalysis(JSON.parse(focusedText));
                if (hasUsefulObservations(focusedAnalysis)) {
                  await saveArchive(signal.symbol, archiveSessionId, [{
                    name: "region-" + String(windowInfo.index).padStart(2, "0") + "-retry.json",
                    content: JSON.stringify({ original: parsedAnalysis, retry: focusedAnalysis }, null, 2)
                  }]);
                  parsedAnalysis = focusedAnalysis;
                  detailText = focusedText;
                } else {
                  parsedAnalysis.retry_quality_problems = ["Повторный ответ также не содержит минимум двух различных наблюдений и пяти проверок категорий."];
                }
              } catch { parsedAnalysis.retry_raw_response = focusedText; }
            }
          }
          const hasDetectedCategory = Array.isArray(parsedAnalysis.category_checks)
            ? parsedAnalysis.category_checks.some(check => String(check?.status || "").toLowerCase() === "detected")
            : parsedAnalysis.category_checks && Object.values(parsedAnalysis.category_checks).some(value => String(value?.status || value).toLowerCase() === "detected");
          const missingFormationRecords = hasDetectedCategory && (!Array.isArray(parsedAnalysis.formations) || parsedAnalysis.formations.length === 0);
          if (missingFormationRecords) {
            const repairPrompt = "Исправь структуру предыдущего ответа. Не анализируй график заново и не добавляй новых фактов. Весь ответ на русском языке. Исходный ответ модели: " + detailText +
              ". В нём есть категории detected, но нет соответствующих записей formations. Преобразуй ТОЛЬКО уже перечисленные в observations факты в formations с локальными номерами свечей, если этих фактов достаточно. Для каждого detected должна быть соответствующая формация; если фактов недостаточно, измени её статус на insufficient_data или not_detected. Не придумывай границы свечей, цены, визиты, пробои или возвраты. Из явно указанных горизонтальных ценовых уровней создай line_annotations с точной ценой и локальными start_candle/end_candle только если эти данные прямо присутствуют в исходном ответе. Если исходные observations на английском, переведи их на точный русский без изменения смысла. Верни только JSON: window, observations, category_checks, formations, line_annotations, unclear_observations.";
            const repairResponse = await retryFetch("/api/ollama", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                model: model, stream: false, format: "json",
                options: { temperature: 0, num_predict: 1800, num_ctx: 8192 },
                messages: withQwenSystem([{ role: "user", content: repairPrompt }], model)
              })
            });
            const repairData = await repairResponse.json().catch(() => ({}));
            if (!repairResponse.ok) throw new Error([repairData.error, repairData.detail].filter(Boolean).join(" | ") || ("Repair HTTP " + repairResponse.status));
            const repairText = repairData.message?.content || repairData.response || "";
            if (!repairText) throw new Error("Ollama не вернула исправленный структурированный ответ.");
            const repaired = JSON.parse(repairText);
            if (Array.isArray(repaired.formations) && repaired.formations.length) {
              parsedAnalysis = repaired;
              await saveArchive(signal.symbol, archiveSessionId, [{
                name: "region-" + String(windowInfo.index).padStart(2, "0") + "-repair.json",
                content: JSON.stringify({ original: JSON.parse(detailText), repaired, repairText }, null, 2)
              }]);
            }
          }
          const validation = normalizeAndValidateAnalysis(parsedAnalysis, windowInfo.candles, windowInfo);
          const analysis = validation.analysis && typeof validation.analysis === "object"
            ? validation.analysis
            : { observations: [], category_checks: [], formations: [], unclear_observations: ["Ответ не является объектом анализа."] };
          if (!validation.ok) analysis.validation_warnings = validation.problems;
          const entry = {
            index: windowInfo.index,
            source_from: windowInfo.from + 1,
            source_to: windowInfo.to,
            start_time: windowInfo.startTime,
            end_time: windowInfo.endTime,
            candidate: segmentLabel,
            analysis,
            validation: validation.ok ? "passed" : "needs_review",
            validation_problems: validation.problems
          };
          detailedResults.push(entry);
          detailedResultsForArchive = detailedResults.slice();
          await saveArchive(signal.symbol, archiveSessionId, [{
            name: "region-" + String(windowInfo.index).padStart(2, "0") + ".json",
            content: JSON.stringify({ ...entry, rawResponse: detailText }, null, 2)
          }]);
        } catch (error) {
          detailError = error.message || String(error);
          const failure = {
            index: windowInfo.index,
            source_from: windowInfo.from + 1,
            source_to: windowInfo.to,
            start_time: windowInfo.startTime,
            end_time: windowInfo.endTime,
            candidate: segmentLabel,
            error: detailError,
            status: "not_processed"
          };
          detailedResults.push(failure);
          detailedResultsForArchive = detailedResults.slice();
          await saveArchive(signal.symbol, archiveSessionId, [{
            name: "region-" + String(windowInfo.index).padStart(2, "0") + ".json",
            content: JSON.stringify(failure, null, 2)
          }]);
        }
        if (result) result.textContent = JSON.stringify({
          overview,
          coverage: { total: uniqueWindows.length, processed: detailedResults.length, failed: detailedResults.filter(x => x.status === "not_processed").length },
          detailed_analysis: detailedResults
        }, null, 2);
      }

      // Show the single full-history result immediately; the final pass may still fail independently.
      renderVisualFindings(png, overview, detailedResults, zoomImages, zoomCandlesMeta, null, candles.length, candles);
      // Final whole-chart pass: independently reconcile the findings against the complete chart.
      setStatus("Этап 3/3 · повторный анализ всего графика с учётом всех участков…");
      const compactFindings = detailedResults.map(entry => {
        if (!entry.analysis) return {
          segment: entry.index, period: entry.start_time + " — " + entry.end_time,
          status: "not_processed", error: entry.error
        };
        return {
          segment: entry.index,
          source_candles: [entry.source_from, entry.source_to],
          period: entry.start_time + " — " + entry.end_time,
          category_checks: entry.analysis.category_checks,
          formations: entry.analysis.formations,
          line_annotations: entry.analysis.line_annotations || [],
          observations: entry.analysis.observations,
          validation: entry.validation,
          validation_problems: entry.validation_problems
        };
      });
      const incompleteSegments = detailedResults.filter(entry =>
        entry.status === "not_processed" || entry.validation === "needs_review");
      if (incompleteSegments.length) {
        const partialSummary = {
          symbol: signal.symbol, timeframe: TIMEFRAME, model: model, sessionId: archiveSessionId,
          overview, coverage_plan: coveragePlanForArchive,
          detailed_analysis: detailedResults, final_review: null, coverage_complete: false,
          unverified_periods: incompleteSegments.map(entry => ({
            segment: entry.index, start_time: entry.start_time, end_time: entry.end_time,
            error: entry.error || (entry.validation_problems || []).join(" ")
          })),
          savedAt: new Date().toISOString()
        };
        await saveArchive(signal.symbol, archiveSessionId, [{ name: "summary.json", content: JSON.stringify(partialSummary, null, 2) }]);
        renderVisualFindings(png, overview, detailedResults, zoomImages, zoomCandlesMeta, null, candles.length, candles);
        setStatus("Анализ частичный · " + signal.symbol + " · полностью проверено " + (uniqueWindows.length - incompleteSegments.length) + "/" + uniqueWindows.length +
          " · участки с ошибками/сомнительным форматом отмечены непроверенными · финальная сверка не запускалась · архив: " + archiveDirectory);
        if (result) result.textContent = JSON.stringify(partialSummary, null, 2);
        return;
      }
      setStatus("Этап 3/3 · итоговая сверка всего графика на русском языке…");
      const finalPrompt = "ЭТАП 3 — ИТОГОВАЯ СВЕРКА ВСЕГО ГРАФИКА. Перед тобой исходный полный график из " + candles.length + " свечей и результаты детальной проверки всех перекрывающихся участков. Результаты участков (JSON): " + JSON.stringify(compactFindings) +
        ". Весь ответ ОБЯЗАТЕЛЬНО на русском языке, включая описания, подписи и пояснения. Повторно изучи весь график слева направо, не просто копируй результаты участков. Сверь каждую находку с общим контекстом. Объединяй дубли из перекрывающихся окон; один и тот же подход не считай дважды. Связывай отдельные визиты к одной ценовой зоне, даже если они находятся в разных окнах. Проверь, не противоречат ли локальные выводы полному графику. Особенно внимательно проверь самые последние свечи справа. Фиксируй только наблюдаемую структуру: ценовые уровни/зоны, количество отдельных подходов, сторону каждого подхода, реакцию цены, пробой и возврат, проторговку у уровня, трендовую структуру, импульсные и ступенчатые движения, границы диапазонов. Не прогнозируй, не придумывай сценарии и не давай торговых рекомендаций. На графике нет объёма и индикаторов. Текущую ценовую метку не считай уровнем. Для каждого явно наблюдаемого горизонтального уровня верни line_annotations: [{type:'horizontal_level',price:число,start_candle:глобальный_номер,end_candle:глобальный_номер,label:'подпись по-русски',reason:'фактическое обоснование'}]. Линия должна покрывать период, где уровень формировался/тестировался, а не произвольный участок. Если уровень не подтверждён, не рисуй его. Для формаций верни глобальные номера свечей и фактические временные границы. Все номера свечей глобальные от 1 до " + candles.length + ". Верни только JSON с полями: whole_chart_summary, levels [{price_band,first_seen_global_candle,last_seen_global_candle,visits:[{start_candle,end_candle,approach_side,reaction}],observations}], formations [{type,start_candle,end_candle,price_level_or_bounds,observations,evidence,source_segments}], line_annotations, category_checks, merged_duplicates, contradictions_or_corrections, unverified_periods, coverage_complete (boolean). Укажи coverage_complete=true только если все участки действительно обработаны. " + visualReferenceRules;
      const finalResponse = await retryFetch("/api/ollama", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: model, stream: false, format: "json",
          options: { temperature: 0, num_predict: 2200, num_ctx: 8192 },
          messages: withQwenSystem([{ role: "user", content: finalPrompt, images: [png.slice(png.indexOf(",") + 1)] }], model)
        })
      });
      const finalData = await finalResponse.json().catch(() => ({}));
      if (!finalResponse.ok) throw new Error([finalData.error, finalData.detail].filter(Boolean).join(" | ") || ("Final review HTTP " + finalResponse.status));
      const finalText = finalData.message?.content || finalData.response || "";
      if (!finalText) throw new Error("Ollama не вернула итоговую сверку всего графика.");
      let finalReview;
      try { finalReview = JSON.parse(finalText); }
      catch {
        await saveArchive(signal.symbol, archiveSessionId, [{ name: "stage-3-raw.txt", content: finalText }]);
        throw new Error("Некорректный JSON финального анализа: " + finalText.slice(0, 300));
      }
      await saveArchive(signal.symbol, archiveSessionId, [{ name: "stage-3-final.json", content: JSON.stringify(finalReview, null, 2) }]);
      const archiveSummary = {
        symbol: signal.symbol, timeframe: TIMEFRAME, model: model, sessionId: archiveSessionId,
        overview, coverage_plan: uniqueWindows.map(w => ({ index: w.index, from_candle: w.from + 1, to_candle: w.to, start_time: w.startTime, end_time: w.endTime })),
        detailed_analysis: detailedResults, final_review: finalReview, completedAt: new Date().toISOString()
      };
      await saveArchive(signal.symbol, archiveSessionId, [{ name: "summary.json", content: JSON.stringify(archiveSummary, null, 2) }]);
      renderVisualFindings(png, overview, detailedResults, zoomImages, zoomCandlesMeta, finalReview, candles.length, candles);
      const failedCount = detailedResults.filter(entry => entry.status === "not_processed").length;
      const reviewCount = detailedResults.filter(entry => entry.validation === "needs_review").length;
      setStatus("Трёхэтапный анализ завершён · " + signal.symbol + " · обработано участков: " + (detailedResults.length - failedCount) + "/" + detailedResults.length +
        (failedCount ? " · не обработано: " + failedCount : " · покрытие истории полное") +
        (reviewCount ? " · требуют проверки: " + reviewCount : " · формат ответов проверен") +
        " · итоговая сверка выполнена · архив: ollama-archive/" + archiveDirectory);
      if (result) result.textContent = JSON.stringify({ overview, coverage_plan: archiveSummary.coverage_plan, detailed_analysis: detailedResults, final_review: finalReview }, null, 2);
    } catch (error) {
      sent.delete(key);
      if (archiveSessionId) {
        await saveArchive(signal.symbol, archiveSessionId, [
          { name: "error.json", content: JSON.stringify({ symbol: signal.symbol, error: error.message || String(error), at: new Date().toISOString() }, null, 2) },
          { name: "summary.json", content: JSON.stringify({
            symbol: signal.symbol, timeframe: TIMEFRAME, model: model, sessionId: archiveSessionId,
            overview: overviewForArchive, coverage_plan: coveragePlanForArchive,
            detailed_analysis: detailedResultsForArchive, final_review: null,
            coverage_complete: false, final_review_error: error.message || String(error),
            savedAt: new Date().toISOString()
          }, null, 2) }
        ]);
      }
      setStatus("Ошибка визуального анализа · " + signal.symbol);
      if (result) result.textContent = error.message || String(error);
      console.error("[CryptoChart Ollama]", error);
    } finally {
      if (chart) chart.remove();
      if (host) host.remove();
      const next = queue.shift();
      if (next) {
        // Keep the worker busy while draining FIFO; never overwrite a pending model selection.
        void processSignal(next);
      } else {
        busy = false;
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
    if (!signal.manualRun && sent.has(key)) return;
    if (busy) {
      queue.push(signal);
      setStatus("В очереди Ollama: " + queue.length + " · " + signal.symbol + " · " + (signal.model || MODEL));
      return;
    }
    busy = true;
    void processSignal(signal);
  });

  function syncManualSymbols(symbolList) {
    const target = byId("ollamaManualSymbol");
    if (!target) return;
    const source = byId("symbolSelect");
    const values = Array.isArray(symbolList) && symbolList.length
      ? symbolList
      : source
        ? Array.from(source.options, option => option.value)
        : [];
    if (!values.length) return;
    const selected = target.value;
    target.replaceChildren(...values.map(symbol => {
      const option = document.createElement("option");
      option.value = symbol;
      option.textContent = symbol;
      return option;
    }));
    const current = source?.value;
    target.value = values.includes(selected) ? selected
      : values.includes(current) ? current
      : values[0];
  }

  window.addEventListener("cryptochart:symbols-ready", event => {
    syncManualSymbols(event.detail?.symbols);
  });
  window.addEventListener("cryptochart:ai-workshop-opened", () => syncManualSymbols());
  const sourceSelect = byId("symbolSelect");
  if (sourceSelect && typeof MutationObserver === "function") {
    const symbolObserver = new MutationObserver(() => syncManualSymbols());
    symbolObserver.observe(sourceSelect, { childList: true });
    sourceSelect.addEventListener("change", () => syncManualSymbols());
  }
  syncManualSymbols();

  document.addEventListener("click", event => {
    const button = event.target?.closest?.("#ollamaManualRun");
    if (!button) return;
    const symbol = byId("ollamaManualSymbol")?.value || "BTCUSDT";
    const customPrompt = byId("ollamaVisionPrompt")?.value.trim() || "";
    if (!customPrompt) {
      setStatus("Введите промт для анализа.");
      return;
    }
    setStatus("Запуск визуального анализа " + symbol + " · подготовка 1000 часовых свечей…");
    if (result) result.textContent = "Подготовка чистого графика для Ollama…";
    window.dispatchEvent(new CustomEvent("cryptochart:ollama-confirmed-entry", {
      detail: {
        symbol,
        model: MODEL,
        manualRun: true,
        quickVisionTest: true,
        customPrompt,
        signalTime: "manual-" + Date.now(),
        candles: []
      }
    }));
  });

  document.addEventListener("click", event => {
    const button = event.target?.closest?.("#ollamaPromptReset");
    if (!button) return;
    const field = byId("ollamaVisionPrompt");
    if (field) field.value = "Проанализируй выбранный актив на таймфрейме 1H. Найди одну наиболее значимую горизонтальную область по структурным реакциям цены. Затем исследуй повторные визиты к выбранному уровню. Один непрерывный эпизод взаимодействия с зоной — один визит. Новый самостоятельный подход засчитывай только после отдельного движения цены от области уровня или формирования самостоятельной локальной структуры, а затем разворота и возвращения к той же области. Не используй фиксированный процент отхода и обязательное число свечей. Для каждого визита и отхода указывай точные дату-время UTC и фактические OHLC-экстремумы. Не выдумывай данные. Если доказательств недостаточно, так и напиши. Логика симметрична для сопротивления и поддержки.";
  });

  if (location.hostname !== "localhost" && location.hostname !== "127.0.0.1") {
    setStatus("Локальная Ollama не подключена: открой CryptoChart через node dev-server.cjs.");
  }
})();
