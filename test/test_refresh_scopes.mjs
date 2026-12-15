#!/usr/bin/env node
/*
 * T2 + T2 · 刷新作用域与作者/边构建链的离线测试。
 *
 * 真 import lib/index.js；子进程全部用注入的假 spawn：
 *   - argv 契约：author 走 --max-authors，paper 走 --papers/--max-papers，
 *     只有 dryRun:false 才带 --write；
 *   - paper 刷新之后依次跑 sg_resolve.py → sg_roles.py → sg_sync.py，
 *     每步独立超时、失败隔离、不回滚整体结论；sg_roles.py 缺席时
 *     warning=roles_unavailable 且其余步骤照常完成；
 *   - author scope 不受影响（仍只跑 sg_refresh.py --authors）；
 *   - 负控：非法 / 非图 / 机构节点在 spawn 之前 400。
 * 不联网、不写盘（readGraph/readTracking 注入 fixture，spawn 全是假的）。
 * 用法：node test/test_refresh_scopes.mjs
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = dirname(HERE);

/* 模块 import 时读 SG_KB_ROOT；指到 /tmp，真知识库零触碰。 */
const FIX = join(tmpdir(), "kb_t29_refresh_fixture");
rmSync(FIX, { recursive: true, force: true });
mkdirSync(join(FIX, "scholar_graph", "data"), { recursive: true });
writeFileSync(join(FIX, "scholar_graph", "data", "graph.json"), JSON.stringify({ nodes: [], edges: [] }));
process.env.SG_KB_ROOT = FIX;

const { __refreshInternals: R, __buildInternals: B } = await import(pathToFileURL(join(PLUGIN, "lib", "index.js")).href);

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

const GRAPH_NODES = [
  { id: "author:a-one", type: "author", label: "A One" },
  { id: "author:a-two", type: "author", label: "A Two" },
  { id: "paper:p-one", type: "paper", label: "P One" },
  { id: "institution:i-one", type: "institution", label: "I One" }
];

function fakeReq(body) {
  const req = new EventEmitter();
  req.method = "POST";
  req.url = "/api/scholar-graph/refresh-tracking";
  const text = body === undefined || body === null ? "" : JSON.stringify(body);
  req.headers = text.length === 0 ? {} : { "content-length": String(Buffer.byteLength(text)) };
  process.nextTick(() => {
    if (text.length > 0) req.emit("data", Buffer.from(text, "utf8"));
    req.emit("end");
  });
  return req;
}

const AUTHOR_REPORT = (dryRun) => ({
  schema: "sg.refresh.report/1",
  ok: true,
  dry_run: dryRun,
  observed_at: "2026-11-09T14:00:00Z",
  totals: { nodes: 2, requests: 3, proposals: 2, review_files: 0, failed_sources: 0 }
});
const PAPER_REPORT = (dryRun) => ({
  schema: "sg.profile.report/1",
  ok: true,
  dry_run: dryRun,
  observed_at: "2026-11-09T14:01:00Z",
  totals: { nodes: 1, requests: 2, proposals: 5, review_files: 1, failures: 0, crashed: 0 }
});
const RESOLVE_REPORT = {
  ok: true,
  version: "sg_resolve/1",
  generated_at: "2026-11-09T14:02:00Z",
  summary: { papers: 1, new: 2, linked_new: 1, resolved_before: 0, resolved_after: 3, authors_total: 3 }
};
const ROLES_REPORT = {
  ok: true,
  version: "sg_roles/1",
  generated_at: "2026-11-09T14:03:00Z",
  summary: { papers: 1, changed: 1, roles_written: 3 }
};
const SYNC_REPORT = (dryRun) => ({
  command: "sync",
  dry_run: dryRun,
  exit_code: 0,
  counts: { nodes: 507, edges: 7010, nodes_by_type: { author: 447, paper: 48, institution: 12 } }
});

const run = (payload) => ({ code: 0, signal: null, overflow: false, stdout: typeof payload === "string" ? payload : JSON.stringify(payload), stderr: "" });
const SCRIPT = (argv) => String(argv[0]).split("/").pop();

