#!/usr/bin/env node
/*
 * 不依赖 DSH 的可移植后端（lib/server.mjs）离线冒烟测试。
 *
 * 全部在 /tmp fixture + 端口 0（OS 分配）上运行；每个 listener 用完即 close。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = dirname(HERE);
const { createPortableKbBackend, createPortableKbHandler, startPortableKbServer } = await import(pathToFileURL(join(PLUGIN, "lib", "server.mjs")).href);

const FIX = join(tmpdir(), "kb_r18_portable_backend");
rmSync(FIX, { recursive: true, force: true });
function makeKb(name, marker) {
  const root = join(FIX, name);
  for (const rel of ["config", "scholar_graph/data", "scholar_graph/state", "scholar_graph/data/logs", "_meta/review_queue", "10_literature/summaries", "10_literature/text"]) {
    mkdirSync(join(root, rel), { recursive: true });
  }
  writeFileSync(join(root, "config", "journals_highlight.md"), "| journal | status |\n| --- | --- |\n| Nature | active |\n" + marker + "\n", "utf8");
  return root;
}
const KB_A = makeKb("kb-a", "marker-a");
const KB_B = makeKb("kb-b", "marker-b");
const STATE_A = join(FIX, "state-a");
const STATE_B = join(FIX, "state-b");
const STATE_E = join(FIX, "state-e");
const PY_FAKE = "/opt/kb-r18-fake/python";
const ENV_KEYS = ["SG_KB_ROOT", "KB_STATE_DIR", "KB_SOURCES_DIR", "SG_PYTHON", "KB_PYTHON", "SG_AGENTERO_VAULT", "KB_SCANSCI_BIN", "SG_LOCAL_ROOTS"];
const envBefore = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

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

function request(port, method, path, options = {}) {
  return new Promise((resolve, reject) => {
    const headers = { ...(options.headers || {}) };
    let body = "";
    if (options.body !== undefined) {
      body = typeof options.body === "string" ? options.body : JSON.stringify(options.body);
      if (headers["content-type"] === undefined) headers["content-type"] = "application/json";
      headers["content-length"] = String(Buffer.byteLength(body));
    }
    const req = http.request({ host: "127.0.0.1", port, method, path, headers, agent: false }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = text.length > 0 ? JSON.parse(text) : null; } catch { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on("error", reject);
    req.setTimeout(15000, () => { req.destroy(new Error("request timeout")); });
    if (body.length > 0) req.write(body);
    req.end();
  });
}

async function withBackend(options, fn) {
  const backend = await createPortableKbBackend(options);
  try {
    await backend.start();
    return await fn(backend, backend.status());
  } finally {
    await backend.close();
  }
}

let mainBackend = null;
await check("启动：端口 0 临时监听、healthz 与状态字段、关闭后不再监听", async () => {
  const backend = await startPortableKbServer({ kbRoot: KB_A, stateDir: STATE_A, pythonBin: PY_FAKE, port: 0, host: "127.0.0.1" });
  mainBackend = backend;
  const st = backend.status();
  assert.equal(st.running, true);
  assert.equal(st.port > 0 && st.port <= 65535, true, "ephemeral port assigned");
  assert.equal(st.host, "127.0.0.1");
  assert.equal(st.url, "http://127.0.0.1:" + st.port + "/");
  assert.equal(st.routePrefix, "/api/scholar-graph");
  assert.equal(st.kbRoot, KB_A);
  assert.equal(st.authRequired, false);
  assert.equal(st.capabilities.ingestSession, false);
  assert.equal(st.capabilities.dshWorkspaceRegistry, false);
  const health = await request(st.port, "GET", "/healthz");
  assert.equal(health.status, 200, health.text);
  assert.equal(health.json.ok, true);
  assert.equal(health.json.service, "knowledge-base-portable-backend");
  assert.equal(health.json.mode, "portable");
  assert.equal(health.json.kbRoot, KB_A);
  assert.equal(health.json.authRequired, false);
  assert.equal(health.json.capabilities.ingestSession, false);
  assert.equal(health.headers["access-control-allow-origin"], undefined);
  const wrongMethod = await request(st.port, "POST", "/healthz", { body: {} });
  assert.equal(wrongMethod.status, 405);
});

await check("KB_ROOT/stateDir/python 配置注入：kb-config 与 kb-sources 都走注入目录", async () => {
  const st = mainBackend.status();
  const config = await request(st.port, "GET", "/api/scholar-graph/kb-config");
  assert.equal(config.status, 200, config.text);
  assert.equal(config.json.ok, true);
  assert.equal(config.json.data.kbRoot, KB_A);
  assert.equal(config.json.data.python, PY_FAKE);
  assert.equal(config.json.data.settingsPath, join(STATE_A, "config.json"));
  const sources = await request(st.port, "GET", "/api/scholar-graph/kb-sources");
  assert.equal(sources.status, 200, sources.text);
  assert.equal(sources.json.data.sources.length, 3);
  const saved = await request(st.port, "POST", "/api/scholar-graph/kb-sources/zotero/config", {
    body: { apiKey: "fixturezoterokey1", userId: "7" }
  });
  assert.equal(saved.status, 200, saved.text);
  const sourcesFile = join(STATE_A, "sources.json");
  assert.equal(existsSync(sourcesFile), true, "sources.json 必须落在注入的 stateDir");
  assert.equal(statSync(sourcesFile).mode & 0o777, 0o600);
  assert.equal(statSync(STATE_A).mode & 0o777, 0o700);
  assert.equal(JSON.stringify(saved.json).includes("fixturezoterokey1"), false, "响应不得回显 key");
});

await check("/kb-ingest-session 明确降级：503 ingest_session_unavailable + hint/portable", async () => {
  const st = mainBackend.status();
  const res = await request(st.port, "POST", "/api/scholar-graph/kb-ingest-session", { body: { paperId: "paper:p1" } });
  assert.equal(res.status, 503, res.text);
  assert.equal(res.json.ok, false);
  assert.equal(res.json.error.code, "ingest_session_unavailable");
  assert.equal(res.json.error.portable, true);
  assert.match(res.json.error.message, /DSH/);
  assert.match(res.json.error.hint, /入库|会话/);
});

await check("/kb-standalone 状态由可移植实例回答（不再误报未运行）", async () => {
  const st = mainBackend.status();
  const res = await request(st.port, "GET", "/api/scholar-graph/kb-standalone");
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.data.running, true);
  assert.equal(res.json.data.mode, "portable");
  assert.equal(res.json.data.port, st.port);
  assert.equal(res.json.data.url, st.url);
  assert.equal(res.json.data.kbRoot, KB_A);
});

await check("多实例隔离：同进程两个不同 kbRoot/stateDir/python 各自生效，env 已还原", async () => {
  await withBackend({ kbRoot: KB_B, stateDir: STATE_B, pythonBin: "/opt/kb-r18-fake/python-b", port: 0, host: "127.0.0.1" }, async (backend, st) => {
    const a = mainBackend.status();
    const cfgA = await request(a.port, "GET", "/api/scholar-graph/kb-config");
    const cfgB = await request(st.port, "GET", "/api/scholar-graph/kb-config");
    assert.equal(cfgA.json.data.kbRoot, KB_A);
    assert.equal(cfgB.json.data.kbRoot, KB_B);
    assert.equal(cfgA.json.data.python, PY_FAKE);
    assert.equal(cfgB.json.data.python, "/opt/kb-r18-fake/python-b");
    assert.equal(cfgA.json.data.settingsPath, join(STATE_A, "config.json"));
    assert.equal(cfgB.json.data.settingsPath, join(STATE_B, "config.json"));
  });
  for (const key of ENV_KEYS) {
    assert.equal(process.env[key], envBefore[key], "env 必须还原：" + key);
  }
});

await check("CORS/Origin 默认策略：无 Origin 允许；外源 403；同源允许并带 ACAO/Vary；OPTIONS 预检 204", async () => {
  const st = mainBackend.status();
  const evil = await request(st.port, "GET", "/api/scholar-graph/kb-config", { headers: { origin: "http://evil.example" } });
  assert.equal(evil.status, 403, evil.text);
  assert.equal(evil.json.error.code, "origin_not_allowed");
  assert.equal(evil.headers["access-control-allow-origin"], undefined);
  const evilPre = await request(st.port, "OPTIONS", "/api/scholar-graph/kb-config", { headers: { origin: "http://evil.example", "access-control-request-method": "POST" } });
  assert.equal(evilPre.status, 403);
  const sameOrigin = "http://127.0.0.1:" + st.port;
  const ok = await request(st.port, "GET", "/api/scholar-graph/kb-config", { headers: { origin: sameOrigin } });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.headers["access-control-allow-origin"], sameOrigin);
  assert.match(String(ok.headers.vary), /Origin/i);
  const pre = await request(st.port, "OPTIONS", "/api/scholar-graph/kb-config", {
    headers: { origin: sameOrigin, "access-control-request-method": "POST", "access-control-request-headers": "content-type" }
  });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers["access-control-allow-origin"], sameOrigin);
  assert.match(String(pre.headers["access-control-allow-methods"]), /POST/);
  assert.match(String(pre.headers["access-control-allow-headers"]), /content-type/);
});

await check("CORS allowlist 与通配：仅白名单 Origin 放行，未知 Origin 仍 403", async () => {
  await withBackend({ kbRoot: KB_A, stateDir: join(FIX, "state-c"), pythonBin: PY_FAKE, port: 0, corsOrigins: ["http://client.example", "https://app.example:8443"] }, async (backend, st) => {
    const allowed = await request(st.port, "GET", "/api/scholar-graph/kb-config", { headers: { origin: "http://client.example" } });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers["access-control-allow-origin"], "http://client.example");
    const pre = await request(st.port, "OPTIONS", "/api/scholar-graph/kb-config", { headers: { origin: "https://app.example:8443" } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers["access-control-allow-origin"], "https://app.example:8443");
    const denied = await request(st.port, "GET", "/api/scholar-graph/kb-config", { headers: { origin: "http://other.example" } });
    assert.equal(denied.status, 403);
    assert.equal(denied.json.error.code, "origin_not_allowed");
  });
  await withBackend({ kbRoot: KB_A, stateDir: join(FIX, "state-d"), pythonBin: PY_FAKE, port: 0, corsOrigins: ["*"] }, async (backend, st) => {
    const any = await request(st.port, "GET", "/api/scholar-graph/kb-config", { headers: { origin: "http://any.example" } });
    assert.equal(any.status, 200);
    assert.equal(any.headers["access-control-allow-origin"], "http://any.example");
  });
});

await check("可选 apiToken：healthz 开放；API 无/错 token 401；Bearer 与 X-KB-Token 均可；token 不回显", async () => {
  const TOKEN = "test-placeholder-portable-token";
  await withBackend({ kbRoot: KB_A, stateDir: STATE_E, pythonBin: PY_FAKE, port: 0, apiToken: TOKEN }, async (backend, st) => {
    assert.equal(st.authRequired, true);
    assert.equal(JSON.stringify(st).includes(TOKEN), false, "status 不得含 token");
    const health = await request(st.port, "GET", "/healthz");
    assert.equal(health.status, 200);
    const missing = await request(st.port, "GET", "/api/scholar-graph/kb-config");
    assert.equal(missing.status, 401);
    assert.equal(missing.json.error.code, "unauthorized");
    assert.equal(missing.headers["www-authenticate"], "Bearer");
    assert.equal(missing.text.includes(TOKEN), false);
    const wrong = await request(st.port, "GET", "/api/scholar-graph/kb-config", { headers: { authorization: "Bearer wrong-token" } });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.text.includes("wrong-token"), false, "错误 token 不回显");
    const bearer = await request(st.port, "GET", "/api/scholar-graph/kb-config", { headers: { authorization: "Bearer " + TOKEN } });
    assert.equal(bearer.status, 200, bearer.text);
    const alt = await request(st.port, "GET", "/api/scholar-graph/kb-config", { headers: { "x-kb-token": TOKEN } });
    assert.equal(alt.status, 200, alt.text);
    const pre = await request(st.port, "OPTIONS", "/api/scholar-graph/kb-config", { headers: { origin: "http://127.0.0.1:" + st.port } });
    assert.equal(pre.status, 204, "CORS 预检不要求 token");
  });
});

await check("自定义 routePrefix：外部前缀映射到同一 /api/scholar-graph 路由，旧前缀 404", async () => {
  await withBackend({ kbRoot: KB_A, stateDir: join(FIX, "state-f"), pythonBin: PY_FAKE, port: 0, routePrefix: "/kb-api" }, async (backend, st) => {
    assert.equal(st.routePrefix, "/kb-api");
    const mapped = await request(st.port, "GET", "/kb-api/kb-config");
    assert.equal(mapped.status, 200, mapped.text);
    assert.equal(mapped.json.data.kbRoot, KB_A);
    const old = await request(st.port, "GET", "/api/scholar-graph/kb-config");
    assert.equal(old.status, 404);
    assert.equal(old.json.error.code, "not_found");
    const standalone = await request(st.port, "GET", "/kb-api/kb-standalone");
    assert.equal(standalone.status, 200);
    assert.equal(standalone.json.data.mode, "portable");
    const health = await request(st.port, "GET", "/healthz");
    assert.equal(health.status, 200);
  });
});

await check("配置校验：非 loopback host 需显式允许；缺 kbRoot/坏 origin/坏 port 报错且不泄 env", async () => {
  await assert.rejects(() => createPortableKbBackend({ kbRoot: KB_A, host: "0.0.0.0", port: 0 }), /not loopback|non-loopback/);
  await assert.rejects(() => createPortableKbBackend({ kbRoot: join(FIX, "no-such-kb"), port: 0 }), /not a readable directory/);
  await assert.rejects(() => createPortableKbBackend({ kbRoot: KB_A, port: 0, corsOrigins: ["not-an-origin"] }), /corsOrigins/);
  await assert.rejects(() => createPortableKbBackend({ kbRoot: KB_A, port: 70000 }), /port/);
  for (const key of ENV_KEYS) assert.equal(process.env[key], envBefore[key], "env 必须还原：" + key);
});

await check("导出与 DSH 适配：createPortableKbHandler 可创建；index.js register 显式 auth:required（非 anonymous）", async () => {
  const handler = await createPortableKbHandler({ kbRoot: KB_A, stateDir: join(FIX, "state-g"), pythonBin: PY_FAKE, port: 0 });
  assert.equal(typeof handler, "function");
  const source = readFileSync(join(PLUGIN, "lib", "index.js"), "utf8");
  assert.match(source, /webServer\.register\(\{[^}]*auth:\s*"required"/s, "必须显式声明 auth: required");
  assert.equal(/webServer\.register\(\{[^}]*auth:\s*"anonymous"/s.test(source), false, "不得把写路由设为 anonymous");
});

await check("CLI 冒烟：--check 不监听端口、输出注入配置 JSON 后立即退出；--help 正常", async () => {
  const serverPath = join(PLUGIN, "lib", "server.mjs");
  const checked = spawnSync(process.execPath, [
    serverPath, "--check", "--kb-root", KB_A, "--state-dir", STATE_E, "--python-bin", "/usr/bin/python3",
    "--route-prefix", "/kb-api", "--cors-origin", "http://cli.example", "--port", "0"
  ], { encoding: "utf8", timeout: 30000 });
  assert.equal(checked.status, 0, checked.stderr || checked.stdout);
  const parsed = JSON.parse(checked.stdout.trim().split("\n").pop());
  assert.equal(parsed.ok, true);
  assert.equal(parsed.running, false, "--check 不得启动 listener");
  assert.equal(parsed.port, null);
  assert.equal(parsed.kbRoot, KB_A);
  assert.equal(parsed.stateDir, STATE_E);
  assert.equal(parsed.pythonBin, "/usr/bin/python3");
  assert.equal(parsed.routePrefix, "/kb-api");
  assert.deepEqual(parsed.corsOrigins, ["http://cli.example"]);
  const help = spawnSync(process.execPath, [serverPath, "--help"], { encoding: "utf8", timeout: 30000 });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage: node lib\/server.mjs/);
});

await check("收尾：主服务已关闭；temp 之外无遗留", async () => {
  if (mainBackend !== null) {
    await mainBackend.close();
    assert.equal(mainBackend.status().running, false);
    assert.equal(mainBackend.status().port, null);
    await mainBackend.close();
    mainBackend = null;
  }
  for (const key of ENV_KEYS) assert.equal(process.env[key], envBefore[key], "env 必须还原：" + key);
  assert.equal(existsSync(join(STATE_A, "sources.json")), true);
  assert.equal(FIX.startsWith(tmpdir()), true, "fixture 必须位于临时目录");
});

if (mainBackend !== null) await mainBackend.close().catch(() => {});
console.log("\n" + (failures.length === 0 ? "ALL GREEN" : "FAILURES") + ": " + pass + "/" + (pass + failures.length) + " passed");
if (failures.length > 0) {
  for (const line of failures) console.log("  ! " + line);
  process.exitCode = 1;
}
