/**
 * DSH-free portable backend entry for the knowledge-base plugin.
 *
 * Why this exists
 * ---------------
 * The HTTP handler and the product backend (lib/kb-api.mjs + lib/kb-sources/*)
 * have no DSH imports; only lib/index.js's exports (inject/Config/apply) are DSH
 * plugin glue. Other harnesses can use this module to start the SAME
 * /api/scholar-graph JSON surface without loading DSH:
 *
 *   - createPortableKbBackend(options) -> { handler, start, close, status }
 *   - createPortableKbHandler(options) -> Node (req,res) handler only
 *   - startPortableKbServer(options)   -> started backend (loopback by default)
 *   - `node lib/server.mjs --kb-root /path/to/knowledgement [--port 3110]`
 *
 * Configuration is injected without touching the DSH plugin path: a fresh
 * lib/index.js module instance is loaded with a cache-busting query while the
 * relevant environment variables (SG_KB_ROOT, KB_STATE_DIR, KB_SOURCES_DIR,
 * SG_PYTHON/KB_PYTHON, SG_AGENTERO_VAULT, KB_SCANSCI_BIN) are set for the
 * import only, then process.env is restored. Each instance keeps its own
 * captured root/state/python paths (see kb-api.mjs createKbApi capture).
 *
 * Security / protocol defaults:
 *   - binds 127.0.0.1 only unless host + allowNonLoopback:true are explicit;
 *   - no Origin header (curl/Node/other harness) is allowed;
 *   - a browser Origin must be same-origin (Host match) or in corsOrigins
 *     (exact list, or "*"); other origins get 403 origin_not_allowed;
 *   - OPTIONS preflight is answered with CORS headers (204) when allowed;
 *   - optional apiToken (or KB_PORTABLE_TOKEN) requires Authorization: Bearer
 *     or X-KB-Token on every API request (healthz stays open); never logged;
 *   - POST /kb-ingest-session returns an explicit 503 degradation: it needs the
 *     DSH workspaceRegistry and is unavailable in a portable backend.
 */
import { createServer } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveKbRoot, resolveStateDir } from "./kb-env.mjs";

export const PORTABLE_INNER_PREFIX = "/api/scholar-graph";
export const PORTABLE_VERSION = "0.2.4";
const DEFAULT_PORT = 3099;
const MAX_PORT = 65535;
const LOOPBACK_HOSTS = Object.freeze(["127.0.0.1", "::1", "localhost"]);
const CORS_ALLOW_METHODS = "GET, HEAD, POST, OPTIONS";
const CORS_ALLOW_HEADERS = "content-type, authorization, x-kb-token, idempotency-key";

let loadChain = Promise.resolve();
let instanceSeq = 0;

/** Load an isolated lib/index.js instance with env-based config injection. */
function loadHostModule(envPatch) {
  const task = async () => {
    const previous = new Map();
    for (const [key, value] of Object.entries(envPatch)) {
      if (typeof value !== "string") continue;
      previous.set(key, process.env[key]);
      process.env[key] = value;
    }
    try {
      instanceSeq += 1;
      const url = new URL("./index.js", import.meta.url);
      url.searchParams.set("portable", String(instanceSeq));
      return await import(url.href);
    } finally {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  };
  const next = loadChain.then(task, task);
  loadChain = next.then(() => undefined, () => undefined);
  return next;
}

function normalizeOrigins(value) {
  const raw = Array.isArray(value) ? value : (typeof value === "string" ? value.split(",") : []);
  const out = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const origin = item.trim();
    if (origin.length === 0) continue;
    if (origin === "*") {
      if (!out.includes("*")) out.push("*");
      continue;
    }
    if (/^https?:\/\/[^\s/]+$/i.test(origin) === false) {
      throw new Error("corsOrigins entry must be an exact origin like https://app.example or *: " + origin);
    }
    const normalized = origin.toLowerCase();
    if (!out.includes(normalized)) out.push(normalized);
  }
  if (out.includes("*")) return ["*"];
  return out;
}

