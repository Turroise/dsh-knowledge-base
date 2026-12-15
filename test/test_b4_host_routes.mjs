#!/usr/bin/env node
/*
 * SG4 batch B (宿主侧) · B2/B3 宿主路由离线测试。
 *
 * 覆盖 4 条新能力（lookup / display-limits / add-nodes / parse-list / local-file 共 6 条路由）：
 *   (a) 注入假 spawn —— 断言 argv 契约、参数校验、错误映射、busy 锁、超时/溢出；
 *   (b) 真 spawn + /tmp fixture 里的假 sg_lookup/sg_addnodes/sg_limits.py —— 证明接线真好使；
 *   (c) parse-list 的分类与 python sg_lookup.classify 逐样本对拍（真解释器，只读）；
 *   (d) 负控 ≥5 条：把 lib/index.js 复制到 /tmp 改坏一处 → 断言必须转红 → 真文件 sha 前后相同。
 * fixture 全部在 /tmp，SG_KB_ROOT 指过去；插件源码 sha 前后对账。
 *
 * 用法：node test/test_b4_host_routes.mjs
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = dirname(HERE);
const REAL_MODULE = join(PLUGIN_DIR, "lib", "index.js");
const FIXTURE_SCRIPTS = join(HERE, "fixtures", "scripts");

const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const REAL_SHA_BEFORE = sha(readFileSync(REAL_MODULE));

/* ---------------- /tmp fixture 知识库（真树零写入） ---------------- */
const FIX = join(tmpdir(), "sg_b4_host_fixture");
rmSync(FIX, { recursive: true, force: true });
const SG = join(FIX, "scholar_graph");
const SCRIPTS = join(SG, "scripts");
mkdirSync(SCRIPTS, { recursive: true });
mkdirSync(join(FIX, "config"), { recursive: true });
mkdirSync(join(FIX, "_templates"), { recursive: true });
const OUTSIDE = join(tmpdir(), "sg_b4_outside.txt");
writeFileSync(OUTSIDE, "outside the allowed roots\n");
const FAKE_LOG = join(FIX, "fake_args.jsonl");
writeFileSync(FAKE_LOG, "");

const FAKE_HEAD = "import json, os, sys\nargv = sys.argv[1:]\nlog = os.environ.get('B4_FAKE_LOG')\nif log:\n    open(log, 'a', encoding='utf-8').write(json.dumps({'script': os.environ.get('B4_FAKE_NAME'), 'argv': argv}) + '\\n')\n";
writeFileSync(join(SCRIPTS, "sg_lookup.py"), FAKE_HEAD + [
  "print(json.dumps({'ok': True, 'data': {'input': 'fixture', 'kind': 'paper', 'normalized': '10.9999/b4.0001',",
  "  'existing': False, 'node_id': None, 'matched_by': None, 'requests': 1,",
  "  'preview': {'title': 'SG4 B4 fixture paper', 'metadata': {'title': 'SG4 B4 fixture paper', 'year': 2024}}}}, ensure_ascii=False))",
  "sys.exit(0)"
].join("\n"));
writeFileSync(join(SCRIPTS, "sg_addnodes.py"), FAKE_HEAD + [
  "apply = '--apply' in argv",
  "items = [argv[i + 1] for i, a in enumerate(argv) if a == '--item']",
  "rows = [{'item': it, 'kind': it.split(':')[0], 'identifier': it.split(':', 1)[1], 'status': 'added' if apply else 'planned',",
  "         'node_id': 'paper:x', 'record': 'records/papers/x.md', 'detail': None, 'exit_code': 0} for it in items]",
  "summary = {'requested': len(items), 'planned': 0 if apply else len(items), 'added': len(items) if apply else 0,",
  "           'skipped_exists': 0, 'needs_orcid': 0, 'failed': 0, 'requests': 0}",
  "print(json.dumps({'ok': True, 'dry_run': not apply, 'applied': apply, 'root': 'fixture', 'items': rows,",
  "  'summary': summary, 'warnings': [], 'lock': None}, ensure_ascii=False))",
  "sys.exit(0)"
].join("\n"));
writeFileSync(join(SCRIPTS, "sg_limits.py"), FAKE_HEAD + [
  "cmd = [a for a in argv if not a.startswith('--') and a not in ('show', 'set') and not a.isdigit()]",
  "value = None",
  "for i, a in enumerate(argv):",
  "    if a == '--value':",
  "        value = int(argv[i + 1])",
  "if 'set' in argv:",
  "    print(json.dumps({'ok': True, 'data': {'changed': True, 'before': 10, 'after': value,",
  "      'sha256_before': 'x', 'sha256_after': 'y', 'path': 'state/tracking.json', 'actor': 'fixture', 'audit': 'logs/edits.jsonl'}}, ensure_ascii=False))",
  "else:",
  "    print(json.dumps({'ok': True, 'data': {'per_author_limit': 10, 'explicit': False, 'default': 10, 'min': 1, 'max': 50,",
  "      'path': 'state/tracking.json', 'absolute_path': '/tmp/x/state/tracking.json', 'sha256': 'abc',",
  "      'state_exists': True, 'tracking_entries': 4, 'note': 'fixture'}}, ensure_ascii=False))",
  "sys.exit(0)"
].join("\n"));

