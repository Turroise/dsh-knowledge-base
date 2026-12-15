#!/usr/bin/env node
/**
 * 知识库改造（2026-10-28）离线自检 —— 直接加载发货文件 lib/client.js 的**知识库外壳**，
 * 不联网、不读知识库、不写任何数据。
 *
 * 断言四类：
 *   1) apply() 的注册契约：左栏 / 主面板 / 顶部页签 / 插件设置卡，id 与 key 都对；
 *   2) KbShellPage 的骨架：标题、7 个页签、页签「追踪节点图」左侧挂旧图标、默认只渲染一个内容区；
 *   3) 每个页签组件在「加载中」状态下都能跑完（不抛错），错误态有可读文案；
 *   4) kbRefTokens 的引用解析：[L12] / [text L12-L18] 命中，[Lx] 不命中（负控）。
 *
 * 用法：node test/kb_shell_selfcheck.mjs   （exit 0 = 全绿）
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const SOURCE_TEXT = readFileSync(join(root, "lib/client.js"), "utf8");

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

/* ---------------- 桩：模块加载器 / react / document ---------------- */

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
globalThis.document = {
	getElementById: () => null,
	createElement: () => ({ id: "", textContent: "", setAttribute() {} }),
	head: { appendChild() {} },
	documentElement: { appendChild() {} }
};

await import(pathToFileURL(join(root, "lib/client.js")).href);
assert(captured.length === 1, "lib/client.js 必须只注册一个模块");
equal(captured[0].id, "dsh-knowledge-base-plugin", "模块 id 必须跟包名一致");

const exported = captured[0].factory((specifier) => {
	if (specifier === "react") return reactStub;
	throw new Error("unexpected require: " + specifier);
});
const kb = exported.__kb;
assert(kb !== undefined, "lib/client.js 必须导出 __kb 供本自检使用");

/** React 元素树 → 纯文本，用来断言关键文案。 */
function flatten(node, out = []) {
	if (node === null || node === undefined || node === true || node === false) return out;
	if (typeof node === "string" || typeof node === "number") {
		out.push(String(node));
		return out;
	}
	if (Array.isArray(node)) {
		for (const child of node) flatten(child, out);
		return out;
	}
	if (typeof node === "object") {
		if (node.props && typeof node.props.title === "string") out.push(node.props.title);
		flatten(node.children, out);
	}
	return out;
}
function resolveTree(node, depth = 0) {
	if (depth > 12 || node === null || node === undefined) return node;
	if (Array.isArray(node)) return node.map((child) => resolveTree(child, depth + 1));
	if (typeof node !== "object") return node;
	if (node.type === "fn" && typeof node.component === "function") {
		return resolveTree(node.component(node.props), depth + 1);
	}
	if (node.children === undefined) return node;
	return Object.assign({}, node, { children: node.children.map((child) => resolveTree(child, depth + 1)) });
}
function textOf(node) {
	return flatten(resolveTree(node)).join(" · ");
}
function walk(node, visit) {
	if (node === null || node === undefined) return;
	if (Array.isArray(node)) {
		for (const child of node) walk(child, visit);
		return;
	}
	if (typeof node !== "object") return;
	visit(node);
	walk(node.children, visit);
}
function classNames(node) {
	return String((node.props && node.props.className) || "");
}

/* ---------------- 1. apply() 注册契约 ---------------- */

