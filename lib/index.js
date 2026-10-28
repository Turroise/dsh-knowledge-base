/**
 * dsh-knowledge-base-plugin — host half.
 *
 * Registers the JSON routes under the prefix /api/scholar-graph that feed the
 * knowledge-base tabs (kb-config / kb-overview / kb-review / kb-literature /
 * kb-compare / kb-inbox / kb-diagnostics, plus the write endpoint kb-verdict)
 * and the original scholar-graph routes (summary / fields / authors / graph /
 * journals ...). Reads are confined to the knowledge-base root; the only write
 * is a review verdict, which goes through scripts/accept_review.py.
 *
 * Route prefix: /api/scholar-graph  (the client-modules boot carrier owns
 * /plugins, so a plugin route must not live there).
 */
import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, open, readdir, readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { basename, dirname, extname, join, sep } from "node:path";
import { createKbApi } from "./kb-api.mjs";
import { pythonCandidates, resolveKbRoot } from "./kb-env.mjs";

export const inject = ["webServer"];

const ROUTE_PREFIX = "/api/scholar-graph";
// KB_ROOT (or the legacy SG_KB_ROOT) is read once at module load, never derived
// from a request, so the browser cannot choose the root. Default: ~/knowledge-base.
const KB_ROOT = resolveKbRoot();
/* Knowledge-base tabs (overview / review / literature / compare / inbox / diagnostics).
   Its handlers live in ./kb-api.mjs; the root is the same constant, never a request value. */
const kbApi = createKbApi({ kbRoot: KB_ROOT });
const GRAPH_REL = "scholar_graph/data/graph.json";
const SYNC_STATE_REL = "scholar_graph/state/sync_state.json";
const JOURNALS_REL = "config/journals_highlight.md";
const JOURNALS_REGISTRY_REL = "70_references/external/journals/openalex_journal_registry.json";
const JOURNALS_CHANGES_REL = "scholar_graph/data/changes.jsonl";
const JOURNALS_SOURCE = "host:/api/scholar-graph/journals";
const JOURNALS_TIMEOUT_MS = 60000;
const JOURNALS_MAX_BYTES = 4 * 1024 * 1024;
const JOURNALS_SEARCH_LIMIT = 20;
const JOURNALS_SEARCH_MIN_CHARS = 2;
const JOURNALS_WRITE_MAX_BYTES = 128 * 1024;
const RECORD_BODY_MAX_BYTES = 512 * 1024;
const RECORD_BODY_REQUEST_MAX_BYTES = 2 * RECORD_BODY_MAX_BYTES;
const JOURNAL_FAMILIES = Object.freeze(["cell", "nature", "science", "society", "other"]);
const JOURNAL_TIERS = Object.freeze(["A", "B", "C"]);

// Phase 4: paper <-> existing /kb ingest binding. The host route shells out to
// the read-only sg_kb_link.py state machine (option ii of the envelope: the
// browser gets one canonical answer, no second implementation can drift).
const SG_ROOT = join(KB_ROOT, "scholar_graph");
const KB_LINK_SCRIPT = join(SG_ROOT, "scripts", "sg_kb_link.py");
const KB_STATUS_TIMEOUT_MS = 10000;
const KB_STATUS_MAX_BYTES = 2 * 1024 * 1024;
const PAPER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PYTHON_CANDIDATES = pythonCandidates();

const JOURNAL_COLUMNS = [
  "journal_name",
  "issn_l",
  "family",
  "tier",
  "note",
  "source",
  "added_by",
  "added_at",
  "status"
];
const JOURNAL_STATUSES = ["active", "needs_review", "retired"];
const TABLE_SEPARATOR = /^\s*\|[\s:\-|]+\|\s*$/;

/** A structured, route-level failure. Never escapes the handler. */
class RouteError extends Error {
  constructor(code, status, message) {
    super(message);
    this.name = "RouteError";
    this.code = code;
    this.status = status;
  }
}

function fail(code, status, message) {
  throw new RouteError(code, status, message);
}

function describeError(error) {
  if (error instanceof RouteError) {
    return { code: error.code, message: error.message, status: error.status };
  }
  const code = error && typeof error.code === "string" ? error.code : "internal_error";
  const message = error instanceof Error ? error.message : String(error);
  return { code, message, status: 500 };
}

let rootRealPromise = null;
function knowledgeRootReal() {
  if (rootRealPromise === null) rootRealPromise = realpath(KB_ROOT);
  return rootRealPromise;
}

/**
 * Resolve a module-constant relative path and prove the real file still lives
 * inside the knowledge-base root. Absolute paths, NUL bytes and any '..'
 * segment are rejected before the filesystem is touched; a symlink that
 * leaves the root is rejected after realpath.
 */
async function resolveInside(rel) {
  if (typeof rel !== "string" || rel.length === 0) fail("bad_path", 400, "empty path");
  if (rel.startsWith("/")) fail("bad_path", 400, "absolute path refused: " + rel);
  if (rel.includes("\u0000")) fail("bad_path", 400, "NUL byte refused in path");
  for (const segment of rel.split("/")) {
    if (segment === ".." || segment === ".") fail("bad_path", 400, "dot segment refused: " + rel);
  }
  const rootReal = await knowledgeRootReal();
  let real;
  try {
    real = await realpath(join(rootReal, rel));
  } catch (error) {
    if (error && error.code === "ENOENT") fail("not_found", 404, rel + " does not exist");
    throw error;
  }
  if (real !== rootReal && !real.startsWith(rootReal + sep)) {
    fail("bad_path", 400, "resolved path escapes the knowledge-base root: " + rel);
  }
  return real;
}

async function readTextAt(rel) {
  const real = await resolveInside(rel);
  return await readFile(real, "utf8");
}

/** Split one markdown table row into trimmed cells. */
function splitRow(line) {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|")) text = text.slice(0, -1);
  return text.split("|").map((cell) => cell.trim());
}

/**
 * Parse the first table of config/journals_highlight.md with the same strict
 * rules as scholar_graph/scripts/sg_journals.py: the first row starting with
 * '|' is the header and must equal JOURNAL_COLUMNS exactly, the next line must
 * be the separator, then contiguous '|' rows are data with exactly nine cells,
 * and any later '|' line is a forbidden second table. Nothing is guessed.
 */
function parseJournals(text) {
  const lines = text.split(/\r?\n/);
  let headerIndex = -1;
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].trim().startsWith("|")) {
      headerIndex = index;
      break;
    }
  }
  if (headerIndex < 0) fail("journals_no_table", 500, "no markdown table in " + JOURNALS_REL);
  const header = splitRow(lines[headerIndex]);
  if (header.length !== JOURNAL_COLUMNS.length || header.some((cell, index) => cell !== JOURNAL_COLUMNS[index])) {
    fail(
      "journals_header_mismatch",
      500,
      "header at line " + (headerIndex + 1) + " is " + header.join(" | ") + ", expected " + JOURNAL_COLUMNS.join(" | ")
    );
  }
  const separator = lines[headerIndex + 1];
  if (separator === undefined || !TABLE_SEPARATOR.test(separator)) {
    fail("journals_missing_separator", 500, "line " + (headerIndex + 2) + " is not a table separator");
  }
  const rows = [];
  let cursor = headerIndex + 2;
  for (; cursor < lines.length; cursor += 1) {
    if (!lines[cursor].trim().startsWith("|")) break;
    const cells = splitRow(lines[cursor]);
    if (cells.length !== JOURNAL_COLUMNS.length) {
      fail(
        "journals_row_width",
        500,
        "line " + (cursor + 1) + " has " + cells.length + " cells, expected " + JOURNAL_COLUMNS.length
      );
    }
    const row = { line: cursor + 1 };
    for (let index = 0; index < JOURNAL_COLUMNS.length; index += 1) {
      row[JOURNAL_COLUMNS[index]] = cells[index];
    }
    rows.push(row);
  }
  for (let index = cursor; index < lines.length; index += 1) {
    if (lines[index].trim().startsWith("|")) {
      fail("journals_second_table", 500, "line " + (index + 1) + " starts a second table, which the parser forbids");
    }
  }
  return rows;
}

function journalCounts(rows) {
  const counts = { active: 0, needs_review: 0, retired: 0, total: rows.length };
  for (const row of rows) {
    if (JOURNAL_STATUSES.includes(row.status)) counts[row.status] += 1;
  }
  return counts;
}

function countByType(entries) {
  const byType = {};
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      const type = entry && typeof entry.type === "string" && entry.type.length > 0 ? entry.type : "unknown";
      byType[type] = (byType[type] ?? 0) + 1;
    }
  }
  return byType;
}

/** Read graph.json; a missing file is a legitimate empty state, not an error. */
async function readGraph() {
  let text;
  try {
    text = await readTextAt(GRAPH_REL);
  } catch (error) {
    if (error instanceof RouteError && error.code === "not_found") {
      return { empty: true, path: GRAPH_REL, graph: null };
    }
    throw error;
  }
  let graph;
  try {
    graph = JSON.parse(text);
  } catch (error) {
    fail("graph_invalid_json", 500, GRAPH_REL + " is not valid JSON: " + (error instanceof Error ? error.message : String(error)));
  }
  if (graph === null || typeof graph !== "object" || Array.isArray(graph)) {
    fail("graph_invalid_shape", 500, GRAPH_REL + " is not a JSON object");
  }
  return { empty: false, path: GRAPH_REL, graph };
}

async function readGeneratedAt(graph) {
  if (graph && typeof graph.generated_at === "string" && graph.generated_at.length > 0) return graph.generated_at;
  try {
    const state = JSON.parse(await readTextAt(SYNC_STATE_REL));
    if (state && typeof state.synced_at === "string") return state.synced_at;
  } catch {
    return null;
  }
  return null;
}

async function buildSummary() {
  const errors = [];
  let graphPayload = null;
  let nodeCounts = null;
  let edgeCounts = null;
  let generatedAt = null;
  let journalCountsValue = null;
  let journalTotal = null;

  try {
    const result = await readGraph();
    graphPayload = result;
    const graph = result.graph;
    const counts = graph && graph.counts && typeof graph.counts === "object" ? graph.counts : null;
    const nodes = graph && Array.isArray(graph.nodes) ? graph.nodes : null;
    const edges = graph && Array.isArray(graph.edges) ? graph.edges : null;
    nodeCounts = {
      total: counts && typeof counts.nodes === "number" ? counts.nodes : nodes === null ? 0 : nodes.length,
      by_type: counts && counts.nodes_by_type && typeof counts.nodes_by_type === "object" ? counts.nodes_by_type : countByType(nodes)
    };
    edgeCounts = {
      total: counts && typeof counts.edges === "number" ? counts.edges : edges === null ? 0 : edges.length,
      by_type: counts && counts.edges_by_type && typeof counts.edges_by_type === "object" ? counts.edges_by_type : countByType(edges)
    };
    generatedAt = await readGeneratedAt(graph);
  } catch (error) {
    errors.push(Object.assign({ scope: "graph" }, describeError(error)));
  }

  try {
    const rows = parseJournals(await readTextAt(JOURNALS_REL));
    journalCountsValue = journalCounts(rows);
    journalTotal = rows.length;
  } catch (error) {
    errors.push(Object.assign({ scope: "journals" }, describeError(error)));
  }

  const failed = nodeCounts === null && journalCountsValue === null;
  return {
    status: failed ? 503 : 200,
    body: {
      generated_at: generatedAt,
      root: KB_ROOT,
      graph_path: GRAPH_REL,
      journals_path: JOURNALS_REL,
      graph_empty: graphPayload === null ? null : graphPayload.empty,
      node_counts: nodeCounts,
      edge_counts: edgeCounts,
      journal_counts: journalCountsValue,
      journal_total: journalTotal,
      errors
    }
  };
}

async function buildJournals() {
  const text = await readTextAt(JOURNALS_REL);
  const rows = parseJournals(text);
  return {
    path: JOURNALS_REL,
    columns: JOURNAL_COLUMNS,
    counts: journalCounts(rows),
    rows,
    // The CAS base for POST /journals writes: the exact bytes this read parsed.
    sha256: createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex")
  };
}

async function buildGraph() {
  const result = await readGraph();
  if (result.empty) return { empty: true, path: result.path };
  return Object.assign({ empty: false, path: result.path }, result.graph);
}

function sendKbError(status, code, message) {
  return { status, body: { ok: false, error: { code, message } } };
}

async function resolvePython() {
  for (const candidate of PYTHON_CANDIDATES) {
    if (!candidate.includes(sep)) return candidate; // resolved through PATH at spawn
    try {
      await stat(candidate);
      return candidate;
    } catch {
      // try the next candidate
    }
  }
  return "python3";
}

/* argv tail after the script path: one implementation for every kb_link read
   (?paper= single, ?all=1 batch) so the two routes cannot drift. */
function kbLinkArgs(field, value) {
  const argv = [KB_LINK_SCRIPT, "status", field];
  if (typeof value === "string" && value.length > 0) argv.push(value);
  argv.push("--json", "--sg-root", SG_ROOT, "--kb-root", KB_ROOT);
  return argv;
}

function spawnKbLink(python, args) {
  const child = spawn(python, args, {
    cwd: SG_ROOT,
    timeout: KB_STATUS_TIMEOUT_MS,
    killSignal: "SIGKILL",
    stdio: ["ignore", "pipe", "pipe"]
  });
  const chunks = [];
  let bytes = 0;
  let overflow = false;
  let stderrBytes = 0;
  child.stdout.on("data", (chunk) => {
    bytes += chunk.length;
    if (bytes > KB_STATUS_MAX_BYTES) {
      overflow = true;
      child.kill("SIGKILL");
      return;
    }
    chunks.push(chunk);
  });
  // stderr is never returned to the browser; only its size is logged.
  child.stderr.on("data", (chunk) => { stderrBytes += chunk.length; });
  return new Promise((resolve) => {
    child.on("error", (error) => resolve({ error: String(error && error.message ? error.message : error) }));
    child.on("close", (code, signal) => resolve({
      code,
      signal,
      overflow,
      stderrBytes,
      stdout: Buffer.concat(chunks).toString("utf8")
    }));
  });
}

async function buildKbStatus(query) {
  const paper = typeof query?.get === "function" ? (query.get("paper") ?? "") : "";
  const paperId = String(paper).trim();
  if (paperId.length === 0) {
    return sendKbError(400, "missing_parameter", "paper=<paper_id> is required");
  }
  if (!PAPER_ID_RE.test(paperId)) {
    return sendKbError(400, "bad_parameter",
      "paper must match " + PAPER_ID_RE.source + " (no path separators, no traversal)");
  }
  return await runKbLinkRead("--paper", paperId);
}

/**
 * One kb_link read, shared by GET /kb-status (single paper) and GET /kb-link
 * (single or --all). exit 0 and exit 1 both carry a usable JSON document: 1 only
 * means "at least one paper has a gap", which is data, not a route failure.
 */
async function runKbLinkRead(field, value) {
  const python = await resolvePython();
  const run = await spawnKbLink(python, kbLinkArgs(field, value));
  if (run.error) {
    return sendKbError(502, "kb_link_spawn_failed", "cannot start sg_kb_link.py: " + run.error);
  }
  if (run.overflow) {
    return sendKbError(502, "kb_link_output_too_large",
      "sg_kb_link.py produced more than " + KB_STATUS_MAX_BYTES + " bytes");
  }
  if (run.signal === "SIGKILL" && run.code === null) {
    return sendKbError(502, "kb_link_timeout",
      "sg_kb_link.py did not finish within " + KB_STATUS_TIMEOUT_MS + " ms");
  }
  let data = null;
  try {
    data = JSON.parse(run.stdout);
  } catch {
    data = null;
  }
  if (run.code === 0 || run.code === 1) {
    if (data === null || typeof data !== "object") {
      return sendKbError(502, "kb_link_bad_json", "sg_kb_link.py returned non-JSON output");
    }
    return { status: 200, body: { ok: true, data } };
  }
  return sendKbError(502, "kb_link_failed",
    "sg_kb_link.py exited " + (run.code === null ? "without a code" : "with code " + run.code));
}

/**
 * GET /kb-link?paper=<id>  or  ?all=1 — the #K1 read half: the browser asks the
 * host what the ingest side already knows instead of re-deriving it. Read-only;
 * neither branch touches the knowledge base.
 */
async function buildKbLink(query) {
  const params = query !== null && typeof query.get === "function" ? query : new URLSearchParams();
  const paperId = String(params.get("paper") ?? "").trim();
  if (paperId.length > 0) {
    if (!PAPER_ID_RE.test(paperId)) {
      return sendKbError(400, "bad_parameter",
        "paper must match " + PAPER_ID_RE.source + " (no path separators, no traversal)");
    }
    return await runKbLinkRead("--paper", paperId);
  }
  const all = String(params.get("all") ?? params.get("scope") ?? "").trim().toLowerCase();
  if (all === "1" || all === "true" || all === "all") {
    return await runKbLinkRead("--all", "");
  }
  return sendKbError(400, "missing_parameter",
    "pass paper=<paper_id>, or all=1 for the whole graph");
}

// ---------------------------------------------------------------------------
// Write channel ( ). Every write is CAS-checked and applied by
// scripts/sg_edit.py; this layer only turns HTTP into argv and the returned
// JSON back into a status code, so there is exactly one writer implementation.
// POST /record, POST /tracking, POST /view; GET /record returns the CAS base.
// ---------------------------------------------------------------------------
const EDIT_SCRIPT = join(SG_ROOT, "scripts", "sg_edit.py");
const JOURNALS_SCRIPT = join(SG_ROOT, "scripts", "sg_journals.py");
const EDIT_TIMEOUT_MS = 30000;
const EDIT_MAX_BYTES = 2 * 1024 * 1024;
const WRITE_BODY_MAX_BYTES = 64 * 1024;
/* refresh-tracking (#3) and ingest-paper (#K1) are write-route names only because POST
   reaches them through this whitelist; neither touches the CAS edit channel (see
   handleRefreshTracking / handleIngestPaper). */
// add-nodes / display-limits (B4): both really write — the first creates records through
// sg_addnodes.py, the second rewrites state/tracking.json through sg_limits.py. lookup,
// parse-list and local-file are read-only and must NOT be listed here.
const WRITE_ROUTES = Object.freeze(["record", "tracking", "view", "record-body", "journals", "refresh-tracking", "ingest-paper", "add-nodes", "display-limits"]);
// splitRatio (#12): the canvas/detail split of the tracking graph, saved through
// the same view channel as the rest of the viewport state.
// graphHeight (#K2): the graph canvas height, saved as a real view key instead of the
// #sgv:height pins sentinel. Both whitelists (this one and sg_edit.py's VIEW_KEYS) and
// the record layer's read-back projection must list it, or the value silently vanishes.
const VIEW_KEYS = Object.freeze(["centerId", "tierFilter", "hop", "zoom", "pins", "splitRatio", "graphHeight"]);

