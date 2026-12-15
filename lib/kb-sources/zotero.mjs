/**
 * · Zotero Web API v3，只读连接器。
 *
 * Authentication is the user's own read-only API key (Zotero-API-Key header);
 * the key is a secret: it is never returned, never put in a URL and every
 * upstream message is sanitised with it before it can reach the UI or a log.
 *
 * Read-only is structural: this module builds GET requests only, and the
 * registry stores no write scope.
 */
import { requestJson, nextLink } from "./http.mjs";
import { buildHierarchy, descendantIds, normalizeParentId, truthyFlag } from "./folders.mjs";

export const ZOTERO_BASE = "https://api.zotero.org";
export const ZOTERO_MAX_ITEMS = 100;
export const ZOTERO_PDF_MAX_BYTES = 30 * 1024 * 1024;

const KEY_RE = /^[A-Za-z0-9]{1,32}$/;

export function validZoteroKey(value) {
  return typeof value === "string" && KEY_RE.test(value);
}

/** Normalise a stored config; `baseUrl` is pinned to the official host. */
export function normalizeZoteroConfig(config) {
  const cfg = config !== null && typeof config === "object" ? config : {};
  const libraryType = cfg.libraryType === "group" ? "group" : "user";
  const userId = typeof cfg.userId === "string" ? cfg.userId.trim() : "";
  const libraryId = typeof cfg.libraryId === "string" && cfg.libraryId.length > 0 ? cfg.libraryId.trim() : userId;
  if (/^[0-9]{1,20}$/.test(userId) === false) return { ok: false, code: "invalid_user_id", message: "userId 必须是纯数字（Zotero 用户 ID）" };
  if (/^[0-9]{1,20}$/.test(libraryId) === false) return { ok: false, code: "invalid_library_id", message: "libraryId 必须是纯数字" };
  return {
    ok: true,
    config: {
      kind: "zotero",
      enabled: cfg.enabled !== false,
      apiKey: typeof cfg.apiKey === "string" ? cfg.apiKey.trim() : "",
      userId,
      libraryType,
      libraryId,
      baseUrl: ZOTERO_BASE
    }
  };
}

