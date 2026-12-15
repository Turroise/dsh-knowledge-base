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
import { mkdir, readdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { basename, extname, join, relative, sep } from "node:path";
import { spawn } from "node:child_process";
import { loadPaperIndex, matchPdfName } from "./kb-match.mjs";
import { createSourceRouter } from "./kb-sources/router.mjs";
import { resolveStateDir, pythonCandidates as envPythonCandidates } from "./kb-env.mjs";

const LIT = "10_literature";
const REVIEW_DIR = "_meta/review_queue";
const LEDGER_REL = "_meta/ingest_ledger.jsonl";
const SCHEMA_REL = "config/schema.yaml";
const CITekey_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RECORD_RE = /^_meta\/review_queue\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.md$/;
const PAPER_STEM_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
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

const VERDICTS = Object.freeze(["accept", "accept_with_edit", "reject"]);
const LIFECYCLE_DEFAULT_TYPES = Object.freeze(["literature_summary", "literature_card", "discussion_summary"]);
const LIFECYCLE_SCAN_DIRS = Object.freeze([
  "10_literature/summaries",
  "10_literature/cards",
  "10_literature/notes",
  "20_concepts",
  "30_methods",
  "40_workflows",
  "50_discussions",
  "60_user",
  "70_references"
]);
const LIFECYCLE_CONTENT_PREFIXES = Object.freeze([
  "10_literature/",
  "20_concepts/",
  "30_methods/",
  "40_workflows/",
  "50_discussions/",
  "60_user/",
  "70_references/"
]);
const LIFECYCLE_MAX_PATHS = 500;

/* ---------------- R2 settings contract (issue #13 / New! badge) ----------------
 * The Web GUI settings page and the tracked-graph tab read the same object. Values
 * are normalised on every read (so an old config file cannot surprise the client)
 * and validated on every write. `newNodeDays` is the pre-R2 name of newBadgeDays:
 * it is still mirrored on disk so an older client keeps working. */
/* the client ships seven tabs, with 文献源 (sources) between the
 * literature list and the compare view. `diagnostics` was retired as a tab (its
 * two probes live in 体检/settings); it is only kept as a *legacy* id so an older
 * settings file migrates instead of being rejected. */
const TAB_IDS = Object.freeze(["overview", "inbox", "review", "literature", "sources", "compare", "graph"]);
const LEGACY_TAB_IDS = Object.freeze(["diagnostics"]);
const BADGE_DAY_TIERS = Object.freeze([3, 5, 7, 14, 30]);
const DEFAULT_BADGE_DAYS = 7;
const SETTINGS_VALUE_MAX = 64;
const KB_SETTINGS_DEFAULTS = Object.freeze({
  defaultTab: "overview",
  pageMode: "full",
  enabledTabs: TAB_IDS,
  compareLines: 400,
  entries: Object.freeze({ sidebar: true, topbar: true, rightbar: false }),
  composer: Object.freeze({ show: true }),
  newBadgeDays: DEFAULT_BADGE_DAYS,
  tabOrder: TAB_IDS
});

/* A summary carries TWO independent facts, and the UI must not collapse them:
 *   - `status`  = lifecycle state in frontmatter (needs_review / reviewed / …)
 *   - `reviewed`= whether a human signature exists (frontmatter reviewed_by)
 * In this corpus they disagree: all 60 summaries carry reviewed_by: "human" while
 * their status still says needs_review (accept_review.py:10-14,35-37 only rewrites
 * reviewed_by; it has no flag to advance status). So "needs_review" means
 * "AI-written, lifecycle not advanced" — NOT "nobody has signed". */
const SUMMARY_STATUS_MEANING = Object.freeze({
  needs_review: {
    label: "未推进（AI 稿）",
    meaning: "未推进（生命周期 status=needs_review）：AI 稿尚未被人工推进，不代表无人签字；人是否已签字看 reviewed 字段（本库常见 reviewed=true 而状态仍是 needs_review）"
  },
  reviewed: { label: "已审阅", meaning: "生命周期已推进到已审阅" },
  accepted: { label: "已接受", meaning: "复核结论为接受" },
  draft: { label: "草稿", meaning: "尚未完成，不应当作结论引用" },
  working: { label: "进行中", meaning: "正在补充内容" },
  deprecated: { label: "已废弃", meaning: "被更新的条目取代" },
  missing: { label: "无摘要", meaning: "这篇论文还没有摘要条目" },
  unknown: { label: "状态未知", meaning: "frontmatter 没有 status 字段" }
});

/** Directories scanned once to resolve a review target to its entry title. */
const KB_ENTRY_SCAN_DIRS = Object.freeze([
  "10_literature/summaries",
  "10_literature/cards",
  "10_literature/notes",
  "20_concepts",
  "30_methods",
  "40_workflows",
  "50_discussions",
  "60_user",
  "70_references"
]);
const ENTRY_SCAN_MAX_FILES = 400;
/** KB-relative dirs a literature source file may live in (path → citekey). */
const SOURCE_PATH_DIRS = Object.freeze([
  "10_literature/pdf",
  "10_literature/text",
  "10_literature/summaries",
  "10_literature/cards",
  "10_literature/notes",
  "10_literature/bib",
  "00_inbox/manual_txt_and_md",
  "00_inbox/pdf",
  "00_inbox/web_pages",
  "00_inbox/clips"
]);
const SOURCE_EXTS = Object.freeze([".pdf", ".txt", ".md", ".bib"]);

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

/** Derive allowed-accepted types from config/schema.yaml (top-level or extra.status_values). */
function lifecycleAllowedTypes(schemaSource) {
  const types = new Map();
  let inTypes = false;
  let current = null;
  for (const rawLine of String(schemaSource || "").split(/\r?\n/)) {
    const line = rawLine.replace(/\s+$/, "");
    if (/^types:\s*$/.test(line)) { inTypes = true; current = null; continue; }
    if (inTypes && /^\S/.test(line) && line.startsWith("#") === false) { inTypes = false; current = null; continue; }
    if (!inTypes) continue;
    const tm = /^  ([A-Za-z_][A-Za-z0-9_]*):\s*$/.exec(line);
    if (tm !== null) {
      current = tm[1];
      if (types.has(current) === false) types.set(current, { statusValues: null });
      continue;
    }
    if (current === null) continue;
    const sm = /^\s+status_values:\s*\[(.*)\]\s*(?:#.*)?$/.exec(line);
    if (sm !== null) {
      const values = sm[1].split(",").map((part) => part.trim().replace(/^["']|["']$/g, "")).filter((part) => part.length > 0);
      types.get(current).statusValues = values;
    }
  }
  let foundAny = false;
  const allowed = new Set();
  for (const [name, spec] of types.entries()) {
    if (Array.isArray(spec.statusValues) === false) continue;
    foundAny = true;
    if (spec.statusValues.includes("accepted")) allowed.add(name);
  }
  if (!foundAny) {
    const keys = types.size > 0 ? new Set(types.keys()) : null;
    for (const name of LIFECYCLE_DEFAULT_TYPES) {
      if (keys === null || keys.has(name)) allowed.add(name);
    }
  }
  return allowed;
}

function lifecycleCountsFromEntries(entries, allowedTypes) {
  const counts = { needsReview: 0, eligible: 0, unreviewed: 0, accepted: 0 };
  for (const entry of entries) {
    if (entry.status === "needs_review") {
      counts.needsReview += 1;
      if (allowedTypes.has(entry.type) && entry.reviewedBy === "human") counts.eligible += 1;
      else if (entry.reviewedBy !== "human") counts.unreviewed += 1;
    } else if (entry.status === "accepted" && allowedTypes.has(entry.type)) {
      counts.accepted += 1;
    }
  }
  return counts;
}

export function createKbApi({ kbRoot, sourcesOptions } = {}) {
  const root = kbRoot;
  /* Capture the state dir + python at factory creation so a portable backend
     can inject them through env (KB_STATE_DIR / KB_PYTHON) while loading an
     isolated host instance, then restore process.env without losing them. */
  const stateDir = resolveStateDir(process.env);
  const pythonCandidates = envPythonCandidates(process.env);
  const cache = new Map();
  /** Last completed validator run; overview never waits for a run in flight. */
  let lastDiagnostics = { state: "idle" };

  function pyBin() {
    return pythonCandidates[0] || "python3";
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

  async function collectLifecycleEntries() {
    const entries = [];
    async function walk(rel, depth) {
      let items;
      try {
        items = await readdir(join(root, rel), { withFileTypes: true });
      } catch {
        return;
      }
      for (const item of items) {
        if (item.name.startsWith(".") || item.name.startsWith("_")) continue;
        const child = rel + "/" + item.name;
        if (item.isDirectory()) {
          if (depth < 4) await walk(child, depth + 1);
          continue;
        }
        if (!item.isFile() || item.name.endsWith(".md") === false) continue;
        let source;
        try {
          source = await readFile(join(root, child), "utf8");
        } catch {
          continue;
        }
        const parsed = parseFrontmatter(source);
        const fm = parsed.fm || {};
        const type = text(fm.type);
        const status = text(fm.status);
        if (type.length === 0 || status.length === 0) continue;
        entries.push({ path: child, type, status, reviewedBy: text(fm.reviewed_by) });
      }
    }
    for (const dir of LIFECYCLE_SCAN_DIRS) await walk(dir, 0);
    return entries;
  }

  async function computeLifecycleCounts() {
    const schemaSource = await readTextFile(join(root, SCHEMA_REL));
    const allowed = lifecycleAllowedTypes(schemaSource ?? "");
    const entries = await collectLifecycleEntries();
    return lifecycleCountsFromEntries(entries, allowed);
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

  /* ---------------- R2: search index, settings, path → citekey ---------------- */

  /** Recursively collect *.md files under one KB-relative directory (bounded). */
  async function walkMarkdown(relDir, acc, limit) {
    if (acc.length >= limit) return;
    const dir = join(root, relDir);
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error && error.code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries) {
      if (acc.length >= limit) return;
      if (entry.name.startsWith("_") || entry.name.startsWith(".")) continue;
      const rel = relDir + "/" + entry.name;
      if (entry.isDirectory()) {
        await walkMarkdown(rel, acc, limit);
        continue;
      }
      if (entry.isFile() && extname(entry.name) === ".md") acc.push(rel);
    }
  }

  /**
   * `id` → {title, path, citekey} for every KB entry, plus `basename` → same.
   * One bounded scan (~120 files today) cached for 30 s; it is what lets the
   * review queue show a paper title and lets kb-source accept a bare filename.
   */
  async function entryTitleIndex() {
    return await cached("kb-entry-titles", 30_000, async () => {
      const files = [];
      for (const relDir of KB_ENTRY_SCAN_DIRS) await walkMarkdown(relDir, files, ENTRY_SCAN_MAX_FILES);
      const byId = new Map();
      const byStem = new Map();
      for (const rel of files) {
        const source = await readTextFile(join(root, rel));
        if (source === null) continue;
        const parsed = parseFrontmatter(source);
        const id = text(parsed.fm.id).trim();
        const title = text(parsed.fm.title).trim();
        const citekey = text(parsed.fm.citekey).trim();
        const row = { id, title, path: rel, citekey };
        if (id.length > 0 && byId.has(id) === false) byId.set(id, row);
        const stem = basename(rel, ".md");
        if (byStem.has(stem) === false) byStem.set(stem, row);
      }
      return { byId, byStem, files: files.length };
    });
  }

  /** Title of a scholar-graph paper record (falls back to the DOI-shaped id). */
  async function paperRecordTitle(nodeId) {
    const key = nodeId.includes(":") ? nodeId.slice(nodeId.indexOf(":") + 1) : nodeId;
    if (!CITekey_RE.test(key)) return null;
    const rel = "scholar_graph/records/papers/" + key + ".md";
    const source = await readTextFile(join(root, rel));
    if (source === null) return null;
    const parsed = parseFrontmatter(source);
    return text(parsed.fm.title).trim() || null;
  }

  /**
   * Everything the review queue needs to be searchable by what a human remembers:
   * the paper title, the citekey, the target entry title and the record file name.
   * Cached because 87 records × (meta + entry index) must not run per keystroke.
   */
  async function reviewSearchIndex() {
    return await cached("kb-review-search", 30_000, async () => {
      const [metas, entries] = await Promise.all([paperMeta(), entryTitleIndex()]);
      const paperTitles = new Map();
      for (const { key, meta } of metas) paperTitles.set(key, text(meta.title).trim() || key);
      return { paperTitles, entries };
    });
  }

  /** Split `literature:key` / `paper:10.1/x` into type + key. */
  function splitTarget(target) {
    const value = text(target).trim();
    const at = value.indexOf(":");
    if (at < 0) return { type: "", key: value };
    return { type: value.slice(0, at), key: value.slice(at + 1) };
  }

  /**
   * Resolve one review target to the fields a human would search for. Every
   * lookup is best-effort: an unknown target yields nulls, never an error.
   */
  async function describeReviewTarget(target) {
    const { type, key } = splitTarget(target);
    const index = await reviewSearchIndex();
    const out = { targetType: type, citekey: null, paperTitle: null, targetTitle: null, targetPath: null };
    if (key.length === 0) return out;
    if (type === "literature") {
      if (CITekey_RE.test(key)) out.citekey = key;
      out.paperTitle = index.paperTitles.get(key) ?? null;
      const entry = index.entries.byId.get("literature:" + key) ?? index.entries.byStem.get(key) ?? null;
      if (entry !== null) {
        out.targetTitle = entry.title || out.paperTitle;
        out.targetPath = entry.path;
      } else {
        out.targetTitle = out.paperTitle;
      }
      if (out.paperTitle === null && out.targetTitle !== null) out.paperTitle = out.targetTitle;
      return out;
    }
    if (type === "paper") {
      out.paperTitle = await paperRecordTitle(key);
      out.targetTitle = out.paperTitle;
      return out;
    }
    const entry = index.entries.byId.get(type + ":" + key) ?? null;
    if (entry !== null) {
      out.targetTitle = entry.title || null;
      out.targetPath = entry.path;
      if (entry.citekey.length > 0) out.citekey = entry.citekey;
    }
    return out;
  }

  /** Status semantics for one literature row (raw string stays in `summaryStatus`). */
  function summaryStatusOf(summary, reviewRecord) {
    const raw = summary === null ? "missing" : text(summary.status).trim() || "unknown";
    const meaning = SUMMARY_STATUS_MEANING[raw] ?? {
      label: raw,
      meaning: "未在词表内的 status，按原值展示"
    };
    const resolved = reviewRecord !== null && reviewRecord.pending === false;
    const signedBy = summary === null ? "" : text(summary.reviewedBy).trim();
    return {
      status: raw,
      label: meaning.label,
      meaning: meaning.meaning,
      // Axis 1 vs axis 2: the lifecycle string above never implies a signature.
      reviewed: signedBy !== "" && signedBy !== "none",
      reviewedBy: signedBy === "" || signedBy === "none" ? null : signedBy,
      needsReview: raw === "needs_review",
      sectionsOk: summary === null ? null : summary.ok === true,
      missingSections: summary === null ? [] : summary.missing ?? [],
      review: reviewRecord === null
        ? null
        : {
            path: reviewRecord.path,
            verdict: reviewRecord.verdict,
            pending: reviewRecord.pending,
            resolved,
            reviewedBy: reviewRecord.reviewedBy,
            updated: reviewRecord.updated
          }
    };
  }

  /** target id → review record (first record wins; the queue is append-only). */
  async function reviewByTargetIndex() {
    return await cached("kb-review-by-target", 30_000, async () => {
      const rows = await collectReviewRecords();
      const map = new Map();
      for (const row of rows) {
        const target = text(row.target).trim();
        if (target.length === 0) continue;
        if (map.has(target) === false) map.set(target, row);
      }
      return map;
    });
  }

  function settingsPath() {
    return join(stateDir, "config.json");
  }

  function snapBadgeDays(value) {
    if (!Number.isFinite(value)) return null;
    const day = Math.trunc(value);
    if (BADGE_DAY_TIERS.includes(day)) return day;
    let best = BADGE_DAY_TIERS[0];
    for (const tier of BADGE_DAY_TIERS) {
      if (Math.abs(tier - day) < Math.abs(best - day)) best = tier;
    }
    return best;
  }

  function booleanOr(value, fallback) {
    return typeof value === "boolean" ? value : fallback;
  }

  /**
   * One normalised settings object for both readers (tab shell + graph tab).
   * Unknown keys survive untouched in `raw`; nothing here throws on bad input.
   */
  function normalizeSettings(raw) {
    const source = raw !== null && typeof raw === "object" && Array.isArray(raw) === false ? raw : {};
    const entriesRaw = source.entries !== null && typeof source.entries === "object" ? source.entries : {};
    const composerRaw = source.composer !== null && typeof source.composer === "object" ? source.composer : {};
    const legacyDays = Number.isFinite(source.newNodeDays) ? source.newNodeDays : null;
    const explicitDays = Number.isFinite(source.newBadgeDays) ? source.newBadgeDays : null;
    const badgeDays = explicitDays !== null ? explicitDays : legacyDays;
    const snapped = snapBadgeDays(badgeDays);
    const tabOrderRaw = Array.isArray(source.tabOrder) ? source.tabOrder : [];
    const enabledRaw = Array.isArray(source.enabledTabs) ? source.enabledTabs : [];
    /* A pre-R15 file is recognised by a retired id anywhere in it (defaultTab /
       tabOrder / enabledTabs). Such a file predates `sources`, so the migration
       adds 文献源 exactly once — a config that already knows `sources` and simply
       has it switched off is respected. */
    const legacyTabs = tabOrderRaw.includes("diagnostics") || enabledRaw.includes("diagnostics") || source.defaultTab === "diagnostics";
    const tabOrder = [];
    for (const tab of tabOrderRaw) {
      if (typeof tab !== "string" || TAB_IDS.includes(tab) === false || tabOrder.includes(tab)) continue;
      tabOrder.push(tab);
    }
    /* Missing tabs are inserted at their canonical neighbourhood (not appended):
       a config that predates 文献源 keeps its own relative order and still gets
       sources between 文献库 and 对照, which is what the client renders. */
    for (const tab of TAB_IDS) {
      if (tabOrder.includes(tab)) continue;
      const position = TAB_IDS.indexOf(tab);
      let insertAt = tabOrder.length;
      for (let index = 0; index < tabOrder.length; index += 1) {
        if (TAB_IDS.indexOf(tabOrder[index]) > position) { insertAt = index; break; }
      }
      tabOrder.splice(insertAt, 0, tab);
    }
    const enabledTabs = [];
    for (const tab of enabledRaw) {
      if (typeof tab !== "string" || TAB_IDS.includes(tab) === false || enabledTabs.includes(tab)) continue;
      enabledTabs.push(tab);
    }
    if (legacyTabs && enabledRaw.length > 0 && enabledTabs.includes("sources") === false) enabledTabs.push("sources");
    // Stable, client-compatible order: enabledTabs follow TAB_IDS, not insertion order.
    enabledTabs.sort((left, right) => TAB_IDS.indexOf(left) - TAB_IDS.indexOf(right));
    const defaultTab = typeof source.defaultTab === "string" && TAB_IDS.includes(source.defaultTab)
      ? source.defaultTab
      : (source.defaultTab === "diagnostics" ? "overview" : KB_SETTINGS_DEFAULTS.defaultTab);
    const settings = {
      defaultTab,
      pageMode: source.pageMode === "shell" || source.pageMode === "full" || source.pageMode === "scroll"
        ? source.pageMode
        : KB_SETTINGS_DEFAULTS.pageMode,
      enabledTabs: enabledTabs.length > 0 ? enabledTabs : [...TAB_IDS],
      compareLines: Number.isFinite(source.compareLines)
        ? Math.min(2000, Math.max(100, Math.trunc(source.compareLines)))
        : KB_SETTINGS_DEFAULTS.compareLines,
      entries: {
        sidebar: booleanOr(entriesRaw.sidebar, KB_SETTINGS_DEFAULTS.entries.sidebar),
        topbar: booleanOr(entriesRaw.topbar, KB_SETTINGS_DEFAULTS.entries.topbar),
        rightbar: booleanOr(entriesRaw.rightbar, KB_SETTINGS_DEFAULTS.entries.rightbar)
      },
      composer: { show: booleanOr(composerRaw.show, KB_SETTINGS_DEFAULTS.composer.show) },
      newBadgeDays: snapped ?? DEFAULT_BADGE_DAYS,
      // Mirror for a client that still reads the pre-R2 name.
      newNodeDays: snapped ?? DEFAULT_BADGE_DAYS,
      tabOrder,
      migrated: {
        newNodeDays: legacyDays !== null,
        tabs: legacyTabs,
        unknownKeys: Object.keys(source).filter((key) => [
          "defaultTab", "pageMode", "enabledTabs", "compareLines", "entries", "composer",
          "newBadgeDays", "newNodeDays", "tabOrder", "updatedAt"
        ].includes(key) === false)
      }
    };
    return settings;
  }

  /**
   * `path` (KB-relative entry/source path, or a bare filename) → citekey.
   * Returns {citekey, kind, path} or {error, status} with a readable message.
   */
  async function citekeyFromPath(rawPath) {
    const declared = text(rawPath).trim().replace(/^\.\//, "");
    if (declared.length === 0) return { error: "缺少 path 参数", status: 400 };
    if (declared.startsWith("/")) return { error: "path 必须是知识库内的相对路径：" + declared, status: 400 };
    if (declared.includes("\u0000")) return { error: "path 含非法字符", status: 400 };
    if (declared.split("/").includes("..")) return { error: "path 不允许包含 .. 段：" + declared, status: 400 };
    const ext = extname(declared).toLowerCase();
    const kind = ext === ".pdf" ? "pdf" : ext === ".bib" ? "bib" : ext === ".txt" ? "text" : ext === ".md" ? "md" : null;
    let rest = declared;
    // A known dir prefix pins the directory; otherwise the bare filename is used.
    const dir = SOURCE_PATH_DIRS.find((prefix) => declared.startsWith(prefix + "/"));
    let key;
    if (dir !== undefined) {
      rest = declared.slice(dir.length + 1);
      const segments = rest.split("/");
      key = segments.length === 1 ? basename(rest, extname(rest)) : basename(segments[segments.length - 1], extname(segments[segments.length - 1]));
      if (segments.length > 1 && segments[0].length > 0 && CITekey_RE.test(segments[0]) && basename(segments[segments.length - 1]).startsWith("deep_reading")) {
        key = segments[0];
      }
    } else {
      key = basename(rest, extname(rest));
    }
    if (!CITekey_RE.test(key)) {
      return { error: "无法从该路径解析出 citekey（文件名不是合法 citekey）：" + declared, status: 400 };
    }
    const index = await literatureIndex();
    const candidates = await sourceCandidates(key);
    if (index.has(key) === false && candidates.length === 0) {
      return {
        error: "该路径没有对应的文献条目或原文： " + declared + "（解析出的 citekey 是 " + key + "）",
        status: 404
      };
    }
    return { citekey: key, kind, path: declared };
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
      .map((row) => ({ path: row.path, title: row.title, paperTitle: row.paperTitle, targetTitle: row.targetTitle, target: row.target, created: row.created, reason: row.reason }));
    const recent = reviewRows
      .filter((row) => row.pending === false)
      .sort((left, right) => right.updated.localeCompare(left.updated))
      .slice(0, 8)
      .map((row) => ({ path: row.path, title: row.title, paperTitle: row.paperTitle, targetTitle: row.targetTitle, verdict: row.verdict, reviewedBy: row.reviewedBy, updated: row.updated }));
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
      const target = text(parsed.fm.target).trim();
      const described = await describeReviewTarget(target);
      const row = {
        path: rel,
        recordFileName: entry.name,
        id: text(parsed.fm.id),
        title: text(parsed.fm.title),
        target,
        targetType: described.targetType,
        typ: text(parsed.fm.type),
        status,
        verdict: verdict.length === 0 ? "pending" : verdict,
        pending,
        reviewedBy: text(parsed.fm.reviewed_by),
        created: text(parsed.fm.created),
        updated: text(parsed.fm.updated) || text(parsed.fm.created),
        reason: text(parsed.fm.reason),
        raisedBy: text(parsed.fm.raised_by),
        bytes: source.length,
        // R2 (issue #7/#9): what a human remembers is the paper title, not the
        // record slug — searchText is the one string the client may filter on.
        citekey: described.citekey,
        paperTitle: described.paperTitle,
        targetTitle: described.targetTitle,
        targetPath: described.targetPath,
        searchText: [
          entry.name,
          text(parsed.fm.title),
          target,
          described.citekey ?? "",
          described.paperTitle ?? "",
          described.targetTitle ?? "",
          text(parsed.fm.reason),
          rel,
          text(parsed.fm.verdict),
          status
        ].join(" ").toLowerCase()
      };
      rows.push(row);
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
      // searchText already carries the paper title, citekey and target entry title,
      // so a search keyword can match a record whose slug never mentions it.
      filtered = filtered.filter((row) => row.searchText.includes(query));
    }
    return ok({
      counts: {
        total: rows.length,
        pending: rows.filter((row) => row.pending === true).length,
        resolved: rows.filter((row) => row.pending === false).length,
        matched: filtered.length
      },
      query: { q: text(params.get("q")).trim(), status },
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
    const [index, metas, required, reviewByTarget] = await Promise.all([
      literatureIndex(),
      paperMeta(),
      requiredSections(),
      reviewByTargetIndex()
    ]);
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
      // R2 (issue #6): the row must explain what `needs_review` means and point at
      // the actual review record, so the UI can offer "去审阅" instead of a dead label.
      const reviewRecord = reviewByTarget.get("literature:" + key)
        ?? reviewByTarget.get(key)
        ?? null;
      const status = summaryStatusOf(summary, reviewRecord);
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
        // Raw status stays byte-compatible with the pre-R2 field…
        summaryStatus: summary === null ? "missing" : summary.status,
        // …and the semantic block is additive. `status` is the lifecycle string;
        // `reviewed` / `reviewedBy` are the independent signature axis; the full
        // object (sections, review record, label, meaning) lives in `statusDetail`.
        status: status.status,
        statusLabel: status.label,
        statusMeaning: status.meaning,
        reviewed: status.reviewed,
        reviewedBy: status.reviewedBy,
        statusReviewed: status.reviewed,
        statusDetail: status,
        reviewRecord: status.review === null ? null : status.review.path,
        reviewVerdict: status.review === null ? null : status.review.verdict,
        reviewPending: status.review === null ? null : status.review.pending,
        inReviewQueue: status.review !== null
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
    const lifecycleCounts = await computeLifecycleCounts();
    return ok({
      lifecycleCounts,
      total: rows.length,
      counts: {
        papers: rows.length,
        withSummary: rows.filter((row) => row.summary !== null).length,
        summariesOk: rows.filter((row) => row.summary !== null && row.summary.ok).length,
        summariesMissingSections: rows.filter((row) => row.summary !== null && row.summary.ok === false).length,
        withoutSummary: rows.filter((row) => row.summary === null).length,
        needsReview: rows.filter((row) => row.summaryStatus === "needs_review").length,
        inReviewQueue: rows.filter((row) => row.inReviewQueue === true).length,
        reviewResolved: rows.filter((row) => row.reviewPending === false).length,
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

  /**
   * R2 (issue #6): the "原文对照" jump hands us the path of the entry the user is
   * looking at. When that path names a real file we must serve THAT file — not
   * another file that merely shares its citekey. A bare filename is looked up in
   * the known source directories so "防止重复" click-throughs work too.
   */
  async function resolveSourcePath(rawPath) {
    const declared = text(rawPath).trim().replace(/^\.\//, "");
    if (declared.length === 0) return null;
    if (declared.startsWith("/") || declared.includes("\u0000") || declared.split("/").includes("..")) return null;
    const ext = extname(declared).toLowerCase();
    if (SOURCE_EXTS.includes(ext) === false) return null;
    const kind = ext === ".pdf" ? "pdf" : ext === ".bib" ? "bib" : ext === ".txt" ? "text" : "md";
    const probe = async (rel) => {
      const info = await statOrNull(join(root, rel));
      if (info === null || info.isFile() !== true) return null;
      return { kind, path: rel, size: info.size, mtime: info.mtime.toISOString() };
    };
    const direct = await probe(declared);
    if (direct !== null) return direct;
    const name = basename(declared);
    for (const dir of SOURCE_PATH_DIRS) {
      const hit = await probe(join(dir, name));
      if (hit !== null) return hit;
    }
    return await probe(join("00_inbox", name));
  }

  async function buildSource(params) {
    let citekey = text(params.get("citekey")).trim();
    const declaredPath = text(params.get("path")).trim();
    let resolvedFrom = citekey.length > 0 ? "citekey" : null;
    let pathKind = null;
    // R2 (issue #6): the "原文对照" jump passes the entry path it is looking at.
    // Accept a KB-relative path or a bare filename as well as a citekey.
    const direct = declaredPath.length > 0 ? await resolveSourcePath(declaredPath) : null;
    if (citekey.length === 0 && declaredPath.length > 0) {
      const derived = await citekeyFromPath(declaredPath);
      if (derived.error === undefined) {
        citekey = derived.citekey;
        pathKind = derived.kind;
      } else if (direct === null) {
        return bodyError("bad_path", derived.error, derived.status ?? 400);
      }
      resolvedFrom = "path";
    }
    if (direct === null && !CITekey_RE.test(citekey)) {
      return bodyError("bad_path", declaredPath.length > 0
        ? "无法从 path 解析出 citekey：" + declaredPath
        : "缺少 citekey 或 path 参数（两者至少给一个）");
    }
    const kind = text(params.get("kind")).trim() || pathKind || "text";
    const offset = Math.max(0, Math.trunc(Number(text(params.get("offset")) || "0")) || 0);
    const limit = Math.min(2000, Math.max(50, Math.trunc(Number(text(params.get("limit")) || "800")) || 800));
    const citekeyOut = CITekey_RE.test(citekey) ? citekey : null;
    const candidates = citekeyOut === null ? [] : await sourceCandidates(citekey);
    const chosen = direct ?? candidates.find((item) => item.kind === kind) ?? candidates[0] ?? null;
    if (chosen === null) {
      return ok({
        citekey: citekeyOut,
        requestedPath: declaredPath.length > 0 ? declaredPath : null,
        resolvedFrom,
        candidates,
        kind: null,
        lines: [],
        totalLines: 0,
        text: "没有找到这篇论文的原文材料（text/md/bib/pdf 都不存在）。"
      });
    }
    if (chosen.kind === "pdf") {
      return ok({
        citekey: citekeyOut,
        requestedPath: declaredPath.length > 0 ? declaredPath : null,
        resolvedFrom,
        chosenPath: chosen.path,
        candidates,
        kind: "pdf",
        pdf: chosen.path,
        size: chosen.size,
        lines: [],
        totalLines: 0,
        text: ""
      });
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
      citekey: citekeyOut,
      requestedPath: declaredPath.length > 0 ? declaredPath : null,
      resolvedFrom,
      chosenPath: chosen.path,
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
    let paperIndex = [];
    try {
      paperIndex = await loadPaperIndex(root);
    } catch {
      /* graph.json is derived; an inbox listing must not fail because it is missing */
      paperIndex = [];
    }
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
      let paperId = null;
      let paperTitle = null;
      let paperMatch = null;
      let paperCandidates = [];
      if (PAPER_STEM_RE.test(stem)) {
        paperId = stem;
        paperMatch = "filename";
        const known = paperIndex.find((paper) => paper.paperId === stem);
        paperTitle = known === undefined ? null : known.label;
      } else {
        const byTitle = matchPdfName(entry.name, paperIndex);
        if (byTitle.ok === true) {
          paperId = byTitle.paperId;
          paperTitle = byTitle.label;
          paperMatch = byTitle.kind;
        } else if (byTitle.reason === "ambiguous") {
          paperCandidates = Array.isArray(byTitle.candidates) ? byTitle.candidates : [];
        }
      }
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
        paperId,
        paperTitle,
        paperMatch,
        paperCandidates,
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
    const settingsAbs = settingsPath();
    const raw = await readTextFile(settingsAbs);
    let rawSettings = null;
    let parseError = null;
    try {
      rawSettings = raw === null ? null : JSON.parse(raw);
    } catch (error) {
      // A corrupt settings file must not blank the UI: report it and serve defaults.
      rawSettings = null;
      parseError = error instanceof Error ? error.message : String(error);
    }
    const settings = normalizeSettings(rawSettings);
    const journals = await readTextFile(join(root, "config/journals_highlight.md"));
    const journalRows = journals === null ? 0 : journals.split("\n").filter((line) => line.startsWith("|")).length;
    return ok({
      kbRoot: root,
      python: pyBin(),
      // `settings` is the normalised contract (always complete); `settingsRaw` is the
      // file as found, for the diagnostics tab and for "did my write land?" checks.
      settings,
      settingsRaw: rawSettings,
      settingsParseError: parseError,
      settingsPath: settingsAbs,
      defaults: KB_SETTINGS_DEFAULTS,
      badgeDayTiers: BADGE_DAY_TIERS,
      tabs: TAB_IDS,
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
    invalidate("kb-");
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

  async function validateLifecycleTarget(raw) {
    if (typeof raw !== "string") return { error: "paths 每项必须是字符串" };
    const value = raw.trim();
    if (value.length === 0 || value.length > 512) return { error: "路径为空或过长" };
    if (value.includes("\u0000") || value.includes("\\") || value.startsWith("/") || /^[A-Za-z]:/.test(value)) {
      return { error: "路径必须是 KB 内的相对路径（拒绝绝对路径、NUL、反斜杠）：" + value };
    }
    const segments = value.split("/");
    if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
      return { error: "路径含空段、. 或 ..，已拒绝：" + value };
    }
    if (value.endsWith(".md") === false) return { error: "只允许合法的 .md 知识条目文件：" + value };
    if (LIFECYCLE_CONTENT_PREFIXES.some((prefix) => value.startsWith(prefix)) === false) {
      return { error: "路径不在允许的知识条目目录（10_literature/…、50_discussions/… 等）：" + value };
    }
    const abs = await resolve(value);
    if (abs === null) return { error: "路径解析失败：" + value };
    let realRoot;
    let realTarget;
    try {
      realRoot = await realpath(root);
      realTarget = await realpath(abs);
    } catch {
      return { error: "文件不存在：" + value };
    }
    if (realTarget.startsWith(realRoot + "/") === false) return { error: "路径越界（符号链接指向 KB 外）：" + value };
    const realRel = relative(realRoot, realTarget).split(sep).join("/");
    if (LIFECYCLE_CONTENT_PREFIXES.some((prefix) => realRel.startsWith(prefix)) === false) {
      return { error: "路径解析后不在允许的知识条目目录（拒绝符号链接越界）：" + value };
    }
    const info = await statOrNull(realTarget);
    if (info === null || info.isFile() !== true) return { error: "目标不是普通文件：" + value };
    return { path: realRel };
  }

  async function writeLifecycleAdvance(body) {
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      return bodyError("bad_request", "body 必须是 JSON 对象");
    }
    if (body.all !== undefined && typeof body.all !== "boolean") return bodyError("bad_request", "all 必须是布尔值");
    if (body.paths !== undefined && Array.isArray(body.paths) === false) return bodyError("bad_request", "paths 必须是字符串数组");
    if (body.dryRun !== undefined && typeof body.dryRun !== "boolean") return bodyError("bad_request", "dryRun 必须是布尔值");
    if (body.reason !== undefined && typeof body.reason !== "string") return bodyError("bad_request", "reason 必须是字符串");
    const all = body.all === true;
    const rawPaths = Array.isArray(body.paths) ? body.paths : [];
    if (!all && rawPaths.length === 0) {
      return bodyError("bad_request", "必须明确 all:true 或 paths（非空数组），两者至少给一个；不能空操作");
    }
    if (rawPaths.length > LIFECYCLE_MAX_PATHS) {
      return bodyError("bad_request", "paths 一次最多 " + LIFECYCLE_MAX_PATHS + " 条");
    }
    if (rawPaths.some((item) => typeof item !== "string")) {
      return bodyError("bad_request", "paths 每项必须是字符串");
    }
    const paths = [];
    const seen = new Set();
    for (const raw of rawPaths) {
      const checked = await validateLifecycleTarget(raw);
      if (checked.error) {
        return { status: 400, body: { ok: false, error: { code: "bad_path", message: checked.error, path: typeof raw === "string" ? raw : null } } };
      }
      if (seen.has(checked.path) === false) {
        seen.add(checked.path);
        paths.push(checked.path);
      }
    }
    const dryRun = body.dryRun === true;
    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";
    const argv = ["--json"];
    if (all) argv.push("--all");
    argv.push(...paths);
    argv.push(dryRun ? "--dry-run" : "--apply");
    argv.push("--reason", reason.length > 0 ? reason : "kb-lifecycle-advance", "--root", root);
    const run = await runPython("advance_lifecycle.py", argv, 120_000);
    const parsed = parseJsonOutput(run);
    if (run.rc !== 0 || parsed === null || parsed.ok !== true) {
      const errors = parsed !== null && Array.isArray(parsed.errors) ? parsed.errors : null;
      if (errors !== null || run.rc === 2) {
        const message = errors !== null && errors.length > 0
          ? errors.map((entry) => "[" + (entry.reason || "error") + "] " + (entry.target || "") + ": " + (entry.message || "")).join("; ")
          : (parsed !== null && typeof parsed.error === "string" ? parsed.error : "生命周期脚本拒绝了请求");
        return { status: 400, body: { ok: false, error: { code: "bad_request", message, details: errors || [] } } };
      }
      return {
        status: 500,
        body: {
          ok: false,
          error: {
            code: "script_failed",
            message: "advance_lifecycle.py 执行失败",
            rc: run.rc,
            timedOut: run.timedOut,
            stderr: run.stderr.slice(-2000)
          }
        }
      };
    }
    invalidate("validate");
    invalidate("doctor");
    let indexRebuild = null;
    if (!dryRun && parsed.counts !== null && typeof parsed.counts === "object" && Number(parsed.counts.applied) > 0) {
      const build = await runPython("build_index.py", ["--json"], 300_000);
      indexRebuild = {
        rc: build.rc,
        timedOut: build.timedOut,
        durationMs: build.durationMs,
        parsed: parseJsonOutput(build),
        stderr: build.stderr.slice(-1000)
      };
    }
    return ok({
      ...parsed,
      rc: run.rc,
      timedOut: run.timedOut,
      durationMs: run.durationMs,
      indexRebuild
    });
  }

  async function writeSettings(body) {
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      return bodyError("bad_request", "settings body must be an object");
    }
    const settingsAbs = settingsPath();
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
    const migrations = [];
    if (body.defaultTab !== undefined) {
      if (typeof body.defaultTab !== "string") {
        return bodyError("bad_request", "defaultTab must be one of " + TAB_IDS.join("|"));
      }
      if (body.defaultTab === "diagnostics") {
        next.defaultTab = "overview";
        migrations.push("defaultTab:diagnostics→overview（该页签已移除）");
      } else if (TAB_IDS.includes(body.defaultTab) === false) {
        return bodyError("bad_request", "defaultTab must be one of " + TAB_IDS.join("|"));
      } else {
        next.defaultTab = body.defaultTab;
      }
    }
    if (body.pageMode !== undefined) {
      if (body.pageMode !== "shell" && body.pageMode !== "full" && body.pageMode !== "scroll") {
        return bodyError("bad_request", "pageMode must be shell, full or scroll");
      }
      next.pageMode = body.pageMode;
    }
    if (body.enabledTabs !== undefined) {
      if (Array.isArray(body.enabledTabs) === false) return bodyError("bad_request", "enabledTabs must be an array");
      const tabs = [];
      for (const item of body.enabledTabs) {
        if (typeof item !== "string") return bodyError("bad_request", "enabledTabs may only contain " + TAB_IDS.join("|"));
        if (LEGACY_TAB_IDS.includes(item)) {
          if (migrations.includes("enabledTabs:diagnostics removed") === false) migrations.push("enabledTabs:diagnostics removed");
          continue;
        }
        if (TAB_IDS.includes(item) === false) {
          return bodyError("bad_request", "enabledTabs may only contain " + TAB_IDS.join("|"));
        }
        if (tabs.includes(item) === false) tabs.push(item);
      }
      if (migrations.length > 0 && tabs.includes("sources") === false) tabs.push("sources");
      tabs.sort((left, right) => TAB_IDS.indexOf(left) - TAB_IDS.indexOf(right));
      next.enabledTabs = tabs;
    }
    if (body.compareLines !== undefined) {
      if (Number.isFinite(body.compareLines) === false) return bodyError("bad_request", "compareLines must be a number");
      next.compareLines = Math.min(2000, Math.max(100, Math.trunc(body.compareLines)));
    }
    if (body.entries !== undefined) {
      if (body.entries === null || typeof body.entries !== "object" || Array.isArray(body.entries)) {
        return bodyError("bad_request", "entries must be an object {sidebar,topbar,rightbar}");
      }
      const entries = { ...(current.entries !== null && typeof current.entries === "object" ? current.entries : {}) };
      for (const key of ["sidebar", "topbar", "rightbar"]) {
        if (body.entries[key] === undefined) continue;
        if (typeof body.entries[key] !== "boolean") return bodyError("bad_request", "entries." + key + " must be a boolean");
        entries[key] = body.entries[key];
      }
      next.entries = entries;
    }
    if (body.composer !== undefined) {
      if (body.composer === null || typeof body.composer !== "object" || Array.isArray(body.composer)) {
        return bodyError("bad_request", "composer must be an object {show}");
      }
      const composer = { ...(current.composer !== null && typeof current.composer === "object" ? current.composer : {}) };
      if (body.composer.show !== undefined) {
        if (typeof body.composer.show !== "boolean") return bodyError("bad_request", "composer.show must be a boolean");
        composer.show = body.composer.show;
      }
      next.composer = composer;
    }
    if (body.newBadgeDays !== undefined || body.newNodeDays !== undefined) {
      const value = body.newBadgeDays !== undefined ? body.newBadgeDays : body.newNodeDays;
      if (Number.isFinite(value) === false || BADGE_DAY_TIERS.includes(Math.trunc(value)) === false) {
        return bodyError("bad_request", "newBadgeDays must be one of " + BADGE_DAY_TIERS.join("|") + " (got " + String(value) + ")");
      }
      next.newBadgeDays = Math.trunc(value);
      next.newNodeDays = next.newBadgeDays; // mirror for the pre-R2 client
    }
    if (body.tabOrder !== undefined) {
      if (Array.isArray(body.tabOrder) === false) return bodyError("bad_request", "tabOrder must be an array");
      const order = [];
      for (const item of body.tabOrder) {
        if (typeof item !== "string") return bodyError("bad_request", "tabOrder may only contain " + TAB_IDS.join("|"));
        if (LEGACY_TAB_IDS.includes(item)) {
          if (migrations.includes("tabOrder:diagnostics removed") === false) migrations.push("tabOrder:diagnostics removed");
          continue;
        }
        if (TAB_IDS.includes(item) === false) {
          return bodyError("bad_request", "tabOrder may only contain " + TAB_IDS.join("|"));
        }
        if (order.includes(item) === false) order.push(item);
      }
      if (order.length === 0) order.push(...TAB_IDS);
      // A partial order from a client means "these first": the remaining tabs
      // follow in canonical order. (A stored file is completed differently —
      // canonical neighbourhood — because there the given order is the whole list.)
      for (const tab of TAB_IDS) if (order.includes(tab) === false) order.push(tab);
      next.tabOrder = order;
    }
    next.updatedAt = new Date().toISOString();
    const dir = stateDir;
    await mkdir(dir, { recursive: true });
    const temporary = settingsAbs + ".tmp-" + process.pid + "-" + Date.now();
    await writeFile(temporary, JSON.stringify(next, null, 2) + "\n", "utf8");
    await rename(temporary, settingsAbs);
    // A read-after-write must return exactly what the file now holds.
    return ok({ settings: normalizeSettings(next), raw: next, path: settingsAbs, badgeDayTiers: BADGE_DAY_TIERS, migrations });
  }

  async function writeRebuildIndex() {
    const run = await runPython("build_index.py", ["--json"], 300_000);
    return ok({ rc: run.rc, timedOut: run.timedOut, durationMs: run.durationMs, result: parseJsonOutput(run), stderr: run.stderr.slice(-4000) });
  }

  /* reference-manager connectors live in lib/kb-sources/*; the router
     owns their registry and never returns a stored secret. */
  const sourcesRouter = createSourceRouter({ kbRoot, ...(sourcesOptions !== null && typeof sourcesOptions === "object" ? sourcesOptions : {}) });

  return {
    sources: (request) => sourcesRouter.handle(request),
    sourcesStorageDir: sourcesRouter.storageDir,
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
      "kb-lifecycle-advance": writeLifecycleAdvance,
      "kb-settings": writeSettings,
      "kb-rebuild-index": writeRebuildIndex
    },
    invalidate
  };
}