// ---------------------------------------------------------------------------
// Display settings (#C1-b / #9, batch S-I, 2026-10-27). Six numbers that decide
// how the graph is drawn. They live in the HOST plugin config — not in the
// panel tab, not in localStorage — because the left sidebar's Plugins page
// renders and persists exactly that, and nowhere else:
//   * dsh-settings/lib/index.js:415-447 projects a form for an entry only once
//     volatileForm (:122-131) finds a volatile field; the form's namespace is
//     `entry.options.id` (here "ui-scholar-graph", the patch insert id), and the
//     value comes from projectForm (:141-147) over plainConfig(fiber.config)
//     (:98 unwraps volatile refs);
//   * cordis/lib/index.js:956-962 validates a plugin config only through
//     Config["~standard"].validate, synchronously (a Promise throws);
//   * cordis-plugin-loader/lib/index.js:382-427 hot-commits a volatile-only raw
//     change into the running fiber's references, and :251-252 recognizes that
//     protocol by vendor === "schemastery"; without the tag every settings write
//     would reload this entry instead.
// This is therefore a hand-written implementation of that standard surface
// (validate / toJSON / meta / type / dict / volatile refs) rather than
// `import z from "@deepseek-ai/schemastery"`: a symlinked plugin can sit outside
// the loader's route resolution chain, where a bare specifier is not resolved.
// ---------------------------------------------------------------------------
const VOLATILE_WRITE = Symbol.for("cosmokit.volatile.write");
const DISPLAY_SETTINGS = Object.freeze({
  /* B1（SG4-B）：min 由 0.05 改为 0，与客户端 alpha 下限一致（alpha=0 的节点/边不参与命中）。
     两项仍是 deprecated 兼容位：权威显示设置已迁到 scholar_graph/state/view.json 的 display 段，
     UI 在画布齿轮悬浮窗里改；Host 配置卡只做兼容读写，不迁移、不重写任何已存值。 */
  nodeOpacity: Object.freeze({
    min: 0, max: 1, step: 0.05, default: 0.35, deprecated: true,
    label: "节点透明度",
    description: "已废弃（仅兼容旧配置；权威值在 state/view.json 的 display 段）：被淡化节点的不透明度，0 最淡（完全不可见且不可点击），1 完全不透明。旧存值 0.05 仍是 0.05，只是不再被抬回 0.05 下限。"
  }),
  edgeOpacity: Object.freeze({
    min: 0, max: 1, step: 0.05, default: 0.25, deprecated: true,
    label: "边透明度",
    description: "已废弃（仅兼容旧配置；权威值在 state/view.json 的 display 段）：所有边的整体不透明度，再乘各自强度等级的基数，0 最淡、1 最实（被淡化的节点其边同比例变淡）。旧存值 0.05 仍是 0.05。"
  }),
  iconSize: Object.freeze({
    min: 0.6, max: 2, step: 0.05, default: 1,
    label: "节点图标大小",
    description: "图标半径的倍率（1 = 现状：0.88×节点半径）；点击判定区不跟着缩小，仍比图标大一圈。"
  }),
  edgeWidthScale: Object.freeze({
    min: 0.5, max: 3, step: 0.1, default: 1,
    label: "边粗细系数",
    description: "边宽的倍率（1 = 现状：1 + 3.5×强度分），只改粗细，不改强度配色。"
  }),
  nodeGap: Object.freeze({
    min: 0.5, max: 3, step: 0.1, default: 1,
    label: "节点间距",
    description: "力导向布局的理想边长倍率：越大整图越松，0.5 更紧凑，1 = 现状。"
  }),
  bandGap: Object.freeze({
    min: 1, max: 4, step: 0.1, default: 1,
    label: "不相关簇间距",
    description: "跨类型（论文 / 作者 / 机构）斥力倍率：越大不相关的簇分得越开，1 = 现状。"
  })
});
const DISPLAY_KEYS = Object.freeze(Object.keys(DISPLAY_SETTINGS));
/* B1：这两项在 Host Config 里只做兼容，不再是权威入口（权威 = state/view.json 的 display 段）。 */
const DEPRECATED_DISPLAY_KEYS = Object.freeze(["nodeOpacity", "edgeOpacity"]);
const DISPLAY_DEFAULTS = Object.freeze(Object.fromEntries(DISPLAY_KEYS.map((key) => [key, DISPLAY_SETTINGS[key].default])));
const DISPLAY_DESCRIPTION = "dsh-knowledge-base-plugin 的显示设置：节点 / 边透明度与四项尺寸间距（都在左侧栏「插件」页的本插件卡片里改，写入 profile 补丁）。";

/* One field as schemastery JSON: the Host rehydrates it with `new z(toJSON())`,
   so `type` / `meta` (min, max, step, default, volatile) must be plain data. */
function displaySchemaJson(key) {
  const spec = DISPLAY_SETTINGS[key];
  return {
    type: "number",
    meta: {
      min: spec.min,
      max: spec.max,
      step: spec.step,
      default: spec.default,
      volatile: true,
      description: spec.label + "：" + spec.description
    }
  };
}

/* The duck schema node the Host's volatileForm / isVolatilePath walk. */
function displayFieldSchema(key) {
  const json = displaySchemaJson(key);
  return { type: "number", meta: json.meta, toJSON: () => displaySchemaJson(key) };
}

/* A cosmokit volatile reference (Symbol.for registry, so no import is needed).
   dsh-settings unwraps it at :98; the loader hot-commits through it at :415. */
function displayVolatileRef(value) {
  let current = value;
  return Object.freeze({
    get: () => current,
    [VOLATILE_WRITE]: (next) => {
      if (typeof next === "number" && Number.isFinite(next)) current = next;
    }
  });
}

/* Accepted shape for anything (raw loader config, a fiber config holding refs,
   or junk): always the six keys, each clamped into its own range. Never throws —
   cordis's resolver turns a thrown issue into a boot failure. */
export function normalizeDisplaySettings(raw) {
  const source = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const key of DISPLAY_KEYS) {
    const spec = DISPLAY_SETTINGS[key];
    const held = source[key];
    const unwrapped = held !== null && typeof held === "object" && typeof held.get === "function" ? held.get() : held;
    const numeric = typeof unwrapped === "number" && Number.isFinite(unwrapped) ? unwrapped : spec.default;
    out[key] = Math.round(Math.min(spec.max, Math.max(spec.min, numeric)) * 1000) / 1000;
  }
  return out;
}

export const Config = Object.freeze({
  type: "object",
  "~standard": Object.freeze({
    version: 1,
    /* The loader's volatile-only diff keys off this exact vendor string (:252). */
    vendor: "schemastery",
    validate(value) {
      const plain = normalizeDisplaySettings(value);
      const out = {};
      for (const key of DISPLAY_KEYS) out[key] = displayVolatileRef(plain[key]);
      return { value: out };
    }
  }),
  meta: Object.freeze({ description: DISPLAY_DESCRIPTION, default: DISPLAY_DEFAULTS }),
  dict: Object.freeze(Object.fromEntries(DISPLAY_KEYS.map((key) => [key, displayFieldSchema(key)]))),
  toJSON() {
    const dict = {};
    for (const key of DISPLAY_KEYS) dict[key] = displaySchemaJson(key);
    return { type: "object", meta: { description: DISPLAY_DESCRIPTION, default: DISPLAY_DEFAULTS }, dict };
  }
});

/* Offline face for test/render_selfcheck.mjs: it asserts the client's six keys /
   defaults agree with this file and that toJSON() stays rehydratable. */
export const __displayInternals = Object.freeze({
  VOLATILE_WRITE,
  DISPLAY_SETTINGS,
  DISPLAY_KEYS,
  DEPRECATED_DISPLAY_KEYS,
  DISPLAY_DEFAULTS,
  DISPLAY_DESCRIPTION,
  Config,
  normalizeDisplaySettings,
  displaySchemaJson,
  displayFieldSchema,
  displayVolatileRef
});

// Writes are serialized per process: sg_edit.py takes its own file lock, but
// one in-flight write per route keeps read-modify-write cost and audit order
// predictable under a burst of client saves.
let writeChain = Promise.resolve();
function serializeWrite(task) {
  const next = writeChain.then(task, task);
  writeChain = next.then(() => undefined, () => undefined);
  return next;
}

function editFailure(status, code, message) {
  return { status, body: { ok: false, error: { code, message } } };
}

// `input` (optional) is written to the child's stdin and closed; sg_edit.py's
// body subcommand reads the whole record body from stdin so a multi-line body
// never has to survive an argv round trip. Timed-out children are SIGKILLed,
// and a killed child reports code === null + signal === "SIGKILL".
function spawnEdit(python, argv, input, timeoutMs) {
  const stdin = typeof input === "string" ? "pipe" : "ignore";
  const child = spawn(python, argv, {
    cwd: SG_ROOT,
    timeout: Number.isInteger(timeoutMs) ? timeoutMs : EDIT_TIMEOUT_MS,
    killSignal: "SIGKILL",
    stdio: [stdin, "pipe", "pipe"]
  });
  if (typeof input === "string") {
    child.stdin.on("error", () => undefined); // EPIPE when the child exits early
    child.stdin.end(input, "utf8");
  }
  const chunks = [];
  let bytes = 0;
  let overflow = false;
  let stderrBytes = 0;
  child.stdout.on("data", (chunk) => {
    bytes += chunk.length;
    if (bytes > EDIT_MAX_BYTES) {
      overflow = true;
      child.kill("SIGKILL");
      return;
    }
    chunks.push(chunk);
  });
  child.stderr.on("data", (chunk) => { stderrBytes += chunk.length; });
  return new Promise((resolve) => {
    child.on("error", (error) => resolve({ error: String(error && error.message ? error.message : error) }));
    child.on("close", (code, signal) => resolve({
      code,
      signal,
      overflow,
      stderrBytes,
      stdout: Buffer.concat(chunks).toString("utf8")
    }));
  });
}

async function runEdit(python, argv, input) {
  const run = await spawnEdit(python, argv, input);
  if (run.error) return editFailure(502, "edit_spawn_failed", "cannot start sg_edit.py: " + run.error);
  if (run.overflow) return editFailure(502, "edit_output_too_large", "sg_edit.py produced more than " + EDIT_MAX_BYTES + " bytes");
  if (run.signal === "SIGKILL" && run.code === null) {
    return editFailure(504, "edit_timeout", "sg_edit.py did not finish within " + EDIT_TIMEOUT_MS + " ms");
  }
  let data = null;
  try {
    data = JSON.parse(run.stdout);
  } catch {
    data = null;
  }
  if (data === null || typeof data !== "object") {
    return editFailure(502, "edit_bad_output", "sg_edit.py returned non-JSON output");
  }
  if (data.ok === true) return { status: 200, body: data };
  const raw = data.error && typeof data.error === "object" ? data.error : {};
  const status = Number.isInteger(raw.status) && raw.status >= 400 && raw.status <= 599 ? raw.status : 500;
  const error = Object.assign({}, raw, {
    code: typeof raw.code === "string" ? raw.code : "edit_failed",
    message: typeof raw.message === "string" ? raw.message : "write refused",
    status
  });
  return { status, body: { ok: false, error } };
}

async function readJsonBody(req, maxBytes) {
  const declared = Number(req.headers && req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > maxBytes) {
    fail("body_too_large", 413, "request body exceeds " + maxBytes + " bytes");
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > maxBytes) {
      fail("body_too_large", 413, "request body exceeds " + maxBytes + " bytes");
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text.trim().length === 0) fail("empty_body", 400, "a JSON object body is required");
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail("bad_json", 400, "request body is not valid JSON");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    fail("bad_json", 400, "request body must be a JSON object");
  }
  return parsed;
}

function bodyString(body, key, maxLength, required) {
  const raw = body[key];
  if (raw === undefined || raw === null || raw === "") {
    if (required) fail("bad_request", 400, key + " is required");
    return "";
  }
  if (typeof raw !== "string") fail("bad_request", 400, key + " must be a string");
  const value = raw.trim();
  if (value.length === 0 && required) fail("bad_request", 400, key + " is required");
  if (value.length > maxLength) fail("bad_request", 400, key + " exceeds " + maxLength + " characters");
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value)) fail("bad_request", 400, key + " contains control characters");
  return value;
}

function buildEditArgv(kind, body) {
  const actor = bodyString(body, "actor", 120, true);
  const argv = [EDIT_SCRIPT];
  if (kind === "record") {
    const path = bodyString(body, "path", 400, true);
    const field = bodyString(body, "field", 200, true);
    const sha = bodyString(body, "ifMatchSha256", 128, true);
    if (!("value" in body)) fail("bad_request", 422, "value is required (null only for a nullable field)");
    argv.push(
      "record",
      "--path", path,
      "--field", field,
      "--value-json", JSON.stringify(body.value === undefined ? null : body.value),
      "--if-match-sha256", sha,
      "--actor", actor,
      "--json",
      "--sg-root", SG_ROOT
    );
    const reason = bodyString(body, "reason", 400, false);
    if (reason.length > 0) argv.push("--reason", reason);
  } else if (kind === "tracking") {
    const nodeId = bodyString(body, "nodeId", 200, true);
    const sha = bodyString(body, "ifMatchSha256", 128, true);
    const wantsEnabled = "enabled" in body && body.enabled !== null;
    const wantsPeriod = "periodDays" in body && body.periodDays !== null;
    if (!wantsEnabled && !wantsPeriod) fail("bad_request", 422, "one of enabled / periodDays is required");
    argv.push("tracking", "--node-id", nodeId, "--if-match-sha256", sha, "--actor", actor, "--json", "--sg-root", SG_ROOT);
    if (wantsEnabled) {
      if (typeof body.enabled !== "boolean") fail("bad_request", 422, "enabled must be a boolean");
      argv.push("--enabled", body.enabled ? "true" : "false");
    }
    if (wantsPeriod) {
      if (!Number.isInteger(body.periodDays)) fail("bad_request", 422, "periodDays must be an integer");
      argv.push("--period-days", String(body.periodDays));
    }
    const reason = bodyString(body, "reason", 400, false);
    if (reason.length > 0) argv.push("--reason", reason);
  } else {
    const payload = {};
    for (const key of VIEW_KEYS) {
      if (key in body) payload[key] = body[key];
    }
    argv.push("view", "--body-json", JSON.stringify(payload), "--actor", actor, "--json", "--sg-root", SG_ROOT);
  }
  const requestId = bodyString(body, "requestId", 128, false);
  if (requestId.length > 0) argv.push("--request-id", requestId);
  return argv;
}

async function handleWrite(kind, req) {
  if (kind === "record-body") return writeRecordBody(req);
  if (kind === "journals") return handleJournalsWrite(req);
  const body = await readJsonBody(req, WRITE_BODY_MAX_BYTES);
  const argv = buildEditArgv(kind, body);
  const python = await resolvePython();
  return runEdit(python, argv);
}

// ---------------------------------------------------------------------------
//  #3: "立即更新" — one POST, bounded dry-run refresh of the tracked nodes.
//   POST /refresh-tracking   (no body, no parameters at all)
//
// The browser can never name a script, a path or an arbitrary node: the node
// list comes from sg_tracking.py list, the script is a module constant, and the
// child always runs with --dry-run, so a refresh cannot write any file. Path
// traversal is therefore structurally impossible rather than merely filtered.
// One run per minute per host process; the child is SIGKILLed at 120 s, and a
// killed/overflowed/non-JSON child comes back as a structured 5xx.
// ---------------------------------------------------------------------------
const REFRESH_SCRIPT = join(SG_ROOT, "scripts", "sg_refresh.py");
const REFRESH_TIMEOUT_MS = 120000;
const REFRESH_MIN_INTERVAL_MS = 60000;
const REFRESH_MAX_NODES = 8;
/* Only "author:<slug>" passes — anything with "/", "..", spaces or flags is dropped. */
const REFRESH_NODE_ID = /^author:[a-z0-9][a-z0-9._-]{0,120}$/;
/* #Q-G8: the explicit scope may name a paper too; the type is re-proved against
   graph.json before the child is started (a paper refresh runs sg_profile.py). */
const REFRESH_SCOPE_NODE_ID = /^(author|paper):[a-z0-9][a-z0-9._-]{0,120}$/;

const refreshState = { lastRunMs: 0, inFlight: false };

function resetRefreshState() {
  refreshState.lastRunMs = 0;
  refreshState.inFlight = false;
}

/** Rate-limit gate (pure): 60 s per host process, one run in flight at a time. */
function refreshGuard(input) {
  const state = input !== null && typeof input === "object" ? input : {};
  const now = typeof state.now === "number" && Number.isFinite(state.now) ? state.now : 0;
  const lastRunMs = typeof state.lastRunMs === "number" && Number.isFinite(state.lastRunMs) ? state.lastRunMs : 0;
  const minIntervalMs = typeof state.minIntervalMs === "number" && state.minIntervalMs > 0 ? state.minIntervalMs : REFRESH_MIN_INTERVAL_MS;
  if (state.inFlight === true) {
    return {
      ok: false,
      response: { status: 429, body: { ok: false, error: { code: "refresh_in_flight", message: "上一次刷新还没结束", retry_after_ms: 1000 } } }
    };
  }
  if (lastRunMs > 0 && now - lastRunMs < minIntervalMs) {
    const retry = minIntervalMs - Math.max(0, now - lastRunMs);
    return {
      ok: false,
      response: {
        status: 429,
        body: {
          ok: false,
          error: {
            code: "refresh_rate_limited",
            message: "手动刷新每 60 秒一次（还差 " + Math.ceil(retry / 1000) + " 秒）",
            retry_after_ms: retry
          }
        }
      }
    };
  }
  return { ok: true, response: null };
}

/**
 * Enabled author entries only, deduped, capped — sg_refresh.py refreshes authors.
 * #Q-G8: an explicit scope (the node the user selected) overrides the tracked
 * list entirely, so a node with tracking=false is still refreshable once.
 */
function refreshNodeIds(entries, overrideNodeId) {
  const override = typeof overrideNodeId === "string" ? overrideNodeId.trim() : "";
  if (override.length > 0) return REFRESH_SCOPE_NODE_ID.test(override) ? [override] : [];
  const out = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (entry === null || typeof entry !== "object") continue;
    if (entry.enabled !== true) continue;
    const id = typeof entry.node_id === "string" ? entry.node_id.trim() : "";
    if (!REFRESH_NODE_ID.test(id)) continue;
    if (out.includes(id)) continue;
    out.push(id);
    if (out.length >= REFRESH_MAX_NODES) break;
  }
  return out;
}

/**
 * argv for sg_refresh.py: constant script + whitelisted ids. --dry-run is the
 * default (nothing is written); only an explicit dryRun:false drops it.
 */
function refreshArgv(nodeIds, dryRun) {
  /* The ids were already proven by refreshNodeIds (scope rule); re-proving them
     here with the author-only list regex would silently drop a paper node. */
  const ids = [];
  for (const raw of Array.isArray(nodeIds) ? nodeIds : []) {
    const id = typeof raw === "string" ? raw.trim() : "";
    if (!REFRESH_SCOPE_NODE_ID.test(id) || ids.includes(id)) continue;
    ids.push(id);
    if (ids.length >= REFRESH_MAX_NODES) break;
  }
  const argv = [REFRESH_SCRIPT, "--sg-root", SG_ROOT];
  if (dryRun !== false) argv.push("--dry-run");
  argv.push("--json", "--max-authors", String(Math.max(1, ids.length)));
  for (const id of ids) argv.push("--node-id", id);
  return argv;
}

/** graph.json node type: the explicit field when present, else the id prefix. */
function nodeTypeOf(node) {
  if (node !== null && typeof node === "object" && typeof node.type === "string" && node.type.length > 0) return node.type;
  const id = node !== null && typeof node === "object" && typeof node.id === "string" ? node.id : "";
  const at = id.indexOf(":");
  return at > 0 ? id.slice(0, at) : "unknown";
}

/** A node id the refresh may target must exist in graph.json and be author|paper. */
async function refreshScopeNode(rawId, hooks) {
  const id = typeof rawId === "string" ? rawId.trim() : "";
  if (!REFRESH_SCOPE_NODE_ID.test(id)) {
    return {
      ok: false,
      response: { status: 400, body: { ok: false, error: { code: "invalid_node", message: "nodeId 必须是 author:<slug> 或 paper:<slug>" } } }
    };
  }
  const load = hooks !== null && typeof hooks === "object" && typeof hooks.readGraph === "function" ? hooks.readGraph : readGraph;
  let result = null;
  try {
    result = await load();
  } catch (error) {
    return {
      ok: false,
      response: { status: 503, body: { ok: false, error: { code: "refresh_graph_unavailable", message: describeError(error).message } } }
    };
  }
  const nodes = result !== null && typeof result === "object" && result.graph !== null && typeof result.graph === "object" && Array.isArray(result.graph.nodes)
    ? result.graph.nodes
    : [];
  const node = nodes.find((entry) => entry !== null && typeof entry === "object" && entry.id === id) ?? null;
  if (node === null) {
    return {
      ok: false,
      response: { status: 400, body: { ok: false, error: { code: "invalid_node", message: "节点不在图里：" + id } } }
    };
  }
  const type = nodeTypeOf(node);
  if (type !== "author" && type !== "paper") {
    return {
      ok: false,
      response: { status: 400, body: { ok: false, error: { code: "invalid_node", message: "只有 author / paper 节点能刷新，收到 " + type + "：" + id } } }
    };
  }
  return { ok: true, node: { id, type, label: typeof node.label === "string" ? node.label : null } };
}

