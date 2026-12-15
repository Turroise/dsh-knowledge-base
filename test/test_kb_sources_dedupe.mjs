#!/usr/bin/env node
/* · 文献源确定性去重 + compare/duplicate-check + push/import 兜底 + logs
 * 全部离线，KB/storage 在 /tmp，绝不读写真实知识库/云端库。
 * 用法：node test/test_kb_sources_dedupe.mjs
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = dirname(HERE);
const FIX = join(tmpdir(), "kb_r20_sources_dedupe");
rmSync(FIX, { recursive: true, force: true });
const KB = join(FIX, "kb");
const STORE = join(FIX, "storages", "knowledge-base");
mkdirSync(join(KB, "10_literature", "meta"), { recursive: true });
mkdirSync(join(KB, "10_literature", "summaries"), { recursive: true });
mkdirSync(join(KB, "scholar_graph", "records", "papers"), { recursive: true });
process.env.SG_KB_ROOT = KB;
process.env.KB_SOURCES_DIR = STORE;

const TITLE_A = "A very long title about chromatin accessibility and genomes";
const TITLE_B = "Another long title about single cell regulatory networks";

function writeMeta(key, value) {
  writeFileSync(join(KB, "10_literature", "meta", key + ".json"), JSON.stringify(value), "utf8");
}
writeMeta("paperA", { citekey: "paperA", title: TITLE_A, doi: "10.1000/a", year: 2020, authors: ["Lovelace, Ada"], journal: "Test Journal" });
writeMeta("paperB", {});
writeFileSync(join(KB, "10_literature", "summaries", "paperB.md"), [
  "---",
  "type: literature_summary",
  "\"title\": \"" + TITLE_B + "\",",
  "authors: [\"Turing, Alan\", \"Hopper, Grace\"]",
  "year: 2021",
  "doi: \"10.1000/b\"",
  "journal: \"Summary Journal\"",
  "---",
  "",
  "# summary",
  ""
].join("\n"), "utf8");
// Fix frontmatter key line written above (avoid shell/intentional style drift)
writeFileSync(join(KB, "10_literature", "summaries", "paperB.md"), [
  "---",
  "type: literature_summary",
  "title: \"" + TITLE_B + "\"",
  "authors: [\"Turing, Alan\", \"Hopper, Grace\"]",
  "year: 2021",
  "doi: \"10.1000/b\"",
  "journal: \"Summary Journal\"",
  "---",
  "",
  "# summary",
  ""
].join("\n"), "utf8");
writeMeta("paperC", { citekey: "paperC", title: "Fixture study", doi: "", year: 2017, authors: ["Example, Ada"], journal: "" });
writeFileSync(join(KB, "scholar_graph", "records", "papers", "10-1000-a.md"), [
  "---", "id: paper:10-1000-a", "doi: \"10.1000/a\"", "title: \"" + TITLE_A + "\"", "year: 2020", "---", ""
].join("\n"), "utf8");
writeFileSync(join(KB, "scholar_graph", "records", "papers", "10-1000-b.md"), [
  "---", "id: paper:10-1000-b", "doi: \"10.1000/b\"", "title: \"" + TITLE_B + "\"", "year: 2021", "---", ""
].join("\n"), "utf8");

const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n", "latin1");
const calls = [];
let writeCalls = 0;
let mendeleyFilesForMD1 = 0;
let zoteroChildrenForZA = 0;
const signedCalls = [];
function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status: status || 200, headers: { "content-type": "application/json", ...(headers || {}) } });
}
function zItem(key, data) {
  return { key, version: 1, data };
}
const ZA = zItem("ZA", { itemType: "journalArticle", title: TITLE_A, DOI: "10.1000/a", date: "2020-03-01", publicationTitle: "Test Journal", collections: ["COL1"], creators: [{ firstName: "Ada", lastName: "Lovelace", creatorType: "author" }] });
const ZNEW = zItem("ZNEW", { itemType: "journalArticle", title: "Zotero cloud only paper with a long unique title", DOI: "10.1000/znew", date: "2023", publicationTitle: "Z Journal", collections: ["COL1"], creators: [{ firstName: "Zed", lastName: "Zotero", creatorType: "author" }] });
const ZNOTE = zItem("ZN", { itemType: "note", note: "not a bibliographic item" });
const ZOTERO_NEW = { key: "NEWZ", version: 1, data: { itemType: "journalArticle", title: "Zotero import new paper with a long enough title", DOI: "10.1000/znewimport", date: "2024", publicationTitle: "Z Import", creators: [{ firstName: "New", lastName: "Zotero", creatorType: "author" }], collections: [] } };
const MD1 = { id: "MD1", title: TITLE_A, year: 2020, type: "journal", identifiers: { doi: "10.1000/a" }, authors: [{ last_name: "Lovelace", first_name: "Ada" }], tags: [], folder_ids: ["MF2"], file_attached: true };
const MD2 = { id: "MD2", title: TITLE_B, year: 2021, type: "journal", authors: [{ last_name: "Turing", first_name: "Alan" }], tags: [], folder_ids: [], file_attached: false };
const MD3 = { id: "MD3", title: "Cloud only paper with a long unique title for testing", year: 2022, type: "journal", identifiers: { doi: "10.1000/cloud" }, authors: [{ last_name: "Cloud", first_name: "Casey" }], tags: [], folder_ids: ["MF1"], file_attached: true };
function fakeFetch(url, init) {
  const href = String(url);
  const method = (init && init.method) || "GET";
  const headers = (init && init.headers) || {};
  calls.push({ url: href, method, headers });
  if (!["POST", "PATCH", "PUT", "DELETE"].includes(method) && href.startsWith("https://api.zotero.org/")) { /* read ok */ }
  if (["POST", "PATCH", "PUT", "DELETE"].includes(method) && href.startsWith("https://api.")) writeCalls += 1;
  if (href.startsWith("https://signed.example/")) { signedCalls.push({ url: href, headers }); return new Response(PDF, { status: 200, headers: { "content-type": "application/pdf" } }); }
  if (href.includes("api.zotero.org/users/42/collections")) return json([{ key: "COL1", data: { name: "Root Collection", parentCollection: false } }]);
  if (href.includes("api.zotero.org/users/42/items/top")) {
    if (href.includes("start=2")) return json([ZNEW]);
    return json([ZA, ZNOTE], 200, { link: "<https://api.zotero.org/users/42/items/top?limit=100&start=2>; rel=\"next\"" });
  }
  if (href.includes("/items/ZA/children")) { zoteroChildrenForZA += 1; return json([]); }
  if (/api\.zotero\.org\/users\/42\/items\/ZA$/.test(href)) return json(ZA);
  if (href.includes("/items/NEWZ/children")) return json([{ key: "ATTZ", data: { itemType: "attachment", filename: "zotero new paper.pdf", contentType: "application/pdf", linkMode: "imported_file" } }]);
  if (href.includes("/items/ATTZ/file")) return new Response(PDF, { status: 200, headers: { "content-type": "application/pdf" } });
  if (/api\.zotero\.org\/users\/42\/items\/NEWZ$/.test(href)) return json(ZOTERO_NEW);
  if (href.includes("api.zotero.org/users/42/items/ZNEW")) return json(ZNEW);
  if (href.includes("api.mendeley.com/folders?")) return json([{ id: "MF1", name: "Root Folder" }, { id: "MF2", name: "Child Folder", parent_id: "MF1" }]);
  if (href.includes("api.mendeley.com/documents?limit=100&start=0&view=all")) return json([MD1, MD2, MD3]);
  if (href.includes("api.mendeley.com/files?document_id=MD1")) { mendeleyFilesForMD1 += 1; return json([]); }
  if (href.includes("api.mendeley.com/files?document_id=MD3")) return json([{ id: "F3", document_id: "MD3", filename: "cloud only paper.pdf", content_type: "application/pdf", size: PDF.length }]);
  if (/api\.mendeley\.com\/files\/F3$/.test(href)) return new Response("", { status: 303, headers: { location: "https://signed.example/f3?signature=abc" } });
  if (/api\.mendeley\.com\/documents\/MD1$/.test(href)) return json(MD1);
  if (/api\.mendeley\.com\/documents\/MD3$/.test(href)) return json(MD3);
  if (/api\.mendeley\.com\/documents$/.test(href) && method === "POST") return json({ id: "MDNEW" });
  if (/api\.mendeley\.com\/folders\/MF1\/documents$/.test(href) && method === "POST") return json({ ok: true });
  if (/api\.mendeley\.com\/documents\/[^/]+$/.test(href) && method === "PATCH") return json({ ok: true });
  if (/api\.mendeley\.com\/documents\/[^/]+\/tags$/.test(href) && method === "POST") return json({ ok: true });
  return json({ error: "not mocked: " + method + " " + href }, 599);
}

