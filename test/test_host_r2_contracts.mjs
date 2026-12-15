#!/usr/bin/env node
/*
 * Round 2 host contracts () · 离线测试。
 *
 * 覆盖本轮宿主侧五项契约，全部在 /tmp fixture 上跑（真树零写入）：
 *   (a) add-node / lookup：论文 URL / DOI / ORCID / Google Scholar 主页 → 稳定
 *       {ok,data,reason}；来源不支持 = 数据（200 + ok:true + data.supported:false），
 *       网络失败 / 无 DOI 页面 → 可读 reason，绝不吞成空。
 *   (b) /graph 节点：firstSeen / createdAt / roles（role_set + 角色边 from/to）。
 *   (c) 审阅队列：每行 searchText（论文标题 / citekey / 条目标题 / 文件名 / reason / 路径），
 *       q 命中论文标题。
 *   (d) kb-literature：status 语义（label / meaning / reviewed）；kb-source 接受路径 / 文件名。
 *   (e) kb-config：entries / composer / newBadgeDays(3·5·7·14·30，默认 7) / tabOrder 默认值，
 *       旧 newNodeDays 迁移，写读往返。
 *
 * 用法：node test/test_host_r2_contracts.mjs
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = dirname(HERE);
const REAL_MODULE = join(PLUGIN_DIR, "lib", "index.js");
const REAL_API = join(PLUGIN_DIR, "lib", "kb-api.mjs");

/* ---------------- fixture 知识库 ---------------- */
const FIX = join(tmpdir(), "kb_r2_host_fixture");
rmSync(FIX, { recursive: true, force: true });
const HOME = join(FIX, "home");
const SG = join(FIX, "scholar_graph");
for (const dir of [
  join(FIX, "10_literature", "summaries"),
  join(FIX, "10_literature", "meta"),
  join(FIX, "10_literature", "text"),
  join(FIX, "_meta", "review_queue"),
  join(FIX, "20_concepts"),
  join(FIX, "config"),
  join(HOME, ".dsh", "storages", "knowledge-base"),
  join(SG, "data"),
  join(SG, "logs"),
  join(SG, "records", "papers"),
  join(SG, "records", "authors")
]) mkdirSync(dir, { recursive: true });

const KEY = "10-9999-fixture-1";
writeFileSync(join(FIX, "config", "schema.yaml"), [
  "types:",
  "  literature_summary:",
  "    status_values: [needs_review, accepted, rejected, superseded]",
  "    required_sections: [Summary, Key findings]",
  "  concept:",
  "    required_sections: [Definition]"
].join("\n"));
writeFileSync(join(FIX, "10_literature", "summaries", KEY + ".md"), [
  "---",
  'id: "literature:' + KEY + '"',
  "type: literature_summary",
  "title: Fixture paper on example regulatory networks",
  "citekey: " + KEY,
  "doi: 10.9999/fixture.1",
  "status: needs_review",
  'reviewed_by: "human"',
  "---",
  "# Summary",
  "Fixture paper 用示例数据重建调控网络。",
  "# Key findings",
  "一作与通讯都来自同一测试室。"
].join("\n"));
writeFileSync(join(FIX, "10_literature", "meta", KEY + ".json"), JSON.stringify({
  title: "Fixture paper: example study",
  journal: "Nature Methods",
  year: 2017,
  doi: "10.9999/fixture.1",
  authors: ["Ada Example", "Bob Example"]
}));
writeFileSync(join(FIX, "10_literature", "text", KEY + ".txt"), "line one\nline two\n");
writeFileSync(join(FIX, "_meta", "review_queue", "2026-01-01_fixture.md"), [
  "---",
  'id: "2026-01-01_fixture"',
  "type: literature_summary",
  "title: 待裁决：literature_summary / literature:" + KEY,
  "target: literature:" + KEY,
  'status: "resolved"',
  "verdict: accept",
  'reviewed_by: "human"',
  "updated: 2026-01-02T00:00:00Z",
  "reason: 摘要与原文一致",
  "---",
  "body"
].join("\n"));
writeFileSync(join(FIX, "20_concepts", "t_cell_exhaustion.md"), [
  "---",
  'id: "concept:t_cell_exhaustion"',
  "type: concept",
  "title: T 细胞耗竭",
  "---",
  "# Definition",
  "x"
].join("\n"));

