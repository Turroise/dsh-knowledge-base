/**
 * offline fixtures for nested collections / folders.
 *
 * Pure data: test/fixtures/sources_nested_zotero.json and
 * test/fixtures/sources_nested_mendeley.json (three-level folders: root ->
 * child -> grandchild, plus siblings, an orphan and unrelated roots).
 *
 * createMockSourcesFetch() returns a fetch() implementation that plays both
 * Zotero Web API v3 and Mendeley REST (folder/document pagination, nested
 * folder creation, folder membership, 303 signed file download, write APIs).
 * It never touches the network and never reads real credentials: tests inject
 * it into the connector/router/client and configure dummy values in a /tmp
 * storage directory.
 */
import { readFileSync } from "node:fs";

export const ZOTERO_FIXTURE_FILE = new URL("./sources_nested_zotero.json", import.meta.url);
export const MENDELEY_FIXTURE_FILE = new URL("./sources_nested_mendeley.json", import.meta.url);

export function loadNestedFixtures() {
  return {
    zotero: JSON.parse(readFileSync(ZOTERO_FIXTURE_FILE, "utf8")),
    mendeley: JSON.parse(readFileSync(MENDELEY_FIXTURE_FILE, "utf8"))
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function jsonResponse(body, status, headers) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: { "content-type": "application/json", ...(headers || {}) }
  });
}

function paginate(rows, url, limit, start) {
  const total = rows.length;
  const slice = rows.slice(start, start + limit);
  const headers = { "mendeley-count": String(total) };
  if (start + limit < total) {
    const query = new URL(url);
    query.searchParams.set("limit", String(limit));
    query.searchParams.set("start", String(start + limit));
    headers.link = "<" + query.toString() + ">; rel=\"next\"";
  }
  return { slice, headers, total };
}

function zoteroPagination(rows, url, limit, start) {
  const total = rows.length;
  const slice = rows.slice(start, start + limit);
  const headers = {};
  if (start + limit < total) {
    const query = new URL(url);
    query.searchParams.set("limit", String(limit));
    query.searchParams.set("start", String(start + limit));
    headers.link = "<" + query.toString() + ">; rel=\"next\"";
  }
  return { slice, headers };
}

