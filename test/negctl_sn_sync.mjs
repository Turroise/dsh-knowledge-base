#!/usr/bin/env node
/*
 * · #SN2 回写（sg_kb_sync.py --paper <id> --apply）负控：把 lib/index.js 复制到 /tmp
 * 改坏一处，断言必须转红；每条都先证明原样是绿的。真文件 sha 前后相同。
 * 用法：node test/negctl_sn_sync.mjs
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REAL_MODULE = join(HERE, "..", "lib", "index.js");
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const SOURCE = readFileSync(REAL_MODULE, "utf8");
const SHA_BEFORE = sha(SOURCE);

const FIX = join(tmpdir(), "sg_sn_neg_fixture");
rmSync(FIX, { recursive: true, force: true });
mkdirSync(join(FIX, "00_inbox", "scholar_graph_oa"), { recursive: true });
mkdirSync(join(FIX, "scholar_graph", "scripts"), { recursive: true });
writeFileSync(join(FIX, "00_inbox", "scholar_graph_oa", "P1.pdf"), "%PDF-1.4 fixture\n");
process.env.SG_KB_ROOT = FIX;

const NEG = join(tmpdir(), "sg_sn_neg");
rmSync(NEG, { recursive: true, force: true });
mkdirSync(NEG, { recursive: true });
for (const file of ["kb-api.mjs", "kb-match.mjs", "standalone-server.mjs", "kb-env.mjs"]) {
  symlinkSync(join(HERE, "..", "lib", file), join(NEG, file));
}

let pass = 0;
const failures = [];
const reds = [];

/* 锚点必须唯一：改错位置会让负控假绿。 */
function mutatedCopy(name, from, to) {
  const count = SOURCE.split(from).length - 1;
  if (count !== 1) throw new Error("负控锚点必须唯一，实际 " + count + " 次：" + from.slice(0, 60));
  const copy = join(NEG, name + ".mjs");
  writeFileSync(copy, SOURCE.replace(from, to));
  chmodSync(copy, 0o644);
  return copy;
}

/* 断言原样为绿：负控的前提。 */
async function mustGoGreen(label, run) {
  const mod = await import(pathToFileURL(REAL_MODULE).href);
  try {
    await run(mod);
  } catch (error) {
    failures.push("负控前提不成立（原样应绿）：" + label + " ⇒ " + String(error.message).split("\n")[0]);
    console.log("FAIL 负控前提：" + label);
    return;
  }
  pass += 1;
  console.log("ok   原样为绿：" + label);
}

async function mustGoRed(label, copyPath, run) {
  const mod = await import(pathToFileURL(copyPath).href);
  let failed = false;
  let detail = "";
  try {
    await run(mod);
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

/* ---- 最小 deps：入库子进程假、回写子进程假，kb-link 恒 ingested ---- */
const linkDoc = (paperId, status) => ({ paper_id: paperId, status, citekey: "x:2026:" + paperId, entries: [], gaps: [], record: "records/papers/" + paperId + ".md" });
const fakeReq = (body) => {
  const text = JSON.stringify(body);
  const chunks = [Buffer.from(text, "utf8")];
  return {
    method: "POST",
    url: "/api/scholar-graph/ingest-paper",
    headers: { "content-length": String(Buffer.byteLength(text)) },
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        next: async () => (index < chunks.length
          ? { value: chunks[index++], done: false }
          : { value: undefined, done: true })
      };
    }
  };
};
const fakeRes = () => {
  const res = { status: null, headers: null, body: null, writableEnded: false,
    setHeader(n, v) { res.headers = Object.assign({}, res.headers, { [n]: v }); },
    writeHead(s, h) { res.status = s; res.headers = Object.assign({}, res.headers, h || {}); },
    end(t) { res.writableEnded = true; res.body = typeof t === "string" ? JSON.parse(t) : null; } };
  return res;
};
const deps = (syncReport) => {
  const calls = { argv: [] };
  return {
    calls,
    deps: {
      resolvePython: async () => "python3",
      linkStatus: async (paperId) => ({ status: 200, body: { ok: true, data: linkDoc(paperId, "ingested") } }),
      now: () => 1000,
      spawn: async (python, argv) => {
        calls.argv.push(argv.slice());
        if (typeof argv[0] === "string" && argv[0].endsWith("sg_kb_sync.py")) return syncReport;
        return { code: 0, signal: null, overflow: false, stdout: JSON.stringify({ ok: true }), stderr: "" };
      }
    }
  };
};
const syncOk = () => ({ code: 0, signal: null, overflow: false, stdout: JSON.stringify({ ok: true, counts: { written: 1, conflicts: 0 } }), stderr: "" });
const syncWriteFail = () => ({ code: 5, signal: null, overflow: false, stdout: JSON.stringify({ ok: false, counts: { written: 0, conflicts: 0 } }), stderr: "EACCES" });

