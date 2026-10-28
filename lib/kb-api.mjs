/**
 * Knowledge base API — the read/write half that the Web GUI tabs consume.
 *
 * Everything here is served under the plugin's existing route prefix
 * (/api/scholar-graph, a historical name kept so the tracked-graph tab keeps
 * working without a second URL surface). Two rules hold for every handler:
 *
 *   1. No request parameter reaches the filesystem unvalidated. Inputs are
 *      checked against module constants (whitelisted prefixes, citekey regex,
 *      review-record shape) before a path is built.
 *   2. Writes go through the scripts that already own CAS + lock + audit
 *      (accept_review.py, build_index.py). This module never edits a KB entry
 *      itself, so the CLI and the GUI cannot drift into two implementations.
 *
 * The knowledge root is injected by the caller (lib/index.js reads it once at
 * module load); nothing here derives it from a request.
 */
import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { spawn } from "node:child_process";
import { pythonCandidates, resolveStateDir } from "./kb-env.mjs";

const LIT = "10_literature";
const REVIEW_DIR = "_meta/review_queue";
const LEDGER_REL = "_meta/ingest_ledger.jsonl";
const SCHEMA_REL = "config/schema.yaml";
const CITekey_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RECORD_RE = /^_meta\/review_queue\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.md$/;
/** Entry files the GUI may open. Anything else is refused (not merely hidden). */
const OPENABLE_PREFIXES = Object.freeze([
  "10_literature/",
  "20_concepts/",
  "30_methods/",
  "40_workflows/",
  "50_discussions/",
  "60_user/",
  "70_references/",
  "80_archive/",
  "_meta/",
  "config/",
  "_templates/"
]);
const MAX_ENTRY_BYTES = 512 * 1024;
const MAX_LIST_ROWS = 500;
const MAX_VERDICT_RECORDS = 50;
const PYTHON_CANDIDATES = pythonCandidates();

const VERDICTS = Object.freeze(["accept", "accept_with_edit", "reject"]);

/* ------------------------------------------------------------------ */
/* small helpers                                                       */
/* ------------------------------------------------------------------ */

function bodyError(code, message, status = 400) {
  return { status, body: { ok: false, error: { code, message } } };
}

function ok(data) {
  return { status: 200, body: { ok: true, data } };
}

function text(value) {
  return typeof value === "string" ? value : "";
}

function num(value, fallback = 0) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

async function listDir(abs) {
  try {
    return await readdir(abs, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === "ENOENT") return [];
    throw error;
  }
}

async function readTextFile(abs) {
  try {
    return await readFile(abs, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    throw error;
  }
}

async function statOrNull(abs) {
  try {
    return await stat(abs);
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    throw error;
  }
}

/** Split a comma separated list, honouring quotes and {} nesting. */
function splitList(inner) {
  const parts = [];
  let current = "";
  let depth = 0;
  let quote = null;
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index];
    if (quote !== null) {
      current += char;
      if (char === quote && inner[index - 1] !== "\\") quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === "{" || char === "[") depth += 1;
    else if (char === "}" || char === "]") depth -= 1;
    if (char === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim().length > 0) parts.push(current.trim());
  return parts.filter((part) => part.length > 0).map((part) => decodeScalar(part));
}

function decodeScalar(raw) {
  const value = raw.trim();
  if (value.length === 0) return "";
  if (value.startsWith("[") && value.endsWith("]")) {
    return splitList(value.slice(1, -1));
  }
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try {
      return JSON.parse(value);
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1);
  }
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "null" || value === "~") return null;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  return value;
}

/**
 * Parse the YAML frontmatter subset the KB contracts actually use: scalars,
 * inline lists, block lists and quoted strings. Anything richer stays a string
 * — this is a listing surface, not a YAML engine.
 */
function parseFrontmatter(source) {
  const result = { fm: {}, body: source, bodyStartLine: 1 };
  if (!source.startsWith("---")) return result;
  const lines = source.split("\n");
  let end = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index].trim() === "---") {
      end = index;
      break;
    }
  }
  if (end < 0) return result;
  const fm = {};
  let key = null;
  for (let index = 1; index < end; index += 1) {
    const line = lines[index];
    if (/^\s*$/.test(line)) continue;
    const pair = /^([A-Za-z0-9_.-]+):\s*(.*)$/.exec(line);
    if (pair !== null) {
      key = pair[1];
      const value = pair[2].trim();
      if (value.length === 0) {
        fm[key] = "";
      } else {
        fm[key] = decodeScalar(value);
      }
      continue;
    }
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item !== null && key !== null) {
      if (!Array.isArray(fm[key])) {
        fm[key] = fm[key] === "" || fm[key] === undefined ? [] : [fm[key]];
      }
      fm[key].push(decodeScalar(item[1]));
      continue;
    }
    // Continuation of a multi-line value ("|" blocks etc.): keep the text.
    if (key !== null && typeof fm[key] === "string" && /^\s+\S/.test(line)) {
      fm[key] = fm[key].length === 0 ? line.trim() : fm[key] + " " + line.trim();
    }
  }
  result.fm = fm;
  result.body = lines.slice(end + 1).join("\n");
  result.bodyStartLine = end + 2;
  return result;
}

