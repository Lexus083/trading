// CryptoChart local development server with a same-origin Binance USD-M Futures proxy.
const http = require("node:http");
const https = require("node:https");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 8000);
const BINANCE_HOSTS = [
  "https://fapi.binance.com",
  "https://fapi1.binance.com",
  "https://fapi2.binance.com",
  "https://fapi3.binance.com"
];
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2"
};

// Ollama is a single local model runner. Serialize requests to avoid overlapping
// image generations exhausting runner/RAM resources during the multi-pass analysis.
let ollamaQueue = Promise.resolve();
let ollamaRequestSequence = 0;
let ollamaActiveRequest = null;

async function proxyOllama(req, res) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk.toString("utf8");
    if (Buffer.byteLength(raw, "utf8") > 20 * 1024 * 1024) {
      res.writeHead(413, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Ollama request is too large." }));
      return;
    }
  }
  let payload;
  try { payload = JSON.parse(raw || "{}"); }
  catch {
    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Invalid JSON request." }));
    return;
  }
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.messages)) {
    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "A messages array is required." }));
    return;
  }

  const requestId = ++ollamaRequestSequence;
  const model = String(payload.model || "unspecified");
  const imageCount = payload.messages.reduce((count, message) =>
    count + (Array.isArray(message?.images) ? message.images.length : 0), 0);
  const requestBytes = Buffer.byteLength(raw, "utf8");
  const queuedAt = Date.now();
  console.log(`[Ollama #${requestId}] queued model=${model} images=${imageCount} bytes=${requestBytes}`);

  let releaseQueue;
  const previous = ollamaQueue;
  ollamaQueue = new Promise(resolve => { releaseQueue = resolve; });
  await previous;

  const startedAt = Date.now();
  const waitMs = startedAt - queuedAt;
  ollamaActiveRequest = { requestId, model, startedAt };
  console.log(`[Ollama #${requestId}] started after queue wait ${waitMs}ms`);

  try {
    // Use node:http rather than global fetch here: Undici's default
    // headersTimeout is about 300s and can expire during local vision inference,
    // even when AbortSignal.timeout is set to 600s.
    const upstreamResult = await new Promise((resolve, reject) => {
      const upstreamRequest = http.request("http://127.0.0.1:11434/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
          "Content-Length": Buffer.byteLength(raw, "utf8")
        },
        timeout: 900000
      }, upstreamResponse => {
        const chunks = [];
        upstreamResponse.on("data", chunk => chunks.push(Buffer.from(chunk)));
        upstreamResponse.on("end", () => resolve({
          status: upstreamResponse.statusCode || 502,
          contentType: upstreamResponse.headers["content-type"] || "application/json",
          body: Buffer.concat(chunks)
        }));
        upstreamResponse.on("error", reject);
      });
      upstreamRequest.on("timeout", () => {
        const timeoutError = new Error("Ollama request timed out after 900000ms of socket inactivity.");
        timeoutError.code = "OLLAMA_SOCKET_TIMEOUT";
        upstreamRequest.destroy(timeoutError);
      });
      upstreamRequest.on("error", reject);
      upstreamRequest.end(raw);
    });
    const durationMs = Date.now() - startedAt;
    console.log(`[Ollama #${requestId}] completed HTTP ${upstreamResult.status} in ${durationMs}ms responseBytes=${upstreamResult.body.length}`);
    if (!res.destroyed && !res.writableEnded) {
      res.writeHead(upstreamResult.status, {
        "Content-Type": upstreamResult.contentType,
        "Cache-Control": "no-store",
        "X-CryptoChart-Ollama-Request": String(requestId)
      });
      res.end(upstreamResult.body);
    } else {
      console.warn(`[Ollama #${requestId}] client disconnected before response delivery; upstream result was not retried.`);
    }
  } catch (error) {
    const durationMs = Date.now() - startedAt;
    console.error(`[Ollama #${requestId}] FAILED after ${durationMs}ms code=${error.cause?.code || "n/a"} name=${error.name} message=${error.message}`);
    if (!res.destroyed && !res.writableEnded) {
      res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({
        error: "Ошибка запроса к локальной Ollama.",
        detail: error.message,
        code: error.cause?.code || null,
        requestId,
        durationMs
      }));
    }
  } finally {
    ollamaActiveRequest = null;
    releaseQueue();
  }
}