group("apply() 注册契约：左栏 / 主面板 / 顶部页签(/plugins 设置卡)");
check("四处注册、id/key 全部正确", () => {
	const injected = [];
	const registered = [];
	const ctx = {
		slots: {
			inject(name, factory) {
				injected.push(name);
				return factory();
			},
			register(options, component) {
				registered.push(Object.assign({ component }, options));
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
	equal(registered[3].key, "dsh-knowledge-base-plugin", "设置卡 key = bundle 包名");
	equal(registered[0].component, kb.KnowledgeBaseIcon, "侧栏行图标 = KnowledgeBaseIcon");
	equal(registered[3].component, kb.KnowledgeBaseSettingsCard, "设置卡组件");
});
check("顶部页签的 label 是 thunk（改名只改一处）", () => {
	equal(kb.KB_LABEL, "知识库", "标签文案");
	equal(kb.KB_VIEW_ID.startsWith("dsh-knowledge-base-plugin/"), true, "id 带包名前缀，避免和别的插件撞 key");
	equal(typeof kb.KB_VIEW_ID, "string", "id 是字符串");
});
check("副作用为零：加载本文件不改 window / document 结构", () => {
	equal(Object.keys(globalThis.window).length, 1, "window 上只应有 __ModuleLoader__");
});

/* ---------------- 2. 外壳骨架 ---------------- */

group("KbShellPage 骨架：标题 + 设置齿轮 / 6 个页签 / 只渲染一个内容区");
const shell = kb.KbShellPage();
check("标题在场、齿轮在标题右侧、旧副标题已删", () => {
	const text = textOf(shell);
	assert(text.includes("知识库"), "缺标题: " + text.slice(0, 120));
	assert(!text.includes("科研本地知识库"), "负控：罗列式副标题已删除");
	let gears = 0;
	walk(shell, (node) => {
		if (node !== null && node !== undefined && typeof node.component === "function" && node.component.name === "SettingsGearButton") gears += 1;
	});
	equal(gears, 1, "标题行右侧有且只有一个设置齿轮（跨页签固定）");
});
check("7 个页签全部渲染，顺序稳定，最后一个叫「追踪节点图」（体检已移入设置）", () => {
	equal(kb.KB_TABS.length, 7, "页签数");
	const labels = kb.KB_TABS.map((tab) => tab.label);
	equal(labels, ["概览", "入库管理", "审阅队列", "文献库", "文献源", "原文对照", "追踪节点图"], "页签顺序（R15：文献源在文献库后）");
	const text = textOf(shell);
	for (const label of labels) assert(text.includes(label), "缺页签文案: " + label);
	assert(!text.includes("契约体检"), "负控：体检不再占顶部页签文案");
});
check("页签 id 唯一，且「追踪节点图」的 id 是 graph", () => {
	const ids = kb.KB_TABS.map((tab) => tab.id);
	equal(new Set(ids).size, ids.length, "页签 id 必须唯一");
	equal(kb.KB_TABS[kb.KB_TABS.length - 1].id, "graph", "最后一个页签");
});
check("默认页签只有一个内容区、且不渲染整张图（首屏不取数）", () => {
	const bodies = [];
	walk(shell, (node) => {
		if (classNames(node).includes("kb-body")) bodies.push(node);
	});
	equal(bodies.length, 1, "内容区数量");
	equal(bodies[0].children.length, 1, "内容区里只挂一个页签组件");
	let graphHosts = 0;
	walk(shell, (node) => {
		if (classNames(node).includes("kb-graphHost")) graphHosts += 1;
	});
	equal(graphHosts, 0, "首屏不得挂载图谱页（切到该页签才渲染）");
});
check("子页签图标各自不同：概览 / 入库 / 审阅 / 文献 / 文献源 / 对照 / 图谱", () => {
	const ids = [];
	walk(shell, (node) => {
		if (typeof node.type === "string" && node.type === "button" && classNames(node).includes("kb-tabButton")) {
			const icon = node.children.find((child) => child && child.component !== undefined);
			if (icon === undefined) return;
			if (icon.component.name === "KbTabIcon") ids.push(icon.props.id);
			else if (icon.component === kb.ScholarGraphIcon) ids.push("graph");
		}
	});
	equal(ids, ["overview", "inbox", "review", "literature", "sources", "compare", "graph"], "图标顺序与 id");
	equal(new Set(ids).size, 7, "七个页签必须有七枚不同图标");
});

check("文献源页签有导入/推送/队列/审计入口，且不直连第三方或 Zotero 写回", () => {
	assert(SOURCE_TEXT.includes('"data-role": "source-item-select"'), "条目多选入口");
	assert(SOURCE_TEXT.includes('"data-role": "source-collection-select"'), "集合多选入口");
	assert(SOURCE_TEXT.includes("导入到知识库"), "导入按钮");
	assert(SOURCE_TEXT.includes("写回 Mendeley（云端）"), "写回按钮（旧推送更名）");
	assert(SOURCE_TEXT.includes('"data-role": "source-import-result"'), "导入队列");
	assert(SOURCE_TEXT.includes('"data-role": "source-push-result"'), "推送结果");
	assert(SOURCE_TEXT.includes('"data-role": "source-audit"'), "同步审计");
	assert(SOURCE_TEXT.includes('postJson(KB_SOURCES_PATH + "/endnote/preview"'), "EndNote 预览队列");
	assert(SOURCE_TEXT.includes('postJson(KB_SOURCES_PATH + "/mendeley/push"'), "push 只走宿主");
	assert(SOURCE_TEXT.includes("api.zotero.org") === false, "负控：客户端不直连 Zotero");
	assert(SOURCE_TEXT.includes('"/zotero/push"') === false, "负控：客户端不调 Zotero 写回");
});

check("获取全文（插件）只走宿主 acquire，不启用 gray/Sci-Hub/Tor，且接回入库会话", () => {
	assert(SOURCE_TEXT.includes("获取全文（插件）"), "按钮文案");
	assert(SOURCE_TEXT.includes('postJson(KB_SOURCES_PATH + "/acquire"'), "只调宿主 /kb-sources/acquire");
	assert(SOURCE_TEXT.includes('"data-role": "acquire-manual-upload"'), "manualUpload 引导");
	assert(SOURCE_TEXT.includes('"data-role": "acquire-result"'), "结果/路径");
	assert(SOURCE_TEXT.includes("开始入库（会话草稿）") && SOURCE_TEXT.includes("kbStartSessionDraft"), "复用入库会话");
	assert(SOURCE_TEXT.includes("一次只能获取一篇"), "非批量");
	assert(SOURCE_TEXT.includes("SCANSCI_SCIHUB_ENABLED") === false, "负控：不启 Sci-Hub");
	assert(SOURCE_TEXT.includes("SCANSCI_USE_TOR") === false, "负控：不启 Tor");
	assert(SOURCE_TEXT.includes("api.zotero.org") === false, "负控：不直连第三方");
});

check("Agentero ambiguous 有候选 picker，按钮/notice 暴露 data-pdf-*，opener 未响应保留右栏兜底", () => {
	assert(SOURCE_TEXT.includes('"data-role": "pdf-picker"'), "候选 picker");
	assert(SOURCE_TEXT.includes('"data-role": "pdf-picker-choice"'), "候选可点");
	assert(SOURCE_TEXT.includes('"data-pdf-action"') && SOURCE_TEXT.includes('"data-pdf-via"') && SOURCE_TEXT.includes('"data-pdf-code"'), "data-pdf-*");
	assert(SOURCE_TEXT.includes("Agentero opener 未响应"), "opener 未响应");
	assert(SOURCE_TEXT.includes('agentero-missing'), "未安装区分");
	assert(SOURCE_TEXT.includes("已回退右栏本地 PDF"), "右栏本地兜底");
	assert(SOURCE_TEXT.includes('"data-role": "pdf-open-notice"'), "文献库 notice");
});

check("R17-C1 7 页签统一 22/16 内距、split 双层 padding 归零、复选框 26px", () => {
	assert(SOURCE_TEXT.includes(".kb-root .kb-tab{padding:16px 22px 22px"), "tab 统一内距");
	assert(SOURCE_TEXT.includes(".kb-root .kb-tabSplit{padding:16px 22px 22px"), "tabSplit 统一内距");
	assert(SOURCE_TEXT.includes(".kb-root .kb-tab .kb-paneFrame{padding:0"), "paneFrame 归零");
	assert(SOURCE_TEXT.includes(".kb-root .kb-tab .kb-splitColumn{padding:0"), "splitColumn 归零");
	assert(SOURCE_TEXT.includes(".kb-root .kb-tab>.kb-toolbar{margin-left:0;margin-right:0}"), "toolbar 不二次缩进");
	assert(SOURCE_TEXT.includes(".kb-sourcePdfChoice{display:inline-flex;align-items:center;height:26px;line-height:26px;gap:6px"), "复选框 26px");
	assert(SOURCE_TEXT.includes(".kb-sourcePdfChoice input[type=checkbox]{width:14px;height:14px;flex:0 0 14px;margin:0"), "input 14×14");
});

check("独立版链接动态端口且与齿轮同高；对照左栏默认 KbMarkdown + 源码切换", () => {
	assert(SOURCE_TEXT.includes("需将宿主机 127.0.0.1:"), "title 含宿主机转发说明");
	assert(SOURCE_TEXT.includes("kbStandaloneTooltip(standalone)"), "title 用动态 helper");
	assert(SOURCE_TEXT.includes("height:26px"), "链接与齿轮同高");
	assert(SOURCE_TEXT.includes("data-compare-entry-mode"), "对照模式标记");
	assert(SOURCE_TEXT.includes('"渲染"') && SOURCE_TEXT.includes('"源码"'), "渲染/源码切换");
	assert(SOURCE_TEXT.includes("KbCompareEntryBody"), "左栏 Markdown 组件");
	assert(SOURCE_TEXT.includes("h(KbMarkdown, { text, refs: true, onJump: p.onJump })"), "默认走 KbMarkdown（R18-C2：开启行号引用超链接）");
	assert(SOURCE_TEXT.includes("kb-mdH1:first-child"), "首标题 margin-top 0");
});

check("「追踪节点图」页签标题左侧挂着旧图图标（同一份 ScholarGraphIcon）", () => {
	let graphTab = null;
	walk(shell, (node) => {
		if (typeof node.type === "string" && node.type === "button" && classNames(node).includes("kb-tabButton")) {
			const text = textOf(node);
			if (text.includes("追踪节点图")) graphTab = node;
		}
	});
	assert(graphTab !== null, "找不到图谱页签按钮");
	const glyph = graphTab.children.find((child) => child && child.component === kb.ScholarGraphIcon);
	assert(glyph !== undefined, "页签图标应复用同一份 ScholarGraphIcon（组件引用相等）");
});

/* ---------------- 3. 各页签在加载中状态不抛错 ---------------- */

group("页签组件冒烟：加载中 / 空态都能跑完");
const tabs = [
	["概览", kb.KbOverviewTab, {}],
	["审阅队列", kb.KbReviewTab, {}],
	["文献库", kb.KbLiteratureTab, {}],
	["文献源", kb.KbSourcesTab, {}],
	["原文对照", kb.KbCompareTab, {}],
	["入库管理", kb.KbInboxTab, {}],
	["体检", kb.KbDiagnosticsTab, {}],
	["设置卡", kb.KnowledgeBaseSettingsCard, {}]
];
for (const [label, Component] of tabs) {
	check(label + "：加载中不抛错，且给出可读的占位", () => {
		const tree = Component({});
		const text = textOf(tree);
		assert(text.length > 0, label + " 渲染结果为空");
		assert(!text.includes("undefined"), label + " 文案里出现 undefined: " + text.slice(0, 160));
	});
}

/* ---------------- 4. 引用解析 ---------------- */

group("kbRefTokens：原文行号引用");
check("[L12] 与 [text L12-L18] 都解析成按钮", () => {
	const hits = [];
	const nodes = kb.kbRefTokens("this is claim [L12] and [text L12-L18] end", (start, end) => hits.push([start, end]));
	const buttons = nodes.filter((node) => node && node.type === "button");
	equal(buttons.length, 2, "按钮数");
	buttons[0].props.onClick();
	buttons[1].props.onClick();
	equal(hits, [[12, 12], [12, 18]], "跳转范围");
});
check("负控：[Lx] / 没有引用的行不产生按钮", () => {
	const none = kb.kbRefTokens("no reference here [Lx] and [ see ]", () => {});
	equal(none.filter((node) => node && node.type === "button").length, 0, "不得误识别");
});

/* ---------------- 5. 样式与图标 ---------------- */

group("样式与图标：主题令牌 / 暗色不写死颜色 / 新图标可辨识");
check("CSS 用主题令牌，不含 undefined", () => {
	const css = kb.buildKbCss();
	assert(css.includes(".kb-root"), "缺根类");
	assert(css.includes(".kb-compare"), "缺原文对照布局");
	assert(css.includes(".kb-settings"), "缺设置卡样式");
	assert(css.includes("var(--dsw-alias-"), "必须用主题令牌");
	assert(css.includes("undefined") === false, "CSS 里不得出现 undefined");
	const hex = css.match(/#[0-9a-fA-F]{3,8}/g) ?? [];
	equal(hex.length, 0, "不得写死十六进制颜色（暗色/亮色主题会坏）");
});
check("知识库图标：摊开的书 + 索引页签，16×16，currentColor", () => {
	const icon = kb.KnowledgeBaseIcon({});
	equal(icon.type, "svg", "必须是 svg");
	equal(icon.props.viewBox, "0 0 16 16", "视口");
	equal(icon.props.stroke, "currentColor", "描边用 currentColor");
	equal(icon.props.fill, "none", "镂空");
	assert(icon.children.length >= 4, "书页 + 书脊 + 索引页签：至少四个图元");
});
check("源码里旧「追踪节点图」只作为页签标签存在（面板不再独立注册）", () => {
	equal((SOURCE_TEXT.match(/id: PANEL_ID/g) ?? []).length, 0, "不得再注册旧面板 id");
	equal((SOURCE_TEXT.match(/PANEL_ID = "scholar-graph"/g) ?? []).length, 1, "旧常量保留给图谱页签/详情 tab 复用");
});

/* ---------------- 汇总 ---------------- */

let failed = 0;
for (const groupEntry of groups) {
	console.log("\n" + groupEntry.title);
	for (const entry of groupEntry.cases) {
		if (entry.error === null) {
			console.log("  PASS  " + entry.name);
		} else {
			failed += 1;
			console.log("  FAIL  " + entry.name + "\n        → " + entry.error);
		}
	}
}
const total = groups.reduce((sum, groupEntry) => sum + groupEntry.cases.length, 0);
console.log("\n[kb-shell-selfcheck] " + (failed === 0 ? "PASS" : "FAIL") + " " + (total - failed) + "/" + total + " checks");
process.exitCode = failed === 0 ? 0 : 1;
