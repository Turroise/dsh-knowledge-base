#!/usr/bin/env node
/*
 * T1 · 文献源宿主层（Zotero 只读 / Mendeley OAuth 脚手架 + 读写契约 / EndNote 导入）。
 *
 * 全部离线：fetch 由测试注入（fake），不联网；注册表写到 /tmp fixture，不碰
 * fixture /tmp 存储目录（不触碰真实 ~/.dsh）。覆盖：0600 权限、令牌不泄漏（响应 + 日志）、Zotero
 * 401/429/空库/分页/PDF、Mendeley 授权与写 API 开关、EndNote RIS/XML 解析、
 * 路径越界、以及 /api/scholar-graph/kb-sources/* 的真实路由接线。
 *
 * 用法：node test/test_kb_sources.mjs
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = dirname(HERE);

const FIX = join(tmpdir(), "kb_t47_sources");
rmSync(FIX, { recursive: true, force: true });
mkdirSync(join(FIX, "scholar_graph", "data"), { recursive: true });
process.env.SG_KB_ROOT = FIX;
process.env.KB_SOURCES_DIR = join(FIX, "storages", "knowledge-base");

const { createSourceRouter } = await import(pathToFileURL(join(PLUGIN, "lib", "kb-sources", "router.mjs")).href);
const { parseEndnote } = await import(pathToFileURL(join(PLUGIN, "lib", "kb-sources", "endnote.mjs")).href);
const { redactRegistry } = await import(pathToFileURL(join(PLUGIN, "lib", "kb-sources", "registry.mjs")).href);
const { handler } = await import(pathToFileURL(join(PLUGIN, "lib", "index.js")).href);

let tokenRefreshCalls = 0;
let documentsCalls = 0;
let apiMode = "normal";
let lastTokenForm = "";

/* console capture: a secret must never be logged, even on error paths. */
const logged = [];
for (const level of ["log", "warn", "error", "debug"]) {
  const original = console[level];
  console[level] = (...args) => { logged.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")); original.apply(console, args); };
}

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

const ZOTERO_KEY = "fixturezoterokey1";
const MENDELEY_SECRET = "test-placeholder-client-secret";
const ACCESS_TOKEN = "test-placeholder-access-1";
const REFRESH_TOKEN = "test-placeholder-refresh-1";

await check("redactRegistry：顶层 writeEnabled 保留 true/false 与 write_enabled 别名，仅 mendeley 可 true，且不泄露任何 secret", async () => {
  const REG_SECRETS = { clientSecret: "test-placeholder-client-secret", accessToken: "test-placeholder-access-value", refreshToken: "test-placeholder-refresh-value", apiKey: "fixturezoterokey1" };
  const reg = redactRegistry({
    version: 1,
    updatedAt: "2026-12-15T00:00:00.000Z",
    sources: {
      mendeley: { clientId: "client-1234", ...REG_SECRETS, writeEnabled: true },
      zotero: { userId: "9", apiKey: REG_SECRETS.apiKey, writeEnabled: true },
      endnote: { enabled: true, writeEnabled: true }
    }
  });
  const byId = Object.fromEntries(reg.sources.map((source) => [source.id, source]));
  assert.equal(byId.mendeley.writeEnabled, true, "mendeley writeEnabled=true 必须在顶层");
  assert.equal(byId.mendeley.fields.writeEnabled, undefined, "顶层开关不重复塞进 fields");
  assert.deepEqual(byId.mendeley.secrets.clientSecret, { configured: true });
  assert.deepEqual(byId.mendeley.secrets.accessToken, { configured: true });
  assert.deepEqual(byId.mendeley.secrets.refreshToken, { configured: true });
  assert.equal(byId.zotero.writeEnabled, false, "zotero 只读，writeEnabled 恒 false");
  assert.equal(byId.endnote.writeEnabled, false, "endnote 无云写，writeEnabled 恒 false");
  const text = JSON.stringify(reg);
  for (const secret of Object.values(REG_SECRETS)) {
    assert.equal(text.includes(secret), false, "脱敏结果泄露了 secret：" + secret);
  }
  const alias = redactRegistry({ sources: { mendeley: { clientId: "c", writeEnabled: false, write_enabled: true } } });
  assert.equal(alias.sources.find((source) => source.id === "mendeley").writeEnabled, true, "write_enabled 别名也应识别");
  const off = redactRegistry({ sources: { mendeley: { clientId: "c", writeEnabled: false } } });
  assert.equal(off.sources.find((source) => source.id === "mendeley").writeEnabled, false, "显式 false 必须返回 false");
  const none = redactRegistry({});
  assert.equal(none.sources.find((source) => source.id === "mendeley").writeEnabled, false, "缺省 writeEnabled 为 false");
});

/* ---------------- fake fetch ---------------- */
const calls = [];
function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status: status || 200, headers: { "content-type": "application/json", ...(headers || {}) } });
}
function fakeFetch(url, init) {
  const href = String(url);
  calls.push({ url: href, method: (init && init.method) || "GET", headers: (init && init.headers) || {}, body: init && init.body });
  const headers = (init && init.headers) || {};
  if (href.includes("/oauth/token")) {
    assert.match(String(headers.authorization || ""), /^Basic /);
    const form = String(init.body || "");
    if (form.includes("refresh_token")) {
      tokenRefreshCalls += 1;
      return json({ access_token: "test-placeholder-access-refreshed-" + tokenRefreshCalls, refresh_token: "test-placeholder-refresh-2", expires_in: 3600 });
    }
    lastTokenForm = form;
    return json({ access_token: ACCESS_TOKEN, refresh_token: REFRESH_TOKEN, expires_in: 3600 });
  }
  if (href.includes("api.zotero.org/keys/current")) return json({ userID: 123, username: "tester", access: { user: { library: true } } });
  if (/\/users\/123\/collections\?limit=.*start=0/.test(href)) {
    return json([{ key: "COLL1", data: { name: "Reading", parentCollection: false }, meta: { numItems: 2 } }], 200, { link: '<https://api.zotero.org/users/123/collections?limit=10&start=1>; rel="next"' });
  }
  if (/\/users\/123\/collections\?limit=.*start=1/.test(href)) {
    return json([{ key: "COLL2", data: { name: "Methods", parentCollection: "COLL1" }, meta: { numItems: 0 } }]);
  }
  if (href.includes("/collections/COLL1/items/top")) {
    return json([
      { key: "ITEM1", version: 7, data: { itemType: "journalArticle", title: "A paper", date: "2023-04-01", DOI: "10.1/x", publicationTitle: "J", creators: [{ firstName: "Ada", lastName: "Lovelace", creatorType: "author" }], tags: [{ tag: "kb" }] } },
      { key: "ITEM2", version: 8, data: { itemType: "note", title: "note row" } }
    ]);
  }
  if (href.includes("/items/ITEM1/children")) {
    return json([
      { key: "ATT1", data: { itemType: "attachment", title: "Full Text PDF", filename: "a.pdf", contentType: "application/pdf", linkMode: "imported_file", size: 12 } },
      { key: "NOTE1", data: { itemType: "note", note: "hi" } }
    ]);
  }
  if (href.includes("/items/ITEM1/file")) {
    return new Response(Buffer.from("%PDF-1.4 test\n"), { status: 200, headers: { "content-type": "application/pdf" } });
  }
  if (href.includes("/items/EMPTY/children")) return json([]);
  if (href.includes("/items/UNAUTH/file")) return new Response(`bad key ${ZOTERO_KEY}`, { status: 401 });
  if (href.includes("/items/LIMIT/file")) return new Response("slow down", { status: 429, headers: { "retry-after": "2" } });
  if (href.includes("/items/BAD/children")) return new Response("boom", { status: 500 });
  if (href.includes("api.mendeley.com/documents?")) {
    documentsCalls += 1;
    if (apiMode === "401once" && documentsCalls === 1) return new Response("token expired", { status: 401 });
    if (apiMode === "429once" && documentsCalls === 1) return new Response("slow down", { status: 429, headers: { "retry-after": "1" } });
    return json([{ id: "DOC1", title: "Mendeley paper", year: 2024, type: "journal", identifiers: { doi: "10.2/y" }, authors: [{ first_name: "Grace", last_name: "Hopper" }], tags: ["a"], file_attached: [{ id: "FILE1" }] }], 200, { "mendeley-count": "1" });
  }
  if (href.includes("api.mendeley.com/folders?")) return json([{ id: "F1", name: "Inbox" }], 200, { "mendeley-count": "1" });
  if (href.includes("api.mendeley.com/files?document_id=DOC1")) return json([{ id: "FILE1", document_id: "DOC1", filename: "m.pdf", content_type: "application/pdf", size: 9 }]);
  if (/api\.mendeley\.com\/folders$/.test(href)) return json({ id: "F2", name: "From KB" });
  if (/api\.mendeley\.com\/documents\/DOC1$/.test(href) && (init.method === "PATCH")) return json({ ok: true });
  if (/api\.mendeley\.com\/documents\/DOC1$/.test(href) && (init.method === "GET")) return json({ id: "DOC1", tags: ["old"] });
  return json({ error: "not mocked: " + href }, 599);
}