function normalizeOptions(raw) {
  const options = raw !== null && typeof raw === "object" ? raw : {};
  const env = process.env;
  const kbRootRaw = options.kbRoot !== undefined ? options.kbRoot : resolveKbRoot(env);
  if (typeof kbRootRaw !== "string" || isAbsolute(kbRootRaw) === false) {
    throw new Error("kbRoot must be an absolute path");
  }
  const kbRoot = resolve(kbRootRaw);
  let rootStat = null;
  try { rootStat = statSync(kbRoot); } catch { rootStat = null; }
  if (rootStat === null || rootStat.isDirectory() !== true) {
    throw new Error("kbRoot is not a readable directory: " + kbRoot);
  }
  const stateDirRaw = options.stateDir !== undefined ? options.stateDir : resolveStateDir(env);
  if (typeof stateDirRaw !== "string" || isAbsolute(stateDirRaw) === false) {
    throw new Error("stateDir must be an absolute path");
  }
  const stateDir = resolve(stateDirRaw);
  const pythonRaw = options.pythonBin !== undefined
    ? options.pythonBin
    : (typeof env.KB_PYTHON === "string" && env.KB_PYTHON.length > 0
      ? env.KB_PYTHON
      : (typeof env.SG_PYTHON === "string" && env.SG_PYTHON.length > 0 ? env.SG_PYTHON : "python3"));
  if (typeof pythonRaw !== "string" || pythonRaw.trim().length === 0) {
    throw new Error("pythonBin must be a non-empty string");
  }
  const pythonBin = pythonRaw.trim();
  const routePrefixRaw = options.routePrefix !== undefined ? options.routePrefix : PORTABLE_INNER_PREFIX;
  if (typeof routePrefixRaw !== "string" || /^\/[A-Za-z0-9._~/-]*$/.test(routePrefixRaw) === false) {
    throw new Error("routePrefix must start with / and contain only URL path characters");
  }
  const routePrefix = routePrefixRaw.replace(/\/+$/, "") || "/";
  if (routePrefix === "/") throw new Error("routePrefix cannot be /") ;
  const corsOrigins = normalizeOrigins(options.corsOrigins !== undefined ? options.corsOrigins : env.KB_PORTABLE_CORS);
  const allowSameOrigin = options.allowSameOrigin !== false;
  const tokenRaw = options.apiToken !== undefined ? options.apiToken : env.KB_PORTABLE_TOKEN;
  let apiToken = null;
  if (tokenRaw !== undefined && tokenRaw !== null && tokenRaw !== "") {
    if (typeof tokenRaw !== "string" || tokenRaw.length > 512 || /[\u0000-\u001f\u007f]/.test(tokenRaw)) {
      throw new Error("apiToken must be a non-empty string without control characters");
    }
    apiToken = tokenRaw;
  }
  const hostRaw = options.host !== undefined ? options.host : "127.0.0.1";
  if (typeof hostRaw !== "string" || hostRaw.trim().length === 0) throw new Error("host must be a non-empty string");
  const host = hostRaw.trim();
  if (LOOPBACK_HOSTS.includes(host) === false && options.allowNonLoopback !== true) {
    throw new Error("host " + host + " is not loopback; pass allowNonLoopback:true explicitly to bind it");
  }
  const portRaw = options.port !== undefined ? options.port : (env.KB_PORTABLE_PORT !== undefined && env.KB_PORTABLE_PORT !== "" ? Number(env.KB_PORTABLE_PORT) : DEFAULT_PORT);
  if (!Number.isInteger(portRaw) || portRaw < 0 || portRaw > MAX_PORT) {
    throw new Error("port must be an integer 0..65535 (0 picks a free ephemeral port)");
  }
  const localRootsRaw = options.localRoots;
  let localRoots = null;
  if (localRootsRaw !== undefined && localRootsRaw !== null) {
    if (Array.isArray(localRootsRaw) === false || localRootsRaw.some((item) => typeof item !== "string" || isAbsolute(item) === false)) {
      throw new Error("localRoots must be an array of absolute paths");
    }
    localRoots = localRootsRaw.slice();
  }
  return {
    kbRoot,
    stateDir,
    pythonBin,
    routePrefix,
    corsOrigins,
    allowSameOrigin,
    apiToken,
    host,
    port: portRaw,
    allowNonLoopback: options.allowNonLoopback === true,
    localRoots,
    agenteroVaultRoot: typeof options.agenteroVaultRoot === "string" && isAbsolute(options.agenteroVaultRoot) ? resolve(options.agenteroVaultRoot) : null,
    scansciBin: typeof options.scansciBin === "string" && options.scansciBin.length > 0 ? options.scansciBin : null,
    exposeKbRoot: options.exposeKbRoot !== false
  };
}

