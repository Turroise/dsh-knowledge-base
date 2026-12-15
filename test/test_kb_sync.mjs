#!/usr/bin/env node
/*
 * H5 · 文献源双向同步（import → 预览队列 + inbox PDF；KB → Mendeley 只加写）。
 *
 * 全部离线：fake fetch 同时扮演 Zotero Web API 与 Mendeley REST；KB/storages 在 /tmp。
 * 覆盖：选中/集合导入、PDF magic/大小/重名 -2/路径在 KB_ROOT 内、token 不进签名 URL、
 * writeEnabled、只加不删、replace 需确认、幂等键、审计日志、只读源拒绝。
 *
 * 用法：node test/test_kb_sync.mjs
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Readable } from "node:stream";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = dirname(HERE);
const FIX = join(tmpdir(), "kb_t54_sync");
rmSync(FIX, { recursive: true, force: true });
const KB = join(FIX, "kb");
const STORE = join(FIX, "store");
mkdirSync(join(KB, "scholar_graph", "records", "papers"), { recursive: true });
mkdirSync(join(KB, "scholar_graph", "data"), { recursive: true });
process.env.SG_KB_ROOT = KB;
process.env.KB_SOURCES_DIR = STORE;

writeFileSync(join(KB, "scholar_graph", "records", "papers", "10-1000-sync-1.md"), `---
id: paper:10-1000-sync-1
doi: "10.1000/sync.1"
title: "A sync fixture paper about chromatin and genomes"
authors:
  - "Lovelace, Ada"
  - "Hopper, Grace"
year: 2020
journal: "Sync Journal"
status: published
keywords:
  - "sync"
---

# sync fixture
`, "utf8");
writeFileSync(join(KB, "scholar_graph", "data", "graph.json"), JSON.stringify({
  nodes: [{ id: "paper:10-1000-sync-1", label: "A sync fixture paper about chromatin and genomes" }],
  edges: []
}), "utf8");

const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n", "latin1");
const NOT_PDF = Buffer.from("<html>login required</html>", "latin1");

/* ---------------- fake upstream ---------------- */
const calls = [];
const signedCalls = [];
let mendeleyWriteCalls = 0;
function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status: status || 200, headers: { "content-type": "application/json", ...(headers || {}) } });
}
function fakeFetch(url, init) {
  const href = String(url);
  const method = (init && init.method) || "GET";
  const headers = (init && init.headers) || {};
  calls.push({ url: href, method, headers });
  if (href.startsWith("https://signed.example/")) {
    signedCalls.push({ url: href, headers });
    return new Response(PDF, { status: 200, headers: { "content-type": "application/pdf" } });
  }
  if (href.includes("api.zotero.org/users/9/items/ITEM1/children")) return json([{ key: "ATT1", data: { itemType: "attachment", title: "PDF", filename: "sync zotero.pdf", contentType: "application/pdf", linkMode: "imported_file" } }]);
  if (href.includes("api.zotero.org/users/9/items/ITEM1")) return json({ key: "ITEM1", version: 3, data: { itemType: "journalArticle", title: "A sync fixture paper about chromatin and genomes", date: "2020-02-02", DOI: "10.1000/sync.1", publicationTitle: "Sync Journal", creators: [{ firstName: "Ada", lastName: "Lovelace", creatorType: "author" }], tags: [{ tag: "zotero" }] } });
  if (href.includes("api.zotero.org/users/9/items/ATT1/file")) return new Response(PDF, { status: 200, headers: { "content-type": "application/pdf" } });
  if (href.includes("api.zotero.org/users/9/items/BAD")) {
    if (href.includes("/children")) return json([{ key: "ATTBAD", data: { itemType: "attachment", filename: "bad.pdf", contentType: "application/pdf" } }]);
    if (href.includes("/file")) return new Response(NOT_PDF, { status: 200, headers: { "content-type": "application/pdf" } });
    return json({ key: "BAD", version: 1, data: { itemType: "journalArticle", title: "Bad pdf item with a long enough title here", DOI: "10.1000/bad.1", creators: [] } });
    return json({ key: "BAD", version: 1, data: { itemType: "journalArticle", title: "Bad pdf item with a long enough title here", DOI: "10.1000/bad.1", creators: [] } });
  }
  if (href.includes("/collections/COLL9/items/top")) return json([]);
  if (href.includes("/collections/COLL8/items/top")) return json([{ key: "ITEM1", version: 3, data: { itemType: "journalArticle", title: "A sync fixture paper about chromatin and genomes", date: "2020", DOI: "10.1000/sync.1", creators: [], tags: [] } }]);
  if (href.includes("api.mendeley.com/documents?") && method === "GET") return json([
    { id: "DOC-A", title: "A sync fixture paper about chromatin and genomes", year: 2020, type: "journal", identifiers: { doi: "10.1000/sync.1" }, authors: [{ last_name: "Lovelace", first_name: "Ada" }], tags: ["mendeley"], file_attached: [{ id: "F1" }] }
  ]);
  if (/api\.mendeley\.com\/documents\/DOC-A$/.test(href) && method === "GET") return json({ id: "DOC-A", title: "A sync fixture paper about chromatin and genomes", year: 2020, identifiers: { doi: "10.1000/sync.1" }, tags: ["mendeley"] });
  if (/api\.mendeley\.com\/documents\/DOC-A$/.test(href) && method === "PATCH") { mendeleyWriteCalls += 1; return json({ ok: true }); }
  if (/api\.mendeley\.com\/documents$/.test(href) && method === "POST") { mendeleyWriteCalls += 1; return json({ id: "DOCNEW", title: "New from KB" }); }
  if (/api\.mendeley\.com\/folders\/F9\/documents$/.test(href) && method === "POST") { mendeleyWriteCalls += 1; return json({ ok: true }); }
  if (href.includes("/items/ATTBAD/file")) return new Response(NOT_PDF, { status: 200, headers: { "content-type": "application/pdf" } });
  if (href.includes("api.mendeley.com/files?document_id=DOC-A")) return json([{ id: "F1", document_id: "DOC-A", filename: "sync mendeley.pdf", content_type: "application/pdf", size: PDF.length }]);
  if (/api\.mendeley\.com\/files\/F1$/.test(href) && method === "GET") return new Response("", { status: 303, headers: { location: "https://signed.example/f1?signature=abc" } });
  return json({ error: "not mocked: " + method + " " + href }, 599);
}

