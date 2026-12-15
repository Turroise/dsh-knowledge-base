#!/usr/bin/env node
/*
 * T2 · POST /tracking 的扩建与作者补全（离线，fake scripts）。
 *
 * 真 import lib/index.js；sg_edit 与后续脚本都用注入的假 spawn，不写盘、不联网。
 * 覆盖：tracking 默认双写记录、enabled:true 触发 sg_expand --node-id --apply、
 * 失败只进 warnings、enabled:false 不扩建、author 追加 sg_profile、半写不吞。
 * 用法：node test/test_tracking_expand.mjs
 */
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = dirname(HERE);

/* 模块 import 时读 SG_KB_ROOT；指到 /tmp，真知识库零触碰。 */
const FIX = join(tmpdir(), "kb_t38_tracking_fixture");
rmSync(FIX, { recursive: true, force: true });
mkdirSync(join(FIX, "scholar_graph", "data"), { recursive: true });
writeFileSync(join(FIX, "scholar_graph", "data", "graph.json"), JSON.stringify({ nodes: [], edges: [] }));
process.env.SG_KB_ROOT = FIX;

const { __r10Internals: X } = await import(pathToFileURL(join(PLUGIN, "lib", "index.js")).href);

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

const SCRIPT = (argv) => String(argv[0]).split("/").pop();
const has = (argv, flag) => argv.includes(flag);
const valueOf = (argv, flag) => (argv.indexOf(flag) >= 0 ? argv[argv.indexOf(flag) + 1] : null);

const TRACKING_OK = (nodeId, enabled) => JSON.stringify({
  ok: true,
  unchanged: false,
  nodeId,
  entry: { enabled, period_days: 90, next_due: enabled ? "2026-12-11T00:00:00Z" : null, period_source: "human" },
  record: { ok: true, unchanged: false, route: "tracking:record" },
  warnings: []
});

const EXPAND_REPORT = {
  ok: true,
  version: "sg_expand/1",
  dry_run: false,
  limits: { recent: 10, representative: 2, max_total: 12 },
  summary: { added: 12, recent_added: 10, representative_added: 2, representative_skipped: 1, skipped_exists: 3, failed: 0 },
  warnings: []
};

const PROFILE_REPORT = { ok: true, dry_run: false, summary: { papers: 1, changed: 2 } };

const trackBody = (over) => Object.assign({ actor: "human:web-ui", ifMatchSha256: "abc" }, over);

function bodyReq(payload) {
  return Readable.from([Buffer.from(JSON.stringify(payload), "utf8")]);
}

function harness(over) {
  const opts = over || {};
  const calls = { edit: [], spawn: [] };
  const deps = {
    now: () => 1_000_000,
    resolvePython: async () => "python3",
    spawnEdit: async (python, argv) => {
      calls.edit.push(argv.slice());
      return {
        code: 0,
        signal: null,
        overflow: false,
        stdout: typeof opts.edit === "function" ? opts.edit(argv) : TRACKING_OK(valueOf(argv, "--node-id"), valueOf(argv, "--enabled") === "true"),
        stderr: ""
      };
    },
    spawn: async (python, argv) => {
      calls.spawn.push(argv.slice());
      const script = SCRIPT(argv);
      if (typeof opts.spawn === "function") return opts.spawn({ script, argv, calls });
      if (script === "sg_expand.py") return { code: 0, signal: null, overflow: false, stdout: JSON.stringify(EXPAND_REPORT), stderr: "" };
      if (script === "sg_profile.py") return { code: 0, signal: null, overflow: false, stdout: JSON.stringify(PROFILE_REPORT), stderr: "" };
      return { code: 0, signal: null, overflow: false, stdout: "{}", stderr: "" };
    }
  };
  return { deps, calls };
}

