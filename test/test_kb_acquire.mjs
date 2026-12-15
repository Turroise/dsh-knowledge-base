#!/usr/bin/env node
/*
 * H6 · 「获取全文」编排（本地优先 → scansci-pdf legal_only → %PDF 校验）。
 *
 * 离线：runner 全部注入，不真下载；KB 在 /tmp。覆盖标识符归一、本地复用（含标题名 PDF）、
 * 下载成功/无结果/非 PDF/超时/不可用、批量拒绝、人工上传入口、路径必须在目标目录内。
 *
 * 用法：node test/test_kb_acquire.mjs
 */
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Readable } from "node:stream";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = dirname(HERE);
const FIX = join(tmpdir(), "kb_t56_acquire");
rmSync(FIX, { recursive: true, force: true });
const KB = join(FIX, "kb");
const STORE = join(FIX, "store");
mkdirSync(join(KB, "scholar_graph", "records", "papers"), { recursive: true });
mkdirSync(join(KB, "scholar_graph", "data"), { recursive: true });
mkdirSync(join(KB, "00_inbox", "pdf"), { recursive: true });
mkdirSync(join(KB, "00_inbox", "scholar_graph_oa"), { recursive: true });
process.env.SG_KB_ROOT = KB;
process.env.KB_SOURCES_DIR = STORE;

const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n", "latin1");
const HTML = Buffer.from("<html>paywall</html>", "latin1");

/* fixture: 两篇论文；一篇已有 paperId 命名的 PDF，一篇只有标题名 PDF */
writeFileSync(join(KB, "scholar_graph", "records", "papers", "10-1000-acq-1.md"), `---
id: paper:10-1000-acq-1
doi: "10.1000/acq.1"
title: "An acquire fixture paper about local hit and pdf"
authors:
  - "Lovelace, Ada"
year: 2021
journal: "Acquire Journal"
status: published
keywords: []
---

# local hit
`, "utf8");
writeFileSync(join(KB, "scholar_graph", "records", "papers", "10-1000-acq-2.md"), `---
id: paper:10-1000-acq-2
doi: "10.1000/acq.2"
title: "A second acquire fixture paper with a title named file"
authors:
  - "Hopper, Grace"
year: 2022
journal: "Acquire Journal"
status: published
keywords: []
---

# title hit
`, "utf8");
writeFileSync(join(KB, "scholar_graph", "data", "graph.json"), JSON.stringify({
  nodes: [
    { id: "paper:10-1000-acq-1", label: "An acquire fixture paper about local hit and pdf" },
    { id: "paper:10-1000-acq-2", label: "A second acquire fixture paper with a title named file" }
  ],
  edges: []
}), "utf8");
writeFileSync(join(KB, "00_inbox", "pdf", "10-1000-acq-1.pdf"), PDF);
writeFileSync(join(KB, "00_inbox", "pdf", "A second acquire fixture paper with a title named file.pdf"), PDF);

const { createSourceRouter } = await import(pathToFileURL(join(PLUGIN, "lib", "kb-sources", "router.mjs")).href);
const { normalizeIdentifier, createAcquirer } = await import(pathToFileURL(join(PLUGIN, "lib", "kb-sources", "acquire.mjs")).href);
const { handler } = await import(pathToFileURL(join(PLUGIN, "lib", "index.js")).href);

let runnerCalls = 0;
let runnerMode = "success";
function fakeRunner({ identifier, outDir }) {
  runnerCalls += 1;
  if (runnerMode === "success") {
    writeFileSync(join(outDir, "Downloaded paper " + identifier.replace(/[^A-Za-z0-9.-]/g, "_") + ".pdf"), PDF);
    return { rc: 0, stdout: "downloaded", stderr: "" };
  }
  if (runnerMode === "no_oa") return { rc: 1, stdout: "", stderr: "no open access copy found" };
  if (runnerMode === "html") {
    writeFileSync(join(outDir, "Broken download.pdf"), HTML);
    return { rc: 0, stdout: "ok", stderr: "" };
  }
  if (runnerMode === "timeout") return { rc: null, timedOut: true, stdout: "", stderr: "" };
  if (runnerMode === "rate") return { rc: 1, stdout: "", stderr: "HTTP 429 too many requests" };
  if (runnerMode === "outside") {
    return { rc: 0, stdout: "ok", stderr: "", outside: true };
  }
  return { rc: 1, stdout: "", stderr: "unknown" };
}