const sleeps = [];
let clock = Date.now();
const router = createSourceRouter({
  storageDir: process.env.KB_SOURCES_DIR,
  fetch: fakeFetch,
  sleep: async (ms) => { sleeps.push(ms); },
  now: () => clock
});
const call = (method, path, body, query) => router.handle({ method, path, body: body || {}, query: new URLSearchParams(query || {}) });
const registryFile = join(process.env.KB_SOURCES_DIR, "sources.json");
const noSecret = (value) => {
  const text = JSON.stringify(value);
  for (const secret of [ZOTERO_KEY, MENDELEY_SECRET, ACCESS_TOKEN, REFRESH_TOKEN, "test-placeholder-access-3", "test-placeholder-refresh-4"]) {
    assert.equal(text.includes(secret), false, "响应里出现了凭据：" + secret);
  }
};

/* ---------------- 1. 注册表 ---------------- */
await check("注册表：首次读取为空，三个源都是未配置", async () => {
  const res = await call("GET", "");
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.sources.map((s) => s.id), ["zotero", "mendeley", "endnote"]);
  assert.equal(res.body.data.sources.every((s) => s.configured === false), true);
  noSecret(res.body);
});

await check("Zotero 配置：落盘 0600、目录 0700，响应与日志都不含 apiKey", async () => {
  const res = await call("POST", "zotero/config", { apiKey: ZOTERO_KEY, userId: "123" });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.saved, true);
  assert.equal(statSync(registryFile).mode & 0o777, 0o600, "sources.json 必须是 0600");
  assert.equal(statSync(process.env.KB_SOURCES_DIR).mode & 0o777, 0o700, "storage 目录应是 0700");
  const disk = readFileSync(registryFile, "utf8");
  assert.equal(disk.includes(ZOTERO_KEY), true, "磁盘上必须真的存了 key（否则等于没配置）");
  noSecret(res.body);
  const reg = await call("GET", "registry");
  assert.equal(reg.body.data.sources[0].configured, true);
  assert.deepEqual(reg.body.data.sources[0].secrets.apiKey, { configured: true });
  noSecret(reg.body);
  assert.equal(logged.join("\n").includes(ZOTERO_KEY), false, "apiKey 不得写进日志");
});

