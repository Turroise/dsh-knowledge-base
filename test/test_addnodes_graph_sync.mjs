#!/usr/bin/env node
/*
 * t10 · add-nodes → graph.json 同步（issue 12 的 New! 前提）离线测试。
 *
 * 契约：
 *   1. 只有「真写（dryRun:false）且 summary.added > 0」才调用
 *      `sg_cli.py sync --json`（超时上限 90s），响应带
 *      graphSync:{ok,rc,durationMs,nodes,edges,generatedAt}。
 *   2. dryRun:true 或 added==0 一律不触发同步（graphSync.skipped 说明原因）。
 *   3. 同步失败不得吞掉 add 结果：仍 ok:true + graphSync.ok:false + warning。
 *   4. 负控：把「added>0」条件改成恒调用，dry-run 断言必须转红。
 *
 * 全部在 /tmp fixture 上跑（真树零写入，无子进程、无网络）。
 * 用法：node test/test_addnodes_graph_sync.mjs
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = dirname(HERE);
const REAL_MODULE = join(PLUGIN_DIR, "lib", "index.js");
const REAL_API = join(PLUGIN_DIR, "lib", "kb-api.mjs");

/* ---------------- fixture 知识库（只放同步用得到的最少文件） ---------------- */
const FIX = join(tmpdir(), "kb_t10_sync_fixture");
rmSync(FIX, { recursive: true, force: true });
const SG = join(FIX, "scholar_graph");
for (const dir of [
  join(SG, "data"),
  join(SG, "state"),
  join(SG, "logs"),
  join(SG, "records", "papers"),
  join(FIX, "config"),
  join(FIX, "_meta", "review_queue")
]) mkdirSync(dir, { recursive: true });

writeFileSync(join(SG, "data", "graph.json"), JSON.stringify({
  schema: "sg.graph/1",
  generated_at: "2026-11-08T18:05:10Z",
  nodes: [],
  edges: []
}));
writeFileSync(join(SG, "state", "sync_state.json"), JSON.stringify({
  schema: "sg.sync_state/1",
  synced_at: "2026-11-08T18:05:10Z",
  node_count: 498,
  edge_count: 6975
}));
writeFileSync(join(SG, "logs", "changes.jsonl"), "");
writeFileSync(join(FIX, "config", "schema.yaml"), "types: {}\n");

process.env.SG_KB_ROOT = FIX;
process.env.HOME = join(FIX, "home");
mkdirSync(join(FIX, "home"), { recursive: true });
const { __b4Internals: X } = await import(pathToFileURL(REAL_MODULE).href);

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
async function mustGoRed(name, fn) {
  try {
    await fn();
    reds.push(name);
    console.log("FAIL(负控没转红) " + name);
  } catch {
    pass += 1;
    console.log("ok   负控转红：" + name);
  }
}

/* ---------------- 假 subprocess ---------------- */
const jsonReply = (payload, code = 0) => ({
  code,
  signal: null,
  overflow: false,
  stderrBytes: 0,
  stdout: JSON.stringify(payload)
});
const addReply = (added, extra = {}) => jsonReply(Object.assign({
  ok: true,
  dry_run: false,
  applied: added > 0,
  items: [{ item: "paper:10.9999/t10.0001", identifier: "10.9999/t10.0001", kind: "paper", status: added > 0 ? "added" : "skipped_exists" }],
  summary: { requested: 1, planned: 0, added, skipped_exists: added > 0 ? 0 : 1, needs_orcid: 0, failed: 0, requests: 1 }
}, extra));

function makeSpawn(add, sync) {
  const calls = [];
  const spawn = async (python, argv, timeoutMs, maxBytes, env) => {
    calls.push({ python, argv, timeoutMs, maxBytes, env });
    const script = String(argv[0]);
    if (script.endsWith("sg_addnodes.py")) return typeof add === "function" ? add(argv) : add;
    if (script.endsWith("sg_cli.py")) return typeof sync === "function" ? sync(argv) : sync;
    throw new Error("unexpected script " + script);
  };
  return {
    spawn,
    calls,
    addCalls: () => calls.filter((call) => String(call.argv[0]).endsWith("sg_addnodes.py")),
    syncCalls: () => calls.filter((call) => String(call.argv[0]).endsWith("sg_cli.py"))
  };
}
const optsWith = (spawn, extra) => Object.assign({ spawn }, extra || {});
const body = (identifier) => ({ items: [{ kind: "paper", identifier: identifier || "10.9999/t10.0001" }] });
const fakeReq = (payload) => ({ method: "POST", headers: {}, [Symbol.asyncIterator]: () => iter(payload) });