/* local-file 白名单根只用 fixture 目录（env 钩子），真 $HOME 不参与。 */
process.env.SG_KB_ROOT = FIX;
process.env.SG_LOCAL_ROOTS = join(FIX, "local");
process.env.B4_FAKE_LOG = FAKE_LOG;
process.env.SG_PYTHON = process.env.KB_PYTHON || process.env.SG_PYTHON || "python3";
const LOCAL = join(FIX, "local");
mkdirSync(join(LOCAL, "sub"), { recursive: true });
writeFileSync(join(LOCAL, "a.md"), "# fixture\n");
writeFileSync(join(LOCAL, "b.csv"), "name,orcid\nSara,0000-0002-1825-0097\n");
writeFileSync(join(LOCAL, "run.exe"), "MZ");
writeFileSync(join(LOCAL, "big.txt"), "x".repeat(1024 * 1024 + 1));
symlinkSync(OUTSIDE, join(LOCAL, "escape.txt"));

const { __b4Internals: X, handler } = await import(pathToFileURL(REAL_MODULE).href);

let pass = 0;
const failures = [];
const reds = [];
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

/* ---------------- 假 req / res ---------------- */
const fakeReq = (body, opts) => {
  const options = opts || {};
  const text = body === undefined ? "" : (typeof body === "string" ? body : JSON.stringify(body));
  const chunks = text.length === 0 ? [] : [Buffer.from(text, "utf8")];
  return {
    method: options.method || "POST",
    url: options.url || "/api/scholar-graph/add-nodes",
    headers: text.length === 0 ? {} : { "content-length": String(Buffer.byteLength(text)) },
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        next: async () => (index < chunks.length ? { value: chunks[index++], done: false } : { value: undefined, done: true })
      };
    }
  };
};

const fakeRes = () => {
  const res = {
    status: null,
    headers: {},
    body: null,
    writableEnded: false,
    setHeader(name, value) { res.headers[name.toLowerCase()] = value; },
    writeHead(status, headers) { res.status = status; Object.assign(res.headers, headers || {}); },
    end(text) { res.writableEnded = true; res.body = typeof text === "string" ? JSON.parse(text) : null; }
  };
  return res;
};

const call = async (path, body, opts) => {
  const res = fakeRes();
  await handler(fakeReq(body, Object.assign({ url: "/api/scholar-graph/" + path }, opts || {})), res);
  return res;
};
const callGet = async (path, query) => {
  const res = fakeRes();
  const url = "/api/scholar-graph/" + path + (query ? "?" + new URLSearchParams(query).toString() : "");
  await handler(fakeReq(undefined, { method: "GET", url: url }), res);
  return res;
};

/* 直接调处理器时 RouteError 会抛（handler 才负责转成 JSON），这里统一折成同一形状的响应。 */
const settle = async (promise) => {
  try {
    return await promise;
  } catch (error) {
    return {
      status: typeof error.status === "number" ? error.status : 500,
      body: { ok: false, error: { code: error.code, message: error.message } }
    };
  }
};

/** 注入假 spawn：记录 argv，响应由 over 决定。 */
function makeSpawn(over) {
  const calls = [];
  const fn = async (python, argv, timeoutMs, maxBytes, env) => {
    calls.push({ python, argv: argv.slice(), timeoutMs, maxBytes, env });
    const result = typeof over === "function" ? await over(python, argv) : over;
    return result || { code: 0, signal: null, overflow: false, stderrBytes: 0, stdout: "{}" };
  };
  return { spawn: fn, calls };
}
const reply = (data, code) => ({ code: code === undefined ? 0 : code, signal: null, overflow: false, stderrBytes: 0, stdout: JSON.stringify(data) });
const optsWith = (spawn, timeoutMs, extra) => Object.assign({ spawn, timeoutMs }, extra);

/* ================= 1. 常量与白名单契约 ================= */
await check("常量：脚本路径落在注入根内 / 超时 / 上限 / POST-only 名单", () => {
  assert.equal(X.B4_SCRIPTS.lookup, join(SG, "scripts", "sg_lookup.py"));
  assert.equal(X.B4_SCRIPTS.add_nodes, join(SG, "scripts", "sg_addnodes.py"));
  assert.equal(X.B4_SCRIPTS.limits, join(SG, "scripts", "sg_limits.py"));
  assert.equal(X.B4_TIMEOUT_MS.lookup, 30000);
  assert.equal(X.B4_TIMEOUT_MS.add_nodes, 120000);
  assert.equal(X.B4_TIMEOUT_MS.limits, 20000);
  assert.deepEqual(X.POST_ONLY_ROUTES.slice(), ["add-nodes", "parse-list", "kb-upload"]);
  assert.deepEqual(X.ADD_NODE_KINDS.slice(), ["author", "paper"]);
  assert.deepEqual(X.LOCAL_FILE_EXTS.slice(), [".txt", ".csv", ".tsv", ".md", ".json"]);
  assert.equal(X.ADD_NODES_MAX_ITEMS, 20);
  assert.equal(X.PER_AUTHOR_LIMIT_MIN, 1);
  assert.equal(X.PER_AUTHOR_LIMIT_MAX, 50);
  assert.equal(X.B4_ENV.PYTHONDONTWRITEBYTECODE, "1");
});

