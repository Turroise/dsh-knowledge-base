/**
 * H5 · 文献源双向同步。
 *
 * 来源 → KB（只做“把材料放到该放的位置”，不生成 KB 正文）：
 *   - 选中条目/集合 → 元数据预先进入 preview.mjs 的预览队列（0600，可 drop）；
 *   - pdf:true 时下载 PDF，校验 `%PDF-` magic + 大小上限，落到
 *     `00_inbox/scholar_graph_oa/`（缺失则 `00_inbox/pdf/`），重名 `-2 … -999`，
 *     路径先 realpath 再判必须位于 KB_ROOT 之内，临时文件 + link 原子落位。
 *   入库仍然走既有 `/kb-ingest-session` + `kb_ingest_pdf`，这里不写 records。
 *
 * KB → Mendeley（只加法）：
 *   - 按 DOI（归一）或标题（归一，唯一匹配）找到 Mendeley 里已有的文档；
 *   - 已有：只补空缺字段 + 合并 tags + 加入 folder；显式 `replace:true` 且
 *     `confirm:"replace"` 才覆盖用户字段（否则 409 replace_not_confirmed）；
 *   - 没有：创建文档（POST /documents）→ 可选加入 folder；
 *   - 不提供删除；`writeEnabled:false` 时整个 push 403。
 *
 * 每个 push 请求带幂等键（`idempotencyKey`，或 `Idempotency-Key` 头）时，24h 内
 * 同键重放返回 `replayed:true` 与上次的逐条结果，不重复触发上游写。
 * 审计日志：`$DSH_HOME/storages/knowledge-base/sync-audit.jsonl`（0600，仅记录
 * 动作、条目、结果与耗时；永不写入 token）。
 */
import { appendFile, link, mkdir, readFile, readdir, realpath, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { randomUUID } from "node:crypto";
import { loadPaperIndex, normalizeTitle, MIN_TITLE_MATCH_CHARS } from "../kb-match.mjs";
import { normalizePaperId, parseRecordFrontmatter } from "./preview.mjs";
import { ancestorPath, truthyFlag } from "./folders.mjs";
import { normalizeDoi, normalizePaper, findDuplicates } from "./dedupe.mjs";
import { loadLocalLibrary } from "./library.mjs";

export const PDF_MAX_BYTES = 50 * 1024 * 1024;
export const PDF_MAGIC = "%PDF-";
export const INBOX_DIRS = Object.freeze(["00_inbox/scholar_graph_oa", "00_inbox/pdf"]);
export const INBOX_DEFAULT_DIR = "00_inbox/pdf";
export const AUDIT_FILE = "sync-audit.jsonl";
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const PDF_NAME_RE = /^[^\\/:*?"<>|]{1,120}\.pdf$/i;
const PAPER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function err(status, code, message, extra) {
  const error = { code, message };
  if (extra !== null && typeof extra === "object") Object.assign(error, extra);
  return { status, body: { ok: false, error } };
}

/** Basename-only, control-char-free, always .pdf, capped length. */
export function sanitizePdfName(raw, fallback) {
  let name = typeof raw === "string" ? raw : "";
  name = name.split(/[\\/]/).pop();
  name = name.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  name = name.replace(/\s+/g, " ");
  if (name.length === 0) name = String(fallback || "imported") + ".pdf";
  if (/\.pdf$/i.test(name) === false) name = name + ".pdf";
  if (PDF_NAME_RE.test(name) === false) name = "imported.pdf";
  if (name.length > 120) name = name.slice(0, 116) + ".pdf";
  return name;
}

/** `%PDF-` magic + sane size. Returns null when valid, else [status, code, message]. */
export function validatePdfBuffer(buffer) {
  if (Buffer.isBuffer(buffer) === false) return [502, "pdf_missing", "上游没有返回文件内容"];
  if (buffer.length > PDF_MAX_BYTES) return [413, "pdf_too_large", "PDF 超过 " + PDF_MAX_BYTES + " 字节上限"];
  if (buffer.length < 16) return [422, "pdf_invalid", "文件太小，不像 PDF（" + buffer.length + " 字节）"];
  if (buffer.subarray(0, 5).toString("latin1") !== PDF_MAGIC) return [422, "pdf_invalid", "文件头不是 %PDF-（可能下载/鉴权失败）"];
  return null;
}

function safeRelativeDir(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 300) return null;
  if (raw.includes("\u0000") || raw.includes("\\")) return null;
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) return null;
  const trimmed = raw.replace(/\/+$/, "");
  if (trimmed.length === 0) return null;
  const segments = trimmed.split("/");
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) return null;
  return segments.join("/");
}