async function saveOllamaArchive(req, res) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk.toString("utf8");
    if (raw.length > 60 * 1024 * 1024) {
      res.writeHead(413, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Archive request exceeds 60 MB." }));
      return;
    }
  }
  let payload;
  try { payload = JSON.parse(raw || "{}"); }
  catch { res.writeHead(400); res.end(JSON.stringify({ error: "Invalid archive JSON." })); return; }
  const safePart = value => String(value || "").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80);
  const symbol = safePart(payload.symbol);
  const sessionId = safePart(payload.sessionId);
  if (!symbol || !sessionId || !Array.isArray(payload.files) || !payload.files.length) {
    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "symbol, sessionId and files are required." })); return;
  }
  try {
    const directory = path.join(ROOT, "ollama-archive", symbol, sessionId);
    await fs.promises.mkdir(directory, { recursive: true });
    const saved = [];
    for (const file of payload.files) {
      const name = path.basename(String(file.name || ""));
      if (!/^[a-zA-Z0-9_-]+\.(png|json|txt)$/i.test(name)) continue;
      const data = file.encoding === "base64" ? Buffer.from(String(file.content || ""), "base64") : Buffer.from(String(file.content || ""), "utf8");
      await fs.promises.writeFile(path.join(directory, name), data);
      saved.push(name);
    }
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ ok: true, directory: path.relative(ROOT, directory), saved }));
  } catch (error) {
    res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Archive write failed.", detail: error.message }));
  }
}
async function proxyBinance(req, res, requestUrl) {
  const apiPath = requestUrl.pathname.slice("/api/binance".length) + requestUrl.search;
  if (!apiPath.startsWith("/fapi/")) {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Only Binance USD-M Futures /fapi endpoints are allowed.");
    return;
  }

  let lastError;
  let lastResponse = null;
  for (const host of BINANCE_HOSTS) {
    try {
      const upstream = await fetch(host + apiPath, {
        method: "GET",
        headers: { "Accept": "application/json" },
        signal: AbortSignal.timeout(15000)
      });
      const body = Buffer.from(await upstream.arrayBuffer());
      const retryable = [418, 429, 500, 502, 503, 504].includes(upstream.status);
      if (retryable) {
        lastResponse = {
          status: upstream.status,
          contentType: upstream.headers.get("content-type") || "application/json",
          body
        };
        console.warn("Binance proxy host returned HTTP", upstream.status, host, "— trying next host.");
        continue;
      }
      res.writeHead(upstream.status, {
        "Content-Type": upstream.headers.get("content-type") || "application/json",
        "Cache-Control": "no-store"
      });
      res.end(body);
      return;
    } catch (error) {
      lastError = error;
      console.warn("Binance proxy host failed:", host, error.message);
    }
  }

  if (lastResponse) {
    res.writeHead(lastResponse.status, {
      "Content-Type": lastResponse.contentType,
      "Cache-Control": "no-store"
    });
    res.end(lastResponse.body);
    return;
  }
  res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify({
    error: "All Binance Futures hosts failed",
    detail: lastError?.message || "Unknown upstream error"
  }));
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    if (url.pathname === "/api/ollama") {
      if (req.method !== "POST") {
        res.writeHead(405, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Method not allowed" }));
        return;
      }
      await proxyOllama(req, res);
      return;
    }

    if (url.pathname === "/api/ollama/archive") {
      if (req.method !== "POST") { res.writeHead(405); res.end("Method not allowed"); return; }
      await saveOllamaArchive(req, res);
      return;
    }

    if (url.pathname === "/api/ollama/references") {
      if (req.method !== "GET") { res.writeHead(405); res.end("Method not allowed"); return; }
      const directory = path.join(ROOT, "Ollama", "Эталоны");
      try {
        const entries = await fs.promises.readdir(directory, { withFileTypes: true });
        const allowed = new Set([".png", ".jpg", ".jpeg", ".webp"]);
        const files = [];
        for (const entry of entries) {
          if (!entry.isFile()) continue;
          const extension = path.extname(entry.name).toLowerCase();
          if (!allowed.has(extension)) continue;
          const fullPath = path.join(directory, entry.name);
          const stat = await fs.promises.stat(fullPath);
          if (stat.size > 8 * 1024 * 1024) continue;
          const data = await fs.promises.readFile(fullPath);
          files.push({
            name: entry.name,
            mimeType: extension === ".png" ? "image/png" : extension === ".webp" ? "image/webp" : "image/jpeg",
            base64: data.toString("base64"),
            bytes: stat.size
          });
          if (files.length >= 12) break;
        }
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ ok: true, directory: "Ollama/Эталоны", count: files.length, files }));
      } catch (error) {
        if (error.code === "ENOENT") {
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
          res.end(JSON.stringify({ ok: true, directory: "Ollama/Эталоны", count: 0, files: [], note: "Папка с эталонами пока не создана." }));
          return;
        }
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Не удалось прочитать изображения-эталоны.", detail: error.message }));
      }
      return;
    }

    if (url.pathname.startsWith("/api/binance")) {
      if (req.method !== "GET") {
        res.writeHead(405);
        res.end("Method not allowed");
        return;
      }
      await proxyBinance(req, res, url);
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    let pathname = decodeURIComponent(url.pathname);
    if (pathname === "/") pathname = "/index.html";
    const filePath = path.resolve(ROOT, "." + pathname);
    if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }

    fs.stat(filePath, (statError, stat) => {
      if (statError || !stat.isFile()) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not found");
        return;
      }
      res.writeHead(200, {
        "Content-Type": MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream",
        "Cache-Control": "no-cache"
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      fs.createReadStream(filePath).pipe(res);
    });
  } catch (error) {
    console.error("Local server error:", error);
    if (!res.headersSent) res.writeHead(500);
    res.end("Internal server error");
  }
});