/** sg.refresh.report/1 -> the compact body the toolbar renders. */
function refreshSummary(payload, elapsedMs) {
  const report = payload !== null && typeof payload === "object" ? payload : {};
  const totals = report.totals !== null && typeof report.totals === "object" ? report.totals : {};
  const count = (value) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
  return {
    ok: true,
    dry_run: report.dry_run === true,
    checked: count(totals.nodes),
    proposals: count(totals.proposals),
    reviews: count(totals.review_files),
    failed_sources: count(totals.failed_sources),
    /* dry-run 的 sg_refresh.py 不落日志文件（写盘被 --dry-run 关掉），这里如实给 null + 定位用的 observed_at。 */
    log_path: typeof report.log_path === "string" ? report.log_path : null,
    observed_at: typeof report.observed_at === "string" ? report.observed_at : null,
    elapsed_ms: Math.round(typeof elapsedMs === "number" && Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0)
  };
}

/** Child death/overflow -> structured 5xx; null when the child ran to completion. */
function refreshFailure(run) {
  const report = run !== null && typeof run === "object" ? run : {};
  if (typeof report.error === "string" && report.error.length > 0) {
    return editFailure(502, "refresh_spawn_failed", "cannot start sg_refresh.py: " + report.error);
  }
  if (report.overflow === true) {
    return editFailure(502, "refresh_output_too_large", "sg_refresh.py produced more than " + TRACKING_MAX_BYTES + " bytes");
  }
  if (report.signal === "SIGKILL" && report.code === null) {
    return editFailure(504, "refresh_timeout", "sg_refresh.py did not finish within " + REFRESH_TIMEOUT_MS + " ms");
  }
  return null;
}

/** stdout -> {status,body}; non-JSON and ok:false are structured refusals. */
function refreshResult(stdout, elapsedMs) {
  let payload = null;
  try {
    payload = JSON.parse(typeof stdout === "string" ? stdout : "");
  } catch {
    payload = null;
  }
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    return editFailure(502, "refresh_bad_output", "sg_refresh.py returned non-JSON output");
  }
  if (payload.ok !== true) {
    const raw = payload.error !== null && typeof payload.error === "object" ? payload.error : {};
    return editFailure(
      502,
      typeof raw.code === "string" ? raw.code : "refresh_failed",
      typeof raw.message === "string" ? raw.message : "sg_refresh.py reported ok=false"
    );
  }
  return { status: 200, body: refreshSummary(payload, elapsedMs) };
}

/**
 * #Q-G8: the refresh route accepts at most {nodeId, dryRun}. A missing, empty,
 * oversized or non-JSON body means "no parameters" (the tracked set), never an
 * error: this route historically took no parameters and an old caller that sent
 * something else must keep working. Anything that is not a JSON object is
 * discarded, so no path or flag can ride in through it.
 */
function readRefreshBody(req) {
  return new Promise((resolve) => {
    if (req === null || typeof req !== "object" || typeof req.on !== "function") {
      resolve({});
      return;
    }
    let bytes = 0;
    let settled = false;
    const chunks = [];
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    req.on("data", (chunk) => {
      bytes += chunk && typeof chunk.length === "number" ? chunk.length : 0;
      if (bytes > WRITE_BODY_MAX_BYTES) {
        if (typeof req.destroy === "function") req.destroy();
        finish({});
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks.map((chunk) => (Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))))).toString("utf8").trim();
      if (text.length === 0) {
        finish({});
        return;
      }
      let parsed = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
      finish(parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {});
    });
    req.on("error", () => finish({}));
  });
}

/** Drain and discard the request body: this route takes no parameters at all. */
function drainBody(req, maxBytes) {
  return new Promise((resolve) => {
    if (req === null || typeof req !== "object" || typeof req.on !== "function") {
      resolve();
      return;
    }
    let bytes = 0;
    const done = () => resolve();
    req.on("data", (chunk) => {
      bytes += chunk && typeof chunk.length === "number" ? chunk.length : 0;
      if (bytes > maxBytes) {
        if (typeof req.destroy === "function") req.destroy();
        done();
      }
    });
    req.on("end", done);
    req.on("error", done);
  });
}

async function handleRefreshTracking(req, deps) {
  const hooks = deps !== null && typeof deps === "object" ? deps : {};
  const now = typeof hooks.now === "function" ? hooks.now : Date.now;
  const readTracking = typeof hooks.readTracking === "function" ? hooks.readTracking : readTrackingList;
  const resolvePy = typeof hooks.resolvePython === "function" ? hooks.resolvePython : resolvePython;
  const spawnRefresh = typeof hooks.spawn === "function" ? hooks.spawn : spawnScript;
  const body = await readRefreshBody(req);
  /* #Q-G8: scope first, so an unknown node is a deterministic 400 rather than a
     rate-limit answer; dryRun stays opt-in (default: write nothing). */
  const scopeNode = body.nodeId === undefined || body.nodeId === null || body.nodeId === "" ? null : await refreshScopeNode(body.nodeId, hooks);
  if (scopeNode !== null && scopeNode.ok !== true) return scopeNode.response;
  const dryRun = body.dryRun !== false;
  const scope = {
    scope: scopeNode === null ? "all" : "node",
    node_id: scopeNode === null ? null : scopeNode.node.id,
    node_type: scopeNode === null ? null : scopeNode.node.type,
    dry_run: dryRun
  };
  const guard = refreshGuard({ now: now(), lastRunMs: refreshState.lastRunMs, inFlight: refreshState.inFlight, minIntervalMs: REFRESH_MIN_INTERVAL_MS });
  if (guard.ok !== true) return guard.response;
  refreshState.inFlight = true;
  refreshState.lastRunMs = now();
  try {
    const tracking = await readTracking();
    if (tracking !== null && typeof tracking === "object" && tracking.error !== null && tracking.error !== undefined) {
      const info = tracking.error !== null && typeof tracking.error === "object" ? tracking.error : {};
      return editFailure(503, typeof info.code === "string" ? info.code : "refresh_tracking_failed", typeof info.message === "string" ? info.message : "sg_tracking.py list failed");
    }
    const entries = tracking !== null && typeof tracking === "object" && tracking.payload !== null && typeof tracking.payload === "object" && Array.isArray(tracking.payload.entries)
      ? tracking.payload.entries
      : [];
    const nodeIds = refreshNodeIds(entries, scope.node_id);
    if (nodeIds.length === 0) {
      return {
        status: 200,
        body: {
          ok: true,
          dry_run: dryRun,
          checked: 0,
          proposals: 0,
          reviews: 0,
          failed_sources: 0,
          log_path: null,
          observed_at: null,
          elapsed_ms: 0,
          skipped_reason: "no_tracked_author_nodes",
          scope
        }
      };
    }
    let python = null;
    try {
      python = await resolvePy();
    } catch (error) {
      return editFailure(503, "refresh_python_missing", describeError(error).message);
    }
    const started = now();
    const run = await spawnRefresh(python, refreshArgv(nodeIds, dryRun), REFRESH_TIMEOUT_MS, TRACKING_MAX_BYTES);
    const elapsed = now() - started;
    const failed = refreshFailure(run);
    if (failed !== null) return failed;
    const result = refreshResult(run.stdout, elapsed);
    if (result.status === 200 && result.body !== null && typeof result.body === "object") result.body.scope = scope;
    return result;
  } finally {
    refreshState.inFlight = false;
  }
}

// ---------------------------------------------------------------------------
// #Q-G8: read-only proposals view — what ORCID / OpenAlex / Crossref suggest
// differs from the record. Nothing here writes: data/proposals/<slug>/ is
// produced by sg_refresh.py, and adopting a proposal is a human review step
// under reviews/.
//   GET /proposals?node=<author:x|paper:x|all>&limit=N
// node is proved against graph.json (same rule as the refresh scope), every
// path is derived from it and re-checked by resolveInside, /../ and absolute
// paths never reach the filesystem, and a symlink that leaves the root is a 400.
// ---------------------------------------------------------------------------
const PROPOSALS_REL = "scholar_graph/data/proposals";
const REVIEWS_REL = "scholar_graph/reviews";
const PROPOSALS_SCHEMA = "sg.proposals.view/1";
const PROPOSALS_LIMIT = 6;
const PROPOSALS_LIMIT_MAX = 20;
const PROPOSALS_DIFF_MAX = 8;
const PROPOSALS_MAX_DIRS = 200;
const PROPOSALS_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PROPOSALS_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.json$/;
const PROPOSALS_NOTE =
  "提案 = 外部源（ORCID / OpenAlex / Crossref）与现有记录的差异建议，只落在 data/proposals/，没有写进 records；采纳要走人工复核（reviews/）。";
const PROPOSALS_HINT = "采纳 ≠ 自动写入：复核后由 reviews/ 的流程人工确认。";

function proposalsLimit(raw) {
  const n = typeof raw === "string" && raw.trim().length > 0 ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return PROPOSALS_LIMIT;
  return Math.min(PROPOSALS_LIMIT_MAX, Math.max(1, Math.trunc(n)));
}

/** "all" or one author|paper node id; anything else is a 400 invalid_node. */
function proposalsNodeArg(raw) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value.length === 0 || value === "all") return { ok: true, all: true, node: "all", slug: null };
  if (!REFRESH_SCOPE_NODE_ID.test(value)) return { ok: false, all: false, node: value, slug: null };
  const at = value.indexOf(":");
  return { ok: true, all: false, node: value, slug: value.slice(at + 1) };
}

/** One short line per difference; values are summarised, never echoed whole. */
function proposalValueText(value) {
  if (value === null || value === undefined) return "（空）";
  if (typeof value === "string") return value.length > 80 ? value.slice(0, 80) + "…" : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.length + " 项";
  if (typeof value === "object") return "对象";
  return String(value);
}

function proposalDiffText(entry) {
  const item = entry !== null && typeof entry === "object" ? entry : {};
  const field = typeof item.field === "string" && item.field.length > 0 ? item.field : "（未知字段）";
  if (item.action === "flag_unknown") return field + "：外部源也无法确认（flag_unknown）";
  return field + "：" + proposalValueText(item.old) + " → " + proposalValueText(item.new);
}

function proposalSources(list) {
  return (Array.isArray(list) ? list : [])
    .filter((entry) => entry !== null && typeof entry === "object")
    .map((entry) => ({
      source: typeof entry.source === "string" ? entry.source : "unknown",
      ok: entry.ok === true,
      http_status: typeof entry.http_status === "number" ? entry.http_status : null,
      from_cache: entry.from_cache === true,
      error: typeof entry.error === "string" ? entry.error : null
    }));
}

/** One proposals/<slug>/ folder -> the summary row the panel renders. */
async function readProposalFolder(slug) {
  const dirRel = PROPOSALS_REL + "/" + slug;
  const latestRel = dirRel + "/latest.json";
  const empty = (reason, extra) =>
    Object.assign(
      {
        slug,
        node_id: null,
        node_type: null,
        observed_at: null,
        sources: [],
        proposal_count: 0,
        needs_review: null,
        record_path: null,
        proposal_path: null,
        latest_path: latestRel,
        diff: [],
        missing: true,
        reason
      },
      extra !== null && typeof extra === "object" ? extra : {}
    );
  let latest = null;
  try {
    latest = JSON.parse(await readTextAt(latestRel));
  } catch (error) {
    /* #Q-G8: a refused path (bad_path / not_found) must stay a refusal — only a
       malformed file on a legal path degrades to "no usable proposal". */
    if (error instanceof RouteError) throw error;
    return empty("latest.json 不是合法 JSON：" + describeError(error).message);
  }
  const pointer = latest !== null && typeof latest === "object" ? latest : {};
  const file = typeof pointer.path === "string" ? pointer.path.trim() : "";
  if (!PROPOSALS_FILE_RE.test(file)) {
    return empty("latest.json 没有指向合法的提案文件", { node_id: typeof pointer.node_id === "string" ? pointer.node_id : null });
  }
  const proposalRel = dirRel + "/" + file;
  let payload = null;
  try {
    payload = JSON.parse(await readTextAt(proposalRel));
  } catch (error) {
    if (error instanceof RouteError) throw error;
    return empty("提案文件读不到或不是合法 JSON：" + describeError(error).message, {
      node_id: typeof pointer.node_id === "string" ? pointer.node_id : null,
      proposal_path: proposalRel
    });
  }
  const body = payload !== null && typeof payload === "object" ? payload : {};
  const list = Array.isArray(body.proposals) ? body.proposals.filter((entry) => entry !== null && typeof entry === "object") : [];
  return {
    slug,
    node_id: typeof body.node_id === "string" ? body.node_id : typeof pointer.node_id === "string" ? pointer.node_id : null,
    node_type: typeof body.node_type === "string" ? body.node_type : null,
    observed_at:
      typeof body.observed_at === "string" ? body.observed_at : typeof pointer.observed_at === "string" ? pointer.observed_at : null,
    sources: proposalSources(body.sources),
    proposal_count: list.length,
    needs_review: body.needs_review === true,
    record_path: typeof body.record_path === "string" ? body.record_path : null,
    proposal_path: proposalRel,
    latest_path: latestRel,
    diff: list.slice(0, PROPOSALS_DIFF_MAX).map(proposalDiffText),
    missing: false
  };
}

async function listProposalSlugs() {
  let real = null;
  try {
    real = await resolveInside(PROPOSALS_REL);
  } catch (error) {
    if (error instanceof RouteError && error.code === "not_found") return [];
    throw error;
  }
  const entries = await readdir(real, { withFileTypes: true });
  const out = [];
  for (const entry of entries) {
    if (entry.isDirectory() !== true) continue;
    if (!PROPOSALS_SLUG_RE.test(entry.name)) continue;
    out.push(entry.name);
    if (out.length >= PROPOSALS_MAX_DIRS) break;
  }
  return out.sort();
}

/** reviews/ is counted only: adopting a proposal happens there, by a human. */
async function countReviewFiles() {
  let real = null;
  try {
    real = await resolveInside(REVIEWS_REL);
  } catch {
    return 0;
  }
  let count = 0;
  const walk = async (dir, depth) => {
    if (depth > 3) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isDirectory()) await walk(join(dir, entry.name), depth + 1);
      else if (entry.isFile()) count += 1;
    }
  };
  await walk(real, 0);
  return count;
}

async function buildProposalsView(searchParams, hooks) {
  const params = searchParams !== null && typeof searchParams === "object" && typeof searchParams.get === "function" ? searchParams : new URLSearchParams();
  const wanted = proposalsNodeArg(params.get("node"));
  const limit = proposalsLimit(params.get("limit"));
  if (wanted.ok !== true) {
    return {
      status: 400,
      body: { ok: false, schema: PROPOSALS_SCHEMA, error: { code: "invalid_node", message: "node 必须是 author:<slug> / paper:<slug> / all" } }
    };
  }
  const items = [];
  const skipped = [];
  if (wanted.all === true) {
    for (const slug of await listProposalSlugs()) {
      try {
        items.push(await readProposalFolder(slug));
      } catch (error) {
        const described = describeError(error);
        skipped.push({ slug, code: typeof described.code === "string" ? described.code : "proposal_unreadable", message: described.message });
      }
    }
  } else {
    const node = await refreshScopeNode(wanted.node, hooks);
    if (node.ok !== true) {
      return { status: node.response.status, body: { ok: false, schema: PROPOSALS_SCHEMA, error: node.response.body.error } };
    }
    try {
      items.push(await readProposalFolder(wanted.slug));
    } catch (error) {
      const described = describeError(error);
      if (described.code !== "not_found") {
        return {
          status: typeof described.status === "number" ? described.status : 500,
          body: { ok: false, schema: PROPOSALS_SCHEMA, error: { code: described.code, message: described.message } }
        };
      }
      skipped.push({ slug: wanted.slug, code: "not_found", message: "该节点还没有提案快照" });
    }
  }
  const shown = items.slice(0, limit);
  const counts = {
    nodes: shown.length,
    proposals: shown.reduce((sum, item) => sum + (typeof item.proposal_count === "number" ? item.proposal_count : 0), 0),
    reviews: await countReviewFiles(),
    failed_sources: shown.reduce(
      (sum, item) => sum + (Array.isArray(item.sources) ? item.sources.filter((entry) => entry.ok !== true).length : 0),
      0
    )
  };
  return {
    status: 200,
    body: {
      ok: true,
      schema: PROPOSALS_SCHEMA,
      node: wanted.node,
      limit,
      counts,
      proposals_dir: PROPOSALS_REL,
      reviews_dir: REVIEWS_REL,
      note: PROPOSALS_NOTE,
      hint: PROPOSALS_HINT,
      items: shown,
      skipped
    }
  };
}

// ---------------------------------------------------------------------------
// #K1 double sync, write half. POST /ingest-paper {paperId, mode}
//   mode=existing-pdf : the PDF is already on disk -> run the existing ingest
//   mode=oa           : resolve an OA candidate -> guarded fetch -> ingest
//   mode=queue        : only append to state/ingest_queue.json (no ingest)
// Nothing here re-implements /kb: every mode shells out to the existing
// sg_ingest.py, which in turn runs scripts/ingest_pdf.py. The browser supplies a
// paper id and a mode and nothing else — the PDF path is resolved from two
// module-constant inbox directories and re-proved inside KB_ROOT (realpath,
// regular file, %PDF- magic), so a request cannot name a file to ingest.
// One ingest per paper id at a time ({ok:false, reason:"busy"} otherwise); the
// child is SIGKILLed at 300 s; a run whose end state is not "ingested" is a
// structured failure, never a fake success.
// ---------------------------------------------------------------------------
const INGEST_SCRIPT = join(SG_ROOT, "scripts", "sg_ingest.py");
const INGEST_TIMEOUT_MS = 300000;
const INGEST_MAX_BYTES = 4 * 1024 * 1024;
/* #SN2 入库成功后的图节点回写：与 /kb 侧同一条命令（sg_kb_sync.py --paper <id> --apply）。 */
const KB_SYNC_SCRIPT = join(SG_ROOT, "scripts", "sg_kb_sync.py");
const KB_SYNC_TIMEOUT_MS = 60000;
const INGEST_TAIL_CHARS = 2000;
const INGEST_PLAN_CHARS = 4000;
const INGEST_MODES = Object.freeze(["existing-pdf", "oa", "queue"]);
const OA_INBOX_REL = "00_inbox/scholar_graph_oa";
const PDF_INBOX_REL = "00_inbox/pdf";
const PDF_MAGIC = "%PDF-";

/* paperId -> present while one ingest runs. A second request is refused as
   "busy" instead of queueing behind a child that may live 300 s. */
const ingestInFlight = new Set();

function resetIngestState() {
  ingestInFlight.clear();
}

/** Bounded tail of a child stream, for the structured failure body. */
function tailText(text, limit) {
  const value = typeof text === "string" ? text : "";
  const max = Number.isInteger(limit) && limit > 0 ? limit : INGEST_TAIL_CHARS;
  return value.length > max ? value.slice(value.length - max) : value;
}

/** Structured refusal: stage + reason + tail. The browser never sees a bare 500. */
function ingestFailure(status, stage, reason, extra) {
  const info = extra !== null && typeof extra === "object" ? extra : {};
  const message = typeof info.message === "string" ? info.message : reason;
  const body = Object.assign({}, info, { ok: false, stage, reason });
  body.error = { code: reason, message, status };
  return { status, body };
}

/** Exact JSON first, else the last line that parses (CLI chatter tolerance). */
function parseJsonLoose(text) {
  const raw = typeof text === "string" ? text.trim() : "";
  if (raw.length === 0) return null;
  try {
    const whole = JSON.parse(raw);
    if (whole !== null && typeof whole === "object") return whole;
  } catch {
    // fall through to the line scan
  }
  const lines = raw.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (!line.startsWith("{")) continue;
    try {
      const one = JSON.parse(line);
      if (one !== null && typeof one === "object") return one;
    } catch {
      // keep scanning upwards
    }
  }
  return null;
}

async function readPdfHead(real) {
  const handle = await open(real, "r");
  try {
    const buffer = Buffer.alloc(PDF_MAGIC.length);
    const got = await handle.read(buffer, 0, PDF_MAGIC.length, 0);
    return got.bytesRead === PDF_MAGIC.length ? buffer.toString("utf8") : "";
  } finally {
    await handle.close();
  }
}

/**
 * Deterministic existing-PDF lookup for one paper id: exactly
 * 00_inbox/scholar_graph_oa/<paperId>.pdf, then 00_inbox/pdf/<paperId>.pdf.
 * sg_kb_link.py's staged_copies list is deliberately NOT used: its match mode is
 * a fuzzy title prefix and it can name a different paper's PDF.
 */
