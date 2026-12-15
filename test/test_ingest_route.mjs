#!/usr/bin/env node
/*
 * · #K1 宿主路由（GET /kb-link + POST /ingest-paper）离线测试。
 * 真 import lib/index.js 的导出，不启动 dsh web。子进程分两层证据：
 *   (a) deps 注入的假 spawn —— 断言 argv 契约、错误映射、并发锁；
 *   (b) 真 spawn + /tmp fixture 里的假 sg_ingest.py / sg_kb_link.py —— 证明接线真好使。
 * 负控 6 条：把 lib/index.js 复制到 /tmp 改坏一处 → 断言必须转红 → 真文件 sha 前后相同。
 * 真知识库零写入（fixture 在 /tmp，SG_KB_ROOT 指过去；本批不对真树跑入库）。
 * 用法：node test/test_ingest_route.mjs
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/* The fixture fake scripts live next to this test file. */
const HERE = dirname(fileURLToPath(import.meta.url));
const REAL_MODULE = join(HERE, "..", "lib", "index.js");

function sha(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

const REAL_SHA_BEFORE = sha(readFileSync(REAL_MODULE));

/* ---------------- /tmp fixture 知识库（真树零写入） ---------------- */
const FIX = join(tmpdir(), "sg_k2_ingest_fixture");
rmSync(FIX, { recursive: true, force: true });
const OUTSIDE = join(tmpdir(), "sg_k2_outside_target.pdf");
writeFileSync(OUTSIDE, "%PDF-1.4 outside\n");
mkdirSync(join(FIX, "00_inbox", "scholar_graph_oa"), { recursive: true });
mkdirSync(join(FIX, "00_inbox", "pdf"), { recursive: true });
mkdirSync(join(FIX, "scholar_graph", "scripts"), { recursive: true });
mkdirSync(join(FIX, ".fake"), { recursive: true });

const FAKE_LOG = join(FIX, ".fake", "argv.jsonl");
const FAKE_LINK = join(FIX, ".fake", "link.json");
writeFileSync(FAKE_LOG, "");
writeFileSync(FAKE_LINK, JSON.stringify({ status: "absent", citekey: null }));

/* P1 在 scholar_graph_oa（精确名优先）；P5 只在 00_inbox/pdf（回退）；P3 坏头；P4 软链越界 */
writeFileSync(join(FIX, "00_inbox", "scholar_graph_oa", "P1.pdf"), "%PDF-1.4 fixture\n");
writeFileSync(join(FIX, "00_inbox", "pdf", "P5.pdf"), "%PDF-1.4 fixture\n");
writeFileSync(join(FIX, "00_inbox", "pdf", "P3.pdf"), "JUNK-not-a-pdf\n");
symlinkSync(OUTSIDE, join(FIX, "00_inbox", "scholar_graph_oa", "P4.pdf"));

copyFileSync(join(HERE, "fake_sg_kb_link.py"), join(FIX, "scholar_graph", "scripts", "sg_kb_link.py"));
copyFileSync(join(HERE, "fake_sg_ingest.py"), join(FIX, "scholar_graph", "scripts", "sg_ingest.py"));
copyFileSync(join(HERE, "fake_sg_kb_sync.py"), join(FIX, "scholar_graph", "scripts", "sg_kb_sync.py"));
chmodSync(join(FIX, "scholar_graph", "scripts", "sg_kb_link.py"), 0o755);
chmodSync(join(FIX, "scholar_graph", "scripts", "sg_ingest.py"), 0o755);
chmodSync(join(FIX, "scholar_graph", "scripts", "sg_kb_sync.py"), 0o755);

/* 模块在 import 时读 SG_KB_ROOT；必须在此之前设定。 */
process.env.SG_KB_ROOT = FIX;
const { __ingestInternals: X, __refreshInternals: R, handler } = await import(pathToFileURL(REAL_MODULE).href);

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

let clock = 1000000;

const linkDoc = (paperId, status) => ({
  schema_version: "sg-kb-link/1",
  paper_id: paperId,
  status: status,
  citekey: status === "ingested" ? "fixture:2026:" + paperId : null,
  record: "records/papers/" + paperId + ".md",
  gaps: status === "ingested" ? [] : [{ code: "no_record", cause: "fixture", message: "fixture" }],
  next_actions: []
});

const fakeReq = (body) => {
  const text = body === undefined ? "" : (typeof body === "string" ? body : JSON.stringify(body));
  const chunks = text.length === 0 ? [] : [Buffer.from(text, "utf8")];
  return {
    method: "POST",
    url: "/api/scholar-graph/ingest-paper",
    headers: text.length === 0 ? {} : { "content-length": String(Buffer.byteLength(text)) },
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
  const res = {
    status: null,
    headers: null,
    body: null,
    writableEnded: false,
    setHeader(name, value) { res.headers = Object.assign({}, res.headers, { [name]: value }); },
    writeHead(status, headers) { res.status = status; res.headers = Object.assign({}, res.headers, headers || {}); },
    end(text) { res.writableEnded = true; res.body = typeof text === "string" ? JSON.parse(text) : null; }
  };
  return res;
};

/** deps 注入器：spawn / linkStatus 无论是否被覆盖都记录，便于断言 argv 与回读次数。 */
function makeDeps(over) {
  const calls = { argv: [], spawnCount: 0, linkIds: [] };
  const overrides = over || {};
  const recordSpawn = async (python, argv) => {
    calls.spawnCount += 1;
    calls.argv.push(argv.slice());
    if (typeof overrides.spawn === "function") return await overrides.spawn(python, argv);
    return { code: 0, signal: null, overflow: false, stdout: "{}", stderr: "" };
  };
  const deps = {
    resolvePython: typeof overrides.resolvePython === "function" ? overrides.resolvePython : async () => "python3",
    linkStatus: async (paperId) => {
      calls.linkIds.push(paperId);
      if (typeof overrides.linkStatus === "function") return await overrides.linkStatus(paperId);
      return { status: 200, body: { ok: true, data: linkDoc(paperId, "absent") } };
    },
    spawn: recordSpawn,
    now: typeof overrides.now === "function" ? overrides.now : () => clock
  };
  return { deps: deps, calls: calls };
}

const readLog = () => readFileSync(FAKE_LOG, "utf8").split("\n").filter((line) => line.trim().length > 0).map((line) => JSON.parse(line));
const resetFake = () => {
  writeFileSync(FAKE_LOG, "");
  writeFileSync(FAKE_LINK, JSON.stringify({ status: "absent", citekey: null }));
};

/* ---------------- 1. 常量与白名单契约 ---------------- */
await check("常量：300s 超时 / 4MB / 三 mode / 两个 inbox / %PDF- 头", () => {
  assert.equal(X.INGEST_TIMEOUT_MS, 300000);
  assert.equal(X.INGEST_MAX_BYTES, 4 * 1024 * 1024);
  assert.deepEqual(X.INGEST_MODES.slice(), ["existing-pdf", "oa", "queue"]);
  assert.equal(X.OA_INBOX_REL, "00_inbox/scholar_graph_oa");
  assert.equal(X.PDF_INBOX_REL, "00_inbox/pdf");
  assert.equal(X.PDF_MAGIC, "%PDF-");
  assert.match(X.INGEST_SCRIPT, /scholar_graph\/scripts\/sg_ingest\.py$/);
  assert.equal(X.INGEST_SCRIPT.startsWith(FIX), true, "脚本路径落在注入的 KB 根内");
});

await check("kbLinkArgs：--paper 带值 / --all 不带值，且都带 --json --sg-root --kb-root", () => {
  const one = X.kbLinkArgs("--paper", "10.9999-fixture-x");
  assert.equal(one[1], "status");
  assert.equal(one[2], "--paper");
  assert.equal(one[3], "10.9999-fixture-x");
  assert.ok(one.includes("--json"));
  assert.equal(one[one.length - 2], "--kb-root");
  const all = X.kbLinkArgs("--all", "");
  assert.equal(all[2], "--all");
  assert.equal(all[3], "--json", "--all 不吞值");
});

/* ---------------- 2. PDF 解析 ---------------- */
await check("resolveExistingPdf：scholar_graph_oa 精确名优先，realpath 仍在根内", async () => {
  const found = await X.resolveExistingPdf("P1");
  assert.equal(found.ok, true);
  assert.equal(found.pdf.rel, "00_inbox/scholar_graph_oa/P1.pdf");
  assert.equal(found.pdf.real.startsWith(FIX), true);
  assert.ok(found.pdf.bytes > 0);
});

await check("resolveExistingPdf：00_inbox/pdf 回退可用（P5）", async () => {
  const found = await X.resolveExistingPdf("P5");
  assert.equal(found.ok, true);
  assert.equal(found.pdf.rel, "00_inbox/pdf/P5.pdf");
});

await check("resolveExistingPdf：没有文件 → no_existing_pdf + 两个候选", async () => {
  const found = await X.resolveExistingPdf("P2");
  assert.equal(found.ok, false);
  assert.equal(found.reason, "no_existing_pdf");
  assert.equal(found.candidates.length, 2);
});

await check("resolveExistingPdf：非 %PDF 头 → not_a_pdf（P3）", async () => {
  const found = await X.resolveExistingPdf("P3");
  assert.equal(found.ok, false);
  assert.equal(found.reason, "not_a_pdf");
});

await check("resolveExistingPdf：软链指到根外 → path_escape（P4），绝不放行", async () => {
  const found = await X.resolveExistingPdf("P4");
  assert.equal(found.ok, false);
  assert.equal(found.reason, "path_escape");
});

await check("resolveExistingPdf：带 / 的名字拼不进两个固定目录 ⇒ 不收", async () => {
  const found = await X.resolveExistingPdf("../etc/passwd");
  assert.equal(found.ok, false);
});

await check("pdfInsideRoot：根内真 PDF 通过；根外 / 不存在 / 坏头 / 空串 一律 null", async () => {
  const inside = await X.pdfInsideRoot(join(FIX, "00_inbox", "pdf", "P5.pdf"));
  assert.notEqual(inside, null);
  assert.equal(inside.rel, "00_inbox/pdf/P5.pdf");
  assert.equal(await X.pdfInsideRoot(OUTSIDE), null);
  assert.equal(await X.pdfInsideRoot(join(FIX, "00_inbox", "pdf", "nope.pdf")), null);
  assert.equal(await X.pdfInsideRoot(join(FIX, "00_inbox", "pdf", "P3.pdf")), null);
  assert.equal(await X.pdfInsideRoot(""), null);
});

/* ---------------- 3. 参数校验与并发 ---------------- */
await check("缺 paperId / 穿越名 / 未知 mode / 空 body 全部 400 且不起子进程", async () => {
  const d = makeDeps();
  const noId = await X.handleIngestPaper(fakeReq({ mode: "queue" }), d.deps);
  assert.equal(noId.status, 400);
  assert.equal(noId.body.reason, "bad_paper_id");
  const traversal = await X.handleIngestPaper(fakeReq({ paperId: "../../etc/passwd", mode: "queue" }), d.deps);
  assert.equal(traversal.status, 400);
  assert.equal(traversal.body.reason, "bad_paper_id");
  const badMode = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "rm-rf" }), d.deps);
  assert.equal(badMode.status, 400);
  assert.equal(badMode.body.reason, "bad_mode");
  assert.deepEqual(badMode.body.allowed, ["existing-pdf", "oa", "queue"]);
  const empty = await X.handleIngestPaper(fakeReq(""), d.deps);
  assert.equal(empty.status, 400);
  assert.equal(empty.body.reason, "empty_body");
  assert.equal(d.calls.spawnCount, 0);
});