const router = createSourceRouter({ storageDir: STORE, kbRoot: KB, acquireRunner: fakeRunner });
const call = (method, path, body, query) => router.handle({ method, path, body: body || {}, query: new URLSearchParams(query || {}), headers: {} });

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

/* ---------------- 1. 标识符归一 ---------------- */
await check("标识符：DOI / doi.org URL / arXiv / arxiv.org / paper: 都归一；非法与批量拒绝", () => {
  assert.equal(normalizeIdentifier({ doi: "10.1000/ACQ.3" }).kind, "doi");
  assert.equal(normalizeIdentifier({ identifier: "https://doi.org/10.1000/acq.4" }).value, "10.1000/acq.4");
  assert.equal(normalizeIdentifier({ arxiv: "2401.01234v2" }).value, "2401.01234v2");
  assert.equal(normalizeIdentifier({ identifier: "https://arxiv.org/abs/2401.01234" }).value, "2401.01234");
  assert.equal(normalizeIdentifier({ paper: "paper:10-1000-acq-1" }).paperId, "10-1000-acq-1");
  assert.equal(normalizeIdentifier({ identifier: "not-an-id" }).code, "invalid_identifier");
  assert.equal(normalizeIdentifier({ identifiers: ["10.1/a", "10.1/b"] }).code, "batch_not_supported");
  assert.equal(normalizeIdentifier({}).code, "identifier_required");
  const publisherUrl = normalizeIdentifier({ url: "https://www.nature.com/articles/s41586-024-00001-2" });
  assert.equal(publisherUrl.code, "identifier_unsupported");
});

/* ---------------- 2. 本地优先 ---------------- */
await check("本地命中：paperId 精确 → reused/local，不触发 runner", async () => {
  const before = runnerCalls;
  const res = await call("POST", "acquire", { paper: "paper:10-1000-acq-1" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.found, true);
  assert.equal(res.body.data.reused, true);
  assert.equal(res.body.data.source, "local");
  assert.equal(res.body.data.path, "00_inbox/pdf/10-1000-acq-1.pdf");
  assert.equal(res.body.data.matchedBy, "paperId");
  assert.equal(runnerCalls, before, "本地命中不得调用下载器");
});

await check("本地命中：只有标题名 PDF 时经 kb-match 唯一匹配（DOI 输入 → paperId）", async () => {
  const res = await call("POST", "acquire", { doi: "10.1000/acq.2" });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.source, "local");
  assert.equal(res.body.data.matchedBy, "title");
  assert.equal(res.body.data.paperId, "10-1000-acq-2");
});

