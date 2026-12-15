/**
 * H2 · Mendeley 连接器：Authorization Code + PKCE/state、token 生命周期、读写。
 *
 * 设计要点（全部可用注入的 fetch 离线验证）：
 *   - **授权**：`authorizeUrl()` 带 `state` 与 PKCE（S256 `code_challenge`）；state/verifier
 *     由 router 存在 0600 的注册表里，exchange 时校验并只用一次，10 分钟过期。
 *   - **令牌**：access/refresh token 只经 `onTokens()` 落到宿主 0600 文件；本模块从不
 *     返回它们，错误信息也由调用方注入的 `sanitize` 抹掉。
 *   - **刷新**：`expiresAt` 进入 60 s 窗口时先主动刷新；任何请求收到 401 时自动刷新
 *     并**只重试一次**（refresh 本身失败就把 401 原样上报）。
 *   - **429**：按 `Retry-After` 退避一次（≤5 s，`sleep` 可注入，测试不真等）。
 *   - **写**：只有 `writeEnabled:true` 才执行；白名单字段；不提供任何删除。
 */
import { createHash, randomBytes } from "node:crypto";
import { requestJson, nextLink } from "./http.mjs";
import { buildHierarchy, descendantIds, normalizeParentId, truthyFlag } from "./folders.mjs";

export const MENDELEY_BASE = "https://api.mendeley.com";
export const MENDELEY_AUTHORIZE_URL = "https://api.mendeley.com/oauth/authorize";
export const MENDELEY_TOKEN_URL = "https://api.mendeley.com/oauth/token";
export const MENDELEY_DEFAULT_REDIRECT = "http://127.0.0.1:3099/oauth/mendeley/callback";
export const MENDELEY_MAX_ITEMS = 100;
export const MENDELEY_STATE_TTL_MS = 10 * 60 * 1000;
export const MENDELEY_REFRESH_WINDOW_MS = 60 * 1000;
export const MENDELEY_MAX_BACKOFF_MS = 5000;
export const MENDELEY_PDF_MAX_BYTES = 40 * 1024 * 1024;

const ID_RE = /^[A-Za-z0-9-]{1,64}$/;
/** Fields the write API may touch. Everything else is refused before a request. */
export const MENDELEY_WRITABLE_FIELDS = Object.freeze(["title", "abstract", "tags", "keywords", "identifiers"]);

export function validMendeleyId(value) {
  return typeof value === "string" && ID_RE.test(value);
}

function base64url(buffer) {
  return buffer.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** PKCE S256 pair: 43–128 char verifier + its SHA-256 challenge. */
export function createPkcePair() {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge, method: "S256" };
}

export function normalizeMendeleyConfig(config) {
  const cfg = config !== null && typeof config === "object" ? config : {};
  const clientId = typeof cfg.clientId === "string" ? cfg.clientId.trim() : "";
  const clientSecret = typeof cfg.clientSecret === "string" ? cfg.clientSecret.trim() : "";
  const redirectUri = typeof cfg.redirectUri === "string" && cfg.redirectUri.length > 0
    ? cfg.redirectUri.trim()
    : MENDELEY_DEFAULT_REDIRECT;
  if (clientId.length === 0 || /^[A-Za-z0-9._-]{4,128}$/.test(clientId) === false) {
    return { ok: false, code: "invalid_client_id", message: "clientId 缺失或格式不对（dev.mendeley.com 自助注册获得）" };
  }
  if (/^https?:\/\/[^\s]+$/.test(redirectUri) === false && /^urn:ietf:wg:oauth:2.0:oob$/.test(redirectUri) === false) {
    return { ok: false, code: "invalid_redirect_uri", message: "redirectUri 必须是 http(s) URL 或 urn:ietf:wg:oauth:2.0:oob" };
  }
  return {
    ok: true,
    config: {
      kind: "mendeley",
      enabled: cfg.enabled !== false,
      writeEnabled: cfg.writeEnabled === true,
      clientId,
      clientSecret,
      redirectUri,
      accessToken: typeof cfg.accessToken === "string" ? cfg.accessToken : "",
      refreshToken: typeof cfg.refreshToken === "string" ? cfg.refreshToken : "",
      expiresAt: typeof cfg.expiresAt === "string" ? cfg.expiresAt : null
    }
  };
}