server.on("upgrade", (req, clientSocket, head) => {
  let requestUrl;
  try { requestUrl = new URL(req.url, "http://localhost"); } catch { clientSocket.destroy(); return; }
  if (requestUrl.pathname !== "/ws/binance/stream") { clientSocket.end("HTTP/1.1 404 Not Found\\r\\nConnection: close\\r\\n\\r\\n"); return; }

  const connectionId = "BNWS-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
  const startedAt = Date.now();
  const streams = (requestUrl.searchParams.get("streams") || "").split("/").filter(Boolean);
  const upstreamPath = "/stream" + requestUrl.search;
  let upstreamSocketRef = null;
  let upstreamBytes = 0;
  let browserBytes = 0;
  let upstreamChunks = 0;
  let browserChunks = 0;
  let closedLogged = false;

  const logClose = (reason) => {
    if (closedLogged) return;
    closedLogged = true;
    console.log("[Binance WS " + connectionId + "] CLOSED", JSON.stringify({
      reason, durationMs: Date.now() - startedAt, streamCount: streams.length,
      upstreamBytes, upstreamChunks, browserBytes, browserChunks
    }));
  };

  console.log("[Binance WS " + connectionId + "] CONNECT", JSON.stringify({
    method: req.method, path: upstreamPath, streamCount: streams.length,
    streamsPreview: streams.slice(0, 5), urlLength: req.url.length,
    browserHeadBytes: head.length
  }));

  const upstreamRequest = https.request({
    hostname: "fstream.binance.com", port: 443, method: "GET",
    path: upstreamPath,
    headers: {
      Host: "fstream.binance.com", Connection: "Upgrade", Upgrade: "websocket",
      "Sec-WebSocket-Key": req.headers["sec-websocket-key"] || "",
      "Sec-WebSocket-Version": req.headers["sec-websocket-version"] || "13",
      ...(req.headers["sec-websocket-protocol"] ? { "Sec-WebSocket-Protocol": req.headers["sec-websocket-protocol"] } : {}),
      ...(req.headers["sec-websocket-extensions"] ? { "Sec-WebSocket-Extensions": req.headers["sec-websocket-extensions"] } : {})
    }
  });

  upstreamRequest.setTimeout(15000, () => {
    console.warn("[Binance WS " + connectionId + "] UPSTREAM REQUEST TIMEOUT");
    upstreamRequest.destroy(new Error("upstream handshake timeout"));
  });

  upstreamRequest.on("upgrade", (upstreamResponse, upstreamSocket, upstreamHead) => {
    upstreamSocketRef = upstreamSocket;
    const safeHeaders = {
      upgrade: upstreamResponse.headers.upgrade,
      connection: upstreamResponse.headers.connection,
      "sec-websocket-accept": upstreamResponse.headers["sec-websocket-accept"],
      "sec-websocket-protocol": upstreamResponse.headers["sec-websocket-protocol"],
      "sec-websocket-extensions": upstreamResponse.headers["sec-websocket-extensions"],
      date: upstreamResponse.headers.date,
      server: upstreamResponse.headers.server
    };
    console.log("[Binance WS " + connectionId + "] UPSTREAM UPGRADE", JSON.stringify({
      statusCode: upstreamResponse.statusCode, statusMessage: upstreamResponse.statusMessage,
      headers: safeHeaders, upstreamHeadBytes: upstreamHead.length
    }));

    const status = "HTTP/1.1 " + (upstreamResponse.statusCode || 101) + " " + (upstreamResponse.statusMessage || "Switching Protocols") + "\\r\\n";
    const headers = Object.entries(upstreamResponse.headers).filter(([name, value]) => value !== undefined).map(([name, value]) => name + ": " + value + "\\r\\n").join("");
    clientSocket.write(status + headers + "\\r\\n");
    if (head.length) upstreamSocket.write(head);
    if (upstreamHead.length) clientSocket.write(upstreamHead);

    upstreamSocket.on("data", chunk => {
      upstreamBytes += chunk.length;
      upstreamChunks++;
      if (upstreamChunks <= 4) {
        console.log("[Binance WS " + connectionId + "] UPSTREAM DATA", JSON.stringify({
          chunk: upstreamChunks, bytes: chunk.length, totalBytes: upstreamBytes,
          hexPreview: chunk.subarray(0, 32).toString("hex")
        }));
      }
    });
    clientSocket.on("data", chunk => {
      browserBytes += chunk.length;
      browserChunks++;
      if (browserChunks <= 3) {
        console.log("[Binance WS " + connectionId + "] BROWSER DATA", JSON.stringify({
          chunk: browserChunks, bytes: chunk.length, totalBytes: browserBytes,
          hexPreview: chunk.subarray(0, 24).toString("hex")
        }));
      }
    });

    upstreamSocket.on("end", () => logClose("upstream end"));
    upstreamSocket.on("close", hadError => logClose("upstream close; hadError=" + hadError));
    upstreamSocket.on("error", error => {
      console.warn("[Binance WS " + connectionId + "] UPSTREAM SOCKET ERROR:", error.message);
      if (!clientSocket.destroyed) clientSocket.destroy();
      logClose("upstream socket error");
    });
    clientSocket.on("end", () => logClose("browser end"));
    clientSocket.on("close", hadError => {
      if (upstreamSocketRef && !upstreamSocketRef.destroyed) upstreamSocketRef.destroy();
      logClose("browser close; hadError=" + hadError);
    });
    clientSocket.on("error", error => {
      console.warn("[Binance WS " + connectionId + "] BROWSER SOCKET ERROR:", error.message);
      if (!upstreamSocket.destroyed) upstreamSocket.destroy();
      logClose("browser socket error");
    });

    upstreamSocket.pipe(clientSocket);
    clientSocket.pipe(upstreamSocket);
  });

  upstreamRequest.on("response", response => {
    console.warn("[Binance WS " + connectionId + "] UPSTREAM HTTP RESPONSE", JSON.stringify({
      statusCode: response.statusCode, statusMessage: response.statusMessage,
      date: response.headers.date, retryAfter: response.headers["retry-after"]
    }));
    clientSocket.end("HTTP/1.1 " + (response.statusCode || 502) + " " + (response.statusMessage || "Bad Gateway") + "\\r\\nConnection: close\\r\\n\\r\\n");
    logClose("upstream rejected upgrade with HTTP " + response.statusCode);
  });
  upstreamRequest.on("error", error => {
    console.warn("[Binance WS " + connectionId + "] UPSTREAM REQUEST ERROR:", error.message);
    if (!clientSocket.destroyed) clientSocket.end("HTTP/1.1 502 Bad Gateway\\r\\nConnection: close\\r\\n\\r\\n");
    logClose("upstream request error");
  });
  clientSocket.on("error", error => {
    console.warn("[Binance WS " + connectionId + "] BROWSER SOCKET ERROR:", error.message);
    upstreamRequest.destroy();
    logClose("browser socket error before upgrade");
  });
  upstreamRequest.end();
});
server.listen(PORT, () => {
  console.log(`CryptoChart local server: http://localhost:${PORT}`);
  console.log("Binance Futures API requests are routed through the local proxy.");
});