/* ---------------- 1. 契约常量 ---------------- */
await check("同步脚本＝sg_cli.py，参数 sync --json，超时 90s", () => {
  assert.equal(X.GRAPH_SYNC_SCRIPT.endsWith("scholar_graph/scripts/sg_cli.py"), true);
  assert.deepEqual(X.GRAPH_SYNC_ARGS.slice(), ["sync", "--json"]);
  assert.equal(X.GRAPH_SYNC_TIMEOUT_MS, 90000);
});

/* ---------------- 2. 何时不触发 ---------------- */
await check("dryRun 默认（不传）→ 不触发同步，graphSync.skipped=dry_run", async () => {
  const s = makeSpawn(addReply(3), jsonReply({ ok: true, counts: { nodes: 501, edges: 6975 } }));
  const res = await X.handleAddNodes(fakeReq(body()), optsWith(s.spawn));
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(s.syncCalls().length, 0, "dry-run 不许 spawn sync");
  assert.equal(res.body.graphSync.ok, true);
  assert.equal(res.body.graphSync.skipped, true);
  assert.equal(res.body.graphSync.reason, "dry_run");
});

await check("dryRun:true（显式）+ added>0 → 仍不触发同步", async () => {
  const payload = body();
  payload.dryRun = true;
  const s = makeSpawn(addReply(5), jsonReply({ ok: true, counts: { nodes: 503, edges: 6975 } }));
  const res = await X.handleAddNodes(fakeReq(payload), optsWith(s.spawn));
  assert.equal(res.status, 200);
  assert.equal(s.syncCalls().length, 0);
  assert.equal(res.body.graphSync.reason, "dry_run");
});

await check("dryRun:false 但 added==0（全部已存在）→ 不触发同步", async () => {
  const payload = body();
  payload.dryRun = false;
  const s = makeSpawn(addReply(0), jsonReply({ ok: true, counts: { nodes: 498, edges: 6975 } }));
  const res = await X.handleAddNodes(fakeReq(payload), optsWith(s.spawn));
  assert.equal(res.status, 200);
  assert.equal(s.syncCalls().length, 0, "added==0 不许 spawn sync");
  assert.equal(res.body.graphSync.skipped, true);
  assert.equal(res.body.graphSync.reason, "no_nodes_added");
});

/* ---------------- 3. 何时触发 ---------------- */
await check("dryRun:false + added=2 → 调一次 sync --json，graphSync 带计数与 generatedAt", async () => {
  const payload = body();
  payload.dryRun = false;
  const s = makeSpawn(addReply(2), jsonReply({ ok: true, command: "sync", counts: { nodes: 500, edges: 6980 }, warnings: [] }));
  const res = await X.handleAddNodes(fakeReq(payload), optsWith(s.spawn));
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(s.syncCalls().length, 1, "added>0 必须同步一次");
  assert.deepEqual(s.syncCalls()[0].argv, [X.GRAPH_SYNC_SCRIPT, "sync", "--json"]);
  assert.equal(s.syncCalls()[0].timeoutMs, 90000);
  assert.deepEqual(res.body.graphSync, {
    ok: true,
    rc: 0,
    durationMs: res.body.graphSync.durationMs,
    nodes: 500,
    edges: 6980,
    generatedAt: "2026-11-08T18:05:10Z"
  });
  assert.equal(typeof res.body.graphSync.durationMs, "number");
  assert.equal(res.body.warning, undefined);
});

await check("graphSyncTimeoutMs 可注入（有界同步不是死等）", async () => {
  const payload = body();
  payload.dryRun = false;
  const s = makeSpawn(addReply(1), jsonReply({ ok: true, counts: { nodes: 499, edges: 6975 } }));
  await X.handleAddNodes(fakeReq(payload), optsWith(s.spawn, { graphSyncTimeoutMs: 1234 }));
  assert.equal(s.syncCalls()[0].timeoutMs, 1234);
});

/* ---------------- 4. 同步失败不吞 add 结果 ---------------- */
await check("sync rc=1 + error → 仍 ok:true，graphSync.ok:false 带原因 + warning", async () => {
  const payload = body();
  payload.dryRun = false;
  const s = makeSpawn(addReply(1), jsonReply({ ok: false, command: "sync", error: { message: "records.schema.yaml 缺失" } }, 2));
  const res = await X.handleAddNodes(fakeReq(payload), optsWith(s.spawn));
  assert.equal(res.status, 200, "同步失败不得把 add 变成路由错误");
  assert.equal(res.body.ok, true, "add 结果必须保留");
  assert.equal(res.body.items.length, 1);
  assert.equal(res.body.graphSync.ok, false);
  assert.equal(res.body.graphSync.rc, 2);
  assert.equal(res.body.graphSync.error, "records.schema.yaml 缺失");
  assert.match(res.body.warning, /图重建失败/);
  assert.match(res.body.warning, /records\.schema\.yaml 缺失/);
});