export function buildAuthorizeUrl(config, options) {
  const cfg = config !== null && typeof config === "object" ? config : {};
  const opts = options !== null && typeof options === "object" ? options : {};
  const params = new URLSearchParams({
    client_id: String(cfg.clientId || ""),
    redirect_uri: String(cfg.redirectUri || MENDELEY_DEFAULT_REDIRECT),
    response_type: "code",
    scope: "all"
  });
  if (typeof opts.state === "string" && opts.state.length > 0) params.set("state", opts.state);
  if (typeof opts.codeChallenge === "string" && opts.codeChallenge.length > 0) {
    params.set("code_challenge", opts.codeChallenge);
    params.set("code_challenge_method", opts.codeChallengeMethod === "plain" ? "plain" : "S256");
  }
  return MENDELEY_AUTHORIZE_URL + "?" + params.toString();
}

export function createMendeleyClient(opts) {
  const options = opts !== null && typeof opts === "object" ? opts : {};
  const config = options.config !== null && typeof options.config === "object" ? options.config : {};
  const fetchImpl = options.fetch;
  const sanitize = typeof options.sanitize === "function" ? options.sanitize : (text) => text;
  const onTokens = typeof options.onTokens === "function" ? options.onTokens : null;
  const sleep = typeof options.sleep === "function" ? options.sleep : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const now = typeof options.now === "function" ? options.now : Date.now;

  let tokens = {
    accessToken: typeof config.accessToken === "string" ? config.accessToken : "",
    refreshToken: typeof config.refreshToken === "string" ? config.refreshToken : "",
    expiresAt: typeof config.expiresAt === "string" ? config.expiresAt : null
  };

  function tokenExpiresAtMs() {
    if (tokens.expiresAt === null) return null;
    const value = Date.parse(tokens.expiresAt);
    return Number.isFinite(value) ? value : null;
  }

  function tokenExpired() {
    const at = tokenExpiresAtMs();
    return at !== null && at - now() <= MENDELEY_REFRESH_WINDOW_MS;
  }

  function form(payload) {
    return new URLSearchParams(payload).toString();
  }

  function basicAuth() {
    return "Basic " + Buffer.from(String(config.clientId || "") + ":" + String(config.clientSecret || "")).toString("base64");
  }

  async function tokenRequest(payload) {
    return requestJson({
      url: MENDELEY_TOKEN_URL,
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
        authorization: basicAuth()
      },
      body: form(payload),
      fetch: fetchImpl,
      sanitize
    });
  }

  async function persistTokens(doc) {
    const next = {
      accessToken: typeof doc.access_token === "string" ? doc.access_token : "",
      refreshToken: typeof doc.refresh_token === "string" ? doc.refresh_token : "",
      expiresAt: Number.isFinite(doc.expires_in) ? new Date(now() + Math.trunc(doc.expires_in) * 1000).toISOString() : null
    };
    if (next.accessToken.length === 0) return false;
    const merged = {
      accessToken: next.accessToken,
      refreshToken: next.refreshToken.length > 0 ? next.refreshToken : tokens.refreshToken,
      expiresAt: next.expiresAt
    };
    tokens = merged;
    if (typeof onTokens !== "function") return false;
    await onTokens(merged);
    return true;
  }

  function storageUnavailable() {
    return { status: 502, body: { ok: false, error: { code: "storage_unavailable", message: "宿主没有可用的 token 存储" } } };
  }

  /** Exchange an authorization code; `codeVerifier` completes the PKCE pair. */
  async function exchange(code, extra) {
    const opts2 = extra !== null && typeof extra === "object" ? extra : {};
    const payload = {
      grant_type: "authorization_code",
      code: String(code || ""),
      redirect_uri: String(opts2.redirectUri || config.redirectUri || MENDELEY_DEFAULT_REDIRECT)
    };
    if (typeof opts2.codeVerifier === "string" && opts2.codeVerifier.length > 0) payload.code_verifier = opts2.codeVerifier;
    const response = await tokenRequest(payload);
    if (response.ok !== true) return response;
    if (typeof onTokens !== "function") return storageUnavailable();
    await persistTokens(response.json);
    return {
      status: 200,
      body: {
        ok: true,
        data: {
          source: "mendeley",
          configured: true,
          hasAccessToken: tokens.accessToken.length > 0,
          hasRefreshToken: tokens.refreshToken.length > 0,
          expiresAt: tokens.expiresAt
        }
      }
    };
  }

  /** Force a refresh now (also used by the 401 path). */
  async function refresh() {
    if (tokens.refreshToken.length === 0) {
      return { status: 409, body: { ok: false, error: { code: "source_not_configured", message: "没有 refresh_token；先完成一次授权" } } };
    }
    const response = await tokenRequest({ grant_type: "refresh_token", refresh_token: tokens.refreshToken });
    if (response.ok !== true) return response;
    if (typeof onTokens !== "function") return storageUnavailable();
    await persistTokens(response.json);
    return {
      status: 200,
      body: {
        ok: true,
        data: {
          source: "mendeley",
          refreshed: true,
          hasAccessToken: tokens.accessToken.length > 0,
          expiresAt: tokens.expiresAt
        }
      }
    };
  }

  /** Refresh when the token is inside the 60 s window; failures surface as 401. */
  async function ensureFresh() {
    if (tokens.accessToken.length === 0) {
      return { status: 401, body: { ok: false, error: { code: "unauthorized", message: "Mendeley 还没有 access_token；先完成 OAuth 授权" } } };
    }
    if (tokenExpired() === false) return null;
    if (tokens.refreshToken.length === 0) return null;
    const refreshed = await refresh();
    if (refreshed.status !== 200) return refreshed;
    return null;
  }

  function authHeaders(accept) {
    return {
      authorization: "Bearer " + tokens.accessToken,
      accept: accept || "application/vnd.mendeley-folder.1+json"
    };
  }

  /**
   * One authenticated call with the two retry rules:
   *   401 → refresh once, retry once;  429 → wait Retry-After (≤5 s), retry once.
   */
  async function call(path, init) {
    const fresh = await ensureFresh();
    if (fresh !== null) return fresh;
    const request = () => requestJson({
      url: MENDELEY_BASE + path,
      method: init.method || "GET",
      headers: { ...authHeaders(init.accept), ...(init.headers || {}) },
      body: init.body,
      redirect: init.redirect,
      fetch: fetchImpl,
      sanitize
    });
    let response = await request();
    if (response.ok === true) return { ok: true, response };
    if (response.status === 401 && tokens.refreshToken.length > 0) {
      const refreshed = await refresh();
      if (refreshed.status !== 200) return refreshed;
      response = await request();
      if (response.ok === true) return { ok: true, response };
      return response;
    }
    if (response.status === 429) {
      const hint = response.body.error.retry_after_ms;
      const delay = Number.isFinite(hint) ? Math.min(MENDELEY_MAX_BACKOFF_MS, Math.max(0, hint)) : 1000;
      await sleep(delay);
      const retried = await request();
      if (retried.ok === true) return { ok: true, response: retried };
      return retried;
    }
    return response;
  }

  async function get(path, accept, extra) {
    const result = await call(path, { accept, headers: extra });
    if (result.ok !== true) return result;
    return result.response;
  }

  async function folders(query) {
    const q = query !== null && typeof query === "object" ? query : {};
    const limit = Math.min(MENDELEY_MAX_ITEMS, Math.max(1, Number.isFinite(q.limit) ? Math.trunc(q.limit) : 50));
    const start = Number.isFinite(q.start) && q.start > 0 ? Math.trunc(q.start) : 0;
    const all = truthyFlag(q.all) || truthyFlag(q.recursive);
    const maxPages = all ? 10 : 1;
    const list = [];
    let cursor = start;
    let nextStart = null;
    let total = null;
    for (let page = 0; page < maxPages; page += 1) {
      const response = await get("/folders?limit=" + limit + "&start=" + cursor, "application/vnd.mendeley-folder.1+json");
      if (response.ok !== true) return response;
      const rows = Array.isArray(response.json) ? response.json : [];
      for (const row of rows) {
        const parent = normalizeParentId(row.parent_id !== undefined ? row.parent_id : row.parentId);
        list.push({
          id: typeof row.id === "string" ? row.id : null,
          name: typeof row.name === "string" ? row.name : "",
          /* Both spellings are kept: Mendeley's raw parent_id and the camelCase
             alias used before R18 (existing clients keep working). */
          parentId: parent,
          parent_id: parent
        });
      }
      if (total === null) total = headerCount(response.headers);
      const hasNext = nextLink(response.headers) !== null;
      cursor += rows.length;
      if (hasNext === false || rows.length === 0) {
        nextStart = null;
        break;
      }
      nextStart = cursor;
    }
    const hierarchy = buildHierarchy(list, { idKey: "id", parentKey: "parentId" });
    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        data: {
          source: "mendeley",
          folders: hierarchy.rows,
          tree: hierarchy.tree,
          count: hierarchy.rows.length,
          total,
          nextStart,
          all
        }
      }
    };
  }

  async function documents(query) {
    const q = query !== null && typeof query === "object" ? query : {};
    const limit = Math.min(MENDELEY_MAX_ITEMS, Math.max(1, Number.isFinite(q.limit) ? Math.trunc(q.limit) : 50));
    const start = Number.isFinite(q.start) && q.start > 0 ? Math.trunc(q.start) : 0;
    const folder = typeof q.folder === "string" && q.folder.length > 0 ? q.folder : null;
    const recursive = truthyFlag(q.recursive);
    if (folder !== null && validMendeleyId(folder) !== true) return badId("folder");
    if (folder !== null && recursive) {
      /* Nested folders: /documents?folder_id=<id> returns that folder's own
         documents; merge every descendant folder here (deduped by document id). */
      const allFolders = await folders({ limit: MENDELEY_MAX_ITEMS, start: 0, all: true });
      if (allFolders.ok !== true) return allFolders;
      const folderIds = descendantIds(allFolders.body.data.folders, folder, { idKey: "id", parentKey: "parentId" });
      const seen = new Set();
      const docsOut = [];
      for (const folderId of folderIds) {
        const response = await get("/documents?limit=" + limit + "&start=0&view=all&folder_id=" + encodeURIComponent(folderId), "application/vnd.mendeley-document.1+json");
        if (response.ok !== true) return response;
        const rows = Array.isArray(response.json) ? response.json : [];
        for (const row of rows) {
          const mapped = mapDocument(row);
          const dedupe = mapped.id === null ? "row:" + docsOut.length : mapped.id;
          if (seen.has(dedupe)) continue;
          seen.add(dedupe);
          docsOut.push(mapped);
        }
      }
      return {
        ok: true,
        status: 200,
        body: {
          ok: true,
          data: {
            source: "mendeley",
            documents: docsOut.slice(0, limit),
            count: docsOut.slice(0, limit).length,
            total: docsOut.length,
            nextStart: null,
            folder,
            recursive: true,
            folderIds
          }
        }
      };
    }
    let path = "/documents?limit=" + limit + "&start=" + start + "&view=all";
    if (folder !== null) path += "&folder_id=" + encodeURIComponent(folder);
    const response = await get(path, "application/vnd.mendeley-document.1+json");
    if (response.ok !== true) return response;
    const rows = Array.isArray(response.json) ? response.json : [];
    const list = rows.map((row) => ({
      id: typeof row.id === "string" ? row.id : null,
      title: typeof row.title === "string" ? row.title : "",
      year: Number.isFinite(row.year) ? row.year : null,
      type: typeof row.type === "string" ? row.type : null,
      doi: row.identifiers && typeof row.identifiers.doi === "string" ? row.identifiers.doi : null,
      authors: Array.isArray(row.authors) ? row.authors.slice(0, 50).map((author) => ({
        firstName: typeof author.first_name === "string" ? author.first_name : "",
        lastName: typeof author.last_name === "string" ? author.last_name : ""
      })) : [],
      tags: Array.isArray(row.tags) ? row.tags.slice(0, 50) : [],
      fileAttached: Array.isArray(row.file_attached) ? row.file_attached.length > 0 : row.file_attached === true,
      folderIds: Array.isArray(row.folder_ids) ? row.folder_ids.filter((id) => typeof id === "string" && id.length > 0) : []
    }));
    const data = {
      source: "mendeley",
      documents: list,
      count: list.length,
      total: headerCount(response.headers),
      nextStart: nextLink(response.headers) === null ? null : start + list.length,
      recursive: false
    };
    if (folder !== null) data.folder = folder;
    return { ok: true, status: 200, body: { ok: true, data } };
  }

  /** One document by id (metadata only). */
  async function document(id) {
    if (validMendeleyId(id) !== true) return badId("document");
    const response = await get("/documents/" + id, "application/vnd.mendeley-document.1+json");
    if (response.ok !== true) return response;
    return { ok: true, status: 200, body: { ok: true, data: { source: "mendeley", document: mapDocument(response.json) } } };
  }

  /** All user documents (bounded), used for DOI/title matching — read-only. */
  async function allDocuments(query) {
    const q = query !== null && typeof query === "object" ? query : {};
    const limit = Math.min(MENDELEY_MAX_ITEMS, Math.max(1, Number.isFinite(q.limit) ? Math.trunc(q.limit) : 100));
    const maxPages = Number.isFinite(q.pages) ? Math.max(1, Math.min(10, Math.trunc(q.pages))) : 5;
    const out = [];
    let start = 0;
    for (let page = 0; page < maxPages; page += 1) {
      const response = await get("/documents?limit=" + limit + "&start=" + start + "&view=all", "application/vnd.mendeley-document.1+json");
      if (response.ok !== true) return response;
      const rows = Array.isArray(response.json) ? response.json : [];
      for (const row of rows) out.push(mapDocument(row));
      if (rows.length < limit || nextLink(response.headers) === null) break;
      start += rows.length;
    }
    return { ok: true, status: 200, body: { ok: true, data: { source: "mendeley", documents: out, count: out.length } } };
  }

  async function files(query) {
    const q = query !== null && typeof query === "object" ? query : {};
    const documentId = typeof q.document === "string" ? q.document : "";
    const fileId = typeof q.file === "string" ? q.file : "";
    if (documentId.length > 0 && fileId.length > 0) return badRequest("document 与 file 只能给一个");
    if (documentId.length > 0 && validMendeleyId(documentId) !== true) return badId("document");
    if (fileId.length > 0 && validMendeleyId(fileId) !== true) return badId("file");
    if (documentId.length === 0 && fileId.length === 0) return badRequest("需要 document 或 file 参数");
    const path = fileId.length > 0 ? "/files/" + fileId : "/files?document_id=" + encodeURIComponent(documentId);
    const response = await get(path, "application/vnd.mendeley-file.1+json");
    if (response.ok !== true) return response;
    const rows = Array.isArray(response.json) ? response.json : (response.json === null ? [] : [response.json]);
    const list = rows.map((row) => ({
      id: typeof row.id === "string" ? row.id : null,
      documentId: typeof row.document_id === "string" ? row.document_id : null,
      filename: typeof row.filename === "string" ? row.filename : "",
      contentType: typeof row.content_type === "string" ? row.content_type : "",
      size: Number.isFinite(row.size) ? row.size : null
    }));
    return { ok: true, status: 200, body: { ok: true, data: { source: "mendeley", files: list, count: list.length } } };
  }

  function writeGuard() {
    if (config.writeEnabled !== true) {
      return { status: 403, body: { ok: false, error: { code: "write_disabled", message: "Mendeley 写 API 未启用（config.writeEnabled=false）" } } };
    }
    return null;
  }

  async function send(method, path, payload, accept) {
    const result = await call(path, {
      method,
      accept,
      headers: { "content-type": accept },
      body: JSON.stringify(payload)
    });
    if (result.ok !== true) return result;
    return result.response;
  }

  async function createFolder(name, parentId) {
    const guard = writeGuard();
    if (guard !== null) return guard;
    if (typeof name !== "string" || name.trim().length === 0 || name.length > 200) return badRequest("name 必须是 1..200 字符");
    const parent = normalizeParentId(parentId);
    if (parentId !== undefined && parentId !== null && parentId !== "" && parent === null) return badId("parent");
    if (parent !== null && validMendeleyId(parent) !== true) return badId("parent");
    const payload = { name: name.trim() };
    if (parent !== null) payload.parent_id = parent;
    const response = await send("POST", "/folders", payload, "application/vnd.mendeley-folder.1+json");
    if (response.ok !== true) return response;
    const row = response.json !== null && typeof response.json === "object" ? response.json : {};
    const createdParent = normalizeParentId(row.parent_id !== undefined ? row.parent_id : (parent !== null ? parent : null));
    return {
      status: 200,
      body: {
        ok: true,
        data: {
          source: "mendeley",
          created: {
            id: typeof row.id === "string" ? row.id : null,
            name: typeof row.name === "string" ? row.name : name.trim(),
            parentId: createdParent,
            parent_id: createdParent
          }
        }
      }
    };
  }

  /** Patch metadata; only MENDELEY_WRITABLE_FIELDS may be present. */
  async function updateDocument(id, patch) {
    const guard = writeGuard();
    if (guard !== null) return guard;
    if (validMendeleyId(id) !== true) return badId("document");
    if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return badRequest("patch 必须是对象");
    const clean = {};
    for (const key of Object.keys(patch)) {
      if (MENDELEY_WRITABLE_FIELDS.includes(key) === false) return badRequest("不允许写字段 " + key + "（只允许 " + MENDELEY_WRITABLE_FIELDS.join("|") + "）");
      clean[key] = patch[key];
    }
    if (Object.keys(clean).length === 0) return badRequest("patch 至少给一个字段");
    const response = await send("PATCH", "/documents/" + id, clean);
    if (response.ok !== true) return response;
    return { status: 200, body: { ok: true, data: { source: "mendeley", updated: id, fields: Object.keys(clean) } } };
  }

  /** Create a document (write API; additive only). */
  async function createDocument(payload) {
    const guard = writeGuard();
    if (guard !== null) return guard;
    const doc = payload !== null && typeof payload === "object" ? payload : {};
    const clean = {};
    for (const key of Object.keys(doc)) {
      /* authors are part of a document's create payload; they are not in the
         update whitelist (metadata edits never reorder authorship here). */
      if (MENDELEY_WRITABLE_FIELDS.includes(key) === false && key !== "authors" && key !== "type") return badRequest("不允许写字段 " + key);
      clean[key] = doc[key];
    }
    if (typeof clean.title !== "string" || clean.title.trim().length === 0) return badRequest("创建 document 至少要有 title");
    clean.type = "journal";
    const response = await send("POST", "/documents", clean);
    if (response.ok !== true) return response;
    const row = response.json !== null && typeof response.json === "object" ? response.json : {};
    return { status: 200, body: { ok: true, data: { source: "mendeley", created: { id: typeof row.id === "string" ? row.id : null, title: typeof row.title === "string" ? row.title : clean.title } } } };
  }

  /** Add a document to a folder (POST /folders/<id>/documents). Additive only. */
  async function addToFolder(folderId, documentId) {
    const guard = writeGuard();
    if (guard !== null) return guard;
    if (validMendeleyId(folderId) !== true) return badId("folder");
    if (validMendeleyId(documentId) !== true) return badId("document");
    const response = await send("POST", "/folders/" + folderId + "/documents", { id: documentId }, "application/vnd.mendeley-document.1+json");
    if (response.ok !== true) return response;
    return { status: 200, body: { ok: true, data: { source: "mendeley", folder: folderId, added: documentId } } };
  }

  /**
   * Download a file: GET /files/<id> answers 303 with a short-lived signed URL
   * that must NOT carry the Bearer token. Redirects are handled by hand, so the
   * token never reaches the storage host.
   */
  async function downloadFile(fileId) {
    if (validMendeleyId(fileId) !== true) return badId("file");
    const impl = typeof fetchImpl === "function" ? fetchImpl : globalThis.fetch;
    let first;
    try {
      first = await impl(MENDELEY_BASE + "/files/" + fileId, {
        method: "GET",
        headers: { authorization: "Bearer " + tokens.accessToken, accept: "application/vnd.mendeley-file.1+json" },
        redirect: "manual"
      });
    } catch (error) {
      return { ok: false, status: 502, body: { ok: false, error: { code: "upstream_unreachable", message: sanitize(error && error.message ? error.message : String(error)) } } };
    }
    if (first.status === 401) return { ok: false, status: 401, body: { ok: false, error: { code: "unauthorized", message: "Mendeley 拒绝了该文件请求（401）" } } };
    const location = first.headers !== null && typeof first.headers.get === "function" ? first.headers.get("location") : null;
    if (typeof location !== "string" || location.length === 0) {
      return { ok: false, status: 502, body: { ok: false, error: { code: "file_no_location", message: "Mendeley 没有返回签名下载地址（HTTP " + first.status + "）" } } };
    }
    const signed = await requestJson({
      url: location,
      method: "GET",
      headers: { accept: "*/*" },
      json: false,
      fetch: fetchImpl,
      sanitize,
      maxBytes: MENDELEY_PDF_MAX_BYTES
    });
    if (signed.ok !== true) return { ok: false, status: signed.status, body: signed.body };
    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        data: {
          source: "mendeley",
          file: fileId,
          contentType: signed.headers["content-type"] || "application/octet-stream",
          bytes: signed.bytes,
          buffer: signed.buffer
        }
      }
    };
  }

  /** Read current tags, merge, patch back (no delete semantics). */
  async function addTags(id, tags) {
    const guard = writeGuard();
    if (guard !== null) return guard;
    if (validMendeleyId(id) !== true) return badId("document");
    if (Array.isArray(tags) === false || tags.length === 0 || tags.length > 50) return badRequest("tags 必须是 1..50 个字符串");
    const clean = tags.filter((tag) => typeof tag === "string" && tag.trim().length > 0 && tag.length <= 100).map((tag) => tag.trim());
    if (clean.length === 0) return badRequest("tags 里没有合法值");
    const current = await get("/documents/" + id, "application/vnd.mendeley-document.1+json");
    if (current.ok !== true) return current;
    const doc = current.json !== null && typeof current.json === "object" ? current.json : {};
    const existing = Array.isArray(doc.tags) ? doc.tags.filter((tag) => typeof tag === "string") : [];
    const merged = [...new Set([...existing, ...clean])];
    const response = await send("PATCH", "/documents/" + id, { tags: merged });
    if (response.ok !== true) return response;
    return { status: 200, body: { ok: true, data: { source: "mendeley", updated: id, tags: merged, added: merged.length - existing.length } } };
  }

  function tokenState() {
    const at = tokenExpiresAtMs();
    return {
      hasAccessToken: tokens.accessToken.length > 0,
      hasRefreshToken: tokens.refreshToken.length > 0,
      expiresAt: tokens.expiresAt,
      expired: at !== null && at <= now(),
      needsRefresh: at !== null && at - now() <= MENDELEY_REFRESH_WINDOW_MS
    };
  }

  return { exchange, refresh, ensureFresh, folders, documents, document, allDocuments, files, createFolder, updateDocument, addTags, createDocument, addToFolder, downloadFile, tokenState };
}