async function resolveExistingPdf(paperId) {
  const rootReal = await knowledgeRootReal();
  const rels = [OA_INBOX_REL + "/" + paperId + ".pdf", PDF_INBOX_REL + "/" + paperId + ".pdf"];
  for (const rel of rels) {
    let real;
    try {
      real = await realpath(join(rootReal, rel));
    } catch (error) {
      if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) continue;
      throw error;
    }
    if (real !== rootReal && !real.startsWith(rootReal + sep)) {
      return { ok: false, reason: "path_escape", rel, message: "resolved outside the knowledge-base root" };
    }
    const info = await stat(real).catch(() => null);
    if (info === null || !info.isFile()) continue;
    if ((await readPdfHead(real)) !== PDF_MAGIC) {
      return { ok: false, reason: "not_a_pdf", rel, message: "file does not start with %PDF-" };
    }
    return { ok: true, pdf: { rel, real, bytes: info.size } };
  }
  return { ok: false, reason: "no_existing_pdf", candidates: rels };
}

/** Prove a path reported by a child still names a file inside KB_ROOT. */
async function pdfInsideRoot(real) {
  const rootReal = await knowledgeRootReal();
  if (typeof real !== "string" || real.length === 0) return null;
  if (real !== rootReal && !real.startsWith(rootReal + sep)) return null;
  const info = await stat(real).catch(() => null);
  if (info === null || !info.isFile()) return null;
  if ((await readPdfHead(real)) !== PDF_MAGIC) return null;
  return { rel: real.slice(rootReal.length + 1), real, bytes: info.size };
}

/* Keeps the child's stderr tail, which spawnScript (size only) does not. */
function spawnIngest(python, argv) {
  const child = spawn(python, argv, {
    cwd: SG_ROOT,
    timeout: INGEST_TIMEOUT_MS,
    killSignal: "SIGKILL",
    stdio: ["ignore", "pipe", "pipe"]
  });
  const chunks = [];
  const errChunks = [];
  let bytes = 0;
  let overflow = false;
  child.stdout.on("data", (chunk) => {
    bytes += chunk.length;
    if (bytes > INGEST_MAX_BYTES) {
      overflow = true;
      child.kill("SIGKILL");
      return;
    }
    chunks.push(chunk);
  });
  child.stderr.on("data", (chunk) => {
    errChunks.push(chunk);
    if (errChunks.length > 64) errChunks.shift();
  });
  return new Promise((resolve) => {
    child.on("error", (error) => resolve({ error: String(error && error.message ? error.message : error) }));
    child.on("close", (code, signal) => resolve({
      code,
      signal,
      overflow,
      stdout: Buffer.concat(chunks).toString("utf8"),
      stderr: Buffer.concat(errChunks).toString("utf8")
    }));
  });
}

/* #SN2 The graph writeback child. Same shape as spawnIngest but capped at 60 s: a
   writeback that hangs must not hold the ingest response open. It never throws. */
function spawnKbSync(python, argv) {
  let child;
  try {
    child = spawn(python, argv, {
      cwd: SG_ROOT,
      timeout: KB_SYNC_TIMEOUT_MS,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "pipe"]
    });
  } catch (error) {
    return Promise.resolve({ error: describeError(error).message });
  }
  const chunks = [];
  const errChunks = [];
  child.stdout.on("data", (chunk) => chunks.push(chunk));
  child.stderr.on("data", (chunk) => {
    errChunks.push(chunk);
    if (errChunks.length > 64) errChunks.shift();
  });
  return new Promise((resolve) => {
    child.on("error", (error) => resolve({ error: String(error && error.message ? error.message : error) }));
    child.on("close", (code, signal) => resolve({
      code,
      signal,
      stdout: Buffer.concat(chunks).toString("utf8"),
      stderr: Buffer.concat(errChunks).toString("utf8")
    }));
  });
}
/* #SN2 入库已落盘是既成事实：回写失败只把 sync.ok 降为 false 并给出原因与重跑命令，
   绝不翻转 ingest 结论（响应仍是 200 / ok:true）。 */
async function syncAfterIngest(python, paperId, spawnChild) {
  const started = Date.now();
  const retry = "/kb scholar kb-sync --apply --paper " + paperId;
  const argv = [KB_SYNC_SCRIPT, "--json", "--apply", "--paper", paperId];
  let run;
  try {
    run = await spawnChild(python, argv);
  } catch (error) {
    run = { error: describeError(error).message };
  }
  const report = run !== null && typeof run === "object" ? run : {};
  const elapsedMs = () => Math.round(Math.max(0, Date.now() - started));
  const base = {
    ok: false,
    written: 0,
    conflicts: 0,
    reason: null,
    stage: "sync",
    exit_code: null,
    script: KB_SYNC_SCRIPT,
    retry,
    hint: "入库已成功，回写没成功：修好后用 " + retry + " 单独重跑"
  };
  const fail = (extra) => Object.assign({}, base, extra, { ok: false, elapsed_ms: elapsedMs() });
  if (typeof report.error === "string" && report.error.length > 0) {
    return fail({ stage: "spawn", reason: "sg_kb_sync.py 起不来：" + report.error });
  }
  if (report.signal === "SIGKILL" && report.code === null) {
    return fail({
      stage: "timeout",
      reason: "sg_kb_sync.py 超过 " + KB_SYNC_TIMEOUT_MS + " ms 未结束（已 SIGKILL）",
      stderr_tail: tailText(report.stderr, INGEST_TAIL_CHARS)
    });
  }
  const payload = parseJsonLoose(report.stdout);
  const counts = payload !== null && typeof payload === "object"
    && payload.counts !== null && typeof payload.counts === "object" ? payload.counts : {};
  const written = Number.isInteger(counts.written) && counts.written >= 0 ? counts.written : 0;
  const conflicts = Number.isInteger(counts.conflicts) && counts.conflicts >= 0 ? counts.conflicts : 0;
  const code = report.code;
  const tail = () => tailText(report.stderr, INGEST_TAIL_CHARS) || tailText(report.stdout, INGEST_TAIL_CHARS);
  if (code === 0) {
    return {
      ok: true,
      written,
      conflicts,
      reason: null,
      stage: "sync",
      exit_code: 0,
      script: KB_SYNC_SCRIPT,
      retry: null,
      hint: null,
      payload,
      elapsed_ms: elapsedMs()
    };
  }
  const why = code === 1
    ? "needs_review：" + conflicts + " 条冲突，脚本拒绝写入（记录未被改）"
    : code === 5
      ? "--apply 写盘失败（CAS/权限），没有半写"
      : code === 2
        ? "脚本读不到记录或知识库根"
        : code === 3
          ? "path guard 拒绝（路径越界）"
          : "sg_kb_sync.py 退出码 " + code;
  return fail({
    exit_code: Number.isInteger(code) ? code : null,
    written,
    conflicts,
    reason: why,
    stderr_tail: tail(),
    payload
  });
}
async function runIngestChild(python, argv, spawnChild) {
  const run = await spawnChild(python, argv);
  const report = run !== null && typeof run === "object" ? run : {};
  if (typeof report.error === "string" && report.error.length > 0) {
    return {
      failure: ingestFailure(502, "spawn", "sg_ingest_spawn_failed",
        { message: "cannot start sg_ingest.py: " + report.error })
    };
  }
  if (report.overflow === true) {
    return {
      failure: ingestFailure(502, "spawn", "sg_ingest_output_too_large",
        { message: "sg_ingest.py produced more than " + INGEST_MAX_BYTES + " bytes",
          stderr_tail: tailText(report.stderr) })
    };
  }
  if (report.signal === "SIGKILL" && report.code === null) {
    return {
      failure: ingestFailure(504, "timeout", "sg_ingest_timeout",
        { message: "sg_ingest.py did not finish within " + INGEST_TIMEOUT_MS + " ms",
          stderr_tail: tailText(report.stderr) })
    };
  }
  return { run: report };
}

/** Best OA candidate: https + a non-empty licence, verified before unverified. */
function pickOaCandidate(payload) {
  const list = payload !== null && typeof payload === "object" && Array.isArray(payload.candidates)
    ? payload.candidates
    : [];
  let best = null;
  for (const candidate of list) {
    if (candidate === null || typeof candidate !== "object") continue;
    const url = typeof candidate.url === "string" ? candidate.url.trim() : "";
    const license = typeof candidate.license === "string" ? candidate.license.trim() : "";
    if (!/^https:\/\//i.test(url) || license.length === 0) continue;
    const score = (candidate.verified === true ? 2 : 0) + (candidate.is_oa === false ? -1 : 0);
    if (best === null || score > best.score) {
      best = {
        score,
        url,
        license,
        source: typeof candidate.source === "string" ? candidate.source : null
      };
    }
  }
  return best;
}

/** One kb-link read for a paper; never throws into the route. */
async function linkOfPaper(linkStatus, paperId) {
  try {
    const built = await linkStatus(paperId);
    if (built && typeof built === "object" && typeof built.status === "number") {
      if (built.status === 200 && built.body !== null && typeof built.body === "object" && built.body.ok === true) {
        return { ok: true, data: built.body.data };
      }
      const info = built.body && built.body.error ? built.body.error : null;
      return { ok: false, error: info === null ? { code: "kb_link_unavailable", message: "kb-link returned no error body" } : info };
    }
    return { ok: false, error: { code: "kb_link_unavailable", message: "kb-link returned no status" } };
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }
}

function linkStatusOf(link) {
  if (link === null || typeof link !== "object" || link.ok !== true) return null;
  const data = link.data;
  if (data === null || typeof data !== "object") return null;
  return typeof data.status === "string" ? data.status : null;
}

/** Compact projection so the toolbar can render without a second GET. */
function linkSummary(link) {
  const data = link !== null && typeof link === "object" && link.ok === true
    && link.data !== null && typeof link.data === "object" ? link.data : null;
  if (data === null) {
    return { available: false, error: link !== null && typeof link === "object" ? link.error ?? null : null };
  }
  return {
    available: true,
    status: typeof data.status === "string" ? data.status : null,
    citekey: typeof data.citekey === "string" ? data.citekey : null,
    record: typeof data.record === "string" ? data.record : null,
    gaps: Array.isArray(data.gaps) ? data.gaps.length : 0
  };
}

async function handleIngestPaper(req, deps) {
  const hooks = deps !== null && typeof deps === "object" ? deps : {};
  const resolvePy = typeof hooks.resolvePython === "function" ? hooks.resolvePython : resolvePython;
  const spawnChild = typeof hooks.spawn === "function" ? hooks.spawn : spawnIngest;
  /* #SN2 回写走独立的 60 s 上限；测试只需注入一个 spawn 就能同时观察入库与回写两次调用。 */
  const spawnSyncChild = typeof hooks.spawnSync === "function"
    ? hooks.spawnSync
    : (typeof hooks.spawn === "function" ? hooks.spawn : spawnKbSync);
  const linkStatus = typeof hooks.linkStatus === "function"
    ? hooks.linkStatus
    : (paperId) => buildKbStatus(new URLSearchParams({ paper: paperId }));
  const now = typeof hooks.now === "function" ? hooks.now : Date.now;
  const started = now();
  const elapsed = () => Math.round(Math.max(0, now() - started));

  let body;
  try {
    body = await readJsonBody(req, WRITE_BODY_MAX_BYTES);
  } catch (error) {
    const described = describeError(error);
    return ingestFailure(described.status, "request", described.code, { message: described.message });
  }
  const paperId = typeof body.paperId === "string" ? body.paperId.trim() : "";
  if (paperId.length === 0 || !PAPER_ID_RE.test(paperId)) {
    return ingestFailure(400, "request", "bad_paper_id",
      { message: "paperId must match " + PAPER_ID_RE.source });
  }
  const mode = typeof body.mode === "string" ? body.mode.trim() : "";
  if (!INGEST_MODES.includes(mode)) {
    return ingestFailure(400, "request", "bad_mode",
      { message: "mode must be one of " + INGEST_MODES.join(", "), allowed: INGEST_MODES.slice() });
  }
  const dryRun = body.dryRun === true || body.dry_run === true;
  const force = body.force === true;
  if (ingestInFlight.has(paperId)) {
    return ingestFailure(409, "lock", "busy", {
      message: "另一条入库任务正在处理 " + paperId,
      paper_id: paperId,
      mode,
      retry_after_ms: 2000
    });
  }
  ingestInFlight.add(paperId);
  try {
    let python = null;
    try {
      python = await resolvePy();
    } catch (error) {
      return ingestFailure(503, "spawn", "ingest_python_missing",
        { message: describeError(error).message, paper_id: paperId, mode });
    }

    const ingestWithPdf = async (pdf) => {
      const argv = [INGEST_SCRIPT, "run", "--sg-root", SG_ROOT, "--kb-root", KB_ROOT,
        "--json", "--paper", paperId, "--pdf", pdf.real];
      if (dryRun) argv.push("--dry-run");
      else argv.push("--yes");
      if (force) argv.push("--force");
      const out = await runIngestChild(python, argv, spawnChild);
      if (out.failure !== undefined) return out.failure;
      const run = out.run;
      const payload = parseJsonLoose(run.stdout);
      if (dryRun) {
        const preview = await linkOfPaper(linkStatus, paperId);
        if (run.code !== 0 && run.code !== 1) {
          return ingestFailure(502, "plan", "ingest_plan_failed", {
            paper_id: paperId, mode, rc: run.code,
            stderr_tail: tailText(run.stderr), stdout_tail: tailText(run.stdout)
          });
        }
        return {
          status: 200,
          body: {
            ok: true,
            dry_run: true,
            stage: "plan",
            paper_id: paperId,
            mode,
            pdf: { path: pdf.rel, bytes: pdf.bytes },
            plan: tailText(run.stdout, INGEST_PLAN_CHARS),
            link: linkSummary(preview),
            elapsed_ms: elapsed()
          }
        };
      }
      if (run.code !== 0) {
        const conflict = run.code === 3;
        return ingestFailure(conflict ? 409 : 502, "ingest",
          conflict ? "queue_conflict" : "ingest_failed", {
            message: conflict ? "state/ingest_queue.json 被占用或已变更，未写入任何东西" : "底层入库脚本失败",
            paper_id: paperId, mode, rc: run.code,
            stderr_tail: tailText(run.stderr), stdout_tail: tailText(run.stdout), payload
          });
      }
      const after = await linkOfPaper(linkStatus, paperId);
      const status = linkStatusOf(after);
      /* The pipeline stops at "partial" by design: PDF/正文/元数据/参考文献 已落盘，
         11 段摘要要另跑本地模型（sg_kb_link 的 gap 恒为 summary-missing）。所以 ingested
         与 partial 都算写成功了 —— 但 closed_loop 只对 ingested 为 true，partial 必须
         把缺口原样交回前端，绝不当成"全齐"。absent/unknown/null 才是失败。 */
      if (status !== "ingested" && status !== "partial") {
        return ingestFailure(502, "verify", "not_ingested_after_run", {
          message: "底层脚本返回 0，但 kb-link 状态仍是 " + (status === null ? "不可用" : status),
          paper_id: paperId, mode, rc: run.code, link_status: status,
          link: linkSummary(after),
          stderr_tail: tailText(run.stderr), stdout_tail: tailText(run.stdout), payload
        });
      }
      const closedLoop = status === "ingested";
      /* #SN2 入库已落盘 ⇒ 结论先成立；回写图节点是后置动作，失败只上报不改结论。 */
      const sync = await syncAfterIngest(python, paperId, spawnSyncChild);
      return {
        status: 200,
        body: {
          ok: true,
          stage: "verify",
          paper_id: paperId,
          mode,
          pdf: { path: pdf.rel, bytes: pdf.bytes },
          citekey: after.data && typeof after.data.citekey === "string" ? after.data.citekey : null,
          closed_loop: closedLoop,
          verify_note: closedLoop
            ? null
            : "入库已落盘，但 kb-link 仍报 " + status + "：摘要（11 段）要另跑本地模型，缺口见 link.gaps",
          link: linkSummary(after),
          sync,
          elapsed_ms: elapsed()
        }
      };
    };

    if (mode === "queue") {
      const reason = typeof body.reason === "string" && body.reason.trim().length > 0
        ? body.reason.trim().slice(0, 200)
        : "ui:ingest-paper";
      const argv = [INGEST_SCRIPT, "queue", "add", "--sg-root", SG_ROOT, "--kb-root", KB_ROOT,
        "--json", "--paper", paperId, "--reason", reason];
      const out = await runIngestChild(python, argv, spawnChild);
      if (out.failure !== undefined) return out.failure;
      const run = out.run;
      if (run.code !== 0) {
        const conflict = run.code === 3;
        return ingestFailure(conflict ? 409 : 502, "queue",
          conflict ? "queue_conflict" : "queue_failed", {
            message: conflict ? "state/ingest_queue.json 被占用或已变更" : "队列写入失败",
            paper_id: paperId, mode, rc: run.code,
            stderr_tail: tailText(run.stderr), stdout_tail: tailText(run.stdout)
          });
      }
      const link = await linkOfPaper(linkStatus, paperId);
      return {
        status: 200,
        body: {
          ok: true,
          stage: "queue",
          paper_id: paperId,
          mode,
          queued: true,
          entry: parseJsonLoose(run.stdout),
          link: linkSummary(link),
          elapsed_ms: elapsed()
        }
      };
    }

    const local = await resolveExistingPdf(paperId);
    if (local.ok === true) {
      return await ingestWithPdf(local.pdf);
    }
    if (local.reason === "path_escape" || local.reason === "not_a_pdf") {
      return ingestFailure(local.reason === "path_escape" ? 403 : 415, "resolve_pdf", local.reason, {
        message: local.message, paper_id: paperId, mode, path: local.rel
      });
    }
    if (mode === "existing-pdf") {
      return ingestFailure(404, "resolve_pdf", "no_existing_pdf", {
        message: "00_inbox 下没有以 " + paperId + ".pdf 命名的文件",
        paper_id: paperId, mode, candidates: local.candidates
      });
    }

    /* mode=oa with nothing on disk: ask the OA sources, then the guarded fetch. */
    const candArgv = [INGEST_SCRIPT, "oa-candidates", "--sg-root", SG_ROOT, "--kb-root", KB_ROOT,
      "--json", "--paper", paperId];
    const candOut = await runIngestChild(python, candArgv, spawnChild);
    if (candOut.failure !== undefined) return candOut.failure;
    const candPayload = parseJsonLoose(candOut.run.stdout);
    const best = pickOaCandidate(candPayload);
    if (best === null) {
      return ingestFailure(404, "oa_candidates", "no_oa_candidate", {
        message: candPayload && typeof candPayload.reason === "string"
          ? "没有可用候选（" + candPayload.reason + "）；需要 https + 非空 license"
          : "没有可用候选；需要 https + 非空 license",
        paper_id: paperId, mode,
        candidate_count: candPayload && Array.isArray(candPayload.candidates) ? candPayload.candidates.length : 0
      });
    }
    if (dryRun) {
      const preview = await linkOfPaper(linkStatus, paperId);
      return {
        status: 200,
        body: {
          ok: true,
          dry_run: true,
          stage: "oa_candidates",
          paper_id: paperId,
          mode,
          candidate: { url: best.url, license: best.license, source: best.source },
          link: linkSummary(preview),
          elapsed_ms: elapsed()
        }
      };
    }
    const fetchArgv = [INGEST_SCRIPT, "fetch", "--sg-root", SG_ROOT, "--kb-root", KB_ROOT,
      "--json", "--url", best.url, "--paper", paperId, "--license", best.license,
      "--confirm-download"];
    const fetchOut = await runIngestChild(python, fetchArgv, spawnChild);
    if (fetchOut.failure !== undefined) return fetchOut.failure;
    const fetched = parseJsonLoose(fetchOut.run.stdout);
    if (fetchOut.run.code !== 0 || fetched === null || fetched.ok !== true
      || typeof fetched.saved_to !== "string") {
      return ingestFailure(502, "download", "oa_download_failed", {
        message: "下载失败或被拒绝（https / 域名白名单 / license / %PDF 头）",
        paper_id: paperId, mode, rc: fetchOut.run.code, url: best.url, license: best.license,
        stderr_tail: tailText(fetchOut.run.stderr), stdout_tail: tailText(fetchOut.run.stdout)
      });
    }
    const landed = await pdfInsideRoot(join(KB_ROOT, fetched.saved_to));
    if (landed === null) {
      return ingestFailure(403, "download", "download_outside_root", {
        message: "下载落点不在知识库根内或不是 PDF",
        paper_id: paperId, mode, saved_to: fetched.saved_to
      });
    }
    return await ingestWithPdf(landed);
  } finally {
    ingestInFlight.delete(paperId);
  }
}

async function buildTrackingRead(query) {
  const python = await resolvePython();
  return runEdit(python, [EDIT_SCRIPT, "read", "--tracking", "--json", "--sg-root", SG_ROOT]);
}

async function buildViewRead(query) {
  const python = await resolvePython();
  return runEdit(python, [EDIT_SCRIPT, "read", "--view", "--json", "--sg-root", SG_ROOT]);
}

async function buildRecord(query) {
  const path = String((typeof query?.get === "function" ? query.get("path") : "") ?? "").trim();
  if (path.length === 0) return editFailure(400, "missing_parameter", "path=<records/... .md> is required");
  const python = await resolvePython();
  return runEdit(python, [EDIT_SCRIPT, "read", "--path", path, "--json", "--sg-root", SG_ROOT]);
}

// ---------------------------------------------------------------------------
// R3-B write/read routes (#7 journals, #18 record body).
//   GET  /journals-search?q=  registry candidates + authoritative list status
//   POST /journals            {action:add|set-status, ...}  CAS + audit
//   GET  /record-body?path=   full record body (frontmatter + body) for the editor
//   POST /record-body         {path,content,ifMatchSha256,actor} -> sg_edit.py body
//
// The highlight list has exactly two writers and both are CAS-checked:
//   * sg_journals.py activate/deactivate, reused for active/retired so its
//     added_by promotion (agent-proposed -> user) and its
//     state/journals_index.json refresh stay the single sanctioned path;
//   * the one-row surgery below, because the CLI has no single-row insert
//     (seed appends every missing row at once) and no needs_review transition
//     (annotate only rewrites note). Every surgery re-parses the table, is
//     re-validated with "sg_journals.py validate", and is restored byte for
//     byte when the 9-column contract would break.
// ---------------------------------------------------------------------------
const JOURNAL_CELL_SEP = "\u0001";

/** NFKD/casefold-ish search key: only [a-z0-9] words survive. */
function journalSearchKey(text) {
  return String(text === undefined || text === null ? "" : text)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** ISSN digits (and X) only, so 2041-1723 and 20411723 compare equal. */
function journalIssnDigits(text) {
  return String(text === undefined || text === null ? "" : text).toUpperCase().replace(/[^0-9X]/g, "");
}

/**
 * The highlight list records a calendar day, and the operator reads it in
 * Beijing time. Intl ships its own tz data (this host has no system tzdata),
 * so the stamp is stable even when TZ is unset.
 */
function journalDateStamp() {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function journalCellsSignature(cells) {
  return cells.join(JOURNAL_CELL_SEP);
}

let journalsRegistryCache = null;

/** The OpenAlex journal registry, cached on (realpath, mtime). Read-only. */
async function loadJournalsRegistry() {
  const abs = await resolveInside(JOURNALS_REGISTRY_REL);
  const info = await stat(abs);
  if (journalsRegistryCache !== null && journalsRegistryCache.abs === abs && journalsRegistryCache.mtimeMs === info.mtimeMs) {
    return journalsRegistryCache;
  }
  const text = await readFile(abs, "utf8");
  let doc = null;
  try {
    doc = JSON.parse(text);
  } catch {
    fail("journals_registry_invalid", 500, JOURNALS_REGISTRY_REL + " is not valid JSON");
  }
  const raw = doc && Array.isArray(doc.entries) ? doc.entries : null;
  if (raw === null) fail("journals_registry_invalid", 500, JOURNALS_REGISTRY_REL + " has no entries array");
  const entries = raw.map((entry) => {
    const source = entry && typeof entry === "object" ? entry : {};
    const name = typeof source.name === "string" ? source.name : "";
    const issn = typeof source.issn_l === "string" ? source.issn_l : "";
    const press = typeof source.press === "string" ? source.press : "";
    const pressName = typeof source.press_name === "string" ? source.press_name : "";
    return {
      journal_id: typeof source.journal_id === "string" ? source.journal_id : "",
      name,
      issn_l: issn,
      press,
      press_name: pressName,
      publisher: pressName.length > 0 ? pressName : press,
      works_count: Number.isFinite(source.works_count) ? source.works_count : 0,
      nameKey: journalSearchKey(name),
      issnDigits: journalIssnDigits(issn)
    };
  });
  journalsRegistryCache = {
    abs,
    mtimeMs: info.mtimeMs,
    generated_at: typeof doc.generated_at === "string" ? doc.generated_at : null,
    entries
  };
  return journalsRegistryCache;
}

/** Rank one registry entry against a query; null means no match. */
function journalMatchScore(entry, queryKey, queryIssn) {
  if (queryIssn.length >= 4 && entry.issnDigits.length > 0 && entry.issnDigits === queryIssn) {
    return { rank: 5, match_kind: "issn-exact", reason: "ISSN 完全一致" };
  }
  if (queryKey.length > 0) {
    if (entry.nameKey === queryKey) return { rank: 4, match_kind: "name-exact", reason: "刊名完全一致" };
    if (entry.nameKey.startsWith(queryKey)) return { rank: 3, match_kind: "name-prefix", reason: "刊名以该词开头" };
    if (entry.nameKey.includes(" " + queryKey)) return { rank: 2, match_kind: "name-word", reason: "刊名包含该词" };
    if (entry.nameKey.includes(queryKey)) return { rank: 1, match_kind: "name-substring", reason: "刊名子串匹配" };
  }
  if (queryIssn.length >= 4 && entry.issnDigits.length > 0 && entry.issnDigits.includes(queryIssn)) {
    return { rank: 1, match_kind: "issn-partial", reason: "ISSN 包含该片段" };
  }
  return null;
}

/** Strict view of the first (and only) table of journals_highlight.md. */
function journalTableModel(text) {
  const lines = text.split("\n");
  let headerIndex = -1;
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].trim().startsWith("|")) {
      headerIndex = index;
      break;
    }
  }
  if (headerIndex < 0) fail("journals_table_missing", 500, JOURNALS_REL + " has no markdown table");
  const headers = splitRow(lines[headerIndex]);
  if (headers.length !== JOURNAL_COLUMNS.length) {
    fail("journals_table_missing", 500, "journal table header has " + headers.length + " columns, expected " + JOURNAL_COLUMNS.length);
  }
  for (let index = 0; index < JOURNAL_COLUMNS.length; index += 1) {
    if (headers[index] !== JOURNAL_COLUMNS[index]) {
      fail("journals_table_missing", 500, "journal table column " + (index + 1) + " is " + JSON.stringify(headers[index]) + ", expected " + JSON.stringify(JOURNAL_COLUMNS[index]));
    }
  }
  const separatorIndex = headerIndex + 1;
  if (!TABLE_SEPARATOR.test(lines[separatorIndex] === undefined ? "" : lines[separatorIndex])) {
    fail("journals_table_missing", 500, "journal table is missing its separator row");
  }
  const rows = [];
  let endIndex = lines.length;
  for (let index = separatorIndex + 1; index < lines.length; index += 1) {
    if (!lines[index].trim().startsWith("|")) {
      endIndex = index;
      break;
    }
    const cells = splitRow(lines[index]);
    if (cells.length !== JOURNAL_COLUMNS.length) {
      fail("journals_row_invalid", 500, "journal table row " + (index + 1) + " has " + cells.length + " cells, expected " + JOURNAL_COLUMNS.length);
    }
    rows.push({ index, cells });
  }
  return { lines, headerIndex, separatorIndex, endIndex, rows };
}

