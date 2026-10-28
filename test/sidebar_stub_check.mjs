#!/usr/bin/env node
/**
 * better-sidebar 桩检查。
 *
 * 用**假 ctx** 驱动发货文件 lib/client.js 的**真实注册代码**（桩模块加载器 + 桩 react，
 * 与 test/render_selfcheck.mjs 同一手法），断言三件事：
 *   1) R1 契约：注册 id / title / order / single / component 类型正确，且不写 bottomOnly
 *      （写了就只进插件自己的底部，不成为宿主原生右栏的标签类型）；
 *   2) 降级：better-sidebar 缺席（回调不触发 / 服务对象缺失 / 缺 registerTab）都不抛、不注册；
 *   3) R2：PDF 按钮的禁用态四种理由 + 可打开态，以及 openTab 收到的精确 seed
 *      （type 取自 dsh-better-sidebar@0.28.1 src/client/builtins/tabs.tsx:76，不是猜的）。
 *
 * 不联网、不读知识库、不写任何数据。用法：node test/sidebar_stub_check.mjs（exit 0 = 全绿）
 */
import { readFileSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const SOURCE_TEXT = readFileSync(join(root, "lib", "client.js"), "utf8");

/* ---------------- 桩加载器（与 render_selfcheck 同构，保持独立） ---------------- */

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
		children: children.flat(Infinity).filter((child) => child !== null && child !== undefined)
	}),
	Fragment: "Fragment",
	useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
	useEffect: () => {},
	useMemo: (factory) => factory(),
	useCallback: (fn) => fn,
	useRef: (value) => ({ current: value })
};
await import(pathToFileURL(join(root, "lib/client.js")).href);
assert(captured.length === 1, "lib/client.js 必须只注册一个模块");
assert(captured[0].id === "dsh-knowledge-base-plugin", "模块 id 必须稳定：" + captured[0].id);
const exported = captured[0].factory((specifier) => {
	if (specifier === "react") return reactStub;
	throw new Error("unexpected require: " + specifier);
});
const core = exported.__internals;
assert(core !== undefined && core !== null, "lib/client.js 必须暴露 __internals");

function walkTree(node, visit) {
	if (node === null || node === undefined || node === true || node === false) return;
	if (Array.isArray(node)) { for (const child of node) walkTree(child, visit); return; }
	if (typeof node === "string") { visit({ text: node, props: {} }); return; }
	if (typeof node !== "object") return;
	visit(node);
	for (const child of node.children ?? []) walkTree(child, visit);
}
function walkFind(tree, component) {
	let hit = null;
	walkTree(tree, (node) => { if (hit === null && node.component === component) hit = node; });
	return hit;
}
function textsOf(tree) {
	const parts = [];
	walkTree(tree, (node) => { if (typeof node.text === "string") parts.push(node.text); });
	return parts;
}

/* ---------------- 断言与计数 ---------------- */

let pass = 0;
const failures = [];
function assert(condition, message) {
	if (!condition) throw new Error(message);
}
function equal(actual, expected, label) {
	const same = Object.is(actual, expected) || JSON.stringify(actual) === JSON.stringify(expected);
	assert(same, label + "：expected " + JSON.stringify(expected) + "，got " + JSON.stringify(actual));
}
function check(name, fn) {
	try {
		fn();
		pass += 1;
		console.log("  PASS  " + name);
	} catch (error) {
		failures.push(name + " :: " + (error instanceof Error ? error.message : String(error)));
		console.log("  FAIL  " + name + "\n        → " + (error instanceof Error ? error.message : String(error)));
	}
}

/* ---------------- 假 ctx：模拟 cordis 的 inject(deps, callback) 三种形态 ---------------- */

const KB_ROOT = core.KB_ROOT_FALLBACK;
const PDF_ENTRY = { kind: "pdf", path: "10_literature/pdf/demo2024_fixture.pdf", citekey: "demo2024_fixture" };

/**
 * service:"ok"   依赖就绪、服务齐备
 * service:"absent" 依赖就绪但 betterSidebar 缺席（降级形态）
 * service:"broken" 服务对象在但不带 registerTab（畸形实现）
 * callback:false   依赖永不就绪（cordis 在服务缺席时的真实形态）
 */