await check("并发：同 paperId 在飞时第二次 409 busy + retry_after_ms；不同 paperId 不株连", async () => {
  X.resetIngestState();
  let release = null;
  const d = makeDeps({ spawn: () => new Promise((resolve) => { release = () => resolve({ code: 0, signal: null, stdout: "{}", stderr: "" }); }) });
  const first = X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), d.deps);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(X.ingestInFlight.has("P1"), true);
  const second = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), d.deps);
  assert.equal(second.status, 409);
  assert.equal(second.body.reason, "busy");
  assert.equal(second.body.retry_after_ms, 2000);
  assert.equal(second.body.error.code, "busy");
  const other = makeDeps({ linkStatus: async (p) => ({ status: 200, body: { ok: true, data: linkDoc(p, "ingested") } }) });
  const otherRes = await X.handleIngestPaper(fakeReq({ paperId: "P5", mode: "existing-pdf" }), other.deps);
  assert.equal(otherRes.status, 200, "不同 paperId 不被株连");
  release();
  await first;
  assert.equal(X.ingestInFlight.has("P1"), false);
});

await check("锁生命周期：失败（rc=3）后 finally 必释锁，同 paperId 再次按新请求处理", async () => {
  X.resetIngestState();
  const failing = makeDeps({ spawn: async () => ({ code: 3, signal: null, stdout: "", stderr: "locked" }) });
  const first = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "queue" }), failing.deps);
  assert.equal(first.status, 409);
  assert.equal(first.body.reason, "queue_conflict");
  assert.equal(X.ingestInFlight.has("P1"), false);
  const retry = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "queue" }), failing.deps);
  assert.equal(retry.status, 409);
  assert.equal(retry.body.reason, "queue_conflict");
  assert.equal(failing.calls.spawnCount, 2);
});

