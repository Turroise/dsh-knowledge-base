#!/usr/bin/env node
/*
 * · 生命周期宿主契约测试（临时 KB fixture，不触真实知识库）。
 * 覆盖：/kb-lifecycle-advance 参数/路径校验、dryRun 不写、apply 只推进 reviewed_by human + needs_review、
 * 未复核/非 needs_review/不支持类型 skipped、备份与审计、build_index 调用、/kb-literature lifecycleCounts 与
 * SUMMARY_STATUS_MEANING.needs_review 文案。
 */
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = dirname(HERE);
const FIX = join(tmpdir(), "kb_lifecycle_host_fixture");
rmSync(FIX, { recursive: true, force: true });
process.env.KB_PYTHON = "python3";
process.env.KB_ROOT = FIX;

for (const dir of ["config", "_templates", "scripts", "10_literature/summaries", "10_literature/cards", "10_literature/meta", "50_discussions/summaries", "20_concepts", "_meta"]) {
  mkdirSync(join(FIX, dir), { recursive: true });
}
cpSync(join(HERE, "fixtures", "scripts", "advance_lifecycle.py"), join(FIX, "scripts", "advance_lifecycle.py"));
cpSync(join(HERE, "fixtures", "scripts", "kb_lib.py"), join(FIX, "scripts", "kb_lib.py"));
writeFileSync(join(FIX, "scripts/build_index.py"), "import json\nprint(json.dumps({'ok': True, 'stub_build_index': True}))\n", "utf8");
writeFileSync(join(FIX, "config/kb.yaml"), "project: fixture\n", "utf8");
writeFileSync(join(FIX, "config/schema.yaml"), [
  "types:",
  "  literature_summary:",
  "    default_status: needs_review",
  "    status_values: [needs_review, accepted, rejected, superseded]",
  "  literature_card:",
  "    default_status: needs_review",
  "    status_values: [needs_review, accepted, rejected, superseded]",
  "  discussion_summary:",
  "    default_status: needs_review",
  "    extra:",
  "      status_values: [needs_review, accepted, superseded]",
  "  concept:",
  "    default_status: stub",
  "    extra:",
  "      status_values: [stub, working, settled, superseded]",
  ""
].join("\n"));

function doc(id, type, status, reviewed, title) {
  return [
    "---",
    'id: "' + id + '"',
    'type: "' + type + '"',
    'title: "' + title + '"',
    'status: "' + status + '"',
    'reviewed_by: "' + reviewed + '"',
    "---",
    "",
    "# Body",
    "fixture body",
    ""
  ].join("\n");
}
const files = {
  summaryOk: "10_literature/summaries/lit_ok.md",
  summaryNone: "10_literature/summaries/lit_none.md",
  summaryAccepted: "10_literature/summaries/lit_acc.md",
  cardOk: "10_literature/cards/card_ok.md",
  discussionOk: "50_discussions/summaries/disc_ok.md",
  concept: "20_concepts/concept_ok.md"
};
writeFileSync(join(FIX, files.summaryOk), doc("literature:lit_ok", "literature_summary", "needs_review", "human", "Eligible summary"), "utf8");
writeFileSync(join(FIX, files.summaryNone), doc("literature:lit_none", "literature_summary", "needs_review", "none", "Unreviewed summary"), "utf8");
writeFileSync(join(FIX, files.summaryAccepted), doc("literature:lit_acc", "literature_summary", "accepted", "human", "Accepted summary"), "utf8");
writeFileSync(join(FIX, files.cardOk), doc("literature:card_ok", "literature_card", "needs_review", "human", "Eligible card"), "utf8");
writeFileSync(join(FIX, files.discussionOk), doc("discussion:disc_ok", "discussion_summary", "needs_review", "human", "Eligible discussion"), "utf8");
writeFileSync(join(FIX, files.concept), doc("concept:concept_ok", "concept", "needs_review", "human", "Unsupported concept"), "utf8");
writeFileSync(join(FIX, "10_literature/meta/lit_ok.json"), JSON.stringify({ title: "Eligible summary", doi: "10.1000/lit_ok", year: 2025, authors: ["Doe, Jane"] }), "utf8");
const OUTSIDE = mkdtempSync(join(tmpdir(), "kb_lifecycle_outside_"));
const outside = join(OUTSIDE, "outside-target.md");
writeFileSync(outside, doc("literature:outside", "literature_summary", "needs_review", "human", "Outside"), "utf8");
symlinkSync(outside, join(FIX, "10_literature/summaries/symlink_escape.md"));