function journalRowViewModel(model, row) {
  return {
    line: row.index + 1,
    journal_name: row.cells[0],
    issn_l: row.cells[1],
    family: row.cells[2],
    tier: row.cells[3],
    note: row.cells[4],
    source: row.cells[5],
    added_by: row.cells[6],
    added_at: row.cells[7],
    status: row.cells[8]
  };
}

/** Find one list row by exact ISSN digits first, then by normalized name. */
function findJournalRow(model, name, issn) {
  const wantIssn = journalIssnDigits(issn);
  const wantName = journalSearchKey(name);
  if (wantIssn.length > 0) {
    for (const row of model.rows) {
      if (journalIssnDigits(row.cells[1]) === wantIssn) return row;
    }
  }
  if (wantName.length > 0) {
    for (const row of model.rows) {
      if (journalSearchKey(row.cells[0]) === wantName) return row;
    }
  }
  return null;
}

function journalsRowLine(cells) {
  return "| " + cells.join(" | ") + " |";
}

async function readJournalsTable() {
  const text = await readTextAt(JOURNALS_REL);
  return { text, model: journalTableModel(text), sha256: createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex") };
}

function journalsWriteFailure(status, code, message, extra) {
  return { status, body: { ok: false, error: Object.assign({ code, message, status }, extra === undefined ? {} : extra) } };
}

/** Append one row, then prove the table parses back to exactly one more row. */
function appendJournalRow(model, cells) {
  const lines = model.lines.slice();
  lines.splice(model.endIndex, 0, journalsRowLine(cells));
  const next = lines.join("\n");
  const reparsed = journalTableModel(next);
  if (reparsed.rows.length !== model.rows.length + 1) {
    fail("journals_surgery_failed", 500, "appending one row changed the row count by more than one");
  }
  const appended = reparsed.rows[reparsed.rows.length - 1];
  if (journalCellsSignature(appended.cells) !== journalCellsSignature(cells)) {
    fail("journals_surgery_failed", 500, "the appended row does not parse back identically");
  }
  for (let index = 0; index < model.rows.length; index += 1) {
    if (journalCellsSignature(reparsed.rows[index].cells) !== journalCellsSignature(model.rows[index].cells)) {
      fail("journals_surgery_failed", 500, "appending a row shifted an existing row");
    }
  }
  return next;
}

/** Rewrite one row, then prove every other row and the row count survived. */
function replaceJournalRow(model, row, cells) {
  const lines = model.lines.slice();
  lines[row.index] = journalsRowLine(cells);
  const next = lines.join("\n");
  const reparsed = journalTableModel(next);
  if (reparsed.rows.length !== model.rows.length) {
    fail("journals_surgery_failed", 500, "rewriting one row changed the row count");
  }
  for (let index = 0; index < model.rows.length; index += 1) {
    const expected = index === model.rows.indexOf(row) ? cells : model.rows[index].cells;
    if (journalCellsSignature(reparsed.rows[index].cells) !== journalCellsSignature(expected)) {
      fail("journals_surgery_failed", 500, "rewriting row " + (row.index + 1) + " changed another row");
    }
  }
  return next;
}

async function nextJournalsRev(target) {
  let text = "";
  try {
    text = await readFile(target, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return 1;
    throw error;
  }
  let max = 0;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    try {
      const record = JSON.parse(trimmed);
      if (record && Number.isInteger(record.rev) && record.rev > max) max = record.rev;
    } catch {
      // a malformed audit line must not block the next rev
    }
  }
  return max + 1;
}

/** Append one changes.jsonl record in sg_lib.append_change key order. */
async function appendJournalsAudit(entry) {
  const rootReal = await knowledgeRootReal();
  const target = join(rootReal, JOURNALS_CHANGES_REL);
  await mkdir(dirname(target), { recursive: true });
  const dirReal = await realpath(dirname(target));
  if (dirReal !== rootReal && !dirReal.startsWith(rootReal + sep)) {
    fail("bad_path", 500, "the audit directory escapes the knowledge-base root");
  }
  const file = join(dirReal, "changes.jsonl");
  const record = {
    ts: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    actor: entry.actor,
    op: entry.op,
    target: JOURNALS_REL,
    field: entry.field,
    old: entry.old === undefined ? null : entry.old,
    new: entry.new === undefined ? null : entry.new,
    source: JOURNALS_SOURCE + " " + entry.route,
    rev: await nextJournalsRev(file)
  };
  if (entry.reason) record.reason = entry.reason;
  if (entry.sha256Before) record.sha256_before = entry.sha256Before;
  if (entry.sha256After) record.sha256_after = entry.sha256After;
  await appendFile(file, JSON.stringify(record) + "\n", "utf8");
  return JOURNALS_CHANGES_REL;
}

/** Atomic write (temp + rename) + read-back + audit. Returns the new sha256. */
async function writeJournalsText(text, entry) {
  const abs = await resolveInside(JOURNALS_REL);
  const tmp = abs + ".tmp-" + randomUUID();
  await writeFile(tmp, text, "utf8");
  try {
    await rename(tmp, abs);
  } catch (error) {
    await unlink(tmp).catch(() => undefined);
    throw error;
  }
  const written = await readFile(abs, "utf8");
  if (written !== text) fail("journals_write_mismatch", 500, "the journal list did not round-trip byte for byte");
  const sha256After = createHash("sha256").update(Buffer.from(written, "utf8")).digest("hex");
  const audit = await appendJournalsAudit(Object.assign({}, entry, { sha256After }));
  return { sha256: sha256After, audit };
}

function lastJsonLine(stdout) {
  const lines = String(stdout || "").split("\n").filter((line) => line.trim().length > 0);
  if (lines.length === 0) return null;
  try {
    const parsed = JSON.parse(lines[lines.length - 1]);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/** Run sg_journals.py validate; ok:false carries issues + a message. */
async function validateJournalsFile(python) {
  // argparse: --sg-root/--kb-root/--json belong to the TOP-LEVEL parser, so they
  // must precede the subcommand name (after it they are unrecognized args).
  const run = await spawnEdit(python, [JOURNALS_SCRIPT, "--sg-root", SG_ROOT, "--kb-root", KB_ROOT, "--json", "validate"], undefined, JOURNALS_TIMEOUT_MS);
  if (run.error) return { ok: false, code: "journals_spawn_failed", message: "cannot start sg_journals.py: " + run.error, issues: [] };
  if (run.overflow) return { ok: false, code: "journals_output_too_large", message: "sg_journals.py produced more than " + JOURNALS_MAX_BYTES + " bytes", issues: [] };
  if (run.signal === "SIGKILL" && run.code === null) return { ok: false, code: "journals_timeout", message: "sg_journals.py validate did not finish within " + JOURNALS_TIMEOUT_MS + " ms", issues: [] };
  const data = lastJsonLine(run.stdout);
  const issues = data && Array.isArray(data.issues) ? data.issues : [];
  if (run.code === 0) return { ok: true, code: "ok", message: "", issues };
  const message = data === null
    ? "sg_journals.py validate exited " + String(run.code)
    : (typeof data.error === "string" ? data.error : "sg_journals.py validate refused the table");
  return { ok: false, code: "journals_invalid", message, issues };
}

/** After a surgery: validate, else restore the original bytes and fail loudly. */
async function verifyJournalsSurgery(python, original, context) {
  const check = await validateJournalsFile(python);
  if (check.ok) return { ok: true, issues: check.issues, warnings: [] };
  const restored = await writeJournalsText(original.text, {
    actor: context.actor,
    route: context.action + ":rollback",
    op: "rollback",
    field: "table",
    old: context.writtenSha,
    new: original.sha256,
    reason: "validate failed: " + check.code
  }).catch(() => null);
  return {
    ok: false,
    failure: journalsWriteFailure(422, "journals_invalid",
      "写入被回滚：高亮名单校验未通过（" + check.message + "）", {
        issues: check.issues,
        previous_sha256: original.sha256,
        restored_sha256: restored === null ? null : restored.sha256
      })
  };
}

/** GET /journals-search?q= — registry candidates, md is the list authority. */
async function buildJournalsSearch(query) {
  const rawQuery = String((query && typeof query.get === "function" ? query.get("q") : "") || "").trim();
  if (rawQuery.length === 0) return sendKbError(400, "missing_parameter", "q=<刊名片段或 ISSN> 是必填的");
  if (rawQuery.length < JOURNALS_SEARCH_MIN_CHARS) {
    return sendKbError(400, "bad_request", "q 至少 " + JOURNALS_SEARCH_MIN_CHARS + " 个字符");
  }
  const registry = await loadJournalsRegistry();
  const list = await readJournalsTable();
  const byIssn = new Map();
  const byName = new Map();
  for (const row of list.model.rows) {
    const issnDigits = journalIssnDigits(row.cells[1]);
    if (issnDigits.length > 0 && !byIssn.has(issnDigits)) byIssn.set(issnDigits, row);
    const nameKey = journalSearchKey(row.cells[0]);
    if (nameKey.length > 0 && !byName.has(nameKey)) byName.set(nameKey, row);
  }
  const queryKey = journalSearchKey(rawQuery);
  const queryIssn = journalIssnDigits(rawQuery);
  const hits = [];
  const seen = new Set();
  for (const entry of registry.entries) {
    const score = journalMatchScore(entry, queryKey, queryIssn);
    if (score === null) continue;
    const listRow = (entry.issnDigits.length > 0 ? byIssn.get(entry.issnDigits) : undefined) || byName.get(entry.nameKey);
    const dedupe = entry.issnDigits.length > 0 ? "issn:" + entry.issnDigits : "name:" + entry.nameKey;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    hits.push({ entry, score, listRow: listRow === undefined ? null : listRow, origin: "registry" });
  }
  // The registry has a known gap (Nature Portfolio is not separated out of
  // Springer Nature, AAAS/Science is absent), so the highlight list itself is
  // searched too: a journal the user already tracks must always be findable,
  // and its row is the only place its current status lives.
  for (const row of list.model.rows) {
    const view = journalRowViewModel(list.model, row);
    const issnDigits = journalIssnDigits(view.issn_l);
    const nameKey = journalSearchKey(view.journal_name);
    const dedupe = issnDigits.length > 0 ? "issn:" + issnDigits : "name:" + nameKey;
    if (seen.has(dedupe)) continue;
    const probe = { nameKey, issnDigits, name: view.journal_name, issn_l: view.issn_l, works_count: 0 };
    const score = journalMatchScore(probe, queryKey, queryIssn);
    if (score === null) continue;
    seen.add(dedupe);
    hits.push({
      entry: {
        journal_id: "",
        name: view.journal_name,
        issn_l: view.issn_l,
        press: "",
        publisher: "",
        works_count: 0
      },
      score,
      listRow: row,
      origin: "list"
    });
  }
  hits.sort((left, right) => {
    if (right.score.rank !== left.score.rank) return right.score.rank - left.score.rank;
    if ((right.listRow !== null) !== (left.listRow !== null)) return right.listRow !== null ? 1 : -1;
    if (right.entry.works_count !== left.entry.works_count) return right.entry.works_count - left.entry.works_count;
    return left.entry.name.localeCompare(right.entry.name);
  });
  const candidates = hits.slice(0, JOURNALS_SEARCH_LIMIT).map((hit) => {
    const view = hit.listRow === null ? null : journalRowViewModel(list.model, hit.listRow);
    return {
      journal_id: hit.entry.journal_id,
      name: view === null ? hit.entry.name : view.journal_name,
      issn_l: view === null ? hit.entry.issn_l : view.issn_l,
      publisher: hit.entry.publisher,
      press: hit.entry.press,
      works_count: hit.entry.works_count,
      origin: hit.origin,
      note: view === null ? "" : view.note,
      in_list: view !== null,
      list_status: view === null ? null : view.status,
      list_tier: view === null ? null : view.tier,
      list_family: view === null ? null : view.family,
      match_kind: hit.score.match_kind,
      reason: hit.score.reason
    };
  });
  return {
    ok: true,
    query: rawQuery,
    total: hits.length,
    limit: JOURNALS_SEARCH_LIMIT,
    candidates,
    list: { path: JOURNALS_REL, rows: list.model.rows.length, sha256: list.sha256 },
    registry: { path: JOURNALS_REGISTRY_REL, generated_at: registry.generated_at, entries: registry.entries.length },
    note: "名单真值取自 config/journals_highlight.md（md 是权威，state/journals_index.json 只是缓存）；in_list 已按 md 现状标注。origin=list 表示该刊只在名单里（注册表未收录，如 Nature 家族），此时 publisher 为空、以 note 作身份线索。"
  };
}

/** active/retired goes through sg_journals.py so its rules stay authoritative. */
async function journalsStatusViaCli(python, params) {
  const target = params.status === "active" ? "activate" : "deactivate";
  const argv = [JOURNALS_SCRIPT, "--sg-root", SG_ROOT, "--kb-root", KB_ROOT, "--json", target, "--expect-sha", params.sha];
  if (params.issn.length > 0) argv.push("--issn", params.issn);
  else argv.push("--name", params.name);
  const run = await spawnEdit(python, argv, undefined, JOURNALS_TIMEOUT_MS);
  if (run.error) return editFailure(502, "journals_spawn_failed", "cannot start sg_journals.py: " + run.error);
  if (run.overflow) return editFailure(502, "journals_output_too_large", "sg_journals.py produced more than " + JOURNALS_MAX_BYTES + " bytes");
  if (run.signal === "SIGKILL" && run.code === null) {
    return editFailure(504, "journals_timeout", "sg_journals.py did not finish within " + JOURNALS_TIMEOUT_MS + " ms");
  }
  const data = lastJsonLine(run.stdout);
  if (run.code === 0 && data !== null && data.ok !== false) {
    const current = await readJournalsTable();
    const row = findJournalRow(current.model, params.name, params.issn);
    return {
      status: 200,
      body: Object.assign({}, data, {
        ok: true,
        action: "set-status",
        path: JOURNALS_REL,
        route: "sg_journals.py " + target,
        previous_sha256: params.sha,
        sha256: current.sha256,
        row: row === null ? null : journalRowViewModel(current.model, row)
      })
    };
  }
  const message = data === null
    ? "sg_journals.py exited " + String(run.code) + " without JSON output"
    : (typeof data.error === "string" ? data.error : "sg_journals.py refused the change");
  const current = await readJournalsTable().catch(() => null);
  const extra = current === null ? {} : { currentSha256: current.sha256 };
  const mapped = ({
    2: [422, "journals_refused"],
    3: [403, "journals_path_refused"],
    4: [409, "journals_busy"],
    5: [409, "issn_already_set"],
    6: [409, "stale_journals"],
    7: [409, "duplicate_issn"]
  })[run.code] || [502, "journals_failed"];
  return journalsWriteFailure(mapped[0], mapped[1], message, extra);
}

function journalsStaleFailure(currentSha, hint) {
  return journalsWriteFailure(409, "stale_journals", hint + "：磁盘上的高亮名单已变，请刷新后重试（CAS，禁止静默覆盖）", {
    currentSha256: currentSha
  });
}

async function journalsSetStatus(current, params) {
  const status = bodyString(params.body, "status", 20, true);
  if (!JOURNAL_STATUSES.includes(status)) {
    return journalsWriteFailure(400, "bad_request", "status 必须是 " + JOURNAL_STATUSES.join(" / "));
  }
  const row = findJournalRow(current.model, params.name, params.issn);
  if (row === null) {
    return journalsWriteFailure(404, "journals_row_missing", "高亮名单里没有这一行：" + (params.name || params.issn));
  }
  const view = journalRowViewModel(current.model, row);
  if (view.status === status) {
    return { status: 200, body: { ok: true, unchanged: true, action: "set-status", path: JOURNALS_REL, sha256: current.sha256, row: view } };
  }
  const python = await resolvePython();
  if (status === "active" || status === "retired") {
    return await journalsStatusViaCli(python, { name: view.journal_name, issn: view.issn_l, status, sha: current.sha256, actor: params.actor });
  }
  // needs_review: the CLI has no such transition, so rewrite one row.
  const cells = row.cells.slice();
  cells[8] = status;
  const nextText = replaceJournalRow(current.model, row, cells);
  const written = await writeJournalsText(nextText, {
    actor: params.actor,
    route: "set-status",
    op: "update",
    field: "status",
    old: view.status,
    new: status,
    reason: "UI 切换 status（宿主单行手术，CLI 无 needs_review 迁移）",
    sha256Before: current.sha256
  });
  const verified = await verifyJournalsSurgery(python, current, { actor: params.actor, action: "set-status", writtenSha: written.sha256 });
  if (!verified.ok) return verified.failure;
  return {
    status: 200,
    body: {
      ok: true,
      changed: true,
      action: "set-status",
      path: JOURNALS_REL,
      route: "host:single-row-surgery",
      previous_sha256: current.sha256,
      sha256: written.sha256,
      audit: written.audit,
      index_stale: true,
      row: Object.assign({}, view, { status })
    }
  };
}

async function journalsAdd(current, params) {
  const existing = findJournalRow(current.model, params.name, params.issn);
  if (existing !== null) {
    return {
      status: 200,
      body: {
        ok: true,
        exists: true,
        unchanged: true,
        action: "add",
        path: JOURNALS_REL,
        sha256: current.sha256,
        row: journalRowViewModel(current.model, existing),
        note: "该刊已在名单中（幂等：未写入、未改动）"
      }
    };
  }
  const family = bodyString(params.body, "family", 20, false) || "other";
  if (!JOURNAL_FAMILIES.includes(family)) {
    return journalsWriteFailure(400, "bad_request", "family 必须是 " + JOURNAL_FAMILIES.join(" / "));
  }
  const tier = (bodyString(params.body, "tier", 4, false) || "C").toUpperCase();
  if (!JOURNAL_TIERS.includes(tier)) return journalsWriteFailure(400, "bad_request", "tier 必须是 " + JOURNAL_TIERS.join(" / "));
  const status = bodyString(params.body, "status", 20, false) || "active";
  if (!JOURNAL_STATUSES.includes(status)) {
    return journalsWriteFailure(400, "bad_request", "status 必须是 " + JOURNAL_STATUSES.join(" / "));
  }
  let journalName = params.name;
  let issn = params.issn;
  let publisher = bodyString(params.body, "publisher", 200, false);
  let worksCount = Number.isFinite(params.body.works_count) ? params.body.works_count : null;
  if (journalName.length === 0 || issn.length === 0 || publisher.length === 0) {
    const registry = await loadJournalsRegistry();
    const digits = journalIssnDigits(issn);
    const entry = digits.length > 0 ? registry.entries.find((item) => item.issnDigits === digits) : undefined;
    if (journalName.length === 0) {
      if (entry === undefined) {
        return journalsWriteFailure(400, "bad_request", "只给 issn_l 时该 ISSN 必须在期刊注册表里，否则请同时给 journal 刊名");
      }
      journalName = entry.name;
    }
    if (issn.length === 0 && entry !== undefined) issn = entry.issn_l;
    if (publisher.length === 0 && entry !== undefined) publisher = entry.publisher;
    if (worksCount === null && entry !== undefined) worksCount = entry.works_count;
  }
  const today = journalDateStamp();
  const noteParts = ["UI 点选加入 " + today];
  if (publisher.length > 0) noteParts.push("出版社 " + publisher);
  if (worksCount !== null) noteParts.push("OpenAlex works " + String(worksCount));
  const note = bodyString(params.body, "note", 400, false) || noteParts.join("；");
  const cells = [journalName, issn, family, tier, note, "openalex_journal_registry.json", "ui", today, status];
  for (const cell of cells) {
    if (cell.includes("|") || /[\r\n]/.test(cell)) {
      return journalsWriteFailure(422, "bad_cell", "单元格里不能有 '|' 或换行：" + cell.slice(0, 60));
    }
  }
  const nextText = appendJournalRow(current.model, cells);
  const python = await resolvePython();
  const written = await writeJournalsText(nextText, {
    actor: params.actor,
    route: "add",
    op: "add",
    field: "row",
    old: null,
    new: journalName,
    reason: "UI 从注册表点选加入（" + (publisher || "publisher unknown") + "）",
    sha256Before: current.sha256
  });
  const verified = await verifyJournalsSurgery(python, current, { actor: params.actor, action: "add", writtenSha: written.sha256 });
  if (!verified.ok) return verified.failure;
  const after = await readJournalsTable();
  const row = findJournalRow(after.model, journalName, issn);
  return {
    status: 200,
    body: {
      ok: true,
      changed: true,
      action: "add",
      path: JOURNALS_REL,
      route: "host:single-row-surgery",
      previous_sha256: current.sha256,
      sha256: after.sha256,
      audit: written.audit,
      index_stale: true,
      row: row === null ? null : journalRowViewModel(after.model, row),
      note: "已加行；state/journals_index.json 是派生缓存，由 sg_journals.py sync 重建"
    }
  };
}

/** POST /journals — one CAS-checked change to the highlight list. */
async function handleJournalsWrite(req) {
  const body = await readJsonBody(req, JOURNALS_WRITE_MAX_BYTES);
  const action = bodyString(body, "action", 20, true);
  const actor = bodyString(body, "actor", 120, true);
  const sha = bodyString(body, "ifMatchSha256", 128, true);
  const name = bodyString(body, "journal", 300, false) || bodyString(body, "name", 300, false);
  const issn = bodyString(body, "issn_l", 32, false) || bodyString(body, "issn", 32, false);
  if (name.length === 0 && issn.length === 0) {
    return journalsWriteFailure(400, "bad_request", "journal（刊名）或 issn_l 至少给一个");
  }
  const current = await readJournalsTable();
  if (current.sha256 !== sha) return journalsStaleFailure(current.sha256, "高亮名单已被别处修改");
  if (action === "add") return await journalsAdd(current, { body, actor, name, issn });
  if (action === "set-status") return await journalsSetStatus(current, { body, actor, name, issn });
  return journalsWriteFailure(400, "bad_request", "action 只能是 add 或 set-status");
}

/** POST /record-body — CAS body write through sg_edit.py body (stdin). */
async function writeRecordBody(req) {
  const body = await readJsonBody(req, RECORD_BODY_REQUEST_MAX_BYTES);
  const path = bodyString(body, "path", 400, true);
  const sha = bodyString(body, "ifMatchSha256", 128, true);
  const actor = bodyString(body, "actor", 120, true);
  if (!("content" in body)) fail("bad_request", 400, "content is required");
  if (typeof body.content !== "string") fail("bad_request", 400, "content must be a string");
  if (body.content.includes("\u0000")) fail("bad_request", 400, "content contains a NUL byte");
  if (Buffer.byteLength(body.content, "utf8") > RECORD_BODY_MAX_BYTES) {
    return editFailure(413, "body_too_large", "记录正文超过 " + RECORD_BODY_MAX_BYTES + " 字节");
  }
  const argv = [EDIT_SCRIPT, "body", "--path", path, "--content-stdin", "--if-match-sha256", sha, "--actor", actor, "--json", "--sg-root", SG_ROOT];
  const reason = bodyString(body, "reason", 400, false);
  if (reason.length > 0) argv.push("--reason", reason);
  const requestId = bodyString(body, "requestId", 128, false);
  if (requestId.length > 0) argv.push("--request-id", requestId);
  const python = await resolvePython();
  return runEdit(python, argv, body.content);
}

/** GET /record-body?path= — frontmatter + body + sha256 for the editor. */
async function buildRecordBody(query) {
  const path = String((query && typeof query.get === "function" ? query.get("path") : "") || "").trim();
  if (path.length === 0) return editFailure(400, "missing_parameter", "path=<records/... .md> 是必填的");
  const python = await resolvePython();
  return runEdit(python, [EDIT_SCRIPT, "read", "--path", path, "--body", "--json", "--sg-root", SG_ROOT]);
}

// ---------------------------------------------------------------------------
// Read-only status routes ( ).
//   GET /service-status  tracking due table + config/tracking.yaml + cycle_runs
//   GET /model-routes    config/model-routes.yaml (key presence only, never values)
// Both routes only read state that already exists on disk: no write, no refresh
// spawn, and no scheduler is assumed to be installed.
// ---------------------------------------------------------------------------
const TRACKING_SCRIPT = join(SG_ROOT, "scripts", "sg_tracking.py");
const TRACKING_TIMEOUT_MS = 15000;
const TRACKING_MAX_BYTES = 2 * 1024 * 1024;
const TRACKING_STATE_REL = "scholar_graph/state/tracking.json";
const TRACKING_CONFIG_REL = "scholar_graph/config/tracking.yaml";
const CYCLE_RUNS_REL = "scholar_graph/state/cycle_runs";
const MODEL_ROUTES_REL = "scholar_graph/config/model-routes.yaml";
// This host runs no resident scheduler (pid 1 is an init shim, no systemd, no
// cron). The sentence below is the only honest thing the UI may claim.
const SCHEDULER_NOTE = "本机未安装常驻调度器；到期检查需手动或由看板卡触发";
const SCHEDULER_SOURCE = "scholar_graph/service/README.md";
const SECRET_FIELD_RE = /(^|\.)(api_?key|token|secret|password)$/i;

/** Drop a trailing YAML comment, honouring single/double quoted values. */
function stripYamlComment(line) {
  let quote = null;
  for (let index = 0; index < line.length; index += 1) {
    const ch = line[index];
    if (quote !== null) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === "#" && (index === 0 || /\s/.test(line[index - 1]))) return line.slice(0, index);
  }
  return line;
}

/** Scalar-only YAML value: '' -> nested marker, null/~, booleans, numbers, strings. */
function yamlScalar(raw) {
  const text = String(raw).trim();
  if (text.length === 0) return { nested: true };
  if (text === "null" || text === "~") return null;
  if (text === "true") return true;
  if (text === "false") return false;
  if (/^-?\d+$/.test(text)) return Number.parseInt(text, 10);
  if (/^-?\d+\.\d+$/.test(text)) return Number.parseFloat(text);
  const quoted = /^"(.*)"$/.exec(text) ?? /^'(.*)'$/.exec(text);
  if (quoted !== null) return quoted[1];
  return text;
}

/**
 * Flatten a YAML document into dotted scalar paths. Lists and block scalars are
 * skipped on purpose: these routes only need scalars, and a full YAML parser is
 * one more dependency the knowledge base would have to keep alive for 10 years.
 */
function parseScalarYaml(text) {
  const flat = new Map();
  const stack = [];
  for (const line of String(text).split(/\r?\n/)) {
    const bare = stripYamlComment(line);
    if (bare.trim().length === 0) continue;
    const match = /^(\s*)([A-Za-z_][A-Za-z0-9_.-]*)\s*:(?:\s+(.*))?$/.exec(bare);
    if (match === null) continue;
    const indent = match[1].length;
    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) stack.pop();
    const path = stack.map((entry) => entry.key).concat(match[2]).join(".");
    const value = yamlScalar(match[3] ?? "");
    if (value !== null && typeof value === "object" && value.nested === true) {
      stack.push({ indent, key: match[2] });
      continue;
    }
    flat.set(path, value);
  }
  return flat;
}

function spawnScript(python, argv, timeoutMs, maxBytes, extraEnv) {
  const child = spawn(python, argv, {
    cwd: SG_ROOT,
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    stdio: ["ignore", "pipe", "pipe"],
    // B4: the manual-add scripts import each other, so a python child would drop
    // __pycache__/*.pyc into the real tree. Callers pass PYTHONDONTWRITEBYTECODE=1;
    // everything else keeps the inherited environment (the default is unchanged).
    env: extraEnv === undefined ? process.env : Object.assign({}, process.env, extraEnv)
  });
  const chunks = [];
  let bytes = 0;
  let overflow = false;
  let stderrBytes = 0;
  child.stdout.on("data", (chunk) => {
    bytes += chunk.length;
    if (bytes > maxBytes) {
      overflow = true;
      child.kill("SIGKILL");
      return;
    }
    chunks.push(chunk);
  });
  child.stderr.on("data", (chunk) => { stderrBytes += chunk.length; });
  return new Promise((resolve) => {
    child.on("error", (error) => resolve({ error: String(error && error.message ? error.message : error) }));
    child.on("close", (code, signal) => resolve({
      code,
      signal,
      overflow,
      stderrBytes,
      stdout: Buffer.concat(chunks).toString("utf8")
    }));
  });
}

/** Read a module-constant file; a missing file is data, not an error. */
async function readOptionalText(rel) {
  try {
    const real = await resolveInside(rel);
    const text = await readFile(real, "utf8");
    return { exists: true, text };
  } catch (error) {
    if (error instanceof RouteError && error.code === "not_found") return { exists: false, text: null };
    throw error;
  }
}

/** Read one field out of a JSON document without throwing on bad input. */
function readJsonField(text, key, isArray) {
  try {
    const doc = JSON.parse(text);
    if (doc === null || typeof doc !== "object") return null;
    const value = doc[key];
    if (isArray) return Array.isArray(value) ? value.length : null;
    return value === undefined ? null : value;
  } catch {
    return null;
  }
}

/** 'state/cycle_runs/*.json' sorted oldest -> newest, or null when absent. */
async function cycleRunFiles() {
  let real;
  try {
    real = await resolveInside(CYCLE_RUNS_REL);
  } catch (error) {
    if (error instanceof RouteError && error.code === "not_found") return null;
    throw error;
  }
  const names = await readdir(real);
  return names.filter((name) => name.endsWith(".json")).sort();
}

/**
 * The due table comes from sg_tracking.py list --json so the browser and the
 * CLI can never disagree about overdue counts. Read-only: 'list' only reads.
 */
async function readTrackingList() {
  let python;
  try {
    python = await resolvePython();
  } catch (error) {
    return { payload: null, error: { code: "tracking_python_missing", message: describeError(error).message } };
  }
  const run = await spawnScript(
    python,
    // sg_tracking.py takes --sg-root BEFORE the subcommand (sg_edit.py is the
    // other way round); passing it after 'list' is an argparse error, exit 2.
    [TRACKING_SCRIPT, "--sg-root", SG_ROOT, "list", "--json"],
    TRACKING_TIMEOUT_MS,
    TRACKING_MAX_BYTES
  );
  if (run.error) {
    return { payload: null, error: { code: "tracking_spawn_failed", message: "cannot start sg_tracking.py: " + run.error } };
  }
  if (run.overflow) {
    return { payload: null, error: { code: "tracking_output_too_large", message: "sg_tracking.py produced more than " + TRACKING_MAX_BYTES + " bytes" } };
  }
  if (run.signal === "SIGKILL" && run.code === null) {
    return { payload: null, error: { code: "tracking_timeout", message: "sg_tracking.py did not finish within " + TRACKING_TIMEOUT_MS + " ms" } };
  }
  let payload = null;
  try {
    payload = JSON.parse(run.stdout);
  } catch {
    payload = null;
  }
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    return { payload: null, error: { code: "tracking_bad_output", message: "sg_tracking.py list returned non-JSON output" } };
  }
  if (payload.ok !== true) {
    const raw = payload.error && typeof payload.error === "object" ? payload.error : {};
    return {
      payload: null,
      error: {
        code: typeof raw.code === "string" ? raw.code : "tracking_refused",
        message: typeof raw.message === "string" ? raw.message : "sg_tracking.py list refused"
      }
    };
  }
  return { payload, error: null };
}