/** Headings of a markdown body, in document order. */
function headings(body) {
  const found = [];
  const lines = body.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^(#{1,4})\s+(.+?)\s*$/.exec(lines[index]);
    if (match !== null) found.push({ level: match[1].length, title: match[2].trim(), line: index + 1 });
  }
  return found;
}

function normalizedTitle(value) {
  return value
    .replace(/^[0-9]+[.)]\s*/, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Which required sections are missing from a body. */
function missingSections(body, required) {
  const present = new Set(headings(body).map((heading) => normalizedTitle(heading.title)));
  return required.filter((name) => present.has(normalizedTitle(name)) === false);
}

function unwrapArray(value) {
  return Array.isArray(value) ? value : value === undefined || value === null || value === "" ? [] : [value];
}

/* ------------------------------------------------------------------ */
/* factory                                                             */
/* ------------------------------------------------------------------ */

export function createKbApi({ kbRoot }) {
  const root = kbRoot;
  const cache = new Map();
  /** Last completed validator run; overview never waits for a run in flight. */
  let lastDiagnostics = { state: "idle" };

  function pyBin() {
    return PYTHON_CANDIDATES[0];
  }

  async function resolve(rel) {
    if (typeof rel !== "string" || rel.length === 0) return null;
    if (rel.includes("\u0000") || rel.startsWith("/")) return null;
    for (const segment of rel.split("/")) {
      if (segment === ".." || segment === ".") return null;
    }
    return join(root, rel);
  }

  async function readEntry(rel) {
    const abs = await resolve(rel);
    if (abs === null) return null;
    const info = await statOrNull(abs);
    if (info === null || info.isFile() === false) return null;
    if (info.size > MAX_ENTRY_BYTES) {
      const head = await readFile(abs, "utf8");
      return { path: rel, abs, size: info.size, mtime: info.mtime.toISOString(), truncated: true, source: head.slice(0, MAX_ENTRY_BYTES) };
    }
    const source = await readFile(abs, "utf8");
    return { path: rel, abs, size: info.size, mtime: info.mtime.toISOString(), truncated: false, source };
  }

  /* ---------------- cached script runs ---------------- */

  async function runPython(scriptName, args, timeoutMs) {
    const script = join(root, "scripts", scriptName);
    const started = Date.now();
    return await new Promise((resolveRun) => {
      let child = null;
      try {
        child = spawn(pyBin(), [script, ...args], {
          cwd: root,
          env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUNBUFFERED: "1" }
        });
      } catch (error) {
        resolveRun({ rc: -1, stdout: "", stderr: String(error), durationMs: 0, timedOut: false });
        return;
      }
      let stdout = "";
      let stderr = "";
      let settled = false;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
      }, timeoutMs);
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
        if (stdout.length > 6_000_000) stdout = stdout.slice(-6_000_000);
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
        if (stderr.length > 200_000) stderr = stderr.slice(-200_000);
      });
      const finish = (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolveRun({ rc: typeof code === "number" ? code : -1, stdout, stderr, durationMs: Date.now() - started, timedOut });
      };
      child.on("error", (error) => {
        stderr += String(error);
        finish(-1);
      });
      child.on("close", (code) => finish(code));
    });
  }

  function parseJsonOutput(run) {
    const trimmed = run.stdout.trim();
    if (trimmed.length === 0) return null;
    try {
      return JSON.parse(trimmed);
    } catch {
      const start = trimmed.indexOf("{");
      const end = trimmed.lastIndexOf("}");
      if (start >= 0 && end > start) {
        try {
          return JSON.parse(trimmed.slice(start, end + 1));
        } catch {
          return null;
        }
      }
      return null;
    }
  }

  function cached(key, ttlMs, factory) {
    const now = Date.now();
    const held = cache.get(key);
    if (held !== undefined && now - held.at < ttlMs) return held.promise;
    const promise = factory().catch((error) => {
      cache.delete(key);
      throw error;
    });
    cache.set(key, { at: now, promise });
    return promise;
  }

  function invalidate(prefix) {
    for (const key of [...cache.keys()]) {
      if (key.startsWith(prefix)) cache.delete(key);
    }
  }

  /* ---------------- KB shape readers ---------------- */

  let schemaPromise = null;
  async function requiredSections() {
    if (schemaPromise !== null) return await schemaPromise;
    schemaPromise = (async () => {
      const source = (await readTextFile(join(root, SCHEMA_REL))) ?? "";
      const map = { literature_summary: [], deep_reading: [] };
      const lines = source.split("\n");
      let type = null;
      for (let index = 0; index < lines.length; index += 1) {
        const typeLine = /^  ([a-z_]+):\s*$/.exec(lines[index]);
        if (typeLine !== null) {
          type = typeLine[1];
          continue;
        }
        if (type === null) continue;
        if (!/required_sections:/.test(lines[index])) continue;
        let buffer = lines[index];
        let cursor = index;
        while (buffer.includes("]") === false && cursor + 1 < lines.length) {
          cursor += 1;
          buffer += " " + lines[cursor].trim();
        }
        const inner = /\[(.*)\]/.exec(buffer);
        if (inner !== null) map[type] = splitList(inner[1]).map((value) => String(value));
        index = cursor;
      }
      return map;
    })();
    return await schemaPromise;
  }

  /** citekey -> {summary, card, note, deepReading} presence + parsed summary frontmatter. */
  async function literatureIndex() {
    const [summaries, cards, notes, deepDirs] = await Promise.all([
      listDir(join(root, LIT, "summaries")),
      listDir(join(root, LIT, "cards")),
      listDir(join(root, LIT, "notes")),
      listDir(join(root, LIT, "deep_reading"))
    ]);
    const byKey = new Map();
    const ensure = (key) => {
      if (!byKey.has(key)) byKey.set(key, { summary: null, card: null, note: null, deepReading: null });
      return byKey.get(key);
    };
    for (const entry of summaries) {
      if (!entry.isFile() || extname(entry.name) !== ".md") continue;
      const key = basename(entry.name, ".md");
      if (!CITekey_RE.test(key)) continue;
      ensure(key).summary = join(LIT, "summaries", entry.name);
    }
    for (const entry of cards) {
      if (!entry.isFile() || extname(entry.name) !== ".md") continue;
      const key = basename(entry.name, ".md");
      if (!CITekey_RE.test(key)) continue;
      ensure(key).card = join(LIT, "cards", entry.name);
    }
    for (const entry of notes) {
      if (!entry.isFile() || extname(entry.name) !== ".md") continue;
      const key = basename(entry.name, ".md");
      if (!CITekey_RE.test(key)) continue;
      ensure(key).note = join(LIT, "notes", entry.name);
    }
    for (const entry of deepDirs) {
      if (!entry.isDirectory() || entry.name.startsWith("_") || !CITekey_RE.test(entry.name)) continue;
      ensure(entry.name).deepReading = join(LIT, "deep_reading", entry.name, "deep_reading.md");
    }
    return byKey;
  }

  async function paperMeta() {
    const dir = join(root, LIT, "meta");
    const files = (await listDir(dir)).filter((entry) => entry.isFile() && extname(entry.name) === ".json");
    const rows = [];
    for (const entry of files) {
      const key = basename(entry.name, ".json");
      if (!CITekey_RE.test(key)) continue;
      const source = await readTextFile(join(dir, entry.name));
      let meta = {};
      try {
        meta = source === null ? {} : JSON.parse(source);
      } catch {
        meta = {};
      }
      rows.push({ key, meta });
    }
    return rows;
  }

  function summariseAuthors(value) {
    const list = Array.isArray(value) ? value.map((item) => String(item)) : [];
    return { authors: list, authorCount: list.length, authorsLabel: list.length > 3 ? list.slice(0, 3).join(", ") + " 等 " + list.length + " 人" : list.join(", ") };
  }

  /* ---------------- endpoints ---------------- */

  async function buildOverview(params) {
    const [index, metas, reviewRows, inbox, required, graph] = await Promise.all([
      literatureIndex(),
      paperMeta(),
      collectReviewRecords(),
      buildInbox(),
      requiredSections(),
      readGraphCounts()
    ]);
    const counts = {
      papers: metas.length,
      summaries: [...index.values()].filter((row) => row.summary !== null).length,
      deepReadings: [...index.values()].filter((row) => row.deepReading !== null).length,
      cards: [...index.values()].filter((row) => row.card !== null).length,
      pendingReviews: reviewRows.filter((row) => row.pending === true).length,
      totalReviews: reviewRows.length,
      inboxPdfs: inbox.pdfs.length,
      inboxNotIngested: inbox.pdfs.filter((row) => row.status === "unseen").length,
      graphNodes: graph.nodes,
      graphEdges: graph.edges
    };
    const pending = reviewRows
      .filter((row) => row.pending === true)
      .slice(0, 8)
      .map((row) => ({ path: row.path, title: row.title, target: row.target, created: row.created, reason: row.reason }));
    const recent = reviewRows
      .filter((row) => row.pending === false)
      .sort((left, right) => right.updated.localeCompare(left.updated))
      .slice(0, 8)
      .map((row) => ({ path: row.path, title: row.title, verdict: row.verdict, reviewedBy: row.reviewedBy, updated: row.updated }));
    const summaryIssues = [];
    for (const row of index.values()) {
      if (row.summary === null) continue;
      const loaded = await readEntry(row.summary);
      if (loaded === null) continue;
      const parsed = parseFrontmatter(loaded.source);
      const missing = missingSections(parsed.body, required.literature_summary ?? []);
      if (missing.length > 0) summaryIssues.push({ citekey: basename(row.summary, ".md"), path: row.summary, missing });
    }
    return ok({
      generatedAt: new Date().toISOString(),
      counts,
      pending,
      recent,
      summaryIssues: summaryIssues.slice(0, 20),
      summaryIssueCount: summaryIssues.length,
      pendingReviews: pending,
      paths: {
        root,
        journals: join(root, "config/journals_highlight.md"),
        schema: join(root, SCHEMA_REL),
        ledger: join(root, LEDGER_REL)
      },
      diagnostics: await diagnosticsSummary()
    });
  }

  let ledgerPromise = null;
  async function ingestLedger() {
    if (ledgerPromise !== null) return await ledgerPromise;
    ledgerPromise = (async () => {
      const source = await readTextFile(join(root, LEDGER_REL));
      const map = new Map();
      if (source === null) return map;
      for (const line of source.split("\n")) {
        const trimmed = line.trim();
        if (trimmed.length === 0) continue;
        try {
          const parsed = JSON.parse(trimmed);
          if (parsed && typeof parsed.citekey === "string") map.set(parsed.citekey, parsed);
        } catch {
          /* a broken line must not hide the rest of the ledger */
        }
      }
      return map;
    })();
    return await ledgerPromise;
  }
  async function collectReviewRecords() {
    const dir = join(root, REVIEW_DIR);
    const files = (await listDir(dir)).filter((entry) => entry.isFile() && extname(entry.name) === ".md");
    const rows = [];
    for (const entry of files) {
      const rel = REVIEW_DIR + "/" + entry.name;
      const source = await readTextFile(join(dir, entry.name));
      if (source === null) continue;
      const parsed = parseFrontmatter(source);
      const verdict = text(parsed.fm.verdict).trim();
      const status = text(parsed.fm.status).trim();
      const pending = verdict.length === 0 || verdict === "pending" || status === "pending";
      rows.push({
        path: rel,
        id: text(parsed.fm.id),
        title: text(parsed.fm.title),
        target: text(parsed.fm.target),
        typ: text(parsed.fm.type),
        status,
        verdict: verdict.length === 0 ? "pending" : verdict,
        pending,
        reviewedBy: text(parsed.fm.reviewed_by),
        created: text(parsed.fm.created),
        updated: text(parsed.fm.updated) || text(parsed.fm.created),
        reason: text(parsed.fm.reason),
        raisedBy: text(parsed.fm.raised_by),
        bytes: source.length
      });
    }
    rows.sort((left, right) => {
      if (left.pending !== right.pending) return left.pending ? -1 : 1;
      return right.updated.localeCompare(left.updated);
    });
    return rows;
  }

  async function readGraphCounts() {
    const source = await readTextFile(join(root, "scholar_graph/data/graph.json"));
    if (source === null) return { nodes: 0, edges: 0 };
    try {
      const parsed = JSON.parse(source);
      return {
        nodes: Array.isArray(parsed.nodes) ? parsed.nodes.length : 0,
        edges: Array.isArray(parsed.edges) ? parsed.edges.length : 0
      };
    } catch {
      return { nodes: 0, edges: 0 };
    }
  }

  async function diagnosticsSummary() {
    return lastDiagnostics;
  }

  async function buildReviewQueue(params) {
    const rows = await collectReviewRecords();
    const status = text(params.get("status")).trim() || "all";
    const query = text(params.get("q")).trim().toLowerCase();
    let filtered = rows;
    if (status === "pending") filtered = filtered.filter((row) => row.pending === true);
    else if (status === "resolved") filtered = filtered.filter((row) => row.pending === false);
    if (query.length > 0) {
      filtered = filtered.filter((row) => (row.title + " " + row.target + " " + row.path + " " + row.reason).toLowerCase().includes(query));
    }
    return ok({
      counts: {
        total: rows.length,
        pending: rows.filter((row) => row.pending === true).length,
        resolved: rows.filter((row) => row.pending === false).length
      },
      rows: filtered.slice(0, MAX_LIST_ROWS)
    });
  }

  async function buildReviewItem(params) {
    const path = text(params.get("path")).trim();
    if (!RECORD_RE.test(path)) return bodyError("bad_path", "只接受 _meta/review_queue/<name>.md 形式的记录路径");
    const loaded = await readEntry(path);
    if (loaded === null) return bodyError("not_found", "复核记录不存在：" + path, 404);
    const parsed = parseFrontmatter(loaded.source);
    let target = null;
    const targetId = text(parsed.fm.target).trim();
    if (targetId.length > 0) {
      const key = targetId.includes(":") ? targetId.split(":").slice(1).join(":") : targetId;
      const candidates = [];
      if (CITekey_RE.test(key)) {
        candidates.push(join(LIT, "summaries", key + ".md"), join(LIT, "cards", key + ".md"), join(LIT, "notes", key + ".md"), join(LIT, "deep_reading", key, "deep_reading.md"));
      }
      candidates.push(...(await findByFrontmatterId(targetId)));
      for (const candidate of candidates) {
        const found = await readEntry(candidate);
        if (found === null) continue;
        const targetParsed = parseFrontmatter(found.source);
        if (text(targetParsed.fm.id).trim() !== "" && targetId.length > 0 && text(targetParsed.fm.id).trim() !== targetId) {
          // The id matched only by filename convention; keep it as a fallback hit.
        }
        target = {
          path: found.path,
          size: found.size,
          mtime: found.mtime,
          frontmatter: targetParsed.fm,
          body: targetParsed.body.slice(0, 400_000),
          truncated: found.truncated
        };
        break;
      }
    }
    return ok({
      record: {
        path,
        size: loaded.size,
        frontmatter: parsed.fm,
        body: parsed.body
      },
      target
    });
  }

  async function findByFrontmatterId(id) {
    const dirs = [join(LIT, "summaries"), join(LIT, "cards"), join(LIT, "notes")];
    const hits = [];
    for (const dir of dirs) {
      const entries = (await listDir(dir)).filter((entry) => entry.isFile() && extname(entry.name) === ".md");
      for (const entry of entries) {
        const rel = dir.slice(root.length + 1) + "/" + entry.name;
        const source = await readTextFile(join(dir, entry.name));
        if (source === null) continue;
        if (source.startsWith("---") && source.slice(0, 2000).includes('id: "' + id + '"')) hits.push(rel);
        else if (source.startsWith("---") && source.slice(0, 2000).includes("id: " + id)) hits.push(rel);
      }
    }
    return hits;
  }

  async function buildLiterature(params) {
    const [index, metas, required] = await Promise.all([literatureIndex(), paperMeta(), requiredSections()]);
    const query = text(params.get("q")).trim().toLowerCase();
    const statusFilter = text(params.get("status")).trim();
    const flag = text(params.get("flag")).trim();
    const rows = [];
    for (const { key, meta } of metas) {
      const files = index.get(key) ?? { summary: null, card: null, note: null, deepReading: null };
      const authors = summariseAuthors(meta.authors);
      let summary = null;
      if (files.summary !== null) {
        const loaded = await readEntry(files.summary);
        if (loaded !== null) {
          const parsed = parseFrontmatter(loaded.source);
          const missing = missingSections(parsed.body, required.literature_summary ?? []);
          summary = {
            path: files.summary,
            bytes: loaded.size,
            status: text(parsed.fm.status) || "unknown",
            reviewedBy: text(parsed.fm.reviewed_by) || "none",
            confidence: text(parsed.fm.confidence) || null,
            missing,
            ok: missing.length === 0
          };
        }
      }
      let deepReading = null;
      if (files.deepReading !== null) {
        const loaded = await readEntry(files.deepReading);
        if (loaded !== null) {
          const parsed = parseFrontmatter(loaded.source);
          const missing = missingSections(parsed.body, required.deep_reading ?? []);
          deepReading = { path: files.deepReading, bytes: loaded.size, missing, ok: missing.length === 0 };
        }
      }
      const pdfRel = join(LIT, "pdf", key + ".pdf");
      const textRel = join(LIT, "text", key + ".txt");
      const bibRel = join(LIT, "bib", key + ".bib");
      const hasPdf = (await statOrNull(join(root, pdfRel))) !== null;
      const hasText = (await statOrNull(join(root, textRel))) !== null;
      const hasBib = (await statOrNull(join(root, bibRel))) !== null;
      const row = {
        citekey: key,
        title: text(meta.title) || key,
        year: meta.year === undefined ? null : meta.year,
        journal: text(meta.journal) || null,
        doi: text(meta.doi) || null,
        authors: authors.authors,
        authorCount: authors.authorCount,
        authorsLabel: authors.authorsLabel,
        pdf: hasPdf ? pdfRel : null,
        pdfPath: hasPdf ? join(root, pdfRel) : null,
        text: hasText ? textRel : null,
        bib: hasBib ? bibRel : null,
        summary,
        deepReading,
        card: files.card,
        note: files.note,
        summaryStatus: summary === null ? "missing" : summary.status
      };
      rows.push(row);
    }
    let filtered = rows;
    if (query.length > 0) {
      filtered = filtered.filter((row) =>
        [row.citekey, row.title, row.journal ?? "", row.doi ?? "", row.authors.join(" ")].join(" ").toLowerCase().includes(query)
      );
    }
    if (statusFilter.length > 0) filtered = filtered.filter((row) => row.summaryStatus === statusFilter);
    if (flag === "no_summary") filtered = filtered.filter((row) => row.summary === null);
    if (flag === "missing_sections") filtered = filtered.filter((row) => row.summary !== null && row.summary.ok === false);
    if (flag === "no_text") filtered = filtered.filter((row) => row.text === null);
    if (flag === "no_pdf") filtered = filtered.filter((row) => row.pdf === null);
    if (flag === "needs_review") filtered = filtered.filter((row) => row.summaryStatus === "needs_review");
    filtered.sort((left, right) => {
      const yearDiff = num(right.year) - num(left.year);
      if (yearDiff !== 0) return yearDiff;
      return left.citekey.localeCompare(right.citekey);
    });
    return ok({
      total: rows.length,
      counts: {
        papers: rows.length,
        withSummary: rows.filter((row) => row.summary !== null).length,
        summariesOk: rows.filter((row) => row.summary !== null && row.summary.ok).length,
        summariesMissingSections: rows.filter((row) => row.summary !== null && row.summary.ok === false).length,
        withoutSummary: rows.filter((row) => row.summary === null).length,
        needsReview: rows.filter((row) => row.summaryStatus === "needs_review").length,
        withDeepReading: rows.filter((row) => row.deepReading !== null).length,
        withText: rows.filter((row) => row.text !== null).length
      },
      requiredSections: required,
      rows: filtered.slice(0, MAX_LIST_ROWS)
    });
  }

  async function buildEntry(params) {
    const path = text(params.get("path")).trim();
    if (path.length === 0) return bodyError("bad_path", "缺少 path 参数");
    if (OPENABLE_PREFIXES.some((prefix) => path.startsWith(prefix)) === false) {
      return bodyError("bad_path", "该路径不在可打开的白名单内：" + path);
    }
    const loaded = await readEntry(path);
    if (loaded === null) return bodyError("not_found", "条目不存在：" + path, 404);
    const parsed = parseFrontmatter(loaded.source);
    return ok({
      path,
      size: loaded.size,
      mtime: loaded.mtime,
      truncated: loaded.truncated,
      frontmatter: parsed.fm,
      body: parsed.body,
      headings: headings(parsed.body),
      refs: extractRefs(parsed.body)
    });
  }

  function extractRefs(body) {
    const refs = new Set();
    const pattern = /\[\s*(?:text\s*)?L(\d+)(?:\s*[-–]\s*L?(\d+))?\s*\]/gi;
    let match = pattern.exec(body);
    while (match !== null) {
      refs.add(match[2] === undefined ? Number(match[1]) : Number(match[1]) + "-" + Number(match[2]));
      match = pattern.exec(body);
    }
    return [...refs].slice(0, 400);
  }

  async function sourceCandidates(citekey) {
    const candidates = {
      text: [join(LIT, "text", citekey + ".txt")],
      md: [join(LIT, "text", citekey + ".md"), join("00_inbox/manual_txt_and_md", citekey + ".md"), join("00_inbox/manual_txt_and_md", citekey + ".txt")],
      bib: [join(LIT, "bib", citekey + ".bib")],
      pdf: [join(LIT, "pdf", citekey + ".pdf")]
    };
    const found = [];
    for (const [kind, list] of Object.entries(candidates)) {
      for (const rel of list) {
        const info = await statOrNull(join(root, rel));
        if (info !== null && info.isFile()) {
          found.push({ kind, path: rel, size: info.size, mtime: info.mtime.toISOString() });
          break;
        }
      }
    }
    return found;
  }

  async function buildSource(params) {
    const citekey = text(params.get("citekey")).trim();
    if (!CITekey_RE.test(citekey)) return bodyError("bad_path", "citekey 不合法");
    const kind = text(params.get("kind")).trim() || "text";
    const offset = Math.max(0, Math.trunc(Number(text(params.get("offset")) || "0")) || 0);
    const limit = Math.min(2000, Math.max(50, Math.trunc(Number(text(params.get("limit")) || "800")) || 800));
    const candidates = await sourceCandidates(citekey);
    const chosen = candidates.find((item) => item.kind === kind) ?? candidates[0] ?? null;
    if (chosen === null) {
      return ok({ citekey, candidates, kind: null, lines: [], totalLines: 0, text: "没有找到这篇论文的原文材料（text/md/bib/pdf 都不存在）。" });
    }
    if (chosen.kind === "pdf") {
      return ok({ citekey, candidates, kind: "pdf", pdf: chosen.path, size: chosen.size, lines: [], totalLines: 0, text: "" });
    }
    const abs = join(root, chosen.path);
    const info = await statOrNull(abs);
    if (info === null) return bodyError("not_found", "原文文件不存在：" + chosen.path, 404);
    if (info.size > 8 * 1024 * 1024) return bodyError("too_large", "原文文件超过 8 MB，不在网页里逐行载入：" + chosen.path, 413);
    const source = (await readTextFile(abs)) ?? "";
    const all = source.split("\n");
    const window = all.slice(offset, offset + limit);
    const base = text(params.get("base")).trim() === "1";
    return ok({
      citekey,
      candidates,
      kind: chosen.kind,
      path: chosen.path,
      size: chosen.size,
      totalLines: all.length,
      offset,
      limit,
      base: base ? 1 : 0,
      lines: window.map((line, index) => ({ n: offset + index + 1, text: line }))
    });
  }

  async function buildInbox() {
    const ledger = await ingestLedger();
    const byName = new Map();
    const bySize = new Map();
    for (const record of ledger.values()) {
      for (const name of unwrapArray(record.names)) {
        if (typeof name === "string" && name.length > 0) byName.set(name, record);
      }
      if (typeof record.size === "number") {
        if (!bySize.has(record.size)) bySize.set(record.size, record);
        else bySize.set(record.size, null); // ambiguous size: do not claim it
      }
    }
    const dirs = ["pdf", "ris", "clips", "manual_txt_and_md", "web_pages", "SI", "scholar_graph_oa"];
    const summary = [];
    for (const name of dirs) {
      const entries = await listDir(join(root, "00_inbox", name));
      summary.push({ name, entries: entries.length });
    }
    const pdfs = [];
    const pdfDir = join(root, "00_inbox", "pdf");
    for (const entry of await listDir(pdfDir)) {
      if (!entry.isFile() || extname(entry.name).toLowerCase() !== ".pdf") continue;
      const info = await statOrNull(join(pdfDir, entry.name));
      const stem = basename(entry.name, extname(entry.name));
      const size = info === null ? 0 : info.size;
      let record = ledger.get(stem) ?? byName.get(entry.name) ?? null;
      let matched = record === null ? null : "name";
      if (record === null && bySize.get(size) != null) {
        record = bySize.get(size);
        matched = "size";
      }
      const stages = record === null ? {} : (record.stages ?? {});
      const done = Object.entries(stages).filter(([, value]) => typeof value === "string" && value.length > 0 && value !== "n/a");
      let status = "unseen";
      if (record !== null) {
        if (stages.summary !== undefined) status = "ingested";
        else status = done.length > 0 ? "partial" : "progress";
      }
      pdfs.push({
        name: entry.name,
        path: "00_inbox/pdf/" + entry.name,
        stem,
        size,
        mtime: info === null ? null : info.mtime.toISOString(),
        status,
        matched,
        citekey: record === null ? null : text(record.citekey),
        stages: Object.keys(stages),
        notes: record === null ? [] : unwrapArray(record.notes)
      });
    }
    pdfs.sort((left, right) => (right.mtime ?? "").localeCompare(left.mtime ?? ""));
    const counts = {
      pdfs: pdfs.length,
      ingested: pdfs.filter((row) => row.status === "ingested").length,
      partial: pdfs.filter((row) => row.status === "partial").length,
      progress: pdfs.filter((row) => row.status === "progress").length,
      unseen: pdfs.filter((row) => row.status === "unseen").length
    };
    return { counts, pdfs, summary };
  }

  async function buildInboxEndpoint() {
    const inbox = await buildInbox();
    return ok({ generatedAt: new Date().toISOString(), ...inbox });
  }

  async function buildValidate() {
    return await cached("validate", 60_000, async () => {
      const run = await runPython("validate_kb.py", ["--json"], 240_000);
      const parsed = parseJsonOutput(run);
      lastDiagnostics = parsed === null
        ? { state: "error", message: "校验器输出无法解析", rc: run.rc, durationMs: run.durationMs }
        : {
            state: "ready",
            errors: num(parsed.stats?.errors),
            warnings: num(parsed.stats?.warnings),
            docs: num(parsed.stats?.docs_scanned),
            findings: Array.isArray(parsed.findings) ? parsed.findings.length : 0,
            durationMs: run.durationMs,
            rc: run.rc
          };
      return ok({
        rc: run.rc,
        timedOut: run.timedOut,
        durationMs: run.durationMs,
        parsed,
        stderr: run.stderr.slice(-4000)
      });
    });
  }

  async function buildDoctor() {
    return await cached("doctor", 60_000, async () => {
      const run = await runPython("kb_doctor.py", ["--json"], 240_000);
      const parsed = parseJsonOutput(run);
      return ok({
        rc: run.rc,
        timedOut: run.timedOut,
        durationMs: run.durationMs,
        parsed,
        stderr: run.stderr.slice(-4000)
      });
    });
  }

  async function buildConfig() {
    const settingsAbs = join(resolveStateDir(), "config.json");
    const raw = await readTextFile(settingsAbs);
    let settings = null;
    try {
      settings = raw === null ? null : JSON.parse(raw);
    } catch {
      settings = null;
    }
    const journals = await readTextFile(join(root, "config/journals_highlight.md"));
    const journalRows = journals === null ? 0 : journals.split("\n").filter((line) => line.startsWith("|")).length;
    return ok({
      kbRoot: root,
      python: pyBin(),
      settings,
      paths: {
        journals: "config/journals_highlight.md",
        schema: SCHEMA_REL,
        reviewQueue: REVIEW_DIR,
        ledger: LEDGER_REL,
        summaries: LIT + "/summaries",
        text: LIT + "/text",
        pdf: LIT + "/pdf"
      },
      journals: { trackedRows: Math.max(0, journalRows - 2) }
    });
  }

  /* ---------------- writes ---------------- */

  async function writeVerdict(body) {
    const records = Array.isArray(body.records) ? body.records.map((item) => String(item).trim()) : [];
    if (records.length === 0) return bodyError("bad_request", "records 必须是非空数组");
    if (records.length > MAX_VERDICT_RECORDS) return bodyError("bad_request", "一次最多裁决 " + MAX_VERDICT_RECORDS + " 条记录");
    for (const record of records) {
      if (!RECORD_RE.test(record)) return bodyError("bad_path", "不是合法的复核记录路径：" + record);
    }
    const verdict = text(body.verdict).trim();
    if (VERDICTS.includes(verdict) === false) return bodyError("bad_request", "verdict 必须是 " + VERDICTS.join("/"));
    const reason = text(body.reason).trim().slice(0, 2000);
    if (verdict === "accept_with_edit" && reason.length === 0) return bodyError("bad_request", "accept_with_edit 必须写明改了哪里（reason）");
    const run = await runPython("accept_review.py", ["--json", "--verdict", verdict, "--reason", reason, ...records], 120_000);
    invalidate("validate");
    invalidate("doctor");
    return ok({
      rc: run.rc,
      timedOut: run.timedOut,
      durationMs: run.durationMs,
      result: parseJsonOutput(run),
      stdout: run.stdout.slice(-4000),
      stderr: run.stderr.slice(-4000)
    });
  }

  async function writeSettings(body) {
    const settingsAbs = join(resolveStateDir(), "config.json");
    const previous = (await readTextFile(settingsAbs)) ?? null;
    let current = {};
    if (previous !== null) {
      try {
        const parsed = JSON.parse(previous);
        if (parsed !== null && typeof parsed === "object" && Array.isArray(parsed) === false) current = parsed;
      } catch {
        current = {};
      }
    }
    const next = { ...current };
    if (typeof body.defaultTab === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(body.defaultTab)) next.defaultTab = body.defaultTab;
    if (Array.isArray(body.enabledTabs)) {
      next.enabledTabs = body.enabledTabs
        .filter((item) => typeof item === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(item))
        .slice(0, 24);
    }
    if (Number.isFinite(body.compareLines)) next.compareLines = Math.min(2000, Math.max(100, Math.trunc(body.compareLines)));
    next.updatedAt = new Date().toISOString();
    const dir = resolveStateDir();
    await mkdir(dir, { recursive: true });
    const temporary = settingsAbs + ".tmp-" + process.pid + "-" + Date.now();
    await writeFile(temporary, JSON.stringify(next, null, 2) + "\n", "utf8");
    await rename(temporary, settingsAbs);
    return ok({ settings: next, path: settingsAbs });
  }

  async function writeRebuildIndex() {
    const run = await runPython("build_index.py", ["--json"], 300_000);
    return ok({ rc: run.rc, timedOut: run.timedOut, durationMs: run.durationMs, result: parseJsonOutput(run), stderr: run.stderr.slice(-4000) });
  }

  return {
    endpoints: {
      "kb-overview": buildOverview,
      "kb-review-queue": buildReviewQueue,
      "kb-review-item": buildReviewItem,
      "kb-literature": buildLiterature,
      "kb-entry": buildEntry,
      "kb-source": buildSource,
      "kb-inbox": buildInboxEndpoint,
      "kb-validate": buildValidate,
      "kb-doctor": buildDoctor,
      "kb-config": buildConfig
    },
    write: {
      "kb-verdict": writeVerdict,
      "kb-settings": writeSettings,
      "kb-rebuild-index": writeRebuildIndex
    },
    invalidate
  };
}
