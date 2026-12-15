#!/usr/bin/env node
/*
 * T3 · 宿主 POST /kb-upload（原始字节 / 类型纠正 / 原子写）离线测试。
 *
 * 真 import lib/index.js，SG_KB_ROOT 指向 /tmp fixture（真知识库零触碰）。
 * 覆盖：pdf 正常落盘、错误 dest 被纠正、路径穿越只取 basename、缺失/非法名 400、
 * 超限 413（且不留残片）、重名不覆盖（-2）、未知类型落 00_inbox、GET 405、
 * content-length 预检、临时文件清理。
 * 负控：把按扩展名归类改坏成“一律 00_inbox” → 纠正断言必须转红。
 * 用法：node test/test_kb_upload.mjs
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = dirname(HERE);

const FIX = join(tmpdir(), "kb_t19_upload_fixture");
rmSync(FIX, { recursive: true, force: true });
for (const rel of ["00_inbox", "00_inbox/pdf", "00_inbox/SI", "00_inbox/manual_txt_and_md", "70_references/external"]) {
  mkdirSync(join(FIX, rel), { recursive: true });
}
process.env.SG_KB_ROOT = FIX;

const { __uploadInternals: U, handler } = await import(pathToFileURL(join(PLUGIN, "lib", "index.js")).href);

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

/** Node-like request: emits the body in chunks on the next tick. */
function fakeReq(url, chunks, headers) {
  const req = new EventEmitter();
  req.method = "POST";
  req.url = url;
  req.headers = headers || {};
  /* Delayed emission: handleUpload awaits mkdir/realpath (real fs I/O) before it
     attaches the body listeners; a real IncomingMessage buffers until then, the
     fake request has to simulate that by waiting past the I/O turns. */
  setTimeout(() => {
    for (const chunk of chunks) req.emit("data", Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    req.emit("end");
  }, 10);
  return req;
}

function fakeRes() {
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
}

const uploadUrl = (filename, dest) => "/api/scholar-graph/kb-upload?filename=" + encodeURIComponent(filename) + (dest === undefined ? "" : "&dest=" + encodeURIComponent(dest));
const filesIn = (rel) => readdirSync(join(FIX, rel)).sort();
const readUpload = (rel) => readFileSync(join(FIX, rel), "utf8");
const tmpLeft = (rel) => filesIn(rel).filter((name) => name.startsWith(".upload-"));

const PDF = Buffer.from("%PDF-1.4\nfixture pdf body\n");

/* ---------------- 1. 正常落盘 ---------------- */
await check("pdf 正常落盘到 00_inbox/pdf，字节与内容一致", async () => {
  const res = await U.handleUpload(fakeReq(uploadUrl("paper.pdf"), [PDF]), {});
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.path, "00_inbox/pdf/paper.pdf");
  assert.equal(res.body.dest, "00_inbox/pdf");
  assert.equal(res.body.filename, "paper.pdf");
  assert.equal(res.body.bytes, PDF.length);
  assert.equal(res.body.correctedFrom, null);
  assert.match(res.body.reason, /PDF/);
  assert.equal(readUpload("00_inbox/pdf/paper.pdf"), PDF.toString());
});

/* ---------------- 2. 类型纠正 ---------------- */
await check("错误 dest（pdf 请求 external）被纠正，correctedFrom 记录原值", async () => {
  const res = await U.handleUpload(fakeReq(uploadUrl("wrong-dest.pdf", "70_references/external"), [PDF]), {});
  assert.equal(res.status, 200);
  assert.equal(res.body.dest, "00_inbox/pdf");
  assert.equal(res.body.correctedFrom, "70_references/external");
  assert.equal(res.body.requestedDest, "70_references/external");
  assert.match(res.body.reason, /以 00_inbox\/pdf 为准/);
  assert.equal(existsSync(join(FIX, "70_references/external/wrong-dest.pdf")), false);
});

await check("dest 写成 ../ 之类也只会落到归类目录", async () => {
  const res = await U.handleUpload(fakeReq(uploadUrl("escape-dest.pdf", "../04_elsewhere"), [PDF]), {});
  assert.equal(res.status, 200);
  assert.equal(res.body.dest, "00_inbox/pdf");
  assert.equal(res.body.correctedFrom, "../04_elsewhere");
  assert.equal(existsSync(join(FIX, "04_elsewhere")), false);
});