/* ---------------- 4. existing-pdf 三态 ---------------- */
await check("existing-pdf dry-run：只打 --dry-run 不打 --yes，返回 plan 且不改状态", async () => {
  X.resetIngestState();
  const d = makeDeps({ spawn: async () => ({ code: 0, signal: null, stdout: "PLAN: ingest_pdf.py for P1 from /x/P1.pdf\n", stderr: "" }) });
  const res = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf", dryRun: true }), d.deps);
  assert.equal(res.status, 200);
  assert.equal(res.body.dry_run, true);
  assert.equal(res.body.stage, "plan");
  assert.match(res.body.plan, /PLAN: ingest_pdf\.py/);
  const argv = d.calls.argv[0];
  assert.ok(argv.includes("--dry-run"));
  assert.equal(argv.includes("--yes"), false);
  assert.equal(argv[argv.indexOf("--pdf") + 1], join(FIX, "00_inbox", "scholar_graph_oa", "P1.pdf"));
});

await check("existing-pdf 真跑：argv 带 --yes，完成后自动带新 kb-link 状态", async () => {
  X.resetIngestState();
  const d = makeDeps({
    linkStatus: async (paperId) => ({ status: 200, body: { ok: true, data: linkDoc(paperId, "ingested") } }),
    spawn: async () => ({ code: 0, signal: null, stdout: JSON.stringify({ ok: true, citekey: "fixture:2026:P1" }), stderr: "" })
  });
  const res = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), d.deps);
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.closed_loop, true);
  assert.equal(res.body.stage, "verify");
  assert.equal(res.body.link.status, "ingested");
  assert.equal(res.body.citekey, "fixture:2026:P1");
  assert.equal(res.body.pdf.path, "00_inbox/scholar_graph_oa/P1.pdf");
  assert.ok(d.calls.argv[0].includes("--yes"));
  assert.equal(d.calls.linkIds.length, 1);
});

await check("假成功必转失败：rc=0 但 kb-link 仍 absent → 502 not_ingested_after_run", async () => {
  X.resetIngestState();
  const d = makeDeps({ spawn: async () => ({ code: 0, signal: null, stdout: "{}", stderr: "" }) });
  const res = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), d.deps);
  assert.equal(res.status, 502);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.stage, "verify");
  assert.equal(res.body.reason, "not_ingested_after_run");
  assert.equal(res.body.link_status, "absent");
});

await check("partial 是成功：入库落盘但摘要未跑 → 200 closed_loop=false + verify_note + gaps", async () => {
  X.resetIngestState();
  const d = makeDeps({
    linkStatus: async (paperId) => {
      const doc = linkDoc(paperId, "partial");
      doc.gaps = [{ code: "summary-missing", cause: "C", message: "11 段摘要待跑" }];
      return { status: 200, body: { ok: true, data: doc } };
    },
    spawn: async () => ({ code: 0, signal: null, stdout: "{}", stderr: "" })
  });
  const res = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), d.deps);
  assert.equal(res.status, 200, "partial 必须报成功，否则真流水线永远红");
  assert.equal(res.body.ok, true);
  assert.equal(res.body.closed_loop, false, "partial 不是闭环，不能报 closed_loop");
  assert.equal(res.body.link.status, "partial");
  assert.match(String(res.body.verify_note), /partial/);
  assert.equal(res.body.link.gaps, 1, "缺口数要原样交回前端");
});

await check("unknown 仍是失败：rc=0 但 kb-link unknown → 502（只有 ingested/partial 算成功）", async () => {
  X.resetIngestState();
  const d = makeDeps({
    linkStatus: async (paperId) => ({ status: 200, body: { ok: true, data: linkDoc(paperId, "unknown") } }),
    spawn: async () => ({ code: 0, signal: null, stdout: "{}", stderr: "" })
  });
  const res = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), d.deps);
  assert.equal(res.status, 502);
  assert.equal(res.body.link_status, "unknown");
});

await check("底层失败：rc=2 → 502 ingest_failed 带 rc/stderr_tail；rc=3 → 409 queue_conflict", async () => {
  X.resetIngestState();
  const fail = makeDeps({ spawn: async () => ({ code: 2, signal: null, stdout: "partial", stderr: "traceback: boom" }) });
  const res = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), fail.deps);
  assert.equal(res.status, 502);
  assert.equal(res.body.reason, "ingest_failed");
  assert.equal(res.body.rc, 2);
  assert.match(res.body.stderr_tail, /boom/);
  const conflict = makeDeps({ spawn: async () => ({ code: 3, signal: null, stdout: "", stderr: "" }) });
  const res2 = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), conflict.deps);
  assert.equal(res2.status, 409);
  assert.equal(res2.body.reason, "queue_conflict");
});