await check("WRITE_ROUTES 只收真写路由（add-nodes / display-limits），只读路由不进闸门", () => {
  const source = readFileSync(REAL_MODULE, "utf8");
  const line = /const WRITE_ROUTES = Object\.freeze\(\[([^\]]*)\]\)/.exec(source);
  assert.ok(line !== null, "WRITE_ROUTES 必须存在");
  const routes = line[1].split(",").map((v) => v.trim().replace(/"/g, "")).filter(Boolean);
  assert.ok(routes.includes("add-nodes"));
  assert.ok(routes.includes("display-limits"));
  for (const readOnly of ["lookup", "parse-list", "local-file"]) {
    assert.equal(routes.includes(readOnly), false, readOnly + " 是只读路由，不能进 WRITE_ROUTES");
  }
});

/* ================= 2. GET /lookup ================= */
await check("lookup 成功：argv 契约 + 直传 data", async () => {
  const s = makeSpawn(reply({ ok: true, data: { input: "10.1/x", kind: "paper", existing: false } }));
  const res = await X.buildLookup(new URLSearchParams({ input: "10.1/x" }), optsWith(s.spawn));
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.data.kind, "paper");
  assert.deepEqual(s.calls[0].argv, [X.B4_SCRIPTS.lookup, "--sg-root", SG, "--input", "10.1/x", "--kind", "auto", "--max-requests", "4", "--json"]);
  assert.equal(s.calls[0].env.PYTHONDONTWRITEBYTECODE, "1");
});

await check("lookup 参数：空 input / 超长 / 控制字符 / 非法 kind / maxRequests 越界", async () => {
  const s = makeSpawn(reply({ ok: true, data: {} }));
  assert.equal((await X.buildLookup(new URLSearchParams({}), optsWith(s.spawn))).status, 400);
  assert.equal((await X.buildLookup(new URLSearchParams({ input: "x".repeat(401) }), optsWith(s.spawn))).status, 400);
  assert.equal((await X.buildLookup(new URLSearchParams({ input: "a\u0001b" }), optsWith(s.spawn))).status, 400);
  assert.equal((await X.buildLookup(new URLSearchParams({ input: "10.1/x", kind: "book" }), optsWith(s.spawn))).status, 400);
  assert.equal((await X.buildLookup(new URLSearchParams({ input: "10.1/x", maxRequests: "13" }), optsWith(s.spawn))).status, 400);
  assert.equal((await X.buildLookup(new URLSearchParams({ input: "10.1/x", maxRequests: "abc" }), optsWith(s.spawn))).status, 400);
  assert.equal(s.calls.length, 0, "校验失败不许 spawn");
});

await check("lookup 失败：unsupported_source 转成 data（200/ok）+ 429 预算 / 502 源失败仍是 HTTP 错误", async () => {
  const unsupported = makeSpawn(reply({ ok: false, error: { code: "unsupported_source", message: "no API", status: 200 } }));
  // R2: the URL is resolved first and the fake fetch refuses it offline; either
  // way the answer must be DATA the form can print, not a body without `data`.
  const offlineFetch = async () => { throw new Error("offline fixture"); };
  const a = await X.buildLookup(new URLSearchParams({ input: "https://scholar.google.com/x" }),
    optsWith(unsupported.spawn, undefined, { fetch: offlineFetch }));
  assert.equal(a.status, 200);
  assert.equal(a.body.ok, true, "来源不支持是数据，不是宿主故障");
  assert.equal(a.body.data.supported, false);
  assert.equal(typeof a.body.reason, "string");
  assert.equal(a.body.data.error.code, "unsupported_source");
  assert.equal(a.body.data.reason, a.body.reason);
  const budget = makeSpawn(reply({ ok: false, error: { code: "network_budget", message: "out", status: 429 } }, 3));
  const b = await X.buildLookup(new URLSearchParams({ input: "10.1/x" }), optsWith(budget.spawn));
  assert.equal(b.status, 429);
  const failed = makeSpawn(reply({ ok: false, error: { code: "lookup_source_failed", message: "down", status: 502 } }, 3));
  const c = await X.buildLookup(new URLSearchParams({ input: "10.1/x" }), optsWith(failed.spawn));
  assert.equal(c.status, 502);
});

await check("lookup 超时/溢出/坏 JSON → 504 lookup_timeout / 502 lookup_overflow / 502 lookup_bad_output", async () => {
  const slow = makeSpawn({ code: null, signal: "SIGKILL", overflow: false, stderrBytes: 0, stdout: "" });
  const a = await settle(X.buildLookup(new URLSearchParams({ input: "10.1/x" }), optsWith(slow.spawn, 500)));
  assert.equal(a.status, 504);
  assert.equal(a.body.error.code, "lookup_timeout");
  const big = makeSpawn({ code: null, signal: "SIGKILL", overflow: true, stderrBytes: 0, stdout: "" });
  const b = await settle(X.buildLookup(new URLSearchParams({ input: "10.1/x" }), optsWith(big.spawn)));
  assert.equal(b.status, 502);
  assert.equal(b.body.error.code, "lookup_overflow");
  const junk = makeSpawn({ code: 0, signal: null, overflow: false, stderrBytes: 0, stdout: "not json" });
  const c = await settle(X.buildLookup(new URLSearchParams({ input: "10.1/x" }), optsWith(junk.spawn)));
  assert.equal(c.status, 502);
  assert.equal(c.body.error.code, "lookup_bad_output");
});

