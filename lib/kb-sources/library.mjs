/**
 * · 文献源对齐（local library rows + cloud rows + compare glue）。
 *
 * 只读：读取 knowledgement 的 10_literature/meta + summaries + scholar_graph/records，
 * 以及 Zotero/Mendeley 的只读列表接口；不写知识库、不写云端。
 */
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { normalizePaper, normalizeDoi, normalizeTitle, normalizeYear, normalizeFirstAuthor, MIN_TITLE_MATCH_CHARS } from "./dedupe.mjs";
import { parseRecordFrontmatter, normalizePaperId, doiToPaperId } from "./preview.mjs";
import { ancestorPath } from "./folders.mjs";

const CITekey_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const COMPARE_MAX_ITEMS = 1000;
export const CLOUD_API = Object.freeze({ zotero: true, mendeley: true, endnote: false });

function firstString(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return null;
}

function unquote(raw) {
  let value = String(raw).trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
  return value.replace(/\\"/g, '"');
}

function parseSummaryFrontmatter(source) {
  if (typeof source !== "string" || source.startsWith("---") === false) return {};
  const end = source.indexOf("\n---", 3);
  if (end < 0) return {};
  const block = source.slice(3, end);
  const out = {};
  for (const rawLine of block.split("\n")) {
    const line = rawLine.replace(/\s+$/, "");
    if (line.trim().length === 0) continue;
    const pair = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line);
    if (pair === null) continue;
    const key = pair[1];
    const rawValue = pair[2].trim();
    if (rawValue.startsWith("[") && rawValue.endsWith("]")) {
      try {
        const parsed = JSON.parse(rawValue);
        if (Array.isArray(parsed)) out[key] = parsed.map((entry) => String(entry));
      } catch {
        /* keep raw fallback below */
      }
      if (out[key] === undefined) out[key] = rawValue;
    } else if (rawValue.length > 0) {
      out[key] = unquote(rawValue);
    }
  }
  return out;
}

function pushMapSet(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  const list = map.get(key);
  if (!list.includes(value)) list.push(value);
}

async function loadPaperMap(kbRoot) {
  const byDoi = new Map();
  const byTitle = new Map();
  const idByNorm = new Map();
  const dir = join(kbRoot, "scholar_graph", "records", "papers");
  let names = [];
  try {
    names = (await readdir(dir, { withFileTypes: true })).filter((entry) => entry.isFile() && entry.name.endsWith(".md")).map((entry) => entry.name);
  } catch {
    return { byDoi, byTitle, idByNorm };
  }
  for (const name of names) {
    let source = "";
    try {
      source = await readFile(join(dir, name), "utf8");
    } catch {
      continue;
    }
    const parsed = parseRecordFrontmatter(source);
    if (parsed.ok !== true) continue;
    const data = parsed.data;
    const rawId = typeof data.id === "string" && data.id.startsWith("paper:") ? data.id.slice(6) : name.slice(0, -3);
    const paperId = rawId.length > 0 ? rawId : name.slice(0, -3);
    const normId = normalizePaperId(paperId);
    if (!idByNorm.has(normId)) idByNorm.set(normId, paperId);
    const doi = normalizeDoi(data.doi);
    if (doi !== null) pushMapSet(byDoi, doi, paperId);
    const title = normalizeTitle(typeof data.title === "string" ? data.title : "");
    if (title.length >= MIN_TITLE_MATCH_CHARS) pushMapSet(byTitle, title, paperId);
  }
  return { byDoi, byTitle, idByNorm };
}

function uniquePaperId(map, key) {
  const list = map.get(key);
  return Array.isArray(list) && list.length === 1 ? list[0] : null;
}

function resolvePaperId(paperMap, doi, title) {
  if (doi !== null) {
    const byDoi = uniquePaperId(paperMap.byDoi, doi);
    if (byDoi !== null) return byDoi;
    const candidate = doiToPaperId(doi);
    if (candidate.length > 0) {
      const hit = paperMap.idByNorm.get(normalizePaperId(candidate));
      if (hit !== undefined) return hit;
    }
  }
  const norm = normalizeTitle(title || "");
  if (norm.length >= MIN_TITLE_MATCH_CHARS) {
    const byTitle = uniquePaperId(paperMap.byTitle, norm);
    if (byTitle !== null) return byTitle;
  }
  return null;
}