/** Validate + create a KB_ROOT-relative inbox directory (no .., absolute, NUL, symlink escape). */
export async function resolveInboxDir(kbRoot, inboxDir) {
  if (typeof kbRoot !== "string" || kbRoot.startsWith("/") === false) {
    return { ok: false, status: 409, code: "kb_root_missing", message: "宿主没有知识库根" };
  }
  const raw = inboxDir === undefined || inboxDir === null || inboxDir === "" ? INBOX_DEFAULT_DIR : inboxDir;
  const rel = safeRelativeDir(raw);
  if (rel === null) {
    return { ok: false, status: 400, code: "invalid_inbox_dir", message: "inboxDir 必须是 KB_ROOT 内的相对路径（拒绝 ..、绝对路径、NUL）" };
  }
  let realRoot;
  try {
    realRoot = await realpath(kbRoot);
  } catch {
    return { ok: false, status: 409, code: "kb_root_missing", message: "知识库根不可访问" };
  }
  const abs = join(realRoot, rel);
  if (abs !== realRoot + "/" + rel) {
    return { ok: false, status: 400, code: "invalid_inbox_dir", message: "inboxDir 越界" };
  }
  try {
    await mkdir(abs, { recursive: true });
    const realAbs = await realpath(abs);
    if (realAbs !== realRoot + "/" + rel) {
      return { ok: false, status: 400, code: "invalid_inbox_dir", message: "inboxDir 指向知识库外部（符号链接越界）" };
    }
    return { ok: true, dir: rel, abs: realAbs };
  } catch (error) {
    return { ok: false, status: 400, code: "invalid_inbox_dir", message: "inboxDir 无法创建：" + (error && error.message ? error.message : String(error)) };
  }
}

/**
 * Write one PDF into the KB inbox. Every path decision is local: `filename` is
 * reduced to a basename, the destination is one of INBOX_DIRS, the final path is
 * proved inside the real KB root, and a collision becomes `-2`.
 */
export async function writeInboxPdf({ kbRoot, bytes, filename, preferredDir }) {
  if (typeof kbRoot !== "string" || kbRoot.startsWith("/") === false) return { ok: false, status: 409, code: "kb_root_missing", message: "宿主没有知识库根" };
  const invalid = validatePdfBuffer(bytes);
  if (invalid !== null) return { ok: false, status: invalid[0], code: invalid[1], message: invalid[2] };
  const safe = sanitizePdfName(filename);
  let order;
  if (preferredDir !== undefined && preferredDir !== null && preferredDir !== "") {
    const rel = safeRelativeDir(preferredDir);
    if (rel === null) return { ok: false, status: 400, code: "invalid_inbox_dir", message: "preferredDir 必须是 KB_ROOT 内的相对路径" };
    order = [rel];
  } else {
    order = [...INBOX_DIRS];
  }
  let realRoot;
  try {
    realRoot = await realpath(kbRoot);
  } catch {
    return { ok: false, status: 409, code: "kb_root_missing", message: "知识库根不可访问" };
  }
  for (const dir of order) {
    try {
      await mkdir(join(realRoot, dir), { recursive: true });
      const realDir = await realpath(join(realRoot, dir));
      if (realDir !== `${realRoot}/${dir}`) continue;
      const temporary = join(realDir, ".sync-" + randomUUID() + ".tmp");
      await writeFile(temporary, bytes, { mode: 0o644 });
      const stem = safe.slice(0, -4);
      for (let index = 1; index <= 999; index += 1) {
        const candidate = index === 1 ? safe : `${stem}-${index}.pdf`;
        const abs = join(realDir, candidate);
        if (abs.startsWith(realDir + "/") === false) break;
        try {
          await link(temporary, abs);
          await unlink(temporary).catch(() => {});
          return {
            ok: true,
            path: `${dir}/${candidate}`,
            dir,
            filename: candidate,
            renamedFrom: candidate === safe ? null : safe,
            bytes: bytes.length
          };
        } catch (error) {
          if (error !== null && typeof error === "object" && error.code === "EEXIST") continue;
          await unlink(temporary).catch(() => {});
          return { ok: false, status: 500, code: "inbox_write_failed", message: String(error && error.message ? error.message : error) };
        }
      }
      await unlink(temporary).catch(() => {});
      continue;
    } catch (error) {
      if (dir === order[order.length - 1]) {
        return { ok: false, status: 500, code: "inbox_write_failed", message: String(error && error.message ? error.message : error) };
      }
    }
  }
  return { ok: false, status: 409, code: "inbox_unavailable", message: "没有可写的 inbox 目录" };
}

function authorsOfMendeley(row) {
  return Array.isArray(row.authors)
    ? row.authors.map((author) => {
      const last = typeof author.lastName === "string" ? author.lastName : (typeof author.last_name === "string" ? author.last_name : "");
      const first = typeof author.firstName === "string" ? author.firstName : (typeof author.first_name === "string" ? author.first_name : "");
      return last.length > 0 && first.length > 0 ? last + ", " + first : (last || first);
    }).filter((name) => name.length > 0)
    : [];
}

function authorsOfAuthorsList(list) {
  return Array.isArray(list) ? list.filter((name) => typeof name === "string" && name.length > 0) : [];
}