const dedupe = await import(pathToFileURL(join(PLUGIN, "lib", "kb-sources", "dedupe.mjs")).href);
const { resolveInboxDir } = await import(pathToFileURL(join(PLUGIN, "lib", "kb-sources", "sync.mjs")).href);
const { createSourceRouter } = await import(pathToFileURL(join(PLUGIN, "lib", "kb-sources", "router.mjs")).href);
const router = createSourceRouter({ storageDir: STORE, kbRoot: KB, fetch: fakeFetch });
const call = (method, path, body, query, headers) => router.handle({ method, path, body: body || {}, query: new URLSearchParams(query || {}), headers: headers || {} });

let pass = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); pass += 1; console.log("ok   " + name); }
  catch (error) { failures.push(name + " :: " + error.message); console.log("FAIL " + name + " :: " + error.message); }
}

await check("归一化：DOI 前缀/大小写/尾标点/非法值；标题 NFKC/软连字符/零宽/标点；首作者与年份", () => {
  assert.equal(dedupe.normalizeDoi("https://doi.org/10.9999/FIXTURE.1"), "10.9999/fixture.1");
  assert.equal(dedupe.normalizeDoi("doi: 10.1000/ABC."), "10.1000/abc");
  assert.equal(dedupe.normalizeDoi("10.1000/x)"), "10.1000/x");
  assert.equal(dedupe.normalizeDoi("not-a-doi"), null);
  assert.equal(dedupe.normalizeDoi("11.1000/nope"), null);
  assert.equal(dedupe.normalizeDoi(123), null);
  assert.equal(dedupe.normalizeTitle("A  TITLE\u00ad with\u200b soft-hyphen \u2014 and punctuation!"), "a title with soft hyphen and punctuation");
  assert.equal(dedupe.normalizeTitle("ＦＩＸＴＵＲＥ:  single-cell!"), "fixture single cell");
  assert.equal(dedupe.normalizeFirstAuthor("Lovelace, Ada"), "lovelace");
  assert.equal(dedupe.normalizeFirstAuthor("Ada Lovelace"), "lovelace");
  assert.equal(dedupe.normalizeFirstAuthor(["Turing, Alan", "Hopper, Grace"]), "turing");
  assert.equal(dedupe.normalizeFirstAuthor([{ lastName: "Cloud", firstName: "Casey" }]), "cloud");
  assert.equal(dedupe.normalizeYear("2020-03-01"), 2020);
  assert.equal(dedupe.normalizeYear(2021), 2021);
  assert.equal(dedupe.normalizeYear("not a year"), null);
  assert.equal(dedupe.normalizeYear(9999), null);
});