/**
 * Local literature rows: valid citekeys in 10_literature/meta/*.json (85 in the real KB),
 * with 10_literature/summaries/<citekey>.md frontmatter as field fallback.
 */
export async function loadLocalLibrary(kbRoot) {
  if (typeof kbRoot !== "string" || kbRoot.length === 0) return [];
  const metaDir = join(kbRoot, "10_literature", "meta");
  const summaryDir = join(kbRoot, "10_literature", "summaries");
  let entries = [];
  try {
    entries = await readdir(metaDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const keys = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => entry.name.slice(0, -5))
    .filter((key) => CITekey_RE.test(key))
    .sort();
  if (keys.length === 0) return [];
  const paperMap = await loadPaperMap(kbRoot);
  const rows = [];
  for (const citekey of keys) {
    let meta = {};
    try {
      const parsed = JSON.parse(await readFile(join(metaDir, citekey + ".json"), "utf8"));
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) meta = parsed;
    } catch {
      meta = {};
    }
    let summary = {};
    try {
      summary = parseSummaryFrontmatter(await readFile(join(summaryDir, citekey + ".md"), "utf8"));
    } catch {
      summary = {};
    }
    const rawDoi = firstString(meta.doi, summary.doi);
    const doi = normalizeDoi(rawDoi);
    const title = firstString(meta.title, summary.title) || citekey;
    const year = normalizeYear(meta.year !== undefined && meta.year !== null ? meta.year : summary.year);
    const metaAuthors = Array.isArray(meta.authors) ? meta.authors.filter((name) => typeof name === "string" && name.trim().length > 0) : [];
    const summaryAuthors = Array.isArray(summary.authors) ? summary.authors : [];
    const authors = metaAuthors.length > 0 ? metaAuthors : summaryAuthors;
    const journal = firstString(meta.journal, summary.journal);
    const paperId = resolvePaperId(paperMap, doi, title);
    const row = normalizePaper({
      key: "local:" + citekey,
      citekey,
      source: "local",
      title,
      rawDoi: rawDoi !== null ? rawDoi : null,
      doi: doi !== null ? doi : null,
      year,
      authors,
      firstAuthor: normalizeFirstAuthor(authors),
      journal,
      paperId
    });
    rows.push(row);
  }
  return rows;
}

function pickDeepestFolder(ids, rows, idKey) {
  if (Array.isArray(rows) === false || Array.isArray(ids) === false || ids.length === 0) return null;
  let best = null;
  let bestDepth = -1;
  for (const id of ids) {
    const row = rows.find((entry) => entry !== null && typeof entry === "object" && entry[idKey] === id);
    if (row === undefined) continue;
    const depth = Number.isFinite(row.depth) ? row.depth : 0;
    if (depth > bestDepth) {
      best = id;
      bestDepth = depth;
    }
  }
  return best;
}

function folderSelection(ids, rows, idKey) {
  const folderIds = (Array.isArray(ids) ? ids : []).filter((id) => typeof id === "string" && id.length > 0);
  if (folderIds.length === 0) return { folderId: null, folderPath: [] };
  const chosen = pickDeepestFolder(folderIds, rows, idKey) || folderIds[0];
  const path = Array.isArray(rows) ? ancestorPath(rows, chosen, { idKey, parentKey: "parentId" }) : null;
  return { folderId: chosen, folderPath: path === null ? [chosen] : path };
}

