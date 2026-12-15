#!/usr/bin/env node
/*
 * · 宿主 /view 路由白名单透传与 body 上限离线测试。
 *
 * Fixture：/tmp 下的 KB 根（复制包内 fixture sg_edit.py），SG_KB_ROOT 指向它；
 * 不触碰真实知识库。
 * 覆盖：新 4 键透传/读写往返、未知键丢弃、幂等、>64KiB 大 payload、>512KiB 413、
 * 校验错误 422 透传、旧 view.json 兼容与迁移。
 */
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Readable } from "node:stream";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = dirname(HERE);
const FIX = join(tmpdir(), "kb_r18_view_route");
rmSync(FIX, { recursive: true, force: true });
const SG = join(FIX, "scholar_graph");
for (const rel of ["scripts", "state", "data/logs", "state/locks", "records/papers", "records/authors"]) {
  mkdirSync(join(SG, rel), { recursive: true });
}
copyFileSync(join(HERE, "fixtures", "scripts", "sg_edit.py"), join(SG, "scripts", "sg_edit.py"));
process.env.SG_KB_ROOT = FIX;
process.env.KB_SOURCES_DIR = join(FIX, "storages");
delete process.env.SG_ROOT;

const { handler } = await import(pathToFileURL(join(PLUGIN, "lib", "index.js")).href);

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

function fakeReq(method, url, payload) {
  let body = "";
  if (payload !== undefined) body = typeof payload === "string" ? payload : JSON.stringify(payload);
  const stream = Readable.from(body.length > 0 ? [Buffer.from(body)] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = body.length > 0 ? { "content-length": String(Buffer.byteLength(body)) } : {};
  return stream;
}
function fakeRes() {
  const res = {
    status: null, headers: null, body: null, raw: "", writableEnded: false,
    setHeader(name, value) { res.headers = Object.assign({}, res.headers, { [name]: value }); },
    writeHead(status, headers) { res.status = status; res.headers = Object.assign({}, res.headers, headers || {}); },
    end(text) {
      res.writableEnded = true;
      res.raw = typeof text === "string" ? text : "";
      res.body = typeof text === "string" && text.trimStart().startsWith("{") ? JSON.parse(text) : null;
    }
  };
  return res;
}
const call = async (method, url, payload) => {
  const res = fakeRes();
  await handler(fakeReq(method, url, payload), res);
  return res;
};
const VIEW_URL = "/api/scholar-graph/view";
const viewPath = join(SG, "state", "view.json");
const readDisk = () => JSON.parse(readFileSync(viewPath, "utf8"));

const NEW_PAYLOAD = {
  actor: "test:r18-route",
  centerId: "paper:p1",
  tierFilter: ["I", "II", "III"],
  hop: 1,
  zoom: 1.25,
  pins: ["author:a1", "#sgv:hop=1"],
  splitRatio: 0.68,
  graphHeight: 480,
  viewMode: "all",
  positions: { "paper:p1": { x: 640.256, y: 318.5, junk: 1 }, "author:a1": { x: 812, y: 402.749 } },
  visibleNodeIds: ["paper:p1", "author:a1", "paper:p1"],
  pan: { x: -120.556, y: 48.25 },
  rogueKey: "must-be-dropped"
};

await check("GET /view 初始：200 ok，state null，revision 0", async () => {
  const res = await call("GET", VIEW_URL);
  assert.equal(res.status, 200, res.raw);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.revision, 0);
  assert.equal(res.body.state, null);
});

await check("POST /view：新 4 键与旧 7 键同一 payload 透传落盘，未知键/嵌套多余键丢弃", async () => {
  const res = await call("POST", VIEW_URL, NEW_PAYLOAD);
  assert.equal(res.status, 200, res.raw);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.unchanged, false);
  assert.equal(res.body.revision, 1);
  const disk = readDisk();
  assert.equal(disk.viewMode, "all");
  assert.deepEqual(disk.positions, { "paper:p1": { x: 640.26, y: 318.5 }, "author:a1": { x: 812, y: 402.75 } });
  assert.deepEqual(disk.visibleNodeIds, ["paper:p1", "author:a1"]);
  assert.deepEqual(disk.pan, { x: -120.56, y: 48.25 });
  assert.equal(disk.centerId, "paper:p1");
  assert.deepEqual(disk.tierFilter, ["I", "II", "III"]);
  assert.equal(disk.hop, 1);
  assert.equal(disk.zoom, 1.25);
  assert.deepEqual(disk.pins, ["author:a1", "#sgv:hop=1"]);
  assert.equal(disk.splitRatio, 0.68);
  assert.equal(disk.graphHeight, 480);
  assert.equal("rogueKey" in disk, false, "宿主白名单外的键不得落盘");
  assert.equal(JSON.stringify(disk).includes("rogueKey"), false);
  assert.equal("junk" in disk.positions["paper:p1"], false);
});

await check("GET /view：读回包含新 4 键，旧键不回归", async () => {
  const res = await call("GET", VIEW_URL);
  assert.equal(res.status, 200, res.raw);
  const st = res.body.state;
  assert.equal(st.viewMode, "all");
  assert.deepEqual(st.positions, { "paper:p1": { x: 640.26, y: 318.5 }, "author:a1": { x: 812, y: 402.75 } });
  assert.deepEqual(st.visibleNodeIds, ["paper:p1", "author:a1"]);
  assert.deepEqual(st.pan, { x: -120.56, y: 48.25 });
  assert.equal(st.centerId, "paper:p1");
  assert.equal(st.graphHeight, 480);
  assert.equal(st.splitRatio, 0.68);
});