/* 图谱：ledger 创建时间 + role_set + 角色边（from/to）+ 无时间节点 */
writeFileSync(join(SG, "data", "graph.json"), JSON.stringify({
  generated_at: "2026-11-09T00:00:00Z",
  nodes: [
    { id: "paper:10-9999-fixture-1", type: "paper", label: "Fixture", source_md: "records/papers/" + KEY + ".md", role_set: { first_author: ["author:ada-example"], corresponding: ["author:ada-example"] } },
    { id: "author:ada-example", type: "author", label: "Ada Example", role_set: { first_author: ["paper:10-9999-fixture-1"] } },
    { id: "author:old-node", type: "author", label: "Old Node" },
    { id: "paper:no-ledger", type: "paper", label: "No Ledger", created_at: "2026-05-05T00:00:00Z" },
    { id: "author:edge-man", type: "author", label: "Edge Man" },
    { id: "paper:edge-paper", type: "paper", label: "Edge Paper", created_at: "2026-06-06T00:00:00Z" }
  ],
  edges: [
    { id: "e1", type: "AUTHORED", from: "author:ada-example", to: "paper:10-9999-fixture-1" },
    { id: "e2", type: "CO_FIRST_AUTHOR_OF", from: "author:edge-man", to: "paper:edge-paper", role: "co_first_author", role_source: "publisher-footer" }
  ]
}));
writeFileSync(join(SG, "logs", "changes.jsonl"), [
  JSON.stringify({ ts: "2026-11-08T10:00:00Z", op: "create", target: "author:ada-example" }),
  JSON.stringify({ ts: "2026-11-09T10:00:00Z", op: "update", target: "author:ada-example" }),
  JSON.stringify({ ts: "2026-10-20T10:00:00Z", op: "add.paper", target: "paper:10-9999-fixture-1" }),
  JSON.stringify({ ts: "2026-11-01T10:00:00Z", op: "prune.delete", target: "author:old-node" }),
  "not json at all"
].join("\n") + "\n");
writeFileSync(join(SG, "records", "papers", "10-9999-fixture-1.md"), [
  "---",
  "title: Fixture paper: example study",
  "doi: 10.9999/fixture.1",
  "---",
  "body"
].join("\n"));

process.env.SG_KB_ROOT = FIX;
process.env.HOME = HOME;
process.env.KB_STATE_DIR = join(HOME, ".dsh", "storages", "knowledge-base");
process.env.KB_SOURCES_DIR = join(HOME, ".dsh", "storages", "knowledge-base");
const { createKbApi } = await import(pathToFileURL(REAL_API).href);
const { __b4Internals: X, handler } = await import(pathToFileURL(REAL_MODULE).href);
const api = createKbApi({ kbRoot: FIX });

let pass = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log("ok   " + name);
  } catch (error) {
    failures.push(name + " :: " + error.message);
    console.log("FAIL " + name + " :: " + error.message);
  }
}

/* ---------------- helpers ---------------- */
const fakeReq = (body, opts) => {
  const options = opts || {};
  const text = body === undefined ? "" : (typeof body === "string" ? body : JSON.stringify(body));
  const chunks = text.length === 0 ? [] : [Buffer.from(text, "utf8")];
  return {
    method: options.method || "POST",
    url: options.url || "/api/scholar-graph/kb-settings",
    headers: text.length === 0 ? {} : { "content-length": String(Buffer.byteLength(text)) },
    [Symbol.asyncIterator]() {
      let index = 0;
      return { next: async () => (index < chunks.length ? { value: chunks[index++], done: false } : { value: undefined, done: true }) };
    }
  };
};
const fakeRes = () => {
  const res = {
    status: null,
    headers: {},
    body: null,
    setHeader(name, value) { res.headers[name.toLowerCase()] = value; },
    writeHead(status, headers) { res.status = status; Object.assign(res.headers, headers || {}); },
    end(text) { res.body = typeof text === "string" ? JSON.parse(text) : null; }
  };
  return res;
};
const callGet = async (path, query) => {
  const res = fakeRes();
  const url = "/api/scholar-graph/" + path + (query ? "?" + new URLSearchParams(query).toString() : "");
  await handler(fakeReq(undefined, { method: "GET", url }), res);
  return res;
};
const callPost = async (path, body) => {
  const res = fakeRes();
  await handler(fakeReq(body, { url: "/api/scholar-graph/" + path }), res);
  return res;
};
const settle = async (promise) => {
  try {
    return await promise;
  } catch (error) {
    return { status: typeof error.status === "number" ? error.status : 500, body: { ok: false, error: { code: error.code, message: error.message } } };
  }
};
const reply = (data, code) => ({ code: code === undefined ? 0 : code, signal: null, overflow: false, stderrBytes: 0, stdout: JSON.stringify(data) });
function makeSpawn(over) {
  const calls = [];
  const fn = async (python, argv, timeoutMs, maxBytes, env) => {
    calls.push({ python, argv: argv.slice(), timeoutMs, maxBytes, env });
    return (typeof over === "function" ? await over(python, argv) : over) || { code: 0, signal: null, overflow: false, stderrBytes: 0, stdout: "{}" };
  };
  return { spawn: fn, calls };
}
const offlineFetch = async () => { throw new Error("offline fixture"); };