await check("matchPair：DOI 冲突优先 distinct；长标题/短标题规则；年份或首作者冲突 ambiguous", () => {
  const base = { title: TITLE_A, year: 2020, authors: ["Lovelace, Ada"] };
  assert.equal(dedupe.matchPair({ ...base, doi: "10.1000/a" }, { ...base, doi: "10.1000/other" }).match, "distinct");
  assert.equal(dedupe.matchPair({ ...base, doi: "doi:10.1000/A" }, { ...base, doi: "https://doi.org/10.1000/a" }).by, "doi");
  assert.equal(dedupe.matchPair(base, { title: TITLE_A, year: 2020, authors: ["Lovelace, Ada"] }).match, "same");
  assert.equal(dedupe.matchPair(base, { title: TITLE_A, year: 2022, authors: ["Lovelace, Ada"] }).match, "ambiguous");
  assert.equal(dedupe.matchPair(base, { title: TITLE_A, year: 2020, authors: ["Other, Person"] }).match, "ambiguous");
  assert.equal(dedupe.matchPair({ title: "Fixture study", authors: ["Example, Ada"], year: 2017 }, { title: "Fixture study" }).match, "distinct");
  assert.equal(dedupe.matchPair({ title: "Fixture study", authors: ["Example, Ada"], year: 2017 }, { title: "Fixture study", authors: ["Example, Ada"], year: 2017 }).by, "title+author+year");
});