/* ---------------- 1. 追踪开启 ---------------- */
await check("enabled:true：sg_edit 默认双写（无 --no-record），随后 sg_expand --apply", async () => {
  const h = harness();
  const res = await X.handleTrackingWrite(bodyReq(trackBody({ nodeId: "author:ada-example-000001", enabled: true })), h.deps);
  assert.equal(res.status, 200);
  assert.equal(h.calls.edit.length, 1);
  const edit = h.calls.edit[0];
  assert.equal(edit[0].endsWith("sg_edit.py"), true);
  assert.equal(edit[1], "tracking");
  assert.equal(valueOf(edit, "--node-id"), "author:ada-example-000001");
  assert.equal(valueOf(edit, "--enabled"), "true");
  assert.equal(has(edit, "--no-record"), false, "默认必须双写记录");
  assert.equal(res.body.recordTracking.ok, true);
  assert.equal(res.body.recordTracking.enabled, true);
  assert.equal(res.body.recordTracking.skipped, false);

  const expand = h.calls.spawn.filter((argv) => SCRIPT(argv) === "sg_expand.py");
  assert.equal(expand.length, 1);
  assert.equal(valueOf(expand[0], "--node-id"), "author:ada-example-000001");
  assert.equal(has(expand[0], "--apply"), true);
  assert.equal(has(expand[0], "--max-papers"), false, "代表作数量由 state/tracking.json 决定，宿主不写死");
  assert.equal(res.body.expansion.ok, true);
  assert.equal(res.body.expansion.added, 12);
  assert.equal(res.body.expansion.recent_added, 10);
  assert.equal(res.body.expansion.representative_added, 2);
  assert.equal(res.body.expansion.representative_papers, 2);

  const profile = h.calls.spawn.filter((argv) => SCRIPT(argv) === "sg_profile.py");
  assert.equal(profile.length, 1);
  assert.equal(has(profile[0], "--authors"), true);
  assert.equal(has(profile[0], "--apply"), true);
  assert.equal(valueOf(profile[0], "--node-id"), "author:ada-example-000001");
  assert.equal(res.body.profile.ok, true);
  assert.deepEqual(res.body.warnings, []);
});

await check("paper 追踪：只扩建、不跑 author profile", async () => {
  const h = harness();
  const res = await X.handleTrackingWrite(bodyReq(trackBody({ nodeId: "paper:10.9999-fixture.3", enabled: true })), h.deps);
  assert.equal(res.status, 200);
  assert.equal(h.calls.spawn.filter((argv) => SCRIPT(argv) === "sg_profile.py").length, 0);
  assert.equal(h.calls.spawn.filter((argv) => SCRIPT(argv) === "sg_expand.py").length, 1);
  assert.equal("profile" in res.body, false);
});

/* ---------------- 2. 关闭与仅改周期 ---------------- */
await check("enabled:false：不触发 expand/profile，只回 recordTracking", async () => {
  const h = harness();
  const res = await X.handleTrackingWrite(bodyReq(trackBody({ nodeId: "author:a-one", enabled: false })), h.deps);
  assert.equal(res.status, 200);
  assert.equal(h.calls.spawn.length, 0);
  assert.equal(res.body.recordTracking.enabled, false);
});

await check("只改 periodDays：不扩建（enabled 未显式给 true）", async () => {
  const h = harness();
  const res = await X.handleTrackingWrite(bodyReq(trackBody({ nodeId: "author:a-one", periodDays: 30 })), h.deps);
  assert.equal(res.status, 200);
  assert.equal(h.calls.spawn.length, 0);
});