await check("no_existing_pdf → 404；not_a_pdf → 415；path_escape → 403（都不起子进程）", async () => {
  X.resetIngestState();
  const d = makeDeps();
  const missing = await X.handleIngestPaper(fakeReq({ paperId: "P2", mode: "existing-pdf" }), d.deps);
  assert.equal(missing.status, 404);
  assert.equal(missing.body.reason, "no_existing_pdf");
  assert.equal(missing.body.candidates.length, 2);
  const junk = await X.handleIngestPaper(fakeReq({ paperId: "P3", mode: "existing-pdf" }), d.deps);
  assert.equal(junk.status, 415);
  assert.equal(junk.body.reason, "not_a_pdf");
  const escape = await X.handleIngestPaper(fakeReq({ paperId: "P4", mode: "existing-pdf" }), d.deps);
  assert.equal(escape.status, 403);
  assert.equal(escape.body.reason, "path_escape");
  assert.equal(d.calls.spawnCount, 0);
});

await check("请求体里的 pdf 字段被忽略：--pdf 只来自服务端解析", async () => {
  X.resetIngestState();
  const d = makeDeps({ linkStatus: async (paperId) => ({ status: 200, body: { ok: true, data: linkDoc(paperId, "ingested") } }) });
  const res = await X.handleIngestPaper(
    fakeReq({ paperId: "P5", mode: "existing-pdf", pdf: "/etc/passwd", path: "../../etc/passwd" }), d.deps);
  assert.equal(res.status, 200);
  const argv = d.calls.argv[0];
  assert.equal(argv[argv.indexOf("--pdf") + 1], join(FIX, "00_inbox", "pdf", "P5.pdf"));
  assert.equal(argv.join(" ").includes("/etc/passwd"), false);
});

/* ---------------- 5. queue / oa ---------------- */
await check("queue：只写队列不跑 run；--reason 截断到 200 字", async () => {
  X.resetIngestState();
  const d = makeDeps({ spawn: async () => ({ code: 0, signal: null, stdout: JSON.stringify({ ok: true, queued: true }), stderr: "" }) });
  const res = await X.handleIngestPaper(fakeReq({ paperId: "P2", mode: "queue", reason: new Array(501).join("x") }), d.deps);
  assert.equal(res.status, 200);
  assert.equal(res.body.stage, "queue");
  assert.equal(res.body.queued, true);
  const argv = d.calls.argv[0];
  assert.equal(argv[1], "queue");
  assert.equal(argv[2], "add");
  assert.equal(argv[argv.indexOf("--paper") + 1], "P2");
  assert.equal(argv[argv.indexOf("--reason") + 1].length, 200);
  assert.equal(argv.includes("run"), false);
});

await check("queue 冲突 rc=3 → 409 queue_conflict（不是假成功）", async () => {
  X.resetIngestState();
  const d = makeDeps({ spawn: async () => ({ code: 3, signal: null, stdout: "", stderr: "lock held" }) });
  const res = await X.handleIngestPaper(fakeReq({ paperId: "P2", mode: "queue" }), d.deps);
  assert.equal(res.status, 409);
  assert.equal(res.body.reason, "queue_conflict");
  assert.equal(res.body.ok, false);
});

await check("oa dry-run：只查候选不下网络（无 fetch 子进程），回候选预览", async () => {
  X.resetIngestState();
  const d = makeDeps({
    spawn: async (python, argv) => {
      if (argv[1] === "oa-candidates") {
        return { code: 0, signal: null, stdout: JSON.stringify({ ok: true, candidates: [
          { url: "https://example.invalid/a.pdf", license: "cc-by-4.0", verified: true, source: "fixture" }] }), stderr: "" };
      }
      throw new Error("dry-run 不该跑 " + argv[1]);
    }
  });
  const res = await X.handleIngestPaper(fakeReq({ paperId: "P2", mode: "oa", dryRun: true }), d.deps);
  assert.equal(res.status, 200);
  assert.equal(res.body.dry_run, true);
  assert.equal(res.body.stage, "oa_candidates");
  assert.equal(res.body.candidate.url, "https://example.invalid/a.pdf");
  assert.equal(d.calls.argv.length, 1);
});

await check("oa 全链：候选 → fetch（--license + --confirm-download）→ 落点复核 → run", async () => {
  X.resetIngestState();
  const d = makeDeps({
    linkStatus: async (paperId) => ({ status: 200, body: { ok: true, data: linkDoc(paperId, "ingested") } }),
    spawn: async (python, argv) => {
      if (argv[1] === "oa-candidates") {
        return { code: 0, signal: null, stdout: JSON.stringify({ ok: true, candidates: [
          { url: "http://example.invalid/plain.pdf", license: "cc-by-4.0", source: "fixture" },
          { url: "https://example.invalid/a.pdf", license: "cc-by-4.0", verified: true, source: "fixture" }] }), stderr: "" };
      }
      if (argv[1] === "fetch") {
        const paper = argv[argv.indexOf("--paper") + 1];
        writeFileSync(join(FIX, "00_inbox", "pdf", paper + ".pdf"), "%PDF-1.4 downloaded\n");
        return { code: 0, signal: null, stdout: JSON.stringify({ ok: true, saved_to: "00_inbox/pdf/" + paper + ".pdf", bytes: 20 }), stderr: "" };
      }
      return { code: 0, signal: null, stdout: "{}", stderr: "" };
    }
  });
  const res = await X.handleIngestPaper(fakeReq({ paperId: "P6", mode: "oa" }), d.deps);
  assert.equal(d.calls.argv.filter((argv) => argv[1] === "oa-candidates").length, 1, "本地没有 PDF 才去查候选");
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const fetchArgv = d.calls.argv.find((argv) => argv[1] === "fetch");
  assert.equal(fetchArgv[fetchArgv.indexOf("--url") + 1], "https://example.invalid/a.pdf");
  assert.equal(fetchArgv[fetchArgv.indexOf("--license") + 1], "cc-by-4.0");
  assert.ok(fetchArgv.includes("--confirm-download"));
  const runArgv = d.calls.argv.find((argv) => argv[1] === "run");
  assert.equal(runArgv[runArgv.indexOf("--pdf") + 1], join(FIX, "00_inbox", "pdf", "P6.pdf"), "落点复核后仍按 --paper 命名");
});

