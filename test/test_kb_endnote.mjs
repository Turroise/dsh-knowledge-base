#!/usr/bin/env node
/*
 * H3 · EndNote 互通（R15-T3）：RIS/XML golden、预览队列、KB 条目导出、上传复用。
 *
 * 全部离线：fixture 知识库在 /tmp；预览队列写 /tmp storarge；不联网、不写真实 KB。
 *
 * 用法：node test/test_kb_endnote.mjs
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = dirname(HERE);
const GOLD = join(HERE, "golden", "endnote");

const FIX = join(tmpdir(), "kb_t49_endnote");
rmSync(FIX, { recursive: true, force: true });
const KB = join(FIX, "kb");
const STORE = join(FIX, "store");
mkdirSync(join(KB, "scholar_graph", "records", "papers"), { recursive: true });
mkdirSync(join(KB, "scholar_graph", "data"), { recursive: true });
process.env.SG_KB_ROOT = KB;
process.env.KB_SOURCES_DIR = STORE;

writeFileSync(join(KB, "scholar_graph", "records", "papers", "10-1000-golden-1.md"), `---
id: paper:10-1000-golden-1
id_source: doi
doi: "10.1000/golden.1"
title: "A golden RIS paper about chromatin"
authors:
  - "Lovelace, Ada"
  - "Hopper, Grace"
authors_resolved: []
year: 2021
journal: "Journal of Golden Tests"
status: published
keywords:
  - "chromatin"
  - "golden"
---

# A golden RIS paper about chromatin
`, "utf8");

writeFileSync(join(KB, "scholar_graph", "records", "papers", "10.1000-golden.2.md"), `---
id: paper:10-1000-golden-2
doi: "10.1000/golden.2"
title: "Dot-named record paper with a sufficiently long title"
authors:
  - "Dot, Dora"
year: 2019
journal: "Mixed Convention Journal"
status: published
keywords: []
---

# Dot-named record
`, "utf8");

writeFileSync(join(KB, "scholar_graph", "data", "graph.json"), JSON.stringify({
  nodes: [
    { id: "paper:10-1000-golden-1", label: "A golden RIS paper about chromatin" },
    { id: "paper:10-1000-other-2", label: "Another fixture paper with a long enough title plus extra alpha" },
    { id: "paper:10-1000-other-3", label: "Another fixture paper with a long enough title plus extra beta" }
  ],
  edges: []
}), "utf8");

const { parseRis, parseEndnoteXml, toRis, toEndnoteXml, parseEndnote } = await import(pathToFileURL(join(PLUGIN, "lib", "kb-sources", "endnote.mjs")).href);
const { createPreviewQueue } = await import(pathToFileURL(join(PLUGIN, "lib", "kb-sources", "preview.mjs")).href);
const { handler } = await import(pathToFileURL(join(PLUGIN, "lib", "index.js")).href);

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

const RIS_TEXT = readFileSync(join(GOLD, "sample.ris"), "utf8");
const XML_TEXT = readFileSync(join(GOLD, "sample.xml"), "utf8");
const EXPORT_ENTRY = JSON.parse(readFileSync(join(GOLD, "export-entry.json"), "utf8"));
const GOLDEN_RIS = JSON.parse(readFileSync(join(GOLD, "parse-ris.golden.json"), "utf8"));
const GOLDEN_XML = JSON.parse(readFileSync(join(GOLD, "parse-xml.golden.json"), "utf8"));
const GOLDEN_EXPORT_RIS = readFileSync(join(GOLD, "export.golden.ris"), "utf8");
const GOLDEN_EXPORT_XML = readFileSync(join(GOLD, "export.golden.xml"), "utf8");

function core(entry) {
  return {
    type: entry.type,
    title: entry.title,
    authors: entry.authors,
    year: entry.year,
    journal: entry.journal,
    doi: entry.doi,
    keywords: entry.keywords,
    abstract: entry.abstract,
    volume: entry.volume,
    issue: entry.issue,
    pages: entry.pages
  };
}

/* ---------------- 1. golden：解析 ---------------- */
await check("golden · RIS：两条记录，字段与 parse-ris.golden.json 逐字段相等", () => {
  const parsed = parseRis(RIS_TEXT);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.count, GOLDEN_RIS.count);
  assert.deepEqual(parsed.entries.map(core), GOLDEN_RIS.entries);
});