await check("Zotero 配置校验：userId 非数字 / 空 key / 坏格式 → 400", async () => {
  assert.equal((await call("POST", "zotero/config", { apiKey: ZOTERO_KEY, userId: "abc" })).status, 400);
  assert.equal((await call("POST", "zotero/config", { apiKey: "", userId: "123" })).status, 400);
  assert.equal((await call("POST", "zotero/config", { apiKey: "short", userId: "123" })).status, 400);
});

/* ---------------- 2. Zotero 只读 ---------------- */
await check("Zotero /keys/current：返回 userID/username/access", async () => {
  const res = await call("POST", "zotero/test");
  assert.equal(res.status, 200);
  assert.equal(res.body.data.userId, "123");
  assert.equal(res.body.data.username, "tester");
  const sent = calls.filter((c) => c.url.includes("/keys/current")).pop();
  assert.equal(sent.headers["zotero-api-key"], ZOTERO_KEY);
  assert.equal(sent.headers["zotero-api-version"], "3");
});

await check("Zotero 集合：Link rel=next 翻页，两页合并", async () => {
  const res = await call("GET", "zotero/collections", {}, { limit: "10" });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.collections.map((c) => c.key), ["COLL1", "COLL2"]);
  assert.equal(res.body.data.collections[0].name, "Reading");
});

await check("Zotero 条目：映射 title/year/doi/creators/tags，nextStart 给出下一页", async () => {
  const res = await call("GET", "zotero/items", {}, { collection: "COLL1", limit: "10" });
  assert.equal(res.status, 200);
  const first = res.body.data.items[0];
  assert.equal(first.title, "A paper");
  assert.equal(first.year, 2023);
  assert.equal(first.doi, "10.1/x");
  assert.equal(first.creators[0].lastName, "Lovelace");
  assert.deepEqual(first.tags, ["kb"]);
  assert.equal(res.body.data.count, 2);
});

await check("Zotero 附件：只保留 attachment 条目", async () => {
  const res = await call("GET", "zotero/attachments", {}, { item: "ITEM1" });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.attachments.length, 1);
  assert.equal(res.body.data.attachments[0].key, "ATT1");
  assert.equal(res.body.data.attachments[0].contentType, "application/pdf");
});

await check("Zotero PDF：base64 与原字节一致", async () => {
  const res = await call("GET", "zotero/pdf", {}, { item: "ITEM1" });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.contentType, "application/pdf");
  assert.equal(Buffer.from(res.body.data.base64, "base64").toString("utf8"), "%PDF-1.4 test\n");
  assert.equal(res.body.data.bytes, 14);
});

await check("Zotero 空库：集合/附件 0 条也是 200（不是错误）", async () => {
  const empty = await call("GET", "zotero/attachments", {}, { item: "EMPTY" });
  assert.equal(empty.status, 200);
  assert.equal(empty.body.data.count, 0);
});