function driveApplyFor(mod, options) {
	const opts = options === null || options === undefined ? {} : options;
	const state = { tabs: [], slots: [], deps: [], opened: [], thrown: null };
	const slots = {
		inject(name, factory) { state.slots.push(name); return factory(); },
		register() { return { dispose() {} }; }
	};
	const effect = (fn) => { fn(); return { dispose() {} }; };
	const ctx = {
		slots,
		effect,
		inject(list, callback) {
			const names = Array.isArray(list) ? list : [list];
			for (const name of names) state.deps.push(name);
			if (opts.callback === false) return undefined;
			/* 右栏服务也一并在场：本脚本要单独验证 better-sidebar 的缺席形态，别的依赖不能先掉。 */
			const native = {
				slots,
				effect,
				sidebarRightTabs: { register() { return { dispose() {} }; } },
				sidebarRight: { mounted: { getSnapshot: () => ({}) }, openTab() {} }
			};
			if (opts.service === "ok" || opts.service === undefined) {
				native.betterSidebar = {
					registerTab(descriptor) { state.tabs.push(descriptor); return { dispose() {} }; },
					openTab(seed) { state.opened.push(seed); }
				};
			} else if (opts.service === "broken") {
				native.betterSidebar = { openTab() {} };
			}
			return callback(native);
		}
	};
	try {
		mod.apply(ctx);
	} catch (error) {
		state.thrown = error instanceof Error ? error.message : String(error);
	}
	return state;
}

const driveApply = (options) => driveApplyFor(exported, options);

/* ---------------- 1. R1 注册契约 ---------------- */

check("R1 注册：id/title/order/single/component 精确，且不写 bottomOnly", () => {
	const run = driveApply({ service: "ok" });
	equal(run.thrown, null, "apply 不得抛");
	equal(run.deps, ["sidebarRight", "sidebarRightTabs", "betterSidebar"], "ctx.inject 的依赖顺序");
	equal(run.tabs.length, 1, "只注册一个 better-sidebar tab 类型");
	const def = run.tabs[0];
	equal(def.id, "ui-scholar-graph:details", "tab id（规范 §1 指定字面值）");
	// 改写原因：右栏 tab 从「当前选中节点的详情」升级为**整张追踪节点图**，
	// 规范 §C3-1 明确要求标题改中文「追踪节点图」（= 面板名 PANEL_LABEL），不再是英文 "Scholar Graph"。
	equal(def.title, "追踪节点图", "tab title（C3-1：中文「追踪节点图」）");
	equal(SOURCE_TEXT.includes("const DETAIL_TAB_TITLE = PANEL_LABEL;"), true, "标题直接复用面板名常量（不另起一套文案，改面板名即同步）");
	equal(typeof def.icon, "function", "TabDescriptor.icon 是 (size)=>ReactNode 的函数形式（better-sidebar 0.28.2 service.ts:168）");
	equal(def.icon(16).component, core.VIEWS.ScholarGraphIcon, "tab 图标 = 左侧栏入口那一个 ScholarGraphIcon（同一份 SVG 源，不另画）");
	equal(def.order, 120, "order");
	equal(def.single, true, "single=true（同一 tab 只开一个）");
	equal(typeof def.component, "function", "component 必须是函数式组件");
	equal(typeof def.description, "string", "description 必须是字符串");
	equal("bottomOnly" in def, false, "不得写 bottomOnly：写了就进不了宿主原生右栏类型");
	equal("createTab" in def, false, "不得写 createTab：写了才有「返回 null 拒绝打开」的语义");
	equal(exported.inject, ["slots"], "betterSidebar 不得进 exports.inject（否则缺席即 boot 失败）");
});