function harness(over) {
  const opts = over || {};
  const calls = [];
  let clock = 1_000_000;
  const deps = {
    now: () => clock,
    readGraph: async () => ({ graph: { nodes: GRAPH_NODES } }),
    readTracking: async () => ({
      payload: {
        entries: opts.entries || [
          { node_id: "author:a-one", enabled: true },
          { node_id: "author:a-two", enabled: true },
          { node_id: "paper:p-one", enabled: true }
        ]
      }
    }),
    resolvePython: async () => "python3",
    rolesAvailable: typeof opts.rolesAvailable === "boolean" ? opts.rolesAvailable : false,
    spawn: async (python, argv) => {
      calls.push(argv.slice());
      const script = SCRIPT(argv);
      const dryRun = argv.includes("--dry-run");
      if (typeof opts.spawn === "function") return await opts.spawn({ script, argv, dryRun, calls });
      if (script === "sg_refresh.py") return run(argv.includes("--papers") ? PAPER_REPORT(dryRun) : AUTHOR_REPORT(dryRun));
      if (script === "sg_resolve.py") return run(RESOLVE_REPORT);
      if (script === "sg_roles.py") return run(ROLES_REPORT);
      if (script === "sg_sync.py") return run(SYNC_REPORT(dryRun));
      if (script === "sg_profile.py") return run({ ok: true, dry_run: dryRun, summary: { proposals: 2, changed: 0 } });
      return run({ ok: true });
    }
  };
  return { deps, calls, advance: (ms) => { clock += ms; } };
}

const fresh = () => R.resetRefreshState();
const flagIndex = (argv, flag) => argv.indexOf(flag);
const idsOf = (argv, flag) => argv.reduce((acc, item, index) => (item === flag ? acc.concat(argv[index + 1]) : acc), []);
const scripts = (calls) => calls.map(SCRIPT);

/* ---------------- 1. argv 契约（sg_refresh.py） ---------------- */
await check("argv：author 走 --max-authors，无 --papers/--write", () => {
  const argv = R.refreshArgv(["author:a-one", "author:a-two"], true, "author");
  assert.equal(argv[0], R.REFRESH_SCRIPT);
  assert.equal(flagIndex(argv, "--max-authors"), 5);
  assert.equal(argv[flagIndex(argv, "--max-authors") + 1], "2");
  assert.equal(flagIndex(argv, "--papers"), -1);
  assert.equal(flagIndex(argv, "--write"), -1);
  assert.deepEqual(idsOf(argv, "--node-id"), ["author:a-one", "author:a-two"]);
});

await check("argv：paper dry-run 带 --papers/--max-papers，不带 --write", () => {
  const argv = R.refreshArgv(["paper:p-one"], true, "paper");
  assert.equal(flagIndex(argv, "--papers") > 0, true);
  assert.equal(flagIndex(argv, "--max-papers") > 0, true);
  assert.equal(argv[flagIndex(argv, "--max-papers") + 1], "1");
  assert.equal(flagIndex(argv, "--max-authors"), -1);
  assert.equal(flagIndex(argv, "--write"), -1);
  assert.equal(flagIndex(argv, "--dry-run") > 0, true);
});

await check("argv：paper 真实刷新（dryRun:false）追加 --write 且无 --dry-run", () => {
  const argv = R.refreshArgv(["paper:p-one"], false, "paper");
  assert.equal(flagIndex(argv, "--write") > 0, true);
  assert.equal(flagIndex(argv, "--dry-run"), -1);
});

await check("argv：按 kind 过滤，author 调用不会夹带 paper id（反之亦然）", () => {
  assert.deepEqual(idsOf(R.refreshArgv(["author:a-one", "paper:p-one"], false, "author"), "--node-id"), ["author:a-one"]);
  assert.deepEqual(idsOf(R.refreshArgv(["author:a-one", "paper:p-one"], false, "paper"), "--node-id"), ["paper:p-one"]);
});

