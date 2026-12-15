/**
 * static contract for the standalone SPA. It intentionally does not need
 * a browser: browser screenshots are kept outside the test suite, while these
 * checks keep the page wired to the same API and the review/verdict semantics.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = new URL("../standalone/", import.meta.url);
const read = async (name) => readFile(fileURLToPath(new URL(name, root)), "utf8");
const [html, app, graph, css] = await Promise.all([read("index.html"), read("app.js"), read("graph.js"), read("app.css")]);
let checks = 0;
const check = (condition, label) => { assert.ok(condition, label); checks += 1; };

check(html.includes('lang="zh-CN"') && html.includes("知识库 · Knowledgement"), "page has the Chinese title and language");
check(html.includes('type="module" src="/app.js"') && html.includes('href="/app.css"'), "page loads the ES module and stylesheet as same-origin assets");
check(html.includes('id="tabs"') && html.includes('id="main"') && html.includes('id="drawerHost"'), "shell has tabs, main and drawer hosts");
check(html.includes("favicon.svg"), "page has a local favicon (no 404)");

check(app.includes('const API = "/api/scholar-graph"'), "app uses the same API prefix as the DSH tabs");
check(app.includes("kb-overview") && app.includes("kb-review-queue") && app.includes("kb-literature") && app.includes("kb-inbox"), "all read views are wired");
check(app.includes("kb-verdict") && app.includes("kb-review-item"), "review reads and verdict writes are wired");
check(app.includes("kb-entry") && app.includes("kb-source"), "entry/source readers are wired for compare and drawers");
check(app.includes("kb-standalone") && app.includes("127.0.0.1:${data.port}"), "app reports the standalone port without guessing it");
check(app.includes("const TABS = [") && app.includes('id: "graph"'), "all seven management tabs are declared");
check(app.includes("reviewVerdict"), "literature rows use reviewVerdict (not the removed review field)");
check(app.includes("raw.json()") && app.includes("Array.isArray(data.nodes)"), "graph is read as the raw graph payload, not wrapped data");
check(!app.includes("localStorage"), "standalone never promotes localStorage to a data source");
check(app.includes("renderMarkdown") && app.includes("escapeHtml"), "markdown is rendered through the escaping helper");
check(css.includes(".dataTable tbody td") && css.includes("text-overflow: ellipsis"), "long identifiers are ellipsized inside table cells");
check(css.includes(".markdown table th:first-child") && css.includes("min-width: 112px"), "markdown metadata tables keep a readable label column");
check(graph.includes("requestAnimationFrame") && graph.includes("ResizeObserver"), "graph has bounded animation and observes canvas size");
check(graph.includes("hitTest") && graph.includes("pointerdown") && graph.includes("wheel"), "graph supports hit testing, drag and wheel zoom");
check(graph.includes("COAUTHORED_WITH") && graph.includes("AFFILIATED_WITH"), "graph distinguishes coauthor and affiliation edges");
check(graph.includes("drawScreenLabels") && graph.includes("occupied"), "graph labels avoid collisions");
check(!graph.includes("innerHTML"), "graph does not inject HTML");


// .1：独立版搜索框内部底色统一（暖色 token，与页面/工具栏/卡片背景明显区分）
const cssVar = (name) => {
  const match = new RegExp("--" + name + "\\s*:\\s*(#[0-9a-fA-F]{3,8})").exec(css);
  return match === null ? null : match[1].toLowerCase();
};
const rgbOf = (hex) => {
  const raw = hex.length === 4 ? hex.slice(1).split("").map((c) => c + c).join("") : hex.slice(1);
  return [0, 2, 4].map((i) => parseInt(raw.slice(i, i + 2), 16));
};
const maxChannelDelta = (a, b) => Math.max(...a.map((value, i) => Math.abs(value - b[i])));
const searchBgHex = cssVar("search-bg");
check(searchBgHex !== null, "standalone defines unified --search-bg token");
check(css.includes("background: var(--search-bg)") && /\.field\s*\{[^}]*background:\s*var\(--search-bg\)/.test(css), ".field search wrapper uses --search-bg");
check(/\.field input\s*\{[^}]*background:\s*transparent/.test(css), "inner search input stays transparent over unified field background");
check(/\.field:focus-within\s*\{[^}]*background:\s*var\(--search-bg\)/.test(css), "focus keeps the same unified search background");
const fieldRule = (css.match(/\.field\s*\{[^}]*\}/) || [""])[0];
check(!/#[0-9a-fA-F]{3,8}/.test(fieldRule), "field rule has no hardcoded color (uses CSS variables)");
const searchRgb = rgbOf(searchBgHex);
const bgRgb = rgbOf(cssVar("bg"));
const surfaceRgb = rgbOf(cssVar("surface"));
const surface2Rgb = rgbOf(cssVar("surface-2"));
const surface3Rgb = rgbOf(cssVar("surface-3"));
check(maxChannelDelta(searchRgb, bgRgb) >= 10, "search background clearly differs from page --bg (delta >= 10)");
check(maxChannelDelta(searchRgb, surfaceRgb) >= 20, "search background clearly differs from card/field --surface (delta >= 20)");
check(maxChannelDelta(searchRgb, surface2Rgb) >= 15 && maxChannelDelta(searchRgb, surface3Rgb) >= 5, "search background differs from adjacent surface tones");
const toolbarMatch = /\.toolbar\s*\{[^}]*background:\s*rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([0-9.]+)\s*\)/.exec(css);
check(toolbarMatch !== null, "toolbar translucent background parseable");
const toolbarComposite = [Number(toolbarMatch[1]), Number(toolbarMatch[2]), Number(toolbarMatch[3])].map((value, i) => Math.round(value * Number(toolbarMatch[4]) + bgRgb[i] * (1 - Number(toolbarMatch[4]))));
check(maxChannelDelta(searchRgb, toolbarComposite) >= 14, "search background clearly differs from toolbar composite background");
check(app.includes("function fieldInput(placeholder, value, onInput, attrs = {})") && app.includes('h("label", { class: "field" }'), "all fieldInput search boxes are wrapped by .field");
check(/h\("label", \{ class: "field" \}, svgIcon\("search"\), h\("input", \{ id: "graphSearch", type: "search"/.test(app), "graph search box also uses .field wrapper");
check(!css.includes('input[type="search"]') && !/#[0-9a-fA-F]{3,8}[^}]*background/.test(fieldRule), "no separate search input background rule conflicts with unified field token");


// （S1）：独立版生命周期文案与 DSH 侧一致 —— needs_review = 未推进（AI 稿），两轴分开
check(app.includes('needs_review: "未推进（AI 稿）"'), "standalone maps needs_review to 未推进（AI 稿）");
check(app.includes('["needs_review", "未推进（AI 稿）"]'), "literature filter uses 未推进（AI 稿） instead of 待审阅");
check(!app.includes('["needs_review", "待审阅"]'), "negative: old 待审阅 filter option is gone");
check(app.includes('["reviewed", "已复核（签字）"]'), "reviewed filter is labelled as review axis 已复核（签字）");
check(app.includes("function standaloneLifecycleLabel(row)") && app.includes('if (raw === "待审阅") return STANDALONE_LIFECYCLE_LABELS.needs_review;'), "legacy host statusLabel 待审阅 is overridden in standalone");
check(app.includes('"生命周期：" + standaloneLifecycleLabel(row)') && !app.includes("row.statusDetail?.label || row.statusLabel"), "table cell renders lifecycle via helper and never raw host 待审阅");
check(app.includes("复核：已签字 · ") && app.includes("复核：未签字") && app.includes('"摘要 / 生命周期"') && app.includes('"复核（签字）"'), "literature drawer/table separate lifecycle and review axes");
check(app.includes("复核签字 ≠ 生命周期推进") && app.includes("复核签字不会自动推进生命周期 status") && app.includes("data-role\": \"standalone-literature-lifecycle-note"), "standalone literature/review pages carry the two-axis reminder");

console.log(`test_standalone_ui: ${checks}/${checks} passed`);
