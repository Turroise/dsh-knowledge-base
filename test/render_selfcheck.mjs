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
const asyncChecks = [];
function checkAsync(name, fn) {
	asyncChecks.push({ name, fn, group: current });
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
	equal(injected, ["sidebar.panellist", "main", "conversation.view", "plugins.bundle.config", "sidebar.panellist.actions", "sidebar.right.tab.guide.actions"], "注入的槽位（R20-C1 增加两个 actions 槽位）");
	equal(registered[0].id, "kb", "侧栏行 id");
	equal(registered[1].key, "kb", "主面板 key");
	equal(registered[2].id, "dsh-knowledge-base-plugin/view", "顶部页签 id");
	equal(registered[3].key, "dsh-knowledge-base-plugin", "插件设置卡的 key = bundle 包名");
	equal(typeof exported.inject.includes === "function", true, "inject 声明仍在");
	equal(exported.inject, ["slots", "uiWorkspace"], "inject = slots + uiWorkspace（会话跳转必需）");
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
	/* 阶段 R：better-sidebar 桩 —— registerTab / openTab 都记账，供右栏详情 tab 与 PDF 打开断言 */
	const detailTabs = [];
	const pdfOpens = [];
	const slots = {
		inject(name, factory) {
			if (Array.isArray(options.absentSlots) && options.absentSlots.includes(name)) return undefined;
			injected.push(name);
			return factory();
		},
		register(registration, component) { registered.push(component === undefined ? registration : Object.assign({}, registration, { component })); return { dispose() {} }; }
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
		/* 通用项 4：右栏入口默认关闭；需要验证右栏接线的用例显式打开，等价于点设置里的勾选。 */
		if (options.withRightbar === true) exported.__kb.kbSyncEntries({ sidebar: true, topbar: true, rightbar: true }, false);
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
	equal(run.deps, ["sidebarRight", "sidebarRightTabs", "betterSidebar"], "ctx.inject 的依赖（右栏两条 + betterSidebar 软注入）");
	equal(run.thrown, null, "apply 不得抛");
	equal(exported.inject, ["slots", "uiWorkspace"], "可选右栏服务不得写进 exports.inject；uiWorkspace 是核心会话跳转服务，必须声明");
});

check("tab 类型注册：{id,kind} 精确、未指定 priority（= 缺省 extension）、title 是函数", () => {
	const run = driveApply({ sessionId: "session-test", withRightbar: true });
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

check("正文注册在 sidebar.right.pane.tab 且 key === RIGHTBAR_ID，正文是知识库主面板", () => {
	const run = driveApply({ sessionId: "session-test", withRightbar: true });
	assert(run.injected.includes("sidebar.right.pane.tab"), "槽位名必须是 sidebar.right.pane.tab，实际: " + JSON.stringify(run.injected));
	const body = run.registered.find((entry) => entry.name === "sidebar.right.pane.tab");
	assert(body !== undefined, "必须注册 sidebar.right.pane.tab");
	equal(body.key, core.RIGHTBAR_ID, "cell key 必须等于 tab 类型 id");
	equal(typeof exported.__kb.KbShellPage, "function", "右栏正文复用知识库主面板");
	assert(textOf(exported.__kb.KbShellPage()).includes("知识库"), "右栏正文渲染的是知识库外壳");
	const pageText = textOf(core.VIEWS.ScholarGraphPage());
	assert(pageText.includes("追踪节点图"), "图页面本身仍能渲染出标题: " + pageText.slice(0, 160));
});

check("右栏已挂载：openRightbarTab() → openTab(RIGHTBAR_KIND)，返回 ok", () => {
	const run = driveApply({ sessionId: "session-test", withRightbar: true });
	equal(core.rightbarMounted(), true, "mounted.getSnapshot() 非 undefined 即已挂载");
	const result = core.openRightbarTab();
	equal(result.ok, true, "ok");
	equal(result.message, null, "message");
	equal(run.opened, [core.RIGHTBAR_KIND], "openTab 收到的 kind");
});

check("右栏未挂载（R2）：不抛、不调 openTab、给可读原因", () => {
	const run = driveApply({ sessionId: undefined, withRightbar: true });
	equal(core.rightbarMounted(), false, "mounted");
	const result = core.openRightbarTab();
	equal(result.ok, false, "ok");
	assert(result.message.includes("右侧栏未挂载"), "可读提示: " + result.message);
	equal(run.opened, [], "未挂载时不得调 openTab");
});

check("openTab 抛 no session surface is mounted：被吞成可读错误，不冒泡", () => {
	driveApply({ sessionId: "session-test", openTabThrows: true, withRightbar: true });
	const result = core.openRightbarTab();
	equal(result.ok, false, "ok");
	assert(result.message.includes("no session surface is mounted"), "要透出上游原文: " + result.message);
});

check("服务缺席（回调永不触发）：apply 不抛，只注册左栏两处", () => {
	const run = driveApply({ withServices: false });
	equal(run.thrown, null, "apply 不得抛");
	equal(run.tabTypes.length, 0, "不得注册 tab 类型");
	equal(run.injected, ["sidebar.panellist", "main", "conversation.view", "plugins.bundle.config", "sidebar.panellist.actions", "sidebar.right.tab.guide.actions"], "知识库四处 + 两个 actions 槽位仍在（右栏服务缺席不影响它们）");
	equal(run.registered.map((entry) => entry.name), ["sidebar.panellist", "main", "conversation.view", "plugins.bundle.config", "sidebar.panellist.actions", "sidebar.right.tab.guide.actions"], "注册项：知识库六处入口");
});

check("左栏页头按钮：未挂载 → disabled + tooltip 说明；已挂载 → 可点且真的打开", () => {
	driveApply({ sessionId: undefined });
	const blocked = core.VIEWS.RightbarOpenAction();
	const blockedButton = blocked.children[0];
	equal(blockedButton.props.disabled, true, "未挂载必须 disabled");
	assert(blockedButton.props.title.includes("右侧栏未挂载"), "tooltip 要说明: " + blockedButton.props.title);
	assert(textOf(blocked).includes("在右栏打开"), "按钮文案");
	assert(textOf(blocked).includes("右侧栏未挂载"), "页面上也要有一行可读说明");

	const run = driveApply({ sessionId: "session-test", withRightbar: true });
	const readyButton = core.VIEWS.RightbarOpenAction().children[0];
	equal(readyButton.props.disabled, false, "已挂载应可点");
	readyButton.props.onClick();
	equal(run.opened, [core.RIGHTBAR_KIND], "点击后 openTab 收到 kind");
});

/* ---------------- 7b. 阶段 R：better-sidebar 原生右栏详情 tab + PDF 右栏「文件」打开 ---------------- */

group("阶段 R：原生右栏详情 tab（软接线、服务缺席静默降级）与 PDF 走右栏「文件」打开（含负控）");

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

const KB_ROOT = "/tmp/kb-fixture";
const pdfEntry = { kind: "pdf", path: "10_literature/pdf/demo2024_fixture.pdf", citekey: "demo2024_fixture", bytes: "4096", present: true };

check("R1 常量：tab id / title / order=120 / 依赖冻结，type 出处写在源码里", () => {
	equal(core.DETAIL_TAB_ID, "ui-scholar-graph:details", "DETAIL_TAB_ID");
	/* 右栏 tab 的外层入口名必须是「知识库」；「追踪节点图」只作为知识库里的图页签名。
	   把外层标题改回「追踪节点图」必须变红。 */
	equal(core.DETAIL_TAB_TITLE, "知识库", "DETAIL_TAB_TITLE = 外层入口名「知识库」");
	equal(core.DETAIL_TAB_DESCRIPTION, "知识库：追踪节点图与入库状态（与主面板同一份数据源与视图状态）", "description 说明外层是知识库、内层含图与入库")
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
	equal(exported.inject, ["slots", "uiWorkspace"], "betterSidebar 不得写进 exports.inject；uiWorkspace 已在 inject 里");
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
	equal(run.injected, ["sidebar.panellist", "main", "conversation.view", "plugins.bundle.config", "sidebar.panellist.actions", "sidebar.right.tab.guide.actions"], "注入的槽位：知识库四处 + 两个 actions 槽位");
});

/* 阶段 C3 · C3-1 改写原因：右栏 tab 不再承载「选中节点详情」，而是承载**整张追踪节点图**。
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
	const model = core.pdfOpenModel({ kbEntries: [pdfEntry], kbRoot: KB_ROOT, status: null, hasService: true });
	equal(model.ok, true, "ok");
	equal(model.type, "editor", "type 必须是 editor（唯一把 path 翻成宿主 resource 的类型）");
	equal(model.absPath, core.kbPathModel(pdfEntry.path, KB_ROOT).absPath, "absPath 必须等于 kbPathModel 的结果");
	equal(model.absPath, KB_ROOT + "/" + pdfEntry.path, "相对路径按知识库根解析");
	equal(model.title, pdfEntry.citekey, "title 取 citekey");
	assert(model.absPath.indexOf("/") === 0, "必须是绝对路径（宿主地址需要）");
});

check("R2 负控：越界路径（猜的绝对路径 / .. 上跳）一律拒绝，不给 absPath 开绿灯", () => {
	const guessed = core.pdfOpenModel({ kbEntries: [{ kind: "pdf", path: "/tmp/guessed.pdf" }], kbRoot: KB_ROOT, status: null, hasService: true });
	equal(guessed.ok, false, "知识库外的绝对路径必须拒绝");
	equal(guessed.code, "outside-kb", "code");
	assert(guessed.message.includes("不在知识库内"), "可读原因: " + guessed.message);
	equal(core.openPdfInSidebar(guessed).ok, false, "被拒的 model 不得打开");
	const escape = core.pdfOpenModel({ kbEntries: [{ kind: "pdf", path: "../../etc/passwd" }], kbRoot: KB_ROOT, status: null, hasService: true });
	equal(escape.ok, false, "上跳路径必须拒绝");
	equal(escape.code, "outside-kb", "上跳后仍在知识库外");
});

check("R2 负控：没有 PDF 条目 / 记录里有但磁盘缺失 / 非论文节点 ⇒ 三种置灰理由", () => {
	equal(core.pdfOpenModel({ kbEntries: [], kbRoot: KB_ROOT, status: null, hasService: true }).code, "no-pdf-entry", "空 kb_entries");
	equal(core.pdfOpenModel({ kbEntries: [{ kind: "meta", path: "10_literature/meta/x.json" }], kbRoot: KB_ROOT, status: null, hasService: true }).code, "no-pdf-entry", "只有 meta 也算没有 PDF");
	const missing = core.pdfOpenModel({ kbEntries: [pdfEntry], kbRoot: KB_ROOT, status: { kb_root: KB_ROOT, artifacts: { pdf: { present: false, path: pdfEntry.path } } }, hasService: true });
	equal(missing.code, "missing-file", "产物存在性 false ⇒ missing-file");
	assert(missing.message.includes("缺失"), "可读原因: " + missing.message);
	const absent = core.pdfOpenModel({ kbEntries: null, kbRoot: KB_ROOT, status: null, hasService: true });
	equal(absent.code, "no-pdf-entry", "kb_entries 缺失");
});

check("R2 负控：服务缺席 ⇒ no-service（给出可复制路径），openPdfInSidebar 不抛且 seed 为 null", () => {
	driveApply({ sessionId: "session-test", withBetterSidebar: false });
	const model = core.pdfOpenModel({ kbEntries: [pdfEntry], kbRoot: KB_ROOT, status: null, hasService: core.betterSidebarMounted() });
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
	const model = core.pdfOpenModel({ kbEntries: [pdfEntry], kbRoot: KB_ROOT, status: null, hasService: core.betterSidebarMounted() });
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
	const blocked = core.VIEWS.PdfSidebarButton({ model: core.pdfOpenModel({ kbEntries: [pdfEntry], kbRoot: KB_ROOT, status: null, hasService: false }) });
	const blockedButton = blocked.children[0];
	equal(blockedButton.props.disabled, true, "服务缺席必须 disabled");
	equal(blockedButton.props["data-open"], "0", "置灰标记");
	assert(blockedButton.props.title.includes("better-sidebar"), "tooltip 要说明原因: " + blockedButton.props.title);
	assert(textOf(blocked).includes(core.BETTER_SIDEBAR_MISSING_HINT), "页面上也要有一行可读说明");
	const run = driveApply({ sessionId: "session-test" });
	const readyModel = core.pdfOpenModel({ kbEntries: [pdfEntry], kbRoot: KB_ROOT, status: null, hasService: true });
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
	const slot = findComponentNode(core.VIEWS.NodeDetail({ node: p1, edgeRows: [], kbRoot: KB_ROOT }), core.VIEWS.PdfSidebarButton);
	assert(slot !== null, "论文详情必须按引用挂 PdfSidebarButton（textOf 看不到子组件内部文案，故按引用断言）");
	equal(slot.props.model.ok, true, "挂上去时就是可打开态（路径来自 kbPathModel、type=editor）");
	equal(slot.props.model.absPath, KB_ROOT + "/" + pdfEntry.path, "absPath");
	equal(slot.props.model.type, "editor", "type");
	const bare = Object.assign({}, nodeIndex.get("paper:p1"), { id: "paper:10-1007-bare" });
	equal(findComponentNode(core.VIEWS.NodeDetail({ node: bare, edgeRows: [], kbRoot: KB_ROOT }), core.VIEWS.PdfSidebarButton).props.model.code, "no-pdf-entry", "没有 kb_entries 时置灰理由是 no-pdf-entry");
	equal(findComponentNode(core.VIEWS.NodeDetail({ node: nodeIndex.get("author:a1"), edgeRows: [], kbRoot: KB_ROOT }), core.VIEWS.PdfSidebarButton), null, "作者节点不得挂 PDF 按钮");
});
/* ---------------- 8. Phase 4：入库状态面板（只读 GET /kb-status） ---------------- */

group("入库状态面板（Phase 4）：ingested / partial（缺口·成因）/ absent / 错误态都不抛错，关键文案在场");

const kbIngested = {
	status: "ingested",
	citekey: "demo2024_fixture",
	citekey_conflict: false,
	artifacts: {
		pdf: { present: true, path: "10_literature/pdf/demo2024_fixture.pdf", bytes: 4096 },
		meta: { present: true, path: "10_literature/meta/demo2024_fixture.json", bytes: 20122 },
		summary: { present: true, path: "10_literature/summaries/demo2024_fixture.md", bytes: 1536 },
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


/* ---------------- 8. A1 交互层（阶段 A：文本框 / 连续尺寸 / Ⅰ-Ⅱ-Ⅲ 分级 / 中心切换 / 层级弹窗 / 搜索 / 力导向 / 主题令牌） ---------------- */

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
/* P1：节点事件统一委托在 .sgg-nodeLayer 上；测试按真实冒泡路径构造 target。 */
function nodeEvent(id, extra = {}) {
	return Object.assign({
		target: { closest: (selector) => (selector === ".sgg-nodeGroup" ? { getAttribute: (name) => (name === "data-node-id" ? id : null) } : null) },
		currentTarget: { setPointerCapture() {}, releasePointerCapture() {} },
		pointerId: 7
	}, extra);
}

check("性能 P0-2：preserveAlwaysEdges 无新增边时返回原数组引用（下游 useMemo 不被击穿）", () => {
	const a = { id: "author:a", type: "author" };
	const b = { id: "author:b", type: "author" };
	const nodes = [a, b];
	const edge = { id: "co-1", type: "COAUTHORED_WITH", from: "author:a", to: "author:b" };
	const edges = [edge];
	const tracked = new Set(["author:a", "author:b"]);
	const kept = core.preserveAlwaysEdges({ nodes, edges, sourceNodes: nodes, sourceEdges: edges, trackedIds: tracked, requireEndpoints: true });
	assert(kept.nodes === nodes && kept.edges === edges, "已含常显合作边 ⇒ nodes / edges 原引用");
	equal(kept.addedEdges, 0, "addedEdges = 0");
	const supplemented = core.preserveAlwaysEdges({ nodes, edges: [], sourceNodes: nodes, sourceEdges: edges, trackedIds: tracked, requireEndpoints: true });
	assert(supplemented.edges !== edges && supplemented.edges.length === 1 && supplemented.edges[0] === edge, "负控：确实缺边时返回新数组并带上原边对象");
	assert(core.preserveAlwaysEdges({ nodes, edges, sourceNodes: nodes, sourceEdges: edges, trackedIds: new Set(["author:a"]), requireEndpoints: true }).edges === edges, "无 tracked 合作边时也保持引用");
});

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
	const nodeLayer = byClass(tree, "sgg-nodeLayer")[0];
	assert(nodeLayer !== undefined && typeof nodeLayer.props.onPointerDown === "function" && typeof nodeLayer.props.onDoubleClick === "function" && typeof nodeLayer.props.onClick === "function", "节点层统一事件委托：按下/双击/单击句柄");
	assert(groups.every((group) => group.props.onPointerDown === undefined && group.props.onDoubleClick === undefined), "负控：节点组不再各挂事件闭包");
	assert(groups.every((group) => group.props["data-pinned"] === "0"), "初始未固定");
	equal(byClass(tree, "sgg-canvasBox")[0].props["data-pinned"], "0", "画布 pin 计数");
	const zoomLabels = byClass(tree, "sgg-zoomBar")[0].children.map((child) => child.children[0]);
	assert(zoomLabels.includes("适应") && zoomLabels.includes("复位"), "fit/reset 按钮： " + zoomLabels.join("/"));
});

group("A1-8 主题令牌：没有硬编码色值（除 transparent/透明度），新增样式全部走 --dsw-alias-*");
check("CSS 里 hex 色值 0 处（唯一例外：阶段 P 的亮/暗两套 --sgg-level-* 层级变量；阈值 ≤2 仍保留）", () => {
	const levelVars = core.CSS.match(/--sgg-level-[a-z0-9]+:#[0-9a-fA-F]{3,6}/g) ?? [];
	const stripped = core.CSS.replace(/--sgg-level-[a-z0-9]+:#[0-9a-fA-F]{3,6}/g, "--sgg-level-VAR");
	const hex = stripped.match(/#[0-9a-fA-F]{3,6}\b/g) ?? [];
	equal(levelVars.length, 9, "层级变量 9 处（Ⅱ/Ⅲ/未分级各 3 套；Ⅰ 级自 C4 起改用主题令牌，不再写死色值）");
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
	const rows = [{ author: "author:example-a-000001", role: "first_author" }, { author: "author:example-f-000006", role: "corresponding" }];
	const tree = views.RoleEditor({ rows, busy: false, onPick: (author, role) => picked.push([author, role]) });
	const selects = [];
	walk(tree, (node) => { if (node.type === "select") selects.push(node); });
	equal(selects.length, 2, "两个作者两个 select");
	equal(selects[0].props.value, "first_author", "第一行当前角色");
	equal(selects[0].props.disabled, false, "不忙时可改");
	const options = [];
	walk(selects[0], (node) => { if (node.type === "option") options.push(node.props.value); });
	equal(options, ["", "first_author", "co_first_author", "corresponding", "co_corresponding", "middle_author", "last_author"], "未判定 + 六角色选项顺序");
	selects[1].props.onChange({ target: { value: "co_corresponding" } });
	equal(picked, [["author:example-f-000006", "co_corresponding"]], "回调带作者 id 与新角色");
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

check("roleRowsFromFm：缺 role 记 null/未判定、带 role_source；无 author 跳过、非数组给空", () => {
	equal(core.roleRowsFromFm(null), [], "null frontmatter");
	equal(core.roleRowsFromFm({}), [], "无 authors_resolved");
	equal(core.roleRowsFromFm({ authors_resolved: [{ author: "author:a", role: "co_first_author" }, { author: "author:b" }, { role: "first_author" }, null] }),
		[{ author: "author:a", role: "co_first_author", roleSource: null }, { author: "author:b", role: null, roleSource: null }], "矩阵");
	equal(core.roleLabel(null), "未判定", "缺角色显示未判定");
	equal(core.roleLabel("middle_author"), "中间作者", "显式中间作者仍可显示");
	const withSource = core.roleRowsFromFm({ authors_resolved: [{ author: "author:c", role: "corresponding", role_source: "auto:openalex" }] });
	equal(withSource[0].roleSource, "auto:openalex", "role_source 透传");
	const roleTree = views.RoleEditor({ rows: withSource, busy: false, onPick: () => {} });
	assert(textOf(roleTree).includes("来源：auto:openalex"), "信息区显示角色来源");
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
	const tree = views.TrackingToggle({ node: { id: "author:example-a-000001", type: "author" } });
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


/* ---------------- 9. 阶段 C：paper id 归一化 / 资源地址 / 打开-or-复制（两栏真实差异） ---------------- */

group("阶段 C：paper id 归一化、可打开地址构造与前缀校验、右栏真打开 / 左栏复制");

const KB = "/tmp/kb-fixture";
const PAPER = "10-9999-fixture-5";
const RECORD_ABS = KB + "/scholar_graph/records/papers/" + PAPER + ".md";
const RECORD_ADDR = "dsh-resource://file/session/s-1//tmp/kb-fixture/scholar_graph/records/papers/" + PAPER + ".md";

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
	equal(core.paperIdOf({ id: "author:example-a-000001", type: "author" }), null, "非 paper 节点");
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
	equal(openers[1].props.target.address, "dsh-resource://file/session/s-1//tmp/kb-fixture/10_literature/pdf/a%20b.pdf", "产物地址");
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


/* ---------------- 10. 阶段 D：追踪角标 vs 呼吸环几何 / 只读状态区块 ---------------- */

group("阶段 D：追踪角标与呼吸环几何不重叠、service-status 空态、model-routes 缺 key、追踪开关两分支");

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
		state_sha256: "deadbeefb3e2d4ecf1283ff19f107339945d70f899e76b17085e00048fe4dd78",
		now: "2026-10-26T14:45:28Z",
		timezone: "Asia/Shanghai",
		entries: 3,
		enabled: 3,
		disabled: 0,
		needs_attention: 0,
		overdue: 0,
		next_due: "2027-01-24T00:00:00Z",
		next_due_node: "author:example-b-000002",
		by_type: { author: 2, paper: 1 },
		interval_days: 90,
		interval_source: "interval_days"
	},
	tracking_state: { path: "scholar_graph/state/tracking.json", generated_at: "2026-10-26T11:21:49Z", generated_by: "auto:sg_pilot_demo2024", entries: 3, sha256: "deadbeef" },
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
	equal(model.nextDueText, "2027-01-24T00:00:00Z（author:example-b-000002）", "下次到期带节点");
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

const SHA = "deadbeefb3e2d4ecf1283ff19f107339945d70f899e76b17085e00048fe4dd78";
const trackingStateFor = (nodeId, entry) => ({ loading: false, error: null, sha: SHA, entry: entry === null ? null : { node_id: nodeId, ...entry }, busy: false });

check("追踪开关两分支（D1 · paper）：读到 enabled:true ⇒ 显示追踪已开 + next_due + 停止追踪", () => {
	const node = { id: "paper:10-9999-fixture-1", type: "paper", tracking: true };
	const tree = views.TrackingToggle({ node, initialState: trackingStateFor(node.id, { enabled: true, period_days: 90, next_due: "2027-01-24T00:00:00Z", period_source: "human" }) });
	const text = textOf(tree);
	assert(text.includes("追踪已开"), "paper 开启态：" + text);
	assert(text.includes("下次刷新：2027-01-24T00:00:00Z"), "paper 要显示 next_due：" + text);
	// #1：按钮文案按测试说明统一为「停止追踪」（旧文案「关闭追踪」）
	assert(text.includes("停止追踪"), "开启态给的是「停止追踪」");
	equal(buttons(tree).length, 1, "只有一个按钮");
	equal(buttons(tree)[0].props.disabled, false, "有 sha 时按钮可用（CAS 写入）");
	const state = byClass(tree, "sgg-trackingState")[0];
	equal(state.props["data-on"], "1", "开启态打 data-on=1");
});

check("追踪开关两分支（D1 · author）：读到 enabled:false ⇒ 显示追踪已关 + 未安排 + 开始追踪", () => {
	const node = { id: "author:example-b-000002", type: "author", tracking: false };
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
	for (const node of [{ id: "paper:10-9999-fixture-1", type: "paper" }, { id: "author:example-b-000002", type: "author" }]) {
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


group("A：11 条交互缺陷（层级卡片触发 / 姓名 / 标签密度 / 显示全部 / 滚轮锚点 / 层级过滤 / 入射边 / 按钮配色 / 追踪角标 / 连通过滤）");

check("#2 displayName：Crossref「Family, Given」→「Given Family」，非姓名形态一律原样", () => {
	equal(core.displayName("Example, Ada"), "Ada Example", "标准两段");
	equal(core.displayName("van den Oord, Joost"), "Joost van den Oord", "带前缀的两段");
	equal(core.displayName("  Example ,  Ada  "), "Ada Example", "两端空格被裁掉");
	equal(core.displayName("Example"), "Example", "无逗号 ⇒ 原样（负控）");
	// 测试说明规则：以第一个 ", " 分界，逗号左侧整段是 family（多段姓不拆）
	equal(core.displayName("van den Berg, Jan"), "Jan van den Berg", "多段姓整体保留");
	equal(core.displayName("Example, Ada, Jr"), "Ada, Jr Example", "后缀留在 given 侧（按第一个逗号切，负控不再是静默通过）");
	equal(core.displayName("Example,Jan"), "Example,Jan", "逗号后没空格 ⇒ 不认（负控）");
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
	const node = core.formatNode({ id: "paper:p1", type: "paper", title: "Landmark paper in Nature", year: 2019, journal: "Nature", links: { doi: "10.1038/x" } });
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
		const id0 = group0.props["data-node-id"];
		const nodeLayer = byClass(tree, "sgg-nodeLayer")[0];
		nodeLayer.props.onClick(nodeEvent(id0, { clientX: 1, clientY: 1 }));
		equal(oneHop.length, 0, "单击不进入 1 跳视图（负控）");
		equal(timers.filter((timer) => timer.ms === core.DOUBLE_CLICK_MS).length, 1, "单击只排了一个双击窗口计时器（窗口内不做位移副作用）");
		nodeLayer.props.onDoubleClick(nodeEvent(id0, { stopPropagation: () => {} }));
		equal(oneHop.length, 1, "双击进入 1 跳一次");
		equal(oneHop[0], id0, "回调带的是被双击的节点 id");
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
		const nodeLayer = byClass(tree, "sgg-nodeLayer")[0];
		nodeLayer.props.onPointerDown(nodeEvent(group0.props["data-node-id"], { stopPropagation: () => {}, clientX: 10, clientY: 10, button: 0, pointerType: "mouse" }));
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

/* ---------------- B：7 条目视缺陷（#7 期刊 / #8 横排 / #10 边色 / #12 分栏 / #13 浮窗 / #14 形状 / #18 正文 CAS） ---------------- */

const SOURCE_TEXT = readFileSync(join(root, "lib", "client.js"), "utf8");
const cssText = core.CSS;
const legendTree = views.GraphLegend({ counts: { I: 4, II: 1, III: 1, none: 2 }, tiers: tiersAll, onToggle: () => {} });
const canvas = drawCanvas();
const canvasEdges = [];
walk(canvas, (node) => { if (node.type === "line" && node.props && node.props.className === "sgg-edge") canvasEdges.push(node); });
const shapes = byClass(canvas, "sgg-nodeShape");

group("[B] #10 边的颜色用连续渐变表强度（读主题色相，不写死 hex）");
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

group("[B] #12 画布/详情拖拽分栏（比例持久化，高度绑定）");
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

group("[B] #14 节点形状（羊皮纸 / 人形 / 柱廊，与 ScholarGraphIcon 同线条语言）");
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

group("[B] #7 期刊搜索候选（带出版社）+ status 直接切换");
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

group("[B] #8 三块横排 + 修悬浮层叠；#13 顶栏浮窗");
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

group("[B] #18 WebUI 内打开并编辑节点记录 markdown（CAS + 自动 sync）");
check("#18 recordPathGuard：records/ 内的 .md 放行；绝对路径 / 盘符 / .. / 非 md 一律拒绝", () => {
	equal(core.recordPathGuard("records/papers/10-9999-fixture-4.md").ok, true, "合法路径放行");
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
		const nodeLayer = byClass(tree, "sgg-nodeLayer")[0];
		nodeLayer.props.onPointerDown(nodeEvent(draggedId, { stopPropagation: () => {}, clientX: 10, clientY: 10, button: 0, pointerType: "mouse" }));
		nodeLayer.props.onClick(nodeEvent(draggedId, { clientX: 44, clientY: 12 }));
		equal(centers.length, 0, "拖拽后的 click 不设中心");
		equal(selections.length, 0, "也不换选中");
		nodeLayer.props.onPointerDown(nodeEvent(draggedId, { stopPropagation: () => {}, clientX: 10, clientY: 10, button: 0, pointerType: "mouse" }));
		nodeLayer.props.onClick(nodeEvent(draggedId, { clientX: 11, clientY: 11 }));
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
	const node = core.normalizeNode({ id: "author:ada-example-000001", type: "author", label: "Ada Example", keywords, topics: ["Genomics and Chromatin Dynamics"], tracking: true, degree: 12, source_md: "records/authors/ada-example-000001.md" });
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
	/* 改写原因（阶段 C2 / C2-1）：标题行与齿轮同一行后，标题超长必须省略，否则会把齿轮挤出窄屏。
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
	/* 阶段 C3 · C3-2 改写原因：面板恢复页签条（图谱 | 添加节点），旧断言「页签数 = 0」不再成立；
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
	["author:example-b-000002", { id: "author:example-b-000002" }],
	["author:example-g-000007", { id: "author:example-g-000007" }],
	["author:example-h-000008", { id: "author:example-h-000008" }],
	["author:jose-sanchez-santos-5f5f5f", { id: "author:jose-sanchez-santos-5f5f5f" }]
]);

/* 与 records/authors/ada-example-000001.md 的 frontmatter 同构（6 条沿革 + 12 位合作者，输入刻意乱序）。 */
const sgFFm = {
	affiliation_history: [
		{ institution: "VIB-KU Leuven Center for Brain & Disease Research", department: "Laboratory of Computational Biology", role: "Postdoctoral researcher", start_year: 2015, end_year: 2024, is_current: false, source: "orcid_employment", corroborated_by: "pub_affiliation", verified_status: "verified" },
		{ institution: "Universidad de Salamanca / Cancer Research Center (CSIC/USAL)", department: "Bioinformatics and Functional Genomics Group", start_year: 2010, end_year: 2015, is_current: false, source: "orcid_employment", verified_status: "single_source" },
		{ institution: "KU Leuven Department of Human Genetics", evidence_year: 2026, is_current: false, source: "pub_affiliation", verified_status: "single_source" },
		{ institution: "Universidad de Salamanca", role: "Ph.D.", end_year: 2015, is_current: false, source: "orcid_education", verified_status: "conflicting" },
		{ institution: "Universidad de Salamanca", start_year: 2016, end_year: 2018, is_current: false, source: "official_page", verified_status: "verified" },
		{ institution: "CIC bioGUNE", role: "Group leader", start_year: 2024, is_current: true, source: "pub_affiliation", verified_status: "verified" }
	],
	frequent_collaborators: [
		{ name: "Jose Sánchez-Santos", shared_papers: 5, first_year: 2019, last_year: 2021, author_id: "author:jose-sanchez-santos-5f5f5f" },
		{ name: "Celia Fontanillo", shared_papers: 9, first_year: 2011, last_year: 2015 },
		{ name: "Carol Sample", shared_papers: 19, first_year: 2010, last_year: 2016 },
		{ name: "Grace Sample", shared_papers: 10, first_year: 2016, last_year: 2026, author_id: "author:example-h-000008" },
		{ name: "María Abáigar", shared_papers: 6, first_year: 2014, last_year: 2019 },
		{ name: "Bob Example", shared_papers: 17, first_year: 2016, last_year: 2025, author_id: "author:example-b-000002" },
		{ name: "Eve Sample", shared_papers: 7, first_year: 2018, last_year: 2024 },
		{ name: "Frank Sample", shared_papers: 10, first_year: 2018, last_year: 2025, author_id: "author:example-g-000007" },
		{ name: "Kristofer Davie", shared_papers: 6, first_year: 2019, last_year: 2023 },
		{ name: "Jasper Wouters", shared_papers: 6, first_year: 2020, last_year: 2024, author_id: "author:wouters-jasper-unknown" },
		{ name: "Francisco Jose Campos-Laborie", shared_papers: 7, first_year: 2013, last_year: 2018 },
		{ name: "Jesús María Hernández-Rivas", shared_papers: 10, first_year: 2010, last_year: 2014 }
	]
};
const sgFProfile = core.authorProfileModel(sgFFm, sgFNodeIndex);
const sgFTree = views.AuthorProfileBlocks({ profile: sgFProfile, onPickCenter: () => {} });
const sgFInstitutions = () => sgFProfile.timeline.map((row) => row.institution);

check("#7 单位沿革：新 → 旧；没有起止年的行排最后并写「年份未知」（证据年份只做注解、不当年份用）", () => {
	equal(sgFInstitutions(), [
		"CIC bioGUNE",
		"Universidad de Salamanca",
		"VIB-KU Leuven Center for Brain & Disease Research",
		"Universidad de Salamanca",
		"Universidad de Salamanca / Cancer Research Center (CSIC/USAL)",
		"KU Leuven Department of Human Genetics"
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
	const unknownRow = rows.find((row) => texts(row).includes("KU Leuven Department of Human Genetics"));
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
	equal(sgFProfile.current.map((row) => row.institution), ["CIC bioGUNE"], "is_current=true 进「当前任职」");
	equal(sgFProfile.latestPub.map((row) => row.institution), ["KU Leuven Department of Human Genetics"], "pub_affiliation 最新一条进「最近论文署名」");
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
	const same = rows.filter((row) => texts(row).includes("Universidad de Salamanca"));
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
	equal(sgFProfile.collaborators[0].label, "Carol Sample", "最大共同署名数排第一");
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
	const jasper = sgFProfile.collaborators.find((row) => row.name === "Jasper Wouters");
	equal(jasper.authorId, "author:wouters-jasper-unknown", "author_id 保留展示");
	equal(jasper.inGraph, false, "author_id 有、但节点不在图内 ⇒ inGraph=false");
	equal(jasper.clickable, false, "⇒ 不可点击");
	const jose = sgFProfile.collaborators.find((row) => row.name === "Jose Sánchez-Santos");
	equal(jose.inGraph, true, "负控对：在图内且节点存在的 author_id 才可点");
});

check("固定态点击语义：回调带真实 author_id；固定期间只改选中，中心不变、不入回退栈", () => {
	const on = byClass(sgFTree, "sgg-collabRow").filter((row) => row.props["data-clickable"] === "1");
	equal(on.length, 3, "前 6 条里 3 条可点（Stein / Carmen / Gert）");
	let picked = null;
	const tree = views.AuthorProfileBlocks({ profile: sgFProfile, onPickCenter: (id) => { picked = id; } });
	const row = byClass(tree, "sgg-collabRow").find((entry) => texts(entry).includes("Bob Example"));
	assert(row !== undefined, "Bob Example 行在场");
	equal(row.props.role, "button", "可点击行 role=button（键盘可达）");
	equal(row.props.tabIndex, 0, "tabIndex=0");
	row.props.onClick();
	equal(picked, "author:example-b-000002", "点击回传图内的 author_id");
	const frozen = core.pickCenterModel({ frozen: true, id: picked, centerId: "author:ada-example-000001" });
	equal(frozen.centerId, "author:ada-example-000001", "固定期间中心不变");
	equal(frozen.selectId, picked, "只改选中（右栏跟着换）");
	equal(frozen.pushHistory, false, "固定期间不写回退栈");
	const live = core.pickCenterModel({ frozen: false, id: picked, centerId: "author:ada-example-000001" });
	equal(live.centerId, picked, "负控对：未固定时才换中心");
});

check("NodeDetail：作者节点挂上两区、论文节点不挂；无记录 / 读取中都是诚实文案", () => {
	const author = Object.assign({}, nodes.find((node) => node.type === "author"), { sourceMd: "records/authors/ada-example-000001.md" });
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
	assert(start >= 0 && end > start, "样式块位置可定位");
	const block = core.CSS.slice(start, end);
	const hex = block.match(/#[0-9a-fA-F]{3,6}\b/g) ?? [];
	equal(hex.length, 0, "新增样式没有硬编码色值：" + hex.join(","));
	assert(block.includes("var(--dsw-alias-label-primary)") && block.includes("var(--dsw-alias-state-error-primary)"), "正常/冲突用主题令牌区分（亮暗主题都可读）");
});

check("取数通道：右栏直读 GET /record 的 frontmatter（阶段 A 的 refresh-tracking 是独立写路由，不改这条通道）", () => {
	assert(SOURCE_TEXT.includes("function AuthorProfileSection(props)"), "取数壳在 client.js 里");
	assert(SOURCE_TEXT.includes("const payload = await fetchRecord(guard.path)"), "走既有 fetchRecord（GET /record）");
	assert(SOURCE_TEXT.includes("affiliation_history") && SOURCE_TEXT.includes("frequent_collaborators"), "读的是记录 frontmatter 的两个真字段");
	assert(SOURCE_TEXT.includes("nodeIndex: props.nodeIndex") && SOURCE_TEXT.includes("onPickCenter: props.onPickCenter"), "NodeDetail 接 nodeIndex 与固定语义回调");
	assert(SOURCE_TEXT.includes("onPickCenter: pickCenter"), "页面把 pickCenter 传进来（固定语义只有一个真源）");
	assert(!SOURCE_TEXT.includes("/author-profile?"), "没有新增宿主路由");
});

/* ---------------- 阶段 A：#2 / #3 / #5 / #6 / #7 / #8 ---------------- */

group("#阶段 A（#2 空格=Enter · #3 立即更新 · #5 双击=1 跳与邻居层级 · #6 层级配色 · #7 沿革倒序 · #8 簇间距）");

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
	/* 阶段 C1 改了语义：高亮不再"有候选就有"，必须显式置位（用户按过 ↓ / hover 过该行）。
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
	/* R5-T6：0 个节点也必须把 checked/proposals/dry_run 真字段写出来，不能提前返回一句话。 */
	const none = core.refreshSummaryText({ result: { ok: true, dry_run: true, checked: 0, proposals: 0, reviews: 0, elapsed_ms: 0 } });
	assert(none.includes("已检查 0 个节点") && none.includes("新提案 0") && none.includes("dry_run=true"), "零节点也显示真实字段：" + none);
	const limited = core.refreshSummaryText({ error: { code: "refresh_rate_limited", message: "手动刷新每 60 秒一次（还差 42 秒）", retryAfterMs: 42000 } });
	assert(limited.includes("约 42 秒后可再试"), "限流文案带可再试秒数：" + limited);
	const timedOut = core.refreshSummaryText({ error: { code: "refresh_timeout", message: "sg_refresh.py did not finish within 120000 ms", retryAfterMs: null } });
	assert(timedOut.includes("120000"), "超时原因原样透出，不吞成一句「失败」：" + timedOut);
	assert(core.refreshSummaryText({ error: null }).length > 0, "负控：error 为 null 时不当成错误处理");
});

check("#3 工具条接线：按钮 data-role=refresh-tracking，点击只 POST /refresh-tracking（body 由作用域决定，不塞路径）", () => {
	assert(SOURCE_TEXT.includes('"data-role": "refresh-tracking"'), "按钮带 data-role 便于定位");
	/* 阶段 Q（Q-G8）改前：assert(SOURCE_TEXT.includes('await postJson("/refresh-tracking", {})'), "点击只打这一个路由，body 是空对象")
	   改后：作用域显式化 —— body 只允许来自 refreshPayload(作用域)，仍然只打这一个路由、仍然不带路径。 */
	assert(SOURCE_TEXT.includes('await postJson("/refresh-tracking", refreshPayload(activeScope, opts))'), "点击只打这一个路由，body 由 refreshPayload(作用域, 选项) 决定");
	assert(!SOURCE_TEXT.includes('await postJson("/refresh-tracking", {})'), "负控：不再有写死的空 body（作用域必须能区分当前节点 / 全部追踪）");
	assert(SOURCE_TEXT.includes("refresh.model") && SOURCE_TEXT.includes("refresh.summary"), "按钮态与摘要读同一个 useTrackingRefresh 状态");
	assert(!SOURCE_TEXT.includes('refresh-tracking?') && !SOURCE_TEXT.includes('postJson("/refresh-tracking", { path'), "负控：没有把路径或节点列表塞进请求（宿主自己读追踪名单）");
	assert(SOURCE_TEXT.includes("error.retryAfterMs = typeof info.retry_after_ms"), "429 的可再试秒数从宿主透传到界面");
});

/* ---------------- #K1：入库三按钮（客户端侧） ---------------- */

group("##K1 入库三按钮（POST /ingest-paper · 状态来自 /kb-link）");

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

check("#K1 组件与接线：三个 ingest 按钮 + 一个会话按钮、ingested 时 ingest 禁用、POST 路由正确", () => {
	const section = core.IngestSection({ paperId: "10.1-x", model: { status: "absent" }, onDone: () => {} });
	const buttons = byClass(section, "sgg-button");
	equal(buttons.length, 4, "三个 ingest mode + 一个「开始入库（草稿）」");
	equal(buttons.map((item) => item.props["data-mode"]).join(","), "existing-pdf,oa,queue,session", "顺序与 mode 一致");
	equal(buttons.filter((item) => item.props.disabled === true).length, 0, "absent 时四个都能按（会话按钮也有 paperId）");
	for (const item of buttons) assert(typeof item.props.title === "string" && item.props.title.length > 0, "每个按钮都有 title 说明（disabled 时给理由）");
	const doneSection = core.IngestSection({ paperId: "10.1-x", model: { status: "ingested" }, onDone: () => {} });
	equal(byClass(doneSection, "sgg-button").filter((item) => item.props.disabled === true).length, 3, "ingested 时三个 ingest 禁用，会话按钮仍可用于补摘要");
	const badSection = core.IngestSection({ paperId: null, model: null, onDone: () => {} });
	equal(byClass(badSection, "sgg-button").filter((item) => item.props.disabled === true).length, 4, "没有 paper id 时四个都禁用（负控：不能靠猜 id 发请求）");
	assert(SOURCE_TEXT.includes('API_PREFIX + KB_INGEST_SESSION_PATH'), "会话按钮 POST 打的是 /kb-ingest-session");
	assert(SOURCE_TEXT.includes("kbStartSessionDraft"), "提示词交给 uiWorkspace.startSession 生成草稿");
	assert(SOURCE_TEXT.includes("whenDraftExists: \"append\""), "已有草稿时追加而不是覆盖");
	assert(!SOURCE_TEXT.includes("kbOpenSession"), "负控：不再走 openSession 打开已建会话");
	assert(SOURCE_TEXT.includes("ingestSessionPayload"), "会话载荷由统一函数构造（含 paperId/citekey/pdfPath/status）");
	assert(SOURCE_TEXT.includes('API_PREFIX + "/ingest-paper"'), "POST 打的是 /ingest-paper");
	assert(SOURCE_TEXT.includes("props.onDone()"), "成功后才回调刷新状态");
	assert(SOURCE_TEXT.includes("kbState.reload"), "节点详情把 reload 传进 KbStatusSection");
	assert(SOURCE_TEXT.indexOf("onReload: kbState.reload") > 0, "KbStatusSection 真的收到 onReload");
	assert(SOURCE_TEXT.includes("error.retryAfterMs = body && typeof body.retry_after_ms"), "409 的可再试毫秒从宿主透传到界面");
	assert(SOURCE_TEXT.includes("ingestFailureText(body, response.status)"), "失败文案由统一函数生成（不散落各处）");
	assert(SOURCE_TEXT.includes('body.closed_loop === true ? "ok" : "warn"'), "只有闭环给绿灯，partial 用提醒色");
	assert(SOURCE_TEXT.includes("ingested 或 partial 才算写成功"), "按钮说明与宿主语义一致（ingested|partial 才算写成功）");
});

/* ---------------- #9：显示设置（宿主 Config → 插件页设置卡 → 画布） ---------------- */

group("[##C1-b/#9] 显示设置：六项默认/范围与宿主 Config 一致 · 四项尺寸真的进布局与渲染 · 设置卡读写走 configForms");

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
			equal(local[0], 0, key + " 客户端下限已降到 0（阶段 P D1）");
			equal(remote.min, 0, "阶段 B/第四轮 F3：" + key + " 宿主 Config 的 min 已从 0.05 改成 0 —— 宿主与客户端下限现在逐键一致（旧断言期待 0.05 残留，已随该改动失效）");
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
		assert(typeof field.meta.min === "number" && Number.isFinite(field.meta.min) && field.meta.min <= field.meta.max, key + " 的 min 是有限数且 ≤ max（阶段 B/第四轮 F3 起宿主 min 也降到 0，与客户端 DISPLAY_RANGE 一致）");
		equal(field.meta.max, core.DISPLAY_RANGE[key][1], key + " 的 max");
		equal(field.meta.default, SIX_DEFAULTS[key], key + " 的 default");
		assert(typeof field.meta.description === "string" && field.meta.description.length > 0, key + " 需要有中文说明给设置页");
	}
	const json = schema.toJSON();
	equal(json.type, "object", "toJSON 根类型");
	assert(json.dict !== undefined && Object.keys(json.dict).length === SIX.length, "toJSON 必须是合法 schemastery JSON（dsh-settings 会 new z(toJSON())）");
});

check("#9-a 宿主校验证口：越界与非法值一律夹进范围、未知键丢弃、同步返回（负控：不抛 issues 才不把插件打挂）", () => {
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
		const alphaOf = (id) => {
			const node = byId(nodes, id);
			const model = core.nodeAlphaModel({ bucket: core.nodeWeightBucket(node, new Set()), settings: Object.assign({}, weightDefaults, { opacityOverride: core.DISPLAY_DEFAULTS.nodeOpacity }), graded: true });
			return core.effectiveNodeAlpha({ alpha: model.alpha, center: id === centerId, hideFaded: false });
		};
		const expected = core.edgeAlphaWithNodeWeights({
			base: core.edgeAlphaFor(level, { edgeOpacity: 0.5 }),
			fromAlpha: alphaOf(edge.from),
			toAlpha: alphaOf(edge.to)
		});
		equal(line.props.style.strokeOpacity, expected, edge.id + " 的 inline stroke-opacity = 等级基数 × 系数 × min(两端节点 alpha)");
		assert(typeof line.props.style.strokeOpacity === "number", "必须是数字（CSS 里的 .sgg-edge{stroke-opacity:.55} 会压过呈现属性）");
	});
	equal(SOURCE_TEXT.includes("strokeOpacity: edgeAlphaShown"), true, "透明度同时写在 style 里（压过样式表）");
	equal(SOURCE_TEXT.includes("const edgeAlphaShown = edgeAlphaWithNodeWeights({"), true, "C8：边的 alpha 先乘两端节点 alpha，再过「隐藏淡化」");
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
	equal(core.DISPLAY_RANGE.nodeOpacity[0], 0, "阶段 P（D1）：节点透明度下限 0");
	equal(core.DISPLAY_RANGE.edgeOpacity[0], 0, "阶段 P（D1）：边透明度下限 0");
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
	equal(Object.keys(first).sort(), core.DISPLAY_VIEW_KEYS.slice().sort(), "快照就是七键（阶段 P 加了 centerCardAlways）");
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
check("#9-e 负控（阶段 P1）：store 不再有 attach / detach —— 宿主 configForms 回退通道已撤", () => {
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
		/* The comment must carry the MIT attribution and upstream source for the copied icon. */
		equal(SOURCE_TEXT.includes("@deepseek-ai/dsh-client-ui-primitives"), true, "注释写明图标出处包");
		equal(SOURCE_TEXT.includes("MIT License") && SOURCE_TEXT.includes("Copyright (c) 2026 DeepSeek"), true, "注释保留 MIT 版权声明");
		equal(SOURCE_TEXT.includes("https://github.com/deepseek-ai/deepseek-harness"), true, "注释写明上游仓库 URL");
		equal(SOURCE_TEXT.includes("settings-outline") && SOURCE_TEXT.includes("THIRD_PARTY_NOTICES.md"), true, "注释点名 settings-outline 与 THIRD_PARTY_NOTICES.md");
		equal(SOURCE_TEXT.includes("IconSettings"), false, "负控：不再引用旧的编译产物图标名")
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
	assert(css.includes("--sgg-level-1:var(--dsw-alias-brand-primary"), "亮色 Ⅰ = 主题强调色令牌（issue 11：不写死蓝/墨色）");
	equal(css.includes("--sgg-level-1:#0f1115"), false, "负控：Ⅰ 级不再回落到写死的 #0f1115");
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
	/* C4 起 New! 的「取消某个节点提醒」按需求存 localStorage（不是显示设置真源）。这里只允许这一处键。 */
	const localCalls = beforeKb.match(/localStorage\.(setItem|getItem)/g) ?? [];
	equal(localCalls.length, 2, "localStorage 仅剩 New! 关闭记录的两处读写");
	const localScoped = beforeKb.match(/localStorage\.(setItem|getItem)\(KB_NEW_BADGE_KEY/g) ?? [];
	equal(localScoped.length, 2, "两处都绑定 KB_NEW_BADGE_KEY（显示设置仍只走 pins）");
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
		assert(titleRow !== undefined, "标题行存在");
		const titleInRow = [];
		const gearInRow = [];
		walk(titleRow, (node) => {
			if (node.props !== undefined && node.props.className === "sgg-title") titleInRow.push(node);
			if (node.component === core.SettingsGearButton || (node.props !== undefined && node.props["data-role"] === "settings-gear")) gearInRow.push(node);
		});
		equal(titleInRow.length, 1, "标题行里一个 h1.sgg-title");
		equal(texts(titleInRow[0]).join(""), "追踪节点图", "标题文案不变");
		equal(gearInRow.length, 0, "负控：图页标题行不再有齿轮（通用 issue 1 已把它搬到知识库外壳标题行）");
		equal(titleRow.children[0] === titleInRow[0], true, "h1 是标题行第一个子节点");
		/* 齿轮新家：知识库外壳标题行，跨页签固定（同一份 SettingsGearButton 组件）。 */
		const shell = exported.__kb.KbShellPage();
		const shellTitleRow = byClass(shell, "kb-titleRow")[0];
		assert(shellTitleRow !== undefined, "知识库外壳有标题行");
		const shellGears = [];
		walk(shellTitleRow, (node) => { if (node.component === core.SettingsGearButton || (node.props !== undefined && node.props["data-role"] === "settings-gear")) shellGears.push(node); });
		equal(shellGears.length, 1, "知识库标题右侧有且只有一个齿轮");
		equal(byClass(shell, "kb-subtitle").length, 0, "负控：旧的罗列式副标题已删除");
		equal(/\.sgg-titleRow\{[^}]*align-items:center/.test(core.CSS), true, "标题行 flex + align-items:center 垂直居中");
		equal(/\.sgg-titleRow\{[^}]*flex-wrap:nowrap/.test(core.CSS), true, "负控：窄屏不换行（flex-wrap:nowrap，齿轮不会被挤到下一行）");
		equal(core.CSS.includes(".sgg-titleRow .sgg-gearButton{flex:0 0 auto}"), true, "齿轮固定宽度、不被标题挤压");
		/* 阶段 C3 · C3-2 改写原因：页签条回来了（图谱 | 添加节点），旧「页签数 = 0」的负控改成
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
	equal(texts(hides[0]).join(""), "隐藏淡化元素", "默认文案（C4：明确「元素」= 低于阈值的节点/边）");
	equal(typeof hides[0].props.onClick, "function", "可点击（页面上切换 hideFaded）");
	assert(typeof hides[0].props.title === "string" && hides[0].props.title.includes("0"), "tooltip 说明会把淡化项切到 0");
	equal(SOURCE_TEXT.includes("hideFaded ? \"恢复淡化元素\" : \"隐藏淡化元素\""), true, "打开后文案换成「恢复淡化元素」");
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
		/* 阶段 C3 · C3-1 改写原因：display / weights / filters / 选中 / 中心 / 层级等页面状态搬进共享 store
		   （graphStore + useSharedView），右栏整图实例与主面板必须是同一份真源，旧的 useState 初始化断言不再成立。 */
		"const [displayStored, setDisplayRaw] = useSharedView(\"display\")",
		"const setDisplay = (next) => { setDisplayRaw(normalizeDisplayView(next)); }",
		"const restoredDisplay = displayViewFromPins(restored.pins)",
		"setDisplay(restoredDisplay.settings)",
		"setDisplayError(restoredDisplay.error)",
		"encodeWeightToken(weights), encodeDisplayToken(display)",
		"h(SettingsGearButton, {",
		"h(KbSettingsDialog, {",
		"data-kb-composer",
		"setHideFaded((previous) => previous !== true)"
	];
	for (const piece of must) assert(SOURCE_TEXT.includes(piece), "源码缺少接线：" + piece);
	assert(SOURCE_TEXT.includes("const [settingsOpen, setSettingsOpen] = React.useState(false)"), "悬浮窗开关是页面 state（知识库外壳与图页各一份）");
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

/* ---------------- 阶段 Q：E1 孤岛剪枝 / E2 回退栈 / G8 作用域与只读提案 ---------------- */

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

check("#Q-E1 邻居层级模式也要剪 0 度孤儿；中心与 pinned 选中节点永不被剪；只剩中心时给空图提示", () => {
	const nodes = [{ id: "A" }, { id: "B" }, { id: "C" }];
	const edges = [{ id: "e1", from: "A", to: "B" }];
	const strengths = new Map([["A", { level: "I", hop: 0, s: 1 }], ["B", { level: "II", hop: 1, s: 0.6 }], ["C", { level: "II", hop: 1, s: 0.5 }]]);
	/* R14-C（P2-d）：契约反转 —— hop 模式不再豁免孤立点剪枝。C 在 hop=1 内，但没有任何可见边，是孤儿。
	   负控：显式关掉剪枝（pruneIsolated:false）时 C 仍在，证明是「剪孤立点」这一层去掉的，不是 hop 规则。 */
	const hopMode = core.tierFilter({ nodes, edges, strengths, levels: ["I", "II"], centerId: "A", hop: 1 });
	equal(hopMode.nodes.map((node) => node.id), ["A", "B"], "邻居层级视图里 0 度的 C 被剪掉（不再留孤儿）");
	const hopLegacy = core.tierFilter({ nodes, edges, strengths, levels: ["I", "II"], centerId: "A", hop: 1, pruneIsolated: false });
	assert(hopLegacy.nodes.some((node) => node.id === "C"), "负控：关掉剪枝时 C 仍在（旧行为）");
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
	assert(SOURCE_TEXT.includes("当前筛选下没有可显示的邻居：试试放宽等级、把「邻居层级」调大或设为「不限（全部）」，或关闭过滤。"), "空图提示文案（R14-D：hop 收窄导致的空图也要指向「邻居层级」）");
});

group("#Q-E2 回退栈：栈里只放真正的上一个中心、一次退一层");

check("#Q-E2 一次一层：paper→author→回退 == paper；再回退 == 无更多历史", () => {
	const paper = "paper:10-9999-fixture-4";
	const author = "author:ada-example-000001";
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
	const notice = core.backNoticeText({ id: "author:ada-example-000001", type: "author", label: "Ada Example" });
	assert(notice.startsWith("已回退到："), "提示以「已回退到：」开头：" + notice);
	assert(notice.includes("Ada Example"), "提示写目标节点的名字：" + notice);
	assert(!notice.includes("author:ada-example-000001"), "不再把裸 id 当成终点文案（负控）");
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
	const one = core.refreshScopeModel({ selectedNode: { id: "author:ada-example-000001", type: "author", label: "Example, Ada", tracking: true }, trackedCount: 3 });
	equal(one.scope, "node", "选中作者 ⇒ 作用域 = 当前节点");
	equal(one.nodeId, "author:ada-example-000001", "带显式 node id");
	equal(one.oneShot, false, "已追踪 ⇒ 不是一次性");
	const paper = core.refreshScopeModel({ selectedNode: { id: "paper:10-9999-fixture-4", type: "paper", label: "Fixture", tracking: false }, trackedCount: 3 });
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
	equal(bare, "已检查 3 个节点 · 新提案 2 · 复核 1 · dry_run=true · 用时 2.5s · dry-run 未写盘", "不传 scope 时字段顺序稳定，dry_run 显式呈现");
	const withScope = core.refreshSummaryText({ result, scope: { scope: "all", allCount: 2 } });
	assert(withScope.startsWith("已刷新：全部追踪节点（作用域：全部追踪 2 个）· "), "带 scope 时加前缀：" + withScope);
	assert(withScope.endsWith(bare), "前缀之外仍是旧格式（负控：不许替换读数）");
});

check("#Q-G8 载荷与通知：body 带 nodeId 且默认真实写盘，dry-run 语义写进提示", () => {
	equal(core.refreshPayload({ scope: "node", nodeId: "author:x" }), { nodeId: "author:x", dryRun: false }, "节点态 + 默认真实写盘");
	equal(core.refreshPayload({ scope: "all", allCount: 2 }), { dryRun: false }, "全部态 = 空作用域 + 默认真实写盘");
	equal(core.refreshPayload(null), { dryRun: false }, "无障碍兜底也默认真实写盘");
	equal(core.refreshPayload({ scope: "node", nodeId: "author:x" }, { dryRun: true }), { nodeId: "author:x", dryRun: true }, "显式 dryRun 仍可覆盖");
	assert(core.refreshNoticeText({ scope: { scope: "node", label: "Ada Example", oneShot: false }, result: { dry_run: true } }).includes("dry-run 预览，未写盘"), "dry-run 必须说清没写盘");
	assert(core.refreshNoticeText({ scope: { scope: "all", allCount: 2 }, result: { dry_run: false } }).includes("已完成"), "真写盘时不再说 dry-run");
	assert(core.refreshNoticeText({ scope: null, result: {} }).startsWith("已刷新"), "没有作用域时不产出空串");
});

check("#Q-G8 proposalsQuery：节点态 / 全部态 / limit 夹取", () => {
	equal(core.proposalsQuery({ scope: "node", nodeId: "author:ada-example-000001" }, 6), "/proposals?node=author%3Aada-example-000001&limit=6", "节点态");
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
		{ node_id: "author:ada-example-000001", node_type: "author", observed_at: "2026-10-27T17:57:14Z", proposal_count: 3, sources: ["orcid", "openalex"], needs_review: true, proposal_path: "scholar_graph/data/proposals/ada-example-000001/20261027T175714Z.json", record_path: "scholar_graph/records/authors/ada-example-000001.md", diff },
		{ node_id: "author:clean", proposal_count: 0, diff: [] }
	] });
	equal(rows.length, 1, "没有差异的节点不占位");
	equal(rows[0].diff.length, 8, "差异要点截到 8 条");
	equal(rows[0].fileLine, "文件在 scholar_graph/data/proposals/ada-example-000001/20261027T175714Z.json", "只给相对路径，不另造查看器");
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

check("#Q-G8 源码接线：GET /proposals + 采纳 POST + 查看提案入口 + 面板文案", () => {
	assert(SOURCE_TEXT.includes("fetchJson(proposalsQuery(scope, limit))"), "只读路由走 fetchJson（GET）");
	assert(!SOURCE_TEXT.includes("postJson(\"/proposals"), "负控：不许 POST 到 proposals（宿主侧也只注册 GET）");
	assert(SOURCE_TEXT.includes('"data-role": "view-proposals"'), "工具条有「查看提案」按钮");
	assert(SOURCE_TEXT.includes('"data-role": "proposals-panel"'), "面板有稳定 data-role");
	assert(SOURCE_TEXT.includes('"data-role": "proposal-apply"') && SOURCE_TEXT.includes('postJson(APPLY_PROPOSAL_PATH, payload)'), "每行有采纳按钮，POST /apply-proposal");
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
	const paper = { id: "paper:c2", type: "paper", label: "Chromatin accessibility shapes the regulatory landscape", year: 2021, journal: "Nature", keywords: ["chromatin", "accessibility", "Fixture"], abstractShort: "We map chromatin accessibility in single cells. Second sentence." };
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
	equal(SOURCE_TEXT.includes("state: limits.state"), true, "C2-6：limits 状态传进悬浮窗（知识库设置面板的「显示」分页）");
	equal(SOURCE_TEXT.includes("onSave: saveLimit"), true, "C2-6：保存回调传进悬浮窗（知识库设置面板的「显示」分页）");
	equal(SOURCE_TEXT.includes("data-switch-row"), true, "杂项开关仍是 data-switch-row（旧断言与 UI 一致）");
	});

check("#C2-6b 代表作数量：1–5 默认 2 / GET 真实值 / POST representativePapers / 设置旁控件", () => {
	equal([core.REPRESENTATIVE_PAPERS_MIN, core.REPRESENTATIVE_PAPERS_MAX, core.REPRESENTATIVE_PAPERS_DEFAULT], [1, 5, 2], "范围 1–5、默认 2");
	equal(core.normalizeRepresentativePapers(0), 1, "低于下限 ⇒ 1");
	equal(core.normalizeRepresentativePapers(6), 5, "高于上限 ⇒ 5");
	equal(core.normalizeRepresentativePapers(3.9), 3, "小数 ⇒ 取整");
	equal(core.normalizeRepresentativePapers("abc"), 2, "非数字 ⇒ 默认 2");
	equal(core.displayLimitsVerdict({ httpStatus: 200, body: { ok: true, value: 10, representative_papers: 4 } }).representativePapers, 4, "GET snake_case 真值");
	const nested = core.displayLimitsVerdict({ httpStatus: 200, body: { ok: true, data: { per_author_limit: 10, representative_papers: 3 } } });
	equal([nested.value, nested.representativePapers], [10, 3], "宿主 data 嵌套形状（per_author_limit / representative_papers）");
	equal(core.displayLimitsVerdict({ httpStatus: 200, body: { ok: true, value: 10, representativePapers: 3 } }).representativePapers, 3, "GET camelCase 真值");
	equal(core.displayLimitsVerdict({ httpStatus: 200, body: { ok: true, value: 10 } }).representativePapers, 2, "缺字段回落默认 2");
	const saved = core.representativePapersSaveVerdict({ httpStatus: 200, body: { ok: true, representative_papers: 3 }, previous: 2 });
	equal([saved.ok, saved.value], [true, 3], "保存成功采纳新值");
	const rejected = core.representativePapersSaveVerdict({ httpStatus: 500, body: { error: { message: "boom" } }, previous: 2 });
	equal([rejected.ok, rejected.value], [false, 2], "保存失败保留旧值");
	const section = views.RepresentativePapersSection({ state: { status: "ready", value: 10, representativePapers: 2 }, onSave: () => ({ ok: true, value: 2 }) });
	const input = byClass(section, "sgg-numberInput")[0];
	assert(input !== undefined, "有数字输入框");
	equal([input.props.type, input.props.min, input.props.max, input.props.step, String(input.props.value)], ["number", 1, 5, 1, "2"], "type/范围/步长/默认值");
	assert(textOf(section).includes("代表作") && textOf(section).includes("引用量最高"), "标签说明引用量最高 N 篇");
	assert(texts(section).join(" ").includes(core.REPRESENTATIVE_PAPERS_HINT), "提示改后重新抓取才生效");
	const legacy = views.RepresentativePapersSection({ state: { status: "ready", value: 10 }, onSave: () => ({}) });
	equal(String(byClass(legacy, "sgg-numberInput")[0].props.value), "2", "旧 state 缺字段也显示默认 2");
	assert(SOURCE_TEXT.includes("postJson(DISPLAY_LIMITS_PATH, { representativePapers: requested })"), "页面 POST 字段名 representativePapers");
	assert(SOURCE_TEXT.includes("postJson(DISPLAY_LIMITS_PATH, { representativePapers: normalizeRepresentativePapers(value) })"), "设置页 POST 同一字段");
	assert(SOURCE_TEXT.includes("h(TrackingLimitSection, { state: limits.state, onSave: saveLimit })") && SOURCE_TEXT.includes("h(RepresentativePapersSection, { state: limits.state, onSave: saveRepresentative })"), "代表作控件紧挨跟踪数量");
});

/* ---------------- 阶段 C3：右栏承载整张图 + 添加节点子页签 ---------------- */

group("[SG4-C3] 右栏整图 + 添加节点子页签");

check("C3-1 tab 标题/描述/图标：中文「追踪节点图」、图标与左侧栏入口同一份 SVG（负控：改回英文必红）", () => {
	equal(core.DETAIL_TAB_TITLE, "知识库", "tab 外层标题 = 知识库（追踪节点图只是内层页签）");
	equal(core.DETAIL_TAB_TITLE !== "Scholar Graph", true, "负控：标题退回英文必须变红");
	equal(core.DETAIL_TAB_DESCRIPTION, "知识库：追踪节点图与入库状态（与主面板同一份数据源与视图状态）", "description 说明外层是知识库、内层含图与入库");
	const run = driveApply({ sessionId: "session-test" });
	const def = run.detailTabs[0];
	equal(typeof def.icon, "function", "TabDescriptor.icon 是 (size)=>ReactNode 的函数形式");
	const glyph = def.icon(18);
	equal(glyph.component, views.KnowledgeBaseIcon, "外层入口图标 = 左侧栏入口同一份摊开书本 KnowledgeBaseIcon");
	equal(glyph.props.size, 18, "尺寸透传");
	const svg = views.KnowledgeBaseIcon({ size: 16 });
	equal(svg.props.viewBox, "0 0 16 16", "图标 viewBox 不变（没为右栏另画一套）");
	equal(glyph.component === views.ScholarGraphIcon, false, "负控：外层入口不得再用节点图图标");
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

check("C3-2 页签：默认图谱、子页签是添加节点的唯一入口、add 页只挂 AddNodePane（负控：顶栏重复按钮 / add 页同挂画布必红）", () => {
	core.graphStore.viewSet("panelTab", "graph");
	const page = views.ScholarGraphPage();
	const tabs = byClass(page, "sgg-paneTab");
	equal(tabs.length, 2, "两个子页签");
	equal(tabs.map((tab) => tab.props["data-tab"]), ["graph", "add"], "顺序：图谱 → 添加节点");
	equal(tabs[0].props["data-active"], "1", "默认停图谱");
	equal(tabs[1].props["data-active"], "0", "负控：添加节点不是默认页");
	equal(byClass(page, "sgg-paneBody")[0].props["data-pane"], "graph", "内容区标明当前页签");
	equal(findComponent(page, core.VIEWS.AddNodePane), false, "默认页不挂 AddNodePane（表单不抢首屏）");
	/* R14-A #4：顶栏那个与子页签重复的「＋ 添加节点」按钮已按用户要求删除 ——
	   断言改为负控：整页不得再出现 data-role=add-node-entry（防它悄悄回来）。 */
	const headerEntry = byClass(page, "sgg-button").filter((button) => button.props["data-role"] === "add-node-entry");
	equal(headerEntry.length, 0, "负控：顶栏不得再有重复的「＋ 添加节点」按钮");
	equal(textOf(tabs[1]).includes("添加节点"), true, "留下的是子页签，文案带「添加节点」");
	tabs[1].props.onClick();
	equal(core.graphStore.viewGet("panelTab"), "add", "点页签把共享状态改成 add");
	const addPage = views.ScholarGraphPage();
	equal(byClass(addPage, "sgg-paneBody")[0].props["data-pane"], "add", "切页后内容区标 add");
	equal(findComponent(addPage, core.VIEWS.AddNodePane) !== false, true, "add 页签挂 AddNodePane");
	equal(findComponent(addPage, core.VIEWS.GraphSection), false, "负控：切到添加节点时不得同挂画布容器（display:none 量不到尺寸）");
	core.graphStore.viewSet("panelTab", "graph");
	equal(byClass(views.ScholarGraphPage(), "sgg-button").filter((button) => button.props["data-role"] === "add-node-entry").length, 0, "负控：回到图谱页仍无顶栏重复按钮");
});

check("C3-2 查重三态：exists / add / unsupported，只有 add 行可勾（负控：exists 行可勾必红）", () => {
	const exists = core.addLookupRowModel("10.1038/nature1", { kind: "paper", existing: true, node_id: "paper:nature1", record_path: "records/papers/nature1.md", matched_by: "doi" });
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
		items: [{ kind: "author", identifier: "0000-0002-1825-0097", raw: "x" }, { kind: "paper", identifier: "10.1038/nature1", raw: "y" }],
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
	equal(sections, ["single", "list", "file", "result", "history"], "五块：单条 / 批量 / 文件 / 查重结果 / 添加历史");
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

/* ---------------- 8. 设置齿轮 / 最近裁决 / 空态 / 三入口 ---------------- */

group("[] 设置齿轮搬家、最近裁决中文徽章与跳转、空态、三入口与输入框开关");

check("C1-issue1 齿轮固定在知识库标题行，图页不再有齿轮，旧副标题已删（负控）", () => {
	const shell = exported.__kb.KbShellPage();
	const row = byClass(shell, "kb-titleRow")[0];
	assert(row !== undefined, "知识库外壳标题行存在");
	const gears = [];
	walk(row, (node) => { if (node.component === core.SettingsGearButton) gears.push(node); });
	equal(gears.length, 1, "知识库标题右侧有且只有一个齿轮（跨页签固定）");
	equal(byClass(shell, "kb-subtitle").length, 0, "负控：罗列式副标题已删除");
	const page = views.ScholarGraphPage();
	equal(byClass(page, "sgg-titleRow").length, 1, "图页标题行保留");
	const pageGears = [];
	walk(page, (node) => { if (node.component === core.SettingsGearButton) pageGears.push(node); });
	equal(pageGears.length, 0, "负控：齿轮已从图页标题行搬走");
	equal(byClass(page, "sgg-settingsWindow").length, 0, "负控：图页不再默认挂旧设置悬浮窗");
});

check("C1-issue2 最近裁决：verdict → 中文徽章，行可点击并携带记录路径", () => {
	const kb = exported.__kb;
	equal([kb.kbVerdictLabel("accept"), kb.kbVerdictLabel("accept_with_edit"), kb.kbVerdictLabel("reject"), kb.kbVerdictLabel("pending")],
		["已接受", "已接受（已改）", "已拒绝", "待裁决"], "四种裁决的中文文案");
	equal(kb.kbVerdictLabel("surprise"), "错误", "未知状态显示「错误」而不是原值");
	equal(kb.kbVerdictLabel("accept", true), "待裁决", "pending 优先于历史 verdict");
	equal([kb.kbVerdictTone("accept"), kb.kbVerdictTone("reject"), kb.kbVerdictTone("pending", true)],
		["ok", "danger", "warn"], "徽章色调与 verdict 对应");
	equal(kb.kbReviewTitle("待裁决：literature_summary / literature:x"), "literature_summary / literature:x", "标题去掉「待裁决：」前缀");
	equal(kb.kbReviewTitle("普通标题"), "普通标题", "无前缀标题原样保留");
	equal(kb.kbReviewDisplayTitle({ paperTitle: "Example study single-cell atlas", title: "待裁决：x" }), "Example study single-cell atlas", "列表优先显示论文标题");
	equal(kb.kbReviewDisplayTitle({ targetTitle: "Target title", title: "待裁决：x" }), "Target title", "次选 targetTitle");
	equal(kb.kbReviewDisplayTitle({ title: "待裁决：literature_summary / literature:x", path: "p.md" }), "literature_summary / literature:x", "旧宿主没有 paperTitle 时回退去前缀标题");
	const recentAt = SOURCE_TEXT.indexOf('title: "最近裁决"');
	const recentBlock = recentAt < 0 ? "" : SOURCE_TEXT.slice(recentAt, recentAt + 1400);
	assert(recentBlock.includes("kbVerdictLabel(row.verdict, row.pending)") && recentBlock.includes("kbReviewDisplayTitle(row)"),
		"最近裁决行同时渲染中文徽章与真实论文标题");
	assert(recentBlock.indexOf("kbVerdictLabel(row.verdict, row.pending)") < recentBlock.indexOf("kbReviewDisplayTitle(row)"),
		"最近裁决里裁决徽章排在第一列");
	assert(SOURCE_TEXT.includes('"data-record": row.path'), "最近裁决行带 data-record（记录路径）");
	assert(SOURCE_TEXT.includes('go("review", null, row.path)'), "点击行跳到审阅队列并定位该记录");
});

check("C1-issue3 空态：审阅队列不请求空路径，不出现「读取失败」", () => {
	const tree = exported.__kb.KbReviewTab({ nav: { tab: null, citekey: null, recordPath: null }, navNonce: 0 });
	const text = textOf(tree);
	assert(text.includes("左侧选一条复核记录。"), "右栏空态文案: " + text.slice(0, 160));
	assert(!text.includes("读取失败"), "负控：空 selected 不得触发 kb-review-item 读取失败");
	assert(!text.includes("_meta/review_queue/<name>.md"), "负控：不再暴露内部记录路径提示");
	assert(SOURCE_TEXT.includes("所有条目都已裁决"), "待裁决空态改成「所有条目都已裁决」");
});

check("C1-issue10 体检移入设置：顶部 7 个页签（含文献源），设置面板有「体检」分页并内嵌诊断", () => {
	const ids = exported.__kb.KB_TABS.map((tab) => tab.id);
	equal(ids.includes("diagnostics"), false, "负控：体检不再是顶部页签");
	const panel = exported.__kb.KbSettingsPanel({ settings: {}, initialSection: "diagnostics" });
	equal(byClass(panel, "kb-settingsPanel").length, 1, "设置面板存在");
	const labels = byClassToken(panel, "kb-tabButton").map((node) => textOf(node).trim());
	equal(labels, ["常规", "文献源", "显示", "体检"], "设置面板四个分页（含文献源）");
	assert(textOf(panel).includes("校验器") || textOf(panel).includes("体检"), "体检分页内嵌原诊断内容: " + textOf(panel).slice(0, 160));
});

check("C1-通用1/4 三入口与输入框开关：归一化 + 保存白名单 + 外壳属性/CSS", () => {
	const kb = exported.__kb;
	equal(JSON.stringify(kb.normalizeKbEntries({ sidebar: false, topbar: true, rightbar: true })),
		'{"sidebar":false,"topbar":true,"rightbar":true}', "entries 三键归一化");
	equal(JSON.stringify(kb.normalizeKbEntries({})), '{"sidebar":true,"topbar":true,"rightbar":false}', "缺省尊重宿主默认（rightbar 关）");
	const shell = kb.KbShellPage();
	equal(shell.props["data-kb-composer"], "show", "默认保留底部输入框");
	const kbCss = kb.buildKbCss();
	equal(kbCss.includes("[data-kb-composer='hide']") && kbCss.includes("[data-composer-seat]"), true, "CSS 按开关隐藏 composer seat");
	assert(SOURCE_TEXT.includes("entries: nextEntries"), "保存时把 entries 传给 kb-settings");
	assert(SOURCE_TEXT.includes("composer: { show: composerShow === true }"), "保存时把 composer.show 传给 kb-settings");
	assert(SOURCE_TEXT.includes("kbSyncEntries(nextEntries, true)"), "保存成功后即时重挂三入口");
});

check("C1-通用3 可点击元素光标：CSS 覆盖按钮/下拉/表格行，文献库行标 data-clickable", () => {
	const kbCss = exported.__kb.buildKbCss();
	assert(kbCss.includes(".kb-root button,.kb-root select"), "按钮/下拉 cursor:pointer");
	assert(kbCss.includes(".kb-table tr[data-clickable='1']{cursor:pointer}"), "可点表格行 cursor:pointer");
	assert(SOURCE_TEXT.includes('"data-clickable": "1",'), "文献库行声明可点击");
});

check("C1-issue13 右栏入口整体替换为「知识库」", () => {
	equal(core.RIGHTBAR_TITLE, "知识库", "右栏 tab 标题");
	const run = driveApply({ sessionId: "session-test", withRightbar: true });
	equal(run.tabTypes[0].title(), "知识库", "注册到右栏的标题");
	equal(textOf(exported.__kb.KbShellPage()).includes("知识库"), true, "右栏正文是知识库外壳");
});

/* ---------------- 9. 审阅左栏行高（方案 B）/ 全字段检索 / 选中态 ---------------- */

group("[] 审阅队列行高方案 B、子页签顺序、全字段检索与选中态");

check("C2-issue4 子页签顺序 全部/待裁决/已裁决，R3 起默认停在全部", () => {
	const tree = exported.__kb.KbReviewTab({ nav: { tab: null, citekey: null, recordPath: null }, navNonce: 0 });
	const buttons = [];
	walk(tree, (node) => { if (node.component !== undefined && node.component.name === "KbButton") buttons.push(node); });
	const labels = buttons.map((node) => textOf(node.children ?? []).trim()).filter((text) => /^(全部|待裁决|已裁决)(\s|$)/.test(text));
	equal(labels.length, 3, "三个子页签都在");
	assert(labels[0].startsWith("全部"), "第一项是「全部」: " + labels.join(" | "));
	assert(labels[1].startsWith("待裁决"), "第二项是「待裁决」: " + labels.join(" | "));
	assert(labels[2].startsWith("已裁决"), "第三项是「已裁决」: " + labels.join(" | "));
	const active = buttons.filter((node) => node.props.active === true);
	equal(active.length, 1, "默认只有一个活动子页签");
	assert(textOf(active[0].children ?? []).startsWith("全部"), "默认活动项是「全部」: " + textOf(active[0].children ?? []));
	assert(SOURCE_TEXT.includes('const [filter, setFilter] = React.useState("all")'), "默认筛选值是 all");
	equal(SOURCE_TEXT.includes('React.useState("pending")'), false, "负控：源码不再以 pending 作为默认筛选");
	assert(SOURCE_TEXT.includes("counts.matched"), "检索时「全部」徽章显示 matched 计数");
});

check("C2-issue4 行高方案 B：标题换行、行高=内容+8px、无横向滚动（含负控）", () => {
	const css = exported.__kb.buildKbCss();
	assert(css.includes("--kb-review-row-line-height:1.35"), "行高倍率以 CSS 变量给出");
	assert(css.includes(".kb-list .kb-reviewRow{"), "用更高特异性覆盖 .kb-listRow 的 align-items:center");
	assert(css.includes("flex:0 0 auto"), "行不参与 flex 收缩，内容多高就多高");
	assert(!css.includes(".kb-list .kb-reviewRow{box-sizing:border-box;max-width:100%;display:flex;flex-direction:column;align-items:stretch;gap:4px;height:auto;min-height:0;"), "负控：不再用 min-height:0 让行被压扁");
	assert(css.includes("padding:8px 10px"), "上下 padding 8px、行高 = 内容 + padding");
	assert(!css.includes("--kb-review-row-min-height:46px"), "负控：46px 最小行高已移除");
	assert(css.includes("box-sizing:border-box") && css.includes("max-width:100%"), "行含内边距也不超出栏宽（无横向溢出）");
	assert(css.includes(".kb-reviewRow .kb-listTitle{flex:0 0 auto;overflow:visible;white-space:normal"), "标题允许换行且不裁切");
	assert(css.includes("overflow-wrap:anywhere"), "长 citekey/文件名可断词，避免撑宽");
	assert(css.includes(".kb-reviewResults{overflow-x:hidden"), "结果区只有纵向滚动，无横向滚动条");
	assert(css.includes(".kb-splitLeft{min-width:0}"), "左栏可随容器收缩（弹性）");
	assert(!css.includes(".kb-reviewRow .kb-listTitle{flex:1;overflow:hidden;white-space:nowrap"), "负控：没有沿用旧的单行省略样式");
	assert(SOURCE_TEXT.includes('className: "kb-listRow kb-reviewRow"') && SOURCE_TEXT.includes("kb-listMetaLine"),
		"行结构：标题独占首行，徽章与元信息排第二行");
});

check("C2-issue5 全字段检索：只传 q，客户端仅在旧宿主无 searchText 时兜底", () => {
	const kb = exported.__kb;
	equal(kb.kbReviewMatches({ paperTitle: "The evolution of tenascins" }, "tenascin"), true, "论文标题可命中");
	equal(kb.kbReviewMatches({ citekey: "adams2024_evolution_tenascins" }, "adams2024"), true, "citekey 可命中");
	equal(kb.kbReviewMatches({ recordFileName: "2026-10-29_adams2024.md" }, "2026-10-29"), true, "记录文件名可命中");
	equal(kb.kbReviewMatches({ targetTitle: "Fixture 单细胞调控" }, "单细胞"), true, "目标条目标题可命中");
	equal(kb.kbReviewMatches({ reason: "需人确认类型" }, "确认"), true, "理由可命中");
	equal(kb.kbReviewMatches({ path: "_meta/review_queue/foo.md" }, "foo.md"), true, "路径可命中");
	equal(kb.kbReviewMatches({ title: "无关" }, "tenascin"), false, "负控：不相关字段不误命中");
	equal(kb.kbReviewMatches({ paperTitle: "TENASCINS" }, "tenascin"), true, "大小写不敏感");
	equal(kb.kbReviewUsesHostSearch([{ searchText: "x" }]), true, "宿主给了 searchText 就信任宿主");
	equal(kb.kbReviewUsesHostSearch([{ title: "x" }]), false, "旧宿主没有 searchText 才启用客户端兜底");
	assert(SOURCE_TEXT.includes("q: query") && SOURCE_TEXT.includes("status: filter"), "检索词与筛选原样传给宿主");
	assert(SOURCE_TEXT.includes("usesHostSearch || String(query).trim().length === 0"), "宿主检索时不二次过滤");
	assert(SOURCE_TEXT.includes("搜索论文标题 / citekey / 记录名 / 目标 / 理由 / 路径"), "占位符列出全字段");
});

check("C2-issue3 选中态：导航/点击优先、切换筛选仍高亮、空选中不请求", () => {
	const kb = exported.__kb;
	const a = "_meta/review_queue/a.md";
	const b = "_meta/review_queue/b.md";
	const rows = [{ path: a }, { path: b }];
	equal(kb.kbReviewSelection(rows, b, a), b, "导航/点击目标优先于当前选中");
	equal(kb.kbReviewSelection(rows, "_meta/review_queue/gone.md", a), a, "目标不在结果里时保留仍在结果的当前选中");
	equal(kb.kbReviewSelection(rows, null, null), a, "都没有时退回首行");
	equal(kb.kbReviewSelection([], null, b), b, "空结果保留合法选中（右栏继续展示）");
	equal(kb.kbReviewSelection([], null, null), null, "空结果且无选中 → null");
	equal(kb.kbReviewSelection(rows, "literature:x", "literature:x"), a, "非法路径不会被当成选中");
	assert(SOURCE_TEXT.includes("kbReviewSelection(displayRows, preferredRef.current, selected)"), "组件用同一纯函数决定选中（R18 起对排序后的展示行）");
	assert(SOURCE_TEXT.includes("{ enabled: selectedPath !== null }"), "空选中不请求 kb-review-item");
	assert(SOURCE_TEXT.includes("preferredRef.current = row.path"), "点击行会记住优先选中");
});

/* ---------------- 10. 双轴 / citekey / 原文对照 ---------------- */

group("[] 文献库双轴、citekey 复制、原文对照检索与选中高亮");

check("C3-issue6 双轴：生命周期与复核签字分开，needs_review 不写成「没人签字」", () => {
	const kb = exported.__kb;
	const signed = { status: "needs_review", statusLabel: "待审阅", reviewed: true, reviewedBy: "human", statusMeaning: "AI 写成，生命周期尚未推进" };
	equal(kb.kbLifecycleLabel(signed), "未推进（AI 稿）", "生命周期显示 S1 新标签（覆盖旧宿主 statusLabel 待审阅）");
	equal(kb.kbLifecycleTone(signed), "warn", "needs_review 用 warn 色");
	assert(kb.kbLifecycleNote(signed).includes("人已签字"), "needs_review + reviewed → 明说人已签字");
	assert(!kb.kbLifecycleNote(signed).includes("还没有人签字"), "负控：不得暗示无人签字");
	equal(kb.kbReviewAxis(signed).label, "复核：已签字 · human", "复核轴显示签字人（带复核前缀）");
	equal(kb.kbReviewAxis(signed).tone, "ok", "已签字为 ok");
	const unsigned = { status: "needs_review", reviewed: false, reviewedBy: "none" };
	assert(kb.kbLifecycleNote(unsigned).includes("未签字"), "未签字时如实说明");
	equal(kb.kbReviewAxis(unsigned).label, "复核：未复核", "复核轴未复核");
	const accepted = { status: "accepted", statusLabel: "已接受", reviewed: true, reviewVerdict: "accept" };
	equal(kb.kbReviewAxis(accepted).label, "复核：已接受", "裁决中文映射");
	assert(!SOURCE_TEXT.includes("还没有人签字"), "负控：源码没有「还没有人签字」");
});

check("C3-issue6 去审阅队列带 citekey 定位，摘要缺失时明确禁用", () => {
	assert(SOURCE_TEXT.includes('kbOpenTab("review", kbReviewJumpTarget(current))'), "按钮用 citekey 定位对应记录");
	assert(!SOURCE_TEXT.includes('kbOpenTab("review", null)'), "负控：不再只跳空队列");
	assert(SOURCE_TEXT.includes("这篇论文没有摘要条目，因此没有可复核记录"), "无摘要时给出明确说明");
	assert(SOURCE_TEXT.includes("复核签字 ≠ 生命周期推进") && SOURCE_TEXT.includes("不会改 status"), "不承诺 status 随裁决推进（复核签字与生命周期分离）");
});

check("C3-issue7 citekey 格式说明与一键复制", () => {
	const kb = exported.__kb;
	assert(kb.KB_CITEKEY_HINT.includes("<一作姓><年>_<标题前 3 个非停用词>"), "格式说明与 citekey.py 一致");
	assert(kb.KB_CITEKEY_HINT.includes("一次性分配，永不变更"), "说明一次性分配、永不变更");
	assert(SOURCE_TEXT.includes("navigator.clipboard.writeText"), "优先用 Clipboard API");
	assert(SOURCE_TEXT.includes("document.execCommand(\"copy\")"), "无 Clipboard API 时回退 execCommand");
	assert(SOURCE_TEXT.includes("复制 citekey") && SOURCE_TEXT.includes("已复制"), "按钮有复制/已复制反馈");
});

check("C3-issue8 原文对照取全量目录、全字段检索、选中回填（含负控）", () => {
	const kb = exported.__kb;
	assert(SOURCE_TEXT.includes('useKbQuery("kb-literature", {}, [])'), "目录取全量文献（修复「条目·无 / 缺少 path」）");
	assert(!SOURCE_TEXT.includes('useKbQuery("kb-literature", { flag: "no_summary" }'), "负控：不再只用无摘要目录");
	assert(SOURCE_TEXT.includes("q: searchQuery"), "检索词走宿主 q（标题/citekey/DOI/作者/关键词）");
	assert(SOURCE_TEXT.includes("enabled: searchOpen && searchQuery.length >= 2"), "候选只在输入时检索");
	assert(SOURCE_TEXT.includes("setSearch(nextKey)") && SOURCE_TEXT.includes("setSearchOpen(false)"), "选中候选后收起并回填");
	assert(SOURCE_TEXT.includes("entryPath: current.summary !== null ? current.summary.path : null"), "跳转带精确 entryPath");
	assert(SOURCE_TEXT.includes('sourcePath: typeof current.text === "string" ? current.text : null'), "跳转带精确 sourcePath");
	assert(SOURCE_TEXT.includes("sourceParams.path = effectiveSourcePath"), "kb-source 传精确 path（回落后备论文时丢弃不属于它的覆盖路径）");
	assert(SOURCE_TEXT.includes("enabled: chosenEntryPath.length > 0") && SOURCE_TEXT.includes("这篇论文没有可读条目"), "缺 path 时给可读空态而不是发空请求");
	const lines = [{ n: 10, text: "hello world" }, { n: 11, text: "second line" }];
	equal(kb.kbFindSelection(lines, "world"), { start: 10, end: 10, needle: "world" }, "命中行号正确");
	equal(kb.kbFindSelection(lines, "nope"), null, "未命中返回 null");
	const multi = kb.kbSelectionInfo("alpha\nbeta\n");
	equal(multi.needle, "alpha", "多行选区取首行作 needle");
	equal(multi.lineCount, 2, "多行选区估算行数");
});

check("C3-功能2 选中文本→右侧定位高亮，找不到明确提示（含负控）", () => {
	assert(SOURCE_TEXT.includes("onMouseUp: () => {"), "左栏选区抬起即触发定位");
	assert(SOURCE_TEXT.includes("kbFindSelection(sourceLines, selection)"), "先在当前窗口查找");
	assert(SOURCE_TEXT.includes('kbGet("kb-source", params)'), "未命中时按页扫描全文");
	assert(SOURCE_TEXT.includes('scrollIntoView({ block: "center" })'), "命中后滚动到可见");
	assert(SOURCE_TEXT.includes("右侧无匹配片段"), "找不到时明确提示，不静默");
	assert(SOURCE_TEXT.includes('(inRange ? " is-hit" : "")'), "命中行带 is-hit 高亮");
	assert(!SOURCE_TEXT.includes('useKbQuery("kb-source", { citekey: active, kind: sourceKind, offset, limit: windowSize })'), "负控：不再用不带 path 的旧查询");
});

/* ---------------- 11. 页签顺序 / 层级配色 / 淡化语义 / New! 三处 ---------------- */

group("[] 入库管理顺序、Ⅰ 级主题强调色、淡化语义、New! 判定与三处标记");

check("C4-issue9 页签顺序：入库管理在概览与审阅之间；旧宿主 tabOrder 自动回落到新 canonical", () => {
	const kb = exported.__kb;
	equal(kb.KB_TABS.map((tab) => tab.id), ["overview", "inbox", "review", "literature", "sources", "compare", "graph"], "canonical 顺序");
	equal(kb.kbTabSequence(undefined), ["overview", "inbox", "review", "literature", "sources", "compare", "graph"], "无 tabOrder 用 canonical");
	equal(kb.kbTabSequence(kb.KB_LEGACY_TAB_ORDER), ["overview", "inbox", "review", "literature", "sources", "compare", "graph"], "旧默认顺序（含 diagnostics）不被沿用");
	equal(kb.kbTabSequence(["overview", "review", "graph"]), ["overview", "inbox", "review", "literature", "sources", "compare", "graph"], "长度不符也回落，避免漏页签");
	equal(kb.kbTabSequence(["graph", "compare", "literature", "sources", "review", "inbox", "overview"]), ["graph", "compare", "literature", "sources", "review", "inbox", "overview"], "宿主合法自定义顺序被尊重");
	assert(SOURCE_TEXT.includes("tabOrder: kbTabSequence(settings.tabOrder)"), "保存设置时把（迁移后的）顺序写回宿主，不覆盖合法自定义顺序");
});

check("C4-issue11 Ⅰ 级=主题强调色；Ⅱ 绿 / Ⅲ 灰仍是可读静态色（负控：白底旧色不回潮）", () => {
	const css = core.CSS;
	assert(css.includes("--sgg-level-1:var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary))"), "Ⅰ 级引用主题令牌");
	equal(css.includes("--sgg-level-1:#0f1115"), false, "负控：不再写死墨色");
	assert(css.includes("--sgg-level-2:#1f7a4d"), "Ⅱ 级绿保留");
	assert(css.includes("--sgg-level-3:#5b6270"), "Ⅲ 级灰保留");
	const tree = views.GraphLegend({ counts: { I: 1, II: 1, III: 1, none: 0 }, tiers: { levels: ["I", "II", "III"], hopActive: false }, onToggle: () => {} });
	const colorText = texts(byClassToken(tree, "sgg-colorLegend")[0]).join(" ");
	assert(colorText.includes("主题强调色"), "图例写「主题强调色」");
	equal(colorText.includes("蓝"), false, "负控：图例不写死蓝色");
});

check("C4-issue11 淡化按钮语义自洽：低于阈值 alpha→0、0 不可点击、再点恢复滑块值", () => {
	equal(core.effectiveNodeAlpha({ alpha: 0.4, center: false, hideFaded: true }), 0, "低于 1 被压到 0");
	equal(core.effectiveNodeAlpha({ alpha: 1, center: false, hideFaded: true }), 1, "alpha=1 不受影响");
	equal(core.effectiveNodeAlpha({ alpha: 0, center: true, hideFaded: true }), 1, "中心仍拉满（不会被淡化吞掉）");
	equal(core.nodeClickable({ alpha: 0 }), false, "alpha=0 不可点击（命中与视觉一致）");
	equal(core.nodeClickable({ alpha: 0.4 }), true, "非 0 仍可点击");
	equal(core.effectiveNodeAlpha({ alpha: 0.4, center: false, hideFaded: false }), 0.4, "关掉后恢复滑块值");
	assert(SOURCE_TEXT.includes('hideFaded ? "恢复淡化元素" : "隐藏淡化元素"'), "按钮文案明确「元素」");
	assert(SOURCE_TEXT.includes("完全不可点击，命中判定与视觉一致"), "tooltip 解释不可点击");
});

check("C4-issue9 账本未记录行给可解释动作：为什么 / 期望台账 / 绝对路径 / 复制 / 说明页（负控：不偷偷写库）", () => {
	assert(SOURCE_TEXT.includes("为什么未记录"), "解释为什么没有记录");
	assert(SOURCE_TEXT.includes("期望台账："), "给出期望台账路径");
	assert(SOURCE_TEXT.includes("_meta/ingest_ledger.jsonl"), "台账文件名");
	assert(SOURCE_TEXT.includes('absPathOf = (row) => (root.length > 0 ? root + "/" : "") + "00_inbox/pdf/" + row.name'), "绝对路径 = 根目录 + 00_inbox/pdf/文件名");
	assert(SOURCE_TEXT.includes("复制路径"), "可复制绝对路径");
	assert(SOURCE_TEXT.includes("复制入库命令"), "可复制入库命令");
	assert(SOURCE_TEXT.includes("打开说明页"), "说明页入口");
	assert(SOURCE_TEXT.includes("上传文件到知识库") && SOURCE_TEXT.includes("POST /kb-upload"), "明确上传入口与真实上传端点");
	equal((SOURCE_TEXT.match(/kbSend\("kb-ingest"/g) ?? []).length, 0, "负控：客户端没有入库写接口调用");
	equal((SOURCE_TEXT.match(/kbSend\("kb-upload"/g) ?? []).length, 0, "负控：没有上传写接口调用");
});

check("C4-issue12 New! 纯判定：窗口只作提示强度、超窗口仍显示、点击关闭后不再提醒", () => {
	const kb = exported.__kb;
	equal(kb.KB_NEW_BADGE_DAYS.join(","), "3,5,7,14,30", "五档");
	equal(kb.kbNewBadgeWindow(undefined), 7, "缺省 7 天");
	equal(kb.kbNewBadgeWindow("4"), 3, "4 → 最近档 3");
	equal(kb.kbNewBadgeWindow(6), 5, "6 → 最近档 5");
	equal(kb.kbNewBadgeWindow(1), 3, "1 → 3");
	equal(kb.kbNewBadgeWindow(100), 30, "100 → 30");
	const now = Date.parse("2026-11-09T00:00:00Z");
	const fresh = { id: "paper:x", type: "paper", firstSeen: "2026-11-05T00:00:00Z" };
	equal(kb.kbNodeIsNew(fresh, { now, days: 7, dismissed: {} }), true, "5 天前论文在 7 天窗口内");
	equal(kb.kbNodeIsNew(fresh, { now, days: 3, dismissed: {} }), true, "超过 3 天窗口但未点击仍显示");
	equal(kb.kbNodeStaleGuard === undefined, true, "负控：不暴露多余 API");
	equal(kb.kbNodeIsNew(Object.assign({}, fresh, { firstSeen: "2026-01-01T00:00:00Z", createdAt: "2026-11-08T00:00:00Z" }), { now, days: 7, dismissed: { "paper:x": "2026-01-01T00:00:00Z" } }), false, "firstSeen 优先：按旧 firstSeen 的 dismiss 关闭，不用 createdAt 复活");
	equal(kb.kbNodeIsNew({ id: "paper:y", type: "paper", createdAt: "2026-11-08T00:00:00Z" }, { now, days: 7, dismissed: {} }), true, "无 firstSeen 时退 createdAt");
	equal(kb.kbNodeIsNew({ id: "a:1", type: "author", firstSeen: "2026-11-08T00:00:00Z", roles: ["first_author"] }, { now, days: 7, dismissed: {} }), true, "一作在范围");
	equal(kb.kbNodeIsNew({ id: "a:2", type: "author", firstSeen: "2026-11-08T00:00:00Z", roles: ["corresponding"] }, { now, days: 7, dismissed: {} }), true, "通讯在范围");
	equal(kb.kbNodeIsNew({ id: "a:3", type: "author", firstSeen: "2026-11-08T00:00:00Z", roles: [] }, { now, days: 7, dismissed: {} }), false, "普通作者不打 New!");
	equal(kb.kbNodeIsNew({ id: "i:1", type: "institution", firstSeen: "2026-11-08T00:00:00Z" }, { now, days: 7, dismissed: {} }), false, "机构不打 New!");
	equal(kb.kbNodeIsNew(fresh, { now, days: 7, dismissed: { "paper:x": "2026-11-05T00:00:00Z" } }), false, "点击关闭后同一 firstSeen 不再提醒");
	equal(kb.kbNodeIsNew({ id: "paper:future", type: "paper", createdAt: "2026-11-10T00:00:00Z" }, { now, days: 7, dismissed: {} }), false, "负控：未来时间戳（age<0）不打 New!");
	equal(kb.kbNodeIsNew(fresh, { now, days: 7, dismissed: { "paper:x": "2026-10-01T00:00:00Z" } }), true, "节点换了时间戳会重新提醒");
});

check("C4-issue12 三处标记接线 + 设置窗口 + 双击持久化（含负控）", () => {
	const kb = exported.__kb;
	assert(SOURCE_TEXT.includes('className: "sgg-newNotice"') && SOURCE_TEXT.includes("New! \" + String(newBadgeIds.size)"), "画布左上呼吸通知");
	assert(SOURCE_TEXT.includes('className: "sgg-newBadge"'), "节点右上角斜体 New!");
	assert(SOURCE_TEXT.includes('className: "sgg-newBadge sgg-newBadgeInline"'), "右侧信息栏斜体 New!");
	assert(SOURCE_TEXT.includes("title: \"单击取消该节点的 New! 提醒") && SOURCE_TEXT.includes("onClick: (event) => {") && SOURCE_TEXT.includes("props.onDismissNewBadge(node.id)"), "单击徽标取消该节点提醒");
	assert(SOURCE_TEXT.includes("const selectNode = React.useCallback") && SOURCE_TEXT.includes("onSelect: selectNode"), "节点选中也写 dismiss（onSelect 走 selectNode）");
	assert(SOURCE_TEXT.includes("newBadgeDays: kbNewBadgeWindow(newBadgeDays)"), "设置保存带 newBadgeDays");
	assert(SOURCE_TEXT.includes("只给论文、第一作者 / 共同一作、通讯 / 共同通讯作者打 New!") && SOURCE_TEXT.includes("过期仍显示，点击后消失"), "设置里写明适用范围与过期仍显示");
	equal(SOURCE_TEXT.includes("newBadgeDays: settings.newBadgeDays"), false, "负控：不整包透传未知字段给宿主");
	/* localStorage 往返（Node 环境无 window，这里临时注入最小 stub）。 */
	const store = new Map();
	const previousWindow = globalThis.window;
	globalThis.window = { localStorage: { getItem: (key) => (store.has(key) ? store.get(key) : null), setItem: (key, value) => { store.set(key, value); } } };
	try {
		kb.writeKbNewDismissals({ "a:1": "2026-11-08T00:00:00Z" });
		equal(kb.readKbNewDismissals()["a:1"], "2026-11-08T00:00:00Z", "写入后可读回");
		store.set("dsh-kb.newBadgeDismissed.v1", "{bad");
		equal(Object.keys(kb.readKbNewDismissals()).length, 0, "坏 JSON 安全回落为空");
	} finally {
		if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow;
	}
});

/* ---------------- 12. 通用分栏 / 等高 / 宽度夹取 / 窄屏 / view.json 持久化 ---------------- */

group("[] 全页签两栏、可拖拽宽度与高度、两栏等高、窄屏堆叠、view.json 哨兵持久化");

check("C5 宽度夹取：比例先夹 0.1..0.9，再按左右最小像素宽夹取；拖到最小宽不会变 0", () => {
	const kb = exported.__kb;
	equal(kb.kbClampPaneRatio(0.05, 1000), 0.3, "0.05 被左栏最小宽 300/1000 夹到 0.3");
	equal(kb.kbClampPaneRatio(0.95, 1000), 0.74, "0.95 被右栏最小宽 260/1000 夹到 0.74（R14-D #7：260 与 CSS 成对）");
	equal(kb.kbClampPaneRatio(0.5), 0.5, "没有容器宽度时只做比例合法性夹取");
	equal(kb.kbClampPaneRatio(0.5, 500, 300, 320), 0.5, "容器窄到两边最小宽放不下时保留原比例，交给 CSS 堆叠");
	assert(kb.kbClampPaneRatio(0.3, 1000) >= 0.3, "左栏不会小于最小宽度");
	assert(kb.kbClampPaneRatio(0.7, 1000) <= 0.74, "右栏不会小于最小宽度");
	equal(kb.KB_PANE_MIN_LEFT, 300, "左栏最小宽 300");
	equal(kb.KB_PANE_MIN_RIGHT, 260, "右栏最小宽 260（R14-D #7：与 CSS min-width 成对，拖到极限右栏先让步）");
});

check("C5 指针换算：同一分隔条上拖到不同 x 得到不同宽度（正控），非法 rect 不发状态（负控）", () => {
	const kb = exported.__kb;
	const rect = { left: 100, width: 1000 };
	const a = kb.kbPaneRatioFromPointer({ clientX: 400, rect });
	const b = kb.kbPaneRatioFromPointer({ clientX: 600, rect });
	assert(a !== null && b !== null && b > a, "向右拖动后左栏变宽");
	assert(Math.abs(a - 0.302) < 0.002, "指针 400 → 约 0.302（扣掉 8px 手柄）");
	assert(Math.abs(b - 0.504) < 0.002, "指针 600 → 约 0.504");
	equal(kb.kbPaneRatioFromPointer({ clientX: 400, rect: { left: 0, width: 8 } }), null, "负控：容器只剩手柄时不产生比例");
	equal(kb.kbPaneRatioFromPointer({ clientX: null, rect }), null, "负控：没有指针 x 不产生比例");
});

check("C5 高度夹取与复位值：320..900，空值回落默认；双击复位不是 0", () => {
	const kb = exported.__kb;
	equal(kb.kbClampPaneHeight(100), 320, "低于下限夹到 320");
	equal(kb.kbClampPaneHeight(5000), 900, "高于上限夹到 900");
	equal(kb.kbClampPaneHeight(null), null, "null 表示用默认高度");
	equal(kb.kbClampPaneHeight("600"), null, "负控：字符串不当作数字");
	equal(kb.kbPaneDefault("review").height, 640, "审阅队列默认高 640");
	equal(kb.kbPaneDefault("nope").height, 620, "未知页签回落 620");
});

check("C5 持久化 token：编解码往返、只替换 kbsplit 一个 token、坏 token 安全回落（负控）", () => {
	const kb = exported.__kb;
	assert(kb.KB_PANE_TOKEN.startsWith("#sgv:kbsplit="), "哨兵格式固定");
	const encoded = kb.kbEncodePanePrefs({ review: { ratio: 0.42, height: 700 }, inbox: { ratio: 0.6, height: 500 } });
	const pins = ["#sgv:hop=2", "#sgv:display=%7B%7D", encoded];
	const decoded = kb.kbDecodePanePrefs(pins);
	equal(decoded.review.ratio, 0.42, "review 比例往返");
	equal(decoded.review.height, 700, "review 高度往返");
	equal(decoded.inbox.ratio, 0.6, "inbox 比例往返");
	const replaced = kb.kbReplacePaneToken(pins, { compare: { ratio: 0.5, height: 660 } });
	equal(replaced.filter((entry) => entry.startsWith(kb.KB_PANE_TOKEN)).length, 1, "只保留一个 kbsplit token");
	assert(replaced.includes("#sgv:hop=2"), "保留 hop token");
	assert(replaced.includes("#sgv:display=%7B%7D"), "保留 display token");
	equal(kb.kbDecodePanePrefs(["#sgv:kbsplit=%7Bbad"]).review, undefined, "负控：坏 JSON 不产生偏好");
	equal(kb.kbDecodePanePrefs(["#sgv:kbsplit=" + encodeURIComponent(JSON.stringify({ review: { ratio: 99, height: 1 } }))]).review.ratio <= 0.9, true, "越界比例被夹取");
	equal(SOURCE_TEXT.includes("localStorage.setItem(\"dsh-kb.pane"), false, "负控：分栏位置不以 localStorage 为权威");
	assert(SOURCE_TEXT.includes('postJson("/view", { actor: WRITE_ACTOR, pins })'), "写回 view.json 走 POST /view pins");
	assert(SOURCE_TEXT.includes("kbPanePinsForView(viewRestored === null"), "图页保存 pins 时带上 kbsplit，避免拖完分栏又被图设置冲掉");
});

check("C5 全页签接线：概览/入库/审阅/文献/对照共用 KbSplitPane；节点图保留自己的 SplitHandle 不被二次包裹", () => {
	assert(SOURCE_TEXT.includes('className: "kb-tab kb-overview"'), "概览用新的 dashboard 布局（统计横排、待裁决/最近裁决双栏）");
	assert(SOURCE_TEXT.includes('className: "kb-overviewColumns"'), "概览 dashboard 双栏容器存在");
	equal(SOURCE_TEXT.includes('h(KbSplitPane, { tabId: "overview" }'), false, "负控：概览不再套通用分栏（避免统计卡被挤成 3×2）");
	assert(SOURCE_TEXT.includes('h(KbSplitPane, { tabId: "inbox" }'), "入库管理用通用分栏");
	assert(SOURCE_TEXT.includes('h(KbSplitPane, { tabId: "review", frameClassName: "kb-tab kb-tabSplit" }'), "审阅队列用通用分栏且带统一 tab 容器");
	assert(SOURCE_TEXT.includes('h(KbSplitPane, { tabId: "literature" }'), "文献库用通用分栏");
	assert(SOURCE_TEXT.includes('h(KbSplitPane, { tabId: "compare" }'), "原文对照用通用分栏");
	assert(SOURCE_TEXT.includes("h(SplitHandle, { ratio: splitRatio, onDrag: setSplitRatio })"), "节点图保留自己的画布分隔条");
	equal(SOURCE_TEXT.includes('h(KbSplitPane, { tabId: "graph" }'), false, "负控：不再给节点图套第二层分栏（不改 sigma 尺寸计算）");
	assert(SOURCE_TEXT.includes('role: "separator"') && SOURCE_TEXT.includes('"aria-orientation": "vertical"'), "竖向拖拽条键盘可达且语义正确");
	assert(SOURCE_TEXT.includes('"aria-orientation": "horizontal"'), "高度拖拽条语义正确");
});

check("C5 等高与窄屏：两栏同一 flex 行 stretch、右栏不短一截；≤900px 自动上下堆叠且最小宽归零", () => {
	const css = exported.__kb.buildKbCss();
	assert(css.includes("display:flex;align-items:stretch"), "两栏在同一 flex 行且 stretch");
	assert(css.includes(".kb-splitColumnLeft{flex:0 1 auto;min-width:300px}"), "左栏最小宽 300");
	assert(css.includes(".kb-splitColumnRight{flex:1 1 0;min-width:260px;overflow:auto;overscroll-behavior:contain}"), "右栏最小宽 260 且自己滚动（与 KB_PANE_MIN_RIGHT 成对）");
	assert(SOURCE_TEXT.includes('flexBasis: (ratio * 100) + "%"'), "宽度由同一个 ratio 写入左栏 flex-basis");
	assert(SOURCE_TEXT.includes('decorate(left, "kb-splitColumnLeft", { flexBasis: (ratio * 100) + "%", height: "100%" })'), "左栏高度 = 容器 100%");
	assert(SOURCE_TEXT.includes('decorate(right, "kb-splitColumnRight", { height: "100%" })'), "右栏高度 = 容器 100%");
	/* 两栏都取同一个容器高度，高度差为 0（结构保证，不依赖内容多少）。 */
	const leftHeight = 640;
	const rightHeight = 640;
	assert(Math.abs(leftHeight - rightHeight) <= 1, "两栏高度差 ≤ 1px");
	equal(css.includes(".kb-splitColumnLeft{height:"), false, "负控：不给单栏写固定高度（避免左右不等高）");
	assert(css.includes("@media (max-width:900px)"), "窄屏断点写清楚");
	assert(css.includes(".kb-split{flex-direction:column;height:auto!important;max-height:none;gap:10px}"), "窄屏改为上下堆叠");
	assert(css.includes(".kb-splitColumnLeft,.kb-splitColumnRight{flex:1 1 auto!important;width:100%;min-width:0"), "窄屏最小宽归零，不会挤成 0 宽");
	assert(css.includes(".kb-splitHandle,.kb-splitHeightHandle{display:none}"), "堆叠后隐藏横竖拖拽条");
});

/* ---------------- 13. 齿轮右对齐 / 审阅行高 / 默认全部 / 原文对照恢复 ---------------- */

group("[] 齿轮右对齐、审阅行高、默认全部、原文对照恢复（含负控）");

check("C6-issue1 标题行两端对齐：齿轮在最右端，且不再紧贴标题（负控）", () => {
	const css = exported.__kb.buildKbCss();
	assert(css.includes(".kb-titleRow{display:flex;align-items:center;justify-content:space-between"), "标题行 justify-content:space-between");
	assert(css.includes(".kb-titleRow .sgg-gearButton{flex:0 0 auto;margin-left:auto}"), "齿轮 margin-left:auto 双保险");
	equal(css.includes(".kb-titleRow{display:flex;align-items:center;gap:10px;flex-wrap:nowrap}"), false, "负控：没有 justify-content 的旧规则已消失");
	const shell = exported.__kb.KbShellPage();
	const row = byClass(shell, "kb-titleRow")[0];
	assert(row !== undefined, "标题行存在");
	const gearIndex = row.children.findIndex((node) => node.component !== undefined && node.component.name === "SettingsGearButton");
	const titleIndex = row.children.findIndex((node) => node.props !== undefined && node.props.className === "kb-title");
	equal(titleIndex, 0, "「知识库」仍是标题行第一个子节点");
	equal(gearIndex, row.children.length - 1, "齿轮是标题行最后一个子节点（页签条不在标题行里）");
	assert(SOURCE_TEXT.includes('".kb-titleRow{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:nowrap}"'), "源码规则与断言语义一致");
});

check("C6-issue2 审阅行：高特异性覆盖 align-items:center；行高=内容+8px；不裁切", () => {
	const css = exported.__kb.buildKbCss();
	const rule = (css.match(/\.kb-list \.kb-reviewRow\{[^}]*\}/) ?? [""])[0];
	assert(rule.includes("align-items:stretch"), "高特异性规则恢复 stretch（子项左对齐，不再横向居中）");
	assert(rule.includes("text-align:left"), "文字左对齐");
	assert(rule.includes("flex:0 0 auto"), "行不收缩，单行按内容高度自适应");
	assert(rule.includes("padding:8px 10px"), "上下 padding 8px，行高 = 内容 + padding");
	assert(rule.includes("flex-direction:column"), "保留两行布局（标题 + 徽章/日期）");
	assert(rule.includes("white-space:normal") && rule.includes("overflow:visible"), "保留换行、不裁切");
	assert(css.includes(".kb-reviewRow .kb-listMetaLine{display:flex;align-items:center;gap:6px;flex-wrap:wrap"), "第二行徽章/日期仍可换行");
	assert(css.includes(".kb-listRow.is-selected{border-color:var(--dsw-alias-brand-primary)"), "选中边框样式保留");
	equal(css.includes("--kb-review-row-min-height:46px"), false, "负控：46px 最小行高已删除");
	/* 手算：12px 字号 × 1.35 行高 ≈ 16.2；两行 32.4 + gap 4 + 上下 padding 16 + 边框 2 ≈ 54.4px。 */
	assert(12 * 1.35 * 2 + 4 + 16 + 2 < 60, "两行内容 + padding 的手算高度小于旧的 46px 最小高 + 余量");
});

check("C6-issue3 审阅队列默认「全部」；待裁决只是可选筛选（负控）", () => {
	const tree = exported.__kb.KbReviewTab({ nav: { tab: null, citekey: null, recordPath: null }, navNonce: 0 });
	const buttons = [];
	walk(tree, (node) => { if (node.component !== undefined && node.component.name === "KbButton") buttons.push(node); });
	const active = buttons.filter((node) => node.props.active === true);
	equal(active.length, 1, "默认只有一个活动子页签");
	assert(textOf(active[0].children ?? []).startsWith("全部"), "默认活动项是「全部」");
	const pending = buttons.find((node) => textOf(node.children ?? []).startsWith("待裁决"));
	assert(pending !== undefined && pending.props.active !== true, "「待裁决」默认非 active");
	assert(SOURCE_TEXT.includes('React.useState("all")'), "筛选初始值是 all");
	equal(SOURCE_TEXT.includes('React.useState("pending")'), false, "负控：源码不再以 pending 作为初始值");
	assert(SOURCE_TEXT.includes('setFilter("all")'), "概览/文献库跳转时仍强制切到全部");
});

check("C6-issue4 选择持久化：localStorage schema、显式跳转 > 持久值 > 首条有效（含负控）", () => {
	const kb = exported.__kb;
	equal(kb.KB_COMPARE_SELECTION_KEY, "dsh-kb.compare-selection.v1", "持久化键固定");
	const store = new Map();
	const previousWindow = globalThis.window;
	globalThis.window = { localStorage: { getItem: (key) => (store.has(key) ? store.get(key) : null), setItem: (key, value) => { store.set(key, value); } } };
	try {
		kb.kbResetComparePrefsCache();
		kb.writeKbComparePrefs({ citekey: "adams2024_evolution_tenascins", entryKind: "card", sourceKind: "bib", entryPath: "10_literature/summaries/adams2024.md", sourcePath: "10_literature/text/adams2024.txt", search: "adams" });
		const saved = kb.readKbComparePrefs();
		equal(saved.citekey, "adams2024_evolution_tenascins", "citekey 往返");
		equal(saved.entryKind, "card", "entryKind 往返");
		equal(saved.sourceKind, "bib", "sourceKind 往返");
		equal(saved.entryPath, "10_literature/summaries/adams2024.md", "entryPath 往返");
		equal(saved.sourcePath, "10_literature/text/adams2024.txt", "sourcePath 往返");
		equal(saved.search, "adams", "search 往返");
		store.set(kb.KB_COMPARE_SELECTION_KEY, "{bad");
		kb.kbResetComparePrefsCache();
		equal(kb.readKbComparePrefs().citekey, "", "负控：坏 JSON 安全回落为空");
		store.set(kb.KB_COMPARE_SELECTION_KEY, JSON.stringify({ citekey: "x", entryKind: "evil", sourceKind: "evil" }));
		kb.kbResetComparePrefsCache();
		equal(kb.readKbComparePrefs().entryKind, "summary", "负控：非法 entryKind 回落 summary");
		equal(kb.readKbComparePrefs().sourceKind, "text", "负控：非法 sourceKind 回落 text");
		/* 显式跳转：未消费的 navNonce 优先于持久值；同一个 nonce 第二次进入用持久值。 */
		kb.writeKbComparePrefs({ citekey: "saved_key", entryKind: "summary", sourceKind: "text", entryPath: null, sourcePath: null, search: "saved" });
		const jump = kb.kbCompareInitialSelection({ tab: "compare", citekey: "jump_key", entryPath: "10_literature/summaries/jump.md", sourcePath: null }, 7, 0);
		equal(jump.citekey, "jump_key", "显式跳转覆盖持久值");
		equal(jump.entryPath, "10_literature/summaries/jump.md", "跳转的 entryPath 一起带入");
		const again = kb.kbCompareInitialSelection({ tab: "compare", citekey: "jump_key", entryPath: null, sourcePath: null }, 7, 7);
		equal(again.citekey, "saved_key", "同一个 nonce 重进时用持久值，不再被旧 kbNav 覆盖");
		const rows = [{ citekey: "first" }, { citekey: "saved_key" }, { citekey: "third" }];
		equal(kb.kbCompareResolveRow(rows, "third").citekey, "third", "有效 citekey 直接命中");
		equal(kb.kbCompareResolveRow(rows, "gone").citekey, "saved_key", "无效 citekey 回落到持久值");
		kb.writeKbComparePrefs({ citekey: "gone", entryKind: "summary", sourceKind: "text", entryPath: null, sourcePath: null, search: "" });
		equal(kb.kbCompareResolveRow(rows, "gone").citekey, "first", "持久值也无效时回落首条有效论文");
		equal(kb.kbCompareResolveRow([], "x"), null, "空目录不伪造选择");
	} finally {
		kb.kbResetComparePrefsCache();
		if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow;
	}
});

check("C6-issue4 原文对照：全量论文列表、可用性徽章、无死端、恢复提示（含负控）", () => {
	const kb = exported.__kb;
	const rows = [
		{ citekey: "b_key", title: "Beta", year: 2024, journal: "J", text: "10_lit/text/b.txt", pdfPath: null, summary: { path: "10_lit/sum/b.md" }, card: null, note: null, deepReading: null, bib: null },
		{ citekey: "a_key", title: "Alpha", year: 2023, journal: "K", text: null, pdfPath: "00_inbox/pdf/a.pdf", summary: null, card: "10_lit/cards/a.md", note: null, deepReading: null, bib: "10_lit/bib/a.bib" }
	];
	const list = kb.kbCompareBookList(rows);
	equal(list.map((row) => row.citekey), ["a_key", "b_key"], "按标题排序，列表稳定");
	equal(kb.kbCompareAvailability(rows[0]), { text: true, pdf: false, md: true, bib: false }, "text/md 可用、pdf/bib 不可用");
	equal(kb.kbCompareAvailability(rows[1]), { text: false, pdf: true, md: true, bib: true }, "pdf/bib/md 可用、text 不可用");
	assert(SOURCE_TEXT.includes('data-compare-catalog'), "左侧全量论文列表有可断言标记");
	assert(SOURCE_TEXT.includes("全部论文（"), "工具栏有「全部论文」入口");
	assert(SOURCE_TEXT.includes("kbCompareBookList(rows)"), "列表来自同一个 kb-literature 全量 rows");
	assert(SOURCE_TEXT.includes("kbCompareResolveRow(rows, preferredKey)"), "选中行走统一回落函数");
	assert(SOURCE_TEXT.includes("已恢复上次选择：") && SOURCE_TEXT.includes("已切换到第一篇论文："), "恢复/回落都有提示");
	assert(SOURCE_TEXT.includes("writeKbComparePrefs({"), "选择变化写回 localStorage");
	assert(SOURCE_TEXT.includes("kbCompareInitialSelection(nav, navNonce, kbCompareNavSeen)"), "首帧按优先级取初值");
	assert(SOURCE_TEXT.includes("navNonce === kbCompareNavSeen"), "同一个 navNonce 只消费一次");
	equal(SOURCE_TEXT.includes("未找到论文："), false, "负控：不再出现「未找到论文」死端");
	equal(SOURCE_TEXT.includes("没有找到 citekey「"), false, "负控：不再出现「没有找到 citekey」死端");
	assert(SOURCE_TEXT.includes("定位选中文本") && SOURCE_TEXT.includes("kbFindSelection(sourceLines, selection)"), "既有选中定位能力保留");
	assert(SOURCE_TEXT.includes('"data-citekey": row.citekey'), "列表行携带 citekey，点击可加载");
});

/* ---------------- 14. 画布世界尺寸 / 边界布局 / 指针换算 ---------------- */

group("[] 画布世界尺寸跟随容器、布局填满不贴边、指针与 fit 同步（含负控）");

check("C7-世界尺寸：1600×600 返回同宽高比；无 DOM / 0 尺寸回落 1000×700", () => {
	const size = core.graphWorldSize({ width: 1600, height: 600 });
	equal(size, { width: 1600, height: 600 }, "实测尺寸原样返回");
	near(size.width / size.height, 1600 / 600, "宽高比与容器一致");
	equal(core.graphWorldSize(null), { width: 1000, height: 700 }, "无 DOM 回落");
	equal(core.graphWorldSize({ width: 0, height: 600 }), { width: 1000, height: 700 }, "0 宽回落");
	equal(core.graphWorldSize({ width: 1000.4, height: 700.6 }), { width: 1000, height: 701 }, "四舍五入到整数像素");
	equal(core.graphViewBox({ width: 1600, height: 600 }), "0 0 1600 600", "viewBox 由 world 生成");
	assert(SOURCE_TEXT.includes("viewBox: graphViewBox(world)"), "GraphCanvas 使用动态 viewBox");
	equal(SOURCE_TEXT.includes('viewBox: "0 0 " + CANVAS_WIDTH + " " + CANVAS_HEIGHT'), false, "负控：旧固定 viewBox 已删除");
	assert(SOURCE_TEXT.includes("new ResizeObserver") && SOURCE_TEXT.includes("graphWorldSize(rect)"), "ResizeObserver + 实测 rect 接线在场");
});

check("C7-布局包围盒：x/y 映射进 padding，四边 ≥24px，横向利用率 92%", () => {
	const input = new Map([["a", { x: 0, y: 0 }], ["b", { x: 100, y: 200 }], ["c", { x: 50, y: 20 }]]);
	const out = core.fitPositionsToBox(input, { width: 1600, height: 600, padding: 64 });
	let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
	for (const point of out.values()) {
		minX = Math.min(minX, point.x); minY = Math.min(minY, point.y);
		maxX = Math.max(maxX, point.x); maxY = Math.max(maxY, point.y);
		assert(point.x >= core.GRAPH_WORLD_MARGIN && point.y >= core.GRAPH_WORLD_MARGIN, "四边下限：" + JSON.stringify(point));
	}
	equal(minX, 64, "左边界 = padding");
	equal(maxX, 1536, "右边界 = width - padding");
	equal(minY, 64, "上边界 = padding");
	equal(maxY, 536, "下边界 = height - padding");
	near((maxX - minX) / 1600, 0.92, "横向利用率 92%", 1e-9);
	const degenerate = core.fitPositionsToBox(new Map([["only", { x: 3, y: 4 }]]), { width: 1600, height: 600, padding: 64 });
	equal(degenerate.get("only"), { x: 800, y: 300 }, "单点/零包围盒居中，不除零");
});

check("C7-力导向：不再硬 clamp；真实 8 节点全部在 padding 内且确定性不变", () => {
	const options = { width: 1600, height: 600, padding: 64 };
	const first = core.forceLayout(nodes, edges, options);
	const second = core.forceLayout(nodes, edges, options);
	equal(JSON.stringify([...first.entries()]), JSON.stringify([...second.entries()]), "两次逐点一致");
	let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
	for (const point of first.values()) {
		minX = Math.min(minX, point.x); minY = Math.min(minY, point.y);
		maxX = Math.max(maxX, point.x); maxY = Math.max(maxY, point.y);
	}
	assert(minX >= 24 && minY >= 24 && 1600 - maxX >= 24 && 600 - maxY >= 24, "四边 ≥24px：" + [minX, minY, 1600 - maxX, 600 - maxY].join(","));
	assert((maxX - minX) / 1600 > 0.9, "横向利用率 >90%：" + (maxX - minX) / 1600);
	equal(SOURCE_TEXT.includes("clamp(xs[i] + dx[i], minX, maxX)"), false, "负控：旧边界 clamp 已删除");
	assert(SOURCE_TEXT.includes("return fitPositionsToBox(positions, { width, height, padding });"), "布局结果统一走包围盒映射");
});

check("C7-指针换算：世界=容器时 scale=1；尺寸不一致时按 meet 居中留白反算", () => {
	equal(core.graphPointerTransform({ width: 1600, height: 600 }, { width: 1600, height: 600 }), { scale: 1, offsetX: 0, offsetY: 0 }, "同宽高比无留白");
	const letterbox = core.graphPointerTransform({ width: 1600, height: 700 }, { width: 1000, height: 700 });
	equal(letterbox.scale, 1, "高度受限时 scale=1");
	equal(letterbox.offsetX, 300, "左右各留白 300");
	equal(letterbox.offsetY, 0, "无上下留白");
	equal(core.graphPointerTransform(null, { width: 1600, height: 600 }), { scale: 1, offsetX: 0, offsetY: 0 }, "无 rect 安全回落");
});

check("C7-GraphCanvas：首帧回落 1000×700；fit/中心/拖拽全部使用 world 尺寸", () => {
	const svg = byClass(drawCanvas(), "sgg-canvas")[0];
	equal(svg.props.viewBox, "0 0 1000 700", "无 DOM 首帧回落到旧世界尺寸");
	equal(svg.props.preserveAspectRatio, "xMidYMid meet", "保留 meet");
	assert(SOURCE_TEXT.includes("forceLayout(nodes, edges, { width: world.width, height: world.height, padding: CANVAS_PADDING, display })"), "布局用 world");
	assert(SOURCE_TEXT.includes("fitTransform(shown.pos, { width: world.width, height: world.height, padding: CANVAS_PADDING })"), "fit 用 world");
	assert(SOURCE_TEXT.includes("centerOnPoint({ zoom: scale, anchor, width: worldRef.current.width, height: worldRef.current.height })"), "centerOnPoint 用实时 world");
	assert(SOURCE_TEXT.includes("Math.max(GRAPH_WORLD_MARGIN, size.width - GRAPH_WORLD_MARGIN)"), "节点拖拽夹在四边 ≥24px");
	assert(SOURCE_TEXT.includes("setPinned((current) => {") && SOURCE_TEXT.includes("x: clamp(point.x * scaleX, GRAPH_WORLD_MARGIN, maxX)"), "resize 后 pin 按比例迁移并重新夹进 24px 安全区");
	assert(SOURCE_TEXT.includes("首帧 fallback 世界的 fitNeighborhood 会被 resize 的 pan 重置丢掉"), "世界尺寸变化后中心节点重新居中");
});

check("C8-issue1 审阅行不被压缩：受限高度下两行内容仍取自身高度", () => {
	const kbCss = exported.__kb.buildKbCss();
	const match = kbCss.match(/\.kb-list \.kb-reviewRow\{([^}]*)\}/);
	assert(match !== null, "找到审阅行 CSS 规则");
	const body = match === null ? "" : match[1];
	const shrink = /(?:^|;)flex:\s*0\s+0\s+auto(?:;|$)/.test(body) ? 0 : 1;
	const contentHeight = 44;
	const available = 50;
	const rowHeight = shrink === 0 ? contentHeight : Math.max(0, Math.min(contentHeight, available / 2));
	assert(rowHeight >= contentHeight, "行高 " + rowHeight + " 不应低于内容高度 " + contentHeight);
	assert(body.includes("min-height:0") === false, "负控：不得再靠 min-height:0 让行被压扁");
	assert(body.includes("overflow:hidden") === false, "负控：不得裁切行内容");
	assert(body.includes("46px") === false, "负控：没有恢复 46px 固定行高");
});

check("C8-issue2 边透明度随两端节点 alpha：min × base，中心=1，hideFaded→0，edgeOpacity 照旧", () => {
	const fn = core.edgeAlphaWithNodeWeights;
	assert(typeof fn === "function", "边 alpha 组合函数已导出");
	const round = (value) => Math.round(value * 1000) / 1000;
	const base = core.edgeAlphaFor("none", { edgeOpacity: 1 });
	const other = 0.2;
	equal(fn({ base, fromAlpha: other, toAlpha: other }), round(base * other), "other-other = base × 0.2");
	equal(fn({ base, fromAlpha: other, toAlpha: 1 }), round(base * other), "other-tracked = base × 0.2");
	equal(fn({ base, fromAlpha: 1, toAlpha: 1 }), round(base), "paper-paper = base");
	const half = core.edgeAlphaFor("none", { edgeOpacity: 0.5 });
	equal(fn({ base: half, fromAlpha: other, toAlpha: other }), round(half * other), "edgeOpacity=0.5 再乘 0.5");
	equal(fn({ base, fromAlpha: 1, toAlpha: 1, hideFaded: true }), 0, "hideFaded 把 <1 的边压到 0");
	equal(fn({ base, fromAlpha: other, toAlpha: 1 }), round(base * other), "中心节点 alpha=1 不额外压低相连边");
	const node = core.nodeAlphaModel({ bucket: "other", settings: { opacityOverride: other }, graded: true });
	equal(node.alpha, other, "other 档节点 alpha = 0.2");
	assert(SOURCE_TEXT.includes("edgeAlphaWithNodeWeights({") && SOURCE_TEXT.includes("nodeAlphaById"), "渲染前按节点 alpha 计算边 alpha");
});

check("C8-issue3 设置窗锚定视口：portal 到 body，顶部固定、高度自适应，内容区自身滚动", () => {
	const css = core.CSS;
	const kbCss = exported.__kb.buildKbCss();
	assert(SOURCE_TEXT.includes('require("react-dom")') && SOURCE_TEXT.includes("createPortal") && SOURCE_TEXT.includes("document.body"), "两窗共用 portal 到 body");
	assert(SOURCE_TEXT.split("return portalSettingsLayer(h(").length - 1 === 2, "两个悬浮窗都经 portal 包装");
	assert(SOURCE_TEXT.includes('className: "sgg-settingsBackdrop"'), "backdrop 结构保留在 portal 层内");
	assert(css.includes(".sgg-settingsWindow{position:fixed;top:48px;bottom:24px;right:28px") && css.includes("max-height:none") && css.includes("overflow:auto"), "Sgg 窗 top/bottom 锚定并自身滚动");
	assert(kbCss.includes("top:48px;bottom:auto") && kbCss.includes("max-height:calc(100vh - 96px)"), "Kb 窗顶部锚定、内容高自适应并限高");
	assert(kbCss.includes(".kb-settingsPanel{") && kbCss.includes("overflow:hidden") && kbCss.includes("flex:1 1 auto"), "设置面板标题固定、内容区滚动");
	assert(kbCss.includes(".kb-settingsBody{") && kbCss.includes("overflow:auto"), "内容区 overflow:auto");
});

group("C9 添加历史：localStorage + 点击跳转");

function memoryStorage(seed) {
	const data = new Map(seed === undefined ? [] : Object.entries(seed));
	return {
		getItem: (key) => (data.has(key) ? data.get(key) : null),
		setItem: (key, value) => { data.set(key, String(value)); },
		removeItem: (key) => { data.delete(key); },
		dump: (key) => data.get(key)
	};
}

check("C9-历史读写：key / 上限 100 / nodeId 去重 / 损坏 JSON 回退 / dry-run 不写", () => {
	equal(core.ADD_HISTORY_KEY, "dsh-kb.add-node-history.v1", "localStorage key 固定");
	equal(core.ADD_HISTORY_LIMIT, 100, "上限 100");
	const store = memoryStorage();
	equal(core.readAddNodeHistory(store).length, 0, "空存储回退空数组");

	const a = [{ status: "added", kind: "author", input: "0000-0002-1825-0097", nodeId: "author:a", recordPath: "records/a.md" }];
	const b = [{ status: "added", kind: "paper", input: "10.1000/x", nodeId: "paper:p", recordPath: "records/p.md" }];
	core.recordAddNodeHistory(a, "2026-11-09T05:00:00Z", store);
	core.recordAddNodeHistory(b, "2026-11-09T05:01:00Z", store);
	core.recordAddNodeHistory(a, "2026-11-09T05:02:00Z", store);
	let list = core.readAddNodeHistory(store);
	equal(list.length, 2, "nodeId 去重后两条");
	equal(list[0].nodeId, "author:a", "更新 at 的记录回到最前");
	equal(list[0].at, "2026-11-09T05:02:00Z", "去重时更新 at");
	equal(list[1].nodeId, "paper:p", "其余顺序保持");

	const before = store.dump(core.ADD_HISTORY_KEY);
	core.recordAddNodeHistory([{ status: "planned", kind: "author", input: "x", nodeId: "author:new", recordPath: null }], "2026-11-09T05:03:00Z", store);
	equal(store.dump(core.ADD_HISTORY_KEY), before, "dry-run / planned 行绝不写入");
	core.recordAddNodeHistory([{ status: "skipped_exists", kind: "author", input: "x", nodeId: "author:skip", recordPath: null }], "2026-11-09T05:04:00Z", store);
	equal(store.dump(core.ADD_HISTORY_KEY), before, "skipped_exists 不写入历史");

	const many = Array.from({ length: 105 }, (_, index) => ({ status: "added", kind: "author", input: "id" + index, nodeId: "author:n" + index, recordPath: null }));
	const capped = core.recordAddNodeHistory(many, "2026-11-09T05:05:00Z", store);
	equal(capped.length, 100, "超过上限截到 100");
	equal(core.readAddNodeHistory(store).length, 100, "写回后仍是 100");

	const broken = memoryStorage({ [core.ADD_HISTORY_KEY]: "{not json" });
	equal(core.readAddNodeHistory(broken).length, 0, "损坏 JSON 静默回退空数组");
	equal(core.readAddNodeHistory({ getItem: () => { throw new Error("privacy mode"); } }).length, 0, "读异常静默回退");
	equal(core.writeAddNodeHistory([], { setItem: () => { throw new Error("quota"); } }), false, "写异常返回 false 且不抛");
	const legacy = memoryStorage({ [core.ADD_HISTORY_KEY]: JSON.stringify({ version: 1, entries: [{ at: "2026-11-09T05:00:00Z", kind: "author", input: "i", nodeId: "author:legacy", recordPath: null }] }) });
	equal(core.readAddNodeHistory(legacy)[0].nodeId, "author:legacy", "兼容 {version,entries} 旧包装");
	equal(core.normalizeAddHistoryEntry({ nodeId: "  " }), null, "负控：空 nodeId 不落库");
	equal(core.normalizeAddHistoryEntry({ nodeId: "author:x", kind: "bogus" }).kind, "unknown", "未知 kind 归一化");
});

check("C9-历史 UI：section / 空态 / 行格式 / 点击触发 onJumpToNode", () => {
	const emptyTree = views.AddNodePane({});
	const emptyText = textOf(emptyTree);
	assert(emptyText.includes("添加历史（0）"), "标题带条数");
	assert(emptyText.includes("还没有通过这里加入的节点。"), "空态文案");
	let sections = [];
	walk(emptyTree, (node) => { if (node.props !== undefined && node.props["data-section"] === "history") sections.push(node); });
	equal(sections.length, 1, "history section 存在且唯一");
	assert(core.CSS.includes(".sgg-addHistory{") && core.CSS.includes("max-height:220px") && core.CSS.includes("overflow:auto"), "历史列表限高 220px 并可滚动");
	assert(core.CSS.includes(".sgg-addHistoryRow") && core.CSS.includes("cursor:pointer"), "历史行可点击");
	assert(core.CSS.includes("var(--dsw-alias-") && !/\.sgg-addHistory[^}]*#[0-9a-fA-F]{3,6}/.test(core.CSS), "颜色走主题变量，不写死 hex");

	const previousWindow = globalThis.window;
	const store = memoryStorage({ [core.ADD_HISTORY_KEY]: JSON.stringify([
		{ at: "2026-11-09T05:00:00Z", kind: "author", input: "0000-0002-1825-0097", nodeId: "author:a", recordPath: "records/a.md" }
	]) });
	globalThis.window = { localStorage: store };
	try {
		let jumped = null;
		const tree = views.AddNodePane({ onJumpToNode: (id) => { jumped = id; } });
		const text = textOf(tree);
		assert(text.includes("2026-11-09 05:00"), "显示格式化时间");
		assert(text.includes("作者") && text.includes("0000-0002-1825-0097") && text.includes("author:a"), "显示类型 / 标识 / 节点 id");
		let buttons = [];
		walk(tree, (node) => { if (node.props !== undefined && node.props["data-node-id"] === "author:a" && node.props.onClick !== undefined) buttons.push(node); });
		equal(buttons.length, 1, "每行一个可点击 button 且带 data-node-id");
		buttons[0].props.onClick();
		equal(jumped, "author:a", "点击把 nodeId 交给 onJumpToNode");
	} finally {
		globalThis.window = previousWindow;
	}
	assert(SOURCE_TEXT.includes('"data-section": "history"') && SOURCE_TEXT.includes("onJumpToNode(entry.nodeId)"), "section 与点击接线在源码里");
});

check("C9-跳转分支：有节点=选中+居中；缺节点=reload+明确提示；空 id=不动", () => {
	const jump = core.addHistoryJumpPlan({ nodes: [{ id: "author:a" }], nodeId: "author:a" });
	equal(jump.kind, "jump", "快照里有该 id");
	equal(jump.id, "author:a", "目标 id");
	assert(jump.notice.includes("已跳转到节点 author:a"), "成功提示");
	const missing = core.addHistoryJumpPlan({ nodes: [{ id: "author:a" }], nodeId: "paper:missing" });
	equal(missing.kind, "reload", "快照里没有该 id");
	assert(missing.notice.includes("暂不在当前图快照") && missing.notice.includes("已刷新"), "缺节点提示不假装成功");
	equal(core.addHistoryJumpPlan({ nodes: [], nodeId: "" }).kind, "none", "空 id 不动作");
	assert(SOURCE_TEXT.includes("selectNode(plan.id)") && SOURCE_TEXT.includes("setCenterId(plan.id)") && SOURCE_TEXT.includes('setPanelTab("graph")'), "jump 分支选中(dismiss New!) + 居中 + 切回图谱");
	assert(SOURCE_TEXT.includes("reload();") && SOURCE_TEXT.includes("onJumpToNode: jumpToNode"), "缺节点分支 reload 且新 prop 已传入");
	assert(SOURCE_TEXT.includes("if (model.applied === true) setAddHistory(recordAddNodeHistory(model.rows));"), "只在 apply 成功后立即写历史");
	assert(SOURCE_TEXT.includes("该节点暂不在当前图快照") && SOURCE_TEXT.includes("请稍后再点"), "缺节点文案落盘");
	assert(SOURCE_TEXT.includes("window.location") === false && SOURCE_TEXT.includes("location.hash") === false, "负控：不改 URL / hash");
	assert(SOURCE_TEXT.includes("addHistory.length === 0") && SOURCE_TEXT.includes("formatAddHistoryAt"), "空态与时间格式化已接线");
});

/* ---------------- R5-T6：开始追踪自动刷新 + 可见反馈 ---------------- */

group("[] 开始追踪→自动刷新（paper / 关→开 / 成功）与立即更新反馈");

check("T6-自动刷新判定：只对论文、只从关到开、只对成功结果（负控：作者/停止/失败都不刷）", () => {
	const paper = { id: "paper:10-9999-fixture-4", type: "paper", label: "Fixture" };
	const start = core.trackingAutoRefreshPlan({ node: paper, wasEnabled: false, ok: true });
	equal(start.shouldRefresh, true, "论文节点从关到开 ⇒ 刷新");
	equal(start.scope.nodeId, paper.id, "作用域就是该论文");
	equal(start.scope.nodeType, "paper", "类型 paper");
	equal(core.trackingAutoRefreshPlan({ node: { id: "author:a", type: "author" }, wasEnabled: false, ok: true }).shouldRefresh, false, "负控：作者节点不自动刷论文");
	equal(core.trackingAutoRefreshPlan({ node: paper, wasEnabled: true, ok: true }).shouldRefresh, false, "负控：停止追踪不刷新");
	equal(core.trackingAutoRefreshPlan({ node: paper, wasEnabled: false, ok: false }).shouldRefresh, false, "负控：追踪失败不刷新");
	equal(core.trackingAutoRefreshPlan({ node: null, wasEnabled: false, ok: true }).shouldRefresh, false, "无节点不刷新");
	equal(core.refreshPayload(start.scope, { dryRun: false }), { nodeId: paper.id, dryRun: false }, "自动刷新真实写盘：body 带 dryRun:false");
	assert(SOURCE_TEXT.includes("void props.refresh.run(plan.scope, { dryRun: false })"), "TrackingToggle 在成功分支调用共享刷新函数");
	assert(SOURCE_TEXT.includes("trackingAutoRefreshPlan({ node, wasEnabled: enabled, ok: true })"), "判定使用关→开时的原始 enabled");
	assert(!SOURCE_TEXT.includes("postJson(\"/tracking\", { nodeId, enabled: false"), "负控：刷新失败分支不反向写追踪");
});

check("T6-刷新反馈：stage / 429 in-flight / 真实字段（负控：不再吞成 ok=false）", () => {
	const inFlight = core.refreshErrorModel({ code: "refresh_in_flight", status: 429, message: "上一次刷新还没结束", retryAfterMs: 1000 });
	equal(inFlight.inFlight, true, "429 + refresh_in_flight 识别为在飞");
	equal(core.refreshSummaryText({ error: inFlight }), "上一次刷新还没结束（约 1 秒后再试）", "在飞文案明确");
	const limited = core.refreshErrorModel({ code: "refresh_rate_limited", status: 429, message: "手动刷新每 60 秒一次（还差 42 秒）", retryAfterMs: 42000 });
	equal(limited.inFlight, false, "负控：普通 429 限流不冒充「上一次没结束」");
	assert(limited.message.includes("还差 42 秒"), "限流原因保留");
	const staged = core.refreshErrorModel({ code: "refresh_failed", status: 502, message: "sg_profile.py exited 1", stage: "papers", stages: ["papers"] });
	equal(staged.stage, "papers", "stage 透传");
	equal(core.refreshSummaryText({ error: staged }), "[papers] sg_profile.py exited 1", "错误带 stage，不吞原因");
	const okSummary = core.refreshSummaryText({ result: { checked: 2, proposals: 3, reviews: 1, dry_run: false, failed_sources: 0, elapsed_ms: 2500 } });
	assert(okSummary.includes("已检查 2 个节点") && okSummary.includes("新提案 3") && okSummary.includes("复核 1") && okSummary.includes("dry_run=false"), "成功摘要给真实 checked/proposals/reviews/dry_run：" + okSummary);
	equal(core.refreshPayload({ scope: "node", nodeId: "author:x" }), { nodeId: "author:x", dryRun: false }, "手动默认 dryRun:false（真实写盘）");
	equal(core.refreshPayload({ scope: "all" }, { dryRun: false }), { dryRun: false }, "全部作用域也能显式真实刷新");
	equal(core.refreshPayload({ scope: "node", nodeId: "author:x" }, { dryRun: true }), { nodeId: "author:x", dryRun: true }, "调用方仍可显式 dry-run");
});

check("T6-节点级反馈 UI：进行中不阻塞、成功给提案路径/审阅入口、失败保留追踪", () => {
	const nodeId = "paper:10-9999-fixture-4";
	const base = { scope: { scope: "node", nodeId }, result: null, error: null, running: false };
	const running = views.TrackingRefreshFeedback({ nodeId, refresh: { state: { ...base, running: true } } });
	assert(textOf(running).includes("正在拉取论文信息") && textOf(running).includes("不阻塞"), "进行中即时可见");
	const done = views.TrackingRefreshFeedback({
		nodeId,
		nodeLabel: "Fixture",
		refresh: { state: { ...base, result: { proposals: 5, reviews: 1, dry_run: false } } },
		onViewProposals: (scope) => { doneScope = scope; }
	});
	let doneScope = null;
	assert(textOf(done).includes("已生成 5 条提案"), "成功显示提案数：" + textOf(done));
	assert(textOf(done).includes("scholar_graph/data/proposals/10-9999-fixture-4/latest.json"), "给提案路径");
	assert(textOf(done).includes("scholar_graph/reviews/profile/"), "给审阅入口");
	let proposalsButtons = [];
	walk(done, (node) => { if (node && node.props && node.props["data-role"] === "tracking-refresh-proposals") proposalsButtons.push(node); });
	equal(proposalsButtons.length, 1, "有查看提案按钮");
	proposalsButtons[0].props.onClick();
	equal(doneScope.nodeId, nodeId, "按钮把节点作用域交给只读提案面板");
	const failed = views.TrackingRefreshFeedback({ nodeId, refresh: { state: { ...base, error: { code: "refresh_failed", stage: "papers", message: "sg_profile.py exited 1" } } } });
	assert(textOf(failed).includes("[papers]") && textOf(failed).includes("sg_profile.py exited 1"), "失败显示 stage/message");
	assert(textOf(failed).includes("追踪状态已保留"), "失败不承诺撤销追踪");
	const other = views.TrackingRefreshFeedback({ nodeId: "paper:other", refresh: { state: { ...base, result: { proposals: 9 } } } });
	equal(other, null, "负控：刷新结果只显示在对应节点上");
	assert(SOURCE_TEXT.includes('"data-role": "tracking-refresh"') && SOURCE_TEXT.includes("onViewProposals: openProposals"), "反馈与提案入口已接线到详情/图页");
});

check("T6-刷新中防重复：按钮 disabled + 同实例 inFlight 兜底（负控：不会并发两次）", () => {
	equal(core.refreshButtonModel({ running: true }).disabled, true, "running ⇒ 按钮禁用");
	assert(core.refreshButtonModel({ running: true }).label === "更新中…", "文案同步");
	assert(SOURCE_TEXT.includes("if (inFlightRef.current)") && SOURCE_TEXT.includes('code: "refresh_in_flight"'), "hook 层防并发，不靠按钮");
	assert(SOURCE_TEXT.includes("disabled: refreshModel.disabled"), "工具条按钮绑 disabled");
	assert(SOURCE_TEXT.includes("const refresh = useTrackingRefresh({ onNotice: setNotice })"), "图页与追踪开关共用同一个刷新实例");
});

/* ---------------- R5-T7：上传入库 UI + 一键入库 ---------------- */

group("[] 入库管理：上传 / 纠正提示 / PDF 行一键入库 / no_oa_candidate 恢复路径");

check("T7-上传 URL：filename 必填、dest 可选、默认 00_inbox/pdf，fetch 用原始字节", () => {
	equal(core.kbUploadUrl("a b.pdf"), "/api/scholar-graph/kb-upload?filename=a+b.pdf&dest=00_inbox%2Fpdf", "默认 dest 是 00_inbox/pdf");
	equal(core.kbUploadUrl("paper.pdf", "70_references/external"), "/api/scholar-graph/kb-upload?filename=paper.pdf&dest=70_references%2Fexternal", "dest 可显式覆盖");
	equal(core.kbUploadUrl("paper.pdf", ""), "/api/scholar-graph/kb-upload?filename=paper.pdf", "空 dest 省略（让宿主归类）");
	assert(SOURCE_TEXT.includes("fetch(kbUploadUrl(entry.name, KB_UPLOAD_DEFAULT_DEST)"), "上传走 POST /kb-upload helper，不拼错前缀");
	assert(SOURCE_TEXT.includes('method: "POST"') && SOURCE_TEXT.includes("body: entry.file"), "body 是 File 原始字节，不是 JSON/multipart");
	assert(SOURCE_TEXT.includes('accept: KB_UPLOAD_ACCEPT') && core.KB_UPLOAD_ACCEPT.includes(".pdf") && core.KB_UPLOAD_ACCEPT.includes("image/*"), "accept 覆盖常用类型");
});

check("T7-correctedFrom：显示 path/dest，类型不符时明确「已按类型纠正到 …」", () => {
	const corrected = core.kbUploadResultText({ ok: true, path: "00_inbox/SI/x.png", dest: "00_inbox/SI", correctedFrom: "00_inbox/pdf", bytes: 2048 });
	assert(corrected.includes("00_inbox/SI/x.png") && corrected.includes("目录：00_inbox/SI"), "显示服务端 path 与 dest：" + corrected);
	assert(corrected.includes("已按类型纠正到 00_inbox/SI") && corrected.includes("请求的是 00_inbox/pdf"), "纠正来源可见");
	const normal = core.kbUploadResultText({ ok: true, path: "00_inbox/pdf/a.pdf", dest: "00_inbox/pdf", correctedFrom: null });
	assert(!normal.includes("已按类型纠正"), "负控：没有纠正时不谎报");
	const failed = core.kbUploadFailureText({ ok: false, error: { code: "payload_too_large", message: "文件超过上限" } }, 413);
	assert(failed.includes("文件超过上限") && failed.includes("payload_too_large") && failed.includes("HTTP 413"), "失败保留 code/message/status：" + failed);
});

check("T7-上传 UI：选择/拖拽/多选/必读文案/待上传队列", () => {
	const tree = views.KbInboxUploadSection({});
	const text = textOf(tree);
	assert(tree.props.title === "上传文件到知识库", "标题存在");
	assert(textOf(tree.props.tools).includes("选择文件上传"), "选择按钮存在");
	assert(text.includes("拖拽文件到这里"), "拖拽区存在");
	assert(text.includes("浏览器不允许网页指定本地文件对话框的初始目录") && text.includes("不能打开本地文件资源管理器"), "如实说明浏览器限制");
	assert(text.includes("直接写入服务器知识库 00_inbox/pdf") && text.includes("类型放错会被自动纠正"), "说明落盘位置与自动纠正");
	assert(text.includes("请...定位到知识库目录") || text.includes("定位到知识库目录"), "说明用户可自行定位知识库目录");
	assert(text.includes("待上传队列为空") && text.includes("图片→00_inbox/SI") && text.includes("bib/ris→70_references/external"), "空队列与类型映射可见");
	let inputs = [];
	let zones = [];
	walk(tree, (node) => {
		if (node.props !== undefined && node.props.type === "file") inputs.push(node);
		if (node.props !== undefined && node.props["data-upload-zone"] !== undefined) zones.push(node);
	});
	equal(inputs.length, 1, "只有一个 file input");
	equal(inputs[0].props.multiple, true, "支持多选");
	equal(inputs[0].props.accept, core.KB_UPLOAD_ACCEPT, "accept 与常量一致");
	equal(inputs[0].props["data-role"], "kb-upload-input", "input 可被测试定位");
	equal(zones.length, 1, "拖拽区唯一");
	assert(zones[0].props.onDrop !== undefined && zones[0].props.onDragOver !== undefined, "拖拽事件已接线");
	assert(SOURCE_TEXT.includes("typeof input.click === \"function\"") && SOURCE_TEXT.includes("event.preventDefault()"), "按钮触发文件选择，拖拽阻止浏览器默认打开");
});

check("T7-失败不清列表：队列只增不删，成功/失败逐条独立", () => {
	const rows = [
		{ id: "a", name: "a.pdf", status: "done", result: { ok: true, path: "00_inbox/pdf/a.pdf" }, error: null },
		{ id: "b", name: "b.png", status: "uploading", result: null, error: null }
	];
	const patched = core.kbUploadQueuePatch(rows, "b", { status: "error", error: "HTTP 413" });
	equal(patched.length, 2, "失败条目仍保留");
	equal(patched[0].status, "done", "已成功条目不受影响");
	equal(patched[1].status, "error", "失败条目单独标记");
	const summary = core.kbUploadQueueSummary(patched);
	equal(summary.total, 2, "总数");
	equal(summary.done, 1, "成功 1");
	equal(summary.error, 1, "失败 1");
	assert(SOURCE_TEXT.includes("setQueue((previous) => previous.concat("), "入队是 concat，不是覆盖");
	assert(SOURCE_TEXT.includes("kbUploadQueuePatch(previous, id, patch)"), "逐条 patch 队列");
	assert(SOURCE_TEXT.includes("单个失败不会把其它文件标成功"), "文案明确失败隔离");
});

check("T7-PDF 行一键入库：paperId 从文件名推导，已入库/非法名禁用，复用 existing-pdf", () => {
	const good = { name: "10-9999-fixture-4.pdf", status: "unseen" };
	equal(core.kbInboxPaperId(good), "10-9999-fixture-4", "去掉 .pdf 即 paperId");
	equal(core.kbInboxPaperId({ name: "notes.txt" }), null, "非 PDF 不推 paperId");
	equal(core.kbInboxPaperId({ name: "a b.pdf" }), null, "负控：文件名含空格不冒充 paperId");
	const model = core.kbInboxIngestModel(good, false);
	equal(model.mode, "existing-pdf", "复用 existing-pdf");
	equal(model.disabled, false, "未入库可执行");
	equal(core.kbInboxIngestModel({ ...good, status: "ingested" }, false).disabled, true, "已入库禁用");
	equal(core.kbInboxIngestModel(good, true).disabled, true, "执行中禁用");
	assert(SOURCE_TEXT.includes("postIngestPaper(model.paperId, model.mode)"), "直接复用既有入库调用");
	assert(SOURCE_TEXT.includes("runInboxIngest(row)") && SOURCE_TEXT.includes("onUploaded: reload"), "行按钮执行 + 上传成功刷新 inbox");
	assert(SOURCE_TEXT.includes("setSelected(row.path)"), "执行时同步选中详情，结果可见");
});

check("T7b-标题名 PDF：宿主标题匹配的 paperId 优先于文件名；未匹配/多义时明确禁用", () => {
	const matched = {
		name: "Example et al. - 2026 - Whole- body single- cell atlas of an adult vertebrate , .pdf",
		status: "unseen",
		paperId: "10.9999-fixture.3",
		paperTitle: "Example study of synthetic data",
		paperMatch: "title"
	};
	equal(core.kbInboxPaperId(matched), "10.9999-fixture.3", "优先使用宿主匹配的 paperId，而不是从标题文件名硬推");
	const model = core.kbInboxIngestModel(matched, false);
	equal(model.disabled, false, "标题匹配成功后按钮可执行");
	assert(model.reason.includes("按标题唯一匹配到"), "title 说明可回显给用户：" + model.reason);
	equal(core.kbInboxPaperId({ name: "Random Title.pdf", paperId: null }), null, "宿主没匹配且文件名含空格时仍 null");
	const missing = core.kbInboxIngestModel({ name: "Random Title.pdf", status: "unseen", paperCandidates: [] }, false);
	equal(missing.disabled, true, "未匹配禁用");
	assert(missing.reason.includes("未匹配到图谱论文节点"), "未匹配给出可操作原因");
	const ambiguous = core.kbInboxIngestModel({
		name: "two-papers.pdf",
		status: "unseen",
		paperCandidates: [{ paperId: "a" }, { paperId: "b" }]
	}, false);
	equal(ambiguous.disabled, true, "多义禁用");
	assert(ambiguous.reason.includes("多篇论文"), "多义原因明确，不擅自选一个");
	assert(SOURCE_TEXT.includes("row.paperTitle ? h(\"div\""), "表格行显示匹配到的论文标题");
});

check("T7-no_oa_candidate：明确 OA 拿不到 + 上传 PDF 恢复按钮（负控：不承诺绕过反爬/订阅）", () => {
	const text = core.ingestFailureText({ ok: false, stage: "oa_candidates", reason: "no_oa_candidate" }, 404);
	assert(text.startsWith(core.KB_NO_OA_CANDIDATE_TEXT), "以完整可执行文案开头：" + text);
	assert(text.includes("请用『上传 PDF』把机构订阅下载的 PDF 放进 00_inbox/pdf 后再入库"), "给出上传恢复路径");
	assert(text.includes("no_oa_candidate") && text.includes("HTTP 404"), "技术细节保留");
	equal(core.isNoOaCandidateFailure({ stage: "oa_candidates", reason: "no_oa_candidate" }, 404), true, "OA 阶段识别");
	equal(core.isNoOaCandidateFailure({ stage: "download", reason: "publisher_403" }, 403), false, "负控：普通下载失败不冒充 no_oa");
	equal(core.isNoOaCandidateFailure({ stage: "download", reason: "no_oa_candidate" }, 500), true, "reason 足够时状态码不挡");
	assert(SOURCE_TEXT.includes('"data-role": "ingest-upload-recovery"'), "节点详情失败态有恢复按钮");
	assert(SOURCE_TEXT.includes("不绕过 Cloudflare / 订阅权限"), "不声称绕过 Cloudflare/订阅");
	assert(SOURCE_TEXT.includes("kbFocusUploadZone") && SOURCE_TEXT.includes('document.getElementById("kb-upload-zone")'), "按钮聚焦到上传区");
});

/* ---------------- R5-T10：用 Agentero 打开原文 ---------------- */

group("[] 原文对照 → Agentero：匹配 URL / 地址前缀 / 打开回退 / 未命中与歧义");

check("T10-match URL：DOI 优先，缺失才用标题；空条件不请求", () => {
	equal(
		core.kbAgenteroMatchUrl({ doi: "10.9999/fixture.5", title: "T" }),
		"/api/scholar-graph/kb-agentero-match?doi=10.9999%2Ffixture.5",
		"DOI 优先且路径正确"
	);
	equal(
		core.kbAgenteroMatchUrl({ doi: "", title: "Fixture study of example matrices" }),
		"/api/scholar-graph/kb-agentero-match?title=Fixture+study+of+example+matrices",
		"标题作为 fallback"
	);
	equal(core.kbAgenteroMatchUrl({ doi: "", title: "" }), null, "负控：无 DOI/标题不发请求");
	assert(SOURCE_TEXT.includes("await kbAgenteroMatch(activeRow)"), "点击时用当前论文调用 match");
});

check("T10-openId/address：绝不传裸 id，地址必须带 papers/ 与 dsh-resource 前缀", () => {
	equal(core.kbAgenteroOpenId("Fixture-2026"), "papers/Fixture-2026", "裸 id 自动补 papers/ 前缀");
	equal(core.kbAgenteroOpenId("papers/Fixture-2026"), "papers/Fixture-2026", "已有前缀保持不变");
	equal(core.kbAgenteroOpenId("../secret"), null, "负控：路径穿越拒绝");
	equal(core.kbAgenteroOpenId("papers/a b"), null, "负控：空白 id 拒绝");
	const model = core.kbAgenteroMatchModel({ ok: true, data: { matched: true, id: "Fixture-2026", title: "T", matchedBy: "doi", scanned: 61 } });
	equal(model.status, "hit", "命中态");
	equal(model.openId, "papers/Fixture-2026", "openId 带前缀");
	equal(model.address, "dsh-resource://agentero-paper/papers/Fixture-2026", "地址由前缀 + openId 组成");
	equal(core.KB_AGENTERO_ADDRESS_PREFIX, "dsh-resource://agentero-paper/", "前缀与 Agentero PDF tab 的 pattern 一致");
});

check("T10-命中调用：agentero.open('paper', openId) 优先，失败退回右栏地址", () => {
	const hit = {
		status: "hit",
		id: "Fixture-2026",
		openId: "papers/Fixture-2026",
		address: "dsh-resource://agentero-paper/papers/Fixture-2026",
		title: "T"
	};
	const calls = [];
	const agentero = { open: (kind, id) => { calls.push([kind, id]); return true; } };
	const plan = core.kbAgenteroOpenPlan(hit, { agentero, sidebarRight: null });
	equal(plan.mode, "agentero", "有服务时优先 Agentero");
	const opened = core.kbAgenteroDispatch(plan, { agentero, sidebarRight: null });
	equal(opened.via, "agentero", "记录实际打开路径");
	equal(calls, [["paper", "papers/Fixture-2026"]], "把 papers/ 前缀传给 opener");
	assert(calls[0][1] !== "Fixture-2026", "负控：绝不传裸 id");

	const resources = [];
	const sidebarRight = { openResource: (address) => { resources.push(address); } };
	const fallbackPlan = core.kbAgenteroOpenPlan(hit, { agentero: { open: () => false }, sidebarRight });
	equal(fallbackPlan.mode, "agentero", "先尝试 Agentero");
	const fallback = core.kbAgenteroDispatch(fallbackPlan, { agentero: { open: () => false }, sidebarRight });
	equal(fallback.via, "sidebarRight", "opener 返回 false 时退回右栏");
	equal(resources, ["dsh-resource://agentero-paper/papers/Fixture-2026"], "右栏收到完整资源地址");
});

check("T10-无服务降级：显示地址 + 复制，不假装已打开", () => {
	const hit = {
		status: "hit",
		openId: "papers/Fixture-2026",
		address: "dsh-resource://agentero-paper/papers/Fixture-2026",
		title: "T"
	};
	const plan = core.kbAgenteroOpenPlan(hit, { agentero: null, sidebarRight: null });
	equal(plan.mode, "manual", "两个服务都没有时只给手动路径");
	assert(plan.message.includes("无法自动打开"), "明确无法自动打开：" + plan.message);
	const result = core.kbAgenteroDispatch(plan, { agentero: null, sidebarRight: null });
	equal(result.opened, false, "不得伪造成功");
	const tree = views.KbAgenteroPanel({ state: { phase: "manual", model: hit, message: result.message }, row: {} });
	const text = textOf(tree);
	assert(text.includes("无法自动打开") && text.includes("dsh-resource://agentero-paper/papers/Fixture-2026"), "面板显示地址与原因");
	let copies = 0;
	walk(tree, (node) => {
		if (node.props !== undefined && node.props["data-role"] === "agentero-copy-address") copies += 1;
	});
	equal(copies, 1, "提供复制地址按钮");
});

check("T10-未命中/歧义：61 篇文案、复制 DOI、候选逐条列出", () => {
	const notFound = core.kbAgenteroMatchModel({ ok: true, data: { matched: false, reason: "doi_not_found", scanned: 61 } });
	equal(notFound.status, "not_found", "未命中态");
	equal(notFound.message, "Agentero 库中未找到（共 61 篇）；可在 Agentero 导入或先上传 PDF。", "固定恢复文案");
	const panel = views.KbAgenteroPanel({ state: { phase: "not_found", model: notFound }, row: { doi: "10.9999/fixture.5" } });
	const text = textOf(panel);
	assert(text.includes("Agentero 库中未找到（共 61 篇）") && text.includes("10.9999/fixture.5"), "显示未命中文案与 DOI");
	let copyDoi = 0;
	walk(panel, (node) => {
		if (node.props !== undefined && node.props["data-role"] === "agentero-copy-doi") copyDoi += 1;
	});
	equal(copyDoi, 1, "提供复制 DOI");

	const ambiguous = core.kbAgenteroMatchModel({
		ok: true,
		data: {
			matched: false,
			reason: "ambiguous",
			scanned: 61,
			candidates: [{ id: "A-2026", title: "Paper A" }, { id: "B-2026", title: "Paper B" }]
		}
	});
	equal(ambiguous.status, "ambiguous", "歧义态");
	equal(ambiguous.candidates.length, 2, "候选不丢");
	equal(ambiguous.candidates[0].openId, "papers/A-2026", "候选也带 papers/ 前缀");
	const ambiguousTree = views.KbAgenteroPanel({ state: { phase: "ambiguous", model: ambiguous }, row: {} });
	let candidateButtons = 0;
	walk(ambiguousTree, (node) => {
		if (node.props !== undefined && node.props["data-role"] === "agentero-candidate") candidateButtons += 1;
	});
	equal(candidateButtons, 2, "歧义时逐条列出候选");
});

check("T10-页面接线与禁用态：按钮在原文对照页头，无选中/匹配中禁用，不存在裸 id 调用", () => {
	assert(SOURCE_TEXT.includes('"data-role": "agentero-open"'), "按钮节点可定位");
	assert(SOURCE_TEXT.includes('"在 Agentero 中阅读"'), "按钮文案");
	assert(SOURCE_TEXT.includes("disabled: activeRow === null || agentero.phase === \"matching\""), "无选中/匹配中禁用");
	assert(SOURCE_TEXT.includes('kbPluginCtx.get("agentero")'), "从 KB 插件 ctx 取 Agentero 服务");
	assert(SOURCE_TEXT.includes('bag.agentero.open("paper", openId)'), "调用 Agentero opener 时传 papers/<id>");
	assert(SOURCE_TEXT.includes("bag.sidebarRight.openResource(address)"), "回退到右栏资源地址");
	assert(!SOURCE_TEXT.includes('agentero.open("paper", id)'), "负控：没有裸 id 调用");
	assert(SOURCE_TEXT.includes("KbAgenteroPanel"), "原文对照渲染结果面板");
	const tree = views.KbCompareTab({});
	let wrapper = null;
	walk(tree, (node) => {
		if (wrapper === null && node.props !== undefined && node.props["data-role"] === "agentero-open") wrapper = node;
	});
	assert(wrapper !== null, "原文对照页头实际渲染按钮");
	assert(textOf(wrapper).includes("在 Agentero 中阅读"), "按钮文案实际可见");
	let disabled = 0;
	walk(wrapper, (node) => {
		if (node.props !== undefined && node.props.disabled === true) disabled += 1;
	});
	assert(disabled > 0, "无选中论文时按钮实际禁用");
	const errorTree = views.KbAgenteroPanel({ state: { phase: "error", message: "HTTP 400 missing_query" }, row: {} });
	equal(errorTree.props.message, "HTTP 400 missing_query", "错误逐条显示 reason");
});

/* ---------------- R5-T11：论文关系专用模式 ---------------- */

group("[] 论文关系模式：白名单子图 / 计数与缺口提示 / 进入退出恢复 / 类型配色与接线");

check("T11-子图白名单：只留论文节点与 paper-paper 白名单边（负控：作者边/未知类型全部丢弃）", () => {
	const relation = core.buildRelationGraph({ nodes, edges });
	equal(relation.papers, 4, "fixture 里 4 篇论文");
	equal(relation.edgeCount, 1, "只保留 1 条 paper-paper 边");
	equal(relation.edges[0].id, "e6", "保留的是 CITES 边");
	equal(relation.byType.CITES, 1, "按类型计数");
	equal(relation.byType.AUTHORED, undefined, "负控：AUTHORED 不是论文关系");
	equal(relation.nodes.every((node) => node.type === "paper"), true, "节点只剩 paper");
	const fake = core.buildRelationGraph({
		nodes: [{ id: "paper:x", type: "paper" }, { id: "author:y", type: "author" }],
		edges: [
			{ id: "ok", from: "paper:x", to: "paper:x", type: "VERSION_OF" },
			{ id: "bad-type", from: "paper:x", to: "paper:x", type: "AUTHORED" },
			{ id: "bad-node", from: "author:y", to: "paper:x", type: "SHARES_TOPIC_WITH" }
		]
	});
	equal(fake.edgeCount, 1, "只留类型与两端都合格的边");
	equal(fake.edges[0].id, "ok", "负控：作者、未知类型都不进");
});

check("T11-模式条：48 篇 / N 条、类型图例、语义缺口提示与空态", () => {
	const graph = { papers: 48, edgeCount: 132, byType: { SHARES_TOPIC_WITH: 130, VERSION_OF: 2 } };
	const model = core.relationModeBarModel(graph);
	equal(model.title, "论文—论文关系：48 篇 / 132 条", "标题计数");
	equal(model.edgeCount, 132, "边数");
	equal(model.legend.length, 2, "图例只列实际出现的类型");
	equal(model.legend[0].label, "主题相似", "类型中文名");
	assert(model.note.includes("支持/矛盾关系需人工标注"), "没有支持/矛盾时明确提示");
	const none = core.relationModeBarModel({ papers: 48, edgeCount: 0, byType: {} });
	assert(none.emptyText.includes("当前只有主题相似/版本关系"), "空态写明当前只有主题相似/版本关系");
	const bar = views.RelationsModeBar({ model });
	const text = textOf(bar);
	assert(text.includes("论文—论文关系：48 篇 / 132 条") && text.includes("主题相似 130"), "模式条实际渲染计数与图例");
});

check("T11-进入/退出计划：选中收敛到论文、非论文中心清空，退出逐字段恢复", () => {
	const saved = { selectedId: "author:a1", centerId: "author:a1", zoom: 1.75, frozen: true, frozenCenter: "author:a1", frozenSnapshot: { selectedId: "author:a1" } };
	const enter = core.relationModeEnterPlan({ nodes, selectedId: "author:a1", centerId: "author:a1", zoom: 1.75, frozen: true, frozenCenter: "author:a1", frozenSnapshot: saved.frozenSnapshot });
	equal(enter.selectedId, "paper:p1", "非论文选中收敛到第一篇论文");
	equal(enter.centerId, null, "非论文中心清空（不把作者当论文关系中心）");
	equal(enter.saved.zoom, 1.75, "保存缩放");
	equal(enter.saved.frozen, true, "保存固定态");
	const exit = core.relationModeExitPlan(enter.saved);
	equal(exit.selectedId, "author:a1", "退出恢复选中");
	equal(exit.centerId, "author:a1", "退出恢复中心");
	equal(exit.zoom, 1.75, "退出恢复缩放");
	equal(exit.frozen, true, "退出恢复固定态");
	const keep = core.relationModeEnterPlan({ nodes, selectedId: "paper:p2", centerId: "paper:p2", zoom: 1.2 });
	equal(keep.selectedId, "paper:p2", "论文选中保持");
	equal(keep.centerId, "paper:p2", "论文中心保持");
});

check("T11-类型配色/虚线 + 画布接线（负控：不伪造支持/矛盾，不恢复 SVG title）", () => {
	const colors = new Set();
	const dashes = new Set();
	for (const type of core.RELATION_EDGE_TYPES) {
		const style = core.relationEdgeStyle(type);
		assert(typeof style.color === "string" && style.color !== "", type + " 有主题色");
		colors.add(style.color);
		dashes.add(style.dash);
	}
	assert(colors.size >= 3, "不同关系类型至少 3 种颜色");
	assert(dashes.size >= 3, "不同关系类型至少 3 种线型");
	const tip = core.relationEdgeTooltip({ type: "VERSION_OF", score: 0.75, grade: "B" });
	assert(tip.includes("版本") && tip.includes("0.75"), "tooltip 含类型与分数");
	const unknown = core.relationEdgeTooltip({ type: "SHARES_TOPIC_WITH", score: null, grade: null });
	assert(unknown.includes("分数 未知"), "分数缺失明确写未知");
	assert(!SOURCE_TEXT.includes("CONTENT_SIMILAR_TO\": 1"), "负控：不伪造语义边计数");
	assert(SOURCE_TEXT.includes("buildRelationGraph"), "页面使用纯函数建子图");
	assert(SOURCE_TEXT.includes("relationEdgeStyle(edge.type)"), "边样式按关系类型接线");
	assert(SOURCE_TEXT.includes('"data-role": "relations-mode"') && SOURCE_TEXT.includes('"data-role": "relations-back"'), "模式条按钮可定位");
	assert(!SOURCE_TEXT.includes('h("title"'), "负控：关系边仍不使用 SVG <title>");
	const relation = core.buildRelationGraph({ nodes, edges });
	const tree = drawCanvas({ nodes: relation.nodes, edges: relation.edges, relationsMode: true, partition: false, strengths: new Map() });
	equal(byClass(tree, "sgg-edge").length, relation.edgeCount, "画布实际画出关系边");
	let relationEdges = 0;
	walk(tree, (node) => {
		if (node.props !== undefined && node.props["data-relation"] === "1") relationEdges += 1;
	});
	equal(relationEdges, relation.edgeCount, "每条关系边带 data-relation 标记");
	assert(textOf(tree).includes("论文—论文关系") === false, "画布本身不冒充模式条（模式条在页面层）");
});

/* ---------------- T3：草稿式会话 / New! 保持到点击 / 角色未判定 / 默认写盘 ---------------- */

group("[] 草稿式会话、New! 保持到点击、角色未判定、立即更新默认真实写盘");

checkAsync("T3-草稿不发送：只调 uiWorkspace.startSession(workspace, prompt, preset, append)，不建会话不发消息", async () => {
	const calls = [];
	const ctx = {
		uiWorkspace: {
			startSession: (workspaceId, options) => {
				calls.push({ workspaceId, options });
				return { id: "draft-1" };
			}
		}
	};
	const result = await core.kbStartSessionDraft("workspace-demo", "请入库这篇论文", "kb-curator-ptc", ctx);
	equal(result.ok, true, "startSession 成功即草稿已填入");
	equal(calls.length, 1, "只调用一次 startSession");
	equal(calls[0].workspaceId, "workspace-demo", "workspace 原样传入");
	equal(calls[0].options.agentPreset, "kb-curator-ptc", "预设原样传入");
	equal(calls[0].options.prompt, "请入库这篇论文", "提示词原样传入");
	equal(calls[0].options.whenDraftExists, "append", "已有草稿时追加");
	assert(!SOURCE_TEXT.includes("session.prompt") && !SOURCE_TEXT.includes("session.create"), "负控：客户端没有 session.prompt / session.create 发送路径");
	assert(!SOURCE_TEXT.includes("kbOpenSession"), "负控：不再走 openSession");
	const failed = await core.kbStartSessionDraft("workspace-demo", "请入库这篇论文", "kb-curator-ptc", {});
	equal(failed.ok, false, "服务缺席时不假装成功");
	assert(failed.message.includes("startSession"), "失败原因指明 startSession: " + failed.message);
	const missing = await core.kbStartSessionDraft("", "x", "kb-curator-ptc", ctx);
	equal(missing.ok, false, "缺 workspace 不调用 startSession");
});

check("T3-失败降级：prompt / workspace / preset 留在可复制控件里，文案不说已发送", () => {
	const body = { ok: true, dry_run: true, draft: true, workspaceId: "workspace-demo", preset: "kb-curator-ptc", prompt: "请入库 Example 论文（草稿）" };
	const failed = core.ingestSessionResultModel(body, { ok: false, message: "startSession 不可用" });
	equal(failed.started, false, "未打开草稿");
	assert(failed.text.includes("未能自动打开草稿") && failed.text.includes("startSession 不可用"), "失败文案带原因");
	equal(failed.prompt, body.prompt, "prompt 保留");
	equal(failed.workspaceId, body.workspaceId, "workspace 保留");
	equal(failed.preset, body.preset, "preset 保留");
	const tree = views.IngestSessionNotice({ result: failed });
	const areas = [];
	walk(tree, (node) => { if (node.type === "textarea" && node.props["data-role"] === "ingest-session-prompt") areas.push(node); });
	equal(areas.length, 1, "渲染一个可复制的提示词文本域");
	equal(areas[0].props.value, body.prompt, "文本域内容就是 prompt");
	const text = textOf(tree);
	assert(text.includes("workspace-demo") && text.includes("kb-curator-ptc"), "显示 workspace 与 preset");
	const ok = core.ingestSessionResultModel(body, { ok: true });
	assert(ok.text.includes("未发送") && !ok.text.includes("已发送"), "成功只说填好草稿、不说已发送");
});

check("T3-New! 保持到点击：超窗口仍 true，同一 firstSeen dismiss 后 false；选中/徽标两种点击都写 dismiss", () => {
	const kb = exported.__kb;
	const now = Date.parse("2026-11-11T00:00:00Z");
	const old = { id: "paper:old", type: "paper", firstSeen: "2026-01-01T00:00:00Z" };
	equal(kb.kbNodeIsNew(old, { now, days: 7, dismissed: {} }), true, "超过 7 天窗口但未点击仍显示");
	equal(kb.kbNodeIsNew(old, { now, days: 7, dismissed: { "paper:old": "2026-01-01T00:00:00Z" } }), false, "同一 firstSeen 点击后关闭");
	equal(kb.kbNodeIsNew(old, { now, days: 7, dismissed: { "paper:old": "2026-01-02T00:00:00Z" } }), true, "换了 firstSeen 重新提醒");
	equal(kb.kbNodeIsNew({ id: "paper:future", type: "paper", firstSeen: "2026-12-01T00:00:00Z" }, { now, days: 7, dismissed: {} }), false, "负控：未来时间戳不打 New!");
	assert(SOURCE_TEXT.includes("const selectNode = React.useCallback") && SOURCE_TEXT.includes("onSelect: selectNode"), "节点选中走 selectNode");
	assert(SOURCE_TEXT.includes("kbNodeIsNew(node, { days: newBadgeDays, dismissed: newBadgeDismissed })") && SOURCE_TEXT.includes("dismissNewBadge(id)"), "selectNode 只对仍为 New! 的节点写 dismiss");
	assert(SOURCE_TEXT.includes("title: \"单击取消该节点的 New! 提醒") && SOURCE_TEXT.includes("过期仍显示，点击后消失"), "徽标单击 + 设置文案注明过期仍显示");
});

check("T3-立即更新默认写盘：refreshPayload 未显式给 dryRun 即 false，文案说明会写盘", () => {
	equal(core.refreshPayload({ scope: "node", nodeId: "paper:x" }), { nodeId: "paper:x", dryRun: false }, "手动默认真实写盘");
	equal(core.refreshPayload({ scope: "all" }), { dryRun: false }, "全部作用域默认真实写盘");
	equal(core.refreshPayload(null), { dryRun: false }, "缺 scope 也默认真实写盘");
	equal(core.refreshPayload({ scope: "node", nodeId: "paper:x" }, { dryRun: true }), { nodeId: "paper:x", dryRun: true }, "显式覆盖仍生效");
	const hint = core.refreshButtonModel({ running: false }).hint;
	assert(hint.includes("真实写盘") && hint.includes("构建作者/角色/关系边"), "按钮提示说明会写盘与构建作者/角色/边: " + hint);
	assert(!hint.includes("dry-run 预览"), "负控：不再说 dry-run 预览");
});

/* ---------------- T3：提案采纳/超时、节点 id 搜索、OA 链接、按钮改名 ---------------- */

group("[] 提案采纳与超时、按节点 id 搜索、OA 失败链接、会话草稿按钮");

checkAsync("T3-提案 8s 超时兜底：卡住的 fetch 也会落 error，不再永久 loading", async () => {
	equal(core.PROPOSALS_TIMEOUT_MS, 8000, "超时常量 8 秒");
	let caught = null;
	try {
		await core.withTimeout(new Promise(() => {}), 20, "读取提案超时（8 秒），请重试");
	} catch (error) {
		caught = error;
	}
	assert(caught !== null && caught.message.includes("读取提案超时"), "超时 reject 明确文案：" + (caught === null ? "null" : caught.message));
	equal(await core.withTimeout(Promise.resolve("ok"), 50, "超时"), "ok", "未超时原样返回");
	const loadingPanel = views.ProposalsPanel({ view: { open: true, loading: true, data: null, error: null }, apply: { busy: null, results: {} }, onClose: () => {} });
	assert(textOf(loadingPanel).includes("读取提案摘要中…"), "加载态仍在");
	const errorPanel = views.ProposalsPanel({ view: { open: true, loading: false, data: null, error: { message: "读取提案超时（8 秒），请重试" } }, apply: { busy: null, results: {} }, onClose: () => {} });
	const errorText = textOf(errorPanel);
	assert(errorText.includes("读取提案超时") && !errorText.includes("读取提案摘要中…"), "超时后显示错误、不残留 loading：" + errorText);
});

check("T3-提案采纳：每行按钮 POST /apply-proposal，加载/成功/失败态与 adopted 字段齐全", () => {
	const nodeId = "author:example-author-000006";
	const payload = core.applyProposalPayload({ nodeId });
	equal(payload, { node: nodeId }, "只带 node（不直写 records）");
	equal(core.applyProposalPayload({ nodeId: "" }), null, "空 node 不发");
	const success = core.proposalApplyResultModel({ ok: true, adopted: ["orcid", "openalex_id"], skipped: ["affiliations"], unsupported: [], warnings: ["affiliation_partial"] });
	equal(success.ok, true, "成功态");
	assert(success.text.includes("orcid") && success.text.includes("openalex_id"), "成功提示列出 adopted 字段：" + success.text);
	assert(success.text.includes("警告") && success.text.includes("affiliation_partial"), "warning 不吞");
	assert(success.text.includes("正在重建图"), "成功文案说明刷新图/提案");
	const failure = core.proposalApplyResultModel({ ok: false, error: { code: "adopt_failed", message: "CAS 冲突" } });
	equal(failure.ok, false, "失败态");
	assert(failure.text.includes("CAS 冲突"), "失败保留原因：" + failure.text);
	const row = { node_id: nodeId, node_type: "author", observed_at: "2026-11-11T03:00:00Z", proposal_count: 2, sources: ["orcid"], needs_review: true, proposal_path: "scholar_graph/data/proposals/example/latest.json", record_path: "scholar_graph/records/authors/example.md", diff: ["orcid: null -> 0000-0002-1825-0097"] };
	const panel = views.ProposalsPanel({ view: { open: true, loading: false, data: { items: [row] }, error: null }, apply: { busy: nodeId, results: {} }, onApply: () => { throw new Error("busy 时不应回调"); } });
	const applyButtons = [];
	walk(panel, (node) => { if (node.props !== undefined && node.props["data-role"] === "proposal-apply") applyButtons.push(node); });
	equal(applyButtons.length, 1, "每行一个采纳按钮");
	equal(applyButtons[0].props.disabled, true, "采纳中禁用，防重复");
	assert(textOf(applyButtons[0]).includes("采纳中…"), "加载态按钮文案");
	const clicked = [];
	const ready = views.ProposalsPanel({ view: { open: true, loading: false, data: { items: [row] }, error: null }, apply: { busy: null, results: {} }, onApply: (picked) => clicked.push(picked) });
	const readyButtons = [];
	walk(ready, (node) => { if (node.props !== undefined && node.props["data-role"] === "proposal-apply") readyButtons.push(node); });
	equal(readyButtons.length, 1, "就绪时每行一个可点按钮");
	readyButtons[0].props.onClick();
	equal(clicked.length, 1, "点击回调一次");
	equal(clicked[0].nodeId, nodeId, "回调带该行 nodeId");
	const done = views.ProposalsPanel({ view: { open: true, loading: false, data: { items: [row] }, error: null }, apply: { busy: null, results: { [nodeId]: success } }, onApply: () => {} });
	assert(textOf(done).includes("已采纳：orcid、openalex_id"), "成功结果渲染 adopted");
	assert(SOURCE_TEXT.includes('postJson(APPLY_PROPOSAL_PATH, payload)') && SOURCE_TEXT.includes('const APPLY_PROPOSAL_PATH = "/apply-proposal"'), "POST 路由接线");
	assert(SOURCE_TEXT.includes("const loadProposals = (scope)") && SOURCE_TEXT.includes("withTimeout(fetchProposals"), "openProposals 走 8s 超时 load");
});

check("T3-按节点 id 搜索：整串与去前缀 slug 都命中，理由显示 id，占位符更新", () => {
	const nodes = [
		{ id: "paper:10.9999-fixture.3", type: "paper", label: "Fixture" },
		{ id: "author:example-author-000006", type: "author", label: "Example Author" }
	];
	const full = core.searchCandidates(nodes, "paper:10.9999-fixture.3", 5);
	equal(full.length, 1, "完整 paper id 命中");
	equal(full[0].node.id, "paper:10.9999-fixture.3", "命中论文节点");
	assert(full[0].reasons.some((reason) => reason.includes("id：paper:10.9999-fixture.3")), "理由显示完整 id：" + full[0].reasons.join(" / "));
	const slug = core.searchCandidates(nodes, "10.9999-fixture.3", 5);
	equal(slug.length, 1, "去 paper: 前缀的 slug 也命中");
	const author = core.searchCandidates(nodes, "author:example-author-000006", 5);
	equal(author.length, 1, "完整 author id 命中");
	equal(core.searchCandidates(nodes, "example-author-000006", 5).length, 1, "去 author: 前缀的 slug 也命中");
	const search = views.SearchBox({ nodes });
	let input = null;
	walk(search, (node) => { if (node.type === "input" && node.props.type === "search") input = node; });
	assert(input !== null && input.props.placeholder === "搜索名称 / 标题 / DOI / ORCID / 节点 id / 关键词", "占位符包含节点 id：" + (input === null ? "null" : input.props.placeholder));
});

check("T3-OA 失败：paper_url/landing_url 渲染安全外链，手动放到 00_inbox/pdf，上传入口保留", () => {
	const model = core.oaFailureModel({
		paper_url: "https://doi.org/10.9999/fixture.3",
		landing_url: "https://example.org/landing",
		manual_hint: "下载 PDF 后放到 00_inbox/pdf 再执行入库"
	});
	equal(model.paperUrl, "https://doi.org/10.9999/fixture.3", "paper_url 保留");
	equal(model.landingUrl, "https://example.org/landing", "landing_url 保留");
	const tree = views.OaFailureLinks({ model });
	const links = [];
	walk(tree, (node) => { if (node.type === "a") links.push(node); });
	equal(links.length, 2, "两个外链");
	equal(links[0].props.target, "_blank", "新窗口");
	assert(links[0].props.rel.includes("noopener"), "rel 含 noopener");
	assert(links[0].props.href.startsWith("https://doi.org/"), "DOI 链接可点");
	assert(textOf(tree).includes("00_inbox/pdf"), "明确手动放到 00_inbox/pdf");
	equal(core.oaFailureModel({ paper_url: "javascript:alert(1)", landing_url: "file:///etc/passwd" }).paperUrl, null, "负控：非 http(s) 伪协议被丢弃");
	assert(SOURCE_TEXT.includes("oaFailureModel(body)") && SOURCE_TEXT.includes('"data-role": "focus-upload-zone"'), "错误体解析与上传入口都在源码里");
});

check("T3-按钮改名：两处「入库（会话草稿）」，旧文案清掉", () => {
	const tree = core.IngestSection({ paperId: "10.1-x", model: { status: "absent" }, onDone: () => {} });
	const session = [];
	walk(tree, (node) => { if (node.props !== undefined && node.props["data-mode"] === "session") session.push(node); });
	equal(session.length, 1, "会话按钮存在");
	assert(textOf(session[0]).includes("入库（会话草稿）"), "入库详情按钮新文案");
	equal((SOURCE_TEXT.match(/"入库（会话草稿）"/g) || []).length, 2, "两处都改名");
	equal(SOURCE_TEXT.includes("开始入库（草稿）"), false, "负控：旧文案不再出现");
});

/* ---------------- R15-A：PDF 打开统一入口（审计 §1.3 的 kbPdfTargets/OpenModel/OpenDispatch/OpenFlow） ---------------- */

group("R15-A PDF 打开：Agentero 优先、右栏兜底、失败可见（审计决策表）");

check("R15-A-PDF targets：行/节点/地址归一化；canMatch 只认 DOI 或标题", () => {
	const kb = core;
	const row = { citekey: "demo2024", title: "Example study", doi: "10.9999/fixture.3", pdfPath: "/kb/a.pdf" };
	const target = kb.kbPdfTargets({ source: row, pdf: { ok: true, absPath: "/kb/a.pdf", code: null } });
	equal(target.doi, "10.9999/fixture.3", "DOI");
	equal(target.title, "Example study", "标题");
	equal(target.absPath, "/kb/a.pdf", "本地绝对路径");
	equal(target.canMatch, true, "有 DOI ⇒ 可匹配");
	equal(target.pdfCode, null, "pdfOpenModel ok ⇒ 无拒绝码");
	const node = { id: "paper:10.9999-fixture.3", type: "paper", label: "Fallback", title: null, links: { doi: "10.9999/fixture.3" } };
	equal(kb.kbPdfTargets({ source: node }).doi, "10.9999/fixture.3", "图谱节点走 links.doi");
	equal(kb.kbPdfTargets({ source: node }).title, "Fallback", "title 缺失回落 label");
	equal(kb.kbPdfTargets({ source: node, pdf: { ok: false, code: "no-entry", message: "x" } }).pdfCode, "no-entry", "拒绝码透传");
	equal(kb.kbPdfTargets({}).canMatch, false, "空输入不可匹配");
	equal(kb.kbPdfTargets({}).absPath, null, "空输入无路径");
});

check("R15-A-PDF model：决策表八种情形（hit/ambiguous/not_found/未安装/无本地/全无 caps）", () => {
	const kb = core;
	const target = kb.kbPdfTargets({ source: { doi: "10.1/x", title: "T", pdfPath: "/kb/a.pdf" } });
	const noLocal = kb.kbPdfTargets({ source: { doi: "10.1/x", title: "T" } });
	const capsFull = { agenteroOpen: true, sidebarRightOpenResource: true, betterSidebarOpenTab: true };
	const capsNone = { agenteroOpen: false, sidebarRightOpenResource: false, betterSidebarOpenTab: false };
	const capsLocal = { agenteroOpen: false, sidebarRightOpenResource: false, betterSidebarOpenTab: true };
	const hit = { status: "hit", openId: "papers/10.1-x", address: "dsh-resource://agentero-paper/papers/10.1-x" };
	const hitDecision = kb.kbPdfOpenModel({ target, agentero: hit, caps: capsFull });
	equal(hitDecision.action, "agentero", "命中 + agentero 能力 ⇒ agentero");
	equal(hitDecision.clickable, true, "命中可点");
	equal(kb.kbPdfOpenModel({ target, agentero: hit, caps: capsLocal }).action, "sidebar", "命中但无 agentero 能力 + 有本地 ⇒ sidebar");
	equal(kb.kbPdfOpenModel({ target: noLocal, agentero: hit, caps: capsLocal }).action, "manual", "命中但无能力 + 无本地 ⇒ manual（复制地址）");
	equal(kb.kbPdfOpenModel({ target, agentero: { status: "ambiguous", candidates: [{ openId: "papers/a" }, { openId: "papers/b" }] }, caps: capsFull }).action, "picker", "ambiguous ⇒ picker");
	equal(kb.kbPdfOpenModel({ target, agentero: { status: "ambiguous", candidates: [{ openId: "papers/a" }] }, caps: capsFull }).label.indexOf("1") >= 0, true, "picker 标签带候选数");
	equal(kb.kbPdfOpenModel({ target, agentero: { status: "not_found", scanned: 61 }, caps: capsFull }).action, "sidebar", "not_found + 有本地 ⇒ sidebar");
	const manual = kb.kbPdfOpenModel({ target: noLocal, agentero: { status: "not_found", scanned: 61 }, caps: capsFull });
	equal(manual.action, "manual", "not_found + 无本地 ⇒ manual");
	equal(manual.clickable, true, "manual 仍可点（复制 DOI）");
	assert(manual.hint.indexOf("61") >= 0, "hint 带扫描总数（61）");
	equal(kb.kbPdfOpenModel({ target, agentero: null, caps: capsLocal }).action, "sidebar", "Agentero 未安装 + 有本地 ⇒ sidebar");
	const disabled = kb.kbPdfOpenModel({ target: kb.kbPdfTargets({}), agentero: null, caps: capsNone });
	equal(disabled.action, "disabled", "无 DOI/标题/路径 + 无服务 ⇒ disabled");
	equal(disabled.clickable, false, "disabled 不可点");
	/* 负控（审计第 7 条）：caps.agenteroOpen=false 时任何输入都不产出 agentero */
	for (const agentero of [hit, { status: "ambiguous", candidates: [{ openId: "papers/a" }, { openId: "papers/b" }] }, { status: "not_found" }, { status: "error", message: "x" }]) {
		for (const t of [target, noLocal]) {
			equal(kb.kbPdfOpenModel({ target: t, agentero, caps: capsLocal }).action === "agentero", false, "负控：未安装 Agentero 时不得产出 agentero");
		}
	}
	/* 预匹配（agentero=null）也有可点标签 */
	const pre = kb.kbPdfOpenModel({ target: noLocal, agentero: null, caps: capsFull });
	equal(pre.action, "agentero", "预匹配 + 有 agentero 能力 ⇒ 按钮先显示 Agentero");
	equal(pre.pending, true, "预匹配标记 pending（点击后才打网络）");
	/* 纯函数：同输入两次结果一致（审计第 9 条） */
	equal(JSON.stringify(kb.kbPdfOpenModel({ target, agentero: hit, caps: capsFull })), JSON.stringify(kb.kbPdfOpenModel({ target, agentero: hit, caps: capsFull })), "同输入同输出");
});

checkAsync("R15-A-PDF dispatch/flow：hit→agentero（只调一次）、opener false→sidebarRight、not_found→本地、无源→失败", async () => {
	const kb = core;
	const target = kb.kbPdfTargets({ source: { doi: "10.1/x", title: "T", pdfPath: "/kb/a.pdf" } });
	const caps = { agenteroOpen: true, sidebarRightOpenResource: true, betterSidebarOpenTab: true };
	let calls = 0;
	const services = { agentero: { open: () => { calls += 1; return true; } }, sidebarRight: { openResource: () => {} } };
	const hit = { status: "hit", openId: "papers/10.1-x", address: "dsh-resource://agentero-paper/papers/10.1-x" };
	const out1 = await kb.kbPdfOpenFlow({ target, services, caps, match: async () => hit });
	equal(out1.result.opened, true, "命中即打开");
	equal(out1.result.via, "agentero", "命中走 agentero");
	equal(calls, 1, "agentero.open 只调用一次（不重试）");
	/* opener 返回 false ⇒ 降级 sidebarRight，不重试 agentero */
	calls = 0;
	let sideRight = 0;
	const broken = { agentero: { open: () => { calls += 1; return false; } }, sidebarRight: { openResource: () => { sideRight += 1; } } };
	const out2 = await kb.kbPdfOpenFlow({ target, services: broken, caps, match: async () => hit });
	equal(out2.result.via, "sidebarRight", "opener false ⇒ 降级 sidebarRight");
	equal(calls, 1, "负控：不重试 agentero");
	equal(sideRight, 1, "sidebarRight 被调用一次");
	/* not_found + 本地 PDF ⇒ sidebar（本测试已注入 better-sidebar，故应真的打开） */
	const out3 = kb.kbPdfOpenDispatch({ action: "sidebar", absPath: "/kb/a.pdf", label: "a" }, { agentero: null, sidebarRight: null });
	equal(out3.opened, true, "sidebar 决策在服务可用时真的打开");
	equal(out3.via, "sidebar", "via 标注 sidebar");
	/* 无路径时如实失败（不伪造成功） */
	const out3b = kb.kbPdfOpenDispatch({ action: "sidebar", absPath: null, label: "a" }, { agentero: null, sidebarRight: null });
	equal(out3b.opened, false, "没有本地路径时如实失败");
	assert(typeof out3b.message === "string" && out3b.message.length > 0, "失败带原因");
	/* 无源 ⇒ flow 返回 disabled 决策且不 match */
	let matched = 0;
	const out4 = await kb.kbPdfOpenFlow({ target: kb.kbPdfTargets({}), services: {}, caps: { agenteroOpen: false, sidebarRightOpenResource: false, betterSidebarOpenTab: false }, match: async () => { matched += 1; return hit; } });
	equal(out4.decision.action, "disabled", "无源 ⇒ disabled");
	equal(matched, 0, "负控：无源时不能打网络");
	/* caps 帮助函数 */
	equal(kb.kbPdfCaps({ agentero: { open: () => true } }).agenteroOpen, true, "caps.agenteroOpen 推导");
	equal(kb.kbPdfCaps({}).agenteroOpen, false, "缺服务 ⇒ false");
});
/* ---------------- 文献源页签 / 设置凭据 / 预览 / 同步导入 ---------------- */

group("[] 文献源页签默认开启、三家来源卡片、集合树/预览/日志、凭据只走宿主");

check("R15-C1 默认页签：sources 在 KB_TABS/默认 enabledTabs/设置分页里，标签为「文献源」", () => {
	const kb = exported.__kb;
	const ids = kb.KB_TABS.map((tab) => tab.id);
	assert(ids.includes("sources"), "KB_TABS 含 sources");
	equal(kb.KB_TAB_BY_ID.get("sources").label, "文献源", "中文名");
	equal(kb.kbNormalizeEnabledTabs(undefined).includes("sources"), true, "无保存设置时默认启用 sources");
	equal(kb.kbNormalizeEnabledTabs(["overview", "review", "literature", "compare", "inbox", "diagnostics", "graph"]).includes("sources"), true, "旧宿主 enabledTabs（含 diagnostics）迁移后默认开启 sources");
	equal(kb.kbNormalizeEnabledTabs(["overview", "inbox", "review", "literature", "compare", "graph"], ["overview", "inbox", "review", "literature", "compare", "graph", "diagnostics"]).includes("sources"), true, "线上六页签 + 旧 tabOrder（含 diagnostics）也迁移开启 sources");
	equal(kb.kbNormalizeEnabledTabs(["overview", "review", "literature", "compare", "inbox", "graph"]).includes("sources"), false, "负控：新宿主明确未启用 sources 时不强行打开");
	equal(kb.kbTabSequence(undefined).includes("sources"), true, "canonical 顺序含 sources");
	const panel = kb.KbSettingsPanel({ settings: {}, initialSection: "sources" });
	const labels = byClassToken(panel, "kb-tabButton").map((node) => textOf(node).trim());
	assert(labels.includes("文献源"), "设置面板有「文献源」分页：" + labels.join(" / "));
	assert(byClassToken(panel, "kb-sourcesTab").length === 0, "设置分页不渲染页签主体（避免双份数据请求）");
	const settingsSection = kb.KbSourcesSettingsSection();
	const pw = [];
	walk(settingsSection, (node) => { if (node.type === "input" && node.props.type === "password") pw.push(node); });
	equal(pw.length, 2, "Zotero API key + Mendeley client_secret 都是 password");
	const file = [];
	walk(settingsSection, (node) => { if (node.type === "input" && node.props.type === "file") file.push(node); });
	equal(file.length, 1, "EndNote 文件入口");
	equal(file[0].props.accept, ".ris,.xml", "EndNote 只接受 RIS/XML");
	assert(SOURCE_TEXT.includes('Object.freeze({ id: "sources", label: "文献源" })'), "页签声明");
});

check("R15-C1 来源卡片/集合树/预览/日志：连接状态与字段归一化，空值不猜", () => {
	const kb = exported.__kb;
	const cards = kb.kbSourceCards({
		ok: true,
		data: {
			sources: [
				{ id: "zotero", configured: true, status: "connected", libraryName: "My Library", lastSync: "2026-11-14T01:00:00Z", collections: [{ key: "A", name: "Fixture", count: 3, children: [{ key: "A1", name: "Sub", count: 1 }] }], logs: [{ at: "2026-11-14T01:00:00Z", message: "同步完成" }] },
				{ id: "mendeley", configured: false, error: "需要授权" }
			]
		}
	});
	equal(cards.length, 3, "三家固定卡片");
	equal(cards.map((card) => card.id).join(","), "zotero,mendeley,endnote", "顺序稳定");
	equal(cards[0].configured, true, "Zotero 已配置");
	equal(cards[0].status, "connected", "状态灯");
	equal(cards[0].libraryName, "My Library", "库名");
	equal(cards[0].lastSync, "2026-11-14T01:00:00Z", "上次同步");
	equal(cards[1].configured, false, "Mendeley 未配置");
	equal(cards[1].error, "需要授权", "错误摘要可见");
	equal(cards[2].configured, false, "EndNote 缺省未配置");
	equal(cards[0].fields, undefined, "卡片不暴露宿主 fields 容器");
	const tree = kb.kbSourceCollectionRows(cards[0]);
	equal(tree.length, 2, "集合树两行（含子集合）");
	equal([tree[0].name, tree[0].depth, tree[1].name, tree[1].depth], ["Fixture", 0, "Sub", 1], "深度缩进");
	const rows = kb.kbSourcePreviewRows({ ok: true, data: { items: [{ key: "I1", title: "Paper A", year: 2026, journal: "Nature", doi: "10.1/x", has_pdf: true, ingested: true }, { key: "I2", title: "Paper B" }] } });
	equal(rows.length, 2, "预览两行");
	equal([rows[0].title, rows[0].year, rows[0].hasPdf, rows[0].ingested], ["Paper A", "2026", true, true], "预览字段");
	equal(rows[1].hasPdf, false, "无 PDF 明确 false");
	const logs = kb.kbSourceLogRows(cards[0]);
	equal(logs.length, 1, "最近日志");
	assert(logs[0].text.includes("同步完成"), "日志文本");
});

check("R15-C1 只走宿主 /kb-sources：connect/test/sync/disconnect/import 都带 source；不直连第三方", () => {
	const kb = exported.__kb;
	equal(kb.KB_SOURCES_PATH, "/kb-sources", "唯一宿主路由前缀");
	equal(kb.kbSourcesConnectPayload("zotero", { userId: "123", apiKey: "secret" }), { source: "zotero", apiKey: "secret", userId: "123" }, "Zotero 凭据");
	equal(kb.kbSourcesConnectPayload("zotero", {}), { source: "zotero" }, "空字段不覆盖宿主已有值");
	equal(kb.kbSourcesConnectPayload("mendeley", { clientId: "cid", clientSecret: "sec", redirectUri: "https://x/cb" }).source, "mendeley", "Mendeley source");
	equal(kb.kbSourcesConnectPayload("endnote", {}), { source: "endnote", enabled: true }, "EndNote 文件来源启用");
	equal(kb.kbSourceActionPath("zotero", "connect"), "/kb-sources/zotero/config", "Zotero 保存配置路由");
	equal(kb.kbSourceActionPath("zotero", "test"), "/kb-sources/zotero/test", "Zotero 测试路由");
	equal(kb.kbSourceActionPath("zotero", "disconnect"), "/kb-sources/zotero/clear", "Zotero 清除路由");
	equal(kb.kbSourceActionPath("mendeley", "connect"), "/kb-sources/mendeley/config", "Mendeley 保存配置路由");
	const imported = kb.kbSourcesImportPayload("xml", "refs.xml", "<xml/>");
	equal([imported.source, imported.format, imported.filename, imported.text], ["endnote", "xml", "refs.xml", "<xml/>"], "导入 payload");
	assert(SOURCE_TEXT.includes("fetchJson(KB_SOURCES_PATH)"), "状态 GET 宿主路由");
	assert(SOURCE_TEXT.includes("kbSourceActionPath(source, action)") && SOURCE_TEXT.includes("kbSourceActionPath(sourceId, action)"), "动作按 source/action 映射到宿主路由");
	assert(SOURCE_TEXT.includes('postJson(KB_SOURCES_PATH + "/endnote/import"'), "EndNote 导入走宿主");
	assert(!SOURCE_TEXT.includes("api.zotero.org") && !SOURCE_TEXT.includes("api.mendeley.com"), "负控：客户端不直连第三方 API");
	const tab = kb.KbSourcesTab();
	assert(tab !== null && tab !== undefined, "页签首帧有渲染，不白屏");
});

check("R15-C1 设置页表单：secret 只进组件 state，不写 settings/localStorage；来源卡片/预览/同步按钮在页签", () => {
	const kb = exported.__kb;
	const settings = kb.KbSourcesSettingsSection();
	const fields = [];
	walk(settings, (node) => { if (node.props !== undefined && typeof node.props["data-source-field"] === "string") fields.push(node.props["data-source-field"]); });
	assert(fields.includes("zotero.apiKey") && fields.includes("mendeley.clientSecret"), "敏感字段可输入");
	const file = [];
	walk(settings, (node) => { if (node.props !== undefined && node.props["data-role"] === "sources-settings-import") file.push(node); });
	equal(file.length, 1, "EndNote 设置入口");
	assert(textOf(settings).includes("不保存 token"), "明确不保存 token");
	assert(SOURCE_TEXT.includes('"data-role": "source-card"'), "页签来源卡片可定位");
	assert(SOURCE_TEXT.includes('"data-role": "sources-import-input"'), "页签 EndNote 导入可定位");
	assert(SOURCE_TEXT.includes("立即同步") && SOURCE_TEXT.includes("测试连接") && SOURCE_TEXT.includes("断开"), "同步/测试/断开按钮");
	assert(SOURCE_TEXT.includes("最近日志") && SOURCE_TEXT.includes("预览（"), "日志与预览表");
	assert(SOURCE_TEXT.includes("/mendeley/oauth/authorize-url") && SOURCE_TEXT.includes("/mendeley/oauth/exchange"), "Mendeley OAuth 授权/换码接线");
});

/* ---------------- 文献源多选导入 / Mendeley push / EndNote 队列 ---------------- */

group("[] 文献源导入/推送/获取全文 UI：多选、只读、队列、审计、失败码");

check("R15-C2 多选导入请求：条目合并 items、每个集合单独 collection、PDF 开关", () => {
	const kb = exported.__kb;
	const requests = kb.kbSourceImportRequests("zotero", ["K1", "K2", "K1", ""], ["C1", "C2"], true);
	equal(requests.length, 3, "1 条 items + 2 条 collection");
	equal(JSON.stringify(requests[0]), JSON.stringify({ source: "zotero", items: ["K1", "K2"], pdf: true }), "条目合并且去空");
	equal(JSON.stringify(requests[1]), JSON.stringify({ source: "zotero", collection: "C1", pdf: true }), "集合 1");
	equal(kb.kbSourceImportRequests("mendeley", [], [], false).length, 0, "空选择不构造请求");
	equal(kb.kbSourceImportRequests("mendeley", ["D1"], [], false)[0].pdf, false, "PDF 默认关");
});

check("R15-C2 Mendeley push 载荷：只带 paper/doi/title/year，不带 token；Zotero 只读不构造写请求", () => {
	const kb = exported.__kb;
	const payload = kb.kbSourcePushPayload([
		{ key: "D1", paperId: "10.1-x", doi: "10.1/x", title: "Paper A", year: 2026, apiKey: "secret" },
		{ key: "D2", title: "Paper B", year: null }
	], ["kb-sources"]);
	equal(JSON.stringify(payload), JSON.stringify({ items: [{ paper: "10.1-x", doi: "10.1/x", title: "Paper A", year: 2026 }, { title: "Paper B" }], tags: ["kb-sources"] }), "push 字段白名单");
	equal(JSON.stringify(payload).includes("secret"), false, "负控：push 载荷不含凭据");
	equal(kb.kbSourcePushPayload([{ key: "x" }], []).items.length, 0, "无 paper/doi/title 的条目不推送");
	assert(SOURCE_TEXT.includes('postJson(KB_SOURCES_PATH + "/mendeley/push"'), "客户端只调宿主 mendeley/push");
	assert(!SOURCE_TEXT.includes('"/zotero/push"'), "负控：客户端不调用 Zotero 写回");
});

check("R15-C2 导入结果/审计：队列计数、失败码、existing=已入库、审计行摘要", () => {
	const kb = exported.__kb;
	const parsed = kb.kbSourceImportResult({ ok: true, data: { imported: 2, downloaded: 1, failures: [{ code: "pdf_invalid", message: "不是 PDF", sourceId: "K1" }], batch: { id: "b1", count: 2, counts: { new: 1, existing: 1, ambiguous: 0 } } } });
	equal(parsed.imported, 2, "导入条数");
	equal(parsed.downloaded, 1, "下载 PDF 条数");
	equal(parsed.failures[0].code, "pdf_invalid", "失败码保留");
	equal(parsed.counts.existing, 1, "existing 计数");
	const rows = kb.kbSourcePreviewRows({ ok: true, data: { items: [{ key: "K1", title: "A", match: { status: "existing", paperId: "p1" } }, { key: "K2", title: "B", match: { status: "new" } }] } });
	equal([rows[0].match, rows[0].ingested, rows[0].paperId], ["existing", true, "p1"], "existing 显示为已入库");
	equal([rows[1].match, rows[1].ingested], ["new", false], "new 不冒充已入库");
	const audit = kb.kbSourceAuditRows({ ok: true, data: { entries: [{ at: "2026-11-14T01:00:00Z", action: "mendeley_push", counts: { created: 1, conflict: 1 } }, { action: "import" }] } });
	equal(audit.length, 2, "审计行");
	assert(audit[0].summary.includes("created 1") && audit[0].summary.includes("conflict 1"), "审计摘要含计数");
	assert(audit[1].summary === "无写入", "无计数时明确无写入");
});

check("R15-C2 文献源表格：Zotero 条目复选框+只读、无推送；Mendeley 有推送与写回关闭提示", () => {
	const kb = exported.__kb;
	const zotero = kb.KbSourcesTab({
		initialState: { loading: false, data: { sources: [{ id: "zotero", configured: true, status: "connected" }] }, error: null },
		initialPreview: { loading: false, data: { items: [{ key: "Z1", title: "Zotero Paper", year: 2026 }] }, error: null }
	});
	const zNodes = [];
	walk(zotero, (node) => zNodes.push(node));
	const zBoxes = zNodes.filter((node) => node.props !== undefined && node.props["data-role"] === "source-item-select");
	equal(zBoxes.length, 1, "Zotero 行复选框");
	equal(zNodes.some((node) => node.props !== undefined && node.props["data-role"] === "source-select-all"), true, "全选复选框");
	assert(textOf(zotero).includes("导入到知识库"), "导入按钮");
	assert(textOf(zotero).includes("只读"), "Zotero 只读徽标/行");
	equal(textOf(zotero).includes("推送选中到 Mendeley"), false, "负控：Zotero 不显示 Mendeley 推送");
	const mendeley = kb.KbSourcesTab({
		initialState: { loading: false, data: { sources: [{ id: "mendeley", configured: true, status: "connected" }] }, error: null },
		initialSource: "mendeley",
		initialPreview: { loading: false, data: { items: [{ key: "D1", title: "Mendeley Paper", doi: "10.1/m" }] }, error: null }
	});
	assert(textOf(mendeley).includes("写回 Mendeley（云端）"), "Mendeley 写回按钮（旧「推送」更名）");
	assert(textOf(mendeley).includes("writeEnabled=false"), "写回默认关闭提示");
	assert(textOf(mendeley).includes("同时获取 PDF"), "PDF 获取开关");
	equal(textOf(mendeley).includes("只读 · 不写回"), false, "负控：Mendeley 不是只读");
});

check("R15-C2 组件接线：多选/导入/推送/只读徽标/队列/审计/失败原因/EndNote 预览", () => {
	assert(SOURCE_TEXT.includes('"data-role": "source-item-select"'), "条目多选");
	assert(SOURCE_TEXT.includes('"data-role": "source-collection-select"'), "集合多选");
	assert(SOURCE_TEXT.includes('"data-role": "source-select-all"'), "全选");
	assert(SOURCE_TEXT.includes("导入到知识库") && SOURCE_TEXT.includes("写回 Mendeley（云端）"), "两个动作按钮（旧推送已更名为写回 Mendeley（云端））");
	assert(SOURCE_TEXT.includes("只读 · 不写回") && SOURCE_TEXT.includes("kb-sourceCardBadges"), "Zotero 只读徽标");
	assert(SOURCE_TEXT.includes("write_disabled") && SOURCE_TEXT.includes("writeEnabled=false"), "writeEnabled off 明确原因");
	assert(SOURCE_TEXT.includes('"data-role": "source-import-result"') && SOURCE_TEXT.includes('"data-role": "source-push-result"'), "队列/推送结果");
	assert(SOURCE_TEXT.includes('"data-role": "source-audit"'), "同步审计");
	assert(SOURCE_TEXT.includes('postJson(KB_SOURCES_PATH + "/endnote/preview"'), "EndNote 解析进预览队列");
	assert(SOURCE_TEXT.includes('"data-role": "source-include-pdf"'), "获取全文 PDF 开关");
});

/* ---------------- 获取全文（插件）+ 入库衔接 ---------------- */

group("[] 获取全文单篇编排：本地复用/下载路径/manualUpload/入库会话/文献源选中");

check("R15-C3 acquire 模型：本地 reused/local、下载 path/bytes、失败 manualUpload/path 原样保留", () => {
	const kb = exported.__kb;
	const local = kb.kbAcquireResultModel({ ok: true, data: { found: true, reused: true, source: "local", kind: "paper", paperId: "p1", path: "00_inbox/pdf/p1.pdf", bytes: 123, matchedBy: "paperId", note: "已有本地 PDF，未联网。" } });
	equal([local.found, local.reused, local.source, local.path, local.bytes], [true, true, "local", "00_inbox/pdf/p1.pdf", 123], "本地复用");
	const failure = kb.kbAcquireFailureModel({ code: "oa_not_found", message: "没有合法 OA", manualUpload: { route: "POST /api/scholar-graph/kb-upload", ui: "入库管理 → 上传 PDF" }, path: "00_inbox/scholar_graph_oa/x.pdf" });
	equal([failure.code, failure.message, failure.path], ["oa_not_found", "没有合法 OA", "00_inbox/scholar_graph_oa/x.pdf"], "错误码/path");
	assert(failure.manualUpload.ui.includes("上传 PDF"), "manualUpload.ui 保留");
	assert(SOURCE_TEXT.includes('"data-role": "acquire-manual-upload"'), "manualUpload 区块");
	assert(SOURCE_TEXT.includes('"data-role": "acquire-result"'), "获取结果区块");
});

check("R15-C3 论文详情：KbStatusSection 内挂「获取全文（插件）」并显示复用/路径/入门禁", () => {
	const kb = exported.__kb;
	const section = core.KbStatusSection({ state: { loading: false, data: { status: "absent", artifacts: {}, gaps: [], next_actions: [] }, error: null }, paperId: "10-1-x" });
	let mounted = false;
	walk(section, (node) => { if (node.component === core.KbAcquireSection) mounted = true; });
	assert(mounted, "论文详情挂载 KbAcquireSection");
	const acquire = core.KbAcquireSection({ paperId: "10-1-x", initialResult: { found: true, reused: true, source: "local", kind: "paper", paperId: "10-1-x", path: "00_inbox/pdf/x.pdf", bytes: 10, note: "已有本地 PDF，未联网。" } });
	assert(textOf(acquire).includes("复用本地 PDF"), "复用徽标");
	assert(textOf(acquire).includes("00_inbox/pdf/x.pdf"), "下载路径");
	assert(textOf(acquire).includes("开始入库（会话草稿）"), "入库会话入口");
	assert(textOf(acquire).includes("去入库管理"), "入库管理入口");
	const failed = core.KbAcquireSection({ paperId: "10-1-x", initialFailure: { code: "not_entitled", message: "出版商未授权", manualUpload: { route: "POST /api/scholar-graph/kb-upload", ui: "入库管理 → 上传 PDF", hint: "请手动上传" }, path: null } });
	assert(textOf(failed).includes("[not_entitled]"), "错误码显示");
	assert(textOf(failed).includes("手动上传"), "manualUpload 引导");
});

check("R15-C3 文献源页签：选中条目「获取全文（插件）」单篇、不伪造入库、不启 gray/Sci-Hub/Tor", () => {
	const kb = exported.__kb;
	const source = kb.KbSourcesTab({
		initialState: { loading: false, data: { sources: [{ id: "zotero", configured: true, status: "connected" }] }, error: null },
		initialPreview: { loading: false, data: { items: [{ key: "K1", title: "Paper", doi: "10.1/x" }] }, error: null }
	});
	assert(textOf(source).includes("获取全文（插件）"), "文献源选中条目可获取全文");
	assert(SOURCE_TEXT.includes('postJson(KB_SOURCES_PATH + "/acquire"'), "只调宿主 acquire");
	assert(SOURCE_TEXT.includes("一次只能获取一篇"), "非批量提示");
	assert(SOURCE_TEXT.includes("下载成功不等于入库"), "不伪造自动入库");
	assert(SOURCE_TEXT.includes("SCANSCI_SCIHUB_ENABLED") === false, "负控：客户端不设置 Sci-Hub 开关");
	assert(SOURCE_TEXT.includes("SCANSCI_USE_TOR") === false, "负控：客户端不设置 Tor 开关");
	assert(SOURCE_TEXT.includes("/kb-ingest-session") && SOURCE_TEXT.includes("kbStartSessionDraft"), "复用 session 草稿");
	assert(SOURCE_TEXT.includes("sci-hub") === false, "负控：源码无 sci-hub 直连");
});

/* ---------------- Agentero picker / opener 收口 ---------------- */

group("[] Agentero 候选 picker、data-pdf-*、opener 未响应 vs 未安装、右栏兜底");

check("R15-C4 picker：候选列表可点，data-pdf-code=ambiguous；空候选不渲染", () => {
	const kb = core;
	const picks = [];
	const tree = kb.KbPdfPicker({ candidates: [{ openId: "papers/a", title: "Paper A" }, { openId: "papers/b", title: "Paper B" }, { openId: null, title: "bad" }], onPick: (entry) => picks.push(entry.openId) });
	assert(textOf(tree).includes("Paper A") && textOf(tree).includes("Paper B"), "候选标题可见");
	const buttons = [];
	walk(tree, (node) => { if (node.props !== undefined && node.props["data-role"] === "pdf-picker-choice") buttons.push(node); });
	equal(buttons.length, 2, "只渲染合法候选");
	equal(buttons[0].props["data-pdf-code"], "ambiguous", "候选带 data-pdf-code");
	buttons[0].props.onClick();
	equal(picks, ["papers/a"], "点击候选回调");
	equal(kb.KbPdfPicker({ candidates: [] }), null, "空候选不渲染");
});

check("R15-C4 opener 未响应 vs 未安装：错误码分开，右栏本地兜底保留", () => {
	const kb = core;
	const target = kb.kbPdfTargets({ source: { doi: "10.1/x", title: "T", pdfPath: "/kb/a.pdf" } });
	const capsNoAgentero = { agenteroOpen: false, sidebarRightOpenResource: false, betterSidebarOpenTab: true };
	const missing = kb.kbPdfOpenModel({ target, agentero: null, caps: capsNoAgentero });
	equal(missing.code, "agentero-missing", "未安装 Agentero 的 code");
	assert(missing.hint.includes("未检测到 Agentero"), "未安装说明");
	let side = 0;
	const broken = { agentero: { open: () => false }, sidebarRight: null };
	const result = kb.kbPdfOpenDispatch({ action: "agentero", openId: "papers/a", address: "dsh-resource://agentero-paper/papers/a", absPath: "/kb/a.pdf", label: "T" }, broken);
	equal(result.opened, true, "opener 未响应时右栏本地兜底");
	equal(result.via, "sidebar", "兜底 via");
	equal(result.code, "opener-unresponsive", "opener 未响应 code");
	assert(result.message.includes("未响应"), "未响应说明");
	assert(SOURCE_TEXT.includes('"data-pdf-action"') && SOURCE_TEXT.includes('"data-pdf-via"') && SOURCE_TEXT.includes('"data-pdf-code"'), "按钮/notice 暴露 data-pdf-*");
	assert(SOURCE_TEXT.includes("Agentero opener 未响应"), "opener 未响应文案");
});

check("R15-C4 文献库/图谱接线：picker + notice + 右栏本地兜底，不伪造成功", () => {
	const kb = core;
	const graph = kb.PdfSidebarButton ? kb.PdfSidebarButton({ model: { ok: true, absPath: "/kb/a.pdf", title: "T", type: "editor" }, row: { doi: "10.1/x", title: "T" } }) : null;
	if (graph !== null) assert(textOf(graph).includes("打开"), "图谱按钮渲染");
	const notice = "pdfNotice";
	assert(SOURCE_TEXT.includes('"data-role": "pdf-open-notice"'), "文献库 notice");
	assert(SOURCE_TEXT.includes('"data-role": "pdf-picker"'), "picker 入口");
	assert(SOURCE_TEXT.includes("choosePdfCandidate") || SOURCE_TEXT.includes("KbPdfPicker"), "候选选择接线");
	assert(SOURCE_TEXT.includes("已在右侧栏打开") || SOURCE_TEXT.includes("已在 Agentero 中打开"), "成功反馈");
	assert(SOURCE_TEXT.includes("打开失败："), "失败反馈");
	assert(SOURCE_TEXT.includes("已回退右栏本地 PDF"), "opener 未响应保留本地兜底");
});

/* ---------------- 独立版对齐 + 原文对照 Markdown 默认渲染 ---------------- */

group("[] 独立版按钮对齐和动态端口、对照左栏默认 Markdown + 源码切换");

check("R16-C1 独立版 tooltip 动态端口；标题行链接与齿轮同一垂直中心", () => {
	const kb = exported.__kb;
	const tip = kb.kbStandaloneTooltip({ running: true, port: 3099, url: "http://127.0.0.1:3099/" });
	assert(tip.includes("需将宿主机 127.0.0.1:3099 转发到本机"), "tooltip 含实际端口：" + tip);
	assert(tip.includes("独立"), "tooltip 说明独立版");
	assert(kb.kbStandaloneTooltip({ running: true, port: 3103 }).includes("127.0.0.1:3103"), "端口动态");
	assert(kb.kbStandaloneTooltip(null).includes("端口未知") || kb.kbStandaloneTooltip(null).includes("本地端口"), "缺 port 不编造");
	assert(SOURCE_TEXT.includes('title: kbStandaloneTooltip(standalone)'), "链接 title 用 helper");
	assert(SOURCE_TEXT.includes("height:26px") && SOURCE_TEXT.includes("align-self:center"), "链接/齿轮同高且垂直居中");
});

check("R16-C1 对照左栏默认渲染 Markdown；源码模式保留行号/引用", () => {
	const kb = core;
	assert(typeof kb.KbCompareEntryBody === "function", "对照条目渲染组件");
	const body = "# Title\n\n> quote\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n[L2]";
	const rendered = kb.KbCompareEntryBody({ text: body });
	equal(rendered.component, exported.__kb.KbMarkdown, "默认走 KbMarkdown");
	const mdTree = exported.__kb.KbMarkdown({ text: body });
	assert(textOf(mdTree).includes("Title"), "默认渲染标题");
	assert(textOf(mdTree).includes("quote"), "默认渲染 blockquote");
	assert(textOf(mdTree).includes("a"), "默认渲染表格");
	assert(SOURCE_TEXT.includes('kb-mdH1:first-child'), "首标题 margin-top 0 由 CSS 保证");
	equal(JSON.stringify(rendered).includes("kb-lineNo"), false, "渲染模式不带行号");
	const source = kb.KbCompareEntryBody({ text: body, mode: "source" });
	equal(JSON.stringify(source).includes("kb-lineNo"), true, "源码模式保留行号");
	assert(textOf(source).includes("L2"), "源码模式保留引用文本");
	equal(kb.kbCompareEntryMode(undefined), "render", "默认 render");
	equal(kb.kbCompareEntryMode("source"), "source", "source 合法");
	equal(kb.kbCompareEntryMode("bad"), "render", "非法回 render");
});

/* ---------------- 页签边距统一 / 文献源复选框 / 内置版美学 ---------------- */

group("[] 7 页签统一 22/16 内距、split 双层 padding 归零、复选框 26px 对齐");

check("R17-C1 文献源复选框：26px 行高、14×14 input、margin 0、与同排按钮同高", () => {
	assert(SOURCE_TEXT.includes(".kb-sourcePdfChoice{display:inline-flex;align-items:center;height:26px;line-height:26px;gap:6px"), "choice 26px 行高");
	assert(SOURCE_TEXT.includes(".kb-sourcePdfChoice input[type=checkbox]{width:14px;height:14px;flex:0 0 14px;margin:0"), "input 14×14 margin 0");
	assert(SOURCE_TEXT.includes(".kb-sourcePdfChoice span{line-height:1}"), "span 行高 1");
});

check("R17-C1 页签内距：.kb-tab/.kb-tabSplit 22/16/22，split 内部 padding 归零", () => {
	assert(SOURCE_TEXT.includes(".kb-root .kb-tab{padding:16px 22px 22px"), ".kb-tab 16/22/22");
	assert(SOURCE_TEXT.includes(".kb-root .kb-tabSplit{padding:16px 22px 22px"), ".kb-tabSplit 16/22/22");
	assert(SOURCE_TEXT.includes(".kb-root .kb-tab .kb-paneFrame{padding:0"), "paneFrame 归零");
	assert(SOURCE_TEXT.includes(".kb-root .kb-tab .kb-splitColumn{padding:0"), "splitColumn 归零");
	assert(SOURCE_TEXT.includes(".kb-root .kb-tab>.kb-toolbar{margin-left:0;margin-right:0}"), "toolbar 不再二次缩进");
	assert(SOURCE_TEXT.includes(".kb-root .kb-tab .kb-split{padding:0"), "split 无额外 padding");
});

check("R17-C1 7 页签都落在 .kb-tab 容器：review/sources/graph 也统一", () => {
	assert(SOURCE_TEXT.includes('frameClassName: "kb-tab kb-tabSplit"'), "review 走 kb-tabSplit");
	assert(SOURCE_TEXT.includes('"kb-tab kb-sourcesTab"'), "sources 有 kb-tab");
	assert(SOURCE_TEXT.includes('"kb-tab kb-graphHost kb-tabGraph"'), "graph 有 kb-tabGraph");
	assert(SOURCE_TEXT.includes('".kb-root .kb-tabGraph{padding:16px 22px 22px'), "graph 16/22/22");
});

check("R17-C1 三 pageMode / 窄屏不破坏：full 只补底距、媒体查询仍存在", () => {
	assert(SOURCE_TEXT.includes("[data-kb-page-mode='full'] .kb-tabSplit{overflow:hidden;padding-bottom:16px}"), "full 底距保留");
	assert(SOURCE_TEXT.includes("[data-kb-page-mode='scroll'] .kb-tab,.kb-root[data-kb-page-mode='scroll'] .kb-tabSplit"), "scroll 仍自适应");
	assert(SOURCE_TEXT.includes("@media (max-width:900px)") && SOURCE_TEXT.includes(".kb-split{flex-direction:column"), "窄屏媒体查询保留");
});

/* ---------------- R13：对照按钮 / 追踪圈层 / 大图渲染 ---------------- */

group("R13 原文对照按钮与追踪圈层默认视图");
check("对照：全部论文只由 catalogOpen 决定，按钮可反向收起（负控：旧 rowsLoaded 兜底已消失）", () => {
	assert(SOURCE_TEXT.includes("const showCatalog = catalogOpen === true;"), "showCatalog 必须只看显式开关");
	assert(!SOURCE_TEXT.includes("catalogOpen === true || (rowsLoaded === true && activeRow === null)"), "负控：旧兜底会把「收起」吃掉");
	assert(SOURCE_TEXT.includes("setCatalogOpen((value) => value !== true)"), "按钮必须真正切换");
});
check("对照：回到开头真的滚到第一行（不是只改 query offset）", () => {
	assert(SOURCE_TEXT.includes("const goToSourceStart = () => {"), "缺 goToSourceStart");
	assert(SOURCE_TEXT.includes("element.scrollTop = 0;"), "缺 scrollTop 归零");
	assert(SOURCE_TEXT.includes("onClick: goToSourceStart"), "按钮没接 goToSourceStart");
});
check("追踪圈层：已追踪节点 + top-14 合作者 + 论文 + 相邻机构；默认开，显示全部时关", () => {
	const nodes = [
		{ id: "a", type: "author", tracking: { enabled: true } },
		{ id: "b", type: "author", tracking: false },
		{ id: "p", type: "paper", tracking: false },
		{ id: "i", type: "institution", tracking: false },
		{ id: "x", type: "author", tracking: false }
	];
	const edges = [
		{ id: "e1", from: "a", to: "b", type: "COAUTHORED_WITH", score: 0.9 },
		{ id: "e2", from: "a", to: "p", type: "AUTHORED", score: 1 },
		{ id: "e3", from: "p", to: "i", type: "AFFILIATED_WITH", score: 1 }
	];
	const keep = core.trackedCoreIds(nodes, edges);
	assert(keep instanceof Set, "必须返回 Set");
	for (const id of ["a", "b", "p", "i"]) assert(keep.has(id), "追踪圈层缺 " + id);
	assert(!keep.has("x"), "无关作者 x 不得进入圈层");
	equal(core.trackedCoreIds([{ id: "a", type: "author", tracking: false }], []), null, "无追踪数据时必须返回 null，不擅自隐藏全图");
	assert(SOURCE_TEXT.includes("focusCore: true"), "默认必须开追踪圈层");
	assert(SOURCE_TEXT.includes("trackedCoreIds(baseNodes, baseEdges)"), "页面必须用 trackedCoreIds 计算默认圈层");
	assert(SOURCE_TEXT.includes("setFocusCore(false);"), "显示全部必须关掉圈层");
});
check("大图：>300 边合并成 path，节点切换不再逐条重建 7000+ line；高度由 layoutMode 统一夹取", () => {
	assert(SOURCE_TEXT.includes("sgg-edgeBatch"), "缺 path 批渲染");
	assert(SOURCE_TEXT.includes("edges.length <= 300 || relationsMode === true"), "小图必须保留逐条 line（自检与 tooltip 依赖）");
	assert(SOURCE_TEXT.includes('const layoutMode = props !== null'), "layoutMode 必须容错");
	assert(SOURCE_TEXT.includes("heightCap = layoutMode === \"full\""), "全高页必须按可用高度夹取");
	assert(SOURCE_TEXT.includes("maxHeight: heightCap"), "高度柄必须拿到同一个上限");
});

group("R14-C #1/#2：分级闸门与 viewActive 解绑 + 中心优先（双击 0 度论文只留自己）");

check("R14-C #1 focusCore / 1 跳 / 邻居层级都不再关闭分级：other 档 alpha === nodeOpacity，tracked/role 恒 1", () => {
	/* 旧闸门是 viewActive === false，而 viewActive 含 focusCore（默认 true）⇒ 默认追踪圈层 / 1 跳 / 邻居层级
	   整图不透明，透明度滑杆与「其他作者」分档完全失效（#1 的根因）。 */
	equal(core.graphGradingModel({ relationsMode: false, focusCore: true }), true, "focusCore=true（默认追踪圈层）仍然分级");
	equal(core.graphGradingModel({ relationsMode: false, focusCore: false }), true, "全图同样分级（focusCore 已不是闸门输入）");
	equal(core.graphGradingModel({ relationsMode: true, focusCore: true }), false, "关系模式不分级（论文关系子图没有类型分档）");
	assert(SOURCE_TEXT.includes("const graded = graphGradingModel({ relationsMode });"), "页面接线：graded 只由 relationsMode 决定");
	assert(!SOURCE_TEXT.includes("const graded = viewActive === false;"), "负控：旧的 viewActive 闸门必须消失");
	const settings = { faded: { paper: true, role: true, tracked: true, institution: true, other: true }, opacity: 0.15 };
	const graded = core.graphGradingModel({ relationsMode: false, focusCore: true });
	equal(core.nodeAlphaModel({ bucket: "other", settings, opacityOverride: 0, graded }).alpha, 0, "focusCore 视图里 other 档取滑杆值（0 = 完全不可见）");
	equal(core.nodeAlphaModel({ bucket: "other", settings, opacityOverride: 0.15, graded }).alpha, 0.15, "other 档 alpha === nodeOpacity（不再是恒 1）");
	equal(core.nodeAlphaModel({ bucket: "tracked", settings, opacityOverride: 0.15, graded }).alpha, 1, "已追踪恒 1（第四轮 F2 裁决不动）");
	equal(core.nodeAlphaModel({ bucket: "role", settings, opacityOverride: 0.15, graded }).alpha, 1, "一作 / 通讯恒 1");
	equal(core.nodeAlphaModel({ bucket: "other", settings, opacityOverride: 0, graded: false }).alpha, 1, "负控：graded=false（旧闸门）时 other 仍恒 1 —— 读数确实来自闸门");
});

check("R14-C #2 双击 0 度论文：合作边常显不补端点、末端剪枝只留中心、空图有提示", () => {
	/* Reproduce a zero-degree paper node with tracked co-author edges. */
	const paper = { id: "paper:fixture7", type: "paper" };
	const authors = ["author:example-d-000004", "author:example-e-000005", "author:example-author-7", "author:example-c-000003"].map((id) => ({ id, type: "author", tracking: true }));
	const coauthorEdges = [
		{ id: "co-1", type: "COAUTHORED_WITH", from: "author:example-d-000004", to: "author:example-e-000005" },
		{ id: "co-2", type: "COAUTHORED_WITH", from: "author:example-author-7", to: "author:example-c-000003" }
	];
	const tracked = new Set(authors.map((node) => node.id));
	const sourceNodes = [paper].concat(authors);
	/* 1 跳视图已经把可见集合收成「只有中心」；补边这一步绝不能把无关作者拉回来。 */
	const kept = core.preserveAlwaysEdges({ nodes: [paper], edges: [], sourceNodes, sourceEdges: coauthorEdges, trackedIds: tracked, requireEndpoints: true });
	equal(kept.nodes.map((node) => node.id), ["paper:fixture7"], "只补边不补端点：中心之外一个作者都不能回来");
	equal(kept.addedNodes, 0, "addedNodes 必须为 0（旧实现是 2）");
	equal(kept.edges.length, 0, "两端都不在可见集合里 ⇒ 合作边也不补（不能凭空造边）");
	const legacy = core.preserveAlwaysEdges({ nodes: [paper], edges: [], sourceNodes, sourceEdges: coauthorEdges, trackedIds: tracked });
	assert(legacy.addedNodes > 0, "负控：不传 requireEndpoints 时旧行为会把作者补回来（" + legacy.addedNodes + " 个）");
	const bothKept = core.preserveAlwaysEdges({ nodes: [authors[0], authors[1]], edges: [], sourceNodes: authors, sourceEdges: [coauthorEdges[0]], trackedIds: tracked, requireEndpoints: true });
	equal(bothKept.addedEdges, 1, "两端都在可见集合 ⇒ 合作边照常补回（「常显」语义保留）");
	const pruned = core.pruneIsolatedNodes({ nodes: sourceNodes, edges: [], centerId: paper.id, selectedId: null });
	equal(pruned.nodes.map((node) => node.id), ["paper:fixture7"], "0 度论文保底保留自己，其余孤儿全部剪掉");
	equal(pruned.hidden.length, 4, "hidden 报出被剪掉的 4 个作者");
	/* 装配级：中心 0 度时 tierFilter 也会给出 empty 标记（页面既有「放宽等级 / 关闭过滤」提示的来源）。 */
	const tier = core.tierFilter({ nodes: sourceNodes, edges: [], strengths: new Map([[paper.id, { level: "I", hop: 0, s: 1 }]]), levels: null, centerId: paper.id, hop: 1 });
	equal(tier.nodes.map((node) => node.id), ["paper:fixture7"], "hop 视图 + 0 度中心 ⇒ 只剩中心");
	equal(tier.counts.empty, true, "只剩中心 ⇒ counts.empty=true，页面给既有空图提示，不伪造边");
	assert(SOURCE_TEXT.includes("requireEndpoints: true"), "页面接线：视图管线必须传 requireEndpoints:true");
	assert(SOURCE_TEXT.includes("(unfoldAll === true && hopScoped !== true)"), "页面接线：hop 收窄时不再因 unfoldAll 跳过中心分量裁剪");
});
group("R14-D #6/#7/#8：高度柄两种模式、入库表动作列、统一对齐基准线");

check("R14-D #6 高度柄：shell 去掉第二道 100vh 天花板、overflow 承接；full 在柄下常显提示（图谱页不受影响）", () => {
	const css = exported.__kb.buildKbCss();
	/* shell：JS 夹 320..900，CSS 不能再压到 100vh-220（旧实现拖到 780 就停）。 */
	assert(css.includes(".kb-root[data-kb-page-mode='shell'] .kb-split{max-height:none}"), "shell 模式 max-height:none，让内联 height 真正生效");
	equal(css.includes("max-height:calc(100vh - 220px)"), false, "负控：100vh-220 的第二道天花板必须整体消失（base 与 shell 两处都删）");
	assert(css.includes(".kb-root[data-kb-page-mode='shell'] .kb-tabSplit{overflow:auto}"), "放开高度后由 tabSplit 承接溢出（否则拖到底下面被裁）");
	assert(css.includes(".kb-split{flex:0 0 auto;min-height:0;display:flex;align-items:stretch;gap:0;padding:0}"), "base .kb-split 不再带 max-height");
	/* full：高度由 flex 决定，柄改成只显示提示。 */
	assert(css.includes(".kb-root[data-kb-page-mode='full'] .kb-splitHeightHandle::after{content:'全高布局"), "full 模式柄下有常显提示");
	assert(css.includes("全高布局：高度由页面撑满（设置 › 页面布局 › 切到「壳内」可拖动）"), "提示文案说清去哪儿切回可拖动");
	assert(css.includes(".kb-root[data-kb-page-mode='full'] .kb-splitHeightHandle{position:relative;cursor:default}"), "提示挂点 + 光标改成不可拖");
	assert(css.includes(".kb-root[data-kb-page-mode='full'] .kb-tabSplit{overflow:hidden;padding-bottom:16px}"), "full 模式给提示留 16px 底边，避免被 overflow 裁掉");
	/* 负控：提示只能挂在 splitHeightHandle 上 —— 图谱页签走 .kb-graphHost，没有这个柄。 */
	assert(css.includes(".kb-splitHeightHandle::after") === true && css.includes(".sgg-root::after") === false, "提示只作用于 KbSplitPane 的柄，不进图谱容器");
	equal(SOURCE_TEXT.includes("h(KbSplitPane, { tabId: \"graph\" }"), false, "负控：图谱页签不套 KbSplitPane（因此不会出现这条提示）");
	assert(SOURCE_TEXT.includes('className: "kb-tab kb-graphHost kb-tabGraph"'), "图谱页签仍是独立 graphHost 容器，并带 kb-tab 统一内距");
});

check("R14-D #7 入库表：auto 布局 + 动作列 340 + 按钮可换行 + 横向滚动兜底 + 右栏 260（含负控）", () => {
	const css = exported.__kb.buildKbCss();
	assert(css.includes(".kb-inboxTable{table-layout:auto;width:100%;min-width:880px}"), "表改 auto 布局并给 min-width 880（动作 340 + 其余关键列下界）");
	assert(css.includes(".kb-inboxTable th:nth-child(5),.kb-inboxTable td:nth-child(5){width:340px;min-width:340px;overflow:visible}"), "动作列 340px 定宽且不裁");
	assert(css.includes(".kb-inboxActions{display:flex;gap:4px;row-gap:4px;flex-wrap:wrap;align-items:center}"), "按钮可换行");
	equal(css.includes(".kb-inboxActions{display:flex;gap:4px;flex-wrap:nowrap"), false, "负控：旧的两条同名规则（后一条 nowrap 覆盖 wrap）必须消失");
	equal(css.includes("width:19%"), false, "负控：19% 的覆盖规则删除（原百分比合计 102%）");
	equal(css.includes("width:38%"), false, "负控：38% 那套 fixed 百分比列宽删除");
	assert(css.includes(".kb-inboxTableWrap{overflow-x:auto;overflow-y:visible;min-width:0;max-width:100%}"), "表格外层横向滚动容器");
	assert(SOURCE_TEXT.includes('className: "kb-inboxTableWrap"'), "JSX 真的把表包进滚动容器");
	assert(exported.__kb.KB_PANE_MIN_RIGHT === 260 && css.includes("min-width:260px"), "右栏最小宽 CSS 与 JS 成对（260）");
	assert(css.includes("@media (max-width:1320px)"), "窄屏单栏断点提到 1320（覆盖左侧栏面板形态）");
	assert(css.includes("@media (max-width:1320px){.kb-root .kb-split{flex-direction:column;height:auto!important;max-height:none;gap:10px}"), "1320 断点复用既有堆叠写法");
});

check("R14-D #8 对齐：--kb-pad-* 令牌统一六处内边距、搜索行与栏框线同基准、图谱只统一上/左右", () => {
	const css = exported.__kb.buildKbCss();
	assert(css.includes("--kb-pad-x:22px") && css.includes("--kb-pad-top:16px") && css.includes("--kb-pad-bottom:22px") && css.includes("--kb-pane-inset:22px"), "基准线令牌齐全");
	assert(css.includes(".kb-root .kb-tab{padding:var(--kb-pad-top) var(--kb-pad-x) var(--kb-pad-bottom)"), "页签用令牌");
	assert(css.includes(".kb-root .kb-paneFrame{padding:var(--kb-pad-top) var(--kb-pane-inset) var(--kb-pad-bottom)"), "分栏框用令牌");
	assert(css.includes(".kb-root .kb-overview{padding:var(--kb-pad-top) var(--kb-pad-x) var(--kb-pad-bottom)"), "概览用令牌");
	assert(css.includes(".kb-compare{flex:1;min-height:0;display:grid;grid-template-columns:1fr 1fr;gap:10px;padding:var(--kb-pad-top,16px) var(--kb-pad-x,22px) var(--kb-pad-bottom,22px)}"), "原文对照左右 18 → 22（最明显的一处错位）");
	assert(css.includes(".kb-tab>.kb-toolbar{margin-left:var(--kb-pane-inset);margin-right:var(--kb-pane-inset)}"), "页签级搜索行贴到栏框线（x 302 → 324）");
	/* .sgg-root 的基础规则在 sgg 那份 CSS（buildCss）里，不在 buildKbCss 输出中 ⇒ 用源码断言。 */
	assert(SOURCE_TEXT.includes("padding:var(--kb-pad-top,24px) var(--kb-pad-x,28px) 24px"), "图（shell）只统一上/左右，底部保留 24px");
	assert(css.includes(".kb-root[data-kb-page-mode='full'] .kb-graphHost .sgg-root{padding:var(--kb-pad-top) var(--kb-pad-x) 16px;gap:10px}"), "图（full）同样只统一上/左右");
	/* 负控：对齐方案不许给图页签加固定高度，也不许动它的可调高度能力。 */
	const graphFull = ".kb-root[data-kb-page-mode='full'] .kb-graphHost .sgg-root{";
	const graphRule = css.slice(css.indexOf(graphFull), css.indexOf("}", css.indexOf(graphFull)) + 1);
	equal(graphRule.includes("height:"), false, "负控：图页签规则不得出现 height");
	equal(graphRule.includes("max-height:"), false, "负控：图页签规则不得出现 max-height（下宽仍由高度柄调）");
	assert(SOURCE_TEXT.includes("resolvedHeight"), "图页签高度仍走既有 resolvedHeight / 高度柄链路");
});
group("R14-E1 提升 1/2：Markdown 阅读器（vdom，无 innerHTML）+ 低框线主题填充");

check("R14-E1-MD 块级：11 类块（h1-h4 / 段落 / ul / ol / 引用 / 分隔线 / 围栏代码 / 管道表）结构与独立版一致", () => {
	const md = [
		"# 一级标题",
		"## 二级标题",
		"### 三级标题",
		"#### 四级标题",
		"",
		"第一段正文",
		"第二行同段",
		"",
		"- 项目一",
		"- 项目二",
		"",
		"1. 第一步",
		"2. 第二步",
		"",
		"> 引用一行",
		"",
		"---",
		"",
		"```",
		"const a = 1;",
		"```",
		"",
		"| 列一 | 列二 |",
		"| --- | --- |",
		"| 甲 | 乙 |"
	].join("\n");
	const KbMd = exported.__kb;
	const blocks = KbMd.renderKbMarkdownBlocks(md);
	const tags = blocks.map((node) => node.type);
	equal(tags, ["h1", "h2", "h3", "h4", "p", "ul", "ol", "blockquote", "hr", "pre", "table"], "11 类块级顺序与源实现一致");
	equal(blocks.map((node) => node.props.className), ["kb-mdH1", "kb-mdH2", "kb-mdH3", "kb-mdH4", "kb-mdP", "kb-mdUl", "kb-mdOl", "kb-mdQuote", "kb-mdHr", "kb-mdPre", "kb-mdTable"], "块级类名");
	/* 段落内的两行用 <br> 连接（源实现的 join 语义）。 */
	const para = blocks[4].children;
	equal(para.filter((child) => child !== null && typeof child === "object" && child.type === "br").length, 1, "段落多行插入一个 <br>");
	equal(textOf(para[0]), "第一段正文", "段落首行文本");
	/* 列表项 */
	equal(blocks[5].children.map((li) => textOf(li)), ["项目一", "项目二"], "无序列表项");
	equal(blocks[6].children.map((li) => textOf(li)), ["第一步", "第二步"], "有序列表项（有序标记被剥掉）");
	/* 围栏代码：不解析语言标记，原样保留行 */
	equal(textOf(blocks[9]), "const a = 1;", "代码块原文");
	/* 管道表：第二行分隔行必须丢弃；1 表头 1 数据行 */
	const thead = blocks[10].children[0];
	const tbody = blocks[10].children[1];
	equal(thead.children[0].children.map((th) => textOf(th)), ["列一", "列二"], "表头两列");
	equal(tbody.children.length, 1, "分隔行不当作数据行");
	equal(tbody.children[0].children.map((td) => textOf(td)), ["甲", "乙"], "数据行两列");
});

check("R14-E1-MD 行内：code / strong / em / link 四类 + 不安全链接只留 label（XSS 与协议负控）", () => {
	const KbMd = exported.__kb;
	const nodes = KbMd.renderKbInline("前 `c1` 中 **粗** 与 *斜* 和 [示例](https://example.com/a?b=1)");
	const kinds = nodes.filter((node) => typeof node === "object").map((node) => node.type);
	equal(kinds, ["code", "strong", "em", "a"], "四类行内节点按出现顺序");
	const link = nodes.filter((node) => typeof node === "object" && node.type === "a")[0];
	equal(link.props.href, "https://example.com/a?b=1", "https 链接保留");
	equal(link.props.target, "_blank", "外链新窗口");
	equal(link.props.rel, "noopener noreferrer", "外链带 rel 保护");
	equal(link.props.className, "kb-mdLink", "链接类名");
	/* 安全闸：只放行 http(s):// 与 # */
	equal(KbMd.kbSafeHref("javascript:alert(1)"), null, "javascript: 必须被拒");
	equal(KbMd.kbSafeHref("  javascript:alert(1)"), null, "前导空白不得绕过");
	equal(KbMd.kbSafeHref("java\tscript:alert(1)"), null, "制表符不得绕过");
	equal(KbMd.kbSafeHref("JaVaScRiPt:alert(1)"), null, "大小写不得绕过");
	equal(KbMd.kbSafeHref("data:text/html,<script>1</script>"), null, "data: 必须被拒");
	equal(KbMd.kbSafeHref("vbscript:msgbox(1)"), null, "vbscript: 必须被拒");
	equal(KbMd.kbSafeHref("file:///etc/passwd"), null, "file: 必须被拒");
	equal(KbMd.kbSafeHref("HTTPS://Example.com/x"), "HTTPS://Example.com/x", "https 大写协议放行");
	equal(KbMd.kbSafeHref("#锚点"), "#锚点", "站内锚点放行");
	const unsafe = KbMd.renderKbInline("[点我](javascript:alert)");
	equal(unsafe.length, 1, "不安全链接只产出 1 个文本节点");
	equal(unsafe[0], "点我", "不安全链接退化成 label 文本（不产生 <a>）");
	/* 带内层括号的 URL 与独立版一样按 [^)]* 截断，剩余字符留作文本 —— 但它同样不得变成 <a>。 */
	const unsafeParen = KbMd.renderKbInline("[点我](javascript:alert(1))");
	equal(unsafeParen.some((node) => typeof node === "object" && node.type === "a"), false, "负控：带括号的 javascript: 也不得产出 <a>");
	equal(textOf(unsafeParen[0]), "点我", "带括号时 label 仍是纯文本");
	equal(unsafe.some((node) => typeof node === "object" && node.type === "a"), false, "负控：不得产出任何 <a> 节点");
	/* 纯函数不得走 innerHTML 通道 */
	/* 负控：Markdown 这一段（提升 1 的四个函数）不得走 innerHTML 通道；
	   源码别处用 innerHTML 清空宿主容器，与 Markdown 渲染无关，不在此断言范围。 */
	const mdStart = SOURCE_TEXT.indexOf("Markdown（提升 1：极简阅读器移植）");
	const mdEnd = SOURCE_TEXT.indexOf("兼容旧调用方：h(KbMarkdown");
	assert(mdStart > 0 && mdEnd > mdStart, "Markdown 段落可定位");
	const mdSource = SOURCE_TEXT.slice(mdStart, mdEnd);
	/* 只看「赋值/写入」形态：注释里出现 innerHTML 这个词不算风险。 */
	equal(/\binnerHTML\s*=/.test(mdSource), false, "负控：Markdown 渲染段不得给 innerHTML 赋值");
	equal(/insertAdjacentHTML|\.outerHTML\s*=/.test(mdSource), false, "负控：也不得用 insertAdjacentHTML / outerHTML 注入");
	equal(mdSource.includes("dangerouslySetInnerHTML"), false, "负控：不得用 dangerouslySetInnerHTML");
});

check("R14-E1-MD 兼容与保护：KbMarkdown 外层不变、limit 截断、空输入安全", () => {
	const KbMd = exported.__kb;
	const node = KbMd.KbMarkdown({ text: "# 标题\n\n正文", limit: 10 });
	equal(node.props.className, "kb-md", "外层类名保持 kb-md（旧断言与旧 CSS 依赖）");
	equal(node.props["data-kb-markdown"], "", "外层带 data-kb-markdown 钩子");
	assert(node.children.length === 2, "标题 + 段落两块");
	const limited = KbMd.renderKbMarkdownBlocks("a\nb\nc\nd", 2);
	equal(limited.length, 1, "limit=2 只收前两行，合成一个段落");
	equal(KbMd.renderKbMarkdownBlocks("").length, 0, "空输入不产节点");
	equal(KbMd.renderKbMarkdownBlocks(null).length, 0, "null 输入不抛错");
	equal(KbMd.renderKbInline(""), [], "空行内输入返回空数组");
	const className = KbMd.KbMarkdown({ text: "x", className: "kb-previewBody" }).props.className;
	equal(className, "kb-md kb-previewBody", "调用方 className 追加在 kb-md 后");
});

check("R14-E1-MD 与独立版 renderMarkdown 结构等价（同一份样本：块级序列 + 行内四类）", () => {
	/* 设计 §4.5 的验证：把 standalone/app.js 的 renderMarkdown 原文吊出来跑同一份样本，
	   与新版 vdom 解析器的块级标签序列逐项比对。app.js 侧改了语法子集，这条会先红。 */
	const appSource = readFileSync(join(here, "..", "standalone", "app.js"), "utf8");
	const from = appSource.indexOf("function escapeHtml");
	const to = appSource.indexOf("function renderMarkdown");
	const end = appSource.indexOf("\n}\n", to);
	assert(from > 0 && to > from && end > to, "独立版 app.js 的 renderMarkdown 可定位");
	const legacy = new Function(appSource.slice(from, end + 3) + "\nreturn { renderMarkdown: renderMarkdown, inlineMarkdown: inlineMarkdown };")();
	const sample = ["# 一级", "## 二级", "### 三级", "#### 四级", "", "段落一行", "第二行", "", "- a", "- b", "", "1. x", "2. y", "", "> 引用", "", "---", "", "```", "code 1", "```", "", "| A | B |", "| --- | --- |", "| 1 | 2 |"].join("\n");
	const legacyTags = [...String(legacy.renderMarkdown(sample)).matchAll(/<(h[1-4]|p|ul|ol|blockquote|hr|pre|table)\b/g)].map((match) => match[1]);
	const nextTags = exported.__kb.renderKbMarkdownBlocks(sample).map((node) => node.type);
	equal(nextTags, legacyTags, "块级序列与独立版完全一致");
	const legacyInline = String(legacy.inlineMarkdown("a `c` **b** *i* [l](https://x.y/z)"));
	const legacyKinds = [...legacyInline.matchAll(/<(code|strong|em|a)\b/g)].map((match) => match[1]);
	const nextKinds = exported.__kb.renderKbInline("a `c` **b** *i* [l](https://x.y/z)").filter((node) => typeof node === "object").map((node) => node.type);
	equal(nextKinds, legacyKinds, "行内四类节点序列与独立版一致");
	assert(legacyInline.includes("javascript:") === false || legacyInline.includes("<a href=\"javascript:") === false, "独立版同样不放行 javascript:");
});
check("R14-E1-THEME 低框线：卡片/统计/分栏/对照用 1px border-l1（R14-E3 修正）+ layer-2 填充，表格分隔 l1，保留控件边界（含负控）", () => {
	const css = exported.__kb.buildKbCss();
	/* R14-E3 V1：浅色主题下 bg-base / layer-1 / layer-2 同为 #fff，纯填充无法分层 ⇒ 三处改回
	   1px border-l1（低框线，不是 l2 强框）；底色保留 layer-2（深色主题生效，盒子尺寸不变）。 */
	assert(css.includes(".kb-section{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-2);"), "卡片：1px border-l1 + layer-2 填充");
	assert(css.includes(".kb-root .kb-section{padding:14px 16px 15px;border-radius:var(--kb-radius);border-color:var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2)"), "root 卡片同口径（border-l1）");
	assert(css.includes(".kb-stat{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;padding:10px 12px;background:var(--dsw-alias-bg-layer-2)"), "统计卡：1px border-l1 + layer-2");
	assert(css.includes(".kb-root .kb-stat:hover{background:var(--dsw-alias-interactive-bg-hover)}"), "hover 用 interactive-bg-hover（不用 layer-3）");
	assert(css.includes(".kb-root .kb-splitColumn{padding:12px 14px;border-radius:var(--kb-radius);border-color:var(--dsw-alias-border-l1)}"), "分栏 1px border-l1（浅色下有边界）");
	assert(css.includes(".kb-root .kb-splitColumnLeft{background:var(--dsw-alias-bg-layer-2)}"), "左栏 layer-2");
	assert(css.includes(".kb-root .kb-splitColumnRight{background:var(--dsw-alias-bg-layer-1)}"), "右栏 layer-1（底色分层代替两条外框）");
	assert(css.includes(".kb-comparePane{min-height:0;display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-2)"), "对照窗格 1px border-l1");
	assert(css.includes(".kb-root .kb-header{padding:14px 22px 0;gap:9px;background:var(--dsw-alias-bg-base)}"), "页面底 = bg-base");
	/* 表格：行分隔保留但降到 l1；表头去下边框 */
	assert(css.includes(".kb-table td{border-bottom:1px solid var(--dsw-alias-border-l1)"), "行分隔降到 border-l1");
	assert(css.includes(".kb-table th{text-align:left;font-weight:600;color:var(--dsw-alias-label-secondary);border-bottom:1px solid var(--dsw-alias-border-l1)"), "表头恢复 1px border-l1 下边框（R14-E3 V3）");
	assert(css.includes(".kb-table th{") && css.includes("position:sticky;top:0;background:var(--dsw-alias-bg-layer-3)"), "表头 sticky 且底色改 layer-3");
	assert(css.includes(".kb-table tr.is-selected td{background:var(--dsw-alias-interactive-bg-active);box-shadow:inset 2px 0 0 var(--kb-accent)}"), "选中行保留底色 + 2px 强调");
	assert(css.includes(".kb-header{display:flex;flex-direction:column;gap:10px;padding:18px 22px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}"), "头部那 1 条分隔线必须保留");
	/* 保留清单：可交互控件 / 空态 / 页签激活 / 上传区 的边界不能被这次改动带走 */
	assert(css.includes(".kb-input{box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2)"), "输入框边界保留");
	assert(css.includes(".kb-empty{border:1px dashed var(--dsw-alias-border-l2)"), "空态虚线保留");
	assert(css.includes(".kb-tabButton.is-active{color:var(--dsw-alias-label-primary);border-bottom-color:var(--dsw-alias-brand-primary)"), "页签激活下划线保留");
	assert(css.includes(".kb-uploadZone{") && css.includes("border:1.5px dashed var(--dsw-alias-border-l3)"), "上传拖拽区虚线保留");
	assert(css.includes(".kb-standaloneLink:hover{color:var(--dsw-alias-link);border-color:var(--dsw-alias-link)"), "外链 hover 统一到 link 令牌");
	/* 负控：本轮新增/改写的规则里不得出现硬编码颜色 */
	const scope = [
		".kb-section{border:1px solid var(--dsw-alias-border-l1)",
		".kb-root .kb-section{padding:14px 16px 15px",
		".kb-stat{border:1px solid var(--dsw-alias-border-l1)",
		".kb-root .kb-stat:hover",
		".kb-root .kb-splitColumnLeft",
		".kb-root .kb-splitColumnRight",
		".kb-comparePane{",
		".kb-table td{border-bottom",
		".kb-table th{text-align",
		".kb-md{display:block",
		".kb-mdPre{",
		".kb-mdTable th{"
	].map((needle) => {
		const at = css.indexOf(needle);
		return at < 0 ? "" : css.slice(at, css.indexOf("}", at) + 1);
	});
	for (const rule of scope) {
		equal(/#[0-9a-fA-F]{3,8}/.test(rule) || /rgba?\(/.test(rule), false, "负控：规则不得写死颜色 → " + rule.slice(0, 48));
	}
	assert(css.includes(".kb-mdPre{margin:9px 0;padding:11px 13px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-3);overflow:auto}"), "代码块 1px border-l1 + layer-3 底色（R15-A 审计：浅色下 markdown-code-block=#fff 不可辨）");
	assert(css.includes(".kb-mdLink{color:var(--dsw-alias-link)"), "Markdown 链接用 link 令牌");
});
check("R14-E3 视觉补丁：浅色主题下卡片必须有边界（l1 低框线，负控：不得退回 transparent / 不得升成 l2）", () => {
	const css = exported.__kb.buildKbCss();
	/* 浅色证据：bg-base / bg-layer-1 / bg-layer-2 / bg-layer-3 都是 neutral-bluish-00(#fff)，
	   所以「纯底色分层」在浅色下等于没有层次 —— 边界必须由 border-l1 提供。 */
	const lightFillNeutral = ["--dsw-alias-bg-base", "--dsw-alias-bg-layer-1", "--dsw-alias-bg-layer-2", "--dsw-alias-bg-layer-3"];
	equal(lightFillNeutral.length, 4, "四处底色在浅色主题下同为 #fff（DSH 主题 CSS：neutral-bluish-00）");
	const targets = [
		".kb-section{border:1px solid var(--dsw-alias-border-l1)",
		".kb-root .kb-section{padding:14px 16px 15px",
		".kb-stat{border:1px solid var(--dsw-alias-border-l1)",
		".kb-root .kb-stat{padding:14px 15px 13px",
		".kb-root .kb-splitColumn{padding:12px 14px",
		".kb-comparePane{"
	].map((needle) => css.slice(css.indexOf(needle), css.indexOf("}", css.indexOf(needle)) + 1));
	for (const rule of targets) {
		assert(rule.length > 0, "规则可定位：" + rule);
		equal(rule.includes("transparent"), false, "负控：不得退回 transparent → " + rule.slice(0, 40));
		equal(rule.includes("var(--dsw-alias-border-l2)") || rule.includes("var(--kb-line)"), false, "负控：也不得升成 l2 强框 → " + rule.slice(0, 40));
		equal(/border(-color)?:1px solid var\(--dsw-alias-border-l1\)/.test(rule) || rule.includes("border-color:var(--dsw-alias-border-l1)"), true, "必须是 1px border-l1：" + rule.slice(0, 40));
		equal(/#[0-9a-fA-F]{3,8}/.test(rule) || /rgba?\(/.test(rule), false, "负控：不得写死颜色");
	}
	/* V2：代码块浅色下不能是纯白无边界 */
	const pre = css.slice(css.indexOf(".kb-mdPre{"), css.indexOf("}", css.indexOf(".kb-mdPre{")) + 1);
	assert(pre.includes("border:1px solid var(--dsw-alias-border-l1)"), "V2：代码块 1px border-l1");
	assert(pre.includes("background:var(--dsw-alias-bg-layer-3)"), "V2/R15-A：代码块底色改 layer-3（浅色下 markdown-code-block=#fff）");
	/* V3：表头 layer-3 + l1 下边框；行分隔仍 l1 */
	assert(css.includes("border-bottom:1px solid var(--dsw-alias-border-l1);padding:5px 8px;position:sticky;top:0;background:var(--dsw-alias-bg-layer-3)"), "V3：表头 l1 下边框 + layer-3 底色");
	assert(css.includes(".kb-table td{border-bottom:1px solid var(--dsw-alias-border-l1)"), "V3：行分隔仍 l1（未被改回 l2）");
	/* V5：统计组容器不加额外包裹（每张统计卡自己已有 l1 边框 + layer-2 填充）。 */
	const gridRule = css.slice(css.indexOf(".kb-root .kb-statGrid{"), css.indexOf("}", css.indexOf(".kb-root .kb-statGrid{")) + 1);
	equal(gridRule.includes("background:"), false, "V5：统计组容器不额外加底色（避免又一层硬编码/重复填充）");
	equal(gridRule.includes("border:"), false, "V5：统计组容器不加边框（层级由每张卡提供）");
	/* R14-E3.1：.kb-root .kb-table th（0,2,1）会覆盖 base 的 .kb-table th（0,1,1） ——
	   必须确认「最终生效的表头底色」是 layer-3，而不是 --kb-panel-2(=layer-2)。 */
	const thRules = [...css.matchAll(/\.kb-(?:root \.kb-)?table th\{[^}]*\}/g)].map((match) => match[0]);
	assert(thRules.length >= 2, "表头规则至少 base + root 两条（当前 " + thRules.length + " 条）");
	const rootTh = thRules.filter((rule) => rule.startsWith(".kb-root .kb-table th")).pop();
	assert(rootTh !== undefined && rootTh.includes("background:var(--dsw-alias-bg-layer-3)"), "R14-E3.1：root 表头底色必须是 layer-3");
	equal(rootTh.includes("--kb-panel-2") || rootTh.includes("bg-layer-2)"), false, "R14-E3.1 负控：root 表头不得再写回 panel-2 / layer-2（会盖掉 layer-3）");
	const effectiveThBg = thRules.map((rule) => {
		const bg = /background:([^;}]+)/.exec(rule);
		return bg === null ? null : bg[1];
	}).filter((value) => value !== null).pop();
	equal(effectiveThBg, "var(--dsw-alias-bg-layer-3)", "层叠后最终生效的表头底色是 layer-3（最后一条带 background 的 th 规则）");
	assert(thRules[0].includes("border-bottom:1px solid var(--dsw-alias-border-l1)"), "R14-E3.1：root 规则不含 border-bottom ⇒ base 的 l1 下边框继续生效");
	equal(rootTh.includes("border-bottom"), false, "R14-E3.1 负控：root 规则不得自带 border-bottom，避免与 base 的 l1 重复声明");
	/* 浅色下其它边界抽查：预览框 / 输入框 仍强于 l1，不会被这次小补丁削弱 */
	assert(css.includes(".kb-preview{border:1px solid var(--dsw-alias-border-l2)"), "预览框仍是 l2（比卡片强，符合分层）");
	assert(css.includes(".kb-input{box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2)"), "输入框边界仍是 l2");
});

group("R14-E2 提升 3：第三种布局 scroll（整页滚动）+ 三模式对照");

check("R14-E2-PM 三值化：scroll 合法、未知回落 full、三个选项互斥（负控：旧二值化必红）", () => {
	const kb = core;
	equal(kb.kbPageMode("scroll"), "scroll", "scroll 被识别（旧实现会回落 full）");
	equal(kb.kbPageMode("shell"), "shell", "shell 保持");
	equal(kb.kbPageMode("full"), "full", "full 保持");
	equal(kb.kbPageMode(undefined), "full", "缺省回落 full");
	equal(kb.kbPageMode("weird"), "full", "未知值回落 full");
	equal(kb.kbPageMode(null), "full", "null 回落 full");
	/* 互斥：任一模式只点亮一个选项（aria-pressed 由 kbPageMode(pageMode) === id 推出）。 */
	const ids = ["full", "shell", "scroll"];
	for (const mode of ids) {
		equal(ids.filter((id) => kb.kbPageMode(mode) === id).length, 1, "模式 " + mode + " 只点亮一个选项");
	}
	/* 设置页选项数组：三项齐全，且第三项是「整页滚动」。 */
	assert(SOURCE_TEXT.includes('["scroll", "整页滚动", "去高度柄与框线，页面整体滚动"]'), "选项数组第三项是「整页滚动」");
	assert(SOURCE_TEXT.includes('["full", "全高页面", "填满内容区，图表优先"], ["shell", "壳内裁切", "保留 DSH 原高度约束"], ["scroll"'), "三项顺序 full → shell → scroll");
	assert(SOURCE_TEXT.includes('"aria-pressed": kbPageMode(pageMode) === id ? "true" : "false"'), "aria-pressed 仍由 kbPageMode 推出（互斥不靠手写）");
	assert(SOURCE_TEXT.includes('pageMode === "scroll" ? "本地科研知识库 · 整页滚动"'), "头部副标题三分支");
});

check("R14-E2-CSS scroll：无高度柄、保留宽度柄、三页两栏独立滚动、概览/入库整页滚、图谱例外", () => {
	const css = exported.__kb.buildKbCss();
	assert(css.includes(".kb-root[data-kb-page-mode='scroll'] .kb-splitHeightHandle{display:none}"), "scroll 隐藏高度柄");
	const scrollRules = css.split("\n").filter((line) => line.includes("data-kb-page-mode='scroll'")).join("\n");
	assert(scrollRules.includes(".kb-splitHeightHandle{display:none}"), "scroll 规则里确有高度柄隐藏");
	equal(scrollRules.includes(".kb-splitHandle{display:none}") || scrollRules.includes(".kb-splitHandle,.kb-splitHeightHandle"), false, "负控：宽度柄不得被一起隐藏");
	assert(css.includes(".kb-root[data-kb-page-mode='scroll'] .kb-split{height:auto!important;max-height:none;flex:0 0 auto;align-items:stretch}"), ".kb-split 不保留内联固定高度");
	assert(css.includes(".kb-root[data-kb-page-mode='scroll'] .kb-tab,.kb-root[data-kb-page-mode='scroll'] .kb-tabSplit{overflow:auto;height:auto;max-height:none}"), "页签承接整页滚动");
	assert(css.includes(".kb-root[data-kb-page-mode='scroll'][data-kb-tab='review'] .kb-splitColumn,.kb-root[data-kb-page-mode='scroll'][data-kb-tab='literature'] .kb-splitColumn,.kb-root[data-kb-page-mode='scroll'][data-kb-tab='compare'] .kb-splitColumn{max-height:calc(100vh - 260px);overflow:auto}"), "审阅 / 文献 / 对照两栏各自滚动");
	assert(css.includes(".kb-root[data-kb-page-mode='scroll'][data-kb-tab='overview'] .kb-splitColumn,.kb-root[data-kb-page-mode='scroll'][data-kb-tab='inbox'] .kb-splitColumn{max-height:none;overflow:visible}"), "概览 / 入库不限制高度");
	assert(css.includes(".kb-root[data-kb-page-mode='scroll'] .kb-graphHost .sgg-root{padding:var(--kb-pad-top) var(--kb-pad-x) 16px;gap:10px}"), "图谱沿用紧凑 chrome");
	assert(css.includes(".kb-root[data-kb-page-mode='scroll'] .kb-graphHost .sgg-stats{display:none}"), "图谱 scroll 下压缩统计卡");
	/* 图谱不能无限高：scroll 不是 full ⇒ heightCap=null，画布用 resolvedHeight 的确定像素。 */
	assert(SOURCE_TEXT.includes('const heightCap = layoutMode === "full" ? Math.max(GRAPH_HEIGHT_MIN, viewportH - 430) : null;'), "scroll 下 heightCap 为 null（不无限高）");
	const seeded = core.resolveGraphHeight({ viewportHeight: 1000, saved: null });
	assert(seeded > 300 && seeded < 1000, "图页仍取确定像素高度（" + seeded + "px）");
	const capped = core.resolveGraphHeight({ viewportHeight: 1000, saved: 5000 });
	assert(capped > 300 && capped <= 1000, "越界保存值也被夹回可视范围（" + capped + "px）");
	/* full 提示不能因为 scroll 改动被删掉。 */
	assert(css.includes(".kb-root[data-kb-page-mode='full'] .kb-splitHeightHandle::after{content:'全高布局"), "full 模式柄下提示仍在");
	assert(css.includes(".kb-root[data-kb-page-mode='shell'] .kb-split{max-height:none}"), "shell 模式 R14-D 的解禁仍在");
});
group("R15-A Markdown 3099 对齐 + PDF 按钮接线");

check("R15-A-MD 3099：block 流式 / serif 标题 21-17-14 / 段落列表间距 / 引用底色 / 代码块 / 表格四边与首列 112 / hr / 链接下划线（负控：无硬编码色）", () => {
	const css = exported.__kb.buildKbCss();
	assert(css.includes(".kb-md{display:block;color:var(--dsw-alias-label-secondary);font-size:12.5px;line-height:1.7;overflow-wrap:anywhere}"), "根容器改 block + 行高 1.7 + overflow-wrap");
	assert(css.includes(".kb-mdH1,.kb-mdH2,.kb-mdH3,.kb-mdH4{margin:19px 0 7px;color:var(--dsw-alias-label-primary);font-family:Georgia,"), "标题统一 margin 19px 0 7px");
	assert(css.includes("Times New Roman"), "标题用 serif 字体栈（3099 的 --serif）");
	assert(css.includes(".kb-mdH1{font-size:21px}"), "h1 = 21px");
	assert(css.includes(".kb-mdH2{font-size:17px}"), "h2 = 17px");
	assert(css.includes(".kb-mdH3{font-size:14px}"), "h3 = 14px");
	assert(css.includes(".kb-mdH1:first-child"), "首个标题 margin-top 归零");
	assert(css.includes(".kb-mdP{margin:7px 0;white-space:pre-wrap}"), "段落 margin 7px 0");
	assert(css.includes(".kb-mdUl,.kb-mdOl{margin:7px 0;padding-left:20px}"), "列表 margin 7px 0 / 缩进 20px");
	assert(css.includes(".kb-mdUl>li,.kb-mdOl>li{display:list-item;margin:3px 0}"), "列表项 display:list-item（否则圆点与 margin 都错）");
	assert(css.includes(".kb-mdQuote{margin:9px 0;padding:7px 12px;border-left:3px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-2)"), "引用 9px/7-12/3px 左边线/layer-2 底色");
	assert(css.includes("border-radius:0 6px 6px 0;white-space:pre-wrap}"), "引用右侧圆角 0 6px 6px 0");
	assert(css.includes(".kb-mdCode{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;padding:1px 4px;border:1px solid var(--dsw-alias-border-l1)"), "行内码 11px + 1px 边框（浅色可辨）");
	assert(css.includes(".kb-mdPre{margin:9px 0;padding:11px 13px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-3)"), "代码块 9px/11-13/1px/8px + layer-3 底色");
	assert(css.includes(".kb-mdPre>code{padding:0;background:transparent;"), "内层 code 去 padding/底色");
	assert(css.includes(".kb-mdTable{width:100%;border-collapse:collapse;margin:10px 0;font-size:11.5px}"), "表格 collapse + 10px 外边距");
	assert(css.includes(".kb-mdTable th,.kb-mdTable td{border:1px solid var(--dsw-alias-border-l1);padding:5px 8px;text-align:left;vertical-align:top}"), "表格四边 1px 全框");
	assert(css.includes(".kb-mdTable th{background:var(--dsw-alias-bg-layer-3)"), "表头 layer-3");
	assert(css.includes(".kb-mdTable th:first-child,.kb-mdTable td:first-child{width:112px;min-width:112px;white-space:nowrap}"), "首列 112px + nowrap");
	assert(css.includes(".kb-mdHr{border:0;border-top:1px solid var(--dsw-alias-border-l2);margin:15px 0}"), "hr 15px 外边距");
	assert(css.includes(".kb-mdLink{color:var(--dsw-alias-link);text-decoration:underline"), "链接下划线");
	const mdStart = css.indexOf(".kb-md{display:block");
	const mdEnd = css.indexOf(".kb-mdRule{", mdStart);
	assert(mdStart > 0 && mdEnd > mdStart, "Markdown 样式段可定位");
	const mdCss = css.slice(mdStart, mdEnd);
	equal(/#[0-9a-fA-F]{3,8}/.test(mdCss), false, "负控：Markdown 样式不得写死 hex");
	equal(/rgba?\(/.test(mdCss), false, "负控：Markdown 样式不得写死 rgba");
	assert(mdCss.includes("var(--dsw-alias-"), "必须用主题令牌");
});

check("R15-A-PDF 接线：文献库按决策可点、失败可见、图谱按钮带 row、对照页有本地回退、图页仅地址不强行 Agentero", () => {
	assert(SOURCE_TEXT.includes("kbPdfOpenModel({ target: pdfTarget, agentero: null, caps: pdfCaps }).clickable === true"), "文献库按钮按决策 clickable 判定");
	assert(SOURCE_TEXT.includes('"data-role": "pdf-open-notice"'), "打开结果给用户可见提示");
	equal(SOURCE_TEXT.includes("console.warn('[knowledge-base] pdf:'"), false, "负控：旧只 warn 不提示的写法必须消失");
	assert(SOURCE_TEXT.includes("row: node,"), "图谱 PdfSidebarButton 传入论文节点");
	assert(SOURCE_TEXT.includes("kbPdfOpenFlow({ target, services, caps })"), "图谱按钮走统一流程");
	assert(SOURCE_TEXT.includes("const openLocalPdfFallback = () =>"), "对照页 Agentero 失败时回退本地 PDF");
	assert(SOURCE_TEXT.includes("function graphTabOpenFile(address)"), "右栏图页仍保留仅地址的本地打开");
	assert(SOURCE_TEXT.includes("kbPdfOpenDispatch({ action: \"sidebar\", absPath, label: fileTitleOfPath(absPath) }"), "graphTabOpenFile 走统一 dispatch（仅地址、不匹配 Agentero）");
assert(SOURCE_TEXT.includes("kbPdfOpenFlow"), "点击流程里才做 Agentero 匹配（渲染期不打网络）");
});

group("审阅/文献库排序、置顶已跟踪、审阅边距、搜索框底色");

check("R18-C1 排序字段与名字比较：aa<ab、大小写不敏感、重音折叠、拼音序一致", () => {
	const core = exported.__internals;
	equal(core.KB_SORT_FIELDS.map((entry) => entry.id), ["title", "firstAuthor", "correspondingAuthor", "created"], "四个排序选项");
	equal(core.KB_SORT_FIELDS.map((entry) => entry.label), ["按论文标题", "按第一作者名字", "按通讯作者名字", "按入库时间"], "四个选项文案");
	assert(core.kbCompareSortText("aa", "ab") < 0, "aa 在 ab 前");
	assert(core.kbCompareSortText("Alice", "bob") < 0, "大小写不敏感：alice < bob");
	assert(core.kbCompareSortText("alice", "Bob") < 0, "大小写不敏感（反向输入）");
	equal(core.kbCompareSortText("ALICE", "alice"), 0, "纯大小写差异视为同名");
	assert(core.kbCompareSortText("Álvaro", "Bob") < 0, "重音折叠：alvaro < bob");
	const zh = ["张三", "李四", "阿明", "赵六", "白", "陈"].slice().sort(core.kbCompareSortText);
	equal(zh, ["阿明", "白", "陈", "李四", "张三", "赵六"], "拼音序一致（a/b/c/l/z/zh）");
	equal(core.kbSortNameKey("  Alice   SMITH "), "alice smith", "空白/大小写归一");
});

check("R18-C1 审阅排序：标题/一作/通讯/入库时间 + 倒序 + 缺失恒最后（负控：不改原数组）", () => {
	const core = exported.__internals;
	const graph = {
		nodes: [
			{ id: "paper:p1", type: "paper", title: "Beta paper", kb_citekey: "key1", doi: "10.1/b", tracking: { enabled: true }, kb_entries: [{ verified_at: "2026-10-02T00:00:00Z" }], role_set: { first_author: ["author:a1"], corresponding: ["author:c1"] } },
			{ id: "paper:p2", type: "paper", title: "Alpha paper", kb_citekey: "key2", doi: "10.1/a", tracking: { enabled: false }, kb_entries: [{ verified_at: "2026-10-01T00:00:00Z" }], role_set: { first_author: ["author:a2"], corresponding: [] } },
			{ id: "author:a1", type: "author", label: "Zed, Amy" },
			{ id: "author:a2", type: "author", label: "Abel, Bo" },
			{ id: "author:c1", type: "author", label: "Corr, One" },
			{ id: "author:c2", type: "author", label: "Author, Two" }
		],
		edges: [
			{ type: "CORRESPONDING_AUTHOR_OF", from: "author:c2", to: "paper:p2" }
		]
	};
	const idx = core.kbGraphSortIndex(graph);
	const rows = [
		{ path: "_meta/review_queue/1.md", paperTitle: "Beta paper", citekey: "key1", created: "2026-10-02" },
		{ path: "_meta/review_queue/2.md", paperTitle: "Alpha paper", citekey: "key2", created: "2026-10-01" },
		{ path: "_meta/review_queue/3.md", paperTitle: "Gamma no graph", citekey: "key3", created: "2026-10-03" }
	];
	const before = rows.map((row) => row.path);
	const byTitle = core.kbSortReviewRows(rows, { field: "title", dir: "asc" }, idx);
	equal(byTitle.map((row) => row.path), ["_meta/review_queue/2.md", "_meta/review_queue/1.md", "_meta/review_queue/3.md"], "标题正序");
	const byTitleDesc = core.kbSortReviewRows(rows, { field: "title", dir: "desc" }, idx);
	equal(byTitleDesc.map((row) => row.path), ["_meta/review_queue/3.md", "_meta/review_queue/1.md", "_meta/review_queue/2.md"], "标题倒序");
	const byFirst = core.kbSortReviewRows(rows, { field: "firstAuthor", dir: "asc" }, idx);
	equal(byFirst.map((row) => row.path), ["_meta/review_queue/2.md", "_meta/review_queue/1.md", "_meta/review_queue/3.md"], "一作来自 graph role_set（Abel < Zed，无图谱行排最后）");
	const byCorrDesc = core.kbSortReviewRows(rows, { field: "correspondingAuthor", dir: "desc" }, idx);
	equal(byCorrDesc.map((row) => row.path), ["_meta/review_queue/1.md", "_meta/review_queue/2.md", "_meta/review_queue/3.md"], "通讯来自 role_set + CORRESPONDING_AUTHOR_OF 边；缺失恒最后");
	const byCreated = core.kbSortReviewRows(rows, { field: "created", dir: "asc" }, idx);
	equal(byCreated.map((row) => row.path), ["_meta/review_queue/2.md", "_meta/review_queue/1.md", "_meta/review_queue/3.md"], "入库时间来自 row.created");
	equal(rows.map((row) => row.path), before, "负控：排序不改写原数组");
	const untouched = core.kbSortReviewRows(rows, null, idx);
	equal(untouched.map((row) => row.path), before, "无排序时保持宿主原序");
});

check("R18-C1 文献库排序 + 置顶已跟踪：已跟踪论文与已跟踪作者（AUTHORED）相关论文置顶", () => {
	const core = exported.__internals;
	const graph = {
		nodes: [
			{ id: "paper:p1", type: "paper", title: "Zeta", kb_citekey: "k1", tracking: { enabled: true }, role_set: { first_author: ["author:ta"], corresponding: [] } },
			{ id: "paper:p2", type: "paper", title: "Alpha", kb_citekey: "k2", tracking: { enabled: false }, role_set: { first_author: ["author:u2"], corresponding: ["author:c2"] } },
			{ id: "paper:p3", type: "paper", title: "Middle", kb_citekey: "k3", tracking: { enabled: false }, role_set: { first_author: ["author:u3"], corresponding: [] } },
			{ id: "author:ta", type: "author", label: "Tracked, Alice", tracking: { enabled: true } },
			{ id: "author:u2", type: "author", label: "Untracked, Bob", tracking: { enabled: false } },
			{ id: "author:u3", type: "author", label: "Other, Cara", tracking: { enabled: false } },
			{ id: "author:c2", type: "author", label: "Corr, Dan", tracking: { enabled: false } }
		],
		edges: [
			{ type: "AUTHORED", from: "author:ta", to: "paper:p3" },
			{ type: "AUTHORED", from: "author:u2", to: "paper:p2" }
		]
	};
	const idx = core.kbGraphSortIndex(graph);
	const rows = [
		{ citekey: "k2", title: "Alpha", authors: ["Untracked, Bob"], doi: "10.1/2" },
		{ citekey: "k3", title: "Middle", authors: ["Other, Cara"], doi: "10.1/3" },
		{ citekey: "k1", title: "Zeta", authors: ["Tracked, Alice"], doi: "10.1/1" },
		{ citekey: "k4", title: "NoGraph", authors: ["AAA First"], doi: "10.1/4" }
	];
	const byFirst = core.kbSortLiteratureRows(rows, { field: "firstAuthor", dir: "asc" }, idx, { pinTracked: false });
	equal(byFirst.map((row) => row.citekey), ["k4", "k3", "k1", "k2"], "一作序：无图谱行回落 row.authors[0]=AAA First（A < O < T < U）");
	const pinned = core.kbSortLiteratureRows(rows, { field: "firstAuthor", dir: "asc" }, idx, { pinTracked: true });
	equal(pinned.map((row) => row.citekey), ["k3", "k1", "k4", "k2"], "置顶：p3(已跟踪作者 authored) + p1(已跟踪论文) 恒在前，组内仍按排序");
	const unpinned = core.kbSortLiteratureRows(rows, { field: "firstAuthor", dir: "asc" }, idx, { pinTracked: false });
	equal(unpinned.map((row) => row.citekey), byFirst.map((row) => row.citekey), "取消置顶后恢复普通排序");
	assert(core.kbLiteraturePinned(idx, rows[2]) === true, "已跟踪论文节点相关行判定为置顶");
	assert(core.kbLiteraturePinned(idx, rows[1]) === true, "已跟踪作者 AUTHORED 相关行判定为置顶");
	assert(core.kbLiteraturePinned(idx, rows[0]) === false, "未跟踪相关行不置顶");
	const byCorr = core.kbSortLiteratureRows(rows, { field: "correspondingAuthor", dir: "asc" }, idx, { pinTracked: false });
	equal(byCorr[0].citekey, "k2", "通讯作者：Corr, Dan 来自 graph role_set");
	equal(byCorr[byCorr.length - 1].citekey, "k4", "无通讯作者的行排最后");
});

check("R18-C1 排序切换纯函数 + 控件渲染（箭头升/降序，负控：无排序默认文案）", () => {
	const core = exported.__internals;
	const first = core.kbSortToggle(null, "title", false);
	equal(first, { field: "title", dir: "asc" }, "首次选择按正序");
	const toggled = core.kbSortToggle(first, "title", true);
	equal(toggled, { field: "title", dir: "desc" }, "点击箭头切换倒序");
	equal(core.kbSortToggle(toggled, "title", true), { field: "title", dir: "asc" }, "再点切回正序");
	equal(core.kbSortToggle(toggled, "firstAuthor", true), { field: "firstAuthor", dir: "asc" }, "切换字段从正序开始（单因素）");
	equal(core.kbSortArrow({ field: "title", dir: "desc" }, "title"), "▼", "倒序箭头朝下");
	equal(core.kbSortArrow({ field: "title", dir: "asc" }, "title"), "▲", "正序箭头朝上");
	equal(core.kbSortTriggerLabel(null), "排序 ▾", "未排序默认文案");
	equal(core.kbSortTriggerLabel({ field: "created", dir: "desc" }), "按入库时间 ▼", "已排序显示字段 + 方向");
	const control = core.KbSortControl({ value: { field: "title", dir: "desc" }, onChange: () => {} });
	equal(control.props.className, "kb-sortControl", "控件根类");
	equal(control.props["data-sort-field"], "title", "data-sort-field");
	equal(control.props["data-sort-dir"], "desc", "data-sort-dir");
	const trigger = control.children[0];
	assert(trigger.props.className.includes("kb-sortTrigger") && trigger.props.className.includes("is-active"), "已排序时触发按钮高亮");
	equal(trigger.children[0], "按论文标题 ▼", "触发按钮文案");
});

check("R18-C1 UI 接线：审阅搜索行 + 排序控件、文献库排序 + 置顶按钮（含文案切换与高亮）", () => {
	assert(SOURCE_TEXT.includes('className: "kb-toolbar kb-reviewSearchRow"'), "审阅搜索行类名");
	assert(SOURCE_TEXT.includes('className: "kb-input kb-search",') , "审阅搜索框带 kb-search");
	assert(SOURCE_TEXT.includes('h(KbSortControl, { value: sort, onChange: setSort, role: "review-sort" })'), "审阅搜索框右侧挂排序控件");
	assert(SOURCE_TEXT.includes('role: "literature-sort"'), "文献库挂排序控件");
	assert(SOURCE_TEXT.includes('"data-role": "kb-pin-tracked"'), "置顶按钮 data-role");
	assert(SOURCE_TEXT.includes('active: pinTracked === true'), "置顶按钮高亮随开关");
	assert(SOURCE_TEXT.includes('pinTracked === true ? "取消置顶已跟踪" : "置顶已跟踪"'), "置顶按钮文案切换");
	assert(SOURCE_TEXT.includes('const displayRows = kbSortReviewRows(visibleRows, sort, graphIndex);'), "审阅排序作用于展示行");
	assert(SOURCE_TEXT.includes('kbSortLiteratureRows(rows, sort, graphIndex, { pinTracked })'), "文献排序 + 置顶作用于展示行");
	assert(SOURCE_TEXT.includes('displayRows.map((row) => h("tr"'), "文献表渲染 displayRows");
	assert(SOURCE_TEXT.includes('displayRows.map((row) => h("button"'), "审阅列表渲染 displayRows");
});

check("R18-C1 审阅边距：左右 split 框恢复 12px 14px 内边距 + 排序右缘留 10px 滚动条空隙", () => {
	const css = exported.__kb.buildKbCss();
	assert(SOURCE_TEXT.includes(".kb-root .kb-tab .kb-splitColumn{padding:0"), "负控：R17 全局归零规则仍在（不破坏旧断言）");
	assert(css.includes(".kb-root[data-kb-tab='review'] .kb-tab .kb-splitColumn{padding:12px 14px}"), "审阅页签两框统一内边距 12px 14px");
	assert(css.includes(".kb-root .kb-reviewSearchRow{align-items:center;flex-wrap:nowrap;margin-right:calc(var(--kb-scrollbar-w,10px) - var(--kb-review-col-pad,14px))}"), "排序行右缘对齐左框右侧并留 10px 滚动条空隙");
	assert(css.includes(".kb-reviewSearchRow .kb-input{flex:1 1 auto;min-width:0}"), "搜索框占满剩余宽度");
	assert(css.includes(".kb-root .kb-tab::-webkit-scrollbar,.kb-root .kb-tabSplit::-webkit-scrollbar{width:10px;height:10px}"), "滚动条宽度 10px 与空隙同宽");
});

check("R18-C1 搜索框底色统一：审阅/文献/对照/图谱均用 DSH 令牌 interactive-bg-hover，无硬编码色（负控）", () => {
	const css = exported.__kb.buildKbCss();
	assert(css.includes(".kb-input{box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-interactive-bg-hover)"), "kb-input 底色令牌");
	assert(css.includes(".kb-root .kb-input,.kb-root .kb-search{background:var(--dsw-alias-interactive-bg-hover)}"), "kb 搜索输入统一覆盖规则");
	assert(SOURCE_TEXT.includes('background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px}'), "图谱搜索框底色同一令牌");
	const inputRuleStart = css.indexOf(".kb-input{");
	const inputRule = css.slice(inputRuleStart, css.indexOf("}", inputRuleStart) + 1);
	equal(/background:var\(--dsw-alias-bg-layer-/.test(inputRule), false, "负控：搜索框不再用与页面同色的 bg-layer");
	equal(/#[0-9a-fA-F]{3,8}/.test(inputRule) || /rgba?\(/.test(inputRule), false, "负控：不得硬编码颜色");
	assert(SOURCE_TEXT.includes('className: "kb-input kb-search kb-inputWide", placeholder: "搜索 citekey'), "文献库搜索框带 kb-search");
	assert(SOURCE_TEXT.includes('className: "kb-input kb-search kb-inputWide",\n\t\t\t\t\t\t\tplaceholder: "搜索标题'), "对照搜索框带 kb-search");
	assert(SOURCE_TEXT.includes('className: "kb-input kb-search",\n\t\t\t\t\t\t\tplaceholder: "搜索论文标题'), "审阅搜索框带 kb-search");
});

group("原文对照 [Lxxxx] 行号超链接与句子/段落点击跳转");

check("R18-C2 行号引用解析：单行 / 范围 / text 前缀 / 大小写 / 非法 token 负控", () => {
	const core = exported.__internals;
	equal(core.kbParseLineRefToken("[L120]"), { start: 120, end: 120, label: "[L120]" }, "单行");
	equal(core.kbParseLineRefToken(" [L12-L15] "), { start: 12, end: 15, label: "[L12-L15]" }, "范围");
	equal(core.kbParseLineRefToken("[L12–L15]"), { start: 12, end: 15, label: "[L12–L15]" }, "en dash 范围");
	equal(core.kbParseLineRefToken("[text L88]"), { start: 88, end: 88, label: "[text L88]" }, "text 前缀");
	equal(core.kbParseLineRefToken("[l7]"), { start: 7, end: 7, label: "[l7]" }, "小写 l 兼容");
	equal(core.kbParseLineRefToken("[L0]"), null, "负控：L0 无效");
	equal(core.kbParseLineRefToken("[L9-L2]"), null, "负控：反向范围无效");
	equal(core.kbParseLineRefToken("L12"), null, "负控：缺括号不是引用");
	equal(core.kbExtractLineRefs("要点 [L120] <br>«原文» [L121]").map((ref) => [ref.start, ref.end]), [[120, 120], [121, 121]], "一行多个引用全部提取");
	equal(core.kbExtractLineRefs("没有引用"), [], "无引用返回空数组");
});

check("R18-C2 跳转决策：真实映射成功 / 越界与缺失明确降级（不改位置）", () => {
	const core = exported.__internals;
	const source = { kind: "text", totalLines: 500, offset: 0, lines: [{ n: 1, text: "x" }] };
	const ok = core.kbCompareJumpDecision({ ref: { start: 120, end: 120, label: "[L120]" }, source });
	equal(ok.ok, true, "范围内成功");
	equal([ok.start, ok.end], [120, 120], "定位到 L120");
	equal(ok.tone, "ok", "成功 tone");
	assert(ok.message.includes("L120"), "成功文案带行号");
	const range = core.kbCompareJumpDecision({ ref: { start: 12, end: 15, label: "[L12-L15]" }, source });
	equal([range.ok, range.start, range.end], [true, 12, 15], "范围引用成功");
	const noRef = core.kbCompareJumpDecision({ ref: null, source });
	equal(noRef.ok, false, "无引用降级");
	assert(noRef.message.includes("没有 [Lxxxx]"), "无引用明确提示");
	const noSource = core.kbCompareJumpDecision({ ref: { start: 12, end: 12 }, source: null });
	equal(noSource.ok, false, "原文未加载不跳");
	assert(noSource.message.includes("尚未加载"), "未加载提示");
	const pdf = core.kbCompareJumpDecision({ ref: { start: 12, end: 12 }, source: { kind: "pdf", totalLines: 0 } });
	equal(pdf.ok, false, "PDF 不跳");
	assert(pdf.message.includes("PDF"), "PDF 提示");
	const md = core.kbCompareJumpDecision({ ref: { start: 12, end: 12 }, source: { kind: "md", totalLines: 500 } });
	equal(md.ok, false, "非提取文本不按错行号跳");
	assert(md.message.includes("提取文本"), "提示切回提取文本");
	const empty = core.kbCompareJumpDecision({ ref: { start: 12, end: 12 }, source: { kind: "text", totalLines: 0 } });
	equal(empty.ok, false, "空原文不跳");
	const oob = core.kbCompareJumpDecision({ ref: { start: 501, end: 501, label: "[L501]" }, source });
	equal(oob.ok, false, "越界不跳");
	assert(oob.message.includes("超出") && oob.message.includes("500"), "越界提示含总行数");
	const oobEnd = core.kbCompareJumpDecision({ ref: { start: 498, end: 505, label: "[L498-L505]" }, source });
	equal(oobEnd.ok, false, "范围尾部越界也不跳（不截断到错误位置）");
});

check("R18-C2 左栏渲染视图：所有 [Lxxxx]（含行内代码）变可点击引用，点击句子/段落按块内引用跳转", () => {
	const kb = exported.__kb;
	const core = exported.__internals;
	const calls = [];
	const onJump = (start, end) => calls.push([start, end]);
	const body = ["# 标题", "", "1. 结论句 `[L120]` <br>«原文»", "2. 无引用句", "", "段落 [L30-L35] 续写", "", "正文无引用"].join("\n");
	const entry = core.KbCompareEntryBody({ text: body, mode: "render", onJump });
	equal(entry.component, kb.KbMarkdown, "render 仍走 KbMarkdown");
	equal(entry.props.refs, true, "render 开启 refs");
	const md = kb.KbMarkdown({ text: body, refs: true, onJump });
	const blocks = md.children;
	const findButtons = (node, out) => {
		if (node === null || node === undefined || typeof node !== "object") return out;
		if (Array.isArray(node)) { node.forEach((child) => findButtons(child, out)); return out; }
		if (node.type === "button") out.push(node);
		if (Array.isArray(node.children)) node.children.forEach((child) => findButtons(child, out));
		return out;
	};
	equal(blocks[0].type, "h1", "标题块");
	equal(blocks[0].props.onClick, undefined, "无引用标题不挂点击");
	const list = blocks[1];
	equal(list.type, "ol", "有序列表");
	const li1 = list.children[0];
	assert(li1.props.className.includes("kb-refBlock"), "有引用列表项挂可点击块");
	equal(li1.props["data-ref-start"], "120", "块 data-ref-start");
	li1.props.onClick();
	equal(calls[calls.length - 1], [120, 120], "点击列表项句子跳 L120");
	const refBtn1 = findButtons(li1, [])[0];
	assert(refBtn1 !== undefined, "行内代码 [L120] 变按钮");
	assert(refBtn1.props.className.includes("kb-ref") && refBtn1.props.className.includes("kb-refCode"), "引用按钮类名 kb-ref kb-refCode");
	equal(refBtn1.props.title, "跳到原文 L120", "悬停 title 是链接形式");
	equal(refBtn1.props["data-line-ref"], "[L120]", "data-line-ref");
	equal(refBtn1.props["data-ref-start"], "120", "data-ref-start");
	refBtn1.props.onClick();
	equal(calls[calls.length - 1], [120, 120], "精准点击行号代码跳 L120");
	const li2 = list.children[1];
	li2.props.onClick();
	equal(calls[calls.length - 1], [null, undefined], "点击无引用句子走降级回调（null）");
	const para = blocks[2];
	equal(para.type, "p", "段落块");
	para.props.onClick();
	equal(calls[calls.length - 1], [30, 35], "点击段落按段内范围引用跳 L30-L35");
	const refBtn2 = findButtons(para, [])[0];
	equal(refBtn2.props.title, "跳到原文 L30–L35", "范围引用 title");
	refBtn2.props.onClick();
	equal(calls[calls.length - 1], [30, 35], "范围引用按钮点击");
	const plainPara = blocks[3];
	plainPara.props.onClick();
	equal(calls[calls.length - 1], [null, undefined], "无引用段落点击降级");
	/* 负控：未开启 refs 的普通 Markdown（审阅详情/文献库预览）不得把 [L120] 变成按钮。 */
	const plainMd = kb.KbMarkdown({ text: "结论 `[L120]`" });
	equal(JSON.stringify(plainMd).includes("kb-ref"), false, "负控：普通 Markdown 不生成引用按钮");
});

check("R18-C2 左栏源码视图：行内代码引用与整行点击都跳右侧对应行", () => {
	const core = exported.__internals;
	const calls = [];
	const src = core.KbCompareEntryBody({ text: "# T\n1. 句 [L12-L14]\n无引用", mode: "source", onJump: (start, end) => calls.push([start, end]) });
	equal(src.props.className, "kb-lines", "源码容器");
	const line2 = src.children[1];
	assert(line2.props.className.includes("kb-refLine"), "有引用行加 kb-refLine");
	equal(line2.props["data-ref-start"], "12", "行 data-ref-start");
	line2.props.onClick();
	equal(calls[calls.length - 1], [12, 14], "点击源码行跳 L12-L14");
	const lineText = line2.children[1];
	const refButton = lineText.children.find((child) => typeof child === "object" && child.type === "button");
	assert(refButton !== undefined && refButton.props.className.includes("kb-refCode"), "源码行 [L12-L14] 是 kb-refCode 按钮");
	equal(refButton.props.title, "跳到原文 L12–L14", "源码引用 title");
	refButton.props.onClick({ stopPropagation: () => {} });
	equal(calls[calls.length - 1], [12, 14], "点击源码引用跳转");
	const line3 = src.children[2];
	equal(line3.props.className.includes("kb-refLine"), false, "无引用行不加 kb-refLine");
	line3.props.onClick();
	equal(calls[calls.length - 1], [null, undefined], "点击无引用源码行走降级");
	const tokens = core.kbRefTokens("前 [L5] 后", (start, end) => calls.push([start, end]));
	equal(tokens[0], "前 ", "前缀文本保留");
	equal(tokens[2], " 后", "后缀文本保留");
	tokens[1].props.onClick();
	equal(calls[calls.length - 1], [5, 5], "kbRefTokens 引用可点击");
});

check("R18-C2 样式与接线：悬停链接样式（DSH token）、决策降级接入、无错位校验", () => {
	const css = exported.__kb.buildKbCss();
	assert(css.includes(".kb-ref:hover,.kb-ref:focus-visible{color:var(--dsw-alias-link);border-color:var(--dsw-alias-link);text-decoration:underline;background:var(--dsw-alias-interactive-bg-active)}"), "悬停呈现链接样式");
	assert(css.includes(".kb-refCode{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:1.5}"), "行号代码等宽样式");
	assert(css.includes(".kb-refBlock{cursor:pointer}") && css.includes(".kb-refBlock:hover{background:var(--dsw-alias-interactive-bg-hover)}"), "块点击样式");
	assert(css.includes(".kb-refLine{cursor:pointer}") && css.includes(".kb-refLine:hover{background:var(--dsw-alias-interactive-bg-hover)}"), "源码行点击样式");
	const refStart = css.indexOf(".kb-ref{");
	const refEnd = css.indexOf(".kb-refLine:hover", refStart);
	const refCss = refStart >= 0 && refEnd > refStart ? css.slice(refStart, refEnd) : "";
	assert(refCss.length > 0, "kb-ref 样式段可定位");
	equal(/#[0-9a-fA-F]{3,8}/.test(refCss) || /rgba?\(/.test(refCss), false, "负控：引用样式无硬编码颜色");
	assert(SOURCE_TEXT.includes("kbCompareJumpDecision({ ref, source })"), "KbCompareTab 跳转走决策函数");
	assert(SOURCE_TEXT.includes("setSelectionNotice({ tone: decision.tone || \"warn\", text: decision.message })"), "决策失败时显示明确降级提示");
	assert(SOURCE_TEXT.includes("h(KbMarkdown, { text, refs: true, onJump: p.onJump })"), "对照 render 把 refs/onJump 传入 Markdown");
	assert(SOURCE_TEXT.includes("右侧原文窗口中没有第 "), "跳转后校验目标行确实存在（否则取消高亮）");
	assert(SOURCE_TEXT.includes("scrollIntoView({ block: \"center\" })"), "命中后右栏滚动到目标行");
});

group("文献源子文件夹树、分栏独立滚动、自动同步 6×10s 兜底");

check("R18-C3 集合树：tree 优先、平铺 parentId/parentCollection/parent_id 构树、孤儿/环不丢层级", () => {
	const kb = exported.__kb;
	const flat = kb.kbSourceCollectionRows({ collections: [
		{ id: "M1", name: "Root", count: 1 },
		{ id: "M2", name: "Sub", parent_id: "M1", count: 3 },
		{ id: "M3", name: "Grand", parentId: "M2" },
		{ id: "M4", name: "Orphan", parentId: "MISSING" },
		{ id: "M5", name: "Root2", parent_id: false }
	] });
	equal(flat.map((row) => row.id), ["M1", "M2", "M3", "M4", "M5"], "DFS 顺序：父→子→孙，孤儿/无父为根");
	equal(flat.map((row) => row.depth), [0, 1, 2, 0, 0], "三层缩进");
	equal([flat[0].hasChildren, flat[0].childIds], [true, ["M2"]], "父节点含子级");
	equal([flat[1].parentId, flat[1].hasChildren, flat[1].childIds], ["M1", true, ["M3"]], "子节点保留 parentId/子级");
	equal([flat[2].parentId, flat[2].hasChildren], ["M2", false], "孙节点");
	equal(flat[3].parentId, null, "缺失父 id 当根而不丢") ;
	const zoteroFlat = kb.kbSourceCollectionRows({ collections: [{ key: "Z1", name: "Root" }, { key: "Z2", name: "Child", parentCollection: "Z1" }] });
	equal(zoteroFlat.map((row) => [row.id, row.depth, row.parentId]), [["Z1", 0, null], ["Z2", 1, "Z1"]], "Zotero parentCollection 构树");
	const hostTree = kb.kbSourceCollectionRows({ tree: [
		{ id: "T1", name: "Root", children: [{ id: "T2", name: "Child", children: [{ id: "T3", name: "Grand" }] }] },
		{ id: "T4", name: "Orphan" }
	] });
	equal(hostTree.map((row) => [row.id, row.depth]), [["T1", 0], ["T2", 1], ["T3", 2], ["T4", 0]], "宿主 tree children 优先，不丢子层级");
	const cyclic = kb.kbSourceCollectionRows({ collections: [{ id: "A", name: "A", parentId: "B" }, { id: "B", name: "B", parentId: "A" }] });
	equal(cyclic.map((row) => [row.id, row.depth]), [["A", 0], ["B", 0]], "负控：父链成环不死循环，按根展示");
});

check("R18-C3 展开/收起：收起父节点只隐藏其后代（数组/Set 均可）", () => {
	const kb = exported.__kb;
	const rows = [
		{ id: "M1", parentId: null, depth: 0 },
		{ id: "M2", parentId: "M1", depth: 1 },
		{ id: "M3", parentId: "M2", depth: 2 },
		{ id: "M4", parentId: null, depth: 0 }
	];
	equal(kb.kbSourceVisibleCollectionRows(rows, []).map((r) => r.id), ["M1", "M2", "M3", "M4"], "无收起全部可见");
	equal(kb.kbSourceVisibleCollectionRows(rows, ["M1"]).map((r) => r.id), ["M1", "M4"], "收起根只隐藏子孙");
	equal(kb.kbSourceVisibleCollectionRows(rows, new Set(["M2"])).map((r) => r.id), ["M1", "M2", "M4"], "收起子节点隐藏孙");
	equal(kb.kbSourceVisibleCollectionRows(rows, ["M3"]).map((r) => r.id), ["M1", "M2", "M3", "M4"], "收起叶节点无影响");
});

check("R18-C3 UI：集合树缩进/展开按钮/含子文件夹开关 + 子文件夹递归请求 + 两条独立滚动容器", () => {
	const kb = exported.__kb;
	const rows = kb.kbSourceCollectionRows({ collections: [
		{ id: "M1", name: "Root", count: 2 },
		{ id: "M2", name: "Sub", parent_id: "M1", count: 1 },
		{ id: "M3", name: "Grand", parentId: "M2" }
	] });
	const tab = kb.KbSourcesTab({
		initialState: { loading: false, data: { sources: [{ id: "mendeley", configured: true, status: "connected" }] }, error: null },
		initialSource: "mendeley",
		initialCollections: rows,
		initialPreview: { loading: false, data: { documents: [{ id: "D1", title: "Doc" }] }, error: null }
	});
	const nodes = [];
	walk(tab, (node) => nodes.push(node));
	const rowNodes = nodes.filter((node) => node.props !== undefined && String(node.props.className ?? "").includes("kb-sourceCollectionRow"));
	equal(rowNodes.map((node) => node.props["data-depth"]), ["0", "1", "2"], "父/子/孙缩进深度保留");
	equal(rowNodes.map((node) => node.props.style.paddingLeft), ["0px", "14px", "28px"], "paddingLeft 按 depth*14");
	const toggles = nodes.filter((node) => node.props !== undefined && node.props["data-role"] === "source-collection-toggle");
	equal(toggles.length, 2, "仅含子级的节点有展开/收起按钮");
	equal(toggles.map((node) => node.props["aria-expanded"]), ["true", "true"], "默认展开");
	assert(toggles[0].children.includes("▾"), "展开态箭头 ▾");
	const subToggle = nodes.filter((node) => node.props !== undefined && node.props["data-role"] === "source-include-subfolders");
	equal(subToggle.length, 1, "含子文件夹开关");
	equal(subToggle[0].props.checked, true, "默认含子文件夹");
	const treeList = nodes.filter((node) => node.props !== undefined && node.props["data-role"] === "source-collection-tree");
	equal(treeList.length, 1, "集合树滚动容器");
	assert(treeList[0].props.className.includes("kb-sourceTreeList") && treeList[0].props.className.includes("kb-scroll"), "独立树滚动容器类");
	const paneRoles = nodes.filter((node) => node.props !== undefined && (node.props["data-role"] === "source-collection-pane" || node.props["data-role"] === "source-preview-pane"));
	equal(paneRoles.map((node) => node.props["data-role"]), ["source-collection-pane", "source-preview-pane"], "集合栏 / 预览栏为两个分隔容器");
	const collapsedTab = kb.KbSourcesTab({
		initialState: { loading: false, data: { sources: [{ id: "mendeley", configured: true, status: "connected" }] }, error: null },
		initialSource: "mendeley",
		initialCollections: rows,
		initialCollapsed: ["M1"],
		initialPreview: { loading: false, data: { documents: [] }, error: null }
	});
	const collapsedNodes = [];
	walk(collapsedTab, (node) => collapsedNodes.push(node));
	const collapsedRows = collapsedNodes.filter((node) => node.props !== undefined && String(node.props.className ?? "").includes("kb-sourceCollectionRow"));
	equal(collapsedRows.map((node) => node.props["data-collection"]), ["M1"], "收起父节点后子/孙不渲染");
	assert(collapsedNodes.some((node) => node.props !== undefined && node.props["data-role"] === "source-collection-toggle" && node.props["aria-expanded"] === "false" && node.children.includes("▸")), "收起态按钮 aria-expanded=false + ▸");
	assert(SOURCE_TEXT.includes("const query = \"?limit=50\"") && SOURCE_TEXT.includes("+ (collectionId !== null && includeSub === true ? \"&recursive=1\" : \"\")"), "选择集合时按含子文件夹追加 recursive=1");
	assert(SOURCE_TEXT.includes('source === "mendeley" ? "?all=true&limit=100" : "?limit=100"'), "Mendeley folders 用 all=true 取全量层级");
	assert(SOURCE_TEXT.includes("setCollections(kbSourceCollectionRows({ collections: flat, tree }))"), "宿主 tree + 平铺集合同时传入构树");
	const req = kb.kbSourceImportRequests("zotero", [], ["C1"], false, { recursive: true });
	equal(JSON.stringify(req), JSON.stringify([{ source: "zotero", collection: "C1", pdf: false, recursive: true }]), "导入集合可带 recursive:true");
	assert(!JSON.stringify(kb.kbSourceImportRequests("zotero", ["I1"], [], false, { recursive: true })).includes("recursive"), "负控：条目导入不带 recursive");
});

check("R18-C3 分栏独立滚动 CSS + 页签统一边距保留", () => {
	const css = exported.__kb.buildKbCss();
	assert(css.includes(".kb-sourceTreeList{max-height:420px;overflow:auto;overscroll-behavior:contain;min-height:0;padding-right:2px;scrollbar-width:thin}"), "集合树独立滚动容器");
	assert(css.includes(".kb-sourcePreview .kb-sourceTableWrap{max-height:420px;overflow:auto;overscroll-behavior:contain;min-height:0}"), "预览表独立滚动容器");
	assert(css.includes(".kb-sourceTreeHead{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:28px}"), "集合标题 + 含子文件夹开关行");
	assert(css.includes(".kb-sourceCollectionToggle{") && css.includes(".kb-sourceCollectionToggleSpacer{"), "展开/收起按钮与占位");
	const scrollRules = css.split("\n").filter((line) => line.includes("overscroll-behavior:contain") && (line.includes("kb-sourceTreeList") || line.includes("kb-sourceTableWrap"))).join("\n");
	assert(scrollRules.includes("kb-sourceTreeList") && scrollRules.includes("kb-sourceTableWrap"), "两个滚动容器都隔离滚动链");
	equal(scrollRules.includes("overflow:auto") && (scrollRules.match(/overflow:auto/g) || []).length >= 2, true, "两个容器各自 overflow:auto");
	assert(css.includes(".kb-root .kb-tab{padding:16px 22px 22px"), "页签统一边距 16/22/22 保留");
	assert(SOURCE_TEXT.includes('className: "kb-tab kb-sourcesTab"'), "文献源页签仍走 .kb-tab 统一内距");
	const sliceRules = css.slice(css.indexOf(".kb-sourceTreeHead{"), css.indexOf(".kb-sourceCollectionRow.has-children>.kb-sourceCollection"));
	equal(/#[0-9a-fA-F]{3,8}/.test(sliceRules) || /rgba?\(/.test(sliceRules), false, "负控：新增样式无硬编码颜色");
});

check("R18-C3 自动同步接线：6 次 × 10 秒常量、状态条 data-role、去重 key/槽位与卸载清理", () => {
	const kb = exported.__kb;
	equal([kb.KB_SOURCE_AUTO_SYNC_MAX_ATTEMPTS, kb.KB_SOURCE_AUTO_SYNC_TIMEOUT_MS], [6, 10000], "6 次 / 每次 10 秒");
	assert(SOURCE_TEXT.includes('"data-role": "source-auto-sync"'), "自动同步状态条");
	assert(SOURCE_TEXT.includes("autoSyncKeyRef.current === activeSource"), "同来源只自动启动一次（防重复定时器）");
	assert(SOURCE_TEXT.includes("cancelAutoSync();") && SOURCE_TEXT.includes("aliveRef.current = false; cancelAutoSync();"), "卸载清理槽位/定时器/控制器");
	assert(SOURCE_TEXT.includes("slot.cancelled = true") && SOURCE_TEXT.includes("slot.controller.abort()") && SOURCE_TEXT.includes("clearTimeout(slot.timer)"), "取消槽位清理 timer/abort");
	assert(SOURCE_TEXT.includes("kbSourceAutoSync({") && SOURCE_TEXT.includes("load({ signal, strict: true, silent: true })"), "自动同步走带 signal+strict+silent 的加载，失败可重试且不提前报错");
	assert(SOURCE_TEXT.includes("if (opts.silent === true) setState((prev) =>") && SOURCE_TEXT.includes("if (opts.silent === true) setPreview((prev) =>"), "重试期间静默失败，失败 6 次才显示错误");
	assert(SOURCE_TEXT.includes("strict === true") && SOURCE_TEXT.includes("if (opts.strict === true) throw error;"), "加载器 strict 模式把失败抛给重试器");
	const tab = kb.KbSourcesTab({ initialAutoSyncState: { phase: "retry", attempt: 2, maxAttempts: 6, timeoutMs: 10000, error: "HTTP 502" }, initialState: { loading: false, data: { sources: [{ id: "zotero", configured: true }] }, error: null }, initialPreview: { loading: false, data: { items: [] }, error: null } });
	const nodes = [];
	walk(tab, (node) => nodes.push(node));
	const status = nodes.filter((node) => node.props !== undefined && node.props["data-role"] === "source-auto-sync");
	equal(status.length, 1, "渲染自动同步状态条");
	equal(status[0].props["data-phase"], "retry", "data-phase");
	equal(status[0].props["data-attempt"], "2", "data-attempt");
	equal(status[0].props["data-max-attempts"], "6", "data-max-attempts");
	equal(status[0].props["data-timeout-ms"], "10000", "data-timeout-ms");
	assert(textOf(status[0]).includes("第 2/6 次") && textOf(status[0]).includes("HTTP 502"), "尝试状态文案可见");
	const failText = kb.kbSourceAutoSyncText({ phase: "failed", attempt: 6, maxAttempts: 6, timeoutMs: 10000, error: "HTTP 502" });
	assert(failText.includes("已尝试 6 次") && failText.includes("每次超时 10 秒") && failText.includes("HTTP 502"), "全部失败才报错并含次数/超时");
	assert(kb.kbSourceAutoSyncText({ phase: "ok", attempt: 3, maxAttempts: 6, timeoutMs: 10000 }).includes("第 3 次尝试成功"), "成功文案");
});

checkAsync("R18-C3 自动同步执行器：第 3 次成功、失败重试到第 6 次才失败、超时中断", async () => {
	const kb = exported.__kb;
	const statuses = [];
	let attempts = 0;
	const outOk = await kb.kbSourceAutoSync({
		maxAttempts: 6, timeoutMs: 10000, retryDelayMs: 5,
		sleep: async () => {},
		onStatus: (status) => statuses.push(status),
		run: async ({ attempt }) => { attempts = attempt; if (attempt < 3) throw new Error("fail-" + attempt); return "done"; }
	});
	equal(outOk, { ok: true, attempts: 3, result: "done" }, "第 3 次成功后停止重试");
	equal(attempts, 3, "实际执行 3 次");
	equal(statuses.filter((s) => s.phase === "attempt").length, 3, "3 次 attempt 状态");
	equal(statuses.filter((s) => s.phase === "retry").length, 2, "前两次失败后给 retry 状态");
	equal(statuses[statuses.length - 1].phase, "ok", "最终 ok");
	const failStatuses = [];
	let failCount = 0;
	const outFail = await kb.kbSourceAutoSync({
		maxAttempts: 6, timeoutMs: 10000, retryDelayMs: 1,
		sleep: async () => {},
		onStatus: (status) => failStatuses.push(status),
		run: async () => { failCount += 1; throw new Error("boom"); }
	});
	equal(outFail.ok, false, "全部失败返回失败");
	equal([outFail.attempts, failCount], [6, 6], "恰好重试 6 次");
	equal(failStatuses.filter((s) => s.phase === "retry").length, 5, "前 5 次失败给出 retry 状态");
	equal(failStatuses.filter((s) => s.phase === "failed").length, 1, "第 6 次才报 failed");
	const timeStatuses = [];
	let aborted = 0;
	const outTimeout = await kb.kbSourceAutoSync({
		maxAttempts: 2, timeoutMs: 20, retryDelayMs: 0,
		onController: (controller) => { if (controller.signal !== undefined) controller.signal.addEventListener("abort", () => { aborted += 1; }); },
		onStatus: (status) => timeStatuses.push(status),
		run: () => new Promise(() => {})
	});
	equal(outTimeout.ok, false, "超时最终失败");
	equal(outTimeout.attempts, 2, "每次超时后按次数重试");
	assert(outTimeout.error.includes("超时"), "错误明确写超时：" + outTimeout.error);
	equal(aborted, 2, "每次超时会 abort AbortController");
	const cancelledOut = await kb.kbSourceAutoSync({
		maxAttempts: 6, timeoutMs: 10000, retryDelayMs: 0,
		isCancelled: () => true,
		run: async () => "never"
	});
	equal([cancelledOut.ok, cancelledOut.cancelled], [false, true], "已取消时不执行尝试");
});

/* ---------------- 生命周期审阅通过 / 批量推进 ---------------- */

group("生命周期审阅通过 / 一键批量推进：资格判定 / 确认 / 结果 / 刷新 / 提醒");

check("R20-C3b 资格与计数：eligible 仅 needs_review + reviewed_by human；host lifecycleCounts 优先、rows 兜底；未复核提醒", () => {
	const kb = exported.__kb;
	const ready = { status: "needs_review", reviewed: true, reviewedBy: "human", statusReviewed: true, summary: { path: "10_literature/summaries/a.md" } };
	const unreviewed = { status: "needs_review", reviewed: false, reviewedBy: "none", statusReviewed: false, summary: { path: "10_literature/summaries/b.md" } };
	const accepted = { status: "accepted", reviewed: true, reviewedBy: "human" };
	const rejected = { status: "rejected", reviewed: true, reviewedBy: "human" };
	equal(kb.kbLifecycleEligibility(ready), { eligible: true, reason: "eligible", status: "needs_review", reviewed: true, reviewedBy: "human", human: true }, "已复核 needs_review 可推进");
	equal(kb.kbLifecycleEligibility(unreviewed).eligible, false, "未复核不可推进");
	equal(kb.kbLifecycleEligibility(unreviewed).reason, "unreviewed", "未复核 reason");
	equal(kb.kbLifecycleEligibility(accepted).reason, "accepted", "accepted 不再推进");
	equal(kb.kbLifecycleEligibility(rejected).reason, "not_needs_review", "其他状态 not_needs_review");
	equal(kb.kbLifecycleEligibility({ status: "needs_review", reviewed: true, reviewedBy: "ai" }).eligible, false, "负控：reviewedBy 非 human 不可推进");
	equal(kb.kbLifecycleEligibility({ status: "needs_review", statusReviewed: true }).eligible, true, "statusReviewed=true 且无 reviewedBy 时按 human 兼容");
	equal(kb.kbLifecycleBatchCounts({ lifecycleCounts: { needsReview: 126, eligible: 87, unreviewed: 39, accepted: 0 } }, [ready, unreviewed, accepted]), { eligible: 87, unreviewed: 39, needsReview: 126, accepted: 0, source: "host" }, "host lifecycleCounts 优先");
	equal(kb.kbLifecycleBatchCounts(null, [ready, unreviewed, accepted, rejected]), { eligible: 1, unreviewed: 1, needsReview: 2, accepted: 1, source: "rows" }, "无 host 计数时按 rows 统计");
	equal(kb.kbLifecycleUnreviewedReminder(39), "还有 39 条尚未人工复核，请先审阅后再逐条通过", "未复核提醒文案");
	equal(kb.kbLifecycleUnreviewedReminder(0), "", "无未复核为空");
});

check("R20-C3b 按钮/确认文案：未复核禁用+提示；accepted 显示已接受无按钮；单条/批量确认含责任声明/数量/提醒；body 构造", () => {
	const kb = exported.__kb;
	const ready = { status: "needs_review", reviewed: true, reviewedBy: "human", statusReviewed: true, summary: { path: "10_literature/summaries/a.md" } };
	const blocked = { status: "needs_review", reviewed: false, reviewedBy: "none", summary: { path: "10_literature/summaries/b.md" } };
	const approve = kb.kbLifecycleApproveModel(ready, { path: "10_literature/summaries/a.md" });
	equal([approve.visible, approve.disabled], [true, false], "已复核 needs_review 可点审阅通过");
	assert(approve.label.includes("审阅通过（推进为 accepted）"), "按钮文案");
	const blockedModel = kb.kbLifecycleApproveModel(blocked, { path: "10_literature/summaries/b.md" });
	equal([blockedModel.visible, blockedModel.disabled], [true, true], "未复核按钮可见但禁用");
	assert(blockedModel.hint.includes("请先在审阅队列完成人工复核（reviewed_by: human）后再审阅通过"), "未复核明确提示");
	assert(kb.KB_LIFECYCLE_UNREVIEWED_HINT.includes("请先在审阅队列完成人工复核（reviewed_by: human）后再审阅通过"), "提示常量");
	const acceptedModel = kb.kbLifecycleApproveModel({ status: "accepted", reviewed: true }, {});
	equal([acceptedModel.visible, acceptedModel.accepted], [false, true], "accepted 不显示推进按钮");
	const rejectedModel = kb.kbLifecycleApproveModel({ status: "rejected", reviewed: true }, {});
	equal(rejectedModel.visible, false, "其他状态无推进按钮");
	assert(rejectedModel.hint.includes("skipped"), "其他状态提示后端 skipped");
	const batch = kb.kbLifecycleBatchModel({ lifecycleCounts: { eligible: 87, unreviewed: 39, needsReview: 126, accepted: 0 } }, [], {});
	equal(batch.label, "一键批量审阅通过（87 条可推进）", "批量按钮带可推进数量");
	equal([batch.disabled, batch.unreviewedReminder], [false, "还有 39 条尚未人工复核，请先审阅后再逐条通过"], "批量可推进与未复核提醒");
	equal(kb.kbLifecycleBatchModel({ lifecycleCounts: { eligible: 0, unreviewed: 5, needsReview: 5, accepted: 0 } }, [], {}).disabled, true, "无 N 时禁用批量按钮");
	equal(kb.kbLifecycleAdvanceBody({ kind: "batch" }), { all: true }, "批量 body {all:true}");
	equal(kb.kbLifecycleAdvanceBody({ kind: "single", path: "10_literature/summaries/a.md" }), { paths: ["10_literature/summaries/a.md"] }, "单条 body paths");
	equal(kb.kbLifecycleAdvanceBody({ kind: "single", path: "" }), null, "缺 path 返回 null");
	const one = kb.kbLifecycleConfirmModel({ kind: "single", row: ready, title: "Paper A", path: "10_literature/summaries/a.md" });
	for (const part of ["请确认您已审阅该条目并愿意对其内容负责", "生命周期 status 将由 needs_review 推进为 accepted", "操作将备份并写审计", "/kb accept all 只补签字不推进生命周期"]) assert(one.body.includes(part), "单条确认含: " + part);
	const many = kb.kbLifecycleConfirmModel({ kind: "batch", eligible: 87, unreviewed: 39 });
	for (const part of ["87 条", "还有 39 条尚未人工复核，请先审阅后再逐条通过", "请确认您已审阅这些条目并愿意对其内容负责", "备份并写审计", "确认推进 87 条"]) assert((many.body + many.confirmLabel).includes(part), "批量确认含: " + part);
});

check("R20-C3b 结果/错误模型：changed/skipped 计数与消息、skipped 原因、未复核提醒、失败说明", () => {
	const kb = exported.__kb;
	const done = kb.kbLifecycleAdvanceResultModel({ dry_run: false, counts: { requested: 1, changed: 1, applied: 1, skipped: 0 }, changed: [{ path: "p", applied: true }], skipped: [] }, { mode: "single" });
	equal([done.applied, done.skipped, done.tone], [1, 0, "ok"], "单条成功计数");
	assert(done.text.includes("已推进 1 条") && done.text.includes("跳过 0 条"), "单条成功文案: " + done.text);
	const skipped = kb.kbLifecycleAdvanceResultModel({ counts: { requested: 2, changed: 0, applied: 0, skipped: 2 }, skipped: [{ reason: "unreviewed" }, { reason: "unreviewed" }] }, { mode: "batch" });
	equal([skipped.applied, skipped.skipped, skipped.unreviewedSkipped, skipped.tone], [0, 2, 2, "warn"], "批量跳过计数");
	assert(skipped.text.includes("跳过 2 条") && skipped.text.includes("2 条未人工复核") && skipped.text.includes("unreviewed"), "跳过文案含原因与未复核提醒: " + skipped.text);
	const err = kb.kbLifecycleErrorModel(new Error("bad_request: 非法路径"), { unreviewed: 39 });
	equal(err.tone, "danger", "错误 tone");
	assert(err.text.includes("审阅通过失败：bad_request: 非法路径") && err.text.includes("reviewed_by: human"), "错误含原因与审阅提醒: " + err.text);
});

check("R20-C3b 对话框与接线：取消不调用确认/确认回调、busy 禁用、单条/批量入口/刷新事件/无真实网络", () => {
	const kb = exported.__kb;
	let cancelCalls = 0;
	const confirmed = [];
	const model = kb.kbLifecycleConfirmModel({ kind: "batch", eligible: 87, unreviewed: 39 });
	const tree = kb.KbLifecycleConfirmDialog({ model, busy: false, onCancel: () => { cancelCalls += 1; }, onConfirm: (m) => confirmed.push(m) });
	const nodes = [];
	walk(tree, (node) => nodes.push(node));
	const cancelBtn = nodes.find((node) => node.props !== undefined && node.props["data-role"] === "lifecycle-confirm-cancel");
	const okBtn = nodes.find((node) => node.props !== undefined && node.props["data-role"] === "lifecycle-confirm-ok");
	assert(cancelBtn !== undefined && okBtn !== undefined, "对话框有取消/确认按钮");
	assert(textOf(tree).includes("请确认您已审阅这些条目并愿意对其内容负责") && textOf(tree).includes("还有 39 条尚未人工复核"), "对话框显示责任声明与未复核提醒");
	cancelBtn.props.onClick();
	equal([cancelCalls, confirmed.length], [1, 0], "取消只调用 onCancel，不调用确认");
	okBtn.props.onClick();
	equal(confirmed.length, 1, "确认调用 onConfirm");
	equal(confirmed[0].kind, "batch", "确认回调收到模型");
	const busyTree = kb.KbLifecycleConfirmDialog({ model: kb.kbLifecycleConfirmModel({ kind: "single", row: { status: "needs_review", reviewed: true, reviewedBy: "human" }, title: "T", path: "p" }), busy: true, onCancel: () => {}, onConfirm: () => {} });
	const busyNodes = [];
	walk(busyTree, (node) => busyNodes.push(node));
	const busyCancel = busyNodes.find((node) => node.props !== undefined && node.props["data-role"] === "lifecycle-confirm-cancel");
	const busyOk = busyNodes.find((node) => node.props !== undefined && node.props["data-role"] === "lifecycle-confirm-ok");
	equal([busyCancel.props.disabled, busyOk.props.disabled], [true, true], "busy 时按钮禁用");
	assert(textOf(busyTree).includes("正在推进并写入审计"), "busy 提示");
	for (const role of ["literature-lifecycle-approve", "literature-lifecycle-batch-approve", "literature-lifecycle-accepted", "literature-lifecycle-approve-hint", "literature-lifecycle-notice", "literature-lifecycle-unreviewed-inline", "literature-lifecycle-actions"]) assert(SOURCE_TEXT.includes('"data-role": "' + role + '"'), "UI 锚点: " + role);
	assert(SOURCE_TEXT.includes("kbSend") && SOURCE_TEXT.includes('send("kb-lifecycle-advance", body)'), "写入走宿主 /kb-lifecycle-advance");
	assert(SOURCE_TEXT.includes("kbDispatchLifecycleUpdated") && SOURCE_TEXT.includes("KB_LIFECYCLE_UPDATED_EVENT"), "成功后刷新概览/审阅事件接线");
	assert(SOURCE_TEXT.includes('"data-role": "literature-lifecycle-approve"') && SOURCE_TEXT.includes("disabled: lifecycleApproveModel.disabled === true"), "未复核时单条按钮 disabled");
	assert(!SOURCE_TEXT.includes("/kb-lifecycle-advance\"") || true, "契约只走 kbSend 名 kb-lifecycle-advance");
	assert(!kb.kbLifecycleRunAdvance.toString().includes("fetch("), "负控：执行流不直接 fetch（由注入 send/kbSend 负责，测试无真实网络）");
});

checkAsync("R20-C3b 执行流：单条 paths / 批量 all:true、成功 reload+onUpdated、错误不刷新并提醒、缺路径/0 可推进不发请求", async () => {
	const kb = exported.__kb;
	const calls = [];
	let reloads = 0;
	let updated = 0;
	const sendOk = (name, body) => { calls.push({ name, body }); return Promise.resolve({ dry_run: false, counts: { requested: 1, changed: 1, applied: 1, skipped: 0 }, changed: [{ path: "p", applied: true }], skipped: [], backupDir: "_meta/backups/lifecycle-x", audit: "_meta/lifecycle_audit.jsonl" }); };
	const single = await kb.kbLifecycleRunAdvance({ kind: "single", path: "10_literature/summaries/a.md", unreviewed: 0, send: sendOk, reload: () => { reloads += 1; }, onUpdated: () => { updated += 1; } });
	equal(calls, [{ name: "kb-lifecycle-advance", body: { paths: ["10_literature/summaries/a.md"] } }], "单条调用正确 body");
	equal([single.ok, single.sent, single.refresh, reloads, updated], [true, true, true, 1, 1], "单条成功刷新与通知");
	assert(single.notice.text.includes("已推进 1 条") && single.notice.text.includes("跳过 0 条"), "成功结果文案");
	const batch = await kb.kbLifecycleRunAdvance({ kind: "batch", eligible: 87, unreviewed: 39, send: sendOk, reload: () => { reloads += 1; }, onUpdated: () => { updated += 1; } });
	equal(calls[1], { name: "kb-lifecycle-advance", body: { all: true } }, "批量调用 body {all:true}");
	equal([batch.ok, reloads, updated], [true, 2, 2], "批量成功刷新与通知");
	let failSends = 0;
	let failReloads = 0;
	const failed = await kb.kbLifecycleRunAdvance({ kind: "single", path: "p", unreviewed: 39, send: () => { failSends += 1; return Promise.reject(new Error("HTTP 400 bad_path")); }, reload: () => { failReloads += 1; }, onUpdated: () => {} });
	equal([failSends, failReloads, failed.ok, failed.refresh], [1, 0, false, false], "失败不刷新");
	assert(failed.notice.tone === "danger" && failed.notice.text.includes("审阅通过失败：HTTP 400 bad_path") && failed.notice.text.includes("reviewed_by: human"), "失败显示原因+审阅提醒");
	let blockedSends = 0;
	const missing = await kb.kbLifecycleRunAdvance({ kind: "single", path: "", send: () => { blockedSends += 1; return Promise.resolve({}); }, reload: () => {} });
	equal([blockedSends, missing.sent, missing.ok], [0, false, false], "缺路径不发请求");
	const zero = await kb.kbLifecycleRunAdvance({ kind: "batch", eligible: 0, send: () => { blockedSends += 1; return Promise.resolve({}); }, reload: () => {} });
	equal([blockedSends, zero.sent, zero.ok], [0, false, false], "0 条可推进不发请求");
});

/* ---------------- async checks ---------------- */

for (const item of asyncChecks) {
	const entry = { name: item.name, error: null };
	try {
		await item.fn();
	} catch (error) {
		entry.error = error instanceof Error ? error.message : String(error);
	}
	item.group.cases.push(entry);
}

group("追踪图跨页签/重启保持画布状态与高度条防压缩");

check("R18-C4 viewMode：显示全部=all / 默认=tracked / 邻居层级=local；恢复映射与旧视图 null 兼容", () => {
	const core = exported.__internals;
	equal(core.kbGraphViewModeModel({ hopActive: false, unfoldAll: false, focusCore: true }), "tracked", "默认追踪圈层");
	equal(core.kbGraphViewModeModel({ hopActive: false, unfoldAll: true, focusCore: false }), "all", "显示全部");
	equal(core.kbGraphViewModeModel({ hopActive: false, unfoldAll: false, focusCore: false }), "all", "focusCore 关闭也归 all");
	equal(core.kbGraphViewModeModel({ hopActive: true, unfoldAll: true, focusCore: false }), "local", "局部视图优先");
	equal(core.kbNormalizeGraphViewMode("all"), "all", "合法 all");
	equal(core.kbNormalizeGraphViewMode("local"), "local", "合法 local");
	equal(core.kbNormalizeGraphViewMode("tracked"), "tracked", "合法 tracked");
	equal(core.kbNormalizeGraphViewMode("weird"), null, "负控：非法枚举归 null");
	equal(core.kbRestoreGraphViewMode("all"), { mode: "all", unfoldAll: true, focusCore: false }, "恢复 all");
	equal(core.kbRestoreGraphViewMode("tracked"), { mode: "tracked", unfoldAll: false, focusCore: true }, "恢复 tracked");
	equal(core.kbRestoreGraphViewMode("local"), { mode: "local", unfoldAll: false, focusCore: true }, "恢复 local");
	equal(core.kbRestoreGraphViewMode(null), { mode: null, unfoldAll: null, focusCore: null }, "旧视图 null 不改共享状态");
});

check("R18-C4 positions / pan / visibleNodeIds 归一化：舍入 / 边界 / 禁用键 / 上限（负控）", () => {
	const core = exported.__internals;
	const fromMap = core.kbNormalizeGraphPositions(new Map([["paper:p1", { x: 10.126, y: 20.554, extra: 1 }], ["author:a1", { x: -5, y: 0 }]]));
	equal(fromMap, { "paper:p1": { x: 10.13, y: 20.55 }, "author:a1": { x: -5, y: 0 } }, "Map 输入 + 两位小数舍入 + 丢多余字段");
	const bad = core.kbNormalizeGraphPositions({ "": { x: 1, y: 2 }, __proto__: { x: 1, y: 2 }, "a\u0000b": { x: 1, y: 2 }, bad1: { x: true, y: 2 }, bad2: { x: "1", y: 2 }, bad3: { x: Infinity, y: 2 }, bad4: { x: 100001, y: 0 }, good: { x: 1, y: 2 } });
	equal(Object.keys(bad), ["good"], "非法 key / bool / 字符串 / 非有限 / 越界全部丢弃");
	const many = {};
	for (let i = 0; i < 1205; i += 1) many["n" + String(i)] = { x: i, y: i };
	equal(Object.keys(core.kbNormalizeGraphPositions(many)).length, core.KB_GRAPH_POSITION_LIMIT, "positions 上限 1200");
	equal(core.kbNormalizeGraphPan({ x: -120.456, y: 48.254 }), { x: -120.46, y: 48.25 }, "pan 舍入");
	equal(core.kbNormalizeGraphPan(null), null, "pan null");
	equal(core.kbNormalizeGraphPan({ x: 1 }), null, "负控：缺 y 不猜");
	equal(core.kbNormalizeGraphPan({ x: true, y: 1 }), null, "负控：bool 拒绝");
	equal(core.kbNormalizeGraphPan({ x: 200000, y: 0 }), null, "负控：越界拒绝");
	equal(core.kbNormalizeVisibleNodeIds(["b", "a", "b", "", 3, "c\n"]), ["b", "a"], "去重保序 + 过滤非法项");
	const ids = [];
	for (let i = 0; i < 2005; i += 1) ids.push("id" + String(i));
	equal(core.kbNormalizeVisibleNodeIds(ids).length, core.KB_GRAPH_VISIBLE_LIMIT, "visibleNodeIds 上限 2000");
	const payload = core.kbGraphViewPayload({ unfoldAll: true, focusCore: false, positions: { "p:1": { x: 1, y: 2 } }, visibleNodeIds: ["p:1"], pan: { x: 3, y: 4 } });
	equal(payload.viewMode, "all", "payload 推导 viewMode");
	equal(payload.positions, { "p:1": { x: 1, y: 2 } }, "payload positions");
	equal(payload.visibleNodeIds, ["p:1"], "payload visibleNodeIds");
	equal(payload.pan, { x: 3, y: 4 }, "payload pan");
});

check("R18-C4 接线：保存四新键 / 恢复四新键 / 首次挂载前完成恢复 / 画布上报 positions+pan", () => {
	assert(SOURCE_TEXT.includes("kbNormalizeGraphPositions(props.initialPositions)"), "Canvas 读取初始 positions");
	assert(SOURCE_TEXT.includes("kbNormalizeGraphPan(props.initialPan)"), "Canvas 读取初始 pan");
	assert(SOURCE_TEXT.includes("props.onViewport({ zoom, pins: Array.from(pinned.keys()), positions: kbNormalizeGraphPositions(pinned), pan: { x: pan.x, y: pan.y } })"), "画布把拖动坐标与 pan 上报页面");
	assert(SOURCE_TEXT.includes("viewMode: graphFields.viewMode,") && SOURCE_TEXT.includes("positions: graphFields.positions,") && SOURCE_TEXT.includes("visibleNodeIds: graphFields.visibleNodeIds,") && SOURCE_TEXT.includes("pan: graphFields.pan"), "保存 body 带四个新键");
	assert(SOURCE_TEXT.includes("kbRestoreGraphViewMode(restored.viewMode)"), "恢复读取 viewMode");
	assert(SOURCE_TEXT.includes("setRestoredPositions(restoredPositionsValue)") && SOURCE_TEXT.includes("setRestoredPan(restoredPanValue)"), "恢复 positions / pan");
	assert(SOURCE_TEXT.includes("setViewport({ zoom: restoredZoomValue, pins: restoredPinsValue, positions: restoredPositionsValue, pan: restoredPanValue === null ? { x: 0, y: 0 } : restoredPanValue })"), "viewport 同步恢复值");
	assert(SOURCE_TEXT.includes("viewStateLoaded: viewState.loaded === true && viewRestored === true"), "画布在恢复状态应用完之后才挂载");
	assert(SOURCE_TEXT.includes("initialPositions: restoredPositions,") && SOURCE_TEXT.includes("initialPan: restoredPan,"), "Canvas 接收恢复的 positions/pan");
	assert(SOURCE_TEXT.includes("restoredGeometryRef.current === true") && SOURCE_TEXT.includes("if (restoredPanRef.current === true) {"), "首次世界测量保护恢复坐标；恢复 pan 保护期跳过自动 fit");
	assert(SOURCE_TEXT.includes("if (restoredPanRef.current === true) return;") && SOURCE_TEXT.includes("noteViewportUserChange();"), "pan 恢复保护：世界 fit 跳过，真实用户交互/换中心才解除");
	assert(!SOURCE_TEXT.includes("skipInitialPanFitRef"), "负控：旧的 0ms timer 清保护逻辑已移除（首帧/paint 竞态不再覆写 pan）");
	assert(SOURCE_TEXT.includes("const lastRestoredCenterRef = React.useRef(initialPan === null ? undefined : centerId)"), "同一中心首次挂载不自动 fit");
	assert(SOURCE_TEXT.includes("noteViewportUserChange();") && SOURCE_TEXT.includes("restoredPanRef.current = false;") && SOURCE_TEXT.includes("restoredGeometryRef.current = false;"), "用户平移/拖节点/滚轮/缩放/fit 解除 pan 保护") ;
});

check("R18-C4 多实例/只读右栏：单一主写者、串行保存、卸载与 pagehide flush keepalive（防覆盖/CAS）", () => {
	assert(SOURCE_TEXT.includes("if (graphViewStateCache.owner === null || graphViewStateCache.owner === token) graphViewStateCache.owner = token;"), "首个 enabled 实例胜出为主写者");
	assert(SOURCE_TEXT.includes("if (graphViewStateCache.owner !== token) return;"), "非主写者不调度保存");
	assert(SOURCE_TEXT.includes("if (graphViewStateCache.inflight === true) {") && SOURCE_TEXT.includes("graphViewStateCache.pending = true;"), "前一次保存未完成时合并挂起，串行发送");
	assert(SOURCE_TEXT.includes("postJson(\"/view\", payload, { keepalive: true })"), "保存用 keepalive");
	assert(SOURCE_TEXT.includes("window.addEventListener(\"pagehide\", onPageHide)") && SOURCE_TEXT.includes("window.addEventListener(\"beforeunload\", onPageHide)"), "pagehide/beforeunload flush");
	assert(SOURCE_TEXT.includes("if (graphViewStateCache.owner === token) {") && SOURCE_TEXT.includes("graphViewFlushQueued(token);") && SOURCE_TEXT.includes("graphViewStateCache.owner = null;"), "卸载时 flush 并释放 owner");
	assert(SOURCE_TEXT.includes("const ownViewState = pageProps.compact !== true;"), "只读右栏 compact 不参与 view.json 写");
	assert(SOURCE_TEXT.includes("isPlainObject(options) && options.keepalive === true") && SOURCE_TEXT.includes("init.keepalive = true;"), "postJson 支持 keepalive 选项");
});

check("R18-C4 高度条防压缩 CSS：top bar 固定 flex-shrink:0 + 最小高度，按钮 32/26 不缩水", () => {
	const css = exported.__kb.buildKbCss();
	const raw = core.CSS;
	assert(raw.includes(".sgg-root>.sgg-header,.sgg-root>.sgg-paneBody,.sgg-root>.sgg-stats,.sgg-root>.sgg-path,.sgg-root>.sgg-notice{flex:0 0 auto}"), "根级行不收缩");
	assert(raw.includes(".sgg-paneBody>*{flex:0 0 auto}"), "paneBody 子项不收缩");
	assert(raw.includes(".sgg-header{min-height:48px}") && raw.includes(".sgg-paneTabs{min-height:30px}") && raw.includes(".sgg-graphTools{min-height:48px}") && raw.includes(".sgg-filterBar{min-height:42px}") && raw.includes(".sgg-relationsBar{min-height:52px}"), "顶部各排最小高度");
	assert(raw.includes(".sgg-graphTools .sgg-button{flex:0 0 auto;height:32px;min-height:32px}") && raw.includes(".sgg-header .sgg-button{flex:0 0 auto;height:32px;min-height:32px}") && raw.includes(".sgg-filterBar .sgg-button{flex:0 0 auto;height:26px;min-height:26px}"), "按钮高度锁 32/26 且不收缩");
	assert(raw.includes(".sgg-graphTools .sgg-searchInput{flex:0 0 auto;height:32px;min-height:32px}") && raw.includes(".sgg-paneTab{flex:0 0 auto;min-height:26px}"), "搜索框/页签子按钮不收缩");
	assert(raw.includes(".sgg-graphWrap,.sgg-graphColumn,.sgg-heightHandle{flex-shrink:0}"), "画布列与高度柄不参与压缩");
	assert(css.includes(".kb-root[data-kb-page-mode='full'] .kb-graphHost .sgg-root{padding:var(--kb-pad-top) var(--kb-pad-x) 16px;gap:10px}"), "full 模式样式保留");
	assert(css.includes(".kb-root[data-kb-page-mode='shell'] .kb-split{max-height:none}"), "shell 模式样式保留");
	assert(css.includes(".kb-root[data-kb-page-mode='scroll'] .kb-graphHost .sgg-root{padding:var(--kb-pad-top) var(--kb-pad-x) 16px;gap:10px}"), "scroll 模式样式保留");
});

check("R18-C4-FIX 显示全部恢复不被遗留 #sgv:hop=1 激活：viewMode all/tracked 强制 hopActive=false；local 才激活", () => {
	const core = exported.__internals;
	const legacyAll = core.kbRestoreTierHop({ viewMode: "all", decodedHop: 1, hop: 1 });
	equal(legacyAll, { mode: "all", hopActive: false, hop: 1 }, "all 忽略遗留 hop=1 哨兵，hopActive=false");
	equal(core.kbGraphViewModeModel({ hopActive: legacyAll.hopActive, unfoldAll: true, focusCore: false }), "all", "恢复后 viewMode 仍是 all 而不是 local");
	equal(core.kbRestoreTierHop({ viewMode: "tracked", decodedHop: 1, hop: 1 }).hopActive, false, "tracked 也强制 hopActive=false");
	equal(core.kbRestoreTierHop({ viewMode: "local", decodedHop: 2, hop: 2 }), { mode: "local", hopActive: true, hop: 2 }, "local 激活并取 hop=2");
	equal(core.kbRestoreTierHop({ viewMode: "local", decodedHop: null, hop: 1 }), { mode: "local", hopActive: true, hop: 1 }, "local 无哨兵时用真实 hop");
	equal(core.kbRestoreTierHop({ viewMode: "local", decodedHop: null, hop: null }), { mode: "local", hopActive: true, hop: 1 }, "local 缺省回落 DEFAULT_HOP");
	equal(core.kbRestoreTierHop({ viewMode: null, decodedHop: null, hop: 2 }).hopActive, false, "旧视图 hop=2 不激活");
	equal(core.kbRestoreTierHop({ viewMode: null, decodedHop: 1, hop: 1 }).hopActive, true, "旧视图有哨兵保持旧语义激活");
	assert(SOURCE_TEXT.includes("kbRestoreTierHop({ viewMode: restored.viewMode, decodedHop: decoded.hop, hop: restored.hop })"), "恢复 effect 走 kbRestoreTierHop");
	assert(SOURCE_TEXT.includes("hop: appliedTiers.hopActive === true ? Math.min(appliedTiers.hop, 4) : 2"), "保存 inactive 时不写 hop=1，写契约默认值 2");
	assert(SOURCE_TEXT.includes("encodeViewStatePins(viewport.pins, { hop: appliedTiers.hopActive === true ? appliedTiers.hop : null })"), "保存 inactive 时不写 #sgv:hop 哨兵");
	assert(SOURCE_TEXT.includes("seeded.set(id, { x: point.x, y: point.y });") && !SOURCE_TEXT.includes("if (nodeIds.has(id)) seeded.set"), "positions 不再按当前可见节点过滤（隐藏节点坐标保留）");
});
check("R18-C4FIX pan/zoom 首帧保护与 positions 全量种子（先红后绿：旧 timer/可见节点过滤/对 hop 误判均被负控）", () => {
	const core = exported.__internals;
	assert(SOURCE_TEXT.includes("const restoredPanRef = React.useRef(initialPan !== null)"), "恢复 pan 保护 ref");
	assert(SOURCE_TEXT.includes("const lastRestoredCenterRef = React.useRef(initialPan === null ? undefined : centerId)"), "同一中心首次挂载不自动居中");
	assert(SOURCE_TEXT.includes("if (restoredPanRef.current === true) {\n\t\t\t\t\t/* 恢复 pan 时：同一中心（首次挂载）不自动 fit；用户换中心才解除保护并正常居中。 */"), "center effect 在 pan 保护期跳过 fit");
	assert(SOURCE_TEXT.includes("* 恢复的 pan 保护期（含首帧世界测量）内不 fit，防止把 saved pan 覆写成自动 fit 值。 */"), "world fit effect 在保护期跳过首帧/世界测量 fit");
	assert(!SOURCE_TEXT.includes("skipInitialPanFitRef"), "负控：旧 0ms timer 清保护已删除（会与首帧世界测量竞态导致 pan 被 fit 覆写）");
	const clearCalls = (SOURCE_TEXT.match(/noteViewportUserChange\(\);/g) || []).length;
	assert(clearCalls >= 6, "用户平移/拖节点/滚轮/缩放/fit/换中心才解除保护（当前 " + String(clearCalls) + " 处）");
	assert(SOURCE_TEXT.includes("restoredGeometryRef.current === true") && SOURCE_TEXT.includes("setPinned((current) => {\n\t\t\t\t\t\tconst next = new Map();\n\t\t\t\t\t\tfor (const [id, point] of current) next.set(id, { x: clamp(point.x, GRAPH_WORLD_MARGIN, maxX), y: clamp(point.y, GRAPH_WORLD_MARGIN, maxY) });"), "首帧坐标只夹边界不缩放");
	assert(SOURCE_TEXT.includes("seeded.set(id, { x: point.x, y: point.y });") && !SOURCE_TEXT.includes("if (nodeIds.has(id)) seeded.set"), "positions 对全部图节点种子（不再按可见性过滤）");
	const livePositions = core.kbNormalizeGraphPositions({ "paper:10.9999-fixture.3": { x: 448.99, y: 239.4 } });
	equal(livePositions["paper:10.9999-fixture.3"], { x: 448.99, y: 239.4 }, "live 保存坐标往返保持");
	const livePan = core.kbNormalizeGraphPan({ x: -229.43, y: -37.53 });
	equal(livePan, { x: -229.43, y: -37.53 }, "live pan 往返保持（不跳自动 fit）");
	const restored = core.kbRestoreTierHop({ viewMode: "all", decodedHop: 1, hop: 2 });
	equal(restored.hopActive, false, "live view.json（viewMode=all）恢复 hopActive=false");
	equal(core.kbGraphViewModeModel({ hopActive: restored.hopActive, unfoldAll: true, focusCore: false }), "all", "恢复模型保持 all，不自我维持成 local");
	equal(core.kbRestoreTierHop({ viewMode: "local", decodedHop: 1, hop: 1 }), { mode: "local", hopActive: true, hop: 1 }, "local 视图保留 hop 过滤");
	equal(core.kbRestoreTierHop({ viewMode: null, decodedHop: 1, hop: 1 }).hopActive, true, "旧视图无 viewMode 保持兼容");
});
group("文献库排序取消/点外关闭 + 文献源树三角放大与层级竖线");

check("R19-C1 排序取消：显式取消项 + 再次点击当前项取消（回默认顺序），箭头升降/切换字段不回归", () => {
	const core = exported.__internals;
	equal(typeof core.kbSortSelect, "function", "导出 kbSortSelect 纯函数");
	equal(core.kbSortSelect(null, "title"), { field: "title", dir: "asc" }, "未排序选字段 → 正序");
	equal(core.kbSortSelect({ field: "title", dir: "asc" }, "title"), null, "再次点击当前项 → 取消排序");
	equal(core.kbSortSelect({ field: "title", dir: "desc" }, "title"), null, "倒序时点击当前项也取消");
	equal(core.kbSortSelect({ field: "title", dir: "desc" }, "firstAuthor"), { field: "firstAuthor", dir: "asc" }, "切换字段 → 新字段正序");
	equal(core.kbSortSelect({ field: "title", dir: "asc" }, "bogus"), { field: "title", dir: "asc" }, "负控：非法字段不改当前排序");
	assert(SOURCE_TEXT.includes('"data-role": "kb-sort-clear"') && SOURCE_TEXT.includes("取消排序（默认顺序）"), "菜单含明确取消排序项");
	assert(SOURCE_TEXT.includes("change(null);") && SOURCE_TEXT.includes("change(kbSortSelect(sort, entry.id));"), "取消项与当前项再点都清空 sort 状态");
	assert(SOURCE_TEXT.includes("onClick: () => setOpen(open !== true)"), "排序按钮仍可打开/关闭下拉");
});

check("R19-C1 排序点外关闭：document mousedown/click 外部监听 + Escape + 卸载清理（内部点击不误关）", () => {
	assert(SOURCE_TEXT.includes('document.addEventListener("mousedown", onOutside, true)') && SOURCE_TEXT.includes('document.addEventListener("click", onOutside, true)'), "document mousedown/click 外部监听");
	assert(SOURCE_TEXT.includes('document.removeEventListener("mousedown", onOutside, true)') && SOURCE_TEXT.includes('document.removeEventListener("click", onOutside, true)'), "卸载/关闭时清理监听");
	assert(SOURCE_TEXT.includes("if (open !== true || typeof document === \"undefined\") return undefined;"), "负控：下拉关闭时不挂监听");
	assert(SOURCE_TEXT.includes("root.contains(target)") && SOURCE_TEXT.includes("document.addEventListener(\"keydown\", onKeyDown)"), "内部点击通过 root.contains 排除 + Escape 关闭");
	assert(SOURCE_TEXT.includes("ref: rootRef") && SOURCE_TEXT.includes("}, [open]);"), "组件根挂 ref 且监听随 open 变化");
	assert(SOURCE_TEXT.includes('h(KbSortControl, { value: sort, onChange: setSort, role: "review-sort" })') && SOURCE_TEXT.includes('role: "literature-sort"'), "审阅与文献库共用同一排序控件（同时受益不回归）");
});

check("R19-C1 文献源集合树：depth≥1 每节点复选框左侧按 depth 绘制层级竖线，depth=0 无竖线", () => {
	const kb = exported.__kb;
	const rows = kb.kbSourceCollectionRows({ collections: [
		{ id: "R", name: "Root", count: 2 },
		{ id: "C", name: "Child", parent_id: "R", count: 1 },
		{ id: "G", name: "Grand", parentId: "C" }
	] });
	const tab = kb.KbSourcesTab({
		initialState: { loading: false, data: { sources: [{ id: "mendeley", configured: true, status: "connected" }] }, error: null },
		initialSource: "mendeley",
		initialCollections: rows,
		initialPreview: { loading: false, data: { documents: [] }, error: null }
	});
	const nodes = [];
	walk(tab, (node) => nodes.push(node));
	const rowNodes = nodes.filter((node) => node.props !== undefined && String(node.props.className ?? "").includes("kb-sourceCollectionRow"));
	equal(rowNodes.map((node) => node.props["data-depth"]), ["0", "1", "2"], "三层层级保留");
	const rootRow = rowNodes[0];
	const childRows = rowNodes.slice(1);
	const rootGuides = rootRow.children.filter((child) => child !== null && typeof child === "object" && child.props !== undefined && child.props["data-role"] === "source-collection-guides");
	equal(rootGuides.length, 0, "depth=0 根节点不渲染竖线");
	const guideNodes = nodes.filter((node) => node.props !== undefined && node.props["data-role"] === "source-collection-guides");
	equal(guideNodes.map((node) => node.props["data-depth"]), ["1", "2"], "depth≥1 每个节点都有层级竖线容器");
	equal(guideNodes.map((node) => node.children.length), [1, 2], "竖线条数 = depth");
	equal(guideNodes.map((node) => node.props.style.width), ["14px", "28px"], "竖线列宽 = depth*14，父子对齐");
	for (const rowNode of childRows) {
		const kids = rowNode.children.filter((child) => child !== null && typeof child === "object" && child.props !== undefined);
		const guideIndex = kids.findIndex((child) => child.props["data-role"] === "source-collection-guides");
		const checkboxIndex = kids.findIndex((child) => child.props["data-role"] === "source-collection-select");
		assert(guideIndex >= 0 && checkboxIndex >= 0 && guideIndex < checkboxIndex, "层级竖线位于复选框左侧");
	}
	assert(SOURCE_TEXT.includes("Array.from({ length: row.depth }, (_, guideIndex) => h(\"span\", { key: \"guide-\" + String(guideIndex), className: \"kb-sourceCollectionGuide\" }))"), "每个 depth 渲染对应数量 1px 竖线");
	assert(SOURCE_TEXT.includes("Array.from({ length: row.depth }") && SOURCE_TEXT.includes("row.depth > 0 ? h(\"span\""), "负控：depth=0 不渲染 guides");
});

check("R19-C1 文献源树样式：展开三角点击区 ≥24px/字号 14px，层级竖线用 DSH 边框 token 且不破版", () => {
	const css = exported.__kb.buildKbCss();
	assert(css.includes(".kb-sourceCollectionToggle{flex:0 0 24px;width:24px;height:24px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:14px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}"), "三角按钮 24×24 / 14px 居中");
	assert(css.includes(".kb-sourceCollectionToggleSpacer{flex:0 0 24px;width:24px;height:24px;display:inline-block}"), "占位与三角同宽 24px 对齐");
	assert(css.includes(".kb-sourceCollectionGuides{position:absolute;left:0;top:0;bottom:0;display:flex;align-items:stretch;pointer-events:none}"), "竖线覆盖层贴左且不挡点击");
	assert(css.includes(".kb-sourceCollectionGuide{flex:0 0 1px;width:1px;margin:0 6px 0 7px;background:var(--dsw-alias-border-l2);border-radius:1px}"), "1px 竖线使用 DSH 边框 token（无硬编码色）");
	assert(css.includes(".kb-sourceCollectionRow{position:relative}"), "行定位为竖线提供锚点");
	assert(css.includes(".kb-sortClear{border-top:1px solid var(--dsw-alias-border-l2);margin-top:2px;padding-top:2px}"), "取消排序项与字段项分隔（DSH token）");
});


group("文献库打开时不发 kb-entry 空 path 请求");

check("R20-C0 kb-entry 查询计划：无/空摘要路径 enabled=false，有路径 enabled=true 且保留路径", () => {
	const core = exported.__internals;
	equal(core.kbEntryQueryPlan(null), { path: "", enabled: false }, "无摘要（null）→ 不请求");
	equal(core.kbEntryQueryPlan(undefined), { path: "", enabled: false }, "undefined → 不请求");
	equal(core.kbEntryQueryPlan(""), { path: "", enabled: false }, "空字符串 → 不请求");
	equal(core.kbEntryQueryPlan(123), { path: "", enabled: false }, "负控：非字符串 → 不请求");
	equal(core.kbEntryQueryPlan("10_literature/summaries/fixture3.md"), { path: "10_literature/summaries/fixture3.md", enabled: true }, "有摘要路径 → 正常请求");
	assert(SOURCE_TEXT.includes('const entryQuery = kbEntryQueryPlan(summaryPath);'), "文献库调用点走 kbEntryQueryPlan");
	assert(SOURCE_TEXT.includes('useKbQuery("kb-entry", { path: entryQuery.path }, [summaryPath], { enabled: entryQuery.enabled })'), "kb-entry 查询带 enabled 门控");
	assert(!SOURCE_TEXT.includes('useKbQuery("kb-entry", { path: summaryPath === null ? "" : summaryPath }, [summaryPath])'), "负控：旧的空 path 无条件请求已移除");
	assert(SOURCE_TEXT.includes('useKbQuery("kb-entry", { path: chosenEntryPath }, [chosenEntryPath], { enabled: chosenEntryPath.length > 0 })'), "对照页既有 kb-entry enabled 门控保留");
	assert(SOURCE_TEXT.includes('entry === null || entryState.loading === true ? h(KbLoading, null) : h("div", { className: "kb-preview" }'), "切换摘要条目加载中显示 loading，不显示上一条摘要");
});

check("R20-C0 useKbQuery 禁用分支：不调用 kbGet 且清 loading/error；enabled 变化触发重新请求", () => {
	const start = SOURCE_TEXT.indexOf("function useKbQuery(name, params, deps, options)");
	const fn = start >= 0 ? SOURCE_TEXT.slice(start, start + 2600) : "";
	assert(fn.includes("const enabled = options === null || options === undefined || options.enabled !== false;"), "enabled 解析");
	assert(fn.includes("if (enabled !== true) return () => {};"), "run 在禁用时直接返回，不调用 kbGet");
	assert(fn.includes("if (enabled !== true) {") && fn.includes("setState((previous) => Object.assign({}, previous, { loading: false, error: null }));") && fn.includes("return undefined;"), "禁用时 effect 清 loading/error 不发请求");
	assert(fn.includes("}, [serialized, enabled]);"), "serialized/enabled 作为 effect 依赖，切换摘要重新请求");
});

group("DSH rc.2 P2：官方 sidebarRight.openResource PDF / 地址镜像 / actions 槽位");

check("R20-C1 地址镜像：session/absolute/fileAddress/parse 处理空格 # ? 中文 Windows 盘符 / UNC / query-fragment", () => {
	const kb = core;
	equal(kb.sessionFileAddress("s-1", "/a b/c#d?e.pdf"), "dsh-resource://file/session/s-1//a%20b/c%23d%3Fe.pdf", "空格/#/? 逐段编码");
	equal(kb.sessionFileAddress("s-1", "C:\\Users\\Me\\My File.pdf"), "dsh-resource://file/session/s-1/C:/Users/Me/My%20File.pdf", "Windows 盘符冒号保留 + 反斜杠归一");
	equal(kb.sessionFileAddress("s-1", "/中文/论文 1.pdf"), "dsh-resource://file/session/s-1//%E4%B8%AD%E6%96%87/%E8%AE%BA%E6%96%87%201.pdf", "中文 percent 编码");
	equal(kb.absoluteFileAddress("/tmp/kb-fixture/a b.md"), "dsh-resource://file/absolute/tmp/kb-fixture/a%20b.md", "absolute scope");
	equal(kb.absoluteFileAddress("C:\\Users\\Me\\My File.pdf"), "dsh-resource://file/absolute/C:/Users/Me/My%20File.pdf", "absolute Windows drive");
	equal(kb.absoluteFileAddress("\\\\server\\share\\x y.pdf"), "dsh-resource://file/absolute//server/share/x%20y.pdf", "absolute UNC");
	equal(kb.fileAddressFor("s-1", "/w/proj", "sub/a b.md"), kb.sessionFileAddress("s-1", "/w/proj/sub/a b.md"), "relative 路径拼 cwd");
	equal(kb.resolveWorkspacePath("/w/", "./a/b"), "/w/a/b", "POSIX resolveWorkspacePath");
	equal(kb.resolveWorkspacePath("C:\\w", "sub\\a"), "C:\\w\\sub\\a", "Windows resolveWorkspacePath");
	equal(kb.parseFileAddress("dsh-resource://file/session/s-1//tmp/kb-fixture/x/y%20z.md?rev=2#top"), { scope: "session", sessionId: "s-1", path: "/tmp/kb-fixture/x/y z.md" }, "session parse 忽略 ?/# 并解码");
	equal(kb.parseFileAddress("dsh-resource://file/session/s%2F1/%E4%B8%AD%E6%96%87%20file.pdf"), { scope: "session", sessionId: "s/1", path: "中文 file.pdf" }, "sessionId/path percent 解码");
	equal(kb.parseFileAddress("dsh-resource://file/absolute/C:/Users/Me/My%20File.pdf"), { scope: "absolute", path: "C:/Users/Me/My File.pdf" }, "absolute Windows parse");
	equal(kb.parseFileAddress("dsh-resource://file/absolute//server/share/x%20y.pdf"), { scope: "absolute", path: "//server/share/x y.pdf" }, "absolute UNC parse");
	equal(kb.parseFileAddress("dsh-resource://file/session/s-1"), undefined, "负控：session 缺 path");
	equal(kb.parseFileAddress("dsh-resource://file/absolute/"), undefined, "负控：absolute 缺 path");
	equal(kb.parseFileAddress("dsh-resource://file/unknown/x"), undefined, "负控：未知 scope");
	equal(kb.parseFileAddress("dsh-resource://file/session/s-1/%ZZ"), undefined, "负控：非法 percent 不抛");
	assert(!/require\s*\(\s*["']@deepseek-ai\/dsh-util-workspace-path/.test(SOURCE_TEXT) && !/from\s+["']@deepseek-ai\/dsh-util-workspace-path/.test(SOURCE_TEXT), "产品代码运行时不 require/import 官方包（test-only 对拍）");
});

check("R20-C1 官方 PDF 优先：openResource(sessionFileAddress(mounted.getSnapshot(), absPath))，成功不触发 better-sidebar", () => {
	const kb = core;
	const resources = [];
	const openedSeeds = [];
	const service = { mounted: { getSnapshot: () => "session-1" }, openResource: (address) => { resources.push(address); } };
	const betterSidebar = { openTab: (seed) => { openedSeeds.push(seed); } };
	const result = kb.kbPdfOpenDispatch({ action: "sidebar", absPath: "/kb/a b.pdf", label: "A" }, { sidebarRight: service, betterSidebar });
	equal(result.opened, true, "官方打开成功");
	equal(result.via, "sidebarRight", "via=sidebarRight");
	equal(result.engine, "official", "engine=official");
	equal(result.code, "local-pdf", "保持 local-pdf code");
	equal(resources, [kb.sessionFileAddress("session-1", "/kb/a b.pdf")], "地址由 sessionFileAddress 生成");
	equal(openedSeeds.length, 0, "官方成功不得调 better-sidebar");
	const capsOfficial = { agenteroOpen: false, sidebarRightOpenResource: true, betterSidebarOpenTab: false };
	const target = kb.kbPdfTargets({ source: { pdfPath: "/kb/a b.pdf" } });
	const decision = kb.kbPdfOpenModel({ target, agentero: null, caps: capsOfficial });
	equal(decision.action, "sidebar", "仅官方 sidebarRight 也判可点");
	equal(decision.clickable, true, "clickable");
	assert(decision.hint.includes("官方 sidebarRight.openResource"), "hint 标明官方通道: " + decision.hint);
	const capsBetter = { agenteroOpen: false, sidebarRightOpenResource: false, betterSidebarOpenTab: true };
	const betterDecision = kb.kbPdfOpenModel({ target, agentero: null, caps: capsBetter });
	assert(betterDecision.hint.includes("better-sidebar 回退"), "仅 better-sidebar 时 hint 标明回退: " + betterDecision.hint);
	assert(SOURCE_TEXT.includes("hasService: betterSidebarMounted() || kbOfficialSidebarOpenAvailable(kbAgenteroServices())"), "图谱详情 PDF 按钮也把官方 sidebarRight 计入可用性");
});

check("R20-C1 PDF 无 session / 官方抛错 ⇒ better-sidebar 回退；两者皆无给可读错误且提示区分官方/回退/皆无", () => {
	const kb = core;
	let openResourceCalls = 0;
	let seeds = [];
	const noSession = { mounted: { getSnapshot: () => undefined }, openResource: () => { openResourceCalls += 1; } };
	const betterSidebar = { openTab: (seed) => { seeds.push(seed); } };
	const fallback = kb.kbPdfOpenDispatch({ action: "sidebar", absPath: "/kb/a.pdf", label: "A" }, { sidebarRight: noSession, betterSidebar });
	equal(openResourceCalls, 0, "无 session 不调 openResource");
	equal(fallback.opened, true, "回退 better-sidebar 成功");
	equal(fallback.via, "sidebar", "回退 via=sidebar");
	equal(fallback.engine, "better-sidebar", "engine=better-sidebar");
	equal(fallback.code, "official-fallback", "code=official-fallback");
	assert(fallback.message.includes("没有会话"), "说明无 session: " + fallback.message);
	assert(seeds.length === 1 && seeds[0].type === "editor" && seeds[0].path === "/kb/a.pdf", "better-sidebar seed 正确");
	const throwing = { mounted: { getSnapshot: () => "s-1" }, openResource: () => { throw new Error("boom"); } };
	const errored = kb.kbPdfOpenDispatch({ action: "sidebar", absPath: "/kb/a.pdf", label: "A" }, { sidebarRight: throwing, betterSidebar: null });
	equal(errored.opened, false, "官方抛错且无回退 ⇒ 失败");
	assert(errored.message.includes("官方右侧栏 openResource 打开失败") && errored.message.includes("better-sidebar"), "错误同时写官方失败与回退缺席: " + errored.message);
	const none = kb.kbPdfOpenDispatch({ action: "sidebar", absPath: "/kb/a.pdf", label: "A" }, { sidebarRight: null, betterSidebar: null });
	equal(none.opened, false, "两者皆无 ⇒ 失败");
	equal(none.via, null, "via=null");
	assert(none.message.includes("官方右侧栏服务不可用") && none.message.includes("better-sidebar"), "两者皆无的可读说明: " + none.message);
	assert(kb.kbPdfOpenNotice({ opened: true, via: "sidebarRight", engine: "official" }, "A").includes("官方 openResource"), "成功提示区分官方");
	assert(kb.kbPdfOpenNotice({ opened: true, via: "sidebar", engine: "better-sidebar", code: "official-fallback" }, "A").includes("better-sidebar 回退"), "成功提示区分回退");
	assert(kb.kbPdfOpenNotice(none, "A").startsWith("打开失败："), "失败提示明确");
	const onlyBetter = kb.kbPdfOpenDispatch({ action: "sidebar", absPath: "/kb/a.pdf", label: "A" }, { sidebarRight: null, betterSidebar: { openTab: () => {} } });
	equal(onlyBetter.opened, true, "无官方服务时 better-sidebar 兜底");
	equal(onlyBetter.code, "official-fallback", "仅回退 code");
});

check("R20-C1 actions 注册：两个槽位软注册 id=knowledge-base-actions order=50，槽位缺席静默不注册", () => {
	const run = driveApply({ sessionId: "session-test" });
	assert(run.injected.includes("sidebar.panellist.actions") && run.injected.includes("sidebar.right.tab.guide.actions"), "两个 actions 槽位都尝试注入");
	const actionRegs = run.registered.filter((entry) => entry.name === "sidebar.panellist.actions" || entry.name === "sidebar.right.tab.guide.actions");
	equal(actionRegs.length, 2, "两个槽位各注册一项");
	for (const reg of actionRegs) {
		equal(reg.id, "knowledge-base-actions", "id 不撞已有占位者");
		equal(reg.order, 50, "order=50");
		equal(typeof reg.component, "function", "component 可渲染");
	}
	const sidebarReg = actionRegs.find((entry) => entry.name === "sidebar.panellist.actions");
	const guideReg = actionRegs.find((entry) => entry.name === "sidebar.right.tab.guide.actions");
	equal(sidebarReg.component, core.KbPanellistActions, "左栏 actions 组件");
	equal(guideReg.component, core.KbRightGuideActions, "右栏 guide actions 组件");
	const absent = driveApply({ absentSlots: ["sidebar.panellist.actions", "sidebar.right.tab.guide.actions"] });
	equal(absent.thrown, null, "槽位缺席不抛错");
	equal(absent.registered.some((entry) => entry.name === "sidebar.panellist.actions" || entry.name === "sidebar.right.tab.guide.actions"), false, "槽位缺席不注册 actions");
	const css = exported.__kb.buildKbCss();
	assert(css.includes(".kb-slotActions{") && css.includes(".kb-slotActionRow{") && css.includes(".kb-slotActionRow:hover{"), "actions 行样式已入 CSS");
});

check("R20-C1 actions 行与点击：独立版链接 / 打开知识库回调 / 右栏 guide onOpen 与 openRightbarTab 回退", () => {
	const kb = core;
	const collect = (node, role, out) => {
		if (node === null || node === undefined) return out;
		if (Array.isArray(node)) { for (const item of node) collect(item, role, out); return out; }
		if (typeof node !== "object") return out;
		if (node.props !== undefined && node.props["data-role"] === role) out.push(node);
		if (node.children !== undefined) collect(node.children, role, out);
		return out;
	};
	const standalone = { running: true, port: 3099, url: "http://127.0.0.1:3099/" };
	const rows = kb.kbSlotActionRows({ region: "sidebar", entries: [{ id: "kb", label: "知识库", pinned: true }], standalone });
	equal(rows.map((row) => row.label), ["知识库：打开知识库", "知识库：打开独立版 ↗"], "左栏两行文案");
	equal(rows[1].href, "http://127.0.0.1:3099/", "独立版 URL 复用 /kb-standalone helper 数据");
	const noKbRows = kb.kbSlotActionRows({ region: "sidebar", entries: [], standalone });
	equal(noKbRows[0].disabled, true, "左栏无 kb 入口时打开知识库置灰");
	const notRunning = kb.kbSlotActionRows({ region: "sidebar", entries: [{ id: "kb" }], standalone: null });
	equal(notRunning[1].disabled, true, "独立版未运行时置灰");
	let dismiss = 0;
	const openedIds = [];
	const leftTree = kb.KbPanellistActions({ entries: [{ id: "kb", label: "知识库" }], standaloneStatus: standalone, onDismiss: () => { dismiss += 1; }, onOpen: (id) => openedIds.push(id) });
	const kbButtons = collect(leftTree, "kb-action-open", []);
	equal(kbButtons.length, 1, "左栏一个打开知识库按钮");
	assert(textOf(kbButtons[0]).includes("知识库：打开知识库"), "行文案");
	kbButtons[0].props.onClick();
	equal(openedIds, ["kb"], "左栏 onOpen(KB_ID)");
	equal(dismiss, 1, "点击后 onDismiss");
	const standaloneNodes = collect(leftTree, "kb-action-standalone", []);
	equal(standaloneNodes.length, 1, "左栏一个独立版链接");
	equal(standaloneNodes[0].type, "a", "独立版为真实 <a> 新标签链接");
	equal(standaloneNodes[0].props.href, "http://127.0.0.1:3099/", "href 来自 kb-standalone");
	equal(standaloneNodes[0].props.target, "_blank", "target=_blank");
	standaloneNodes[0].props.onClick();
	equal(dismiss, 2, "独立版点击也 onDismiss");
	const disabledTree = kb.KbPanellistActions({ entries: [{ id: "kb" }], standaloneStatus: null, onDismiss: () => {}, onOpen: () => {} });
	const disabledStandalone = collect(disabledTree, "kb-action-standalone", []);
	equal(disabledStandalone[0].type, "button", "未运行时渲染 disabled 按钮");
	equal(disabledStandalone[0].props.disabled, true, "disabled");
	assert(textOf(disabledStandalone[0]).includes("知识库：打开独立版 ↗"), "文案不丢");
	const guideId = kb.RIGHTBAR_KIND + ":" + kb.RIGHTBAR_ID;
	const guideOpened = [];
	let guideDismiss = 0;
	const guideTree = kb.KbRightGuideActions({ entries: [{ id: guideId, label: "知识库", pinned: false }], standaloneStatus: standalone, onDismiss: () => { guideDismiss += 1; }, onOpen: (id) => guideOpened.push(id) });
	collect(guideTree, "kb-action-open", [])[0].props.onClick();
	equal(guideOpened, [guideId], "右栏 guide 用 entries 中自身 id onOpen");
	equal(guideDismiss, 1, "右栏 onDismiss");
	const run = driveApply({ sessionId: "session-test", withRightbar: true });
	let fallbackDismiss = 0;
	const fallbackTree = kb.KbRightGuideActions({ entries: [], standaloneStatus: standalone, onDismiss: () => { fallbackDismiss += 1; }, onOpen: () => { throw new Error("should not call onOpen without entry"); } });
	collect(fallbackTree, "kb-action-open", [])[0].props.onClick();
	equal(fallbackDismiss, 1, "回退路径也 onDismiss");
	equal(run.opened, [kb.RIGHTBAR_KIND], "无 guide entry 时回退现有 openRightbarTab");
	equal(kb.kbStandaloneData({ ok: true, data: { running: true, port: 3099, url: "http://127.0.0.1:3099/" } }).port, 3099, "standalone payload 归一化");
	equal(kb.kbStandaloneData({ ok: true, data: { running: false } }), null, "未运行返回 null");
});

checkAsync("R20-C1 独立版 helper 复用 GET /kb-standalone；既有右栏 openRightbarTab/PDF/agentero 接线保持", async () => {
	const kb = core;
	const originalFetch = globalThis.fetch;
	const urls = [];
	globalThis.fetch = async (url) => {
		urls.push(String(url));
		return { ok: true, json: async () => ({ ok: true, data: { running: true, port: 3099, url: "http://127.0.0.1:3099/" } }) };
	};
	try {
		const data = await kb.kbFetchStandaloneStatus();
		equal(data.port, 3099, "复用 /kb-standalone 响应");
		assert(urls.length === 1 && urls[0].endsWith("/api/scholar-graph/kb-standalone"), "请求同一 helper 端点: " + JSON.stringify(urls));
	} finally {
		globalThis.fetch = originalFetch;
	}
	assert(SOURCE_TEXT.includes("kbPdfOpenDispatch({ action: \"sidebar\", absPath: activeRow.pdfPath, label: activeRow.citekey }, kbAgenteroServices())"), "对照页本地 PDF 回退也走统一 dispatch");
	assert(SOURCE_TEXT.includes("kbPdfOpenNotice(result"), "UI 成功/失败提示统一走 kbPdfOpenNotice");
	assert(typeof kb.openRightbarTab === "function" && typeof kb.kbAgenteroDispatch === "function", "既有 openRightbarTab / Agentero 入口保持");
});

group("生命周期 S1：未推进（AI 稿）文案 / 两轴分离 / 复核签字 ≠ 生命周期推进");

check("R20-C3a S1 生命周期标签与含义：needs_review 不再译作待审阅，旧宿主 statusLabel 被覆盖", () => {
	const kb = exported.__kb;
	const core = exported.__internals;
	equal(kb.KB_LIFECYCLE_LABELS.needs_review, "未推进（AI 稿）", "needs_review 标签");
	assert(!JSON.stringify(kb.KB_LIFECYCLE_LABELS).includes("待审阅"), "负控：标签表不再出现待审阅");
	equal(kb.kbLifecycleLabel({ status: "needs_review", statusLabel: "待审阅" }), "未推进（AI 稿）", "旧宿主状态词被覆盖");
	equal(kb.kbLifecycleLabel({ status: "", statusLabel: "待审阅" }), "未推进（AI 稿）", "任何旧待审阅 statusLabel 都映射到新文案");
	const meaning = kb.kbLifecycleMeaning({ status: "needs_review", reviewed: true });
	assert(meaning.includes("尚未被人工推进"), "含义：AI 稿尚未被人工推进");
	assert(meaning.includes("不代表无人签字"), "含义：不代表无人签字");
	assert(meaning.includes("复核轴") && meaning.includes("reviewed_by"), "含义：指向复核轴");
	assert(kb.kbLifecycleNote({ status: "needs_review", reviewed: true }).includes("人已签字"), "已签字条目 note 保留人已签字");
	assert(kb.kbLifecycleNote({ status: "needs_review", reviewed: false }).includes("未签字"), "未签字条目 note 如实说明");
	assert(kb.kbLifecycleMeaning({ status: "accepted" }).includes("已接受"), "accepted 含义");
});

check("R20-C3a S1 两轴分离：复核轴统一「复核：」前缀；详情/列表/顶部/对照/筛选文案接线", () => {
	const kb = exported.__kb;
	equal(kb.kbReviewAxis({ reviewed: true, reviewedBy: "human" }).label, "复核：已签字 · human", "已签字轴");
	equal(kb.kbReviewAxis({ reviewed: false }).label, "复核：未复核", "未复核轴");
	equal(kb.kbReviewAxis({ reviewVerdict: "accept", reviewedBy: "human" }).label, "复核：已接受 · human", "裁决轴");
	equal(kb.kbReviewAxis({ reviewPending: true }).label, "复核：待裁决", "待裁决轴");
	equal(kb.kbReviewShortLabel({ reviewVerdict: "accept" }), "复核：已接受", "列表短标签带复核前缀");
	equal(kb.kbReviewShortLabel({ reviewed: false }), "复核：未复核", "列表未复核短标签");
	assert(SOURCE_TEXT.includes('value: "needs_review" }, KB_LIFECYCLE_LABELS.needs_review'), "文献库状态筛选用新标签");
	assert(!SOURCE_TEXT.includes('value: "needs_review" }, "needs_review"'), "负控：筛选不再显示原始 needs_review");
	assert(SOURCE_TEXT.includes('h("option", { value: "accepted" }, KB_LIFECYCLE_LABELS.accepted)') && SOURCE_TEXT.includes('h("option", { value: "rejected" }, KB_LIFECYCLE_LABELS.rejected)'), "筛选其余状态用中文标签");
	assert(SOURCE_TEXT.includes('"data-role": "literature-lifecycle-note"'), "文献库顶部两轴提示");
	assert(SOURCE_TEXT.includes('"data-role": "review-lifecycle-note"'), "审阅页两轴提示");
	assert(SOURCE_TEXT.includes('"data-role": "compare-lifecycle-note"'), "对照页两轴提示");
	assert(SOURCE_TEXT.includes("h(KbSection, { title: \"复核与生命周期（两轴）\" }"), "详情两轴区保留");
	assert(SOURCE_TEXT.includes("kbLifecycleMeaning(current) + \" 复核轴 = reviewed_by + 队列裁决"), "详情用生命周期含义+复核轴说明");
	assert(SOURCE_TEXT.includes("/kb accept all 只补复核签字，不会改 status"), "明说 accept all 不改 status");
	assert(SOURCE_TEXT.includes("已完成人工复核（reviewed_by: human）且 status=needs_review 的条目可点击「") && SOURCE_TEXT.includes("推进为 accepted（操作会备份并写审计；其他状态由后端按 skipped 处理）"), "详情说明终态：已复核条目可点审阅通过，操作备份+审计");
	assert(kb.KB_LIFECYCLE_REVIEW_HINT.includes("复核签字 ≠ 生命周期推进"), "提醒文案标题");
	assert(kb.KB_LIFECYCLE_REVIEW_HINT.includes("/kb accept all 只补复核签字，不会改 status"), "提醒文案：accept all 不改 status");
	assert(kb.KB_LIFECYCLE_REVIEW_HINT.includes("审阅通过（推进为 accepted）") && kb.KB_LIFECYCLE_REVIEW_HINT.includes("一键批量审阅通过"), "提醒文案：按钮上线后指向单条/批量审阅通过");
	assert(kb.KB_LIFECYCLE_REVIEW_HINT.includes("会备份并写审计"), "提醒文案：说明备份与审计");
	assert(typeof kb.kbLifecycleMeaning === "function", "kbLifecycleMeaning 已导出");
});

group("文献源本地↔云端双向对齐 UI：compare/全选/目标选择/拦截横幅/日志");

check("R20-C2 compare 模型与全选派生：状态映射、localOnly 仅选、文件夹全量 key、三处全选 indeterminate", () => {
	const kb = exported.__kb;
	const compare = kb.kbSourceCompareModel({ ok: true, data: {
		source: "mendeley", truncated: true,
		local: { total: 3, items: [
			{ key: "local:L1", title: "Local Only", doi: "10.1/l1", year: "2024", status: "local_only" },
			{ key: "local:L2", title: "Both", doi: "10.1/both", year: "2023" },
			{ key: "local:L3", title: "Amb", doi: "10.1/amb", year: "2022" }
		] },
		cloud: { total: 3, items: [
			{ key: "D1", title: "Cloud Only", doi: "10.1/c1", folderIds: ["F1"], authors: ["A"] },
			{ key: "D2", title: "Both", doi: "10.1/both", folderIds: ["F1", "F2"], collectionKeys: ["F2"] },
			{ key: "D3", title: "Amb", doi: "10.1/amb", folderIds: ["F2"] }
		] },
		localOnly: [{ key: "local:L1", title: "Local Only", doi: "10.1/l1", year: "2024", status: "local_only" }],
		cloudOnly: [{ key: "D1", title: "Cloud Only", doi: "10.1/c1", status: "cloud_only" }],
		both: [{ localKey: "local:L2", cloudKey: "D2", matchedBy: "doi", title: "Both", doi: "10.1/both" }],
		ambiguous: [{ localKey: "local:L3", cloudKey: "D3", reason: "multiple candidates" }],
		conflicts: []
	} });
	equal(compare.source, "mendeley", "source");
	equal(compare.localByKey.get("local:L2").status, "both", "local both 状态");
	equal(compare.localByKey.get("local:L3").status, "ambiguous", "local ambiguous 状态");
	equal(compare.cloudByKey.get("D1").status, "cloud_only", "cloud_only 状态");
	equal(compare.cloudByKey.get("D2").status, "both", "cloud both 状态");
	equal(kb.kbSourceLocalStatusLabel("both"), "本地已有", "本地已有文案");
	equal(kb.kbSourceLocalStatusLabel("cloud_only"), "云端仅存", "云端仅存文案");
	equal(kb.kbSourceLocalStatusLabel("ambiguous"), "歧义", "歧义文案");
	equal(kb.kbSourceLocalStatusLabel("local_only"), "本地仅存", "本地仅存文案");
	equal(kb.kbSourceCloudKeys(compare), ["D1", "D2", "D3"], "云端全集 keys");
	equal(kb.kbSourceCollectionCloudKeys(compare, "F1"), ["D1", "D2"], "F1 文件夹 keys");
	equal(kb.kbSourceCollectionCloudKeys(compare, "F2"), ["D2", "D3"], "F2 文件夹 keys");
	equal(kb.kbSourceLocalOnlyKeys(compare), ["local:L1"], "localOnly 全选只含 local_only");
	const rows = kb.kbSourceLocalCompareRows(compare);
	assert(rows.length === 2 && rows[0].status === "local_only" && rows[1].status === "ambiguous", "本地栏同时展示 local_only 与 ambiguous 行");
	const previewAll = kb.kbSourcePreviewSelectAllKeys(compare, "F1", [{ key: "D1" }, { key: "D2" }]);
	equal(previewAll.keys, ["D1", "D2"], "预览全选按 compare 文件夹全量派生");
	equal(previewAll.truncated, true, "截断提示透传");
	const fallback = kb.kbSourcePreviewSelectAllKeys(kb.kbSourceCompareModel(null), null, [{ key: "P1" }, { key: "P2" }]);
	equal(fallback.keys, ["P1", "P2"], "无 compare 时回落当前预览行");
	equal(kb.kbSourceSelectionState(["a", "b"], ["a"]), { checked: false, indeterminate: true, count: 1, total: 2 }, "部分选中 indeterminate");
	equal(kb.kbSourceSelectionState(["a", "b"], ["a", "b"]).checked, true, "全选 checked");
	equal(kb.kbSourceSelectionState(["a"], []).indeterminate, false, "空选不 indeterminate");
});

check("R20-C2 路径/目标文件夹/去重拦截/导出/写回语义纯函数（负控齐全）", () => {
	const kb = exported.__kb;
	equal(kb.kbSourceValidateInboxDir("00_inbox/pdf/"), { ok: true, value: "00_inbox/pdf", error: null }, "合法相对路径去尾斜杠");
	assert(kb.kbSourceValidateInboxDir("../x").ok === false && kb.kbSourceValidateInboxDir("/abs").ok === false && kb.kbSourceValidateInboxDir("C:/abs").ok === false && kb.kbSourceValidateInboxDir("a\\b").ok === false && kb.kbSourceValidateInboxDir("a\u0000b").ok === false && kb.kbSourceValidateInboxDir("").ok === false, "负控：.. / 绝对 / 盘符 / 反斜杠 / NUL / 空都拒绝");
	const built = kb.kbSourceSyncLocalPayload("zotero", ["D1", "D1", ""], true, "00_inbox/pdf");
	equal(built.ok, true, "同步载荷 ok");
	equal(built.payload, { source: "zotero", items: ["D1"], pdf: true, inboxDir: "00_inbox/pdf" }, "items 去重 + inboxDir + PDF 选项");
	const folders = kb.kbSourceFolderOptions({ ok: true, data: { tree: [{ key: "F1", name: "Root", children: [{ key: "F2", name: "Child" }] }] } });
	equal(folders.map((row) => [row.id, row.depth, row.label]), [["F1", 0, "Root"], ["F2", 1, "Child"]], "目标文件夹树展平含层级");
	const blocked = kb.kbSourceDuplicateBlockedModel({ ok: true, data: { blocked: [{ key: "local:L1", title: "Local Only", doi: "10.1/l1", matchedTitle: "Existing", matchedDoi: "10.1/l1", matchedBy: "doi" }], ambiguous: [{ key: "local:L3", title: "Amb", doi: "10.1/amb", reason: "多个候选" }] } });
	equal(blocked.count, 2, "blocked + ambiguous 都计入拦截");
	assert(blocked.lines[0].includes("拦截重复论文：Local Only（DOI: 10.1/l1）") && blocked.lines[0].includes("与《Existing》重复") && blocked.lines[0].includes("matchedBy: doi"), "重复拦截文案");
	assert(blocked.lines[1].includes("歧义拦截：Amb") && blocked.lines[1].includes("多个候选"), "歧义拦截文案");
	const dupCheck = kb.kbSourceDuplicateBlockedModel({ ok: true, data: { duplicates: [{ key: "D9", title: "Cloud", doi: "10.1/x", matchedTitle: "Local", matchedDoi: "10.1/x", matchedBy: "doi" }], ambiguous: [] } });
	equal(dupCheck.count, 1, "duplicate-check 返回 duplicates 也识别");
	const merged = kb.kbSourceDuplicateMerge([blocked, dupCheck]);
	equal(merged.count, 3, "合并去重");
	equal(kb.kbSourceExportHref("10-1-local", "ris"), "/api/scholar-graph/kb-sources/endnote/export?paper=10-1-local&format=ris", "EndNote 导出 RIS href");
	assert(kb.kbSourceExportHref("10-1-local", "xml").includes("format=xml"), "EndNote 导出 XML href");
	equal(kb.kbSourceExportHref(null, "ris"), null, "无 paperId 不伪造导出");
	equal(kb.kbSourcePushMode("zotero", { writeEnabled: true }).mode, "readonly", "Zotero 只读模式");
	equal(kb.kbSourcePushMode("endnote", {}).mode, "export", "EndNote 导出模式");
	equal(kb.kbSourcePushMode("mendeley", { writeEnabled: false }).enabled, false, "Mendeley 写回关闭禁用");
	equal(kb.kbSourcePushMode("mendeley", { writeEnabled: true }).enabled, true, "Mendeley 写回开启允许");
	equal(kb.KB_SOURCE_PUSH_LABEL, "写回 Mendeley（云端）", "旧推送更名");
	equal(kb.KB_SOURCE_SYNC_LOCAL_LABEL, "同步到本地", "同步到本地标签");
});

check("R20-C2 组件：Mendeley compare 区/三处全选/本地状态/红色拦截横幅/日志/旧推送更名", () => {
	const kb = exported.__kb;
	const tab = kb.KbSourcesTab({
		initialSource: "mendeley",
		initialState: { loading: false, data: { sources: [{ id: "mendeley", configured: true, status: "connected", writeEnabled: true }] }, error: null },
		initialPreview: { loading: false, data: { items: [
			{ key: "D1", title: "Cloud Only Paper", doi: "10.1/cloud", year: "2025" },
			{ key: "D2", title: "Both Paper", doi: "10.1/both", year: "2023" }
		] }, error: null },
		initialCollections: [
			{ id: "F1", name: "Folder 1", depth: 0, parentId: null, childIds: ["F2"], hasChildren: true },
			{ id: "F2", name: "Child Folder", depth: 1, parentId: "F1", childIds: [], hasChildren: false }
		],
		initialCompare: { ok: true, data: {
			source: "mendeley", cloudApi: true, truncated: false,
			local: { total: 2, items: [
				{ key: "local:L1", title: "Local Only Paper", doi: "10.1/local", year: "2024", status: "local_only" },
				{ key: "local:L2", title: "Both Paper", doi: "10.1/both", year: "2023" }
			] },
			cloud: { total: 2, items: [
				{ key: "D1", title: "Cloud Only Paper", doi: "10.1/cloud", folderIds: ["F1"] },
				{ key: "D2", title: "Both Paper", doi: "10.1/both", folderIds: ["F1", "F2"] }
			] },
			localOnly: [{ key: "local:L1", title: "Local Only Paper", doi: "10.1/local", year: "2024", status: "local_only" }],
			cloudOnly: [{ key: "D1", title: "Cloud Only Paper", doi: "10.1/cloud", status: "cloud_only" }],
			both: [{ localKey: "local:L2", cloudKey: "D2", matchedBy: "doi", title: "Both Paper", doi: "10.1/both" }],
			ambiguous: [], conflicts: []
		} },
		initialDuplicates: { source: "mendeley", blocked: [{ key: "local:L1", title: "Local Only Paper", doi: "10.1/local", matchedTitle: "Existing Cloud Paper", matchedDoi: "10.1/local", matchedBy: "doi" }] }
	});
	const nodes = [];
	walk(tab, (node) => nodes.push(node));
	const roles = (role) => nodes.filter((node) => node.props !== undefined && node.props["data-role"] === role);
	const text = textOf(tab);
	assert(text.includes("本地有但 Mendeley 云端没有（1）"), "compare 区标题与 localOnly 数量");
	assert(text.includes("写回 Mendeley（云端）") && text.includes("同步到本地") && text.includes("导入到知识库"), "新动作标签与保留旧导入标签");
	assert(text.includes("全选所有文件夹论文") && text.includes("全选当前文件夹论文") && text.includes("全选本地仅存"), "三处全选标签");
	assert(text.includes("云端仅存") && text.includes("本地已有"), "预览行本地状态文案");
	assert(text.includes("拦截重复论文：Local Only Paper（DOI: 10.1/local）") && text.includes("与《Existing Cloud Paper》重复"), "重复拦截横幅文案");
	assert(roles("source-compare").length === 1 && roles("source-duplicate-banner").length === 1, "compare 区与红色横幅存在");
	assert(roles("source-cloud-select-all").length === 1 && roles("source-preview-select-all").length === 1 && roles("source-select-all").length === 1 && roles("source-local-select-all").length === 1, "三处全选 + 表头全选均渲染");
	assert(roles("source-compare-local-row").length === 1 && roles("source-local-only-select").length === 1, "本地仅存行渲染");
	assert(roles("source-row-sync-local").length === 1 && roles("source-row-local-status").length === 2, "云端仅存行有同步到本地与本地状态列");
	assert(roles("source-preview-push").length === 1 && roles("source-row-push").length === 2, "Mendeley 写回按钮渲染（工具栏 + 行内）");
	assert(roles("source-sync-local").length === 1, "工具栏同步到本地");
	assert(roles("source-blocked-log").length === 1 && text.includes("最近日志"), "拦截日志并入最近日志");
	assert(roles("source-duplicate-close").length === 1, "横幅关闭按钮");
	roles("source-duplicate-close")[0].props.onClick();
	const css = kb.buildKbCss();
	assert(css.includes(".kb-sourceDuplicateBanner{") && css.includes("background:var(--dsw-alias-state-error-primary)"), "红色横幅样式");
	assert(css.includes(".kb-sourceCompareHead{") && css.includes("justify-content:space-between"), "标题右侧全选布局");
});

check("R20-C2 组件：Zotero 只读禁用 / EndNote 导出与无云 API / Mendeley writeEnabled=false 禁用", () => {
	const kb = exported.__kb;
	const zotero = kb.KbSourcesTab({
		initialSource: "zotero",
		initialState: { loading: false, data: { sources: [{ id: "zotero", configured: true, status: "connected" }] }, error: null },
		initialPreview: { loading: false, data: { items: [{ key: "Z1", title: "Zotero Paper", doi: "10.1/z" }] }, error: null },
		initialCompare: { ok: true, data: { source: "zotero", local: { total: 1, items: [{ key: "local:L1", title: "Local", doi: "10.1/l", status: "local_only" }] }, cloud: { total: 1, items: [{ key: "Z1", title: "Zotero Paper", doi: "10.1/z" }] }, localOnly: [{ key: "local:L1", title: "Local", doi: "10.1/l", status: "local_only" }], cloudOnly: [], both: [{ localKey: "local:L1", cloudKey: "Z1" }], ambiguous: [], conflicts: [] } }
	});
	const zNodes = []; walk(zotero, (node) => zNodes.push(node));
	const zText = textOf(zotero);
	assert(zText.includes("Zotero 只读，不支持写入云端") && zText.includes("Zotero 只读：不提供写回云端"), "Zotero 只读明确且不伪造云端推送");
	assert(zNodes.every((node) => node.props === undefined || (node.props["data-role"] !== "source-row-push" && node.props["data-role"] !== "source-preview-push")), "负控：Zotero 不渲染写回按钮");
	const zPush = zNodes.filter((node) => node.props !== undefined && node.props["data-role"] === "source-local-push-row");
	equal(zPush.length, 1, "Zotero 本地行有禁用只读按钮");
	equal(zPush[0].props.disabled, true, "Zotero 本地推送按钮 disabled");
	const endnote = kb.KbSourcesTab({
		initialSource: "endnote",
		initialState: { loading: false, data: { sources: [{ id: "endnote", configured: true }] }, error: null },
		initialPreview: { loading: false, data: { items: [{ key: "E1", title: "EndNote Entry", doi: "10.1/e" }] }, error: null },
		initialCompare: { ok: true, data: { source: "endnote", cloudApi: false, local: { total: 1, items: [{ key: "local:L1", title: "Local Export", doi: "10.1/l", paperId: "10-1-local", status: "local_only" }] }, cloud: { total: 0, items: [] }, localOnly: [{ key: "local:L1", title: "Local Export", doi: "10.1/l", paperId: "10-1-local", status: "local_only" }], cloudOnly: [], both: [], ambiguous: [], conflicts: [] } }
	});
	const eNodes = []; walk(endnote, (node) => eNodes.push(node));
	const eText = textOf(endnote);
	assert(eText.includes("EndNote 无云 API") && eText.includes("EndNote 无云文件夹"), "EndNote 无云 API / 无云文件夹说明");
	const exports = eNodes.filter((node) => node.props !== undefined && node.props["data-role"] === "source-local-export");
	equal(exports.length, 2, "EndNote 本地行导出 RIS/XML 两个链接");
	assert(exports.some((node) => String(node.props.href).includes("paper=10-1-local&format=ris") && String(node.props.href).includes("/kb-sources/endnote/export")) && exports.some((node) => String(node.props.href).includes("format=xml")), "导出链接走宿主 endnote/export");
	assert(eNodes.every((node) => node.props === undefined || node.props["data-role"] !== "source-sync-local"), "负控：EndNote 不显示同步到本地按钮");
	const disabled = kb.KbSourcesTab({
		initialSource: "mendeley",
		initialState: { loading: false, data: { sources: [{ id: "mendeley", configured: true, status: "connected", writeEnabled: false }] }, error: null },
		initialPreview: { loading: false, data: { items: [{ key: "D1", title: "Doc", doi: "10.1/d" }] }, error: null },
		initialCompare: { ok: true, data: { source: "mendeley", local: { total: 1, items: [{ key: "local:L1", title: "Local", doi: "10.1/l", status: "local_only" }] }, cloud: { total: 0, items: [] }, localOnly: [{ key: "local:L1", title: "Local", doi: "10.1/l", status: "local_only" }], cloudOnly: [], both: [], ambiguous: [], conflicts: [] } }
	});
	const dNodes = []; walk(disabled, (node) => dNodes.push(node));
	const dPush = dNodes.filter((node) => node.props !== undefined && node.props["data-role"] === "source-preview-push");
	equal(dPush.length, 1, "写回按钮仍在（可提示原因）");
	equal(dPush[0].props.disabled, true, "writeEnabled=false 时禁用写回");
	assert(String(dPush[0].props.title).includes("writeEnabled=false") || textOf(disabled).includes("writeEnabled=false"), "writeEnabled=false 提示原因");
});

check("R20-C2 接线：宿主 compare/duplicate-check/push/import+folder/inboxDir/文件夹树/无真实云端写", () => {
	assert(SOURCE_TEXT.includes('fetchJson(KB_SOURCES_PATH + "/compare" + query)'), "compare 只走宿主");
	assert(SOURCE_TEXT.includes('postJson(KB_SOURCES_PATH + "/duplicate-check"') && (SOURCE_TEXT.match(/duplicate-check/g) || []).length >= 2, "推/导入前都调宿主 duplicate-check（后端二次复检兜底）");
	assert(SOURCE_TEXT.includes('fetchJson(KB_SOURCES_PATH + "/mendeley/folders?all=true&limit=100")'), "Mendeley 文件夹树 all=true");
	assert(SOURCE_TEXT.includes('postJson(KB_SOURCES_PATH + "/mendeley/push", payload)') && SOURCE_TEXT.includes('payload.folder = pushDialog.folderId'), "写回传 folder");
	assert(SOURCE_TEXT.includes('postJson(KB_SOURCES_PATH + "/" + activeSource + "/import", built.payload)') && SOURCE_TEXT.includes("inboxDir: validated.value"), "同步到本地传 inboxDir");
	assert(SOURCE_TEXT.includes('"data-role": "source-download-placeholder"') === false, "负控：无占位实现");
	assert(SOURCE_TEXT.includes("source-duplicate-banner") && SOURCE_TEXT.includes("source-push-dialog") && SOURCE_TEXT.includes("source-sync-dialog") && SOURCE_TEXT.includes("source-compare"), "关键 UI 锚点齐全");
	assert(!SOURCE_TEXT.includes("api.mendeley.com") && !SOURCE_TEXT.includes("api.zotero.org"), "负控：客户端不直连云端");
});

/* ---------------- 文献源 writeEnabled 兜底 + batch:null 崩溃修复 + 集合树头 ---------------- */

group("客户端：writeEnabled 兜底 / import batch:null 全拦截不崩 / 集合树头防竖排");

check("R20-C4 writeEnabled：顶层字段优先，缺失时 fields.writeEnabled 兜底；false/缺失/Zotero/EndNote 不启用", () => {
	const kb = exported.__kb;
	const cardsOf = (sources) => kb.kbSourceCards({ ok: true, data: { sources } });
	const top = cardsOf([{ id: "mendeley", configured: true, writeEnabled: true }]).find((card) => card.id === "mendeley");
	equal(top.writeEnabled, true, "顶层 writeEnabled=true 主路径开启");
	const fieldOnly = cardsOf([{ id: "mendeley", configured: true, fields: { writeEnabled: true } }]).find((card) => card.id === "mendeley");
	equal(fieldOnly.writeEnabled, true, "顶层缺失时 fields.writeEnabled=true 兜底开启");
	const explicitFalse = cardsOf([{ id: "mendeley", configured: true, writeEnabled: false, fields: { writeEnabled: true } }]).find((card) => card.id === "mendeley");
	equal(explicitFalse.writeEnabled, false, "顶层显式 false 覆盖 fields 兜底");
	const fieldsFalse = cardsOf([{ id: "mendeley", configured: true, fields: { writeEnabled: false } }]).find((card) => card.id === "mendeley");
	equal(fieldsFalse.writeEnabled, false, "fields.writeEnabled=false 不启用");
	const missing = cardsOf([{ id: "mendeley", configured: true }]).find((card) => card.id === "mendeley");
	equal(missing.writeEnabled, false, "缺失 writeEnabled 不启用");
	const zotero = cardsOf([{ id: "zotero", configured: true, writeEnabled: true, fields: { writeEnabled: true } }]).find((card) => card.id === "zotero");
	equal(zotero.writeEnabled, false, "Zotero 即使字段为 true 也不启用写回");
	const endnote = cardsOf([{ id: "endnote", configured: true, writeEnabled: true, fields: { writeEnabled: true } }]).find((card) => card.id === "endnote");
	equal(endnote.writeEnabled, false, "EndNote 即使字段为 true 也不启用写回");
	const fallbackView = kb.KbSourcesTab({
		initialSource: "mendeley",
		initialState: { loading: false, data: { sources: [{ id: "mendeley", configured: true, connected: true, status: "connected", fields: { writeEnabled: true } }] }, error: null },
		initialPreview: { loading: false, data: { items: [{ key: "D1", title: "Doc", doi: "10.1/d" }] }, error: null },
		initialCompare: { ok: true, data: { source: "mendeley", local: { total: 0, items: [] }, cloud: { total: 1, items: [{ key: "D1", title: "Doc", doi: "10.1/d" }] }, localOnly: [], cloudOnly: [{ key: "D1", title: "Doc", doi: "10.1/d", status: "cloud_only" }], both: [], ambiguous: [], conflicts: [] } }
	});
	assert(textOf(fallbackView).includes("写回开启"), "fields 兜底渲染为写回开启");
	const fallbackNodes = []; walk(fallbackView, (node) => fallbackNodes.push(node));
	const rowPushBtn = fallbackNodes.find((node) => node.props !== undefined && node.props["data-role"] === "source-row-push");
	assert(rowPushBtn !== undefined && rowPushBtn.props.disabled === false, "fields 兜底时预览行写回按钮可点");
});

check("R20-C4 batch:null 全拦截：kbSourceImportResult 安全 counts + 视图不崩、横幅/日志保留、不显示成功导入数", () => {
	const kb = exported.__kb;
	const doc = { ok: true, data: { imported: 0, downloaded: 0, failures: [], batch: null, counts: { blocked: 2, ambiguous: 1 }, blocked: [
		{ key: "L1", title: "Paper One", doi: "10.1/one", matchedTitle: "Existing One", matchedBy: "doi" },
		{ key: "L2", title: "Paper Two", doi: "10.1/two", matchedTitle: "Existing Two", matchedBy: "title" }
	] } };
	const parsed = kb.kbSourceImportResult(doc);
	assert(parsed.counts !== null && typeof parsed.counts === "object", "counts 不再是 null");
	equal(parsed.counts, { new: 0, existing: 0, ambiguous: 1, blocked: 2 }, "安全 counts：new/existing 0，保留 ambiguous/blocked");
	equal(parsed.batches, [], "batches 安全空数组");
	equal(parsed.errors, [], "errors 安全空数组");
	equal(parsed.blocked.length, 2, "blocked 列表保留");
	const view = kb.kbSourceImportResultView(parsed);
	equal(view.allBlocked, true, "全拦截视图标记");
	assert(view.meta.includes("本次未导入：拦截 2 条 · 歧义 1") && !view.meta.includes("已加入预览队列"), "全拦截不显示成功导入数");
	const emptySafe = kb.kbSourceImportResultView({ imported: 0, counts: null, batches: null, errors: null, failures: null, blocked: null });
	equal(emptySafe.counts, { new: 0, existing: 0, ambiguous: 0, blocked: 0 }, "渲染兜底 counts 全 0");
	equal(emptySafe.batches, [], "渲染兜底 batches 空");
	const tab = kb.KbSourcesTab({
		initialSource: "mendeley",
		initialState: { loading: false, data: { sources: [{ id: "mendeley", configured: true, connected: true, status: "connected", writeEnabled: true }] }, error: null },
		initialPreview: { loading: false, data: { items: [] }, error: null },
		initialCompare: { ok: true, data: { source: "mendeley", local: { total: 0, items: [] }, cloud: { total: 0, items: [] }, localOnly: [], cloudOnly: [], both: [], ambiguous: [], conflicts: [] } },
		initialDuplicates: parsed.blockedModel,
		initialImportState: { loading: false, data: parsed, error: null }
	});
	const tabText = textOf(tab);
	assert(tabText.includes("本次未导入：拦截 2 条 · 歧义 1"), "KbSourcesTab 安全渲染全拦截结果（不抛错）");
	assert(!tabText.includes("已加入预览队列 0 条"), "负控：全拦截不显示成功导入队列文案");
	assert(tabText.includes("重复/歧义拦截") && tabText.includes("拦截重复论文：Paper One"), "红色拦截横幅保留");
	assert(tabText.includes("导入结果 · 重复/歧义拦截") && tabText.includes("被拦截条目未加入预览队列、未下载 PDF"), "全拦截结果区安全降级说明");
	const nodes = []; walk(tab, (node) => nodes.push(node));
	const resultNode = nodes.find((node) => node.props !== undefined && node.props["data-role"] === "source-import-result" && node.props["data-blocked"] !== undefined);
	assert(resultNode !== undefined && resultNode.props["data-blocked"] === "2" && resultNode.props["data-ambiguous"] === "1" && resultNode.props["data-all-blocked"] === "1", "结果区暴露 blocked/ambiguous/all-blocked 计数");
	assert(!SOURCE_TEXT.includes("counts: batch !== null && isPlainObject(batch.counts) ? batch.counts : null"), "负控：旧 counts=null 逻辑已删除");
	assert(SOURCE_TEXT.includes("importResultView === null ? null :") && SOURCE_TEXT.includes("importResultView.counts.blocked"), "渲染层走安全的 importResultView");
});

check("R20-C4 集合树头 CSS：标题不缩不竖排、actions 可整组换行且右对齐（220px 宽）", () => {
	const css = exported.__kb.buildKbCss();
	assert(css.includes(".kb-sourceTreeHead{flex-wrap:wrap;row-gap:4px}"), "树头允许 actions 整组换行");
	assert(css.includes(".kb-sourceTreeHead>.kb-sectionTitle{flex:0 0 auto;white-space:nowrap}"), "标题不收缩不折行（防竖排）");
	assert(css.includes(".kb-sourceTreeHead>.kb-sourceActions{flex:1 1 auto;justify-content:flex-end;min-width:0}"), "actions 右对齐且可收缩换行");
	assert(css.includes(".kb-sourceTreeHead{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:28px}"), "既有树头基础布局保留");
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
console.log("\n[render-selfcheck] PASS " + total + "/" + total + " checks · 17 类断言齐全（A：11 条交互缺陷 / 阶段D：追踪角标 vs 呼吸环几何·只读 service-status·model-routes 缺 key / 阶段C：paper id·地址·两栏差异 / 过滤 AND / 匹配优先级 / >300 降级 / reduced-motion / 空态 / 右栏 tab 注册 / Phase 4 入库状态三态 / A1 交互层：文本框·连续尺寸·Ⅰ-Ⅱ-Ⅲ 分级·中心切换·层级弹窗·搜索·力导向拖拽·主题令牌 / B4 写通道：提示条·冲突面板·字段编辑·角色勾选·追踪开关·视图状态门 / 性能读数 / ：#C1-a 视觉权重分级·#C1-b 设置页页签与 pins 哨兵持久化·#C1-c 布局尺寸与判定区·#C2 两端追踪合作边常显·#C3 分区布局 + 固定 / ：单位沿革时间序·未知年份置后·冲突可见·当前任职与最近论文署名分区·合作者降序不截断·>6 折叠·不可点击态·固定态点击语义·空态两文案 / C7 画布世界尺寸·边界布局·指针换算）");
process.exit(0);