/* ================= 3. GET /display-limits ================= */
await check("display-limits 读：show 子命令 + data 透传", async () => {
  const s = makeSpawn(reply({ ok: true, data: { per_author_limit: 10, min: 1, max: 50, explicit: false } }));
  const res = await X.buildDisplayLimits(new URLSearchParams(), optsWith(s.spawn));
  assert.equal(res.status, 200);
  assert.equal(res.body.data.per_author_limit, 10);
  assert.deepEqual(s.calls[0].argv, [X.B4_SCRIPTS.limits, "--sg-root", SG, "show", "--json"]);
});

await check("display-limits 读失败：脚本错误状态透传（409 冲突）", async () => {
  const s = makeSpawn(reply({ ok: false, error: { code: "cas_conflict", message: "moved", status: 409 } }, 3));
  const res = await X.buildDisplayLimits(new URLSearchParams(), optsWith(s.spawn));
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "cas_conflict");
});

/* ================= 4. POST /display-limits ================= */
await check("display-limits 写：value 校验 + argv（--actor 默认值 / 可选 CAS）", async () => {
  const s = makeSpawn(reply({ ok: true, data: { changed: true, before: 10, after: 12 } }));
  const res = await X.handleDisplayLimitsWrite(fakeReq({ value: 12 }), optsWith(s.spawn));
  assert.equal(res.status, 200);
  assert.equal(res.body.data.after, 12);
  assert.deepEqual(s.calls[0].argv, [
    X.B4_SCRIPTS.limits, "--sg-root", SG, "set", "--value", "12", "--actor", "ui:/api/scholar-graph/display-limits", "--json"
  ]);
  const s2 = makeSpawn(reply({ ok: true, data: {} }));
  await X.handleDisplayLimitsWrite(fakeReq({ value: 3, ifMatchSha256: "a".repeat(64), reason: "tune" }), optsWith(s2.spawn));
  assert.deepEqual(s2.calls[0].argv.slice(6), ["--actor", "ui:/api/scholar-graph/display-limits", "--reason", "tune", "--if-match-sha256", "a".repeat(64), "--json"]);
});

await check("display-limits 写：0/51 → 422，非整数 → 400，越界不 spawn", async () => {
  const s = makeSpawn(reply({ ok: true, data: {} }));
  assert.equal((await settle(X.handleDisplayLimitsWrite(fakeReq({ value: 0 }), optsWith(s.spawn)))).status, 422);
  assert.equal((await settle(X.handleDisplayLimitsWrite(fakeReq({ value: 51 }), optsWith(s.spawn)))).status, 422);
  assert.equal((await settle(X.handleDisplayLimitsWrite(fakeReq({ value: "3" }), optsWith(s.spawn)))).status, 400);
  assert.equal((await settle(X.handleDisplayLimitsWrite(fakeReq({ value: 3.5 }), optsWith(s.spawn)))).status, 400);
  assert.equal(s.calls.length, 0);
});

await check("display-limits 写：body 超 8KiB → 413 body_too_large", async () => {
  const res = await call("display-limits", { value: 3, reason: "r".repeat(9000) });
  assert.equal(res.status, 413);
  assert.equal(res.body.error.code, "body_too_large");
});

/* ================= 5. POST /add-nodes ================= */
await check("add-nodes：dryRun 默认 TRUE（argv 无 --apply，响应 dry_run=true）", async () => {
  const s = makeSpawn(reply({ ok: true, dry_run: true, items: [{ item: "paper:10.1/x" }], summary: { planned: 1 } }));
  const res = await X.handleAddNodes(fakeReq({ items: [{ kind: "paper", identifier: "10.1/x" }] }), optsWith(s.spawn));
  assert.equal(res.status, 200);
  assert.equal(res.body.dry_run, true);
  assert.deepEqual(s.calls[0].argv, [X.B4_SCRIPTS.add_nodes, "--sg-root", SG, "--item", "paper:10.1/x", "--json"]);
});

await check("add-nodes：dryRun 只有显式 false 才真写（argv 带 --apply）", async () => {
  const s = makeSpawn(reply({ ok: true, dry_run: false, applied: true, items: [{ item: "author:0000-0002-1825-0097" }] }));
  const res = await X.handleAddNodes(fakeReq({ items: [{ kind: "author", identifier: "0000-0002-1825-0097" }], dryRun: false }), optsWith(s.spawn));
  assert.equal(res.status, 200);
  assert.equal(s.calls[0].argv.includes("--apply"), true);
  assert.deepEqual(s.calls[0].argv.slice(-2), ["--apply", "--json"]);
});

await check("add-nodes：items 校验（空 / 超 20 / 坏 kind / 前导 - / 控制字符 / 非布尔 dryRun）", async () => {
  const s = makeSpawn(reply({ ok: true, items: [] }));
  const bad = async (body) => (await settle(X.handleAddNodes(fakeReq(body), optsWith(s.spawn)))).status;
  assert.equal(await bad({ items: [] }), 400);
  assert.equal(await bad({ items: Array.from({ length: 21 }, () => ({ kind: "paper", identifier: "10.1/x" })) }), 400);
  assert.equal(await bad({ items: [{ kind: "book", identifier: "10.1/x" }] }), 400);
  assert.equal(await bad({ items: [{ kind: "paper", identifier: "--apply" }] }), 400);
  assert.equal(await bad({ items: [{ kind: "paper", identifier: "10.1/\nx" }] }), 400);
  assert.equal(await bad({ items: [{ kind: "paper", identifier: "x".repeat(401) }] }), 400);
  assert.equal(await bad({ items: [{ kind: "paper", identifier: "10.1/x" }], dryRun: "false" }), 400);
  assert.equal(s.calls.length, 0, "校验失败不许 spawn");
});

