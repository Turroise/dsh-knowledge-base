/**
 * · 文献源路由表（挂在 /api/scholar-graph/kb-sources/* 之下）。
 *
 *   GET  kb-sources                      注册表（脱敏）与各源状态
 *   POST kb-sources/zotero/config        保存 read-only API key + 用户/群组库
 *   POST kb-sources/zotero/clear         清除 Zotero 凭据
 *   POST kb-sources/zotero/test          校验 key（GET /keys/current）
 *   GET  kb-sources/zotero/collections?limit&start
 *   GET  kb-sources/zotero/items?collection&recursive&limit&start
 *   GET  kb-sources/zotero/attachments?item=<key>
 *   GET  kb-sources/zotero/pdf?item=<key>           （base64，≤30MB）
 *   POST kb-sources/mendeley/config      保存 client_id/secret/redirect_uri/writeEnabled
 *   POST kb-sources/mendeley/clear
 *   POST kb-sources/mendeley/oauth/authorize-url   {state}
 *   POST kb-sources/mendeley/oauth/exchange        {code, redirectUri?}
 *   POST kb-sources/mendeley/oauth/refresh
 *   GET  kb-sources/mendeley/folders?all&limit&start   (folders keep parent_id/parentId)
 *   GET  kb-sources/mendeley/documents?folder&folder_id&recursive&limit&start
 *   GET  kb-sources/mendeley/files?document|file
 *   POST kb-sources/mendeley/folders/create        {name, parentId?|parent_id?}
 *   POST kb-sources/mendeley/documents/update      {id, patch}
 *   POST kb-sources/mendeley/documents/tags        {id, tags}
 *   GET  kb-sources/endnote/formats
 *   POST kb-sources/endnote/import                 {format?, text}
 *
 * Every handler returns {status, body}; nothing throws out of `handle`. Secrets
 * are read from the registry on demand and never echoed: responses are built
 * from `redactRegistry`, and upstream errors pass through `sanitizeText`.
 */
import { randomUUID } from "node:crypto";
import { resolveStorageDir, readRegistry, writeRegistry, saveSource, clearSource, redactRegistry, sourceOf, sanitizeText } from "./registry.mjs";
import { createZoteroClient, normalizeZoteroConfig } from "./zotero.mjs";
import { createMendeleyClient, normalizeMendeleyConfig, buildAuthorizeUrl, createPkcePair, MENDELEY_STATE_TTL_MS } from "./mendeley.mjs";
import { parseEndnote, ENDNOTE_FORMATS } from "./endnote.mjs";
import { createPreviewQueue } from "./preview.mjs";
import { createSyncService } from "./sync.mjs";
import { createAcquirer } from "./acquire.mjs";
import { compareLibraries, findDuplicates } from "./dedupe.mjs";
import { loadLocalLibrary, loadCloudLibrary } from "./library.mjs";

export const SOURCES_PREFIX = "kb-sources";

function logRow(source, row) {
  const counts = row !== null && typeof row === "object" && row.counts !== null && typeof row.counts === "object" ? row.counts : {};
  const atValue = row !== null && typeof row === "object" && Number.isFinite(row.at) ? new Date(row.at).toISOString() : null;
  const action = row !== null && typeof row === "object" && typeof row.action === "string" ? row.action : "unknown";
  const direction = row !== null && typeof row === "object" && typeof row.direction === "string" ? row.direction : null;
  if (action === "duplicate_block") {
    const duplicates = row !== null && typeof row === "object" && Array.isArray(row.duplicates) ? row.duplicates : [];
    const pieces = duplicates.map((entry) => {
      const title = typeof entry.title === "string" && entry.title.length > 0 ? entry.title : "(无标题)";
      const doi = typeof entry.doi === "string" && entry.doi.length > 0 ? "（DOI: " + entry.doi + "）" : "";
      const matchedTitle = typeof entry.matchedTitle === "string" && entry.matchedTitle.length > 0 ? "《" + entry.matchedTitle + "》" : "";
      const matchedBy = typeof entry.matchedBy === "string" && entry.matchedBy.length > 0 ? "（matchedBy: " + entry.matchedBy + "）" : "";
      return matchedTitle.length > 0
        ? title + doi + " · 与 " + matchedTitle + " 重复" + matchedBy
        : title + doi + " · 歧义/冲突，未写入" + matchedBy;
    });
    const dirLabel = direction === "to_local" ? "云端→本地" : (direction === "to_cloud" ? "本地→云端" : direction || "");
    return {
      at: atValue,
      action,
      key: atValue + "-" + action + "-" + String(row.at || ""),
      source,
      direction,
      message: "拦截重复论文：" + (pieces.length > 0 ? pieces.join("；") : "（无条目）") + (dirLabel.length > 0 ? " [" + dirLabel + "]" : ""),
      counts
    };
  }
  const parts = ["created", "updated", "blocked", "skipped", "conflict", "failed", "not_found"]
    .filter((key) => Number.isFinite(counts[key]) && counts[key] > 0)
    .map((key) => key + " " + String(counts[key]));
  const label = action === "mendeley_push" ? "Mendeley 推送" : action;
  return {
    at: atValue,
    action,
    key: atValue + "-" + action + "-" + String(row.at || ""),
    source,
    direction,
    message: label + (parts.length > 0 ? "：" + parts.join(" · ") : ""),
    counts
  };
}