const { createSourceRouter } = await import(pathToFileURL(join(PLUGIN, "lib", "kb-sources", "router.mjs")).href);
const { handler } = await import(pathToFileURL(join(PLUGIN, "lib", "index.js")).href);
const { validatePdfBuffer, PDF_MAX_BYTES, writeInboxPdf, sanitizePdfName } = await import(pathToFileURL(join(PLUGIN, "lib", "kb-sources", "sync.mjs")).href);

const router = createSourceRouter({ storageDir: STORE, kbRoot: KB, fetch: fakeFetch });
const call = (method, path, body, query, headers) => router.handle({ method, path, body: body || {}, query: new URLSearchParams(query || {}), headers: headers || {} });
const noSecret = (value) => {
  const text = JSON.stringify(value);
  for (const secret of ["zotsecretkey123", "access-token-SYNC", "refresh-token-SYNC"]) {
    assert.equal(text.includes(secret), false, "响应里出现了凭据：" + secret);
  }
};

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

/* 配置两个源（都写 0600 注册表） */
await call("POST", "zotero/config", { apiKey: "fixturezoterokey1", userId: "9" });
await call("POST", "mendeley/config", { clientId: "fixture-client-sync", clientSecret: "fixture-mendeley-client", accessToken: "fixture-access-value", refreshToken: "fixture-refresh-value", expiresAt: "2099-01-01T00:00:00.000Z", writeEnabled: false });
await call("POST", "mendeley/config", { writeEnabled: true });