export function createZoteroClient(opts) {
  const options = opts !== null && typeof opts === "object" ? opts : {};
  const config = options.config !== null && typeof options.config === "object" ? options.config : {};
  const fetchImpl = options.fetch;
  const sanitize = typeof options.sanitize === "function" ? options.sanitize : (text) => text;
  const base = ZOTERO_BASE;
  const prefix = config.libraryType === "group" ? "/groups/" + config.libraryId : "/users/" + config.userId;

  function headers() {
    return {
      "zotero-api-key": config.apiKey,
      "zotero-api-version": "3",
      accept: "application/json"
    };
  }

  async function get(path, opts2) {
    const options2 = opts2 !== null && typeof opts2 === "object" ? opts2 : {};
    const url = base + path;
    return requestJson({
      url,
      method: "GET",
      headers: headers(),
      fetch: fetchImpl,
      sanitize,
      json: options2.json !== false,
      maxBytes: options2.maxBytes
    });
  }

  async function collections(query) {
    const q = query !== null && typeof query === "object" ? query : {};
    const limit = Math.min(ZOTERO_MAX_ITEMS, Math.max(1, Number.isFinite(q.limit) ? Math.trunc(q.limit) : ZOTERO_MAX_ITEMS));
    let start = Number.isFinite(q.start) && q.start > 0 ? Math.trunc(q.start) : 0;
    const out = [];
    let nextStart = null;
    for (let page = 0; page < 5; page += 1) {
      const response = await get(prefix + "/collections?limit=" + limit + "&start=" + start);
      if (response.ok !== true) return response;
      const rows = Array.isArray(response.json) ? response.json : [];
      for (const row of rows) {
        const parent = normalizeParentId(row.data && row.data.parentCollection);
        out.push({
          key: typeof row.key === "string" ? row.key : null,
          name: row.data && typeof row.data.name === "string" ? row.data.name : "",
          parentCollection: parent,
          parentId: parent,
          itemCount: row.meta && Number.isFinite(row.meta.numItems) ? row.meta.numItems : null
        });
      }
      const next = nextLink(response.headers);
      if (next === null) {
        nextStart = null;
        break;
      }
      start += rows.length;
      nextStart = start;
      if (rows.length === 0) break;
    }
    const hierarchy = buildHierarchy(out, { idKey: "key", parentKey: "parentId" });
    return {
      ok: true,
      status: 200,
      body: { ok: true, data: { source: "zotero", collections: hierarchy.rows, tree: hierarchy.tree, count: hierarchy.rows.length, nextStart } }
    };
  }

  async function items(query) {
    const q = query !== null && typeof query === "object" ? query : {};
    const limit = Math.min(ZOTERO_MAX_ITEMS, Math.max(1, Number.isFinite(q.limit) ? Math.trunc(q.limit) : 50));
    const start = Number.isFinite(q.start) && q.start > 0 ? Math.trunc(q.start) : 0;
    const collection = typeof q.collection === "string" && q.collection.length > 0 ? q.collection : null;
    const recursive = truthyFlag(q.recursive);
    if (collection !== null && validZoteroKey(collection) !== true) return badKey("collection");
    if (collection !== null && recursive) {
      /* Nested collections: Zotero's /collections/<key>/items/top only holds the
         collection's direct items, so the subtree is merged here (deduped by
         item key) using the hierarchy fetched from /collections. */
      const cols = await collections({ limit: ZOTERO_MAX_ITEMS });
      if (cols.ok !== true) return cols;
      const flat = cols.body.data.collections;
      const collectionKeys = descendantIds(flat, collection, { idKey: "key", parentKey: "parentId" });
      const seen = new Set();
      const itemsOut = [];
      for (const key of collectionKeys) {
        const response = await get("/collections/" + key + "/items/top?limit=" + limit + "&start=0");
        if (response.ok !== true) return response;
        const rows = Array.isArray(response.json) ? response.json : [];
        for (const row of rows) {
          const mapped = mapItem(row);
          const dedupe = mapped.key === null ? "row:" + itemsOut.length : mapped.key;
          if (seen.has(dedupe)) continue;
          seen.add(dedupe);
          itemsOut.push(mapped);
        }
      }
      return {
        ok: true,
        status: 200,
        body: {
          ok: true,
          data: {
            source: "zotero",
            items: itemsOut,
            count: itemsOut.length,
            nextStart: null,
            collection,
            recursive: true,
            collectionKeys
          }
        }
      };
    }
    let path = prefix + "/items/top?limit=" + limit + "&start=" + start;
    if (collection !== null) {
      path = "/collections/" + collection + "/items/top?limit=" + limit + "&start=" + start;
    }
    const response = await get(path);
    if (response.ok !== true) return response;
    const rows = Array.isArray(response.json) ? response.json : [];
    const mapped = rows.map(mapItem);
    const next = nextLink(response.headers);
    const data = {
      source: "zotero",
      items: mapped,
      count: mapped.length,
      nextStart: next === null ? null : start + mapped.length,
      recursive: false
    };
    if (collection !== null) data.collection = collection;
    return {
      ok: true,
      status: 200,
      body: { ok: true, data }
    };
  }

  /** One item by key (metadata only). */
  async function item(key) {
    if (validZoteroKey(key) !== true) return badKey("item");
    const response = await get(prefix + "/items/" + key);
    if (response.ok !== true) return response;
    const row = response.json;
    if (row === null || typeof row !== "object") {
      return { status: 404, body: { ok: false, error: { code: "upstream_not_found", message: "Zotero 没有这个条目：" + key } } };
    }
    return { ok: true, status: 200, body: { ok: true, data: { source: "zotero", item: mapItem(row) } } };
  }

  async function attachments(itemKey) {
    if (validZoteroKey(itemKey) !== true) return badKey("item");
    const response = await get(prefix + "/items/" + itemKey + "/children?limit=100");
    if (response.ok !== true) return response;
    const rows = Array.isArray(response.json) ? response.json : [];
    const list = rows
      .filter((row) => row && row.data && row.data.itemType === "attachment")
      .map((row) => ({
        key: typeof row.key === "string" ? row.key : null,
        title: typeof row.data.title === "string" ? row.data.title : "",
        filename: typeof row.data.filename === "string" ? row.data.filename : "",
        contentType: typeof row.data.contentType === "string" ? row.data.contentType : "",
        linkMode: typeof row.data.linkMode === "string" ? row.data.linkMode : "",
        size: Number.isFinite(row.data.size) ? row.data.size : null
      }));
    return { ok: true, status: 200, body: { ok: true, data: { source: "zotero", item: itemKey, attachments: list, count: list.length } } };
  }

  /** PDF bytes as base64 (bounded): the GUI decides whether to store it. */
  async function pdf(itemKey) {
    if (validZoteroKey(itemKey) !== true) return badKey("item");
    const response = await get(prefix + "/items/" + itemKey + "/file", { json: false, maxBytes: ZOTERO_PDF_MAX_BYTES });
    if (response.ok !== true) return response;
    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        data: {
          source: "zotero",
          item: itemKey,
          contentType: response.headers["content-type"] || "application/octet-stream",
          bytes: response.bytes,
          base64: response.buffer.toString("base64"),
          truncated: false
        }
      }
    };
  }

  /** GET /keys/current — proves the key and shows which library it belongs to. */
  async function verify() {
    const response = await requestJson({ url: base + "/keys/current", method: "GET", headers: headers(), fetch: fetchImpl, sanitize });
    if (response.ok !== true) return response;
    const doc = response.json !== null && typeof response.json === "object" ? response.json : {};
    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        data: {
          source: "zotero",
          valid: true,
          userId: doc.userID !== undefined ? String(doc.userID) : config.userId,
          username: typeof doc.username === "string" ? doc.username : null,
          access: doc.access !== null && typeof doc.access === "object" ? { user: doc.access.user !== undefined ? doc.access.user : null, groups: doc.access.groups !== undefined ? doc.access.groups : null } : null
        }
      }
    };
  }

  return { verify, collections, items, item, attachments, pdf };
}