function badRequest(message) {
  return { status: 400, body: { ok: false, error: { code: "bad_request", message } } };
}

function badId(what) {
  return { status: 400, body: { ok: false, error: { code: "invalid_path", message: what + " id 不合法" } } };
}

function mapDocument(row) {
  const doc = row !== null && typeof row === "object" ? row : {};
  return {
    id: typeof doc.id === "string" ? doc.id : null,
    title: typeof doc.title === "string" ? doc.title : "",
    year: Number.isFinite(doc.year) ? doc.year : null,
    type: typeof doc.type === "string" ? doc.type : null,
    doi: doc.identifiers && typeof doc.identifiers.doi === "string" ? doc.identifiers.doi : null,
    authors: Array.isArray(doc.authors) ? doc.authors.slice(0, 50).map((author) => ({
      firstName: typeof author.first_name === "string" ? author.first_name : "",
      lastName: typeof author.last_name === "string" ? author.last_name : ""
    })) : [],
    tags: Array.isArray(doc.tags) ? doc.tags.slice(0, 50) : [],
    abstract: typeof doc.abstract === "string" ? doc.abstract : null,
    fileAttached: Array.isArray(doc.file_attached) ? doc.file_attached.length > 0 : doc.file_attached === true,
    /* Folder membership preserved when the upstream row carries it. */
    folderIds: Array.isArray(doc.folder_ids) ? doc.folder_ids.filter((id) => typeof id === "string" && id.length > 0) : []
  };
}

function headerCount(headers) {
  const raw = headers !== null && typeof headers === "object" ? headers["mendeley-count"] : null;
  const value = Number(raw);
  return Number.isFinite(value) ? Math.trunc(value) : null;
}