await check("golden · EndNote XML：实体解码/ref-type/期刊，与 parse-xml.golden.json 相等", () => {
  const parsed = parseEndnoteXml(XML_TEXT);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.count, GOLDEN_XML.count);
  assert.deepEqual(parsed.entries.map(core), GOLDEN_XML.entries);
});

/* ---------------- 2. golden：导出 ---------------- */
await check("golden · 导出 RIS：与 export.golden.ris 逐字节相等（TY/字段顺序稳定）", () => {
  assert.equal(toRis(EXPORT_ENTRY), GOLDEN_EXPORT_RIS);
});

await check("golden · 导出 XML：与 export.golden.xml 逐字节相等，且能被自己的解析器读回", () => {
  const xml = toEndnoteXml([EXPORT_ENTRY]);
  assert.equal(xml, GOLDEN_EXPORT_XML);
  const back = parseEndnoteXml(xml);
  assert.equal(back.ok, true);
  assert.equal(back.entries[0].title, EXPORT_ENTRY.title);
  assert.equal(back.entries[0].doi, EXPORT_ENTRY.doi);
  assert.deepEqual(back.entries[0].authors, EXPORT_ENTRY.authors);
});

await check("round-trip · 导出 RIS → parseRis 还原标题/作者/年/DOI/摘要/关键词", () => {
  const back = parseRis(toRis(EXPORT_ENTRY));
  assert.equal(back.ok, true);
  assert.deepEqual(core(back.entries[0]), core({ ...EXPORT_ENTRY, type: "JOUR", journal: EXPORT_ENTRY.journal, pages: EXPORT_ENTRY.pages }));
});

await check("导出转义 · 标题里的 & < > \" 在 XML 里被转义且能读回", () => {
  const tricky = { type: "JOUR", title: "A & B <C> \"D\"", authors: ["O'Neil, Eugene"], year: 2020 };
  const xml = toEndnoteXml([tricky]);
  assert.equal(xml.includes("&amp;"), true);
  const back = parseEndnoteXml(xml);
  assert.equal(back.entries[0].title, tricky.title);
  assert.deepEqual(back.entries[0].authors, ["O'Neil, Eugene"]);
  const ris = toRis(tricky);
  assert.equal(ris.includes("\n"), true);
  assert.equal(parseRis(ris).entries[0].title, tricky.title);
});

/* ---------------- 3. 预览队列 ---------------- */
const queue = createPreviewQueue({ storageDir: STORE, kbRoot: KB });

await check("预览队列 · RIS 阶段：3 条 → new/existing/ambiguous 分类 + 0600 落盘", async () => {
  const text = [
    "TY  - JOUR",
    "TI  - A golden RIS paper about chromatin",
    "AU  - Lovelace, Ada",
    "PY  - 2021",
    "DO  - 10.1000/golden.1",
    "ER  - ",
    "TY  - JOUR",
    "TI  - Another fixture paper with a long enough title",
    "AU  - Nobody, Nemo",
    "PY  - 2001",
    "ER  - ",
    "TY  - JOUR",
    "TI  - Completely brand new imported paper about genomes",
    "AU  - New, Nina",
    "PY  - 2024",
    "ER  - "
  ].join("\n");
  const res = await queue.buildBatch({ text, filename: "refs.ris" });
  assert.equal(res.status, 200);
  const batch = res.body.data.batch;
  assert.equal(batch.count, 3);
  assert.equal(batch.counts.existing, 1, "DOI 命中已有论文应标 existing");
  assert.equal(batch.counts.ambiguous, 1, "标题被两条已有标题同时包含 → ambiguous（不猜）");
  assert.equal(batch.counts.new, 1);
  assert.equal(batch.entries[0].match.kind, "doi");
  assert.equal(batch.entries[0].match.paperId, "10-1000-golden-1");
  const file = join(STORE, "imports", batch.id + ".json");
  assert.equal(statSync(file).mode & 0o777, 0o600, "阶段文件必须 0600");
  const listed = await queue.list();
  assert.equal(listed.body.data.batches[0].id, batch.id);
  const got = await queue.get(batch.id);
  assert.equal(got.status, 200);
  assert.equal(got.body.data.batch.count, 3);
  const dropped = await queue.drop(batch.id);
  assert.equal(dropped.status, 200);
  assert.equal(existsSync(file), false);
  assert.equal((await queue.get(batch.id)).status, 404);
});