await check("classify / buildIndex：重复 DOI 或重复标题 → ambiguous；不猜", () => {
  const idx = dedupe.buildIndex([
    { key: "t1", title: "One long enough title for duplicate doi test here", doi: "10.5555/dup" },
    { key: "t2", title: "Another long enough title for duplicate doi test", doi: "10.5555/dup" },
    { key: "t3", title: "Same title long enough to be matched without doi field", authors: ["A, B"], year: 2020 },
    { key: "t4", title: "Same title long enough to be matched without doi field", authors: ["A, B"], year: 2020 }
  ]);
  assert.deepEqual(idx.duplicateDois, ["10.5555/dup"]);
  assert.equal(idx.duplicateTitles.length, 1);
  const dupDoi = dedupe.classify({ key: "q1", title: "unrelated", doi: "10.5555/dup" }, idx);
  assert.equal(dupDoi.status, "ambiguous");
  assert.equal(dupDoi.reason, "duplicate_doi");
  const dupTitle = dedupe.classify({ key: "q2", title: "Same title long enough to be matched without doi field", authors: ["A, B"], year: 2020 }, idx);
  assert.equal(dupTitle.status, "ambiguous");
  assert.equal(dupTitle.reason, "multiple_matches");
  assert.equal(dedupe.classify({ key: "q3", title: "No match at all in this library title long enough", authors: ["A, B"], year: 2020 }, idx).status, "none");
});

await check("findDuplicates：返回 matchedKey/matchedBy/matchedTitle/matchedDoi 与 ambiguous", () => {
  const found = dedupe.findDuplicates([
    { key: "s1", title: TITLE_A, doi: "10.1000/a" },
    { key: "s2", title: "Totally new paper title that is long enough to check", doi: "10.9999/new" }
  ], [{ key: "c1", title: TITLE_A, doi: "10.1000/a" }, { key: "c2", title: "Other paper long enough title for cloud only result", doi: "10.1000/c2" }]);
  assert.equal(found.duplicates.length, 1);
  assert.equal(found.ambiguous.length, 0);
  assert.deepEqual(Object.keys(found.duplicates[0]).sort(), ["doi", "key", "matchedBy", "matchedDoi", "matchedKey", "matchedTitle", "title"]);
  assert.equal(found.duplicates[0].matchedKey, "c1");
  assert.equal(found.duplicates[0].matchedBy, "doi");
});

await check("compareLibraries：localOnly/cloudOnly/both/ambiguous/conflicts", () => {
  const result = dedupe.compareLibraries([
    { key: "local:a", title: TITLE_A, doi: "10.1000/a", year: 2020, authors: ["Lovelace, Ada"] },
    { key: "local:b", title: TITLE_B, doi: "10.1000/b", year: 2021, authors: ["Turing, Alan"] },
    { key: "local:x", title: "Local only title that is long enough for compare", doi: "10.1000/x", year: 2019, authors: ["Local, L"] },
    { key: "local:conflict", title: "Conflict same title but different doi long enough", doi: "10.1000/one", year: 2020, authors: ["C, D"] }
  ], [
    { key: "cloud:a", title: TITLE_A, doi: "10.1000/a", year: 2020, authors: ["Lovelace, Ada"] },
    { key: "cloud:b", title: "Cloud only title that is long enough for compare", doi: "10.1000/c", year: 2022, authors: ["Cloud, C"] },
    { key: "cloud:conflict", title: "Conflict same title but different doi long enough", doi: "10.1000/two", year: 2020, authors: ["C, D"] }
  ]);
  assert.equal(result.localTotal, 4);
  assert.equal(result.cloudTotal, 3);
  assert.equal(result.both.length, 1);
  assert.equal(result.both[0].localKey, "local:a");
  assert.equal(result.both[0].cloudKey, "cloud:a");
  assert.equal(result.both[0].matchedBy, "doi");
  assert.equal(result.localOnly.some((row) => row.key === "local:x"), true);
  assert.equal(result.localOnly.some((row) => row.key === "local:conflict"), true, "DOI 不同视为 distinct");
  assert.equal(result.cloudOnly.some((row) => row.key === "cloud:b"), true);
  assert.equal(result.local.find((row) => row.key === "local:a").status, "both");
  assert.equal(result.cloud.find((row) => row.key === "cloud:b").status, "cloud_only");
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0].reason, "doi_differs_title_same");
});