await check("图片 / 文本 / 题录 各自归类", async () => {
  const png = await U.handleUpload(fakeReq(uploadUrl("figure.PNG"), [Buffer.from([0x89, 0x50, 0x4e, 0x47])]), {});
  assert.equal(png.body.dest, "00_inbox/SI");
  assert.equal(png.body.filename, "figure.PNG", "大小写扩展名按小写判定，文件名保持原样");
  const md = await U.handleUpload(fakeReq(uploadUrl("notes.md"), ["# notes\n"]), {});
  assert.equal(md.body.dest, "00_inbox/manual_txt_and_md");
  const bib = await U.handleUpload(fakeReq(uploadUrl("refs.bib"), ["@article{x}\n"]), {});
  assert.equal(bib.body.dest, "70_references/external");
});

await check("未知类型落到 00_inbox", async () => {
  const res = await U.handleUpload(fakeReq(uploadUrl("data.xyz"), ["opaque\n"]), {});
  assert.equal(res.status, 200);
  assert.equal(res.body.path, "00_inbox/data.xyz");
  assert.equal(res.body.dest, "00_inbox");
});

/* ---------------- 3. 路径穿越 ---------------- */
await check("filename 带路径只取 basename（../../../etc/passwd.pdf）", async () => {
  const res = await U.handleUpload(fakeReq(uploadUrl("../../../etc/passwd.pdf"), [PDF]), {});
  assert.equal(res.status, 200);
  assert.equal(res.body.filename, "passwd.pdf");
  assert.equal(res.body.path, "00_inbox/pdf/passwd.pdf");
  assert.equal(existsSync("/etc/passwd.pdf"), false);
});

await check("filename 反斜杠路径同样只取 basename", async () => {
  const res = await U.handleUpload(fakeReq(uploadUrl("C:\\Users\\x\\backslash.pdf"), [PDF]), {});
  assert.equal(res.status, 200);
  assert.equal(res.body.filename, "backslash.pdf");
  assert.equal(res.body.path, "00_inbox/pdf/backslash.pdf");
});

/* ---------------- 4. 非法输入 ---------------- */
await check("filename 缺失 / 空 / . / .. → 400 invalid_filename", async () => {
  for (const url of ["/api/scholar-graph/kb-upload", uploadUrl(""), uploadUrl("."), uploadUrl(".."), uploadUrl("../../")]) {
    const res = await U.handleUpload(fakeReq(url, [PDF]), {});
    assert.equal(res.status, 400, url);
    assert.equal(res.body.error.code, "invalid_filename", url);
  }
});

await check("控制字符被剥掉，不进入文件名", async () => {
  const res = await U.handleUpload(fakeReq(uploadUrl("a\u0000b\u001f.pdf"), [PDF]), {});
  assert.equal(res.status, 200);
  assert.equal(res.body.filename, "ab.pdf");
});

await check("超长文件名截断到 120 字符，扩展名保留", async () => {
  const long = "x".repeat(200) + ".pdf";
  const res = await U.handleUpload(fakeReq(uploadUrl(long), [PDF]), {});
  assert.equal(res.status, 200);
  assert.equal(res.body.filename.length, 120);
  assert.match(res.body.filename, /\.pdf$/);
});

/* ---------------- 5. 大小上限 ---------------- */
await check("超过 maxBytes → 413，且不留临时文件/成品", async () => {
  const before = filesIn("00_inbox/pdf");
  const res = await U.handleUpload(fakeReq(uploadUrl("big.pdf"), [Buffer.alloc(40, 1)]), { maxBytes: 16 });
  assert.equal(res.status, 413);
  assert.equal(res.body.error.code, "upload_too_large");
  assert.equal(res.body.error.limit_bytes, 16);
  assert.deepEqual(filesIn("00_inbox/pdf"), before);
  assert.deepEqual(tmpLeft("00_inbox/pdf"), []);
});

await check("content-length 预检超限 → 413（不读 body）", async () => {
  const res = await U.handleUpload(fakeReq(uploadUrl("declared.pdf"), [], { "content-length": "999" }), { maxBytes: 16 });
  assert.equal(res.status, 413);
  assert.equal(res.body.error.code, "upload_too_large");
});

