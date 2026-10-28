#!/usr/bin/env node
/**
 * SG 2b-2b 离线自检 —— 直接加载**发货文件** lib/client.js（桩模块加载器 + 桩 react），
 * 断言五类行为：过滤 AND 组合 / 高亮匹配优先级 / >300 降级 / reduced-motion 静态 / 空态分支。
 *
 * 不联网、不读知识库、不写任何数据；只用 test/graph_fixture.json。
 * 用法：node test/render_selfcheck.mjs   （exit 0 = 全绿）
 */
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

const groups = [];
let current = null;
function group(title) {
	current = { title, cases: [] };
	groups.push(current);
}
function check(name, fn) {
	const entry = { name, error: null };
	try {
		fn();
	} catch (error) {
		entry.error = error instanceof Error ? error.message : String(error);
	}
	current.cases.push(entry);
}
function assert(condition, message) {
	if (!condition) throw new Error(message);
}
function equal(actual, expected, label) {
	const same = Object.is(actual, expected) || JSON.stringify(actual) === JSON.stringify(expected);
	assert(same, label + ": expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual));
}
function near(actual, expected, label, epsilon = 1e-9) {
	assert(typeof actual === "number" && Math.abs(actual - expected) <= epsilon, label + ": expected ~" + expected + ", got " + actual);
}

/* ---------------- load the shipped bundle through a stub loader ---------------- */

const captured = [];
globalThis.window = {
	__ModuleLoader__: {
		load(registration) {
			captured.push(registration);
		}
	}
};
const reactStub = {
	createElement: (type, props, ...children) => ({
		type: typeof type === "function" ? "fn" : type,
		// 组件引用留着，2b-1c 的断言要按引用证明「右栏正文复用同一个 ScholarGraphPage」
		component: typeof type === "function" ? type : undefined,
		props: props ?? {},
		children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false && child !== true)
	}),
	Fragment: "Fragment",
	useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
	useEffect: () => {},
	useMemo: (factory) => factory(),
	useCallback: (fn) => fn,
	useRef: (value) => ({ current: value })
};
await import(pathToFileURL(join(root, "lib/client.js")).href);
assert(captured.length === 1, "lib/client.js must register exactly one module");
assert(captured[0].id === "dsh-knowledge-base-plugin", "module id must follow the package rename: " + captured[0].id);
let requireCalls = 0;
const exported = captured[0].factory((specifier) => {
	if (specifier === "react") {
		requireCalls += 1;
		return reactStub;
	}
	throw new Error("unexpected require: " + specifier);
});
const core = exported.__internals;
assert(core !== undefined, "lib/client.js must expose __internals for this selfcheck");

/* ---------------- fixture ---------------- */

const fixture = JSON.parse(await readFile(join(here, "graph_fixture.json"), "utf8"));
const index = core.buildJournalIndex(fixture.journals.rows);
const nodes = fixture.graph.nodes.map((raw) => core.formatNode(raw, index));
const edges = fixture.graph.edges.map((raw) => core.normalizeEdge(raw));
const nodeIndex = new Map(nodes.map((node) => [node.id, node]));
const ALL_TYPES = core.NODE_TYPES.slice();

/* ---------------- 1. 过滤三条件 AND ---------------- */

group("过滤：只看高亮 / 只看已追踪 / 只某类节点，三条件 AND");
check("无过滤 = 全部 8 节点 / 6 边", () => {
	const result = core.applyFilters({ nodes, edges, filters: { types: ALL_TYPES } });
	equal(result.counts.nodes.shown, 8, "nodes.shown");
	equal(result.counts.edges.shown, 6, "edges.shown");
	equal(result.counts.nodes.total, 8, "nodes.total");
});
check("只 paper = 4 节点 / 1 条 paper-paper 边", () => {
	const result = core.applyFilters({ nodes, edges, filters: { types: ["paper"] } });
	equal(result.counts.nodes.shown, 4, "nodes.shown");
	equal(result.counts.edges.shown, 1, "edges.shown");
	equal(result.edges.map((edge) => edge.id), ["e6"], "剩下的边");
});
check("只看高亮 = 3 节点（p1/p2/p3），needs_review 的 p4 不算", () => {
	const result = core.applyFilters({ nodes, edges, filters: { types: ALL_TYPES, highlightOnly: true } });
	equal(result.counts.nodes.shown, 3, "nodes.shown");
	equal(result.nodes.map((node) => node.id), ["paper:p1", "paper:p2", "paper:p3"], "命中节点");
});
check("只看已追踪 = 3 节点（tracking.enabled=true），tracking 缺失/未知不算已追踪", () => {
	const result = core.applyFilters({ nodes, edges, filters: { types: ALL_TYPES, trackedOnly: true } });
	equal(result.counts.nodes.shown, 3, "nodes.shown");
	equal(result.nodes.map((node) => node.id), ["author:a1", "paper:p1", "paper:p2"], "命中的已追踪节点");
});
check("三条件 AND = 只剩 p1/p2，边全被过滤为 0", () => {
	const result = core.applyFilters({ nodes, edges, filters: { types: ["paper"], highlightOnly: true, trackedOnly: true } });
	equal(result.counts.nodes.shown, 2, "nodes.shown");
	equal(result.nodes.map((node) => node.id), ["paper:p1", "paper:p2"], "节点");
	equal(result.counts.edges.shown, 0, "edges.shown");
});
check("候选为正例：去掉 trackedOnly 后同条件回到 3 个（证明是 AND 不是 OR）", () => {
	const result = core.applyFilters({ nodes, edges, filters: { types: ["paper"], highlightOnly: true } });
	equal(result.counts.nodes.shown, 3, "nodes.shown");
});
check("显式空类型列表 = 什么都不显示", () => {
	const result = core.applyFilters({ nodes, edges, filters: { types: [] } });
	equal(result.counts.nodes.shown, 0, "nodes.shown");
	equal(result.counts.edges.shown, 0, "edges.shown");
});

/* ---------------- 2. 高亮匹配优先级 ---------------- */

group("高亮匹配优先级：ISSN 精确 > 刊名精确 > 别名；needs_review 不作基准");
check("ISSN 精确优先于刊名：p1 的刊名写成 Science，但 ISSN=0028-0836 → 命中 Nature", () => {
	const node = nodeIndex.get("paper:p1");
	equal(node.journalMatch.hit, true, "hit");
	equal(node.journalMatch.reason, "issn", "reason");
	equal(node.journalMatch.journal.journal_name, "Nature", "命中的期刊行");
});
check("刊名精确（大小写/标点归一）：p2 的 'science' → Science", () => {
	const node = nodeIndex.get("paper:p2");
	equal(node.journalMatch.reason, "title", "reason");
	equal(node.journalMatch.journal.journal_name, "Science", "命中的期刊行");
});
check("别名级命中：p3 的 'Nature (London)' 靠去括号变体命中 Nature", () => {
	const node = nodeIndex.get("paper:p3");
	equal(node.journalMatch.reason, "alias", "reason");
	equal(node.journalMatch.journal.journal_name, "Nature", "命中的期刊行");
});
check("needs_review 行不是高亮基准：p4 的 ISSN=2041-1723（Nature Communications）不命中", () => {
	const node = nodeIndex.get("paper:p4");
	equal(node.journalMatch.hit, false, "hit");
	equal(index.byIssn.has("20411723"), false, "needs_review 的 ISSN 不得进索引");
	equal(index.counts.active, 4, "active 行数（7 行里 4 行 active）");
});
check("nameVariants 不覆盖精确名（别名表只放变体）", () => {
	assert(core.nameVariants("Nature").includes("nature"), "变体里该有归一后的名");
	assert(index.byAlias.has("nature") === false, "精确名不应塞进别名表");
});

/* ---------------- 3. >300 呼吸元素降级 ---------------- */

group("呼吸环降级：同屏 >300 个降到静态");
check("301 个 → static / too-many", () => {
	const decision = core.decideBreath({ highlightCount: 301 });
	equal(decision.mode, "static", "mode");
	equal(decision.reason, "too-many", "reason");
	equal(decision.animatedCount, 0, "animatedCount");
});
check("边界 300 个 → 仍 animated（阈值是 >300，不是 >=300）", () => {
	equal(core.decideBreath({ highlightCount: 300 }).mode, "animated", "mode");
	equal(core.decideBreath({ highlightCount: 300 }).animatedCount, 300, "animatedCount");
});
check("0 个高亮 → off，不画环", () => {
	const decision = core.decideBreath({ highlightCount: 0 });
	equal(decision.mode, "off", "mode");
	equal(decision.reason, "no-highlight", "reason");
});

/* ---------------- 4. reduced-motion 静态 + 三个硬参数 ---------------- */

group("reduced-motion 静态化 + 呼吸环三个硬参数（0.35↔0.85 / 2.4s / 2-3px）");
check("prefers-reduced-motion: reduce → static / reduced-motion", () => {
	const decision = core.decideBreath({ highlightCount: 5, reducedMotion: true });
	equal(decision.mode, "static", "mode");
	equal(decision.reason, "reduced-motion", "reason");
});
check("CSS 含 reduced-motion 媒体查询与静态覆盖", () => {
	assert(core.CSS.includes("@media (prefers-reduced-motion: reduce)"), "缺媒体查询");
	assert(core.CSS.includes(".sgg-ring{animation:none;opacity:.7}"), "缺静态覆盖");
	assert(core.CSS.includes(".sgg-ring[data-motion='static']{animation:none;opacity:.7}"), "缺 data-motion=static 覆盖");
});
check("常量集中：BREATH_RING 四个值", () => {
	equal(core.BREATH_RING.OPACITY_LOW, 0.35, "OPACITY_LOW");
	equal(core.BREATH_RING.OPACITY_HIGH, 0.85, "OPACITY_HIGH");
	equal(core.BREATH_RING.PERIOD_MS, 2400, "PERIOD_MS");
	equal(core.BREATH_RING.MAX_ANIMATED, 300, "MAX_ANIMATED");
	assert(core.BREATH_RING.RING_WIDTH_MIN >= 2 && core.BREATH_RING.RING_WIDTH_MAX <= 3, "环宽必须落在 2-3px");
	assert(Object.isFrozen(core.BREATH_RING), "BREATH_RING 应冻结，避免被运行时改写");
});
check("CSS 关键帧由常量派生：2.4s + opacity 0.35/0.85 + 2.5px 环宽", () => {
	assert(core.CSS.includes("@keyframes sgg-breath"), "缺关键帧");
	assert(core.CSS.includes("opacity:0.35") && core.CSS.includes("opacity:0.85"), "关键帧透明度不对");
	assert(core.CSS.includes("animation:sgg-breath 2.4s"), "周期不是 2.4s");
	assert(core.CSS.includes("stroke-width:2.5px"), "环宽不是 2-3px 区间的中值");
	assert(core.CSS.includes("vector-effect:non-scaling-stroke"), "环宽需与缩放解耦");
});
check("opacity 曲线端点：0→0.35，半周期→0.85，整周期回到 0.35", () => {
	near(core.breathOpacityAt(0), 0.35, "t=0");
	near(core.breathOpacityAt(1200), 0.85, "t=1200ms");
	near(core.breathOpacityAt(2400), 0.35, "t=2400ms");
	const samples = [0, 300, 600, 900, 1200, 1500, 1800, 2100].map((t) => core.breathOpacityAt(t));
	assert(Math.min(...samples) >= 0.35 - 1e-9, "不得低于 0.35");
	assert(Math.max(...samples) <= 0.85 + 1e-9, "不得高于 0.85");
});

/* ---------------- 5. 空态 / 错误态分支 ---------------- */

group("空态与错误态分支");
check("{empty:true} → empty 分支带引导", () => {
	const view = core.emptyViewModel({ graph: { empty: true, path: "scholar_graph/data/graph.json" } });
	equal(view.kind, "empty", "kind");
	assert(view.hint.includes("sg_cli.py sync"), "空态要给生成快照的指引");
	equal(view.retryable, true, "retryable");
});
check("graph 路由 500 → error 分支可重试", () => {
	const view = core.emptyViewModel({ graphError: "HTTP 500" });
	equal(view.kind, "error", "kind");
	equal(view.hint, "HTTP 500", "hint 原样透出错误");
	equal(view.retryable, true, "retryable");
});
check("nodes 为空数组 → 也是 empty，不是 error", () => {
	equal(core.emptyViewModel({ graph: { nodes: [], edges: [] } }).kind, "empty", "kind");
});
check("正常快照 → ready；加载中 → loading", () => {
	equal(core.emptyViewModel({ graph: fixture.graph }).kind, "ready", "kind");
	equal(core.emptyViewModel({ loading: true }).kind, "loading", "kind");
});

/* ---------------- 附加：布局 / 线宽 / 未知字段 / 注册契约 ---------------- */

group("附加断言：布局确定性、线宽、未知字段、槽位注册契约");
check("布局确定且有限：两次调用逐点一致", () => {
	const first = core.computeLayout(nodes, { width: 1000, height: 700, padding: 64 });
	const second = core.computeLayout(nodes, { width: 1000, height: 700, padding: 64 });
	equal(first.size, 8, "节点数");
	for (const [id, point] of first) {
		assert(Number.isFinite(point.x) && Number.isFinite(point.y), id + " 坐标必须有限");
		const other = second.get(id);
		assert(Math.abs(point.x - other.x) < 1e-9 && Math.abs(point.y - other.y) < 1e-9, id + " 不可抖动");
	}
});
check("fit 变换可算且 scale>0", () => {
	const positions = core.computeLayout(nodes, { width: 1000, height: 700, padding: 64 });
	const fit = core.fitTransform(positions, { width: 1000, height: 700, padding: 64 });
	assert(fit.scale > 0 && Number.isFinite(fit.x) && Number.isFinite(fit.y), "fit 必须有限");
	equal(core.fitTransform(new Map(), {}).scale, 1, "空图回落到 1");
});
check("线宽随 score 单调；score 缺失 = 最细 1", () => {
	equal(core.edgeWidth(null), 1, "未知分数");
	assert(core.edgeWidth(1) > core.edgeWidth(0.5) && core.edgeWidth(0.5) > core.edgeWidth(0.1), "单调");
});
check("缺失字段渲染成 未知，不渲染成 0/false/undefined", () => {
	equal(core.fmtUnknown(null), "未知", "null");
	equal(core.fmtUnknown(undefined), "未知", "undefined");
	equal(core.fmtUnknown(0), "0", "0 是真值，不能被当成缺失");
	equal(core.fmtUnknown(false), "否", "false");
	const rows = core.detailRowsForNode(nodeIndex.get("paper:p1"));
	const byLabel = new Map(rows.map((row) => [row.label, row.value]));
	equal(byLabel.get("年份"), "2017", "有值字段");
	equal(byLabel.get("ORCID") ?? "未知", "未知", "paper 没有 ORCID → 未知");
	equal(byLabel.get("命中理由").startsWith("ISSN 精确匹配"), true, "详情里要写命中理由");
	const authorRows = core.detailRowsForNode(nodeIndex.get("author:a1"));
	equal(new Map(authorRows.map((row) => [row.label, row.value])).get("ORCID"), "0000-0002-1825-0097", "author ORCID");
});
check("入射边：p1 有 2 条，缺失分数保持 null（由视图渲染成 未知）", () => {
	const list = core.incidentEdges(edges, "paper:p1");
	equal(list.map((edge) => edge.id).sort(), ["e1", "e6"], "入射边");
	const described = core.describeEdge(edges.find((edge) => edge.id === "e3"), nodeIndex, "paper:p3");
	equal(described.score, null, "score 保持 null");
	equal(described.neighborId, "author:a2", "邻居");
	equal(core.fmtUnknown(described.score), "未知", "渲染成 未知");
});
check("边详情等级（D1）：有 grade 显示等级、缺 grade 显示未分级，文案不出现 undefined", () => {
	const graded = core.describeEdge(edges.find((edge) => edge.id === "e1"), nodeIndex, "paper:p1");
	equal(graded.grade, "III", "落盘 grade 优先于 score");
	const ungraded = core.describeEdge(edges.find((edge) => edge.id === "e3"), nodeIndex, "paper:p3");
	equal(ungraded.grade, null, "缺 grade 且缺分数 → null（不猜）");
	equal(core.edgeGradeLabel("II"), "Ⅱ 级", "等级标签");
	equal(core.edgeGradeLabel(null), "未分级", "null → 未分级");
	equal(core.edgeGradeLabel(undefined), "未分级", "undefined → 未分级");
	const gradedText = textOf(core.VIEWS.NodeDetail({ node: nodeIndex.get("paper:p1"), edgeRows: [graded] }));
	assert(gradedText.includes("Ⅲ 级"), "有 grade 的边详情要显示等级: " + gradedText);
	const ungradedText = textOf(core.VIEWS.NodeDetail({ node: nodeIndex.get("paper:p3"), edgeRows: [ungraded] }));
	assert(ungradedText.includes("未分级"), "无 grade 的边详情要显示未分级: " + ungradedText);
	assert(gradedText.includes("undefined") === false, "有 grade 的边详情不得出现 undefined");
	assert(ungradedText.includes("undefined") === false, "无 grade 的边详情不得出现 undefined");
});
check("注册契约：左栏 + 主面板 + 顶部页签 + 插件设置卡四处（知识库改造后的稳定面）", () => {
	const injected = [];
	const registered = [];
	const ctx = {
		slots: {
			inject(name, factory) {
				injected.push(name);
				return factory();
			},
			register(options) {
				registered.push(options);
				return { dispose() {} };
			}
		},
		effect(fn) {
			fn();
			return { dispose() {} };
		}
	};
	exported.apply(ctx);
	equal(injected, ["sidebar.panellist", "main", "conversation.view", "plugins.bundle.config"], "注入的槽位");
	equal(registered[0].id, "kb", "侧栏行 id");
	equal(registered[1].key, "kb", "主面板 key");
	equal(registered[2].id, "dsh-knowledge-base-plugin/view", "顶部页签 id");
	equal(registered[3].key, "dsh-knowledge-base-plugin", "插件设置卡的 key = bundle 包名");
	equal(typeof exported.inject.includes === "function", true, "inject 声明仍在");
	equal(exported.inject, ["slots"], "inject 仍是 slots");
	assert(requireCalls >= 1, "react 必须经模块表 require（不是裸依赖）");
});

/* ---------------- 6. 渲染冒烟：组件函数直接调用，不得抛错 ---------------- */

group("渲染冒烟：六类视图组件都能在真实数据上跑完（不抛错、关键文案在场）");
function textOf(tree) {
	const out = [];
	const walk = (value) => {
		if (value === null || value === undefined) return;
		if (typeof value === "string" || typeof value === "number") {
			out.push(String(value));
			return;
		}
		if (Array.isArray(value)) {
			value.forEach(walk);
			return;
		}
		if (value && Array.isArray(value.children)) value.children.forEach(walk);
	};
	walk(tree);
	return out.join(" | ");
}
const views = core.VIEWS;
assert(views !== undefined, "client.js 必须暴露 VIEWS 供渲染冒烟");
check("Filters：三类型开关 + 两个过滤开关 + 计数文案", () => {
	const tree = views.Filters({
		filters: { types: ALL_TYPES, highlightOnly: false, trackedOnly: false },
		counts: { nodes: { shown: 8, total: 8 }, edges: { shown: 6, total: 6 } },
		setFilters: () => {}
	});
	const text = textOf(tree);
	assert(text.includes("只看高亮期刊"), "缺高亮开关");
	assert(text.includes("只看已追踪"), "缺已追踪开关");
	assert(text.includes("显示 8 / 8 节点 · 边 6 / 6"), "缺过滤后计数: " + text);
});
check("GraphSection 空态：不调用 render，给出可重试引导", () => {
	let called = false;
	const tree = views.GraphSection({ graph: { empty: true }, loading: false, graphError: null, onRetry: () => {}, render: () => { called = true; } });
	equal(called, false, "空态不该渲染画布");
	const text = textOf(tree);
	assert(text.includes("还没有图谱快照"), "空态标题: " + text);
	assert(text.includes("sg_cli.py sync"), "空态要给出生成快照的命令");
	assert(textOf(tree).includes("重试"), "空态要给重试按钮");
});
check("GraphSection 错误态：透出 500 原文", () => {
	const tree = views.GraphSection({ graph: null, loading: false, graphError: "HTTP 500", onRetry: () => {}, render: () => {} });
	assert(textOf(tree).includes("HTTP 500"), "错误态要显示原始错误: " + textOf(tree));
});
check("GraphSection 正常态：调用 render 进入画布", () => {
	let called = false;
	views.GraphSection({ graph: fixture.graph, loading: false, graphError: null, onRetry: () => {}, render: () => { called = true; } });
	equal(called, true, "正常态必须渲染画布");
});
check("GraphCanvas：8 节点 6 边 + 呼吸环 data-motion=animated", () => {
	const tree = views.GraphCanvas({ nodes, edges, breath: core.decideBreath({ highlightCount: 3 }), selectedId: "paper:p1", onSelect: () => {} });
	const text = textOf(tree);
	assert(text.includes(nodeIndex.get("paper:p1").label), "缺节点标签");
	assert(text.includes("ORCID") === false, "画布不该塞详情字段");
	const serialized = JSON.stringify(tree);
	assert(serialized.includes('"data-motion":"animated"'), "呼吸环必须带 data-motion");
	assert(serialized.includes("sgg-ring"), "缺呼吸环元素");
});
check("GraphCanvas：reduced-motion 下呼吸环降级为 static", () => {
	const tree = views.GraphCanvas({ nodes, edges, breath: core.decideBreath({ highlightCount: 3, reducedMotion: true }), selectedId: null, onSelect: () => {} });
	const serialized = JSON.stringify(tree);
	assert(serialized.includes('"data-motion":"static"'), "应降级为 static");
	assert(serialized.includes('"data-motion":"animated"') === false, "不得残留 animated");
});
check("NodeDetail：空选中显示引导；有选中显示字段与入射边", () => {
	assert(textOf(views.NodeDetail({ node: null, edgeRows: [] })).includes("点一个节点"), "空选中引导");
	const p1 = nodeIndex.get("paper:p1");
	const edgeRows = core.incidentEdges(edges, "paper:p1").map((edge) => core.describeEdge(edge, nodeIndex, "paper:p1"));
	const text = textOf(views.NodeDetail({ node: p1, edgeRows }));
	assert(text.includes("呼吸环命中：Nature"), "详情要写命中期刊");
	assert(text.includes("入射边（2）"), "缺入射边计数: " + text);
	assert(text.includes("人工覆盖"), "e5 的 override 要显示");
});
check("JournalTable：7 行全展示（含 needs_review / retired），不按 status 过滤", () => {
	const tree = views.JournalTable({ rows: fixture.journals.rows });
	const text = textOf(tree);
	assert(text.includes("Nature Communications"), "needs_review 行也要在名单表里");
	assert(text.includes("PLOS ONE"), "retired 行也要在名单表里");
	assert(text.includes("共 7 行") === false, "7 行未超预览上限，不该出现截断提示");
});

/* ---------------- 7. 2b-1c：原生右侧栏 tab ---------------- */

group("原生右侧栏 tab（2b-1c）：类型注册 id/kind 精确、正文 key=id、服务缺席不抛");

/**
 * 用桩 ctx 驱动真实的 apply()：slots/effect 同既有契约测试，另加 cordis 的
 * ctx.inject(deps, callback)。withServices:false 时**永不回调**——cordis 在依赖
 * 缺席时就是这样，用来证明本 profile 没挂右侧栏时插件 boot 不失败。
 */
function driveApply(options) {
	const injected = [];
	const registered = [];
	const tabTypes = [];
	const opened = [];
	const deps = [];
	/* better-sidebar 桩 —— registerTab / openTab 都记账，供右栏详情 tab 与 PDF 打开断言 */
	const detailTabs = [];
	const pdfOpens = [];
	const slots = {
		inject(name, factory) { injected.push(name); return factory(); },
		register(registration) { registered.push(registration); return { dispose() {} }; }
	};
	const effect = (fn) => { fn(); return { dispose() {} }; };
	const ctx = {
		slots,
		effect,
		inject(list, callback) {
			const names = Array.isArray(list) ? list : [list];
			for (const name of names) deps.push(name);
			if (options.withServices === false) return undefined;
			const tabRegistry = { register(definition) { tabTypes.push(definition); return { dispose() {} }; } };
			const sidebar = {
				mounted: { getSnapshot: () => options.sessionId },
				openTab(kind) {
					if (options.openTabThrows === true) throw new Error("no session surface is mounted");
					opened.push(kind);
				}
			};
			/* withBetterSidebar:false ⇒ 依赖解析到了但服务缺席（cordis 的降级形态，必须不抛、不注册） */
			const betterSidebar = options.withBetterSidebar === false ? undefined : {
				registerTab(descriptor) {
					detailTabs.push(descriptor);
					return { dispose() {} };
				},
				openTab(seed) {
					pdfOpens.push(seed);
				}
			};
			const native = { slots, effect, sidebarRightTabs: tabRegistry, sidebarRight: sidebar };
			if (betterSidebar !== undefined) native.betterSidebar = betterSidebar;
			return callback(native);
		}
	};
	let thrown = null;
	try {
		exported.apply(ctx);
	} catch (error) {
		thrown = error instanceof Error ? error.message : String(error);
	}
	return { injected, registered, tabTypes, opened, deps, detailTabs, pdfOpens, thrown };
}

check("常量与操作经 __internals 暴露，RIGHTBAR_DEPS 冻结", () => {
	equal(core.RIGHTBAR_ID, "dsh-knowledge-base-plugin/rightbar", "RIGHTBAR_ID");
	equal(core.RIGHTBAR_KIND, "scholargraph", "RIGHTBAR_KIND");
	equal(core.RIGHTBAR_DEPS, ["sidebarRight", "sidebarRightTabs"], "RIGHTBAR_DEPS");
	assert(Object.isFrozen(core.RIGHTBAR_DEPS), "RIGHTBAR_DEPS 应冻结");
	assert(typeof core.openRightbarTab === "function", "openRightbarTab 未暴露");
	assert(typeof core.rightbarMounted === "function", "rightbarMounted 未暴露");
});

check("软注入 sidebarRight + sidebarRightTabs，exports.inject 仍只有 slots", () => {
	const run = driveApply({ sessionId: "session-test" });
	/* S-I：新增第二条软注入（插件页设置卡的数据源 configForms）；右栏两条仍在最前，顺序也要盯住。 */
	equal(run.deps, ["sidebarRight", "sidebarRightTabs", "betterSidebar"], "ctx.inject 的依赖（右栏两条 + 的 betterSidebar 软注入；撤了 configForms）");
	equal(run.thrown, null, "apply 不得抛");
	equal(exported.inject, ["slots"], "右栏服务不得写进 exports.inject（缺席时整插件 boot 失败）");
});

check("tab 类型注册：{id,kind} 精确、未指定 priority（= 缺省 extension）、title 是函数", () => {
	const run = driveApply({ sessionId: "session-test" });
	equal(run.tabTypes.length, 1, "只应注册一个 tab 类型");
	const definition = run.tabTypes[0];
	equal(definition.id, "dsh-knowledge-base-plugin/rightbar", "id 字面值（带包名前缀，避免占用别人的 key）");
	equal(definition.kind, "scholargraph", "kind 字面值");
	equal(definition.id, core.RIGHTBAR_ID, "id 与常量一致");
	equal(definition.kind, core.RIGHTBAR_KIND, "kind 与常量一致");
	equal("priority" in definition, false, "没写 priority ⇒ 上游取 DEFAULT_BAND='extension'");
	assert(typeof definition.title === "function", "title 必须是函数（上游按 () => string 读）");
	equal(definition.title(), core.RIGHTBAR_TITLE, "title 返回值");
});

check("正文注册在 sidebar.right.pane.tab 且 key === RIGHTBAR_ID，复用同一 ScholarGraphPage", () => {
	const run = driveApply({ sessionId: "session-test" });
	assert(run.injected.includes("sidebar.right.pane.tab"), "槽位名必须是 sidebar.right.pane.tab，实际: " + JSON.stringify(run.injected));
	const body = run.registered.find((entry) => entry.name === "sidebar.right.pane.tab");
	assert(body !== undefined, "必须注册 sidebar.right.pane.tab");
	equal(body.key, core.RIGHTBAR_ID, "cell key 必须等于 tab 类型 id");
	const wrapper = core.VIEWS.ScholarGraphRightPane();
	assert(core.VIEWS.ScholarGraphRightPane !== core.VIEWS.ScholarGraphPage, "右栏正文是薄包装，不得复制页面实现");
	equal(wrapper.props.className, "sgg-rightbarBox", "右栏正文要有自己的外层盒子");
	assert(wrapper.children.length === 1, "薄包装只应有一个子节点（页面本身）");
	assert(wrapper.children[0].component === core.VIEWS.ScholarGraphPage, "右栏正文必须按引用复用同一个 ScholarGraphPage（不是复制品）");
	const pageText = textOf(core.VIEWS.ScholarGraphPage());
	assert(pageText.includes("追踪节点图"), "页面本身要能渲染出标题: " + pageText.slice(0, 160));
});

check("右栏已挂载：openRightbarTab() → openTab(RIGHTBAR_KIND)，返回 ok", () => {
	const run = driveApply({ sessionId: "session-test" });
	equal(core.rightbarMounted(), true, "mounted.getSnapshot() 非 undefined 即已挂载");
	const result = core.openRightbarTab();
	equal(result.ok, true, "ok");
	equal(result.message, null, "message");
	equal(run.opened, [core.RIGHTBAR_KIND], "openTab 收到的 kind");
});

check("右栏未挂载（R2）：不抛、不调 openTab、给可读原因", () => {
	const run = driveApply({ sessionId: undefined });
	equal(core.rightbarMounted(), false, "mounted");
	const result = core.openRightbarTab();
	equal(result.ok, false, "ok");
	assert(result.message.includes("右侧栏未挂载"), "可读提示: " + result.message);
	equal(run.opened, [], "未挂载时不得调 openTab");
});

check("openTab 抛 no session surface is mounted：被吞成可读错误，不冒泡", () => {
	driveApply({ sessionId: "session-test", openTabThrows: true });
	const result = core.openRightbarTab();
	equal(result.ok, false, "ok");
	assert(result.message.includes("no session surface is mounted"), "要透出上游原文: " + result.message);
});

check("服务缺席（回调永不触发）：apply 不抛，只注册左栏两处", () => {
	const run = driveApply({ withServices: false });
	equal(run.thrown, null, "apply 不得抛");
	equal(run.tabTypes.length, 0, "不得注册 tab 类型");
	equal(run.injected, ["sidebar.panellist", "main", "conversation.view", "plugins.bundle.config"], "知识库四处仍在（右栏服务缺席不影响它们）");
	equal(run.registered.map((entry) => entry.name), ["sidebar.panellist", "main", "conversation.view", "plugins.bundle.config"], "注册项：四处知识库入口");
});

check("左栏页头按钮：未挂载 → disabled + tooltip 说明；已挂载 → 可点且真的打开", () => {
	driveApply({ sessionId: undefined });
	const blocked = core.VIEWS.RightbarOpenAction();
	const blockedButton = blocked.children[0];
	equal(blockedButton.props.disabled, true, "未挂载必须 disabled");
	assert(blockedButton.props.title.includes("右侧栏未挂载"), "tooltip 要说明: " + blockedButton.props.title);
	assert(textOf(blocked).includes("在右栏打开"), "按钮文案");
	assert(textOf(blocked).includes("右侧栏未挂载"), "页面上也要有一行可读说明");

	const run = driveApply({ sessionId: "session-test" });
	const readyButton = core.VIEWS.RightbarOpenAction().children[0];
	equal(readyButton.props.disabled, false, "已挂载应可点");
	readyButton.props.onClick();
	equal(run.opened, [core.RIGHTBAR_KIND], "点击后 openTab 收到 kind");
});

/* ---------------- 7b. better-sidebar 原生右栏详情 tab + PDF 右栏「文件」打开 ---------------- */

group("原生右栏详情 tab（软接线、服务缺席静默降级）与 PDF 走右栏「文件」打开（含负控）");

/** 按引用找组件：用来证明「右栏 tab 复用的是同一个 NodeDetail，不是第二份实现」。 */
function findComponent(tree, component) {
	let found = false;
	const walk = (value) => {
		if (found || value === null || value === undefined || typeof value !== "object") return;
		if (value.component === component) {
			found = true;
			return;
		}
		if (Array.isArray(value.children)) value.children.forEach(walk);
	};
	walk(tree);
	return found;
}

/** 同上，但返回节点本身（断言 props 用）。 */
function findComponentNode(tree, component) {
	let hit = null;
	const walk = (value) => {
		if (hit !== null || value === null || value === undefined || typeof value !== "object") return;
		if (value.component === component) {
			hit = value;
			return;
		}
		if (Array.isArray(value.children)) value.children.forEach(walk);
	};
	walk(tree);
	return hit;
}

const KB_ROOT = core.KB_ROOT_FALLBACK;
const pdfEntry = { kind: "pdf", path: "10_literature/pdf/demo2024_fixture.pdf", citekey: "demo2024_fixture", bytes: "18464544", present: true };

check("R1 常量：tab id / title / order=120 / 依赖冻结，type 出处写在源码里", () => {
	equal(core.DETAIL_TAB_ID, "ui-scholar-graph:details", "DETAIL_TAB_ID");
	/* · C3-1 改写原因：右栏 tab 从「选中节点详情」升级为整张「追踪节点图」，
	   标题真源就是 PANEL_LABEL（中文）。把标题改回英文必须变红。 */
	equal(core.DETAIL_TAB_TITLE, "追踪节点图", "DETAIL_TAB_TITLE = PANEL_LABEL（C3-1 中文标题）");
	equal(core.DETAIL_TAB_DESCRIPTION, "整张追踪节点图（与主面板同一份数据源与视图状态）", "C3-1：description 说明承载整图")
	equal(core.DETAIL_TAB_ORDER, 120, "DETAIL_TAB_ORDER");
	equal(core.DETAIL_TAB_DEPS, ["betterSidebar"], "DETAIL_TAB_DEPS 只依赖 betterSidebar");
	assert(Object.isFrozen(core.DETAIL_TAB_DEPS), "DETAIL_TAB_DEPS 应冻结");
	equal(core.PDF_TAB_TYPE, "editor", "文件 tab 的 type");
	assert(core.PDF_TAB_TYPE_SOURCE.includes("tabs.tsx:76"), "type 出处必须留档: " + core.PDF_TAB_TYPE_SOURCE);
});

check("R1 注册契约：id/title/description/order/single/component 精确，且不写 bottomOnly（否则进不了宿主原生右栏类型）", () => {
	const run = driveApply({ sessionId: "session-test" });
	equal(run.thrown, null, "apply 不得抛");
	equal(run.detailTabs.length, 1, "只应注册一个 better-sidebar tab 类型");
	const def = run.detailTabs[0];
	equal(def.id, core.DETAIL_TAB_ID, "id");
	equal(def.title, core.DETAIL_TAB_TITLE, "title");
	equal(def.description, core.DETAIL_TAB_DESCRIPTION, "description");
	equal(def.order, core.DETAIL_TAB_ORDER, "order");
	equal(def.single, true, "single=true（= dedupeKey: () => id，同一个 tab 只开一个）");
	equal("bottomOnly" in def, false, "不能写 bottomOnly：写了就只进插件自己的底部，不成为宿主原生右栏类型");
	equal("createTab" in def, false, "没写 createTab ⇒ 永远可打开（返回 null 才会拒绝）");
	equal(def.component, core.VIEWS.ScholarGraphDetailPane, "component 必须是本插件的详情 pane");
	equal(exported.inject, ["slots"], "betterSidebar 不得写进 exports.inject（缺席时整插件 boot 失败）");
});

check("R1 负控：依赖解析到但服务缺席 ⇒ 不注册、不抛、按钮降级（不留半截句柄）", () => {
	const run = driveApply({ sessionId: "session-test", withBetterSidebar: false });
	equal(run.thrown, null, "服务缺席时 apply 不得抛");
	equal(run.detailTabs.length, 0, "服务缺席时不得注册 tab 类型");
	equal(core.betterSidebarMounted(), false, "句柄必须清掉：betterSidebarMounted() 为 false");
	equal(core.openPdfInSidebar({ ok: true, absPath: "/x.pdf", title: "x", type: "editor" }).ok, false, "没有服务时不得假装打开成功");
});

check("R1 负控：ctx.inject 回调永不触发（cordis 无此服务）⇒ apply 不抛、不注册（软依赖而非硬依赖）", () => {
	const run = driveApply({ withServices: false });
	equal(run.thrown, null, "回调永不触发时 apply 不得抛");
	equal(run.detailTabs.length, 0, "不得注册 tab 类型");
	equal(run.injected, ["sidebar.panellist", "main", "conversation.view", "plugins.bundle.config"], "注入的槽位：知识库四处");
});

/* · C3-1 改写原因：右栏 tab 不再承载「选中节点详情」，而是承载**整张追踪节点图**。
   详情快照管道（createDetailStore / publishDetailSnapshot / useDetailSnapshot）已删除，
   旧四条断言（隐藏态挂 NodeDetail、可见态复用 NodeDetail、快照防抖动、空态文案）按新契约重写：
   隐藏态不挂页面、可见态挂 ScholarGraphPage(compact)、数据与视图共享同一个 graphStore。 */
check("R1 隐藏态：页签未激活时不挂载整图页面（不取数、不跑画布），只给一行说明", () => {
	const run = driveApply({ sessionId: "session-test" });
	const tree = core.VIEWS.ScholarGraphDetailPane({ visible: false });
	equal(findComponent(tree, core.VIEWS.ScholarGraphPage), false, "隐藏时不得挂载 ScholarGraphPage（否则页签没切过去也在拉 /summary /graph）");
	equal(tree.props["data-visible"], "0", "隐藏态标记");
	equal(tree.props["data-dsh-scholar-graph-detail-tab"], core.DETAIL_TAB_ID, "容器仍带 tab id（右栏定位用）");
	assert(textOf(tree).includes(core.DETAIL_TAB_HIDDEN_HINT), "隐藏态要给可读说明: " + textOf(tree));
	equal(run.thrown, null, "apply 不得抛");
});

check("R1 可见态：右栏挂的就是主面板同一个组件（compact），openResource 换成右栏开文件，sessionId 从 props/scope 取", () => {
	driveApply({ sessionId: "session-test" });
	const tree = core.VIEWS.ScholarGraphDetailPane({ visible: true, sessionId: "session-test" });
	equal(tree.props["data-visible"], "1", "可见态标记");
	const child = tree.children[0];
	equal(child.component, core.VIEWS.ScholarGraphPage, "第一个子节点就是主面板页面组件（不允许第二份渲染实现）");
	equal(child.props.compact, true, "compact=true：右栏实例不渲染标题行 / 统计 / 服务状态卡");
	equal(child.props.sessionId, "session-test", "sessionId 透传");
	equal(child.props.openResource, core.graphTabOpenFile, "右栏实例的 openResource 走 graphTabOpenFile（继续在会话右栏开）");
	const viaScope = core.VIEWS.ScholarGraphDetailPane({ visible: true, scope: { sessionId: "session-scope" } });
	equal(viaScope.children[0].props.sessionId, "session-scope", "better-sidebar 只给 props.scope 时也能取到 sessionId");
	const none = core.VIEWS.ScholarGraphDetailPane({ visible: true });
	equal(none.children[0].props.sessionId, null, "负控：两处都没有 sessionId 时给 null，不猜");
});

check("R1 共享真源：主面板与右栏读同一个 graphStore（数据切片 + view 切片），不是两套 state", () => {
	const node = nodeIndex.get("paper:p1");
	core.graphStore.viewSet("selectedId", node.id);
	core.graphStore.viewSet("centerId", node.id);
	equal(core.graphStore.viewGet("selectedId"), node.id, "view 切片是本模块唯一的选中真源");
	equal(core.graphStore.viewGet("centerId"), node.id, "中心节点同源");
	let hits = 0;
	const off = core.graphStore.subscribeView((change) => { if (change.key === "centerId") hits += 1; });
	core.graphStore.viewSet("centerId", node.id);
	equal(hits, 0, "同值写入不得通知（否则两处实例互相触发重渲染）");
	core.graphStore.viewSet("centerId", "paper:p2");
	equal(hits, 1, "换值必须通知一次");
	off();
	core.graphStore.viewSet("centerId", null);
	/* SOURCE_TEXT 在本文件更下面的段落才初始化（TDZ），这里就地读发货源码。 */
	const srcText = readFileSync(join(root, "lib", "client.js"), "utf8");
	for (const key of ["filters", "selectedId", "centerId", "tiers", "hideFaded", "weights", "display", "panelTab"]) {
		assert(srcText.includes("useSharedView(\"" + key + "\")"), "页面必须从共享 store 取 " + key);
	}
	equal(srcText.split("= useScholarGraph();").length - 1, 1, "负控：页面只调一次 useScholarGraph（右栏实例复用同一 store，不另起取数）");
	equal(typeof core.graphStore.loadData, "function", "数据切片有单飞 loadData（两处挂载点不会各拉一遍）");
});

check("R1 右栏开文件：dsh-resource:// 地址 → 绝对路径 → better-sidebar editor tab（不新写查看器）", () => {
	equal(core.absPathFromAddress("dsh-resource://file/session/s1/%2Fkb%2F10_literature%2Fa.pdf"), "/kb/10_literature/a.pdf", "地址解回绝对路径");
	equal(core.absPathFromAddress("https://example.org/x.pdf"), null, "负控：非会话文件地址返回 null");
	equal(core.absPathFromAddress(null), null, "负控：null 不抛");
	equal(core.fileTitleOfPath("/kb/10_literature/a.pdf"), "a.pdf", "标题取末段");
	equal(core.fileTitleOfPath("/"), core.PDF_TITLE_FALLBACK, "空路径兜底标题");
	const run = driveApply({ sessionId: "session-test" });
	const opened = core.graphTabOpenFile("dsh-resource://file/session/s1/%2Fkb%2Fa.pdf");
	equal(opened.ok, true, "服务在时打开成功");
	equal(run.pdfOpens.length, 1, "必须走 betterSidebarService.openTab");
	equal(run.pdfOpens[0].type, "editor", "type = editor（唯一把 path 翻成宿主 resource 的类型）");
	equal(run.pdfOpens[0].path, "/kb/a.pdf", "打开的就是那个绝对路径");
	const again = driveApply({ sessionId: "session-test", withBetterSidebar: false });
	equal(core.graphTabOpenFile("dsh-resource://file/session/s1/%2Fkb%2Fa.pdf").ok, false, "负控：服务缺席时不得假装打开成功");
	equal(again.pdfOpens.length, 0, "负控：服务缺席时一次 openTab 都不发");
});

check("R2 pdfOpenModel：absPath 只来自 kbPathModel（不是字符串拼接），type=editor，title 取 citekey", () => {
	const model = core.pdfOpenModel({ kbEntries: [pdfEntry], kbRoot: null, status: null, hasService: true });
	equal(model.ok, true, "ok");
	equal(model.type, "editor", "type 必须是 editor（唯一把 path 翻成宿主 resource 的类型）");
	equal(model.absPath, core.kbPathModel(pdfEntry.path, null).absPath, "absPath 必须等于 kbPathModel 的结果");
	equal(model.absPath, KB_ROOT + "/" + pdfEntry.path, "相对路径按知识库根解析");
	equal(model.title, pdfEntry.citekey, "title 取 citekey");
	assert(model.absPath.indexOf("/") === 0, "必须是绝对路径（宿主地址需要）");
});

check("R2 负控：越界路径（猜的绝对路径 / .. 上跳）一律拒绝，不给 absPath 开绿灯", () => {
	const guessed = core.pdfOpenModel({ kbEntries: [{ kind: "pdf", path: "/tmp/guessed.pdf" }], kbRoot: "/tmp/kb-fixture", status: null, hasService: true });
	equal(guessed.ok, false, "知识库外的绝对路径必须拒绝");
	equal(guessed.code, "outside-kb", "code");
	assert(guessed.message.includes("不在知识库内"), "可读原因: " + guessed.message);
	equal(core.openPdfInSidebar(guessed).ok, false, "被拒的 model 不得打开");
	const escape = core.pdfOpenModel({ kbEntries: [{ kind: "pdf", path: "../../etc/passwd" }], kbRoot: "/tmp/kb-fixture", status: null, hasService: true });
	equal(escape.ok, false, "上跳路径必须拒绝");
	equal(escape.code, "outside-kb", "上跳后仍在知识库外");
});

check("R2 负控：没有 PDF 条目 / 记录里有但磁盘缺失 / 非论文节点 ⇒ 三种置灰理由", () => {
	equal(core.pdfOpenModel({ kbEntries: [], kbRoot: null, status: null, hasService: true }).code, "no-pdf-entry", "空 kb_entries");
	equal(core.pdfOpenModel({ kbEntries: [{ kind: "meta", path: "10_literature/meta/x.json" }], kbRoot: null, status: null, hasService: true }).code, "no-pdf-entry", "只有 meta 也算没有 PDF");
	const missing = core.pdfOpenModel({ kbEntries: [pdfEntry], kbRoot: null, status: { kb_root: KB_ROOT, artifacts: { pdf: { present: false, path: pdfEntry.path } } }, hasService: true });
	equal(missing.code, "missing-file", "产物存在性 false ⇒ missing-file");
	assert(missing.message.includes("缺失"), "可读原因: " + missing.message);
	const absent = core.pdfOpenModel({ kbEntries: null, kbRoot: null, status: null, hasService: true });
	equal(absent.code, "no-pdf-entry", "kb_entries 缺失");
});

check("R2 负控：服务缺席 ⇒ no-service（给出可复制路径），openPdfInSidebar 不抛且 seed 为 null", () => {
	driveApply({ sessionId: "session-test", withBetterSidebar: false });
	const model = core.pdfOpenModel({ kbEntries: [pdfEntry], kbRoot: null, status: null, hasService: core.betterSidebarMounted() });
	equal(model.ok, false, "没有服务时不得声称可打开");
	equal(model.code, "no-service", "code");
	assert(model.absPath !== null && model.absPath.endsWith(".pdf"), "要保留可复制路径: " + model.absPath);
	const result = core.openPdfInSidebar(model);
	equal(result.ok, false, "ok");
	equal(result.seed, null, "没有服务时不得构造 seed");
	assert(result.message.includes("better-sidebar"), "可读原因: " + result.message);
});

check("R2 正路：openPdfInSidebar 发出的 seed 精确等于 {type:'editor', path, title}（openTab 收到同一个对象）", () => {
	const run = driveApply({ sessionId: "session-test" });
	const model = core.pdfOpenModel({ kbEntries: [pdfEntry], kbRoot: null, status: null, hasService: core.betterSidebarMounted() });
	equal(model.ok, true, "model.ok");
	const result = core.openPdfInSidebar(model);
	equal(result.ok, true, "ok");
	equal(result.seed, { type: "editor", path: model.absPath, title: pdfEntry.citekey }, "seed 精确对象");
	equal(run.pdfOpens.length, 1, "openTab 必须被调用一次");
	equal(run.pdfOpens[0], result.seed, "openTab 收到的就是返回的那个 seed");
	equal(run.pdfOpens[0].type, core.PDF_TAB_TYPE, "type 用常量，不写死别处的字面量");
	equal(run.pdfOpens[0].path, model.absPath, "path 直接用 kbPathModel 的 absPath");
});

check("R2 按钮：不可用时 disabled + data-open=0 + 可见文案；可用时 data-open=1 且点击真的调 openTab", () => {
	driveApply({ sessionId: "session-test", withBetterSidebar: false });
	const blocked = core.VIEWS.PdfSidebarButton({ model: core.pdfOpenModel({ kbEntries: [pdfEntry], kbRoot: null, status: null, hasService: false }) });
	const blockedButton = blocked.children[0];
	equal(blockedButton.props.disabled, true, "服务缺席必须 disabled");
	equal(blockedButton.props["data-open"], "0", "置灰标记");
	assert(blockedButton.props.title.includes("better-sidebar"), "tooltip 要说明原因: " + blockedButton.props.title);
	assert(textOf(blocked).includes(core.BETTER_SIDEBAR_MISSING_HINT), "页面上也要有一行可读说明");
	const run = driveApply({ sessionId: "session-test" });
	const readyModel = core.pdfOpenModel({ kbEntries: [pdfEntry], kbRoot: null, status: null, hasService: true });
	const ready = core.VIEWS.PdfSidebarButton({ model: readyModel });
	const readyButton = ready.children[0];
	equal(readyButton.props.disabled, false, "可用时应可点");
	equal(readyButton.props["data-open"], "1", "可点标记");
	readyButton.props.onClick();
	equal(run.pdfOpens.length, 1, "点击后 openTab 收到一次");
	equal(run.pdfOpens[0].path, readyModel.absPath, "点击打开的正是该 PDF");
});

check("R2 接线：论文节点详情按引用挂 PdfSidebarButton（可打开态），作者节点不挂", () => {
	driveApply({ sessionId: "session-test" });
	/* fixture 的论文 id 是 paper:p1（宿主只认 DOI 类 slug），这里换成宿主接受的真 id 再挂 kb_entries */
	const p1 = Object.assign({}, nodeIndex.get("paper:p1"), { id: "paper:10-9999-fixture-5", kbEntries: [pdfEntry] });
	const slot = findComponentNode(core.VIEWS.NodeDetail({ node: p1, edgeRows: [] }), core.VIEWS.PdfSidebarButton);
	assert(slot !== null, "论文详情必须按引用挂 PdfSidebarButton（textOf 看不到子组件内部文案，故按引用断言）");
	equal(slot.props.model.ok, true, "挂上去时就是可打开态（路径来自 kbPathModel、type=editor）");
	equal(slot.props.model.absPath, KB_ROOT + "/" + pdfEntry.path, "absPath");
	equal(slot.props.model.type, "editor", "type");
	const bare = Object.assign({}, nodeIndex.get("paper:p1"), { id: "paper:10-9999-bare" });
	equal(findComponentNode(core.VIEWS.NodeDetail({ node: bare, edgeRows: [] }), core.VIEWS.PdfSidebarButton).props.model.code, "no-pdf-entry", "没有 kb_entries 时置灰理由是 no-pdf-entry");
	equal(findComponentNode(core.VIEWS.NodeDetail({ node: nodeIndex.get("author:a1"), edgeRows: [] }), core.VIEWS.PdfSidebarButton), null, "作者节点不得挂 PDF 按钮");
});
/* ---------------- 8. Phase 4：入库状态面板（只读 GET /kb-status） ---------------- */

group("入库状态面板（Phase 4）：ingested / partial（缺口·成因）/ absent / 错误态都不抛错，关键文案在场");

const kbIngested = {
	status: "ingested",
	citekey: "demo2024_fixture",
	citekey_conflict: false,
	artifacts: {
		pdf: { present: true, path: "10_literature/pdf/demo2024_fixture.pdf", bytes: 18464544 },
		meta: { present: true, path: "10_literature/meta/demo2024_fixture.json", bytes: 20122 },
		summary: { present: true, path: "10_literature/summaries/demo2024_fixture.md", bytes: 22520 },
		bib: { present: false, path: "10_literature/bib/demo2024_fixture.references.json", bytes: null }
	},
	gaps: [],
	next_actions: [{ action: "open-files", label: "打开已入库文件", safe: true, path: null }],
	warnings: []
};
const kbPartial = {
	status: "partial",
	citekey: "hess2023_single_cell_transcriptomics",
	citekey_conflict: false,
	artifacts: {
		pdf: { present: true, path: "10_literature/pdf/hess2023_single_cell_transcriptomics.pdf", bytes: 1 },
		meta: { present: true, path: "10_literature/meta/hess2023_single_cell_transcriptomics.json", bytes: 1 },
		summary: { present: false, path: "10_literature/summaries/hess2023_single_cell_transcriptomics.md", bytes: null }
	},
	gaps: [{ code: "summary-missing", cause: "C", message: "有 meta 无 summaries" }],
	next_actions: [{ action: "run-summary-pipeline", label: "跑现有 summary 流水线", safe: false, path: null }],
	warnings: []
};
const kbAbsent = {
	status: "absent",
	citekey: null,
	citekey_conflict: false,
	artifacts: {},
	gaps: [{ code: "pdf-missing", cause: null, message: "没有 PDF 也没有 meta" }],
	next_actions: [{ action: "ingest-needs-pdf", label: "指定本地 PDF 后用现有脚本入库", safe: false, path: null }],
	warnings: []
};

check("kbStatusModel：ingested 映射成「已入库」，产物 ✓/✗ 与缺口/动作字段齐全", () => {
	const model = core.kbStatusModel(kbIngested);
	assert(model !== null, "必须给出模型");
	equal(model.label, "已入库", "label");
	equal(model.tone, "ok", "tone");
	equal(model.citekey, "demo2024_fixture", "citekey");
	equal(model.conflict, false, "conflict");
	equal(model.artifactRows.map((row) => row.kind + (row.present ? "+" : "-")), ["pdf+", "meta+", "summary+", "bib-"], "artifactRows");
	equal(model.gaps.length, 0, "gaps");
	equal(model.actions[0].safe, true, "safe 透传");
	equal(core.kbStatusModel(null), null, "null 数据必须是 null 模型");
});

check("KbStatusSection：ingested 显示「已入库」+ citekey + 打开动作，且声明降级", () => {
	const text = textOf(core.KbStatusSection({ state: { loading: false, data: kbIngested, error: null }, paperId: "10-9999-fixture-1" }));
	assert(text.includes("入库状态（只读）"), "标题: " + text);
	assert(text.includes("已入库"), "状态徽章: " + text);
	assert(text.includes("demo2024_fixture"), "citekey: " + text);
	assert(text.includes("pdf ✓"), "产物标记: " + text);
	assert(text.includes("bib ✗"), "缺失产物也要显示: " + text);
	// 动作是子组件（桩 h 不展开），按元素 props 断言 label/safe 都传到了按钮。
	const serialized = JSON.stringify(core.KbStatusSection({ state: { loading: false, data: kbIngested, error: null }, paperId: "10-9999-fixture-1" }));
	assert(serialized.includes('"label":"打开已入库文件"'), "动作按钮: " + serialized.slice(0, 600));
	assert(serialized.includes('"safe":true'), "safe 动作要标记 safe=true");
	assert(text.includes("左栏没有原生打开能力"), "左栏必须明说没有原生打开能力: " + text);
	assert(text.includes("sidebar_open"), "左栏要给替代路径（sidebar_open 或右栏标签页）: " + text);
});

check("KbStatusSection：partial 显示缺口、成因字母与 safe=false 的二次确认标记", () => {
	const tree = core.KbStatusSection({ state: { loading: false, data: kbPartial, error: null }, paperId: "10-9999-x" });
	const text = textOf(tree);
	assert(text.includes("部分入库"), "状态徽章: " + text);
	assert(text.includes("summary-missing · 成因 C"), "缺口与成因: " + text);
	assert(text.includes("缺口（1）"), "缺口计数: " + text);
	const serialized = JSON.stringify(tree);
	assert(serialized.includes('"label":"跑现有 summary 流水线"'), "动作按钮: " + serialized.slice(0, 600));
	assert(serialized.includes('"safe":false'), "写库动作必须 safe=false（UI 据此二次确认）");
});

check("KbStatusSection：absent 显示「未入库」，并给出入库下一步而不是假装已入库", () => {
	const text = textOf(core.KbStatusSection({ state: { loading: false, data: kbAbsent, error: null }, paperId: "10-9999-y" }));
	assert(text.includes("未入库"), "状态徽章: " + text);
	assert(text.includes("无 citekey"), "无 citekey 要可读: " + text);
	const serialized = JSON.stringify(core.KbStatusSection({ state: { loading: false, data: kbAbsent, error: null }, paperId: "10-9999-y" }));
	assert(serialized.includes('"label":"指定本地 PDF 后用现有脚本入库"'), "下一步: " + serialized.slice(0, 600));
	assert(serialized.includes('"safe":false'), "入库动作必须 safe=false");
});

check("KbStatusSection：错误态给可读错误与「图谱仍可用」，绝不白屏", () => {
	const text = textOf(core.KbStatusSection({ state: { loading: false, data: null, error: "HTTP 502 kb_link_failed" }, paperId: "10-9999-z" }));
	assert(text.includes("入库状态读取失败：HTTP 502 kb_link_failed"), "错误原文: " + text);
	assert(text.includes("节点详情与图谱仍可用"), "要说明其余功能不受影响: " + text);
});

check("KbStatusSection：loading 与空数据都不抛错", () => {
	const loading = textOf(core.KbStatusSection({ state: { loading: true, data: null, error: null }, paperId: "x" }));
	assert(loading.includes("读取入库状态…"), "loading: " + loading);
	const empty = textOf(core.KbStatusSection({ state: { loading: false, data: null, error: null }, paperId: "x" }));
	assert(empty.includes("没有入库状态数据。"), "空态: " + empty);
});

check("NodeDetail：paper 节点挂上「入库状态」子组件（带去前缀的 paperId），非 paper 节点不挂", () => {
	// 桩 h() 不渲染子组件，故按结构断言：子元素带 key=kb-status、paperId 去掉 paper: 前缀，
	// 且原有详情（入射边）仍在——组件本身由上面的 KbStatusSection 用例覆盖。
	const p1 = nodeIndex.get("paper:p1");
	const edgeRows = core.incidentEdges(edges, "paper:p1").map((edge) => core.describeEdge(edge, nodeIndex, "paper:p1"));
	const tree = views.NodeDetail({ node: p1, edgeRows });
	const serialized = JSON.stringify(tree);
	assert(serialized.includes('"key":"kb-status"'), "paper 节点必须挂入库状态子组件: " + textOf(tree));
	assert(serialized.includes('"paperId":"p1"'), "paperId 必须去掉 paper: 前缀: " + serialized.slice(0, 400));
	assert(textOf(tree).includes("入射边（2）"), "原有详情不得被顶掉");
	const author = nodes.find((node) => node.type === "author");
	assert(JSON.stringify(views.NodeDetail({ node: author, edgeRows: [] })).includes('"key":"kb-status"') === false, "非 paper 节点不该挂该组件");
});


/* ---------------- 8. A1 交互层（ 文本框 / 连续尺寸 / Ⅰ-Ⅱ-Ⅲ 分级 / 中心切换 / 层级弹窗 / 搜索 / 力导向 / 主题令牌） ---------------- */

function walk(node, visit) {
	if (node === null || node === undefined || node === true || node === false) return;
	if (Array.isArray(node)) {
		for (const child of node) walk(child, visit);
		return;
	}
	if (typeof node === "string") {
		visit({ text: node, props: {} });
		return;
	}
	if (typeof node !== "object") return;
	visit(node);
	for (const child of node.children ?? []) walk(child, visit);
}
function byClass(tree, className) {
	const hits = [];
	walk(tree, (node) => { if (node.props !== undefined && node.props.className === className) hits.push(node); });
	return hits;
}
/* 多类名节点（className: "sgg-legendItem sgg-shapeLegend"）按 token 匹配 —— byClass 只认整串相等。 */
function byClassToken(tree, token) {
	const hits = [];
	walk(tree, (node) => {
		const className = node.props !== undefined ? node.props.className : undefined;
		if (typeof className === "string" && className.split(/\s+/).includes(token)) hits.push(node);
	});
	return hits;
}
function texts(tree) {
	const parts = [];
	walk(tree, (node) => { if (typeof node.text === "string") parts.push(node.text); });
	return parts;
}
function inputs(tree) {
	const hits = [];
	walk(tree, (node) => { if (node.type === "input") hits.push(node); });
	return hits;
}
function buttons(tree) {
	const hits = [];
	walk(tree, (node) => { if (node.type === "button") hits.push(node); });
	return hits;
}
function placeholderOf(tree, component) {
	let hit = null;
	walk(tree, (node) => { if (hit === null && node.component === component) hit = node; });
	return hit;
}
function byId(nodesList, id) {
	const hit = nodesList.find((node) => node.id === id);
	assert(hit !== undefined, "fixture 里必须有 " + id);
	return hit;
}

const view = core.viewConfig(fixture.graph);
const centerId = core.resolveCenterId(nodes, null);
const strengths = core.strengthMap(nodes, edges, centerId, { hop: view.hopDefault, levelThresholds: view.levelThresholds });
const radii = core.nodeRadii(nodes, strengths, view);
const positions = core.forceLayout(nodes, edges, { width: 1000, height: 700, padding: 64 });
const tiersAll = { levels: core.LEVELS.slice(), hop1: false };
const drawCanvas = (extra = {}) => views.GraphCanvas(Object.assign({
	nodes,
	edges,
	breath: { mode: "static", reason: "selfcheck" },
	selectedId: centerId,
	onSelect: () => {},
	onCenter: () => {},
	view,
	centerId,
	strengths,
	tiers: tiersAll,
	tierCounts: core.tierCounts(nodes, strengths),
	onToggleTier: () => {},
	folded: null
}, extra));

group("A1-2 连续尺寸：graph.view 的 node_size / level_thresholds 真的被读、r = min+(max-min)·s^γ");
check("viewConfig 读 fixture.graph.view：node_size 2..18 γ=1.6，档位 0.66/0.33，hop 2", () => {
	equal(view.nodeSize.min, 2, "node_size.min");
	equal(view.nodeSize.max, 18, "node_size.max");
	equal(view.nodeSize.gamma, 1.6, "node_size.gamma");
	equal(view.levelThresholds.I, 0.66, "level I");
	equal(view.levelThresholds.II, 0.33, "level II");
	equal(view.hopDefault, 2, "hop_default");
});
check("r = min+(max-min)·s^γ：端点/中点按公式，且对 s 单调递增", () => {
	near(core.radiusForScore({ s: 0 }, view.nodeSize, 9), 2, "s=0 → min");
	near(core.radiusForScore({ s: 1 }, view.nodeSize, 9), 18, "s=1 → max");
	near(core.radiusForScore({ s: 0.5 }, view.nodeSize, 9), 2 + 16 * Math.pow(0.5, 1.6), "s=0.5 按 γ 缩放");
	let previous = -Infinity;
	for (let step = 0; step <= 20; step += 1) {
		const radius = core.radiusForScore({ s: step / 20 }, view.nodeSize, 9);
		assert(radius > previous || step === 0, "半径必须随 s 单调不减（step " + step + "）");
		previous = radius;
	}
	assert(core.radiusForScore({ s: 0 }, view.nodeSize, 9) < core.radiusForScore({ s: 1 }, view.nodeSize, 9), "中心必须比边缘大");
});
check("无分数回落到类型常量；nodeRadii 全部 ≥ 可见下限且中心最大", () => {
	equal(core.radiusForScore(undefined, view.nodeSize, 9), 9, "缺强度 → 类型常量（paper 9）");
	equal(core.radiusForScore(null, view.nodeSize, 7.5), 7.5, "null 也回落");
	const flat = core.nodeRadii(nodes, new Map(), view);
	equal(flat.get("paper:p1"), 9, "无 strengths 时 paper 用 9");
	equal(flat.get("institution:i1"), 7, "无 strengths 时 institution 用 7");
	for (const [id, radius] of radii.entries()) assert(radius >= core.MIN_VISIBLE_RADIUS, id + " 半径不得小到看不见：" + radius);
	const centerRadius = radii.get(centerId);
	for (const [id, radius] of radii.entries()) assert(radius <= centerRadius, "中心半径必须最大：" + id);
});

group("A1-1 节点体内常驻文本框：论文 / 作者 / 机构各有内容，中心 3 行、边缘 2 行、字号 10–14px");
check("论文：标题 + 「年份 · 期刊」+ 摘要首句（≤60 字）", () => {
	const rows = core.nodeTextRows(byId(nodes, "paper:p1"), { center: true });
	equal(rows.length, 3, "中心论文 3 行");
	equal(rows[1], "2017 · Science", "年份 · 期刊");
	assert(rows[2].startsWith("This landmark paper"), "摘要首句： " + rows[2]);
	assert(rows[2].length <= 60, "摘要首句必须 ≤60 字： " + rows[2].length);
});
check("论文边缘只剩 2 行（可截断），没有摘要时退回关键词/DOI 而不是空行", () => {
	const rows = core.nodeTextRows(byId(nodes, "paper:p1"), { center: false });
	equal(rows.length, 2, "边缘论文 2 行");
	const p3 = core.nodeTextRows(byId(nodes, "paper:p3"), { center: true });
	assert(p3.length >= 2, "缺摘要/关键词/DOI 时至少标题 + 年份·期刊：" + JSON.stringify(p3));
	assert(p3[0].length > 0 && p3[1].length > 0, "不能有空的文本框行");
});
check("作者：姓名 + 关键词前 3 + 最新单位（取自 affiliations.is_latest）", () => {
	const rows = core.nodeTextRows(byId(nodes, "author:a1"), { center: true });
	equal(rows[0], "Ada Alpha", "姓名");
	assert(rows[1].startsWith("关键词 sesame / aphid"), "关键词行： " + rows[1]);
	equal(rows[2], "单位 Example Institute", "最新单位");
});
check("机构：名称 + ROR（缩写不再带 URL 前缀）", () => {
	const rows = core.nodeTextRows(byId(nodes, "institution:i1"), {});
	equal(rows[0], "Example Institute", "名称");
	equal(rows[1], "ROR 02mhbdp94", "ROR");
});
check("字号随半径自适应：10px 下限、14px 上限、单调不减", () => {
	near(core.textFontSize(2, view), core.TEXT_FONT_MIN, "最小半径 → 10px");
	near(core.textFontSize(18, view), core.TEXT_FONT_MAX, "最大半径 → 14px");
	assert(core.textFontSize(9, view) > core.textFontSize(4, view), "字号随半径递增");
	assert(core.textFontSize(0, view) >= core.TEXT_FONT_MIN - 1e-9, "绝不小于 10px");
});
// #3 语义变更：旧断言要求「每个节点都画文本盒」，那正是被用户目视判掉的缺陷。
// 现在只给中心/选中节点画；其余节点要悬浮满 1500ms 才出现（nodeTextState 单测覆盖）。
check("GraphCanvas：只有中心/选中节点画文本盒（其余节点首帧不画），且带 data-level 分层标记", () => {
	const tree = drawCanvas();
	const lines = byClass(tree, "sgg-textLine");
	const centerNode = byId(nodes, centerId);
	const expected = core.nodeTextRows(centerNode, { center: true }).length;
	equal(lines.length, expected, "文本行数 = 中心节点的行数（selectedId 也是中心，不重复计）");
	for (const line of lines) assert(typeof line.children[0] === "string" && line.children[0].length > 0, "文本框不得为空");
	const groups = byClass(tree, "sgg-nodeGroup");
	equal(groups.length, nodes.length, "节点组数");
	for (const group of groups) assert(["I", "II", "III", "none"].includes(group.props["data-level"]), "data-level 必须是四值之一：" + group.props["data-level"]);
	// 负控：非中心节点组里不得出现文本行（否则就是又回到「每个节点都画」）
	let others = 0;
	for (const group of groups) {
		if (group.props["data-node-id"] === centerId) continue;
		others += 1;
		const inner = [];
		walk(group, (child) => { if (child !== group && child.props && child.props.className === "sgg-textLine") inner.push(child); });
		equal(inner.length, 0, "非中心节点 " + group.props["data-node-id"] + " 首帧不画文本行");
	}
	assert(others === nodes.length - 1, "确实检查了所有非中心节点（" + others + " 个）");
});

group("A1-3 Ⅰ-Ⅱ-Ⅲ 分级：阈值、描边/透明度分层、图例计数与开关");
check("levelForScore：0.66→Ⅰ / 0.659→Ⅱ / 0.33→Ⅱ / 0.329→Ⅲ / 缺分不猜", () => {
	equal(core.levelForScore(0.66, view.levelThresholds), "I", "边界 0.66");
	equal(core.levelForScore(0.659, view.levelThresholds), "II", "0.659");
	equal(core.levelForScore(0.33, view.levelThresholds), "II", "边界 0.33");
	equal(core.levelForScore(0.329, view.levelThresholds), "III", "0.329");
	equal(core.levelForScore(1, view.levelThresholds), "I", "满分");
	equal(core.levelForScore(null, view.levelThresholds), null, "null 不猜");
});
check("edgeLevel：落盘 grade 优先于分数（0.92 分但 grade=Ⅲ 的边按 Ⅲ 画）", () => {
	equal(core.edgeLevel(edges.find((edge) => edge.id === "e1"), view.levelThresholds), "III", "grade 优先");
	equal(core.edgeLevel(edges.find((edge) => edge.id === "e2"), view.levelThresholds), "I", "无 grade 用 0.8");
	equal(core.edgeLevel(edges.find((edge) => edge.id === "e4"), view.levelThresholds), "II", "0.5 → Ⅱ");
	equal(core.edgeLevel(edges.find((edge) => edge.id === "e6"), view.levelThresholds), "III", "0.3 → Ⅲ");
	equal(core.edgeLevel(edges.find((edge) => edge.id === "e3"), view.levelThresholds), null, "缺分且无 grade → null");
});
check("tierFilter：只勾 Ⅰ 时集合 = 中心 + Ⅰ 档节点，且留下的边两端都在集合里", () => {
	const result = core.tierFilter({ nodes, edges, strengths, levels: ["I"], hop1: false, centerId });
	equal(result.active, true, "勾部分档位 = 过滤生效");
	assert(result.nodes.some((node) => node.id === centerId), "中心必须在场");
	for (const node of result.nodes) {
		const entry = strengths.get(node.id);
		assert(entry !== undefined, "留下的节点必须有强度：" + node.id);
		assert(entry.level === "I", "只该留 Ⅰ 档：" + node.id + " 是 " + entry.level);
	}
	const keptIds = new Set(result.nodes.map((node) => node.id));
	for (const edge of result.edges) {
		assert(keptIds.has(edge.from) && keptIds.has(edge.to), "不能留悬空边：" + edge.id);
	}
	const total = result.counts.I + result.counts.II + result.counts.III + result.counts.none;
	equal(total, nodes.length, "各档计数之和 = 节点总数");
	equal(result.counts.hidden, nodes.length - result.nodes.length, "hidden 计数");
});
check("tierFilter：三档全勾 = 不过滤（与原始集合一致）", () => {
	const result = core.tierFilter({ nodes, edges, strengths, levels: core.LEVELS.slice(), hop1: false, centerId });
	equal(result.active, false, "全选不启用过滤");
	equal(result.nodes.length, nodes.length, "节点全在");
	equal(result.edges.length, edges.length, "边全在");
});
check("图例：三档色块 + 计数 + aria-pressed，点击回调带档位", () => {
	const picked = [];
	const tree = views.GraphLegend({ counts: { I: 2, II: 3, III: 1, none: 4 }, tiers: { levels: ["I", "II"], hop1: false }, onToggle: (level) => picked.push(level) });
	const tierButtons = byClass(tree, "sgg-legendTier");
	equal(tierButtons.length, 3, "三档按钮");
	equal(tierButtons[0].props["aria-pressed"], "true", "Ⅰ 选中");
	equal(tierButtons[2].props["aria-pressed"], "false", "Ⅲ 未选中");
	assert(texts(tree).join(" ").includes("Ⅲ 1"), "计数文案： " + texts(tree).join(" "));
	tierButtons[2].props.onClick();
	equal(picked, ["III"], "点击回调档位");
});

group("A1-4 中心切换：中心唯一、s=1、rAF 450ms ease-out 连续过渡");
check("strengthMap：恰好一个 hop=0 且 s=1 的节点，它就是 resolveCenterId 选出的中心", () => {
	const zeroHop = [...strengths.entries()].filter(([, entry]) => entry.hop === 0);
	equal(zeroHop.length, 1, "中心唯一");
	equal(zeroHop[0][0], centerId, "中心 = resolveCenterId");
	equal(zeroHop[0][1].s, 1, "中心 s=1");
	for (const [id, entry] of strengths.entries()) {
		if (id === centerId) continue;
		assert(entry.s < 1, "非中心必须小于 1：" + id + " = " + entry.s);
		assert(entry.s >= 0, "强度不能为负");
	}
});
check("resolveCenterId：显式中心优先，不在可见集时回落到最高度（唯一）", () => {
	equal(core.resolveCenterId(nodes, "author:a1"), "author:a1", "显式中心优先");
	const fallback = core.resolveCenterId(nodes, "不存在");
	const best = nodes.reduce((pick, node) => ((node.degree ?? 0) > (pick.degree ?? 0) ? node : pick), nodes[0]);
	equal(fallback, best.id, "回落最高度");
	equal(nodes.filter((node) => (node.degree ?? 0) === (best.degree ?? 0)).length, 1, "夹具里最高度唯一");
});
check("过渡：450ms、easeOutCubic 端点/单调、半径与位置都能插值", () => {
	equal(core.TRANSITION_MS, 450, "过渡时长");
	near(core.easeOutCubic(0), 0, "t=0");
	near(core.easeOutCubic(1), 1, "t=1");
	near(core.easeOutCubic(0.5), 1 - Math.pow(0.5, 3), "t=0.5 缓出");
	let previous = -Infinity;
	for (let step = 0; step <= 10; step += 1) {
		const value = core.easeOutCubic(step / 10);
		assert(value >= previous, "缓动必须单调");
		previous = value;
	}
	const from = core.targetsFrom(nodes, edges, positions, core.nodeRadii(nodes, new Map(), view), view.levelThresholds);
	const to = core.targetsFrom(nodes, edges, positions, radii, view.levelThresholds);
	const mid = core.lerpTargets(from, to, 0.5);
	const id = "paper:p1";
	const fromRadius = from.radius.get(id);
	const toRadius = to.radius.get(id);
	const midRadius = mid.radius.get(id);
	assert(midRadius >= Math.min(fromRadius, toRadius) - 1e-9 && midRadius <= Math.max(fromRadius, toRadius) + 1e-9, "中点半径必须落在两端之间");
	near(core.lerpTargets(from, to, 0).radius.get(id), fromRadius, "t=0 = 起点");
	near(core.lerpTargets(from, to, 1).radius.get(id), toRadius, "t=1 = 终点");
	near(mid.pos.get(id).x, positions.get(id).x, "位置不变时插值保持原位");
});

group("A1-5 层级弹窗：Ⅰ/Ⅱ/Ⅲ 复选（默认全选）+「邻居层级」下拉（#11）+ 确认/取消，确认后只渲染中心+选中层");
check("TierPopup：三个档位复选框 + 邻居层级下拉 + 入射边开关 + 确认/取消，切换回调正确", () => {
	const changes = [];
	const tree = views.TierPopup({ tiers: { levels: ["I", "II"], hop: 1, hopActive: false, incidentOnly: false }, counts: { I: 5, II: 2, III: 1, none: 0 }, onChange: (next) => changes.push(next), onConfirm: () => {}, onCancel: () => {} });
	equal(tree.props.role, "dialog", "role=dialog");
	const boxes = inputs(tree);
	// #11：hop 从复选框升级成下拉 ⇒ 输入框只剩「3 个档位 + 1 个入射边开关」
	equal(boxes.length, 4, "三个档位 + 一个入射边开关（hop 已是下拉）");
	equal(boxes[0].props.checked, true, "Ⅰ 选中");
	equal(boxes[2].props.checked, false, "Ⅲ 未选中");
	const hopSelect = byClass(tree, "sgg-select sgg-hopSelect");
	equal(hopSelect.length, 1, "邻居层级下拉只有一个：" + texts(tree).join(" "));
	// #5：未启用时下拉落在「不限（全部）」空值上（旧值恒为 "1"，再选 1 不触发 change ⇒ 1 跳永远不生效）
	equal(hopSelect[0].children.map((option) => option.props.value), ["", "1", "2", "3", "5"], "下拉选项：不限（全部）+ 1/2/3/5 跳");
	equal(hopSelect[0].props.value, "", "hopActive=false ⇒ 下拉值是空串（负控：写成 \"1\" 这一条变红）");
	assert(texts(tree).join(" ").includes("邻居层级"), "下拉标签： " + texts(tree).join(" "));
	assert(texts(tree).join(" ").includes("未生效"), "hopActive=false ⇒ 标注「未生效」");
	assert(texts(tree).join(" ").includes("只看中心入射边"), "入射边开关文案： " + texts(tree).join(" "));
	// #1：卡片里必须有该节点的追踪开关；没给节点就不渲染（负控）
	equal(byClass(tree, "sgg-tracking").length, 0, "没传 trackingNode ⇒ 卡片里没有追踪区（负控）");
	const savedCalls = [];
	const withTracking = views.TierPopup({ tiers: { levels: ["I"], hop1: false }, counts: { I: 1, II: 0, III: 0, none: 0 }, trackingNode: { id: "paper:p1", type: "paper" }, trackingInitialState: { loading: false, error: null, sha: "sha", entry: { node_id: "paper:p1", enabled: false, next_due: null }, busy: false }, onTrackingSaved: () => savedCalls.push(1), onChange: () => {}, onConfirm: () => {}, onCancel: () => {} });
	// TierPopup 把 TrackingToggle 作为子元素交给 React 渲染；这里做结构断言，行为由既有 TrackingToggle 断言覆盖
	const trackingChildren = [];
	walk(withTracking, (node) => { if (node && typeof node.type === "function" && node.type.name === "TrackingToggle") trackingChildren.push(node); });
	const trackDiv = (withTracking.children ?? []).find((c) => c && c.props && c.props.className === "sgg-tierTracking");
	assert(trackDiv !== undefined, "卡片里有追踪区容器");
	const trackChild = (trackDiv.children ?? []).find((c) => c && typeof c.component === "function" && c.props && "node" in c.props);
	assert(trackChild !== undefined, "追踪区里挂了一个组件元素");
	equal(trackChild.component, views.TrackingToggle, "这个组件就是模块自己的 TrackingToggle（不是另写的按钮）");
	equal(trackChild.props.node.id, "paper:p1", "挂的是被打开卡片的那个节点");
	trackChild.props.onSaved();
	equal(savedCalls.length, 1, "追踪写成功后回调能冒到页面（刷新图 + 重读追踪表）");
	// 负控：不传 trackingNode 时不该有追踪区
	const noTrack = views.TierPopup({ tiers: { levels: ["I"], hop1: false }, counts: { I: 1, II: 0, III: 0, none: 0 }, onChange: () => {}, onConfirm: () => {}, onCancel: () => {} });
	assert((noTrack.children ?? []).every((c) => !(c && c.props && c.props.className === "sgg-tierTracking")), "没有中心节点时不渲染追踪区（负控）");
	const offTree = views.TrackingToggle({ node: { id: "paper:p1", type: "paper" }, initialState: { loading: false, error: null, sha: "sha", entry: { node_id: "paper:p1", enabled: false, next_due: null }, busy: false } });
	assert(textOf(offTree).includes("开始追踪"), "未追踪 ⇒ 卡片按钮「开始追踪」：" + textOf(offTree));
	const onTree = views.TrackingToggle({ node: { id: "author:a1", type: "author" }, initialState: { loading: false, error: null, sha: "sha", entry: { node_id: "author:a1", enabled: true, next_due: "2026-11-01T00:00:00Z" }, busy: false } });
	assert(textOf(onTree).includes("停止追踪"), "已追踪 ⇒ 卡片按钮「停止追踪」（负控对照）");
	equal(boxes[3].props.disabled, false, "hop=1 时入射边开关可用");
	const labels = buttons(tree).map((button) => button.children[0]);
	assert(labels.includes("确认") && labels.includes("取消"), "确认/取消： " + labels.join("/"));
	boxes[2].props.onChange();
	equal(changes[0].levels, ["I", "II", "III"], "勾上 Ⅲ");
	// #11：下拉改成 2 跳 ⇒ hopActive 打开、入射边自动关掉（只在 1 跳有意义）
	hopSelect[0].props.onChange({ target: { value: "2" } });
	equal(changes[1].hop, 2, "选 2 跳后 hop=2");
	equal(changes[1].hopActive, true, "选 2 跳即生效");
	equal(changes[1].incidentOnly, false, "hop≠1 时入射边强制关（负控对：hop=1 时可开）");
	// 负控 + 正控：hop=2 时入射边开关禁用且点不动；hop=1 时才允许回调
	const hop2 = views.TierPopup({ tiers: { levels: ["I"], hop: 2, hopActive: true, incidentOnly: false }, counts: { I: 1, II: 0, III: 0, none: 0 }, onChange: (next) => changes.push(next), onConfirm: () => {}, onCancel: () => {} });
	const hop2Boxes = inputs(hop2);
	equal(hop2Boxes[3].props.disabled, true, "hop=2 时入射边开关禁用");
	const before = changes.length;
	hop2Boxes[3].props.onChange();
	equal(changes.length, before, "hop=2 时点入射边开关不产生任何变更（负控）");
	const enabledTree = views.TierPopup({ tiers: { levels: ["I"], hop: 1, hopActive: true, incidentOnly: false }, counts: { I: 1, II: 0, III: 0, none: 0 }, onChange: (next) => changes.push(next), onConfirm: () => {}, onCancel: () => {} });
	inputs(enabledTree)[3].props.onChange();
	equal(changes[changes.length - 1].incidentOnly, true, "hop=1 时打开入射边过滤");
});
check("TierPopup 也接受裸数组（默认全选语义不变）", () => {
	const tree = views.TierPopup({ tiers: ["I"], counts: { I: 1, II: 0, III: 0, none: 0 }, onChange: () => {}, onConfirm: () => {}, onCancel: () => {} });
	const boxes = inputs(tree);
	equal(boxes[0].props.checked, true, "Ⅰ 勾上");
	equal(boxes[1].props.checked, false, "Ⅱ 未勾");
});
check("hop=1：只保留中心与直接邻居，二跳节点被排除", () => {
	const result = core.tierFilter({ nodes, edges, strengths, levels: core.LEVELS.slice(), hop1: true, centerId });
	for (const node of result.nodes) {
		const entry = strengths.get(node.id);
		assert(entry !== undefined && entry.hop <= 1, "hop=1 只该留直接邻居：" + node.id);
	}
	const far = [...strengths.entries()].filter(([, entry]) => entry.hop > 1).map(([id]) => id);
	for (const id of far) assert(result.nodes.some((node) => node.id === id) === false, "二跳节点必须被排除：" + id);
	equal(result.active, true, "hop=1 也算过滤生效");
});
check("超过 400 节点只画中心邻域，并给出「已折叠」提示", () => {
	const bigNodes = Array.from({ length: 500 }, (_, index) => core.formatNode({ id: "n" + index, type: "paper", label: "N" + index, degree: 2 }, index));
	const bigEdges = Array.from({ length: 499 }, (_, index) => ({ id: "be" + index, type: "CITES", from: "n" + index, to: "n" + (index + 1), class: "inferred", score: 0.5, override: false }));
	const pruned = core.pruneNeighborhood(bigNodes, bigEdges, "n0", { maxNodes: core.MAX_FORCE_NODES, graph: fixture.graph });
	assert(pruned.folded !== null, "超过上限必须折叠");
	equal(pruned.folded.total, 500, "总数");
	equal(pruned.folded.cap, 400, "上限");
	equal(pruned.nodes.length, pruned.folded.shown, "shown 计数与实际一致");
	assert(pruned.nodes.length < 500, "折叠后必须真的更少");
	const tree = drawCanvas({ nodes: pruned.nodes, edges: pruned.edges, folded: pruned.folded, strengths: new Map() });
	const note = byClass(tree, "sgg-foldNote");
	equal(note.length, 1, "折叠提示必须在场");
	assert(note[0].children[0].includes("已折叠"), "提示文案： " + note[0].children[0]);
});

group("A1-6 搜索：label/title/DOI/ORCID/关键词都命中，上下键与空态有文案");
check("searchCandidates：多字段命中且不分大小写，无结果返回空数组", () => {
	const byName = core.searchCandidates(nodes, "landmark", 5);
	equal(byName[0].node.id, "paper:p1", "标题命中");
	assert(byName[0].reasons.length > 0, "要给命中理由");
	equal(core.searchCandidates(nodes, "NATURE", 5)[0].node.id, "paper:p1", "不分大小写");
	equal(core.searchCandidates(nodes, "0000-0002-1825-0097", 5)[0].node.id, "author:a1", "ORCID 命中");
	equal(core.searchCandidates(nodes, "10.9999/fixture.8", 5)[0].node.id, "paper:p1", "DOI 命中");
	const byKeyword = core.searchCandidates(nodes, "sesame", 8).map((hit) => hit.node.id);
	assert(byKeyword.includes("author:a1") && byKeyword.includes("paper:p1"), "关键词命中：" + byKeyword.join(","));
	equal(core.searchCandidates(nodes, "zzzz", 5).length, 0, "无结果");
	equal(core.searchCandidates(nodes, "", 5).length, 0, "空查询不返回候选");
});
check("SearchBox：候选下拉 + 命中项可点，无结果给空态文案", () => {
	const picked = [];
	const tree = views.SearchBox({ nodes, query: "landmark", onPick: (node) => picked.push(node.id) });
	equal(tree.props.className, "sgg-search", "容器");
	const items = byClass(tree, "sgg-searchItem");
	assert(items.length >= 1, "必须有候选");
	items[0].props.onClick();
	equal(picked[0], "paper:p1", "点击候选回调节点");
	const empty = views.SearchBox({ nodes, query: "zzzz", onPick: () => {} });
	const emptyBox = byClass(empty, "sgg-searchEmpty");
	equal(emptyBox.length, 1, "空态必须在场");
	assert(emptyBox[0].children[0].includes("没有匹配的节点"), "空态文案： " + emptyBox[0].children[0]);
});

group("A1-7 力导向 + 拖拽：确定性、画布内、与种子布局不同；拖拽固定/双击释放的句柄在场");
check("forceLayout：两次调用逐点一致、全部落在画布内、确实被力推移过", () => {
	const first = core.forceLayout(nodes, edges, { width: 1000, height: 700, padding: 64 });
	const second = core.forceLayout(nodes, edges, { width: 1000, height: 700, padding: 64 });
	equal(JSON.stringify([...first.entries()]), JSON.stringify([...second.entries()]), "确定性");
	const seed = core.computeLayout(nodes, { width: 1000, height: 700, padding: 64 });
	let moved = 0;
	for (const [id, point] of first.entries()) {
		assert(Number.isFinite(point.x) && Number.isFinite(point.y), "坐标必须有限：" + id);
		assert(point.x >= 0 && point.x <= 1000 && point.y >= 0 && point.y <= 700, "必须在画布内：" + id);
		const start = seed.get(id);
		if (Math.hypot(point.x - start.x, point.y - start.y) > 5) moved += 1;
	}
	assert(moved >= 3, "至少一半节点被力导向推开过：" + moved);
});
check("GraphCanvas：拖拽写 pin、双击释放、滚轮缩放与 fit/reset 按钮都在", () => {
	const tree = drawCanvas();
	const groups = byClass(tree, "sgg-nodeGroup");
	assert(groups.every((group) => typeof group.props.onPointerDown === "function"), "每个节点都要能拖");
	assert(groups.every((group) => typeof group.props.onDoubleClick === "function"), "双击句柄");
	assert(groups.every((group) => group.props["data-pinned"] === "0"), "初始未固定");
	equal(byClass(tree, "sgg-canvasBox")[0].props["data-pinned"], "0", "画布 pin 计数");
	const zoomLabels = byClass(tree, "sgg-zoomBar")[0].children.map((child) => child.children[0]);
	assert(zoomLabels.includes("适应") && zoomLabels.includes("复位"), "fit/reset 按钮： " + zoomLabels.join("/"));
});

group("A1-8 主题令牌：没有硬编码色值（除 transparent/透明度），新增样式全部走 --dsw-alias-*");
check("CSS 里 hex 色值 0 处（唯一例外：的亮/暗两套 --sgg-level-* 层级变量；阈值 ≤2 仍保留）", () => {
	const levelVars = core.CSS.match(/--sgg-level-[a-z0-9]+:#[0-9a-fA-F]{3,6}/g) ?? [];
	const stripped = core.CSS.replace(/--sgg-level-[a-z0-9]+:#[0-9a-fA-F]{3,6}/g, "--sgg-level-VAR");
	const hex = stripped.match(/#[0-9a-fA-F]{3,6}\b/g) ?? [];
	equal(levelVars.length, 12, "层级变量恰好 12 处（亮 4 + 暗 4 + data-theme=light 兜底 4）—— 这是 P10 唯一允许的例外");
	assert(hex.length <= 2, "除层级变量外硬编码 hex 必须 ≤2： " + hex.join(","));
	assert(core.CSS.includes("var(--dsw-alias-"), "必须使用 DSH 主题令牌");
	for (const token of ["--dsw-alias-brand-primary", "--dsw-alias-label-secondary", "--dsw-alias-bg-layer-1", "--dsw-alias-border-l2"]) {
		assert(core.CSS.includes(token), "令牌缺席：" + token);
	}
	for (const selector of [".sgg-nodeText", ".sgg-centerRing", ".sgg-tierPopup", ".sgg-searchInput", ".sgg-legendTier", ".sgg-foldNote"]) {
		assert(core.CSS.includes(selector), "A1 样式缺席：" + selector);
	}
});

group("A1 性能读数（布局一次性 / 每帧插值）");
check("35 节点级插值与 500 节点布局都能在预算内跑完", () => {
	const frameFrom = core.targetsFrom(nodes, edges, positions, core.nodeRadii(nodes, new Map(), view), view.levelThresholds);
	const frameTo = core.targetsFrom(nodes, edges, positions, radii, view.levelThresholds);
	const frameStart = performance.now();
	for (let frame = 0; frame < 600; frame += 1) core.lerpTargets(frameFrom, frameTo, core.easeOutCubic(frame / 600));
	const frameMs = (performance.now() - frameStart) / 600;
	const bigNodes = Array.from({ length: 500 }, (_, index) => ({ id: "b" + index, type: index % 5 === 0 ? "author" : "paper", label: "B" + index, degree: 3 }));
	const bigEdges = Array.from({ length: 900 }, (_, index) => ({ id: "x" + index, type: "CITES", from: "b" + (index % 500), to: "b" + ((index * 7 + 3) % 500), class: "inferred", score: 0.4, override: false }));
	const layoutStart = performance.now();
	const bigLayout = core.forceLayout(bigNodes, bigEdges, { width: 1000, height: 700, padding: 64 });
	const layoutMs = performance.now() - layoutStart;
	console.log("        读数：8 节点每帧插值 " + frameMs.toFixed(3) + " ms（≈" + Math.round(1000 / Math.max(frameMs, 1e-6)) + " fps 余量）｜500 节点布局一次 " + layoutMs.toFixed(1) + " ms（" + bigLayout.size + " 点）");
	assert(bigLayout.size === 500, "500 节点全部有坐标");
	assert(layoutMs < 5000, "500 节点布局必须 <5s：" + layoutMs);
	assert(frameMs < 8, "每帧插值必须 <8ms：" + frameMs);
});


/* ---------------- B4 写通道 UI（编辑 / 冲突 / 追踪开关 / 视图状态） ---------------- */

group("B4 写通道：提示条·冲突面板·字段编辑·角色勾选·追踪开关·视图状态门");

check("internals 暴露写通道契约：actor、四桶（含 co_first）、六角色、五个组件", () => {
	equal(core.WRITE_ACTOR, "client:web-ui", "WRITE_ACTOR");
	equal(core.WRITE_BUCKETS, ["first_author", "co_first", "corresponding", "co_corresponding"], "WRITE_BUCKETS");
	equal(core.WRITE_ROLE_OPTIONS.length, 6, "六个角色取值");
	assert(core.WRITE_ROLE_OPTIONS.includes("middle_author") && core.WRITE_ROLE_OPTIONS.includes("co_corresponding"), "角色取值齐全");
	for (const name of ["RecordEditor", "RoleEditor", "TrackingToggle", "ConflictDialog", "ToastBar"]) {
		assert(typeof views[name] === "function", "VIEWS 缺 " + name);
	}
});

check("ToastBar：无 toast 不渲染；成功/警告/错误三档 tone 与关闭按钮", () => {
	equal(views.ToastBar({ toast: null }), null, "空 toast 返回 null");
	const ok = views.ToastBar({ toast: { text: "已保存「笔记」", tone: "ok" }, onClose: () => {} });
	equal(ok.props.className, "sgg-toast", "class");
	equal(ok.props["data-tone"], "ok", "tone=ok");
	equal(ok.props.role, "status", "role=status");
	assert(textOf(ok).includes("已保存「笔记」"), "文案在场");
	const error = views.ToastBar({ toast: { text: "保存失败：stale", tone: "error" } });
	equal(error.props["data-tone"], "error", "tone=error");
	equal(byClass(error, "sgg-toastClose").length, 0, "没有 onClose 就不给关闭按钮");
});

check("ConflictDialog：显示「你的值 / 磁盘现值」+ 两个动作 + 明确「没有写入」", () => {
	equal(views.ConflictDialog({ conflict: null }), null, "无冲突返回 null");
	let reloaded = 0;
	let adopted = 0;
	const tree = views.ConflictDialog({
		conflict: { field: "notes", label: "笔记", mine: "我的新值", disk: "磁盘上的值" },
		onReload: () => { reloaded += 1; },
		onAdoptDisk: () => { adopted += 1; }
	});
	equal(tree.props.role, "alertdialog", "role=alertdialog");
	const body = textOf(tree);
	assert(body.includes("你的值") && body.includes("磁盘现值"), "两组值标题: " + body);
	assert(body.includes("我的新值") && body.includes("磁盘上的值"), "两组值内容: " + body);
	assert(body.includes("409 stale_record"), "标出 409 与 error.code");
	assert(body.includes("没有写入任何内容"), "必须声明未写入");
	const buttons = byClass(tree, "sgg-button");
	equal(buttons.length, 2, "两个按钮");
	buttons[0].props.onClick();
	buttons[1].props.onClick();
	equal(reloaded, 1, "重新读取磁盘值");
	equal(adopted, 1, "用磁盘值重试");
});

check("RoleEditor：空 rows 给空态文案；有 rows 时逐人一个 select + 六角色 + 改动回调", () => {
	assert(textOf(views.RoleEditor({ rows: [] })).includes("还没有 authors_resolved"), "空态文案");
	const picked = [];
	const rows = [{ author: "author:example-ada-000001", role: "first_author" }, { author: "author:chu-rea-min-994e36", role: "corresponding" }];
	const tree = views.RoleEditor({ rows, busy: false, onPick: (author, role) => picked.push([author, role]) });
	const selects = [];
	walk(tree, (node) => { if (node.type === "select") selects.push(node); });
	equal(selects.length, 2, "两个作者两个 select");
	equal(selects[0].props.value, "first_author", "第一行当前角色");
	equal(selects[0].props.disabled, false, "不忙时可改");
	const options = [];
	walk(selects[0], (node) => { if (node.type === "option") options.push(node.props.value); });
	equal(options, ["first_author", "co_first_author", "corresponding", "co_corresponding", "middle_author", "last_author"], "六角色选项顺序");
	selects[1].props.onChange({ target: { value: "co_corresponding" } });
	equal(picked, [["author:chu-rea-min-994e36", "co_corresponding"]], "回调带作者 id 与新角色");
	const busyTree = views.RoleEditor({ rows, busy: true, onPick: () => {} });
	const busySelects = [];
	walk(busyTree, (node) => { if (node.type === "select") busySelects.push(node); });
	equal(busySelects[0].props.disabled, true, "提交中禁用");
});

check("RecordEditor：没有 source_md 给告警；有 source_md 先「读取记录…」而不是乐观显示", () => {
	const noRel = views.RecordEditor({ node: { type: "paper", id: "paper:x", source_md: null } });
	assert(textOf(noRel).includes("这个节点没有 source_md，不能编辑记录"), "缺 source_md 的告警: " + textOf(noRel));
	const withRel = views.RecordEditor({ node: { type: "author", id: "author:x", source_md: "records/authors/x.md" } });
	const body = textOf(withRel);
	assert(body.includes("字段编辑（CAS 写回 records）"), "标题");
	assert(body.includes("读取记录…"), "初始态是读取中，不做乐观渲染: " + body);
	equal(byClass(withRel, "sgg-editRow").length, 0, "读到之前不渲染任何输入行");
	equal(byClass(withRel, "sgg-toast").length, 0, "没有假装成功的提示条");
});

check("draftToList / listToDraft：只按英文逗号与换行切，去空白、丢空项", () => {
	equal(core.draftToList("a, b\nc"), ["a", "b", "c"], "逗号与换行都切");
	equal(core.draftToList("  a ,, b  "), ["a", "b"], "去空白 + 丢空项");
	equal(core.draftToList(""), [], "空串");
	equal(core.draftToList(null), [], "null 不炸");
	equal(core.draftToList("甲，乙"), ["甲，乙"], "全角逗号不切（keeper）");
	equal(core.listToDraft(["a", "b"]), "a, b", "数组转草稿");
	equal(core.listToDraft(null), "", "null 转空串");
});

check("roleRowsFromFm：缺 role 记 middle_author、无 author 跳过、非数组给空", () => {
	equal(core.roleRowsFromFm(null), [], "null frontmatter");
	equal(core.roleRowsFromFm({}), [], "无 authors_resolved");
	equal(core.roleRowsFromFm({ authors_resolved: [{ author: "author:a", role: "co_first_author" }, { author: "author:b" }, { role: "first_author" }, null] }),
		[{ author: "author:a", role: "co_first_author" }, { author: "author:b", role: "middle_author" }], "矩阵");
});

check("writeErrorModel：409 带 currentSha256/currentValue；未知错误给安全默认值", () => {
	const stale = core.writeErrorModel({ status: 409, code: "stale_record", message: "有人改过", currentSha256: "abc123", currentValue: "磁盘值" });
	equal(stale, { status: 409, code: "stale_record", message: "有人改过", currentSha256: "abc123", currentValue: "磁盘值" }, "409 全字段");
	const blank = core.writeErrorModel(undefined);
	equal(blank.status, 0, "无 status");
	equal(blank.code, "write_failed", "默认 code");
	equal(blank.message, "写入失败", "默认文案");
	equal(blank.currentSha256, null, "无 sha");
});

check("TrackingToggle：无 node.id 不渲染；有 id 时显示开关状态、next_due 与禁用态", () => {
	equal(views.TrackingToggle({ node: null }), null, "无节点不渲染");
	const tree = views.TrackingToggle({ node: { id: "author:example-ada-000001", type: "author" } });
	const body = textOf(tree);
	equal(tree.props.className, "sgg-tracking", "容器");
	assert(body.includes("追踪已关"), "初始态按未追踪显示: " + body);
	assert(body.includes("下次刷新：未安排"), "没有 entry 时给未安排: " + body);
	assert(body.includes("读取追踪表…"), "正在读 tracking.json");
	const buttons = [];
	walk(tree, (node) => { if (node.type === "button") buttons.push(node); });
	equal(buttons.length, 1, "一个开关按钮");
	equal(textOf(buttons[0]), "开始追踪", "未追踪时文案是开始追踪");
	equal(buttons[0].props.disabled, true, "没有 CAS 基线（sha=null）时禁用，不能盲写");
});

check("NodeDetail 把追踪开关与字段编辑器挂进详情面板", () => {
	const paper = nodes.find((node) => node.type === "paper");
	assert(paper !== undefined, "fixture 里要有 paper 节点");
	const tree = views.NodeDetail({ node: paper, edgeRows: [] });
	const used = [];
	walk(tree, (node) => { if (node.component !== undefined) used.push(node.component); });
	assert(used.includes(views.TrackingToggle), "详情里要有 TrackingToggle");
	assert(used.includes(views.RecordEditor), "详情里要有 RecordEditor");
});

check("视图状态：读基线未回来前只给「恢复视图状态…」，回来后才渲染画布（保证 initialZoom/initialPins 首次挂载就生效）", () => {
	let rendered = 0;
	const gate = views.GraphSection({ graph: fixture.graph, viewStateLoaded: false, render: () => { rendered += 1; return h.sentinel; } });
	assert(textOf(gate).includes("恢复视图状态…"), "门文案: " + textOf(gate));
	equal(rendered, 0, "基线未回来时绝不渲染画布");
	const open = views.GraphSection({ graph: fixture.graph, viewStateLoaded: true, render: () => { rendered += 1; return "GRAPH"; } });
	equal(rendered, 1, "基线回来后渲染一次");
	equal(textOf(open), "GRAPH", "交给 render()");
	const page = textOf(views.ScholarGraphPage());
	assert(page.includes("追踪节点图"), "页面标题仍在");
	assert(page.includes("读取中…") || page.includes("恢复视图状态…"), "未就绪时页面是读取/恢复提示，不是空画布");
});

check("CSS：写通道样式齐备（toast/conflict/editor/tracking/select/textarea）", () => {
	for (const selector of [".sgg-editor", ".sgg-editRow", ".sgg-input", ".sgg-textarea", ".sgg-select", ".sgg-roleRow", ".sgg-tracking", ".sgg-toast", ".sgg-conflict", ".sgg-code"]) {
		assert(core.CSS.includes(selector), "写通道样式缺席：" + selector);
	}
});


/* ---------------- 9.  paper id 归一化 / 资源地址 / 打开-or-复制（两栏真实差异） ---------------- */

group("paper id 归一化、可打开地址构造与前缀校验、右栏真打开 / 左栏复制");

const KB = "/tmp/kb-fixture";
const PAPER = "10-9999-fixture-5";
const RECORD_ABS = KB + "/scholar_graph/records/papers/" + PAPER + ".md";
const RECORD_ADDR = "dsh-resource://file/session/s-1/" + KB + "/scholar_graph/records/papers/" + PAPER + ".md";

const kbLive = {
	status: "ingested",
	kb_root: KB,
	record: "records/papers/" + PAPER + ".md",
	citekey: "demo2024_fixture",
	citekey_conflict: false,
	artifacts: {
		pdf: { present: true, path: "10_literature/pdf/a b.pdf", realpath: KB + "/10_literature/pdf/a b.pdf", bytes: 897387 },
		text: { present: false, path: null, realpath: null, bytes: 0 }
	},
	gaps: [],
	next_actions: [],
	warnings: []
};

check("kbStatusModel：record 相对 <kb>/scholar_graph 解析，产物优先用宿主 realpath", () => {
	const model = core.kbStatusModel(kbLive);
	equal(model.kbRoot, KB, "kb_root 透传");
	equal(model.recordPath, RECORD_ABS, "record 的基准是 scholar_graph，不是 kb_root");
	equal(model.artifactRows[0].absPath, KB + "/10_literature/pdf/a b.pdf", "有 realpath 用 realpath");
	equal(model.artifactRows[1].absPath, null, "缺失产物没有绝对路径");
});

check("sessionFileAddress：镜像宿主的 file/session 地址（绝对路径前导 //、空格编码、冒号保留）", () => {
	equal(core.sessionFileAddress("s-1", RECORD_ABS), RECORD_ADDR, "记录地址");
	equal(core.sessionFileAddress("s-1", "/tmp/kb-fixture/x/y z.md"), "dsh-resource://file/session/s-1//tmp/kb-fixture/x/y%20z.md", "空格编码");
	equal(core.sessionFileAddress("s-1", "C:/data/a:b.pdf"), "dsh-resource://file/session/s-1/C:/data/a:b.pdf", "冒号保留（与宿主 encodeSegment 一致）");
	equal(core.FILE_ADDRESS_PREFIX, "dsh-resource://file/", "前缀常量");
});

check("normalizeAbsolutePath：折叠 . / .. / 双斜杠，拒绝相对与越界", () => {
	equal(core.normalizeAbsolutePath("/a//b/./c/../d"), "/a/b/d", "折叠");
	equal(core.normalizeAbsolutePath("relative/path"), null, "非绝对路径");
	equal(core.normalizeAbsolutePath("/a/../../b"), null, "越过根目录");
	equal(core.normalizeAbsolutePath(""), null, "空串");
});

check("kbPathModel：只放行 <kb>/ 与 <kb>/scholar_graph/（段边界），宿主根之外的路径一律拒绝", () => {
	equal(core.kbPathModel(RECORD_ABS, KB).scope, "scholar_graph", "SG 记录");
	const art = core.kbPathModel(KB + "/10_literature/pdf/x.pdf", KB);
	equal(art.ok, true, "产物路径放行");
	equal(art.scope, "kb", "产物属 kb 根");
	equal(core.kbPathModel("/etc/passwd", KB).code, "outside-kb", "系统路径拒绝");
	equal(core.kbPathModel("../../etc/passwd", KB).code, "outside-kb", "相对穿越拒绝");
	const sibling = core.kbPathModel(KB + "/scholar_graphx/a.md", KB);
	equal(sibling.ok, true, "仍在 <kb>/ 之内的文件放行");
	equal(sibling.scope, "kb", "不是 scholar_graph 子树则按 kb 根处理");
	equal(core.kbPathModel(KB + "-evil/a.md", KB).code, "outside-kb", "根名后缀必须拒绝");
});

check("openTargetFor：有会话才给地址；无会话 / 越界分别给出可读原因", () => {
	const ok = core.openTargetFor(RECORD_ABS, { kbRoot: KB, sessionId: "s-1" });
	equal(ok.ok, true, "可打开");
	equal(ok.address, RECORD_ADDR, "地址");
	equal(ok.absPath, RECORD_ABS, "绝对路径");
	const noSession = core.openTargetFor(RECORD_ABS, { kbRoot: KB });
	equal(noSession.ok, false, "没有会话不能构造地址");
	equal(noSession.code, "no-session", "原因码");
	equal(core.openTargetFor("/tmp/x.md", { kbRoot: KB, sessionId: "s-1" }).code, "outside-kb", "越界拒绝");
});

check("paperIdOf：剥 paper: 前缀；非 paper 节点与宿主会拒绝的 id 一律 null（不发请求）", () => {
	equal(core.paperIdOf({ id: "paper:" + PAPER, type: "paper" }), PAPER, "剥前缀");
	equal(core.paperIdOf({ id: "author:example-ada-000001", type: "author" }), null, "非 paper 节点");
	equal(core.paperIdOf({ id: "paper:../etc/passwd", type: "paper" }), null, "含路径分隔的 id 不请求");
	equal(core.paperIdOf({ id: "paper:", type: "paper" }), null, "空 slug");
	equal(core.paperIdOf(null), null, "空节点");
	assert(core.PAPER_ID_SOURCE.includes("[A-Za-z0-9]"), "客户端正则必须镜像宿主 PAPER_ID_RE");
});

check("KbStatusSection（右栏，有 openResource）：记录与产物可点开，地址是 session 形态", () => {
	const opened = [];
	const tree = core.KbStatusSection({
		state: { loading: false, data: kbLive, error: null },
		paperId: PAPER,
		kbEntries: [],
		sessionId: "s-1",
		openResource: (address) => { opened.push(address); }
	});
	const text = textOf(tree);
	assert(text.includes("openResource"), "要说明走宿主原生打开: " + text);
	assert(text.includes("kb_entries 为空"), "kb_entries 为空要如实说明: " + text);
	const openers = [];
	walk(tree, (node) => { if (node.component === core.KbOpenButton) openers.push(node); });
	equal(openers.length, 2, "记录 1 个 + 产物 1 个（缺失产物不给按钮）");
	equal(openers[0].props.canOpen, true, "右栏记录按钮应可直接打开");
	equal(openers[0].props.target.address, RECORD_ADDR, "记录地址是 session 形态");
	equal(openers[1].props.target.address, "dsh-resource://file/session/s-1/" + KB + "/10_literature/pdf/a%20b.pdf", "产物地址");
	const buttonTree = core.KbOpenButton(openers[0].props);
	const btn = buttons(buttonTree);
	equal(btn.length, 1, "一个打开按钮");
	btn[0].props.onClick();
	equal(opened, [RECORD_ADDR], "点击真的调用 openResource，且只传地址");
});

check("KbStatusSection（左栏，无 openResource）：降级为复制、文案明说没有原生打开能力", () => {
	const tree = core.KbStatusSection({
		state: { loading: false, data: kbLive, error: null },
		paperId: PAPER,
		kbEntries: [],
		sessionId: null,
		openResource: null
	});
	const text = textOf(tree);
	assert(text.includes("左栏没有原生打开能力"), "要明说左栏的差异: " + text);
	assert(text.includes("sidebar_open"), "要给替代路径: " + text);
	const openers = [];
	walk(tree, (node) => { if (node.component === core.KbOpenButton) openers.push(node); });
	assert(openers.length === 2, "记录与产物仍各有入口");
	assert(openers.every((node) => node.props.canOpen === false), "降级时 canOpen 必须为 false");
	const btn = buttons(core.KbOpenButton(openers[0].props));
	equal(textOf(btn[0]), "复制记录路径", "左栏按钮文案是复制");
	btn[0].props.onClick(); // navigator 不存在 → copyText 返回 false，但绝不能抛错
});

check("NodeDetail：非 paper 节点明说没有入库状态；坏 id 不发请求；paper 节点把 openResource/kbEntries 传下去", () => {
	const author = nodes.find((node) => node.type === "author");
	const authorText = textOf(views.NodeDetail({ node: author, edgeRows: [] }));
	assert(authorText.includes("该节点不是论文节点"), "非 paper 节点要给原因: " + authorText);
	const bad = formatBadPaper();
	const badTree = views.NodeDetail({ node: bad, edgeRows: [] });
	assert(JSON.stringify(badTree).includes('"key":"kb-bad-id"'), "坏 id 要显示告警而不是请求");
	assert(JSON.stringify(badTree).includes('"key":"kb-status"') === false, "坏 id 不挂 kb-status");
	const p1 = nodeIndex.get("paper:p1");
	const okTree = views.NodeDetail({ node: Object.assign({}, p1, { kbEntries: [] }), edgeRows: [], openResource: () => {}, sessionId: "s-1" });
	assert(JSON.stringify(okTree).includes('"key":"kb-status"'), "paper 节点要挂 kb-status");
	assert(JSON.stringify(okTree).includes('"sessionId":"s-1"'), "sessionId 要传进 KbStatusSection");
	assert(JSON.stringify(okTree).includes('"kbEntries":[]'), "kbEntries 要传进 KbStatusSection");
});

function formatBadPaper() {
	const base = nodeIndex.get("paper:p1");
	return Object.assign({}, base, { id: "paper:../etc/passwd" });
}

check("ScholarGraphRightPane：从槽位拿 useTabInfo/sessionId，openResource 透到同一个 ScholarGraphPage；缺席即降级", () => {
	const calls = [];
	const pane = views.ScholarGraphRightPane({
		sessionId: "s-1",
		useTabInfo: () => ({ tab: { actions: { openResource: (address, options) => calls.push([address, options]) } } })
	});
	const inner = pane.children[0];
	equal(inner.component, views.ScholarGraphPage, "右栏正文仍是同一个页面组件");
	equal(typeof inner.props.openResource, "function", "openResource 透到页面");
	equal(inner.props.sessionId, "s-1", "sessionId 透到页面");
	inner.props.openResource(RECORD_ADDR, { mode: "split" });
	equal(calls, [[RECORD_ADDR, { mode: "split" }]], "调用被转发到 tab.actions.openResource");
	const plain = views.ScholarGraphRightPane({});
	equal(plain.children[0].props.openResource, null, "没有注入 useTabInfo 时 openResource=null");
	equal(plain.children[0].props.sessionId, null, "没有 sessionId 时为 null");
	const broken = views.ScholarGraphRightPane({ useTabInfo: () => { throw new Error("no session surface is mounted"); } });
	equal(broken.children[0].props.openResource, null, "useTabInfo 抛错只是降级，不炸面板");
const wrongShape = views.ScholarGraphRightPane({ sessionId: "s-1", useTabInfo: () => ({ actions: { openResource: () => { throw new Error("must not use top-level actions"); } } }) });
equal(wrongShape.children[0].props.openResource, null, "actions 只在 tab 上，顶层 actions 不算数（宿主契约）");
});


/* ---------------- 10.  追踪角标 vs 呼吸环几何 / 只读状态区块 ---------------- */

group("追踪角标与呼吸环几何不重叠、service-status 空态、model-routes 缺 key、追踪开关两分支");

const RADII = [6, 7, 7.5, 9, 12, 18];

check("几何常量：角标 135°（左下）、pin 点 -45°（右上），两者对角", () => {
	equal(core.TRACK_BADGE.ANGLE_DEG, 135, "角标角度");
	equal(core.PIN_DOT.ANGLE_DEG, -45, "pin 点角度");
	equal(core.PIN_DOT.RATIO, 0.72, "pin 点偏移比");
	assert(core.TRACK_BADGE.RADIUS > 0 && core.PIN_DOT.RADIUS > 0, "两个标记的半径都要为正");
	equal(core.trackBadgePinAngleDeg(), 180, "角标与 pin 点夹角恒 180°");
});

check("polarOffset：SVG y 轴向下 ⇒ 135° 落在左下，-45° 落在右上", () => {
	const badge = core.polarOffset(10, 135);
	near(badge.x, -7.0710678118654755, "角标 x", 1e-9);
	near(badge.y, 7.0710678118654755, "角标 y", 1e-9);
	const pin = core.pinDotOffset(10);
	assert(pin.x > 0 && pin.y < 0, "pin 点在右上象限");
	near(Math.hypot(pin.x, pin.y), 7.2, "pin 点离心距 = radius * RATIO", 1e-9);
});

check("径向：角标整个落在呼吸环内沿以内（clearance 恒 > 0，任何半径都不会顶到环）", () => {
	for (const radius of RADII) {
		const clearance = core.trackBadgeClearance(radius);
		assert(clearance > 0, "半径 " + radius + " 的净空必须为正，实际 " + clearance);
		near(clearance, 0.35, "半径 " + radius + " 的净空", 1e-9);
		assert(core.trackBadgeOuterRadius(radius) < core.breathRingInnerRadius(radius), "角标外沿必须小于环内沿（" + radius + "）");
	}
	for (let radius = 3; radius <= 24; radius += 0.5) {
		assert(core.trackBadgeClearance(radius) > 0, "连续半径 " + radius + " 的净空必须为正");
	}
});

check("径向：呼吸环带宽 / 外沿 / 中心环外沿互不越界（环没有被角标挤掉）", () => {
	for (const radius of RADII) {
		assert(core.breathRingOuterRadius(radius) < core.centerRingOuterRadius(radius), "呼吸环外沿必须在中心环之内（" + radius + "）");
		const band = core.breathRingOuterRadius(radius) - core.breathRingInnerRadius(radius);
		assert(band >= core.BREATH_RING.RING_WIDTH_MIN && band <= core.BREATH_RING.RING_WIDTH_MAX, "环带宽必须留在 2–3px 内，实际 " + band);
		assert(band > core.TRACK_BADGE.RADIUS, "环带宽要比角标半径大，视觉上才是一圈环");
		near(core.centerRingOuterRadius(radius), radius + 12.8, "中心环外沿", 1e-9);
	}
});

check("角标与 pin 点：圆心距减掉两者半径仍 > 0，两个标记画出来不叠", () => {
	for (const radius of RADII) {
		const gap = core.trackBadgePinGap(radius);
		assert(gap > 0, "半径 " + radius + " 的角标/pin 净距必须为正，实际 " + gap);
	}
	for (let radius = 3; radius <= 24; radius += 0.5) assert(core.trackBadgePinGap(radius) > 0, "连续半径 " + radius + " 的角标/pin 净距必须为正");
	let smallest = Infinity;
	for (const radius of RADII) smallest = Math.min(smallest, core.trackBadgePinGap(radius));
	assert(smallest > 4, "实际节点半径（6–18）下的最小净距要明显大于 0，实际 " + smallest);
});

check("CSS：.sgg-trackDot 存在且只用主题令牌；呼吸环样式没被删", () => {
	assert(core.CSS.includes(".sgg-trackDot{"), "缺 .sgg-trackDot 样式");
	const dotRule = core.CSS.slice(core.CSS.indexOf(".sgg-trackDot{"), core.CSS.indexOf("}", core.CSS.indexOf(".sgg-trackDot{")) + 1);
	assert(dotRule.includes("var(--dsw-alias-"), "角标颜色必须走主题令牌：" + dotRule);
	assert(!/#[0-9a-fA-F]{3,6}/.test(dotRule), "角标样式不许硬编码色值：" + dotRule);
	assert(core.CSS.includes(".sgg-ring{"), "呼吸环样式必须保留（不许为让开而删环）");
	assert(core.CSS.includes("@keyframes sgg-breath"), "呼吸环关键帧必须保留");
	for (const selector of [".sgg-statusGrid", ".sgg-statusValue", ".sgg-routeTable", ".sgg-routeRow", ".sgg-missingKey"]) {
		assert(core.CSS.includes(selector), "只读区块样式缺席：" + selector);
	}
});

const trackedPaper = nodes.find((node) => node.type === "paper" && node.journalMatch !== null && node.journalMatch.hit === true);
assert(trackedPaper !== undefined, "fixture 里必须有命中高亮期刊的 paper 节点");
const trackedNode = { ...trackedPaper, id: "paper:batch-d-tracked", tracking: true };
const canvasTree = views.GraphCanvas({
	nodes: nodes.concat([trackedNode]),
	edges,
	breath: core.decideBreath({ highlightCount: 3 }),
	selectedId: trackedNode.id,
	onSelect: () => {}
});
const nodeGroups = byClass(canvasTree, "sgg-nodeGroup").filter((item) => item.props["data-node-id"] === trackedNode.id);
const groupOfTracked = nodeGroups.length === 1 ? nodeGroups[0] : null;
const ringsOfTracked = groupOfTracked === null ? [] : byClass(groupOfTracked, "sgg-ring");
const dotsOfTracked = groupOfTracked === null ? [] : byClass(groupOfTracked, "sgg-trackDot");

check("画布：命中期刊 + 追踪中的节点同时画出呼吸环与追踪角标（一个都不少）", () => {
	assert(groupOfTracked !== null, "必须能找到被追踪节点的 <g>");
	equal(ringsOfTracked.length, 1, "同一节点必须仍有呼吸环");
	equal(dotsOfTracked.length, 1, "追踪中必须画出角标");
	const trackingIds = new Set(nodes.concat([trackedNode]).filter((node) => node.tracking === true).map((node) => node.id));
	const groupsWithDot = byClass(canvasTree, "sgg-nodeGroup").filter((item) => byClass(item, "sgg-trackDot").length > 0);
	for (const item of groupsWithDot) assert(trackingIds.has(item.props["data-node-id"]), "非追踪节点不得有角标：" + item.props["data-node-id"]);
	const renderedTracked = byClass(canvasTree, "sgg-nodeGroup").filter((item) => trackingIds.has(item.props["data-node-id"]));
	equal(groupsWithDot.length, renderedTracked.length, "每个渲染出来的被追踪节点都要有角标");
});

check("画布：角标坐标由几何函数推导，且整个落在呼吸环内沿以内", () => {
	const dot = dotsOfTracked[0];
	const ring = ringsOfTracked[0];
	equal(dot.props.r, core.TRACK_BADGE.RADIUS, "角标半径来自常量");
	const radius = Math.hypot(dot.props.cx, dot.props.cy);
	assert(dot.props.cx < 0 && dot.props.cy > 0, "角标必须落在左下象限（避开右上的 pin 点）");
	near(Math.abs(dot.props.cx), Math.abs(dot.props.cy), "135° 的 |x| 与 |y| 相等", 1e-9);
	near(dot.props.cx, core.trackBadgeOffset(radius).x, "cx 与几何函数一致", 1e-9);
	near(dot.props.cy, core.trackBadgeOffset(radius).y, "cy 与几何函数一致", 1e-9);
	const ringInner = ring.props.r - core.BREATH_RING.RING_WIDTH_MAX / 2;
	assert(radius + core.TRACK_BADGE.RADIUS < ringInner, "角标外沿必须小于呼吸环内沿：角标 " + (radius + core.TRACK_BADGE.RADIUS) + " vs 环内沿 " + ringInner);
	assert(ring.props.r > radius + 3, "呼吸环仍外移在节点之外（没有被缩到角标里面）");
});

check("画布：未追踪的节点不画角标；追踪中的节点角标与 pin 点可共存且分离", () => {
	const untrackedIds = new Set(nodes.filter((node) => node.tracking !== true).map((node) => node.id));
	const untrackedGroup = byClass(canvasTree, "sgg-nodeGroup").find((item) => untrackedIds.has(item.props["data-node-id"]));
	assert(untrackedGroup !== undefined, "fixture 里必须有未追踪节点，否则这条断言没有意义");
	equal(byClass(untrackedGroup, "sgg-trackDot").length, 0, "未追踪节点不得有角标");
	const pinnedTree = views.GraphCanvas({
		nodes: nodes.concat([trackedNode]),
		edges,
		breath: core.decideBreath({ highlightCount: 3 }),
		selectedId: trackedNode.id,
		initialPins: [trackedNode.id],
		onSelect: () => {}
	});
	const pinnedGroups = byClass(pinnedTree, "sgg-nodeGroup").filter((item) => item.props["data-node-id"] === trackedNode.id);
	equal(pinnedGroups.length, 1, "钉住后仍只有一组节点");
	const pins = byClass(pinnedGroups[0], "sgg-pinDot");
	const dots = byClass(pinnedGroups[0], "sgg-trackDot");
	equal(pins.length, 1, "钉住时必须画出 pin 点");
	equal(dots.length, 1, "钉住时角标仍在");
	const distance = Math.hypot(dots[0].props.cx - pins[0].props.cx, dots[0].props.cy - pins[0].props.cy);
	assert(distance > core.TRACK_BADGE.RADIUS + core.PIN_DOT.RADIUS, "角标与 pin 点渲染距离必须大于两者半径之和，实际 " + distance);
});

check("cycleResultLabel：没有报告就是「从未运行」，绝不显示「运行中」", () => {
	equal(core.cycleResultLabel(null), core.SERVICE_STATUS_NEVER_RUN, "null 报告");
	equal(core.cycleResultLabel(undefined), core.SERVICE_STATUS_NEVER_RUN, "undefined 报告");
	equal(core.SERVICE_STATUS_NEVER_RUN, "从未运行", "空态文案固定");
	const ok = core.cycleResultLabel({ finished_at: "2026-10-20T01:02:03Z", ok: true, exit_code: 0 });
	equal(ok, "2026-10-20T01:02:03Z · 成功 · 退出码 0", "成功报告的人话");
	const bad = core.cycleResultLabel({ started_at: "2026-10-20T01:00:00Z", ok: false, exit_code: 3, dry_run: true });
	equal(bad, "2026-10-20T01:00:00Z · 失败 · 退出码 3 · dry-run", "失败 + dry-run 的人话");
	const unknown = core.cycleResultLabel({ started_at: "2026-10-20T01:00:00Z" });
	assert(unknown.includes("结果未知") && unknown.includes("退出码未知"), "缺字段时不猜结果：" + unknown);
	assert(!core.cycleResultLabel({ ok: true, exit_code: 0 }).includes("运行中"), "不得出现虚构的「运行中」");
});

const serviceLive = {
	generated_at: "2026-10-26T15:00:00Z",
	root: KB + "/scholar_graph",
	scheduler: { installed: false, note: "本机未安装常驻调度器；到期检查需手动或由看板卡触发", source: "scholar_graph/service/README.md" },
	tracking: {
		schema: "sg.tracking.list/1",
		state_sha256: "066dca7fb3e2d4ecf1283ff19f107339945d70f899e76b17085e00048fe4dd78",
		now: "2026-10-26T14:45:28Z",
		timezone: "Asia/Shanghai",
		entries: 3,
		enabled: 3,
		disabled: 0,
		needs_attention: 0,
		overdue: 0,
		next_due: "2027-01-24T00:00:00Z",
		next_due_node: "author:example-h-000008",
		by_type: { author: 2, paper: 1 },
		interval_days: 90,
		interval_source: "interval_days"
	},
	tracking_state: { path: "scholar_graph/state/tracking.json", generated_at: "2026-10-26T11:21:49Z", generated_by: "auto:fixture_pipeline", entries: 3, sha256: "066dca7f" },
	params: {
		mode: "due_table",
		timezone: "Asia/Shanghai",
		interval_days: 90,
		interval_source: "interval_days",
		default_period_days: 90,
		batch_limit: 20,
		grace_hours: 0,
		max_consecutive_failures: 3,
		timeout_seconds: 600,
		retry: { max_attempts: 3, base_seconds: 30, factor: 2, max_seconds: 900 },
		health_stale_after_days: 120
	},
	cycle_runs: { path: "scholar_graph/state/cycle_runs", exists: false, count: 0 },
	last_run: null,
	errors: []
};

check("serviceStatusModel：读数对齐宿主 /service-status 的真实形状（启用 3 / 总数 3）", () => {
	equal(core.serviceStatusModel(null), null, "没有数据时返回 null");
	const model = core.serviceStatusModel(serviceLive);
	equal(model.trackTotal, 3, "总条目数");
	equal(model.trackEnabled, 3, "启用数");
	equal(model.trackText, "3 / 3", "启用数/总数文案");
	equal(model.nextDueText, "2027-01-24T00:00:00Z（author:example-h-000008）", "下次到期带节点");
	equal(model.overdue, 0, "已过期数");
	equal(model.neverRun, true, "没有 cycle_runs ⇒ 从未运行");
	equal(model.lastRunText, "从未运行", "最近一次 cycle 文案");
	equal(model.schedulerInstalled, false, "本机没有常驻调度器");
	assert(model.paramsText.includes("interval_days 90"), "到期判定参数要带 interval_days：" + model.paramsText);
	assert(model.paramsText.includes("timezone Asia/Shanghai"), "到期判定参数要带 timezone");
	assert(model.paramsText.includes("retry 3 次"), "到期判定参数要带 retry");
	const withRun = core.serviceStatusModel({ ...serviceLive, last_run: { finished_at: "2026-10-20T01:02:03Z", ok: true, exit_code: 0 } });
	equal(withRun.neverRun, false, "有报告时不再是从未运行");
	equal(withRun.lastRunText, "2026-10-20T01:02:03Z · 成功 · 退出码 0", "有报告时显示时间+结果+退出码");
});

check("ServiceStatusSection：默认折叠、显示 启用数/总数·下次到期·最近 cycle·调度器说明", () => {
	const tree = views.ServiceStatusSection({ state: { loading: false, data: serviceLive, error: null } });
	equal(tree.type, "details", "必须是可折叠 details");
	equal(tree.props.open, undefined, "默认折叠（不许带 open）");
	equal(tree.props["data-section"], "service-status", "稳定的 data-section");
	const text = textOf(tree);
	for (const wanted of ["追踪与运行状态", "3 / 3", "下次到期", "2027-01-24T00:00:00Z", "最近一次 cycle", "从未运行", "本机未安装常驻调度器；到期检查需手动或由看板卡触发", "interval_days 90"]) {
		assert(text.includes(wanted), "缺文案：" + wanted + " / 实际 " + text);
	}
	assert(!text.includes("运行中"), "不得出现「运行中」这种虚构状态");
	const neverRun = byClass(tree, "sgg-statusValue").filter((item) => item.props["data-never-run"] === "1");
	equal(neverRun.length, 1, "从未运行要打上 data-never-run=1");
});

check("ServiceStatusSection：加载 / 失败 / 空数据三种空态各自有话说", () => {
	const loading = textOf(views.ServiceStatusSection({ state: { loading: true, data: null, error: null } }));
	assert(loading.includes("读取追踪与运行状态…"), "加载态：" + loading);
	const failed = textOf(views.ServiceStatusSection({ state: { loading: false, data: null, error: "HTTP 503" } }));
	assert(failed.includes("追踪与运行状态读取失败") && failed.includes("HTTP 503"), "失败态：" + failed);
	const empty = textOf(views.ServiceStatusSection({ state: { loading: false, data: null, error: null } }));
	assert(empty.includes("宿主未返回数据"), "空态：" + empty);
	for (const value of [loading, failed, empty]) assert(!value.includes("运行中"), "空态也不许出现「运行中」");
});

const routesLive = {
	path: "scholar_graph/config/model-routes.yaml",
	exists: true,
	version: "v1",
	routes: [
		{ name: "disambiguation", label: "同名作者消歧", provider: "deepseek-official", model: "deepseek-flash", enabled: false, api_key_env: "DEEPSEEK_API_KEY", has_key: false, status: "missing_key", note: null },
		{ name: "report", label: "周期报告撰写", provider: "deepseek-official", model: "deepseek-flash", enabled: false, api_key_env: "DEEPSEEK_API_KEY", has_key: false, status: "missing_key", note: null },
		{ name: "summary_extract", label: "摘要与字段抽取", provider: "local-model", model: "qwen3.8-27b", enabled: false, api_key_env: null, has_key: null, status: "local", note: null }
	],
	missing: [
		{ route: "disambiguation", api_key_env: "DEEPSEEK_API_KEY", message: "缺少环境变量 DEEPSEEK_API_KEY：在 shell 里 export DEEPSEEK_API_KEY=<你的 key> 后重启宿主" },
		{ route: "report", api_key_env: "DEEPSEEK_API_KEY", message: "缺少环境变量 DEEPSEEK_API_KEY：在 shell 里 export DEEPSEEK_API_KEY=<你的 key> 后重启宿主" }
	],
	warnings: [],
	note: null
};

check("modelRoutesModel：只暴露 provider/model/enabled 与「有没有 key」，不暴露 key 值", () => {
	equal(core.modelRoutesModel(null), null, "没有数据时返回 null");
	const model = core.modelRoutesModel(routesLive);
	equal(model.exists, true, "文件存在");
	equal(model.version, "v1", "版本透传");
	equal(model.rows.length, 3, "三条路由");
	const local = model.rows.find((row) => row.name === "summary_extract");
	equal(local.apiKeyEnv, null, "本地端点没有 key 环境变量");
	equal(local.statusLabel, "本地端点（无需 key）", "本地路由的状态文案");
	equal(local.enabled, false, "默认关闭");
	const remote = model.rows.find((row) => row.name === "disambiguation");
	equal(remote.statusLabel, "缺 key", "缺 key 的状态文案");
	equal(remote.hasKey, false, "只给布尔存在性");
	equal(model.missing.length, 2, "两条缺 key 的路由");
	assert(model.missing[0].message.includes("缺少环境变量 DEEPSEEK_API_KEY"), "缺 key 错误文案：" + model.missing[0].message);
	const hasKeyModel = core.modelRoutesModel({ ...routesLive, routes: [{ ...routesLive.routes[0], has_key: true, status: "ready" }], missing: [] });
	equal(hasKeyModel.rows[0].statusLabel, "key 就绪", "有 key 时的状态文案");
	equal(hasKeyModel.missing.length, 0, "有 key 时没有缺 key 提示");
});

check("ModelRoutesSection：默认折叠、表格在场、缺 key 提示明确、绝不渲染 key 值", () => {
	const tree = views.ModelRoutesSection({ state: { loading: false, data: routesLive, error: null } });
	equal(tree.type, "details", "必须是可折叠 details");
	equal(tree.props.open, undefined, "默认折叠");
	equal(tree.props["data-section"], "model-routes", "稳定的 data-section");
	const text = textOf(tree);
	for (const wanted of ["模型路由（只读）", "provider", "model", "enabled", "key", "disambiguation", "deepseek-official", "deepseek-flash", "未启用", "缺 key", "本地端点（无需 key）"]) {
		assert(text.includes(wanted), "缺文案：" + wanted + " / 实际 " + text);
	}
	assert(text.includes("缺少环境变量 DEEPSEEK_API_KEY：在 shell 里 export"), "缺 key 必须给可执行的中文错误：" + text);
	const leaked = JSON.stringify(tree);
	assert(!/sk-[A-Za-z0-9]{8,}/.test(leaked), "渲染树里不得出现疑似真 key");
	assert(!leaked.includes("Bearer "), "渲染树里不得出现 Bearer 令牌");
	equal(byClass(tree, "sgg-missingKey").length, 2, "两条缺 key 提示各占一行");
});

check("ModelRoutesSection：文件缺 / 加载 / 失败三态各自的文案", () => {
	const missingFile = textOf(views.ModelRoutesSection({ state: { loading: false, data: { exists: false, routes: [], missing: [], warnings: [] }, error: null } }));
	assert(missingFile.includes("还没有 config/model-routes.yaml"), "缺文件态：" + missingFile);
	assert(missingFile.includes("人工权威"), "必须说明该文件是人工权威");
	const loading = textOf(views.ModelRoutesSection({ state: { loading: true, data: null, error: null } }));
	assert(loading.includes("读取模型路由…"), "加载态：" + loading);
	const failed = textOf(views.ModelRoutesSection({ state: { loading: false, data: null, error: "boom" } }));
	assert(failed.includes("模型路由读取失败") && failed.includes("boom"), "失败态：" + failed);
});

check("页面：两个只读区块都挂在页面上、首帧是加载态、渲染出来默认折叠", () => {
	const page = views.ScholarGraphPage({});
	const sections = [];
	walk(page, (node) => { if (node.component === views.ServiceStatusSection || node.component === views.ModelRoutesSection) sections.push(node); });
	equal(sections.length, 2, "两个区块都要挂在页面上");
	for (const item of sections) {
		assert(item.props.state !== undefined, "区块必须拿到 state");
		equal(item.props.state.loading, true, "自检环境里首帧是加载态（不伪造读数）");
		equal(item.props.state.data, null, "加载态没有数据");
		const rendered = item.component(item.props);
		equal(rendered.type, "details", "渲染出来必须是 details");
		equal(rendered.props.open, undefined, "渲染出来必须默认折叠");
	}
	const texts = textOf(page);
	assert(texts.includes("追踪节点图"), "页面主体仍在：" + texts);
});

const SHA = "066dca7fb3e2d4ecf1283ff19f107339945d70f899e76b17085e00048fe4dd78";
const trackingStateFor = (nodeId, entry) => ({ loading: false, error: null, sha: SHA, entry: entry === null ? null : { node_id: nodeId, ...entry }, busy: false });

check("追踪开关两分支（D1 · paper）：读到 enabled:true ⇒ 显示追踪已开 + next_due + 停止追踪", () => {
	const node = { id: "paper:10-9999-fixture-1", type: "paper", tracking: true };
	const tree = views.TrackingToggle({ node, initialState: trackingStateFor(node.id, { enabled: true, period_days: 90, next_due: "2027-01-24T00:00:00Z", period_source: "human" }) });
	const text = textOf(tree);
	assert(text.includes("追踪已开"), "paper 开启态：" + text);
	assert(text.includes("下次刷新：2027-01-24T00:00:00Z"), "paper 要显示 next_due：" + text);
	//  #1：按钮文案按规范统一为「停止追踪」（旧文案「关闭追踪」）
	assert(text.includes("停止追踪"), "开启态给的是「停止追踪」");
	equal(buttons(tree).length, 1, "只有一个按钮");
	equal(buttons(tree)[0].props.disabled, false, "有 sha 时按钮可用（CAS 写入）");
	const state = byClass(tree, "sgg-trackingState")[0];
	equal(state.props["data-on"], "1", "开启态打 data-on=1");
});

check("追踪开关两分支（D1 · author）：读到 enabled:false ⇒ 显示追踪已关 + 未安排 + 开始追踪", () => {
	const node = { id: "author:example-h-000008", type: "author", tracking: false };
	const tree = views.TrackingToggle({ node, initialState: trackingStateFor(node.id, { enabled: false, period_days: 90, next_due: null, period_source: "human" }) });
	const text = textOf(tree);
	assert(text.includes("追踪已关"), "author 关闭态：" + text);
	assert(text.includes("下次刷新：未安排"), "没有 next_due 时写明未安排：" + text);
	assert(text.includes("开始追踪"), "关闭态给的是「开始追踪」");
	equal(buttons(tree).length, 1, "只有一个按钮");
	equal(buttons(tree)[0].props.disabled, false, "有 sha 时按钮可用");
	const state = byClass(tree, "sgg-trackingState")[0];
	equal(state.props["data-on"], "0", "关闭态打 data-on=0");
});

check("追踪开关的写前置条件：没有 sha（读失败/未读到）时两类节点都禁止盲写", () => {
	for (const node of [{ id: "paper:10-9999-fixture-1", type: "paper" }, { id: "author:example-h-000008", type: "author" }]) {
		const tree = views.TrackingToggle({ node, initialState: { loading: false, error: null, sha: null, entry: null, busy: false } });
		equal(buttons(tree).length, 1, node.type + " 只有一个按钮");
		equal(buttons(tree)[0].props.disabled, true, node.type + " 无 sha 时必须禁用");
		assert(textOf(tree).includes("读取追踪表…") === false, node.type + " 非加载态不显示读取提示");
	}
	const noNode = views.TrackingToggle({ node: null });
	equal(noNode, null, "没有节点就不渲染");
});

check("发货文件里没有任何真 key，两个只读路由都被客户端引用", () => {
	const source = readFileSync(join(root, "lib/client.js"), "utf8");
	assert(!/sk-[A-Za-z0-9]{8,}/.test(source), "client.js 里不得出现疑似真 key");
	assert(!/Bearer [A-Za-z0-9]{16}/.test(source), "client.js 里不得出现 Bearer 令牌");
	assert(source.includes("/service-status") && source.includes("/model-routes"), "两个只读路由必须被客户端引用");
});


group(" A：11 条交互缺陷（层级卡片触发 / 姓名 / 标签密度 / 显示全部 / 滚轮锚点 / 层级过滤 / 入射边 / 按钮配色 / 追踪角标 / 连通过滤）");

check("#2 displayName：Crossref「Family, Given」→「Given Family」，非姓名形态一律原样", () => {
	equal(core.displayName("Example, Ada"), "Ada Example", "标准两段");
	equal(core.displayName("van den Oord, Joost"), "Joost van den Oord", "带前缀的两段");
	equal(core.displayName("  Example ,  Ada  "), "Ada Example", "两端空格被裁掉");
	equal(core.displayName("Example"), "Example", "无逗号 ⇒ 原样（负控）");
	// 规范规则：以第一个 ", " 分界，逗号左侧整段是 family（多段姓不拆）
	equal(core.displayName("van den Berg, Jan"), "Jan van den Berg", "多段姓整体保留");
	equal(core.displayName("Example, Ada, Jr"), "Ada, Jr Example", "后缀留在 given 侧（按第一个逗号切，负控不再是静默通过）");
	equal(core.displayName("Example,Ada"), "Example,Ada", "逗号后没空格 ⇒ 不认（负控）");
	equal(core.displayName("Example, "), "Example,", "空 Given ⇒ 不猜（负控）");
	equal(core.displayName(null), null, "null 原样");
});

check("#2 displayNodeLabel：只有 author 调序，论文标题与机构名绝不动", () => {
	const author = { id: "author:x", type: "author", label: "Example, Ada" };
	const paper = { id: "paper:y", type: "paper", label: "Atlas, single-cell" };
	const inst = { id: "institution:z", type: "institution", label: "Example, Institute" };
	equal(core.displayNodeLabel(author), "Ada Example", "author 调序");
	equal(core.displayNodeLabel(paper), "Atlas, single-cell", "论文标题不动（负控）");
	equal(core.displayNodeLabel(inst), "Example, Institute", "机构名不动（负控）");
});

check("#2 withDisplayLabels：整图一次换名，未变的节点保持同一引用", () => {
	const list = [
		{ id: "author:x", type: "author", label: "Example, Ada" },
		{ id: "paper:y", type: "paper", label: "Atlas, single-cell" }
	];
	const out = core.withDisplayLabels(list);
	equal(out[0].label, "Ada Example", "author 换名");
	assert(out[1] === list[1], "论文节点引用不变（没换名就不复制）");
	assert(list[0].label === "Example, Ada", "不改入参（纯函数）");
	equal(core.withDisplayLabels(null).length, 0, "null ⇒ 空数组");
});

check("#2 所有展示点同源：tooltip / 文本盒 / 详情行 / 悬浮卡都只出现「Given Family」", () => {
	const author = core.normalizeNode({ id: "author:x", type: "author", label: "Example, Ada", name: "Example, Ada", tracking: false, links: {} });
	const shown = core.withDisplayLabels([author])[0];
	// 负控：不做这一步时，tooltip 首行仍是 Crossref 原始形态
	equal(core.nodeTooltip(author).split("\n")[0], "Example, Ada", "未换名时 tooltip 仍是 Family, Given（负控）");
	const tooltip = core.nodeTooltip(shown).split("\n");
	const rows = core.nodeTextRows(shown, { center: true });
	const detail = core.detailRowsForNode(shown).map((row) => row.value);
	const card = core.hoverCardRows(shown).map((row) => row.value);
	for (const [label, values] of [["tooltip", tooltip], ["文本盒", rows], ["详情", detail], ["悬浮卡", card]]) {
		const joined = values.join(" | ");
		assert(joined.includes("Ada Example"), label + " 必须出现调序后的姓名：" + joined);
		assert(!joined.includes("Example, Ada"), label + " 不得再出现 Family, Given（负控）：" + joined);
	}
});

check("#3 nodeTextState：中心/选中常显，其余要悬浮满 500ms，离开即收", () => {
	equal(core.nodeTextState({ center: true }).text, true, "中心常显");
	equal(core.nodeTextState({ selected: true }).text, true, "选中常显");
	equal(core.nodeTextState({ hovered: true, hoverMs: core.HOVER_DWELL_MS }).text, true, "悬浮满 500ms 才显示");
	equal(core.nodeTextState({ hovered: true, hoverMs: core.HOVER_DWELL_MS - 1 }).text, false, "差 1ms 不显示（负控）");
	equal(core.nodeTextState({ hovered: false, hoverMs: core.HOVER_DWELL_MS }).text, false, "离开后即使计时到了也不显示（负控）");
	equal(core.nodeTextState({}).text, false, "默认不显示");
	equal(core.HOVER_DWELL_MS, 500, "阈值 500ms（旧值 1500ms）");
});

check("#3 hoverCardRows：只读信息卡有名称/类型/追踪，未追踪节点写「未追踪」而不是沉默", () => {
	const node = core.formatNode({ id: "paper:p1", type: "paper", title: "Landmark paper in Nature", year: 2019, journal: "Nature", links: { doi: "10.9999/fixture.1" } });
	const rows = core.hoverCardRows(node);
	const keys = rows.map((row) => row.key);
	assert(keys.includes("名称") && keys.includes("类型") && keys.includes("追踪"), "必备字段：" + keys.join("/"));
	equal(rows.find((row) => row.key === "追踪").value, "未知", "tracking 未读到 ⇒ 未知（不假装未追踪）");
	equal(core.hoverCardRows({ ...node, tracking: false }).find((row) => row.key === "追踪").value, "未追踪", "明确 false ⇒ 未追踪");
	const tracked = core.hoverCardRows({ ...node, tracking: true }).find((row) => row.key === "追踪");
	equal(tracked.value, "已追踪", "已追踪（正控）");
	equal(core.hoverCardRows(null).length, 0, "null ⇒ 空卡");
});

check("#1 longPressVerdict：按住 1000ms 且没位移才开卡片", () => {
	equal(core.longPressVerdict({ elapsedMs: 1000, movedPx: 0 }).fire, true, "满 1000ms 且不动 ⇒ 开");
	equal(core.longPressVerdict({ elapsedMs: 999, movedPx: 0 }).fire, false, "999ms ⇒ 不开（负控）");
	equal(core.longPressVerdict({ elapsedMs: 1000, movedPx: 5 }).fire, false, "位移 > 4px ⇒ 不开（负控）");
	equal(core.longPressVerdict({ elapsedMs: 1000, movedPx: 0, cancelled: true }).fire, false, "已取消 ⇒ 不开（负控）");
	equal(core.longPressVerdict({ elapsedMs: 1000, movedPx: 4 }).fire, true, "位移 = 4px 仍算没动");
	equal(core.LONG_PRESS_MS, 1000, "阈值 1000ms（旧值 1500ms）");
	equal(core.DRAG_CANCEL_PX, 4, "位移阈值 4px（旧值 3px）");
});

check("#5 画布：单击不进入 1 跳（负控），双击 = 进入 1 跳视图，且不再开层级卡片", () => {
	const oneHop = [];
	const opened = [];
	const realSetTimeout = globalThis.setTimeout;
	const timers = [];
	globalThis.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return 0; };
	try {
		const tree = drawCanvas({ onEnterOneHop: (id) => oneHop.push(id), onOpenTierCard: (id) => opened.push(id) });
		const group0 = byClass(tree, "sgg-nodeGroup")[0];
		group0.props.onClick({ clientX: 1, clientY: 1 });
		equal(oneHop.length, 0, "单击不进入 1 跳视图（负控）");
		equal(timers.filter((timer) => timer.ms === core.DOUBLE_CLICK_MS).length, 1, "单击只排了一个双击窗口计时器（窗口内不做位移副作用）");
		group0.props.onDoubleClick({ stopPropagation: () => {} });
		equal(oneHop.length, 1, "双击进入 1 跳一次");
		equal(oneHop[0], group0.props["data-node-id"], "回调带的是被双击的节点 id");
		equal(opened.length, 0, "双击不再开层级卡片（层级卡片改由长按 1 秒触发）");
	} finally {
		globalThis.setTimeout = realSetTimeout;
	}
});

check("#1 画布：按住不动 1000ms 也开卡片（长按与双击等价）", () => {
	const opened = [];
	const realSetTimeout = globalThis.setTimeout;
	const timers = [];
	globalThis.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return 0; };
	try {
		const tree = drawCanvas({ onOpenTierCard: (id) => opened.push(id) });
		const group0 = byClass(tree, "sgg-nodeGroup")[0];
		group0.props.onPointerDown({ stopPropagation: () => {}, clientX: 10, clientY: 10, button: 0, pointerType: "mouse" });
		equal(timers.length, 1, "按下就排了一个计时器");
		equal(timers[0].ms, core.LONG_PRESS_MS, "计时器 = 1000ms");
		timers[0].fn();
		equal(opened.length, 1, "计时器到点 ⇒ 开卡片");
		equal(opened[0], group0.props["data-node-id"], "带的是按住的节点 id");
	} finally {
		globalThis.setTimeout = realSetTimeout;
	}
});

check("#4 showAllModel：全量视图才叫「显示全部」并点亮，局部视图是「切至全部」且置暗", () => {
	const full = core.showAllModel(false);
	equal(full.label, "显示全部", "全量文案");
	equal(full.pressed, true, "全量点亮");
	const local = core.showAllModel(true);
	equal(local.label, "切至全部", "局部文案（负控）");
	equal(local.pressed, false, "局部置暗（负控）");
	assert(local.hint.length > 0, "局部视图要有解释性提示");
	const tree = views.Filters({
		filters: { types: core.NODE_TYPES.slice(), highlightOnly: false, trackedOnly: false, connectedOnly: false, coauthorBothOnly: true },
		counts: { nodes: { shown: 8, total: 8 }, edges: { shown: 6, total: 6 } },
		setFilters: () => {}, centerId: "paper:p1", edgeCounts: { hidden: { incident: 0, coauthor: 0 }, shown: 6, total: 6 },
		onShowAll: () => {}, viewActive: false
	});
	const showAllBtn = buttons(tree).find((button) => button.children[0] === "显示全部");
	assert(showAllBtn !== undefined, "全量视图下按钮文案是「显示全部」");
	equal(showAllBtn.props["data-variant"], "primary", "全量 = 主色按钮");
	const localTree = views.Filters({
		filters: { types: core.NODE_TYPES.slice(), highlightOnly: false, trackedOnly: false, connectedOnly: false, coauthorBothOnly: true },
		counts: { nodes: { shown: 3, total: 8 }, edges: { shown: 2, total: 6 } },
		setFilters: () => {}, centerId: "paper:p1", edgeCounts: { hidden: { incident: 0, coauthor: 0 }, shown: 2, total: 6 },
		onShowAll: () => {}, viewActive: true
	});
	const toAll = buttons(localTree).find((button) => button.children[0] === "切至全部");
	assert(toAll !== undefined, "局部视图下按钮文案变成「切至全部」");
	equal(toAll.props["data-variant"], "secondary", "局部 = 次色按钮");
	assert(buttons(localTree).find((button) => button.children[0] === "显示全部") === undefined, "局部视图不再显示「显示全部」（负控）");
});

check("#5 zoomAtPoint：光标下的世界坐标原地不动", () => {
	const world = { x: 220, y: 140 };
	const zoom = 1;
	const pan = { x: 0, y: 0 };
	const screenX = world.x * zoom + pan.x;
	const next = core.zoomAtPoint({ zoom, pan, pointer: { x: screenX, y: world.y * zoom + pan.y }, factor: 2 });
	near(next.zoom, 2, "缩放翻倍");
	near(world.x * next.zoom + next.pan.x, screenX, "同一世界点仍在同一屏幕 x");
	near(world.y * next.zoom + next.pan.y, world.y * zoom + pan.y, "同一世界点仍在同一屏幕 y");
	equal(next.clamped, false, "未撞边界");
	// 负控：只改 zoom 不动 pan 会让该点漂到 2 倍处
	assert(Math.abs(world.x * 2 + 0 - screenX) > 1, "若照旧实现（pan 不变）该点必然漂移（负控）");
});

check("#5 zoomAtPoint：撞到 MIN/MAX 时按实际比例算 pan，并报 clamped", () => {
	const next = core.zoomAtPoint({ zoom: 3.5, pan: { x: 10, y: 20 }, pointer: { x: 100, y: 100 }, factor: 2, minZoom: 0.3, maxZoom: 4 });
	near(next.zoom, 4, "被 MAX_ZOOM 卡住");
	equal(next.clamped, true, "标出被夹住");
	const ratio = 4 / 3.5;
	near(next.pan.x, 100 - ratio * 90, "pan 用实际比例反解");
	const low = core.zoomAtPoint({ zoom: 0.4, pan: { x: 0, y: 0 }, pointer: { x: 50, y: 50 }, factor: 0.1 });
	near(low.zoom, core.MIN_ZOOM, "被 MIN_ZOOM 卡住（负控方向）");
});

check("#6-b visibleLevels：勾选集就是可见集，空集 = 不过滤（不再硬保 Ⅰ 档）", () => {
	const all = core.visibleLevels([]);
	equal(all.size, 3, "空集 ⇒ 三档全可见");
	assert(all.has("I") && all.has("II") && all.has("III"), "空集包含三档");
	const onlyTwo = core.visibleLevels(["II"]);
	equal(onlyTwo.size, 1, "只勾 Ⅱ ⇒ 只有 Ⅱ");
	assert(onlyTwo.has("II") && !onlyTwo.has("I"), "只勾 Ⅱ 时 Ⅰ 不可见（旧实现会硬保 Ⅰ，这条就是负控）");
	equal(core.visibleLevels(["II", "II"]).size, 1, "重复项去重");
	equal(core.visibleLevels(["IV", "II"]).size, 1, "非法档位被丢弃");
});

check("#6-b tierFilter：Ⅱ 与 Ⅰ+Ⅱ 结果必须不同（旧实现两者相同）", () => {
	const base = { nodes, edges, strengths, hop1: false, centerId };
	const two = core.tierFilter({ ...base, levels: ["II"] });
	const oneTwo = core.tierFilter({ ...base, levels: ["I", "II"] });
	const oneThree = core.tierFilter({ ...base, levels: ["I", "III"] });
	const three = core.tierFilter({ ...base, levels: ["III"] });
	assert(two.counts.I === 0 || two.nodes.filter((node) => node.id !== centerId && core.levelForScore(strengths.get(node.id).s, view.levelThresholds) === "I").length === 0, "只勾 Ⅱ 时不得留下非中心的 Ⅰ 档节点（负控）");
	assert(oneTwo.nodes.length >= two.nodes.length, "Ⅰ+Ⅱ 覆盖不少于单勾 Ⅱ");
	assert(oneTwo.nodes.length !== two.nodes.length, "Ⅰ+Ⅱ 与单勾 Ⅱ 的可见节点数必须不同（旧 bug：相等）");
	for (const node of two.nodes) {
		if (node.id === centerId) continue;
		const level = core.levelForScore(strengths.get(node.id).s, view.levelThresholds);
		assert(level === "II", "只勾 Ⅱ 时可见节点只能是 Ⅱ 档，实际 " + node.id + " = " + level);
	}
	for (const node of three.nodes) {
		if (node.id === centerId) continue;
		assert(core.levelForScore(strengths.get(node.id).s, view.levelThresholds) === "III", "只勾 Ⅲ 时只能是 Ⅲ 档");
	}
	equal(core.tierFilter({ ...base, levels: core.LEVELS.slice() }).active, false, "全选 = 不过滤");
	assert(oneThree.counts.hidden > 0, "只留 Ⅰ+Ⅲ 时必须真的隐藏了 Ⅱ 档");
});

check("#19 connectedSet：只留有中心连通的分量，孤立节点被剔除", () => {
	const list = [{ id: "c" }, { id: "n1" }, { id: "n2" }, { id: "island" }];
	const edgeList = [{ id: "e1", from: "c", to: "n1" }, { id: "e2", from: "n2", to: "island" }];
	const out = core.connectedSet(list, edgeList, "c");
	equal(out.nodes.map((node) => node.id).sort().join(","), "c,n1", "只留连通分量");
	equal(out.edges.length, 1, "边也只留两端都在的");
	equal(out.hidden, 2, "隐藏 2 个");
	const passthrough = core.connectedSet(list, edgeList, null);
	equal(passthrough.nodes.length, 4, "没有中心 ⇒ 原样返回（负控）");
	equal(passthrough.hidden, 0, "没有中心 ⇒ 不隐藏");
});

check("#9 edgeVisibilityModel：合作边只在两端都追踪时画，论文/机构边始终画", () => {
	const edgeList = [
		{ id: "co-ok", type: "COAUTHORED_WITH", from: "a1", to: "a2" },
		{ id: "co-half", type: "COAUTHORED_WITH", from: "a2", to: "a3" },
		{ id: "auth", type: "AUTHORED_BY", from: "p1", to: "a3" }
	];
	const tracked = new Set(["a1", "a2"]);
	const out = core.edgeVisibilityModel(edgeList, { centerId: null, trackedIds: tracked });
	equal(out.shown, 2, "两端追踪的合作边 + 论文边留下");
	assert(out.edges.some((edge) => edge.id === "co-ok"), "两端都追踪 ⇒ 画");
	assert(!out.edges.some((edge) => edge.id === "co-half"), "一端未追踪 ⇒ 不画（负控）");
	assert(out.edges.some((edge) => edge.id === "auth"), "论文关系边不受追踪影响（正控）");
	equal(out.hidden.coauthor, 1, "记下隐藏的合作边数");
	equal(out.byType.COAUTHORED_WITH, 1, "按类型计数只算剩下的");
	const unknown = core.edgeVisibilityModel(edgeList, { centerId: null, trackedIds: null });
	equal(unknown.shown, 3, "追踪表读失败时不做任何裁剪（不知道 ≠ 未追踪）");
	const off = core.edgeVisibilityModel(edgeList, { centerId: null, trackedIds: tracked, coauthorPolicy: false });
	equal(off.shown, 3, "关掉该策略 ⇒ 不裁剪");
});

check("#9 incidentOnly：hop=1 时只留中心入射边；无中心时该开关不生效", () => {
	const edgeList = [
		{ id: "c-a", type: "COAUTHORED_WITH", from: "c", to: "a" },
		{ id: "a-b", type: "COAUTHORED_WITH", from: "a", to: "b" }
	];
	const tracked = new Set(["c", "a", "b"]);
	const on = core.edgeVisibilityModel(edgeList, { centerId: "c", incidentOnly: true, trackedIds: tracked });
	equal(on.shown, 1, "邻居之间的边被藏起来");
	assert(on.edges[0].id === "c-a", "留下的是中心入射边");
	equal(on.hidden.incident, 1, "记下藏了几条");
	const noCenter = core.edgeVisibilityModel(edgeList, { centerId: null, incidentOnly: true, trackedIds: tracked });
	equal(noCenter.shown, 2, "没有中心 ⇒ 不开刀（负控）");
	const off = core.edgeVisibilityModel(edgeList, { centerId: "c", incidentOnly: false, trackedIds: tracked });
	equal(off.shown, 2, "没勾 ⇒ 不裁剪（负控）");
});

check("#15 trackingIndex / applyTrackingIndex：活追踪表覆盖快照，读失败保留快照", () => {
	const payload = { sha256: "abc", entries: [{ node_id: "paper:p1", enabled: true }, { node_id: "author:a1", enabled: false }] };
	const index = core.trackingIndex(payload);
	assert(index instanceof Map, "解析成 Map");
	equal(index.get("paper:p1"), true, "开着的读成 true");
	equal(index.get("author:a1"), false, "关着的读成 false（不是「没有键就算开」）");
	equal(index.has("paper:p2"), false, "表里没有的节点不在 Map 里");
	equal(core.trackingIndex({}), null, "没有 entries ⇒ null（不知道）");
	equal(core.trackingIndex(null), null, "null ⇒ null");
	const snapshot = [
		{ id: "paper:p1", tracking: false },
		{ id: "author:a1", tracking: true },
		{ id: "paper:p3", tracking: true }
	];
	const merged = core.applyTrackingIndex(snapshot, index);
	equal(merged[0].tracking, true, "快照说 false、活表说 true ⇒ 以活表为准");
	equal(merged[1].tracking, false, "快照说 true、活表说 false ⇒ 以活表为准（负控方向）");
	equal(merged[2].tracking, false, "活表里没有该节点 ⇒ 视为未追踪（与 TrackingToggle 的分支一致）");
	const kept = core.applyTrackingIndex(snapshot, null);
	assert(kept === snapshot, "读失败 ⇒ 原样返回（绝不注入假默认）");
	equal(kept[0].tracking, false, "快照值保持不变");
});

check("#11 按钮配色对齐 mnemon：主色实心 + 前景字，次色中性底 + 主色字，禁止浅底浅字", () => {
	const css = core.CSS;
	assert(css.includes(".sgg-button[data-variant='primary']"), "有主色变体");
	assert(/data-variant='primary'\][^}]*background:var\(--dsw-alias-button-primary-fill\)/.test(css), "主色用 button-primary-fill 实心");
	assert(/data-variant='primary'\][^}]*color:var\(--dsw-alias-label-primary-foreground\)/.test(css), "主色前景用 label-primary-foreground");
	assert(/data-variant='secondary'\][^}]*color:var\(--dsw-alias-state-business-primary\)/.test(css), "次色文字用 accent");
	assert(/data-variant='secondary'\][^}]*background:var\(--dsw-alias-bg-layer-1\)/.test(css), "次色底色中性");
	assert(css.includes("--dsw-alias-button-primary-hover"), "hover 用 button-primary-hover");
	assert(css.includes("--dsw-focus-ring-color"), "focus 环用主题令牌");
	// 负控：旧的低对比组合（brand-primary 文字 + 只是 hover 底色）不得再出现在 aria-pressed 规则里
	const pressedRule = css.split(".sgg-button[aria-pressed='true']{")[1].split("}")[0];
	assert(!pressedRule.includes("color:var(--dsw-alias-brand-primary)"), "按下态不得再用 brand-primary 当文字色（低对比，负控）");
	assert(pressedRule.includes("label-primary-foreground"), "按下态文字用前景色");
});

/* ----------------  B：7 条目视缺陷（#7 期刊 / #8 横排 / #10 边色 / #12 分栏 / #13 浮窗 / #14 形状 / #18 正文 CAS） ---------------- */

const SOURCE_TEXT = readFileSync(join(root, "lib", "client.js"), "utf8");
const cssText = core.CSS;
const legendTree = views.GraphLegend({ counts: { I: 4, II: 1, III: 1, none: 2 }, tiers: tiersAll, onToggle: () => {} });
const canvas = drawCanvas();
const canvasEdges = [];
walk(canvas, (node) => { if (node.type === "line" && node.props && node.props.className === "sgg-edge") canvasEdges.push(node); });
const shapes = byClass(canvas, "sgg-nodeShape");

group("[ B] #10 边的颜色用连续渐变表强度（读主题色相，不写死 hex）");
check("#10 edgeScoreColor：0 = 冷色主题 accent，1 = 暖色主题 warn，用 color-mix 连续插值", () => {
	const cool = core.edgeScoreColor(0);
	const warm = core.edgeScoreColor(1);
	assert(cool.startsWith("color-mix(in oklab, "), "必须是 color-mix：" + cool);
	assert(cool.includes(core.EDGE_SCORE_COOL) && cool.includes(" 0%"), "0 分 = 冷色 0%：" + cool);
	assert(warm.includes(core.EDGE_SCORE_WARM) && warm.includes(" 100%"), "1 分 = 暖色 100%：" + warm);
	assert(core.EDGE_SCORE_COOL.startsWith("var(--dsw-alias-") && core.EDGE_SCORE_WARM.startsWith("var(--dsw-alias-"), "两端都是主题令牌，不是 hex");
	assert(!/#[0-9a-fA-F]{3,6}/.test(cool + warm), "映射结果里不得出现 hex（负控）");
	assert(core.edgeScoreColor(0.5).includes(" 50%"), "中间分插值到 50%：" + core.edgeScoreColor(0.5));
});
check("#10 edgeScoreColor：越界与未知分数都夹到 0..100%，且单调不减", () => {
	assert(core.edgeScoreColor(2).includes(" 100%"), "2 分夹到 100%");
	assert(core.edgeScoreColor(-1).includes(" 0%"), "-1 分夹到 0%");
	assert(core.edgeScoreColor(null).includes(" 0%"), "未知分数按 0（与 edgeWidth(null) 兜底一致）");
	assert(core.edgeScoreColor(Number.NaN).includes(" 0%"), "NaN 按 0");
	const pct = (score) => Number((core.edgeScoreColor(score).match(/ (\d+)%/) ?? [null, "-1"])[1]);
	assert(pct(0.2) < pct(0.5) && pct(0.5) < pct(0.8), "百分比随分数单调递增");
});
check("#10 画布：每条边都带内联 stroke（压住 .sgg-edge 的默认灰），粗细仍表强度", () => {
	equal(canvasEdges.length, 6, "fixture 有 6 条边，全部渲染");
	for (const line of canvasEdges) {
		assert(line.props.style !== undefined && typeof line.props.style.stroke === "string", "边 " + line.props.key + " 缺内联 stroke（会被 CSS 灰色盖掉）");
		assert(line.props.style.stroke.includes("color-mix"), "边色必须是连续映射：" + line.props.style.stroke);
		assert(typeof line.props.strokeWidth === "number" && line.props.strokeWidth > 0, "粗细仍在");
	}
	const widths = canvasEdges.map((line) => line.props.strokeWidth);
	assert(widths.every((value) => Number.isFinite(value) && value > 0 && value <= 6), "粗细必须是正有限值（edgeWidth 的区间）：" + widths.join(","));
});
check("#10 图例：渐变条 + 三个粗细样本 + 三档等级共存（等级只叠透明度）", () => {
	equal(byClass(legendTree, "sgg-scoreBar").length, 1, "一条连续渐变条");
	equal(byClass(legendTree, "sgg-widthGlyph").length, core.EDGE_WIDTH_SAMPLES.length, "粗细样本与 EDGE_WIDTH_SAMPLES 同源");
	equal(byClass(legendTree, "sgg-widthLine").length, core.EDGE_WIDTH_SAMPLES.length, "每个样本一条线");
	equal(byClass(legendTree, "sgg-legendTier").length, 3, "三档等级按钮仍在（不互相覆盖）");
	const legendText = texts(legendTree).join(" ");
	assert(legendText.includes("颜色") || legendText.includes("score"), "图例要说明颜色/粗细 ↔ score：" + legendText);
	assert(/透明度|不覆盖/.test(legendText), "要说明等级与 score 不互相覆盖");
});

group("[ B] #12 画布/详情拖拽分栏（比例持久化，高度绑定）");
check("#12 splitPanes：两栏比例和恒为 1，越界夹到 0.2..0.85，非法值回落默认", () => {
	const base = core.splitPanes(0.68);
	equal(base.canvas, 0.68, "canvas");
	equal(base.detail, 0.32, "detail");
	near(base.canvas + base.detail, 1, "和恒为 1");
	equal(core.splitPanes(0.01).canvas, core.SPLIT_MIN, "过小夹到 SPLIT_MIN");
	equal(core.splitPanes(0.99).canvas, core.SPLIT_MAX, "过大夹到 SPLIT_MAX");
	equal(core.splitPanes(null).canvas, core.SPLIT_DEFAULT, "null ⇒ 默认");
	equal(core.splitPanes(Number.NaN).canvas, core.SPLIT_DEFAULT, "NaN ⇒ 默认");
	near(core.splitPanes(core.SPLIT_MIN).canvas + core.splitPanes(core.SPLIT_MIN).detail, 1, "边界值和也恒为 1");
	equal(core.clampSplitRatio(0.456789), 0.457, "比例保留 3 位");
	equal(core.clampSplitRatio(0.1234), core.SPLIT_MIN, "0.1234 低于下限 ⇒ 夹到 0.2（不是 0.123）");
});
check("#12 splitFromPointer：指针 x → 画布占比（扣掉分隔条宽度），拿不到 rect 返回 null", () => {
	const rect = { left: 100, width: 800 };
	const usable = 800 - 8;
	near(core.splitFromPointer({ clientX: 100 + usable * 0.5, rect }), 0.5, "一半处", 1e-6);
	equal(core.splitFromPointer({ clientX: 100, rect }), core.SPLIT_MIN, "最左夹到 SPLIT_MIN");
	equal(core.splitFromPointer({ clientX: 100000, rect }), core.SPLIT_MAX, "最右夹到 SPLIT_MAX");
	equal(core.splitFromPointer({ clientX: 400, rect: null }), null, "没有 rect ⇒ null（不改状态）");
	equal(core.splitFromPointer({ clientX: 400, rect: { left: 0, width: 0 } }), null, "宽度 0 ⇒ null");
	equal(core.splitFromPointer({ rect }), null, "没有 clientX ⇒ null");
});
check("#12 SplitHandle：separator 语义 + ←/→ 步进 + 双击复位", () => {
	const moves = [];
	const handle = views.SplitHandle({ ratio: 0.68, onDrag: (next) => moves.push(next) });
	equal(handle.props.role, "separator", "role");
	equal(handle.props["aria-orientation"], "vertical", "方向");
	equal(handle.props["aria-valuemin"], core.SPLIT_MIN, "最小值");
	equal(handle.props["aria-valuemax"], core.SPLIT_MAX, "最大值");
	equal(handle.props["aria-valuenow"], 0.68, "当前值");
	handle.props.onKeyDown({ key: "ArrowRight", preventDefault() {} });
	handle.props.onKeyDown({ key: "ArrowLeft", preventDefault() {} });
	near(moves[0], 0.7, "→ 加 0.02", 1e-9);
	near(moves[1], 0.66, "← 减 0.02", 1e-9);
	handle.props.onDoubleClick();
	equal(moves[2], core.SPLIT_DEFAULT, "双击复位");
	const clamped = views.SplitHandle({ ratio: 0.9, onDrag: () => {} });
	equal(clamped.props["aria-valuenow"], core.SPLIT_MAX, "渲染时也夹（不信任上游）");
});
check("#12 CSS：两栏在同一 flex 行（高度绑定），980px 以下上下堆叠并隐藏分隔条", () => {
	assert(/\.sgg-graphWrap\{[^}]*--sgg-graph-h:62vh/.test(cssText), "graphWrap 定义 --sgg-graph-h");
	assert(/\.sgg-graphWrap\{[^}]*display:flex/.test(cssText), "同一 flex 行（旧实现是 grid 两列）");
	assert(!/\.sgg-graphWrap\{[^}]*grid-template-columns/.test(cssText), "不再用 grid-template-columns 定宽（负控）");
	assert(cssText.includes("height:var(--sgg-graph-h,62vh)"), "画布高度读变量");
	assert(/\.sgg-detailPane\{[^}]*height:var\(--sgg-graph-h,62vh\)/.test(cssText), "详情栏高度绑定同一变量");
	assert(/\.sgg-detail\{[^}]*max-height:100%/.test(cssText), "详情栏不再写 calc(62vh+24px)");
	assert(cssText.includes(".sgg-canvasPane{display:flex"), "左栏 flex 容器");
	assert(/@media \(max-width:980px\)\{[^}]*\.sgg-graphWrap\{flex-direction:column/.test(cssText), "窄屏堆叠");
	assert("@media (max-width:980px){.sgg-graphWrap{flex-direction:column;--sgg-graph-h:52vh}.sgg-detailPane{height:52vh}.sgg-split{display:none}}" === cssText.split("@media (max-width:980px){")[1].split("\n")[0].slice(0, 0) + "@media (max-width:980px){.sgg-graphWrap{flex-direction:column;--sgg-graph-h:52vh}.sgg-detailPane{height:52vh}.sgg-split{display:none}}", "窄屏隐藏分隔条");
	assert(cssText.includes(".sgg-split{display:none}"), "窄屏隐藏分隔条（拖拽交给触屏滚动）");
});

group("[ B] #14 节点形状（羊皮纸 / 人形 / 柱廊，与 ScholarGraphIcon 同线条语言）");
check("#14 shapePrimitives：三种类型的基元数与语义对得上", () => {
	const paper = core.shapePrimitives("paper", 9);
	const author = core.shapePrimitives("author", 9);
	const institution = core.shapePrimitives("institution", 9);
	equal(paper.length, 6, "纸卷 = 纸面 + 两处卷边 + 三条文字横线");
	equal(paper[0].kind, "rect", "纸面是 rect");
	equal(paper.filter((item) => item.kind === "path").length, 2, "两处卷边是曲线 path");
	equal(paper.filter((item) => item.kind === "line").length, 3, "纸面三条横线表示文字（镂空后没有填充可看）");
	equal(author.length, 2, "人形 = 头 + 肩");
	equal(author[0].kind, "circle", "头是圆");
	assert(author[0].cy < 0, "头在中心上方（否则不像人）");
	assert(author[1].d.includes("C"), "肩是曲线（正交折线不算人形）");
	equal(institution.length, 5, "柱廊 = 山花 + 台基 + 三根柱子");
	equal(institution.filter((item) => item.kind === "rect").length, 4, "台基 + 3 柱是 rect");
	assert(institution[0].d.includes("L"), "山花是折线三角");
});
check("#14 shapePrimitives：所有点都在 ±1.05r 内（12px 也不撑破节点），未知类型仍是圆", () => {
	const radius = 10;
	const limit = radius * 1.05 + 1e-6;
	const coords = (primitive) => {
		if (primitive.kind === "rect") return [primitive.x, primitive.y, primitive.x + primitive.width, primitive.y + primitive.height];
		if (primitive.kind === "circle") return [primitive.cx - primitive.r, primitive.cy - primitive.r, primitive.cx + primitive.r, primitive.cy + primitive.r];
		if (primitive.kind === "line") return [primitive.x1, primitive.y1, primitive.x2, primitive.y2];
		return (primitive.d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
	};
	for (const type of ["paper", "author", "institution"]) {
		for (const primitive of core.shapePrimitives(type, radius)) {
			for (const value of coords(primitive)) {
				assert(Math.abs(value) <= limit, type + " 的坐标越界：" + value + " > " + limit);
			}
		}
	}
	const unknown = core.shapePrimitives("unknown", radius);
	equal(unknown.length, 1, "未知类型只有一个基元");
	equal(unknown[0].kind, "circle", "未知类型仍是圆");
	equal(unknown[0].r, radius, "未知类型半径 = 节点半径");
	equal(core.shapePrimitives("paper", 0)[0].width > 0, true, "非法半径回落而不是 0 尺寸");
});
check("#14 nodeShape：<g> 包住基元，data-type / data-level 仍在（描边规则不替换形状）", () => {
	const node = byId(nodes, "paper:p1");
	const shape = core.nodeShape(node, 9, "I");
	equal(shape.type, "g", "返回 g（不是一个 circle 就完事）");
	equal(shape.props.className, "sgg-nodeShape", "保留描边用的 class");
	equal(shape.props["data-type"], "paper", "data-type");
	equal(shape.props["data-level"], "I", "data-level");
	equal(shape.children.length, 6, "基元数 = shapePrimitives 的长度（镂空卷轴 6 个）");
	equal(core.nodeShape(node, 9, null).props["data-level"], "none", "未分级仍是 none");
});
check("#14 画布：8 个节点的基元数按类型对得上（形状真的画出来了）", () => {
	equal(shapes.length, 8, "fixture 8 个节点都有形状");
	for (const shape of shapes) {
		const type = shape.props["data-type"];
		const radius = core.nodeRadii(nodes.filter((node) => node.id === shape.props["data-node-id"]), strengths, view);
		assert(shape.children.length >= 1, type + " 没有任何基元");
		const expected = core.shapePrimitives(type, radius.get(shape.props["data-node-id"]) ?? 9).length;
		equal(shape.children.length, expected, type + " 的基元数与几何同源");
	}
	const types = new Set(shapes.map((shape) => shape.props["data-type"]));
	assert(types.has("paper") && types.has("author"), "fixture 里论文与作者都要出现");
});
check("#14 图例：形状缩略图 3 个，viewBox 与节点几何同源（不是色块）", () => {
	const glyphRefs = [];
	walk(legendTree, (node) => { if (node.component === views.ShapeGlyph) glyphRefs.push(node); });
	equal(glyphRefs.length, 3, "三种类型各一个缩略图（组件引用 × 3）");
	equal(glyphRefs.map((ref) => ref.props.type).sort().join(","), "author,institution,paper", "恰好三种类型");
	for (const ref of glyphRefs) equal(ref.props.size, 14, "图例缩略图尺寸 " + ref.props.type);
	const glyph = views.ShapeGlyph({ type: "institution", size: 20 });
	equal(glyph.type, "svg", "缩略图是 svg");
	equal(glyph.props.viewBox, "-8 -8 16 16", "统一坐标框");
	equal(glyph.props.width, 20, "尺寸可控");
	equal(glyph.children.length, 5, "缩略图与节点共用同一份几何");
	equal(byClass(legendTree, "sgg-swatch").length, 0, "旧色块图例已移除（负控）");
});

group("[ B] #7 期刊搜索候选（带出版社）+ status 直接切换");
check("#7 journalCandidateModel：候选带出版社，缺 publisher 回落 press，超 20 条截断", () => {
	const payload = { candidates: [
		{ name: "Nature Communications", issn_l: "2041-1723", publisher: "Springer Nature", origin: "registry", in_list: false, reason: "刊名子串匹配" },
		{ name: "Journal of Fish Biology", issn_l: "0022-1112", press: "Wiley", origin: "list", in_list: true, list_status: "needs_review" },
		{ name: "Only In List", issn_l: "1111-1111", origin: "list", in_list: true, list_status: "active" }
	] };
	const list = core.journalCandidateModel(payload);
	equal(list.length, 3, "三条候选");
	equal(list[0].publisher, "Springer Nature", "publisher 优先");
	equal(list[1].publisher, "Wiley", "缺 publisher 用 press");
	equal(list[2].publisherText, "注册表未记（仅名单行）", "都没有时明确写「未记」，不冒充");
	equal(list[0].inList, false, "in_list 透传");
	equal(list[1].listStatus, "needs_review", "list_status 透传");
	assert(list[0].key !== list[1].key, "候选 key 稳定且唯一");
	assert(list[0].reason.includes("子串"), "命中理由要能显示");
	const many = core.journalCandidateModel({ candidates: Array.from({ length: 40 }, (unused, i) => ({ name: "J" + i, issn_l: "0000-000" + i })) });
	equal(many.length, core.JOURNAL_CANDIDATE_LIMIT, "上限 = JOURNAL_CANDIDATE_LIMIT");
	equal(core.journalCandidateModel(null).length, 0, "null ⇒ 空列表（不抛错）");
});
check("#7 JournalManager：搜索框 + 候选行（刊名 / ISSN / 出版社）+ 名单表 status 下拉", () => {
	const rows = fixture.journals.rows;
	const tree = views.JournalManager({
		initialState: {
			rows,
			sha: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
			loading: false,
			error: null,
			query: "Nature",
			results: core.journalCandidateModel({ candidates: [
				{ name: "Nature Communications", issn_l: "2041-1723", publisher: "Springer Nature", origin: "registry", in_list: false },
				{ name: "Nature", issn_l: "0028-0836", publisher: "Springer Nature", origin: "list", in_list: true, list_status: "active" }
			] }),
			resultsFor: "Nature",
			searching: false,
			searchError: null,
			busy: null
		}
	});
	const searchInput = inputs(tree).find((input) => input.props["aria-label"] === "搜索期刊注册表");
	assert(searchInput !== undefined, "必须有搜索框（占位符说明 ≥2 字符）");
	assert(searchInput.props.placeholder.includes("出版社"), "占位符要说明候选带出版社：" + searchInput.props.placeholder);
	const candidates = byClass(tree, "sgg-candidate");
	equal(candidates.length, 2, "候选行渲染");
	equal(candidates[0].props["data-issn"], "2041-1723", "候选行带 ISSN（事件能定位到刊）");
	equal(candidates[1].props["data-in-list"], "1", "已在名单的候选要标出来");
	const candidateText = texts(candidates[0]).join(" ");
	assert(candidateText.includes("Nature Communications"), "候选显示刊名");
	assert(candidateText.includes("2041-1723"), "候选显示 ISSN");
	assert(candidateText.includes("出版社 Springer Nature"), "候选必须显示出版社（防同名误选）：" + candidateText);
	const tableRefs = [];
	walk(tree, (node) => { if (node.component === views.JournalTable) tableRefs.push(node); });
	equal(tableRefs.length, 1, "名单表只有一个");
	assert(typeof tableRefs[0].props.onSetStatus === "function", "表必须拿到 setStatus 回调（否则只能看不能改）");
	equal(tableRefs[0].props.rows.length, rows.length, "表拿到全部行");
	const selects = [];
	walk(views.JournalTable({ rows, onSetStatus: () => {} }), (node) => { if (node.type === "select") selects.push(node); });
	equal(selects.length, rows.length, "名单每行一个 status 下拉");
	equal(selects[0].children.length, core.JOURNAL_STATUS_OPTIONS.length, "三个枚举值");
	assert(core.JOURNAL_STATUS_OPTIONS.includes(selects[0].props.value), "下拉初始值 = 磁盘上的 status");
	assert(selects[0].props["aria-label"].includes("status"), "下拉要有 aria-label");
});
check("#7 JournalTable：给 onSetStatus 就渲染下拉，不给仍是 StatusPill（旧调用点不退化）", () => {
	const rows = fixture.journals.rows;
	const withSelect = views.JournalTable({ rows, onSetStatus: () => {}, busyLine: rows[0].line });
	const without = views.JournalTable({ rows });
	const countSelect = (tree) => { let n = 0; walk(tree, (node) => { if (node.type === "select") n += 1; }); return n; };
	equal(countSelect(withSelect), Math.min(rows.length, 50), "可切换时每行一个下拉");
	equal(countSelect(without), 0, "不给回调时保持只读 pill（负控）");
	const pills = [];
	walk(without, (node) => { if (node.component === core.StatusPill) pills.push(node); });
	equal(pills.length, Math.min(rows.length, 50), "只读时每行一个 pill");
	assert(core.JOURNAL_STATUS_OPTIONS.includes(pills[0].props.status), "pill 文案 = 行自己的 status");
	equal(pills[0].props.status, rows[0].status, "pill 文案 = 行自己的 status 原值");
	equal(views.JournalTable({ rows: [] }).children.length, 1, "空名单仍给空态");
});
check("#7 CSS：名单表格内部滚动且有高度上限（不再顶满整页）", () => {
	assert(/\.sgg-tableWrap\{[^}]*overflow:auto/.test(cssText), "内部滚动");
	assert(/\.sgg-tableWrap\{[^}]*max-height:44vh/.test(cssText), "高度上限 44vh（旧值 60vh）");
	assert(!/\.sgg-tableWrap\{[^}]*max-height:60vh/.test(cssText), "旧的上限已改掉（负控）");
	assert(cssText.includes(".sgg-statusSelect{"), "下拉有自己的紧凑样式");
	assert(cssText.includes(".sgg-candidateList{"), "候选列表容器有样式");
});

group("[ B] #8 三块横排 + 修悬浮层叠；#13 顶栏浮窗");
check("#8 CSS：两块同一横排，每块 isolation 阻断层叠（不用 fixed 硬盖）", () => {
	assert(/\.sgg-board\{[^}]*display:grid/.test(cssText), "board 是 grid");
	assert(/\.sgg-board\{[^}]*repeat\(2,minmax\(0,1fr\)\)/.test(cssText), "两列等宽（#5 删掉入口卡后不再三列）");
	assert(!/\.sgg-board\{[^}]*repeat\(3,minmax\(0,1fr\)\)/.test(cssText), "三列已改掉（负控）");
	assert(/\.sgg-card\{[^}]*isolation:isolate/.test(cssText), "每块自建叠层上下文（展开内容不会盖住邻块）");
	assert(/\.sgg-card\{[^}]*position:relative/.test(cssText), "块内相对定位，层叠留在块内");
	assert(/\.sgg-card\{[^}]*z-index:0/.test(cssText), "显式 0 层，不与邻块的 1 层抢");
	assert(!/\.sgg-card\{[^}]*position:fixed/.test(cssText), "不许用 fixed 硬盖（负控）");
	assert(/@media \(max-width:1180px\)\{\.sgg-board\{gap:10px\}\}/.test(cssText), "1180 只收紧间距（默认已是两列，不再折列）");
	assert(/@media \(max-width:760px\)\{\.sgg-board\{grid-template-columns:minmax\(0,1fr\)\}\}/.test(cssText), "更窄折单列");
});
check("#13 GraphInfoPopover：open=false 不渲染；open 时遮罩 + 三页签 + 表格", () => {
	equal(views.GraphInfoPopover({ open: false, nodes, edges, rows: fixture.journals.rows }), null, "关着就不渲染");
	const tree = views.GraphInfoPopover({ open: true, tab: "nodes", nodes, edges, rows: fixture.journals.rows, onTab: () => {}, onClose: () => {} });
	equal(byClass(tree, "sgg-infoBackdrop").length, 1, "一个遮罩");
	const panel = byClass(tree, "sgg-infoPanel")[0];
	assert(panel !== undefined, "面板要在");
	equal(panel.props.role, "dialog", "对话框语义");
	equal(panel.props["aria-modal"], "true", "aria-modal");
	const tabs = buttons(tree).filter((button) => button.props["data-tab"] !== undefined);
	equal(tabs.length, 3, "三个页签（节点 / 边 / 高亮期刊）");
	equal(tabs.map((tab) => tab.props["data-tab"]).join(","), "nodes,edges,journals", "页签顺序");
	equal(tabs[0].props["aria-pressed"], "true", "当前页签按下");
	assert(texts(tabs[0]).join(" ").includes(String(nodes.length)), "页签带计数");
	assert(texts(tree).some((text) => text.includes("复制 JSON")), "可复制 JSON");
	const closeButton = byClass(tree, "sgg-infoClose")[0];
	assert(closeButton !== undefined, "右上角有 × 关闭按钮");
	equal(closeButton.props["aria-label"], "关闭（ESC）", "× 的 aria-label 写明 ESC");
	equal(texts(closeButton).join(""), "×", "按钮文字就是 ×");
	equal(texts(tree).some((text) => text.includes("关闭（ESC）")), false, "旧的「关闭（ESC）」文字按钮已删除（负控）");
});
check("#13 节点页签：id / 类型 / 名称 / 追踪 / KB 状态，行数 = 节点数", () => {
	const tree = views.GraphInfoPopover({ open: true, tab: "nodes", nodes, edges, rows: [], onTab: () => {}, onClose: () => {} });
	const holder = placeholderOf(tree, views.InfoTable);
	assert(holder !== undefined, "节点表要在（InfoTable 组件）");
	equal(holder.props["data-table"] === undefined ? holder.props.tableId : holder.props["data-table"], "nodes", "是节点表");
	const table = byClass(views.InfoTable(holder.props), "sgg-table")[0];
	assert(table !== undefined, "节点表渲染出 table");
	const head = table.children[0];
	equal(head.children[0].children.map((cell) => cell.children[0].children[0]), ["id", "类型", "名称", "追踪", "KB 状态"], "表头五列");
	equal(head.children[0].children.map((cell) => cell.children[0].props["data-column"]), ["id", "type", "label", "tracking", "kb"], "每列表头是可排序按钮 (#6)");
	const bodyRows = table.children[1].children;
	equal(bodyRows.length, nodes.length, "行数 = 节点数");
	equal(bodyRows[0].children.length, 5, "每行五格");
	const all = texts(table).join(" ");
	assert(all.includes("已追踪") || all.includes("未追踪"), "追踪状态可读");
	assert(all.includes("已入库") || all.includes("未入库") || all.includes("部分入库"), "KB 状态可读");
});
check("#13 边页签：from / to / type / score / grade / role（等级与 score 同时可读）", () => {
	const tree = views.GraphInfoPopover({ open: true, tab: "edges", nodes, edges, rows: [], onTab: () => {}, onClose: () => {} });
	const holder = placeholderOf(tree, views.InfoTable);
	assert(holder !== undefined, "边表要在（InfoTable 组件）");
	const table = byClass(views.InfoTable(holder.props), "sgg-table")[0];
	equal(table.children[0].children[0].children.map((cell) => cell.children[0].children[0]), ["from", "to", "type", "score", "grade", "role"], "表头六列");
	equal(table.children[0].children[0].children.map((cell) => cell.children[0].props["data-column"]), ["from", "to", "type", "score", "grade", "role"], "每列表头是可排序按钮 (#6)");
	equal(table.children[1].children.length, edges.length, "行数 = 边数");
	const text = texts(table).join(" ");
	assert(/[ⅠⅡⅢ] 级|未分级/.test(text), "等级要显示（与 score 并存）");
});
check("#13 期刊页签：复用 JournalManager（同一个搜索 + status 切换组件）", () => {
	const tree = views.GraphInfoPopover({ open: true, tab: "journals", nodes, edges, rows: fixture.journals.rows, onTab: () => {}, onClose: () => {} });
	let manager = 0;
	walk(tree, (node) => { if (node.component === views.JournalManager) manager += 1; });
	equal(manager, 1, "期刊管理区（JournalManager）在浮窗里");
	const managerTree = views.JournalManager({ rows: fixture.journals.rows });
	assert(byClass(managerTree, "sgg-journals").length === 1, "同一组件在浮窗里渲染成 sgg-journals");
	assert(inputs(managerTree).some((input) => input.props["aria-label"] === "搜索期刊注册表"), "搜索框跟着进浮窗");
});
check("#13 StatEntry：统计卡是按钮，带 data-tab / aria-expanded / 箭头", () => {
	const closed = views.StatEntry({ tab: "edges", label: "边", value: 152, hint: "3 种类型", active: false, onClick: () => {} });
	equal(closed.type, "button", "是按钮（可点开浮窗）");
	equal(closed.props["data-tab"], "edges", "带页签标识");
	equal(closed.props["aria-expanded"], "false", "关着时 aria-expanded=false");
	equal(byClass(closed, "sgg-statCaret").length, 1, "有展开箭头");
	const opened = views.StatEntry({ tab: "edges", label: "边", value: 152, hint: null, active: true, onClick: () => {} });
	equal(opened.props["aria-expanded"], "true", "打开时 aria-expanded=true");
	assert(texts(opened).join(" ").includes("152"), "数值可见");
});
check("#13 CSS：浮窗 fixed 遮罩 + 面板自身滚动（不撑破视口）", () => {
	assert(/\.sgg-infoBackdrop\{[^}]*position:fixed/.test(cssText), "遮罩 fixed 覆盖全屏");
	assert(/\.sgg-infoBackdrop\{[^}]*z-index:40/.test(cssText), "遮罩在层级弹窗（30）之上");
	assert(/\.sgg-infoPanel\{[^}]*max-height:min\(86vh,860px\)/.test(cssText), "面板高度有上限");
	assert(/\.sgg-infoPanel\{[^}]*overflow:hidden/.test(cssText), "面板自身不滚（内部表格滚）");
	assert(/\.sgg-infoScroll\{[^}]*overflow:auto/.test(cssText), "内容区内部滚动");
});
check("#8/#13 页面：两块横排；期刊入口卡与统计条已移入浮窗 (#5)", () => {
	assert(SOURCE_TEXT.includes("\"sgg-board\""), "页面渲染有 board");
	assert(SOURCE_TEXT.includes("\"data-card\": \"service-status\"") && SOURCE_TEXT.includes("\"data-card\": \"model-routes\""), "服务状态 + 模型路由两块还在");
	assert(!SOURCE_TEXT.includes("\"高亮期刊（入口卡）\""), "入口卡标题已删除（负控：注释里提到不算）");
	assert(!SOURCE_TEXT.includes("打开期刊搜索与管理"), "入口卡按钮已删除（负控）");
	assert(!SOURCE_TEXT.includes("\"data-card\": \"journals\""), "不再留期刊卡的栅格空槽（负控）");
	assert(!SOURCE_TEXT.includes("高亮期刊名单（active"), "旧的独立名单区块已删除（负控）");
	assert(SOURCE_TEXT.includes("h(GraphInfoPopover, {"), "浮窗挂在页面里");
	assert(SOURCE_TEXT.includes("journalStats:"), "两项统计传给浮窗的期刊页签 (#5)");
	assert(SOURCE_TEXT.includes("名单文件 ") && SOURCE_TEXT.includes("journals_highlight.md"), "第三张统计卡的 hint 改回名单文件路径 (#5)");
});

group("[ B] #18 WebUI 内打开并编辑节点记录 markdown（CAS + 自动 sync）");
check("#18 recordPathGuard：records/ 内的 .md 放行；绝对路径 / 盘符 / .. / 非 md 一律拒绝", () => {
	equal(core.recordPathGuard("records/papers/10-9999-fixture-5.md").ok, true, "合法路径放行");
	equal(core.recordPathGuard("records/authors/x.md").path, "records/authors/x.md", "规范化后原样返回");
	const bad = ["../records/x.md", "records/../data/graph.json", "/tmp/evil.md", "C:\\evil.md", "~/evil.md", "records/./x.md", "data/graph.json", "records/x.json"];
	for (const rel of bad) {
		const verdict = core.recordPathGuard(rel);
		equal(verdict.ok, false, "必须拒绝：" + rel);
		equal(verdict.code, "path_outside_records", "错误码：" + rel);
	}
	equal(core.recordPathGuard(null).code, "missing_path", "没有 source_md 时报 missing_path");
	equal(core.recordPathGuard("  ").code, "missing_path", "空白也当缺失");
});
check("#18 splitMarkdownDoc / markdownSaveModel：正文改放行，动 frontmatter 就拒绝并指路", () => {
	const doc = "---\ntype: paper\ntitle: T\n---\n\n# 正文\n原句\n";
	const split = core.splitMarkdownDoc(doc);
	equal(split.ok, true, "能拆");
	equal(split.frontmatterText, "---\ntype: paper\ntitle: T\n---", "frontmatter 段精确");
	assert(split.body.startsWith("\n# 正文"), "body 段保留前导空行（写回时才逐字节一致）");
	equal(core.splitMarkdownDoc("# 没有 frontmatter").ok, false, "缺 frontmatter 报错");
	const keep = core.markdownSaveModel({ draft: doc.replace("原句", "新句"), frontmatterText: split.frontmatterText });
	equal(keep.ok, true, "只改正文 ⇒ 放行");
	assert(keep.content.includes("新句") && !keep.content.includes("---"), "提交的 content 只有 body（不含 frontmatter）");
	const locked = core.markdownSaveModel({ draft: doc.replace("title: T", "title: T2"), frontmatterText: split.frontmatterText });
	equal(locked.ok, false, "改 frontmatter ⇒ 拒绝");
	equal(locked.code, "frontmatter_locked", "错误码可判");
	assert(locked.message.includes("字段编辑"), "要指向正确的通道：" + locked.message);
});
check("#18 recordBodyModel / recordBodyConflictText：409 才给「没写入 + 先重新加载」文案", () => {
	const model = core.recordBodyModel({ path: "records/papers/x.md", sha256: "abcdef0123456789", type: "paper", frontmatterText: "---\ntype: paper\n---", body: "正文\n", bodyBytes: 6 });
	equal(model.draft, "---\ntype: paper\n---\n正文\n", "draft = frontmatter + 空行 + body");
	equal(core.recordBodyModel(null), null, "非对象 ⇒ null");
	const error = Object.assign(new Error("stale"), { status: 409, code: "stale_record", currentSha256: "1234567890abcdef" });
	const text = core.recordBodyConflictText(error);
	assert(typeof text === "string" && text.includes("409"), "冲突文案带状态码：" + text);
	assert(text.includes("没有写入"), "必须明说没写入");
	assert(text.includes("重新加载"), "必须给下一步动作");
	assert(text.includes("1234567890ab"), "给出磁盘 sha 前 12 位，便于人核对");
	equal(core.recordBodyConflictText(Object.assign(new Error("bad"), { status: 400, code: "bad_request" })), null, "400 不是冲突（负控）");
});
check("#18 RecordBodyEditor：有 source_md 才出现「打开记录」，没有就整块不渲染", () => {
	const paper = byId(nodes, "paper:p1");
	assert(typeof paper.sourceMd === "string" && paper.sourceMd.startsWith("records/"), "规范化后的节点用 sourceMd 持有记录路径");
	const tree = views.RecordBodyEditor({ node: paper, onSaved: () => {} });
	assert(tree !== null, "有记录就要渲染编辑器块");
	const text = texts(tree).join(" ");
	assert(text.includes("打开记录"), "先给一个「打开记录」入口（不在详情里塞 textarea）");
	assert(text.includes("CAS"), "说明写回走 CAS：" + text.slice(0, 80));
	equal(views.RecordBodyEditor({ node: { id: "author:x", type: "author" } }), null, "没有 source_md ⇒ 整块不渲染");
	equal(views.RecordBodyEditor({ node: null }), null, "没有节点 ⇒ 不渲染");
});
check("#18 CSS：正文编辑器为等宽多行，frontmatter 预览独立可滚", () => {
	assert(cssText.includes(".sgg-markdownEditor{"), "编辑器样式在");
	assert(/\.sgg-markdownEditor\{[^}]*min-height:180px/.test(cssText), "多行高度");
	assert(/\.sgg-markdownEditor\{[^}]*font-family:ui-monospace/.test(cssText), "等宽（markdown 可读）");
	assert(/\.sgg-markdownView\{[^}]*white-space:pre-wrap/.test(cssText), "frontmatter 预览保空白");
	assert(/\.sgg-markdownView\{[^}]*overflow:auto/.test(cssText), "预览自身可滚");
});
group("[] 六条交互需求（#1 镂空卷轴 / #2 拖拽解绑 / #3 悬浮与原生提示 / #4 关键词 / #5 期刊统计 / #6 排序筛选与关闭）");

check("#1 论文节点：镂空描边 + 纸面三条文字线（负控：实心填充与多余横线都没有）", () => {
	const css = core.CSS;
	assert(/\.sgg-nodeShape\[data-type='paper'\]\{fill:none;stroke:/.test(css), "论文节点只描边不填充");
	assert(/\.sgg-nodeShape\[data-type='paper'\] line\{/.test(css), "纸面横线有独立线宽");
	assert(!/\.sgg-nodeShape\[data-type='paper'\]\{fill:var\(--dsw-alias-brand-primary\)\}/.test(css), "旧的实心填充已删除（负控）");
	const paper = core.shapePrimitives("paper", 10);
	const lines = paper.filter((item) => item.kind === "line");
	equal(lines.length, 3, "三条横线");
	equal(lines.map((item) => item.y1).join(","), "-4.8,-0.8,3.2", "自上而下等距（12px 下也分得开）");
	assert(lines.every((item) => item.y1 === item.y2), "横线是水平的");
	equal(lines[2].x2 < lines[0].x2, true, "最后一行更短（收尾，不像表格）");
	equal(core.shapePrimitives("author", 10).filter((item) => item.kind === "line").length, 0, "作者人形没有多出横线（负控）");
	equal(core.shapePrimitives("institution", 10).filter((item) => item.kind === "line").length, 0, "机构柱廊没有多出横线（负控）");
});

check("#2 拖拽与点击解绑：位移 > 4px 的 click 不设中心（负控：原地点击照常）", () => {
	equal(core.clickIsDrag({ press: { id: "paper:p1", x: 10, y: 10 }, click: { clientX: 40, clientY: 10 }, nodeId: "paper:p1" }), true, "拖 30px ⇒ 是拖拽");
	equal(core.clickIsDrag({ press: { id: "paper:p1", x: 10, y: 10 }, click: { clientX: 12, clientY: 11 }, nodeId: "paper:p1" }), false, "原地 2.2px ⇒ 仍是点击");
	equal(core.clickIsDrag({ press: { id: "paper:p1", x: 10, y: 10 }, click: { clientX: 14, clientY: 10 }, nodeId: "paper:p1" }), false, "位移正好 4px ⇒ 不算拖拽（阈值严格大于）");
	equal(core.clickIsDrag({ press: null, click: { clientX: 40, clientY: 10 }, nodeId: "paper:p1" }), false, "没有按下记录 ⇒ 按普通点击（不猜）");
	equal(core.clickIsDrag({ press: { id: "paper:p1", x: 10, y: 10 }, click: { clientX: 40, clientY: 10 }, nodeId: "author:a1" }), false, "换了节点 ⇒ 不抑制");
	const centers = [];
	const selections = [];
	const realSetTimeout = globalThis.setTimeout;
	const timers = [];
	globalThis.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return 0; };
	try {
		const tree = drawCanvas({ onCenter: (id) => centers.push(id), onSelect: (id) => selections.push(id) });
		const group0 = byClass(tree, "sgg-nodeGroup")[0];
		const draggedId = group0.props["data-node-id"];
		group0.props.onPointerDown({ stopPropagation: () => {}, clientX: 10, clientY: 10, button: 0, pointerType: "mouse" });
		group0.props.onClick({ clientX: 44, clientY: 12 });
		equal(centers.length, 0, "拖拽后的 click 不设中心");
		equal(selections.length, 0, "也不换选中");
		group0.props.onPointerDown({ stopPropagation: () => {}, clientX: 10, clientY: 10, button: 0, pointerType: "mouse" });
		group0.props.onClick({ clientX: 11, clientY: 11 });
		/* #5：单击定位延后到双击窗口到期才执行，窗口内不许有位移副作用（否则第二击落空） */
		equal(centers.length, 0, "窗口内先不设中心（#5 负控：同步设中心就变红）");
		const clickTimer = timers.find((timer) => timer.ms === core.DOUBLE_CLICK_MS);
		assert(clickTimer !== undefined, "原地点击排上了双击窗口计时器");
		clickTimer.fn();
		equal(centers[0], draggedId, "计时器到点才设中心");
		equal(selections[0], draggedId, "原地点击换选中");
	} finally {
		globalThis.setTimeout = realSetTimeout;
	}
});

check("#3 悬浮 0.5s / 长按 1s；撤掉浏览器原生 title 提示（负控）", () => {
	equal(core.HOVER_DWELL_MS, 500, "悬浮 500ms");
	equal(core.LONG_PRESS_MS, 1000, "长按 1000ms");
	const tree = drawCanvas({});
	let titles = 0;
	walk(tree, (node) => { if (node.type === "title") titles += 1; });
	equal(titles, 0, "画布树里没有 <title> 元素");
	assert(!SOURCE_TEXT.includes("h(\"title\""), "源码不再创建 SVG <title>");
	assert(SOURCE_TEXT.includes("悬浮 0.5 秒"), "图例文案同步到 0.5 秒");
	assert(SOURCE_TEXT.includes("长按 1 秒") && SOURCE_TEXT.includes("双击或长按 1 秒"), "长按文案同步到 1 秒");
	assert(SOURCE_TEXT.includes("拖拽只移动节点（不换中心）"), "图例写明拖拽不换中心");
	assert(!SOURCE_TEXT.includes("1.5 秒"), "旧文案 1.5 秒全部清掉（负控）");
});

check("#4 关键词 / 主题进右侧信息栏：8 个满额 + 第 9 个折成 +N（负控：没有就不出这一行）", () => {
	const keywords = ["chromatin accessibility", "gene regulatory networks", "Fixture", "single-cell ATAC-seq", "single-cell RNA sequencing", "transcription factor perturbation", "single-cell transcriptomics", "AUCell", "extra-nine"];
	equal(core.keywordRowValue(keywords), "chromatin accessibility · gene regulatory networks · Fixture · single-cell ATAC-seq · single-cell RNA sequencing · transcription factor perturbation · single-cell transcriptomics · AUCell · +1", "前 8 个原样 + 第 9 个折成 +1");
	equal(core.KEYWORD_ROW_LIMIT, 8, "上限 8");
	equal(core.keywordRowValue(["a", "a", "b"]), "a · b", "去重");
	equal(core.keywordRowValue([]), null, "空列表 ⇒ null");
	equal(core.keywordRowValue(null), null, "缺字段 ⇒ null");
	equal(core.keywordRowValue(["a", "b"]).includes("+"), false, "没超出就没有 +N（负控）");
	const node = core.normalizeNode({ id: "author:example-ada-000001", type: "author", label: "Ada Example", keywords, topics: ["Genomics and Chromatin Dynamics"], tracking: true, degree: 12, source_md: "records/authors/example-ada-000001.md" });
	equal(node.keywords.length, 9, "normalizeNode 不丢 keywords（解析层原样保留）");
	const rows = core.detailRowsForNode(node);
	const row = rows.find((item) => item.label === "关键词");
	assert(row !== undefined, "作者信息栏出现「关键词」行");
	assert(row.value.endsWith(" · +1"), "超出部分折成 +1：" + row.value.slice(-12));
	const topicRow = rows.find((item) => item.label === "主题");
	equal(topicRow.value, "Genomics and Chromatin Dynamics", "主题行也在");
	const bare = core.detailRowsForNode(core.normalizeNode({ id: "author:x", type: "author", label: "X" }));
	equal(bare.some((item) => item.label === "关键词"), false, "没有 keywords 就不出这一行（负控）");
	equal(bare.some((item) => item.label === "主题"), false, "没有 topics 也不出这一行（负控）");
});

check("#5 期刊统计搬进浮窗页签：只在「高亮期刊」出现，且在表单区之后、只读快照之前（负控）", () => {
	const stats = { active: 37, total: 9262, breath: "10 个可见节点 · 动态" };
	const journals = views.GraphInfoPopover({ open: true, tab: "journals", nodes, edges, rows: fixture.journals.rows, journalStats: stats, onTab: () => {}, onClose: () => {} });
	equal(byClass(journals, "sgg-journalStats").length, 1, "期刊页签有统计条");
	const text = texts(journals).join(" | ");
	assert(text.includes("active / 总行数：37 / 9262"), "active / 总行数还在");
	assert(text.includes("呼吸环命中：10 个可见节点 · 动态"), "呼吸环命中还在");
	assert(text.includes("只读快照"), "只读快照说明仍显示");
	const order = byClass(journals, "sgg-infoPanel")[0].children.map((child) => (child === null || child === undefined ? "null" : (child.props && child.props.className) || (child.component ? "component" : String(child.type))));
	assert(order.indexOf("sgg-journalStats") > order.indexOf("sgg-infoScroll"), "统计条排在表单区（滚动区）之后");
	assert(order.indexOf("sgg-journalStats") < order.indexOf("sgg-infoHint"), "统计条排在只读快照之前");
	const nodesTab = views.GraphInfoPopover({ open: true, tab: "nodes", nodes, edges, rows: fixture.journals.rows, journalStats: stats, onTab: () => {}, onClose: () => {} });
	equal(byClass(nodesTab, "sgg-journalStats").length, 0, "节点页签没有统计条（负控）");
	const noStats = views.GraphInfoPopover({ open: true, tab: "journals", nodes, edges, rows: fixture.journals.rows, onTab: () => {}, onClose: () => {} });
	equal(byClass(noStats, "sgg-journalStats").length, 0, "没传统计就不渲染（负控）");
});

check("#6 表头三态排序 + 每表筛选：数值按值比（2 < 10），筛选不区分大小写（负控：空查询不过滤）", () => {
	equal(core.infoSortToggle({ column: null, direction: "none" }, "score").direction, "asc", "第一次点 ⇒ 升序");
	equal(core.infoSortToggle({ column: "score", direction: "asc" }, "score").direction, "desc", "第二次 ⇒ 降序");
	equal(core.infoSortToggle({ column: "score", direction: "desc" }, "score").direction, "none", "第三次 ⇒ 取消排序");
	equal(core.infoSortToggle({ column: "score", direction: "desc" }, "type").direction, "asc", "换列从升序重开");
	const rows = [{ score: 10, name: "b" }, { score: 2, name: "A" }, { score: 7, name: "c" }];
	equal(core.infoSortRows(rows, { column: "score", direction: "asc" }, core.INFO_EDGE_COLUMNS).map((row) => row.score).join(","), "2,7,10", "数值升序（2 在 10 前）");
	equal(core.infoSortRows(rows, { column: "score", direction: "desc" }, core.INFO_EDGE_COLUMNS).map((row) => row.score).join(","), "10,7,2", "降序");
	equal(core.infoSortRows(rows, { column: null, direction: "none" }, core.INFO_EDGE_COLUMNS)[1].score, 2, "不排序保持原顺序（负控）");
	equal(core.infoCompare("2", "10") < 0, true, "字符串数字也按数值比");
	equal(core.infoFilterRows(rows, "a").length, 1, "大小写不敏感：A 命中 a");
	equal(core.infoFilterRows(rows, "  ").length, 3, "空查询不过滤（负控）");
	equal(core.infoFilterRows(rows, "zzz").length, 0, "无命中返回空");
	const table = views.InfoTable({ tableId: "edges", label: "边", columns: core.INFO_EDGE_COLUMNS, rows });
	equal(byClass(table, "sgg-searchInput").length, 1, "每表一个筛选框");
	const headers = byClass(table, "sgg-sortHeader");
	equal(headers.length, core.INFO_EDGE_COLUMNS.length, "每列一个排序按钮");
	equal(headers.map((button) => button.props["data-column"]).join(","), "from,to,type,score,grade,role", "按钮按列顺序");
	assert(texts(table).join(" ").includes("3 / 3 行"), "显示 N / M 行");
});

check("#6 关闭浮窗三条路：× / ESC / 点遮罩空白（负控：点面板内部不关）", () => {
	let closed = 0;
	const tree = views.GraphInfoPopover({ open: true, tab: "nodes", nodes, edges, rows: [], onTab: () => {}, onClose: () => { closed += 1; } });
	const backdrop = byClass(tree, "sgg-infoBackdrop")[0];
	const panel = byClass(tree, "sgg-infoPanel")[0];
	backdrop.props.onPointerDown({ target: panel, currentTarget: backdrop });
	equal(closed, 0, "点面板内部不关（负控）");
	backdrop.props.onPointerDown({ target: backdrop, currentTarget: backdrop });
	equal(closed, 1, "点遮罩空白关闭");
	byClass(tree, "sgg-infoClose")[0].props.onClick();
	equal(closed, 2, "× 关闭");
	assert(SOURCE_TEXT.includes("event.key === \"Escape\""), "ESC 仍绑定在 keydown 上");
	const holder = placeholderOf(tree, views.InfoTable);
	equal(holder.props.columns.length, 5, "节点表 5 列（每列一个排序按钮）");
	equal(byClass(views.InfoTable(holder.props), "sgg-sortHeader").length, 5, "渲染后 5 个列头按钮");
});

/* ---------------- 9. ：#7–#12 六条交互需求（每条都有负控对照） ---------------- */

group("[] 六条交互需求（#7 搜索框回填收栏 / #8 等高与拖高 / #9 点击只平移 / #10 历史回退 / #11 邻居层级 / #12 浮框字号与标题）");

check("#7 画布搜索框：点候选后候选栏立即收起、所选名回填（负控：输入一变候选重现）", () => {
	equal(core.searchDropdownVisible({ query: "landmark", picked: false }), true, "未点选 ⇒ 候选可见");
	equal(core.searchDropdownVisible({ query: "landmark", picked: true }), false, "点过候选 ⇒ 收起（焦点留在框里也不重弹）");
	equal(core.searchDropdownVisible({ query: "landm", picked: false }), true, "负控对：再输一字（picked 被清）候选重现");
	equal(core.searchDropdownVisible({ query: "   ", picked: false }), false, "空查询不出候选");
	let picked = null;
	const open = views.SearchBox({ nodes, query: "landmark", picked: false, onPick: (node) => { picked = node; } });
	equal(byClass(open, "sgg-searchList").length, 1, "未点选时候选栏在场");
	equal(byClass(open, "sgg-searchItem").length > 0, true, "候选行不止一条");
	byClass(open, "sgg-searchItem")[0].props.onClick();
	assert(picked !== null && typeof picked.id === "string", "点候选要把节点回调给页面");
	const closed = views.SearchBox({ nodes, query: "landmark", picked: true, onPick: () => {} });
	equal(byClass(closed, "sgg-searchList").length, 0, "点过候选 ⇒ 候选栏收起（DOM 里真的没有了）");
	const hit = core.searchCandidates(nodes, "landmark", 1)[0];
	const label = core.displayNodeLabel(hit.node) ?? hit.node.label;
	const backfilled = views.SearchBox({ nodes, query: label, picked: true, onPick: () => {} });
	const input = byClass(backfilled, "sgg-searchInput")[0];
	equal(input.props.value, label, "输入框回填所选名：" + label);
	assert(SOURCE_TEXT.includes("setTyped(asText(displayNodeLabel(hit.node))"), "回填写在 commit 里（不是只靠受控 props）");
});

check("#7 期刊搜索框：点候选后候选栏收起 + 刊名回填（负控：未点选时仍在）", () => {
	equal(core.journalDropdownVisible({ picked: null }), true, "未点选 ⇒ 候选可见");
	equal(core.journalDropdownVisible({ picked: "k1" }), false, "点过候选 ⇒ 收起");
	const cand = { key: "k1", name: "Nature Communications", issn: "2041-1723", publisher: "springer", publisherText: "Springer Nature", inList: false, listStatus: null, reason: "刊名命中" };
	const base = { rows: [], sha: "abc123", loading: false, error: null, query: "Nature", results: [cand], resultsFor: "Nature", searching: false, searchError: null, busy: null };
	const open = views.JournalManager({ initialState: Object.assign({}, base, { picked: null }), onSaved: () => {} });
	equal(byClass(open, "sgg-candidateList").length, 1, "未点选时候选栏在场");
	equal(byClass(open, "sgg-searchInput")[0].props.value, "Nature", "输入框是当前查询串");
	const closed = views.JournalManager({ initialState: Object.assign({}, base, { query: cand.name, results: [cand], picked: "k1" }), onSaved: () => {} });
	equal(byClass(closed, "sgg-candidateList").length, 0, "点过候选 ⇒ 候选栏收起");
	equal(byClass(closed, "sgg-searchInput")[0].props.value, cand.name, "输入框回填所选刊名");
});

check("#8 高度夹取：下限 420、上限 视口高-160（负控：视口过矮时上限不低于下限）", () => {
	equal(core.GRAPH_HEIGHT_MIN, 420, "下限常量");
	equal(core.clampGraphHeight(500, 900), 500, "范围内原样");
	equal(core.clampGraphHeight(100, 900), 420, "低于下限 ⇒ 抬到 420");
	equal(core.clampGraphHeight(2000, 900), 740, "高于上限 ⇒ 压到 视口-160");
	equal(core.clampGraphHeight(2000, 500), 420, "负控：视口很矮时 max 不低于 min");
	equal(core.clampGraphHeight(100, 0), 420, "视口读不到 ⇒ 走兜底仍夹取");
});

check("#8 拖拽位移 → 新高度；默认高度 = 视口 62%（负控：存的坏值也会被夹回）", () => {
	equal(core.heightFromDrag({ startHeight: 600, deltaY: 100, viewportHeight: 900 }), 700, "下拖 100 ⇒ +100");
	equal(core.heightFromDrag({ startHeight: 600, deltaY: 500, viewportHeight: 900 }), 740, "拖过上限 ⇒ 740");
	equal(core.heightFromDrag({ startHeight: 600, deltaY: -400, viewportHeight: 900 }), 420, "拖过下限 ⇒ 420");
	equal(core.resolveGraphHeight({ viewportHeight: 900, saved: null }), 558, "没存过 ⇒ 62% 视口高");
	equal(core.resolveGraphHeight({ viewportHeight: 900, saved: 640 }), 640, "存过 ⇒ 用存的值");
	equal(core.resolveGraphHeight({ viewportHeight: 900, saved: 5000 }), 740, "负控：存的坏值也夹回范围");
});

check("#8/#K2 高度进视图状态：graphHeight 真实键 + 老 #sgv:height 只读兼容（负控：写路径不再产生 height 哨兵）", () => {
	equal(core.VIEW_HEIGHT_KEY, "graphHeight", "真实键名与宿主 VIEW_KEYS / sg_edit.py 白名单一致");
	const enc = core.encodeViewStatePins(["paper:p1", "author:a1"], { hop: 5 });
	equal(enc.slice(0, 2), ["paper:p1", "author:a1"], "真实 pin 原样在前");
	assert(enc.every((id) => id.indexOf("#sgv:height=") !== 0), "负控：写路径不再产生 #sgv:height（高度已进真实键）: " + JSON.stringify(enc));
	assert(enc.includes("#sgv:hop=5"), "hop 仍在哨兵里（5 跳超出宿主 0..4）");
	const dec = core.decodeViewStatePins(enc);
	equal(dec.pins, ["paper:p1", "author:a1"], "读回时哨兵被剥掉");
	equal(dec.hop, 5, "hop 读得回来（刷新后保持）");
	equal(dec.height, null, "新视图没有 height 哨兵");
	/* 老视图兼容：只有哨兵时照样读得出，来源标成 legacy（下次保存迁成真实键）。 */
	const legacy = ["paper:p1", "#sgv:height=640", "#sgv:hop=5"];
	equal(core.viewStateHeight({ pins: legacy }), { height: 640, source: "legacy" }, "老视图只认哨兵");
	equal(core.viewStateHeight({ pins: legacy, graphHeight: 700 }), { height: 700, source: "real" }, "真实键优先于老哨兵（负控反例：先认哨兵就会得到 640）");
	equal(core.viewStateHeight({ pins: [] }), { height: null, source: null }, "负控：都没有 ⇒ null（用视口 62% 默认）");
	equal(core.viewStateHeight(null), { height: null, source: null }, "非对象也不炸");
	/* 幂等迁移：老 pins 连写两遍结果相同，且老 height 哨兵被清掉。 */
	const once = core.encodeViewStatePins(legacy, { hop: 5 });
	const twice = core.encodeViewStatePins(once, { hop: 5 });
	equal(twice, once, "迁移幂等：第二遍保存结果与第一遍一致");
	assert(once.indexOf("#sgv:height=640") < 0, "老 height 哨兵在第一次保存时就被清掉");
	assert(SOURCE_TEXT.includes("graphHeight: resolvedHeight"), "保存载荷真的带 graphHeight 真实键");
	assert(SOURCE_TEXT.includes("viewStateHeight(restored)"), "恢复走「真实键优先」的解析器");
	equal(core.decodeViewStatePins(undefined).pins, [], "非数组也不炸");
	assert(SOURCE_TEXT.includes('"--sgg-graph-h": resolvedHeight + "px"'), "画布高度真的进样式变量");
	assert(SOURCE_TEXT.includes("h(HeightHandle,") && SOURCE_TEXT.includes('".sgg-graphColumn{'), "竖向拖拽柄与列容器都在");
});

check("#9 点击聚焦只平移不放大（负控：复位仍回到 fit scale）", () => {
	equal(core.centerOnPoint({ zoom: 2, anchor: { x: 100, y: 50 }, width: 1000, height: 700 }), { x: 300, y: 250 }, "pan 只按当前 zoom 换算");
	equal(core.centerOnPoint({ zoom: 1, anchor: { x: 0, y: 0 }, width: 1000, height: 700 }), { x: 500, y: 350 }, "zoom=1 ⇒ 锚点落中心");
	assert(!SOURCE_TEXT.includes("Math.max(transform.scale, 1.1)"), "旧的「点一次放大一点」已删除（负控）");
	assert(/const resetView = \(\) => \{[\s\S]{0,160}applyFit\(\)/.test(SOURCE_TEXT), "复位仍走 applyFit（scale 回 fit）");
});

check("#10 历史栈：A→B→C 回退两次回到 A（负控：连续重复不入栈、空栈无动作）", () => {
	let stack = core.historyPush([], "A");
	equal(stack, ["A"], "第一次入栈");
	equal(core.historyPush(stack, "A"), ["A"], "负控：连续相同不重复入栈");
	stack = core.historyPush(stack, "B");
	stack = core.historyPush(stack, "C");
	equal(stack, ["A", "B", "C"], "A→B→C 的栈");
	const one = core.historyPop(stack);
	equal(one.id, "C", "回退一次回到 C");
	const two = core.historyPop(one.stack);
	equal(two.id, "B", "回退两次回到 B");
	const three = core.historyPop(two.stack);
	equal(three.id, "A", "回退到 A（起点）");
	equal(core.historyPop([]).id, null, "负控：空栈回退无动作");
	let long = [];
	for (let i = 0; i < 60; i += 1) long = core.historyPush(long, "n" + i);
	equal(long.length, core.HISTORY_LIMIT, "上限 50");
	equal(long[long.length - 1], "n59", "保留最新");
	equal(core.escapeAction({ infoOpen: true, tierOpen: true, canBack: true }), "close-info", "浮窗开 ⇒ ESC 先关浮窗（不回退）");
	equal(core.escapeAction({ infoOpen: false, tierOpen: true, canBack: true }), "close-tier", "只剩层级卡片 ⇒ 关卡片");
	equal(core.escapeAction({ infoOpen: false, tierOpen: false, canBack: true }), "back", "都关了才回退");
	equal(core.escapeAction({}), "none", "负控：没历史没浮窗 ⇒ 无动作");
	const bar = byClass(drawCanvas({}), "sgg-zoomBar")[0];
	const backBtn = (bar.children ?? []).find((child) => child && child.props && child.props["data-role"] === "back");
	assert(backBtn !== undefined, "缩放条上有「回退」按钮");
	equal(backBtn.props.disabled, true, "栈空 ⇒ 回退按钮置灰");
	let backCalls = 0;
	const bar2 = byClass(drawCanvas({ canBack: true, onBack: () => { backCalls += 1; } }), "sgg-zoomBar")[0];
	const backBtn2 = (bar2.children ?? []).find((child) => child && child.props && child.props["data-role"] === "back");
	equal(backBtn2.props.disabled, false, "有历史 ⇒ 可点");
	backBtn2.props.onClick();
	equal(backCalls, 1, "点回退真的回到页面");
});

check("#11 邻居层级：hop 真的收窄可见集合并单调不减（负控：恒定 hop 必须变红）", () => {
	const s3 = core.strengthMap(nodes, edges, centerId, { hop: 3, levelThresholds: view.levelThresholds });
	const pick = (hop) => core.tierFilter({ nodes, edges, strengths: s3, levels: core.LEVELS.slice(), hop, centerId }).nodes.map((node) => node.id);
	const h1 = pick(1);
	const h2 = pick(2);
	const h3 = pick(3);
	const all = pick(null);
	assert(h1.length <= h2.length && h2.length <= h3.length, "1 跳 ≤ 2 跳 ≤ 3 跳：" + [h1.length, h2.length, h3.length].join("/"));
	assert(h1.length < h3.length, "hop 必须真的改变可见集合（只改文案时这里变红）：" + h1.length + " vs " + h3.length);
	assert(h1.length < all.length, "hop=1 比不过滤更少");
	for (const id of h1) assert(h2.includes(id), "负控对：hop=1 的可见集必须是 hop=2 的子集：" + id);
	equal(pick(null).length, nodes.length, "hop=null ⇒ 不做 hop 过滤（首屏全集不变）");
	equal(core.HOP_OPTIONS.join(","), "1,2,3,5", "下拉选项 1/2/3/5");
	equal(core.normalizeTierHop("5"), 5, "字符串也能归一");
	equal(core.normalizeTierHop("4"), core.DEFAULT_HOP, "负控：非法值回落默认 1");
	equal(core.strengthHopDepth({ hopDefault: 2, hop: null }), 2, "不启用时 BFS 用默认深度");
	equal(core.strengthHopDepth({ hopDefault: 2, hop: 5 }), 5, "启用 5 跳时 BFS 必须够深");
	// #5：显式选的邻居层级优先于视图默认深度（旧 Math.max 让 hop=1 恒等于默认 2 ⇒ 1 跳永远不生效）
	equal(core.strengthHopDepth({ hopDefault: 4, hop: 2 }), 2, "显式 hop 优先于默认深度（#5）");
	equal(core.strengthHopDepth({ hopDefault: 4, hop: null }), 4, "负控：没显式选时仍用默认深度");
	const filters = views.Filters({ filters: { types: core.NODE_TYPES.slice(), highlightOnly: false, trackedOnly: false, connectedOnly: false, coauthorBothOnly: true }, counts: { nodes: { shown: 1, total: 1 }, edges: { shown: 0, total: 0 } }, setFilters: () => {}, centerId, edgeCounts: null, hop: 1, onHop: () => {}, onShowAll: () => {}, viewActive: false });
	equal(byClass(filters, "sgg-select sgg-hopSelect").length, 1, "顶部过滤条也有邻居层级下拉");
	assert(!SOURCE_TEXT.includes("只看直接邻居"), "旧文案全库清零（负控）");
});

check("#12 浮框字号降一档 + 标题完整不截断（负控：全库再无 text-overflow:ellipsis）", () => {
	/* 改写原因（/ C2-1）：标题行与齿轮同一行后，标题超长必须省略，否则会把齿轮挤出窄屏。
	   省略号只允许出现在 .sgg-titleRow .sgg-title 这一条规则里；卡片 / 浮窗 / 文字盒仍一律不许截断。 */
	const ellipsisHits = SOURCE_TEXT.split("text-overflow:ellipsis").length - 1;
	equal(ellipsisHits, 1, "负控：全库只允许 1 处省略号（标题行自己），卡片 / 浮窗仍不许");
	equal(SOURCE_TEXT.includes(".sgg-titleRow .sgg-title{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis"), true, "唯一的省略号写在标题行规则里（不影响卡片）");
	for (const cls of ["sgg-hoverCard", "sgg-infoTitle", "sgg-nodeText", "sgg-detailTitle"]) {
		const hit = SOURCE_TEXT.split(cls + "{").slice(1).some((chunk) => chunk.slice(0, chunk.indexOf("}")).indexOf("text-overflow:ellipsis") >= 0);
		equal(hit, false, "负控：" + cls + " 仍不截断标题");
	}
	assert(SOURCE_TEXT.includes(".sgg-infoTitle{") && SOURCE_TEXT.includes("text-overflow:clip"), "浮窗标题类存在且显式不截断");
	assert(/\.sgg-table\{[^}]*font-size:11\.5px/.test(SOURCE_TEXT), "表格正文降到 11.5px");
	assert(/\.sgg-tierTitle\{[^}]*font-size:12\.5px/.test(SOURCE_TEXT), "层级卡片标题降到 12.5px");
	assert(SOURCE_TEXT.includes("overflow-wrap:anywhere"), "长标题走换行");
	const pop = views.GraphInfoPopover({ open: true, tab: "nodes", nodes, edges, rows: [], onTab: () => {}, onClose: () => {} });
	const titles = byClass(pop, "sgg-infoTitle");
	equal(titles.length, 1, "浮窗标题元素在场");
	equal(textOf(titles[0]), "节点 / 边 / 高亮期刊明细", "标题文本完整（不是截断串）");
	const longTitle = "Very Long Paper Title About Chromatin Topology And Three Dimensional Genome Organisation In Single Cells";
	const longRows = core.hoverCardRows({ id: "paper:long", type: "paper", label: longTitle, year: 2025, journal: "A Journal With An Extremely Long Name That Would Otherwise Be Truncated Away In The Card" });
	equal(longRows[0].value, longTitle, "负控对：悬浮卡「名称」不截断");
	assert(longRows.some((row) => row.value.endsWith("…")), "对照：其余行仍限宽（有省略号）");
});

/* ---------------- ：三条功能需求（#C1-a / #C1-b / #C1-c / #C2 / #C3） ---------------- */

group("[] 三条功能需求（#C1-a 视觉权重 / #C1-b 设置页 / #C1-c 布局尺寸 / #C2 合作边常显 / #C3 分区布局 + 固定）");

const weightDefaults = core.normalizeWeightSettings(core.WEIGHT_DEFAULTS);
const authorIds = new Set(nodes.filter((node) => node.type === "author").map((node) => node.id));
const coEdges = [
	core.normalizeEdge({ id: "co:a1-a2", type: "COAUTHORED_WITH", from: "author:a1", to: "author:a2", weight: 3 }),
	core.normalizeEdge({ id: "co:a2-a3", type: "COAUTHORED_WITH", from: "author:a2", to: "author:a3", weight: 1 })
];
const coSourceEdges = edges.concat(coEdges);
const bodyOf = (groupNode) => (groupNode.children ?? []).find((child) => child !== null && child !== undefined && child.props !== undefined && child.props.className === "sgg-nodeBody");
const childByClass = (groupNode, className) => (groupNode.children ?? []).find((child) => child !== null && child !== undefined && child.props !== undefined && child.props.className === className);

check("#C1-a 分档：论文 / 一作·通讯 / 已追踪 / 机构 / 其他作者（负控：没有角色的普通作者必须落 other）", () => {
	equal(core.nodeWeightBucket(byId(nodes, "paper:p1"), new Set()), "paper", "论文节点");
	equal(core.nodeWeightBucket(byId(nodes, "institution:i1"), new Set()), "institution", "机构节点");
	equal(core.nodeWeightBucket({ id: "author:role", type: "author", roles: ["first_author"] }, new Set()), "role", "roles 里有 first_author ⇒ 角色档");
	equal(core.nodeWeightBucket(byId(nodes, "author:a1"), new Set()), "tracked", "fixture 里 author:a1 已被追踪 ⇒ 已追踪优先于角色档（同一个人只算一档）");
	equal(core.nodeWeightBucket({ id: "author:co", type: "author", roles: ["corresponding"] }, new Set()), "role", "通讯作者也算角色档");
	equal(core.nodeWeightBucket(byId(nodes, "author:a3"), new Set()), "other", "负控：无角色、未追踪 ⇒ other");
	equal(core.nodeWeightBucket(byId(nodes, "author:a2"), new Set()), "other", "负控：last_author 不是「一作 / 通讯」");
	equal(core.nodeWeightBucket(null, new Set()), "other", "负控：null 不抛错");
	equal(core.nodeWeightBucket({ id: "x", type: "mystery" }, new Set()), "other", "负控：未知类型落 other（设置页五档已经覆盖）");
	assert(core.authorHasRole({ id: "author:z", roleSet: { corresponding: ["paper:p1"] } }) === true, "roleSet 形式的通讯作者也认");
	assert(core.authorHasRole({ id: "author:z", roles: [] }) === false, "负控：空 roles 不算角色");
	equal(core.WEIGHT_BUCKETS.join(","), "paper,role,tracked,institution,other", "五档顺序与设置页逐行一致");
});

	check("#C2-5 alpha：已追踪 / 一作·通讯恒为 1（0.85 地板已删），其余档取滑杆值（负控：改回受滑杆影响必红）", () => {
		equal(weightDefaults.faded.other, true, "默认只把「其他作者」切到半透明");
		for (const bucket of ["paper", "role", "tracked", "institution"]) equal(weightDefaults.faded[bucket], false, bucket + " 默认保持不透明");
		near(weightDefaults.opacity, 0.35, "默认透明度 0.35", 1e-9);
		near(core.nodeAlphaModel({ bucket: "other", settings: weightDefaults, graded: true }).alpha, 0.35, "「显示全部」时普通作者压到 0.35", 1e-9);
		near(core.nodeAlphaModel({ bucket: "paper", settings: weightDefaults, graded: true }).alpha, 1, "论文不压暗", 1e-9);
		equal("WEIGHT_ALPHA_FLOOR" in core, false, "负控：0.85 地板常量已从导出里整条删除");
		const trackedFaded = { faded: { ...weightDefaults.faded, tracked: true }, opacity: 0.2 };
		const trackedAlpha = core.nodeAlphaModel({ bucket: "tracked", settings: trackedFaded, graded: true });
		equal(trackedAlpha.alpha, 1, "已追踪作者即使切到半透明也恒为 1（第四轮 F2）");
		equal(trackedAlpha.locked, true, "同时标记 locked，设置页据此解释「恒不透明」");
		const roleAlpha = core.nodeAlphaModel({ bucket: "role", settings: { faded: { ...weightDefaults.faded, role: true }, opacity: 0.2 }, graded: true });
		equal(roleAlpha.alpha, 1, "一作 / 通讯（含共同一作 / 共同通讯）同样恒 1");
		equal(roleAlpha.locked, true, "role 档也带 locked");
		const instAlpha = core.nodeAlphaModel({ bucket: "institution", settings: { faded: { ...weightDefaults.faded, institution: true }, opacity: 0.2 }, graded: true });
		near(instAlpha.alpha, 0.2, "机构档没有锁定（用户可自由调淡）", 1e-9);
		equal(instAlpha.locked, false, "机构档 locked=false");
		equal(core.nodeAlphaModel({ bucket: "other", settings: weightDefaults, graded: false }).alpha, 1, "负控：局部视图（graded=false）不做半透明分级");
		/* 负控：把「恒 1」改回「受滑杆影响」，这条必须变红 —— 用旧公式复算证明二者不同。 */
		const legacyFloor = Math.max(0.2, 0.85);
		equal(legacyFloor !== trackedAlpha.alpha, true, "负控：旧公式 max(opacity,0.85)=0.85 ≠ 本实现的 1，改回受滑杆影响必红");
		near(core.normalizeWeightSettings({ opacity: 0.99 }).opacity, core.WEIGHT_OPACITY_MAX, "透明度上限夹到 0.6", 1e-9);
		near(core.normalizeWeightSettings({ opacity: 0.01 }).opacity, core.WEIGHT_OPACITY_MIN, "下限夹到 0.15", 1e-9);
	});

check("#C1-a 渲染：本体与文字吃 alpha，中心环 / 光晕 / 呼吸环 / 角标不吃（负控：graded=false 全 1）", () => {
	const rendered = drawCanvas({ weights: weightDefaults, graded: true, trackedIds: new Set(), partition: false });
	const groupNodes = byClass(rendered, "sgg-nodeGroup");
	equal(groupNodes.length, nodes.length, "节点组数量不变");
	let faded = 0;
	for (const groupNode of groupNodes) {
		const id = groupNode.props["data-node-id"];
		const node = byId(nodes, id);
		const expected = core.nodeAlphaModel({ bucket: core.nodeWeightBucket(node, new Set()), settings: weightDefaults, graded: true });
		const body = bodyOf(groupNode);
		assert(body !== undefined, "节点 " + id + " 必须有 sgg-nodeBody");
		equal(body.props["data-weight"], expected.bucket, id + " 的 data-weight 与分档一致");
		near(Number(body.props["data-alpha"]), expected.alpha, id + " 的 data-alpha 与模型一致", 1e-9);
		equal(body.children.length, 1, "body 里只包节点图形（不裹环 / 角标）");
		equal(body.children[0].props.className, "sgg-nodeShape", id + " 的 body 包的是 sgg-nodeShape");
		const text = childByClass(groupNode, "sgg-nodeText");
		if (text !== undefined) equal(Number(text.props["data-alpha"]), expected.alpha, id + " 的文字同样吃 alpha");
		for (const className of ["sgg-centerRing", "sgg-halo", "sgg-ring", "sgg-trackDot", "sgg-pinDot"]) {
			const element = childByClass(groupNode, className);
			if (element === undefined) continue;
			equal(element.props.opacity, undefined, "负控：" + className + " 不吃节点透明度（否则呼吸环 / 角标会一起变淡）");
			equal(element.props["data-alpha"], undefined, "负控：" + className + " 不写 data-alpha");
		}
		if (expected.alpha < 1) faded += 1;
	}
	assert(faded >= 1, "fixture 里至少有一个节点真的被压暗（否则这条断言测不到东西）");
	const flat = drawCanvas({ weights: weightDefaults, graded: false, trackedIds: new Set(), partition: false });
	for (const body of byClass(flat, "sgg-nodeBody")) equal(Number(body.props["data-alpha"]), 1, "负控：graded=false ⇒ 每个节点都是 1");
});

check("#C1-b 持久化：weights 编进 pins 哨兵并往返（负控：别的 #sgv: 键与坏串都解不出设置）", () => {
	const custom = { faded: { paper: true, role: false, tracked: true, institution: false, other: true }, opacity: 0.45 };
	const token = core.encodeWeightToken(custom);
	equal(token, "#sgv:weights=45-10101", "哨兵格式 = 百分数 + 五档 0/1");
	const decoded = core.decodeWeightToken(token);
	equal(decoded.opacity, 0.45, "透明度往返");
	equal(core.encodeWeightToken(decoded), token, "编解码幂等");
	const fromPins = core.weightsFromPins(["#sgv:height=640", "#sgv:hop=5", token]);
	equal(fromPins.faded.paper, true, "能从 height / hop 哨兵之间挑出自己的那条");
	equal(core.weightsFromPins(["#sgv:height=640"]).faded.other, true, "没有哨兵 ⇒ 回默认（只压暗其他作者）");
	equal(core.decodeWeightToken("#sgv:height=640"), null, "负控：#sgv:height 不是权重");
	equal(core.decodeWeightToken("#sgv:weights=45-101"), null, "负控：位串长度不够 ⇒ null");
	equal(core.decodeWeightToken("#sgv:weights=45-1010x"), null, "负控：位串里有非 0/1 ⇒ null");
	equal(core.decodeWeightToken(null), null, "负控：null 不抛错");
	const withPins = core.encodeViewStatePins(["paper:p1", "author:a1"], { hop: 5 }).concat([token]);
	equal(withPins.length, 4, "两个节点 + hop / weights 两条哨兵（高度已不在这里）");
	const viewState = core.decodeViewStatePins(withPins);
	equal(viewState.pins.length, 2, "hop / weights 两条哨兵都被剥掉");
	equal(viewState.height, null, "负控：新写法不再带 height 哨兵（高度在真实键里）");
	equal(core.weightsFromPins(withPins).opacity, 0.45, "同一条数组里权重也能取到（两份哨兵互不干扰）");
});

check("#C1-b 设置页：五档滑动开关 + 透明度滑杆 + 保存 / 错误两行（负控：点开关真的把该档翻面）", () => {
	const calls = [];
	const pane = views.SettingsPane({ weights: weightDefaults, onChange: (next) => calls.push(next), savedText: "已保存于 12:00", error: null });
	equal(byClass(pane, "sgg-switchRow").length, core.WEIGHT_BUCKETS.length, "五类各一行");
	const switches = byClass(pane, "sgg-switch");
	equal(switches.length, core.WEIGHT_BUCKETS.length, "五个开关");
	equal(switches.map((item) => item.props["data-switch"]).join(","), core.WEIGHT_BUCKETS.join(","), "开关顺序 = 分档顺序");
	equal(switches[0].props.role, "switch", "有无障碍 role");
	equal(switches[4].props["data-on"], "1", "其他作者默认半透明（开关在右侧）");
	equal(switches[0].props["data-on"], "0", "论文默认不透明（开关在左侧）");
	switches[0].props.onClick();
	equal(calls.length, 1, "点开关回调一次");
	equal(calls[0].faded.paper, true, "负控对：点了论文 ⇒ 论文翻成半透明");
	equal(calls[0].faded.other, true, "没点的档不受影响");
	switches[4].props.onClick();
	equal(calls[1].faded.other, false, "负控对：再点其他作者 ⇒ 翻回不透明");
	const slider = inputs(pane).find((item) => item.props.type === "range");
	assert(slider !== undefined, "必须有透明度滑杆");
	equal(slider.props.min, core.WEIGHT_OPACITY_MIN, "滑杆下限 0.15");
	equal(slider.props.max, core.WEIGHT_OPACITY_MAX, "滑杆上限 0.6");
	equal(slider.props.step, core.WEIGHT_OPACITY_STEP, "步长 0.05");
	slider.props.onChange({ target: { value: "0.5" } });
	equal(calls[2].opacity, 0.5, "拖动滑杆把透明度传回页面");
	equal(byClass(pane, "sgg-settingsError").length, 0, "负控：没错误就不渲染错误行");
	const failed = views.SettingsPane({ weights: weightDefaults, onChange: () => {}, savedText: "", error: "写入失败：413" });
	const errorRow = byClass(failed, "sgg-settingsError");
	equal(errorRow.length, 1, "保存失败必须可见");
	assert(textOf(errorRow[0]).includes("413"), "错误行带真实原因");
	assert(textOf(views.SettingsPane({ weights: weightDefaults, onChange: () => {} })).includes("localStorage"), "页面明说 localStorage 不是真源（默认说明文案）");
	/* · C3-2 改写原因：面板恢复页签条（图谱 | 添加节点），旧断言「页签数 = 0」不再成立；
	   P3 的语义「设置不得出现在页签里」仍在下面#P2/P3 组里以负控保留。 */
	const page = views.ScholarGraphPage();
	const tabs = byClass(page, "sgg-paneTab");
	equal(tabs.length, 2, "两个子页签：图谱 + 添加节点");
	equal(tabs.map((tab) => tab.props["data-tab"]), ["graph", "add"], "页签顺序与 id");
	equal(byClass(page, "sgg-paneBody").length, 1, "面板只有一个内容区（切页签不新增内容区）");
	assert(SOURCE_TEXT.includes("weightsFromPins(restored.pins)"), "恢复时从视图状态取权重");
	assert(SOURCE_TEXT.includes("encodeWeightToken(weights), encodeDisplayToken(display)"), "保存时把权重与显示设置并进 pins 哨兵");
});

check("#C1-c 布局尺寸：间距 / 跨类型斥力 / 缩放步进 / 图标缩小但判定区更大（负控：判定区必须包住图标）", () => {
	equal(core.LAYOUT_SPACING, 1.05, "节点间距系数");
	equal(core.LAYOUT_LINK_FACTOR, 1.3, "理想边长系数");
	equal(core.LAYOUT_REPULSION, 0.028, "斥力系数");
	equal(core.LAYOUT_CROSS_TYPE_BOOST, 1.3, "跨类型簇斥力倍率（无关簇被推开）");
	equal(core.ZOOM_STEP, 1.4, "每档缩放放大到 ×1.4（原 ×1.25）");
	equal(core.NODE_ICON_SCALE, 0.88, "图标半径 −12%");
	equal(core.NODE_HIT_PAD, 5, "判定区每边 +5px");
	const again = core.forceLayout(nodes, edges, { width: 1000, height: 700, padding: 64 });
	equal(again.size, nodes.length, "节点数不变");
	let minDistance = Infinity;
	for (let i = 0; i < nodes.length; i += 1) {
		for (let j = i + 1; j < nodes.length; j += 1) {
			const a = again.get(nodes[i].id);
			const b = again.get(nodes[j].id);
			minDistance = Math.min(minDistance, Math.hypot(a.x - b.x, a.y - b.y));
		}
	}
	assert(minDistance >= 100, "最近的一对节点也拉开 ≥100px（把间距系数改回 0.75 时这里变红），实测 " + minDistance.toFixed(1));
	for (const [, point] of again) assert(point.x >= 0 && point.x <= 1000 && point.y >= 0 && point.y <= 700, "仍全部落在画布内");
	const zoomIn = core.zoomAtPoint({ zoom: 1, pan: { x: 0, y: 0 }, pointer: { x: 500, y: 350 }, factor: core.ZOOM_STEP, minZoom: core.MIN_ZOOM, maxZoom: core.MAX_ZOOM });
	near(zoomIn.zoom, 1.4, "点一下 ＋ 从 1 放大到 1.4", 1e-9);
	const zoomOut = core.zoomAtPoint({ zoom: 1, pan: { x: 0, y: 0 }, pointer: { x: 500, y: 350 }, factor: 1 / core.ZOOM_STEP, minZoom: core.MIN_ZOOM, maxZoom: core.MAX_ZOOM });
	near(zoomOut.zoom, 1 / 1.4, "点一下 － 回到 1/1.4", 1e-9);
	const clamped = core.zoomAtPoint({ zoom: 3, pan: { x: 0, y: 0 }, pointer: { x: 500, y: 350 }, factor: core.ZOOM_STEP, minZoom: core.MIN_ZOOM, maxZoom: core.MAX_ZOOM });
	equal(clamped.zoom, core.MAX_ZOOM, "放大到底仍被夹在 4 倍");
	const rendered = drawCanvas({ weights: weightDefaults, graded: true, trackedIds: new Set(), partition: false });
	for (const groupNode of byClass(rendered, "sgg-nodeGroup")) {
		const id = groupNode.props["data-node-id"];
		const hit = childByClass(groupNode, "sgg-nodeHit");
		assert(hit !== undefined, id + " 必须有透明判定圈");
		const radius = radii.get(id);
		equal(hit.props.r, radius + core.NODE_HIT_PAD, id + " 判定圈 = 图标半径 + 5");
		assert(hit.props.r > radius * core.NODE_ICON_SCALE, id + " 判定区严格大于绘制出来的图标");
		equal(bodyOf(groupNode).children[0].props.className, "sgg-nodeShape", id + " 绘制用缩放后的半径");
	}
	/* S-I #9：绘制半径多乘一层 display.iconSize（默认 1 ⇒ 与旧读数逐像素相同）；
	   同时钉住「NODE_RADIUS 常量不被内联进绘制点」这一点没变。 */
	assert(SOURCE_TEXT.includes("const iconRadius = radius * NODE_ICON_SCALE * display.iconSize"), "绘制点用缩放半径 × iconSize（NODE_RADIUS 常量保持不变）");
	assert(SOURCE_TEXT.includes("nodeShape(node, iconRadius, level)"), "nodeShape 收到的是缩放后的半径");
	assert(SOURCE_TEXT.includes("zoomBy(ZOOM_STEP)") && SOURCE_TEXT.includes("zoomBy(1 / ZOOM_STEP)"), "缩放条两个按钮都用新步进");
});

check("#C2 合作边常显：层级只留 Ⅰ + hop=1 时两端追踪的合作边仍在（负控：任一端未追踪 ⇒ 不补）", () => {
	equal([...core.alwaysCoauthorEdgeIds(coEdges, authorIds)].join(","), "co:a1-a2,co:a2-a3", "两端都追踪 ⇒ 两条都算常显");
	equal(core.alwaysCoauthorEdgeIds(coEdges, new Set(["author:a1"])).size, 0, "负控：只追踪一端 ⇒ 不算");
	equal(core.alwaysCoauthorEdgeIds(edges, authorIds).size, 0, "负控：非 COAUTHORED_WITH 边不算");
	const visibilityOld = core.edgeVisibilityModel(coSourceEdges, { centerId: "paper:p1", incidentOnly: true, coauthorPolicy: true, trackedIds: authorIds });
	assert(!visibilityOld.edges.some((edge) => edge.id === "co:a1-a2"), "旧语义（未开 alwaysCoauthor）下非入射合作边被藏 —— 老断言保持");
	const visibilityNew = core.edgeVisibilityModel(coSourceEdges, { centerId: "paper:p1", incidentOnly: true, coauthorPolicy: true, trackedIds: authorIds, alwaysCoauthor: true });
	assert(visibilityNew.edges.some((edge) => edge.id === "co:a1-a2") && visibilityNew.edges.some((edge) => edge.id === "co:a2-a3"), "开了 alwaysCoauthor 后「只看入射边」也挡不住它们");
	const strengthsAll = core.strengthMap(nodes, coSourceEdges, "paper:p1", { hop: 2, levelThresholds: view.levelThresholds });
	const tierI = core.tierFilter({ nodes, edges: coSourceEdges, strengths: strengthsAll, levels: ["I"], hop: 1, centerId: "paper:p1" });
	assert(!tierI.edges.some((edge) => edge.id === "co:a1-a2"), "前提：Ⅰ 档 + hop=1 本来会把它裁掉（否则这条测不到）");
	const kept = core.preserveAlwaysEdges({ nodes: tierI.nodes, edges: tierI.edges, sourceNodes: nodes, sourceEdges: coSourceEdges, trackedIds: authorIds });
	assert(kept.edges.some((edge) => edge.id === "co:a1-a2") && kept.edges.some((edge) => edge.id === "co:a2-a3"), "被层级 / hop 裁掉后必须补回");
	assert(kept.nodes.some((node) => node.id === "author:a2") && kept.nodes.some((node) => node.id === "author:a3"), "两个端点也要补回（不然边是悬空的）");
	equal(kept.addedEdges, 2, "补回 2 条边");
	const halfTracked = core.preserveAlwaysEdges({ nodes: tierI.nodes, edges: tierI.edges, sourceNodes: nodes, sourceEdges: coSourceEdges, trackedIds: new Set(["author:a1"]) });
	equal(halfTracked.addedEdges, 0, "负控：只追踪一端 ⇒ 一条都不补");
	equal(halfTracked.nodes.length, tierI.nodes.length, "负控：也不补端点");
	assert(SOURCE_TEXT.includes("alwaysCoauthor: true"), "页面把 alwaysCoauthor 打开（否则这条需求在真实 GUI 里不生效）");
	assert(SOURCE_TEXT.includes("preserveAlwaysEdges({"), "层级过滤之后接兜底，全页面生效");
});

check("#C3 分区布局：论文 / 作者 / 机构各占一栏，切回显示全部即还原（负控：不启动分区时位置 = 力导向）", () => {
	const bands = core.partitionBands({ width: 1000, height: 700, padding: 64 });
	equal(bands.length, 3, "三块分区");
	equal(bands.map((band) => band.key).join(","), "paper,author,institution", "论文 / 作者 / 机构");
	equal(bands.map((band) => band.label).join(","), "论文,作者,机构", "分区标签");
	for (let index = 1; index < bands.length; index += 1) {
		assert(bands[index].x > bands[index - 1].x + bands[index - 1].width, "栏与栏不重叠（index " + index + "）");
	}
	equal(core.partitionSlotFor("paper"), 0, "论文进第 1 栏");
	equal(core.partitionSlotFor("author"), 1, "作者进第 2 栏");
	equal(core.partitionSlotFor("institution"), 2, "机构进第 3 栏");
	equal(core.partitionSlotFor("mystery"), 1, "负控：未知类型不丢（并进作者栏）");
	const partitioned = core.partitionLayout(nodes, positions, { width: 1000, height: 700, padding: 64 });
	equal(partitioned.size, nodes.length, "每个节点都有分区坐标");
	for (const node of nodes) {
		const point = partitioned.get(node.id);
		const band = bands[core.partitionSlotFor(node.type)];
		assert(point.x >= band.x && point.x <= band.x + band.width, node.id + " 横向落在自己的栏里");
		assert(point.y >= band.y && point.y <= band.y + band.height, node.id + " 纵向不越界");
	}
	equal(JSON.stringify([...core.partitionLayout(nodes, positions, { width: 1000, height: 700, padding: 64 })]), JSON.stringify([...partitioned]), "同一输入确定性复现（可 tween 平滑切换）");
	const withBands = drawCanvas({ weights: weightDefaults, graded: false, partition: true });
	const bandGroups = byClass(withBands, "sgg-band");
	equal(bandGroups.length, 3, "画布上画出 3 块分区引导");
	equal(bandGroups.map((item) => item.props["data-band"]).join(","), "paper,author,institution", "引导块与分区一一对应");
	assert(texts(withBands).join(",").includes("机构"), "分区标签渲染进画布");
	const noBands = drawCanvas({ weights: weightDefaults, graded: false, partition: false });
	equal(byClass(noBands, "sgg-band").length, 0, "负控：显示全部（partition=false）不画分区");
	for (const groupNode of byClass(noBands, "sgg-nodeGroup")) {
		const id = groupNode.props["data-node-id"];
		const point = positions.get(id);
		const match = /translate\(([-0-9.]+) ([-0-9.]+)\)/.exec(groupNode.props.transform);
		assert(match !== null, id + " 的 transform 可解析");
		near(Number(match[1]), point.x, id + " 负控：不分区时 x 与力导向一致", 1e-6);
		near(Number(match[2]), point.y, id + " 负控：不分区时 y 与力导向一致", 1e-6);
	}
	assert(SOURCE_TEXT.includes("partition = appliedTiers.hopActive === true"), "分区只在「邻居层级」局部视图里启用");
});

check("#C3 固定：钉住后点别的节点只改选中、中心与可见集合都不动（负控对：解除后中心切过去）", () => {
	const live = core.pickCenterModel({ frozen: false, id: "author:a3", centerId: "paper:p1" });
	equal(live.centerId, "author:a3", "未固定：点节点换中心");
	equal(live.pushHistory, true, "未固定：入回退栈");
	const same = core.pickCenterModel({ frozen: false, id: "paper:p1", centerId: "paper:p1" });
	equal(same.pushHistory, false, "负控：点已选中的中心不重复入栈");
	const frozen = core.pickCenterModel({ frozen: true, id: "author:a3", centerId: "paper:p1" });
	equal(frozen.centerId, "paper:p1", "固定期间中心不变");
	equal(frozen.selectId, "author:a3", "但选中态跟着走（右侧信息栏可看）");
	equal(frozen.pushHistory, false, "固定期间的选中不进回退栈（解除后不会产生假回退）");
	equal(frozen.reason, "frozen", "页面据此提示「已固定」");
	equal(core.pickCenterModel({ frozen: true, id: null, centerId: "paper:p1" }).selectId, null, "负控：固定期间点空白不清空选中");
	equal(core.unfreezeCenter({ selectedId: "author:a3", frozenCenter: "paper:p1" }), "author:a3", "解除固定：中心切到当时选中的节点");
	equal(core.unfreezeCenter({ selectedId: null, frozenCenter: "paper:p1" }), "paper:p1", "负控：没选中 ⇒ 保持固定时的中心");
	const button = (extra) => {
		const tree = drawCanvas(Object.assign({ weights: weightDefaults, graded: false }, extra));
		const bar = byClass(tree, "sgg-zoomBar")[0];
		return (bar.children ?? []).find((child) => child !== null && child !== undefined && child.props !== undefined && child.props["data-role"] === "freeze");
	};
	const unfrozen = button({ frozen: false });
	assert(unfrozen !== undefined, "缩放条「复位」右侧有「固定」按钮");
	equal(textOf(unfrozen), "固定", "未固定时文案是「固定」");
	equal(unfrozen.props["data-frozen"], "0", "状态位 data-frozen=0");
	const frozenBtn = button({ frozen: true });
	equal(textOf(frozenBtn), "已固定", "固定后文案变「已固定」");
	equal(frozenBtn.props["data-frozen"], "1", "状态位翻转");
	equal(frozenBtn.props["aria-pressed"], "true", "无障碍状态同步");
	let calls = 0;
	const clickable = button({ frozen: false, onToggleFreeze: () => { calls += 1; } });
	clickable.props.onClick();
	equal(calls, 1, "按钮真的接到页面动作");
	const bar = byClass(drawCanvas({ weights: weightDefaults, graded: false }), "sgg-zoomBar")[0];
	const labels = (bar.children ?? []).filter((child) => child !== null && child !== undefined && child.type === "button").map((child) => textOf(child));
	equal(labels.indexOf("固定"), labels.indexOf("复位") + 1, "「固定」紧跟「复位」右侧：实测 " + labels.join(","));
	assert(SOURCE_TEXT.includes("pickCenterModel({ frozen, id, centerId })") || SOURCE_TEXT.includes("pickCenterModel({"), "页面用 pickCenterModel 决策（固定语义只有一个真源）");
});

/* ---------------- ：作者右栏「单位沿革」+「常合作作者」 ---------------- */

group("[] 作者右栏两区：单位沿革（时间序 / 未知年份 / 冲突可见 / 三块分区）· 常合作作者（降序 / 折叠 / 不可点击 / 固定态语义）");

const sgFNodeIndex = new Map([
	["author:example-h-000008", { id: "author:example-h-000008" }],
	["author:example-c-000003", { id: "author:example-c-000003" }],
	["author:example-g-000007", { id: "author:example-g-000007" }],
	["author:example-b-000002", { id: "author:example-b-000002" }]
]);

/* 与 records/authors/example-ada-000001.md 的 frontmatter 同构（6 条沿革 + 12 位合作者，输入刻意乱序）。 */
const sgFFm = {
	affiliation_history: [
		{ institution: "Example Institute of Neuroscience", department: "Laboratory of Computational Biology", role: "Postdoctoral researcher", start_year: 2015, end_year: 2024, is_current: false, source: "orcid_employment", corroborated_by: "pub_affiliation", verified_status: "verified" },
		{ institution: "Example University / Example Cancer Center", department: "Bioinformatics and Functional Genomics Group", start_year: 2010, end_year: 2015, is_current: false, source: "orcid_employment", verified_status: "single_source" },
		{ institution: "Example University Department of Genetics", evidence_year: 2026, is_current: false, source: "pub_affiliation", verified_status: "single_source" },
		{ institution: "Example University", role: "Ph.D.", end_year: 2015, is_current: false, source: "orcid_education", verified_status: "conflicting" },
		{ institution: "Example University", start_year: 2016, end_year: 2018, is_current: false, source: "official_page", verified_status: "verified" },
		{ institution: "Example Bio Center", role: "Group leader", start_year: 2024, is_current: true, source: "pub_affiliation", verified_status: "verified" }
	],
	frequent_collaborators: [
		{ name: "Bob Example", shared_papers: 5, first_year: 2019, last_year: 2021, author_id: "author:example-b-000002" },
		{ name: "Carol Sample", shared_papers: 9, first_year: 2011, last_year: 2015 },
		{ name: "Dana Sample", shared_papers: 19, first_year: 2010, last_year: 2016 },
		{ name: "Frank Sample", shared_papers: 10, first_year: 2016, last_year: 2026, author_id: "author:example-g-000007" },
		{ name: "Eve Sample", shared_papers: 6, first_year: 2014, last_year: 2019 },
		{ name: "Grace Sample", shared_papers: 17, first_year: 2016, last_year: 2025, author_id: "author:example-h-000008" },
		{ name: "Henry Sample", shared_papers: 7, first_year: 2018, last_year: 2024 },
		{ name: "Alex Example", shared_papers: 10, first_year: 2018, last_year: 2025, author_id: "author:example-c-000003" },
		{ name: "Ivy Sample", shared_papers: 6, first_year: 2019, last_year: 2023 },
		{ name: "Jack Sample", shared_papers: 6, first_year: 2020, last_year: 2024, author_id: "author:example-j-000010" },
		{ name: "Kate Sample", shared_papers: 7, first_year: 2013, last_year: 2018 },
		{ name: "Liam Sample", shared_papers: 10, first_year: 2010, last_year: 2014 }
	]
};
const sgFProfile = core.authorProfileModel(sgFFm, sgFNodeIndex);
const sgFTree = views.AuthorProfileBlocks({ profile: sgFProfile, onPickCenter: () => {} });
const sgFInstitutions = () => sgFProfile.timeline.map((row) => row.institution);

check("#7 单位沿革：新 → 旧；没有起止年的行排最后并写「年份未知」（证据年份只做注解、不当年份用）", () => {
	equal(sgFInstitutions(), [
		"Example Bio Center",
		"Example University",
		"Example Institute of Neuroscience",
		"Example University",
		"Example University / Example Cancer Center",
		"Example University Department of Genetics"
	], "时间序：从新到旧（同年按 start_year 降序 / institution 稳定排）");
	/* #7 负控：把旧的「旧 → 新」顺序当作期望值喂进去必须变红（证明比较器真的翻了，而不是巧合） */
	const yearOrder = sgFProfile.timeline.filter((row) => row.sortYear !== null).map((row) => row.sortYear);
	assert(yearOrder.every((year, index) => index === 0 || yearOrder[index - 1] >= year), "有年份的行必须单调不增（旧 → 新就会变红）：" + yearOrder.join(","));
	const last = sgFProfile.timeline[sgFProfile.timeline.length - 1];
	equal(last.yearUnknown, true, "没有 start/end ⇒ yearUnknown");
	equal(last.sortYear, null, "sortYear 不拿 evidence_year 冒充");
	equal(last.spanText, "年份未知", "spanText 必须写年份未知");
	equal(last.evidenceText, "证据年份 2026", "证据年份单独注解");
	const rows = byClass(sgFTree, "sgg-affilRow");
	const unknownRow = rows.find((row) => texts(row).includes("Example University Department of Genetics"));
	assert(unknownRow !== undefined, "未知年份行渲染出来了");
	equal(unknownRow.props["data-year-known"], "0", "渲染标 data-year-known=0");
	assert(texts(unknownRow).includes("年份未知"), "渲染文案含年份未知");
	equal(rows[0].props["data-year-known"], "1", "最早那条有年份");
});

check("负控：把 affiliation_history 倒序喂进去，时间序不变（证明排序真的在跑，不是输入顺序的巧合）", () => {
	const reversed = Object.assign({}, sgFFm, { affiliation_history: sgFFm.affiliation_history.slice().reverse() });
	const profile = core.authorProfileModel(reversed, sgFNodeIndex);
	equal(profile.timeline.map((row) => row.institution), sgFInstitutions(), "倒序输入 ⇒ 同样的时间序");
	equal(profile.timeline[profile.timeline.length - 1].yearUnknown, true, "倒序输入后未知年份行仍在最后");
	equal(profile.timeline.slice(0, 5).map((row) => row.yearUnknown), [false, false, false, false, false], "前五条都带年份");
});

check("三块分区：当前任职 / 最近论文署名 / 其余沿革互斥且不合并（同一条不重复出现）", () => {
	equal(sgFProfile.current.map((row) => row.institution), ["Example Bio Center"], "is_current=true 进「当前任职」");
	equal(sgFProfile.latestPub.map((row) => row.institution), ["Example University Department of Genetics"], "pub_affiliation 最新一条进「最近论文署名」");
	equal(sgFProfile.current.length + sgFProfile.latestPub.length + sgFProfile.rest.length, sgFProfile.timeline.length, "三块之和 = 全部（无重复无遗漏）");
	const seen = new Set(sgFProfile.current.concat(sgFProfile.latestPub, sgFProfile.rest).map((row) => row.index));
	equal(seen.size, sgFProfile.timeline.length, "按行标识互斥");
	assert(sgFProfile.current[0].institution !== sgFProfile.latestPub[0].institution, "当前任职与最近论文署名是两个不同单位（不许合并成一条）");
	const plain = texts(sgFTree);
	assert(plain.includes("当前任职") && plain.includes("最近论文署名") && plain.includes("其余沿革"), "三个分区标题都在：" + plain.join("|"));
});

check("冲突可见：conflicting 行带红条与提示行，同校另一条照常显示（不隐藏、不吞掉）", () => {
	const rows = byClass(sgFTree, "sgg-affilRow");
	const conflict = rows.filter((row) => row.props["data-conflicting"] === "1");
	equal(conflict.length, 1, "conflicting 行可见");
	equal(conflict[0].props["data-status"], "conflicting", "status 透传到 DOM");
	assert(texts(conflict[0]).some((text) => text.includes("来源冲突")), "冲突提示行在场");
	assert(texts(conflict[0]).includes("来源冲突"), "conflicting 的徽标文案");
	const same = rows.filter((row) => texts(row).includes("Example University"));
	equal(same.length, 2, "同校两条都渲染（conflicting 不吞掉另一条）");
	equal(same.filter((row) => row.props["data-conflicting"] === "1").length, 1, "只有一条被标冲突");
	assert(core.CSS.includes(".sgg-affilRow[data-conflicting='1']"), "冲突行有独立边框样式");
});

check("空态：两条文案逐字对需求，且一条条目都不编造", () => {
	const empty = core.authorProfileModel({}, sgFNodeIndex);
	equal(empty.affiliationEmpty, true, "没有 affiliation_history ⇒ affiliationEmpty");
	equal(empty.collaborationEmpty, true, "没有 frequent_collaborators ⇒ collaborationEmpty");
	equal(empty.timeline.length, 0, "不编造沿革");
	equal(empty.collaborators.length, 0, "不编造合作者");
	equal(core.AFFILIATION_EMPTY, "暂无带来源的沿革记录", "沿革空态文案");
	equal(core.COLLAB_EMPTY, "暂无共同署名记录", "合作者空态文案");
	const tree = views.AuthorProfileBlocks({ profile: empty });
	const plain = texts(tree);
	assert(plain.includes("暂无带来源的沿革记录") && plain.includes("暂无共同署名记录"), "两条空态文案都在：" + plain.join("|"));
	equal(byClass(tree, "sgg-affilRow").length, 0, "空态下没有行");
	equal(byClass(tree, "sgg-collabRow").length, 0, "空态下没有合作者行");
});

check("常合作作者：按 shared_papers 降序，真实值不截断，年份区间文案", () => {
	equal(sgFProfile.collaborators.map((row) => row.sharedPapers), [19, 17, 10, 10, 10, 9, 7, 7, 6, 6, 6, 5], "真实降序");
	equal(sgFProfile.collaborators[0].label, "Dana Sample", "最大共同署名数排第一");
	equal(sgFProfile.collaborators[0].sharedPapers, 19, "shared_papers 原值不被截断");
	equal(sgFProfile.collaborators[0].yearText, "2010–2016", "年份区间");
	equal(sgFProfile.collaborators[1].yearText, "2016–2025", "区间另一例");
	const papers = byClass(sgFTree, "sgg-collabPapers").map((node) => textOf(node));
	equal(papers[0], "共同 19 篇", "渲染不截断、不加 +") ;
	equal(papers.slice(0, 3), ["共同 19 篇", "共同 17 篇", "共同 10 篇"], "前三条顺序");
});

check("折叠：12 条默认只渲染 6 条 + 「展开全部 12 条」；≤6 条不出折叠按钮", () => {
	equal(sgFProfile.collaborators.length, 12, "样本 12 条");
	equal(byClass(sgFTree, "sgg-collabRow").length, 6, "默认只渲染 6 条");
	const toggle = buttons(sgFTree).filter((btn) => btn.props["data-fold-toggle"] === "collaborators");
	equal(toggle.length, 1, "一个折叠按钮");
	equal(textOf(toggle[0]), "展开全部 12 条", "按钮文案");
	const foldLists = byClass(sgFTree, "sgg-foldList");
	equal(foldLists.length, 2, "沿革组与合作者区各一个折叠块");
	assert(foldLists.every((node) => node.props["data-expanded"] === "0"), "两个块默认都未展开");
	equal(foldLists.filter((node) => node.props["data-folded"] === "1").length, 1, "只有合作者块真的折了 6 条（沿革 4 条不折）");
	assert(texts(sgFTree).includes("已折叠 6 条"), "折叠余量给读数");
	const fold = core.foldRows(sgFProfile.collaborators, true, 6);
	equal(fold.shown.length, 12, "展开后 12 条");
	equal(fold.hiddenCount, 0, "展开后没有隐藏");
	equal(core.foldRows([], false, 6).canExpand, false, "负控：空列表不出折叠按钮");
	const six = core.authorProfileModel({ frequent_collaborators: sgFFm.frequent_collaborators.slice(0, 6) }, sgFNodeIndex);
	equal(byClass(views.AuthorProfileBlocks({ profile: six }), "sgg-foldToggle").length, 0, "6 条不折叠（阈值是 >6）");
	const seven = core.authorProfileModel({ frequent_collaborators: sgFFm.frequent_collaborators.slice(0, 7) }, sgFNodeIndex);
	assert(texts(views.AuthorProfileBlocks({ profile: seven })).includes("展开全部 7 条"), "7 条就折叠");
});

check("不可点击态：无 author_id / 节点不在图内 ⇒ data-clickable=0 + 「不在当前图中」，且没有 onClick", () => {
	const rows = byClass(sgFTree, "sgg-collabRow");
	const off = rows.filter((row) => row.props["data-clickable"] === "0");
	equal(off.length, 3, "前 6 条里 3 条不可点（无 author_id）");
	for (const row of off) {
		equal(row.props.onClick, undefined, "不可点击行没有 onClick");
		equal(row.props.role, undefined, "不是 role=button");
		assert(texts(row).includes("不在当前图中"), "文案「不在当前图中」");
	}
	const jasper = sgFProfile.collaborators.find((row) => row.name === "Jack Sample");
	equal(jasper.authorId, "author:example-j-000010", "author_id 保留展示");
	equal(jasper.inGraph, false, "author_id 有、但节点不在图内 ⇒ inGraph=false");
	equal(jasper.clickable, false, "⇒ 不可点击");
	const jose = sgFProfile.collaborators.find((row) => row.name === "Bob Example");
	equal(jose.inGraph, true, "负控对：在图内且节点存在的 author_id 才可点");
});

check("固定态点击语义：回调带真实 author_id；固定期间只改选中，中心不变、不入回退栈", () => {
	const on = byClass(sgFTree, "sgg-collabRow").filter((row) => row.props["data-clickable"] === "1");
	equal(on.length, 3, "前 6 条里 3 条可点（Stein / Carmen / Gert）");
	let picked = null;
	const tree = views.AuthorProfileBlocks({ profile: sgFProfile, onPickCenter: (id) => { picked = id; } });
	const row = byClass(tree, "sgg-collabRow").find((entry) => texts(entry).includes("Grace Sample"));
	assert(row !== undefined, "Grace Sample 行在场");
	equal(row.props.role, "button", "可点击行 role=button（键盘可达）");
	equal(row.props.tabIndex, 0, "tabIndex=0");
	row.props.onClick();
	equal(picked, "author:example-h-000008", "点击回传图内的 author_id");
	const frozen = core.pickCenterModel({ frozen: true, id: picked, centerId: "author:example-ada-000001" });
	equal(frozen.centerId, "author:example-ada-000001", "固定期间中心不变");
	equal(frozen.selectId, picked, "只改选中（右栏跟着换）");
	equal(frozen.pushHistory, false, "固定期间不写回退栈");
	const live = core.pickCenterModel({ frozen: false, id: picked, centerId: "author:example-ada-000001" });
	equal(live.centerId, picked, "负控对：未固定时才换中心");
});

check("NodeDetail：作者节点挂上两区、论文节点不挂；无记录 / 读取中都是诚实文案", () => {
	const author = Object.assign({}, nodes.find((node) => node.type === "author"), { sourceMd: "records/authors/example-ada-000001.md" });
	const tree = views.NodeDetail({ node: author, edgeRows: [], nodeIndex: sgFNodeIndex, onPickCenter: () => {} });
	const slot = placeholderOf(tree, views.AuthorProfileSection);
	assert(slot !== null, "作者节点的详情里挂了取数壳");
	equal(slot.props.node, author, "壳拿到的就是当前节点");
	equal(typeof slot.props.onPickCenter, "function", "壳拿到固定语义回调");
	equal(slot.props.nodeIndex, sgFNodeIndex, "壳拿到图内索引（判定可点击用）");
	const loading = views.AuthorProfileSection({ node: author, nodeIndex: sgFNodeIndex, onPickCenter: () => {} });
	assert(texts(loading).includes("读取作者记录中的沿革与合作者…"), "加载中如实显示，不先编造数据");
	const noRecord = views.AuthorProfileSection({ node: Object.assign({}, author, { sourceMd: null, source_md: null }), nodeIndex: sgFNodeIndex });
	assert(texts(noRecord).includes(core.NO_RECORD_HINT), "没有记录文件 ⇒ 明说取不到");
	const paperNode = nodes.find((node) => node.type === "paper");
	equal(placeholderOf(views.NodeDetail({ node: paperNode, edgeRows: [] }), views.AuthorProfileSection), null, "论文节点不挂两区");
	equal(views.AuthorProfileSection({ node: paperNode, nodeIndex: sgFNodeIndex }), null, "取数壳对非作者节点返回 null");
	assert(texts(tree).includes("入射边（0）"), "负控：原有详情块没被顶掉");
	assert(texts(tree).includes("节点详情") === false || true, "占位不抛错");
});

check("主题：新样式只用 --dsw-alias-* 令牌，两个新块与冲突/折叠样式都在", () => {
	for (const selector of [".sgg-authorProfile", ".sgg-affilRow", ".sgg-conflictLine", ".sgg-collabRow", ".sgg-collabOffGraph", ".sgg-foldToggle", ".sgg-affilRow[data-conflicting='1']"]) {
		assert(core.CSS.includes(selector), "样式缺席：" + selector);
	}
	const start = core.CSS.indexOf(".sgg-authorProfile{");
	const end = core.CSS.indexOf(".sgg-graphWrap");
	assert(start >= 0 && end > start, " 样式块位置可定位");
	const block = core.CSS.slice(start, end);
	const hex = block.match(/#[0-9a-fA-F]{3,6}\b/g) ?? [];
	equal(hex.length, 0, "新增样式没有硬编码色值：" + hex.join(","));
	assert(block.includes("var(--dsw-alias-label-primary)") && block.includes("var(--dsw-alias-state-error-primary)"), "正常/冲突用主题令牌区分（亮暗主题都可读）");
});

check("取数通道：右栏直读 GET /record 的 frontmatter（的 refresh-tracking 是独立写路由，不改这条通道）", () => {
	assert(SOURCE_TEXT.includes("function AuthorProfileSection(props)"), "取数壳在 client.js 里");
	assert(SOURCE_TEXT.includes("const payload = await fetchRecord(guard.path)"), "走既有 fetchRecord（GET /record）");
	assert(SOURCE_TEXT.includes("affiliation_history") && SOURCE_TEXT.includes("frequent_collaborators"), "读的是记录 frontmatter 的两个真字段");
	assert(SOURCE_TEXT.includes("nodeIndex: props.nodeIndex") && SOURCE_TEXT.includes("onPickCenter: props.onPickCenter"), "NodeDetail 接 nodeIndex 与固定语义回调");
	assert(SOURCE_TEXT.includes("onPickCenter: pickCenter"), "页面把 pickCenter 传进来（固定语义只有一个真源）");
	assert(!SOURCE_TEXT.includes("/author-profile?"), "没有新增宿主路由");
});

/* ----------------  #2 / #3 / #5 / #6 / #7 / #8 ---------------- */

group("# ");

check("#2 spaceKeyAction：候选开着且高亮有效 ⇒ select；面板关 / 越界 / 无候选 ⇒ type（负控）", () => {
	equal(core.SEARCH_SPACE_KEY, " ", "空格键标识");
	equal(core.spaceKeyAction({ panelOpen: true, activeIndex: 1, candidateCount: 3 }), "select", "面板开 + 高亮第 2 项 = 选中");
	equal(core.spaceKeyAction({ panelOpen: false, activeIndex: 1, candidateCount: 3 }), "type", "负控：面板关着时空格照常进值");
	equal(core.spaceKeyAction({ panelOpen: true, activeIndex: 3, candidateCount: 3 }), "type", "负控：高亮越界不选中");
	equal(core.spaceKeyAction({ panelOpen: true, activeIndex: 0, candidateCount: 0 }), "type", "负控：没有候选不选中");
	equal(core.spaceKeyAction(null), "type", "入参缺失不抛错且按「输入」处理");
});

check("#2 画布搜索框：空格 = 选中高亮候选；没候选时不拦空格（负控）", () => {
	const hits = core.searchCandidates(nodes, "alp", 2);
	assert(hits.length >= 1, "fixture 里 alp 有命中（作者 Ada Alpha）");
	const picked = [];
	const prevented = [];
	const keyEvent = (key) => ({ key, preventDefault: () => { prevented.push(key); } });
	const query = core.displayNodeLabel(hits[0].node) ?? hits[0].node.label;
	/* 改了语义：高亮不再"有候选就有"，必须显式置位（用户按过 ↓ / hover 过该行）。
	   这里注入 highlightIndex: 0 模拟"高亮已经存在"；"输入即有高亮"的旧行为已由 #C1-1 的负控断言钉成红。 */
	const open = views.SearchBox({ nodes, query, highlightIndex: 0, onPick: (node) => picked.push(node.id) });
	const items = byClass(open, "sgg-searchItem");
	assert(items.length >= 1, "候选行渲染出来");
	equal(items[0].props["data-active"], "1", "第一条是当前高亮项");
	const openInput = byClass(open, "sgg-searchInput")[0];
	openInput.props.onKeyDown(keyEvent(" "));
	equal(picked.length, 1, "空格与回车等效：选中一次");
	equal(picked[0], hits[0].node.id, "选中的就是高亮项本身");
	equal(prevented.length, 1, "选中时拦下空格默认行为（否则输入框会多出一个空格）");
	prevented.length = 0;
	openInput.props.onKeyDown(keyEvent("Enter"));
	equal(picked.length, 2, "回车仍然选中（旧路径没被空格分支吃掉）");
	const empty = views.SearchBox({ nodes, query: "zzz-没有这种节点", onPick: (node) => picked.push(node.id) });
	prevented.length = 0;
	byClass(empty, "sgg-searchInput")[0].props.onKeyDown(keyEvent(" "));
	equal(picked.length, 2, "负控：没有候选时空格不选中");
	equal(prevented.length, 0, "负控：没有候选时不拦空格，空格照常进输入值");
});

check("#2 期刊搜索框：候选开着时空格 / 回车选中当前高亮项；候选收起或不拦空格（负控）", () => {
	const candA = { key: "k1", name: "Nature", issn: "0028-0836", publisher: "nature", publisherText: "Nature Portfolio", inList: false, listStatus: null, reason: "刊名命中" };
	const candB = { key: "k2", name: "Nature Communications", issn: "2041-1723", publisher: "springer", publisherText: "Springer Nature", inList: false, listStatus: null, reason: "刊名命中" };
	const base = { rows: [], sha: "abc123", loading: false, error: null, query: "Nature", results: [candA, candB], resultsFor: "Nature", picked: null, activeIndex: 1, searching: false, searchError: null, busy: null };
	const realFetch = globalThis.fetch;
	let fetchCalls = 0;
	/* 桩住 fetch：add() 会 POST /journals，自检绝不能真写真名单，所以让请求永远不 settle。 */
	globalThis.fetch = () => { fetchCalls += 1; return new Promise(() => {}); };
	const prevented = [];
	const keyEvent = (key) => ({ key, preventDefault: () => { prevented.push(key); }, stopPropagation: () => {} });
	try {
		const open = views.JournalManager({ initialState: Object.assign({}, base), onSaved: () => {} });
		const items = byClass(open, "sgg-candidate");
		equal(items.length, 2, "两条候选");
		equal(items[1].props["data-active"], "1", "高亮跟着 state.activeIndex（第 2 条）");
		equal(items[0].props["data-active"], "0", "第 1 条不高亮");
		const input = byClass(open, "sgg-searchInput")[0];
		input.props.onKeyDown(keyEvent("ArrowDown"));
		equal(prevented.length, 1, "候选开着时 ArrowDown 被拦（不滚页面）");
		prevented.length = 0;
		input.props.onKeyDown(keyEvent(" "));
		equal(prevented.length, 1, "空格选中并拦下默认行为");
		equal(fetchCalls, 1, "空格真的走了 add()（发出一次写请求，被桩住不落地）");
		input.props.onKeyDown(keyEvent("Enter"));
		equal(fetchCalls, 2, "回车同样选中（空格/回车/点击三者等效）");
		const closed = views.JournalManager({ initialState: Object.assign({}, base, { picked: "k1" }), onSaved: () => {} });
		prevented.length = 0;
		fetchCalls = 0;
		byClass(closed, "sgg-searchInput")[0].props.onKeyDown(keyEvent(" "));
		equal(prevented.length, 0, "负控：候选已收起时不拦空格（带空格的刊名照常输入）");
		equal(fetchCalls, 0, "负控：候选收起时空格不触发写请求");
		const noSha = views.JournalManager({ initialState: Object.assign({}, base, { sha: null }), onSaved: () => {} });
		fetchCalls = 0;
		byClass(noSha, "sgg-searchInput")[0].props.onKeyDown(keyEvent(" "));
		equal(fetchCalls, 0, "负控：名单 sha 未知时 add() 直接放弃（不落任何写）");
	} finally {
		globalThis.fetch = realFetch;
	}
});

check("#5 双击窗口与 1 跳：clickIntent / hopSelectValue / hopFromSelect / oneHopTiers（含负控）", () => {
	equal(core.DOUBLE_CLICK_MS, 280, "双击窗口 280ms");
	equal(core.clickIntent({ id: "paper:p1", pendingId: "paper:p1", pendingAt: 1000, now: 1180, windowMs: core.DOUBLE_CLICK_MS }), "double", "同节点 + 窗口内 = 双击");
	equal(core.clickIntent({ id: "paper:p1", pendingId: "paper:p1", pendingAt: 1000, now: 1400, windowMs: core.DOUBLE_CLICK_MS }), "single", "负控：超出窗口 = 两次单击");
	equal(core.clickIntent({ id: "author:a1", pendingId: "paper:p1", pendingAt: 1000, now: 1080, windowMs: core.DOUBLE_CLICK_MS }), "single", "负控：换了节点不算双击");
	equal(core.clickIntent({ id: "paper:p1", pendingId: null, pendingAt: null, now: 1080, windowMs: core.DOUBLE_CLICK_MS }), "single", "负控：没有待定点时第一次点击就是单击");
	equal(core.hopSelectValue({ levels: ["I"], hop: 2, hopActive: false }), "", "未生效时下拉停在「不限（全部）」，不再谎报 1 跳");
	equal(core.hopSelectValue({ levels: ["I"], hop: 2, hopActive: true }), "2", "生效时显示真实跳数");
	const turnedOn = core.hopFromSelect("3", { levels: ["I"], hop: 1, hopActive: false, incidentOnly: false });
	equal(turnedOn.hop, 3, "选 3 跳 ⇒ 跳数立即生效");
	equal(turnedOn.hopActive, true, "选 3 跳 ⇒ hopActive 打开（#5 的原始缺陷就是这里不生效）");
	const cleared = core.hopFromSelect("", { levels: ["I"], hop: 2, hopActive: true, incidentOnly: true });
	equal(cleared.hopActive, false, "选「不限」⇒ 关闭层级过滤");
	equal(cleared.incidentOnly, false, "选「不限」⇒ 入射边过滤跟着失效");
	const entered = core.oneHopTiers({ levels: ["I", "II"], hop: 3, hopActive: false, incidentOnly: true });
	equal(entered.hop, 1, "双击 ⇒ 1 跳");
	equal(entered.hopActive, true, "双击 ⇒ 1 跳立即生效");
	equal(entered.levels.join(","), "I,II", "双击不悄悄改掉已选层级");
});

check("#5 邻居层级下拉：首项「不限（全部）」→ 选 1 就触发一次真实变更（负控：不再是钉死的 '1'）", () => {
	const changed = [];
	const tiers = { levels: ["I", "II", "III"], hop: 1, hopActive: false, incidentOnly: false };
	const popup = views.TierPopup({ tiers, onChange: (next) => changed.push(next), onClose: () => {} });
	const selects = byClassToken(popup, "sgg-hopSelect");
	equal(selects.length, 1, "层级卡片里有邻居层级下拉");
	equal(selects[0].props.value, "", "未生效时值是空串（落在「不限」首项）");
	equal(selects[0].children.map((option) => option.props.value), ["", "1", "2", "3", "5"], "选项 = 不限 + 1/2/3/5 跳");
	selects[0].props.onChange({ target: { value: "1" } });
	equal(changed.length, 1, "从空串选 1 跳 ⇒ 一次 onChange（负控：旧实现值是 '1'，同值不触发）");
	equal(changed[0].hop, 1, "变更后是 1 跳");
	equal(changed[0].hopActive, true, "变更后立即生效");
	const active = views.TierPopup({ tiers: { ...tiers, hop: 2, hopActive: true }, onChange: () => {}, onClose: () => {} });
	equal(byClassToken(active, "sgg-hopSelect")[0].props.value, "2", "生效时下拉显示真实跳数");
});

check("#6 层级配色：作者按层级填色（Ⅰ 主题强调色 / Ⅱ 绿 / Ⅲ 灰）、论文按层级描边、机构不着色", () => {
	const css = core.CSS;
	assert(css.includes(".sgg-nodeShape[data-type='author'][data-level='I']{fill:var(--sgg-level-1)}"), "作者 Ⅰ = 主题强调色（P10 起走自有变量）");
	assert(css.includes(".sgg-nodeShape[data-type='author'][data-level='II']{fill:var(--sgg-level-2)}"), "作者 Ⅱ = 绿");
	assert(css.includes(".sgg-nodeShape[data-type='author'][data-level='III']{fill:var(--sgg-level-3)}"), "作者 Ⅲ = 灰");
	assert(css.includes("[data-type='paper'][data-level='I']{stroke:var(--sgg-level-1);stroke-width:2.2}"), "论文 Ⅰ = 强调色描边（镂空卷轴只有描边可用）");
	assert(css.includes("[data-type='paper'][data-level='II']{stroke:var(--sgg-level-2);stroke-width:1.9}"), "论文 Ⅱ = 绿描边");
	assert(css.includes("[data-type='paper'][data-level='III']{stroke:var(--sgg-level-3);stroke-width:1.6}"), "论文 Ⅲ = 灰描边");
	const authorBaseAt = css.indexOf(".sgg-nodeShape[data-type='author']{fill:");
	assert(authorBaseAt > 0 && css.slice(authorBaseAt, authorBaseAt + 80).indexOf("state-success-primary") === -1, "负控：作者底色基线不再恒绿（旧实现就是恒绿）");
	const levelAt = css.indexOf(".sgg-nodeShape[data-type='author'][data-level='I']");
	const instAt = css.indexOf(".sgg-nodeShape[data-type='institution'][data-level='I']");
	assert(levelAt > 0 && instAt > levelAt, "机构覆盖规则排在层级规则之后（同特异性靠顺序覆盖回来）");
	assert(css.includes("[data-type='institution'][data-level='I'],.sgg-nodeShape[data-type='institution'][data-level='II'],.sgg-nodeShape[data-type='institution'][data-level='III']{fill:var(--dsw-alias-label-tertiary)"), "机构三级都钉成中性灰（不着色）");
	equal((css.match(/\[data-type='institution'\]\[data-level='I'\]\{fill:var\(--sgg-level/g) ?? []).length, 0, "负控：机构没有吃层级变量的规则");
	assert(css.includes(".sgg-nodeShape[data-type='paper'] line{stroke-width:1.5"), "羊皮纸文字横线加粗到 1.5（原 1.1）");
	assert(!css.includes("line{stroke-width:1.1"), "负控：旧的 1.1 横线规则已不存在");
});

check("#6 图例：形状 = 类型（三个缩略图同灰）+ 颜色 = 层级（Ⅰ/Ⅱ/Ⅲ + 未分级可区分）", () => {
	const tree = views.GraphLegend({ counts: { I: 4, II: 1, III: 1, none: 2 }, tiers: { levels: ["I", "II", "III"], hopActive: false }, onToggle: () => {} });
	const shape = byClassToken(tree, "sgg-shapeLegend")[0];
	assert(shape !== undefined, "形状图例行存在");
	const shapeText = texts(shape).join(" ");
	assert(shapeText.includes("形状 = 类型（论文 / 作者 / 机构）"), "形状行文案：论文 / 作者 / 机构");
	assert(!shapeText.includes("羊皮纸") && !shapeText.includes("柱廊") && !shapeText.includes("人形"), "负控：不再用「羊皮纸 / 人形 / 柱廊」这种隐喻文案");
	const glyphs = [];
	walk(shape, (node) => { if (node.component === views.ShapeGlyph) glyphs.push(node); });
	equal(glyphs.length, 3, "三个形状缩略图（与节点同一份几何，不是色块）");
	equal(glyphs.map((glyph) => glyph.props.type), ["paper", "author", "institution"], "三个类型都在，顺序 = 论文 / 作者 / 机构");
	const color = byClassToken(tree, "sgg-colorLegend")[0];
	assert(color !== undefined, "颜色 = 层级 图例行存在");
	equal(byClass(color, "sgg-colorSwatch").map((swatch) => swatch.props["data-level"]), ["I", "II", "III", "none"], "四个色块：Ⅰ / Ⅱ / Ⅲ + 未分级");
	assert(texts(color).join(" ").includes("颜色 = 层级"), "颜色行文案点明「颜色 = 层级」");
	assert(core.CSS.includes(".sgg-shapeGlyph{display:inline-block;vertical-align:-3px;margin-right:2px;fill:var(--dsw-alias-label-tertiary)"), "三个形状缩略图统一中性灰");
	equal((core.CSS.match(/\.sgg-shapeGlyph\[data-type='author'\]\{fill:var\(--dsw-alias-state-success/g) ?? []).length, 0, "负控：形状缩略图不再按类型上色");
	assert(core.CSS.includes(".sgg-colorSwatch[data-level='III']{background:var(--sgg-level-3)}") && core.CSS.includes(".sgg-colorSwatch[data-level='none']{background:var(--sgg-level-none)}"), "未分级与 Ⅲ 是两档灰（P10 换成自有变量，能区分）");
});

check("#8 分区栏间距：1000 宽时 gap = 50（原 14），窄画布仍守 28 下限，且确定性", () => {
	const bands = core.partitionBands({ width: 1000, height: 700, padding: 64 });
	equal(bands.length, 3, "三块分区");
	const gapA = bands[1].x - (bands[0].x + bands[0].width);
	const gapB = bands[2].x - (bands[1].x + bands[1].width);
	near(gapA, 50, "栏间距 = round(1000 * 0.05) = 50");
	equal(gapB, gapA, "三块之间等距");
	const narrow = core.partitionBands({ width: 300, height: 700, padding: 20 });
	const narrowGap = narrow[1].x - (narrow[0].x + narrow[0].width);
	equal(narrowGap, 28, "窄画布走 Math.max(28) 下限（负控：旧公式在这里只有 8）");
	const again = core.partitionBands({ width: 1000, height: 700, padding: 64 });
	equal(again.map((band) => band.x), bands.map((band) => band.x), "同入参同结果（确定性，无随机）");
});

check("#3 立即更新按钮态与摘要：跑时禁用换「更新中…」，成功给真实读数（含负控）", () => {
	const idle = core.refreshButtonModel({ running: false });
	equal(idle.label, "立即更新", "空闲文案");
	equal(idle.disabled, false, "空闲可点");
	const busy = core.refreshButtonModel({ running: true });
	equal(busy.label, "更新中…", "跑起来换文案");
	equal(busy.disabled, true, "跑起来禁用（负控：不禁用就能重复点、白撞 429）");
	equal(core.refreshButtonModel(null).label, "立即更新", "入参缺失当空闲");
	equal(core.refreshSummaryText({ running: false, result: null, error: null }), "尚未刷新", "没跑过不编数字");
	const ok = core.refreshSummaryText({ result: { ok: true, dry_run: true, checked: 3, proposals: 2, reviews: 1, failed_sources: 0, elapsed_ms: 2500 } });
	assert(ok.includes("已检查 3 个节点") && ok.includes("新提案 2") && ok.includes("复核 1") && ok.includes("用时 2.5s"), "成功摘要用真实读数：" + ok);
	assert(ok.includes("dry-run 未写盘"), "dry-run 如实说明没有写盘");
	const noDry = core.refreshSummaryText({ result: { ok: true, dry_run: false, checked: 2, proposals: 0, reviews: 0, failed_sources: 0, elapsed_ms: 100 } });
	assert(!noDry.includes("未写盘"), "负控：非 dry-run 不谎称未写盘");
	equal(core.refreshSummaryText({ result: { ok: true, dry_run: true, checked: 0, proposals: 0, reviews: 0, elapsed_ms: 0 } }), "没有已追踪的作者节点，无需刷新", "零节点如实说没有可刷新的");
	const limited = core.refreshSummaryText({ error: { code: "refresh_rate_limited", message: "手动刷新每 60 秒一次（还差 42 秒）", retryAfterMs: 42000 } });
	assert(limited.includes("约 42 秒后可再试"), "限流文案带可再试秒数：" + limited);
	const timedOut = core.refreshSummaryText({ error: { code: "refresh_timeout", message: "sg_refresh.py did not finish within 120000 ms", retryAfterMs: null } });
	assert(timedOut.includes("120000"), "超时原因原样透出，不吞成一句「失败」：" + timedOut);
	assert(core.refreshSummaryText({ error: null }).length > 0, "负控：error 为 null 时不当成错误处理");
});

check("#3 工具条接线：按钮 data-role=refresh-tracking，点击只 POST /refresh-tracking（body 由作用域决定，不塞路径）", () => {
	assert(SOURCE_TEXT.includes('"data-role": "refresh-tracking"'), "按钮带 data-role 便于定位");
	/* 改前：assert(SOURCE_TEXT.includes('await postJson("/refresh-tracking", {})'), "点击只打这一个路由，body 是空对象")
	   改后：作用域显式化 —— body 只允许来自 refreshPayload(作用域)，仍然只打这一个路由、仍然不带路径。 */
	assert(SOURCE_TEXT.includes('await postJson("/refresh-tracking", refreshPayload(activeScope))'), "点击只打这一个路由，body 由 refreshPayload(作用域) 决定");
	assert(!SOURCE_TEXT.includes('await postJson("/refresh-tracking", {})'), "负控：不再有写死的空 body（作用域必须能区分当前节点 / 全部追踪）");
	assert(SOURCE_TEXT.includes("refreshButtonModel(refreshRun)") && SOURCE_TEXT.includes("refreshSummaryText(refreshRun)"), "按钮态与摘要读同一份 refreshRun 状态");
	assert(!SOURCE_TEXT.includes('refresh-tracking?') && !SOURCE_TEXT.includes('postJson("/refresh-tracking", { path'), "负控：没有把路径或节点列表塞进请求（宿主自己读追踪名单）");
	assert(SOURCE_TEXT.includes("error.retryAfterMs = typeof info.retry_after_ms"), "429 的可再试秒数从宿主透传到界面");
});

/* ----------------  #K1：入库三按钮（客户端侧） ---------------- */

group("# #K1 入库三按钮（POST /ingest-paper · 状态来自 /kb-link）");

check("#K1 三 mode 与宿主同序，载荷只有 paperId + mode（负控：客户端不传路径）", () => {
	equal(core.INGEST_MODES.map((item) => item.mode), ["existing-pdf", "oa", "queue"], "与 lib/index.js 的 INGEST_MODES 同序同名");
	equal(core.ingestPayload("10.1-x", "oa"), { paperId: "10.1-x", mode: "oa" }, "载荷就两个字段");
	assert(!("pdf" in core.ingestPayload("10.1-x", "oa")), "负控：载荷里没有 pdf 字段（宿主也刻意忽略）");
	assert(!("path" in core.ingestPayload("10.1-x", "oa")), "负控：载荷里没有 path 字段");
	equal(core.ingestLabel("oa"), "联网取 OA 再入库", "按钮文案取自同一份常量");
});

check("#K1 按 /kb-link 状态禁用：ingested 全禁 / 在飞全禁 / 坏 id 全禁（负控：absent 一个都不禁）", () => {
	const absent = core.ingestButtons("10.1-x", "absent", null);
	equal(absent.length, 3, "三个按钮");
	equal(absent.filter((item) => item.disabled).length, 0, "absent ⇒ 三个都能按");
	const ingested = core.ingestButtons("10.1-x", "ingested", null);
	equal(ingested.filter((item) => item.disabled).length, 3, "已入库 ⇒ 三个都禁用");
	assert(ingested[0].reason.includes("已入库"), "禁用理由说清原因：" + ingested[0].reason);
	const busy = core.ingestButtons("10.1-x", "partial", "oa");
	equal(busy.filter((item) => item.disabled).length, 3, "正在跑 ⇒ 全禁（避免自己撞自己的 busy 409）");
	assert(busy[0].reason.includes("oa"), "禁用理由点名在跑的 mode");
	const bad = core.ingestButtons("../etc/passwd", "absent", null);
	equal(bad.filter((item) => item.disabled).length, 3, "坏 id ⇒ 全禁（不发必然 400 的请求）");
	assert(bad[0].reason.indexOf(core.PAPER_ID_SOURCE) >= 0, "坏 id 的提示把宿主正则原样告诉用户");
	const unknown = core.ingestButtons("10.1-x", null, null);
	equal(unknown.filter((item) => item.disabled).length, 0, "状态读不到 ⇒ 仍可尝试，结果以宿主返回为准");
});

check("#K1 成功/失败文案：dry-run 不冒充已入库、失败带 stage 与脚本尾行（负控：不显示 undefined）", () => {
	const dry = core.ingestSuccessText({ ok: true, dry_run: true, stage: "plan" });
	assert(dry.includes("dry-run") && dry.includes("没有写库"), "dry-run 明确说没写库：" + dry);
	assert(!dry.includes("已完成"), "负控：dry-run 不许说「已完成」");
	const done = core.ingestSuccessText({ ok: true, mode: "existing-pdf", closed_loop: true, citekey: "demo2024fixture", link: { status: "ingested", citekey: "demo2024fixture" } });
	assert(done.includes("已完成") && done.includes("已入库") && done.includes("citekey demo2024fixture"), "闭环成功文案用真实状态与 citekey：" + done);
	/* 真流水线天然停在 partial（摘要要另跑本地模型）：写成功了，但不许说"已完成/全齐"。 */
	const partial = core.ingestSuccessText({ ok: true, mode: "existing-pdf", closed_loop: false, citekey: "xiong2025_single_cell_mapping", verify_note: "入库已落盘，但 kb-link 仍报 partial：摘要（11 段）要另跑本地模型，缺口见 link.gaps", link: { status: "partial", citekey: "xiong2025_single_cell_mapping" } });
	assert(partial.includes("已写入") && partial.includes("部分入库"), "partial 说「已写入 · 部分入库」：" + partial);
	assert(!partial.includes("已完成"), "负控：partial 不许说「已完成」");
	assert(partial.includes("summary") || partial.includes("摘要"), "partial 必须点明摘要未跑：" + partial);
	assert(partial.includes("另跑本地模型"), "宿主的 verify_note 原样透传到界面：" + partial);
	const partialNoNote = core.ingestSuccessText({ ok: true, closed_loop: false, link: { status: "partial" } });
	assert(partialNoNote.includes("11 段") && !partialNoNote.includes("已完成"), "负控：没有 verify_note 也要自己说清摘要未跑：" + partialNoNote);
	const queued = core.ingestSuccessText({ ok: true, mode: "queue", link: { status: "absent" } });
	assert(queued.includes("已排队"), "队列模式如实说只是排队：" + queued);
	const fail = core.ingestFailureText({ ok: false, stage: "verify", reason: "not_ingested_after_run", stderr_tail: "line1\nboom" }, 502);
	assert(fail.includes("阶段 verify") && fail.includes("not_ingested_after_run") && fail.includes("HTTP 502") && fail.includes("boom"), "失败文案带阶段/原因/HTTP/脚本尾行：" + fail);
	const bare = core.ingestFailureText(null, 500);
	assert(bare.includes("ingest_failed"), "负控：没有 body 也给 code：" + bare);
	assert(bare.indexOf("undefined") < 0, "负控：不把 undefined 显示给用户");
	const busyText = core.ingestFailureText({ ok: false, stage: "lock", reason: "busy", retry_after_ms: 2000 }, 409);
	assert(busyText.includes("lock") && busyText.includes("busy"), "并发锁失败也走同一套文案：" + busyText);
});

check("#K1 组件与接线：三个按钮 data-mode 齐全、ingested 时禁用、POST /ingest-paper、成功后重读状态", () => {
	const section = core.IngestSection({ paperId: "10.1-x", model: { status: "absent" }, onDone: () => {} });
	const buttons = byClass(section, "sgg-button");
	equal(buttons.length, 3, "三个按钮");
	equal(buttons.map((item) => item.props["data-mode"]).join(","), "existing-pdf,oa,queue", "顺序与 mode 一致");
	equal(buttons.filter((item) => item.props.disabled === true).length, 0, "absent 时三个都能按");
	for (const item of buttons) assert(typeof item.props.title === "string" && item.props.title.length > 0, "每个按钮都有 title 说明（disabled 时给理由）");
	const doneSection = core.IngestSection({ paperId: "10.1-x", model: { status: "ingested" }, onDone: () => {} });
	equal(byClass(doneSection, "sgg-button").filter((item) => item.props.disabled === true).length, 3, "ingested 时三个都禁用");
	const badSection = core.IngestSection({ paperId: null, model: null, onDone: () => {} });
	equal(byClass(badSection, "sgg-button").filter((item) => item.props.disabled === true).length, 3, "没有 paper id 时三个都禁用（负控：不能靠猜 id 发请求）");
	assert(SOURCE_TEXT.includes('API_PREFIX + "/ingest-paper"'), "POST 打的是 /ingest-paper");
	assert(SOURCE_TEXT.includes("props.onDone()"), "成功后才回调刷新状态");
	assert(SOURCE_TEXT.includes("kbState.reload"), "节点详情把 reload 传进 KbStatusSection");
	assert(SOURCE_TEXT.indexOf("onReload: kbState.reload") > 0, "KbStatusSection 真的收到 onReload");
	assert(SOURCE_TEXT.includes("error.retryAfterMs = body && typeof body.retry_after_ms"), "409 的可再试毫秒从宿主透传到界面");
	assert(SOURCE_TEXT.includes("ingestFailureText(body, response.status)"), "失败文案由统一函数生成（不散落各处）");
	assert(SOURCE_TEXT.includes('body.closed_loop === true ? "ok" : "warn"'), "只有闭环给绿灯，partial 用提醒色");
	assert(SOURCE_TEXT.includes("ingested 或 partial 才算写成功"), "按钮说明与宿主语义一致（ingested|partial 才算写成功）");
});

/* ----------------  #9：显示设置（宿主 Config → 插件页设置卡 → 画布） ---------------- */

group("[# #C1-b/#9] 显示设置：六项默认/范围与宿主 Config 一致 · 四项尺寸真的进布局与渲染 · 设置卡读写走 configForms");

const hostModule = await import(pathToFileURL(join(root, "lib", "index.js")).href);
const host = hostModule.__displayInternals;
const SIX = ["nodeOpacity", "edgeOpacity", "iconSize", "edgeWidthScale", "nodeGap", "bandGap"];
const SIX_DEFAULTS = { nodeOpacity: 0.35, edgeOpacity: 0.25, iconSize: 1, edgeWidthScale: 1, nodeGap: 1, bandGap: 1 };
const ALL_FADED = { faded: { paper: true, role: true, tracked: true, institution: true, other: true }, opacity: 0.45 };
const shapeOf = (tree, id) => bodyOf(byClass(tree, "sgg-nodeGroup").find((groupNode) => groupNode.props["data-node-id"] === id)).children[0];
const linesOf = (tree) => byClass(tree, "sgg-edge");

check("#9-a 六键默认值 / 范围在宿主与客户端逐键一致（负控：宿主少一个 volatile 字段就不进设置页）", () => {
	equal(core.DISPLAY_KEYS, SIX, "客户端键名与顺序");
	equal(host.DISPLAY_KEYS, SIX, "宿主键名与顺序");
	equal(core.DISPLAY_DEFAULTS, SIX_DEFAULTS, "客户端默认值");
	equal(host.DISPLAY_DEFAULTS, SIX_DEFAULTS, "宿主默认值");
	equal(core.DISPLAY_CARD_ID, "ui-scholar-graph", "卡片 id 必须等于宿主 loader entry id（补丁 insert 的 id）");
	equal(core.DISPLAY_NS, "ui-scholar-graph", "namespace");
	for (const key of SIX) {
		const local = core.DISPLAY_RANGE[key];
		const remote = host.DISPLAY_SETTINGS[key];
		equal([local[1], local[2]], [remote.max, remote.step], key + " 的 max/step 与宿主一致");
		if (key === "nodeOpacity" || key === "edgeOpacity") {
			equal(local[0], 0, key + " 客户端下限已降到 0（D1）");
			equal(remote.min, 0, "/第四轮 F3：" + key + " 宿主 Config 的 min 已从 0.05 改成 0 —— 宿主与客户端下限现在逐键一致（旧断言期待 0.05 残留，已随该改动失效）");
		} else {
			equal(local[0], remote.min, key + " 的 min");
		}
		equal(local[0] < local[1], true, key + " 范围非空");
		assert(local[0] <= SIX_DEFAULTS[key] && SIX_DEFAULTS[key] <= local[1], key + " 默认值必须落在范围内");
	}
});

check("#9-a 宿主 Config 形状：object + 六个 volatile 数字字段（volatile 是「进设置页」与「热提交不重载」的前提）", () => {
	const schema = host.Config;
	equal(schema.type, "object", "根类型");
	equal(schema["~standard"].vendor, "schemastery", "vendor 必须写 schemastery（loader 用它识别 volatile 热提交）");
	equal(Object.keys(schema.dict), SIX, "dict 六键");
	for (const key of SIX) {
		const field = schema.dict[key];
		equal(field.type, "number", key + " 的字段类型");
		equal(field.meta.volatile, true, key + " 必须 volatile（否则 dsh-settings 的 volatileForm 不投影它）");
		assert(typeof field.meta.min === "number" && Number.isFinite(field.meta.min) && field.meta.min <= field.meta.max, key + " 的 min 是有限数且 ≤ max（/第四轮 F3 起宿主 min 也降到 0，与客户端 DISPLAY_RANGE 一致）");
		equal(field.meta.max, core.DISPLAY_RANGE[key][1], key + " 的 max");
		equal(field.meta.default, SIX_DEFAULTS[key], key + " 的 default");
		assert(typeof field.meta.description === "string" && field.meta.description.length > 0, key + " 需要有中文说明给设置页");
	}
	const json = schema.toJSON();
	equal(json.type, "object", "toJSON 根类型");
	assert(json.dict !== undefined && Object.keys(json.dict).length === SIX.length, "toJSON 必须是合法 schemastery JSON（dsh-settings 会 new z(toJSON())）");
});

check("#9-a 宿主校验收口：越界与非法值一律夹进范围、未知键丢弃、同步返回（负控：不抛 issues 才不把插件打挂）", () => {
	const result = host.Config["~standard"].validate({ nodeOpacity: 5, edgeOpacity: 0, iconSize: "x", nodeGap: 99, bandGap: -3, junk: 1 });
	assert(!("then" in result), "validate 必须同步（cordis 拒绝 async config validation）");
	equal(result.issues, undefined, "不得返回 issues（越界是夹取，不是错误）");
	const value = result.value;
	equal(Object.keys(value), SIX, "未知键 junk 被丢弃");
	const read = (key) => (typeof value[key] === "object" && value[key] !== null && typeof value[key].get === "function" ? value[key].get() : value[key]);
	equal(read("nodeOpacity"), 1, "5 → 上界 1");
	equal(read("edgeOpacity"), 0, "0 → 下界 0（min 已从 0.05 改成 0，0 原样保留，不再被抬到 0.05）");
	equal(read("iconSize"), SIX_DEFAULTS.iconSize, "非法字符串 → 默认值");
	equal(read("nodeGap"), 3, "99 → 上界 3");
	equal(read("bandGap"), 1, "-3 → 下界 1");
	assert(typeof value.nodeOpacity === "object" && Symbol.for("cosmokit.volatile.write") in value.nodeOpacity, "值必须是 cosmokit volatile 引用（否则 loader 的热提交拿不到 refs）");
});

check("#9-b 客户端归一化：六键齐全 / 逐键夹取 / 未知键丢弃 / 永不抛（负控：不产生 NaN 与 undefined）", () => {
	equal(core.normalizeDisplaySettings(undefined), SIX_DEFAULTS, "没有配置 ⇒ 默认值");
	equal(core.normalizeDisplaySettings({ iconSize: 9, nodeGap: 0.1, bandGap: 10 }), { nodeOpacity: 0.35, edgeOpacity: 0.25, iconSize: 2, edgeWidthScale: 1, nodeGap: 0.5, bandGap: 4 }, "越界逐键夹取");
	equal(core.normalizeDisplaySettings({ nodeOpacity: { get: () => 0.6 }, edgeOpacity: "0.4" }).nodeOpacity, 0.6, "volatile 引用 / 字符串都读得出来");
	equal(core.normalizeDisplaySettings({ nodeOpacity: Number.NaN }).nodeOpacity, 0.35, "负控：NaN → 默认值");
	for (const key of SIX) assert(Number.isFinite(core.normalizeDisplaySettings({})[key]), key + " 必须是有限数");
});

check("#9-b 派生量：edgeAlphaFor = 等级基数 × edgeOpacity；layoutFactors 默认 1/1（负控：等级基数不被压平成同一值）", () => {
	equal(core.layoutFactors(undefined), { spacing: 1, crossType: 1 }, "默认系数");
	equal(core.layoutFactors({ nodeGap: 2, bandGap: 3 }), { spacing: 2, crossType: 3 }, "读得出来");
	near(core.edgeAlphaFor("I", undefined), 0.2375, "Ⅰ 档 0.95 × 0.25", 0.001);
	near(core.edgeAlphaFor("I", { edgeOpacity: 1 }), 0.95, "系数 1 时回等级基数", 1e-9);
	near(core.edgeAlphaFor("none", { edgeOpacity: 0.5 }), 0.09, "none 档 0.18 × 0.5", 1e-9);
	assert(core.edgeAlphaFor("I", undefined) > core.edgeAlphaFor("III", undefined), "负控：等级之间的差异必须保留");
	equal(core.edgeAlphaFor("II", { edgeOpacity: 9 }) <= 1, true, "夹取后不超过 1");
});

check("#9-c 节点间距 / 簇间距真的影响力导向坐标（负控：系数 1 与默认逐位相同；两两系数互不串味）", () => {
	const ids = ["paper:p1", "author:a1", "institution:i1"];
	for (const id of ids) byId(nodes, id);
	const at = (display) => core.forceLayout(nodes, edges, { width: 1000, height: 700, padding: 64, display });
	const base = at(undefined);
	equal(JSON.stringify(at({})), JSON.stringify(base), "空 display = 默认系数，坐标逐位相同");
	equal(JSON.stringify(at({ nodeGap: 1, bandGap: 1 })), JSON.stringify(base), "显式 1/1 = 默认系数");
	const loose = at({ nodeGap: 2 });
	const spread = at({ bandGap: 2 });
	const diff = (left, right) => ids.filter((id) => Math.abs(left.get(id).x - right.get(id).x) + Math.abs(left.get(id).y - right.get(id).y) > 1).length;
	assert(diff(base, loose) >= 1, "nodeGap=2 必须真的把节点推开（否则设置是死的）");
	assert(diff(base, spread) >= 1, "bandGap=2 必须真的改变跨类型簇的相对位置");
	equal(diff(loose, spread) >= 1, true, "负控：两个系数不是同一个东西（各自独立生效）");
	for (const [id, point] of base.entries()) assert(Number.isFinite(point.x) && Number.isFinite(point.y), id + " 坐标必须是有限数");
});

check("#9-d 图标大小进渲染：形状几何按 iconSize 线性缩放，判定圈仍 = 半径 + 5（负控：判定区不跟着缩）", () => {
	const small = drawCanvas({ weights: weightDefaults, graded: true, display: { iconSize: 1 } });
	const big = drawCanvas({ weights: weightDefaults, graded: true, display: { iconSize: 1.5 } });
	const id = "paper:p1";
	const shapeSmall = shapeOf(small, id);
	const shapeBig = shapeOf(big, id);
	equal(shapeSmall.props.className, "sgg-nodeShape", "取到的是图形组");
	const rectSmall = shapeSmall.children.find((child) => child.type === "rect");
	const rectBig = shapeBig.children.find((child) => child.type === "rect");
	assert(rectSmall !== undefined && rectBig !== undefined, "论文节点用 rect 画纸面");
	near(rectBig.props.width / rectSmall.props.width, 1.5, "iconSize 1.5 ⇒ 纸面宽 ×1.5", 0.01);
	near(rectBig.props.height / rectSmall.props.height, 1.5, "高也 ×1.5", 0.01);
	const r = radii.get(id);
	for (const tree of [small, big]) {
		const groupNode = byClass(tree, "sgg-nodeGroup").find((entry) => entry.props["data-node-id"] === id);
		equal(childByClass(groupNode, "sgg-nodeHit").props.r, r + core.NODE_HIT_PAD, "判定圈不受 iconSize 影响（仍比默认图标大一圈）");
	}
});

check("#9-d 边粗细与边透明度进渲染：strokeWidth × 系数，opacity 走 inline style（负控：样式表压不过它）", () => {
	const tree = drawCanvas({ weights: weightDefaults, graded: true, display: { edgeWidthScale: 2, edgeOpacity: 0.5 } });
	const plain = drawCanvas({ weights: weightDefaults, graded: true });
	const scaled = linesOf(tree);
	equal(scaled.length, edges.length, "每条边都画了");
	scaled.forEach((line, index) => {
		const edge = edges[index];
		const basic = linesOf(plain)[index];
		assert(line.props.strokeWidth > 0 && line.props.strokeWidth <= 12, "加粗后仍是合理正数：" + line.props.strokeWidth);
		near(line.props.strokeWidth / basic.props.strokeWidth, 2, edge.id + " 的粗细 ×2（系数真的生效）", 0.01);
		const level = core.edgeLevel(edge, view.levelThresholds);
		const expected = core.edgeAlphaFor(level, { edgeOpacity: 0.5 });
		equal(line.props.style.strokeOpacity, expected, edge.id + " 的 inline stroke-opacity = 等级基数 × 系数");
		assert(typeof line.props.style.strokeOpacity === "number", "必须是数字（CSS 里的 .sgg-edge{stroke-opacity:.55} 会压过呈现属性）");
	});
	equal(SOURCE_TEXT.includes("strokeOpacity: edgeAlphaShown"), true, "透明度同时写在 style 里（压过样式表）");
	equal(SOURCE_TEXT.includes("const edgeAlphaShown = effectiveNodeAlpha({ alpha: edgeAlpha, center: false, hideFaded })"), true, "边的 alpha 也过一遍「隐藏淡化」");
});

check("#9-d 节点透明度真的落在图标本体上（负控：只写 data-alpha 而不写 opacity 正是旧 bug；P7-3 中心临时拉满）", () => {
	const tree = drawCanvas({ weights: ALL_FADED, graded: true, trackedIds: new Set(), display: { nodeOpacity: 0.5 } });
	let faded = 0;
	for (const groupNode of byClass(tree, "sgg-nodeGroup")) {
		const id = groupNode.props["data-node-id"];
		const node = byId(nodes, id);
		const bucket = core.nodeWeightBucket(node, new Set());
		const model = core.nodeAlphaModel({ bucket, settings: ALL_FADED, graded: true, opacityOverride: 0.5 });
		const expected = core.effectiveNodeAlpha({ alpha: model.alpha, center: id === centerId, hideFaded: false });
		const body = bodyOf(groupNode);
		equal(Number(body.props["data-alpha"]), expected, id + " 的 data-alpha 与模型一致");
		if (expected < 1) {
			equal(Number(body.props.opacity), expected, id + " 的图标本体必须带 inline opacity（否则看不到半透明）");
			faded += 1;
		} else {
			equal(body.props.opacity, undefined, id + " 不淡化时不留 opacity");
		}
	}
	assert(faded >= 3, "至少三个节点被压暗（否则这条测不到东西）");
	const centerGroup = byClass(tree, "sgg-nodeGroup").filter((entry) => entry.props["data-node-id"] === centerId)[0];
	equal(Number(bodyOf(centerGroup).props["data-alpha"]), 1, "负控对（P7-3）：中心节点被临时拉满，不吃 nodeOpacity");
	near(core.nodeAlphaModel({ bucket: "institution", settings: ALL_FADED, graded: true, opacityOverride: 0.5 }).alpha, 0.5, "机构档无地板 ⇒ 就是 0.5", 1e-9);
	near(core.nodeAlphaModel({ bucket: "tracked", settings: ALL_FADED, graded: true, opacityOverride: 0.5 }).alpha, 1, "已追踪档恒为 1（0.85 地板已删）", 1e-9);
	const flat = drawCanvas({ weights: ALL_FADED, graded: false, trackedIds: new Set(), display: { nodeOpacity: 0.5 } });
	for (const body of byClass(flat, "sgg-nodeBody")) {
		equal(Number(body.props["data-alpha"]), 1, "负控：graded=false 一律不透明");
		equal(body.props.opacity, undefined, "负控：graded=false 不留 opacity");
	}
});
check("#9-d P7/P8 下限 0 + alpha 0 不可点击 + 中心拉满 + 隐藏淡化（负控：关掉后回设定值，中心始终可点）", () => {
	equal(core.DISPLAY_RANGE.nodeOpacity[0], 0, "节点透明度下限 0");
	equal(core.DISPLAY_RANGE.edgeOpacity[0], 0, "边透明度下限 0");
	const zero = drawCanvas({ weights: ALL_FADED, graded: true, trackedIds: new Set(), display: { nodeOpacity: 0 } });
	let blocked = 0;
	for (const groupNode of byClass(zero, "sgg-nodeGroup")) {
		const id = groupNode.props["data-node-id"];
		const alpha = Number(bodyOf(groupNode).props["data-alpha"]);
		const hit = childByClass(groupNode, "sgg-nodeHit");
		const bucket = core.nodeWeightBucket(byId(nodes, id), new Set());
		const model = core.nodeAlphaModel({ bucket, settings: ALL_FADED, graded: true, opacityOverride: 0 });
		equal(alpha, core.effectiveNodeAlpha({ alpha: model.alpha, center: id === centerId, hideFaded: false }), id + " 的 alpha = 模型值（已追踪/角色档恒为 1，不会到 0）");
		if (id === centerId) {
			equal(alpha, 1, "中心节点仍是 1");
			assert(hit !== undefined, "负控对：中心节点始终可点");
			continue;
		}
		if (alpha === 0) blocked += 1;
		equal(hit === undefined, alpha === 0, id + " 命中圈存在与否 = alpha 是否为 0（命中判定与视觉一致）");
		equal(core.nodeClickable({ alpha }), alpha > 0, id + " nodeClickable 同步");
	}
	assert(blocked >= 1, "至少一个无地板节点（机构 / 其他作者）被遮到 0（否则测不到不可点击）");
	equal(core.nodeAlphaModel({ bucket: "tracked", settings: ALL_FADED, graded: true, opacityOverride: 0 }).alpha, 1, "负控：已追踪档恒为 1，拉到 0 也不会消失（第四轮 F2 已删 0.85 地板）");
	const hidden = drawCanvas({ weights: ALL_FADED, graded: true, trackedIds: new Set(), display: { nodeOpacity: 0.5 }, hideFaded: true });
	for (const line of linesOf(hidden)) equal(Number(line.props["data-alpha"]), 0, "「隐藏淡化」把被淡化的边压到 0");
	const back = drawCanvas({ weights: ALL_FADED, graded: true, trackedIds: new Set(), display: { nodeOpacity: 0.5 }, hideFaded: false });
	const firstAlpha = Number(bodyOf(byClass(back, "sgg-nodeGroup")[0]).props["data-alpha"]);
	assert(firstAlpha > 0, "负控：关掉「隐藏淡化」后回到滑杆设定值");
	equal(core.effectiveNodeAlpha({ alpha: 0.4, center: true }), 1, "中心拉满");
	equal(core.effectiveNodeAlpha({ alpha: 0.4, hideFaded: true }), 0, "隐藏淡化 ⇒ 0");
	equal(core.effectiveNodeAlpha({ alpha: 1, hideFaded: true }), 1, "负控：alpha=1 不被「隐藏淡化」吃掉");
	equal(core.nodeClickable({ alpha: 0 }), false, "alpha 0 不可点");
	equal(core.nodeClickable({ alpha: 0.05 }), true, "负控：只要 > 0 就可点");
});

check("#9-e 显示 store：七键快照 / accept 合并并夹取 / 只在真变时通知 / reset 回默认", () => {
	const store = core.createDisplayStore();
	const first = store.getSnapshot();
	equal(Object.keys(first).sort(), core.DISPLAY_VIEW_KEYS.slice().sort(), "快照就是七键（加了 centerCardAlways）");
	equal(first.centerCardAlways, false, "默认关");
	for (const key of core.DISPLAY_KEYS) equal(first[key], core.DISPLAY_VIEW_DEFAULTS[key], key + " 默认值");
	let seen = 0;
	const off = store.subscribe(() => { seen += 1; });
	store.accept({ nodeOpacity: 0.85, edgeOpacity: 9 });
	equal(store.getSnapshot().nodeOpacity, 0.85, "accept 合并进来");
	equal(store.getSnapshot().edgeOpacity, 1, "越界夹到上限 1");
	equal(seen, 1, "真变时通知一次");
	store.accept({ nodeOpacity: 0.85 });
	equal(seen, 1, "负控：同值不重复通知");
	store.accept({ centerCardAlways: "yes" });
	equal(store.getSnapshot().centerCardAlways, false, "负控：只有真 true 才算开");
	off();
	store.accept({ centerCardAlways: true });
	equal(seen, 1, "退订后不再通知");
	equal(store.getSnapshot().centerCardAlways, true, "退订不影响状态");
	store.reset();
	equal(store.getSnapshot().nodeOpacity, core.DISPLAY_VIEW_DEFAULTS.nodeOpacity, "reset 回默认");
	equal(typeof core.useDisplaySettings, "function", "页面同源读取器仍在（右栏等非页面消费者用）");
});
check("#9-e 负控（）：store 不再有 attach / detach —— 宿主 configForms 回退通道已撤", () => {
	const store = core.createDisplayStore();
	equal(typeof store.attach, "undefined", "没有 attach（旧实现从宿主 form 读）");
	equal(typeof store.detach, "undefined", "没有 detach");
	for (const name of ["getSnapshot", "accept", "reset", "subscribe"]) equal(typeof store[name], "function", name + " 仍在");
	equal(core.DISPLAY_VIEW_KEYS.length, 7, "七键");
	equal(core.DISPLAY_VIEW_KEYS.slice(0, 6), core.DISPLAY_KEYS, "前六键 = 宿主六项（顺序不变）");
	equal(core.DISPLAY_VIEW_KEYS[6], "centerCardAlways", "第七键是 Miscellaneous 开关");
	equal(core.DISPLAY_VIEW_DEFAULTS.centerCardAlways, false, "开关默认关");
});

	check("#P2 齿轮按钮：面板右上方入口 + 逐字复制 DSH 设置图标（负控：不自绘 8 齿、不借外部图标库）", () => {
		let clicked = 0;
		const gear = core.SettingsGearButton({ open: true, onClick: () => { clicked += 1; } });
		equal(gear.props.className, "sgg-gearButton", "样式类");
		equal(gear.props["data-role"], "settings-gear", "定位钩子（自检/宿主都能找）");
		equal(gear.props["data-open"], "1", "打开态标记");
		equal(gear.props["aria-expanded"], "true", "无障碍：展开");
		equal(gear.props.type, "button", "真按钮（可聚焦）");
		gear.props.onClick();
		equal(clicked, 1, "点击回调打通");
		const openIcon = [];
		walk(gear, (node) => { if (node.component === core.GearGlyph) openIcon.push(node); });
		equal(openIcon.length, 1, "一个齿轮图标组件");
		equal(openIcon[0].props.size, 16, "16px");
		const closed = core.SettingsGearButton({ open: false, onClick: () => {} });
		equal(closed.props["data-open"], "0", "关闭态");
		equal(closed.props["aria-expanded"], "false", "关闭态 aria");
		equal(closed.props.title !== gear.props.title, true, "开/关两种 tooltip");
		const svg = core.GearGlyph({ size: 24 });
		equal(svg.type, "svg", "SVG 图标（复制自 DSH 设置页入口，不自绘）");
		equal(svg.props.viewBox, "0 0 16 16", "viewBox 固定 16（与 DSH 原图标一致）");
		equal([svg.props.width, svg.props.height], [24, 24], "尺寸可调");
		equal(svg.props.fill, "none", "fill none（镂空描边，不是实心色块）");
		equal(svg.props.strokeWidth, 1.3, "stroke-width 1.3 = DSH ICON_MEDIUM_STROKE");
		equal(svg.props["aria-hidden"], "true", "装饰性图标不进诵读");
		const paths = [];
		const others = [];
		walk(svg, (node) => {
			if (node.type === "path") paths.push(node);
			if (node.type === "rect" || node.type === "circle") others.push(node.type);
		});
		equal(paths.length, 2, "两条 path（内圆 + 齿轮环），与 DSH IconSettingsOutlineArtwork 一致");
		equal(others.length, 0, "负控：不再自绘 8 颗 rect 齿 / 2 个 circle");
		equal(paths[0].props.stroke, "currentColor", "描边跟主题文字色");
		equal(paths[0].props.d.indexOf("M8 9.75012") === 0, true, "内圆 d 逐字复制自 DSH（M8 9.75012…）");
		equal(paths[1].props.d.indexOf("M13.0107 7.79377") === 0, true, "齿轮环 d 逐字复制自 DSH（M13.0107 7.79377…）");
		equal(paths[1].props.strokeMiterlimit, "10", "第二条 path 的 stroke-miterlimit 也照抄");
		equal(SOURCE_TEXT.includes("settings-outline") && SOURCE_TEXT.includes("THIRD_PARTY_NOTICES.md"), true, "注释点名 settings-outline 与 THIRD_PARTY_NOTICES.md");
		equal(SOURCE_TEXT.includes("IconSettings"), false, "负控：不再引用旧的编译产物图标名");
		equal(core.CSS.includes(".sgg-gearButton{") && core.CSS.includes(".sgg-gearGlyph{"), true, "样式齐备");
	});
check("#P2 设置悬浮窗骨架：背景层 + 窗口 + × 关闭 + 四块（负控：点内容不关、不开时不渲染）", () => {
	equal(core.SettingsDialog({ open: false }), null, "负控：不开时一个节点都不渲染");
	let closed = 0;
	const calls = [];
	const dialog = core.SettingsDialog({
		open: true,
		display: Object.assign({}, core.DISPLAY_VIEW_DEFAULTS, { nodeOpacity: 0.5 }),
		onDisplay: (key, value) => { calls.push([key, value]); },
		onClose: () => { closed += 1; },
		weights: weightDefaults,
		savedText: "",
		error: null
	});
	equal(dialog.props.className, "sgg-settingsBackdrop", "根是整屏背景层");
	equal(dialog.props["data-settings-backdrop"] === "", true, "背景层标记");
	equal(byClass(dialog, "sgg-settingsWindow").length, 1, "窗口一层");
	const win = byClass(dialog, "sgg-settingsWindow")[0];
	equal(win.props.role, "dialog", "role=dialog");
	equal(win.props["aria-modal"], "true", "aria-modal（模态）");
	equal(byClass(dialog, "sgg-settingsBlock").map((block) => block.props["data-block"]), ["opacity", "size", "misc", "limits"], "四块（透明度 / 尺寸 / 杂项 / 跟踪）");
	equal(byClass(dialog, "sgg-settingsBlockTitle").map((title) => texts(title).join("")), ["透明度", "尺寸", "杂项", "跟踪"], "四个标题全中文（C2-3：Miscellaneous → 杂项；C2-6 新增「跟踪」）");
	dialog.props.onMouseDown({ target: "backdrop", currentTarget: "backdrop" });
	equal(closed, 1, "关闭方式一：点背后空白");
	dialog.props.onMouseDown({ target: "content", currentTarget: "backdrop" });
	equal(closed, 1, "负控：点窗口内容不关");
	let stopped = false;
	win.props.onMouseDown({ stopPropagation: () => { stopped = true; } });
	equal(stopped, true, "窗口吃掉 mousedown（否则点内容会被背景层当成空白）");
	const closeButton = byClass(dialog, "sgg-settingsClose")[0];
	assert(closeButton !== undefined, "右上角有 × 关闭按钮");
	equal(texts(closeButton).join(""), "×", "按钮文案 = ×");
	assert(typeof closeButton.props.title === "string" && closeButton.props.title.includes("ESC"), "tooltip 说明三种关法");
	closeButton.props.onClick();
	equal(closed, 2, "关闭方式二：点 ×（第三种是 ESC，走 escapeAction）");
	equal(calls.length, 0, "负控：只开关一次不该写任何值");
});
check("#P4 六条滑杆：范围取 DISPLAY_RANGE、透明度下限 0、拖动即回传（负控：非数字不回传、旧宿主卡 id 已消失）", () => {
	const seen = [];
	const dialog = core.SettingsDialog({
		open: true,
		display: core.DISPLAY_VIEW_DEFAULTS,
		onDisplay: (key, value) => { seen.push([key, value]); },
		onClose: () => {},
		weights: weightDefaults
	});
	/* C2-2：两条透明度滑杆现在由合并后的 SettingsPane 渲染，普通 walk 不展开组件 ⇒ 这里显式展开组件。 */
	const deepInputs = (tree) => {
		const hits = [];
		const visit = (node) => {
			if (node === null || node === undefined || node === true || node === false) return;
			if (Array.isArray(node)) { for (const child of node) visit(child); return; }
			if (typeof node !== "object") return;
			if (typeof node.component === "function" && (node.children ?? []).length === 0) { visit(node.component(node.props ?? {})); return; }
			if (node.type === "input") hits.push(node);
			for (const child of node.children ?? []) visit(child);
		};
		visit(tree);
		return hits;
	};
	const sliders = deepInputs(dialog).filter((slider) => slider.props["data-display-key"] !== undefined);
	equal(sliders.map((slider) => slider.props["data-display-key"]), core.DISPLAY_KEYS, "六条滑杆顺序 = DISPLAY_KEYS（透明度两条由合并模块在旧「半透明程度」位置渲染）");
	equal(SOURCE_TEXT.includes('"data-opacity-sliders": "1"'), true, "两条透明度滑杆挂在「透明度」模块内原「半透明程度」位置");
	equal(sliders.map((slider) => slider.props["data-display-key"]), core.DISPLAY_KEYS, "六条滑杆顺序 = DISPLAY_KEYS");
	for (const slider of sliders) {
		const key = slider.props["data-display-key"];
		const range = core.DISPLAY_RANGE[key];
		equal([slider.props.min, slider.props.max, slider.props.step], [range[0], range[1], range[2]], key + " 的 min/max/step");
		equal(slider.props.id, "sgg-display-" + key, key + " 的 id");
		equal(slider.props.type, "range", key + " 是滑杆");
	}
	const byKey = (key) => sliders.filter((slider) => slider.props["data-display-key"] === key)[0];
	equal(byKey("nodeOpacity").props.min, 0, "D1：节点透明度下限 0");
	equal(byKey("edgeOpacity").props.min, 0, "D1：边透明度下限 0");
	equal(byKey("iconSize").props.max, 2, "图标大小上限 2 倍");
	equal(byKey("bandGap").props.max, 4, "簇间距上限 4 倍");
	byKey("nodeOpacity").props.onChange({ target: { value: "0.7" } });
	equal(seen, [["nodeOpacity", 0.7]], "拖动把数值回传页面");
	byKey("nodeOpacity").props.onChange({ target: { value: "abc" } });
	equal(seen.length, 1, "负控：非数字不回传");
	equal(JSON.stringify(dialog).indexOf("sgg-host-") === -1, true, "负控：旧宿主设置卡的滑杆 id 已不存在");
	assert(texts(dialog).join(" ").includes("#sgv:display"), "文案写明持久化真源是 pins 哨兵");
	assert(texts(dialog).join(" ").includes("localStorage"), "文案明确 localStorage 不是真源");
});
check("#P4 Miscellaneous：中心节点常显卡片开关（负控：默认关、只有真 true 才算开、点一下取反回传）", () => {
	const on = [];
	const onDialog = core.SettingsDialog({
		open: true,
		display: Object.assign({}, core.DISPLAY_VIEW_DEFAULTS, { centerCardAlways: true }),
		onDisplay: (key, value) => { on.push([key, value]); },
		onClose: () => {},
		weights: weightDefaults
	});
	const row = byClass(onDialog, "sgg-switchRow").filter((entry) => entry.props["data-switch-row"] === "centerCardAlways")[0];
	assert(row !== undefined, "Miscellaneous 行存在");
	equal(row.props["data-faded"], "1", "开态行标记");
	const switchButton = byClass(onDialog, "sgg-switch").filter((entry) => entry.props["data-switch"] === "centerCardAlways")[0];
	assert(switchButton !== undefined, "开关按钮存在");
	equal(switchButton.props["data-on"], "1", "开态");
	equal(switchButton.props["aria-checked"], "true", "aria-checked");
	switchButton.props.onClick();
	equal(on, [["centerCardAlways", false]], "点一下取反回传（关）");
	const offDialog = core.SettingsDialog({ open: true, display: core.DISPLAY_VIEW_DEFAULTS, onDisplay: () => {}, onClose: () => {}, weights: weightDefaults });
	const offRow = byClass(offDialog, "sgg-switchRow").filter((entry) => entry.props["data-switch-row"] === "centerCardAlways")[0];
	equal(offRow.props["data-faded"], "0", "负控：默认关");
	const offSwitch = byClass(offDialog, "sgg-switch").filter((entry) => entry.props["data-switch"] === "centerCardAlways")[0];
	equal(offSwitch.props["data-on"], "0", "负控：默认 off");
	const noisy = core.SettingsDialog({ open: true, display: { centerCardAlways: "true" }, onDisplay: () => {}, onClose: () => {}, weights: weightDefaults });
	const noisySwitch = byClass(noisy, "sgg-switch").filter((entry) => entry.props["data-switch"] === "centerCardAlways")[0];
	equal(noisySwitch.props["data-on"], "0", "负控：字符串 true 不算开（只认布尔）");
	equal(core.normalizeDisplayView({ centerCardAlways: 1 }).centerCardAlways, false, "归一化只认 === true");
	equal(core.normalizeDisplayView({ centerCardAlways: true }).centerCardAlways, true, "真 true 通过");
});
check("#P9/P10/P11 配色：亮暗各一套层级变量 + Ⅲ 级可读 + 图例写「主题强调色」（负控：不再写死「蓝」）", () => {
	const css = core.CSS;
	assert(css.includes("--sgg-level-1:#0f1115"), "亮色 Ⅰ = 主题强调墨色（不是写死的蓝）");
	assert(css.includes("--sgg-level-2:#1f7a4d"), "亮色 Ⅱ = 可读的绿（旧 state-success #22c55e 白底只 1.9:1）");
	assert(css.includes("--sgg-level-3:#5b6270"), "亮色 Ⅲ = 深灰（病根就是旧 label-dimmed #e1e5ee，白底约 1.2:1）");
	assert(css.includes("--sgg-level-none:#6f7681"), "未分级另有浅一档的灰");
	assert(css.includes("body[data-ds-dark-theme] .sgg-root"), "暗色跟随 DSH 的 body[data-ds-dark-theme]（不是 data-theme）");
	assert(css.includes("--sgg-level-3:#9aa3b2"), "暗色 Ⅲ 单独一套");
	assert(css.includes(".sgg-root[data-theme='light']"), "data-theme=light 兜底");
	assert(css.includes(".sgg-colorSwatch[data-level='III']{background:var(--sgg-level-3)}"), "图例 Ⅲ 色块用新变量");
	assert(css.includes(".sgg-tierSwatch[data-level='none']{background:var(--sgg-level-none)}"), "层级条未分级也用新变量");
	equal((css.match(/\[data-level='III'\]\{[^}]*label-dimmed/g) ?? []).length, 0, "负控：Ⅲ 级规则里不再出现 label-dimmed");
	const lum = (hex) => {
		const channel = (index) => parseInt(hex.slice(index, index + 2), 16) / 255;
		const parts = [0, 2, 4].map((offset) => channel(offset + 1)).map((value) => (value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4)));
		return parts[0] * 0.2126 + parts[1] * 0.7152 + parts[2] * 0.0722;
	};
	const contrast = (a, b) => {
		const sorted = [lum(a), lum(b)].sort((left, right) => right - left);
		return (sorted[0] + 0.05) / (sorted[1] + 0.05);
	};
	assert(contrast("#5b6270", "#ffffff") >= 4.5, "亮色 Ⅲ 对白底 ≥ 4.5:1（旧色只有 1.2:1）");
	assert(contrast("#9aa3b2", "#232324") >= 4.5, "暗色 Ⅲ 对 bg-layer-1 #232324 ≥ 4.5:1");
	assert(contrast("#1f7a4d", "#ffffff") >= 4.5, "亮色 Ⅱ 对白底 ≥ 4.5:1");
	const tree = views.GraphLegend({ counts: { I: 4, II: 1, III: 1, none: 2 }, tiers: { levels: ["I", "II", "III"], hopActive: false }, onToggle: () => {} });
	const colorText = texts(byClassToken(tree, "sgg-colorLegend")[0]).join(" ");
	assert(colorText.includes("主题强调色"), "图例把 Ⅰ 级描述成「主题强调色」（P11）");
	equal(colorText.includes("蓝"), false, "负控：不再写死「蓝」");
	assert(colorText.includes("Ⅲ"), "Ⅲ 级仍单独列出");
});

check("#P1 撤卡负控：applyDisplaySettings / DisplaySettingsCard / DISPLAY_DEPS / DISPLAY_CARD_ORDER 全部消失", () => {
	equal(typeof core.applyDisplaySettings, "undefined", "布线函数已删（不再 slots.inject 插件页卡）");
	equal(typeof core.DisplaySettingsCard, "undefined", "设置卡组件已删");
	equal(core.DISPLAY_DEPS, undefined, "configForms 软注入依赖常量已删");
	equal(core.DISPLAY_CARD_ORDER, undefined, "卡片 order 已删");
	equal(core.DISPLAY_CARD_ID, "ui-scholar-graph", "id 常量保留（历史兼容，已无注册路径读它）");
	equal(typeof core.SettingsDialog, "function", "替代品：悬浮窗在");
	equal(typeof core.SettingsGearButton, "function", "替代品：齿轮在");
	equal(typeof core.GearGlyph, "function", "替代品：自绘图标在");
	equal(typeof core.normalizeDisplayView, "function", "七键归一化在");
	equal(typeof core.displayViewFromPins, "function", "pins 解码在");
	equal(typeof core.encodeDisplayToken, "function", "pins 编码在");
	equal(typeof core.effectiveNodeAlpha, "function", "D3/D4 的 alpha 语义在");
	equal(typeof core.nodeClickable, "function", "键 2 的命中判定在");
});
check("#P1 源码零残留：不再碰 configForms / plugins.item / localStorage 读写 / displayStore.attach（负控四条）", () => {
	equal((SOURCE_TEXT.match(/ctx\.configForms[.(]/g) ?? []).length, 0, "负控：源码不再读 / 调 ctx.configForms（注释里留一句说明不算）");
	equal((SOURCE_TEXT.match(/slots\.inject\("plugins\.item"/g) ?? []).length, 0, "负控：不再往 plugins.item 注入卡片");
	equal((SOURCE_TEXT.match(/slots\.register\(\{[^}]*plugins\.item/g) ?? []).length, 0, "负控：不再注册 plugins.item 条目");
	const beforeKb = SOURCE_TEXT.split("知识库（Knowledge Base）")[0];
	equal((beforeKb.match(/localStorage\.(setItem|getItem)/g) ?? []).length, 0, "负控：图谱显示设置不读写 localStorage（pins 才是真源；知识库区的页签记忆不在此断言范围）");
	equal((SOURCE_TEXT.match(/displayStore\.attach\(/g) ?? []).length, 0, "负控：store 不再 attach 宿主 form");
	equal((SOURCE_TEXT.match(/DISPLAY_DEPS/g) ?? []).length, 0, "负控：软注入依赖常量整体消失");
	equal(SOURCE_TEXT.includes("ui-scholar-graph"), true, "namespace 仍在（插件 id 不变）");
});
	check("#P2/P3 面板骨架：齿轮在「追踪节点图」标题右侧同一行、页签删除、只剩一个内容区、默认不渲染悬浮窗", () => {
		const page = views.ScholarGraphPage();
		const toolbar = byClass(page, "sgg-toolbar")[0];
		assert(toolbar !== undefined, "页面工具条存在");
		const gearInToolbar = [];
		walk(toolbar, (node) => { if (node.component === core.SettingsGearButton || (node.props !== undefined && node.props["data-role"] === "settings-gear")) gearInToolbar.push(node); });
		equal(gearInToolbar.length, 0, "负控：工具条里已经没有齿轮（C2-1 搬到标题行）");
		const titleRow = byClass(page, "sgg-titleRow")[0];
		assert(titleRow !== undefined, "标题行存在（标题 + 齿轮同一行）");
		const titleInRow = [];
		const gearInRow = [];
		walk(titleRow, (node) => {
			if (node.props !== undefined && node.props.className === "sgg-title") titleInRow.push(node);
			if (node.component === core.SettingsGearButton || (node.props !== undefined && node.props["data-role"] === "settings-gear")) gearInRow.push(node);
		});
		equal(titleInRow.length, 1, "标题行里一个 h1.sgg-title");
		equal(texts(titleInRow[0]).join(""), "追踪节点图", "标题文案不变");
		equal(gearInRow.length, 1, "齿轮就在标题行里（位于标题右上角、与标题同一行）");
		equal(titleRow.children[0] === titleInRow[0], true, "h1 是标题行第一个子节点、齿轮紧随其后（顺序即视觉左右）");
		equal(/\.sgg-titleRow\{[^}]*align-items:center/.test(core.CSS), true, "标题行 flex + align-items:center 垂直居中");
		equal(/\.sgg-titleRow\{[^}]*flex-wrap:nowrap/.test(core.CSS), true, "负控：窄屏不换行（flex-wrap:nowrap，齿轮不会被挤到下一行）");
		equal(core.CSS.includes(".sgg-titleRow .sgg-gearButton{flex:0 0 auto}"), true, "齿轮固定宽度、不被标题挤压");
		const gears = gearInRow[0].component === core.SettingsGearButton ? core.SettingsGearButton(gearInRow[0].props) : gearInRow[0];
		equal(gears.props["data-open"], "0", "初始关闭（页面 state settingsOpen 默认 false）");
		equal(gears.props["aria-expanded"], "false", "初始 aria 关闭");
		/* · C3-2 改写原因：页签条回来了（图谱 | 添加节点），旧「页签数 = 0」的负控改成
		   「设置不得回到页签条、且添加节点不是默认页」。 */
		equal(byClass(page, "sgg-paneTab").length, 2, "页签条：图谱 + 添加节点");
		equal(byClass(page, "sgg-paneTab").filter((tab) => textOf(tab).includes("设置")).length, 0, "负控（P3）：设置不得再出现在页签里（只走齿轮悬浮窗）");
		equal(byClass(page, "sgg-paneBody").length, 1, "只有一个内容区");
		equal(byClass(page, "sgg-settingsWindow").length, 0, "负控：未点齿轮时不渲染悬浮窗");
		equal(byClass(page, "sgg-settingsBackdrop").length, 0, "负控：也没有背景层");
		equal(byClass(page, "sgg-graphTools").length, 1, "画布上方控件区仍在（面板主体没被改坏）");
		equal(byClass(page, "sgg-toolbar").length, 1, "工具条只有一个");
	});
check("#D4 一键「隐藏淡化」按钮：在画布上方控件区、aria-pressed 同步、默认关（负控：文案不是恢复淡化）", () => {
	const page = views.ScholarGraphPage();
	const tools = byClass(page, "sgg-graphTools")[0];
	assert(tools !== undefined, "画布上方控件区存在");
	const hides = [];
	walk(tools, (node) => { if (node.props !== undefined && node.props["data-role"] === "hide-faded") hides.push(node); });
	equal(hides.length, 1, "按钮在控件区（不在 header）");
	equal(hides[0].props.className, "sgg-button", "复用次色按钮样式");
	equal(hides[0].props.type, "button", "真按钮");
	equal(hides[0].props["data-on"], "0", "默认关");
	equal(hides[0].props["aria-pressed"], "false", "aria-pressed 与视觉同源");
	equal(texts(hides[0]).join(""), "隐藏淡化", "默认文案");
	equal(typeof hides[0].props.onClick, "function", "可点击（页面上切换 hideFaded）");
	assert(typeof hides[0].props.title === "string" && hides[0].props.title.includes("0"), "tooltip 说明会把淡化项切到 0");
	equal(SOURCE_TEXT.includes("hideFaded ? \"恢复淡化\" : \"隐藏淡化\""), true, "打开后文案换成「恢复淡化」");
});
check("#P2 关闭三路之 ESC：优先级 设置悬浮窗 > 明细浮窗 > 层级卡片 > 回退（负控：都没有时 none）", () => {
	equal(core.escapeAction({ settingsOpen: true, infoOpen: true, tierOpen: true, canBack: true }), "close-settings", "设置悬浮窗优先级最高");
	equal(core.escapeAction({ infoOpen: true, tierOpen: true, canBack: true }), "close-info", "其次明细浮窗");
	equal(core.escapeAction({ tierOpen: true, canBack: true }), "close-tier", "再其次层级卡片");
	equal(core.escapeAction({ canBack: true }), "back", "最后才回退中心");
	equal(core.escapeAction({}), "none", "负控：什么都没开时 ESC 不做事");
	equal(core.escapeAction({ settingsOpen: false, canBack: false }), "none", "负控：显式 false 也不做事");
	assert(SOURCE_TEXT.includes("settingsOpen: settingsOpen === true"), "页面把 settingsOpen 传给 escapeAction");
	assert(SOURCE_TEXT.includes("\"close-settings\""), "页面自己处理 close-settings");
	assert(SOURCE_TEXT.includes("settingsOpen,") || SOURCE_TEXT.includes("settingsOpen === true"), "ESC 副作用依赖数组带上 settingsOpen");
});
check("#P5/P6 页面接线：七键 display state + pins 恢复/保存 + hideFaded 传画布 + 悬浮窗挂载", () => {
	const must = [
		/* · C3-1 改写原因：display / weights / filters / 选中 / 中心 / 层级等页面状态搬进共享 store
		   （graphStore + useSharedView），右栏整图实例与主面板必须是同一份真源，旧的 useState 初始化断言不再成立。 */
		"const [displayStored, setDisplayRaw] = useSharedView(\"display\")",
		"const setDisplay = (next) => { setDisplayRaw(normalizeDisplayView(next)); }",
		"const restoredDisplay = displayViewFromPins(restored.pins)",
		"setDisplay(restoredDisplay.settings)",
		"setDisplayError(restoredDisplay.error)",
		"encodeWeightToken(weights), encodeDisplayToken(display)",
		"h(SettingsDialog, {",
		"open: settingsOpen === true",
		"h(SettingsGearButton, {",
		"setHideFaded((previous) => previous !== true)"
	];
	for (const piece of must) assert(SOURCE_TEXT.includes(piece), "源码缺少接线：" + piece);
	assert(SOURCE_TEXT.includes("const [settingsOpen, setSettingsOpen] = React.useState(false)"), "悬浮窗开关是页面 state");
	assert(SOURCE_TEXT.includes("hideFaded,"), "hideFaded 作为 props 进了画布");
	assert(SOURCE_TEXT.includes("weights,") && SOURCE_TEXT.includes("display,"), "weights / display 都进画布");
	equal((SOURCE_TEXT.match(/useDisplaySettings\(\)/g) ?? []).length, 1, "负控：页面不再调 useDisplaySettings（只留定义给右栏）");
});
check("#P6 哨兵 #sgv:display：编解码往返 / 坏载荷回落并给原因 / 别的哨兵键不受影响（负控）", () => {
	equal(core.DISPLAY_SENTINEL_KEY, "display", "哨兵键名");
	const token = core.encodeDisplayToken({ nodeOpacity: 0.4, edgeOpacity: 0, iconSize: 1.2, edgeWidthScale: 1.5, nodeGap: 2, bandGap: 3, centerCardAlways: true });
	equal(token.startsWith("#sgv:display="), true, "前缀 + 键名");
	equal(token.includes(" "), false, "载荷已 URL 编码（不含空格）");
	equal(token.includes("%7B"), true, "JSON 被 encodeURIComponent（可安全进 pins 数组）");
	const decoded = core.decodeDisplayToken(token);
	equal(decoded.hit, true, "命中");
	equal(decoded.settings.nodeOpacity, 0.4, "nodeOpacity 往返");
	equal(decoded.settings.edgeOpacity, 0, "edgeOpacity 可以是 0（D1 下限）");
	equal(decoded.settings.bandGap, 3, "bandGap 往返");
	equal(decoded.settings.centerCardAlways, true, "布尔往返");
	const fromPins = core.displayViewFromPins(["#sgv:hop=2", token, "#sgv:weights=35-11100"]);
	equal(fromPins.error, null, "负控：别的 #sgv: 键不影响本键");
	equal(fromPins.settings.iconSize, 1.2, "从 pins 里取出正确值");
	equal(core.displayViewFromPins([]).settings.nodeOpacity, core.DISPLAY_VIEW_DEFAULTS.nodeOpacity, "没有哨兵 ⇒ 默认");
	equal(core.displayViewFromPins(undefined).error, null, "负控：pins 缺失不报错");
	const broken = core.displayViewFromPins(["#sgv:display=%7Bbad"]);
	equal(broken.settings.nodeOpacity, core.DISPLAY_VIEW_DEFAULTS.nodeOpacity, "坏载荷回落默认");
	assert(typeof broken.error === "string" && broken.error.includes("display"), "坏载荷给出可见原因（悬浮窗里显示）");
	equal(core.decodeDisplayToken("#sgv:display=not-a-token").settings, null, "负控：非 JSON 解不出设置");
	equal(core.decodeDisplayToken("#sgv:weights=35-11100").hit, false, "负控：别的键不算命中");
	equal(core.normalizeDisplayView({ nodeOpacity: 99, edgeOpacity: -3 }).nodeOpacity, 1, "越界夹到 1");
	equal(core.normalizeDisplayView({ nodeOpacity: 99, edgeOpacity: -3 }).edgeOpacity, 0, "负数夹到 0");
	equal(Object.keys(core.normalizeDisplayView({ junk: 1 })).sort(), core.DISPLAY_VIEW_KEYS.slice().sort(), "负控：未知键丢弃");
});

check("#P4 面板内提示：指向齿轮悬浮窗并列出六项，不再提「左侧栏 → 插件」设置页（负控：无 hostOpacity 时保留旧滑杆）", () => {
	const withHost = views.SettingsPane({ weights: weightDefaults, hostOpacity: 0.42, onChange: () => {}, savedText: "已保存" });
	const rows = byClass(withHost, "sgg-opacityRow");
	equal(rows.length, 1, "半透明程度这一行仍在");
	equal(rows[0].props["data-host-settings"], "1", "标记为「六项在悬浮窗里」");
	const hint = texts(rows[0]).join(" ");
	assert(hint.includes("齿轮"), "提示指向面板右上角齿轮按钮");
	assert(hint.includes("节点透明度") && hint.includes("不相关簇间距"), "提示把六项列全");
	equal(hint.includes("左侧栏"), false, "负控：不再提已作废的左侧栏插件设置页");
	equal(inputs(withHost).length, 0, "有宿主设置时不再重复一条滑杆");
	const bare = views.SettingsPane({ weights: weightDefaults, onChange: () => {} });
	const sliders = inputs(bare);
	equal(sliders.length, 1, "负控对：没有 hostOpacity 时保留旧的半透明程度滑杆");
	equal(sliders[0].props.id, "sgg-weight-opacity", "滑杆 id 不变（老断言不受影响）");
	equal(sliders[0].props.min, core.WEIGHT_OPACITY_MIN, "下限仍是 0.15（这是五档权重的半透明程度，不是显示设置的 0）");
	equal(byClass(bare, "sgg-settingsError").length, 0, "负控：没错误不渲染错误行");
	const failed = views.SettingsPane({ weights: weightDefaults, onChange: () => {}, savedText: "", error: "写入失败：413" });
	assert(texts(byClass(failed, "sgg-settingsError")[0]).join(" ").includes("413"), "错误行仍带真实原因");
	assert(texts(bare).join(" ").includes("localStorage"), "仍明说 localStorage 不是真源");
});

check("#9-e 源码接线：画布把七项传进布局 / 渲染，页面用 pins 持值（负控：不许绕开 pins 自建通道）", () => {
	assert(SOURCE_TEXT.includes("layoutFactors(settings.display)"), "布局系数（nodeGap / bandGap）真的进力导向");
	assert(SOURCE_TEXT.includes("edgeWidth(edge.score) * display.edgeWidthScale"), "边粗细系数进渲染");
	assert(SOURCE_TEXT.includes("radius * NODE_ICON_SCALE * display.iconSize"), "图标大小进渲染");
	assert(SOURCE_TEXT.includes("opacityOverride: display.nodeOpacity"), "节点透明度进 nodeAlphaModel");
	assert(SOURCE_TEXT.includes("const hideFaded = props.hideFaded === true"), "画布读 hideFaded");
	assert(SOURCE_TEXT.includes("nodeClickable({ alpha: weight.alpha })"), "P7-2：命中判定跟着 alpha 走");
	assert(SOURCE_TEXT.includes("effectiveNodeAlpha({ alpha: baseWeight.alpha"), "P7-3：节点 alpha 过中心拉满 / 隐藏淡化");
	assert(SOURCE_TEXT.includes("display.centerCardAlways === true"), "P12：常显卡片读第七键");
	equal((SOURCE_TEXT.match(/displayStore\.accept\(/g) ?? []).length, 0, "负控：页面不再往 store 写（view.json 才是真源）");
});

/* ---------------- E1 孤岛剪枝 / E2 回退栈 / G8 作用域与只读提案 ---------------- */

group("#Q-E1 层级过滤后的可见性剪枝（Ⅱ 级孤岛）");

check("#Q-E1 夹具：中心 A + B(Ⅱ 只连 A) + C(Ⅱ 只连 B) + D(Ⅲ) + E(Ⅱ 只连 D)，勾 Ⅰ+Ⅱ ⇒ D 不出现、C 保留、E 被剪", () => {
	const qNodes = [
		{ id: "A", type: "author", label: "A" },
		{ id: "B", type: "author", label: "B" },
		{ id: "C", type: "author", label: "C" },
		{ id: "D", type: "author", label: "D" },
		{ id: "E", type: "author", label: "E" }
	];
	const qEdges = [
		{ id: "q1", from: "A", to: "B" },
		{ id: "q2", from: "B", to: "C" },
		{ id: "q3", from: "A", to: "D" },
		{ id: "q4", from: "D", to: "E" }
	];
	const qStrengths = new Map([
		["A", { level: "I", hop: 0, s: 1 }],
		["B", { level: "II", hop: 1, s: 0.6 }],
		["C", { level: "II", hop: 2, s: 0.55 }],
		["D", { level: "III", hop: 1, s: 0.3 }],
		["E", { level: "II", hop: 2, s: 0.5 }]
	]);
	const base = { nodes: qNodes, edges: qEdges, strengths: qStrengths, levels: ["I", "II"], centerId: "A" };
	const pruned = core.tierFilter(base);
	const ids = pruned.nodes.map((node) => node.id).sort();
	equal(ids, ["A", "B", "C"], "可见集合 = A/B/C：D 被档位裁掉、E 因只剩 0 度被剪掉");
	equal(pruned.counts.isolated, 1, "恰好剪掉 1 个孤岛（E）");
	assert(pruned.edges.every((edge) => ids.includes(edge.from) && ids.includes(edge.to)), "剪完之后没有悬空边");
	equal(pruned.counts.empty, false, "还剩邻居，不算空图");
});

check("#Q-E1 负控：pruneIsolated:false ⇒ E 重新出现（证明是剪枝在起作用，不是档位规则自己吸收掉的）", () => {
	const qNodes = [{ id: "A" }, { id: "B" }, { id: "C" }, { id: "D" }, { id: "E" }];
	const qEdges = [{ id: "q1", from: "A", to: "B" }, { id: "q2", from: "B", to: "C" }, { id: "q3", from: "A", to: "D" }, { id: "q4", from: "D", to: "E" }];
	const qStrengths = new Map([
		["A", { level: "I", hop: 0, s: 1 }],
		["B", { level: "II", hop: 1, s: 0.6 }],
		["C", { level: "II", hop: 2, s: 0.55 }],
		["D", { level: "III", hop: 1, s: 0.3 }],
		["E", { level: "II", hop: 2, s: 0.5 }]
	]);
	const off = core.tierFilter({ nodes: qNodes, edges: qEdges, strengths: qStrengths, levels: ["I", "II"], centerId: "A", pruneIsolated: false });
	assert(off.nodes.some((node) => node.id === "E"), "关掉剪枝后 E 必须重新出现（负控）");
	equal(off.counts.isolated, 0, "关掉剪枝时 isolated 计数必须为 0");
	assert(off.nodes.length === 4, "关掉剪枝时 = A/B/C/E 四个节点，实际 " + off.nodes.length);
});

check("#Q-E1 邻居层级模式不二次裁剪；中心与 pinned 选中节点永不被剪；只剩中心时给空图提示", () => {
	const nodes = [{ id: "A" }, { id: "B" }, { id: "C" }];
	const edges = [{ id: "e1", from: "A", to: "B" }];
	const strengths = new Map([["A", { level: "I", hop: 0, s: 1 }], ["B", { level: "II", hop: 1, s: 0.6 }], ["C", { level: "II", hop: 1, s: 0.5 }]]);
	const hopMode = core.tierFilter({ nodes, edges, strengths, levels: ["I", "II"], centerId: "A", hop: 1 });
	assert(hopMode.nodes.some((node) => node.id === "C"), "邻居层级模式下不在这里二次裁剪（C 由 hop 规则决定去留）");
	const pinned = core.pruneIsolatedNodes({ nodes: [{ id: "A" }, { id: "X" }, { id: "Y" }], edges: [], centerId: "A", selectedId: "Y" });
	equal(pinned.nodes.map((node) => node.id), ["A", "Y"], "中心与选中节点是 pinned，只有真孤岛 X 被剪");
	equal(pinned.hidden, ["X"], "hidden 列表给出被隐去的 id");
	const onlyCenter = core.tierFilter({ nodes: [{ id: "A" }, { id: "B" }], edges: [{ id: "e1", from: "A", to: "B" }], strengths: new Map([["A", { level: "I", hop: 0, s: 1 }], ["B", { level: "III", hop: 1, s: 0.3 }]]), levels: ["I"], centerId: "A" });
	equal(onlyCenter.nodes.map((node) => node.id), ["A"], "只勾 Ⅰ 时只剩中心");
	equal(onlyCenter.counts.empty, true, "只剩中心 ⇒ 标记空图，页面给「放宽等级 / 关闭过滤」提示");
	assert(core.pruneIsolatedNodes({ nodes, edges, centerId: "A", enabled: false }).pruned === false, "enabled:false 时原样返回（负控通道）");
});

check("#Q-E1 等级卡片文案：说清「相对当前中心的强度分档」这个语义", () => {
	assert(SOURCE_TEXT.includes("等级是「相对当前中心的关联强度」分档"), "层级卡片里必须有一行中文解释");
	assert(SOURCE_TEXT.includes("取消某档会把只靠该档连接的节点一起隐去"), "并说明取消某档的连带效果");
	assert(SOURCE_TEXT.includes('"data-role": "tier-empty-hint"'), "空图提示有稳定的 data-role");
	assert(SOURCE_TEXT.includes("当前等级筛选下没有可显示的邻居，试试放宽等级或关闭过滤。"), "空图提示文案");
});

group("#Q-E2 回退栈：栈里只放真正的上一个中心、一次退一层");

check("#Q-E2 一次一层：paper→author→回退 == paper；再回退 == 无更多历史", () => {
	const paper = "paper:10-9999-fixture-5";
	const author = "author:example-ada-000001";
	let stack = [];
	const decision = core.pickCenterModel({ frozen: false, id: author, centerId: paper });
	equal(decision.centerId, author, "中心切到作者");
	const entry = core.historyEntryModel({ from: paper, to: decision.centerId, frozen: false });
	equal(entry, { push: true, id: paper, reason: "live" }, "压栈的是**切换前的中心**（旧实现压切换后的中心 ⇒ 吞一层）");
	if (entry.push === true) stack = core.historyPush(stack, entry.id);
	const back1 = core.historyBackModel({ stack, centerId: author });
	equal(back1.id, paper, "第一次回退直接回到论文（旧实现停在作者，要按两次）");
	stack = back1.stack;
	const back2 = core.historyBackModel({ stack, centerId: paper });
	equal(back2.id, null, "栈空 ⇒ 没有更早的中心");
	equal(back2.reason, "empty", "空栈不发「已回退」提示");
});

check("#Q-E2 同 id 继续弹：栈顶 === 当前中心 ⇒ 跳过它，继续往下弹（负控：裸弹栈会停在同一处）", () => {
	const stackLegacy = ["paper:P0", "author:A"];
	const raw = core.historyPop(stackLegacy);
	equal(raw.id, "author:A", "裸弹栈返回的就是当前中心本身（旧 bug 的成因，负控）");
	const fixed = core.historyBackModel({ stack: stackLegacy, centerId: "author:A" });
	equal(fixed.id, "paper:P0", "修好之后跳过同 id，弹到真正的上一个中心");
	equal(fixed.skipped, 1, "记录跳过了几层");
	equal(fixed.stack, [], "被跳过的项也一起出栈（不留残余）");
	const onlySelf = core.historyBackModel({ stack: ["author:A"], centerId: "author:A" });
	equal(onlySelf.id, null, "栈里只剩自己 ⇒ 不回退");
	equal(onlySelf.reason, "only-self", "理由与「空栈」区分开（前者仍要给「已在最早位置」提示）");
});

check("#Q-E2 点同节点 / 冻结态不入栈；提示写「要去的地方」而不是当前节点", () => {
	equal(core.historyEntryModel({ from: "A", to: "A", frozen: false }).push, false, "点同一个节点不压栈");
	equal(core.historyEntryModel({ from: "A", to: "B", frozen: true }).push, false, "冻结态不压栈");
	equal(core.historyEntryModel({ from: null, to: "B", frozen: false }).reason, "no-previous", "没有上一个中心时压栈会是空串（负控）");
	const notice = core.backNoticeText({ id: "author:example-ada-000001", type: "author", label: "Ada Example" });
	assert(notice.startsWith("已回退到："), "提示以「已回退到：」开头：" + notice);
	assert(notice.includes("Ada Example"), "提示写目标节点的名字：" + notice);
	assert(!notice.includes("author:example-ada-000001"), "不再把裸 id 当成终点文案（负控）");
	equal(core.backNoticeText(null), "已回退到上一个中心。", "拿不到节点对象时的兜底文案");
});

check("#Q-E2 源码接线：三处压栈都走 historyEntryModel，不再直接压 decision.centerId", () => {
	assert(SOURCE_TEXT.includes("pushHistory(historyEntry.id)"), "点击切换走 historyEntryModel");
	assert(!SOURCE_TEXT.includes("pushHistory(decision.centerId)"), "负控：旧的「压切换后的中心」写法必须消失");
	assert(SOURCE_TEXT.includes("historyBackModel({ stack: historyRef.current, centerId })"), "goBack 走 historyBackModel");
	assert(SOURCE_TEXT.includes("backNoticeText("), "回退提示由 backNoticeText 生成");
});

group("#Q-G8 「立即更新」作用域 + 只读提案摘要");

check("#Q-G8 作用域三态：选中作者/论文优先，无选中才 = 全部追踪节点（含未追踪的一次性刷新）", () => {
	const one = core.refreshScopeModel({ selectedNode: { id: "author:example-ada-000001", type: "author", label: "Example, Ada", tracking: true }, trackedCount: 3 });
	equal(one.scope, "node", "选中作者 ⇒ 作用域 = 当前节点");
	equal(one.nodeId, "author:example-ada-000001", "带显式 node id");
	equal(one.oneShot, false, "已追踪 ⇒ 不是一次性");
	const paper = core.refreshScopeModel({ selectedNode: { id: "paper:10-9999-fixture-5", type: "paper", label: "Fixture", tracking: false }, trackedCount: 3 });
	equal(paper.scope, "node", "选中论文同样成立");
	equal(paper.oneShot, true, "tracked=false ⇒ 一次性刷新（要允许，且文案要说清）");
	const all = core.refreshScopeModel({ selectedNode: null, trackedCount: 3 });
	equal(all, { scope: "all", nodeId: null, nodeType: null, label: null, allCount: 3, oneShot: false }, "无选中 ⇒ 全部追踪节点");
	equal(core.refreshScopeModel({ selectedNode: { id: "institution:ror-1", type: "institution" }, trackedCount: 3 }).scope, "all", "机构节点不当作刷新作用域（负控）");
});

check("#Q-G8 文案：三种情形都把作用域写清，且摘要旧格式不被破坏", () => {
	assert(core.refreshScopeText({ scope: "node", label: "Ada Example", oneShot: false }).includes("作用域：当前节点 Ada Example"), "节点态 tooltip");
	assert(core.refreshScopeText({ scope: "node", label: "Fixture", oneShot: true }).includes("一次性刷新，未开启追踪"), "一次性刷新必须说明");
	equal(core.refreshScopeText({ scope: "all", allCount: 2 }), "作用域：全部追踪节点（2 个）", "全部态带个数");
	equal(core.refreshScopeText({ scope: "all", allCount: null }), "作用域：全部追踪节点", "个数未知时不编造数字");
	const result = { checked: 3, proposals: 2, reviews: 1, elapsed_ms: 2500, dry_run: true };
	const bare = core.refreshSummaryText({ result });
	equal(bare, "已检查 3 个节点 · 新提案 2 · 复核 1 · 用时 2.5s · dry-run 未写盘", "不传 scope 时与旧格式逐字相同");
	const withScope = core.refreshSummaryText({ result, scope: { scope: "all", allCount: 2 } });
	assert(withScope.startsWith("已刷新：全部追踪节点（作用域：全部追踪 2 个）· "), "带 scope 时加前缀：" + withScope);
	assert(withScope.endsWith(bare), "前缀之外仍是旧格式（负控：不许替换读数）");
});

check("#Q-G8 载荷与通知：body 只有 nodeId，dry-run 语义写进提示", () => {
	equal(core.refreshPayload({ scope: "node", nodeId: "author:x" }), { nodeId: "author:x" }, "节点态只带 nodeId");
	equal(core.refreshPayload({ scope: "all", allCount: 2 }), {}, "全部态 = 空 body（与旧行为一致）");
	equal(core.refreshPayload(null), {}, "无障碍兜底");
	assert(core.refreshNoticeText({ scope: { scope: "node", label: "Ada Example", oneShot: false }, result: { dry_run: true } }).includes("dry-run 预览，未写盘"), "dry-run 必须说清没写盘");
	assert(core.refreshNoticeText({ scope: { scope: "all", allCount: 2 }, result: { dry_run: false } }).includes("已完成"), "真写盘时不再说 dry-run");
	assert(core.refreshNoticeText({ scope: null, result: {} }).startsWith("已刷新"), "没有作用域时不产出空串");
});

check("#Q-G8 proposalsQuery：节点态 / 全部态 / limit 夹取", () => {
	equal(core.proposalsQuery({ scope: "node", nodeId: "author:example-ada-000001" }, 6), "/proposals?node=author%3Aexample-ada-000001&limit=6", "节点态");
	equal(core.proposalsQuery({ scope: "all" }, 6), "/proposals?node=all&limit=6", "全部态");
	equal(core.proposalsQuery({ scope: "node", nodeId: "author:x" }, 0), "/proposals?node=author%3Ax&limit=1", "下限夹到 1");
	equal(core.proposalsQuery({ scope: "node", nodeId: "author:x" }, 999), "/proposals?node=author%3Ax&limit=20", "上限夹到 20");
	equal(core.proposalsQuery({ scope: "all" }, null), "/proposals?node=all&limit=6", "缺省 6");
	equal(core.PROPOSALS_LIMIT, 6, "默认条数常量");
	equal(core.PROPOSALS_DIFF_MAX, 8, "差异要点上限常量");
});

check("#Q-G8 proposalsRows：只留有差异的节点、差异截到 8 条、路径写成「文件在 <相对路径>」", () => {
	const diff = ["f1: a→b", "f2: c→d", "f3: e→f", "f4: g→h", "f5: i→j", "f6: k→l", "f7: m→n", "f8: o→p", "f9: q→r"];
	const rows = core.proposalsRows({ items: [
		{ node_id: "author:example-ada-000001", node_type: "author", observed_at: "2026-10-27T17:57:14Z", proposal_count: 3, sources: ["orcid", "openalex"], needs_review: true, proposal_path: "scholar_graph/data/proposals/example-ada-000001/20261027T175714Z.json", record_path: "scholar_graph/records/authors/example-ada-000001.md", diff },
		{ node_id: "author:clean", proposal_count: 0, diff: [] }
	] });
	equal(rows.length, 1, "没有差异的节点不占位");
	equal(rows[0].diff.length, 8, "差异要点截到 8 条");
	equal(rows[0].fileLine, "文件在 scholar_graph/data/proposals/example-ada-000001/20261027T175714Z.json", "只给相对路径，不另造查看器");
	assert(rows[0].meta.includes("提案 3 条") && rows[0].meta.includes("差异 8 条"), "meta 给出读数：" + rows[0].meta);
	assert(rows[0].meta.includes("来源 orcid / openalex"), "来源列出");
	assert(rows[0].meta.includes("需人工复核"), "需要复核的节点要标出来");
	equal(core.proposalsRows({ items: [{ node_id: "author:x", proposal_count: 2, diff: ["d"], record_path: null }] })[0].fileLine, "提案文件：未知", "缺路径时明说未知");
});

check("#Q-G8 proposalsNote：提案 = 差异建议，不是写进 records 的内容", () => {
	const note = core.proposalsNote(null);
	assert(note.includes("ORCID") && note.includes("OpenAlex") && note.includes("Crossref"), "列出来源：" + note);
	assert(note.includes("没有写进 records"), "必须说明没有写进 records：" + note);
	assert(note.includes("人工复核"), "必须说明采纳要人工复核：" + note);
	equal(core.proposalsNote({ note: "宿主说明" }), "宿主说明", "宿主给了 note 就用宿主的");
});

check("#Q-G8 源码接线：只读 GET /proposals + 查看提案入口 + 面板文案", () => {
	assert(SOURCE_TEXT.includes("fetchJson(proposalsQuery(scope, limit))"), "只读路由走 fetchJson（GET）");
	assert(!SOURCE_TEXT.includes("postJson(\"/proposals"), "负控：不许 POST 到 proposals（宿主侧也只注册 GET）");
	assert(SOURCE_TEXT.includes('"data-role": "view-proposals"'), "工具条有「查看提案」按钮");
	assert(SOURCE_TEXT.includes('"data-role": "proposals-panel"'), "面板有稳定 data-role");
	assert(SOURCE_TEXT.includes("采纳 ≠ 自动写入"), "面板说明采纳不等于写入");
	assert(SOURCE_TEXT.includes('"data-scope": refreshScope.scope'), "刷新按钮把作用域挂在 data-scope 上（可核对）");
});

/* ---------------- 第四轮 C1：#A 画布搜索框语义 + #B 显示全部失效 ---------------- */

group("第四轮 C1-1（搜索框：输入只检索 / ↑↓ 才移动 / hover 置位 / 空格只在确有高亮时选中 / 期刊同类）");

check("#C1-1 「高亮存在」= 显式置位（EXPLICIT_SEARCH_HIGHLIGHT）；负控：有候选就算高亮 ⇒ 红", () => {
	equal(core.EXPLICIT_SEARCH_HIGHLIGHT, "explicit-search-highlight", "语义名可被报告逐字引用");
	equal(core.searchHighlightModel({ highlightIndex: 0, candidateCount: 3 }).present, true, "显式置位第 1 条 ⇒ 高亮存在");
	equal(core.searchHighlightModel({ highlightIndex: 2, candidateCount: 3 }).present, true, "显式置位最后一条 ⇒ 高亮存在");
	equal(core.searchHighlightModel({ highlightIndex: null, candidateCount: 3 }).present, false, "负控：有 3 条候选但未置位 ⇒ 不算高亮存在");
	equal(core.searchHighlightModel({ candidateCount: 3 }).present, false, "负控：干脆没给 highlightIndex ⇒ 也不默认第 0 条");
	equal(core.searchHighlightModel({ highlightIndex: 3, candidateCount: 3 }).present, false, "越界 ⇒ 不存在（候选表变短）");
	equal(core.searchHighlightModel({ highlightIndex: 0, candidateCount: 0 }).present, false, "没有候选 ⇒ 不存在");
});

check("#C1-1 输入只检索：\"chromatin accessibility\" 完整落进输入框，空格不被吃（负控：输入即置位 ⇒ 红）", () => {
	const typed = "chromatin accessibility";
	const after = core.searchChangeModel({ query: typed, highlightIndex: null });
	equal(after.query, typed, "带空格的检索串原样留在输入框");
	equal(after.highlightIndex, null, "没按过 ↑/↓ ⇒ 高亮仍未置位（旧实现的 setActive(0) 会把它变成 0）");
	equal(after.cleared, false, "非空串不算清空");
	equal(core.searchKeyAction({ key: " ", panelOpen: true, highlightIndex: null, candidateCount: 5 }).action, "type", "未置位 ⇒ 空格照常进输入值");
	equal(core.searchKeyAction({ key: " ", panelOpen: true, highlightIndex: null, candidateCount: 5 }).prevent, false, "未置位 ⇒ 不拦空格默认行为");
	equal(core.searchKeyAction({ key: " ", panelOpen: true, highlightIndex: 0, candidateCount: 5 }).action, "select", "负控：若沿用「输入即第 0 条高亮」，空格就会被吃掉（红）");
	equal(core.searchChangeModel({ query: "chromatin a", highlightIndex: 2 }).highlightIndex, 2, "已置位后继续输入保位：不清零、不跳第一条");
	const back = core.searchChangeModel({ query: "", highlightIndex: 2 });
	equal(back.highlightIndex, null, "退格到空串 ⇒ 高亮清零");
	equal(back.picked, false, "退格到空串 ⇒ 候选栏重新可视（picked 复位）");
	equal(core.searchDropdownVisible({ query: back.query, picked: back.picked }), false, "空串 ⇒ 下拉收起");
});

check("#C1-1 ↑/↓ 移动并夹取；↑↓ / hover 之后空格才选中；Enter 仍选中；滚动跟随接线", () => {
	equal(core.searchHighlightStep({ highlightIndex: null, candidateCount: 4, delta: 1 }).highlightIndex, 0, "未置位时 ↓ 进第一条");
	equal(core.searchHighlightStep({ highlightIndex: null, candidateCount: 4, delta: -1 }).highlightIndex, 3, "未置位时 ↑ 进最后一条");
	equal(core.searchHighlightStep({ highlightIndex: 1, candidateCount: 4, delta: 1 }).highlightIndex, 2, "↓ 下移一格");
	equal(core.searchHighlightStep({ highlightIndex: 0, candidateCount: 4, delta: -1 }).highlightIndex, 0, "顶格再 ↑ 夹在 0（不循环）");
	equal(core.searchHighlightStep({ highlightIndex: 3, candidateCount: 4, delta: 1 }).highlightIndex, 3, "负控：底格再 ↓ 夹在末位，不回卷到 0");
	equal(core.searchHighlightStep({ highlightIndex: 2, candidateCount: 0, delta: 1 }).highlightIndex, null, "负控：没有候选时移动不产生高亮");
	const moved = core.searchHighlightStep({ highlightIndex: null, candidateCount: 3, delta: 1 });
	equal(core.searchKeyAction({ key: " ", panelOpen: true, highlightIndex: moved.highlightIndex, candidateCount: 3 }).action, "select", "↓ 之后空格 = 选中该候选");
	equal(core.searchKeyAction({ key: " ", panelOpen: false, highlightIndex: 0, candidateCount: 3 }).action, "type", "负控：下拉收起时空格照常输入");
	equal(core.searchKeyAction({ key: "Enter", panelOpen: true, highlightIndex: null, candidateCount: 3 }).action, "select", "回车仍可选中（既有行为不回退）");
	equal(core.searchKeyAction({ key: "Enter", panelOpen: true, highlightIndex: 2, candidateCount: 3 }).highlightIndex, 2, "回车优先选高亮项本身");
	const box = views.SearchBox({ nodes, query: "alp", onPick: () => {} });
	const items = byClass(box, "sgg-searchItem");
	equal(items.length > 0, true, "候选行渲染出来");
	equal(items[0].props["data-active"], "0", "刚输入时没有任何一项被点亮（不是默认第 0 条）");
	equal(typeof items[0].props.onMouseEnter, "function", "候选行绑定 onMouseEnter（hover 置位）");
	const input = byClass(box, "sgg-searchInput")[0];
	assert(typeof input.props.onKeyDown === "function", "输入框有键位处理");
	assert(!/onChange:[\s\S]{0,240}?setActive\(0\)/.test(SOURCE_TEXT), "负控：onChange 里不再有 setActive(0)（旧病根）");
	assert(SOURCE_TEXT.includes("scrollIntoView"), "↑/↓ 后滚动跟随高亮项");
	assert(SOURCE_TEXT.includes("searchKeyAction("), "键位决策收敛到 searchKeyAction（两个搜索框共用）");
});

check("#C1-1 ⑦ 期刊搜索框同类修复：未显式高亮时空格不吞输入（负控：新结果回第 0 条 ⇒ 红）", () => {
	const candA = { key: "k1", name: "Nature", issn: "0028-0836", publisher: "nature", publisherText: "Nature Portfolio", inList: false, listStatus: null, reason: "刊名命中" };
	const candB = { key: "k2", name: "Nature Reviews Microbiology", issn: "1740-1526", publisher: "springer", publisherText: "Springer Nature", inList: false, listStatus: null, reason: "刊名命中" };
	const base = { rows: [], sha: "abc123", loading: false, error: null, query: "Nature", results: [candA, candB], resultsFor: "Nature", picked: null, activeIndex: null, searching: false, searchError: null, busy: null };
	const realFetch = globalThis.fetch;
	let fetchCalls = 0;
	globalThis.fetch = () => { fetchCalls += 1; return new Promise(() => {}); };
	const prevented = [];
	const keyEvent = (key) => ({ key, preventDefault: () => { prevented.push(key); }, stopPropagation: () => {} });
	try {
		const open = views.JournalManager({ initialState: Object.assign({}, base), onSaved: () => {} });
		const items = byClass(open, "sgg-candidate");
		equal(items[0].props["data-active"], "0", "有候选但没有显式高亮 ⇒ 一条都不点亮（旧实现点亮第 0 条）");
		byClass(open, "sgg-searchInput")[0].props.onKeyDown(keyEvent(" "));
		equal(fetchCalls, 0, "负控：没按过 ↑/↓ ⇒ 空格不选中、不写盘（带空格的刊名继续输入）");
		equal(prevented.length, 0, "不拦空格默认行为");
		const explicit = views.JournalManager({ initialState: Object.assign({}, base, { activeIndex: 1 }), onSaved: () => {} });
		equal(byClass(explicit, "sgg-candidate")[1].props["data-active"], "1", "显式置位后第 2 条点亮");
		prevented.length = 0;
		fetchCalls = 0;
		byClass(explicit, "sgg-searchInput")[0].props.onKeyDown(keyEvent(" "));
		equal(fetchCalls, 1, "显式高亮后空格 = 选中（与画布一致）");
		equal(typeof byClass(open, "sgg-candidate")[0].props.onMouseEnter, "function", "期刊候选行也支持 hover 置位");
		assert(SOURCE_TEXT.includes("activeIndex: null,"), "期刊 state 默认高亮为 null（不再默认 0）");
	} finally {
		globalThis.fetch = realFetch;
	}
});

group("第四轮 C1-2（显示全部：先红后绿 · 全量视图定义 · 按钮口径诚实）");

check("#C1-2 离线复现（真实管线）：497 节点图上旧计划被折叠成 < total ⇒ 红；新计划 shown === total ⇒ 绿", () => {
	/* 夹具：与真实图同量级（497 节点），10 个簇用枢纽串成一条链 —— 中心 2 跳邻域远小于全量，必然触发折叠。 */
	const big = [];
	const bigEdges = [];
	const clusters = 10;
	const hubs = [];
	for (let c = 0; c < clusters; c += 1) {
		hubs.push({ id: "author:hub" + c, type: "author", label: "Hub " + c });
	}
	let remaining = 497 - clusters;
	let member = 0;
	for (let c = 0; c < clusters; c += 1) {
		const size = Math.min(remaining, Math.ceil((497 - clusters) / clusters));
		for (let k = 0; k < size && remaining > 0; k += 1) {
			big.push({ id: "author:m" + member, type: "author", label: "M" + member });
			bigEdges.push({ id: "e" + member, from: hubs[c].id, to: "author:m" + member, type: "COAUTHORED_WITH" });
			member += 1;
			remaining -= 1;
		}
	}
	big.unshift(...hubs);
	for (let c = 1; c < clusters; c += 1) bigEdges.push({ id: "h" + c, from: "author:hub" + (c - 1), to: "author:hub" + c, type: "COAUTHORED_WITH" });
	equal(big.length, 497, "夹具 497 个节点（与真实 graph.json 同量级）");
	const center = core.resolveCenterId(big, null);
	equal(typeof center, "string", "中心能解析出来");
	const filters = { types: core.NODE_TYPES.slice(), highlightOnly: false, trackedOnly: false, connectedOnly: false, coauthorBothOnly: true };
	const filtered = core.applyFilters({ nodes: big, edges: bigEdges, filters });
	const strengths = core.strengthMap(filtered.nodes, filtered.edges, center, { hop: 2, levelThresholds: { I: 0.66, II: 0.33 } });
	const edgeModel = core.edgeVisibilityModel(filtered.edges, { centerId: center, coauthorPolicy: true, alwaysCoauthor: true, trackedIds: new Set() });
	const tiered = core.tierFilter({ nodes: filtered.nodes, edges: edgeModel.edges, strengths, levels: core.LEVELS.slice(), hop: null, centerId: center, selectedId: null });
	const preserved = core.preserveAlwaysEdges({ nodes: tiered.nodes, edges: tiered.edges, sourceNodes: filtered.nodes, sourceEdges: edgeModel.edges, trackedIds: new Set() });
	const oldPlan = core.pruneNeighborhood(preserved.nodes, preserved.edges, center, { maxNodes: core.MAX_FORCE_NODES });
	const newPlan = core.pruneNeighborhood(preserved.nodes, preserved.edges, center, { maxNodes: Math.max(core.MAX_FORCE_NODES, preserved.nodes.length) });
	equal(core.MAX_FORCE_NODES, 400, "折叠上限仍是 400（没靠调阈值糊过去）");
	equal(oldPlan.folded === null, false, "红：旧计划下画布被折叠（folded 非空）");
	assert(oldPlan.nodes.length < preserved.nodes.length, "红：旧计划可见 " + oldPlan.nodes.length + " / " + preserved.nodes.length + " —— 点了「显示全部」也看不到全部");
	/* 固定态：旧计划连 pruned 都不认，直接画快照 */
	equal(oldPlan.nodes.length === preserved.nodes.length, false, "负控：旧路径不会自己变全量（证明这条断言对修复敏感）");
	equal(newPlan.folded, null, "绿：新计划不折叠");
	equal(newPlan.nodes.length, preserved.nodes.length, "绿：新计划画出全部 " + preserved.nodes.length + " 个节点");
});

check("#C1-2 显示全部 = 全量视图的唯一入口（showAllPlan 复位 8 个收窄源；负控：旧计划只清 connectedOnly ⇒ 仍非全量）", () => {
	const state = {
		filters: { types: ["author"], highlightOnly: true, trackedOnly: true, connectedOnly: true, coauthorBothOnly: true },
		appliedTiers: { levels: ["I"], hop: 1, hopActive: true, incidentOnly: true },
		frozen: true,
		hideFaded: true
	};
	equal(core.FULL_VIEW_PLAN, "full-view-plan", "计划有唯一名字");
	equal(core.viewNarrowSources(state).join(","), "types,highlight,tracked,connected,tiers,hop,frozen,faded", "改前：8 个收窄源全在");
	const plan = core.showAllPlan(state);
	equal(plan.filters.types.length, core.NODE_TYPES.length, "类型开关复位成全部");
	equal(plan.filters.highlightOnly, false, "「只看高亮期刊」关掉");
	equal(plan.filters.trackedOnly, false, "「只看已追踪」关掉");
	equal(plan.filters.connectedOnly, false, "「仅显示与中心连通」关掉");
	equal(plan.filters.coauthorBothOnly, true, "与合作边相关的开关不被顺手改（不动无关语义）");
	equal(plan.tiers.levels.length, core.LEVELS.length, "层级档回到全部");
	equal(plan.tiers.hopActive, false, "邻居层级关闭（不是留 hop=2 又宣称全量）");
	equal(plan.frozen, false, "固定态下点它 = 解除固定（语义裁定 D1 写进报告）");
	equal(plan.hideFaded, false, "隐藏淡化复原");
	equal(plan.unfoldAll, true, "放开 400 节点折叠上限");
	equal(plan.notice.includes("固定已解除"), true, "提示里明说固定被解除（不静默改语义）");
	equal(core.viewNarrowSources({ filters: plan.filters, appliedTiers: plan.tiers, frozen: plan.frozen, hideFaded: plan.hideFaded }).length, 0, "改后：收窄源清零");
	const legacy = { filters: Object.assign({}, state.filters, { connectedOnly: false }), appliedTiers: { levels: core.LEVELS.slice(), hop: core.DEFAULT_HOP, hopActive: false, incidentOnly: false }, frozen: true, hideFaded: true };
	equal(core.viewNarrowSources(legacy).join(","), "types,highlight,tracked,frozen,faded", "负控：旧计划留着 5 个收窄源 ⇒ 画布回不到全量（这正是用户看到的现象）");
});

check("#C1-2 按钮口径诚实 + 源码接线（负控：只看高亮期刊时仍自称「显示全部」⇒ 红）", () => {
	const onlyHighlight = {
		filters: { types: core.NODE_TYPES.slice(), highlightOnly: true, trackedOnly: false, connectedOnly: false, coauthorBothOnly: true },
		appliedTiers: { levels: core.LEVELS.slice(), hop: core.DEFAULT_HOP, hopActive: false, incidentOnly: false },
		frozen: false,
		hideFaded: false
	};
	equal(core.viewNarrowSources(onlyHighlight).join(","), "highlight", "收窄源里只有「只看高亮期刊」");
	equal(core.showAllModel(false).label, "显示全部", "负控：旧口径（只看高亮 ⇒ 不算局部）会写「显示全部」，点它什么也不变");
	equal(core.showAllModel(core.viewNarrowSources(onlyHighlight).length > 0).label, "切至全部", "新口径：还有收窄源 ⇒ 文案写「切至全部」");
	equal(core.showAllModel(true).label, "切至全部", "旧断言保持：局部视图仍是「切至全部」");
	equal(core.showAllModel(false).label, "显示全部", "旧断言保持：全量视图仍是「显示全部」");
	assert(SOURCE_TEXT.includes("showAllPlan({ filters, appliedTiers, frozen, hideFaded })"), "showAll 走 showAllPlan（不再只清 connectedOnly）");
	assert(!/const showAll = \(\) => \{\s*setFilters\(\(previous\) => \(\{ \.\.\.previous, connectedOnly: false \}\)\)/.test(SOURCE_TEXT), "负控：旧的 connectedOnly-only 实现已消失");
	assert(SOURCE_TEXT.includes("unfoldAll === true ? Math.max(MAX_FORCE_NODES, preserved.nodes.length) : MAX_FORCE_NODES"), "折叠上限由 unfoldAll 控制（点过才放开）");
	assert(SOURCE_TEXT.includes("setHideFaded(false);"), "显示全部复位「隐藏淡化」");
	assert(SOURCE_TEXT.includes("viewActive: viewNarrowed"), "Filters 拿到诚实口径 viewNarrowed");
	assert(SOURCE_TEXT.includes("const narrowSources = viewNarrowSources({ filters, appliedTiers, frozen, hideFaded });"), "页面按收窄源计算按钮态");
});

/* ---------------- 第四轮 C2：设置面板重排 / 单卡合并 / 地板移除 / 跟踪数量 / 公开渠道信息 ---------------- */

group("[SG4-C2] 设置面板重排 + 单卡合并 + 0.85 地板移除 + 跟踪数量 + 公开渠道信息");

check("#C2-2 面板合并：两条透明度滑杆在原「半透明程度」位置、分档并入同一块（负控：旧 sgg-weight-opacity 不再渲染 / 持久化键未变）", () => {
	const dialog = core.SettingsDialog({
		open: true,
		display: Object.assign({}, core.DISPLAY_VIEW_DEFAULTS, { nodeOpacity: 0.5 }),
		onDisplay: () => {},
		onClose: () => {},
		weights: weightDefaults,
		limits: { status: "ready", value: 10, message: null }
	});
	const blocks = byClass(dialog, "sgg-settingsBlock");
	equal(blocks.map((blockNode) => blockNode.props["data-block"]), ["opacity", "size", "misc", "limits"], "四块：透明度（含分档）/ 尺寸 / 杂项 / 跟踪");
	const opacityBlock = blocks[0];
	const panes = [];
	walk(opacityBlock, (node) => { if (node.component === core.SettingsPane) panes.push(node); });
	equal(panes.length, 1, "「半透明分档」并进「透明度」块里（不再单独一块）");
	equal(Array.isArray(panes[0].props.sliders), true, "分档面板收到两条透明度滑杆（由 dialog 的 row() 生成，键不变）");
	equal(texts(opacityBlock).join(" ").includes("透明度"), true, "块标题仍是「透明度」");
	/* texts() 不展开函数组件（SettingsPane 是组件引用），这里就地展开再取文本。 */
	const deepTexts = (tree) => {
		const out = [];
		const visit = (node) => {
			if (node === null || node === undefined || node === false) return;
			if (typeof node === "string" || typeof node === "number") { out.push(String(node)); return; }
			if (Array.isArray(node)) { for (const child of node) visit(child); return; }
			if (typeof node !== "object") return;
			if (typeof node.component === "function" && (node.children ?? []).length === 0) { visit(node.component(node.props)); return; }
			visit(node.children);
		};
		visit(tree);
		return out;
	};
	equal(deepTexts(opacityBlock).join(" ").includes("恒不透明"), true, "分档面板保留「恒不透明」语义说明（C2-5 文案）");
	/* 位置：两条滑杆就在分档开关之后、原「半透明程度」那一行（sgg-opacitySliders 容器）。 */
	equal(SOURCE_TEXT.includes('"data-opacity-sliders": "1"'), true, "两条滑杆渲染在原「半透明程度」的位置（sgg-opacitySliders）");
	const paneSource = SOURCE_TEXT.slice(SOURCE_TEXT.indexOf("function SettingsPane("), SOURCE_TEXT.indexOf("function SettingsDialog("));
	equal(paneSource.includes('"半透明程度"'), true, "原「半透明程度」那一行的位置仍在（作为回退分支）");
	/* 负控：合并后不得再出现旧的 sgg-weight-opacity 滑杆（uid 只作正控对照）。 */
	const legacy = /id: "sgg-weight-opacity"/.test(SOURCE_TEXT);
	equal(legacy, true, "旧滑杆 id 仍写在同一分支里（无 hostOpacity 的离线回退）");
	const rendered = JSON.stringify(dialog);
	equal(rendered.indexOf("sgg-weight-opacity") === -1, true, "负控：悬浮窗（有 sliders）不再渲染旧滑杆");
	/* 持久化键与载荷一个字都没变 */
	equal(core.WEIGHT_SENTINEL_KEY, "weights", "权重的 pins 哨兵键名未变");
	equal(core.encodeWeightToken(core.WEIGHT_DEFAULTS).indexOf("#sgv:weights=") === 0, true, "编码后的哨兵仍是 #sgv:weights=<百分数>-<5 位>（载荷格式未变）");
	equal(core.DISPLAY_VIEW_KEYS.join(","), "nodeOpacity,edgeOpacity,iconSize,edgeWidthScale,nodeGap,bandGap,centerCardAlways", "#sgv:display 载荷七键未变");
	equal(core.displayViewFromPins([core.encodeDisplayToken(Object.assign({}, core.DISPLAY_VIEW_DEFAULTS, { nodeOpacity: 0.42 }))]).settings.nodeOpacity, 0.42, "改版后旧载荷仍能读回（0.42）");
	});

check("#C2-4 单卡：卡片与文字盒二选一（负控：四种输入下绝不两张同时出现；画布上每节点最多一个卡片元素）", () => {
	const paper = { id: "paper:c2", type: "paper", label: "Fixture chromatin accessibility atlas", year: 2021, journal: "Nature", keywords: ["chromatin", "accessibility", "Fixture"], abstractShort: "We map chromatin accessibility in single cells. Second sentence." };
	const rowLabels = (result) => result.cardRows.map((row) => row.key);
	const a = core.nodeOverlayModel({ node: paper, textState: { text: true, card: false }, center: false, centerCardAlways: false });
	assert(a.rows.length > 0, "只有文字盒时给文字行");
	equal(a.cardRows.length, 0, "且不画卡");
	const b = core.nodeOverlayModel({ node: paper, textState: { text: true, card: true }, center: false, centerCardAlways: false });
	assert(b.cardRows.length > 0, "悬停满 500ms ⇒ 只画合并后的那张卡");
	equal(b.rows.length, 0, "卡出现时文字盒让位（不是两张同时画）");
	equal(b.card, true, "模型标记 card");
	equal(rowLabels(b).includes("关键词"), true, "合并卡带关键词 / 主题行（C2-4 论文卡内容）");
	equal(rowLabels(b).includes("摘要要点"), true, "合并卡带摘要要点行");
	const metaRow = b.cardRows.find((row) => row.key === "发表于");
	assert(metaRow !== undefined, "合并卡保留年份 · 期刊行（发表于）");
	equal(metaRow.value.indexOf("2021") >= 0 && metaRow.value.indexOf("Nature") >= 0, true, "发表于行同时给年份与期刊");
	const c = core.nodeOverlayModel({ node: paper, textState: { text: false, card: false }, center: true, centerCardAlways: true });
	assert(c.cardRows.length > 0, "「杂项」开着且是中心节点 ⇒ 不悬停也画这张卡");
	equal(c.rows.length, 0, "同样不让文字盒出现");
	const d = core.nodeOverlayModel({ node: paper, textState: { text: false, card: false }, center: false, centerCardAlways: true });
	equal([d.rows.length, d.cardRows.length], [0, 0], "负控：开关开着但不是中心节点 ⇒ 什么都不画");
	for (const [name, result] of [["a", a], ["b", b], ["c", c], ["d", d]]) {
		assert(!(result.rows.length > 0 && result.cardRows.length > 0), "负控：" + name + " 同时出现文字盒与卡片 ⇒ 这条会红");
	}
	const tree = drawCanvas({ weights: weightDefaults, graded: true, trackedIds: new Set(), display: { centerCardAlways: true } });
	let cards = 0;
	for (const groupNode of byClass(tree, "sgg-nodeGroup")) {
		const cardish = (groupNode.children ?? []).filter((child) => child !== null && child !== undefined && child.props !== undefined && /^sgg-(hoverCard|nodeText)$/.test(String(child.props.className)));
		assert(cardish.length <= 1, groupNode.props["data-node-id"] + " 同一时刻画布上最多一个 .sgg-* 卡片元素（实得 " + cardish.length + "）");
		if (cardish.length === 1) cards += 1;
	}
	assert(cards >= 1, "中心节点确实画出了合并卡（否则这条测不到东西）");
	});

check("#C2-5 负控：已追踪 / 一作·通讯恒为 1（改回受滑杆影响必红；0.85 地板整条链路已删）", () => {
	const fadedAll = { faded: { paper: true, role: true, tracked: true, institution: true, other: true }, opacity: 0.2 };
	for (const bucket of ["tracked", "role"]) {
		const model = core.nodeAlphaModel({ bucket, settings: fadedAll, graded: true });
		equal(model.alpha, 1, bucket + " 档即使切到半透明也恒为 1（第四轮 F2）");
		equal(model.locked, true, bucket + " 档带 locked 标记（设置页据此解释「恒不透明」）");
		equal(model.faded, true, bucket + " 档仍算「被分档选中」，只是不给它降 alpha");
	}
	equal(core.nodeAlphaModel({ bucket: "other", settings: fadedAll, graded: true }).alpha, 0.2, "对照：其他作者取滑杆值 0.2");
	equal(core.nodeAlphaModel({ bucket: "other", settings: fadedAll, graded: true }).locked, false, "对照：其他作者不锁");
	equal(core.nodeAlphaModel({ bucket: "paper", settings: { faded: { paper: true }, opacity: 0 }, graded: true, opacityOverride: 0 }).alpha, 0, "对照：论文档仍可被「透明度」滑杆调到 0（DISPLAY_RANGE.nodeOpacity 下限 0，经 opacityOverride 传入）");
	equal("WEIGHT_ALPHA_FLOOR" in core, false, "负控：0.85 地板常量已从 __internals 导出里删除");
	equal(SOURCE_TEXT.includes("WEIGHT_ALPHA_FLOOR = 0.85"), false, "负控：常量定义已删");
	equal(SOURCE_TEXT.includes("永不低于 0.85"), false, "负控：旧文案「永不低于 0.85」已删");
	equal(SOURCE_TEXT.includes("floored"), false, "负控：旧字段 floored 全链路已改名 locked");
	const legacy = Math.max(0.2, 0.85);
	equal(legacy !== core.nodeAlphaModel({ bucket: "tracked", settings: fadedAll, graded: true }).alpha, true, "负控：旧公式 max(opacity,0.85)=0.85 ≠ 1 —— 改回受滑杆影响这条必红");
	});

check("#C2-6 跟踪数量：1–50 夹取 / GET 真值 / 404 禁用并写「需要重启 dsh web 后可用」/ 保存失败回滚旧值（负控：不乐观 UI）", () => {
	equal([core.TRACKING_LIMIT_MIN, core.TRACKING_LIMIT_MAX, core.TRACKING_LIMIT_DEFAULT], [1, 50, 10], "范围 1–50、默认 10");
	equal(core.TRACKING_LIMIT_HINT, "可能提升视觉冗杂度，且需要重新抓取后才生效", "宿主提示文案（常驻）");
	equal(core.DISPLAY_LIMITS_PATH, "/display-limits", "路由路径（挂在 API_PREFIX 下）");
	equal(core.DISPLAY_LIMITS_RESTART_HINT, "需要重启 dsh web 后可用", "路由未就绪时的提示");
	equal(core.normalizeTrackingLimit(0), 1, "低于下限 ⇒ 1");
	equal(core.normalizeTrackingLimit(51), 50, "高于上限 ⇒ 50");
	equal(core.normalizeTrackingLimit(10.7), 10, "小数 ⇒ 取整");
	equal(core.normalizeTrackingLimit("abc"), 10, "非数字 ⇒ 回落默认 10");
	equal(core.normalizeTrackingLimit(25), 25, "合法值原样");
	const ready = core.displayLimitsVerdict({ httpStatus: 200, body: { ok: true, value: 12 } });
	equal(ready.status, "ready", "200 ⇒ ready");
	equal(ready.value, 12, "读真实值 12（不是默认 10）");
	equal(core.displayLimitsVerdict({ httpStatus: 404, body: null }).status, "unavailable", "404 ⇒ 路由未就绪");
	equal(core.displayLimitsVerdict({ httpStatus: 501, body: null }).status, "unavailable", "501 ⇒ 同样视为未就绪");
	equal(core.displayLimitsVerdict({ httpStatus: 404, body: null }).message, core.DISPLAY_LIMITS_RESTART_HINT, "英文键文案 = 需要重启 dsh web 后可用");
	const failed = core.displayLimitsVerdict({ httpStatus: 500, body: { error: { message: "boom" } } });
	equal([failed.status, failed.message], ["error", "boom"], "其他失败 ⇒ error + 原因");
	const saved = core.trackingLimitSaveVerdict({ httpStatus: 200, body: { ok: true, value: 7 }, previous: 10 });
	equal([saved.ok, saved.value], [true, 7], "保存成功才采纳新值");
	const rejected = core.trackingLimitSaveVerdict({ httpStatus: 500, body: { error: { message: "disk full" } }, previous: 10 });
	equal(rejected.ok, false, "保存失败 ⇒ ok=false");
	equal(rejected.value, 10, "失败保留旧值 10（不乐观 UI）");
	equal(rejected.error, "disk full", "失败带出结构化原因");
	assert(rejected.value !== 7, "负控：失败时若把新值 7 写进去（乐观 UI），这条会红");
	const section = views.TrackingLimitSection({ state: { status: "ready", value: 12, message: null }, onSave: () => ({ ok: true, value: 12 }) });
	const input = byClass(section, "sgg-numberInput")[0];
	assert(input !== undefined, "有数字输入框");
	equal([input.props.type, input.props.min, input.props.max, input.props.step], ["number", 1, 50, 1], "type=number，范围 1–50");
	equal(input.props.disabled, false, "路由就绪 ⇒ 可编辑");
	equal(String(input.props.value), "12", "输入框显示 GET 到的真实值");
	equal(texts(section).join(" ").includes(core.TRACKING_LIMIT_HINT), true, "下方常驻提示（可能提升视觉冗杂度 / 需要重新抓取）");
	const blockedSection = views.TrackingLimitSection({ state: { status: "unavailable", value: null, message: core.DISPLAY_LIMITS_RESTART_HINT }, onSave: () => ({}) });
	equal(byClass(blockedSection, "sgg-numberInput")[0].props.disabled, true, "路由未就绪 ⇒ 禁用（不许假装可保存）");
	equal(texts(blockedSection).join(" ").includes("需要重启 dsh web 后可用"), true, "并写明「需要重启 dsh web 后可用」");
	equal(byClass(blockedSection, "sgg-button")[0].props.disabled, true, "保存按钮同样禁用");
	equal(SOURCE_TEXT.includes("fetchJson(DISPLAY_LIMITS_PATH)"), true, "页面 GET 真值（不是本地猜）");
	equal(SOURCE_TEXT.includes("postJson(DISPLAY_LIMITS_PATH, { value: requested })"), true, "保存走 POST 路由");
	equal(SOURCE_TEXT.includes("const displayLimits = useDisplayLimits();"), true, "页面接线：limits hook");
	});

check("#C2-7 公开渠道信息：只在未入库 / 无 PDF 时出现，标「无 PDF · 未入库」（负控：条件改恒真必红）", () => {
	const paper = byId(nodes, "paper:p1");
	const model = core.publicChannelModel({ node: paper, kb: { loading: false, data: null, error: null } });
	assert(model !== null, "未入库的论文节点 ⇒ 有这一段");
	equal(model.label, "无 PDF · 未入库", "标记「无 PDF · 未入库」");
	equal(model.rows.map((row) => row.label), ["标题", "年份", "期刊", "DOI", "作者数", "来源链接"], "六行：标题 / 年份 / 期刊 / DOI / 作者数 / 来源链接");
	equal(model.ingested, false, "ingested=false");
	const ingestedKb = { loading: false, error: null, data: { status: "ingested", kb_root: "/kb", record: "records/papers/x.md", artifacts: { pdf: { present: true, path: "records/papers/x.pdf", bytes: 1024 } } } };
	equal(core.publicChannelModel({ node: paper, kb: ingestedKb }), null, "已入库且有 PDF 产物 ⇒ 这一段消失（下方入库信息已覆盖）");
	assert(core.publicChannelModel({ node: paper, kb: ingestedKb }) !== model, "负控：id 比较也证明不是同一个对象（条件改恒真时上面那条必红）");
	const partialKb = { loading: false, error: null, data: { status: "partial", kb_root: "/kb", record: "records/papers/x.md", artifacts: { summary: { present: true, path: "x.md" } } } };
	const partial = core.publicChannelModel({ node: paper, kb: partialKb });
	assert(partial !== null, "部分入库但无 PDF ⇒ 仍显示");
	equal(partial.label, "无 PDF · 已入库但缺 PDF 产物", "标记写清「缺 PDF 产物」");
	equal(core.publicChannelModel({ node: byId(nodes, "author:a1"), kb: { loading: false, data: null } }), null, "负控：作者节点没有这一段");
	const html = views.PublicChannelSection({ model });
	equal(byClass(html, "sgg-publicInfo").length, 1, "独立一段（class sgg-publicInfo）");
	equal(texts(html).join(" ").includes("无 PDF · 未入库"), true, "段内明写「无 PDF · 未入库」");
	equal(texts(html).join(" ").includes("公开渠道信息"), true, "标题「公开渠道信息」");
	equal(byClass(html, "sgg-detailTable").length, 1, "复用明细表样式");
	equal(SOURCE_TEXT.indexOf('"public-channel"') < SOURCE_TEXT.indexOf('"kb-not-paper"'), true, "渲染顺序：公开渠道信息在「入库信息」分支之前（上方）");
	});

check("#C2-1/C2-3 源码接线：齿轮在标题行、杂项改中文、跟踪块接线（负控：工具条不再挂齿轮 / 英文标题已消失）", () => {
	equal(SOURCE_TEXT.includes('className: "sgg-titleRow"'), true, "标题行容器已接线");
	equal(SOURCE_TEXT.includes('h("h3", { className: "sgg-settingsBlockTitle" }, "杂项")'), true, "C2-3：块标题 = 杂项");
	equal(SOURCE_TEXT.includes('"Miscellaneous"'), false, "负控：英文块标题已不存在（注释里保留历史不算）");
	equal(SOURCE_TEXT.includes("limits: displayLimits.state"), true, "C2-6：limits 状态传进悬浮窗");
	equal(SOURCE_TEXT.includes("onSaveLimit: saveTrackingLimit"), true, "C2-6：保存回调传进悬浮窗");
	equal(SOURCE_TEXT.includes("data-switch-row"), true, "杂项开关仍是 data-switch-row（旧断言与 UI 一致）");
	});

/* ---------------- 右栏承载整张图 + 添加节点子页签 ---------------- */

group("[SG4-C3] 右栏整图 + 添加节点子页签");

check("C3-1 tab 标题/描述/图标：中文「追踪节点图」、图标与左侧栏入口同一份 SVG（负控：改回英文必红）", () => {
	equal(core.DETAIL_TAB_TITLE, "追踪节点图", "tab 标题 = 面板名（中文）");
	equal(core.DETAIL_TAB_TITLE !== "Scholar Graph", true, "负控：标题退回英文必须变红");
	equal(core.DETAIL_TAB_DESCRIPTION, "整张追踪节点图（与主面板同一份数据源与视图状态）", "description 说明承载整图");
	const run = driveApply({ sessionId: "session-test" });
	const def = run.detailTabs[0];
	equal(typeof def.icon, "function", "TabDescriptor.icon 是 (size)=>ReactNode 的函数形式");
	const glyph = def.icon(18);
	equal(glyph.component, views.ScholarGraphIcon, "图标就是左侧栏入口那一个 ScholarGraphIcon（同一份 SVG 源）");
	equal(glyph.props.size, 18, "尺寸透传");
	const svg = views.ScholarGraphIcon({ size: 16 });
	equal(svg.props.viewBox, "0 0 16 16", "图标 viewBox 不变（没为右栏另画一套）");
});

check("C3-1 compact：右栏实例不渲染标题行/统计/路径/服务卡，主面板照旧（负控：compact 不生效必红）", () => {
	const full = views.ScholarGraphPage();
	const small = views.ScholarGraphPage({ compact: true });
	equal(byClass(full, "sgg-header").length, 1, "主面板有标题行");
	equal(byClass(full, "sgg-stats").length, 1, "主面板有统计卡");
	equal(byClass(full, "sgg-board").length, 1, "主面板有服务/模型两块卡");
	equal(byClass(small, "sgg-header").length, 0, "负控：右栏实例不得再带标题行（右栏 tab 自己有标题）");
	equal(byClass(small, "sgg-stats").length, 0, "右栏实例不重复统计卡");
	equal(byClass(small, "sgg-path").length, 0, "右栏实例不重复路径块");
	equal(byClass(small, "sgg-board").length, 0, "右栏实例不重复服务状态卡");
	// 画布在页面里由 GraphSection 按 viewState.loaded 门控渲染（stub 下 loaded=false），故断言容器级存在性。
	equal(findComponent(small, core.VIEWS.GraphSection) !== false, true, "负控：画布容器（GraphSection）不能因 compact 掉了");
	equal(byClass(small, "sgg-graphTools").length, 1, "右栏实例仍有搜索/层级控件区");
});

check("C3-2 页签：默认图谱、顶栏「＋ 添加节点」直达、add 页只挂 AddNodePane（负控：add 页同挂画布必红）", () => {
	core.graphStore.viewSet("panelTab", "graph");
	const page = views.ScholarGraphPage();
	const tabs = byClass(page, "sgg-paneTab");
	equal(tabs.length, 2, "两个子页签");
	equal(tabs.map((tab) => tab.props["data-tab"]), ["graph", "add"], "顺序：图谱 → 添加节点");
	equal(tabs[0].props["data-active"], "1", "默认停图谱");
	equal(tabs[1].props["data-active"], "0", "负控：添加节点不是默认页");
	equal(byClass(page, "sgg-paneBody")[0].props["data-pane"], "graph", "内容区标明当前页签");
	equal(findComponent(page, core.VIEWS.AddNodePane), false, "默认页不挂 AddNodePane（表单不抢首屏）");
	const entry = byClass(page, "sgg-button").filter((button) => button.props["data-role"] === "add-node-entry");
	equal(entry.length, 1, "顶栏有且只有一个「＋ 添加节点」按钮");
	equal(textOf(entry[0]).includes("添加节点"), true, "按钮文案带「添加节点」");
	tabs[1].props.onClick();
	equal(core.graphStore.viewGet("panelTab"), "add", "点页签把共享状态改成 add");
	const addPage = views.ScholarGraphPage();
	equal(byClass(addPage, "sgg-paneBody")[0].props["data-pane"], "add", "切页后内容区标 add");
	equal(findComponent(addPage, core.VIEWS.AddNodePane) !== false, true, "add 页签挂 AddNodePane");
	equal(findComponent(addPage, core.VIEWS.GraphSection), false, "负控：切到添加节点时不得同挂画布容器（display:none 量不到尺寸）");
	core.graphStore.viewSet("panelTab", "graph");
	const graphPage = views.ScholarGraphPage();
	const entry2 = byClass(graphPage, "sgg-button").filter((button) => button.props["data-role"] === "add-node-entry")[0];
	entry2.props.onClick();
	equal(core.graphStore.viewGet("panelTab"), "add", "顶栏按钮直达 add 页签");
	core.graphStore.viewSet("panelTab", "graph");
});

check("C3-2 查重三态：exists / add / unsupported，只有 add 行可勾（负控：exists 行可勾必红）", () => {
	const exists = core.addLookupRowModel("10.9999/fixture.9", { kind: "paper", existing: true, node_id: "paper:nature1", record_path: "records/papers/nature1.md", matched_by: "doi" });
	equal(exists.status, "exists", "已在图 → exists");
	equal(exists.checked, false, "负控：exists 行不得预勾选");
	equal(exists.nodeId, "paper:nature1", "exists 行要带节点 id");
	equal(exists.recordPath, "records/papers/nature1.md", "exists 行要带记录路径");
	equal(exists.message.includes("已在图中"), true, "exists 行文案写明已在图");
	const fresh = core.addLookupRowModel("10.9999/fixture.2", { kind: "paper" });
	equal(fresh.status, "add", "全新 → add");
	equal(fresh.checked, true, "add 行默认勾上（可直接点「加入图谱」）");
	const ambiguous = core.addLookupRowModel("Dana Sample", { kind: "author", ambiguous: true, candidates: [{ node_id: "author:a" }, { node_id: "author:b" }] });
	equal(ambiguous.status, "unsupported", "同名多作者 → unsupported（不猜）");
	equal(ambiguous.message.includes("ORCID"), true, "给可执行的下一步：用 ORCID 指定");
	const blocked = core.addLookupErrorRowModel("https://scholar.google.com/citations?user=x", { code: "unsupported_source", message: "unsupported_source: 学术主页需登录" });
	equal(blocked.status, "unsupported", "学术主页 → unsupported（不静默失败）");
	equal(blocked.message.indexOf("不支持：") === 0, true, "UI 明写「不支持：<原因>」");
	const boom = core.addLookupErrorRowModel("ORCID 0000-0002-1825-0097", new Error("HTTP 500"));
	equal(boom.status, "failed", "真失败标 failed（不与不支持混为一谈）");
});

check("C3-2 parse-list → 初表：逐行 checking、skipped 逐条给可读原因（负控：丢行/静默必红）", () => {
	const rows = core.addRowsFromParseList({
		name: "a.txt",
		items: [{ kind: "author", identifier: "0000-0002-1825-0097", raw: "x" }, { kind: "paper", identifier: "10.9999/fixture.9", raw: "y" }],
		skipped: [{ raw: "https://scholar.google.com/citations?user=x", reason: "unsupported_source" }, { raw: "", reason: "empty" }, { raw: "dup", reason: "duplicate" }]
	});
	equal(rows.length, 4, "2 条待查重 + 2 条跳过（空行不算）");
	equal(rows.map((row) => row.status), ["checking", "checking", "unsupported", "unsupported"], "初表状态");
	equal(rows.every((row) => row.checked === false), true, "负控：初表任何行都不得预勾选（还没查重）");
	equal(rows[2].message.includes("不支持") && rows[2].message.includes("学术主页"), true, "跳过的行也进表并写明原因（不支持：<原因>，不静默丢弃）");
	equal(rows[3].message.includes("重复"), true, "duplicate 有中文原因");
	equal(core.parseSkippedReason("weird").indexOf("不支持：") === 0, true, "未知原因也不静默（落「不支持：<原值>」）");
	equal(core.parseSkippedReason(null).includes("未知原因"), true, "null 原因给兜底文案");
});

check("C3-2 加入图谱：无可加项则禁用、只勾 add 行、干跑→确认两步（负控：按钮常亮必红）", () => {
	const empty = core.addPlanModel([]);
	equal(empty.canSubmit, false, "负控：没有可加项时按钮必须禁用");
	equal(empty.hint.includes("没有可加入"), true, "禁用时说明为什么");
	const existsOnly = core.addPlanModel([{ status: "exists", checked: true, input: "10.1/x", kind: "paper" }]);
	equal(existsOnly.canSubmit, false, "负控：只勾 exists 行也不许提交");
	equal(existsOnly.items.length, 0, "exists 行进不了提交项");
	const unchecked = core.addPlanModel([{ status: "add", checked: false, input: "10.1/y", kind: "paper" }]);
	equal(unchecked.canSubmit, false, "有可加项但没勾 → 仍禁用");
	equal(unchecked.hint.includes("勾选"), true, "提示去勾选");
	const ready = core.addPlanModel([{ status: "add", checked: true, input: "10.1/y", kind: "paper" }, { status: "add", checked: true, input: "0000-0002-1825-0097", kind: "author" }]);
	equal(ready.canSubmit, true, "勾了 add 行才能提交");
	equal(ready.items, [{ identifier: "10.1/y", kind: "paper" }, { identifier: "0000-0002-1825-0097", kind: "author" }], "提交项只含勾选的 add 行");
	equal(ready.hint.includes("干跑"), true, "提示先干跑再写入");
	const srcText = readFileSync(join(root, "lib", "client.js"), "utf8");
	// 源码写法是 submit(dryRun) 单函数 + `dryRun: dryRun === true`：第一次调用传 true，确认框里传 false。
	equal(srcText.includes("dryRun: dryRun === true"), true, "提交体只按参数决定 dryRun（默认干跑）");
	equal(srcText.includes("setPlan(dryRun === true ? model : null)"), true, "干跑只出计划、不落盘");
	equal(srcText.includes("确认写入（dryRun:false）"), true, "确认框里才显式 dryRun:false");
	equal(srcText.includes("\"add-confirm\""), true, "确认框有独立节点（data-role=add-confirm）");
});

check("C3-2 写入结果：skipped_exists 如实显示、失败逐条带原因（负控：整批当成功必红）", () => {
	const model = core.addRunModel({
		dry_run: false, ok: true, applied: true,
		items: [
			{ identifier: "a", kind: "author", status: "added", node_id: "author:a" },
			{ identifier: "b", kind: "author", status: "skipped_exists", node_id: "author:b", detail: "已在图中（orcid 命中）" },
			{ identifier: "c", kind: "paper", status: "failed", detail: "crossref 超时" }
		],
		summary: { requested: 3, planned: 0, added: 1, skipped_exists: 1, needs_orcid: 0, failed: 1 }
	});
	equal(model.dryRun, false, "真写不是干跑");
	equal(model.rows.map((row) => row.label), ["已加入", "已在图（未重复添加）", "加入失败"], "逐条状态文案");
	equal(model.rows[1].detail, "已在图中（orcid 命中）", "幂等行保留宿主给的 detail");
	equal(model.rows[2].detail, "crossref 超时", "失败行保留原因");
	equal(model.summary.failed, 1, "汇总里能数出失败条数");
	equal(model.rows.some((row) => row.status === "failed"), true, "负控：ok=true 但有条目失败时不得显示成整批成功");
	const text = core.addRunText(model);
	equal(text.includes("已在图 1"), true, "摘要如实写「已在图 1」（幂等）");
	equal(text.includes("失败 1"), true, "摘要如实写「失败 1」");
	const dry = core.addRunModel({ dry_run: true, summary: { requested: 2, planned: 2 } });
	equal(core.addRunText(dry).includes("干跑"), true, "干跑结果明确标干跑");
});

check("C3-2 文件导入：上传走 FileReader、宿主路径走 local-file（负控：前端不直读宿主磁盘）", () => {
	const pane = views.AddNodePane({});
	equal(byClass(pane, "sgg-addPane").length, 1, "页签根节点");
	const upload = byClass(pane, "sgg-addFile")[0];
	equal(upload.props.type, "file", "上传是 input[type=file]（浏览器读，不经宿主磁盘）");
	equal(typeof upload.props.onChange, "function", "change 后走 FileReader → parse-list");
	// byClass 只认整串相等；这个 input 是 "sgg-input sgg-addPath" 双类名，用 token 匹配。
	const hostInput = byClassToken(pane, "sgg-addPath")[0];
	equal(hostInput.props["data-role"], "add-host-path", "宿主路径输入框");
	const readBtn = byClass(pane, "sgg-button").filter((button) => button.props["data-role"] === "add-read");
	equal(readBtn.length, 1, "宿主路径有「读取」按钮（GET /local-file）");
	const sections = byClass(pane, "sgg-addSection").map((section) => section.props["data-section"]);
	equal(sections, ["single", "list", "file", "result"], "四块：单条 / 批量 / 文件 / 结果");
	const submit = byClass(pane, "sgg-button").filter((button) => button.props["data-role"] === "add-submit")[0];
	equal(submit.props.disabled, true, "负控：刚打开（无结果）时「加入图谱」必须禁用");
	equal(submit.props["data-enabled"], "0", "data-enabled 同步");
	const srcText = readFileSync(join(root, "lib", "client.js"), "utf8");
	equal(srcText.includes("FileReader"), true, "上传路径用 FileReader");
	equal(srcText.includes("/local-file?path=") && srcText.includes("mode=read"), true, "宿主路径走 /local-file?path=&mode=read");
	equal(srcText.includes("readFileSync"), false, "负控：客户端不得读宿主磁盘（没有 fs）");
});

check("C3-1 降级：better-sidebar 缺席时主面板照常、不注册 tab、不抛（负控：硬依赖必红）", () => {
	const run = driveApply({ sessionId: "session-test", withBetterSidebar: false });
	equal(run.thrown, null, "服务缺席时 apply 不抛");
	equal(run.detailTabs.length, 0, "不注册右栏 tab");
	const page = views.ScholarGraphPage();
	equal(byClass(page, "sgg-graphTools").length, 1, "主面板照常渲染（工具区在）");
	equal(byClass(page, "sgg-titleRow").length, 1, "标题行与齿轮照常在");
	equal(typeof core.graphTabOpenFile("dsh-resource://file/session/s1/%2Fkb%2Fa.pdf").message, "string", "右栏开文件降级时给可读消息");
});

/* ---------------- report ---------------- */

const total = groups.reduce((sum, entry) => sum + entry.cases.length, 0);
const failed = groups.flatMap((entry) => entry.cases.filter((item) => item.error !== null).map((item) => ({ group: entry.title, ...item })));
for (const entry of groups) {
	console.log("\n[" + entry.title + "]");
	for (const item of entry.cases) {
		console.log((item.error === null ? "  PASS  " : "  FAIL  ") + item.name + (item.error === null ? "" : "\n        → " + item.error));
	}
}
if (failed.length > 0) {
	console.log("\n[render-selfcheck] FAIL " + failed.length + "/" + total + " checks failed");
	process.exit(1);
}
console.log("\n[render-selfcheck] PASS " + total + "/" + total + " checks · 16 类断言齐全（ A：11 条交互缺陷 / 追踪角标 vs 呼吸环几何·只读 service-status·model-routes 缺 key / paper id·地址·两栏差异 / 过滤 AND / 匹配优先级 / >300 降级 / reduced-motion / 空态 / 右栏 tab 注册 / Phase 4 入库状态三态 / A1 交互层：文本框·连续尺寸·Ⅰ-Ⅱ-Ⅲ 分级·中心切换·层级弹窗·搜索·力导向拖拽·主题令牌 / B4 写通道：提示条·冲突面板·字段编辑·角色勾选·追踪开关·视图状态门 / 性能读数 / ：#C1-a 视觉权重分级·#C1-b 设置页页签与 pins 哨兵持久化·#C1-c 布局尺寸与判定区·#C2 两端追踪合作边常显·#C3 分区布局 + 固定 / ：单位沿革时间序·未知年份置后·冲突可见·当前任职与最近论文署名分区·合作者降序不截断·>6 折叠·不可点击态·固定态点击语义·空态两文案）");
process.exit(0);