/* ---------------- 2. 链的 argv ---------------- */
await check("argv：resolve 真实运行带 --apply + --paper，dry-run 不带 --apply", () => {
  const write = B.resolveArgv(["paper:p-one"], false);
  assert.equal(write[0], B.RESOLVE_SCRIPT);
  assert.equal(write.includes("--apply"), true);
  assert.deepEqual(idsOf(write, "--paper"), ["paper:p-one"]);
  assert.equal(write.includes("--json"), true);
  const dry = B.resolveArgv(["paper:p-one"], true);
  assert.equal(dry.includes("--apply"), false);
});

await check("argv：roles 真实运行带 --apply + --no-sync + --paper，dry-run 不带 --apply 但仍带 --no-sync", () => {
  const write = B.rolesArgv(["paper:p-one", "paper:p-two"], false);
  assert.equal(write[0], B.ROLES_SCRIPT);
  assert.equal(write.includes("--apply"), true);
  assert.equal(write.includes("--no-sync"), true, "T5：roles 不得自己再同步一次");
  assert.equal(write.indexOf("--no-sync") > write.indexOf("--apply"), true, "--no-sync 必须在 --apply 之后");
  assert.deepEqual(idsOf(write, "--paper"), ["paper:p-one", "paper:p-two"]);
  const dry = B.rolesArgv(["paper:p-one"], true);
  assert.equal(dry.includes("--apply"), false);
  assert.equal(dry.includes("--no-sync"), true);
});

await check("argv：sync 写模式无 --dry-run，dry-run 模式带 --dry-run", () => {
  const write = B.syncArgv(false);
  assert.equal(write[0], B.SYNC_SCRIPT);
  assert.equal(write.includes("--dry-run"), false);
  assert.equal(write.includes("--json"), true);
  assert.equal(B.syncArgv(true).includes("--dry-run"), true);
});

await check("rerun 行可复制（含 python3 与脚本路径）", () => {
  const line = B.rerunLine(B.resolveArgv(["paper:p-one"], false));
  assert.match(line, /^python3 .*sg_resolve\.py/);
  assert.match(line, /--apply/);
  assert.match(line, /--paper paper:p-one/);
});

/* ---------------- 3. 拆分 ---------------- */
await check("splitRefreshScopes：混合集合按类型拆开，保持顺序、去重、上限 8", () => {
  const plan = R.splitRefreshScopes(["author:a-one", "paper:p-one", "author:a-two", "author:a-one"]);
  assert.deepEqual(plan.authors, ["author:a-one", "author:a-two"]);
  assert.deepEqual(plan.papers, ["paper:p-one"]);
  assert.equal(R.splitRefreshScopes(Array.from({ length: 20 }, (_, i) => "author:a" + i)).authors.length, R.REFRESH_MAX_NODES);
});

await check("refreshNodeIds：已追踪的 paper 也保留（旧实现只认 author）", () => {
  assert.deepEqual(R.refreshNodeIds([
    { node_id: "author:a-one", enabled: true },
    { node_id: "paper:p-one", enabled: true },
    { node_id: "paper:p-off", enabled: false }
  ], null), ["author:a-one", "paper:p-one"]);
});

