#!/usr/bin/env node
/**
 * Offline layout probe: runs forceLayout on a synthetic fixture graph and checks
 * that nodes stay inside the padded world and spread horizontally (>90% width).
 * No DOM or browser is required.
 *
 * Usage: node test/graph_layout_probe.mjs
 * Optionally set KB_GRAPH=/path/to/graph.json to probe another graph file.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const clientPath = path.join(here, "..", "lib", "client.js");
const graphPath = process.env.KB_GRAPH || path.join(here, "..", "test", "graph_fixture.json");

const captured = [];
globalThis.window = { __ModuleLoader__: { load(record) { captured.push(record); } } };
const reactStub = {
	createElement: (type, props, ...children) => ({ type: typeof type === "function" ? "fn" : type, component: typeof type === "function" ? type : undefined, props: props ?? {}, children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false && child !== true) }),
	Fragment: "Fragment",
	useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
	useEffect: () => {},
	useMemo: (factory) => factory(),
	useCallback: (fn) => fn,
	useRef: (value) => ({ current: value })
};
await import(pathToFileURL(clientPath).href);
const exported = captured[0].factory((specifier) => {
	if (specifier === "react") return reactStub;
	throw new Error("unexpected module: " + specifier);
});
const core = exported.__internals;

const raw = JSON.parse(await readFile(graphPath, "utf8"));
const graph = raw.graph !== null && typeof raw.graph === "object" && Array.isArray(raw.graph.nodes) ? raw.graph : raw;
const nodes = graph.nodes.map((node) => ({ id: node.id, type: node.type, degree: node.degree ?? 0 }));
const edges = graph.edges.map((edge) => ({ id: edge.id, from: edge.from, to: edge.to, type: edge.type, score: edge.score }));
if (nodes.length === 0) throw new Error("graph fixture has no nodes");

const world = { width: 1600, height: 600 };
const started = performance.now();
const positions = core.forceLayout(nodes, edges, { width: world.width, height: world.height, padding: 64 });
const elapsed = Math.round(performance.now() - started);

let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
for (const point of positions.values()) {
	minX = Math.min(minX, point.x);
	minY = Math.min(minY, point.y);
	maxX = Math.max(maxX, point.x);
	maxY = Math.max(maxY, point.y);
}
const margins = { left: minX, top: minY, right: world.width - maxX, bottom: world.height - maxY };
const utilX = (maxX - minX) / world.width;
const utilY = (maxY - minY) / world.height;

const failures = [];
if (positions.size !== nodes.length) failures.push("position count " + positions.size + " != " + nodes.length);
if (Object.values(margins).some((value) => value < 24)) failures.push("margin < 24: " + JSON.stringify(margins));
if (!(utilX > 0.9)) failures.push("utilX <= 90%: " + (utilX * 100).toFixed(1) + "%");
if (core.graphViewBox(world) !== "0 0 1600 600") failures.push("viewBox mismatch");

console.log(JSON.stringify({
	nodes: nodes.length,
	edges: edges.length,
	world,
	elapsedMs: elapsed,
	margins: Object.fromEntries(Object.entries(margins).map(([key, value]) => [key, Number(value.toFixed(2))])),
	utilX: (utilX * 100).toFixed(1) + "%",
	utilY: (utilY * 100).toFixed(1) + "%",
	viewBox: core.graphViewBox(world)
}, null, 2));
if (failures.length > 0) {
	console.error("PROBE FAIL: " + failures.join("; "));
	process.exit(1);
}
console.log("PROBE PASS: " + nodes.length + " nodes, margins >= 24px, utilX > 90%");