await check("oa：下载落点越界（../evil.pdf）→ 403 download_outside_root，不跑 run", async () => {
  X.resetIngestState();
  const d = makeDeps({
    spawn: async (python, argv) => {
      if (argv[1] === "oa-candidates") {
        return { code: 0, signal: null, stdout: JSON.stringify({ ok: true, candidates: [
          { url: "https://example.invalid/a.pdf", license: "cc-by-4.0", verified: true }] }), stderr: "" };
      }
      return { code: 0, signal: null, stdout: JSON.stringify({ ok: true, saved_to: "../evil.pdf" }), stderr: "" };
    }
  });
  const res = await X.handleIngestPaper(fakeReq({ paperId: "P7", mode: "oa" }), d.deps);
  assert.equal(res.status, 403, JSON.stringify(res.body));
  assert.equal(res.body.reason, "download_outside_root");
  assert.equal(d.calls.argv.some((argv) => argv[1] === "run"), false);
});

await check("oa：没有合格候选 → 404；下载失败 → 502 oa_download_failed", async () => {
  X.resetIngestState();
  const none = makeDeps({
    spawn: async () => ({ code: 0, signal: null, stdout: JSON.stringify({ ok: true, candidates: [
      { url: "http://plain.invalid/a.pdf", license: "cc-by-4.0" },
      { url: "https://x.invalid/b.pdf", license: "" }] }), stderr: "" })
  });
  const res = await X.handleIngestPaper(fakeReq({ paperId: "P8", mode: "oa" }), none.deps);
  assert.equal(res.status, 404);
  assert.equal(res.body.reason, "no_oa_candidate");
  const bad = makeDeps({
    spawn: async (python, argv) => (argv[1] === "oa-candidates"
      ? { code: 0, signal: null, stdout: JSON.stringify({ ok: true, candidates: [
        { url: "https://example.invalid/a.pdf", license: "cc-by-4.0", verified: true }] }), stderr: "" }
      : { code: 2, signal: null, stdout: "", stderr: "host not allowlisted" })
  });
  const res2 = await X.handleIngestPaper(fakeReq({ paperId: "P8", mode: "oa" }), bad.deps);
  assert.equal(res2.status, 502);
  assert.equal(res2.body.reason, "oa_download_failed");
  assert.match(res2.body.stderr_tail, /allowlisted/);
});

await check("pickOaCandidate：https + 非空 license 双闸，verified 优先", () => {
  const picked = X.pickOaCandidate({ candidates: [
    { url: "http://a.invalid/x.pdf", license: "cc-by" },
    { url: "https://b.invalid/y.pdf", license: "" },
    { url: "https://c.invalid/z.pdf", license: "cc-by-4.0", is_oa: false },
    { url: "https://d.invalid/w.pdf", license: "cc-by-4.0", verified: true }
  ] });
  assert.equal(picked.url, "https://d.invalid/w.pdf");
  assert.equal(X.pickOaCandidate({ candidates: [] }), null);
  assert.equal(X.pickOaCandidate(null), null);
  assert.equal(X.pickOaCandidate({ candidates: [{ url: "not a url", license: "x" }] }), null);
});

/* ---------------- 6. 子进程三态 ---------------- */
await check("超时：SIGKILL + code=null → 504 sg_ingest_timeout", async () => {
  X.resetIngestState();
  const killed = makeDeps({ spawn: async () => ({ code: null, signal: "SIGKILL", stdout: "partial", stderr: "stuck" }) });
  const res = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), killed.deps);
  assert.equal(res.status, 504);
  assert.equal(res.body.reason, "sg_ingest_timeout");
  assert.equal(res.body.stage, "timeout");
});

await check("溢出 / 起不来 / 没有 python：502·502·503（结构化，不吞）", async () => {
  X.resetIngestState();
  const big = makeDeps({ spawn: async () => ({ code: 0, signal: null, overflow: true, stdout: "", stderr: "too big" }) });
  const res = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), big.deps);
  assert.equal(res.status, 502);
  assert.equal(res.body.reason, "sg_ingest_output_too_large");
  const broken = makeDeps({ spawn: async () => ({ error: "spawn python3 ENOENT" }) });
  const res2 = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), broken.deps);
  assert.equal(res2.status, 502);
  assert.equal(res2.body.reason, "sg_ingest_spawn_failed");
  const noPy = makeDeps({ resolvePython: async () => { throw new Error("no python"); } });
  const res3 = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), noPy.deps);
  assert.equal(res3.status, 503);
  assert.equal(res3.body.reason, "ingest_python_missing");
});

/* ---------------- 7. 真 handler 接线 + 真子进程（fixture 根、假脚本） ---------------- */
await check("GET /kb-link?paper=P1 命中真脚本，返回脚本真实状态", async () => {
  resetFake();
  const res = fakeRes();
  await handler({ method: "GET", url: "/api/scholar-graph/kb-link?paper=P1", headers: {} }, res);
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.data.status, "absent");
  const log = readLog();
  assert.equal(log.length, 1);
  assert.deepEqual(log[0].slice(0, 4), ["status", "--paper", "P1", "--json"]);
});

