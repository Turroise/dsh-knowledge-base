#!/usr/bin/env node
/*
 * T2 · POST /apply-proposal（离线，fake scripts）。
 *
 * 真 import lib/index.js；SG_KB_ROOT 指到 /tmp fixture（内含一个 latest.json），
 * sg_adopt / sg_profile / sg_institutions / sg_sync 全用假 spawn。
 * 覆盖：采纳 → profile → institutions → sync 的顺序与 argv、
 * adopted/skipped/unsupported 分桶、adopt 失败 502 且不跑后续、
 * 提案缺失/路径非法/节点非法、后续步骤失败只进 warnings。
 * 用法：node test/test_apply_proposal.mjs
 */
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = dirname(HERE);

const FIX = join(tmpdir(), "kb_t38_adopt_fixture");
rmSync(FIX, { recursive: true, force: true });
mkdirSync(join(FIX, "scholar_graph", "data", "proposals", "ada-example-000001"), { recursive: true });
mkdirSync(join(FIX, "scholar_graph", "data"), { recursive: true });
writeFileSync(join(FIX, "scholar_graph", "data", "graph.json"), JSON.stringify({ nodes: [], edges: [] }));
writeFileSync(join(FIX, "scholar_graph", "data", "proposals", "ada-example-000001", "latest.json"), JSON.stringify({
  schema: "sg.profile.proposal/1",
  node_id: "author:ada-example-000001",
  node_type: "author"
}) + "\n", "utf8");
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

const ADOPT_REPORT = {
  ok: true,
  version: "sg_adopt/1",
  dry_run: false,
  record: "records/authors/ada-example-000001.md",
  fields: [
    { field: "orcid", action: "set", status: "written", old: null, new: "0000-0002-1825-0097", source: "openalex" },
    { field: "openalex_id", action: "set", status: "unchanged", old: "https://openalex.org/A1", new: "https://openalex.org/A1" },
    { field: "affiliations", action: "append", status: "written", old: null, new: { name: "HHMI" } },
    { field: "affiliations", action: "append", status: "skipped", old: null, new: { name: "MIT" } },
    { field: "issn", action: "set", status: "unsupported", old: null, new: "1234-5678" }
  ],
  summary: { fields: 5, adopted: 2, unchanged: 1, skipped: 1, unsupported: 1, changed: 2, written_files: 1 }
};
const PROFILE_REPORT = { ok: true, dry_run: false, summary: { papers: 1, changed: 1 } };
const INSTITUTIONS_REPORT = { ok: true, dry_run: false, summary: { institutions: 3, edges: 6 } };
const SYNC_REPORT = { ok: true, dry_run: false, exit_code: 0, counts: { nodes: 509, edges: 7100 } };

function bodyReq(payload) {
  return Readable.from([Buffer.from(JSON.stringify(payload), "utf8")]);
}

function harness(over) {
  const opts = over || {};
  const calls = [];
  const deps = {
    now: () => 2_000_000,
    resolvePython: async () => "python3",
    spawn: async (python, argv) => {
      calls.push(argv.slice());
      const script = SCRIPT(argv);
      if (typeof opts.spawn === "function") return opts.spawn({ script, argv, calls });
      if (script === "sg_adopt.py") return { code: 0, signal: null, overflow: false, stdout: JSON.stringify(ADOPT_REPORT), stderr: "" };
      if (script === "sg_profile.py") return { code: 0, signal: null, overflow: false, stdout: JSON.stringify(PROFILE_REPORT), stderr: "" };
      if (script === "sg_institutions.py") return { code: 0, signal: null, overflow: false, stdout: JSON.stringify(INSTITUTIONS_REPORT), stderr: "" };
      if (script === "sg_sync.py") return { code: 0, signal: null, overflow: false, stdout: JSON.stringify(SYNC_REPORT), stderr: "" };
      return { code: 0, signal: null, overflow: false, stdout: "{}", stderr: "" };
    }
  };
  return { deps, calls };
}

/* ---------------- 1. 成功链 ---------------- */
await check("adopt → profile → institutions → sync，argv 与顺序正确", async () => {
  const h = harness();
  const res = await X.handleApplyProposal(bodyReq({ node: "author:ada-example-000001", proposalPath: "data/proposals/ada-example-000001/latest.json" }), h.deps);
  assert.equal(res.status, 200);
  assert.deepEqual(h.calls.map(SCRIPT), ["sg_adopt.py", "sg_profile.py", "sg_institutions.py", "sg_sync.py"]);

  const adopt = h.calls[0];
  assert.equal(valueOf(adopt, "--proposal"), "data/proposals/ada-example-000001/latest.json");
  assert.equal(has(adopt, "--apply"), true);
  assert.equal(valueOf(adopt, "--actor"), "human:web-ui");
  assert.equal(has(adopt, "--json"), true);

  const profile = h.calls[1];
  assert.equal(has(profile, "--authors"), true);
  assert.equal(has(profile, "--apply"), true);
  assert.equal(valueOf(profile, "--node-id"), "author:ada-example-000001");

  const inst = h.calls[2];
  assert.equal(valueOf(inst, "--root") !== null, true, "sg_institutions 用 --root");
  assert.equal(has(inst, "--apply"), true);
  assert.equal(valueOf(inst, "--limit"), "5");

  const sync = h.calls[3];
  assert.equal(has(sync, "--dry-run"), false, "采纳之后要真正重建图");

  assert.equal(res.body.ok, true);
  assert.equal(res.body.record, "records/authors/ada-example-000001.md");
  assert.equal(res.body.changed, 2);
  assert.deepEqual(res.body.adopted.map((row) => row.field), ["orcid", "affiliations"]);
  assert.deepEqual(res.body.skipped.map((row) => row.field), ["openalex_id", "affiliations"]);
  assert.deepEqual(res.body.unsupported.map((row) => row.field), ["issn"]);
  assert.equal(res.body.profile.ok, true);
  assert.equal(res.body.institutions.ok, true);
  assert.equal(res.body.sync.counts.nodes, 509);
  assert.deepEqual(res.body.warnings, []);
});