/* ---------------- 3. 失败隔离 ---------------- */
await check("expand 失败：tracking 仍 ok:true，warning=expand_failed", async () => {
  const h = harness({
    spawn: ({ script }) => (script === "sg_expand.py"
      ? { code: 0, signal: null, overflow: false, stdout: JSON.stringify({ ok: false, error: { code: "openalex_unavailable", message: "429" } }), stderr: "" }
      : { code: 0, signal: null, overflow: false, stdout: JSON.stringify(PROFILE_REPORT), stderr: "" })
  });
  const res = await X.handleTrackingWrite(bodyReq(trackBody({ nodeId: "author:a-one", enabled: true })), h.deps);
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true, "tracking 本身成功");
  assert.equal(res.body.expansion.ok, false);
  assert.equal(res.body.expansion.added, 0);
  assert.equal(res.body.expansion.error.code, "openalex_unavailable");
  assert.equal(res.body.warnings.some((item) => item.code === "expand_failed" && item.stage === "expand"), true);
  assert.match(res.body.warnings.find((item) => item.code === "expand_failed").rerun, /sg_expand\.py/);
});

await check("expand 超时：error.code=expand_timeout，tracking 不翻转", async () => {
  const h = harness({
    spawn: ({ script }) => (script === "sg_expand.py"
      ? { code: null, signal: "SIGKILL", overflow: false, stdout: "", stderr: "" }
      : { code: 0, signal: null, overflow: false, stdout: JSON.stringify(PROFILE_REPORT), stderr: "" })
  });
  const res = await X.handleTrackingWrite(bodyReq(trackBody({ nodeId: "paper:a", enabled: true })), h.deps);
  assert.equal(res.status, 200);
  assert.equal(res.body.expansion.error.code, "expand_timeout");
  assert.match(res.body.expansion.error.message, /120000/);
});

await check("profile 失败：warning=profile_failed，tracking/expansion 保留", async () => {
  const h = harness({
    spawn: ({ script }) => {
      if (script === "sg_expand.py") return { code: 0, signal: null, overflow: false, stdout: JSON.stringify(EXPAND_REPORT), stderr: "" };
      return { code: 0, signal: null, overflow: false, stdout: JSON.stringify({ ok: false, error: { code: "orcid_missing", message: "no orcid" } }), stderr: "" };
    }
  });
  const res = await X.handleTrackingWrite(bodyReq(trackBody({ nodeId: "author:a-one", enabled: true })), h.deps);
  assert.equal(res.status, 200);
  assert.equal(res.body.profile.ok, false);
  assert.equal(res.body.profile.error.code, "orcid_missing");
  assert.equal(res.body.expansion.ok, true);
  assert.equal(res.body.warnings.some((item) => item.code === "profile_failed" && item.stage === "profile"), true);
});

await check("半写（sg_edit 报 record_sync_failed）原样透传，不再展开", async () => {
  const h = harness({
    edit: () => JSON.stringify({
      ok: false,
      tracking_state_written: true,
      rollback: { command: "python3 scripts/sg_edit.py tracking --node-id author:a --enabled false" },
      error: { code: "record_sync_failed", status: 500, message: "state/tracking.json 已写入，但节点记录同步失败" }
    })
  });
  const res = await X.handleTrackingWrite(bodyReq(trackBody({ nodeId: "author:a-one", enabled: true })), h.deps);
  assert.equal(res.status, 500);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error.code, "record_sync_failed");
  assert.equal(h.calls.spawn.length, 0, "半写不得继续扩建");
});

/* ---------------- 4. 参数校验（写之前） ---------------- */
await check("非法 body：缺 enabled/periodDays、坏 nodeId 都在 spawn 之前被拒", async () => {
  const h = harness();
  await assert.rejects(() => X.handleTrackingWrite(bodyReq(trackBody({ nodeId: "author:a" })), h.deps), /enabled|periodDays/);
  await assert.rejects(() => X.handleTrackingWrite(bodyReq(trackBody({ enabled: true })), h.deps), /nodeId/);
  assert.equal(h.calls.edit.length, 0);
  assert.equal(h.calls.spawn.length, 0);
});

console.log("\n" + (failures.length === 0 ? "ALL GREEN" : "FAILURES") + ": " + pass + "/" + (pass + failures.length) + " passed");
if (failures.length > 0) {
  for (const line of failures) console.log("  ! " + line);
  process.exitCode = 1;
}