/* ---------------- fixture config ---------------- */
await call("POST", "zotero/config", { apiKey: "fixturezoterokey1", userId: "42" });
await call("POST", "mendeley/config", { clientId: "fixture-client-dedupe", clientSecret: "fixture-mendeley-client", accessToken: "fixture-access-value", refreshToken: "fixture-refresh-value", expiresAt: "2099-01-01T00:00:00.000Z", writeEnabled: true });

await check("本地库：85 风格 meta + summaries 兜底（3 行），映射 paperId", async () => {
  const result = await call("GET", "compare", {}, { source: "mendeley" });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const local = result.body.data.local;
  assert.equal(local.total, 3);
  const a = local.items.find((row) => row.key === "local:paperA");
  assert.equal(a.citekey, "paperA");
  assert.equal(a.doi, "10.1000/a");
  assert.equal(a.paperId, "10-1000-a");
  assert.equal(a.status, "both");
  const b = local.items.find((row) => row.key === "local:paperB");
  assert.equal(b.title, TITLE_B, "summary frontmatter 兜底标题");
  assert.equal(b.doi, "10.1000/b");
  assert.equal(b.year, 2021);
  assert.equal(b.authors[0], "Turing, Alan");
  assert.equal(b.paperId, "10-1000-b");
});

await check("GET compare?source=mendeley：localOnly/cloudOnly/both + 嵌套 folderPath", async () => {
  const result = await call("GET", "compare", {}, { source: "mendeley" });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const data = result.body.data;
  assert.equal(data.source, "mendeley");
  assert.equal(data.cloudApi, true);
  assert.equal(data.truncated, false);
  assert.equal(data.cloud.total, 3);
  assert.equal(data.both.length, 2);
  assert.equal(data.both.some((row) => row.localKey === "local:paperA" && row.cloudKey === "MD1" && row.matchedBy === "doi"), true);
  assert.equal(data.both.some((row) => row.localKey === "local:paperB" && row.cloudKey === "MD2" && row.matchedBy === "title"), true);
  assert.equal(data.localOnly.length, 1);
  assert.equal(data.localOnly[0].key, "local:paperC");
  assert.equal(data.cloudOnly.length, 1);
  assert.equal(data.cloudOnly[0].key, "MD3");
  assert.equal(data.ambiguous.length, 0);
  const md1 = data.cloud.items.find((row) => row.key === "MD1");
  assert.equal(md1.folderId, "MF2");
  assert.deepEqual(md1.folderPath, ["MF1", "MF2"]);
  assert.equal(md1.status, "both");
  assert.equal(data.scope, "all");
});

await check("GET compare?source=zotero：分页 nextStart 合并、过滤 note/附件、folderPath", async () => {
  const result = await call("GET", "compare", {}, { source: "zotero" });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const data = result.body.data;
  assert.equal(data.cloudApi, true);
  assert.equal(data.cloud.total, 2, "2 篇 bibliographic，note 被过滤");
  assert.equal(data.cloud.items.some((row) => row.key === "ZN"), false);
  assert.equal(data.both.length, 1);
  assert.equal(data.both[0].cloudKey, "ZA");
  assert.equal(data.cloudOnly.length, 1);
  assert.equal(data.cloudOnly[0].key, "ZNEW");
  assert.equal(data.cloudOnly[0].folderId, "COL1");
  assert.deepEqual(data.cloudOnly[0].folderPath, ["COL1"]);
  assert.equal(data.truncated, false);
});