await check("sync 以字符串报错（sg_cli 风格）→ 原文透传，不变成 exit code", async () => {
  const payload = body();
  payload.dryRun = false;
  const s = makeSpawn(addReply(1), jsonReply({
    ok: false,
    command: "sync",
    error: "not a scholar_graph root (no config/): /tmp/sg_bad",
    exit_code: 2
  }, 2));
  const res = await X.handleAddNodes(fakeReq(payload), optsWith(s.spawn));
  assert.equal(res.body.ok, true);
  assert.equal(res.body.graphSync.ok, false);
  assert.equal(res.body.graphSync.error, "not a scholar_graph root (no config/): /tmp/sg_bad");
  assert.match(res.body.warning, /not a scholar_graph root/);
});

await check("sync 超时（SIGKILL）→ graphSync.ok:false + 可读超时原因", async () => {
  const payload = body();
  payload.dryRun = false;
  const s = makeSpawn(addReply(1), { code: null, signal: "SIGKILL", overflow: false, stderrBytes: 0, stdout: "" });
  const res = await X.handleAddNodes(fakeReq(payload), optsWith(s.spawn));
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.graphSync.ok, false);
  assert.match(res.body.graphSync.error, /90000 ms|终止/);
  assert.match(res.body.warning, /图重建失败/);
});

await check("sync spawn 抛错 / 无 JSON 输出 → graphSync.ok:false，add 不受影响", async () => {
  const payload = body();
  payload.dryRun = false;
  const boom = makeSpawn(addReply(1), () => { throw new Error("spawn EAGAIN"); });
  const a = await X.handleAddNodes(fakeReq(payload), optsWith(boom.spawn));
  assert.equal(a.body.ok, true);
  assert.equal(a.body.graphSync.ok, false);
  assert.match(a.body.graphSync.error, /EAGAIN/);
  const empty = makeSpawn(addReply(1), { code: 0, signal: null, overflow: false, stderrBytes: 0, stdout: "not json" });
  const b = await X.handleAddNodes(fakeReq(payload), optsWith(empty.spawn));
  assert.equal(b.body.ok, true);
  assert.equal(b.body.graphSync.ok, false);
  assert.match(b.body.graphSync.error, /没有输出 JSON/);
});

/* ---------------- 5. 负控：条件被拆掉必须转红 ---------------- */
const NEG_DIR = join(tmpdir(), "kb_t10_neg");
rmSync(NEG_DIR, { recursive: true, force: true });
mkdirSync(NEG_DIR, { recursive: true });
copyFileSync(REAL_MODULE, join(NEG_DIR, "index.js"));
symlinkSync(REAL_API, join(NEG_DIR, "kb-api.mjs"));
symlinkSync(join(PLUGIN_DIR, "lib", "kb-match.mjs"), join(NEG_DIR, "kb-match.mjs"));
symlinkSync(join(PLUGIN_DIR, "lib", "standalone-server.mjs"), join(NEG_DIR, "standalone-server.mjs"));
symlinkSync(join(PLUGIN_DIR, "lib", "kb-env.mjs"), join(NEG_DIR, "kb-env.mjs"));
const negSource = readFileSync(join(NEG_DIR, "index.js"), "utf8");
const COND = "if (apply === true && added > 0) {";
assert.equal(negSource.includes(COND), true, "负控锚点必须存在：" + COND);
writeFileSync(join(NEG_DIR, "index.js"), negSource.replace(COND, "if (true) {"));
const neg = await import(pathToFileURL(join(NEG_DIR, "index.js")).href);

await mustGoRed("负控：条件改成恒调用 → dryRun 也会 spawn sync", async () => {
  const s = makeSpawn(addReply(3), jsonReply({ ok: true, counts: { nodes: 501, edges: 6975 } }));
  const res = await neg.__b4Internals.handleAddNodes(
    fakeReq(body()),
    optsWith(s.spawn)
  );
  assert.equal(s.syncCalls().length, 0, "拆掉 added>0 后 dry-run 仍然 spawn 了 sync");
  assert.equal(res.body.graphSync.skipped, true);
});

function iter(payload) {
  const text = JSON.stringify(payload);
  let sent = false;
  return {
    next: async () => (sent ? { value: undefined, done: true } : (sent = true, { value: Buffer.from(text, "utf8"), done: false }))
  };
}

/* ---------------- 汇总 ---------------- */
console.log("");
if (failures.length > 0) {
  console.log("FAILURES:\n" + failures.map((line) => " - " + line).join("\n"));
}
if (reds.length > 0) {
  console.log("负控没有转红：" + reds.join(" / "));
}
const total = pass + failures.length;
console.log("[t10-addnodes-sync] PASS " + pass + "/" + total + " checks" + (reds.length > 0 ? "（负控失败）" : ""));
process.exit(failures.length === 0 && reds.length === 0 ? 0 : 1);