check("R1b 右栏 tab 承载整张图：可见时挂 ScholarGraphPage(compact)、不可见时不取数", () => {
	const run = driveApply({ service: "ok" });
	const def = run.tabs[0];
	const hidden = def.component({ visible: false });
	equal(hidden.props["data-visible"], "0", "未激活时给隐藏占位（data-visible=0）");
	assert(walkFind(hidden, core.VIEWS.ScholarGraphPage) === null, "未激活时不得挂整张图（否则后台一直取数渲染）");
	const hint = textsOf(hidden).join("");
	assert(hint.includes(core.DETAIL_TAB_TITLE), "占位里写明页签名：" + hint);
	assert(hint.includes(core.DETAIL_TAB_HIDDEN_HINT), "占位里写明为什么空：" + hint);
	const shown = def.component({ visible: true });
	equal(shown.props["data-visible"], "1", "激活后 data-visible=1");
	const page = walkFind(shown, core.VIEWS.ScholarGraphPage);
	assert(page !== null, "激活后必须挂整张图（同一个 ScholarGraphPage 组件，不是第二份渲染逻辑）");
	equal(page.props.compact, true, "右栏实例走 compact：不重复标题行/统计/路径/服务卡");
	equal(page.props.openResource, core.graphTabOpenFile, "右栏实例的「打开文件」= graphTabOpenFile（继续在会话右栏开）");
	const noSession = def.component({ visible: true, scope: {} });
	equal(walkFind(noSession, core.VIEWS.ScholarGraphPage).props.sessionId, null, "没有 sessionId 也要能渲染（不硬依赖）");
});

/* ---------------- 2. 降级：服务缺失一律静默 ---------------- */

check("降级：依赖永不就绪（callback 不触发）⇒ 不抛、不注册", () => {
	const run = driveApply({ callback: false });
	equal(run.thrown, null, "apply 不得抛");
	equal(run.tabs.length, 0, "不得注册");
});

check("降级：依赖就绪但 betterSidebar 缺席 ⇒ 不抛、不注册、句柄为空", () => {
	const run = driveApply({ service: "absent" });
	equal(run.thrown, null, "apply 不得抛");
	equal(run.tabs.length, 0, "不得注册");
	equal(core.betterSidebarMounted(), false, "服务句柄必须为空");
});

check("降级：服务对象缺 registerTab（畸形实现）⇒ 不抛、不注册", () => {
	const run = driveApply({ service: "broken" });
	equal(run.thrown, null, "apply 不得抛");
	equal(run.tabs.length, 0, "不得注册");
	equal(core.betterSidebarMounted(), false, "句柄必须为空");
});

/* ---------------- 3. R2：PDF 按钮与 openTab ---------------- */

check("type 出处：PDF_TAB_TYPE 与源码常量一致，来源行号留档", () => {
	equal(core.PDF_TAB_TYPE, "editor", "PDF_TAB_TYPE");
	assert(core.PDF_TAB_TYPE_SOURCE.includes("tabs.tsx:76"), "来源必须写到行号：" + core.PDF_TAB_TYPE_SOURCE);
	assert(SOURCE_TEXT.includes('const PDF_TAB_TYPE = "editor";'), "源码里必须是同一个字面值（防漂移）");
	assert(SOURCE_TEXT.includes('const PDF_TAB_TYPE_SOURCE = "dsh-better-sidebar@0.28.1 src/client/builtins/tabs.tsx:76";'), "来源字符串必须在源码里");
});

check("可打开态：按钮 data-open=1，点击后 openTab 收到 {type:'editor', path, title} 精确对象", () => {
	const run = driveApply({ service: "ok" });
	const model = core.pdfOpenModel({ kbEntries: [PDF_ENTRY], kbRoot: null, status: null, hasService: core.betterSidebarMounted() });
	equal(model.ok, true, "model.ok");
	equal(model.absPath, KB_ROOT + "/" + PDF_ENTRY.path, "absPath 来自 kbPathModel");
	const tree = core.VIEWS.PdfSidebarButton({ model });
	const button = tree.children[0];
	equal(button.props.disabled, false, "可打开时不得 disabled");
	equal(button.props["data-open"], "1", "data-open");
	button.props.onClick();
	equal(run.opened.length, 1, "openTab 必须被调用一次");
	equal(run.opened[0], { type: "editor", path: model.absPath, title: PDF_ENTRY.citekey }, "seed 精确对象");
});