await check("预览队列 · XML 阶段：format 由文件名识别，标题/年/DOI 进入条目", async () => {
  const res = await queue.buildBatch({ text: XML_TEXT, filename: "endnote.xml" });
  assert.equal(res.status, 200);
  const batch = res.body.data.batch;
  assert.equal(batch.format, "xml");
  assert.equal(batch.count, 1);
  assert.equal(batch.entries[0].title, "XML golden paper & friends");
  assert.equal(batch.entries[0].year, 2022);
  assert.equal(batch.entries[0].doi, "10.1000/golden.xml");
});

await check("预览队列 · 坏输入：空 text 400、错误 format 415、非法 batch id 400", async () => {
  assert.equal((await queue.buildBatch({ text: "" })).status, 400);
  assert.equal((await queue.buildBatch({ text: RIS_TEXT, format: "bibtex" })).status, 415);
  assert.equal((await queue.get("../../etc/passwd")).status, 400);
  assert.equal((await queue.drop("not-a-batch")).status, 400);
});

/* ---------------- 4. 导出 KB 条目 ---------------- */
await check("导出 KB 条目 · RIS：读记录 frontmatter，字段与记录一致", async () => {
  const res = await queue.exportPaper({ paper: "10-1000-golden-1", format: "ris" });
  assert.equal(res.status, 200);
  const data = res.body.data;
  assert.equal(data.filename, "10-1000-golden-1.ris");
  assert.match(data.text, /^TY {2}- JOUR$/m);
  assert.match(data.text, /^TI {2}- A golden RIS paper about chromatin$/m);
  assert.match(data.text, /^DO {2}- 10\.1000\/golden\.1$/m);
  assert.match(data.text, /^PY {2}- 2021$/m);
  assert.equal(data.entry.authors.length, 2);
  assert.deepEqual(data.entry.keywords, ["chromatin", "golden"]);
});

await check("导出 KB 条目 · 混合命名：点号记录（10.1000-golden.2）用去点 id 也能唯一解析", async () => {
  const res = await queue.exportPaper({ paper: "10-1000-golden-2", format: "ris" });
  assert.equal(res.status, 200);
  assert.match(res.body.data.text, /^TI {2}- Dot-named record paper/m);
  const byFullName = await queue.exportPaper({ paper: "10.1000-golden.2", format: "ris" });
  assert.equal(byFullName.status, 200);
});

await check("导出 KB 条目 · XML：可被 EndNote XML 解析器读回；未知论文 404；越界 id 400", async () => {
  const xml = await queue.exportPaper({ paper: "10-1000-golden-1", format: "xml" });
  assert.equal(xml.status, 200);
  const back = parseEndnoteXml(xml.body.data.text);
  assert.equal(back.ok, true);
  assert.equal(back.entries[0].title, "A golden RIS paper about chromatin");
  assert.equal((await queue.exportPaper({ paper: "10-9999-missing", format: "ris" })).status, 404);
  assert.equal((await queue.exportPaper({ paper: "../../secret", format: "ris" })).status, 400);
});