const original = {
  [files.summaryOk]: readFileSync(join(FIX, files.summaryOk)),
  [files.summaryNone]: readFileSync(join(FIX, files.summaryNone)),
  [files.summaryAccepted]: readFileSync(join(FIX, files.summaryAccepted)),
  [files.cardOk]: readFileSync(join(FIX, files.cardOk)),
  [files.discussionOk]: readFileSync(join(FIX, files.discussionOk)),
  [files.concept]: readFileSync(join(FIX, files.concept))
};

const { createKbApi } = await import(pathToFileURL(join(PLUGIN, "lib", "kb-api.mjs")).href);
const api = createKbApi({ kbRoot: FIX });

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
const advance = (body) => api.write["kb-lifecycle-advance"](body);
const lit = () => api.endpoints["kb-literature"](new URLSearchParams());

await check("接口注册：write map 有 kb-lifecycle-advance", async () => {
  assert.equal(typeof api.write["kb-lifecycle-advance"], "function");
});

await check("kb-literature：lifecycleCounts 与未推进（AI 稿）文案", async () => {
  const res = await lit();
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.data.lifecycleCounts, { needsReview: 5, eligible: 3, unreviewed: 1, accepted: 1 });
  const row = res.body.data.rows.find((entry) => entry.citekey === "lit_ok");
  assert.equal(row.statusLabel, "未推进（AI 稿）");
  assert.equal(row.statusDetail.label, "未推进（AI 稿）");
  assert.match(row.statusMeaning, /生命周期/);
});

await check("参数校验：非对象 / 缺 all+paths / 类型错误 → 400 bad_request", async () => {
  for (const body of [null, [], {}, { all: false, paths: [] }, { all: "yes" }, { paths: "x.md" }, { paths: [1] }, { all: true, dryRun: "yes" }, { all: true, reason: 5 }]) {
    const res = await advance(body);
    assert.equal(res.status, 400, JSON.stringify(body) + " => " + JSON.stringify(res.body));
    assert.equal(res.body.error.code, "bad_request", JSON.stringify(res.body));
  }
});

await check("路径校验：绝对 / .. / NUL / 非 md / 目录外 / 不存在 / 符号链接越界 → 400 bad_path 且无写入", async () => {
  const bad = ["../escape.md", "/etc/passwd.md", "10_literature/summaries/x.txt", "config/schema.yaml", "10_literature/summaries/nope.md", "10_literature/summaries/a\u0000b.md", "10_literature/summaries/symlink_escape.md"];
  for (const path of bad) {
    const res = await advance({ paths: [path] });
    assert.equal(res.status, 400, path + " => " + JSON.stringify(res.body));
    assert.equal(res.body.error.code, "bad_path", path + " => " + JSON.stringify(res.body));
  }
  assert.equal(existsSync(join(FIX, "_meta/lifecycle_audit.jsonl")), false);
  assert.equal(existsSync(join(FIX, "_meta/backups")), false);
  assert.deepEqual(readFileSync(join(FIX, files.summaryOk)), original[files.summaryOk]);
});

await check("dryRun：预览 1 条、不写文件、不建备份/审计、不调 build_index", async () => {
  const res = await advance({ paths: [files.summaryOk], dryRun: true });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.dry_run, true);
  assert.equal(res.body.data.counts.changed, 1);
  assert.equal(res.body.data.counts.applied, 0);
  assert.equal(res.body.data.changed[0].path, files.summaryOk);
  assert.equal(res.body.data.changed[0].applied, false);
  assert.equal(res.body.data.indexRebuild, null);
  assert.deepEqual(readFileSync(join(FIX, files.summaryOk)), original[files.summaryOk]);
  assert.equal(existsSync(join(FIX, "_meta/lifecycle_audit.jsonl")), false);
});

