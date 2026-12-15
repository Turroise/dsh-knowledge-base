/**
 * Knowledge Base — standalone app (no DSH shell).
 *
 * The page is intentionally a single ES module: it is served by the plugin's
 * loopback listener and consumes the same /api/scholar-graph JSON endpoints the
 * in-DSH tabs use. Writes are limited to the same two routes (review verdict and
 * settings); everything else is a read view or delegates to the existing CLI.
 */
import { initGraphTab } from "./graph.js";

const API = "/api/scholar-graph";
const TABS = [
  { id: "overview", label: "概览" },
  { id: "review", label: "审阅队列" },
  { id: "literature", label: "文献库" },
  { id: "compare", label: "原文对照" },
  { id: "inbox", label: "入库管理" },
  { id: "diagnostics", label: "体检" },
  { id: "graph", label: "追踪节点图" }
];

const state = {
  tab: tabFromHash(),
  nonce: 0,
  overview: null,
  config: null,
  review: { rows: [], query: "", status: "all", selected: null, item: null, loading: false },
  literature: { rows: [], query: "", filter: "all", selected: null },
  inbox: null,
  compare: { citekey: null, data: null },
  diagnostics: { validate: null, doctor: null, running: null },
  drawer: null,
  graph: null
};

const main = document.getElementById("main");
const tabsEl = document.getElementById("tabs");
const toastEl = document.getElementById("toast");
const refreshButton = document.getElementById("refreshButton");
const drawerHost = document.getElementById("drawerHost");

/* ------------------------------------------------------------------ */
/* tiny DOM + formatting helpers                                       */
/* ------------------------------------------------------------------ */

function h(tag, attrs, ...children) {
  const node = document.createElement(tag);
  applyAttrs(node, attrs);
  appendChildren(node, children);
  return node;
}

function applyAttrs(node, attrs) {
  if (!attrs) return;
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "html") node.innerHTML = value;
    else if (key === "dataset" && typeof value === "object") Object.assign(node.dataset, value);
    else if (key === "style" && typeof value === "object") Object.assign(node.style, value);
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value === true) node.setAttribute(key, "");
    else node.setAttribute(key, String(value));
  }
}

function appendChildren(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) appendChildren(node, child);
    else if (child instanceof Node) node.appendChild(child);
    else node.appendChild(document.createTextNode(String(child)));
  }
}

function svgIcon(kind) {
  const paths = {
    search: "M8.5 3a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11Zm4 9.5L16 16",
    chevron: "M5 8l3 3 3-3",
    arrow: "M4 10h12m-5-5 5 5-5 5",
    close: "M5 5l10 10M15 5 5 15",
    refresh: "M16.2 8.1a6.4 6.4 0 1 0 .3 3.3M16.2 3.8v4.7h-4.7"
  };
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", paths[kind] || paths.arrow);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.4");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.appendChild(path);
  return svg;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeHref(value) {
  const raw = String(value ?? "").trim();
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.startsWith("#")) return raw;
  return null;
}

function formatNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString("zh-CN") : "—";
}

function formatDate(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "—";
  const m = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : raw;
}