check("禁用态①：服务缺席 ⇒ disabled + 可见文案 + 保留可复制路径", () => {
	driveApply({ service: "absent" });
	const model = core.pdfOpenModel({ kbEntries: [PDF_ENTRY], kbRoot: null, status: null, hasService: core.betterSidebarMounted() });
	equal(model.code, "no-service", "code");
	const tree = core.VIEWS.PdfSidebarButton({ model });
	const button = tree.children[0];
	equal(button.props.disabled, true, "必须 disabled");
	equal(button.props["data-open"], "0", "置灰标记");
	assert(button.props.title.includes("better-sidebar"), "tooltip 要说明原因：" + button.props.title);
	assert(tree.children[1].children.join("").includes(core.BETTER_SIDEBAR_MISSING_HINT), "页面上要有一行可读说明");
	equal(core.openPdfInSidebar(model).seed, null, "没有服务时不得构造 seed");
});

check("禁用态②：没有 PDF 条目 ⇒ disabled + 文案说明先入库", () => {
	const model = core.pdfOpenModel({ kbEntries: [], kbRoot: null, status: null, hasService: true });
	equal(model.code, "no-pdf-entry", "code");
	const button = core.VIEWS.PdfSidebarButton({ model }).children[0];
	equal(button.props.disabled, true, "必须 disabled");
	assert(button.props.title.includes("没有 PDF"), "可读原因：" + button.props.title);
});

check("禁用态③：越界路径（不在知识库根下）⇒ disabled，且绝不把该路径交给宿主", () => {
	const model = core.pdfOpenModel({ kbEntries: [{ kind: "pdf", path: "/tmp/guessed.pdf" }], kbRoot: null, status: null, hasService: true });
	equal(model.code, "outside-kb", "code");
	const button = core.VIEWS.PdfSidebarButton({ model }).children[0];
	equal(button.props.disabled, true, "必须 disabled");
	assert(button.props.title.includes("不在知识库内"), "可读原因：" + button.props.title);
	equal(core.openPdfInSidebar(model).ok, false, "越界一律打不开");
});

check("禁用态④：记录里有 PDF 但磁盘缺失 ⇒ disabled + 文案说明缺失", () => {
	const model = core.pdfOpenModel({ kbEntries: [PDF_ENTRY], kbRoot: null, status: { kb_root: KB_ROOT, artifacts: { pdf: { present: false, path: PDF_ENTRY.path } } }, hasService: true });
	equal(model.code, "missing-file", "code");
	const button = core.VIEWS.PdfSidebarButton({ model }).children[0];
	equal(button.props.disabled, true, "必须 disabled");
	assert(button.props.title.includes("缺失"), "可读原因：" + button.props.title);
});

/* ---------------- 4. 变异负控：把实现改坏，上面的断言必须变红 ---------------- */

/** 把发货源码改一处 → 加载变异副本 → 用同一套假 ctx 驱动。真文件绝不改动。 */
async function mutantOf(tag, from, to) {
	assert(SOURCE_TEXT.includes(from), "变异锚点必须存在：" + from.slice(0, 60));
	const next = SOURCE_TEXT.split(from).join(to);
	assert(next !== SOURCE_TEXT, "变异必须真的改了字节");
	const dir = await mkdtemp(join(tmpdir(), "kb-fixture-ctl-" + tag + "-"));
	const file = join(dir, "client.js");
	await writeFile(file, next, "utf8");
	const box = [];
	const previous = globalThis.window;
	globalThis.window = { __ModuleLoader__: { load(registration) { box.push(registration); } } };
	await import(pathToFileURL(file).href);
	globalThis.window = previous;
	assert(box.length === 1, "变异副本必须注册一个模块");
	return box[0].factory((specifier) => {
		if (specifier === "react") return reactStub;
		throw new Error("unexpected require: " + specifier);
	});
}

