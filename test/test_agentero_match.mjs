#!/usr/bin/env node
/*
 * T9 · 宿主 GET /kb-agentero-match（DOI/标题 → Agentero paper id）离线测试。
 *
 * 真 import lib/index.js；SG_AGENTERO_VAULT 指向 /tmp fixture（真实 vault 只读、零触碰）。
 * 覆盖：DOI 规范化命中、标题规范化命中（HTML/弯引号/大小写）、不做模糊匹配、
 * 歧义、缺参 400、路径安全（vault 外 symlink 不读）、坏 JSON 跳过、60s 缓存。
 * 负控：把 DOI 规范化改成“恒返回空串” → DOI 命中断言必须转红。
 * 用法：node test/test_agentero_match.mjs
 */
import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = dirname(HERE);

const VAULT = join(tmpdir(), "kb_t25_agentero", "Agentero_Vault");
const OUTSIDE = join(tmpdir(), "kb_t25_outside");
rmSync(join(tmpdir(), "kb_t25_agentero"), { recursive: true, force: true });
rmSync(OUTSIDE, { recursive: true, force: true });

const meta = (id, title, doi) => JSON.stringify({ id, title, doi, type: "paper" }, null, 2);
function put(dir, payload) {
  const abs = join(VAULT, "papers", dir);
  mkdirSync(abs, { recursive: true });
  writeFileSync(join(abs, "metadata.json"), payload, "utf8");
  return abs;
}

put("a-doi", meta("a-doi", "Fixture study of example matrices", "10.9999/Fixture.5"));
put("b-title", meta("b-title", "Example ‘Fixture’ Study of Synthetic Cells", "10.9999/fixture.6"));
put("c-dup1", meta("c-dup1", "Duplicate Paper", "10.9999/dup.1"));
put("c-dup2", meta("c-dup2", "Duplicate Paper", "10.5555/other"));
put("e-no-meta", "");
rmSync(join(VAULT, "papers", "e-no-meta", "metadata.json"), { force: true });
put("f-bad-json", "{ this is not json ");
put("g-near-title", meta("g-near-title", "Example Fixture Study of Synthetic Cells in a Chronic Model", "10.7777/near"));

const outsideDir = join(OUTSIDE, "leak");
mkdirSync(outsideDir, { recursive: true });
writeFileSync(join(outsideDir, "metadata.json"), meta("leak", "Outside Secret", "10.6666/leak"));
symlinkSync(outsideDir, join(VAULT, "papers", "z-symlink-outside"));

process.env.SG_AGENTERO_VAULT = VAULT;

const mod = await import(pathToFileURL(join(PLUGIN, "lib", "index.js")).href);
const { __agenteroInternals: A, handler } = mod;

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

const match = (params, opts) => A.buildAgenteroMatch(new URLSearchParams(params), opts);
const data = async (params, opts) => (await match(params, opts)).body.data;

function fakeRes() {
  const res = {
    status: null,
    headers: null,
    body: null,
    writableEnded: false,
    setHeader(name, value) { res.headers = Object.assign({}, res.headers, { [name]: value }); },
    writeHead(status, headers) { res.status = status; res.headers = Object.assign({}, res.headers, headers || {}); },
    end(text) { res.writableEnded = true; res.body = JSON.parse(text); }
  };
  return res;
}

/* ---------------- 1. DOI ---------------- */
await check("DOI 命中：大小写 + https://doi.org/ 前缀 + 空白都规范化", async () => {
  for (const raw of ["10.9999/fixture.5", "  10.9999/FIXTURE.5 ", "https://doi.org/10.9999/fixture.5", "doi: 10.9999/fixture.5"]) {
    const d = await data({ doi: raw });
    assert.equal(d.matched, true, raw);
    assert.equal(d.id, "a-doi", raw);
    assert.equal(d.openId, "papers/a-doi");
    assert.equal(d.address, "dsh-resource://agentero-paper/papers/a-doi");
    assert.equal(d.matchedBy, "doi");
  }
});

/* ---------------- 2. 标题 ---------------- */
await check("标题命中：弯引号/大小写差异被规范化抹平", async () => {
  const d = await data({ title: "example ‘FIXTURE’ Study of Synthetic Cells" });
  assert.equal(d.matched, true);
  assert.equal(d.id, "b-title");
  assert.equal(d.matchedBy, "title");
  assert.match(d.address, /^dsh-resource:\/\/agentero-paper\/papers\//);
});

await check("标题命中：输入带 HTML 标签也能匹配", async () => {
  const d = await data({ title: "<b>Example</b> <i>Fixture</i> Study of Synthetic Cells" });
  assert.equal(d.matched, true);
  assert.equal(d.id, "b-title");
});

/* ---------------- 3. 不做模糊匹配 ---------------- */
await check("近似标题不匹配（不做模糊匹配）→ title_not_found", async () => {
  const d = await data({ title: "Example Fixture Study of Synthetic Cells Extended" });
  assert.equal(d.matched, false);
  assert.equal(d.reason, "title_not_found");
});

await check("未知 DOI（无标题）→ doi_not_found", async () => {
  const d = await data({ doi: "10.0000/nope" });
  assert.equal(d.matched, false);
  assert.equal(d.reason, "doi_not_found");
});

await check("DOI 未命中时才回退到标题（契约顺序：DOI 优先，其次 title）", async () => {
  const d = await data({ doi: "10.0000/nope", title: "Example Fixture Study of Synthetic Cells" });
  assert.equal(d.matched, true);
  assert.equal(d.id, "b-title");
  assert.equal(d.matchedBy, "title");
});

await check("DOI 命中时不再看标题（即使标题指向另一篇）", async () => {
  const d = await data({ doi: "10.5555/OTHER", title: "Example Fixture Study of Synthetic Cells" });
  assert.equal(d.id, "c-dup2");
  assert.equal(d.matchedBy, "doi");
});

/* ---------------- 4. 歧义 ---------------- */
await check("同一标题两条记录 → ambiguous + candidates", async () => {
  const d = await data({ title: "Duplicate Paper" });
  assert.equal(d.matched, false);
  assert.equal(d.reason, "ambiguous");
  assert.deepEqual(d.candidates.slice().sort(), ["c-dup1", "c-dup2"]);
  assert.equal(d.matchedBy, "title");
});

/* ---------------- 5. 参数与结构 ---------------- */
await check("两个参数都缺 → 400 missing_query", async () => {
  const r = await match({});
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, "missing_query");
});