const settingsFile = join(HOME, ".dsh", "storages", "knowledge-base", "config.json");

/* ================= (c) 审阅队列 ================= */
await check("review-queue：每行带 searchText / 论文标题 / citekey / 记录文件名", async () => {
  const res = await api.endpoints["kb-review-queue"](new URLSearchParams());
  assert.equal(res.status, 200);
  const row = res.body.data.rows.find((entry) => entry.target === "literature:" + KEY);
  assert.ok(row, "fixture 记录必须在队列里");
  assert.equal(row.recordFileName, "2026-01-01_fixture.md");
  assert.equal(row.citekey, KEY);
  assert.match(row.paperTitle, /Fixture/);
  assert.equal(row.targetType, "literature");
  assert.ok(row.searchText.includes(KEY));
  assert.ok(row.searchText.includes("example study"), "论文标题必须在 searchText 里");
  assert.ok(row.searchText.includes("2026-01-01_fixture.md"));
});

await check("review-queue：q 命中论文标题（大写 Fixture）与条目标题，未命中返回 0", async () => {
  const hit = await api.endpoints["kb-review-queue"](new URLSearchParams({ q: "Fixture" }));
  assert.equal(hit.body.data.rows.length, 1);
  assert.equal(hit.body.data.counts.matched, 1);
  const hit2 = await api.endpoints["kb-review-queue"](new URLSearchParams({ q: "T 细胞耗竭" }));
  assert.equal(hit2.body.data.rows.length, 0, "概念条目没有队列记录");
  const miss = await api.endpoints["kb-review-queue"](new URLSearchParams({ q: "zzz-no-such-thing" }));
  assert.equal(miss.body.data.rows.length, 0);
});

/* ================= (d) literature + source ================= */
await check("literature：status 语义字段（label / meaning / reviewed）+ 审阅记录", async () => {
  const res = await api.endpoints["kb-literature"](new URLSearchParams());
  const row = res.body.data.rows.find((entry) => entry.citekey === KEY);
  assert.ok(row);
  // 双轴：生命周期字符串 + 人是否签字，两者互不推导（本库常见 reviewed=true 而 status 仍是 needs_review）
  assert.equal(row.status, "needs_review", "status 是生命周期字符串");
  assert.equal(row.statusDetail.status, "needs_review");
  assert.equal(row.statusLabel, "未推进（AI 稿）");
  assert.match(row.statusMeaning, /生命周期/);
  assert.deepEqual(res.body.data.lifecycleCounts, { needsReview: 1, eligible: 1, unreviewed: 0, accepted: 0 });
  assert.equal(row.reviewed, true, "reviewed_by: human ⇒ 人已签字");
  assert.equal(row.reviewedBy, "human");
  assert.equal(row.statusReviewed, true);
  assert.equal(row.statusDetail.reviewed, true);
  assert.equal(row.inReviewQueue, true);
  assert.equal(row.reviewVerdict, "accept");
  assert.equal(row.summaryStatus, "needs_review", "旧字段保留兼容");
});

await check("kb-source：路径 / 裸文件名都能解析（原文对照不再缺 path 参数）", async () => {
  const byPath = await api.endpoints["kb-source"](new URLSearchParams({ path: "10_literature/text/" + KEY + ".txt" }));
  assert.equal(byPath.status, 200);
  assert.equal(byPath.body.data.resolvedFrom, "path");
  assert.match(byPath.body.data.lines.map((line) => line.text).join("\n"), /line one/);
  const byName = await api.endpoints["kb-source"](new URLSearchParams({ path: KEY + ".txt" }));
  assert.equal(byName.status, 200);
  assert.equal(byName.body.data.citekey, KEY);
  const missing = await settle(api.endpoints["kb-source"](new URLSearchParams({})));
  assert.equal(missing.status, 400);
  assert.match(missing.body.error.message, /citekey 或 path/);
  const unknown = await settle(api.endpoints["kb-source"](new URLSearchParams({ path: "no-such-file.txt" })));
  assert.ok(unknown.status >= 400 && unknown.status < 500, "未知路径必须是可读 4xx");
  assert.match(unknown.body.error.message, /no-such-file\.txt/);
});