function envPatchFor(config) {
  const patch = {
    SG_KB_ROOT: config.kbRoot,
    KB_STATE_DIR: config.stateDir,
    KB_SOURCES_DIR: config.stateDir,
    SG_PYTHON: config.pythonBin,
    KB_PYTHON: config.pythonBin
  };
  if (config.agenteroVaultRoot !== null) patch.SG_AGENTERO_VAULT = config.agenteroVaultRoot;
  if (config.scansciBin !== null) patch.KB_SCANSCI_BIN = config.scansciBin;
  return patch;
}

function appendVary(current, value) {
  const list = typeof current === "string" && current.length > 0 ? current.split(",").map((item) => item.trim()).filter(Boolean) : [];
  if (list.some((item) => item.toLowerCase() === value.toLowerCase()) === false) list.push(value);
  return list.join(", ");
}

function sendJson(res, status, body, method, extraHeaders) {
  if (res.writableEnded) return;
  if (res.headersSent) { try { res.end(); } catch { /* ignore */ } return; }
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...(extraHeaders || {})
  });
  if (String(method || "GET").toUpperCase() === "HEAD") res.end();
  else res.end(text);
}

function requestOrigin(req) {
  const raw = req !== null && req.headers && typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
  return raw.length > 0 ? raw.toLowerCase() : "";
}

function originAllowed(origin, req, config) {
  if (origin.length === 0) return true;
  if (config.corsOrigins.includes("*") || config.corsOrigins.includes(origin)) return true;
  if (config.allowSameOrigin === true) {
    const host = req.headers && typeof req.headers.host === "string" ? req.headers.host.trim().toLowerCase() : "";
    const encrypted = req.socket !== undefined && req.socket !== null && req.socket.encrypted === true;
    const proto = encrypted ? "https" : "http";
    if (host.length > 0 && origin === proto + "://" + host) return true;
  }
  return false;
}

function presentedToken(req) {
  const headers = req !== null && req.headers ? req.headers : {};
  const auth = typeof headers.authorization === "string" ? headers.authorization.trim() : "";
  const match = /^Bearer\s+(.+)$/i.exec(auth);
  if (match !== null) return match[1].trim();
  const alt = typeof headers["x-kb-token"] === "string" ? headers["x-kb-token"].trim() : "";
  return alt;
}

function tokenMatches(presented, expected) {
  if (typeof presented !== "string" || presented.length === 0) return false;
  const a = createHash("sha256").update(presented, "utf8").digest();
  const b = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(a, b);
}

/**
 * Build a DSH-free backend controller. No socket is opened until start().
 * @param {object} [rawOptions]
 */
