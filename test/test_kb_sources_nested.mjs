#!/usr/bin/env node
/*
 * · 文献源嵌套集合/文件夹离线契约测试。
 *
 * 全部离线：fixtures/sources_nested_{zotero,mendeley}.json + sources_nested_mock.mjs
 * 扮演 Zotero/Mendeley HTTP；注册表与 KB 根都在 /tmp；不读真实凭据、不联网。
 * 覆盖：三层嵌套（root → child → grandchild）父子 id 保留、树字段、按子文件夹
 * 取条目（含 recursive 合并去重）、创建嵌套文件夹、预览/导入/同步保留父子 id。
 *
 * 用法：node test/test_kb_sources_nested.mjs
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = dirname(HERE);
const FIX = join(tmpdir(), "kb_r18_sources_nested");
rmSync(FIX, { recursive: true, force: true });
const KB = join(FIX, "kb");
const STORE = join(FIX, "storages", "knowledge-base");
mkdirSync(join(KB, "scholar_graph", "records", "papers"), { recursive: true });
mkdirSync(join(KB, "scholar_graph", "data"), { recursive: true });
process.env.SG_KB_ROOT = KB;
process.env.KB_SOURCES_DIR = STORE;

writeFileSync(join(KB, "scholar_graph", "records", "papers", "10-6666-mgrand-1.md"), [
  "---",
  "id: paper:10-6666-mgrand-1",
  'doi: "10.6666/mgrand.1"',
  'title: "Mendeley grandchild document about chromatin accessibility"',
  "authors:",
  '  - "Turing, Alan"',
  "year: 2022",
  "journal: \"Nested Journal\"",
  "status: published",
  "keywords:",
  '  - "grandchild"',
  "---",
  "",
  "# r18 fixture paper",
  ""
].join("\n"), "utf8");

const { createSourceRouter } = await import(pathToFileURL(join(PLUGIN, "lib", "kb-sources", "router.mjs")).href);
const { createKbApi } = await import(pathToFileURL(join(PLUGIN, "lib", "kb-api.mjs")).href);
const { createMockSourcesFetch, loadNestedFixtures } = await import(pathToFileURL(join(HERE, "fixtures", "sources_nested_mock.mjs")).href);

const fixtures = loadNestedFixtures();
assert.equal(fixtures.zotero.collections.length >= 6, true);
assert.equal(fixtures.mendeley.folders.length >= 6, true);
const mock = createMockSourcesFetch(fixtures);
const router = createSourceRouter({ storageDir: STORE, kbRoot: KB, fetch: mock.fetch });
const call = (method, path, body, query, headers) => router.handle({ method, path, body: body || {}, query: new URLSearchParams(query || {}), headers: headers || {} });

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

const ZOT_API_KEY = "fixturezoterokey1";
const MENDELEY_SECRET = "fixture-mendeley-client";
const ACCESS_TOKEN = "fixture-access-value";
const REFRESH_TOKEN = "fixture-refresh-value";
const noSecret = (value) => {
  const text = JSON.stringify(value);
  for (const secret of [ZOT_API_KEY, MENDELEY_SECRET, ACCESS_TOKEN, REFRESH_TOKEN]) {
    assert.equal(text.includes(secret), false, "响应里出现了凭据：" + secret);
  }
};

/* ---------------- 0. 配置哑凭据（仅写 /tmp 注册表） ---------------- */
const zotCfg = await call("POST", "zotero/config", { apiKey: ZOT_API_KEY, userId: "42" });
assert.equal(zotCfg.status, 200, JSON.stringify(zotCfg.body));
const menCfg = await call("POST", "mendeley/config", {
  clientId: "client-nested",
  clientSecret: MENDELEY_SECRET,
  redirectUri: "http://127.0.0.1:3099/cb",
  accessToken: ACCESS_TOKEN,
  refreshToken: REFRESH_TOKEN,
  expiresAt: "2099-01-01T00:00:00.000Z",
  writeEnabled: true
});
assert.equal(menCfg.status, 200, JSON.stringify(menCfg.body));