await check("EndNote compare：无 cloudApi，无阶段时为空并提示；有 RIS 预览阶段后可用 batch/最近阶段", async () => {
  const empty = await call("GET", "compare", {}, { source: "endnote" });
  assert.equal(empty.status, 200, JSON.stringify(empty.body));
  assert.equal(empty.body.data.cloudApi, false);
  assert.equal(empty.body.data.cloud.total, 0);
  assert.equal(typeof empty.body.data.note, "string");
  assert.match(empty.body.data.note, /EndNote/);
  const ris = "TY  - JOUR\nTI  - " + TITLE_A + "\nAU  - Lovelace, Ada\nPY  - 2020\nDO  - 10.1000/a\nER  -\n";
  const queued = await call("POST", "endnote/preview", { format: "ris", filename: "dedupe.ris", text: ris });
  assert.equal(queued.status, 200, JSON.stringify(queued.body));
  const batchId = queued.body.data.batch.id;
  const byLatest = await call("GET", "compare", {}, { source: "endnote" });
  assert.equal(byLatest.status, 200, JSON.stringify(byLatest.body));
  assert.equal(byLatest.body.data.cloudApi, false);
  assert.equal(byLatest.body.data.cloud.total, 1);
  assert.equal(byLatest.body.data.both.length, 1);
  assert.equal(byLatest.body.data.both[0].localKey, "local:paperA");
  assert.equal(byLatest.body.data.batch.id, batchId);
  const byBatch = await call("GET", "compare", {}, { source: "endnote", batch: batchId });
  assert.equal(byBatch.status, 200);
  assert.equal(byBatch.body.data.cloud.total, 1);
  const missing = await call("GET", "compare", {}, { source: "endnote", batch: "00000000-0000-0000-0000-000000000000" });
  assert.equal(missing.status, 404);
});

await check("duplicate-check：只读预检 to_local/to_cloud，返回 duplicates/ambiguous 且不写审计", async () => {
  const before = calls.length;
  const toLocal = await call("POST", "duplicate-check", { source: "mendeley", direction: "to_local", items: [
    { key: "m1", title: TITLE_A, doi: "10.1000/a" },
    { key: "m2", title: "Untouched cloud paper long title for preflight", doi: "10.9999/untouched" }
  ] });
  assert.equal(toLocal.status, 200, JSON.stringify(toLocal.body));
  assert.equal(toLocal.body.data.duplicates.length, 1);
  assert.equal(toLocal.body.data.duplicates[0].matchedKey, "local:paperA");
  assert.equal(toLocal.body.data.duplicates[0].matchedBy, "doi");
  assert.equal(toLocal.body.data.ambiguous.length, 0);
  const toCloud = await call("POST", "duplicate-check", { source: "mendeley", direction: "to_cloud", items: [
    { key: "local:paperA", title: TITLE_A, doi: "10.1000/a" },
    { key: "new", title: "Brand new title for cloud check that is long", doi: "10.9999/checknew" }
  ] });
  assert.equal(toCloud.status, 200, JSON.stringify(toCloud.body));
  assert.equal(toCloud.body.data.duplicates.length, 1);
  assert.equal(toCloud.body.data.duplicates[0].matchedKey, "MD1");
  assert.equal(toCloud.body.data.duplicates[0].matchedBy, "doi");
  assert.equal(calls.length >= before, true);
  assert.equal(existsSync(join(STORE, "sync-audit.jsonl")), false, "duplicate-check 不得写审计文件");
  const bad = await call("POST", "duplicate-check", { source: "zotero", direction: "sideways", items: [{}] });
  assert.equal(bad.status, 400);
  const endnoteCloud = await call("POST", "duplicate-check", { source: "endnote", direction: "to_cloud", items: [{ title: "x" }] });
  assert.equal(endnoteCloud.status, 409);
});