export async function createPortableKbBackend(rawOptions) {
  const config = normalizeOptions(rawOptions);
  const host = await loadHostModule(envPatchFor(config));
  if (config.localRoots !== null && typeof host.setLocalRootsOverride === "function") {
    host.setLocalRootsOverride(config.localRoots);
  }
  const innerHandler = host.handler;
  if (typeof innerHandler !== "function") throw new Error("lib/index.js did not export an HTTP handler");

  let server = null;
  let starting = null;
  let actualPort = null;

  function status() {
    const running = server !== null && server.listening === true;
    const port = running ? actualPort : null;
    return {
      ok: true,
      service: "knowledge-base-portable-backend",
      mode: "portable",
      version: PORTABLE_VERSION,
      running,
      host: config.host,
      port,
      preferredPort: config.port,
      url: running ? "http://" + config.host + ":" + port + "/" : null,
      routePrefix: config.routePrefix,
      kbRoot: config.exposeKbRoot ? config.kbRoot : null,
      stateDir: config.stateDir,
      pythonBin: config.pythonBin,
      corsOrigins: config.corsOrigins.slice(),
      allowSameOrigin: config.allowSameOrigin,
      authRequired: config.apiToken !== null,
      capabilities: {
        sameApiAsDshPlugin: true,
        sources: true,
        ingestSession: false,
        dshWorkspaceRegistry: false,
        standaloneUi: false
      },
      staticDir: null,
      inDsh: false
    };
  }

  async function handler(req, res) {
    const method = typeof req.method === "string" ? req.method.toUpperCase() : "GET";
    const rawUrl = typeof req.url === "string" && req.url.length > 0 ? req.url : "/";
    let parsed;
    try {
      parsed = new URL(rawUrl, "http://127.0.0.1");
    } catch {
      sendJson(res, 400, { ok: false, error: { code: "bad_url", message: "unparsable request URL" } }, method);
      return;
    }
    const origin = requestOrigin(req);
    const allowed = originAllowed(origin, req, config);
    if (origin.length > 0 && allowed !== true) {
      sendJson(res, 403, {
        ok: false,
        error: {
          code: "origin_not_allowed",
          message: "请求 Origin 不在允许列表内（默认只允许同源或无 Origin 的本机客户端）",
          origin
        }
      }, method);
      return;
    }
    if (origin.length > 0 && allowed === true) {
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("vary", appendVary(res.getHeader("vary"), "Origin"));
    }
    if (method === "OPTIONS") {
      res.setHeader("allow", CORS_ALLOW_METHODS);
      if (origin.length > 0) {
        res.setHeader("access-control-allow-methods", CORS_ALLOW_METHODS);
        res.setHeader("access-control-allow-headers", CORS_ALLOW_HEADERS);
        res.setHeader("access-control-max-age", "600");
      }
      res.statusCode = 204;
      res.end();
      return;
    }
    if (parsed.pathname === "/healthz") {
      if (method !== "GET" && method !== "HEAD") {
        sendJson(res, 405, { ok: false, error: { code: "method_not_allowed", message: "use GET", allow: "GET" } }, method);
        return;
      }
      sendJson(res, 200, status(), method);
      return;
    }
    if (config.apiToken !== null && tokenMatches(presentedToken(req), config.apiToken) !== true) {
      sendJson(res, 401, {
        ok: false,
        error: { code: "unauthorized", message: "missing or invalid bearer token (Authorization: Bearer / X-KB-Token)" }
      }, method, { "www-authenticate": "Bearer" });
      return;
    }
    const prefix = config.routePrefix;
    const matches = parsed.pathname === prefix || parsed.pathname.startsWith(prefix + "/");
    if (matches !== true) {
      sendJson(res, 404, {
        ok: false,
        error: { code: "not_found", message: "not found; knowledge-base API lives under " + prefix }
      }, method);
      return;
    }
    const rest = parsed.pathname.slice(prefix.length).replace(/^\/+/, "");
    if (rest === "kb-ingest-session" && method === "POST") {
      sendJson(res, 503, {
        ok: false,
        error: {
          code: "ingest_session_unavailable",
          message: "可移植后端不依赖 DSH：/kb-ingest-session 需要 DSH workspaceRegistry 来校验 Knowledgement 工作区与会话草稿，此入口不可用。",
          hint: "请在 DSH 宿主上调用该路由；其他 harness 请自行在目标会话中构造提示词，再走既有入库流水线（kb_ingest_pdf / CLI）。",
          portable: true
        }
      }, method);
      return;
    }
    if (rest === "kb-standalone" && (method === "GET" || method === "HEAD")) {
      sendJson(res, 200, { ok: true, data: status() }, method);
      return;
    }
    const mapped = PORTABLE_INNER_PREFIX + (rest.length > 0 ? "/" + rest : "") + parsed.search;
    const previousUrl = req.url;
    req.url = mapped;
    try {
      await innerHandler(req, res);
    } finally {
      req.url = previousUrl;
    }
  }

  async function start() {
    if (server !== null && server.listening === true) return status();
    if (starting !== null) return starting;
    starting = (async () => {
      const instance = createServer((req, res) => {
        Promise.resolve(handler(req, res)).catch((error) => {
          const message = error instanceof Error ? error.message : String(error);
          try {
            if (!res.headersSent) sendJson(res, 500, { ok: false, error: { code: "internal_error", message } }, req.method || "GET");
            else if (!res.writableEnded) res.end();
          } catch { /* ignore */ }
        });
      });
      try {
        await new Promise((resolveListen, rejectListen) => {
          const onError = (error) => {
            instance.removeListener("listening", onListening);
            rejectListen(error);
          };
          const onListening = () => {
            instance.removeListener("error", onError);
            resolveListen();
          };
          instance.once("error", onError);
          instance.once("listening", onListening);
          instance.listen(config.port, config.host);
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error("portable backend could not listen on " + config.host + ":" + config.port + " (" + message + ")");
      }
      server = instance;
      const address = instance.address();
      actualPort = address !== null && typeof address === "object" ? address.port : config.port;
      return status();
    })().finally(() => { starting = null; });
    return await starting;
  }

  async function close() {
    if (server === null) return;
    const closing = server;
    server = null;
    actualPort = null;
    if (typeof closing.closeAllConnections === "function") closing.closeAllConnections();
    await new Promise((resolveClose) => closing.close(() => resolveClose()));
  }

  return {
    handler,
    start,
    close,
    status,
    config: Object.freeze({
      kbRoot: config.kbRoot,
      stateDir: config.stateDir,
      pythonBin: config.pythonBin,
      routePrefix: config.routePrefix,
      corsOrigins: Object.freeze(config.corsOrigins.slice()),
      allowSameOrigin: config.allowSameOrigin,
      authRequired: config.apiToken !== null,
      host: config.host,
      port: config.port
    })
  };
}

/** Node (req,res) handler only (mount it in any HTTP framework). */
export async function createPortableKbHandler(options) {
  const backend = await createPortableKbBackend(options);
  return backend.handler;
}

/** Create + start the loopback HTTP listener; returns the controller. */
export async function startPortableKbServer(options) {
  const backend = await createPortableKbBackend(options);
  await backend.start();
  return backend;
}

const USAGE = [
  "Usage: node lib/server.mjs --kb-root <dir> [options]",
  "",
  "Options:",
  "  --kb-root <dir>          knowledge-base root (default: $KB_ROOT / $SG_KB_ROOT / ~/knowledge-base)",
  "  --state-dir <dir>        state dir for settings/sources.json (KB_STATE_DIR / KB_SOURCES_DIR)",
  "  --python-bin <path>      Python executable for scripts (SG_PYTHON / KB_PYTHON)",
  "  --host <host>            listen host (default 127.0.0.1; non-loopback needs --allow-non-loopback)",
  "  --port <n>               listen port (default 3099; 0 picks a free ephemeral port)",
  "  --route-prefix <path>    external API prefix (default /api/scholar-graph)",
  "  --cors-origin <origin>   allowed browser origin; repeatable or comma-separated; * allows all",
  "  --token-file <file>      read bearer token from file (or env KB_PORTABLE_TOKEN)",
  "  --agentero-vault <dir>   Agentero vault root (SG_AGENTERO_VAULT)",
  "  --local-roots <a:b:...>  allowed read roots for GET /local-file",
  "  --scansci-bin <path>     scansci-pdf executable (KB_SCANSCI_BIN)",
  "  --allow-non-loopback     required together with a non-loopback --host",
  "  --check                  load config/module, print status JSON and exit (no listener)",
  "  --help                   show this help",
  "",
  "Routes: same /api/scholar-graph JSON API as the DSH plugin + GET /healthz.",
  "POST /kb-ingest-session is unavailable (503) because it needs the DSH workspaceRegistry.",
  ""
].join("\n");

function parseCliArgs(argv) {
  const raw = {};
  const origins = [];
  let help = false;
  let check = false;
  let tokenFile = null;
  const take = (index, flag) => {
    const value = argv[index + 1];
    if (typeof value !== "string" || value.startsWith("--")) throw new Error("missing value for " + flag);
    return value;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    let flag = arg;
    let inline = null;
    if (arg.startsWith("--") && arg.includes("=")) {
      const at = arg.indexOf("=");
      flag = arg.slice(0, at);
      inline = arg.slice(at + 1);
    }
    const valueOf = () => {
      if (inline !== null) return inline;
      const value = take(i, flag);
      i += 1;
      return value;
    };
    if (flag === "--help" || flag === "-h") { help = true; continue; }
    if (flag === "--check") { check = true; continue; }
    if (flag === "--allow-non-loopback") { raw.allowNonLoopback = true; continue; }
    if (flag === "--kb-root") { raw.kbRoot = valueOf(); continue; }
    if (flag === "--state-dir") { raw.stateDir = valueOf(); continue; }
    if (flag === "--python-bin") { raw.pythonBin = valueOf(); continue; }
    if (flag === "--host") { raw.host = valueOf(); continue; }
    if (flag === "--port") {
      const text = valueOf();
      if (/^[0-9]+$/.test(text) === false) throw new Error("--port must be an integer 0..65535");
      raw.port = Number(text);
      continue;
    }
    if (flag === "--route-prefix") { raw.routePrefix = valueOf(); continue; }
    if (flag === "--cors-origin") { origins.push(valueOf()); continue; }
    if (flag === "--token-file") { tokenFile = valueOf(); continue; }
    if (flag === "--agentero-vault") { raw.agenteroVaultRoot = valueOf(); continue; }
    if (flag === "--scansci-bin") { raw.scansciBin = valueOf(); continue; }
    if (flag === "--local-roots") {
      raw.localRoots = valueOf().split(":").map((item) => item.trim()).filter((item) => item.length > 0);
      continue;
    }
    throw new Error("unknown argument: " + arg);
  }
  if (origins.length > 0) raw.corsOrigins = origins;
  if (tokenFile !== null) {
    const token = readFileSync(resolve(tokenFile), "utf8").trim();
    if (token.length === 0) throw new Error("token file is empty: " + tokenFile);
    raw.apiToken = token;
  }
  return { options: raw, help, check };
}

async function cliMain(argv) {
  let parsed;
  try {
    parsed = parseCliArgs(argv);
  } catch (error) {
    process.stderr.write("kb-portable-server: " + (error instanceof Error ? error.message : String(error)) + "\n\n" + USAGE);
    process.exitCode = 2;
    return;
  }
  if (parsed.help) {
    process.stdout.write(USAGE);
    return;
  }
  const backend = await createPortableKbBackend(parsed.options);
  if (parsed.check) {
    process.stdout.write(JSON.stringify(backend.status()) + "\n");
    return;
  }
  const started = await backend.start();
  process.stdout.write(JSON.stringify({
    ok: true,
    service: "knowledge-base-portable-backend",
    url: started.url,
    api: started.url + started.routePrefix.replace(/^\//, ""),
    host: started.host,
    port: started.port,
    kbRoot: started.kbRoot,
    authRequired: started.authRequired,
    corsOrigins: started.corsOrigins
  }) + "\n");
  const shutdown = () => {
    backend.close().finally(() => { process.exitCode = 0; });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

const IS_MAIN = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (IS_MAIN === true) {
  cliMain(process.argv.slice(2)).catch((error) => {
    process.stderr.write("kb-portable-server: " + (error instanceof Error ? error.message : String(error)) + "\n");
    process.exitCode = 1;
  });
}