await check("未给 proposalPath：按 data/proposals/*/latest.json 的 node_id 反查", async () => {
  const h = harness();
  const res = await X.handleApplyProposal(bodyReq({ node: "author:ada-example-000001" }), h.deps);
  assert.equal(res.status, 200);
  assert.equal(res.body.proposal, "data/proposals/ada-example-000001/latest.json");
  assert.equal(valueOf(h.calls[0], "--proposal"), "data/proposals/ada-example-000001/latest.json");
});

/* ---------------- 2. adopt 失败 ---------------- */
await check("adopt ok:false → 502 + stage=adopt，后续脚本不跑", async () => {
  const h = harness({
    spawn: ({ script }) => (script === "sg_adopt.py"
      ? { code: 0, signal: null, overflow: false, stdout: JSON.stringify({ ok: false, error: { code: "payload_sha_mismatch", message: "提案可能被改写" } }), stderr: "" }
      : { code: 0, signal: null, overflow: false, stdout: "{}", stderr: "" })
  });
  const res = await X.handleApplyProposal(bodyReq({ node: "author:ada-example-000001" }), h.deps);
  assert.equal(res.status, 502);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error.code, "payload_sha_mismatch");
  assert.equal(res.body.error.stage, "adopt");
  assert.match(res.body.error.rerun, /sg_adopt\.py/);
  assert.equal(h.calls.length, 1, "adopt 失败后不得继续 profile/institutions/sync");
});

await check("adopt 超时 → 504，stage=adopt", async () => {
  const h = harness({
    spawn: () => ({ code: null, signal: "SIGKILL", overflow: false, stdout: "", stderr: "" })
  });
  const res = await X.handleApplyProposal(bodyReq({ node: "author:ada-example-000001" }), h.deps);
  assert.equal(res.status, 504);
  assert.equal(res.body.error.code, "adopt_timeout");
  assert.equal(res.body.error.stage, "adopt");
});

/* ---------------- 3. 后续步骤失败隔离 ---------------- */
await check("institutions 失败 → 仍 200 ok:true，warning 带 stage/rerun", async () => {
  const h = harness({
    spawn: ({ script, argv, calls }) => {
      if (script === "sg_adopt.py") return { code: 0, signal: null, overflow: false, stdout: JSON.stringify(ADOPT_REPORT), stderr: "" };
      if (script === "sg_profile.py") return { code: 0, signal: null, overflow: false, stdout: JSON.stringify(PROFILE_REPORT), stderr: "" };
      if (script === "sg_institutions.py") return { code: 0, signal: null, overflow: false, stdout: JSON.stringify({ ok: false, error: { code: "ror_down", message: "ROR 503" } }), stderr: "" };
      calls.push(argv.slice());
      return { code: 0, signal: null, overflow: false, stdout: JSON.stringify(SYNC_REPORT), stderr: "" };
    }
  });
  const res = await X.handleApplyProposal(bodyReq({ node: "author:ada-example-000001" }), h.deps);
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.institutions.ok, false);
  assert.equal(res.body.institutions.error.code, "ror_down");
  assert.equal(res.body.sync.ok, true, "institutions 失败后 sync 仍要跑");
  const warning = res.body.warnings.find((item) => item.code === "ror_down");
  assert.ok(warning);
  assert.equal(warning.stage, "institutions");
  assert.match(warning.rerun, /sg_institutions\.py/);
});

/* ---------------- 4. 负控与参数 ---------------- */
await check("node 非法 → 400 invalid_node，不 spawn", async () => {
  const h = harness();
  const res = await X.handleApplyProposal(bodyReq({ node: "../etc/passwd" }), h.deps);
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "invalid_node");
  assert.equal(h.calls.length, 0);
});

await check("proposalPath 越界/格式错 → 400 invalid_proposal_path", async () => {
  const h = harness();
  for (const bad of ["../../etc/passwd", "data/proposals/x/../../../etc/passwd", "data/proposals/x/y.json", "/abs/path.json"]) {
    const res = await X.handleApplyProposal(bodyReq({ node: "author:a-one", proposalPath: bad }), h.deps);
    assert.equal(res.status, 400, bad);
    assert.equal(res.body.error.code, "invalid_proposal_path", bad);
  }
  assert.equal(h.calls.length, 0);
});

await check("提案不存在 → 404 proposal_not_found，不 spawn", async () => {
  const h = harness();
  const res = await X.handleApplyProposal(bodyReq({ node: "author:nobody" }), h.deps);
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, "proposal_not_found");
  assert.equal(h.calls.length, 0);
});

await check("存在但已不存在的 proposalPath → 404 proposal_not_found", async () => {
  const h = harness();
  const res = await X.handleApplyProposal(bodyReq({ node: "author:a-one", proposalPath: "data/proposals/ghost/latest.json" }), h.deps);
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, "proposal_not_found");
  assert.equal(h.calls.length, 0);
});

console.log("\n" + (failures.length === 0 ? "ALL GREEN" : "FAILURES") + ": " + pass + "/" + (pass + failures.length) + " passed");
if (failures.length > 0) {
  for (const line of failures) console.log("  ! " + line);
  process.exitCode = 1;
}