/** Read all top-level Zotero items (bounded to ~1000) + collection provenance. */
export async function fetchZoteroLibrary(client, maxItems) {
  const cap = Number.isFinite(maxItems) ? Math.max(1, Math.min(COMPARE_MAX_ITEMS, Math.trunc(maxItems))) : COMPARE_MAX_ITEMS;
  let collections = [];
  try {
    const coll = await client.collections({ limit: 100 });
    if (coll !== null && coll.ok === true) collections = Array.isArray(coll.body.data.collections) ? coll.body.data.collections : [];
  } catch {
    collections = [];
  }
  const rows = [];
  let start = 0;
  let truncated = false;
  let pages = 0;
  while (rows.length < cap && pages < 30) {
    pages += 1;
    const listed = await client.items({ limit: 100, start });
    if (listed === null || listed.ok !== true) return { ok: false, status: listed ? listed.status : 502, body: listed ? listed.body : { ok: false, error: { code: "upstream_error", message: "Zotero 列表失败" } } };
    const batch = Array.isArray(listed.body.data.items) ? listed.body.data.items : [];
    for (const item of batch) {
      if (item === null || typeof item !== "object") continue;
      if (item.itemType === "attachment" || item.itemType === "note" || item.itemType === "annotation") continue;
      if (rows.length >= cap) {
        truncated = true;
        break;
      }
      const collectionKeys = Array.isArray(item.collectionKeys) ? item.collectionKeys : [];
      const prov = folderSelection(collectionKeys, collections, "key");
      rows.push(normalizePaper({
        key: item.key !== null && item.key !== undefined ? String(item.key) : "zotero:" + rows.length,
        id: item.key !== null && item.key !== undefined ? String(item.key) : null,
        source: "zotero",
        title: typeof item.title === "string" ? item.title : "",
        doi: item.doi || null,
        year: item.year !== null && item.year !== undefined ? item.year : item.date,
        authors: Array.isArray(item.creators)
          ? item.creators.map((creator) => (creator.lastName ? (creator.firstName ? creator.lastName + ", " + creator.firstName : creator.lastName) : creator.name)).filter(Boolean)
          : [],
        journal: item.publicationTitle || null,
        itemType: item.itemType || null,
        collectionKeys,
        folderId: prov.folderId,
        folderPath: prov.folderPath
      }));
    }
    if (rows.length >= cap) {
      const next = listed.body.data.nextStart;
      truncated = Number.isFinite(next) && next > start;
      break;
    }
    const next = listed.body.data.nextStart;
    if (batch.length === 0 || !Number.isFinite(next) || next <= start) break;
    start = next;
  }
  if (pages >= 30 && rows.length < cap) {
    const listed = await client.items({ limit: 1, start });
    if (listed && listed.ok === true && Array.isArray(listed.body.data.items) && listed.body.data.items.length > 0) truncated = true;
  }
  return { ok: true, rows, truncated, cloudApi: true };
}

function authorsOfMendeleyRows(rows) {
  return Array.isArray(rows)
    ? rows.map((author) => {
      const last = typeof author.lastName === "string" ? author.lastName : (typeof author.last_name === "string" ? author.last_name : "");
      const first = typeof author.firstName === "string" ? author.firstName : (typeof author.first_name === "string" ? author.first_name : "");
      return last.length > 0 && first.length > 0 ? last + ", " + first : (last || first);
    }).filter((name) => name.length > 0)
    : [];
}

/** Read all Mendeley documents (bounded to 1000) + folder provenance. */
export async function fetchMendeleyLibrary(client, maxItems) {
  const cap = Number.isFinite(maxItems) ? Math.max(1, Math.min(COMPARE_MAX_ITEMS, Math.trunc(maxItems))) : COMPARE_MAX_ITEMS;
  let folders = [];
  try {
    const listedFolders = await client.folders({ limit: 100, all: true });
    if (listedFolders !== null && listedFolders.ok === true) folders = Array.isArray(listedFolders.body.data.folders) ? listedFolders.body.data.folders : [];
  } catch {
    folders = [];
  }
  const pages = Math.max(1, Math.ceil(cap / 100));
  const listed = await client.allDocuments({ limit: 100, pages });
  if (listed === null || listed.ok !== true) return { ok: false, status: listed ? listed.status : 502, body: listed ? listed.body : { ok: false, error: { code: "upstream_error", message: "Mendeley 列表失败" } } };
  const docs = Array.isArray(listed.body.data.documents) ? listed.body.data.documents : [];
  const rows = [];
  for (const doc of docs.slice(0, cap)) {
    if (doc === null || typeof doc !== "object") continue;
    const folderIds = Array.isArray(doc.folderIds) ? doc.folderIds : [];
    const prov = folderSelection(folderIds, folders, "id");
    rows.push(normalizePaper({
      key: doc.id !== null && doc.id !== undefined ? String(doc.id) : "mendeley:" + rows.length,
      id: doc.id !== null && doc.id !== undefined ? String(doc.id) : null,
      source: "mendeley",
      title: typeof doc.title === "string" ? doc.title : "",
      doi: doc.doi || null,
      year: doc.year,
      authors: authorsOfMendeleyRows(doc.authors),
      journal: null,
      type: doc.type || null,
      folderIds,
      folderId: prov.folderId,
      folderPath: prov.folderPath
    }));
  }
  return { ok: true, rows, truncated: docs.length >= cap, cloudApi: true };
}