await check("Zotero 401：错误信息被脱敏（不回显 key）", async () => {
  const res = await call("GET", "zotero/pdf", {}, { item: "UNAUTH" });
  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, "unauthorized");
  assert.equal(res.body.error.message.includes(ZOTERO_KEY), false, "401 文案泄漏了 apiKey");
  noSecret(res.body);
});

await check("Zotero 429：透出 retry_after_ms", async () => {
  const res = await call("GET", "zotero/pdf", {}, { item: "LIMIT" });
  assert.equal(res.status, 429);
  assert.equal(res.body.error.code, "rate_limited");
  assert.equal(res.body.error.retry_after_ms, 2000);
});

await check("Zotero 500：映射为 502 upstream_error", async () => {
  const res = await call("GET", "zotero/attachments", {}, { item: "BAD" });
  assert.equal(res.status, 502);
  assert.equal(res.body.error.code, "upstream_error");
});

/* ---------------- 3. 路径越界 ---------------- */
await check("路径越界：item=../../etc/passwd / 含斜杠的 collection 都在 fetch 之前 400", async () => {
  const before = calls.length;
  const bad1 = await call("GET", "zotero/pdf", {}, { item: "../../etc/passwd" });
  const bad2 = await call("GET", "zotero/attachments", {}, { item: "a/b" });
  const bad3 = await call("GET", "zotero/items", {}, { collection: "../x" });
  assert.equal(bad1.status, 400);
  assert.equal(bad2.status, 400);
  assert.equal(bad3.status, 400);
  assert.equal(bad1.body.error.code, "invalid_path");
  assert.equal(calls.length, before, "非法参数不得触发任何上游请求");
});

/* ---------------- 4. Mendeley（OAuth2 + PKCE + 刷新 + 退避 + 读写） ---------------- */
let oauthState = "";

await check("Mendeley 配置：clientId/secret/redirectUri 保存，响应只显示是否配置", async () => {
  const res = await call("POST", "mendeley/config", { clientId: "client-1234", clientSecret: MENDELEY_SECRET, redirectUri: "http://127.0.0.1:3099/cb" });
  assert.equal(res.status, 200);
  noSecret(res.body);
  const reg = await call("GET", "registry");
  const m = reg.body.data.sources[1];
  assert.equal(m.configured, true);
  assert.deepEqual(m.secrets.clientSecret, { configured: true });
  assert.equal(JSON.stringify(reg.body).includes(MENDELEY_SECRET), false);
});

await check("GET /kb-sources：mendeley 顶层 writeEnabled 跟随配置 true/false 且脱敏", async () => {
  await call("POST", "mendeley/config", { writeEnabled: true });
  const on = await call("GET", "");
  assert.equal(on.status, 200);
  const mOn = on.body.data.sources.find((source) => source.id === "mendeley");
  assert.equal(mOn.writeEnabled, true, "打开后 GET /kb-sources 顶层必须可见 true");
  assert.equal(mOn.fields.writeEnabled, undefined, "fields 形状保持兼容，不新增 writeEnabled");
  assert.deepEqual(mOn.secrets.clientSecret, { configured: true });
  noSecret(on.body);
  await call("POST", "mendeley/config", { writeEnabled: false });
  const off = await call("GET", "");
  const mOff = off.body.data.sources.find((source) => source.id === "mendeley");
  assert.equal(mOff.writeEnabled, false, "关闭后 GET /kb-sources 顶层必须为 false");
  noSecret(off.body);
  await call("POST", "mendeley/config", { writeEnabled: false });
});

await check("Mendeley 授权 URL：Authorization Code + PKCE(S256) + state，verifier 只存 0600 注册表", async () => {
  const res = await call("POST", "mendeley/oauth/authorize-url", { state: "st-1" });
  assert.equal(res.status, 200);
  const url = new URL(res.body.data.authorizeUrl);
  assert.equal(url.host, "api.mendeley.com");
  assert.equal(url.searchParams.get("client_id"), "client-1234");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("state"), "st-1");
  assert.equal(res.body.data.pkce, true);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.match(url.searchParams.get("code_challenge") || "", /^[A-Za-z0-9_-]{43}$/);
  oauthState = res.body.data.state;
  noSecret(res.body);
  const disk = JSON.parse(readFileSync(registryFile, "utf8"));
  assert.equal(typeof disk.sources.mendeley.oauthPending.verifier, "string", "verifier 必须只落在 0600 文件里");
  assert.equal(JSON.stringify(res.body).includes(disk.sources.mendeley.oauthPending.verifier), false, "响应不得出现 PKCE verifier 值");
  const reg = await call("GET", "registry");
  assert.equal(JSON.stringify(reg.body).includes(disk.sources.mendeley.oauthPending.verifier), false, "注册表接口不得回显 verifier");
});