/* ================= (e) settings ================= */
await check("kb-config：缺省值完整（entries / composer / newBadgeDays=7 / tabOrder / 档位）", async () => {
  const res = await callGet("kb-config");
  assert.equal(res.status, 200);
  const data = res.body.data;
  assert.equal(data.settings.newBadgeDays, 7);
  assert.equal(data.settings.pageMode, "full", "默认全高布局");
  assert.deepEqual(data.settings.entries, { sidebar: true, topbar: true, rightbar: false });
  assert.deepEqual(data.settings.composer, { show: true });
  assert.equal(data.settings.tabOrder.length, 7);
  assert.deepEqual(data.settings.tabOrder, ["overview", "inbox", "review", "literature", "sources", "compare", "graph"], "R15：文献源在文献库与对照之间，diagnostics 已移除");
  assert.equal(data.settings.tabOrder.includes("diagnostics"), false);
  assert.deepEqual(data.settings.enabledTabs, data.settings.tabOrder, "默认七个页签全开");
  assert.deepEqual(data.badgeDayTiers, [3, 5, 7, 14, 30]);
  assert.equal(data.settingsPath, settingsFile);
  assert.equal(data.settingsRaw, null, "文件不存在时 raw 为 null");
});

await check("kb-config：旧 newNodeDays 迁移 + 未知字段保留报告", async () => {
  writeFileSync(settingsFile, JSON.stringify({
    defaultTab: "review",
    newNodeDays: 14,
    entries: { sidebar: false },
    zzzLegacy: 1
  }));
  const res = await callGet("kb-config");
  const data = res.body.data;
  assert.equal(data.settings.newBadgeDays, 14);
  assert.equal(data.settings.defaultTab, "review");
  assert.equal(data.settings.entries.sidebar, false);
  assert.equal(data.settings.entries.topbar, true, "未给的键回落默认");
  assert.equal(data.settings.entries.rightbar, false);
  assert.ok(data.settings.migrated !== undefined, "迁移必须留痕");
});

await check("kb-config 旧 tabOrder 迁移：diagnostics 移除、自动补 sources、defaultTab 回落 overview", async () => {
  writeFileSync(settingsFile, JSON.stringify({
    defaultTab: "diagnostics",
    enabledTabs: ["overview", "review", "literature", "compare", "inbox", "diagnostics", "graph"],
    tabOrder: ["overview", "review", "literature", "compare", "inbox", "diagnostics", "graph"]
  }, null, 2) + "\n");
  const res = await callGet("kb-config");
  assert.equal(res.status, 200);
  const settings = res.body.data.settings;
  assert.equal(settings.defaultTab, "overview", "diagnostics 默认页签必须迁移到 overview");
  assert.equal(settings.tabOrder.includes("diagnostics"), false);
  assert.equal(settings.tabOrder.length, 7);
  assert.equal(settings.tabOrder.includes("sources"), true, "旧配置必须自动补上文献源");
  assert.equal(settings.enabledTabs.includes("diagnostics"), false);
  assert.equal(settings.enabledTabs.includes("sources"), true, "旧配置里默认开启文献源");
  assert.equal(settings.migrated.tabs, true);
});

await check("kb-config 显式关掉 sources 的配置保持关闭（迁移只针对旧 diagnostics 文件）", async () => {
  writeFileSync(settingsFile, JSON.stringify({
    defaultTab: "overview",
    enabledTabs: ["overview", "inbox", "review", "literature"],
    tabOrder: ["overview", "inbox", "review", "literature", "sources", "compare", "graph"]
  }, null, 2) + "\n");
  const res = await callGet("kb-config");
  assert.equal(res.body.data.settings.enabledTabs.includes("sources"), false, "用户显式关闭的页签不得被迁移重新打开");
  assert.equal(res.body.data.settings.migrated.tabs, false);
  await callPost("kb-settings", { enabledTabs: ["overview", "inbox", "review", "literature", "sources", "compare", "graph"] });
});