function countTrackingByType(entries) {
  const counts = {};
  for (const entry of entries) {
    const key = typeof entry.node_type === "string" ? entry.node_type : (typeof entry.kind === "string" ? entry.kind : "unknown");
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

function dueSortKey(entry) {
  const due = typeof entry.next_due === "string" ? entry.next_due : "";
  const stamp = Date.parse(due);
  return Number.isFinite(stamp) ? stamp : null;
}

function summarizeDue(entries) {
  const enabled = entries.filter((entry) => entry.enabled === true);
  const withDue = enabled
    .map((entry) => ({ entry, stamp: dueSortKey(entry) }))
    .filter((row) => row.stamp !== null)
    .sort((left, right) => left.stamp - right.stamp);
  const next = withDue.length > 0 ? withDue[0].entry : null;
  const overdue = enabled.filter((entry) => typeof entry.overdue_days === "number" && entry.overdue_days > 0);
  return {
    entries: entries.length,
    enabled: enabled.length,
    disabled: entries.length - enabled.length,
    overdue: overdue.length,
    overdue_nodes: overdue.map((entry) => entry.node_id).slice(0, 20),
    next_due: next === null ? null : next.next_due,
    next_due_node: next === null ? null : next.node_id
  };
}

function pickNumber(map, key) {
  const value = map.get(key);
  return typeof value === "number" ? value : null;
}

function pickString(map, key) {
  const value = map.get(key);
  return typeof value === "string" ? value : null;
}

function trackingParams(configText) {
  const flat = configText === null ? new Map() : parseScalarYaml(configText);
  return {
    exists: configText !== null,
    mode: pickString(flat, "mode"),
    timezone: pickString(flat, "timezone"),
    interval_days: pickNumber(flat, "interval_days") ?? pickNumber(flat, "default_period_days"),
    default_period_days: pickNumber(flat, "default_period_days"),
    batch_limit: pickNumber(flat, "batch_limit"),
    grace_hours: pickNumber(flat, "grace_hours"),
    max_consecutive_failures: pickNumber(flat, "max_consecutive_failures"),
    timeout_seconds: pickNumber(flat, "timeout_seconds"),
    health_stale_after_days: pickNumber(flat, "health.stale_after_days"),
    retry: {
      max_attempts: pickNumber(flat, "retry.max_attempts"),
      base_seconds: pickNumber(flat, "retry.base_seconds"),
      factor: pickNumber(flat, "retry.factor"),
      max_seconds: pickNumber(flat, "retry.max_seconds")
    }
  };
}

function summarizeCycleRun(fileName, doc) {
  const pick = (key) => (doc !== null && typeof doc === "object" ? (doc[key] ?? null) : null);
  const totals = doc !== null && typeof doc === "object" && doc.totals !== null && typeof doc.totals === "object" ? doc.totals : null;
  return {
    file: CYCLE_RUNS_REL + "/" + fileName,
    run_id: pick("run_id"),
    schema: pick("schema"),
    ok: pick("ok"),
    dry_run: pick("dry_run"),
    mode: pick("mode"),
    interval_days: pick("interval_days"),
    transport: pick("transport"),
    started_at: pick("started_at"),
    finished_at: pick("finished_at"),
    duration_ms: pick("duration_ms"),
    exit_code: Number.isInteger(pick("exit_code")) ? pick("exit_code") : null,
    totals
  };
}

async function buildServiceStatus() {
  const errors = [];
  const tracking = await readTrackingList();
  if (tracking.error !== null) errors.push(Object.assign({ scope: "tracking_list" }, tracking.error));
  const payload = tracking.payload;
  const state = await readOptionalText(TRACKING_STATE_REL);
  if (!state.exists) errors.push({ scope: "tracking_state", code: "not_found", message: TRACKING_STATE_REL + " does not exist" });

  const entries = payload !== null && Array.isArray(payload.entries) ? payload.entries : [];
  const due = summarizeDue(entries);
  const attention = payload !== null && payload.counts && Number.isInteger(payload.counts.needs_attention)
    ? payload.counts.needs_attention
    : entries.filter((entry) => entry.status === "needs_attention").length;

  const config = await readOptionalText(TRACKING_CONFIG_REL);
  const params = trackingParams(state.exists || config.exists ? (config.text ?? null) : null);
  params.path = TRACKING_CONFIG_REL;

  let runFiles = null;
  let lastRun = null;
  try {
    runFiles = await cycleRunFiles();
  } catch (error) {
    errors.push(Object.assign({ scope: "cycle_runs" }, describeError(error)));
  }
  if (runFiles !== null && runFiles.length > 0) {
    const latest = runFiles[runFiles.length - 1];
    const report = await readOptionalText(CYCLE_RUNS_REL + "/" + latest);
    let doc = null;
    if (report.exists) {
      try {
        doc = JSON.parse(report.text);
      } catch {
        doc = null;
        errors.push({ scope: "cycle_runs", code: "cycle_report_bad_json", message: latest + " is not valid JSON" });
      }
    }
    lastRun = summarizeCycleRun(latest, doc);
  }

  const data = {
    generated_at: new Date().toISOString(),
    root: CYCLE_RUNS_REL.startsWith("scholar_graph/") ? "scholar_graph" : null,
    scheduler: {
      installed: false,
      note: SCHEDULER_NOTE,
      source: SCHEDULER_SOURCE
    },
    tracking: {
      source: "sg_tracking.py list --json",
      schema: payload !== null && typeof payload.schema === "string" ? payload.schema : null,
      state_sha256: payload !== null && typeof payload.state_sha256 === "string" ? payload.state_sha256 : null,
      now: payload !== null && typeof payload.now === "string" ? payload.now : null,
      timezone: payload !== null && typeof payload.timezone === "string" ? payload.timezone : params.timezone,
      mode: payload !== null && typeof payload.mode === "string" ? payload.mode : params.mode,
      interval_days: payload !== null && typeof payload.interval_days === "number" ? payload.interval_days : params.interval_days,
      interval_source: payload !== null && typeof payload.interval_source === "string" ? payload.interval_source : null,
      timeout_seconds: payload !== null && typeof payload.timeout_seconds === "number" ? payload.timeout_seconds : params.timeout_seconds,
      retry: payload !== null && payload.retry && typeof payload.retry === "object" ? payload.retry : params.retry,
      entries: due.entries,
      enabled: due.enabled,
      disabled: due.disabled,
      overdue: due.overdue,
      overdue_nodes: due.overdue_nodes,
      needs_attention: attention,
      next_due: due.next_due,
      next_due_node: due.next_due_node,
      by_type: countTrackingByType(entries)
    },
    tracking_state: {
      path: TRACKING_STATE_REL,
      exists: state.exists,
      generated_at: state.exists && state.text !== null ? readJsonField(state.text, "generated_at") : null,
      generated_by: state.exists && state.text !== null ? readJsonField(state.text, "generated_by") : null,
      entries: state.exists && state.text !== null ? readJsonField(state.text, "entries", true) : null,
      sha256: state.exists && state.text !== null ? createHash("sha256").update(state.text, "utf8").digest("hex") : null
    },
    params,
    cycle_runs: {
      path: CYCLE_RUNS_REL,
      exists: runFiles !== null,
      count: runFiles === null ? 0 : runFiles.length
    },
    last_run: lastRun,
    errors
  };
  const usable = payload !== null || state.exists || runFiles !== null;
  if (!usable) {
    return {
      status: 503,
      body: {
        ok: false,
        error: {
          code: "service_status_unavailable",
          message: "读不到 due 表、state/tracking.json 与 state/cycle_runs；按 errors 逐项排查后重试",
          status: 503
        }
      }
    };
  }
  return { status: 200, body: { ok: true, data } };
}

/** True when the named environment variable exists and is non-empty. */
function envPresent(name) {
  const value = process.env[name];
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Model routes are a human-owned file (config/model-routes.yaml). This route
 * reports values plus the *presence* of each api_key_env; the environment value
 * itself never enters the response, the logs, or a message string.
 */
async function buildModelRoutes() {
  const source = await readOptionalText(MODEL_ROUTES_REL);
  const warnings = [];
  if (!source.exists) {
    return {
      status: 200,
      body: {
        ok: true,
        data: {
          path: MODEL_ROUTES_REL,
          exists: false,
          version: null,
          routes: [],
          counts: { routes: 0, enabled: 0, missing_key: 0 },
          missing: [],
          warnings,
          note: "未找到 " + MODEL_ROUTES_REL + "：新建该文件后刷新页面即可（无需重启宿主）。"
        }
      }
    };
  }
  const flat = parseScalarYaml(source.text ?? "");
  for (const key of flat.keys()) {
    if (SECRET_FIELD_RE.test(key)) {
      warnings.push({
        code: "secret_field_ignored",
        path: key,
        message: "config/model-routes.yaml 含疑似密钥字段 " + key + "：本路由只认 api_key_env（环境变量名），该字段被忽略且永不返回内容。"
      });
    }
  }
  const names = [];
  for (const key of flat.keys()) {
    const match = /^routes\.([A-Za-z0-9_-]+)\./.exec(key);
    if (match !== null && !names.includes(match[1])) names.push(match[1]);
  }
  names.sort();
  const routes = names.map((name) => {
    const get = (field) => flat.get("routes." + name + "." + field);
    const provider = typeof get("provider") === "string" ? get("provider") : null;
    const model = typeof get("model") === "string" ? get("model") : null;
    const label = typeof get("label") === "string" ? get("label") : null;
    const enabled = get("enabled") === true;
    const rawEnv = get("api_key_env");
    const apiKeyEnv = typeof rawEnv === "string" && rawEnv.trim().length > 0 ? rawEnv.trim() : null;
    const hasKey = apiKeyEnv === null ? null : envPresent(apiKeyEnv);
    const status = apiKeyEnv === null ? "local" : (hasKey === true ? "ready" : "missing_key");
    const note = typeof get("note") === "string" ? get("note") : null;
    return { name, label, provider, model, enabled, api_key_env: apiKeyEnv, has_key: hasKey, status, note };
  });
  const missing = routes
    .filter((route) => route.has_key === false)
    .map((route) => ({
      route: route.name,
      api_key_env: route.api_key_env,
      message: "缺少环境变量 " + route.api_key_env + "：在 shell 里 export " + route.api_key_env + "=<你的 key> 后重启宿主（本路由只报告该变量是否存在，从不返回 key 内容）。"
    }));
  const version = typeof flat.get("version") === "string" ? flat.get("version") : null;
  return {
    status: 200,
    body: {
      ok: true,
      data: {
        path: MODEL_ROUTES_REL,
        exists: true,
        version,
        routes,
        counts: {
          routes: routes.length,
          enabled: routes.filter((route) => route.enabled === true).length,
          missing_key: missing.length
        },
        missing,
        warnings,
        note: "只读：只报告 api_key_env 的存在性（has_key），永不返回 key 内容；enabled=false 表示该路由未启用。"
      }
    }
  };
}

// ---------------------------------------------------------------------------
// B4 (SG4 , 2026-10-28) — the host half of manual graph editing.
//
// Six routes. Only two of them write, and only through a script that already owns
// CAS + lock + audit:
//   GET  /lookup?input=&kind=auto|author|paper   read-only preview (may hit network)
//   GET  /display-limits                          read-only
//   POST /display-limits {value, ...}              writes state/tracking.json   [WRITE_ROUTES]
//   POST /add-nodes {items:[...], dryRun}          writes records/ + reviews/   [WRITE_ROUTES]
//   POST /parse-list {name, text}                   pure parser, no network, no disk
//   GET  /local-file?path=&mode=list|read           whitelisted roots only
//
// Every child process runs a fixed script under SG_ROOT/scripts with an argv built
// here element by element: no request string is ever concatenated into a command
// line, and an identifier may not start with '-' so it can never become a flag.
// ---------------------------------------------------------------------------
const B4_SCRIPTS = Object.freeze({
  lookup: join(SG_ROOT, "scripts", "sg_lookup.py"),
  add_nodes: join(SG_ROOT, "scripts", "sg_addnodes.py"),
  limits: join(SG_ROOT, "scripts", "sg_limits.py")
});
const B4_TIMEOUT_MS = Object.freeze({ lookup: 30000, add_nodes: 120000, limits: 20000 });
const B4_MAX_BYTES = 4 * 1024 * 1024;
const B4_ENV = Object.freeze({ PYTHONDONTWRITEBYTECODE: "1" });
const LOOKUP_INPUT_MAX = 400;
const LOOKUP_MAX_REQUESTS = 12;
const LOOKUP_DEFAULT_REQUESTS = 4;
const LOOKUP_KINDS = Object.freeze(["auto", "author", "paper"]);
const ADD_NODES_MAX_ITEMS = 20;
const ADD_NODES_ITEM_MAX = 400;
const ADD_NODES_BODY_MAX_BYTES = 64 * 1024;
const ADD_NODE_KINDS = Object.freeze(["author", "paper"]);
const PARSE_LIST_NAME_MAX = 120;
const PARSE_LIST_MAX_CHARS = 200000;
const PARSE_LIST_MAX_ITEMS = 200;
const PARSE_LIST_BODY_MAX_BYTES = 512 * 1024;
const PER_AUTHOR_LIMIT_MIN = 1;
const PER_AUTHOR_LIMIT_MAX = 50;
const PER_AUTHOR_LIMIT_BODY_MAX_BYTES = 8 * 1024;
const LOCAL_FILE_MAX_BYTES = 1024 * 1024;
const LOCAL_FILE_LIST_MAX = 200;
const LOCAL_FILE_EXTS = Object.freeze([".txt", ".csv", ".tsv", ".md", ".json"]);
const WORKSPACE_ROOT = KB_ROOT;
// POST-only endpoints: reached through the POST branch of the handler, refused on GET.
const POST_ONLY_ROUTES = Object.freeze(["add-nodes", "parse-list"]);

let addNodesInFlight = false;

function resetB4State() {
  addNodesInFlight = false;
}

function scriptJson(text) {
  try {
    const doc = JSON.parse(text);
    return doc !== null && typeof doc === "object" ? doc : null;
  } catch {
    return null;
  }
}

/** Run one B4 script and turn a kill/overflow into a route-level failure. */
async function callB4(prefix, argv, opts) {
  const options = opts !== null && typeof opts === "object" ? opts : {};
  const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : B4_TIMEOUT_MS[prefix];
  const spawnImpl = typeof options.spawn === "function" ? options.spawn : spawnScript;
  let python;
  try {
    python = await resolvePython();
  } catch (error) {
    fail(prefix + "_python_missing", 503, describeError(error).message);
  }
  const run = await spawnImpl(python, [B4_SCRIPTS[prefix], ...argv], timeoutMs, B4_MAX_BYTES, B4_ENV);
  if (run.error) fail(prefix + "_spawn_failed", 500, String(run.error));
  if (run.overflow) fail(prefix + "_overflow", 502, "script output exceeded " + B4_MAX_BYTES + " bytes");
  if (run.signal) fail(prefix + "_timeout", 504, "script was killed after " + timeoutMs + " ms (" + String(run.signal) + ")");
  const data = scriptJson(run.stdout);
  if (data === null) fail(prefix + "_bad_output", 502, "script exited " + String(run.code) + " without a JSON report");
  return { code: run.code, data };
}

/** A script that reported {ok:false,error:{...}} becomes the same route error. */
function payloadFailure(data, fallbackCode, fallbackStatus) {
  const raw = data !== null && typeof data === "object" && data.error !== null && typeof data.error === "object" ? data.error : null;
  if (raw === null) return null;
  // 200..599: sg_lookup.py answers "unsupported_source" with status 200 + ok:false
  // (a supported request that the source cannot answer is data, not a failure).
  const status = Number.isInteger(raw.status) && raw.status >= 200 && raw.status <= 599
    ? raw.status
    : (typeof fallbackStatus === "number" ? fallbackStatus : 500);
  const error = Object.assign({}, raw, {
    code: typeof raw.code === "string" ? raw.code : (typeof fallbackCode === "string" ? fallbackCode : "script_failed"),
    message: typeof raw.message === "string" ? raw.message : "the script refused the request",
    status
  });
  return { status, body: { ok: false, error } };
}

function badOutput(prefix) {
  return { status: 502, body: { ok: false, error: { code: prefix + "_bad_output", message: "the script returned no usable report", status: 502 } } };
}

function queryOf(query) {
  return query !== null && typeof query === "object" && typeof query.get === "function" ? query : new URLSearchParams();
}

// -- GET /lookup ------------------------------------------------------------
/** Pre-flight for the add-nodes form: classify, de-duplicate against the tree, preview. */
async function buildLookup(query, opts) {
  const params = queryOf(query);
  const input = String(params.get("input") ?? "").trim();
  if (input.length === 0) return sendKbError(400, "missing_parameter", "pass input=<DOI|ORCID|author name|URL>");
  if (input.length > LOOKUP_INPUT_MAX) {
    return sendKbError(400, "bad_parameter", "input exceeds " + LOOKUP_INPUT_MAX + " characters");
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(input)) return sendKbError(400, "bad_parameter", "input contains control characters");
  const kind = (String(params.get("kind") ?? "auto").trim().toLowerCase() || "auto");
  if (!LOOKUP_KINDS.includes(kind)) {
    return sendKbError(400, "bad_parameter", "kind must be one of " + LOOKUP_KINDS.join("|"));
  }
  let maxRequests = LOOKUP_DEFAULT_REQUESTS;
  const rawRequests = String(params.get("maxRequests") ?? "").trim();
  if (rawRequests.length > 0) {
    if (!/^\d{1,2}$/.test(rawRequests)) {
      return sendKbError(400, "bad_parameter", "maxRequests must be an integer 1.." + LOOKUP_MAX_REQUESTS);
    }
    maxRequests = Number(rawRequests);
    if (maxRequests < 1 || maxRequests > LOOKUP_MAX_REQUESTS) {
      return sendKbError(400, "bad_parameter", "maxRequests must be 1.." + LOOKUP_MAX_REQUESTS);
    }
  }
  const called = await callB4("lookup", [
    "--sg-root", SG_ROOT,
    "--input", input,
    "--kind", kind,
    "--max-requests", String(maxRequests),
    "--json"
  ], opts);
  if (called.data.ok === true) return { status: 200, body: { ok: true, data: called.data.data } };
  return payloadFailure(called.data, "lookup_failed", 500) || badOutput("lookup");
}

// -- GET/POST /display-limits ----------------------------------------------
/** per_author_limit: how many recent works one tracked author contributes. */
async function buildDisplayLimits(query, opts) {
  const called = await callB4("limits", ["--sg-root", SG_ROOT, "show", "--json"], opts);
  if (called.data.ok === true) return { status: 200, body: { ok: true, data: called.data.data } };
  return payloadFailure(called.data, "limits_failed", 500) || badOutput("limits");
}

async function handleDisplayLimitsWrite(req, opts) {
  const body = await readJsonBody(req, PER_AUTHOR_LIMIT_BODY_MAX_BYTES);
  const value = body.value;
  if (!Number.isInteger(value)) {
    return sendKbError(400, "bad_request", "value must be an integer in " + PER_AUTHOR_LIMIT_MIN + ".." + PER_AUTHOR_LIMIT_MAX);
  }
  // Checked here as well as in sg_limits.py: the host answers with 422 before it spawns.
  if (value < PER_AUTHOR_LIMIT_MIN || value > PER_AUTHOR_LIMIT_MAX) {
    return sendKbError(422, "bad_request",
      "per_author_limit must stay in " + PER_AUTHOR_LIMIT_MIN + ".." + PER_AUTHOR_LIMIT_MAX + " (got " + String(value) + ")");
  }
  const actor = bodyString(body, "actor", 120, false) || "ui:/api/scholar-graph/display-limits";
  const reason = bodyString(body, "reason", 240, false);
  const expected = bodyString(body, "ifMatchSha256", 128, false);
  const argv = ["--sg-root", SG_ROOT, "set", "--value", String(value), "--actor", actor];
  if (reason.length > 0) argv.push("--reason", reason);
  if (expected.length > 0) argv.push("--if-match-sha256", expected);
  argv.push("--json");
  const called = await callB4("limits", argv, opts);
  if (called.data.ok === true) return { status: 200, body: { ok: true, data: called.data.data } };
  return payloadFailure(called.data, "limits_failed", 500) || badOutput("limits");
}

// -- POST /add-nodes --------------------------------------------------------
function parseAddNodeItems(body) {
  const raw = body.items;
  if (!Array.isArray(raw)) fail("bad_request", 400, "items must be an array of {kind, identifier}");
  if (raw.length === 0) fail("bad_request", 400, "items must contain at least one entry");
  if (raw.length > ADD_NODES_MAX_ITEMS) fail("bad_request", 400, "items exceeds " + ADD_NODES_MAX_ITEMS + " entries");
  const items = [];
  raw.forEach((entry, index) => {
    const where = "items[" + String(index) + "]";
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) fail("bad_request", 400, where + " must be an object");
    const kind = typeof entry.kind === "string" ? entry.kind.trim().toLowerCase() : "";
    if (!ADD_NODE_KINDS.includes(kind)) fail("bad_request", 400, where + ".kind must be one of " + ADD_NODE_KINDS.join("|"));
    if (typeof entry.identifier !== "string") fail("bad_request", 400, where + ".identifier must be a string");
    const identifier = entry.identifier.trim();
    if (identifier.length === 0) fail("bad_request", 400, where + ".identifier is empty");
    if (identifier.length > ADD_NODES_ITEM_MAX) {
      fail("bad_request", 400, where + ".identifier exceeds " + ADD_NODES_ITEM_MAX + " characters");
    }
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(identifier)) fail("bad_request", 400, where + ".identifier contains control characters");
    // The value travels as ONE argv element; refusing a leading '-' keeps it from
    // ever being read back as a flag by the child (e.g. "--apply").
    if (identifier.startsWith("-")) fail("bad_request", 400, where + ".identifier must not start with '-'");
    items.push({ kind, identifier });
  });
  return items;
}

/**
 * POST /add-nodes — the write half. dryRun defaults to TRUE: only an explicit
 * body.dryRun === false arms the write, so a client bug can never create records.
 */
async function handleAddNodes(req, opts) {
  const body = await readJsonBody(req, ADD_NODES_BODY_MAX_BYTES);
  const items = parseAddNodeItems(body);
  if (body.dryRun !== undefined && body.dryRun !== null && typeof body.dryRun !== "boolean") {
    fail("bad_request", 400, "dryRun must be a boolean");
  }
  const apply = body.dryRun === false;
  if (addNodesInFlight) {
    fail("add_nodes_busy", 429, "another add-nodes batch is still running; wait for it to finish");
  }
  addNodesInFlight = true;
  try {
    const argv = ["--sg-root", SG_ROOT];
    for (const item of items) argv.push("--item", item.kind + ":" + item.identifier);
    if (apply) argv.push("--apply");
    argv.push("--json");
    const called = await callB4("add_nodes", argv, opts);
    // Per-item failures are data, not a route failure: the report is the answer.
    if (called.data.ok === true || Array.isArray(called.data.items)) {
      return { status: 200, body: Object.assign({}, called.data, { ok: called.data.ok === true }) };
    }
    return payloadFailure(called.data, "add_nodes_failed", 500) || badOutput("add_nodes");
  } finally {
    addNodesInFlight = false;
  }
}

// -- POST /parse-list -------------------------------------------------------
const B4_ORCID_RE = /^(?:https?:\/\/orcid\.org\/)?(\d{4}-\d{4}-\d{4}-\d{3}[\dXx])$/;
// Same shape sg_add.py enforces ("10.x/y" only). sg_sources.doi_from_text returns
// any non-empty string, so the pattern — not that helper — decides "is a DOI".
const B4_DOI_RE = /^10\.\d{4,9}\/\S+$/;
const B4_DOI_PREFIX_RE = /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i;
const B4_SCHOLAR_HOSTS = Object.freeze(["scholar.google.", "google.com/citations", "scholar.googleusercontent."]);

function stripQuotes(text) {
  return text.trim().replace(/^["']+/, "").replace(/["']+$/, "").trim();
}

/** The DOI inside a candidate, or null. Mirrors sg_sources.doi_from_text + DOI_RE. */
function doiOf(text) {
  const bare = text.replace(B4_DOI_PREFIX_RE, "").trim().replace(/\.+$/, "");
  return B4_DOI_RE.test(bare) ? bare : null;
}

/**
 * Mirror of sg_lookup.classify(raw, "auto") for the whole-line case. Test
 * test_b4_host_routes.mjs pins it against the python function sample by sample,
 * so a drift shows up as a red assertion instead of a wrong kind in the UI.
 */
function classifyIdentifier(raw) {
  const text = String(raw === undefined || raw === null ? "" : raw).trim();
  if (text.length === 0) return { skip: "empty" };
  if (text.length > LOOKUP_INPUT_MAX) return { skip: "too_long" };
  const orcidMatch = B4_ORCID_RE.exec(text);
  if (orcidMatch !== null) return { kind: "author", identifier: orcidMatch[1].replace(/x$/, "X"), note: "orcid" };
  const doi = doiOf(text);
  if (doi !== null) return { kind: "paper", identifier: doi, note: "doi" };
  const lowered = text.toLowerCase();
  if (B4_SCHOLAR_HOSTS.some((host) => lowered.includes(host))) return { skip: "unsupported_source" };
  if (text.includes("://")) return { skip: "unsupported_source" };
  return { kind: "author", identifier: text, note: "name" };
}

/**
 * Pick the identifier out of one pasted line.
 *   * tab / ';' — an unambiguous column separator: first non-empty cell wins.
 *   * ',' — only a real column separator when another cell is an ORCID/DOI (that
 *     column is then the more informative one). Otherwise the line is ONE name,
 *     so "Sample, Dana" survives instead of degrading to "Sample".
 */
function parseListCandidate(line) {
  if (/[\t;]/.test(line)) {
    const cells = line.split(/[\t;]/).map(stripQuotes).filter((cell) => cell.length > 0);
    return cells.length > 0 ? cells[0] : "";
  }
  if (line.includes(",")) {
    const cells = line.split(",").map(stripQuotes).filter((cell) => cell.length > 0);
    const strong = cells.find((cell) => B4_ORCID_RE.test(cell) || doiOf(cell) !== null);
    if (strong !== undefined) return strong;
    return cells.join(", ");
  }
  return line;
}

/** POST /parse-list — read-only: splits a pasted list, classifies, never writes. */
async function handleParseList(req, opts) {
  const body = await readJsonBody(req, PARSE_LIST_BODY_MAX_BYTES);
  const name = bodyString(body, "name", PARSE_LIST_NAME_MAX, false);
  const text = body.text;
  if (typeof text !== "string" || text.trim().length === 0) {
    fail("bad_request", 400, "text is required (one entry per line, or CSV)");
  }
  if (text.length > PARSE_LIST_MAX_CHARS) fail("bad_request", 400, "text exceeds " + PARSE_LIST_MAX_CHARS + " characters");
  const items = [];
  const skipped = [];
  const seen = new Set();
  const counts = { lines: 0, items: 0, skipped: 0, author: 0, paper: 0, duplicates: 0 };
  for (const rawLine of text.split(/\r?\n/)) {
    if (rawLine.trim().length === 0) continue;
    counts.lines += 1;
    const candidate = parseListCandidate(rawLine);
    const classified = classifyIdentifier(candidate);
    if (classified.skip !== undefined) {
      skipped.push({ raw: candidate, reason: classified.skip });
      continue;
    }
    const key = classified.kind + ":" + classified.identifier;
    if (seen.has(key)) {
      counts.duplicates += 1;
      skipped.push({ raw: candidate, reason: "duplicate" });
      continue;
    }
    if (items.length >= PARSE_LIST_MAX_ITEMS) {
      skipped.push({ raw: candidate, reason: "limit" });
      continue;
    }
    seen.add(key);
    items.push({ kind: classified.kind, identifier: classified.identifier, raw: candidate });
    counts[classified.kind] += 1;
  }
  counts.items = items.length;
  counts.skipped = skipped.length;
  return {
    status: 200,
    body: {
      ok: true,
      data: {
        name,
        items,
        skipped,
        counts,
        limits: { max_items: PARSE_LIST_MAX_ITEMS, max_chars: PARSE_LIST_MAX_CHARS }
      }
    }
  };
}

// -- GET /local-file --------------------------------------------------------
/**
 * The roots a browser may read from. Absolute paths only, and the caller-supplied
 * value still has to survive realpath containment below (so '..' and a symlink
 * that points outside are both refused). SG_LOCAL_ROOTS is the offline-test hook.
 */
function localFileRoots() {
  const override = typeof process.env.SG_LOCAL_ROOTS === "string"
    ? process.env.SG_LOCAL_ROOTS.split(":").map((value) => value.trim()).filter((value) => value.startsWith("/"))
    : [];
  if (override.length > 0) return override;
  const home = homedir();
  return [WORKSPACE_ROOT, join(home, "Documents"), join(home, "Downloads"), join(home, "Desktop")];
}

async function resolveLocalPath(rawPath) {
  const declared = String(rawPath === undefined || rawPath === null ? "" : rawPath).trim();
  if (declared.length === 0) fail("bad_request", 400, "path is required");
  if (!declared.startsWith("/")) fail("bad_path", 400, "path must be absolute");
  if (declared.includes("\u0000")) fail("bad_path", 400, "NUL byte refused in path");
  if (declared.split("/").includes("..")) fail("bad_path", 400, "dot segment refused: " + declared);
  let real;
  try {
    real = await realpath(declared);
  } catch (error) {
    if (error && error.code === "ENOENT") fail("not_found", 404, declared + " does not exist");
    throw error;
  }
  const roots = localFileRoots();
  for (const root of roots) {
    let rootReal;
    try {
      rootReal = await realpath(root);
    } catch {
      continue; // an allow-listed root that does not exist grants nothing
    }
    if (real === rootReal || real.startsWith(rootReal + sep)) return real;
  }
  fail("bad_path", 403, "path is outside the allowed roots: " + roots.join(", "));
}

/** GET /local-file?path=&mode=list|read — a bounded read of a plain text file. */
async function buildLocalFile(query, opts) {
  const params = queryOf(query);
  const mode = (String(params.get("mode") ?? "list").trim().toLowerCase() || "list");
  if (mode !== "list" && mode !== "read") return sendKbError(400, "bad_parameter", "mode must be list|read");
  const real = await resolveLocalPath(params.get("path"));
  const info = await stat(real);
  if (mode === "list") {
    if (!info.isDirectory()) return sendKbError(400, "not_a_directory", "mode=list needs a directory; use mode=read for a file");
    const entries = (await readdir(real, { withFileTypes: true }))
      .map((entry) => ({
        name: entry.name,
        type: entry.isDirectory() ? "dir" : (entry.isFile() ? "file" : (entry.isSymbolicLink() ? "link" : "other"))
      }));
    entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : (a.type === "dir" ? -1 : 1)));
    const shown = entries.slice(0, LOCAL_FILE_LIST_MAX).map((entry) => Object.assign({}, entry, {
      ext: entry.type === "file" ? extname(entry.name).toLowerCase() : null
    }));
    return {
      status: 200,
      body: {
        ok: true,
        data: {
          mode: "list",
          path: real,
          entries: shown,
          truncated: entries.length > LOCAL_FILE_LIST_MAX,
          max_entries: LOCAL_FILE_LIST_MAX,
          read_exts: LOCAL_FILE_EXTS
        }
      }
    };
  }
  if (!info.isFile()) return sendKbError(400, "not_a_file", "mode=read needs a regular file");
  const ext = extname(real).toLowerCase();
  if (!LOCAL_FILE_EXTS.includes(ext)) {
    return sendKbError(415, "unsupported_file_type", "read is limited to " + LOCAL_FILE_EXTS.join(", "));
  }
  if (info.size > LOCAL_FILE_MAX_BYTES) {
    return sendKbError(413, "file_too_large", "file exceeds " + LOCAL_FILE_MAX_BYTES + " bytes");
  }
  const content = await readFile(real, "utf8");
  return {
    status: 200,
    body: { ok: true, data: { mode: "read", path: real, name: basename(real), ext, bytes: info.size, content } }
  };
}

const ENDPOINTS = Object.assign({
  summary: buildSummary,
  journals: buildJournals,
  graph: buildGraph,
  "kb-status": buildKbStatus,
  "kb-link": buildKbLink,
  record: buildRecord,
  tracking: buildTrackingRead,
  view: buildViewRead,
  "service-status": buildServiceStatus,
  "model-routes": buildModelRoutes,
  "journals-search": buildJournalsSearch,
  "record-body": buildRecordBody,
  proposals: buildProposalsView,
  // B4 reads (POST_ONLY_ROUTES holds the write-only ones: add-nodes, parse-list).
  lookup: buildLookup,
  "display-limits": buildDisplayLimits,
  "local-file": buildLocalFile
}, kbApi.endpoints);

function sendJson(res, status, body, method) {
  if (res.writableEnded) return;
  const text = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(text)
  });
  res.end(method === "HEAD" ? undefined : text);
}