/* ---------------- 6. 重名不覆盖 ---------------- */
await check("同名不覆盖：第二次落成 dup-2.pdf，原件字节不变", async () => {
  const first = await U.handleUpload(fakeReq(uploadUrl("dup.pdf"), [Buffer.from("%PDF-1.4 one\n")]), {});
  assert.equal(first.body.filename, "dup.pdf");
  const res = await U.handleUpload(fakeReq(uploadUrl("dup.pdf"), [Buffer.from("%PDF-1.4 second\n")]), {});
  assert.equal(res.status, 200);
  assert.equal(res.body.filename, "dup-2.pdf");
  assert.equal(res.body.renamedFrom, "dup.pdf");
  assert.equal(readUpload("00_inbox/pdf/dup.pdf"), "%PDF-1.4 one\n");
  assert.equal(readUpload("00_inbox/pdf/dup-2.pdf"), "%PDF-1.4 second\n");
});

await check("第三次同名 → dup-3.pdf", async () => {
  const res = await U.handleUpload(fakeReq(uploadUrl("dup.pdf"), [Buffer.from("%PDF-1.4 third\n")]), {});
  assert.equal(res.body.filename, "dup-3.pdf");
});

/* ---------------- 7. 临时文件清理 / 路由接线 ---------------- */
await check("成功后目录里没有 .upload-*.tmp 残留", () => {
  for (const rel of ["00_inbox", "00_inbox/pdf", "00_inbox/SI", "00_inbox/manual_txt_and_md", "70_references/external"]) {
    assert.deepEqual(tmpLeft(rel), [], rel);
  }
});

await check("路由接线：POST /kb-upload 走 raw 分支（不读 JSON）", async () => {
  const res = fakeRes();
  await handler(fakeReq(uploadUrl("routed.pdf"), [PDF]), res);
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.path, "00_inbox/pdf/routed.pdf");
});

await check("路由接线：GET /kb-upload → 405 Allow: POST", async () => {
  const res = fakeRes();
  await handler({ method: "GET", url: "/api/scholar-graph/kb-upload?filename=a.pdf", headers: {} }, res);
  assert.equal(res.status, 405);
  assert.equal(res.headers.allow, "POST");
});

/* ---------------- 8. 负控 ---------------- */
await check("负控：把归类改坏成一律 00_inbox → 纠正断言必须转红", async () => {
  const NEG = join(tmpdir(), "kb_t19_neg");
  rmSync(NEG, { recursive: true, force: true });
  mkdirSync(join(NEG, "lib"), { recursive: true });
  const source = readFileSync(join(PLUGIN, "lib", "index.js"), "utf8");
  const broken = source.replace('if (ext === ".pdf") return { kind: "pdf", dest: UPLOAD_DIR_PDF, reason: "PDF 自动归档到 00_inbox/pdf" };', 'if (ext === ".pdf") return { kind: "pdf", dest: UPLOAD_DIR_DEFAULT, reason: "PDF 自动归档到 00_inbox/pdf" };');
  assert.notEqual(broken, source, "负控前提：替换点必须存在");
  writeFileSync(join(NEG, "lib", "index.js"), broken);
  symlinkSync(join(PLUGIN, "lib", "kb-api.mjs"), join(NEG, "lib", "kb-api.mjs"));
  symlinkSync(join(PLUGIN, "lib", "kb-match.mjs"), join(NEG, "lib", "kb-match.mjs"));
symlinkSync(join(PLUGIN, "lib", "standalone-server.mjs"), join(NEG, "lib", "standalone-server.mjs"));
  symlinkSync(join(PLUGIN, "lib", "kb-env.mjs"), join(NEG, "lib", "kb-env.mjs"));
  const neg = await import(pathToFileURL(join(NEG, "lib", "index.js")).href + "?neg=t19");
  const res = await neg.__uploadInternals.handleUpload(fakeReq(uploadUrl("neg.pdf", "70_references/external"), [PDF]), {});
  assert.equal(res.body.dest, "00_inbox", "改坏后 PDF 不再进 00_inbox/pdf —— 说明断言检测的是归类本身");
  assert.equal(U.handleUpload !== undefined, true);
});

console.log("\n" + (failures.length === 0 ? "ALL GREEN" : "FAILURES") + ": " + pass + "/" + (pass + failures.length) + " passed");
if (failures.length > 0) {
  for (const line of failures) console.log("  ! " + line);
  process.exitCode = 1;
}