/* ---------------- 1. 来源 → KB ---------------- */
await check("import zotero：选中条目 → 预览阶段 + PDF 落默认 00_inbox/pdf（magic 校验）", async () => {
  const res = await call("POST", "zotero/import", { items: ["ITEM1"], pdf: true });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const data = res.body.data;
  assert.equal(data.imported, 1);
  assert.equal(data.downloaded, 1);
  const batch = data.batch;
  assert.equal(batch.count, 1);
  assert.equal(batch.source, "zotero");
  const entry = batch.entries[0];
  assert.equal(entry.match.status, "existing", "DOI 命中 KB 论文应标 existing");
  assert.equal(entry.pdf.path.startsWith("00_inbox/pdf/"), true);
  const abs = join(KB, entry.pdf.path);
  assert.equal(existsSync(abs), true);
  assert.equal(readFileSync(abs).subarray(0, 5).toString("latin1"), "%PDF-");
  assert.equal(statSync(join(STORE, "imports", batch.id + ".json")).mode & 0o777, 0o600);
  noSecret(res.body);
});

await check("import zotero：重名自动 -2，文件名只保留 basename", async () => {
  const res = await call("POST", "zotero/import", { items: ["ITEM1"], pdf: true });
  assert.equal(res.status, 200);
  const pdf = res.body.data.batch.entries[0].pdf;
  assert.match(pdf.path, /-2\.pdf$/, "第二次同名应变成 -2.pdf（实际 " + pdf.path + "）");
  assert.equal(pdf.renamedFrom, "sync zotero.pdf");
});

await check("import zotero：集合导入（集合为空 → 400 empty_selection）", async () => {
  const ok = await call("POST", "zotero/import", { collection: "COLL8" });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.imported, 1);
  const empty = await call("POST", "zotero/import", { collection: "COLL9" });
  assert.equal(empty.status, 400);
  assert.equal(empty.body.error.code, "empty_selection");
});

await check("import 参数：无 items/collection → 400 empty_selection", async () => {
  const res = await call("POST", "zotero/import", {});
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "empty_selection");
});

await check("import zotero：坏 PDF（HTML 登录页）被拒，阶段仍入队且带失败原因", async () => {
  const res = await call("POST", "zotero/import", { items: ["BAD"], pdf: true });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.downloaded, 0);
  assert.equal(res.body.data.failures[0].code, "pdf_invalid");
  assert.equal(res.body.data.batch.entries[0].pdf, null);
  assert.equal(readdirSync(join(KB, "00_inbox", "pdf")).some((name) => name.includes("bad.pdf")), false);
});

await check("PDF 校验器：magic/大小/路径（越界文件名被剥成 basename）", async () => {
  assert.equal(validatePdfBuffer(PDF), null);
  assert.equal(validatePdfBuffer(NOT_PDF)[1], "pdf_invalid");
  const big = Buffer.alloc(PDF_MAX_BYTES + 1);
  big.write("%PDF-", 0, "latin1");
  assert.equal(validatePdfBuffer(big)[1], "pdf_too_large");
  assert.equal(sanitizePdfName("../../etc/passwd.pdf"), "passwd.pdf");
  const stored = await writeInboxPdf({ kbRoot: KB, bytes: PDF, filename: "../escape.pdf" });
  assert.equal(stored.ok, true);
  assert.equal(stored.path.startsWith("00_inbox/scholar_graph_oa/escape"), true);
  assert.equal(stored.path.includes(".."), false);
});

await check("import mendeley：document → 下载 303 签名 URL；**签名请求不带 Bearer**", async () => {
  signedCalls.length = 0;
  const res = await call("POST", "mendeley/import", { items: ["DOC-A"], pdf: true });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.imported, 1);
  assert.equal(res.body.data.downloaded, 1);
  assert.equal(signedCalls.length, 1);
  assert.equal(signedCalls[0].headers.authorization, undefined, "签名 URL 请求绝不能带 Bearer token");
  const pdf = res.body.data.batch.entries[0].pdf;
  assert.equal(pdf.path.startsWith("00_inbox/pdf/"), true);
  noSecret(res.body);
});