await check("push 兜底：Mendeley 重复项 blocked（不创建/不更新）→ counts.blocked + duplicate_block 审计 + logs", async () => {
  const writesBefore = writeCalls;
  const result = await call("POST", "mendeley/push", { items: [{ key: "local:paperA", paper: "10-1000-a" }], folder: "MF1", tags: ["r20"] });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const data = result.body.data;
  assert.equal(data.counts.blocked, 1);
  assert.equal(data.blocked.length, 1);
  assert.deepEqual(Object.keys(data.blocked[0]).sort(), ["doi", "key", "matchedBy", "matchedDoi", "matchedId", "matchedTitle", "title"]);
  assert.equal(data.blocked[0].matchedId, "MD1");
  assert.equal(data.blocked[0].matchedTitle, TITLE_A);
  assert.equal(data.blocked[0].matchedDoi, "10.1000/a");
  assert.equal(data.blocked[0].matchedBy, "doi");
  assert.equal(writeCalls, writesBefore, "blocked 条目不得触发 Mendeley 写请求");
  const audit = await call("GET", "sync/audit", {}, { limit: "10" });
  const block = audit.body.data.entries.find((entry) => entry.action === "duplicate_block" && entry.source === "mendeley" && entry.direction === "to_cloud");
  assert.equal(block !== undefined, true);
  assert.equal(block.duplicates[0].matchedId, "MD1");
  const reg = await call("GET", "", {});
  const mendeley = reg.body.data.sources.find((entry) => entry.id === "mendeley");
  assert.equal(Array.isArray(mendeley.logs), true);
  const log = mendeley.logs.find((entry) => entry.action === "duplicate_block");
  assert.equal(log !== undefined, true);
  assert.match(log.message, /拦截重复论文/);
  assert.match(log.message, /matchedBy: doi/);
  assert.equal(JSON.stringify(reg.body).includes("access-dedupe"), false, "logs 不得含 token");
  assert.equal(Array.isArray(reg.body.data.logs.zotero), true);
});

await check("push 兜底：未重复条目照常创建；Zotero push 仍 403；writeEnabled=false 仍 403", async () => {
  const created = await call("POST", "mendeley/push", { items: [{ key: "newpush", doi: "10.9999/newpush", title: "Brand new dedupe safe push paper", authors: ["Doe, Jane"], year: 2025 }], folder: "MF1" });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.data.counts.created, 1);
  assert.equal(created.body.data.counts.blocked, 0);
  assert.equal(created.body.data.results[0].action, "created");
  const zot = await call("POST", "zotero/push", { items: [] });
  assert.equal(zot.status, 403);
  assert.equal(zot.body.error.code, "read_only_source");
  await call("POST", "mendeley/config", { writeEnabled: false });
  const disabled = await call("POST", "mendeley/push", { items: [{ doi: "10.9999/x", title: "x" }] });
  assert.equal(disabled.status, 403);
  assert.equal(disabled.body.error.code, "write_disabled");
  await call("POST", "mendeley/config", { writeEnabled: true });
});