/* handleIngestPaper 返回 {status, body}；不需要 res 对象。 */
const ingest = async (mod, syncReport) => {
  const d = deps(syncReport);
  const res = await mod.__ingestInternals.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), d.deps);
  return { res, calls: d.calls };
};

/* ① 成功分支必须紧跟一次 --apply 回写 */
const caseSyncCalled = async (mod) => {
  const { res, calls } = await ingest(mod, syncOk());
  assert.equal(res.status, 200);
  assert.equal(calls.argv.length, 2, "入库一次 + 回写一次");
  assert.deepEqual(calls.argv[1].slice(1), ["--json", "--apply", "--paper", "P1"]);
  assert.equal(res.body.sync.ok, true);
};

/* ② 回写失败不许翻转入库结论 */
const caseNoFlip = async (mod) => {
  const { res } = await ingest(mod, syncWriteFail());
  assert.equal(res.status, 200, "回写失败仍 200");
  assert.equal(res.body.ok, true);
  assert.equal(res.body.sync.ok, false);
  assert.match(res.body.sync.retry, /kb-sync --apply --paper P1/);
};

/* ③ 回写必须真写：--apply 不许退化成 --dry-run */
const caseApplyFlag = async (mod) => {
  const { calls } = await ingest(mod, syncOk());
  assert.equal(calls.argv[1].includes("--apply"), true, "必须带 --apply");
  assert.equal(calls.argv[1].includes("--dry-run"), false);
};

/* ④ 只回写这一篇：--paper 不许丢 */
const casePaperFlag = async (mod) => {
  const { calls } = await ingest(mod, syncOk());
  assert.equal(calls.argv[1][calls.argv[1].indexOf("--paper") + 1], "P1");
};

/* ⑤ 60s 上限不许放大（回写卡死不能拖住入库响应） */
const caseTimeout = async (mod) => {
  assert.equal(mod.__ingestInternals.KB_SYNC_TIMEOUT_MS, 60000);
};

console.log("== #SN2 回写负控：先证明原样为绿，再逐条改坏实现 ==");
await mustGoGreen("① 成功分支紧跟回写", caseSyncCalled);
await mustGoGreen("② 回写失败不翻转结论", caseNoFlip);
await mustGoGreen("③ --apply 真写", caseApplyFlag);
await mustGoGreen("④ --paper 只写这一篇", casePaperFlag);
await mustGoGreen("⑤ 60s 上限", caseTimeout);

const CALL_ANCHOR = '      const sync = await syncAfterIngest(python, paperId, spawnSyncChild);';
const ARGV_ANCHOR = '  const argv = [KB_SYNC_SCRIPT, "--json", "--apply", "--paper", paperId];';

await mustGoRed("① 删掉成功分支的回写调用", mutatedCopy("no_sync",
  CALL_ANCHOR,
  '      const sync = { ok: false, stage: "sync", reason: "not wired" };'), caseSyncCalled);

await mustGoRed("② 回写失败就 502（翻转入库结论）", mutatedCopy("flip_on_sync",
  CALL_ANCHOR,
  CALL_ANCHOR + '\n      if (!sync.ok) return ingestFailure(502, "sync", "sync_failed", { paper_id: paperId });'), caseNoFlip);

await mustGoRed("③ --apply 降级成 --dry-run", mutatedCopy("dry_sync",
  ARGV_ANCHOR,
  '  const argv = [KB_SYNC_SCRIPT, "--json", "--dry-run", "--paper", paperId];'), caseApplyFlag);

await mustGoRed("④ 回写丢掉 --paper（写全树）", mutatedCopy("no_paper_flag",
  ARGV_ANCHOR,
  '  const argv = [KB_SYNC_SCRIPT, "--json", "--apply"];'), casePaperFlag);

await mustGoRed("⑤ 回写上限放大到 300s", mutatedCopy("slow_sync",
  "const KB_SYNC_TIMEOUT_MS = 60000;",
  "const KB_SYNC_TIMEOUT_MS = 300000;"), caseTimeout);

/* 负控只动 /tmp 副本：真文件必须一字未改。 */
assert.equal(sha(readFileSync(REAL_MODULE)), SHA_BEFORE, "负控不许改到真 lib/index.js");
pass += 1;
console.log("ok   真树零写入：真 lib/index.js 前后 sha 相同");

if (failures.length > 0) {
  console.log("");
  console.log("[negctl-sn] FAIL " + pass + " passed, " + failures.length + " failed");
  for (const f of failures) console.log("  · " + f);
  process.exitCode = 1;
} else {
  console.log("");
  console.log("[negctl-sn] PASS " + pass + "/" + (pass + failures.length) + "（负控转红 " + reds.length + " 条）");
  for (const r of reds) console.log("   · " + r);
}


