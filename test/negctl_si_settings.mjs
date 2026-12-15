#!/usr/bin/env node
/**
 * 负控：逐条「把实现改坏 → 断言必须转红 → 立刻还原」，并自证改动前后 sha256 完全一致。
 *
 * 为什么需要：新增的 14 条断言若只是「恒真」，等于没测。这里对每个新功能点各做一次破坏性变异，
 * 断言对应那条自检必须 FAIL；脚本结束时还原并比对 sha256（+ node --check），失败则 exit 1。
 *
 * 用法：node test/negctl_si_settings.mjs
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const CLIENT = join(root, "lib", "client.js");
const HOST = join(root, "lib", "index.js");
const SELFCHECK = join(here, "render_selfcheck.mjs");
const sha = (text) => createHash("sha256").update(text).digest("hex");

const CLIENT_SRC = readFileSync(CLIENT, "utf8");
const HOST_SRC = readFileSync(HOST, "utf8");
const BEFORE = { client: sha(CLIENT_SRC), host: sha(HOST_SRC) };

const MUTATIONS = [
	{
		name: "M1 nodeGap 不进布局",
		file: CLIENT,
		needle: "const ideal = Math.sqrt(area / Math.max(1, list.length)) * LAYOUT_SPACING * factors.spacing;",
		replacement: "const ideal = Math.sqrt(area / Math.max(1, list.length)) * LAYOUT_SPACING * 1;",
		expect: "#9-c 节点间距 / 簇间距真的影响力导向坐标"
	},
	{
		name: "M2 bandGap 不进斥力",
		file: CLIENT,
		needle: "const crossType = list[i].type === list[j].type ? 1 : LAYOUT_CROSS_TYPE_BOOST * factors.crossType;",
		replacement: "const crossType = list[i].type === list[j].type ? 1 : LAYOUT_CROSS_TYPE_BOOST;",
		expect: "#9-c 节点间距 / 簇间距真的影响力导向坐标"
	},
	{
		name: "M3 iconSize 不进图标半径",
		file: CLIENT,
		needle: "const iconRadius = radius * NODE_ICON_SCALE * display.iconSize;",
		replacement: "const iconRadius = radius * NODE_ICON_SCALE * 1;",
		expect: "#9-d 图标大小进渲染"
	},
	{
		name: "M4 节点本体不写 inline opacity（回到旧 bug：只写 data-alpha）",
		file: CLIENT,
		needle: 'opacity: weight.alpha < 1 ? weight.alpha : undefined }, nodeShape(node, iconRadius, level))',
		replacement: "}, nodeShape(node, iconRadius, level))",
		expect: "#9-d 节点透明度真的落在图标本体上"
	},
	{
		name: "M5 边透明度只留呈现属性（样式表会压过它）",
		file: CLIENT,
		needle: "stroke: relationStyle === null ? edgeScoreColor(edge.score) : relationStyle.color,\n\t\t\t\t\t\t\t\t\tstrokeOpacity: edgeAlphaShown",
		replacement: "stroke: relationStyle === null ? edgeScoreColor(edge.score) : relationStyle.color",
		expect: "#9-d 边粗细与边透明度进渲染"
	},
	{
		name: "M6 卡片注册 id 不对齐宿主 entry id",
		file: CLIENT,
		needle: "const DISPLAY_CARD_ID = DISPLAY_NS;",
		replacement: 'const DISPLAY_CARD_ID = "ui-scholar-graph-wrong";',
		expect: "#9-a 六键默认值"
	},
	{
		name: "M7 宿主 Config 去掉 volatile（设置卡不再被投影）",
		file: HOST,
		needle: "      volatile: true,\n",
		replacement: "      volatile: false,\n",
		expect: "#9-a 宿主 Config 形状"
	}
];

let restoreNeeded = null;
function restore() {
	if (restoreNeeded === null) return;
	writeFileSync(restoreNeeded.file, restoreNeeded.text);
	restoreNeeded = null;
}
process.on("exit", restore);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
	process.on(signal, () => {
		restore();
		process.exit(130);
	});
}

function runSelfcheck() {
	try {
		return { code: 0, out: execFileSync(process.execPath, [SELFCHECK], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
	} catch (error) {
		const out = String(error.stdout ?? "") + String(error.stderr ?? "");
		return { code: typeof error.status === "number" ? error.status : 1, out };
	}
}

const baseline = runSelfcheck();
if (baseline.code !== 0) {
	console.error("[negctl-si] 基线不绿，先修好再跑负控：\n" + baseline.out.split("\n").filter((line) => line.includes("FAIL")).join("\n"));
	process.exit(1);
}
const baselineTotal = Number((baseline.out.match(/PASS (\d+)\/(\d+)/) ?? [])[2] ?? 0);
if (!(baselineTotal > 0)) {
	console.error("[negctl-si] 读不到基线总数");
	process.exit(1);
}
console.log("[negctl-si] 基线 PASS " + baselineTotal + "/" + baselineTotal);

const results = [];
for (const mutation of MUTATIONS) {
	const source = readFileSync(mutation.file, "utf8");
	if (source.includes(mutation.needle) !== true) {
		results.push({ name: mutation.name, ok: false, detail: "变异锚点不存在（实现改了要同步改负控）" });
		continue;
	}
	const broken = source.replace(mutation.needle, mutation.replacement);
	if (broken === source) {
		results.push({ name: mutation.name, ok: false, detail: "替换没有发生变化" });
		continue;
	}
	restoreNeeded = { file: mutation.file, text: source };
	writeFileSync(mutation.file, broken);
	let run;
	try {
		run = runSelfcheck();
	} finally {
		restore();
	}
	const restored = readFileSync(mutation.file, "utf8") === source;
	const failLine = run.out.split("\n").find((line) => line.startsWith("  FAIL") && line.includes(mutation.expect));
	const failedCount = Number((run.out.match(/FAIL (\d+)\/(\d+)/) ?? [])[1] ?? 0);
	const total = Number((run.out.match(/FAIL (\d+)\/(\d+)/) ?? [])[2] ?? 0);
	const ok = run.code !== 0 && restored && failLine !== undefined && failedCount > 0 && total === baselineTotal;
	results.push({
		name: mutation.name,
		ok,
		detail: ok
			? "断言转红（" + failedCount + "/" + total + " FAIL，命中「" + mutation.expect + "」），已还原"
			: "未按预期转红：rc=" + run.code + " failed=" + failedCount + "/" + total + " restored=" + restored + " matched=" + (failLine !== undefined)
	});
}

const afterClient = sha(readFileSync(CLIENT, "utf8"));
const afterHost = sha(readFileSync(HOST, "utf8"));
const shaOk = afterClient === BEFORE.client && afterHost === BEFORE.host;
let syntaxOk = true;
try {
	execFileSync(process.execPath, ["--check", CLIENT], { stdio: "ignore" });
	execFileSync(process.execPath, ["--check", HOST], { stdio: "ignore" });
} catch {
	syntaxOk = false;
}

for (const result of results) console.log((result.ok ? "  ok   " : "  FAIL ") + result.name + " —— " + result.detail);
console.log("[negctl-si] sha256 复原：" + (shaOk ? "一致" : "不一致") + "（client " + afterClient.slice(0, 12) + " / host " + afterHost.slice(0, 12) + "）");
console.log("[negctl-si] node --check：" + (syntaxOk ? "OK" : "FAILED"));

const passed = results.filter((result) => result.ok).length;
if (shaOk !== true || syntaxOk !== true || passed !== MUTATIONS.length) {
	console.log("[negctl-si] FAIL " + passed + "/" + MUTATIONS.length);
	process.exit(1);
}
console.log("[negctl-si] PASS " + passed + "/" + MUTATIONS.length + " 条负控（每条都真的把实现改坏过，还原后 sha 不变）");