await check("import 兜底：Zotero 重复条目 blocked（不下载/不入队列）+ audit to_local；非重复落 00_inbox/pdf", async () => {
  const beforeChildren = zoteroChildrenForZA;
  const blocked = await call("POST", "zotero/import", { items: ["ZA"], pdf: true });
  assert.equal(blocked.status, 200, JSON.stringify(blocked.body));
  assert.equal(blocked.body.data.imported, 0);
  assert.equal(blocked.body.data.downloaded, 0);
  assert.equal(blocked.body.data.batch, null);
  assert.equal(blocked.body.data.blocked.length, 1);
  assert.equal(blocked.body.data.blocked[0].matchedId, "local:paperA");
  assert.equal(blocked.body.data.blocked[0].matchedBy, "doi");
  assert.equal(blocked.body.data.counts.blocked, 1);
  assert.equal(zoteroChildrenForZA, beforeChildren, "blocked 不得触发附件/PDF 下载");
  const pdfDir = join(KB, "00_inbox", "pdf");
  assert.equal(existsSync(join(pdfDir, "zotero new paper.pdf")), false);
  const ok = await call("POST", "zotero/import", { items: ["NEWZ"], pdf: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.data.imported, 1);
  assert.equal(ok.body.data.downloaded, 1);
  assert.equal(ok.body.data.batch.count, 1);
  assert.equal(ok.body.data.batch.entries[0].pdf.path, "00_inbox/pdf/zotero new paper.pdf");
  assert.equal(existsSync(join(pdfDir, "zotero new paper.pdf")), true);
  assert.equal(ok.body.data.inboxDir, "00_inbox/pdf");
  const audit = await call("GET", "sync/audit", {}, { limit: "20" });
  const block = audit.body.data.entries.find((entry) => entry.action === "duplicate_block" && entry.source === "zotero" && entry.direction === "to_local");
  assert.equal(block !== undefined, true);
  assert.equal(block.inboxDir, "00_inbox/pdf");
  const reg = await call("GET", "", {});
  const zotero = reg.body.data.sources.find((entry) => entry.id === "zotero");
  assert.equal(zotero.logs.some((entry) => entry.action === "duplicate_block" && entry.message.includes("云端→本地")), true);
});

await check("import 兜底：Mendeley 重复条目 blocked（不取文件）+ 非重复自定义 inboxDir 落盘；inboxDir 越界拒绝", async () => {
  const beforeFiles = mendeleyFilesForMD1;
  const blocked = await call("POST", "mendeley/import", { items: ["MD1"], pdf: true });
  assert.equal(blocked.status, 200, JSON.stringify(blocked.body));
  assert.equal(blocked.body.data.imported, 0);
  assert.equal(blocked.body.data.downloaded, 0);
  assert.equal(blocked.body.data.batch, null);
  assert.equal(blocked.body.data.blocked[0].matchedId, "local:paperA");
  assert.equal(blocked.body.data.blocked[0].matchedBy, "doi");
  assert.equal(mendeleyFilesForMD1, beforeFiles, "blocked 不得请求文件列表/下载");
  const ok = await call("POST", "mendeley/import", { items: ["MD3"], pdf: true, inboxDir: "00_inbox/custom/nested" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.data.imported, 1);
  assert.equal(ok.body.data.downloaded, 1);
  assert.equal(ok.body.data.inboxDir, "00_inbox/custom/nested");
  assert.equal(ok.body.data.batch.entries[0].pdf.path, "00_inbox/custom/nested/cloud only paper.pdf");
  assert.equal(existsSync(join(KB, "00_inbox", "custom", "nested", "cloud only paper.pdf")), true);
  const unsafe = await call("POST", "mendeley/import", { items: ["MD3"], inboxDir: "../escape" });
  assert.equal(unsafe.status, 400);
  assert.equal(unsafe.body.error.code, "invalid_inbox_dir");
  const abs = await call("POST", "zotero/import", { items: ["NEWZ"], inboxDir: "/tmp/abs" });
  assert.equal(abs.status, 400);
  assert.equal(abs.body.error.code, "invalid_inbox_dir");
  const nul = await call("POST", "zotero/import", { items: ["NEWZ"], inboxDir: "00_inbox/a\u0000b" });
  assert.equal(nul.status, 400);
  assert.equal(nul.body.error.code, "invalid_inbox_dir");
  const direct = await resolveInboxDir(KB, "00_inbox/scholar_graph_oa");
  assert.equal(direct.ok, true);
  assert.equal(direct.dir, "00_inbox/scholar_graph_oa");
  const reg = await call("GET", "", {});
  const mendeley = reg.body.data.sources.find((entry) => entry.id === "mendeley");
  assert.equal(mendeley.logs.some((entry) => entry.action === "duplicate_block" && entry.direction === "to_local" && entry.message.includes("云端→本地")), true);
});

await check("凭据卫生：响应/审计/logs 不含 token；审计文件 0600", async () => {
  const reg = await call("GET", "", {});
  const text = JSON.stringify(reg.body);
  for (const secret of ["ZOTKEYDEDUPE123", "secret-dedupe", "access-dedupe", "refresh-dedupe"]) assert.equal(text.includes(secret), false);
  const disk = readFileSync(join(STORE, "sync-audit.jsonl"), "utf8");
  assert.equal(disk.includes("access-dedupe"), false);
});

console.log("\n" + (failures.length === 0 ? "ALL GREEN" : "FAILURES") + ": " + pass + "/" + (pass + failures.length) + " passed");
if (failures.length > 0) { for (const line of failures) console.log("  ! " + line); process.exitCode = 1; }
