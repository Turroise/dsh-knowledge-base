/**
 * Standalone Knowledge Base server.
 *
 * Why this exists
 * ---------------
 * The KB tabs normally live inside the DSH Web GUI. That shell is useful for
 * conversations, but it is a lot of chrome around a management surface, and the
 * graph tab competes with the session sidebar for horizontal space. This module
 * binds a *second*, loopback-only HTTP listener that serves a small static SPA
 * and reuses the exact JSON handler that feeds the DSH tabs.
 *
 * Deliberate non-goals:
 *   - no second data model: every request under ROUTE_PREFIX is handed to the
 *     same `handler` exported by lib/index.js;
 *   - no directory traversal: only files resolved inside `staticDir` are served;
 *   - no public exposure: the listener is bound to 127.0.0.1, never 0.0.0.0;
 *   - no silent port collision: a busy port walks a small fallback range and
 *     reports the real port through `/api/scholar-graph/kb-standalone`.
 */
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

const MIME = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2"
});

const DEFAULT_PORT = 3099;
const PORT_WINDOW = 10;

function isPort(value) {
  return Number.isInteger(value) && value > 0 && value < 65536;
}

function safeRel(pathname) {
  if (pathname === "/" || pathname === "") return "index.html";
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\u0000") || decoded.includes("\\")) return null;
  const rel = decoded.replace(/^\/+/, "");
  if (rel.split("/").includes("..")) return null;
  return rel;
}

/**
 * @param {object} options
 * @param {(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => unknown} options.handler
 * @param {string} options.routePrefix e.g. "/api/scholar-graph"
 * @param {string} options.staticDir absolute directory containing index.html
 * @param {number} [options.port] first candidate (default 3099 or KB_STANDALONE_PORT)
 * @param {string} [options.host] loopback only by default
 * @param {{info?: Function, warn?: Function}} [options.logger]
 */
export function createStandaloneServer(options) {
  const handler = options.handler;
  const routePrefix = String(options.routePrefix || "").replace(/\/+$/, "");
  const staticRoot = resolve(options.staticDir);
  const preferredPort = isPort(options.port)
    ? options.port
    : isPort(Number(process.env.KB_STANDALONE_PORT))
      ? Number(process.env.KB_STANDALONE_PORT)
      : DEFAULT_PORT;
  const host = options.host || "127.0.0.1";
  const logger = options.logger || {};
  const info = typeof logger.info === "function" ? logger.info : () => {};
  const warn = typeof logger.warn === "function" ? logger.warn : () => {};

  let server = null;
  let port = null;
  let startedAt = null;
  let lastError = null;
  let starting = null;
  let closed = false;

  function status() {
    return {
      running: server !== null && server.listening === true,
      host,
      port,
      url: port === null ? null : "http://" + host + ":" + port + "/",
      startedAt,
      preferredPort,
      lastError,
      staticDir: staticRoot
    };
  }

  function send(res, statusCode, body, type) {
    if (res.writableEnded) return;
    res.statusCode = statusCode;
    res.setHeader("content-type", type || "text/plain; charset=utf-8");
    res.setHeader("cache-control", "no-store");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.end(body);
  }

  function sendJson(res, statusCode, body) {
    send(res, statusCode, JSON.stringify(body), "application/json; charset=utf-8");
  }

  async function serveStatic(req, res, pathname) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("allow", "GET, HEAD");
      sendJson(res, 405, { ok: false, error: { code: "method_not_allowed", message: "static files are GET/HEAD only" } });
      return;
    }
    const rel = safeRel(pathname);
    if (rel === null) {
      sendJson(res, 400, { ok: false, error: { code: "bad_path", message: "invalid static path" } });
      return;
    }
    const absolute = resolve(staticRoot, rel);
    const inside = absolute === staticRoot || absolute.startsWith(staticRoot + sep);
    if (!inside) {
      sendJson(res, 403, { ok: false, error: { code: "forbidden", message: "path escapes the standalone root" } });
      return;
    }
    let infoStat;
    try {
      infoStat = await stat(absolute);
    } catch {
      send(res, 404, "not found");
      return;
    }
    if (!infoStat.isFile()) {
      send(res, 404, "not found");
      return;
    }
    let body;
    try {
      body = await readFile(absolute);
    } catch {
      send(res, 404, "not found");
      return;
    }
    res.statusCode = 200;
    res.setHeader("content-type", MIME[extname(absolute).toLowerCase()] || "application/octet-stream");
    res.setHeader("content-length", String(body.length));
    res.setHeader("cache-control", "no-store");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("content-security-policy",
      "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; " +
      "connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if (req.method === "HEAD") res.end();
    else res.end(body);
  }

  function listener(req, res) {
    if (closed) {
      sendJson(res, 503, { ok: false, error: { code: "closed", message: "standalone server is closing" } });
      return;
    }
    let pathname;
    try {
      pathname = new URL(req.url || "/", "http://" + host).pathname;
    } catch {
      sendJson(res, 400, { ok: false, error: { code: "bad_url", message: "invalid request URL" } });
      return;
    }
    if (pathname === "/healthz") {
      sendJson(res, 200, { ok: true, service: "knowledge-base-standalone", ...status() });
      return;
    }
    if (pathname === routePrefix || pathname.startsWith(routePrefix + "/")) {
      Promise.resolve().then(() => handler(req, res)).catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        warn("standalone api failed: " + message);
        if (!res.headersSent) sendJson(res, 500, { ok: false, error: { code: "internal", message } });
        else if (!res.writableEnded) res.destroy();
      });
      return;
    }
    void serveStatic(req, res, pathname);
  }

  async function start() {
    if (starting !== null) return starting;
    if (server !== null && server.listening) return status();
    starting = (async () => {
      const tried = [];
      for (let offset = 0; offset < PORT_WINDOW; offset += 1) {
        const candidate = preferredPort + offset;
        if (candidate > 65535) break;
        const candidateServer = createServer(listener);
        try {
          await new Promise((resolveListen, rejectListen) => {
            const onError = (error) => {
              candidateServer.removeListener("listening", onListening);
              rejectListen(error);
            };
            const onListening = () => {
              candidateServer.removeListener("error", onError);
              resolveListen();
            };
            candidateServer.once("error", onError);
            candidateServer.once("listening", onListening);
            candidateServer.listen(candidate, host);
          });
          server = candidateServer;
          port = candidate;
          startedAt = new Date().toISOString();
          lastError = null;
          info("standalone knowledge base listening on " + status().url);
          return status();
        } catch (error) {
          const code = error && error.code ? String(error.code) : "";
          tried.push(candidate + ":" + (code || "error"));
          try { candidateServer.close(); } catch { /* already closed */ }
          if (code !== "EADDRINUSE") {
            lastError = "listen failed on " + candidate + ": " + (error instanceof Error ? error.message : String(error));
            throw error;
          }
        }
      }
      lastError = "no free loopback port in " + preferredPort + ".." + (preferredPort + PORT_WINDOW - 1) + " (" + tried.join(", ") + ")";
      throw new Error(lastError);
    })().finally(() => {
      starting = null;
    });
    return await starting;
  }

  async function close() {
    closed = true;
    if (server === null) return;
    const closing = server;
    server = null;
    port = null;
    if (typeof closing.closeAllConnections === "function") closing.closeAllConnections();
    await new Promise((resolveClose) => closing.close(() => resolveClose()));
  }

  return { start, close, status, staticRoot, preferredPort };
}