/* ---------------- 3. 下载（注入 runner） ---------------- */
await check("下载成功：runner 只在 legal_only 下被调用，落 00_inbox/scholar_graph_oa 且 %PDF 校验通过", async () => {
  runnerMode = "success";
  const res = await call("POST", "acquire", { doi: "10.1000/acq.new.1" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const data = res.body.data;
  assert.equal(data.found, true);
  assert.equal(data.reused, false);
  assert.equal(data.source, "scansci");
  assert.equal(data.strategy, "legal_only");
  assert.equal(data.path.startsWith("00_inbox/scholar_graph_oa/"), true);
  assert.equal(data.bytes, PDF.length);
});

await check("下载失败：无 OA → 404 oa_not_found + manualUpload；限流 → 429", async () => {
  runnerMode = "no_oa";
  const res = await call("POST", "acquire", { doi: "10.1000/acq.none" });
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, "oa_not_found");
  assert.equal(res.body.error.manualUpload.route.includes("/kb-upload"), true);
  runnerMode = "rate";
  const rate = await call("POST", "acquire", { doi: "10.1000/acq.rate" });
  assert.equal(rate.status, 429);
  assert.equal(rate.body.error.code, "rate_limited");
});

await check("下载结果不是 PDF：422 pdf_invalid，文件保留供检查并给人工上传入口", async () => {
  runnerMode = "html";
  const res = await call("POST", "acquire", { doi: "10.1000/acq.html" });
  assert.equal(res.status, 422);
  assert.equal(res.body.error.code, "pdf_invalid");
  assert.match(res.body.error.path, /^00_inbox\/scholar_graph_oa\//);
  assert.equal(res.body.error.manualUpload.ui.includes("上传"), true);
});

await check("超时 → 504 acquire_timeout；下载器缺失 → 409 acquire_unavailable", async () => {
  runnerMode = "timeout";
  const slow = await call("POST", "acquire", { doi: "10.1000/acq.slow" });
  assert.equal(slow.status, 504);
  assert.equal(slow.body.error.code, "acquire_timeout");

  const bare = createAcquirer({ kbRoot: KB, scansciBin: "/nonexistent/scansci-pdf" });
  const missing = await bare.acquire({ doi: "10.1000/acq.missing" });
  assert.equal(missing.status, 409);
  assert.equal(missing.body.error.code, "acquire_unavailable");
  assert.equal(missing.body.error.manualUpload.route.includes("kb-upload"), true);
});

await check("路径安全：下载器写到目标目录之外 → 422 pdf_path_invalid（不读外部文件）", async () => {
  /* A symlink inside the target dir pointing outside must be rejected. */
  const outside = join(FIX, "outside.pdf");
  writeFileSync(outside, PDF);
  const link = join(KB, "00_inbox", "scholar_graph_oa", "sneaky.pdf");
  try {
    const { symlinkSync } = await import("node:fs");
    symlinkSync(outside, link);
  } catch {
    /* symlink may be unsupported; the assertion below still checks the resolver */
  }
  const acq = createAcquirer({ kbRoot: KB, runner: async () => ({ rc: 0, stdout: "ok", stderr: "" }) });
  const res = await acq.acquire({ doi: "10.1000/acq.symlink" });
  /* The only new "PDF" is the symlink; resolving it lands outside the inbox dir. */
  assert.equal(res.status, 422, JSON.stringify(res.body));
  assert.equal(res.body.error.code, "pdf_path_invalid");
  assert.equal(res.body.error.manualUpload.route.includes("kb-upload"), true);
});

await check("批量请求在编排层直接拒绝（400 batch_not_supported）", async () => {
  const res = await call("POST", "acquire", { identifiers: ["10.1000/a", "10.1000/b"] });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "batch_not_supported");
});

/* ---------------- 4. 路由接线 ---------------- */
function fakeReq(method, url, payload) {
  const body = payload === undefined ? "" : JSON.stringify(payload);
  const stream = Readable.from(body.length > 0 ? [Buffer.from(body)] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = body.length > 0 ? { "content-length": String(Buffer.byteLength(body)) } : {};
  return stream;
}
function fakeRes() {
  const res = {
    status: null, headers: null, body: null, writableEnded: false,
    setHeader(name, value) { res.headers = Object.assign({}, res.headers, { [name]: value }); },
    writeHead(status, headers) { res.status = status; res.headers = Object.assign({}, res.headers, headers || {}); },
    end(text) { res.writableEnded = true; res.body = typeof text === "string" ? JSON.parse(text) : null; }
  };
  return res;
}

await check("路由：POST /kb-sources/acquire 本地命中返回 200（handler 层，不触网）", async () => {
  const res = fakeRes();
  await handler(fakeReq("POST", "/api/scholar-graph/kb-sources/acquire", { paper: "paper:10-1000-acq-1" }), res);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.reused, true);
  assert.equal(res.body.data.path, "00_inbox/pdf/10-1000-acq-1.pdf");
});

await check("路由：空 body → 400 identifier_required；GET → 405", async () => {
  const empty = fakeRes();
  await handler(fakeReq("POST", "/api/scholar-graph/kb-sources/acquire", {}), empty);
  assert.equal(empty.status, 400);
  assert.equal(empty.body.error.code, "identifier_required");
  const wrong = fakeRes();
  await handler(fakeReq("GET", "/api/scholar-graph/kb-sources/acquire"), wrong);
  assert.equal(wrong.status, 405);
});

console.log("\n" + (failures.length === 0 ? "ALL GREEN" : "FAILURES") + ": " + pass + "/" + (pass + failures.length) + " passed");
if (failures.length > 0) {
  for (const line of failures) console.log("  ! " + line);
  process.exitCode = 1;
}