await check("GET /kb-link?all=1 走 --all 且不带值；无参数 400；穿越名 400", async () => {
  resetFake();
  const allRes = fakeRes();
  await handler({ method: "GET", url: "/api/scholar-graph/kb-link?all=1", headers: {} }, allRes);
  assert.equal(allRes.status, 200);
  assert.equal(readLog()[0].slice(0, 3).join(" "), "status --all --json");
  const noneRes = fakeRes();
  await handler({ method: "GET", url: "/api/scholar-graph/kb-link", headers: {} }, noneRes);
  assert.equal(noneRes.status, 400);
  assert.equal(noneRes.body.error.code, "missing_parameter");
  const badRes = fakeRes();
  await handler({ method: "GET", url: "/api/scholar-graph/kb-link?paper=../etc/passwd", headers: {} }, badRes);
  assert.equal(badRes.status, 400);
  assert.equal(badRes.body.error.code, "bad_parameter");
});

await check("POST /ingest-paper 真接线：真子进程跑 run，状态翻成 ingested 才算成功", async () => {
  resetFake();
  const res = fakeRes();
  await handler(fakeReq({ paperId: "P1", mode: "existing-pdf" }), res);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.ok, true);
  assert.equal(res.body.closed_loop, true);
  assert.equal(res.body.link.status, "ingested");
  const log = readLog();
  const runArgv = log.find((argv) => argv[0] === "run");
  assert.ok(runArgv, "必须调 run");
  assert.ok(runArgv.includes("--yes"));
  assert.equal(runArgv[runArgv.indexOf("--pdf") + 1], join(FIX, "00_inbox", "scholar_graph_oa", "P1.pdf"));
  assert.equal(runArgv[runArgv.indexOf("--sg-root") + 1], join(FIX, "scholar_graph"));
  assert.equal(log.filter((argv) => argv[0] === "status").length, 1, "真跑后自动回读一次 kb-link");
});

await check("POST /ingest-paper 真接线：假脚本 rc=3 → 409；bad mode → 400", async () => {
  resetFake();
  process.env.SG_FAKE_RUN_RC = "3";
  const res = fakeRes();
  await handler(fakeReq({ paperId: "P1", mode: "existing-pdf" }), res);
  delete process.env.SG_FAKE_RUN_RC;
  assert.equal(res.status, 409);
  assert.equal(res.body.reason, "queue_conflict");
  const badRes = fakeRes();
  await handler(fakeReq({ paperId: "P1", mode: "nope" }), badRes);
  assert.equal(badRes.status, 400);
});

await check("白名单：kb-link 只读（POST 405 allow GET,HEAD）；ingest-paper 只写（GET 404）", async () => {
  const postRead = fakeRes();
  await handler({ ...fakeReq("{}"), url: "/api/scholar-graph/kb-link" }, postRead);
  assert.equal(postRead.status, 405);
  assert.equal(postRead.headers.allow, "GET, HEAD");
  const getWrite = fakeRes();
  await handler({ method: "GET", url: "/api/scholar-graph/ingest-paper", headers: {} }, getWrite);
  assert.equal(getWrite.status, 404);
  const unknown = fakeRes();
  await handler({ ...fakeReq("{}"), url: "/api/scholar-graph/ingest-paper-nope" }, unknown);
  assert.equal(unknown.status, 404);
});

await check("回归：refresh-tracking 仍走自己的闸门（没被 ingest 劫持）", async () => {
  R.resetRefreshState();
  R.refreshState.inFlight = true;
  const res = fakeRes();
  await handler({ ...fakeReq(""), url: "/api/scholar-graph/refresh-tracking" }, res);
  R.refreshState.inFlight = false;
  assert.equal(res.status, 429);
  assert.equal(res.body.error.code, "refresh_in_flight");
});

/* ---------------- 8. #SN2 入库成功后回写图节点（sync） ---------------- */
const isSyncArgv = (argv) => typeof argv[0] === "string" && argv[0].endsWith("sg_kb_sync.py");
const syncRun = (syncReport, over) => makeDeps(Object.assign({
  linkStatus: async (paperId) => ({ status: 200, body: { ok: true, data: linkDoc(paperId, "ingested") } }),
  spawn: async (python, argv) => {
    if (isSyncArgv(argv)) return syncReport;
    return { code: 0, signal: null, overflow: false, stdout: JSON.stringify({ ok: true }), stderr: "" };
  }
}, over || {}));

await check("#SN2 常量：回写脚本落在 KB 根内、60s 上限、两个入口函数导出", () => {
  assert.equal(X.KB_SYNC_TIMEOUT_MS, 60000);
  assert.equal(X.KB_SYNC_SCRIPT, join(FIX, "scholar_graph", "scripts", "sg_kb_sync.py"));
  assert.equal(typeof X.spawnKbSync, "function");
  assert.equal(typeof X.syncAfterIngest, "function");
});

await check("#SN2 成功入库后紧跟一次回写：sg_kb_sync.py --json --apply --paper P1", async () => {
  const d = syncRun({ code: 0, signal: null, overflow: false,
    stdout: JSON.stringify({ ok: true, counts: { written: 3, conflicts: 0 } }), stderr: "" });
  const res = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), d.deps);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.ok, true);
  assert.equal(d.calls.spawnCount, 2, "入库一次 + 回写一次");
  assert.deepEqual(d.calls.argv[1].slice(1), ["--json", "--apply", "--paper", "P1"]);
  assert.equal(res.body.sync.ok, true);
  assert.equal(res.body.sync.written, 3);
  assert.equal(res.body.sync.retry, null);
});
await check("#SN2 回写 rc=5（写盘失败）：入库仍 200/ok:true，sync.ok=false + 原因 + 重跑命令", async () => {
  const d = syncRun({ code: 5, signal: null, overflow: false,
    stdout: JSON.stringify({ ok: false, counts: { written: 0, conflicts: 0 } }), stderr: "EACCES: rename" });
  const res = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), d.deps);
  assert.equal(res.status, 200, "回写失败不许翻转入库结论");
  assert.equal(res.body.ok, true);
  assert.equal(res.body.closed_loop, true);
  assert.equal(res.body.sync.ok, false);
  assert.equal(res.body.sync.exit_code, 5);
  assert.match(res.body.sync.reason, /写盘失败/);
  assert.match(res.body.sync.retry, /kb-sync --apply --paper P1/);
  assert.ok(typeof res.body.sync.hint === "string" && res.body.sync.hint.length > 0, "必须给下一步建议");
  assert.match(res.body.sync.stderr_tail, /EACCES/);
});

