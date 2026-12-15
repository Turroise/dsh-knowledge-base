/**
 * the standalone listener is a second port, not a second data model.
 * This test drives the real factory with a stub handler and proves four things:
 * static files are served from the standalone dir, the API prefix is handed to
 * the same handler, traversal never escapes, and a busy default port walks one
 * step instead of failing the plugin.
 */
import assert from "node:assert/strict";
import { request } from "node:http";
import { fileURLToPath } from "node:url";
import { createStandaloneServer } from "../lib/standalone-server.mjs";

const root = fileURLToPath(new URL("../standalone/", import.meta.url));
let checks = 0;
function check(condition, label) {
  assert.ok(condition, label);
  checks += 1;
}

const seen = [];
const service = createStandaloneServer({
  handler: (req, res) => {
    seen.push({ method: req.method, url: req.url });
    res.statusCode = 200;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true, path: req.url, method: req.method }));
  },
  routePrefix: "/api/scholar-graph",
  staticDir: root,
  port: 34871
});
const base = await service.start();
check(base.running === true && base.port === 34871, "listener starts on the preferred loopback port");

const index = await fetch(base.url);
const indexText = await index.text();
check(index.status === 200, "index responds 200");
check(index.headers.get("content-type").startsWith("text/html"), "index is served as HTML");
check(indexText.includes("app.js") && indexText.includes("app.css"), "index references the standalone assets");
check((index.headers.get("content-security-policy") || "").includes("default-src 'self'"), "CSP is present");
check(index.headers.get("cache-control") === "no-store", "HTML is never cached");

for (const [path, expected] of [["/app.css", "text/css"], ["/app.js", "text/javascript"], ["/graph.js", "text/javascript"], ["/favicon.svg", "image/svg+xml"]]) {
  const response = await fetch(base.url.replace(/\/$/, "") + path);
  const body = await response.text();
  check(response.status === 200 && response.headers.get("content-type").startsWith(expected) && body.length > 20, `${path} is served with ${expected}`);
}

const api = await fetch(base.url.replace(/\/$/, "") + "/api/scholar-graph/kb-overview?q=1");
const apiBody = await api.json();
check(api.status === 200 && apiBody.ok === true, "API prefix is proxied to the same handler");
check(seen.some((entry) => entry.url === "/api/scholar-graph/kb-overview?q=1"), "handler receives the original URL including query");
check(seen.every((entry) => entry.method === "GET"), "static/API probes stay GET");

const health = await fetch(base.url.replace(/\/$/, "") + "/healthz");
const healthBody = await health.json();
check(health.status === 200 && healthBody.service === "knowledge-base-standalone" && healthBody.port === 34871, "healthz reports the real port");

const traversal = await new Promise((resolve, reject) => {
  const target = new URL(base.url);
  const req = request({ host: target.hostname, port: target.port, method: "GET", path: "/%2e%2e/package.json" }, (res) => {
    let body = "";
    res.setEncoding("utf8");
    res.on("data", (chunk) => { body += chunk; });
    res.on("end", () => resolve({ status: res.statusCode, body }));
  });
  req.on("error", reject);
  req.end();
});
check(traversal.status === 400 || traversal.status === 403 || traversal.status === 404, "encoded traversal is refused");
check(!traversal.body.includes('"name": "dsh-knowledge-base-plugin"'), "traversal never returns package.json");

const postStatic = await fetch(base.url.replace(/\/$/, "") + "/app.js", { method: "POST", body: "x" });
check(postStatic.status === 405, "static files reject POST");

const second = createStandaloneServer({
  handler: (req, res) => { res.end("second"); },
  routePrefix: "/api/scholar-graph",
  staticDir: root,
  port: 34871
});
const fallback = await second.start();
check(fallback.port === 34872, "a busy port walks to the next loopback port");
await second.close();

await service.close();
check(service.status().running === false, "close releases the listener");

console.log(`test_standalone_server: ${checks}/${checks} passed`);