await check("add-nodes 限流：并发第二批 429 add_nodes_busy，结束后释放", async () => {
  X.resetB4State();
  let release = null;
  const s = makeSpawn(() => new Promise((resolve) => {
    release = () => resolve(reply({ ok: true, dry_run: true, items: [] }));
  }));
  const first = settle(X.handleAddNodes(fakeReq({ items: [{ kind: "paper", identifier: "10.1/x" }] }), optsWith(s.spawn)));
  try {
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(X.addNodesBusy(), true);
    const second = await settle(X.handleAddNodes(fakeReq({ items: [{ kind: "paper", identifier: "10.1/y" }] }), optsWith(s.spawn)));
    assert.equal(second.status, 429);
    assert.equal(second.body.error.code, "add_nodes_busy");
  } finally {
    release();
  }
  const done = await first;
  assert.equal(done.status, 200);
  assert.equal(X.addNodesBusy(), false);
});

await check("add-nodes 超时/溢出 → 504 add_nodes_timeout / 502 add_nodes_overflow；单条失败仍 200", async () => {
  const slow = makeSpawn({ code: null, signal: "SIGKILL", overflow: false, stderrBytes: 0, stdout: "" });
  const a = await settle(X.handleAddNodes(fakeReq({ items: [{ kind: "paper", identifier: "10.1/x" }] }), optsWith(slow.spawn, 300)));
  assert.equal(a.status, 504);
  assert.equal(a.body.error.code, "add_nodes_timeout");
  assert.equal(X.addNodesBusy(), false, "超时后锁必须释放");
  const big = makeSpawn({ code: null, signal: "SIGKILL", overflow: true, stderrBytes: 0, stdout: "" });
  const b = await settle(X.handleAddNodes(fakeReq({ items: [{ kind: "paper", identifier: "10.1/x" }] }), optsWith(big.spawn)));
  assert.equal(b.status, 502);
  assert.equal(b.body.error.code, "add_nodes_overflow");
  const partial = makeSpawn(reply({ ok: false, dry_run: true, items: [{ item: "paper:10.1/x", status: "failed" }], summary: { failed: 1 } }, 1));
  const c = await X.handleAddNodes(fakeReq({ items: [{ kind: "paper", identifier: "10.1/x" }] }), optsWith(partial.spawn));
  assert.equal(c.status, 200, "逐条失败是数据，不是路由失败");
  assert.equal(c.body.ok, false);
  assert.equal(c.body.summary.failed, 1);
});

/* ================= 6. POST /parse-list ================= */
await check("parse-list：多行混排分类 + 去重 + 计数", async () => {
  const res = await call("parse-list", {
    name: "batch1",
    text: ["10.9999/fixture.1", "0000-0002-1825-0097", "https://doi.org/10.9999/fixture.2", "Ada Example", "10.9999/fixture.1", "", "https://example.org/x"].join("\n")
  });
  assert.equal(res.status, 200);
  const data = res.body.data;
  assert.equal(data.name, "batch1");
  assert.deepEqual(data.items.map((i) => i.kind + "|" + i.identifier), [
    "paper|10.9999/fixture.1",
    "author|0000-0002-1825-0097",
    "paper|10.9999/fixture.2",
    "author|Ada Example"
  ]);
  assert.equal(data.counts.duplicates, 1);
  assert.equal(data.skipped.length, 2);
  assert.equal(data.skipped.filter((s) => s.reason === "unsupported_source").length, 1);
  assert.equal(data.counts.items, 4);
});

await check("parse-list：'Sample, Dana' 是一个姓名（不被逗号切开）", async () => {
  const res = await call("parse-list", { text: "Sample, Dana" });
  assert.deepEqual(res.body.data.items, [{ kind: "author", identifier: "Sample, Dana", raw: "Sample, Dana" }]);
});

await check("parse-list：'姓名, ORCID' 这种 CSV 取更有信息的 ORCID；tab/分号取第一格", async () => {
  const a = await call("parse-list", { text: "Ada Example, 0000-0002-1825-0097" });
  assert.deepEqual(a.body.data.items, [{ kind: "author", identifier: "0000-0002-1825-0097", raw: "0000-0002-1825-0097" }]);
  const b = await call("parse-list", { text: "10.9999/b4.0001\tSG4 fixture" });
  assert.equal(b.body.data.items[0].identifier, "10.9999/b4.0001");
  const c = await call("parse-list", { text: "Ada Example;0000-0002-1825-0097" });
  assert.equal(c.body.data.items[0].kind, "author");
  assert.equal(c.body.data.items[0].identifier, "Ada Example");
});

await check("parse-list：空 text / 超长 text → 400；name 超长 → 400", async () => {
  assert.equal((await call("parse-list", { text: "   " })).status, 400);
  assert.equal((await call("parse-list", { text: "x".repeat(200001) })).status, 400);
  assert.equal((await call("parse-list", { text: "10.1/x", name: "n".repeat(121) })).status, 400);
});