await check("Mendeley exchange：state 不匹配 → 400；匹配后 code_verifier 随请求发出，pending 一次性清除", async () => {
  const wrong = await call("POST", "mendeley/oauth/exchange", { code: "code-1", state: "not-the-state" });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.error.code, "state_mismatch");

  const res = await call("POST", "mendeley/oauth/exchange", { code: "code-1", state: oauthState });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.configured, true);
  assert.equal(res.body.data.hasAccessToken, true);
  noSecret(res.body);
  assert.match(lastTokenForm, /code_verifier=[A-Za-z0-9_-]{43}/, "PKCE verifier 必须进入 token 请求");
  const disk = JSON.parse(readFileSync(registryFile, "utf8"));
  assert.equal(disk.sources.mendeley.oauthPending, undefined, "授权记录必须一次性清除");
  assert.equal(disk.sources.mendeley.accessToken, ACCESS_TOKEN);
  assert.equal(statSync(registryFile).mode & 0o777, 0o600, "token 落盘仍是 0600");

  const replay = await call("POST", "mendeley/oauth/exchange", { code: "code-1", state: oauthState });
  assert.equal(replay.status, 200, "无 pending 时允许手工 code（不再校验 state）");
});

await check("Mendeley 授权状态：只回布尔/过期时间，不回 token", async () => {
  const res = await call("GET", "mendeley/oauth/status");
  assert.equal(res.status, 200);
  assert.equal(res.body.data.hasAccessToken, true);
  assert.equal(res.body.data.hasRefreshToken, true);
  assert.equal(typeof res.body.data.expiresAt, "string");
  assert.equal(res.body.data.writeEnabled, false);
  noSecret(res.body);
});

await check("Mendeley refresh：refresh_token 换新令牌，响应不回 token", async () => {
  const before = tokenRefreshCalls;
  const res = await call("POST", "mendeley/oauth/refresh");
  assert.equal(res.status, 200);
  assert.equal(res.body.data.refreshed, true);
  assert.equal(tokenRefreshCalls, before + 1);
  noSecret(res.body);
  assert.equal(readFileSync(registryFile, "utf8").includes("test-placeholder-access-refreshed-"), true);
});

await check("Mendeley 读：folders / documents / files（Bearer）", async () => {
  apiMode = "normal";
  const folders = await call("GET", "mendeley/folders");
  assert.equal(folders.status, 200);
  assert.equal(folders.body.data.folders[0].name, "Inbox");
  const docs = await call("GET", "mendeley/documents");
  assert.equal(docs.status, 200);
  assert.equal(docs.body.data.documents[0].doi, "10.2/y");
  assert.equal(docs.body.data.documents[0].fileAttached, true);
  const files = await call("GET", "mendeley/files", {}, { document: "DOC1" });
  assert.equal(files.status, 200);
  assert.equal(files.body.data.files[0].filename, "m.pdf");
  const sent = calls.filter((c) => c.url.includes("api.mendeley.com/documents?")).pop();
  assert.match(String(sent.headers.authorization), /^Bearer test-placeholder-access-refreshed-\d+$/);
  noSecret(docs.body);
});

await check("Mendeley 401 → 自动 refresh 一次并重试成功（新 Bearer）", async () => {
  apiMode = "401once";
  documentsCalls = 0;
  const beforeRefresh = tokenRefreshCalls;
  const res = await call("GET", "mendeley/documents");
  assert.equal(res.status, 200, "401 后应自动刷新并重试成功");
  assert.equal(documentsCalls, 2, "应恰好重试一次");
  assert.equal(tokenRefreshCalls, beforeRefresh + 1, "应刷新一次");
  const docCalls = calls.filter((c) => c.url.includes("api.mendeley.com/documents?"));
  assert.match(String(docCalls[docCalls.length - 1].headers.authorization), /^Bearer test-placeholder-access-refreshed-\d+$/, "重试必须使用新 token");
  apiMode = "normal";
  noSecret(res.body);
});

await check("Mendeley 429 → 按 Retry-After 退避一次再重试", async () => {
  apiMode = "429once";
  documentsCalls = 0;
  sleeps.length = 0;
  const res = await call("GET", "mendeley/documents");
  assert.equal(res.status, 200);
  assert.equal(documentsCalls, 2);
  assert.deepEqual(sleeps, [1000], "Retry-After: 1 应退避 1000ms");
  apiMode = "normal";
});