await check("kb-settings 接受 sources 并落盘（默认页签 = sources，排序含 sources）", async () => {
  const written = await callPost("kb-settings", {
    defaultTab: "sources",
    enabledTabs: ["overview", "inbox", "review", "literature", "sources", "compare", "graph"],
    tabOrder: ["sources", "graph", "overview"]
  });
  assert.equal(written.status, 200, JSON.stringify(written.body));
  assert.equal(written.body.data.settings.defaultTab, "sources");
  assert.deepEqual(written.body.data.migrations, []);
  const disk = JSON.parse(readFileSync(settingsFile, "utf8"));
  assert.equal(disk.defaultTab, "sources");
  assert.equal(disk.enabledTabs.includes("sources"), true);
  assert.deepEqual(disk.tabOrder.slice(0, 3), ["sources", "graph", "overview"]);
  const readBack = await callGet("kb-config");
  assert.equal(readBack.body.data.settings.defaultTab, "sources");
  assert.equal(readBack.body.data.settings.tabOrder[0], "sources");
});

await check("kb-settings 旧 diagnostics 写入被容错迁移（200 + migrations 留痕，不落盘）", async () => {
  const res = await callPost("kb-settings", {
    defaultTab: "diagnostics",
    enabledTabs: ["overview", "diagnostics", "graph"],
    tabOrder: ["diagnostics", "overview"]
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.settings.defaultTab, "overview");
  assert.equal(res.body.data.settings.tabOrder.includes("diagnostics"), false);
  assert.equal(res.body.data.settings.enabledTabs.includes("diagnostics"), false);
  assert.equal(res.body.data.settings.enabledTabs.includes("sources"), true, "带旧 id 的写入同样补 sources");
  const disk = JSON.parse(readFileSync(settingsFile, "utf8"));
  assert.equal(JSON.stringify(disk).includes("diagnostics"), false, "diagnostics 不得落盘");
  assert.equal(Array.isArray(res.body.data.migrations) && res.body.data.migrations.length >= 1, true, "迁移必须留痕");
  await callPost("kb-settings", {
    defaultTab: "overview",
    enabledTabs: ["overview", "inbox", "review", "literature", "sources", "compare", "graph"],
    tabOrder: ["overview", "inbox", "review", "literature", "sources", "compare", "graph"]
  });
});

await check("kb-config 写读往返：entries / composer / newBadgeDays / tabOrder 落盘并可读回", async () => {
  const written = await callPost("kb-settings", {
    entries: { rightbar: true },
    composer: { show: false },
    newBadgeDays: 3,
    pageMode: "shell",
    tabOrder: ["graph", "overview"]
  });
  assert.equal(written.status, 200);
  const disk = JSON.parse(readFileSync(settingsFile, "utf8"));
  assert.equal(disk.newBadgeDays, 3);
  assert.equal(disk.newNodeDays, 3, "旧键必须同步镜像，旧客户端才不会读到旧值");
  assert.equal(disk.entries.rightbar, true);
  assert.equal(disk.composer.show, false);
  assert.equal(disk.pageMode, "shell");
  assert.deepEqual(disk.tabOrder.slice(0, 2), ["graph", "overview"]);
  assert.equal(disk.tabOrder.length, 7);
  const readBack = await callGet("kb-config");
  assert.equal(readBack.body.data.settings.newBadgeDays, 3);
  assert.equal(readBack.body.data.settings.entries.rightbar, true);
  assert.equal(readBack.body.data.settings.composer.show, false);
  assert.equal(readBack.body.data.settings.pageMode, "shell");
});

await check("kb-config pageMode=scroll（R14 第三值）：落盘 + GET 读回，默认仍是 full", async () => {
  const written = await callPost("kb-settings", { pageMode: "scroll" });
  assert.equal(written.status, 200);
  const disk = JSON.parse(readFileSync(settingsFile, "utf8"));
  assert.equal(disk.pageMode, "scroll", "scroll 必须原样落盘");
  const readBack = await callGet("kb-config");
  assert.equal(readBack.body.data.settings.pageMode, "scroll", "读回不能被回落成 full");
  // normalizeSettings 直接吃 scroll（不只是 POST 通道）：把 scroll 写进磁盘再读 GET。
  const raw = JSON.parse(readFileSync(settingsFile, "utf8"));
  raw.pageMode = "scroll";
  writeFileSync(settingsFile, JSON.stringify(raw, null, 2) + "\n");
  const fromDisk = await callGet("kb-config");
  assert.equal(fromDisk.body.data.settings.pageMode, "scroll", "磁盘上的 scroll 必须被 normalizeSettings 保留");
  raw.pageMode = "wide";
  writeFileSync(settingsFile, JSON.stringify(raw, null, 2) + "\n");
  const wide = await callGet("kb-config");
  assert.equal(wide.body.data.settings.pageMode, "full", "未知值仍回落默认 full");
  const restored = await callPost("kb-settings", { pageMode: "full" });
  assert.equal(restored.status, 200);
});

await check("kb-config 非法值：newBadgeDays 9 / entries 非布尔 / tab 未知 → 400 且不落盘", async () => {
  const before = readFileSync(settingsFile, "utf8");
  const bad1 = await callPost("kb-settings", { newBadgeDays: 9 });
  assert.equal(bad1.status, 400);
  assert.match(bad1.body.error.message, /3\|5\|7\|14\|30/);
  const bad2 = await callPost("kb-settings", { entries: { sidebar: "yes" } });
  assert.equal(bad2.status, 400);
  const bad3 = await callPost("kb-settings", { tabOrder: ["nope"] });
  assert.equal(bad3.status, 400);
  const bad4 = await callPost("kb-settings", { pageMode: "wide" });
  assert.equal(bad4.status, 400);
  for (const bad of ["Scroll", "scroll ", "vertical"]) {
    const res = await callPost("kb-settings", { pageMode: bad });
    assert.equal(res.status, 400, "非法 pageMode 必须 400：" + JSON.stringify(bad));
    assert.match(res.body.error.message, /scroll/);
  }
  assert.equal(readFileSync(settingsFile, "utf8"), before, "被拒绝的写入不许改文件");
});

/* ================= (a) lookup / add-nodes ================= */
await check("resolveIdentifier：doi.org / 出版社 URL / arXiv 不联网即可得 DOI", async () => {
  const doi = await X.resolveIdentifier("https://doi.org/10.9999/fixture.2", { fetch: offlineFetch });
  assert.equal(doi.supported, true);
  assert.equal(doi.kind, "paper");
  assert.equal(doi.identifier, "10.9999/fixture.2");
  const nature = await X.resolveIdentifier("https://www.nature.com/articles/s41586-026-00000-1", { fetch: offlineFetch });
  assert.equal(nature.identifier, "10.1038/s41586-026-00000-1");
  const arxiv = await X.resolveIdentifier("https://arxiv.org/abs/2101.00001v2", { fetch: offlineFetch });
  assert.equal(arxiv.identifier, "10.48550/arXiv.2101.00001");
  const direct = await X.resolveIdentifier("10.9999/fixture.1", { fetch: offlineFetch });
  assert.equal(direct.note, "doi");
});

await check("resolveIdentifier：PMID 走 NCBI idconv，Scholar 主页取姓名", async () => {
  const fetchImpl = async (url) => {
    if (url.startsWith("https://www.ncbi.nlm.nih.gov/pmc/utils/idconv/")) {
      return { ok: true, status: 200, url, text: async () => JSON.stringify({ status: "ok", records: [{ doi: "10.9999/fixture.1" }] }) };
    }
    if (url.includes("scholar.google.com/citations")) {
      return { ok: true, status: 200, url, text: async () => '<html><p class="gsc_prf_in">Ada&nbsp;Example</p></html>' };
    }
    throw new Error("unexpected url " + url);
  };
  const pmid = await X.resolveIdentifier("https://pubmed.ncbi.nlm.nih.gov/28991892/", { fetch: fetchImpl });
  assert.equal(pmid.supported, true);
  assert.equal(pmid.identifier, "10.9999/fixture.1");
  assert.equal(pmid.note, "ncbi-idconv");
  const scholar = await X.resolveIdentifier("https://scholar.google.com/citations?user=abcdefgh", { fetch: fetchImpl });
  assert.equal(scholar.supported, true);
  assert.equal(scholar.kind, "author");
  assert.equal(scholar.identifier, "Ada Example");
});

await check("resolveIdentifier：未知页面有 citation_doi 取 DOI；没有 DOI 给可读 reason；网络失败不抛", async () => {
  const withMeta = async (url) => ({
    ok: true, status: 200, url,
    text: async () => '<html><meta name="citation_doi" content="10.9999/r2.0001"></html>'
  });
  const meta = await X.resolveIdentifier("https://example.org/paper", { fetch: withMeta });
  assert.equal(meta.identifier, "10.9999/r2.0001");
  const empty = async (url) => ({ ok: true, status: 200, url, text: async () => "<html>nothing here</html>" });
  const none = await X.resolveIdentifier("https://example.org/paper", { fetch: empty });
  assert.equal(none.supported, false);
  assert.match(none.reason, /DOI/);
  const broken = await X.resolveIdentifier("https://example.org/paper", { fetch: offlineFetch });
  assert.equal(broken.supported, false);
  assert.match(broken.reason, /offline fixture/);
});

await check("lookup：论文 URL 先解析成 DOI 再 spawn，data 带 supported / resolvedFrom", async () => {
  const s = makeSpawn(reply({ ok: true, data: { input: KEY, kind: "paper", existing: false } }));
  const res = await X.buildLookup(new URLSearchParams({ input: "https://doi.org/10.9999/fixture.2" }),
    { spawn: s.spawn, fetch: offlineFetch });
  assert.equal(res.status, 200);
  const argv = s.calls[0].argv;
  assert.equal(argv[argv.indexOf("--input") + 1], "10.9999/fixture.2", "脚本必须收到 DOI，而不是 URL");
  assert.equal(argv[argv.indexOf("--kind") + 1], "paper");
  assert.equal(res.body.data.supported, true);
  assert.equal(res.body.data.resolvedFrom, "https://doi.org/10.9999/fixture.2");
  assert.equal(res.body.data.resolution.resolved, true);
});

await check("lookup：来源不支持 → 200 + ok + data.supported:false（不再吞成空 data）", async () => {
  const s = makeSpawn(reply({ ok: false, error: { code: "unsupported_source", message: "no API", status: 200 } }));
  const res = await X.buildLookup(new URLSearchParams({ input: "https://example.org/paper" }),
    { spawn: s.spawn, fetch: offlineFetch });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.data.supported, false);
  assert.equal(res.body.data.error.code, "unsupported_source");
  assert.equal(typeof res.body.reason, "string");
  assert.equal(res.body.data.reason, res.body.reason);
});