function requestUrl(req) {
  const raw = typeof req.url === "string" && req.url.length > 0 ? req.url : "/";
  try {
    return new URL(raw, "http://127.0.0.1");
  } catch {
    return null;
  }
}

/* #K1 ingest route: offline tests drive these without a host (every child call is
   injectable, so no network, no real ingest, no disk write outside a fixture kb root). */
export const __ingestInternals = Object.freeze({
  INGEST_SCRIPT,
  INGEST_TIMEOUT_MS,
  INGEST_MAX_BYTES,
  INGEST_TAIL_CHARS,
  INGEST_PLAN_CHARS,
  INGEST_MODES,
  OA_INBOX_REL,
  PDF_INBOX_REL,
  PDF_MAGIC,
  ingestInFlight,
  resetIngestState,
  tailText,
  ingestFailure,
  parseJsonLoose,
  readPdfHead,
  resolveExistingPdf,
  pdfInsideRoot,
  spawnIngest,
  KB_SYNC_SCRIPT,
  KB_SYNC_TIMEOUT_MS,
  spawnKbSync,
  syncAfterIngest,
  runIngestChild,
  pickOaCandidate,
  linkOfPaper,
  linkStatusOf,
  linkSummary,
  handleIngestPaper,
  buildKbLink,
  runKbLinkRead,
  kbLinkArgs
});