await check("Mendeley 主动刷新：expiresAt 已过期时先 refresh 再发数据请求", async () => {
  const saved = JSON.parse(readFileSync(registryFile, "utf8")).sources.mendeley;
  await call("POST", "mendeley/config", {
    accessToken: "fixture-stale-token",
    refreshToken: saved.refreshToken,
    expiresAt: new Date(clock - 120000).toISOString()
  });
  const beforeRefresh = tokenRefreshCalls;
  const beforeCalls = calls.length;
  const res = await call("GET", "mendeley/folders");
  assert.equal(res.status, 200);
  assert.equal(tokenRefreshCalls, beforeRefresh + 1, "过期 token 必须先刷新");
  const first = calls[beforeCalls];
  assert.match(String(first.url), /oauth\/token$/, "刷新请求必须发生在数据请求之前");
});

await check("Mendeley 写：未启用 writeEnabled 时 403，启用后 create/update/tags 生效", async () => {
  await call("POST", "mendeley/config", { writeEnabled: false });
  const denied = await call("POST", "mendeley/folders/create", { name: "X" });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error.code, "write_disabled");

  await call("POST", "mendeley/config", { writeEnabled: true });
  const created = await call("POST", "mendeley/folders/create", { name: "From KB" });
  assert.equal(created.status, 200);
  assert.equal(created.body.data.created.name, "From KB");

  const updated = await call("POST", "mendeley/documents/update", { id: "DOC1", patch: { title: "New title" } });
  assert.equal(updated.status, 200);
  assert.deepEqual(updated.body.data.fields, ["title"]);

  const tags = await call("POST", "mendeley/documents/tags", { id: "DOC1", tags: ["new", "old"] });
  assert.equal(tags.status, 200);
  assert.deepEqual(tags.body.data.tags, ["old", "new"]);
  assert.equal(tags.body.data.added, 1);
});

await check("Mendeley 写：禁止字段 / 非法 id / 非数组 tags → 400", async () => {
  const r1 = await call("POST", "mendeley/documents/update", { id: "DOC1", patch: { id: "hack" } });
  const r2 = await call("POST", "mendeley/documents/update", { id: "../x", patch: { title: "t" } });
  const r3 = await call("POST", "mendeley/documents/tags", { id: "DOC1", tags: "not-an-array" });
  assert.equal(r1.status, 400);
  assert.equal(r2.status, 400);
  assert.equal(r3.status, 400);
});

await check("Mendeley 无 refresh_token：401 原样上报，不假装成功", async () => {
  await call("POST", "mendeley/clear");
  await call("POST", "mendeley/config", { clientId: "client-1234", clientSecret: MENDELEY_SECRET });
  const res = await call("GET", "mendeley/folders");
  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, "unauthorized");
  noSecret(res.body);
});

/* ---------------- 4b. Mendeley OAuth callback（浏览器重定向，HTML） ---------------- */
const CALLBACK = "mendeley/oauth/callback";
const cbUrl = (params) => new URLSearchParams(params);

await check("OAuth callback：缺 code/state → 400 HTML，不写令牌", async () => {
  const res = await router.handle({ method: "GET", path: CALLBACK, body: {}, query: cbUrl({ state: "x" }), headers: {} });
  assert.equal(res.status, 400);
  assert.match(res.html, /授权链接不完整/);
  assert.match(res.html, /<!doctype html>/i);
  assert.equal(res.body, undefined, "回调不走 JSON body");
});

await check("OAuth callback：state 不匹配 / 过期 → 400 HTML", async () => {
  const auth = await call("POST", "mendeley/oauth/authorize-url", { state: "cb-state-1" });
  assert.equal(auth.status, 200);
  const wrong = await router.handle({ method: "GET", path: CALLBACK, body: {}, query: cbUrl({ code: "c1", state: "other" }), headers: {} });
  assert.equal(wrong.status, 400);
  assert.match(wrong.html, /state 不匹配/);

  const disk = JSON.parse(readFileSync(registryFile, "utf8"));
  disk.sources.mendeley.oauthPending.createdAt = Date.now() - 11 * 60 * 1000;
  writeFileSync(registryFile, JSON.stringify(disk, null, 2) + "\n");
  const expired = await router.handle({ method: "GET", path: CALLBACK, body: {}, query: cbUrl({ code: "c1", state: "cb-state-1" }), headers: {} });
  assert.equal(expired.status, 400);
  assert.match(expired.html, /已过期/);
});

await check("OAuth callback：成功换 token → 200 HTML「授权完成」，pending 清除，HTML 不含令牌", async () => {
  const auth = await call("POST", "mendeley/oauth/authorize-url", { state: "cb-state-2" });
  const res = await router.handle({ method: "GET", path: CALLBACK, body: {}, query: cbUrl({ code: "code-2", state: "cb-state-2" }), headers: {} });
  assert.equal(res.status, 200);
  assert.match(res.html, /授权完成/);
  assert.match(res.html, /可以关闭/);
  noSecret({ html: res.html });
  const disk = JSON.parse(readFileSync(registryFile, "utf8"));
  assert.equal(disk.sources.mendeley.oauthPending, undefined, "成功回调必须清 pending");
  assert.equal(disk.sources.mendeley.accessToken, ACCESS_TOKEN);
  assert.equal(statSync(registryFile).mode & 0o777, 0o600);
  assert.equal(lastTokenForm.includes("code_verifier="), true, "回调必须带 PKCE verifier 去换 token");
  assert.equal(lastTokenForm.includes("redirect_uri=http%3A%2F%2F127.0.0.1%3A3099"), true, "redirect_uri 必须与授权时一致");
});