await check("#SN2 回写 rc=1（needs_review 冲突）：上报冲突数；partial 也照跑回写不改结论", async () => {
  const conflict = syncRun({ code: 1, signal: null, overflow: false,
    stdout: JSON.stringify({ ok: false, counts: { written: 0, conflicts: 2 } }), stderr: "" });
  const res = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), conflict.deps);
  assert.equal(res.status, 200);
  assert.equal(res.body.sync.ok, false);
  assert.equal(res.body.sync.conflicts, 2);
  assert.match(res.body.sync.reason, /needs_review/);
  const partial = syncRun({ code: 0, signal: null, overflow: false,
    stdout: JSON.stringify({ ok: true, counts: { written: 1, conflicts: 0 } }), stderr: "" },
    { linkStatus: async (paperId) => ({ status: 200, body: { ok: true, data: linkDoc(paperId, "partial") } }) });
  const res2 = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), partial.deps);
  assert.equal(res2.status, 200);
  assert.equal(res2.body.closed_loop, false, "partial 不算闭环");
  assert.equal(res2.body.sync.ok, true);
  assert.equal(partial.calls.spawnCount, 2, "partial 也要回写");
});
await check("#SN2 回写起不来 / 超时：stage=spawn|timeout，入库仍 200", async () => {
  const dead = syncRun({ error: "spawn python3 ENOENT" });
  const res = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), dead.deps);
  assert.equal(res.status, 200);
  assert.equal(res.body.sync.ok, false);
  assert.equal(res.body.sync.stage, "spawn");
  assert.match(res.body.sync.reason, /起不来/);
  const slow = syncRun({ code: null, signal: "SIGKILL", overflow: false, stdout: "", stderr: "killed" });
  const res2 = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), slow.deps);
  assert.equal(res2.status, 200);
  assert.equal(res2.body.sync.stage, "timeout");
  assert.match(res2.body.sync.reason, /60000/);
});

await check("#SN2 dry-run 与 queue 模式都不回写（只有真写入磁盘才回写）", async () => {
  const dry = syncRun({ code: 0, signal: null, overflow: false, stdout: "{}", stderr: "" });
  const res = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf", dryRun: true }), dry.deps);
  assert.equal(res.status, 200);
  assert.equal(res.body.stage, "plan");
  assert.equal(res.body.sync, undefined);
  assert.equal(dry.calls.spawnCount, 1, "dry-run 只跑一次入库计划");
  const queued = syncRun({ code: 0, signal: null, overflow: false, stdout: "{\"ok\":true}", stderr: "" });
  const res2 = await X.handleIngestPaper(fakeReq({ paperId: "P1", mode: "queue" }), queued.deps);
  assert.equal(res2.status, 200);
  assert.equal(res2.body.sync, undefined);
  assert.equal(queued.calls.spawnCount, 1);
});
await check("#SN2 真子进程：入库成功后真的 spawn 了假 sg_kb_sync.py（--apply），响应带 sync", async () => {
  resetFake();
  const res = fakeRes();
  await handler(fakeReq({ paperId: "P1", mode: "existing-pdf" }), res);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.ok, true);
  const log = readLog();
  const syncIdx = log.findIndex((argv) => argv[0] === "--json" && argv.includes("--apply"));
  assert.ok(syncIdx >= 0, "必须出现回写子进程：" + JSON.stringify(log));
  assert.equal(log[syncIdx].includes("--dry-run"), false, "回写必须真写（--apply，不是 --dry-run）");
  assert.equal(log[syncIdx][log[syncIdx].indexOf("--paper") + 1], "P1", "只回写这一篇");
  const runIdx = log.findIndex((argv) => argv[0] === "run");
  assert.ok(runIdx >= 0 && runIdx < syncIdx, "先入库、后回写");
  assert.equal(res.body.sync.ok, true);
  assert.equal(res.body.sync.written, 1);
  assert.equal(res.body.sync.script, join(FIX, "scholar_graph", "scripts", "sg_kb_sync.py"));
});

await check("#SN2 真子进程：假 sg_kb_sync.py rc=5 → 仍 200，sync.ok=false 带原因", async () => {
  resetFake();
  process.env.SG_FAKE_SYNC_RC = "5";
  const res = fakeRes();
  await handler(fakeReq({ paperId: "P1", mode: "existing-pdf" }), res);
  delete process.env.SG_FAKE_SYNC_RC;
  assert.equal(res.status, 200, "回写失败不许把入库判成失败");
  assert.equal(res.body.ok, true);
  assert.equal(res.body.sync.ok, false);
  assert.equal(res.body.sync.exit_code, 5);
  assert.match(res.body.sync.reason, /写盘失败/);
});
/* ---------------- 9. 负控：改坏实现 → 断言必须转红 ---------------- */
const NEG_DIR = join(tmpdir(), "sg_k2_neg");
rmSync(NEG_DIR, { recursive: true, force: true });
mkdirSync(NEG_DIR, { recursive: true });
// index.js imports sibling modules; link them so the mutated copy can load.
for (const file of ["kb-api.mjs", "kb-match.mjs", "standalone-server.mjs", "kb-env.mjs"]) {
  symlinkSync(join(HERE, "..", "lib", file), join(NEG_DIR, file));
}
const SOURCE = readFileSync(REAL_MODULE, "utf8");