await check("lookup：429 预算 / 502 源失败仍是 HTTP 错误（宿主故障 ≠ 来源不支持）", async () => {
  const budget = makeSpawn(reply({ ok: false, error: { code: "network_budget", message: "out", status: 429 } }, 3));
  const a = await X.buildLookup(new URLSearchParams({ input: "10.1/x" }), { spawn: budget.spawn });
  assert.equal(a.status, 429);
  const failed = makeSpawn(reply({ ok: false, error: { code: "lookup_source_failed", message: "down", status: 502 } }, 3));
  const b = await X.buildLookup(new URLSearchParams({ input: "10.1/x" }), { spawn: failed.spawn });
  assert.equal(b.status, 502);
});

await check("add-nodes：URL 行解析成 DOI 交给脚本，回报仍用用户输入的字符串", async () => {
  const s = makeSpawn((python, argv) => {
    const item = argv[argv.indexOf("--item") + 1];
    const kind = item.split(":")[0];
    const identifier = item.slice(kind.length + 1);
    return reply({
      ok: true,
      dry_run: true,
      applied: false,
      items: [{ item, kind, identifier, status: "planned", node_id: null, record: null, detail: null, exit_code: 0 }],
      summary: { requested: 1, planned: 1, added: 0, skipped_exists: 0, needs_orcid: 0, failed: 0, requests: 0 }
    });
  });
  const res = await settle(X.handleAddNodes(
    fakeReq({ items: [{ kind: "paper", identifier: "https://www.nature.com/articles/s41586-026-00000-1" }] }),
    { spawn: s.spawn, fetch: offlineFetch }
  ));
  assert.equal(res.status, 200);
  const argv = s.calls[0].argv;
  assert.equal(argv[argv.indexOf("--item") + 1], "paper:10.1038/s41586-026-00000-1");
  assert.equal(res.body.items[0].identifier, "https://www.nature.com/articles/s41586-026-00000-1");
  assert.equal(res.body.items[0].resolved_identifier, "10.1038/s41586-026-00000-1");
});

