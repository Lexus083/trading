// CryptoChart local development server with a same-origin Binance USD-M Futures proxy.
const http = require("node:http");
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

server.listen(PORT, () => {
  console.log(`CryptoChart local server: http://localhost:${PORT}`);
  console.log("Binance Futures API requests are routed through the local proxy.");
});