/* Offline tests drive these without a host: no network, no child, no disk writes. */
export const __refreshInternals = Object.freeze({
  REFRESH_SCRIPT,
  REFRESH_TIMEOUT_MS,
  REFRESH_MIN_INTERVAL_MS,
  REFRESH_MAX_NODES,
  REFRESH_NODE_ID,
  refreshState,
  resetRefreshState,
  refreshGuard,
  refreshNodeIds,
  refreshArgv,
  refreshSummary,
  refreshFailure,
  refreshResult,
  drainBody,
  readRefreshBody,
  REFRESH_SCOPE_NODE_ID,
  nodeTypeOf,
  refreshScopeNode,
  handleRefreshTracking,
  PROPOSALS_REL,
  REVIEWS_REL,
  PROPOSALS_SCHEMA,
  PROPOSALS_LIMIT,
  PROPOSALS_LIMIT_MAX,
  PROPOSALS_DIFF_MAX,
  proposalsLimit,
  proposalsNodeArg,
  proposalValueText,
  proposalDiffText,
  proposalSources,
  readProposalFolder,
  listProposalSlugs,
  countReviewFiles,
  buildProposalsView
});

/* B4 offline hooks: every child spawn is injectable, so the route tests drive the
   real argv/validation logic without network access and without a real write. */
export const __b4Internals = Object.freeze({
  B4_SCRIPTS,
  B4_TIMEOUT_MS,
  B4_MAX_BYTES,
  B4_ENV,
  LOOKUP_INPUT_MAX,
  LOOKUP_MAX_REQUESTS,
  LOOKUP_DEFAULT_REQUESTS,
  LOOKUP_KINDS,
  ADD_NODES_MAX_ITEMS,
  ADD_NODES_ITEM_MAX,
  ADD_NODE_KINDS,
  PARSE_LIST_MAX_CHARS,
  PARSE_LIST_MAX_ITEMS,
  PER_AUTHOR_LIMIT_MIN,
  PER_AUTHOR_LIMIT_MAX,
  LOCAL_FILE_MAX_BYTES,
  LOCAL_FILE_LIST_MAX,
  LOCAL_FILE_EXTS,
  WORKSPACE_ROOT,
  POST_ONLY_ROUTES,
  addNodesBusy: () => addNodesInFlight,
  resetB4State,
  scriptJson,
  callB4,
  payloadFailure,
  buildLookup,
  buildDisplayLimits,
  handleDisplayLimitsWrite,
  parseAddNodeItems,
  handleAddNodes,
  classifyIdentifier,
  doiOf,
  parseListCandidate,
  handleParseList,
  localFileRoots,
  resolveLocalPath,
  buildLocalFile
});

export async function handler(req, res) {
  const method = typeof req.method === "string" ? req.method.toUpperCase() : "GET";
  try {
    if (method !== "GET" && method !== "HEAD" && method !== "POST") {
      res.setHeader("allow", "GET, HEAD, POST");
      sendJson(res, 405, { ok: false, error: { code: "method_not_allowed", message: "use GET, HEAD or POST" } }, method);
      return;
    }
    const url = requestUrl(req);
    const pathname = url === null ? null : url.pathname;
    if (pathname === null) {
      sendJson(res, 400, { ok: false, error: { code: "bad_url", message: "unparsable request URL" } }, method);
      return;
    }
    if (pathname !== ROUTE_PREFIX && !pathname.startsWith(ROUTE_PREFIX + "/")) {
      sendJson(res, 404, { ok: false, error: { code: "not_found", message: "outside " + ROUTE_PREFIX } }, method);
      return;
    }
    const rest = pathname.slice(ROUTE_PREFIX.length).replace(/^\/+/, "").replace(/\/+$/, "");
    if (method === "POST") {
      /* Knowledge-base writes: only the two that already delegate to a CAS+audit
         script (accept_review.py / build_index.py). */
      if (Object.prototype.hasOwnProperty.call(kbApi.write, rest)) {
        const body = await readJsonBody(req, 256 * 1024);
        const written = await kbApi.write[rest](body);
        sendJson(res, written.status, written.body, method);
        return;
      }
      /* B4: parse-list is a pure parser (no network, no disk). It has to be answered
         before the write-route gate, which would otherwise refuse an unknown POST. */
      if (rest === "parse-list") {
        const parsed = await handleParseList(req, null);
        sendJson(res, parsed.status, parsed.body, method);
        return;
      }
      if (!WRITE_ROUTES.includes(rest)) {
        if (typeof ENDPOINTS[rest] === "function") {
          res.setHeader("allow", "GET, HEAD");
          sendJson(res, 405, {
            ok: false,
            error: { code: "method_not_allowed", message: "POST is served only on " + WRITE_ROUTES.join(", ") }
          }, method);
          return;
        }
        sendJson(res, 404, {
          ok: false,
          error: { code: "unknown_endpoint", message: "unknown write endpoint " + JSON.stringify(rest) }
        }, method);
        return;
      }
      /* #K1: an ingest can take up to 300 s — it must not hold the CAS write chain hostage. */
      if (rest === "ingest-paper") {
        const ingested = await handleIngestPaper(req, null);
        sendJson(res, ingested.status, ingested.body, method);
        return;
      }
      /* #3: the refresh can take up to 120 s — it must not hold the CAS write chain hostage. */
      if (rest === "refresh-tracking") {
        const refreshed = await handleRefreshTracking(req, null);
        sendJson(res, refreshed.status, refreshed.body, method);
        return;
      }
      /* B4: a 20-item add-nodes batch can run 120 s and display-limits locks the state
         file — neither may hold the CAS write chain hostage. */
      if (rest === "add-nodes") {
        const added = await handleAddNodes(req, null);
        sendJson(res, added.status, added.body, method);
        return;
      }
      if (rest === "display-limits") {
        const limits = await handleDisplayLimitsWrite(req, null);
        sendJson(res, limits.status, limits.body, method);
        return;
      }
      const written = await serializeWrite(() => handleWrite(rest, req));
      sendJson(res, written.status, written.body, method);
      return;
    }
    /* B4: the two POST-only endpoints answer a GET with 405 + Allow: POST. */
    if (POST_ONLY_ROUTES.includes(rest)) {
      res.setHeader("allow", "POST");
      sendJson(res, 405, {
        ok: false,
        error: { code: "method_not_allowed", message: "use POST on " + rest }
      }, method);
      return;
    }
    const endpoint = ENDPOINTS[rest];
    if (typeof endpoint !== "function") {
      sendJson(res, 404, {
        ok: false,
        error: {
          code: "unknown_endpoint",
          message: "unknown endpoint " + JSON.stringify(rest) + "; available: " + Object.keys(ENDPOINTS).join(", ")
            + " (POST only: " + POST_ONLY_ROUTES.join(", ") + ")"
        }
      }, method);
      return;
    }
    const built = await endpoint(url.searchParams);
    if (built && typeof built.status === "number" && built.body !== undefined) {
      sendJson(res, built.status, built.body, method);
      return;
    }
    sendJson(res, 200, built, method);
  } catch (error) {
    const described = describeError(error);
    try {
      sendJson(res, described.status, { ok: false, error: described }, method);
    } catch {
      if (!res.writableEnded) res.destroy();
    }
  }
}

export function apply(ctx) {
  ctx.effect(
    () => ctx.webServer.register({ kind: "prefix", path: ROUTE_PREFIX, handler }),
    "scholar-graph: read routes (incl. kb-link, lookup, display-limits, local-file) + CAS-checked write channel (record|tracking|view|record-body|journals) + bounded refresh-tracking (#3) + bounded ingest-paper (#K1) + B4 add-nodes/display-limits writes + parse-list parser"
  );
}