/* ---------------- 4. handler：paper 单跑 + 构建链 ---------------- */
await check("handler：论文 dryRun:false → refresh(--papers --write) → resolve(--apply) → sync，roles 缺席给 warning", async () => {
  fresh();
  const h = harness({ entries: [] });
  const res = await R.handleRefreshTracking(fakeReq({ nodeId: "paper:p-one", dryRun: false }), h.deps);
  assert.equal(res.status, 200);
  assert.deepEqual(scripts(h.calls), ["sg_refresh.py", "sg_resolve.py", "sg_sync.py"], "顺序必须是 refresh → resolve → sync");
  const refresh = h.calls[0];
  assert.equal(refresh.includes("--papers"), true);
  assert.equal(refresh.includes("--write"), true);
  const resolve = h.calls[1];
  assert.equal(resolve.includes("--apply"), true, "真实运行 resolve 必须 --apply");
  assert.deepEqual(idsOf(resolve, "--paper"), ["paper:p-one"]);
  const sync = h.calls[2];
  assert.equal(sync.includes("--dry-run"), false, "真实运行 sync 必须写盘");
  assert.equal(res.body.checked, 1);
  assert.equal(res.body.proposals, 5);
  assert.deepEqual(res.body.authors_built, { resolved_new: 3, roles_written: 0, synced_nodes: 507, synced_edges: 7010, dry_run: false });
  assert.equal(res.body.resolution.ok, true);
  assert.equal(res.body.resolution.stage, "resolve");
  assert.equal(res.body.resolution.summary.resolved_new, 3);
  assert.equal(res.body.sync.counts.nodes, 507);
  assert.equal(res.body.roles.warning, "roles_unavailable");
  assert.equal(res.body.roles.available, false);
  assert.equal(res.body.warnings.some((item) => item.code === "roles_unavailable" && item.stage === "roles"), true);
  assert.match(res.body.roles.rerun, /sg_roles\.py/);
});

await check("handler：roles 可用时执行 steps=refresh→resolve→roles→sync 并计入 roles_written", async () => {
  fresh();
  const h = harness({ entries: [], rolesAvailable: true });
  const res = await R.handleRefreshTracking(fakeReq({ nodeId: "paper:p-one", dryRun: false }), h.deps);
  assert.equal(res.status, 200);
  assert.deepEqual(scripts(h.calls), ["sg_refresh.py", "sg_resolve.py", "sg_roles.py", "sg_sync.py"]);
  assert.equal(h.calls[2].includes("--apply"), true);
  assert.equal(h.calls[2].includes("--no-sync"), true, "roles 必须 --no-sync，同步交给最后的 sg_sync");
  assert.equal(h.calls[2].indexOf("--no-sync") > h.calls[2].indexOf("--apply"), true);
  assert.deepEqual(idsOf(h.calls[2], "--paper"), ["paper:p-one"]);
  assert.equal(res.body.authors_built.roles_written, 3);
  assert.equal(res.body.warnings.length, 0);
});

await check("T5：roles 可用时整条链只同步一次（sg_sync 恰好 1 次，roles 带 --no-sync）", async () => {
  fresh();
  const h = harness({ entries: [], rolesAvailable: true });
  const res = await R.handleRefreshTracking(fakeReq({ nodeId: "paper:p-one", dryRun: false }), h.deps);
  assert.equal(res.status, 200);
  assert.equal(scripts(h.calls).filter((name) => name === "sg_sync.py").length, 1, "宿主链末只跑一次 sg_sync");
  const roles = h.calls.find((argv) => SCRIPT(argv) === "sg_roles.py");
  assert.equal(roles.includes("--no-sync"), true);
  assert.equal(res.body.sync.counts.nodes, 507, "读数仍来自宿主末尾的那次 sync");
});

await check("handler：paper dry-run → 链也全部 dry（resolve 无 --apply、sync 带 --dry-run）", async () => {
  fresh();
  const h = harness({ entries: [] });
  const res = await R.handleRefreshTracking(fakeReq({ nodeId: "paper:p-one", dryRun: true }), h.deps);
  assert.equal(res.status, 200);
  assert.deepEqual(scripts(h.calls), ["sg_refresh.py", "sg_resolve.py", "sg_sync.py"]);
  assert.equal(h.calls[0].includes("--dry-run"), true);
  assert.equal(h.calls[0].includes("--write"), false);
  assert.equal(h.calls[1].includes("--apply"), false);
  assert.equal(h.calls[2].includes("--dry-run"), true);
  assert.equal(res.body.authors_built.dry_run, true);
});