/* 锚点必须唯一：这一条是自检 —— 改错函数会让负控假绿（本批真踩过一次）。 */
function mutatedCopy(name, from, to) {
  const count = SOURCE.split(from).length - 1;
  if (count !== 1) throw new Error("负控锚点必须唯一，实际出现 " + count + " 次：" + JSON.stringify(from.slice(0, 70)));
  const copy = join(NEG_DIR, name + ".mjs");
  writeFileSync(copy, SOURCE.replace(from, to));
  return copy;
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

const negDeps = (spawn, linkState = "absent") => ({
  resolvePython: async () => "python3",
  linkStatus: async (p) => {
    if (linkState === "partial") {
      const doc = linkDoc(p, "partial");
      doc.gaps = [{ code: "summary-missing", cause: "C", message: "11 段摘要待跑" }];
      return { status: 200, body: { ok: true, data: doc } };
    }
    return { status: 200, body: { ok: true, data: linkDoc(p, linkState) } };
  },
  spawn: spawn,
  now: () => clock
});

await check("负控①限流：retry_after_ms 改坏 → busy 契约断言转红", async () => {
  const copy = mutatedCopy("limit", "retry_after_ms: 2000", "retry_after_ms: 0");
  await mustGoRed("限流 retry_after_ms=2000", copy, async (mod) => {
    const N = mod.__ingestInternals;
    N.resetIngestState();
    let release = null;
    const d = negDeps(() => new Promise((resolve) => { release = () => resolve({ code: 0, signal: null, stdout: "{}", stderr: "" }); }));
    const first = N.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), d);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = await N.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), d);
    release();
    await first;
    assert.equal(second.body.retry_after_ms, 2000);
  });
});

await check("负控②并发锁：删掉 finally 解锁 → 失败后重试被误判 busy", async () => {
  const copy = mutatedCopy("lock", "  } finally {\n    ingestInFlight.delete(paperId);\n  }", "  } finally {\n    void paperId;\n  }");
  await mustGoRed("失败后必解锁", copy, async (mod) => {
    const N = mod.__ingestInternals;
    N.resetIngestState();
    const d = negDeps(async () => ({ code: 3, signal: null, stdout: "", stderr: "" }));
    await N.handleIngestPaper(fakeReq({ paperId: "P1", mode: "queue" }), d);
    assert.equal(N.ingestInFlight.has("P1"), false);
    const retry = await N.handleIngestPaper(fakeReq({ paperId: "P1", mode: "queue" }), d);
    assert.equal(retry.body.reason, "queue_conflict", "泄漏锁会把重试变成 busy");
  });
});

await check("负控③超时：拆掉 SIGKILL 分支 → 504 断言转红", async () => {
  const copy = mutatedCopy("timeout", [
    '  if (report.signal === "SIGKILL" && report.code === null) {',
    '    return {',
    '      failure: ingestFailure(504, "timeout", "sg_ingest_timeout",'
  ].join("\n"), [
    '  if (false) {',
    '    return {',
    '      failure: ingestFailure(504, "timeout", "sg_ingest_timeout",'
  ].join("\n"));
  await mustGoRed("超时 504", copy, async (mod) => {
    const N = mod.__ingestInternals;
    N.resetIngestState();
    const d = negDeps(async () => ({ code: null, signal: "SIGKILL", stdout: "", stderr: "stuck" }));
    const res = await N.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), d);
    assert.equal(res.status, 504);
  });
});

await check("负控④路径越界：拆掉 resolveExistingPdf 的根内校验 → path_escape 断言转红", async () => {
  const copy = mutatedCopy("escape", [
    "    if (real !== rootReal && !real.startsWith(rootReal + sep)) {",
    '      return { ok: false, reason: "path_escape", rel, message: "resolved outside the knowledge-base root" };'
  ].join("\n"), [
    "    if (false) {",
    '      return { ok: false, reason: "path_escape", rel, message: "resolved outside the knowledge-base root" };'
  ].join("\n"));
  await mustGoRed("软链越界 path_escape", copy, async (mod) => {
    const found = await mod.__ingestInternals.resolveExistingPdf("P4");
    assert.equal(found.reason, "path_escape");
  });
});

await check("负控⑤假成功：拆掉 verify 状态判定 → rc0-but-absent 变 200", async () => {
  const copy = mutatedCopy("fakeok", 'if (status !== "ingested" && status !== "partial") {', "if (false) {");
  await mustGoRed("rc0 但未入库必须 502", copy, async (mod) => {
    const N = mod.__ingestInternals;
    N.resetIngestState();
    const d = negDeps(async () => ({ code: 0, signal: null, stdout: "{}", stderr: "" }));
    const res = await N.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), d);
    assert.equal(res.status, 502);
    assert.equal(res.body.reason, "not_ingested_after_run");
  });
});

await check("负控⑦partial 当闭环：把 partial 也当 ingested（closed_loop 恒 true）→ 用例转红", async () => {
  const copy = mutatedCopy("partialingested", 'const closedLoop = status === "ingested";', "const closedLoop = true;");
  await mustGoRed("partial 不许报 closed_loop=true", copy, async (mod) => {
    const N = mod.__ingestInternals;
    N.resetIngestState();
    const d = negDeps(async () => ({ code: 0, signal: null, stdout: "{}", stderr: "" }), "partial");
    const res = await N.handleIngestPaper(fakeReq({ paperId: "P1", mode: "existing-pdf" }), d);
    assert.equal(res.body.closed_loop, false);
  });
});

await check("负控⑥下载落点：拆掉 pdfInsideRoot 的根内校验 → 根外不再 null", async () => {
  const copy = mutatedCopy("rdinside",
    "  if (real !== rootReal && !real.startsWith(rootReal + sep)) return null;",
    "  if (false) return null;");
  await mustGoRed("根外文件 pdfInsideRoot 必须 null", copy, async (mod) => {
    assert.equal(await mod.__ingestInternals.pdfInsideRoot(OUTSIDE), null);
  });
});

await check("真树零写入：真 lib/index.js 前后 sha 相同", () => {
  const after = sha(readFileSync(REAL_MODULE));
  assert.equal(after, REAL_SHA_BEFORE);
  console.log("     real lib/index.js sha256 = " + after);
  console.log("     fixture kb root = " + FIX);
});

console.log("\n[ingest-route] PASS " + pass + "/" + (pass + failures.length) + " checks");
console.log("[ingest-route] 负控转红 " + reds.length + " 条：");
for (const item of reds) console.log("   · " + item);
if (failures.length > 0) {
  console.log("[ingest-route] 失败明细：");
  for (const item of failures) console.log("  x " + item);
  process.exit(1);
}