await check("parse-list 只读：不 spawn、不写 fixture 树", async () => {
  const before = readdirSync(FIX).sort().join(",");
  const s = makeSpawn(reply({}));
  await X.handleParseList(fakeReq({ text: "10.1/x" }), optsWith(s.spawn));
  assert.equal(s.calls.length, 0);
  assert.equal(readdirSync(FIX).sort().join(","), before);
});

/* ================= 7. 分类一致性（JS 镜像 vs python 真实现） ================= */
await check("classify 与 sg_lookup.classify 逐样本一致（12 个样本，fixture 脚本）", async () => {
  const samples = [
    "Ada Example", "10.9999/fixture.1", "doi:10.9999/fixture.1", "https://doi.org/10.9999/fixture.1",
    "0000-0003-1111-2222", "https://orcid.org/0000-0003-1111-2222", "https://scholar.google.com/citations?user=x",
    "https://example.org/foo", "Sample, Dana", "ada@example.org", "10.9999/fixture.2 ", "Example A."
  ];
  const py = [
    "import json, sys, sg_lookup",
    "out = []",
    "for s in json.load(sys.stdin):",
    "    try:",
    "        kind, value, note = sg_lookup.classify(s)",
    "        out.append({'kind': kind, 'identifier': value, 'note': note})",
    "    except sg_lookup.LookupError as exc:",
    "        out.append({'skip': exc.code})",
    "print(json.dumps(out, ensure_ascii=False))"
  ].join("\n");
  const run = spawnSync(process.env.SG_PYTHON, ["-c", py], {
    cwd: FIXTURE_SCRIPTS,
    env: Object.assign({}, process.env, { PYTHONDONTWRITEBYTECODE: "1" }),
    input: JSON.stringify(samples),
    encoding: "utf8"
  });
  assert.equal(run.status, 0, "python 侧分类器必须能跑：" + String(run.stderr).slice(0, 300));
  const expected = JSON.parse(run.stdout);
  expected.forEach((want, index) => {
    const got = X.classifyIdentifier(samples[index]);
    if (want.skip !== undefined) {
      assert.equal(got.skip, want.skip, "样本 " + samples[index] + " 的 skip 必须一致");
      return;
    }
    assert.equal(got.kind, want.kind, "样本 " + samples[index] + " 的 kind 必须一致");
    assert.equal(got.identifier, want.identifier, "样本 " + samples[index] + " 的归一化必须一致");
  });
});

/* ================= 8. GET /local-file ================= */
await check("local-file list：目录列举（dir 在前）+ 扩展名白名单 + 200 上限", async () => {
  const res = await callGet("local-file", { path: LOCAL, mode: "list" });
  assert.equal(res.status, 200);
  const names = res.body.data.entries.map((e) => e.name);
  assert.equal(names[0], "sub", "目录排在前面");
  assert.ok(names.includes("a.md"));
  assert.equal(res.body.data.truncated, false);
  assert.equal(res.body.data.path, LOCAL);
  assert.deepEqual(res.body.data.read_exts, [".txt", ".csv", ".tsv", ".md", ".json"]);
});

await check("local-file read：普通文本文件返回内容与字节数", async () => {
  const res = await callGet("local-file", { path: join(LOCAL, "a.md"), mode: "read" });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.content, "# fixture\n");
  assert.equal(res.body.data.ext, ".md");
  assert.equal(res.body.data.bytes, 10);
});

await check("local-file 越界：白名单外 / '..' 段 / 软链越界 全部拒绝", async () => {
  const out = await callGet("local-file", { path: OUTSIDE, mode: "read" });
  assert.equal(out.status, 403);
  assert.equal(out.body.error.code, "bad_path");
  const dots = await callGet("local-file", { path: LOCAL + "/../local/a.md", mode: "read" });
  assert.equal(dots.status, 400);
  const link = await callGet("local-file", { path: join(LOCAL, "escape.txt"), mode: "read" });
  assert.equal(link.status, 403);
  const rel = await callGet("local-file", { path: "local/a.md", mode: "read" });
  assert.equal(rel.status, 400);
});

await check("local-file：不可读类型 415 / 超大 413 / 目录当文件 400 / 文件当目录 400 / 坏 mode 400", async () => {
  assert.equal((await callGet("local-file", { path: join(LOCAL, "run.exe"), mode: "read" })).status, 415);
  assert.equal((await callGet("local-file", { path: join(LOCAL, "big.txt"), mode: "read" })).status, 413);
  assert.equal((await callGet("local-file", { path: join(LOCAL, "sub"), mode: "read" })).status, 400);
  assert.equal((await callGet("local-file", { path: join(LOCAL, "a.md"), mode: "list" })).status, 400);
  assert.equal((await callGet("local-file", { path: LOCAL, mode: "bogus" })).status, 400);
  assert.equal((await callGet("local-file", { path: join(LOCAL, "nope.md") })).status, 404);
});

/* ================= 9. 真 spawn 接线（假脚本，无网络） ================= */
await check("真 spawn：lookup 走通（假 sg_lookup.py 回 fixture 报告，argv 落盘）", async () => {
  writeFileSync(FAKE_LOG, "");
  process.env.B4_FAKE_NAME = "lookup";
  const res = await callGet("lookup", { input: "10.9999/b4.0001" });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.preview.title, "SG4 B4 fixture paper");
  const logged = readFileSync(FAKE_LOG, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(logged.length, 1);
  assert.deepEqual(logged[0].argv.slice(0, 4), ["--sg-root", SG, "--input", "10.9999/b4.0001"]);
});