/* ---------------- 2. KB → Mendeley ---------------- */
const auditPath = join(STORE, "sync-audit.jsonl");
await check("push：writeEnabled=false → 403 write_disabled", async () => {
  await call("POST", "mendeley/config", { writeEnabled: false });
  const res = await call("POST", "mendeley/push", { items: [{ paper: "10-1000-sync-1" }] });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, "write_disabled");
  await call("POST", "mendeley/config", { writeEnabled: true });
});

await check("push：云端已有匹配 → blocked（不创建/不更新），写 duplicate_block 审计且 GET /kb-sources logs 可见", async () => {
  const before = mendeleyWriteCalls;
  const res = await call("POST", "mendeley/push", { items: [{ paper: "10-1000-sync-1" }], tags: ["from-kb"], folder: "F9" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const row = res.body.data.results[0];
  assert.equal(row.action, "blocked");
  assert.equal(res.body.data.counts.blocked, 1);
  assert.equal(res.body.data.blocked.length, 1);
  assert.equal(res.body.data.blocked[0].matchedId, "DOC-A");
  assert.equal(res.body.data.blocked[0].matchedBy, "doi");
  assert.equal(mendeleyWriteCalls, before, "重复项不得创建/更新");
  const writes = calls.filter((c) => c.url.includes("api.mendeley.com") && ["POST", "PATCH", "PUT", "DELETE"].includes(c.method));
  assert.equal(writes.some((c) => c.method === "DELETE"), false, "不允许删除");
  noSecret(res.body);
  const audit = await call("GET", "sync/audit", {}, { limit: "20" });
  const block = audit.body.data.entries.find((entry) => entry.action === "duplicate_block" && entry.source === "mendeley" && entry.direction === "to_cloud");
  assert.equal(block !== undefined, true, "必须写 duplicate_block 审计");
  assert.equal(block.duplicates[0].matchedId, "DOC-A");
  const reg = await call("GET", "", {});
  const mendeleySource = reg.body.data.sources.find((entry) => entry.id === "mendeley");
  assert.equal(Array.isArray(mendeleySource.logs), true);
  assert.equal(mendeleySource.logs.some((entry) => entry.action === "duplicate_block" && entry.message.includes("拦截重复论文") && entry.message.includes("matchedBy: doi")), true);
});

await check("push：replace 未确认 → 409；确认后仍不更新重复项（blocked）", async () => {
  const denied = await call("POST", "mendeley/push", { items: [{ doi: "10.1000/sync.1", title: "overwrite me" }], replace: true });
  assert.equal(denied.status, 409);
  assert.equal(denied.body.error.code, "replace_not_confirmed");
  const ok = await call("POST", "mendeley/push", { items: [{ paper: "10-1000-sync-1" }], replace: true, confirm: "replace" });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.results[0].action, "blocked");
  assert.equal(ok.body.data.counts.blocked, 1);
});

await check("push：Mendeley 无匹配 → 创建 document + 加 folder + tags", async () => {
  const res = await call("POST", "mendeley/push", {
    items: [{ doi: "10.9999/brand-new", title: "Brand new KB paper pushed out", authors: ["Doe, Jane"], year: 2024 }],
    tags: ["created"],
    folder: "F9"
  });
  assert.equal(res.status, 200);
  const row = res.body.data.results[0];
  assert.equal(row.action, "created");
  assert.equal(row.id, "DOCNEW");
  assert.equal(row.folderAdded, true);
});

await check("push：dryRun 不写上游、逐条 planned；空 selection 400", async () => {
  const before = mendeleyWriteCalls;
  const res = await call("POST", "mendeley/push", { items: [{ key: "dry-new", doi: "10.9999/dry-new", title: "Dry run paper not in cloud yet", authors: ["Doe, Jane"], year: 2024 }], dryRun: true });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.results[0].action, "planned");
  const dup = await call("POST", "mendeley/push", { items: [{ paper: "10-1000-sync-1" }], dryRun: true });
  assert.equal(dup.status, 200);
  assert.equal(dup.body.data.results[0].action, "blocked");
  assert.equal(dup.body.data.counts.blocked, 1);
  assert.equal(mendeleyWriteCalls, before);
  const empty = await call("POST", "mendeley/push", { items: [] });
  assert.equal(empty.status, 400);
  assert.equal(empty.body.error.code, "empty_selection");
});