function badKey(what) {
  return { status: 400, body: { ok: false, error: { code: "invalid_path", message: what + " 必须是 Zotero 的字母数字 key" } } };
}

function mapItem(row) {
  const data = row !== null && typeof row === "object" && row.data !== null && typeof row.data === "object" ? row.data : {};
  const creators = Array.isArray(data.creators)
    ? data.creators.slice(0, 50).map((creator) => ({
      lastName: typeof creator.lastName === "string" ? creator.lastName : (typeof creator.name === "string" ? creator.name : ""),
      firstName: typeof creator.firstName === "string" ? creator.firstName : "",
      creatorType: typeof creator.creatorType === "string" ? creator.creatorType : ""
    }))
    : [];
  const date = typeof data.date === "string" ? data.date : "";
  const yearMatch = /(1[5-9][0-9]{2}|20[0-9]{2})/.exec(date);
  return {
    key: typeof row.key === "string" ? row.key : null,
    version: Number.isFinite(row.version) ? row.version : null,
    itemType: typeof data.itemType === "string" ? data.itemType : null,
    title: typeof data.title === "string" ? data.title : "",
    year: yearMatch === null ? null : Number(yearMatch[1]),
    date: date.length > 0 ? date : null,
    doi: typeof data.DOI === "string" ? data.DOI : null,
    url: typeof data.url === "string" ? data.url : null,
    publicationTitle: typeof data.publicationTitle === "string" ? data.publicationTitle : null,
    creators,
    tags: Array.isArray(data.tags) ? data.tags.map((tag) => (tag && typeof tag.tag === "string" ? tag.tag : "")).filter(Boolean).slice(0, 50) : [],
    /* Parent/child membership preserved from Zotero (data.collections). */
    collectionKeys: Array.isArray(data.collections) ? data.collections.filter((key) => typeof key === "string" && key.length > 0) : []
  };
}
