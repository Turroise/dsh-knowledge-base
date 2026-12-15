#!/usr/bin/env node
/**
 * 追踪节点图顶部按钮行防压缩量测（真实 Chromium 布局）。
 * 加载发货 lib/client.js 的 CSS，构造与 ScholarGraphPage 同构的最小 DOM，覆盖
 * full / shell / scroll × 视口 640/800/1000/1400 × 顶部内容区/左侧栏宽度；
 * 模拟把 --sgg-graph-h 从 420px 拖到接近 maxHeight，断言按钮高度差为 0。
 * 用法：CHROME_PATH=/path/to/chrome node test/test_graph_toolbar_measure.mjs [client.js path]
 * 未设置 CHROME_PATH 时会在 PATH 中查找 chrome/chromium；找不到则打印 SKIP 并退出 0。
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const clientPath = resolve(process.argv[2] ?? join(process.cwd(), "lib/client.js"));
const captured = [];
globalThis.window = { __ModuleLoader__: { load(registration) { captured.push(registration); } } };
const reactStub = { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }), Fragment: "Fragment", useState: (i) => [typeof i === "function" ? i() : i, () => {}], useEffect: () => {}, useMemo: (f) => f(), useCallback: (f) => f, useRef: (v) => ({ current: v }) };
await import(pathToFileURL(clientPath).href);
const exported = captured[0].factory((specifier) => { if (specifier === "react") return reactStub; throw new Error("unexpected require: " + specifier); });
const css = String(exported.__internals.CSS ?? "") + "\n" + String(exported.__kb.buildKbCss());
function findChrome() {
  const fromEnv = process.env.CHROME_PATH || process.env.CHROME_BIN;
  if (typeof fromEnv === "string" && fromEnv.length > 0) return fromEnv;
  for (const name of ["chrome", "chromium", "chromium-browser", "google-chrome"]) {
    for (const dir of (process.env.PATH || "").split(delimiter)) {
      if (!dir) continue;
      const candidate = join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}
const chromePath = findChrome();
if (chromePath === null) {
  console.log("[graph-toolbar-measure] SKIP: Chromium not found; set CHROME_PATH to a Chromium/Chrome binary");
  process.exit(0);
}

function marker(tag, text) { return "<" + tag + ">" + text + "</" + tag + ">"; }
function frameHtml(mode, vp, width) {
  const startH = 420;
  const maxH = mode === "full" ? Math.max(420, vp - 430) : Math.max(420, vp - 160);
  const parts = [
    "<div class='kb-root' data-kb-page-mode='" + mode + "' data-kb-tab='graph' style='width:" + width + "px;height:" + Math.max(320, vp - 20) + "px;display:flex;flex-direction:column;overflow:hidden'>",
    "<div class='kb-body'><div class='kb-tab kb-graphHost kb-tabGraph'><div class='sgg-root'>",
    "<div class='sgg-header'><div><div class='sgg-titleRow'><h1 class='sgg-title'>追踪节点图</h1></div><p class='sgg-subtitle'>Scholar Graph 视图</p></div><div class='sgg-toolbar'><span class='sgg-subtitle'>读取于 2026-12-14</span><a class='kb-standaloneLink'>独立版</a><button class='sgg-button'>刷新</button></div></div>",
    "<div class='sgg-paneBody' data-pane='graph'>",
    "<div class='sgg-paneTabs'><button class='sgg-paneTab' data-active='1'>图谱</button><button class='sgg-paneTab'>添加节点</button></div>",
    "<div class='sgg-stats'><button class='sgg-stat sgg-statButton'><span class='sgg-statLabel'>节点</span><span class='sgg-statValue'>600</span></button><button class='sgg-stat sgg-statButton'><span class='sgg-statLabel'>边</span><span class='sgg-statValue'>7000</span></button><button class='sgg-stat sgg-statButton'><span class='sgg-statLabel'>高亮期刊</span><span class='sgg-statValue'>8</span></button></div>",
    "<div class='sgg-path'><span>数据目录 <span class='sgg-mono'>/kb/scholar_graph/data</span></span><span>快照文件 <span class='sgg-mono'>graph.json</span></span></div>",
    "<div class='sgg-notice'>提示行</div>",
    "<div class='sgg-graphTools'><input class='sgg-searchInput' placeholder='搜索'><button class='sgg-button'>立即更新</button><span class='sgg-subtitle'>状态</span><button class='sgg-button'>查看提案</button><button class='sgg-button'>隐藏淡化元素</button></div>",
    "<div class='sgg-toolbar sgg-filterBar'><button class='sgg-button' aria-pressed='true' data-role='f-paper'>论文</button><button class='sgg-button'>作者</button><button class='sgg-button'>机构</button><span class='sgg-filterStatus'>600 节点</span></div>",
    "<div class='sgg-graphColumn'><div class='sgg-graphWrap' style='--sgg-graph-h:" + startH + "px'><div class='sgg-canvasPane' style='flex-grow:0.7'><div class='sgg-canvasBox'><svg class='sgg-canvas'></svg></div></div><div class='sgg-splitHandle'></div><div class='sgg-detailPane' style='flex-grow:0.3'><div class='sgg-detail'>detail</div></div></div><div class='sgg-heightHandle'><span class='sgg-heightGrip'></span></div></div>",
    "</div></div></div></div></div>"
  ];
  return parts.join("");
}
function pageHtml(mode, vp, width) {
  const startH = 420;
  const maxH = mode === "full" ? Math.max(420, vp - 430) : Math.max(420, vp - 160);
  const scriptLines = [
    "function measure(){function h(sel,idx){idx=idx||0;var els=document.querySelectorAll(sel);var el=els[idx];if(!el)return null;return Math.round(el.getBoundingClientRect().height*100)/100;}",
    "return {headerBtn:h('.sgg-header .sgg-button'),toolsBtn:h('.sgg-graphTools .sgg-button'),toolsInput:h('.sgg-graphTools .sgg-searchInput'),filterBtn:h('.sgg-filterBar .sgg-button'),paneTab:h('.sgg-paneTab'),header:h('.sgg-header'),tools:h('.sgg-graphTools'),filter:h('.sgg-filterBar')};}",
    "var wrap=document.querySelector('.sgg-graphWrap');var before=measure();wrap.style.setProperty('--sgg-graph-h','" + maxH + "px');var after=measure();var diff={};Object.keys(before).forEach(function(k){diff[k]=before[k]===null||after[k]===null?null:Math.round((after[k]-before[k])*100)/100;});document.getElementById('measure-result').textContent=JSON.stringify({before:before,after:after,diff:diff});"
  ];
  return "<!doctype html><html><head><meta charset='utf-8'><style>body{margin:0;font-family:sans-serif;}" + css + "</style></head><body><div id='host'>" + frameHtml(mode, vp, width) + "</div><pre id='measure-result'></pre><script>" + scriptLines.join("") + "</script></body></html>";
}

const dir = mkdtempSync(join(tmpdir(), "kb-graph-toolbar-measure-"));
const scenarios = [];
for (const mode of ["full", "shell", "scroll"]) for (const vp of [640, 800, 1000, 1400]) for (const width of [1600, 420]) scenarios.push({ mode, vp, width });
let failed = 0;
const rows = [];
try {
  for (const scenario of scenarios) {
    const file = join(dir, "case.html");
    writeFileSync(file, pageHtml(scenario.mode, scenario.vp, scenario.width), "utf8");
    const dom = execFileSync(chromePath, ["--headless=new", "--no-sandbox", "--disable-gpu", "--virtual-time-budget=500", "--dump-dom", "file://" + file], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const match = /<pre id="measure-result">([\s\S]*?)<\/pre>/.exec(dom);
    if (match === null) { failed += 1; rows.push(Object.assign({ scenario, error: "no result" })); continue; }
    const data = JSON.parse(match[1].replace(/&amp;/g, "&"));
    const expected = { headerBtn: 32, toolsBtn: 32, toolsInput: 32, filterBtn: 26, paneTab: 26 };
    const bad = [];
    for (const key of Object.keys(expected)) {
      if (data.diff[key] !== 0) bad.push(key + " diff=" + String(data.diff[key]));
      if (Math.abs((data.before[key] ?? -1) - expected[key]) > 0.6) bad.push(key + " before=" + String(data.before[key]) + " expected~" + String(expected[key]));
    }
    for (const key of ["header", "tools", "filter"]) {
      if (data.diff[key] !== 0) bad.push(key + " container diff=" + String(data.diff[key]));
    }
    if (bad.length > 0) failed += 1;
    rows.push(Object.assign({ scenario }, data, bad.length > 0 ? { bad } : {}));
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
for (const row of rows) {
  const s = row.scenario;
  const diffText = row.diff ? Object.keys(row.diff).map((k) => k + "=" + String(row.diff[k])).join(",") : row.error;
  console.log([s.mode, "vp=" + s.vp, "w=" + s.width, row.before ? "h=" + [row.before.headerBtn, row.before.toolsBtn, row.before.toolsInput, row.before.filterBtn, row.before.paneTab].join("/") : "", "diff=" + diffText, row.bad ? "BAD:" + row.bad.join(";") : "OK"].join("  "));
}
if (failed > 0) { console.log("[graph-toolbar-measure] FAIL " + String(failed) + "/" + String(rows.length)); process.exit(1); }
console.log("[graph-toolbar-measure] PASS " + String(rows.length) + "/" + String(rows.length) + " scenarios（按钮高度差全 0）");