/* ---------------- 5. handler：混合 ---------------- */
await check("handler：混合集合 → 先 author 后 paper，摘要相加，只有 paper 段触发构建链", async () => {
  fresh();
  const h = harness();
  const res = await R.handleRefreshTracking(fakeReq({}), h.deps);
  assert.equal(res.status, 200);
  assert.deepEqual(scripts(h.calls), ["sg_refresh.py", "sg_refresh.py", "sg_resolve.py", "sg_sync.py", "sg_profile.py"]);
  assert.equal(h.calls[0].includes("--papers"), false);
  assert.equal(h.calls[1].includes("--papers"), true);
  assert.deepEqual(idsOf(h.calls[4], "--node-id"), ["author:a-one", "author:a-two"], "profile 只跟作者段");
  assert.equal(res.body.checked, 3);
  assert.equal(res.body.proposals, 7);
  assert.equal(res.body.scopes.authors.checked, 2);
  assert.equal(res.body.scopes.papers.checked, 1);
  assert.equal(res.body.authors_built.resolved_new, 3);
  assert.equal(res.body.warnings.some((item) => item.code === "roles_unavailable"), true);
});

await check("handler：author scope 仍只刷作者，但追加 best-effort sg_profile（2.3）", async () => {
  fresh();
  const h = harness({ entries: [{ node_id: "author:a-one", enabled: true }] });
  const res = await R.handleRefreshTracking(fakeReq({}), h.deps);
  assert.equal(res.status, 200);
  assert.deepEqual(scripts(h.calls), ["sg_refresh.py", "sg_profile.py"]);
  assert.equal(h.calls[0].includes("--max-authors"), true);
  assert.equal(h.calls[0].includes("--node-id"), true);
  assert.equal(h.calls[1].includes("--authors"), true);
  assert.equal(h.calls[1].includes("--apply"), false, "dry-run 下 profile 不得写盘");
  assert.deepEqual(idsOf(h.calls[1], "--node-id"), ["author:a-one"]);
  assert.equal("authors_built" in res.body, false, "author scope 不得多出论文构建链字段");
  assert.equal(res.body.profile.ok, true);
  assert.equal(res.body.profile.dry_run, true);
  assert.equal(res.body.scopes.papers.skipped, true);
});

await check("handler：author 真实刷新（dryRun:false）→ profile 带 --apply", async () => {
  fresh();
  const h = harness({ entries: [{ node_id: "author:a-one", enabled: true }] });
  const res = await R.handleRefreshTracking(fakeReq({ dryRun: false }), h.deps);
  assert.equal(res.status, 200);
  assert.deepEqual(scripts(h.calls), ["sg_refresh.py", "sg_profile.py"]);
  assert.equal(h.calls[1].includes("--apply"), true);
  assert.equal(res.body.profile.dry_run, false);
});

await check("handler：profile 失败只进 profile 子报告，不翻转刷新结论", async () => {
  fresh();
  const h = harness({
    entries: [{ node_id: "author:a-one", enabled: true }],
    spawn: ({ script }) => (script === "sg_profile.py"
      ? run({ ok: false, error: { code: "orcid_missing", message: "no orcid" } })
      : run(AUTHOR_REPORT(true)))
  });
  const res = await R.handleRefreshTracking(fakeReq({}), h.deps);
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.profile.ok, false);
  assert.equal(res.body.profile.error.code, "orcid_missing");
  assert.match(res.body.profile.rerun, /sg_profile\.py/);
});

/* ---------------- 6. 失败隔离 ---------------- */
await check("handler：resolve 失败不翻转整体（200 + warnings + 重跑命令），sync 照常执行", async () => {
  fresh();
  const h = harness({
    entries: [],
    spawn: ({ script }) => {
      if (script === "sg_refresh.py") return run(PAPER_REPORT(false));
      if (script === "sg_resolve.py") return run({ ok: false, error: { code: "no_doi", message: "paper 没有 DOI" } });
      if (script === "sg_sync.py") return run(SYNC_REPORT(false));
      return run({ ok: true });
    }
  });
  const res = await R.handleRefreshTracking(fakeReq({ nodeId: "paper:p-one", dryRun: false }), h.deps);
  assert.equal(res.status, 200, "resolve 失败不得变成 5xx");
  assert.equal(res.body.ok, true);
  assert.equal(res.body.resolution.ok, false);
  assert.equal(res.body.resolution.error.code, "no_doi");
  assert.equal(res.body.authors_built.resolved_new, 0);
  assert.equal(res.body.sync.ok, true, "resolve 失败后 sync 仍要执行");
  const warning = res.body.warnings.find((item) => item.code === "no_doi");
  assert.ok(warning, "warnings 必须带 resolve 的失败码");
  assert.match(warning.rerun, /sg_resolve\.py/);
  assert.equal(res.body.warnings.some((item) => item.code === "roles_unavailable"), true, "roles 缺席仍单独告警");
});

