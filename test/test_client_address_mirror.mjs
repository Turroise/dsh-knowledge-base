#!/usr/bin/env node
/**
 * Client address-mirror contract test.
 *
 * The product client (lib/client.js) cannot import @deepseek-ai/dsh-util-workspace-path,
 * so it mirrors the browser-safe address helpers. This script checks the mirrored
 * sessionFileAddress / absoluteFileAddress / fileAddressFor / parseFileAddress /
 * resolveWorkspacePath / isAbsoluteWorkspacePath behaviour against a golden fixture
 * captured from the official helper package (MIT, Copyright (c) 2026 DeepSeek);
 * see THIRD_PARTY_NOTICES.md. No external package is loaded at test time.
 *
 * Usage: node test/test_client_address_mirror.mjs [client.js path]
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const clientPath = resolve(process.argv[2] ?? join(here, "..", "lib/client.js"));
const golden = JSON.parse(readFileSync(join(here, "fixtures", "address_mirror_golden.json"), "utf8"));
const captured = [];
globalThis.window = { __ModuleLoader__: { load(registration) { captured.push(registration); } } };
const reactStub = { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }), Fragment: "Fragment", useState: (i) => [typeof i === "function" ? i() : i, () => {}], useEffect: () => {}, useMemo: (f) => f(), useCallback: (f) => f, useRef: (v) => ({ current: v }) };
await import(pathToFileURL(clientPath).href);
const exported = captured[0].factory((specifier) => { if (specifier === "react") return reactStub; throw new Error("unexpected require: " + specifier); });
const core = exported.__internals;

const checks = [];
function check(condition, message) { checks.push({ ok: condition, message }); if (condition !== true) console.error("  FAIL " + message); }
function same(label, got, want) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  check(a === b, label + " → client=" + String(a) + " golden=" + String(b));
}

for (const item of golden.session) same("sessionFileAddress(" + item.sessionId + "," + item.path + ")", core.sessionFileAddress(item.sessionId, item.path), item.expected);
for (const item of golden.absolute) same("absoluteFileAddress(" + item.path + ")", core.absoluteFileAddress(item.path), item.expected);
for (const item of golden.fileAddress) {
  const cwd = item.cwd === null ? undefined : item.cwd;
  const label = "fileAddressFor(" + [item.sessionId, cwd, item.path].join(",") + ")";
  same(label, core.fileAddressFor(item.sessionId, cwd, item.path), item.expected);
}
for (const item of golden.parse) same("parseFileAddress(" + item.address + ")", core.parseFileAddress(item.address), item.expected);

check(core.resolveWorkspacePath(golden.resolve[0].cwd, golden.resolve[0].path) === golden.resolve[0].expected, "resolveWorkspacePath POSIX parity");
check(core.resolveWorkspacePath(golden.resolve[1].cwd, golden.resolve[1].path) === golden.resolve[1].expected, "resolveWorkspacePath Windows parity");
check(core.isAbsoluteWorkspacePath("/a") === true && core.isAbsoluteWorkspacePath("C:\\a") === true && core.isAbsoluteWorkspacePath("rel/a") === false, "isAbsoluteWorkspacePath mirror");
const expectedEntries = [
  [golden.scopeEntries[0], { scope: "session", sessionId: "s-1", path: "/tmp/kb-fixture/x.md" }],
  [golden.scopeEntries[1], { scope: "absolute", path: "C:/Users/a.pdf" }]
];
for (const [address, want] of expectedEntries) same("scope/type classification " + address, core.parseFileAddress(address), want);
const source = readFileSync(clientPath, "utf8");
check(!/require\s*\(\s*["']@deepseek-ai\/dsh-util-workspace-path/.test(source) && !/from\s+["']@deepseek-ai\/dsh-util-workspace-path/.test(source), "product client.js does not require/import official package at runtime");

const failed = checks.filter((entry) => entry.ok !== true);
console.log("[address-mirror] PASS " + String(checks.length - failed.length) + "/" + String(checks.length) + " checks (session " + String(golden.session.length) + ", absolute " + String(golden.absolute.length) + ", fileAddress " + String(golden.fileAddress.length) + ", parse " + String(golden.parse.length) + ")");
if (failed.length > 0) process.exit(1);