export function createSyncService(opts) {
  const options = opts !== null && typeof opts === "object" ? opts : {};
  const storageDir = typeof options.storageDir === "string" ? options.storageDir : "";
  const kbRoot = typeof options.kbRoot === "string" ? options.kbRoot : "";
  const previews = options.previews;
  const zoteroOf = typeof options.zoteroOf === "function" ? options.zoteroOf : () => null;
  const mendeleyOf = typeof options.mendeleyOf === "function" ? options.mendeleyOf : () => null;
  const now = typeof options.now === "function" ? options.now : Date.now;

  /* ---------------- audit ---------------- */
  function auditPath() {
    return join(storageDir, AUDIT_FILE);
  }

  async function appendAudit(entry) {
    if (storageDir.length === 0) return;
    await mkdir(storageDir, { recursive: true, mode: 0o700 });
    await appendFile(auditPath(), JSON.stringify(entry) + "\n", { encoding: "utf8", mode: 0o600 });
  }

  async function readAudit(limit) {
    let text = "";
    try {
      text = await readFile(auditPath(), "utf8");
    } catch {
      return [];
    }
    const rows = [];
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (trimmed.length === 0) continue;
      try {
        rows.push(JSON.parse(trimmed));
      } catch {
        /* skip a torn line (crash during append) */
      }
    }
    const cap = Number.isFinite(limit) ? Math.max(1, Math.min(200, Math.trunc(limit))) : 50;
    return rows.slice(-cap).reverse();
  }

  async function findIdempotent(key) {
    if (typeof key !== "string" || key.length === 0) return null;
    const rows = await readAudit(200);
    for (const row of rows) {
      if (row !== null && typeof row === "object" && row.action === "mendeley_push" && row.idempotencyKey === key && Number.isFinite(row.at) && now() - row.at <= IDEMPOTENCY_TTL_MS) {
        return row;
      }
    }
    return null;
  }

  /* ---------------- source → KB ---------------- */

  async function downloadZoteroPdf(client, itemKey, title, inboxDir) {
    const atts = await client.attachments(itemKey);
    if (atts.ok !== true) return { ok: false, status: atts.status, code: atts.body.error.code, message: atts.body.error.message };
    const pdfAttachment = (atts.body.data.attachments || []).find((att) => (att.contentType || "").toLowerCase().includes("pdf") || /\.pdf$/i.test(att.filename || ""));
    if (pdfAttachment === undefined) return { ok: true, skipped: "no_pdf_attachment" };
    const file = await client.pdf(pdfAttachment.key);
    if (file.ok !== true) return { ok: false, status: file.status, code: file.body.error.code, message: file.body.error.message };
    const buffer = Buffer.from(file.body.data.base64, "base64");
    const stored = await writeInboxPdf({
      kbRoot,
      bytes: buffer,
      filename: pdfAttachment.filename || sanitizePdfName(title),
      preferredDir: typeof inboxDir === "string" && inboxDir.length > 0 ? inboxDir : "00_inbox/scholar_graph_oa"
    });
    if (stored.ok !== true) return { ok: false, status: stored.status, code: stored.code, message: stored.message };
    return { ok: true, pdf: { path: stored.path, bytes: stored.bytes, renamedFrom: stored.renamedFrom, sourceId: pdfAttachment.key } };
  }

  async function downloadMendeleyPdf(client, documentId, title, inboxDir) {
    const files = await client.files({ document: documentId });
    if (files.ok !== true) return { ok: false, status: files.status, code: files.body.error.code, message: files.body.error.message };
    const first = (files.body.data.files || [])[0];
    if (first === undefined) return { ok: true, skipped: "no_file" };
    const downloaded = await client.downloadFile(first.id);
    if (downloaded.ok !== true) return { ok: false, status: downloaded.status, code: downloaded.body.error.code, message: downloaded.body.error.message };
    const stored = await writeInboxPdf({
      kbRoot,
      bytes: Buffer.from(downloaded.body.data.buffer),
      filename: first.filename || sanitizePdfName(title),
      preferredDir: typeof inboxDir === "string" && inboxDir.length > 0 ? inboxDir : "00_inbox/scholar_graph_oa"
    });
    if (stored.ok !== true) return { ok: false, status: stored.status, code: stored.code, message: stored.message };
    return { ok: true, pdf: { path: stored.path, bytes: stored.bytes, renamedFrom: stored.renamedFrom, sourceId: first.id } };
  }

  /* Best-effort nested hierarchy lookup: import must still work when the
     connector is not configured for extra collection/folder reads. */
  async function fetchHierarchy(loader) {
    try {
      const result = await loader();
      if (result !== null && typeof result === "object" && result.ok === true && result.body && result.body.data) {
        if (Array.isArray(result.body.data.collections)) return result.body.data.collections;
        if (Array.isArray(result.body.data.folders)) return result.body.data.folders;
      }
    } catch {
      /* ignore: provenance degrades to the requested id only */
    }
    return null;
  }

  function provenanceFor(folderId, rows, idKey) {
    const id = typeof folderId === "string" && folderId.length > 0 ? folderId : null;
    if (id === null) return { folderId: null, parentId: null, folderPath: [] };
    if (Array.isArray(rows) === false) return { folderId: id, parentId: null, folderPath: [id] };
    const path = ancestorPath(rows, id, { idKey, parentKey: "parentId" });
    const row = rows.find((entry) => entry !== null && typeof entry === "object" && entry[idKey] === id);
    const parentId = row !== undefined && typeof row.parentId === "string" && row.parentId.length > 0 ? row.parentId : null;
    return { folderId: id, parentId, folderPath: path === null ? [id] : path };
  }

  function pickFolderForItem(itemIds, fallback, rows, idKey) {
    if (Array.isArray(rows) && rows.length > 0 && Array.isArray(itemIds) && itemIds.length > 0) {
      let best = null;
      let bestDepth = -1;
      for (const id of itemIds) {
        const row = rows.find((entry) => entry !== null && typeof entry === "object" && entry[idKey] === id);
        if (row === undefined) continue;
        const depth = Number.isFinite(row.depth) ? row.depth : 0;
        if (depth > bestDepth) {
          best = id;
          bestDepth = depth;
        }
      }
      if (best !== null) return best;
    }
    return fallback;
  }

  function entryFromZotero(item, pdf, provenance) {
    const prov = provenance !== null && typeof provenance === "object" ? provenance : {};
    return {
      title: item.title || "",
      authors: (item.creators || [])
        .map((creator) => (creator.lastName ? (creator.firstName ? creator.lastName + ", " + creator.firstName : creator.lastName) : creator.name))
        .filter(Boolean),
      year: Number.isFinite(item.year) ? item.year : null,
      doi: item.doi || null,
      journal: item.publicationTitle || null,
      abstract: null,
      keywords: Array.isArray(item.tags) ? item.tags : [],
      type: item.itemType || null,
      source: "zotero",
      sourceId: item.key,
      pdf: pdf === undefined ? null : pdf,
      folderId: typeof prov.folderId === "string" ? prov.folderId : null,
      parentId: typeof prov.parentId === "string" ? prov.parentId : null,
      folderPath: Array.isArray(prov.folderPath) ? prov.folderPath : [],
      collectionKeys: Array.isArray(item.collectionKeys) ? item.collectionKeys : []
    };
  }

  function entryFromMendeley(doc, pdf, provenance) {
    const prov = provenance !== null && typeof provenance === "object" ? provenance : {};
    return {
      title: doc.title || "",
      authors: authorsOfMendeley(doc),
      year: Number.isFinite(doc.year) ? doc.year : null,
      doi: doc.doi || null,
      journal: null,
      abstract: doc.abstract || null,
      keywords: Array.isArray(doc.tags) ? doc.tags : [],
      type: doc.type || null,
      source: "mendeley",
      sourceId: doc.id,
      pdf: pdf === undefined ? null : pdf,
      folderId: typeof prov.folderId === "string" ? prov.folderId : null,
      parentId: typeof prov.parentId === "string" ? prov.parentId : null,
      folderPath: Array.isArray(prov.folderPath) ? prov.folderPath : [],
      folderIds: Array.isArray(doc.folderIds) ? doc.folderIds : []
    };
  }

  /** Normalize selected entries and check them against the target library. */
  function preflightEntries(source, entries, targetRows) {
    const used = new Set();
    const selected = entries.map((entry, index) => {
      let base = typeof entry.sourceId === "string" && entry.sourceId.length > 0 ? entry.sourceId : "item-" + index;
      let key = source + ":" + base;
      if (used.has(key)) key = source + ":" + base + "#" + index;
      used.add(key);
      return { index, item: normalizePaper({ ...entry, title: entry.title || "", key }, key) };
    });
    const result = findDuplicates(selected.map((entry) => entry.item), targetRows);
    const duplicateByKey = new Map(result.duplicates.map((row) => [row.key, row]));
    const ambiguousByKey = new Map(result.ambiguous.map((row) => [row.key, row]));
    const blocked = [];
    const ambiguous = [];
    const blockedIndexes = new Set();
    for (const entry of selected) {
      const duplicate = duplicateByKey.get(entry.item.key);
      if (duplicate !== undefined) {
        blockedIndexes.add(entry.index);
        blocked.push({
          key: entry.item.key,
          title: entry.item.title,
          doi: entry.item.doi,
          matchedId: duplicate.matchedKey,
          matchedTitle: duplicate.matchedTitle,
          matchedDoi: duplicate.matchedDoi,
          matchedBy: duplicate.matchedBy
        });
        continue;
      }
      const amb = ambiguousByKey.get(entry.item.key);
      if (amb !== undefined) {
        blockedIndexes.add(entry.index);
        const row = {
          key: entry.item.key,
          title: entry.item.title,
          doi: entry.item.doi,
          matchedId: null,
          matchedTitle: null,
          matchedDoi: null,
          matchedBy: "ambiguous",
          reason: amb.reason || "ambiguous",
          candidates: amb.candidates || []
        };
        blocked.push(row);
        ambiguous.push(row);
      }
    }
    return { blocked, ambiguous, blockedIndexes };
  }

  async function auditDuplicateBlock(source, direction, deduped, extra) {
    if (deduped.blocked.length === 0) return;
    const entry = {
      at: now(),
      action: "duplicate_block",
      source,
      direction,
      duplicates: deduped.blocked.map((row) => ({
        key: row.key,
        title: row.title,
        doi: row.doi,
        matchedId: row.matchedId,
        matchedTitle: row.matchedTitle,
        matchedDoi: row.matchedDoi,
        matchedBy: row.matchedBy
      })),
      counts: { blocked: deduped.blocked.length, ambiguous: deduped.ambiguous.length }
    };
    if (extra !== null && typeof extra === "object") Object.assign(entry, extra);
    await appendAudit(entry);
  }

  function importResult(source, entries, failures, deduped, batch, context, inboxDir, emptyBecauseBlocked) {
    const data = {
      source,
      imported: entries.length,
      downloaded: entries.filter((entry) => entry.pdf !== null && entry.pdf !== undefined).length,
      failures,
      blocked: deduped.blocked,
      ambiguous: deduped.ambiguous,
      counts: { blocked: deduped.blocked.length, ambiguous: deduped.ambiguous.length },
      batch,
      context,
      inboxDir
    };
    return {
      status: 200,
      body: {
        ok: true,
        data: {
          ...data,
          note: emptyBecauseBlocked === true
            ? "所有选中条目均被重复拦截：未下载 PDF、未入预览队列；详见 blocked 与最近日志。"
            : "仅入预览队列（及 inbox PDF），不入库；入库请走 /kb-ingest-session + kb_ingest_pdf。重复条目已拦截。"
        }
      }
    };
  }

  async function importFromZotero(client, body) {
    const selection = Array.isArray(body.items) ? body.items.filter((key) => typeof key === "string" && key.length > 0) : [];
    const limit = Number.isFinite(body.limit) ? Math.max(1, Math.min(100, Math.trunc(body.limit))) : 50;
    const collection = typeof body.collection === "string" && body.collection.length > 0 ? body.collection : null;
    const recursive = truthyFlag(body.recursive);
    let rows = [];
    let context = null;
    let hierarchy = null;
    let folderProvenance = null;
    if (selection.length > 0) {
      for (const key of selection.slice(0, 100)) {
        const got = await client.item(key);
        if (got.ok !== true) return got;
        rows.push(got.body.data.item);
      }
      context = { source: "zotero", items: selection.slice(0, 100), recursive: false };
    } else if (collection !== null) {
      const listed = await client.items({ collection, limit, recursive });
      if (listed.ok !== true) return listed;
      rows = listed.body.data.items;
      hierarchy = await fetchHierarchy(() => client.collections({ limit: 100 }));
      folderProvenance = provenanceFor(collection, hierarchy, "key");
      context = {
        source: "zotero",
        collection,
        parentCollection: folderProvenance.parentId,
        folderPath: folderProvenance.folderPath,
        recursive
      };
      if (Array.isArray(listed.body.data.collectionKeys)) context.collectionKeys = listed.body.data.collectionKeys;
    } else {
      return err(400, "empty_selection", "需要 items（条目 key 数组）或 collection");
    }
    if (rows.length === 0) return err(400, "empty_selection", "选择为空：该集合没有可导入条目");
    const inbox = await resolveInboxDir(kbRoot, body.inboxDir);
    if (inbox.ok !== true) return err(inbox.status, inbox.code, inbox.message);
    const metadata = [];
    for (const item of rows) {
      let provenance;
      if (collection !== null) {
        const itemFolder = pickFolderForItem(item.collectionKeys, collection, hierarchy, "key");
        provenance = provenanceFor(itemFolder, hierarchy, "key");
      } else {
        const first = Array.isArray(item.collectionKeys) && item.collectionKeys.length > 0 ? item.collectionKeys[0] : null;
        provenance = provenanceFor(first, null, "key");
      }
      metadata.push(entryFromZotero(item, null, provenance));
    }
    const localRows = await loadLocalLibrary(kbRoot);
    const deduped = preflightEntries("zotero", metadata, localRows);
    await auditDuplicateBlock("zotero", "to_local", deduped, { inboxDir: inbox.dir });
    const entries = [];
    const failures = [];
    for (let index = 0; index < rows.length; index += 1) {
      if (deduped.blockedIndexes.has(index)) continue;
      const item = rows[index];
      const entry = metadata[index];
      let pdf;
      let pdfError = null;
      if (body.pdf === true && item.itemType !== "attachment") {
        const downloaded = await downloadZoteroPdf(client, item.key, item.title, inbox.dir);
        if (downloaded.ok === true && downloaded.pdf !== undefined) pdf = downloaded.pdf;
        else if (downloaded.ok !== true) pdfError = { code: downloaded.code, message: downloaded.message, status: downloaded.status };
      }
      entry.pdf = pdf === undefined ? null : pdf;
      entries.push(entry);
      if (pdfError !== null) failures.push({ sourceId: item.key, ...pdfError });
    }
    if (entries.length === 0) return importResult("zotero", entries, failures, deduped, null, context, inbox.dir, true);
    const queued = await previews.commitEntries({ entries, source: "zotero", filename: "zotero-import", context });
    if (queued.status !== 200) return queued;
    return importResult("zotero", entries, failures, deduped, queued.body.data.batch, context, inbox.dir, false);
  }

  async function importFromMendeley(client, body) {
    const ids = Array.isArray(body.items) ? body.items.filter((id) => typeof id === "string" && id.length > 0) : [];
    const limit = Number.isFinite(body.limit) ? Math.max(1, Math.min(100, Math.trunc(body.limit))) : 50;
    const folder = typeof body.folder === "string" && body.folder.length > 0 ? body.folder : null;
    const recursive = truthyFlag(body.recursive);
    let docs = [];
    let context = null;
    let hierarchy = null;
    let folderProvenance = null;
    if (ids.length > 0) {
      for (const id of ids.slice(0, 100)) {
        const got = await client.document(id);
        if (got.ok !== true) return got;
        docs.push(got.body.data.document);
      }
      context = { source: "mendeley", items: ids.slice(0, 100), recursive: false };
    } else if (folder !== null) {
      const listed = await client.documents({ folder, limit, recursive });
      if (listed.ok !== true) return listed;
      docs = listed.body.data.documents;
      hierarchy = await fetchHierarchy(() => client.folders({ limit: 100, all: true }));
      folderProvenance = provenanceFor(folder, hierarchy, "id");
      context = {
        source: "mendeley",
        folder,
        parentId: folderProvenance.parentId,
        folderPath: folderProvenance.folderPath,
        recursive
      };
      if (Array.isArray(listed.body.data.folderIds)) context.folderIds = listed.body.data.folderIds;
    } else {
      return err(400, "empty_selection", "需要 items（document id 数组）或 folder");
    }
    if (docs.length === 0) return err(400, "empty_selection", "选择为空：该文件夹没有可导入文档");
    const inbox = await resolveInboxDir(kbRoot, body.inboxDir);
    if (inbox.ok !== true) return err(inbox.status, inbox.code, inbox.message);
    const metadata = [];
    for (const doc of docs) {
      let provenance;
      if (folder !== null) {
        const docFolder = pickFolderForItem(doc.folderIds, folder, hierarchy, "id");
        provenance = provenanceFor(docFolder, hierarchy, "id");
      } else {
        const first = Array.isArray(doc.folderIds) && doc.folderIds.length > 0 ? doc.folderIds[0] : null;
        provenance = provenanceFor(first, null, "id");
      }
      metadata.push(entryFromMendeley(doc, null, provenance));
    }
    const localRows = await loadLocalLibrary(kbRoot);
    const deduped = preflightEntries("mendeley", metadata, localRows);
    await auditDuplicateBlock("mendeley", "to_local", deduped, { inboxDir: inbox.dir });
    const entries = [];
    const failures = [];
    for (let index = 0; index < docs.length; index += 1) {
      if (deduped.blockedIndexes.has(index)) continue;
      const doc = docs[index];
      const entry = metadata[index];
      let pdf;
      let pdfError = null;
      if (body.pdf === true) {
        const downloaded = await downloadMendeleyPdf(client, doc.id, doc.title, inbox.dir);
        if (downloaded.ok === true && downloaded.pdf !== undefined) pdf = downloaded.pdf;
        else if (downloaded.ok !== true) pdfError = { code: downloaded.code, message: downloaded.message, status: downloaded.status };
      }
      entry.pdf = pdf === undefined ? null : pdf;
      entries.push(entry);
      if (pdfError !== null) failures.push({ sourceId: doc.id, ...pdfError });
    }
    if (entries.length === 0) return importResult("mendeley", entries, failures, deduped, null, context, inbox.dir, true);
    const queued = await previews.commitEntries({ entries, source: "mendeley", filename: "mendeley-import", context });
    if (queued.status !== 200) return queued;
    return importResult("mendeley", entries, failures, deduped, queued.body.data.batch, context, inbox.dir, false);
  }

  /* ---------------- KB → Mendeley ---------------- */

  async function readPaper(paperId) {
    if (PAPER_ID_RE.test(paperId) !== true) return null;
    const dir = join(kbRoot, "scholar_graph", "records", "papers");
    let names;
    try {
      names = await readdir(dir);
    } catch {
      return null;
    }
    const target = normalizePaperId(paperId);
    const exact = names.find((name) => name === paperId + ".md");
    const matches = names.filter((name) => name.endsWith(".md") && normalizePaperId(name.slice(0, -3)) === target);
    const chosen = exact !== undefined ? exact : (matches.length === 1 ? matches[0] : undefined);
    if (chosen === undefined) return null;
    try {
      const fm = parseRecordFrontmatter(await readFile(join(dir, chosen), "utf8"));
      if (fm.ok !== true) return null;
      return { paperId: chosen.slice(0, -3), data: fm.data };
    } catch {
      return null;
    }
  }

  function desiredFromRecord(data) {
    const yearText = String(data.year || "");
    const yearMatch = /(1[5-9][0-9]{2}|20[0-9]{2})/.exec(yearText);
    return {
      title: typeof data.title === "string" ? data.title : "",
      year: yearMatch === null ? null : Number(yearMatch[1]),
      authors: Array.isArray(data.authors) ? data.authors : [],
      doi: typeof data.doi === "string" ? data.doi : null,
      abstract: null,
      keywords: Array.isArray(data.keywords) ? data.keywords : []
    };
  }

  function mendeleyAuthors(list) {
    return authorsOfAuthorsList(list).map((name) => {
      const comma = name.indexOf(",");
      if (comma < 0) return { last_name: name };
      return { last_name: name.slice(0, comma).trim(), first_name: name.slice(comma + 1).trim() };
    });
  }

  function findExisting(docs, desired) {
    const wantedDoi = normalizePaperId(desired.doi || "");
    if (wantedDoi.length > 0) {
      const byDoi = docs.filter((doc) => doc.doi && normalizePaperId(doc.doi) === wantedDoi);
      if (byDoi.length === 1) return { doc: byDoi[0], kind: "doi" };
      if (byDoi.length > 1) return { conflict: "duplicate_doi", candidates: byDoi.map((doc) => doc.id) };
    }
    const wantedTitle = normalizeTitle(desired.title);
    if (wantedTitle.length >= MIN_TITLE_MATCH_CHARS) {
      const exact = docs.filter((doc) => normalizeTitle(doc.title) === wantedTitle);
      if (exact.length === 1) return { doc: exact[0], kind: "title" };
      if (exact.length > 1) return { conflict: "duplicate_title", candidates: exact.map((doc) => doc.id) };
    }
    return null;
  }

  async function pushToMendeley(bundle, body) {
    if (bundle.entry.writeEnabled !== true) {
      return err(403, "write_disabled", "Mendeley 写 API 未启用（config.writeEnabled=false）");
    }
    const items = Array.isArray(body.items) ? body.items : [];
    if (items.length === 0) return err(400, "empty_selection", "items 不能为空（每条给 paper / doi / title）");
    const idempotencyKey = typeof body.idempotencyKey === "string" && body.idempotencyKey.length > 0 ? body.idempotencyKey : null;
    const started = now();
    const previous = await findIdempotent(idempotencyKey);
    if (previous !== null) {
      return {
        status: 200,
        body: {
          ok: true,
          data: {
            replayed: true,
            idempotencyKey,
            at: previous.at,
            results: previous.results || [],
            blocked: previous.blocked || [],
            ambiguous: previous.ambiguous || [],
            counts: previous.counts || {},
            note: "同键重放：不重复写 Mendeley。"
          }
        }
      };
    }
    const dryRun = body.dryRun === true;
    const replace = body.replace === true;
    const targetFolder = typeof body.folder === "string" && body.folder.length > 0 ? body.folder : null;
    if (replace && body.confirm !== "replace") {
      return err(409, "replace_not_confirmed", "replace:true 会覆盖 Mendeley 里已有的用户字段，必须同时给 confirm:\"replace\"");
    }
    /* Authoritative preflight: always read the latest cloud list, even for dryRun. */
    const listed = await bundle.client.allDocuments({ limit: 100, pages: 10 });
    if (listed.ok !== true) return listed;
    const docs = Array.isArray(listed.body.data.documents) ? listed.body.data.documents : [];
    let folderParentId = null;
    if (targetFolder !== null) {
      const folders = await fetchHierarchy(() => bundle.client.folders({ limit: 100, all: true }));
      if (folders !== null) {
        const row = folders.find((entry) => entry !== null && typeof entry === "object" && entry.id === targetFolder);
        if (row !== undefined && typeof row.parentId === "string" && row.parentId.length > 0) folderParentId = row.parentId;
      }
    }
    const folderFields = targetFolder === null ? {} : { folder: targetFolder, folderParentId };
    const tags = Array.isArray(body.tags) ? body.tags.filter((tag) => typeof tag === "string" && tag.length > 0) : [];
    const results = [];
    const resolved = [];
    const usedKeys = new Set();
    for (let index = 0; index < items.length && index < 100; index += 1) {
      const requested = items[index] !== null && typeof items[index] === "object" ? items[index] : {};
      const record = typeof requested.paper === "string" ? await readPaper(requested.paper) : null;
      if (record === null && typeof requested.doi !== "string" && typeof requested.title !== "string") {
        results.push({ request: requested, action: "not_found", reason: "KB 里没有对应论文（给 paper / doi / title）" });
        continue;
      }
      const desired = record !== null
        ? desiredFromRecord(record.data)
        : {
          title: typeof requested.title === "string" ? requested.title : "",
          year: Number.isFinite(requested.year) ? requested.year : null,
          authors: Array.isArray(requested.authors) ? requested.authors : [],
          doi: typeof requested.doi === "string" ? requested.doi : null,
          abstract: null,
          keywords: []
        };
      if (desired.title.length === 0) {
        results.push({ request: requested, action: "failed", code: "no_title", reason: "没有标题，无法匹配/创建" });
        continue;
      }
      const paperId = record === null ? null : record.paperId;
      let baseKey = typeof requested.key === "string" && requested.key.length > 0
        ? requested.key
        : (typeof requested.citekey === "string" && requested.citekey.length > 0 ? requested.citekey : (paperId !== null ? paperId : "item:" + index));
      let key = baseKey;
      if (usedKeys.has(key)) key = baseKey + "#" + index;
      usedKeys.add(key);
      resolved.push({ key, index, requested, desired, paperId });
    }
    const selectedItems = resolved.map((entry) => ({
      key: entry.key,
      title: entry.desired.title,
      doi: entry.desired.doi,
      year: entry.desired.year,
      authors: entry.desired.authors
    }));
    const found = findDuplicates(selectedItems, docs);
    const duplicateByKey = new Map(found.duplicates.map((row) => [row.key, row]));
    const ambiguousByKey = new Map(found.ambiguous.map((row) => [row.key, row]));
    const blocked = [];
    const ambiguous = [];
    for (const entry of resolved) {
      const duplicate = duplicateByKey.get(entry.key);
      if (duplicate !== undefined) {
        const row = {
          key: entry.key,
          title: entry.desired.title,
          doi: normalizeDoi(entry.desired.doi),
          matchedId: duplicate.matchedKey,
          matchedTitle: duplicate.matchedTitle,
          matchedDoi: duplicate.matchedDoi,
          matchedBy: duplicate.matchedBy
        };
        blocked.push(row);
        results.push({ paper: entry.paperId, action: "blocked", key: entry.key, title: entry.desired.title, doi: row.doi, matchedId: row.matchedId, matchedBy: row.matchedBy, ...folderFields });
        continue;
      }
      const amb = ambiguousByKey.get(entry.key);
      if (amb !== undefined) {
        const row = {
          key: entry.key,
          title: entry.desired.title,
          doi: normalizeDoi(entry.desired.doi),
          matchedId: null,
          matchedTitle: null,
          matchedDoi: null,
          matchedBy: "ambiguous",
          reason: amb.reason || "ambiguous",
          candidates: amb.candidates || []
        };
        blocked.push(row);
        ambiguous.push(row);
        results.push({ paper: entry.paperId, action: "blocked", key: entry.key, title: entry.desired.title, doi: row.doi, matchedBy: "ambiguous", reason: row.reason, ...folderFields });
        continue;
      }
      if (dryRun === true) {
        results.push({ key: entry.key, paper: entry.paperId, action: "planned", title: entry.desired.title, doi: entry.desired.doi, ...folderFields });
        continue;
      }
      const payload = {
        title: entry.desired.title,
        type: "journal",
        identifiers: entry.desired.doi ? { doi: entry.desired.doi } : undefined,
        authors: mendeleyAuthors(entry.desired.authors)
      };
      Object.keys(payload).forEach((field) => payload[field] === undefined && delete payload[field]);
      const created = await bundle.client.createDocument(payload);
      if (created.status !== 200) {
        results.push({ paper: entry.paperId, action: "failed", code: created.body.error.code, reason: created.body.error.message });
        continue;
      }
      const id = created.body.data.created.id;
      let folderAdded = false;
      if (targetFolder !== null && id !== null) {
        const added = await bundle.client.addToFolder(targetFolder, id);
        folderAdded = added.status === 200;
      }
      if (tags.length > 0 && id !== null) await bundle.client.addTags(id, tags);
      results.push({ paper: entry.paperId, action: "created", id, folderAdded, tags, ...folderFields });
    }
    const summary = {
      created: results.filter((row) => row.action === "created").length,
      updated: 0,
      skipped: 0,
      blocked: blocked.length,
      ambiguous: ambiguous.length,
      conflict: 0,
      failed: results.filter((row) => row.action === "failed").length,
      not_found: results.filter((row) => row.action === "not_found").length
    };
    const auditBase = {
      at: started,
      action: "mendeley_push",
      idempotencyKey,
      dryRun,
      replace,
      folder: targetFolder,
      folderParentId,
      counts: summary,
      blocked,
      ambiguous,
      results,
      durationMs: now() - started
    };
    await appendAudit(auditBase);
    if (blocked.length > 0) {
      await auditDuplicateBlock("mendeley", "to_cloud", { blocked, ambiguous }, {
        idempotencyKey,
        dryRun,
        folder: targetFolder,
        counts: { blocked: blocked.length, ambiguous: ambiguous.length }
      });
    }
    return {
      status: 200,
      body: {
        ok: true,
        data: {
          replayed: false,
          idempotencyKey,
          dryRun,
          replace,
          folder: targetFolder,
          folderParentId,
          counts: summary,
          blocked,
          ambiguous,
          results,
          note: "只做加法：不删除文档、不删除 tags；写入前已用最新云端列表做确定性去重，重复/歧义条目不创建、不更新，列 blocked。"
        }
      }
    };
  }

  async function audit(limit) {
    const rows = await readAudit(limit);
    return { status: 200, body: { ok: true, data: { entries: rows, file: "$DSH_HOME/storages/knowledge-base/" + AUDIT_FILE } } };
  }

  return {
    importFromZotero: (body) => {
      const client = zoteroOf();
      if (client === null) return Promise.resolve(err(409, "source_not_configured", "Zotero 还没有配置 apiKey"));
      return importFromZotero(client, body !== null && typeof body === "object" ? body : {});
    },
    importFromMendeley: (body) => {
      const bundle = mendeleyOf();
      if (bundle === null) return Promise.resolve(err(409, "source_not_configured", "Mendeley 还没有配置 clientId"));
      if (typeof bundle.entry.accessToken !== "string" || bundle.entry.accessToken.length === 0) {
        return Promise.resolve(err(401, "unauthorized", "Mendeley 还没有 access_token；先完成 OAuth 授权"));
      }
      return importFromMendeley(bundle.client, body !== null && typeof body === "object" ? body : {});
    },
    pushToMendeley: (body) => {
      const bundle = mendeleyOf();
      if (bundle === null) return Promise.resolve(err(409, "source_not_configured", "Mendeley 还没有配置 clientId"));
      return pushToMendeley(bundle, body !== null && typeof body === "object" ? body : {});
    },
    audit,
    readPaper
  };
}