await check("handler：resolve 超时 → stage/error 明确，整体仍 200", async () => {
  fresh();
  const h = harness({
    entries: [],
    spawn: ({ script }) => {
      if (script === "sg_refresh.py") return run(PAPER_REPORT(false));
      if (script === "sg_resolve.py") return { code: null, signal: "SIGKILL", overflow: false, stdout: "", stderr: "" };
      return run(SYNC_REPORT(false));
    }
  });
  const res = await R.handleRefreshTracking(fakeReq({ nodeId: "paper:p-one", dryRun: false }), h.deps);
  assert.equal(res.status, 200);
  assert.equal(res.body.resolution.error.code, "resolve_timeout");
  assert.match(res.body.resolution.error.message, /120000/);
  assert.equal(res.body.warnings.some((item) => item.code === "resolve_timeout"), true);
});

await check("handler：sync 失败 → sync 子报告 ok:false，authors_built 仍给已完成的读数", async () => {
  fresh();
  const h = harness({
    entries: [],
    spawn: ({ script }) => {
      if (script === "sg_refresh.py") return run(PAPER_REPORT(false));
      if (script === "sg_resolve.py") return run(RESOLVE_REPORT);
      if (script === "sg_sync.py") return { code: 3, signal: null, overflow: false, stdout: JSON.stringify({ ok: false, error: { code: "dangling_refs", message: "3 dangling edges" } }), stderr: "" };
      return run({ ok: true });
    }
  });
  const res = await R.handleRefreshTracking(fakeReq({ nodeId: "paper:p-one", dryRun: false }), h.deps);
  assert.equal(res.status, 200);
  assert.equal(res.body.sync.ok, false);
  assert.equal(res.body.sync.error.code, "dangling_refs");
  assert.equal(res.body.authors_built.resolved_new, 3);
  assert.equal(res.body.authors_built.synced_nodes, 0, "sync 失败时不得伪造计数");
  assert.equal(res.body.warnings.some((item) => item.code === "dangling_refs"), true);
});

await check("handler：paper 刷新本身失败 → 502，且不启动构建链（不留半截写）", async () => {
  fresh();
  const h = harness({ entries: [] });
  h.deps.spawn = async (python, argv) => {
    h.calls.push(argv.slice());
    if (SCRIPT(argv) === "sg_refresh.py") return { code: 1, signal: null, overflow: false, stdout: "not json", stderr: "boom" };
    return run({ ok: true });
  };
  const res = await R.handleRefreshTracking(fakeReq({ nodeId: "paper:p-one", dryRun: false }), h.deps);
  assert.equal(res.status, 502);
  assert.deepEqual(scripts(h.calls), ["sg_refresh.py"], "refresh 失败后不得继续 resolve/sync");
});

await check("handler：author 子调用超时 → 504 stage=authors，paper 仍执行", async () => {
  fresh();
  const h = harness({
    spawn: ({ script, argv }) => {
      if (script === "sg_refresh.py" && argv.includes("--papers") === false) return { code: null, signal: "SIGKILL", overflow: false, stdout: "", stderr: "" };
      if (script === "sg_refresh.py") return run(PAPER_REPORT(true));
      if (script === "sg_resolve.py") return run(RESOLVE_REPORT);
      if (script === "sg_sync.py") return run(SYNC_REPORT(true));
      return run({ ok: true });
    }
  });
  const res = await R.handleRefreshTracking(fakeReq({}), h.deps);
  assert.equal(res.status, 504);
  assert.equal(res.body.error.code, "refresh_timeout");
  assert.equal(res.body.error.stage, "authors");
  assert.equal(res.body.partial.proposals, 5);
});