/* ---------------- 1. Zotero 嵌套集合 ---------------- */
await check("Zotero 集合：三页翻页合并 + parentCollection/parentId/depth/path 保留三层嵌套", async () => {
  const res = await call("GET", "zotero/collections", {}, { limit: "2" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  noSecret(res.body);
  const rows = res.body.data.collections;
  assert.equal(rows.length, 6, "6 个集合应跨三页合并");
  const byKey = new Map(rows.map((row) => [row.key, row]));
  assert.equal(byKey.get("ZROOT").parentCollection, null);
  assert.equal(byKey.get("ZROOT").parentId, null);
  assert.equal(byKey.get("ZROOT").depth, 0);
  assert.deepEqual(byKey.get("ZROOT").path, ["ZROOT"]);
  assert.deepEqual(byKey.get("ZROOT").childIds, ["ZCH1"]);
  assert.equal(byKey.get("ZCH1").parentCollection, "ZROOT");
  assert.equal(byKey.get("ZCH1").parentId, "ZROOT");
  assert.equal(byKey.get("ZCH1").depth, 1);
  assert.deepEqual(byKey.get("ZCH1").path, ["ZROOT", "ZCH1"]);
  assert.deepEqual(byKey.get("ZGRAND1").path, ["ZROOT", "ZCH1", "ZGRAND1"]);
  assert.equal(byKey.get("ZGRAND1").depth, 2, "三层嵌套 grandchild depth=2");
  assert.equal(byKey.get("ZGRAND1").parentCollection, "ZCH1");
  assert.equal(byKey.get("ZGRAND1").parentId, "ZCH1");
  assert.deepEqual(byKey.get("ZCH1").childIds, ["ZGRAND1", "ZGRAND2"]);
  assert.equal(byKey.get("ZORPHAN").parentCollection, "ZGHOST", "缺失父集合的原始 id 不丢");
  assert.equal(byKey.get("ZORPHAN").depth, 0, "孤儿集合按根展示，不消失");
  assert.equal(rows.every((row) => row.children === undefined), true, "扁平列表不重复挂 children");
});

await check("Zotero 兼容树字段 tree：root → child → grandchild，含兄弟与孤儿根", async () => {
  const res = await call("GET", "zotero/collections", {}, { limit: "10" });
  const tree = res.body.data.tree;
  assert.equal(Array.isArray(tree), true);
  assert.deepEqual(tree.map((node) => node.key).sort(), ["ZORPHAN", "ZROOT", "ZROOT2"]);
  const root = tree.find((node) => node.key === "ZROOT");
  assert.equal(root.children.length, 1);
  const child = root.children[0];
  assert.equal(child.key, "ZCH1");
  assert.equal(child.children.length, 2);
  const grand1 = child.children.find((node) => node.key === "ZGRAND1");
  assert.equal(grand1.depth, 2);
  assert.deepEqual(grand1.pathNames, ["Thesis", "Chapter 1", "Experiments"]);
  assert.equal(grand1.children.length, 0);
});

await check("Zotero 条目：按子文件夹直取（仅直接成员）", async () => {
  const res = await call("GET", "zotero/items", {}, { collection: "ZGRAND1", limit: "10" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.recursive, false);
  assert.equal(res.body.data.collection, "ZGRAND1");
  assert.deepEqual(res.body.data.items.map((item) => item.key).sort(), ["ZIT3", "ZIT4"]);
  const shared = res.body.data.items.find((item) => item.key === "ZIT4");
  assert.deepEqual(shared.collectionKeys, ["ZGRAND1", "ZCH1"], "条目保留所属集合 ids");
});

await check("Zotero 条目：recursive=true 合并三层子集合、跨集合去重、排除别的根", async () => {
  const res = await call("GET", "zotero/items", {}, { collection: "ZROOT", recursive: "true", limit: "10" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const data = res.body.data;
  assert.equal(data.recursive, true);
  assert.deepEqual(data.collectionKeys, ["ZROOT", "ZCH1", "ZGRAND1", "ZGRAND2"]);
  assert.deepEqual(data.items.map((item) => item.key).sort(), ["ZIT1", "ZIT2", "ZIT3", "ZIT4", "ZIT5"]);
  assert.equal(data.items.some((item) => item.key === "ZIT6"), false, "别的根 ZROOT2 不应混入");
  assert.equal(data.items.filter((item) => item.key === "ZIT4").length, 1, "跨集合共享条目只出现一次");
});

await check("Zotero 非法 collection 在递归模式下仍 400 且不触上游", async () => {
  const before = mock.calls.length;
  const res = await call("GET", "zotero/items", {}, { collection: "../etc", recursive: "1" });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "invalid_path");
  assert.equal(mock.calls.length, before);
});

/* ---------------- 2. Mendeley 嵌套文件夹 ---------------- */
await check("Mendeley 文件夹：parent_id/parentId 保留 + 三层路径 + all=true 全量翻页", async () => {
  const paged = await call("GET", "mendeley/folders", {}, { limit: "2" });
  assert.equal(paged.status, 200, JSON.stringify(paged.body));
  assert.equal(paged.body.data.folders.length, 2, "默认只取一页（兼容旧行为）");
  assert.equal(paged.body.data.nextStart, 2);
  const res = await call("GET", "mendeley/folders", {}, { limit: "2", all: "true" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  noSecret(res.body);
  const rows = res.body.data.folders;
  assert.equal(rows.length, 6);
  const byId = new Map(rows.map((row) => [row.id, row]));
  assert.equal(byId.get("MF-ROOT").parent_id, null);
  assert.equal(byId.get("MF-ROOT").parentId, null);
  assert.equal(byId.get("MF-ROOT").depth, 0);
  assert.equal(byId.get("MF-C1").parent_id, "MF-ROOT");
  assert.equal(byId.get("MF-C1").parentId, "MF-ROOT");
  assert.equal(byId.get("MF-G1").parent_id, "MF-C1");
  assert.equal(byId.get("MF-G1").parentId, "MF-C1");
  assert.equal(byId.get("MF-G1").depth, 2);
  assert.deepEqual(byId.get("MF-G1").path, ["MF-ROOT", "MF-C1", "MF-G1"]);
  assert.deepEqual(byId.get("MF-C1").childIds, ["MF-G1", "MF-G2"]);
  assert.equal(byId.get("MF-ORPHAN").parent_id, "MF-MISSING");
  assert.equal(byId.get("MF-ORPHAN").depth, 0);
  assert.deepEqual(res.body.data.tree.map((node) => node.id).sort(), ["MF-ORPHAN", "MF-ROOT", "MF-ROOT2"]);
});

await check("Mendeley 文档：按子文件夹直取 + folder_id 别名", async () => {
  const res = await call("GET", "mendeley/documents", {}, { folder: "MF-G1", limit: "10" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.folder, "MF-G1");
  assert.equal(res.body.data.recursive, false);
  assert.deepEqual(res.body.data.documents.map((doc) => doc.id).sort(), ["MD3", "MD4"]);
  const shared = res.body.data.documents.find((doc) => doc.id === "MD4");
  assert.deepEqual(shared.folderIds, ["MF-G1", "MF-C1"]);
  const alias = await call("GET", "mendeley/documents", {}, { folder_id: "MF-G2", limit: "10" });
  assert.deepEqual(alias.body.data.documents.map((doc) => doc.id), ["MD5"]);
});

await check("Mendeley 文档：recursive=true 合并三层子文件夹并去重", async () => {
  const res = await call("GET", "mendeley/documents", {}, { folder: "MF-ROOT", recursive: "true", limit: "100" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const data = res.body.data;
  assert.equal(data.recursive, true);
  assert.deepEqual(data.folderIds, ["MF-ROOT", "MF-C1", "MF-G1", "MF-G2"]);
  assert.deepEqual(data.documents.map((doc) => doc.id).sort(), ["MD1", "MD2", "MD3", "MD4", "MD5"]);
  assert.equal(data.documents.some((doc) => doc.id === "MD6"), false);
  assert.equal(data.documents.filter((doc) => doc.id === "MD4").length, 1);
});

await check("Mendeley 创建嵌套文件夹：parentId/parent_id 写到上游并回传；非法 parent 400", async () => {
  const res = await call("POST", "mendeley/folders/create", { name: "Deep child", parentId: "MF-G1" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.created.id, "MF-NEW-1");
  assert.equal(res.body.data.created.parentId, "MF-G1");
  assert.equal(res.body.data.created.parent_id, "MF-G1");
  const sent = mock.calls.filter((c) => c.method === "POST" && /api\.mendeley\.com\/folders$/.test(c.url)).pop();
  assert.deepEqual(JSON.parse(sent.body), { name: "Deep child", parent_id: "MF-G1" });
  const bad = await call("POST", "mendeley/folders/create", { name: "Bad parent", parentId: "../x" });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, "invalid_path");
  const after = await call("GET", "mendeley/folders", {}, { all: "true", limit: "10" });
  const created = after.body.data.folders.find((row) => row.id === "MF-NEW-1");
  assert.equal(created.parentId, "MF-G1");
  assert.equal(created.depth, 3);
  assert.deepEqual(created.path, ["MF-ROOT", "MF-C1", "MF-G1", "MF-NEW-1"]);
});

/* ---------------- 3. 导入/同步保留父子 id ---------------- */
await check("导入 Zotero 嵌套集合（recursive+pdf）：预览阶段保留 folderId/parentId/folderPath 与 context", async () => {
  const res = await call("POST", "zotero/import", { collection: "ZROOT", recursive: true, pdf: true, limit: "100" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  noSecret(res.body);
  const data = res.body.data;
  assert.equal(data.imported, 5);
  assert.equal(data.context.collection, "ZROOT");
  assert.equal(data.context.parentCollection, null);
  assert.deepEqual(data.context.folderPath, ["ZROOT"]);
  assert.equal(data.context.recursive, true);
  assert.deepEqual(data.context.collectionKeys, ["ZROOT", "ZCH1", "ZGRAND1", "ZGRAND2"]);
  const entries = data.batch.entries;
  assert.equal(entries.length, 5);
  const byTitle = new Map(entries.map((entry) => [entry.title, entry]));
  const grand = byTitle.get("Grandchild experiment paper about chromatin accessibility");
  assert.equal(grand.folderId, "ZGRAND1");
  assert.equal(grand.parentId, "ZCH1");
  assert.deepEqual(grand.folderPath, ["ZROOT", "ZCH1", "ZGRAND1"]);
  assert.deepEqual(grand.collectionKeys, ["ZGRAND1"]);
  assert.equal(grand.pdf.path.startsWith("00_inbox/pdf/"), true);
  assert.equal(existsSync(join(KB, grand.pdf.path)), true);
  const shared = byTitle.get("Grandchild shared paper across parent and child");
  assert.equal(shared.folderId, "ZGRAND1", "同时属于父子集合时取最深一层");
  assert.equal(shared.parentId, "ZCH1");
  const child = byTitle.get("Chapter one paper about nested folders");
  assert.equal(child.folderId, "ZCH1");
  assert.equal(child.parentId, "ZROOT");
  assert.deepEqual(child.folderPath, ["ZROOT", "ZCH1"]);
  const root = byTitle.get("Root level paper about nested collections");
  assert.equal(root.folderId, "ZROOT");
  assert.equal(root.parentId, null);
  const sibling = byTitle.get("Sibling figure paper in second grandchild folder");
  assert.equal(sibling.folderId, "ZGRAND2");
  assert.equal(sibling.parentId, "ZCH1");
  /* 预览队列持久化后读回仍保留父子字段与 context。 */
  const back = await call("GET", "endnote/preview", {}, { batch: data.batch.id });
  assert.equal(back.status, 200);
  assert.equal(back.body.data.batch.context.collection, "ZROOT");
  const backGrand = back.body.data.batch.entries.find((entry) => entry.title === grand.title);
  assert.equal(backGrand.folderId, "ZGRAND1");
  assert.equal(backGrand.parentId, "ZCH1");
  assert.deepEqual(backGrand.folderPath, ["ZROOT", "ZCH1", "ZGRAND1"]);
});

await check("导入 Zotero 选中条目：保留 collectionKeys 与首个 folderId", async () => {
  const res = await call("POST", "zotero/import", { items: ["ZIT1", "ZIT4"] });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const entries = res.body.data.batch.entries;
  const it1 = entries.find((entry) => entry.sourceId === "ZIT1");
  const it4 = entries.find((entry) => entry.sourceId === "ZIT4");
  assert.deepEqual(it1.collectionKeys, ["ZROOT"]);
  assert.equal(it1.folderId, "ZROOT");
  assert.deepEqual(it4.collectionKeys, ["ZGRAND1", "ZCH1"]);
  assert.equal(it4.folderId, "ZGRAND1");
  assert.deepEqual(res.body.data.context.items, ["ZIT1", "ZIT4"]);
});

await check("导入 Mendeley 嵌套文件夹（recursive+pdf）：预览保留父子 id + PDF 签名请求不带 Bearer", async () => {
  const beforeSigned = mock.calls.length;
  const res = await call("POST", "mendeley/import", { folder: "MF-ROOT", recursive: true, pdf: true, limit: "100" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  noSecret(res.body);
  const data = res.body.data;
  assert.equal(data.imported, 5);
  assert.equal(data.downloaded, 1);
  assert.equal(data.context.folder, "MF-ROOT");
  assert.equal(data.context.parentId, null);
  assert.deepEqual(data.context.folderPath, ["MF-ROOT"]);
  assert.equal(data.context.recursive, true);
  assert.deepEqual(data.context.folderIds, ["MF-ROOT", "MF-C1", "MF-G1", "MF-G2", "MF-NEW-1"]);
  const entries = data.batch.entries;
  const grand = entries.find((entry) => entry.title === "Mendeley grandchild document about chromatin accessibility");
  assert.equal(grand.folderId, "MF-G1");
  assert.equal(grand.parentId, "MF-C1");
  assert.deepEqual(grand.folderPath, ["MF-ROOT", "MF-C1", "MF-G1"]);
  assert.deepEqual(grand.folderIds, ["MF-G1"]);
  assert.equal(grand.pdf.path.startsWith("00_inbox/pdf/"), true);
  const shared = entries.find((entry) => entry.title === "Mendeley grandchild shared document across folders");
  assert.equal(shared.folderId, "MF-G1");
  assert.equal(shared.parentId, "MF-C1");
  const child = entries.find((entry) => entry.title === "Mendeley child document in project A");
  assert.equal(child.folderId, "MF-C1");
  assert.equal(child.parentId, "MF-ROOT");
  const root = entries.find((entry) => entry.title === "Mendeley root document about nested folders");
  assert.equal(root.folderId, "MF-ROOT");
  assert.equal(root.parentId, null);
  const signedCalls = mock.calls.slice(beforeSigned).filter((c) => c.url.startsWith("https://signed.example/"));
  assert.equal(signedCalls.length, 1);
  assert.equal(signedCalls[0].headers.authorization, undefined, "签名 URL 不得携带 Bearer");
  const back = await call("GET", "endnote/preview", {}, { batch: data.batch.id });
  assert.equal(back.body.data.batch.context.folder, "MF-ROOT");
  assert.equal(back.body.data.batch.entries.find((entry) => entry.sourceId === "MD3").parentId, "MF-C1");
});

await check("同步写 Mendeley（dry-run 与真实）：保留目标 folder 及其父 id，加入嵌套子文件夹", async () => {
  const newItem = { key: "new-nested", doi: "10.7777/new-nested", title: "New nested folder item not present in cloud", authors: ["Doe, Jane"], year: 2025 };
  const dry = await call("POST", "mendeley/push", { items: [newItem], folder: "MF-G1", tags: ["r18"], dryRun: true });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.equal(dry.body.data.folder, "MF-G1");
  assert.equal(dry.body.data.folderParentId, "MF-C1");
  const planned = dry.body.data.results[0];
  assert.equal(planned.action, "planned");
  assert.equal(planned.folder, "MF-G1");
  assert.equal(planned.folderParentId, "MF-C1");
  const beforeCalls = mock.calls.length;
  const real = await call("POST", "mendeley/push", { items: [newItem], folder: "MF-G1", tags: ["r18"] });
  assert.equal(real.status, 200, JSON.stringify(real.body));
  assert.equal(real.body.data.folder, "MF-G1");
  assert.equal(real.body.data.folderParentId, "MF-C1");
  const row = real.body.data.results[0];
  assert.match(row.id, /^MD-NEW-/);
  assert.equal(row.action, "created");
  assert.equal(row.folderAdded, true);
  assert.equal(row.folder, "MF-G1");
  assert.equal(row.folderParentId, "MF-C1");
  const folderAdd = mock.calls.slice(beforeCalls).filter((c) => c.method === "POST" && c.url.endsWith("/folders/MF-G1/documents"));
  assert.equal(folderAdd.length, 1, "应把文档加入嵌套子文件夹 MF-G1");
  assert.deepEqual(JSON.parse(folderAdd[0].body), { id: row.id });
  const auditDisk = readFileSync(join(STORE, "sync-audit.jsonl"), "utf8");
  assert.equal(auditDisk.includes(ACCESS_TOKEN), false, "审计日志不得含 token");
  assert.equal(statSync(join(STORE, "sync-audit.jsonl")).mode & 0o777, 0o600);
  const audit = await call("GET", "sync/audit", {}, { limit: "3" });
  const last = audit.body.data.entries[0];
  assert.equal(last.folder, "MF-G1");
  assert.equal(last.folderParentId, "MF-C1");
});

await check("kb-api 接线：createKbApi(sourcesOptions) 走同一嵌套路由并保留树字段", async () => {
  const api = createKbApi({ kbRoot: KB, sourcesOptions: { storageDir: STORE, fetch: mock.fetch } });
  const cols = await api.sources({ method: "GET", path: "zotero/collections", query: new URLSearchParams({ limit: "10" }), body: {} });
  assert.equal(cols.status, 200, JSON.stringify(cols.body));
  assert.equal(cols.body.data.tree.find((node) => node.key === "ZROOT").children[0].key, "ZCH1");
  assert.equal(cols.body.data.collections.find((row) => row.key === "ZGRAND1").parentId, "ZCH1");
  const folders = await api.sources({ method: "GET", path: "mendeley/folders", query: new URLSearchParams({ all: "true", limit: "10" }), body: {} });
  assert.equal(folders.status, 200, JSON.stringify(folders.body));
  const grand = folders.body.data.folders.find((row) => row.id === "MF-G1");
  assert.equal(grand.parent_id, "MF-C1");
  assert.equal(grand.parentId, "MF-C1");
  const docs = await api.sources({ method: "GET", path: "mendeley/documents", query: new URLSearchParams({ folder: "MF-ROOT", recursive: "true", limit: "100" }), body: {} });
  assert.equal(docs.status, 200, JSON.stringify(docs.body));
  assert.equal(docs.body.data.documents.length, 6, "夹具原有 5 篇 + 上一步推送到 MF-G1 新建的 1 篇");
});

await check("离线与凭据卫生：只访问夹具宿主、只写 /tmp、KB 未写记录/正文", () => {
  const hosts = new Set(mock.calls.map((c) => new URL(c.url).host));
  for (const host of hosts) {
    assert.equal(["api.zotero.org", "api.mendeley.com", "signed.example"].includes(host), true, "意外宿主：" + host);
  }
  assert.equal(STORE.startsWith(tmpdir()), true, "注册表必须写在 /tmp");
  assert.equal(statSync(join(STORE, "sources.json")).mode & 0o777, 0o600);
  const disk = readFileSync(join(STORE, "sources.json"), "utf8");
  assert.equal(disk.includes(ZOT_API_KEY), true, "夹具哑凭据只写临时注册表");
  const unknown = mock.calls.filter((c) => c.url.includes("not mocked"));
  assert.equal(unknown.length, 0);
  const records = statSync(join(KB, "scholar_graph", "records", "papers", "10-6666-mgrand-1.md"));
  assert.equal(records.isFile(), true, "导入/同步只进预览队列与 inbox，不改 records");
  assert.equal(readFileSync(join(STORE, "sources.json"), "utf8").includes(MENDELEY_SECRET), true);
});

console.log("\n" + (failures.length === 0 ? "ALL GREEN" : "FAILURES") + ": " + pass + "/" + (pass + failures.length) + " passed");
if (failures.length > 0) {
  for (const line of failures) console.log("  ! " + line);
  process.exitCode = 1;
}