await check("apply 显式路径：只改 reviewed_by human+needs_review，备份/审计/索引重建完成", async () => {
  const res = await advance({ paths: [files.summaryOk], reason: "host-test" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.dry_run, false);
  assert.equal(res.body.data.counts.applied, 1);
  assert.equal(res.body.data.changed[0].applied, true);
  assert.ok(res.body.data.backupDir.startsWith("_meta/backups/lifecycle-"));
  assert.ok(existsSync(join(FIX, res.body.data.changed[0].backup)));
  assert.deepEqual(readFileSync(join(FIX, res.body.data.changed[0].backup)), original[files.summaryOk]);
  const text = readFileSync(join(FIX, files.summaryOk), "utf8");
  assert.equal(text, original[files.summaryOk].toString("utf8").replace('status: "needs_review"', 'status: "accepted"'));
  const audit = readFileSync(join(FIX, "_meta/lifecycle_audit.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(audit.length, 1);
  assert.equal(audit[0].path, files.summaryOk);
  assert.equal(audit[0].old, "needs_review");
  assert.equal(audit[0].new, "accepted");
  assert.equal(audit[0].reviewed_by, "human");
  assert.equal(audit[0].reason, "host-test");
  assert.ok(audit[0].timestamp);
  assert.equal(res.body.data.indexRebuild.parsed.stub_build_index, true);
  assert.equal(res.body.data.lifecycle.accepted, 2);
  const after = await lit();
  assert.deepEqual(after.body.data.lifecycleCounts, { needsReview: 4, eligible: 2, unreviewed: 1, accepted: 2 });
});

await check("skipped：未复核 / 非 needs_review / 类型不支持 都逐条列出且不写", async () => {
  const unreviewed = await advance({ paths: [files.summaryNone] });
  assert.equal(unreviewed.status, 200, JSON.stringify(unreviewed.body));
  assert.equal(unreviewed.body.data.counts.changed, 0);
  assert.equal(unreviewed.body.data.skipped[0].path, files.summaryNone);
  assert.equal(unreviewed.body.data.skipped[0].reason, "unreviewed");
  assert.deepEqual(readFileSync(join(FIX, files.summaryNone)), original[files.summaryNone]);

  const accepted = await advance({ paths: [files.summaryAccepted] });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.data.skipped[0].reason, "not_needs_review");
  assert.deepEqual(readFileSync(join(FIX, files.summaryAccepted)), original[files.summaryAccepted]);

  const concept = await advance({ paths: [files.concept] });
  assert.equal(concept.status, 200);
  assert.equal(concept.body.data.skipped[0].reason, "type_not_allowed");
  assert.deepEqual(readFileSync(join(FIX, files.concept)), original[files.concept]);
});

await check("all:true apply：推进剩余已复核条目（card + discussion），未复核仍 skipped", async () => {
  const res = await advance({ all: true, reason: "batch" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.counts.changed, 2, JSON.stringify(res.body.data.counts));
  assert.deepEqual(res.body.data.changed.map((row) => row.path).sort(), [files.cardOk, files.discussionOk].sort());
  const skipped = Object.fromEntries(res.body.data.skipped.map((row) => [row.path, row.reason]));
  assert.equal(skipped[files.summaryNone], "unreviewed");
  assert.equal(skipped[files.concept], "type_not_allowed");
  const audit = readFileSync(join(FIX, "_meta/lifecycle_audit.jsonl"), "utf8").trim().split("\n");
  assert.equal(audit.length, 3);
  const after = await lit();
  assert.deepEqual(after.body.data.lifecycleCounts, { needsReview: 2, eligible: 0, unreviewed: 1, accepted: 4 });
});

await check("all:true 再次执行：0 changed，幂等且不再写备份/审计", async () => {
  const res = await advance({ all: true });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.counts.changed, 0);
  assert.equal(res.body.data.counts.applied, 0);
  assert.equal(res.body.data.backupDir, null);
  assert.equal(res.body.data.audit, null);
  assert.equal(res.body.data.indexRebuild, null);
  const audit = readFileSync(join(FIX, "_meta/lifecycle_audit.jsonl"), "utf8").trim().split("\n");
  assert.equal(audit.length, 3);
});

await check("kb-literature.lifecycleCounts 与脚本 --list 读数一致（fixture 比对）", async () => {
  const fixtureApi = createKbApi({ kbRoot: FIX });
  const res = await fixtureApi.endpoints["kb-literature"](new URLSearchParams());
  const counts = res.body.data.lifecycleCounts;
  const { spawnSync } = await import("node:child_process");
  const py = spawnSync("python3", [join(FIX, "scripts", "advance_lifecycle.py"), "--root", FIX, "--list", "--json"], { encoding: "utf8" });
  assert.equal(py.status, 0, py.stderr);
  const script = JSON.parse(py.stdout);
  assert.equal(counts.needsReview, script.counts.needsReview);
  assert.equal(counts.eligible, script.counts.eligible);
  assert.equal(counts.unreviewed, script.counts.unreviewed);
  assert.equal(counts.accepted, script.counts.accepted);
  assert.equal(counts.needsReview >= 1, true, "fixture 应有未推进条目");
});

console.log();
console.log(failures.length === 0 ? "ALL GREEN" : "FAILURES" + ": " + pass + "/" + (pass + failures.length) + " passed");
if (failures.length > 0) {
  for (const line of failures) console.log("  ! " + line);
  process.exitCode = 1;
} else {
  console.log(pass + "/" + (pass + failures.length) + " passed");
}
