/**
 * H3 · EndNote 预览队列（导入暂存 + 与 KB 已有论文比对 + 导出）。
 *
 * 边界（与知识库契约一致）：
 *   - 导入**不写** knowledgement/：原始 RIS/XML 由既有 `/kb-upload` 原子写进 00_inbox/70_references，
 *     解析结果落宿主专属目录 `$DSH_HOME/storages/knowledge-base/imports/<batch>.json`（0600），
 *     等用户勾选后再走既有入库链（kb_ingest_pdf / session 草稿）。
 *   - 去重/匹配复用 kb-match 的标题归一化（exact / 唯一包含；含歧义不猜）与 DOI→paperId 映射。
 *   - 导出只读 `scholar_graph/records/papers/<id>.md`，产出 RIS / EndNote XML 文本，不写记录。
 */
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { loadPaperIndex, normalizeTitle, MIN_TITLE_MATCH_CHARS } from "../kb-match.mjs";
import { parseEndnote, toRis, toEndnoteXml } from "./endnote.mjs";

export const PREVIEW_DIR_NAME = "imports";
export const PREVIEW_MAX_BATCHES = 50;
const BATCH_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PAPER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Records are NOT consistent about "." vs "-" (real files include both
 *  `10-9999-fixture-5.md` and `10.9999-fixture.3.md`), so ids are
 *  compared in one normalized form and a filename is only accepted on a unique hit. */
export function normalizePaperId(id) {
  return String(id === undefined || id === null ? "" : id).trim().toLowerCase().replace(/[\/.]/g, "-");
}

export function doiToPaperId(doi) {
  const value = typeof doi === "string" ? doi.trim().toLowerCase() : "";
  if (value.length === 0) return "";
  return value.replace(/^https?:\/\/doi\.org\//, "").replace(/[\/.]/g, "-");
}

/**
 * Minimal frontmatter reader for the subset the records use:
 *   key: value        (quoted or bare, inline comments dropped)
 *   key:\n  - "item"  (block list)
 * Unknown/nested blocks are skipped; this is deliberately not a YAML parser.
 */
export function parseRecordFrontmatter(text) {
  const source = typeof text === "string" ? text : "";
  if (source.startsWith("---") === false) return { ok: false, code: "no_frontmatter", message: "记录缺少 frontmatter" };
  const end = source.indexOf("\n---", 3);
  if (end < 0) return { ok: false, code: "no_frontmatter", message: "frontmatter 没有结束标记" };
  const block = source.slice(3, end);
  const out = {};
  let listKey = null;
  for (const rawLine of block.split("\n")) {
    const line = rawLine.replace(/\s+$/, "");
    if (line.trim().length === 0) continue;
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item !== null && listKey !== null) {
      out[listKey].push(unquote(item[1]));
      continue;
    }
    const pair = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line);
    if (pair === null) continue;
    listKey = null;
    if (pair[2].length === 0) {
      out[pair[1]] = [];
      listKey = pair[1];
      continue;
    }
    out[pair[1]] = unquote(pair[2]);
  }
  return { ok: true, data: out };
}

function unquote(raw) {
  let value = String(raw).trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1);
  }
  return value.replace(/\\"/g, '"');
}

/** Selection provenance kept on the batch: only known id/flag fields pass. */
function sanitizeContext(raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {};
  for (const key of ["source", "collection", "parentCollection", "folder", "parentId"]) {
    if (typeof raw[key] === "string" && raw[key].length > 0) out[key] = raw[key];
  }
  for (const key of ["folderPath", "collectionKeys", "folderIds"]) {
    if (Array.isArray(raw[key])) {
      const list = raw[key].filter((id) => typeof id === "string" && id.length > 0);
      if (list.length > 0) out[key] = list;
    }
  }
  if (typeof raw.recursive === "boolean") out.recursive = raw.recursive;
  return Object.keys(out).length > 0 ? out : null;
}