/* ---------------- 5. 路由接线（含 /kb-upload 复用） ---------------- */
function fakeReq(method, url, payload) {
  const body = payload === undefined ? "" : typeof payload === "string" ? payload : JSON.stringify(payload);
  /* A real Readable: /kb-upload reads the request as a byte stream (req.on data/end),
     so a hand-rolled object would hang the route instead of exercising it. */
  const stream = Readable.from(body.length > 0 ? [Buffer.from(body)] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = body.length > 0 ? { "content-length": String(Buffer.byteLength(body)) } : {};
  return stream;
}
function fakeRes() {
  const res = {
    status: null,
    headers: null,
    body: null,
    writableEnded: false,
    setHeader(name, value) { res.headers = Object.assign({}, res.headers, { [name]: value }); },
    writeHead(status, headers) { res.status = status; res.headers = Object.assign({}, res.headers, headers || {}); },
    end(text) { res.writableEnded = true; res.body = typeof text === "string" ? JSON.parse(text) : null; }
  };
  return res;
}

await check("路由 · POST /kb-sources/endnote/preview → 200 阶段；GET ?batch= 读回；drop 删除", async () => {
  const res = fakeRes();
  await handler(fakeReq("POST", "/api/scholar-graph/kb-sources/endnote/preview", { text: RIS_TEXT, filename: "refs.ris" }), res);
  assert.equal(res.status, 200);
  const id = res.body.data.batch.id;
  assert.equal(res.body.data.batch.count, 2);
  const got = fakeRes();
  await handler(fakeReq("GET", "/api/scholar-graph/kb-sources/endnote/preview?batch=" + id), got);
  assert.equal(got.status, 200);
  const dropped = fakeRes();
  await handler(fakeReq("POST", "/api/scholar-graph/kb-sources/endnote/preview/drop", { batch: id }), dropped);
  assert.equal(dropped.status, 200);
});

await check("路由 · GET /kb-sources/endnote/export?paper=…&format=ris|xml → 文本", async () => {
  const ris = fakeRes();
  await handler(fakeReq("GET", "/api/scholar-graph/kb-sources/endnote/export?paper=10-1000-golden-1&format=ris"), ris);
  assert.equal(ris.status, 200);
  assert.match(ris.body.data.text, /^TI {2}- A golden RIS paper/m);
  const xml = fakeRes();
  await handler(fakeReq("GET", "/api/scholar-graph/kb-sources/endnote/export?paper=10-1000-golden-1&format=xml"), xml);
  assert.equal(xml.status, 200);
  assert.match(xml.body.data.text, /<records>/);
});

await check("路由 · POST /kb-sources/endnote/upload：复用 /kb-upload 原子写并解析阶段", async () => {
  const res = fakeRes();
  await handler(fakeReq("POST", "/api/scholar-graph/kb-sources/endnote/upload?filename=endnote-refs.ris", RIS_TEXT), res);
  assert.equal(res.status, 200);
  const data = res.body.data;
  assert.equal(data.upload.dest, "70_references/external", ".ris 应沿用既有上传归类");
  assert.match(data.upload.path, /^70_references\/external\/endnote-refs\.ris$/);
  assert.equal(existsSync(join(KB, data.upload.path)), true, "原始文件必须真的落盘");
  assert.equal(data.upload.bytes, Buffer.byteLength(RIS_TEXT));
  assert.equal(data.batch.count, 2);
  assert.equal(data.batch.format, "ris");
  const parsed = parseRis(readFileSync(join(KB, data.upload.path), "utf8"));
  assert.equal(parsed.count, 2, "落盘文件必须是可解析的完整 RIS");
});

await check("路由 · upload 拒绝非文本内容与非法文件名", async () => {
  const bad = fakeRes();
  await handler(fakeReq("POST", "/api/scholar-graph/kb-sources/endnote/upload?filename=nope.ris", Buffer.from([0x00, 0x01, 0x02]).toString("binary")), bad);
  assert.equal(bad.status, 400, "二进制内容应被拒（实际 " + bad.status + "）");
  assert.equal(bad.body.error.code, "no_records");
  const noName = fakeRes();
  await handler(fakeReq("POST", "/api/scholar-graph/kb-sources/endnote/upload", RIS_TEXT), noName);
  assert.equal(noName.status, 400);
});

await check("备份卫生：预览队列只写 storage/imports，不写 KB 记录/台账", () => {
  const kbFiles = readdirSync(join(KB, "scholar_graph", "records", "papers")).sort();
  assert.deepEqual(kbFiles, ["10-1000-golden-1.md", "10.1000-golden.2.md"], "导入不得新增/改写 KB 记录");
  const imports = readdirSync(join(STORE, "imports"));
  assert.equal(imports.length >= 1, true);
  assert.equal(imports.every((name) => name.endsWith(".json")), true);
});

console.log("\n" + (failures.length === 0 ? "ALL GREEN" : "FAILURES") + ": " + pass + "/" + (pass + failures.length) + " passed");
if (failures.length > 0) {
  for (const line of failures) console.log("  ! " + line);
  process.exitCode = 1;
}