await check("OAuth callback：用户拒绝（error=access_denied）→ 400 HTML，不交换 token", async () => {
  const before = tokenRefreshCalls;
  const res = await router.handle({ method: "GET", path: CALLBACK, body: {}, query: cbUrl({ error: "access_denied", error_description: "user denied" }), headers: {} });
  assert.equal(res.status, 400);
  assert.match(res.html, /授权未完成/);
  assert.match(res.html, /access_denied/);
  assert.equal(tokenRefreshCalls, before);
  noSecret({ html: res.html });
});

await check("OAuth callback：未配置 clientId → 409 HTML 说明（不 500）", async () => {
  await call("POST", "mendeley/clear");
  const res = await router.handle({ method: "GET", path: CALLBACK, body: {}, query: cbUrl({ code: "x", state: "y" }), headers: {} });
  assert.equal(res.status, 409);
  assert.match(res.html, /未配置/);
  await call("POST", "mendeley/config", { clientId: "client-1234", clientSecret: MENDELEY_SECRET, redirectUri: "http://127.0.0.1:3099/cb" });
});

await check("OAuth callback 通过宿主 handler：Content-Type 是 text/html，body 是 HTML", async () => {
  const res = fakeRes();
  await handler(fakeReq("GET", "/api/scholar-graph/kb-sources/mendeley/oauth/callback?state=only"), res);
  assert.equal(res.status, 400);
  assert.match(String(res.headers["content-type"]), /text\/html/);
  assert.match(res.raw, /<!doctype html>/i);
  assert.match(res.raw, /授权链接不完整/);
});

/* ---------------- 5. EndNote ---------------- */
const RIS_TEXT = [
  "TY  - JOUR",
  "TI  - First imported paper",
  "AU  - Lovelace, Ada",
  "AU  - Hopper, Grace",
  "PY  - 2021",
  "JO  - Journal of Tests",
  "DO  - 10.1000/abc",
  "KW  - knowledge base",
  "AB  - An abstract.",
  "ER  - ",
  "",
  "TY  - CONF",
  "TI  - Second paper",
  "AU  - Turing, Alan",
  "PY  - 1950",
  "ER  - "
].join("\n");

const XML_TEXT = `<?xml version="1.0"?><records><record>
<ref-type name="Journal Article"/>
<contributors><authors><author>Lovelace, Ada</author><author>Hopper, Grace</author></authors></contributors>
<titles><title>XML paper &amp; friends</title><secondary-title>XML Journal</secondary-title></titles>
<dates><year>2022</year></dates>
<electronic-resource-num>10.1000/xml</electronic-resource-num>
<keywords><keyword>kb</keyword></keywords>
<abstract>XML abstract.</abstract>
</record></records>`;

await check("EndNote RIS：两条记录、字段映射与 year 提取", () => {
  const parsed = parseEndnote(RIS_TEXT);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.format, "ris");
  assert.equal(parsed.count, 2);
  assert.equal(parsed.entries[0].title, "First imported paper");
  assert.deepEqual(parsed.entries[0].authors, ["Lovelace, Ada", "Hopper, Grace"]);
  assert.equal(parsed.entries[0].year, 2021);
  assert.equal(parsed.entries[0].doi, "10.1000/abc");
  assert.deepEqual(parsed.entries[0].keywords, ["knowledge base"]);
  assert.equal(parsed.entries[1].type, "CONF");
});

await check("EndNote XML：命名空间式标签与实体解码", () => {
  const parsed = parseEndnote(XML_TEXT);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.format, "xml");
  assert.equal(parsed.count, 1);
  assert.equal(parsed.entries[0].title, "XML paper & friends");
  assert.deepEqual(parsed.entries[0].authors, ["Lovelace, Ada", "Hopper, Grace"]);
  assert.equal(parsed.entries[0].year, 2022);
  assert.equal(parsed.entries[0].doi, "10.1000/xml");
  assert.equal(parsed.entries[0].journal, "XML Journal");
});