await check("真 spawn：add-nodes dryRun 默认不写（--apply 缺席）", async () => {
  writeFileSync(FAKE_LOG, "");
  process.env.B4_FAKE_NAME = "add_nodes";
  const res = await call("add-nodes", { items: [{ kind: "paper", identifier: "10.9999/b4.0001" }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.dry_run, true);
  const logged = readFileSync(FAKE_LOG, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(logged[0].argv.includes("--apply"), false);
  assert.deepEqual(logged[0].argv.slice(-3), ["--item", "paper:10.9999/b4.0001", "--json"]);
});

await check("真 spawn：add-nodes dryRun=false 带 --apply；display-limits show/set 都通", async () => {
  writeFileSync(FAKE_LOG, "");
  process.env.B4_FAKE_NAME = "add_nodes";
  const applied = await call("add-nodes", { items: [{ kind: "author", identifier: "0000-0002-1825-0097" }], dryRun: false });
  assert.equal(applied.status, 200);
  assert.equal(applied.body.dry_run, false);
  const logged = readFileSync(FAKE_LOG, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(logged[0].argv.includes("--apply"), true);
  const show = await callGet("display-limits");
  assert.equal(show.status, 200);
  assert.equal(show.body.data.per_author_limit, 10);
  const set = await call("display-limits", { value: 7 });
  assert.equal(set.status, 200);
  assert.equal(set.body.data.after, 7);
});

/* ================= 10. handler 路由契约 ================= */
await check("handler：GET /add-nodes → 405 Allow POST；GET /parse-list → 405；POST /lookup → 405 Allow GET,HEAD", async () => {
  const a = await callGet("add-nodes");
  assert.equal(a.status, 405);
  assert.equal(a.headers.allow, "POST");
  const b = await callGet("parse-list");
  assert.equal(b.status, 405);
  assert.equal(b.headers.allow, "POST");
  const c = await call("lookup", { input: "10.1/x" });
  assert.equal(c.status, 405);
  assert.equal(c.headers.allow, "GET, HEAD");
  const d = await call("local-file", { path: LOCAL });
  assert.equal(d.status, 405);
});

await check("handler：POST /parse-list 在写闸门之前被受理（不是 404/405）", async () => {
  const res = await call("parse-list", { text: "10.9999/fixture.1" });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.items[0].kind, "paper");
});

await check("handler：未知读端点 404 且文案列出 POST-only 路由；未知写端点 404", async () => {
  const res = await callGet("nope");
  assert.equal(res.status, 404);
  assert.match(res.body.error.message, /POST only: add-nodes, parse-list/);
  const write = await call("nope", {});
  assert.equal(write.status, 404);
  assert.match(write.body.error.message, /unknown write endpoint/);
});

/* ================= 11. 负控：改坏实现 → 断言必须转红 ================= */
const NEG_DIR = join(tmpdir(), "sg_b4_neg");
rmSync(NEG_DIR, { recursive: true, force: true });
mkdirSync(NEG_DIR, { recursive: true });
// index.js imports ./kb-api.mjs and ./kb-match.mjs; without these links every
// negative control dies with MODULE_NOT_FOUND instead of proving the assertion turns red.
symlinkSync(join(PLUGIN_DIR, "lib", "kb-api.mjs"), join(NEG_DIR, "kb-api.mjs"));
symlinkSync(join(PLUGIN_DIR, "lib", "kb-match.mjs"), join(NEG_DIR, "kb-match.mjs"));
symlinkSync(join(PLUGIN_DIR, "lib", "standalone-server.mjs"), join(NEG_DIR, "standalone-server.mjs"));
symlinkSync(join(PLUGIN_DIR, "lib", "kb-env.mjs"), join(NEG_DIR, "kb-env.mjs"));
const SOURCE = readFileSync(REAL_MODULE, "utf8");

function mutatedCopy(name, from, to) {
  const count = SOURCE.split(from).length - 1;
  if (count !== 1) throw new Error("负控锚点必须唯一，实际出现 " + count + " 次：" + JSON.stringify(from.slice(0, 80)));
  const copy = join(NEG_DIR, name + ".mjs");
  writeFileSync(copy, SOURCE.replace(from, to));
  return copy;
}

async function mustGoRed(label, copyPath, run) {
  const mod = await import(pathToFileURL(copyPath).href);
  let failed = false;
  let detail = "";
  try {
    await run(mod.__b4Internals, mod.handler);
  } catch (error) {
    failed = true;
    detail = String(error.message).split("\n")[0];
  }
  if (!failed) {
    failures.push("负控未转红：" + label);
    console.log("FAIL 负控未转红：" + label);
    return;
  }
  reds.push(label + " ⇒ " + detail);
  pass += 1;
  console.log("ok   负控转红：" + label + " ⇒ " + detail);
}

await check("负控① busy 锁：拆掉 addNodesInFlight 判断 → 429 断言转红", async () => {
  const copy = mutatedCopy("busy", "  if (addNodesInFlight) {\n    fail(\"add_nodes_busy\", 429,", "  if (false) {\n    fail(\"add_nodes_busy\", 429,");
  await mustGoRed("并发第二批必须 429", copy, async (X2) => {
    X2.resetB4State();
    // 每次都 30ms 后正常返回：改坏锁之后第二批会真的再 spawn 一次并返回 200。
    const s = makeSpawn(() => new Promise((resolve) => setTimeout(() => resolve(reply({ ok: true, items: [] })), 30)));
    const first = settle(X2.handleAddNodes(fakeReq({ items: [{ kind: "paper", identifier: "10.1/x" }] }), optsWith(s.spawn)));
    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = await settle(X2.handleAddNodes(fakeReq({ items: [{ kind: "paper", identifier: "10.1/y" }] }), optsWith(s.spawn)));
    await first;
    assert.equal(second.status, 429);
  });
});

await check("负控② realpath 越界：拆掉白名单校验 → 根外文件不再 403", async () => {
  const copy = mutatedCopy("escape",
    "    if (real === rootReal || real.startsWith(rootReal + sep)) return real;",
    "    return real;");
  await mustGoRed("白名单外必须 403", copy, async (X2) => {
    let rejected = false;
    try {
      await X2.resolveLocalPath(OUTSIDE);
    } catch (error) {
      rejected = error instanceof Error && String(error.code) === "bad_path";
    }
    assert.equal(rejected, true);
  });
});

await check("负控③ DOI 归一：把 DOI 判定拆掉 → parse-list 的 paper 断言转红", async () => {
  const copy = mutatedCopy("doi", "  const doi = doiOf(text);", "  const doi = null;");
  await mustGoRed("DOI 行必须分类为 paper", copy, async (X2) => {
    const res = await settle(X2.handleParseList(fakeReq({ text: "10.9999/fixture.1" })));
    assert.equal(res.body.data.items[0].kind, "paper");
  });
});

await check("负控④ dryRun 默认值：改成 '非 true 即写' → 默认 dry-run 断言转红", async () => {
  const copy = mutatedCopy("dry", "  const apply = body.dryRun === false;", "  const apply = body.dryRun !== true;");
  await mustGoRed("缺省必须 dry-run（argv 无 --apply）", copy, async (X2) => {
    const s = makeSpawn(reply({ ok: true, items: [] }));
    await X2.handleAddNodes(fakeReq({ items: [{ kind: "paper", identifier: "10.1/x" }] }), optsWith(s.spawn));
    assert.equal(s.calls[0].argv.includes("--apply"), false);
  });
});

await check("负控⑤ POST-only 405：拆掉 GET 分支的 POST_ONLY_ROUTES 判断 → 405 变 404", async () => {
  const copy = mutatedCopy("postonly", "    if (POST_ONLY_ROUTES.includes(rest)) {", "    if (false) {");
  await mustGoRed("GET /add-nodes 必须 405 Allow POST", copy, async (X2, handler2) => {
    const res = fakeRes();
    await handler2(fakeReq(undefined, { method: "GET", url: "/api/scholar-graph/add-nodes" }), res);
    assert.equal(res.status, 405);
  });
});

await check("负控⑥ 前导 '-' argv 注入：拆掉校验 → 前导 - 的 identifier 被接受", async () => {
  const copy = mutatedCopy("dash", "    if (identifier.startsWith(\"-\")) fail(\"bad_request\", 400,", "    if (false) fail(\"bad_request\", 400,");
  await mustGoRed("identifier 不许以 - 开头", copy, async (X2) => {
    let rejected = false;
    try {
      X2.parseAddNodeItems({ items: [{ kind: "paper", identifier: "--apply" }] });
    } catch (error) {
      rejected = true;
    }
    assert.equal(rejected, true);
  });
});

await check("负控⑦ 白名单根为空：给一个空 SG_LOCAL_ROOTS 时默认根仍然生效（防呆）", async () => {
  const saved = process.env.SG_LOCAL_ROOTS;
  process.env.SG_LOCAL_ROOTS = "";
  try {
    const roots = X.localFileRoots();
    assert.ok(roots.length >= 1);
    assert.equal(roots[0], FIX, "默认本地根跟随 KB_ROOT");
  } finally {
    process.env.SG_LOCAL_ROOTS = saved;
  }
});

/* ================= 12. 收尾对账 ================= */
await check("真树零写入：lib/index.js sha 不变；fixture scripts 目录文件集合不变", () => {
  const after = sha(readFileSync(REAL_MODULE));
  assert.equal(after, REAL_SHA_BEFORE);
  const treeAfter = readdirSync(SCRIPTS).filter((n) => !n.startsWith(".")).sort().join(",");
  const treeBefore = ["sg_addnodes.py", "sg_limits.py", "sg_lookup.py"].sort().join(",");
  assert.equal(treeAfter, treeBefore);
  console.log("     real lib/index.js sha256 = " + after);
  console.log("     fixture kb root = " + FIX);
});

console.log("\n[b4-host-routes] PASS " + pass + "/" + (pass + failures.length) + " checks");
console.log("[b4-host-routes] 负控转红 " + reds.length + " 条：");
for (const item of reds) console.log("   · " + item);
if (failures.length > 0) {
  console.log("[b4-host-routes] 失败明细：");
  for (const item of failures) console.log("  x " + item);
  process.exit(1);
}