await check("add-nodes：无法解析的 URL → 逐条失败原因（不 spawn、不静默丢行）", async () => {
  const s = makeSpawn(reply({ ok: true, items: [], summary: {} }));
  const res = await settle(X.handleAddNodes(
    fakeReq({ items: [{ kind: "paper", identifier: "https://example.org/no-doi" }] }),
    { spawn: s.spawn, fetch: offlineFetch }
  ));
  assert.equal(res.status, 200);
  assert.equal(s.calls.length, 0, "全都解析不了就不必起脚本");
  assert.equal(res.body.ok, false);
  assert.equal(res.body.items.length, 1);
  assert.equal(res.body.items[0].status, "failed");
  assert.match(res.body.items[0].detail, /offline fixture|DOI/);
  assert.equal(res.body.summary.failed, 1);
});

/* ================= (b) /graph 元数据 ================= */
await check("/graph：firstSeen / createdAt 取 ledger 最早创建（update 不算），缺失回退", async () => {
  const res = await callGet("graph");
  assert.equal(res.status, 200);
  // /graph 直接返回图对象（不是 {ok,data} 包装），与首轮契约一致。
  const nodes = (res.body.data ?? res.body).nodes;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const paper = byId.get("paper:10-9999-fixture-1");
  assert.equal(paper.firstSeen, "2026-10-20T10:00:00.000Z");
  assert.equal(paper.createdAt, "2026-10-20T10:00:00.000Z");
  assert.equal(paper.timeSource.createdAt, "ledger");
  const author = byId.get("author:ada-example");
  assert.equal(author.firstSeen, "2026-11-08T10:00:00.000Z", "11-09 的 update 不得当作创建时间");
  const old = byId.get("author:old-node");
  assert.equal(old.firstSeen, null);
  assert.equal(old.createdAt, null);
  assert.deepEqual(old.roles, []);
  const graphOnly = byId.get("paper:no-ledger");
  assert.equal(graphOnly.createdAt, "2026-05-05T00:00:00.000Z");
  assert.equal(graphOnly.timeSource.createdAt, "graph");
});