await check("EndNote 路由：import 自动识别、空文本 400、坏格式 415、非 EndNote XML 400", async () => {
  const ris = await call("POST", "endnote/import", { text: RIS_TEXT });
  assert.equal(ris.status, 200);
  assert.equal(ris.body.data.count, 2);
  const xml = await call("POST", "endnote/import", { text: XML_TEXT, format: "xml" });
  assert.equal(xml.status, 200);
  assert.equal(xml.body.data.count, 1);
  assert.equal((await call("POST", "endnote/import", { text: "" })).status, 400);
  assert.equal((await call("POST", "endnote/import", { text: RIS_TEXT, format: "bibtex" })).status, 415);
  assert.equal((await call("POST", "endnote/import", { text: "<html>nope</html>" })).status, 400);
  assert.equal((await call("GET", "endnote/formats")).body.data.cloudApi, false);
});

/* ---------------- 6. 路由接线与通用错误 ---------------- */
function fakeReq(method, url, payload) {
  const body = payload === undefined ? "" : JSON.stringify(payload);
  const req = {
    method,
    url,
    headers: body.length > 0 ? { "content-length": String(Buffer.byteLength(body)) } : {},
    async *[Symbol.asyncIterator]() {
      if (body.length > 0) yield Buffer.from(body);
    }
  };
  return req;
}
function fakeRes() {
  const res = {
    status: null,
    headers: null,
    body: null,
    writableEnded: false,
    setHeader(name, value) { res.headers = Object.assign({}, res.headers, { [name]: value }); },
    writeHead(status, headers) { res.status = status; res.headers = Object.assign({}, res.headers, headers || {}); },
    end(text) {
      res.writableEnded = true;
      res.raw = typeof text === "string" ? text : "";
      res.body = typeof text === "string" && text.trimStart().startsWith("{") ? JSON.parse(text) : null;
    }
  };
  return res;
}

await check("宿主路由：GET /kb-sources 200；未知子路径 404；GET 写端点 405", async () => {
  const res = fakeRes();
  await handler(fakeReq("GET", "/api/scholar-graph/kb-sources"), res);
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.data.sources.length, 3);
  assert.equal(res.body.data.sources.every((source) => Array.isArray(source.logs)), true, "每个 source 必须带 logs 数组");
  assert.equal(Array.isArray(res.body.data.logs.zotero), true);
  assert.equal(res.body.data.sources.every((source) => typeof source.writeEnabled === "boolean"), true, "每个 source 必须有顶层布尔 writeEnabled");
  assert.equal(res.body.data.sources.find((source) => source.id === "zotero").writeEnabled, false);
  assert.equal(res.body.data.sources.find((source) => source.id === "endnote").writeEnabled, false);
  const diskMendeley = JSON.parse(readFileSync(join(process.env.KB_SOURCES_DIR, "sources.json"), "utf8")).sources.mendeley || {};
  assert.equal(res.body.data.sources.find((source) => source.id === "mendeley").writeEnabled, diskMendeley.writeEnabled === true || diskMendeley.write_enabled === true, "mendeley.writeEnabled 必须与磁盘注册表一致");
  noSecret(res.body);
  const badCompare = fakeRes();
  await handler(fakeReq("GET", "/api/scholar-graph/kb-sources/compare?source=nope"), badCompare);
  assert.equal(badCompare.status, 400);
  assert.equal(badCompare.body.error.code, "invalid_source");
  const wrongCheck = fakeRes();
  await handler(fakeReq("GET", "/api/scholar-graph/kb-sources/duplicate-check"), wrongCheck);
  assert.equal(wrongCheck.status, 405);
  const unknown = fakeRes();
  await handler(fakeReq("GET", "/api/scholar-graph/kb-sources/nope"), unknown);
  assert.equal(unknown.status, 404);
  const wrong = fakeRes();
  await handler(fakeReq("GET", "/api/scholar-graph/kb-sources/zotero/config"), wrong);
  assert.equal(wrong.status, 405);
  assert.equal(wrong.body.error.code, "method_not_allowed");
});

await check("宿主路由：POST 保存 Zotero 配置走真实 JSON body，返回脱敏", async () => {
  const res = fakeRes();
  await handler(fakeReq("POST", "/api/scholar-graph/kb-sources/zotero/config", { apiKey: ZOTERO_KEY, userId: "123" }), res);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.source.configured, true);
  noSecret(res.body);
});

await check("令牌不泄漏：整轮所有 console 输出都不含任何凭据", () => {
  const all = logged.join("\n");
  for (const secret of [ZOTERO_KEY, MENDELEY_SECRET, ACCESS_TOKEN, REFRESH_TOKEN]) {
    assert.equal(all.includes(secret), false, "日志出现凭据：" + secret);
  }
});

console.log("\n" + (failures.length === 0 ? "ALL GREEN" : "FAILURES") + ": " + pass + "/" + (pass + failures.length) + " passed");
if (failures.length > 0) {
  for (const line of failures) console.log("  ! " + line);
  process.exitCode = 1;
}