await check("handler：脚本 ok:false → 502 带 stage", async () => {
  fresh();
  const h = harness({
    spawn: ({ script }) => (script === "sg_refresh.py"
      ? run({ ok: false, error: { code: "sources_down", message: "all sources failed" } })
      : run({ ok: true }))
  });
  const res = await R.handleRefreshTracking(fakeReq({ nodeId: "paper:p-one", dryRun: false }), h.deps);
  assert.equal(res.status, 502);
  assert.equal(res.body.error.code, "sources_down");
  assert.equal(res.body.error.stage, "papers");
});

/* ---------------- 7. 负控 ---------------- */
await check("负控：非法 nodeId 在 spawn 之前 400", async () => {
  fresh();
  const h = harness();
  const res = await R.handleRefreshTracking(fakeReq({ nodeId: "author:../etc/passwd" }), h.deps);
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "invalid_node");
  assert.equal(h.calls.length, 0);
});

await check("负控：不在图里的节点 400，不 spawn", async () => {
  fresh();
  const h = harness();
  const res = await R.handleRefreshTracking(fakeReq({ nodeId: "paper:p-missing" }), h.deps);
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "invalid_node");
  assert.match(res.body.error.message, /不在图里/);
  assert.equal(h.calls.length, 0);
});

await check("负控：机构节点不可刷新 400", async () => {
  fresh();
  const h = harness();
  const res = await R.handleRefreshTracking(fakeReq({ nodeId: "institution:i-one" }), h.deps);
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "invalid_node");
  assert.equal(h.calls.length, 0);
});

await check("护栏：60 秒限流对混合调用仍然生效", async () => {
  fresh();
  const first = harness();
  assert.equal((await R.handleRefreshTracking(fakeReq({}), first.deps)).status, 200);
  const second = harness();
  const two = await R.handleRefreshTracking(fakeReq({}), second.deps);
  assert.equal(two.status, 429);
  assert.equal(two.body.error.code, "refresh_rate_limited");
  assert.equal(second.calls.length, 0);
  fresh();
});

/* ---------------- 8. 负控：改坏 kind 分支必须转红 ---------------- */
await check("负控：把 refreshArgv 的 kind 分支钉死成 author → paper argv 丢失 --papers（断言转红）", async () => {
  const NEG = join(tmpdir(), "kb_t29_neg");
  rmSync(NEG, { recursive: true, force: true });
  mkdirSync(join(NEG, "lib"), { recursive: true });
  const source = (await import("node:fs")).readFileSync(join(PLUGIN, "lib", "index.js"), "utf8");
  const broken = source.replace('const scope = kind === "paper" ? "paper" : "author";', 'const scope = "author";');
  assert.notEqual(broken, source, "负控前提：替换点必须存在");
  writeFileSync(join(NEG, "lib", "index.js"), broken);
  const fs = await import("node:fs");
  for (const file of ["kb-api.mjs", "kb-match.mjs", "standalone-server.mjs", "kb-env.mjs"]) fs.symlinkSync(join(PLUGIN, "lib", file), join(NEG, "lib", file));
  const neg = await import(pathToFileURL(join(NEG, "lib", "index.js")).href + "?neg=t29");
  const argv = neg.__refreshInternals.refreshArgv(["paper:p-one"], true, "paper");
  assert.equal(argv.includes("--papers"), false, "改坏后必须丢掉 --papers");
  assert.equal(argv.includes("--max-authors"), true);
});

console.log("\n" + (failures.length === 0 ? "ALL GREEN" : "FAILURES") + ": " + pass + "/" + (pass + failures.length) + " passed");
if (failures.length > 0) {
  for (const line of failures) console.log("  ! " + line);
  process.exitCode = 1;
}