await check("/graph：roles 来自 role_set 与角色边（from/to），按固定顺序", async () => {
  const res = await callGet("graph");
  const graph = res.body.data ?? res.body;
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  assert.deepEqual(byId.get("paper:10-9999-fixture-1").roles, ["first_author", "corresponding"]);
  assert.deepEqual(byId.get("author:ada-example").roles, ["first_author"]);
  // 只有边、没有 role_set：from/to 两端都要拿到角色，且 co_first 映射成客户端认的拼写
  assert.deepEqual(byId.get("author:edge-man").roles, ["co_first_author"]);
  assert.deepEqual(byId.get("paper:edge-paper").roles, ["co_first_author"]);
});

await check("负控：拆掉 ledger 时间链 → firstSeen 断言必须转红", async () => {
  const dir = join(tmpdir(), "kb_r2_neg");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const source = readFileSync(REAL_MODULE, "utf8");
  const anchor = "const ledgerTs = times.get(id) ?? null;";
  assert.equal(source.split(anchor).length - 1, 1, "负控锚点必须唯一");
  const copy = join(dir, "index.mjs");
  writeFileSync(copy, source.replace(anchor, "const ledgerTs = null;"));
  symlinkSync(REAL_API, join(dir, "kb-api.mjs"));
  symlinkSync(join(PLUGIN_DIR, "lib", "kb-match.mjs"), join(dir, "kb-match.mjs"));
symlinkSync(join(PLUGIN_DIR, "lib", "standalone-server.mjs"), join(dir, "standalone-server.mjs"));
symlinkSync(join(PLUGIN_DIR, "lib", "kb-env.mjs"), join(dir, "kb-env.mjs"));
  const mod = await import(pathToFileURL(copy).href);
  const graph = JSON.parse(readFileSync(join(SG, "data", "graph.json"), "utf8"));
  const annotated = await mod.__b4Internals.annotateGraphNodes(graph);
  const paper = annotated.nodes.find((node) => node.id === "paper:10-9999-fixture-1");
  assert.notEqual(paper.firstSeen, "2026-10-20T10:00:00.000Z", "拆掉 ledger 之后 must 不再命中");
});

/* ================= 收尾 ================= */
console.log("");
console.log("[r2-host-contracts] PASS " + pass + "/" + (pass + failures.length));
if (failures.length > 0) {
  console.log("[r2-host-contracts] 失败明细：");
  for (const line of failures) console.log("  x " + line);
}
process.exit(failures.length === 0 ? 0 : 1);