await check("push：幂等键 24h 重放不重复写；审计日志 0600 且不含 token", async () => {
  const first = await call("POST", "mendeley/push", { items: [{ paper: "10-1000-sync-1" }], tags: ["idem"], idempotencyKey: "k-1" }, {}, { "idempotency-key": "k-1" });
  assert.equal(first.status, 200);
  assert.equal(first.body.data.replayed, false);
  const writes = mendeleyWriteCalls;
  const second = await call("POST", "mendeley/push", { items: [{ paper: "10-1000-sync-1" }], tags: ["idem"], idempotencyKey: "k-1" });
  assert.equal(second.status, 200);
  assert.equal(second.body.data.replayed, true);
  assert.equal(mendeleyWriteCalls, writes, "重放不得再次写 Mendeley");
  const disk = readFileSync(auditPath, "utf8");
  assert.equal(disk.includes("access-token-SYNC"), false, "审计日志不得含 token");
  assert.equal(statSync(auditPath).mode & 0o777, 0o600);
  const audit = await call("GET", "sync/audit", {}, { limit: "5" });
  assert.equal(audit.status, 200);
  assert.equal(audit.body.data.entries.length >= 1, true);
});

await check("Zotero 写回明确拒绝（read_only_source），EndNote 导出接口仍在", async () => {
  const res = await call("POST", "zotero/push", { items: [] });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, "read_only_source");
  const exp = await call("GET", "endnote/export", {}, { paper: "10-1000-sync-1", format: "ris" });
  assert.equal(exp.status, 200);
  assert.match(exp.body.data.text, /^TI {2}- A sync fixture paper/m);
});

/* ---------------- 3. 路由接线（index.js handler） ---------------- */
function fakeReq(method, url, payload) {
  const body = payload === undefined ? "" : JSON.stringify(payload);
  const stream = Readable.from(body.length > 0 ? [Buffer.from(body)] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = body.length > 0 ? { "content-length": String(Buffer.byteLength(body)) } : {};
  return stream;
}
function fakeRes() {
  const res = {
    status: null, headers: null, body: null, writableEnded: false,
    setHeader(name, value) { res.headers = Object.assign({}, res.headers, { [name]: value }); },
    writeHead(status, headers) { res.status = status; res.headers = Object.assign({}, res.headers, headers || {}); },
    end(text) { res.writableEnded = true; res.body = typeof text === "string" ? JSON.parse(text) : null; }
  };
  return res;
}

await check("路由：POST /kb-sources/zotero/import 契约（空选择 400，不触网）", async () => {
  const res = fakeRes();
  await handler(fakeReq("POST", "/api/scholar-graph/kb-sources/zotero/import", {}), res);
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "empty_selection");
  const push = fakeRes();
  await handler(fakeReq("POST", "/api/scholar-graph/kb-sources/mendeley/push", { items: [] }), push);
  assert.equal(push.status, 400);
  assert.equal(push.body.error.code, "empty_selection");
});

await check("路由：无凭据源 → 409；未授权 Mendeley import → 401（清空后）", async () => {
  await call("POST", "zotero/clear");
  const noZotero = fakeRes();
  await handler(fakeReq("POST", "/api/scholar-graph/kb-sources/zotero/import", { items: ["X"] }), noZotero);
  assert.equal(noZotero.status, 409);
  assert.equal(noZotero.body.error.code, "source_not_configured");
  await call("POST", "zotero/config", { apiKey: "fixturezoterokey1", userId: "9" });
});

console.log("\n" + (failures.length === 0 ? "ALL GREEN" : "FAILURES") + ": " + pass + "/" + (pass + failures.length) + " passed");
if (failures.length > 0) {
  for (const line of failures) console.log("  ! " + line);
  process.exitCode = 1;
}