await check("POST /view 相同 payload → unchanged，revision 不涨", async () => {
  const res = await call("POST", VIEW_URL, NEW_PAYLOAD);
  assert.equal(res.status, 200, res.raw);
  assert.equal(res.body.unchanged, true);
  assert.equal(res.body.revision, 1);
});

await check("POST /view 大 payload（>64KiB，≤512KiB）：1200 个节点坐标 + 1500 visible ids 正常落盘", async () => {
  const positions = {};
  for (let i = 0; i < 1200; i += 1) positions["paper:n" + String(i).padStart(4, "0")] = { x: i + 0.5, y: 1000 - i + 0.25 };
  const visibleNodeIds = Array.from({ length: 1500 }, (_, i) => "author:visible-" + String(i).padStart(4, "0"));
  const big = { ...NEW_PAYLOAD, positions, visibleNodeIds };
  const bytes = Buffer.byteLength(JSON.stringify(big), "utf8");
  assert.equal(bytes > 64 * 1024, true, "fixture payload 必须大于旧 64KiB 上限（实际 " + bytes + "）");
  assert.equal(bytes < 512 * 1024, true, "fixture payload 必须小于新 512KiB 上限");
  const res = await call("POST", VIEW_URL, big);
  assert.equal(res.status, 200, res.raw);
  assert.equal(res.body.unchanged, false);
  assert.equal(res.body.revision, 2);
  const disk = readDisk();
  assert.equal(Object.keys(disk.positions).length, 1200);
  assert.equal(disk.visibleNodeIds.length, 1500);
  assert.deepEqual(disk.positions["paper:n1199"], { x: 1199.5, y: -198.75 });
});

await check("POST /view 超过 512KiB body → 413 body_too_large，不落盘", async () => {
  const before = readFileSync(viewPath, "utf8");
  const huge = JSON.stringify({ actor: "test:r18-route", pad: "x".repeat(520 * 1024) });
  const res = await call("POST", VIEW_URL, huge);
  assert.equal(res.status, 413, res.raw.slice(0, 200));
  assert.equal(res.body.error.code, "body_too_large");
  assert.equal(readFileSync(viewPath, "utf8"), before);
});

await check("POST /view 校验失败（viewMode=bogus）→ 422 bad_value 透传，磁盘不变", async () => {
  const before = readFileSync(viewPath, "utf8");
  const res = await call("POST", VIEW_URL, { ...NEW_PAYLOAD, viewMode: "bogus" });
  assert.equal(res.status, 422, res.raw);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error.code, "bad_value");
  assert.equal(readFileSync(viewPath, "utf8"), before);
});

await check("POST /view 缺 actor → 400 bad_request", async () => {
  const res = await call("POST", VIEW_URL, { centerId: "paper:p1" });
  assert.equal(res.status, 400, res.raw);
  assert.equal(res.body.error.code, "bad_request");
});

await check("旧 view.json 兼容：GET 返回新键默认值；旧客户端写旧键成功迁移；幂等", async () => {
  const legacy = {
    version: "v1", revision: 5, updated_at: "2026-01-01T00:00:00Z", updated_by: "client:old",
    centerId: "paper:old", tierFilter: ["I"], hop: 2, zoom: 1.0, pins: ["#sgv:weights=35-00001"],
    splitRatio: 0.5, graphHeight: 640
  };
  writeFileSync(viewPath, JSON.stringify(legacy, null, 2) + "\n", "utf8");
  const got = await call("GET", VIEW_URL);
  assert.equal(got.status, 200, got.raw);
  const st = got.body.state;
  assert.equal(st.centerId, "paper:old");
  assert.equal(st.graphHeight, 640);
  assert.equal(st.viewMode, null);
  assert.deepEqual(st.positions, {});
  assert.deepEqual(st.visibleNodeIds, []);
  assert.equal(st.pan, null);
  const oldWrite = await call("POST", VIEW_URL, {
    actor: "test:old-client", centerId: "paper:old", tierFilter: ["I"], hop: 2, zoom: 1,
    pins: ["#sgv:weights=35-00001"], splitRatio: 0.5, graphHeight: 640
  });
  assert.equal(oldWrite.status, 200, oldWrite.raw);
  assert.equal(oldWrite.body.revision, 6);
  const disk = readDisk();
  assert.equal(disk.viewMode, null);
  assert.deepEqual(disk.positions, {});
  assert.deepEqual(disk.visibleNodeIds, []);
  assert.equal(disk.pan, null);
  assert.equal(disk.graphHeight, 640);
  const again = await call("POST", VIEW_URL, {
    actor: "test:old-client", centerId: "paper:old", tierFilter: ["I"], hop: 2, zoom: 1,
    pins: ["#sgv:weights=35-00001"], splitRatio: 0.5, graphHeight: 640
  });
  assert.equal(again.body.unchanged, true);
  assert.equal(again.body.revision, 6);
});

await check("隔离卫生：fixture 位于 tmpdir，view.json 写在 fixture 内", () => {
  assert.equal(FIX.startsWith(tmpdir()), true);
  assert.equal(viewPath.startsWith(SG), true);
  assert.equal(readFileSync(viewPath, "utf8").includes("paper:old"), true);
});

console.log("\n" + (failures.length === 0 ? "ALL GREEN" : "FAILURES") + ": " + pass + "/" + (pass + failures.length) + " passed");
if (failures.length > 0) {
  for (const line of failures) console.log("  ! " + line);
  process.exitCode = 1;
}