function ok(data) {
  return { status: 200, body: { ok: true, data } };
}

function err(status, code, message, extra) {
  const error = { code, message };
  if (extra !== null && typeof extra === "object") Object.assign(error, extra);
  return { status, body: { ok: false, error } };
}

/** Minimal standalone HTML page for the OAuth redirect (no scripts, no data). */
function htmlPage(status, title, message, detail) {
  const esc = (value) => String(value === undefined || value === null ? "" : value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const body = [
    "<!doctype html>",
    '<html lang="zh-CN"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    "<title>" + esc(title) + "</title>",
    "<style>body{font:15px/1.6 system-ui,-apple-system,'Segoe UI',sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#faf9f7;color:#222}"
      + "main{max-width:32rem;padding:2rem;background:#fff;border:1px solid #e6e2dc;border-radius:10px}"
      + "h1{font-size:1.2rem;margin:0 0 .6rem}p{margin:.4rem 0}code{background:#f2efe9;padding:.1rem .3rem;border-radius:4px}</style>",
    "</head><body><main>",
    "<h1>" + esc(title) + "</h1>",
    "<p>" + esc(message) + "</p>",
    detail === undefined ? "" : "<p><code>" + esc(detail) + "</code></p>",
    "</main></body></html>"
  ].join("");
  return { status, html: body };
}

function requireString(body, key, max) {
  const value = body !== null && typeof body === "object" ? body[key] : undefined;
  if (typeof value !== "string" || value.trim().length === 0) return { ok: false, message: key + " 必须是非空字符串" };
  if (value.length > (max || 4096)) return { ok: false, message: key + " 过长" };
  return { ok: true, value: value.trim() };
}

export function createSourceRouter(opts) {
  const options = opts !== null && typeof opts === "object" ? opts : {};
  const storageDir = typeof options.storageDir === "string" && options.storageDir.startsWith("/")
    ? options.storageDir
    : resolveStorageDir(process.env);
  const fetchImpl = options.fetch;
  const now = typeof options.now === "function" ? options.now : Date.now;
  const kbRoot = typeof options.kbRoot === "string" && options.kbRoot.startsWith("/") ? options.kbRoot : "";
  const previews = createPreviewQueue({ storageDir, kbRoot, now });
  const acquirer = createAcquirer({
    kbRoot,
    scansciBin: typeof options.scansciBin === "string" ? options.scansciBin : undefined,
    runner: typeof options.acquireRunner === "function" ? options.acquireRunner : undefined,
    timeoutMs: Number.isFinite(options.acquireTimeoutMs) ? options.acquireTimeoutMs : undefined
  });
  const sync = createSyncService({
    storageDir,
    kbRoot,
    previews,
    now,
    zoteroOf: () => zoteroOf(regCache),
    mendeleyOf: () => mendeleyOf(regCache)
  });
  const sleep = typeof options.sleep === "function" ? options.sleep : undefined;

  let regCache = null;
  async function registry() {
    regCache = await readRegistry(storageDir);
    return regCache;
  }

  function sanitizer(reg) {
    return (text) => sanitizeText(text, reg);
  }

  function zoteroOf(reg) {
    const entry = sourceOf(reg, "zotero");
    if (entry === null || typeof entry.apiKey !== "string" || entry.apiKey.length === 0) return null;
    return createZoteroClient({ config: entry, fetch: fetchImpl, sanitize: sanitizer(reg) });
  }

  function mendeleyOf(reg) {
    const entry = sourceOf(reg, "mendeley");
    if (entry === null || typeof entry.clientId !== "string") return null;
    return {
      entry,
      client: createMendeleyClient({
        config: entry,
        fetch: fetchImpl,
        sanitize: sanitizer(reg),
        sleep,
        now,
        onTokens: async (tokens) => {
          await saveSource(storageDir, "mendeley", tokens);
        }
      })
    };
  }

  async function handle(request) {
    const req = request !== null && typeof request === "object" ? request : {};
    const method = typeof req.method === "string" ? req.method.toUpperCase() : "GET";
    const rawPath = typeof req.path === "string" ? req.path.replace(/^\/+/, "").replace(/\/+$/, "") : "";
    const query = req.query instanceof URLSearchParams ? req.query : new URLSearchParams();
    const body = req.body !== null && typeof req.body === "object" ? req.body : {};
    const headers = req.headers !== null && typeof req.headers === "object" ? req.headers : {};
    try {
      return await route(method, rawPath, query, body, headers);
    } catch (error) {
      const reg = await registry().catch(() => null);
      const message = sanitizeText(error && error.message ? error.message : String(error), reg);
      return err(500, "internal_error", message);
    }
  }

  async function route(method, path, query, body, headers) {
    const reg = await registry();
    if (path === "" || path === "registry" || path === "status") {
      if (method !== "GET") return methodNotAllowed("GET");
      const sources = redactRegistry(reg).sources;
      let logsBySource = { zotero: [], mendeley: [], endnote: [] };
      try {
        const auditResult = await sync.audit(200);
        const rows = auditResult !== null && auditResult.body && auditResult.body.data && Array.isArray(auditResult.body.data.entries)
          ? auditResult.body.data.entries
          : [];
        for (const id of ["zotero", "mendeley", "endnote"]) {
          logsBySource[id] = rows
            .filter((row) => row !== null && typeof row === "object" && row.source === id)
            .slice(0, 20)
            .map((row) => logRow(id, row));
        }
      } catch {
        logsBySource = { zotero: [], mendeley: [], endnote: [] };
      }
      return ok({
        sources: sources.map((entry) => ({ ...entry, logs: logsBySource[entry.id] || [] })),
        logs: logsBySource,
        endnoteFormats: ENDNOTE_FORMATS,
        note: "凭据只保存在 $DSH_HOME/storages/knowledge-base/sources.json（0600）；接口只返回“是否已配置”，不返回值本身。"
      });
    }

    /* ---------------- 对照 / 重复预检（只读） ---------------- */
    if (path === "compare") {
      if (method !== "GET") return methodNotAllowed("GET");
      const source = typeof query.get("source") === "string" ? query.get("source").trim() : "";
      if (["zotero", "mendeley", "endnote"].includes(source) === false) {
        return err(400, "invalid_source", "source 只支持 zotero|mendeley|endnote");
      }
      const batch = typeof query.get("batch") === "string" && query.get("batch").trim().length > 0 ? query.get("batch").trim() : undefined;
      let cloud;
      if (source === "zotero") cloud = await loadCloudLibrary("zotero", { zoteroClient: zoteroOf(reg) });
      else if (source === "mendeley") cloud = await loadCloudLibrary("mendeley", { mendeleyBundle: mendeleyOf(reg) });
      else cloud = await loadCloudLibrary("endnote", { previews, batch });
      if (cloud.ok !== true) return { status: cloud.status, body: cloud.body };
      const localRows = await loadLocalLibrary(kbRoot);
      const compared = compareLibraries(localRows, cloud.rows);
      const data = {
        source,
        scope: "all",
        generatedAt: new Date(now()).toISOString(),
        cloudApi: cloud.cloudApi === true,
        truncated: cloud.truncated === true,
        local: { total: compared.localTotal, items: compared.local },
        cloud: { total: compared.cloudTotal, items: compared.cloud },
        localOnly: compared.localOnly,
        cloudOnly: compared.cloudOnly,
        both: compared.both,
        ambiguous: compared.ambiguous,
        conflicts: compared.conflicts
      };
      if (cloud.batch !== undefined && cloud.batch !== null) data.batch = cloud.batch;
      if (typeof cloud.note === "string" && cloud.note.length > 0) data.note = cloud.note;
      return ok(data);
    }

    if (path === "duplicate-check") {
      if (method !== "POST") return methodNotAllowed("POST");
      const source = typeof body.source === "string" ? body.source.trim() : "";
      if (["zotero", "mendeley", "endnote"].includes(source) === false) {
        return err(400, "invalid_source", "source 只支持 zotero|mendeley|endnote");
      }
      const direction = typeof body.direction === "string" ? body.direction.trim() : "";
      if (["to_cloud", "to_local"].includes(direction) === false) {
        return err(400, "invalid_direction", "direction 只支持 to_cloud|to_local");
      }
      let items = Array.isArray(body.items) ? body.items : null;
      if (items === null && source === "endnote" && typeof body.batch === "string" && body.batch.trim().length > 0) {
        const loaded = await loadCloudLibrary("endnote", { previews, batch: body.batch.trim() });
        if (loaded.ok !== true) return { status: loaded.status, body: loaded.body };
        items = loaded.rows;
      }
      if (items === null || items.length === 0) return err(400, "empty_selection", "items 不能为空");
      let target;
      if (direction === "to_local") {
        target = await loadLocalLibrary(kbRoot);
      } else {
        if (source === "endnote") return err(409, "cloud_not_supported", "EndNote 没有云 API（仅文件导入/导出），不能推送到云端");
        const cloud = source === "zotero"
          ? await loadCloudLibrary("zotero", { zoteroClient: zoteroOf(reg) })
          : await loadCloudLibrary("mendeley", { mendeleyBundle: mendeleyOf(reg) });
        if (cloud.ok !== true) return { status: cloud.status, body: cloud.body };
        target = cloud.rows;
      }
      const found = findDuplicates(items, target);
      return ok({
        source,
        direction,
        checked: Array.isArray(items) ? items.length : 0,
        duplicates: found.duplicates,
        ambiguous: found.ambiguous
      });
    }

    /* ---------------- Zotero ---------------- */
    if (path === "zotero/config") {
      if (method !== "POST") return methodNotAllowed("POST");
      const normalized = normalizeZoteroConfig(body);
      if (normalized.ok !== true) return err(400, normalized.code, normalized.message);
      if (typeof normalized.config.apiKey !== "string" || normalized.config.apiKey.length === 0) {
        return err(400, "invalid_api_key", "apiKey 不能为空（zotero.org/settings/keys 自建 read-only key）");
      }
      if (/^[A-Za-z0-9]{8,64}$/.test(normalized.config.apiKey) === false) {
        return err(400, "invalid_api_key", "apiKey 格式不对（Zotero key 是 8–64 位字母数字）");
      }
      const saved = await saveSource(storageDir, "zotero", normalized.config);
      return ok({ saved: true, source: redactRegistry(saved).sources.find((item) => item.id === "zotero") });
    }
    if (path === "zotero/clear") {
      if (method !== "POST") return methodNotAllowed("POST");
      await clearSource(storageDir, "zotero");
      return ok({ cleared: true, source: "zotero" });
    }
    if (path === "zotero/test") {
      if (method !== "POST" && method !== "GET") return methodNotAllowed("POST");
      const client = zoteroOf(reg);
      if (client === null) return err(409, "source_not_configured", "Zotero 还没有配置 apiKey");
      return client.verify();
    }
    if (path === "zotero/collections") {
      if (method !== "GET") return methodNotAllowed("GET");
      const client = zoteroOf(reg);
      if (client === null) return err(409, "source_not_configured", "Zotero 还没有配置 apiKey");
      return client.collections({ limit: numberParam(query, "limit"), start: numberParam(query, "start") });
    }
    if (path === "zotero/items") {
      if (method !== "GET") return methodNotAllowed("GET");
      const client = zoteroOf(reg);
      if (client === null) return err(409, "source_not_configured", "Zotero 还没有配置 apiKey");
      return client.items({
        collection: query.get("collection") || undefined,
        recursive: boolParam(query, "recursive"),
        limit: numberParam(query, "limit"),
        start: numberParam(query, "start")
      });
    }
    if (path === "zotero/attachments") {
      if (method !== "GET") return methodNotAllowed("GET");
      const client = zoteroOf(reg);
      if (client === null) return err(409, "source_not_configured", "Zotero 还没有配置 apiKey");
      const item = query.get("item");
      if (!item) return err(400, "bad_request", "需要 item 参数（Zotero 条目 key）");
      return client.attachments(item);
    }
    if (path === "zotero/pdf") {
      if (method !== "GET") return methodNotAllowed("GET");
      const client = zoteroOf(reg);
      if (client === null) return err(409, "source_not_configured", "Zotero 还没有配置 apiKey");
      const item = query.get("item");
      if (!item) return err(400, "bad_request", "需要 item 参数（Zotero 条目 key）");
      return client.pdf(item);
    }

    /* ---------------- Mendeley ---------------- */
    /* ---- Mendeley redirect URI：GET .../mendeley/oauth/callback?code&state ----
       The browser lands here after the user approves the app. Everything is
       reused from mendeley.mjs (PKCE verifier + redirectUri from the pending
       record, exchange, token persistence); this route only renders the page.
       The token never appears in the HTML — not even on failure. */
    if (path === "mendeley/oauth/callback") {
      if (method !== "GET" && method !== "HEAD") return methodNotAllowed("GET");
      const bundle = mendeleyOf(reg);
      if (bundle === null) {
        return htmlPage(409, "Mendeley 未配置", "宿主还没有 client id。先在「文献源 → Mendeley」里保存应用凭据，再重新生成授权链接。");
      }
      const providerError = query.get("error");
      if (typeof providerError === "string" && providerError.length > 0) {
        const description = query.get("error_description") || "";
        return htmlPage(400, "授权未完成", "Mendeley 返回了错误，未写入任何令牌。", sanitizeText(providerError + (description.length > 0 ? "：" + description : ""), reg));
      }
      const code = query.get("code");
      const state = query.get("state");
      if (typeof code !== "string" || code.length === 0 || typeof state !== "string" || state.length === 0) {
        return htmlPage(400, "授权链接不完整", "回调缺少 code 或 state；请从「文献源 → Mendeley」重新生成授权链接。");
      }
      const pending = bundle.entry.oauthPending !== null && typeof bundle.entry.oauthPending === "object" ? bundle.entry.oauthPending : null;
      if (pending === null || typeof pending.state !== "string" || pending.state !== state) {
        return htmlPage(400, "state 不匹配", "这次回调对不上任何授权请求（可能已使用过、已过期，或来自另一个标签页）。请重新生成授权链接。");
      }
      if (Number.isFinite(pending.createdAt) && now() - pending.createdAt > MENDELEY_STATE_TTL_MS) {
        return htmlPage(400, "授权请求已过期", "授权请求超过 " + Math.round(MENDELEY_STATE_TTL_MS / 60000) + " 分钟。请重新生成授权链接。");
      }
      const exchanged = await bundle.client.exchange(code, {
        redirectUri: typeof pending.redirectUri === "string" ? pending.redirectUri : bundle.entry.redirectUri,
        codeVerifier: typeof pending.verifier === "string" ? pending.verifier : undefined
      });
      if (exchanged.status !== 200) {
        const message = exchanged.body !== null && typeof exchanged.body === "object" && exchanged.body.error !== undefined
          ? exchanged.body.error.message
          : "令牌交换失败";
        return htmlPage(exchanged.status === 401 ? 401 : 502, "令牌交换失败", "没有写入任何令牌。可回到「文献源 → Mendeley」重新生成授权链接。", sanitizeText(message, reg));
      }
      /* Single use: the pending record is removed only after a successful exchange. */
      const fresh = await registry();
      const entry = sourceOf(fresh, "mendeley");
      if (entry !== null) {
        delete entry.oauthPending;
        await writeRegistry(storageDir, fresh);
      }
      return htmlPage(200, "授权完成", "可以关闭这个窗口，回到知识库「文献源」页签查看连接状态。");
    }

    if (path === "mendeley/config") {
      if (method !== "POST") return methodNotAllowed("POST");
      const normalized = normalizeMendeleyConfig({ ...(sourceOf(reg, "mendeley") || {}), ...body });
      if (normalized.ok !== true) return err(400, normalized.code, normalized.message);
      const saved = await saveSource(storageDir, "mendeley", normalized.config);
      return ok({ saved: true, source: redactRegistry(saved).sources.find((item) => item.id === "mendeley") });
    }
    if (path === "mendeley/clear") {
      if (method !== "POST") return methodNotAllowed("POST");
      await clearSource(storageDir, "mendeley");
      return ok({ cleared: true, source: "mendeley" });
    }
    if (path === "mendeley/oauth/authorize-url") {
      if (method !== "POST") return methodNotAllowed("POST");
      const bundle = mendeleyOf(reg);
      if (bundle === null) return err(409, "source_not_configured", "Mendeley 还没有配置 clientId");
      const state = typeof body.state === "string" && body.state.length > 0 ? body.state : randomUUID();
      /* PKCE is on by default (S256); `pkce:false` exists only for a client that
         cannot compute the verifier, and even then `state` is still required. */
      const pkce = body.pkce === false ? null : createPkcePair();
      const createdAt = now();
      await saveSource(storageDir, "mendeley", {
        oauthPending: {
          state,
          verifier: pkce === null ? null : pkce.verifier,
          challenge: pkce === null ? null : pkce.challenge,
          redirectUri: bundle.entry.redirectUri,
          createdAt
        }
      });
      return ok({
        authorizeUrl: buildAuthorizeUrl(bundle.entry, {
          state,
          codeChallenge: pkce === null ? null : pkce.challenge,
          codeChallengeMethod: pkce === null ? null : pkce.method
        }),
        state,
        pkce: pkce !== null,
        redirectUri: bundle.entry.redirectUri,
        expiresAt: new Date(createdAt + MENDELEY_STATE_TTL_MS).toISOString(),
        note: "state 与 PKCE verifier 只存宿主 0600 注册表；用户需本人在 dev.mendeley.com 注册应用并点击授权。"
      });
    }
    if (path === "mendeley/oauth/exchange") {
      if (method !== "POST") return methodNotAllowed("POST");
      const bundle = mendeleyOf(reg);
      if (bundle === null) return err(409, "source_not_configured", "Mendeley 还没有配置 clientId/clientSecret");
      const code = requireString(body, "code", 2048);
      if (code.ok !== true) return err(400, "bad_request", code.message);
      const pending = bundle.entry.oauthPending !== null && typeof bundle.entry.oauthPending === "object" ? bundle.entry.oauthPending : null;
      if (pending !== null) {
        if (typeof pending.state !== "string" || pending.state !== String(body.state || "")) {
          return err(400, "state_mismatch", "state 与授权请求不匹配（可能过期或来自另一个标签页）；请重新生成授权链接");
        }
        if (Number.isFinite(pending.createdAt) && now() - pending.createdAt > MENDELEY_STATE_TTL_MS) {
          return err(400, "state_expired", "授权请求已超过 " + Math.round(MENDELEY_STATE_TTL_MS / 60000) + " 分钟；请重新生成授权链接");
        }
      }
      const exchanged = await bundle.client.exchange(code.value, {
        redirectUri: typeof body.redirectUri === "string" && body.redirectUri.length > 0 ? body.redirectUri : (pending !== null ? pending.redirectUri : undefined),
        codeVerifier: pending !== null && typeof pending.verifier === "string" ? pending.verifier : undefined
      });
      if (exchanged.status === 200) {
        /* Single-use: a replayed code must not find this pending record again. */
        const fresh = await registry();
        const entry = sourceOf(fresh, "mendeley");
        if (entry !== null) {
          delete entry.oauthPending;
          await writeRegistry(storageDir, fresh);
        }
      }
      return exchanged;
    }
    if (path === "mendeley/oauth/status") {
      if (method !== "GET") return methodNotAllowed("GET");
      const bundle = mendeleyOf(reg);
      if (bundle === null) return err(409, "source_not_configured", "Mendeley 还没有配置 clientId");
      const state = bundle.client.tokenState();
      return ok({
        source: "mendeley",
        configured: true,
        writeEnabled: bundle.entry.writeEnabled === true,
        ...state,
        pendingAuth: bundle.entry.oauthPending !== null && typeof bundle.entry.oauthPending === "object",
        expiresInMs: state.expiresAt === null ? null : Math.max(0, Date.parse(state.expiresAt) - now())
      });
    }
    if (path === "mendeley/oauth/refresh") {
      if (method !== "POST") return methodNotAllowed("POST");
      const bundle = mendeleyOf(reg);
      if (bundle === null) return err(409, "source_not_configured", "Mendeley 还没有配置");
      return bundle.client.refresh();
    }
    if (path === "mendeley/folders" || path === "mendeley/documents" || path === "mendeley/files") {
      if (method !== "GET") return methodNotAllowed("GET");
      const bundle = mendeleyOf(reg);
      if (bundle === null) return err(409, "source_not_configured", "Mendeley 还没有配置");
      if (typeof bundle.entry.accessToken !== "string" || bundle.entry.accessToken.length === 0) {
        return err(401, "unauthorized", "Mendeley 还没有 access_token；先完成 OAuth 授权");
      }
      if (path === "mendeley/folders") return bundle.client.folders({ all: boolParam(query, "all"), limit: numberParam(query, "limit"), start: numberParam(query, "start") });
      if (path === "mendeley/documents") {
        return bundle.client.documents({
          folder: query.get("folder") || query.get("folder_id") || undefined,
          recursive: boolParam(query, "recursive"),
          limit: numberParam(query, "limit"),
          start: numberParam(query, "start")
        });
      }
      return bundle.client.files({ document: query.get("document") || undefined, file: query.get("file") || undefined });
    }
    if (path === "mendeley/folders/create") {
      if (method !== "POST") return methodNotAllowed("POST");
      const bundle = mendeleyOf(reg);
      if (bundle === null) return err(409, "source_not_configured", "Mendeley 还没有配置");
      const parent = body.parentId !== undefined ? body.parentId : body.parent_id;
      const result = await bundle.client.createFolder(body.name, parent);
      return result;
    }
    if (path === "mendeley/documents/update") {
      if (method !== "POST") return methodNotAllowed("POST");
      const bundle = mendeleyOf(reg);
      if (bundle === null) return err(409, "source_not_configured", "Mendeley 还没有配置");
      return bundle.client.updateDocument(body.id, body.patch);
    }
    if (path === "mendeley/documents/tags") {
      if (method !== "POST") return methodNotAllowed("POST");
      const bundle = mendeleyOf(reg);
      if (bundle === null) return err(409, "source_not_configured", "Mendeley 还没有配置");
      return bundle.client.addTags(body.id, body.tags);
    }

    /* ---------------- EndNote ---------------- */
    if (path === "endnote/formats") {
      if (method !== "GET") return methodNotAllowed("GET");
      return ok({
        formats: [
          { id: "ris", label: "RIS (.ris/.txt)", note: "EndNote: File → Export → RefMan (RIS)" },
          { id: "xml", label: "EndNote XML (.xml)", note: "EndNote: File → Export → XML" }
        ],
        cloudApi: false,
        note: "EndNote 没有公开读 API（Clarivate 仅提供 C/C++ RSServices 与入站 Direct Export），只能导入用户导出的文件。"
      });
    }
    /* ---- H6 获取全文：先本地，再 scansci-pdf（legal_only），一次一篇 ---- */
    if (path === "acquire") {
      if (method !== "POST") return methodNotAllowed("POST");
      return acquirer.acquire(body);
    }

    /* ---- H5 双向同步：来源 → KB（预览队列 + inbox PDF） ---- */
    if (path === "zotero/import" || path === "mendeley/import" || path === "endnote/import-batch") {
      if (method !== "POST") return methodNotAllowed("POST");
      const source = path.startsWith("zotero/") ? "zotero" : (path.startsWith("mendeley/") ? "mendeley" : "endnote");
      if (source === "zotero") return sync.importFromZotero(body);
      if (source === "mendeley") return sync.importFromMendeley(body);
      /* EndNote 没有可选远端条目：导入已在 preview 队列里，这里只做确认/复用。 */
      const batchId = typeof body.batch === "string" ? body.batch : "";
      if (batchId.length === 0) return err(400, "empty_selection", "EndNote 导入需要 batch（先用 endnote/preview 解析文件）");
      return previews.get(batchId);
    }
    if (path === "mendeley/push") {
      if (method !== "POST") return methodNotAllowed("POST");
      const headerKey = headers["idempotency-key"] !== undefined ? headers["idempotency-key"] : headers["Idempotency-Key"];
      return sync.pushToMendeley({ ...body, idempotencyKey: body.idempotencyKey || (typeof headerKey === "string" ? headerKey : undefined) });
    }
    if (path === "zotero/push") {
      return err(403, "read_only_source", "Zotero 连接器是只读的：不提供写回（API key 只有读权限）");
    }
    if (path === "sync/audit") {
      if (method !== "GET") return methodNotAllowed("GET");
      return sync.audit(numberParam(query, "limit"));
    }

    /* ---- EndNote 预览队列（H3）：导入只在宿主侧排队，不写 knowledgement ---- */
    if (path === "endnote/preview") {
      if (method === "POST") return previews.buildBatch(body);
      if (method !== "GET") return methodNotAllowed("GET|POST");
      const batch = query.get("batch");
      return batch === null || batch === "" ? previews.list() : previews.get(batch);
    }
    if (path === "endnote/preview/drop") {
      if (method !== "POST") return methodNotAllowed("POST");
      return previews.drop(typeof body.batch === "string" ? body.batch : "");
    }
    if (path === "endnote/export") {
      if (method !== "GET") return methodNotAllowed("GET");
      return previews.exportPaper({ paper: query.get("paper") || "", format: query.get("format") || "ris" });
    }

    if (path === "endnote/import") {
      if (method !== "POST") return methodNotAllowed("POST");
      const text = body.text;
      if (typeof text !== "string" || text.length === 0) return err(400, "bad_request", "需要 text（RIS 或 EndNote XML 原文）");
      if (body.format !== undefined && body.format !== "ris" && body.format !== "xml") {
        return err(415, "unsupported_format", "format 只支持 ris|xml（留空则自动识别）");
      }
      const parsed = parseEndnote(text, typeof body.format === "string" ? body.format : undefined);
      if (parsed.ok !== true) {
        const status = parsed.code === "payload_too_large" ? 413 : 400;
        return err(status, parsed.code, parsed.message);
      }
      return ok({
        format: parsed.format,
        detected: parsed.detected,
        count: parsed.count,
        entries: parsed.entries,
        warnings: parsed.warnings,
        note: "只解析，不入库；条目需经预览/勾选后走既有入库流程。"
      });
    }

    return err(404, "unknown_endpoint", "未知的文献源端点：" + (path || "(root)") + "（可用：" + SOURCES_PREFIX + "/registry）");
  }

  return { handle, storageDir };
}

function numberParam(query, key) {
  const raw = query instanceof URLSearchParams ? query.get(key) : null;
  if (raw === null || raw === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? Math.trunc(value) : undefined;
}

function boolParam(query, key) {
  const raw = query instanceof URLSearchParams ? query.get(key) : null;
  if (raw === null || raw === "") return false;
  const lowered = raw.trim().toLowerCase();
  return lowered === "1" || lowered === "true" || lowered === "yes" || lowered === "on";
}

function methodNotAllowed(allow) {
  return {
    status: 405,
    body: { ok: false, error: { code: "method_not_allowed", message: "该方法不允许，请用 " + allow, allow } }
  };
}