await check("负控 A：删掉 applyDetailTab(ctx) 调用 ⇒ 「注册了 tab」断言必须变红", async () => {
	const mutant = await mutantOf("a", "\t\t\tapplyDetailTab(ctx);\n", "");
	const coreMutant = mutant.__internals;
	const run = driveApplyFor(mutant, { service: "ok" });
	equal(run.thrown, null, "变异副本仍应能 boot（只是不注册）");
	equal(run.tabs.length, 0, "变异后必须一个都不注册 ⇒ 上面「只注册一个」的断言会红");
	equal(coreMutant.betterSidebarMounted(), false, "变异后句柄为空 ⇒ 「服务在场」断言也会红");
});

await check("负控 B：把 PDF_TAB_TYPE 改成猜的 'file' ⇒ type 与精确 seed 断言必须变红", async () => {
	const mutant = await mutantOf("b", 'const PDF_TAB_TYPE = "editor";', 'const PDF_TAB_TYPE = "file";');
	const coreMutant = mutant.__internals;
	driveApplyFor(mutant, { service: "ok" });
	const model = coreMutant.pdfOpenModel({ kbEntries: [PDF_ENTRY], kbRoot: null, status: null, hasService: true });
	equal(model.type, "file", "变异副本的 type 变成猜的值");
	assert(model.type !== "editor", "与发货文件的 'editor' 不同 ⇒ type 断言红");
	equal(coreMutant.pdfOpenInSidebar(model).seed.type, "file", "openTab 会用猜的 type ⇒ 精确 seed 断言红");
});

await check("负控 C：openTab 的 path 改成猜的拼接 ⇒ 「path = kbPathModel.absPath」断言必须变红", async () => {
	const mutant = await mutantOf("c", "const seed = { type: typeof m.type === \"string\" && m.type !== \"\" ? m.type : PDF_TAB_TYPE, path: m.absPath, title: m.title };", "const seed = { type: typeof m.type === \"string\" && m.type !== \"\" ? m.type : PDF_TAB_TYPE, path: \"/tmp/\" + m.title, title: m.title };");
	const coreMutant = mutant.__internals;
	driveApplyFor(mutant, { service: "ok" });
	const model = coreMutant.pdfOpenModel({ kbEntries: [PDF_ENTRY], kbRoot: null, status: null, hasService: true });
	const result = coreMutant.openPdfInSidebar(model);
	equal(result.ok, true, "变异副本仍会「打开成功」——这正是猜路径的危险之处");
	assert(result.seed.path !== model.absPath, "seed.path 偏离 absPath ⇒ 精确断言红");
	assert(result.seed.path.startsWith("/tmp/"), "变异后的 path 是猜的：" + result.seed.path);
});

await check("负控 D：把 tab 标题改回英文 'Scholar Graph' ⇒ C3-1 的中文断言必须变红", async () => {
	const mutant = await mutantOf("d", "const DETAIL_TAB_TITLE = PANEL_LABEL;", 'const DETAIL_TAB_TITLE = "Scholar Graph";');
	const run = driveApplyFor(mutant, { service: "ok" });
	equal(run.tabs.length, 1, "变异副本仍注册一个 tab");
	assert(run.tabs[0].title !== "追踪节点图", "标题回到英文 ⇒ 「tab title = 追踪节点图」断言红，实测：" + run.tabs[0].title);
});

await check("负控 E：把右栏 tab 的 icon 去掉 ⇒ 「icon 是函数」与「图标同一份 SVG」断言必须变红", async () => {
	const mutant = await mutantOf("e", "\t\t\t\t\ticon: (size) => h(ScholarGraphIcon, { size })", "\t\t\t\t\tplaceholderIcon: true");
	const run = driveApplyFor(mutant, { service: "ok" });
	equal(run.tabs.length, 1, "变异副本仍注册一个 tab");
	assert(typeof run.tabs[0].icon !== "function", "icon 不再函数 ⇒ 两条图标断言红（实测 " + typeof run.tabs[0].icon + "）");
});

/* ---------------- 报数 ---------------- */

const total = pass + failures.length;
if (failures.length > 0) {
	console.log("\n[sidebar-stub-check] FAIL " + failures.length + "/" + total + " checks");
	for (const item of failures) console.log("  - " + item);
	process.exit(1);
}
console.log("\n[sidebar-stub-check] PASS " + total + "/" + total + " checks");
process.exit(0);