/** EndNote has no cloud API: rows come from a previews batch (RIS/XML import). */
export function endnoteRowsFromBatch(batch) {
  const entries = Array.isArray(batch && batch.entries) ? batch.entries : [];
  const used = new Set();
  return entries.map((entry, index) => {
    const raw = entry !== null && typeof entry === "object" ? entry : {};
    let base = typeof raw.sourceId === "string" && raw.sourceId.length > 0 ? raw.sourceId : (typeof raw.doi === "string" && raw.doi.length > 0 ? raw.doi : "entry-" + index);
    let key = "endnote:" + base;
    if (used.has(key)) key = "endnote:" + base + "#" + index;
    used.add(key);
    return normalizePaper({
      key,
      source: "endnote",
      title: typeof raw.title === "string" ? raw.title : "",
      doi: raw.doi || null,
      year: raw.year,
      authors: Array.isArray(raw.authors) ? raw.authors : [],
      journal: raw.journal || null,
      batchId: batch.id || null,
      entryIndex: raw.index !== undefined ? raw.index : index,
      sourceId: raw.sourceId || null,
      folderId: raw.folderId || null,
      folderPath: Array.isArray(raw.folderPath) ? raw.folderPath : []
    });
  });
}

/** Load source cloud rows for compare / duplicate-check. */
export async function loadCloudLibrary(source, options) {
  const opts = options !== null && typeof options === "object" ? options : {};
  if (source === "zotero") {
    if (opts.zoteroClient === null || opts.zoteroClient === undefined) return { ok: false, status: 409, body: { ok: false, error: { code: "source_not_configured", message: "Zotero 还没有配置 apiKey" } } };
    const result = await fetchZoteroLibrary(opts.zoteroClient);
    if (result.ok !== true) return result;
    return { ok: true, rows: result.rows, truncated: result.truncated, cloudApi: true };
  }
  if (source === "mendeley") {
    const bundle = opts.mendeleyBundle;
    if (bundle === null || bundle === undefined) return { ok: false, status: 409, body: { ok: false, error: { code: "source_not_configured", message: "Mendeley 还没有配置 clientId" } } };
    if (typeof bundle.entry.accessToken !== "string" || bundle.entry.accessToken.length === 0) {
      return { ok: false, status: 401, body: { ok: false, error: { code: "unauthorized", message: "Mendeley 还没有 access_token；先完成 OAuth 授权" } } };
    }
    const result = await fetchMendeleyLibrary(bundle.client);
    if (result.ok !== true) return result;
    return { ok: true, rows: result.rows, truncated: result.truncated, cloudApi: true };
  }
  if (source === "endnote") {
    const previews = opts.previews;
    let batchId = typeof opts.batch === "string" && opts.batch.trim().length > 0 ? opts.batch.trim() : null;
    if (batchId === null) {
      const listed = await previews.list();
      const batches = listed !== null && listed.status === 200 && listed.body && listed.body.data && Array.isArray(listed.body.data.batches) ? listed.body.data.batches : [];
      if (batches.length === 0) return { ok: true, rows: [], truncated: false, cloudApi: false, batch: null, note: "EndNote 无云 API：先在文献源页导入 RIS/XML 生成预览阶段后再对比" };
      batchId = batches[0].id;
    }
    const got = await previews.get(batchId);
    if (got === null || got.status !== 200) return { ok: false, status: got ? got.status : 404, body: got ? got.body : { ok: false, error: { code: "batch_not_found", message: "没有这个预览阶段" } } };
    const batch = got.body.data.batch;
    return { ok: true, rows: endnoteRowsFromBatch(batch), truncated: false, cloudApi: false, batch: { id: batch.id, createdAt: batch.createdAt, count: batch.count, filename: batch.filename }, note: batchId === null ? "EndNote 无云 API：使用最近预览阶段" : null };
  }
  return { ok: false, status: 400, body: { ok: false, error: { code: "invalid_source", message: "source 只支持 zotero|mendeley|endnote" } } };
}