export function createMockSourcesFetch(initialFixtures) {
  const data = clone(initialFixtures || loadNestedFixtures());
  const state = {
    zotero: data.zotero,
    mendeley: data.mendeley,
    folders: data.mendeley.folders,
    documents: data.mendeley.documents,
    files: data.mendeley.files,
    nextFolder: 1,
    nextDocument: 1,
    upstreamWriteCalls: 0
  };
  const calls = [];
  function respond(url, init, body, status, headers) {
    return new Response(JSON.stringify(body), { status: status || 200, headers: { "content-type": "application/json", ...(headers || {}) } });
  }
  async function fetchImpl(input, init) {
    const href = String(input);
    const method = String((init && init.method) || "GET").toUpperCase();
    const headers = (init && init.headers) || {};
    let bodyText = init && init.body !== undefined && init.body !== null ? String(init.body) : "";
    calls.push({ url: href, method, headers, body: bodyText });
    if (bodyText.length > 0 && typeof init.body !== "string") bodyText = "";
    let url;
    try { url = new URL(href); } catch { return jsonResponse({ error: "bad url: " + href }, 400); }
    const pathname = url.pathname;
    const limitParam = Number(url.searchParams.get("limit"));
    const startParam = Number(url.searchParams.get("start"));
    const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.trunc(limitParam) : 25;
    const start = Number.isFinite(startParam) && startParam >= 0 ? Math.trunc(startParam) : 0;
    /* ---------------- Zotero ---------------- */
    if (url.host === "api.zotero.org") {
      if (pathname === "/keys/current") {
        return respond(href, init, { userID: Number(state.zotero.userId), username: "fixture-user", access: { user: { library: true } } });
      }
      if (method === "GET" && /^\/users\/[^/]+\/collections$/.test(pathname)) {
        const page = zoteroPagination(state.zotero.collections, href, limit, start);
        return respond(href, init, page.slice, 200, page.headers);
      }
      const zoteroItemsMatch = /^\/collections\/([A-Za-z0-9]+)\/items\/top$/.exec(pathname);
      if (method === "GET" && zoteroItemsMatch !== null) {
        const key = zoteroItemsMatch[1];
        /* Zotero returns only DIRECT members of a collection here. */
        const direct = state.zotero.items.filter((item) => Array.isArray(item.data.collections) && item.data.collections.includes(key));
        const page = zoteroPagination(direct, href, limit, start);
        return respond(href, init, page.slice, 200, page.headers);
      }
      if (method === "GET" && /^\/users\/[^/]+\/items\/top$/.test(pathname)) {
        const page = zoteroPagination(state.zotero.items, href, limit, start);
        return respond(href, init, page.slice, 200, page.headers);
      }
      const childrenMatch = /^(?:\/users\/[^/]+)?\/items\/([A-Za-z0-9]+)\/children$/.exec(pathname);
      if (method === "GET" && childrenMatch !== null) {
        return respond(href, init, state.zotero.children[childrenMatch[1]] || []);
      }
      const fileMatch = /^(?:\/users\/[^/]+)?\/items\/([A-Za-z0-9]+)\/file$/.exec(pathname);
      if (method === "GET" && fileMatch !== null) {
        const file = state.zotero.files[fileMatch[1]];
        if (file === undefined) return respond(href, init, { error: "no file" }, 404);
        return new Response(Buffer.from(file.text, "latin1"), { status: 200, headers: { "content-type": file.contentType } });
      }
      const itemMatch = /^(?:\/users\/[^/]+)?\/items\/([A-Za-z0-9]+)$/.exec(pathname);
      if (method === "GET" && itemMatch !== null) {
        const item = state.zotero.items.find((row) => row.key === itemMatch[1]);
        if (item === undefined) return respond(href, init, { error: "not found" }, 404);
        return respond(href, init, item);
      }
      return jsonResponse({ error: "not mocked zotero: " + method + " " + href }, 599);
    }
    /* ---------------- Mendeley ---------------- */
    if (url.host === "api.mendeley.com") {
      if (pathname === "/oauth/token" && method === "POST") {
        return respond(href, init, state.mendeley.tokens);
      }
      if (method === "POST" && (pathname === "/folders" || pathname === "/folders/")) {
        const payload = bodyText.length > 0 ? JSON.parse(bodyText) : {};
        const id = "MF-NEW-" + state.nextFolder;
        state.nextFolder += 1;
        const row = { id, name: typeof payload.name === "string" ? payload.name : "", parent_id: typeof payload.parent_id === "string" ? payload.parent_id : null };
        state.folders.push(row);
        return respond(href, init, row, 201);
      }
      const folderDocsMatch = /^\/folders\/([A-Za-z0-9-]+)\/documents$/.exec(pathname);
      if (method === "POST" && folderDocsMatch !== null) {
        const payload = bodyText.length > 0 ? JSON.parse(bodyText) : {};
        const doc = state.documents.find((row) => row.id === payload.id);
        if (doc === undefined) return respond(href, init, { error: "document not found" }, 404);
        if (!Array.isArray(doc.folder_ids)) doc.folder_ids = [];
        if (doc.folder_ids.includes(folderDocsMatch[1]) === false) doc.folder_ids.push(folderDocsMatch[1]);
        state.upstreamWriteCalls += 1;
        return respond(href, init, { ok: true }, 201);
      }
      if (method === "GET" && pathname === "/folders") {
        const page = paginate(state.folders, href, limit, start);
        return respond(href, init, page.slice, 200, page.headers);
      }
      if (method === "GET" && pathname === "/documents") {
        const folderId = url.searchParams.get("folder_id");
        const filtered = folderId === null
          ? state.documents
          : state.documents.filter((row) => Array.isArray(row.folder_ids) && row.folder_ids.includes(folderId));
        const page = paginate(filtered, href, limit, start);
        return respond(href, init, page.slice, 200, page.headers);
      }
      if (method === "POST" && pathname === "/documents") {
        const payload = bodyText.length > 0 ? JSON.parse(bodyText) : {};
        const id = "MD-NEW-" + state.nextDocument;
        state.nextDocument += 1;
        const row = {
          id,
          title: typeof payload.title === "string" ? payload.title : "",
          year: Number.isFinite(payload.year) ? payload.year : null,
          type: typeof payload.type === "string" ? payload.type : "journal",
          identifiers: payload.identifiers && typeof payload.identifiers === "object" ? payload.identifiers : {},
          authors: Array.isArray(payload.authors) ? payload.authors : [],
          tags: Array.isArray(payload.tags) ? payload.tags : [],
          file_attached: [],
          folder_ids: []
        };
        state.documents.push(row);
        state.upstreamWriteCalls += 1;
        return respond(href, init, row, 201);
      }
      const docMatch = /^\/documents\/([A-Za-z0-9-]+)$/.exec(pathname);
      if (docMatch !== null) {
        const doc = state.documents.find((row) => row.id === docMatch[1]);
        if (doc === undefined) return respond(href, init, { error: "not found" }, 404);
        if (method === "GET") return respond(href, init, doc);
        if (method === "PATCH") {
          const payload = bodyText.length > 0 ? JSON.parse(bodyText) : {};
          for (const key of Object.keys(payload)) doc[key] = payload[key];
          state.upstreamWriteCalls += 1;
          return respond(href, init, { ok: true });
        }
      }
      if (method === "GET" && pathname === "/files") {
        const documentId = url.searchParams.get("document_id");
        const list = Object.values(state.files).filter((row) => documentId === null || row.document_id === documentId);
        return respond(href, init, list);
      }
      const fileIdMatch = /^\/files\/([A-Za-z0-9-]+)$/.exec(pathname);
      if (method === "GET" && fileIdMatch !== null) {
        const file = state.files[fileIdMatch[1]];
        if (file === undefined) return respond(href, init, { error: "not found" }, 404);
        return new Response("", { status: 303, headers: { location: "https://signed.example/files/" + fileIdMatch[1] + "?signature=fixture" } });
      }
      return jsonResponse({ error: "not mocked mendeley: " + method + " " + href }, 599);
    }
    if (url.host === "signed.example") {
      return new Response(Buffer.from(state.mendeley.fileText, "latin1"), { status: 200, headers: { "content-type": "application/pdf" } });
    }
    return jsonResponse({ error: "not mocked: " + method + " " + href }, 599);
  }
  return { fetch: fetchImpl, calls, state };
}