function formatDateTime(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "—";
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw;
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatBytes(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function pathLeaf(path) {
  const raw = String(path ?? "");
  return raw.split("/").filter(Boolean).pop() || raw;
}

function truncate(value, max = 90) {
  const raw = String(value ?? "");
  return raw.length > max ? `${raw.slice(0, max - 1)}…` : raw;
}

function tabFromHash() {
  const id = location.hash.replace(/^#/, "");
  return TABS.some((tab) => tab.id === id) ? id : "overview";
}

function chip(text, tone = "", extra = "") {
  return h("span", { class: `chip ${tone} ${extra}`.trim() }, text);
}

function statusChip(status) {
  const map = {
    ingested: ["已入库完整流程", "green"],
    partial: ["部分阶段", "amber"],
    unseen: ["账本未记录", "red"],
    progress: ["进行中", "blue"]
  };
  const [label, tone] = map[status] || [status || "未知", ""];
  return chip(label, tone);
}

function verdictChip(verdict) {
  const map = {
    accept: ["已接受", "green"],
    accept_with_edit: ["已接受（已改）", "green"],
    reject: ["已拒绝", "red"]
  };
  const [label, tone] = map[verdict] || ["待裁决", "amber"];
  return chip(label, tone);
}

function iconButton(label, icon, onClick, title) {
  return h("button", { class: "button small", type: "button", title: title || label, onclick: onClick },
    icon ? svgIcon(icon) : null, h("span", null, label));
}

function fieldInput(placeholder, value, onInput, attrs = {}) {
  return h("label", { class: "field" },
    svgIcon("search"),
    h("input", { type: "search", placeholder, value: value || "", oninput: onInput, ...attrs })
  );
}

/* ------------------------------------------------------------------ */
/* markdown (small, safe subset; no raw HTML passes through)           */
/* ------------------------------------------------------------------ */

function inlineMarkdown(source) {
  let text = escapeHtml(source);
  const stash = [];
  const keep = (html) => {
    const token = `\u0000${stash.length}\u0000`;
    stash.push(html);
    return token;
  };
  text = text.replace(/`([^`]+)`/g, (_, code) => keep(`<code>${code}</code>`));
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>");
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, href) => {
    const url = safeHref(href.replaceAll("&amp;", "&"));
    return url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label;
  });
  return text.replace(/\u0000(\d+)\u0000/g, (_, index) => stash[Number(index)]);
}

function renderMarkdown(source) {
  const lines = String(source ?? "").replaceAll("\r\n", "\n").split("\n");
  const out = [];
  let paragraph = [];
  let list = null;
  let table = null;
  let code = null;
  let codeLines = [];

  const flushParagraph = () => {
    if (paragraph.length > 0) {
      out.push(`<p>${paragraph.map(inlineMarkdown).join("<br>")}</p>`);
      paragraph = [];
    }
  };
  const flushList = () => {
    if (list) {
      out.push(`<${list.tag}>${list.items.map((item) => `<li>${inlineMarkdown(item)}</li>`).join("")}</${list.tag}>`);
      list = null;
    }
  };
  const flushTable = () => {
    if (!table) return;
    const [head, ...rows] = table;
    const body = rows.filter((row) => row.some((cell) => cell.trim() !== ""));
    out.push(`<table><thead><tr>${head.map((cell) => `<th>${inlineMarkdown(cell.trim())}</th>`).join("")}</tr></thead><tbody>${body.map((row) => `<tr>${row.map((cell) => `<td>${inlineMarkdown(cell.trim())}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
    table = null;
  };
  const flushAll = () => { flushParagraph(); flushList(); flushTable(); };

  for (const line of lines) {
    if (code !== null) {
      if (/^\s*```/.test(line)) {
        out.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
        code = null;
        codeLines = [];
      } else {
        codeLines.push(line);
      }
      continue;
    }
    if (/^\s*```/.test(line)) {
      flushAll();
      code = "```";
      codeLines = [];
      continue;
    }
    if (/^\s*$/.test(line)) {
      flushAll();
      continue;
    }
    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      flushAll();
      const level = Math.min(4, heading[1].length);
      out.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`);
      continue;
    }
    if (/^\s*(?:---|\*\*\*|___)\s*$/.test(line)) {
      flushAll();
      out.push("<hr>");
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      flushAll();
      out.push(`<blockquote>${inlineMarkdown(line.replace(/^\s*>\s?/, ""))}</blockquote>`);
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      flushParagraph(); flushTable();
      if (!list || list.tag !== "ul") { flushList(); list = { tag: "ul", items: [] }; }
      list.items.push(line.replace(/^\s*[-*+]\s+/, ""));
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      flushParagraph(); flushTable();
      if (!list || list.tag !== "ol") { flushList(); list = { tag: "ol", items: [] }; }
      list.items.push(line.replace(/^\s*\d+[.)]\s+/, ""));
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      flushParagraph(); flushList();
      const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
      if (cells.every((cell) => /^:?-{2,}:?$/.test(cell))) continue;
      if (table === null) table = [];
      table.push(cells);
      continue;
    }
    flushList(); flushTable();
    paragraph.push(line);
  }
  if (code !== null) out.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
  flushAll();
  return out.join("\n");
}

/* ------------------------------------------------------------------ */
/* API + shell                                                         */
/* ------------------------------------------------------------------ */

class ApiError extends Error {
  constructor(message, code, status) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
}

async function api(path, options = {}) {
  const init = { method: options.method || "GET", headers: { accept: "application/json" }, cache: "no-store" };
  if (options.body !== undefined) {
    init.method = "POST";
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }
  const controller = new AbortController();
  init.signal = controller.signal;
  const timer = setTimeout(() => controller.abort(), options.timeout || 120000);
  try {
    const response = await fetch(`${API}/${path}`, init);
    const text = await response.text();
    let payload;
    try { payload = JSON.parse(text); } catch { throw new ApiError(`返回不是 JSON（HTTP ${response.status}）`, "bad_json", response.status); }
    if (payload === null || typeof payload !== "object" || payload.ok !== true) {
      const error = payload && payload.error ? payload.error : {};
      throw new ApiError(error.message || `请求失败（HTTP ${response.status}）`, error.code || "error", response.status);
    }
    return payload.data !== undefined ? payload.data : payload;
  } catch (error) {
    if (error.name === "AbortError") throw new ApiError(`请求超时（${Math.round((options.timeout || 120000) / 1000)}s）`, "timeout", 0);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

let toastTimer = null;
function toast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.className = `toast is-on${isError ? " is-error" : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.className = "toast"; }, isError ? 5200 : 2800);
}

function go(tab, options = {}) {
  const next = TABS.some((item) => item.id === tab) ? tab : "overview";
  if (state.tab !== next || options.force === true) {
    state.tab = next;
    if (location.hash !== `#${next}`) history.replaceState(null, "", `#${next}`);
    renderTabs();
    if (next === "review" && options.reviewPath) state.review.selected = options.reviewPath;
    if (next === "literature" && options.citekey) state.literature.selected = options.citekey;
    void renderCurrent();
  }
}

function renderTabs() {
  tabsEl.replaceChildren(...TABS.map((tab) => {
    const count = tab.id === "review" && state.overview ? state.overview.counts?.pendingReviews : null;
    return h("button", {
      class: `tab${state.tab === tab.id ? " is-active" : ""}`,
      type: "button",
      "data-tab": tab.id,
      onclick: () => go(tab.id)
    }, tab.label, count !== null && count !== undefined ? h("span", { class: "tabCount" }, String(count)) : null);
  }));
}

function pageHead(eyebrow, title, subtitle, stamp) {
  return h("div", { class: "pageHead" },
    h("div", { class: "grow" },
      h("div", { class: "eyebrow" }, eyebrow),
      h("h1", { class: "pageTitle" }, title),
      subtitle ? h("p", { class: "pageSub" }, subtitle) : null
    ),
    stamp ? h("div", { class: "headStamp" }, stamp) : null
  );
}

function loadingBlock(label = "正在读取…") {
  return h("div", { class: "loading" }, label);
}

function errorBlock(error, retry) {
  return h("div", { class: "errorBox" },
    h("strong", null, "读取失败"),
    h("div", null, error instanceof Error ? error.message : String(error)),
    h("div", { style: { marginTop: "8px" } }, h("button", { class: "button small", type: "button", onclick: retry }, "重试"))
  );
}

async function renderCurrent() {
  const nonce = ++state.nonce;
  main.replaceChildren(loadingBlock());
  try {
    if (state.tab === "overview") await renderOverview(nonce);
    else if (state.tab === "review") await renderReview(nonce);
    else if (state.tab === "literature") await renderLiterature(nonce);
    else if (state.tab === "compare") await renderCompare(nonce);
    else if (state.tab === "inbox") await renderInbox(nonce);
    else if (state.tab === "diagnostics") await renderDiagnostics(nonce);
    else if (state.tab === "graph") await renderGraph(nonce);
  } catch (error) {
    if (nonce !== state.nonce) return;
    main.replaceChildren(h("div", { class: "page" }, errorBlock(error, () => { void renderCurrent(); })));
  }
}

/* ------------------------------------------------------------------ */
/* overview                                                            */
/* ------------------------------------------------------------------ */

async function renderOverview(nonce) {
  const [overview, config] = await Promise.all([api("kb-overview"), api("kb-config")]);
  if (nonce !== state.nonce) return;
  state.overview = overview;
  state.config = config;
  const c = overview.counts || {};
  renderTabs();

  const cards = [
    ["论文（元数据）", c.papers, "10_literature/summaries", ""],
    ["文献摘要", c.summaries, "缺小节见文献库", ""],
    ["深度阅读", c.deepReadings, "deep_reading 条目", ""],
    ["待裁决", c.pendingReviews, `记录共 ${formatNumber(c.totalReviews)} 条`, c.pendingReviews ? "amber" : ""],
    ["入箱 PDF", c.inboxPdfs, `未入账 ${formatNumber(c.inboxNotIngested)} 个`, c.inboxNotIngested ? "amber" : ""],
    ["图谱节点", c.graphNodes, `边 ${formatNumber(c.graphEdges)}`, ""]
  ];

  const statGrid = h("div", { class: "statGrid" }, cards.map(([label, value, note, tone]) =>
    h("div", { class: `statCard${label === "待裁决" && (value || 0) === 0 ? " is-accent" : ""}` },
      h("div", { class: "statLabel" }, label, h("span", { class: "dot" })),
      h("div", { class: "statNumber" }, formatNumber(value)),
      h("div", { class: "statNote" }, tone === "amber" ? h("span", { class: "warn" }, note) : note)
    )
  ));

  const recentRows = (overview.recent || []).slice(0, 9);
  const recentPanel = h("section", { class: "panel" },
    h("div", { class: "panelHead" },
      h("h2", { class: "panelTitle" }, "最近裁决"),
      h("span", { class: "panelHint" }, `${recentRows.length} / ${formatNumber(c.totalReviews)} 条`)
    ),
    h("div", { class: "panelBody flush" },
      recentRows.length === 0 ? emptyBlock("还没有裁决记录", "复核队列里出现记录后，这里会显示最近的人工裁决。") : h("table", { class: "recentTable" },
        h("tbody", null, recentRows.map((row) => h("tr", {
          onclick: () => go("review", { force: true, reviewPath: row.path })
        },
          h("td", { class: "verdict" }, verdictChip(row.verdict)),
          h("td", null,
            h("div", { class: "recentTitle" }, displayReviewTitle(row.title)),
            h("div", { class: "recentTarget" }, row.path)
          ),
          h("td", { class: "date" }, formatDate(row.updated))
        )))
      )
    )
  );

  const queuePanel = h("section", { class: "panel" },
    h("div", { class: "panelHead" },
      h("h2", { class: "panelTitle" }, "待裁决队列"),
      h("button", { class: "button small", type: "button", onclick: () => go("review") }, "去审阅")
    ),
    h("div", { class: "panelBody" },
      h("div", { class: "queueLine" },
        h("div", null,
          h("div", { class: "queueTitle" }, c.pendingReviews ? `${formatNumber(c.pendingReviews)} 条等待裁决` : "所有条目都已裁决"),
          h("div", { class: "queueSub" }, c.pendingReviews ? "人工签字后写回 reviewed_by；AI 生成内容不会自己变成已复核。" : `共 ${formatNumber(c.totalReviews)} 条记录，最近的人工裁决保留在右侧。`)
        ),
        h("button", { class: "button small", type: "button", onclick: () => go("review") }, c.pendingReviews ? "处理" : "查看")
      )
    )
  );

  const facts = h("section", { class: "panel" },
    h("div", { class: "panelHead" }, h("h2", { class: "panelTitle" }, "系统状态")),
    h("div", { class: "panelBody" },
      h("dl", { class: "sideFacts" },
        h("dt", null, "知识库根"),
        h("dd", null, h("code", null, config.kbRoot || "—")),
        h("dt", null, "页面端口"),
        h("dd", null, h("span", { id: "factPort" }, "读取中…")),
        h("dt", null, "图谱快照"),
        h("dd", null, config.paths?.summaries ? h("span", null, `${formatNumber(c.graphNodes)} 节点 · ${formatNumber(c.graphEdges)} 边`) : "—"),
        h("dt", null, "期刊名单"),
        h("dd", null, h("code", null, config.paths?.journals || "config/journals_highlight.md")),
        h("dt", null, "设置真源"),
        h("dd", null, h("code", null, config.settingsPath || "~/.dsh/storages/knowledge-base/config.json"))
      ),
      h("div", { class: "quickActions" },
        h("button", { class: "button small", type: "button", onclick: () => go("review") }, "审阅队列"),
        h("button", { class: "button small", type: "button", onclick: () => go("literature") }, "文献库"),
        h("button", { class: "button small", type: "button", onclick: () => go("diagnostics") }, "运行体检")
      )
    )
  );

  const page = h("div", { class: "page" },
    pageHead("LOCAL KNOWLEDGE BASE", "知识库", "本地科研知识库的独立管理台；所有读数来自 records / 台账 / 图谱快照，写操作仍走既有 CAS + 审计脚本。",
      h("div", null, h("strong", null, "READING"), `${formatNumber(c.papers)} papers · ${formatNumber(c.totalReviews)} reviews`)),
    statGrid,
    h("div", { class: "overviewGrid" },
      h("div", { class: "stack" }, queuePanel, recentPanel),
      h("div", { class: "stack" }, facts)
    )
  );
  main.replaceChildren(page);
  void loadStandaloneStatus(document.getElementById("factPort"));
}

function emptyBlock(title, text) {
  return h("div", { class: "empty" }, h("div", null, h("strong", null, title), h("p", null, text)));
}

function displayReviewTitle(title) {
  return String(title || "未命名复核记录").replace(/^待裁决[：:]\s*/, "");
}

async function loadStandaloneStatus(target) {
  if (!target) return;
  try {
    const data = await api("kb-standalone", { timeout: 5000 });
    target.textContent = data.running ? `127.0.0.1:${data.port} · 独立` : "未启动";
  } catch {
    target.textContent = "状态未知";
  }
}

/* ------------------------------------------------------------------ */
/* review                                                              */
/* ------------------------------------------------------------------ */

async function renderReview(nonce) {
  const data = await api("kb-review-queue");
  if (nonce !== state.nonce) return;
  state.review.rows = data.rows || [];
  const counts = data.counts || {};
  const page = h("div", { class: "page" },
    pageHead("HUMAN REVIEW", "审阅队列", "AI 生成内容先进入这里；裁决写回 reviewed_by。复核签字 ≠ 生命周期推进：needs_review 保持未推进（AI 稿），不会因签字自动改 status；两轴分开显示。",
      h("div", null, h("strong", null, "QUEUE"), `${formatNumber(counts.total)} 条 · 待裁决 ${formatNumber(counts.pending)}`))
  );
  const layout = h("div", { class: "reviewLayout" });
  page.appendChild(layout);

  const listPanel = h("section", { class: "panel reviewListPanel" },
    h("div", { class: "reviewListHead" },
      h("div", { style: { display: "flex", gap: "8px", alignItems: "center", marginBottom: "8px" }, class: "chips" },
        h("span", { class: "chip" }, `全部 ${formatNumber(counts.total)}`),
        h("span", { class: "chip amber" }, `待裁决 ${formatNumber(counts.pending)}`),
        h("span", { class: "chip" }, `已裁决 ${formatNumber(counts.resolved)}`)
      ),
      fieldInput("搜索标题 / citekey / 记录名", state.review.query, (event) => {
        state.review.query = event.target.value;
        renderReviewRows();
      })
    ),
    h("div", { class: "segmented", style: { margin: "8px 12px 10px" } },
      [["all", "全部"], ["pending", "待裁决"], ["resolved", "已裁决"]].map(([id, label]) =>
        h("button", { type: "button", class: state.review.status === id ? "is-active" : "", onclick: () => { state.review.status = id; renderReviewRows(); } }, label))
    ),
    h("div", { class: "reviewRows", id: "reviewRows" })
  );

  const detailPanel = h("section", { class: "panel reviewDetailPanel", id: "reviewDetail" });
  layout.append(listPanel, detailPanel);
  main.replaceChildren(page);
  renderReviewRows();

  if (state.review.selected === null && state.review.rows.length > 0) state.review.selected = state.review.rows[0].path;
  if (state.review.selected) await selectReview(state.review.selected, nonce);
  else detailPanel.replaceChildren(emptyBlock("没有可审阅的记录", "当知识库产生新的复核记录时，它会出现在左侧。"));

  function filteredRows() {
    const query = state.review.query.trim().toLowerCase();
    return state.review.rows.filter((row) => {
      if (state.review.status === "pending" && row.pending !== true) return false;
      if (state.review.status === "resolved" && row.pending === true) return false;
      if (!query) return true;
      return String(row.searchText || `${row.title} ${row.target} ${row.paperTitle}`).toLowerCase().includes(query);
    });
  }

  function renderReviewRows() {
    const rowsEl = document.getElementById("reviewRows");
    if (!rowsEl) return;
    const rows = filteredRows();
    if (rows.length === 0) {
      rowsEl.replaceChildren(emptyBlock("没有匹配的记录", "换一个关键词，或把筛选切回全部。"));
      return;
    }
    rowsEl.replaceChildren(...rows.map((row) => h("button", {
      class: `reviewRow${state.review.selected === row.path ? " is-selected" : ""}`,
      type: "button",
      onclick: () => { state.review.selected = row.path; renderReviewRows(); void selectReview(row.path); }
    },
      h("span", { class: "reviewRowTitle" }, displayReviewTitle(row.paperTitle || row.title)),
      h("span", { class: "reviewRowMeta" },
        verdictChip(row.verdict),
        h("span", { class: "path" }, truncate(row.target || row.recordFileName, 42)),
        h("span", null, formatDate(row.updated))
      )
    )));
  }

  async function selectReview(path, token = state.nonce) {
    if (!path) return;
    const detail = document.getElementById("reviewDetail");
    if (detail) detail.replaceChildren(loadingBlock("读取复核记录…"));
    try {
      const item = await api(`kb-review-item?path=${encodeURIComponent(path)}`);
      if (token !== state.nonce || state.review.selected !== path) return;
      state.review.item = item;
      renderReviewDetail(item);
    } catch (error) {
      if (detail) detail.replaceChildren(errorBlock(error, () => { void selectReview(path); }));
    }
  }

  function renderReviewDetail(item) {
    const detail = document.getElementById("reviewDetail");
    if (!detail) return;
    const record = item.record || {};
    const fm = record.frontmatter || {};
    const target = item.target;
    const title = target?.frontmatter?.title || displayReviewTitle(fm.title || pathLeaf(record.path));
    const reasonInput = h("input", { class: "input", type: "text", placeholder: "接受（已改）时必填：写明改了哪里", "aria-label": "裁决理由" });
    const bar = h("div", { class: "verdictBar" },
      h("button", { class: "button small primary", type: "button", onclick: () => runVerdict(record.path, "accept", "") }, "接受"),
      h("button", { class: "button small", type: "button", onclick: () => runVerdict(record.path, "accept_with_edit", reasonInput.value) }, "接受（已改）"),
      h("button", { class: "button small danger", type: "button", onclick: () => runVerdict(record.path, "reject", reasonInput.value) }, "拒绝"),
      h("div", { class: "reason" }, reasonInput),
      h("button", { class: "button small ghost", type: "button", onclick: () => { state.review.selected = null; void renderCurrent(); } }, "重新读取")
    );

    const meta = h("div", { class: "detailMeta" },
      verdictChip(fm.verdict),
      chip(fm.pending === true || fm.status === "pending" ? "待裁决" : "已裁决", fm.pending === true || fm.status === "pending" ? "amber" : "green"),
      h("span", { class: "mono", style: { maxWidth: "52%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, title: record.path }, record.path),
      h("span", null, "·"),
      h("span", null, formatDate(fm.updated || fm.created))
    );

    const head = h("div", { class: "reviewDetailHead" },
      h("h2", { class: "detailTitle" }, title),
      meta,
      h("div", { class: "chips", style: { marginTop: "8px" } },
        chip(`target ${fm.target || "—"}`, "blue"),
        chip(`发起：${fm.raised_by === "script" ? "脚本" : (fm.raised_by || "—")}`, ""),
        target ? chip(`目标条目 ${target.path}`, "") : null
      )
    );

    const body = h("div", { class: "reviewBody" },
      target ? h("section", { class: "drawerSection" },
        h("h3", null, "目标条目正文"),
        h("div", { class: "markdown", html: renderMarkdown(target.body || "") })
      ) : null,
      h("section", { class: "drawerSection" },
        h("h3", null, "复核记录正文"),
        h("div", { class: "markdown", html: renderMarkdown(record.body || "") })
      )
    );

    detail.replaceChildren(head, bar, body);

    async function runVerdict(path, verdict, reason) {
      if (verdict === "accept_with_edit" && String(reason).trim() === "") {
        toast("接受（已改）必须写明改了哪里", true);
        reasonInput.focus();
        return;
      }
      try {
        const result = await api("kb-verdict", { method: "POST", body: { records: [path], verdict, reason: String(reason || "").trim() }, timeout: 180000 });
        if (result.rc !== 0) throw new Error(result.stderr || `accept_review.py rc=${result.rc}`);
        toast(`已写入裁决：${verdict}`);
        state.review.item = null;
        const queue = await api("kb-review-queue");
        state.review.rows = queue.rows || [];
        state.overview = null;
        await renderReview(++state.nonce);
      } catch (error) {
        toast(error.message || "裁决失败", true);
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* literature                                                          */
/* ------------------------------------------------------------------ */

/* R20-C3a2（S1）：独立版生命周期文案与 DSH 侧保持一致 —— needs_review 不再译作「待审阅」。 */
const STANDALONE_LIFECYCLE_LABELS = { needs_review: "未推进（AI 稿）", accepted: "已接受", rejected: "已拒绝", superseded: "已取代" };
const STANDALONE_LIFECYCLE_HINT = "生命周期 ≠ 复核签字：needs_review（未推进（AI 稿））表示 AI 稿尚未被人工推进，不代表无人签字；复核轴看「复核（签字）」列/抽屉中的已签字标记。复核签字不会自动推进生命周期 status。";
function standaloneLifecycleLabel(row) {
  const source = row && typeof row === "object" ? row : {};
  const status = String(source.summaryStatus || source.status || "").trim();
  if (status === "needs_review") return STANDALONE_LIFECYCLE_LABELS.needs_review;
  const raw = String((source.statusDetail && source.statusDetail.label) || source.statusLabel || "").trim();
  if (raw === "待审阅") return STANDALONE_LIFECYCLE_LABELS.needs_review;
  if (raw) return raw;
  return status ? (STANDALONE_LIFECYCLE_LABELS[status] || status) : "—";
}

async function renderLiterature(nonce) {
  const data = await api("kb-literature");
  if (nonce !== state.nonce) return;
  state.literature.rows = data.rows || [];
  const counts = data.counts || {};

  const search = fieldInput("搜索标题 / 作者", state.literature.query, (event) => {
    state.literature.query = event.target.value;
    renderLiteratureTable();
  });
  const filter = h("select", { "aria-label": "筛选摘要状态", onchange: (event) => { state.literature.filter = event.target.value; renderLiteratureTable(); } },
    [["all", "全部状态"], ["needs_review", "未推进（AI 稿）"], ["reviewed", "已复核（签字）"], ["missing", "缺摘要"]].map(([value, label]) =>
      h("option", { value, selected: state.literature.filter === value }, label))
  );

  const page = h("div", { class: "page" },
    pageHead("LITERATURE", "文献库", "每篇论文的摘要、深读、原文、生命周期与复核签字在同一行里（两轴分开）；行高只保留可判断的信息，细节进入右侧抽屉。",
      h("div", null, h("strong", null, "CORPUS"), `${formatNumber(data.total)} papers · ${formatNumber(counts.withDeepReading)} deep reads`)),
    h("div", { class: "toolbar" },
      search,
      filter,
      h("span", { class: "chip" }, `缺小节 ${formatNumber(counts.summariesMissingSections)}`),
      h("span", { class: "chip" }, `无摘要 ${formatNumber(counts.withoutSummary)}`),
      h("div", { class: "spacer" }),
      h("span", { class: "faint" }, `显示 ${formatNumber(data.rows?.length || 0)} 行`)
    ),
    h("p", { class: "faint", style: { margin: "0 0 12px", fontSize: "11.5px", lineHeight: "1.6" }, "data-role": "standalone-literature-lifecycle-note" }, STANDALONE_LIFECYCLE_HINT),
    h("div", { id: "literatureTableHost" })
  );
  main.replaceChildren(page);
  renderLiteratureTable();

  function filteredRows() {
    const query = state.literature.query.trim().toLowerCase();
    return state.literature.rows.filter((row) => {
      if (state.literature.filter === "needs_review" && row.status !== "needs_review") return false;
      if (state.literature.filter === "reviewed" && row.reviewed !== true) return false;
      if (state.literature.filter === "missing" && row.summary !== null) return false;
      if (!query) return true;
      return `${row.title} ${row.citekey} ${row.journal} ${(row.authors || []).join(" ")} ${row.doi}`.toLowerCase().includes(query);
    });
  }

  function renderLiteratureTable() {
    const host = document.getElementById("literatureTableHost");
    if (!host) return;
    const rows = filteredRows();
    const table = h("table", { class: "dataTable" },
      h("colgroup", null,
        h("col", { style: { width: "47%" } }), h("col", { style: { width: "7%" } }), h("col", { style: { width: "18%" } }),
        h("col", { style: { width: "10%" } }), h("col", { style: { width: "9%" } }), h("col", { style: { width: "9%" } })
      ),
      h("thead", null, h("tr", null,
        h("th", null, "论文"), h("th", null, "年"), h("th", null, "摘要 / 生命周期"), h("th", null, "深读"), h("th", null, "原文"), h("th", null, "复核（签字）")
      )),
      h("tbody", null, rows.map((row) => h("tr", {
        class: `is-clickable${state.literature.selected === row.citekey ? " is-selected" : ""}`,
        onclick: () => { state.literature.selected = row.citekey; renderLiteratureTable(); void openLiteratureDrawer(row); }
      },
        h("td", null,
          h("span", { class: "cellTitle" }, row.title || "(untitled)"),
          h("span", { class: "cellSub" }, `${row.citekey} · ${row.journal || "—"}${row.authorsLabel ? ` · ${row.authorsLabel}` : ""}`)
        ),
        h("td", null, h("span", { class: "mono" }, row.year || "—")),
        h("td", null,
          row.summary ? chip(row.summary.ok ? "完整" : `缺 ${row.summary.missing?.length || 0}`, row.summary.ok ? "green" : "amber") : chip("无摘要", "red"),
          h("span", { class: "cellSub" }, "生命周期：" + standaloneLifecycleLabel(row))
        ),
        h("td", null, row.deepReading ? chip("有", "green") : chip("—", "plain")),
        h("td", null, row.text ? chip("有", "green") : chip("—", "plain")),
        h("td", null, verdictChip(row.reviewVerdict))
      )))
    );
    host.replaceChildren(h("div", { class: "tableWrap" },
      table,
      h("div", { class: "tableFoot" },
        h("span", null, `${formatNumber(rows.length)} / ${formatNumber(state.literature.rows.length)} 篇`),
        h("span", null, "点击行查看摘要与原文入口")
      )
    ));
  }
}

async function openLiteratureDrawer(row) {
  const body = h("div", null,
    h("div", { class: "chips", style: { marginBottom: "12px" } },
      chip(row.year || "—", ""),
      chip(row.journal || "—", ""),
      row.summary ? chip(row.summary.ok ? "摘要完整" : "摘要缺小节", row.summary.ok ? "green" : "amber") : chip("无摘要", "red"),
      chip("生命周期：" + standaloneLifecycleLabel(row), String(row.status || row.summaryStatus || "") === "needs_review" ? "amber" : ""),
      row.reviewed ? chip(`复核：已签字 · ${row.reviewedBy || "human"}`, "green") : chip("复核：未签字", "amber")
    ),
    h("dl", { class: "kv", style: { marginBottom: "14px" } },
      h("dt", null, "citekey"), h("dd", null, h("code", null, row.citekey)),
      h("dt", null, "DOI"), h("dd", null, row.doi || "—"),
      h("dt", null, "摘要路径"), h("dd", null, h("code", null, row.summary?.path || "—")),
      h("dt", null, "深读路径"), h("dd", null, h("code", null, row.deepReading?.path || "—")),
      h("dt", null, "原文"), h("dd", null, h("code", null, row.text || "—")),
      h("dt", null, "PDF"), h("dd", null, h("code", null, row.pdf || "—"))
    ),
    h("div", { class: "drawerSection" },
      h("h3", null, "摘要正文"),
      h("div", { id: "litSummaryBody", class: "markdown" }, loadingBlock("读取摘要…"))
    )
  );
  openDrawer({ title: row.title || row.citekey, sub: `${row.citekey} · ${row.journal || "—"}`, body });
  try {
    const target = document.getElementById("litSummaryBody");
    if (!row.summary) {
      if (target) target.replaceChildren(emptyBlock("这篇论文还没有摘要", "入库管理里完成摘要阶段后，这里会出现正文。"));
      return;
    }
    const entry = await api(`kb-entry?path=${encodeURIComponent(row.summary.path)}`);
    if (target) target.innerHTML = renderMarkdown(entry.body || "");
  } catch (error) {
    const target = document.getElementById("litSummaryBody");
    if (target) target.replaceChildren(errorBlock(error, () => { void openLiteratureDrawer(row); }));
  }
}

/* ------------------------------------------------------------------ */
/* compare                                                             */
/* ------------------------------------------------------------------ */

async function renderCompare(nonce) {
  const data = await api("kb-literature");
  if (nonce !== state.nonce) return;
  const rows = data.rows || [];
  if (!state.compare.citekey && rows.length > 0) state.compare.citekey = rows[0].citekey;

  const select = h("select", { "aria-label": "选择论文", onchange: async (event) => { state.compare.citekey = event.target.value; await loadCompare(); } },
    rows.map((row) => h("option", { value: row.citekey, selected: state.compare.citekey === row.citekey }, `${row.citekey} — ${truncate(row.title, 80)}`))
  );

  const page = h("div", { class: "page" },
    pageHead("SOURCE COMPARISON", "原文对照", "左侧看沉淀后的结构，右侧看抽取文本；行号来自 10_literature/text，不跨文件拼接。",
      h("div", null, h("strong", null, "SIDE BY SIDE"), `${formatNumber(rows.length)} papers`)),
    h("div", { class: "toolbar compareToolbar" },
      h("span", { class: "faint" }, "论文"),
      select,
      h("div", { class: "spacer" }),
      h("button", { class: "button small", type: "button", onclick: () => { void loadCompare(); } }, "刷新原文"),
      h("span", { class: "faint" }, "只读")
    ),
    h("div", { class: "compareGrid", id: "compareGrid" },
      h("section", { class: "comparePane" },
        h("div", { class: "comparePaneHead" }, h("strong", null, "条目 · 文献摘要"), h("span", { id: "summaryPath" }, "—")),
        h("div", { class: "compareBody markdown", id: "compareSummary" }, loadingBlock("读取摘要…"))
      ),
      h("section", { class: "comparePane" },
        h("div", { class: "comparePaneHead" }, h("strong", null, "原文 · 抽取文本"), h("span", { id: "sourcePath" }, "—")),
        h("div", { class: "compareBody sourceBody", id: "compareSource" }, loadingBlock("读取原文…"))
      )
    )
  );
  main.replaceChildren(page);
  await loadCompare();

  async function loadCompare() {
    const citekey = state.compare.citekey;
    const summaryEl = document.getElementById("compareSummary");
    const sourceEl = document.getElementById("compareSource");
    if (!citekey || !summaryEl || !sourceEl) return;
    summaryEl.replaceChildren(loadingBlock("读取摘要…"));
    sourceEl.replaceChildren(loadingBlock("读取原文…"));
    const summaryPath = rows.find((row) => row.citekey === citekey)?.summary?.path;
    try {
      const [entry, source] = await Promise.all([
        summaryPath ? api(`kb-entry?path=${encodeURIComponent(summaryPath)}`) : Promise.resolve({ body: "（没有摘要）" }),
        api(`kb-source?citekey=${encodeURIComponent(citekey)}&kind=text&limit=2000`)
      ]);
      const pathEl = document.getElementById("summaryPath");
      const sourcePathEl = document.getElementById("sourcePath");
      if (pathEl) pathEl.textContent = summaryPath || "—";
      if (sourcePathEl) sourcePathEl.textContent = source.chosenPath || "无原文";
      summaryEl.innerHTML = renderMarkdown(entry.body || "");
      const lines = source.lines || [];
      sourceEl.replaceChildren(...lines.map((line) => {
        const text = String(line.text ?? "");
        return h("div", { class: `sourceLine${text.trim() === "" ? " is-blank" : ""}` },
          h("span", { class: "n" }, String(line.n)),
          h("span", { class: "t" }, text || " ")
        );
      }));
      if (lines.length === 0) sourceEl.replaceChildren(emptyBlock("没有可显示的原文", source.text || "这篇论文没有 text/md 源材料。"));
    } catch (error) {
      summaryEl.replaceChildren(errorBlock(error, () => { void loadCompare(); }));
      sourceEl.replaceChildren();
    }
  }
}

/* ------------------------------------------------------------------ */
/* inbox                                                               */
/* ------------------------------------------------------------------ */

async function renderInbox(nonce) {
  const data = await api("kb-inbox");
  if (nonce !== state.nonce) return;
  state.inbox = data;
  const counts = data.counts || {};
  const summary = data.summary || [];
  const pdfs = data.pdfs || [];

  const page = h("div", { class: "page" },
    pageHead("INBOX", "入库管理", "上传只完成落盘；入库仍走既有流程。这里的统计与 00_inbox 账本对账，不把「文件存在」当成「已入库」。",
      h("div", null, h("strong", null, "INBOX"), `${formatNumber(counts.pdfs)} PDFs · ${formatNumber(counts.unseen)} 未登记`)),
    h("div", { class: "statGrid", style: { gridTemplateColumns: "repeat(4, minmax(0,1fr))" } },
      h("div", { class: "statCard" }, h("div", { class: "statLabel" }, "入箱 PDF"), h("div", { class: "statNumber" }, formatNumber(counts.pdfs)), h("div", { class: "statNote" }, "00_inbox/pdf")),
      h("div", { class: "statCard" }, h("div", { class: "statLabel" }, "完整流程"), h("div", { class: "statNumber" }, formatNumber(counts.ingested)), h("div", { class: "statNote" }, "账本对账通过")),
      h("div", { class: "statCard" }, h("div", { class: "statLabel" }, "部分阶段"), h("div", { class: "statNumber" }, formatNumber(counts.partial)), h("div", { class: "statNote" }, "仍需补摘要/抽取")),
      h("div", { class: "statCard" }, h("div", { class: "statLabel" }, "未登记"), h("div", { class: "statNumber" }, formatNumber(counts.unseen)), h("div", { class: "statNote warn" }, "账本里找不到")),
    ),
    h("div", { class: "overviewGrid", style: { gridTemplateColumns: "minmax(0, 1fr) 320px" } },
      h("div", { class: "stack" },
        h("section", { class: "panel" },
          h("div", { class: "panelHead" }, h("h2", { class: "panelTitle" }, "上传文件"), h("span", { class: "panelHint" }, "PDF / 图片 / Markdown / bib / ris")),
          h("div", { class: "panelBody" },
            buildUploadZone(), h("div", { id: "uploadQueue", class: "uploadQueue" })
          )
        ),
        h("div", { class: "tableWrap", id: "inboxTableHost" })
      ),
      h("div", { class: "stack" },
        h("section", { class: "panel" },
          h("div", { class: "panelHead" }, h("h2", { class: "panelTitle" }, "00_inbox 各目录")),
          h("div", { class: "panelBody" },
            h("div", { class: "chips" }, summary.map((item) => chip(`${item.name} ${formatNumber(item.entries)}`, ""))),
            h("p", { class: "faint", style: { margin: "10px 0 0", fontSize: "10.5px" } }, "目录计数来自宿主 walk；上传成功后需刷新本页。")
          )
        )
      )
    )
  );
  main.replaceChildren(page);
  renderInboxTable(pdfs);

  function buildUploadZone() {
    const input = h("input", { type: "file", multiple: true, style: { display: "none" }, onclick: (event) => event.stopPropagation(), onchange: (event) => { void uploadFiles(event.target.files); } });
    const zone = h("div", { class: "uploadZone", onclick: () => input.click(), ondragover: (event) => { event.preventDefault(); zone.classList.add("is-drag"); }, ondragleave: () => zone.classList.remove("is-drag"), ondrop: (event) => { event.preventDefault(); zone.classList.remove("is-drag"); void uploadFiles(event.dataTransfer.files); } },
      h("div", null, h("strong", null, "拖入文件，或点击选择"), h("p", null, "文件直接写入宿主知识库目录；同名不覆盖，类型放错会被自动纠正。")),
      input
    );
    return zone;
  }

  async function uploadFiles(files) {
    if (!files || files.length === 0) return;
    const queue = document.getElementById("uploadQueue");
    for (const file of files) {
      const row = h("div", { class: "uploadItem" }, h("span", { class: "name" }, file.name), h("span", { class: "faint" }, formatBytes(file.size)), h("span", { class: "faint" }, "上传中…"));
      queue.appendChild(row);
      try {
        const response = await fetch(`${API}/kb-upload?filename=${encodeURIComponent(file.name)}`, { method: "POST", body: file });
        const payload = await response.json();
        if (!response.ok || payload.ok !== true) throw new Error(payload?.error?.message || `HTTP ${response.status}`);
        row.replaceChildren(h("span", { class: "name" }, payload.filename || file.name), h("span", { class: "faint" }, formatBytes(payload.bytes)), h("span", { class: "ok" }, `已落盘 ${payload.path}`));
      } catch (error) {
        row.replaceChildren(h("span", { class: "name" }, file.name), h("span", { class: "bad" }, error.message || "上传失败"));
      }
    }
    toast("上传队列已处理；刷新后出现在账本对账表");
  }

  function renderInboxTable(rows) {
    const host = document.getElementById("inboxTableHost");
    if (!host) return;
    const table = h("table", { class: "dataTable" },
      h("colgroup", null, h("col", { style: { width: "38%" } }), h("col", { style: { width: "17%" } }), h("col", { style: { width: "22%" } }), h("col", { style: { width: "11%" } }), h("col", { style: { width: "12%" } })),
      h("thead", null, h("tr", null, h("th", null, "文件"), h("th", null, "账本状态"), h("th", null, "citekey"), h("th", null, "大小"), h("th", null, "修改时间"))),
      h("tbody", null, rows.map((row) => h("tr", { class: "is-clickable", onclick: () => openInboxDrawer(row) },
        h("td", null, h("span", { class: "cellTitle", title: row.name }, row.name), h("span", { class: "cellSub", title: row.path }, row.path)),
        h("td", null, statusChip(row.status), h("span", { class: "cellSub" }, row.stages?.length ? `${row.stages.length} 个阶段` : "—")),
        h("td", null, h("span", { class: "cellMono" }, row.citekey || "—")),
        h("td", null, h("span", { class: "mono" }, formatBytes(row.size))),
        h("td", null, h("span", { class: "faint nowrap" }, formatDateTime(row.mtime)))
      )))
    );
    host.replaceChildren(table, h("div", { class: "tableFoot" }, h("span", null, `${formatNumber(rows.length)} 个文件`), h("span", null, "点击行查看阶段与说明")));
  }

  function openInboxDrawer(row) {
    openDrawer({
      title: row.name,
      sub: row.path,
      body: h("div", null,
        h("div", { class: "chips", style: { marginBottom: "12px" } },
          statusChip(row.status), chip(row.paperMatch ? `paper match: ${row.paperMatch}` : "未匹配节点", row.paperMatch ? "green" : "amber")
        ),
        h("dl", { class: "kv" },
          h("dt", null, "citekey"), h("dd", null, h("code", null, row.citekey || "—")),
          h("dt", null, "paperId"), h("dd", null, h("code", null, row.paperId || "—")),
          h("dt", null, "大小"), h("dd", null, formatBytes(row.size)),
          h("dt", null, "修改"), h("dd", null, formatDateTime(row.mtime)),
          h("dt", null, "阶段"), h("dd", null, (row.stages || []).join(" → ") || "—")
        ),
        h("div", { class: "drawerSection", style: { marginTop: "16px" } },
          h("h3", null, "说明"),
          h("div", { class: "markdown" }, ...(row.notes || []).map((note) => h("p", null, note)))
        )
      )
    });
  }
}

/* ------------------------------------------------------------------ */
/* diagnostics                                                         */
/* ------------------------------------------------------------------ */

async function renderDiagnostics(nonce) {
  const config = await api("kb-config").catch(() => null);
  if (nonce !== state.nonce) return;
  const page = h("div", { class: "page" },
    pageHead("HEALTH", "体检", "校验器会失败，这是它的职责。这里不自动跑：一次校验可能要几十秒，按需执行，并保留原始输出。",
      h("div", null, h("strong", null, "ON DEMAND"), "kb_validate.py · kb_doctor.py")),
    h("div", { class: "diagGrid", id: "diagGrid" })
  );
  main.replaceChildren(page);
  const grid = document.getElementById("diagGrid");
  grid.append(
    diagnosticCard("validate", "知识库契约校验", "检查 frontmatter、受控词表、引用与重复 id；返回 fail 时不会自动修复。"),
    diagnosticCard("doctor", "知识库体检", "跨目录一致性、索引与台账检查；用于发现「文件存在但不可回源」的条目。")
  );
  page.appendChild(h("section", { class: "panel", style: { marginTop: "14px" } },
    h("div", { class: "panelHead" }, h("h2", { class: "panelTitle" }, "运行范围与读法"), h("span", { class: "panelHint" }, "只读 · 不自动修")),
    h("div", { class: "panelBody" },
      h("dl", { class: "sideFacts" },
        h("dt", null, "知识库根"), h("dd", null, h("code", null, config?.kbRoot || "—")),
        h("dt", null, "Python"), h("dd", null, h("code", null, config?.python || "—")),
        h("dt", null, "校验器"), h("dd", null, h("code", null, "scripts/validate_kb.py --json")),
        h("dt", null, "体检脚本"), h("dd", null, h("code", null, "scripts/kb_doctor.py --json")),
        h("dt", null, "超时"), h("dd", null, "单次最多 300 秒；超时会保留已写入的进度并显示 timedOut")
      ),
      h("p", { class: "faint", style: { margin: "12px 0 0", fontSize: "11px" } }, "rc=0 表示通过；warning 不阻断但会在 findings 里列出。这里不会自动改写 records，也不会自动接受复核记录。")
    )
  ));

  function diagnosticCard(id, title, description) {
    const result = state.diagnostics[id];
    const card = h("section", { class: "panel runCard", id: `diag-${id}` },
      h("h2", null, title),
      h("p", null, description),
      h("div", { style: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" } },
        h("button", { class: "button small primary", type: "button", onclick: () => { void run(id); } }, result ? "重新运行" : "运行"),
        h("span", { class: "faint", id: `diag-state-${id}` }, result ? "上次运行结果" : "未运行")
      ),
      h("div", { id: `diag-result-${id}`, style: { marginTop: "12px" } }, result ? renderDiagnosticResult(id, result) : null)
    );
    return card;
  }

  async function run(id) {
    const stateEl = document.getElementById(`diag-state-${id}`);
    const resultEl = document.getElementById(`diag-result-${id}`);
    if (stateEl) stateEl.textContent = "运行中…（可能 30s–4min）";
    if (resultEl) resultEl.replaceChildren(loadingBlock("正在运行，本地校验器需要扫描整个知识库…"));
    try {
      const data = await api(id === "validate" ? "kb-validate" : "kb-doctor", { timeout: 300000 });
      state.diagnostics[id] = data;
      if (resultEl) resultEl.replaceChildren(renderDiagnosticResult(id, data));
      if (stateEl) stateEl.textContent = `完成 · rc=${data.rc}`;
    } catch (error) {
      if (resultEl) resultEl.replaceChildren(errorBlock(error, () => { void run(id); }));
      if (stateEl) stateEl.textContent = "失败";
    }
  }
}

function renderDiagnosticResult(id, data) {
  const parsed = data.parsed || {};
  const stats = parsed.stats || parsed.summary || {};
  const findings = Array.isArray(parsed.findings) ? parsed.findings : Array.isArray(parsed.issues) ? parsed.issues : [];
  const head = h("div", { class: "resultHead" },
    data.rc === 0 ? chip("通过", "green") : chip(`rc=${data.rc}`, "red"),
    data.timedOut ? chip("超时", "red") : null,
    h("span", { class: "faint" }, `${data.durationMs} ms`),
    h("span", { class: "faint" }, parsed.ok === false ? "parsed.ok=false" : "")
  );
  const statsEl = h("div", { class: "chips", style: { marginBottom: "10px" } },
    Object.entries(stats).slice(0, 12).map(([key, value]) => h("span", { class: "chip" }, `${key} ${typeof value === "number" ? formatNumber(value) : String(value).slice(0, 24)}`))
  );
  const list = h("div", { class: "findingList" }, findings.slice(0, 60).map((finding) => {
    const level = String(finding.level || finding.severity || "").toLowerCase();
    return h("div", { class: `finding${level.includes("warn") ? " warn" : ""}` },
      h("span", { class: "code" }, finding.code || finding.id || "—"),
      h("span", null, finding.message || finding.problem || finding.detail || JSON.stringify(finding).slice(0, 240))
    );
  }));
  const details = h("details", { style: { marginTop: "10px" } },
    h("summary", { class: "faint", style: { cursor: "pointer" } }, "原始 JSON"),
    h("pre", { class: "mono", style: { maxHeight: "280px", overflow: "auto", whiteSpace: "pre-wrap", background: "#f7f5ee", padding: "10px", borderRadius: "8px" } }, JSON.stringify(parsed, null, 2).slice(0, 30000))
  );
  return h("div", null, head, statsEl, findings.length > 0 ? list : h("div", { class: "chip green" }, "没有 findings"), details,
    data.stderr ? h("pre", { class: "mono", style: { maxHeight: "160px", overflow: "auto", color: "var(--red)" } }, data.stderr) : null);
}

/* ------------------------------------------------------------------ */
/* graph                                                               */
/* ------------------------------------------------------------------ */

async function renderGraph(nonce) {
  const page = h("div", { class: "page graphPage", id: "graphPage" },
    pageHead("SCHOLAR GRAPH", "追踪节点图", "轻量独立视图：默认只展开已追踪作者及其 1 跳邻居；搜索定位、点击查看详情，不抢画布做弹窗。",
      h("div", null, h("strong", null, "TRACKED FIRST"), "600 nodes · 7,591 edges")),
    h("div", { class: "graphToolbar" },
      h("label", { class: "field" }, svgIcon("search"), h("input", { id: "graphSearch", type: "search", placeholder: "搜索作者 / 论文 / DOI / 节点 id" })),
      h("button", { class: "button small", id: "graphAllButton", type: "button" }, "显示全部"),
      h("button", { class: "button small", id: "graphTrackedButton", type: "button" }, "只看已追踪"),
      h("div", { class: "spacer" }),
      h("button", { class: "button small", id: "graphFitButton", type: "button" }, "适应画布")
    ),
    h("div", { class: "graphLayout", id: "graphLayout" },
      h("section", { class: "graphCanvasPanel" },
        h("canvas", { id: "graphCanvas" }),
        h("div", { class: "graphOverlayTop" },
          h("div", { class: "graphBadge", id: "graphBadge" }, "载入中…"),
          h("div", { class: "graphZoom" }, h("button", { type: "button", id: "graphZoomIn", title: "放大" }, "+"), h("button", { type: "button", id: "graphZoomOut", title: "缩小" }, "−"))
        ),
        h("div", { class: "graphLegend" },
          h("span", { class: "legendItem" }, h("span", { class: "legendShape rect" }), "论文"),
          h("span", { class: "legendItem" }, h("span", { class: "legendShape circle" }), "作者"),
          h("span", { class: "legendItem" }, h("span", { class: "legendShape square" }), "机构"),
          h("span", { class: "legendItem" }, h("span", { class: "legendLine", style: { background: "#b8892e" } }), "角色/追踪"),
          h("span", { class: "legendItem" }, h("span", { class: "legendShape", style: { background: "#315f8f", borderColor: "#315f8f", borderRadius: "50%" } }), "Ⅰ"),
          h("span", { class: "legendItem" }, h("span", { class: "legendShape", style: { background: "#4d8a64", borderColor: "#4d8a64", borderRadius: "50%" } }), "Ⅱ"),
          h("span", { class: "legendItem" }, h("span", { class: "legendShape", style: { background: "#9c9f96", borderColor: "#9c9f96", borderRadius: "50%" } }), "Ⅲ")
        )
      ),
      h("aside", { class: "graphSide" },
        h("div", { class: "graphSideHead" }, h("strong", null, "节点详情"), h("p", { id: "graphSideHint" }, "点击一个节点")),
        h("div", { class: "graphSideBody", id: "graphSideBody" }, emptyBlock("先点一个节点", "画布上的论文、作者、机构都可以点；右侧不会遮挡画布。"))
      )
    )
  );
  main.replaceChildren(page);
  const canvas = document.getElementById("graphCanvas");
  const side = document.getElementById("graphSideBody");
  const badge = document.getElementById("graphBadge");
  const hint = document.getElementById("graphSideHint");
  try {
    const raw = await fetch(`${API}/graph`, { headers: { accept: "application/json" }, cache: "no-store" });
    if (!raw.ok) throw new ApiError(`图谱接口 HTTP ${raw.status}`, "graph_http", raw.status);
    const data = await raw.json();
    if (data === null || typeof data !== "object" || !Array.isArray(data.nodes)) {
      throw new ApiError("图谱返回没有 nodes 数组", "graph_shape", raw.status);
    }
    if (nonce !== state.nonce) return;
    state.graph = initGraphTab({ canvas, side, badge, hint, data, onOpenNode: (node) => { void openGraphNode(node); } });
    renderGraphHome(data);
    const search = document.getElementById("graphSearch");
    if (search) search.addEventListener("input", (event) => state.graph?.search(event.target.value));
    document.getElementById("graphAllButton")?.addEventListener("click", () => state.graph?.setMode("all"));
    document.getElementById("graphTrackedButton")?.addEventListener("click", () => state.graph?.setMode("tracked"));
    document.getElementById("graphFitButton")?.addEventListener("click", () => state.graph?.fit());
    document.getElementById("graphZoomIn")?.addEventListener("click", () => state.graph?.zoomBy(1.25));
    document.getElementById("graphZoomOut")?.addEventListener("click", () => state.graph?.zoomBy(0.8));
  } catch (error) {
    side.replaceChildren(errorBlock(error, () => { void renderCurrent(); }));
    badge.textContent = "图谱读取失败";
  }

  function renderGraphHome(data) {
    const tracked = (data.nodes || []).filter((node) => node.type === "author" && node.tracking?.enabled === true).sort((a, b) => Number(b.degree) - Number(a.degree));
    const trackedPapers = (data.nodes || []).filter((node) => node.type === "paper" && node.tracking?.enabled === true).length;
    if (tracked.length === 0) {
      side.replaceChildren(emptyBlock("还没有追踪作者", "在 DSH 的节点图里打开一个作者节点并开始追踪，这里会列出他们。"));
      return;
    }
    side.replaceChildren(
      h("div", { class: "drawerSection" },
        h("h3", null, `追踪节点 ${tracked.length + trackedPapers}（作者 ${tracked.length} / 论文 ${trackedPapers}）`),
        h("div", { class: "affList" }, tracked.map((node) => h("button", {
          class: "affItem", type: "button", style: { textAlign: "left", cursor: "pointer" },
          onclick: () => { state.graph?.select?.(node); }
        }, h("b", null, node.label || node.id), h("span", null, `度 ${formatNumber(node.degree)} · ${node.affiliation_current?.org || "单位未记录"}`))))
      ),
      h("div", { class: "drawerSection" },
        h("h3", null, "读图约定"),
        h("div", { class: "markdown" },
          h("ul", null,
            h("li", null, "默认只显示已追踪作者、其论文、最近合作者与相关机构；点「显示全部」看全图。"),
            h("li", null, "拖拽平移，滚轮缩放；点击节点在右侧看详情，不弹窗遮挡画布。"),
            h("li", null, "空心矩形 = 论文，圆形 = 作者，方形 = 机构；金色外环 = 已追踪。"),
            h("li", null, "角色/追踪边用暖色，合作边用浅灰；边越深表示分数越高。")
          )
        )
      )
    );
    hint.textContent = "点击一个节点，或从左侧追踪作者开始";
  }

  async function openGraphNode(node) {
    if (!node) return;
    const typeLabel = { author: "作者", paper: "论文", institution: "机构" }[node.type] || node.type;
    const tracking = node.tracking?.enabled === true;
    const aff = node.affiliation_current?.org || (node.affiliations || [])[0]?.org || "—";
    const wrap = h("div", null,
      h("div", { class: "nodeType" }, chip(typeLabel, node.type === "paper" ? "blue" : "green"), tracking ? chip("已追踪", "solid") : null, node.needs_review ? chip("待复核", "amber") : null),
      h("div", { class: "nodeStats" },
        h("div", { class: "miniStat" }, h("b", null, formatNumber(node.degree)), h("span", null, "度")),
        h("div", { class: "miniStat" }, h("b", null, formatNumber((node.affiliations || []).length)), h("span", null, "单位")),
        h("div", { class: "miniStat" }, h("b", null, formatNumber((node.frequent_collaborators || []).length)), h("span", null, "常合作")),
      ),
      h("dl", { class: "nodeMeta" },
        h("dt", null, "节点 id"), h("dd", null, h("code", null, node.id)),
        h("dt", null, "当前单位"), h("dd", null, aff),
        node.doi ? h("dt", null, "DOI") : null, node.doi ? h("dd", null, h("code", null, node.doi)) : null,
        node.journal ? h("dt", null, "期刊") : null, node.journal ? h("dd", null, node.journal) : null,
        node.year ? h("dt", null, "年份") : null, node.year ? h("dd", null, String(node.year)) : null,
        node.orcid ? h("dt", null, "ORCID") : null, node.orcid ? h("dd", null, h("code", null, node.orcid)) : null,
        h("dt", null, "记录"), h("dd", null, h("code", null, node.source_md || "—"))
      ),
      h("div", { class: "nodeActions" },
        h("button", { class: "button small", type: "button", onclick: () => { navigator.clipboard?.writeText(node.id); toast("已复制节点 id"); } }, "复制 id")
      )
    );
    side.replaceChildren(wrap);
    hint.textContent = `${typeLabel} · ${truncate(node.label, 48)}`;
  }
}

/* ------------------------------------------------------------------ */
/* drawer                                                              */
/* ------------------------------------------------------------------ */

function openDrawer({ title, sub, body }) {
  closeDrawer();
  const scrim = h("div", { class: "drawerScrim", onclick: closeDrawer });
  const panel = h("aside", { class: "drawer", role: "dialog", "aria-label": title },
    h("div", { class: "drawerHead" },
      h("div", { class: "grow" }, h("h2", { class: "drawerTitle" }, title), h("div", { class: "drawerSub" }, sub || "")),
      h("button", { class: "drawerClose", type: "button", "aria-label": "关闭", onclick: closeDrawer }, "×")
    ),
    h("div", { class: "drawerBody" }, body)
  );
  drawerHost.replaceChildren(scrim, panel);
  state.drawer = { close: closeDrawer };
  setTimeout(() => panel.querySelector(".drawerClose")?.focus(), 40);
}

function closeDrawer() {
  drawerHost.replaceChildren();
  state.drawer = null;
}

/* ------------------------------------------------------------------ */
/* boot                                                                */
/* ------------------------------------------------------------------ */

async function boot() {
  renderTabs();
  refreshButton.addEventListener("click", () => { void renderCurrent(); });
  window.addEventListener("hashchange", () => {
    const tab = tabFromHash();
    if (tab !== state.tab) { state.tab = tab; renderTabs(); void renderCurrent(); }
  });
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.drawer) { closeDrawer(); return; }
    const target = event.target;
    const typing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
    if (!typing && (event.key === "r" || event.key === "R") && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      void renderCurrent();
    }
  });
  try {
    const status = await api("kb-standalone", { timeout: 5000 });
    const pill = document.getElementById("localPill");
    const port = document.getElementById("localPort");
    if (status.running) {
      if (port) port.textContent = `本地 :${status.port}`;
    } else {
      pill?.classList.add("is-down");
      if (port) port.textContent = "本地端口未启动";
    }
  } catch {
    document.getElementById("localPill")?.classList.add("is-down");
    document.getElementById("localPort").textContent = "端口状态未知";
  }
  await renderCurrent();
}

void boot();