await check("命中响应字段齐全（id/openId/title/doi/address/scanned）", async () => {
  const d = await data({ doi: "10.5555/OTHER" });
  assert.equal(d.id, "c-dup2");
  assert.equal(typeof d.title, "string");
  assert.equal(typeof d.doi, "string");
  assert.equal(typeof d.scanned, "number");
  assert.equal(d.truncated, false);
});

/* ---------------- 6. 路径安全 / 坏数据 ---------------- */
await check("路径安全：vault 外的 symlink 不读（leak 永不出现）", async () => {
  const d = await data({ doi: "10.6666/leak" });
  assert.equal(d.matched, false);
  assert.equal(d.reason, "doi_not_found");
  const all = await A.loadAgenteroIndex();
  assert.equal(all.entries.some((entry) => entry.id === "leak"), false);
});

await check("坏 JSON / 缺 metadata.json 的目录被跳过而不是报错", async () => {
  const index = await A.loadAgenteroIndex();
  assert.equal(index.entries.some((entry) => entry.id === "f-bad-json"), false);
  assert.equal(index.entries.some((entry) => entry.id === "e-no-meta"), false);
  assert.equal(index.scanned >= 5, true);
});

/* ---------------- 7. 路由接线 ---------------- */
await check("路由接线：GET /api/scholar-graph/kb-agentero-match?doi=… 返回 200", async () => {
  const res = fakeRes();
  await handler({ method: "GET", url: "/api/scholar-graph/kb-agentero-match?doi=10.9999/fixture.5", headers: {} }, res);
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.data.id, "a-doi");
  assert.equal(res.body.data.address, "dsh-resource://agentero-paper/papers/a-doi");
});

/* ---------------- 8. 缓存 ---------------- */
await check("60s 缓存：TTL 内新增论文不可见，过期后可见", async () => {
  A.resetAgenteroCache();
  const t0 = 1_700_000_000_000;
  const first = await data({ doi: "10.4242/cache" }, { now: t0 });
  assert.equal(first.matched, false);

  put("h-cache", meta("h-cache", "Cache Test", "10.4242/cache"));

  const cached = await data({ doi: "10.4242/cache" }, { now: t0 + 30_000 });
  assert.equal(cached.matched, false, "TTL 内应命中旧索引");
  assert.equal(cached.cached, true);

  const refreshed = await data({ doi: "10.4242/cache" }, { now: t0 + 61_000 });
  assert.equal(refreshed.matched, true, "TTL 过期后应重建索引");
  assert.equal(refreshed.cached, false);
  assert.equal(refreshed.id, "h-cache");
});

/* ---------------- 9. 只读性 ---------------- */
await check("只读：调用后 vault 文件字节不变", async () => {
  const file = join(VAULT, "papers", "a-doi", "metadata.json");
  const before = readFileSync(file);
  await data({ doi: "10.9999/fixture.5" });
  assert.deepEqual(readFileSync(file), before);
});

/* ---------------- 10. 负控 ---------------- */
await check("负控：把 DOI 规范化改坏成恒空 → DOI 命中断言必须转红", async () => {
  const NEG = join(tmpdir(), "kb_t25_neg");
  rmSync(NEG, { recursive: true, force: true });
  mkdirSync(join(NEG, "lib"), { recursive: true });
  const source = readFileSync(join(PLUGIN, "lib", "index.js"), "utf8");
  const broken = source.replace(
    '    .replace(/\\s+/g, "")\n    .toLowerCase();',
    '    .replace(/\\s+/g, "")\n    .toLowerCase()\n    .replace(/^.*$/, "");'
  );
  assert.notEqual(broken, source, "负控前提：替换点必须存在");
  writeFileSync(join(NEG, "lib", "index.js"), broken);
  symlinkSync(join(PLUGIN, "lib", "kb-api.mjs"), join(NEG, "lib", "kb-api.mjs"));
  symlinkSync(join(PLUGIN, "lib", "kb-match.mjs"), join(NEG, "lib", "kb-match.mjs"));
symlinkSync(join(PLUGIN, "lib", "standalone-server.mjs"), join(NEG, "lib", "standalone-server.mjs"));
  symlinkSync(join(PLUGIN, "lib", "kb-env.mjs"), join(NEG, "lib", "kb-env.mjs"));
  const neg = await import(pathToFileURL(join(NEG, "lib", "index.js")).href + "?neg=t25");
  const d = await neg.__agenteroInternals.buildAgenteroMatch(new URLSearchParams({ doi: "10.9999/fixture.5" }));
  assert.equal(d.body.data.matched, false, "规范化被改坏后不应命中 —— 说明断言检测的是匹配本身");
  assert.equal(A.normalizeDoi("DOI: 10.1/X ") === "10.1/x", true);
});

console.log("\n" + (failures.length === 0 ? "ALL GREEN" : "FAILURES") + ": " + pass + "/" + (pass + failures.length) + " passed");
if (failures.length > 0) {
  for (const line of failures) console.log("  ! " + line);
  process.exitCode = 1;
}