export function createPreviewQueue(opts) {
  const options = opts !== null && typeof opts === "object" ? opts : {};
  const storageDir = typeof options.storageDir === "string" ? options.storageDir : "";
  const kbRoot = typeof options.kbRoot === "string" ? options.kbRoot : "";
  const now = typeof options.now === "function" ? options.now : Date.now;
  const dir = join(storageDir, PREVIEW_DIR_NAME);

  async function ensureDir() {
    await mkdir(dir, { recursive: true, mode: 0o700 });
  }

  async function paperIndex() {
    if (kbRoot.length === 0) return [];
    try {
      return await loadPaperIndex(kbRoot);
    } catch {
      return [];
    }
  }

  /** Match one entry against known papers: DOI first (deterministic), then title. */
  function matchEntry(entry, index) {
    const doiId = doiToPaperId(entry.doi);
    if (doiId.length > 0) {
      const hit = index.find((item) => normalizePaperId(item.paperId) === doiId);
      if (hit !== undefined) return { status: "existing", paperId: hit.paperId, kind: "doi" };
    }
    const norm = normalizeTitle(entry.title);
    if (norm.length < MIN_TITLE_MATCH_CHARS) return { status: "new", paperId: null, kind: null };
    const exact = index.filter((item) => item.norm === norm);
    if (exact.length === 1) return { status: "existing", paperId: exact[0].paperId, kind: "title" };
    if (exact.length > 1) return { status: "ambiguous", paperId: null, kind: "title", candidates: exact.map((item) => item.paperId) };
    const contained = index.filter((item) => item.norm.includes(norm) || norm.includes(item.norm));
    if (contained.length === 1) return { status: "existing", paperId: contained[0].paperId, kind: "title" };
    if (contained.length > 1) return { status: "ambiguous", paperId: null, kind: "title", candidates: contained.map((item) => item.paperId) };
    return { status: "new", paperId: null, kind: null };
  }

  async function buildBatch(input) {
    const body = input !== null && typeof input === "object" ? input : {};
    const filename = typeof body.filename === "string" ? body.filename : "";
    if (typeof body.text !== "string" || body.text.length === 0) {
      return { status: 400, body: { ok: false, error: { code: "bad_request", message: "需要 text（RIS 或 EndNote XML 原文）" } } };
    }
    if (body.format !== undefined && body.format !== "ris" && body.format !== "xml") {
      return { status: 415, body: { ok: false, error: { code: "unsupported_format", message: "format 只支持 ris|xml（留空则按文件名/内容识别）" } } };
    }
    const hint = typeof body.format === "string"
      ? body.format
      : (/\.xml$/i.test(filename) ? "xml" : (/\.ris$/i.test(filename) ? "ris" : undefined));
    const parsed = parseEndnote(body.text, hint);
    if (parsed.ok !== true) {
      const status = parsed.code === "payload_too_large" ? 413 : 400;
      return { status, body: { ok: false, error: { code: parsed.code, message: parsed.message } } };
    }
    if (parsed.count === 0) {
      return { status: 400, body: { ok: false, error: { code: "no_records", message: "文件里没有可识别的 RIS/EndNote XML 记录（二进制或空文件？）" } } };
    }
    return commitEntries({
      entries: parsed.entries.map((entry) => ({ ...entry })),
      filename: filename.length > 0 ? filename : null,
      source: "endnote",
      format: parsed.format,
      detected: parsed.detected,
      uploadPath: typeof body.uploadPath === "string" && body.uploadPath.length > 0 ? body.uploadPath : null,
      warnings: parsed.warnings
    });
  }

  /**
   * Queue a batch that was produced by a connector (H5 import): the same preview
   * file and the same matching rules as a pasted RIS/XML, just no parser step.
   */
  async function commitEntries(input) {
    const body = input !== null && typeof input === "object" ? input : {};
    const rawEntries = Array.isArray(body.entries) ? body.entries : [];
    if (rawEntries.length === 0) {
      return { status: 400, body: { ok: false, error: { code: "empty_selection", message: "没有可导入的条目" } } };
    }
    const index = Array.isArray(body.index) ? body.index : await paperIndex();
    const entries = rawEntries.map((entry, position) => ({
      index: position,
      status: "pending",
      title: typeof entry.title === "string" ? entry.title : "",
      authors: Array.isArray(entry.authors) ? entry.authors : [],
      year: Number.isFinite(entry.year) ? entry.year : null,
      doi: typeof entry.doi === "string" ? entry.doi : null,
      journal: typeof entry.journal === "string" ? entry.journal : null,
      abstract: typeof entry.abstract === "string" ? entry.abstract : null,
      keywords: Array.isArray(entry.keywords) ? entry.keywords : [],
      type: typeof entry.type === "string" ? entry.type : null,
      source: typeof entry.source === "string" ? entry.source : (typeof body.source === "string" ? body.source : "unknown"),
      sourceId: typeof entry.sourceId === "string" ? entry.sourceId : null,
      pdf: entry.pdf !== null && typeof entry.pdf === "object" ? entry.pdf : null,
      /* preserve parent/child folder ids through preview and import. */
      folderId: typeof entry.folderId === "string" && entry.folderId.length > 0 ? entry.folderId : null,
      parentId: typeof entry.parentId === "string" && entry.parentId.length > 0 ? entry.parentId : null,
      folderPath: Array.isArray(entry.folderPath) ? entry.folderPath.filter((id) => typeof id === "string" && id.length > 0) : [],
      collectionKeys: Array.isArray(entry.collectionKeys) ? entry.collectionKeys.filter((id) => typeof id === "string" && id.length > 0) : [],
      folderIds: Array.isArray(entry.folderIds) ? entry.folderIds.filter((id) => typeof id === "string" && id.length > 0) : [],
      match: matchEntry(entry, index)
    }));
    const batch = {
      id: randomUUID(),
      createdAt: new Date(now()).toISOString(),
      filename: typeof body.filename === "string" && body.filename.length > 0 ? body.filename : null,
      source: typeof body.source === "string" ? body.source : "endnote",
      format: typeof body.format === "string" ? body.format : null,
      detected: typeof body.detected === "string" ? body.detected : null,
      uploadPath: typeof body.uploadPath === "string" && body.uploadPath.length > 0 ? body.uploadPath : null,
      count: entries.length,
      counts: {
        new: entries.filter((entry) => entry.match.status === "new").length,
        existing: entries.filter((entry) => entry.match.status === "existing").length,
        ambiguous: entries.filter((entry) => entry.match.status === "ambiguous").length
      },
      warnings: Array.isArray(body.warnings) ? body.warnings : [],
      context: sanitizeContext(body.context),
      entries
    };
    await saveBatch(batch);
    return { status: 200, body: { ok: true, data: { batch: summarize(batch) } } };
  }

  async function saveBatch(batch) {
    await ensureDir();
    const target = join(dir, batch.id + ".json");
    const temporary = target + ".tmp-" + process.pid + "-" + now();
    await writeFile(temporary, JSON.stringify(batch, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    await rename(temporary, target);
  }

  function summarize(batch) {
    return {
      id: batch.id,
      createdAt: batch.createdAt,
      filename: batch.filename,
      source: typeof batch.source === "string" ? batch.source : null,
      format: batch.format,
      uploadPath: batch.uploadPath,
      count: batch.count,
      counts: batch.counts,
      warnings: batch.warnings,
      context: batch.context === undefined ? null : batch.context,
      entries: batch.entries
    };
  }

  async function list() {
    await ensureDir();
    let names = [];
    try {
      names = (await readdir(dir)).filter((name) => name.endsWith(".json"));
    } catch {
      return { status: 200, body: { ok: true, data: { batches: [], dir: "$DSH_HOME/storages/knowledge-base/" + PREVIEW_DIR_NAME } } };
    }
    const batches = [];
    for (const name of names) {
      try {
        const batch = JSON.parse(await readFile(join(dir, name), "utf8"));
        batches.push({ id: batch.id, createdAt: batch.createdAt, filename: batch.filename, format: batch.format, count: batch.count, counts: batch.counts });
      } catch {
        /* skip a corrupt batch rather than failing the list */
      }
    }
    batches.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return {
      status: 200,
      body: {
        ok: true,
        data: {
          batches: batches.slice(0, PREVIEW_MAX_BATCHES),
          dir: "$DSH_HOME/storages/knowledge-base/" + PREVIEW_DIR_NAME,
          note: "预览队列只在宿主侧，不写 knowledgement；入库仍需走既有 /kb 流程。"
        }
      }
    };
  }

  async function get(id) {
    if (typeof id !== "string" || BATCH_RE.test(id) !== true) {
      return { status: 400, body: { ok: false, error: { code: "invalid_batch", message: "batch id 不合法" } } };
    }
    try {
      const batch = JSON.parse(await readFile(join(dir, id + ".json"), "utf8"));
      return { status: 200, body: { ok: true, data: { batch: summarize(batch) } } };
    } catch {
      return { status: 404, body: { ok: false, error: { code: "batch_not_found", message: "没有这个预览阶段" } } };
    }
  }

  async function drop(id) {
    if (typeof id !== "string" || BATCH_RE.test(id) !== true) {
      return { status: 400, body: { ok: false, error: { code: "invalid_batch", message: "batch id 不合法" } } };
    }
    const { rm } = await import("node:fs/promises");
    try {
      await rm(join(dir, id + ".json"));
      return { status: 200, body: { ok: true, data: { dropped: id } } };
    } catch {
      return { status: 404, body: { ok: false, error: { code: "batch_not_found", message: "没有这个预览阶段" } } };
    }
  }

  /** Read one paper record and export it. Read-only: never rewrites the record. */
  async function exportPaper(input) {
    const body = input !== null && typeof input === "object" ? input : {};
    const paperId = typeof body.paper === "string" ? body.paper : "";
    const format = body.format === "xml" ? "xml" : "ris";
    if (PAPER_ID_RE.test(paperId) !== true) {
      return { status: 400, body: { ok: false, error: { code: "invalid_paper", message: "paper 参数不合法（记录文件名，如 10-9999-fixture-3）" } } };
    }
    if (kbRoot.length === 0) return { status: 409, body: { ok: false, error: { code: "kb_root_missing", message: "宿主没有知识库根" } } };
    const papersDir = join(kbRoot, "scholar_graph", "records", "papers");
    const target = normalizePaperId(paperId);
    let names = [];
    try {
      names = (await readdir(papersDir)).filter((name) => name.endsWith(".md"));
    } catch {
      return { status: 404, body: { ok: false, error: { code: "paper_not_found", message: "没有论文记录目录" } } };
    }
    const exact = names.find((name) => name === paperId + ".md");
    const matches = names.filter((name) => normalizePaperId(name.replace(/\.md$/, "")) === target);
    if (exact === undefined && matches.length > 1) {
      return {
        status: 409,
        body: { ok: false, error: { code: "ambiguous_paper", message: "该 id 对应多条记录，请给出完整文件名", candidates: matches } }
      };
    }
    const chosen = exact !== undefined ? exact : matches[0];
    if (chosen === undefined) {
      return { status: 404, body: { ok: false, error: { code: "paper_not_found", message: "没有这篇论文记录：" + paperId } } };
    }
    const abs = join(papersDir, chosen);
    if (abs.startsWith(papersDir + "/") === false) {
      return { status: 400, body: { ok: false, error: { code: "invalid_path", message: "记录路径越界" } } };
    }
    let text;
    try {
      text = await readFile(abs, "utf8");
    } catch {
      return { status: 404, body: { ok: false, error: { code: "paper_not_found", message: "没有这篇论文记录：" + chosen } } };
    }
    const fm = parseRecordFrontmatter(text);
    if (fm.ok !== true) return { status: 422, body: { ok: false, error: { code: fm.code, message: fm.message } } };
    const data = fm.data;
    const yearText = String(data.year || "");
    const year = /(1[5-9][0-9]{2}|20[0-9]{2})/.exec(yearText);
    const entry = {
      type: data.status === "preprint" ? "GEN" : "JOUR",
      title: typeof data.title === "string" ? data.title : "",
      authors: Array.isArray(data.authors) ? data.authors : [],
      year: year === null ? null : Number(year[1]),
      doi: typeof data.doi === "string" ? data.doi : null,
      journal: typeof data.journal === "string" ? data.journal : null,
      keywords: Array.isArray(data.keywords) ? data.keywords : [],
      abstract: null,
      pages: null,
      volume: null,
      issue: null,
      url: null
    };
    if (entry.title.length === 0) {
      return { status: 422, body: { ok: false, error: { code: "record_without_title", message: "记录没有 title，无法导出" } } };
    }
    const output = format === "xml" ? toEndnoteXml([entry]) : toRis(entry);
    return {
      status: 200,
      body: {
        ok: true,
        data: {
          paperId,
          format,
          filename: paperId + (format === "xml" ? ".xml" : ".ris"),
          bytes: Buffer.byteLength(output, "utf8"),
          text: output,
          entry
        }
      }
    };
  }

  return { buildBatch, commitEntries, list, get, drop, exportPaper, dir, saveBatch };
}
