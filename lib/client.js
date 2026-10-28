window.__ModuleLoader__.load({
	id: "dsh-knowledge-base-plugin",
	/** The module body materialises lazily inside this factory. */
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;

		const React = require("react");
		const h = React.createElement;

		const PANEL_ID = "scholar-graph";
		const PANEL_LABEL = "追踪节点图";
		const PANEL_ORDER = 30;
		/**
		 * 2b-1c：原生右侧栏 tab。id 同时是 keyed 槽位 sidebar.right.pane.tab 的 cell
		 * key —— 二者必须相等，而占用已存在的 key 会**静默替换**别的插件的 occupant，
		 * 所以 id 带包名前缀，不写成裸的 "scholar-graph"。
		 */
		const RIGHTBAR_ID = "dsh-knowledge-base-plugin/rightbar";
		const RIGHTBAR_KIND = "scholargraph";
		const RIGHTBAR_TITLE = PANEL_LABEL;
		/** Services of client-ui-sidebar-right; both are soft (see applyRightbar). */
		const RIGHTBAR_DEPS = Object.freeze(["sidebarRight", "sidebarRightTabs"]);
		const RIGHTBAR_UNMOUNTED_HINT = "右侧栏未挂载：先在会话里展开右侧栏，再点「刷新」";
		/* ---- better-sidebar 原生右栏 tab + PDF 走右栏「文件」打开 ----
		   R1：软接线 ctx.inject(["betterSidebar"]) 注册一个原生右栏 tab 类型（不写 bottomOnly，
		   这样它同时成为宿主原生右栏的标签类型）。
		   C3-1（第四轮 C）：该 tab 的正文从「节点详情」升级为**整张追踪节点图** —— 复用
		   ScholarGraphPage 同一个实现（compact 模式），与主面板共享同一个 graphStore
		   （数据 + 视图语义），不复制第二份渲染、也不做第二份真源。
		   R2：论文详情里的 PDF 用 openTab({ type: 'editor', path }) —— 'editor' 是 better-sidebar
		   唯一把 path 翻成 dsh-resource://file/ 地址交给宿主的 tab 类型（见 PDF_TAB_TYPE_SOURCE）。 */
		const DETAIL_TAB_ID = "ui-scholar-graph:details";
		/** C3-1：右栏标题改中文「追踪节点图」，与左侧栏入口、面板标题同一条 PANEL_LABEL。 */
		const DETAIL_TAB_TITLE = PANEL_LABEL;
		const DETAIL_TAB_DESCRIPTION = "整张追踪节点图（与主面板同一份数据源与视图状态）";
		const DETAIL_TAB_ORDER = 120;
		/** Only service we need from dsh-better-sidebar; soft, never a hard dependency. */
		const DETAIL_TAB_DEPS = Object.freeze(["betterSidebar"]);
		/**
		 * File tab type of dsh-better-sidebar. Its openTab branch is the only one that turns
		 * seed.path into a dsh-resource://file/ address and hands it to the HOST, whose own
		 * tab registry then claims the PDF (ui-sidebar-documentpreview). Read, not guessed:
		 * dsh-better-sidebar@0.28.1 src/client/builtins/tabs.tsx:76 -> id: 'editor'.
		 */
		const PDF_TAB_TYPE = "editor";
		const PDF_TAB_TYPE_SOURCE = "dsh-better-sidebar@0.28.1 src/client/builtins/tabs.tsx:76";
		const PDF_BUTTON_LABEL = "在右栏打开 PDF";
		/** C3-1：PDF tab 的兜底标题（原来借用 DETAIL_TAB_TITLE，那个值现在是中文「追踪节点图」）。 */
		const PDF_TITLE_FALLBACK = "追踪节点图 · 文件";
		const BETTER_SIDEBAR_MISSING_HINT = "better-sidebar 未安装或未启用：按钮置灰，可复制路径到知识库打开";
		const BETTER_SIDEBAR_HIDDEN_HINT = "未检测到 dsh-better-sidebar：右栏 tab 已静默降级（图内详情不受影响）";
		/* C3-1：右栏是整张图，不再有「点一个节点才显示」的空态 ⇒ 原 DETAIL_TAB_EMPTY_HINT 已随该空态删除。 */
		const DETAIL_TAB_HIDDEN_HINT = "右栏「追踪节点图」页签未激活：切到该标签页时才取数渲染";
		/** Live betterSidebar service, set only while the soft injection holds (see applyDetailTab). */
		let betterSidebarService = null;
		const API_PREFIX = "/api/scholar-graph";
		const STYLE_ID = "dsh-scholar-graph-style";
		const JOURNAL_PREVIEW_ROWS = 50;

		/* ---- canvas geometry (logical space; pan/zoom are applied on top) ---- */
		const CANVAS_WIDTH = 1000;
		const CANVAS_HEIGHT = 700;
		const CANVAS_PADDING = 64;
		const MIN_ZOOM = 0.3;
		const MAX_ZOOM = 4;
		const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
		const NODE_TYPES = ["paper", "author", "institution"];
		const TYPE_LABEL = { paper: "论文", author: "作者", institution: "机构", unknown: "未知类型" };
		const NODE_RADIUS = { paper: 9, author: 7.5, institution: 7, unknown: 6 };
		const TYPE_ORBIT = { paper: 0.62, author: 0.4, institution: 0.22 };
		const RING_GAP = 4;
		const DETAIL_EDGE_LIMIT = 12;

		/**
		 * 需求 3（期刊呼吸环）的三个硬参数只在这里定义一次：CSS 关键帧、环宽、降级阈值
		 * 全部由它推导（见 buildCss()），改参数不需要在别处同步。
		 */
		const BREATH_RING = Object.freeze({
			OPACITY_LOW: 0.35,
			OPACITY_HIGH: 0.85,
			PERIOD_MS: 2400,
			RING_WIDTH_MIN: 2,
			RING_WIDTH_MAX: 3,
			MAX_ANIMATED: 300
		});

		const RING_STROKE_WIDTH = (BREATH_RING.RING_WIDTH_MIN + BREATH_RING.RING_WIDTH_MAX) / 2;

		/**
		 * 需求 D2（）：追踪角标与呼吸环互不遮蔽 —— 几何只在这里定义一次。
		 * SVG 的 y 轴向下，所以 135° 落在左下象限；pin 点在 -45°（右上），
		 * 两者角度差恒为 180°，径向又分处环内/环外（见 trackBadgeClearance），几何上不可能重叠。
		 */
		const TRACK_BADGE = Object.freeze({ RADIUS: 2.4, ANGLE_DEG: 135 });
		const PIN_DOT = Object.freeze({ RADIUS: 2.2, RATIO: 0.72, ANGLE_DEG: -45 });
		const CENTER_RING_GAP = 12;
		const CENTER_RING_WIDTH = 1.6;

		/**
		 *  B 常量：分栏比例（#12）、边强度配色（#10）、期刊状态/检索（#7）、浮窗页签（#13）。
		 * 颜色一律给主题令牌，不写 hex —— 自检有「CSS 无硬编码色值」的负控。
		 */
		const SPLIT_MIN = 0.2;
		const SPLIT_MAX = 0.85;
		const SPLIT_DEFAULT = 0.68;
		const SPLIT_HANDLE_PX = 8;
		const EDGE_SCORE_COOL = "var(--dsw-alias-state-business-primary)";
		const EDGE_SCORE_WARM = "var(--dsw-alias-state-warn-primary)";
		const EDGE_WIDTH_SAMPLES = Object.freeze([0.15, 0.5, 0.9]);
		const JOURNAL_STATUS_OPTIONS = Object.freeze(["active", "needs_review", "retired"]);
		const JOURNAL_STATUS_LABEL = Object.freeze({ active: "active", needs_review: "needs_review", retired: "retired" });
		const JOURNAL_SEARCH_MIN_CHARS = 2;
		const JOURNAL_CANDIDATE_LIMIT = 20;
		const INFO_TABS = Object.freeze([
			{ id: "nodes", label: "节点" },
			{ id: "edges", label: "边" },
			{ id: "journals", label: "高亮期刊" }
		]);

		/* ===================== pure model (unit-tested) ===================== */

		function isPlainObject(value) {
			return value !== null && typeof value === "object" && !Array.isArray(value);
		}

		function pick(object, path) {
			let cursor = object;
			for (const key of path.split(".")) {
				if (cursor === null || typeof cursor !== "object") return undefined;
				cursor = cursor[key];
				if (cursor === undefined) return undefined;
			}
			return cursor;
		}

		/** First non-empty value among dotted paths; null when every candidate is absent. */
		function firstValue(object, paths) {
			for (const path of paths) {
				const value = pick(object, path);
				if (value === undefined || value === null) continue;
				if (typeof value === "string" && value.trim().length === 0) continue;
				if (Array.isArray(value) && value.length === 0) continue;
				return value;
			}
			return null;
		}

		function asText(value) {
			if (typeof value === "string") {
				const trimmed = value.trim();
				return trimmed.length > 0 ? trimmed : null;
			}
			if (typeof value === "number" && Number.isFinite(value)) return String(value);
			if (Array.isArray(value)) {
				const parts = value.map(asText).filter((entry) => entry !== null);
				return parts.length > 0 ? parts.join(", ") : null;
			}
			return null;
		}

		function asYear(value) {
			if (typeof value === "number" && Number.isFinite(value)) {
				const year = Math.trunc(value);
				return year >= 1000 && year <= 3000 ? year : null;
			}
			const text = asText(value);
			if (text === null) return null;
			const match = /^(\d{4})/.exec(text);
			return match === null ? null : Number(match[1]);
		}

		function asList(value) {
			if (Array.isArray(value)) return value.map(asText).filter((entry) => entry !== null);
			const text = asText(value);
			if (text === null) return [];
			// Journal names contain commas, so only ';' and '|' separate list items.
			return text.split(/[;|]/).map((entry) => entry.trim()).filter((entry) => entry.length > 0);
		}

		function asNumber(value) {
			if (typeof value === "number" && Number.isFinite(value)) return value;
			if (typeof value === "string" && value.trim().length > 0) {
				const parsed = Number(value);
				if (Number.isFinite(parsed)) return parsed;
			}
			return null;
		}

		/** Requirement 2: a missing value renders as 未知 — never as 0 / false / "undefined". */
		function fmtUnknown(value) {
			if (value === null || value === undefined) return "未知";
			if (typeof value === "number") return Number.isFinite(value) ? String(value) : "未知";
			if (typeof value === "boolean") return value ? "是" : "否";
			const text = asText(value);
			return text === null ? "未知" : text;
		}

		/* ---- journal identity ---- */

		function issnKey(value) {
			const text = asText(value);
			if (text === null) return null;
			const compact = text.replace(/[^0-9Xx]/g, "").toUpperCase();
			return compact.length === 8 ? compact : null;
		}

		function normalizeJournalName(value) {
			const text = asText(value);
			if (text === null) return null;
			let normalized = text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
			normalized = normalized.replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
			normalized = normalized.replace(/^the\s+/, "");
			return normalized.length > 0 ? normalized : null;
		}

		/**
		 * Alias-tier variants of a journal name: parentheses dropped, "&"/"and" unified,
		 * common ISO abbreviations expanded. The strict name itself is NOT included here —
		 * exact name matching is the title tier, alias only covers these rewrites.
		 */
		function nameVariants(value) {
			const raw = asText(value);
			if (raw === null) return [];
			const out = new Set();
			const add = (text) => {
				const normalized = normalizeJournalName(text);
				if (normalized !== null) out.add(normalized);
			};
			add(raw);
			add(raw.replace(/\([^)]*\)/g, " "));
			add(raw.replace(/\s*\([^)]*\)\s*$/, ""));
			add(raw.replace(/\bJ\.?(?=\s)/gi, "Journal"));
			add(raw.replace(/\bProc\.?(?=\s)/gi, "Proceedings"));
			add(raw.replace(/\bBiol\.?(?=\s)/gi, "Biological"));
			add(raw.replace(/\bSci\.?(?=\s)/gi, "Sciences"));
			return Array.from(out);
		}

		/** Only status=active rows are a highlight baseline; needs_review / retired are ignored. */
		function buildJournalIndex(rows) {
			const active = [];
			const byIssn = new Map();
			const byName = new Map();
			const byAlias = new Map();
			for (const row of Array.isArray(rows) ? rows : []) {
				if (!isPlainObject(row)) continue;
				if (asText(row.status) !== "active") continue;
				const name = asText(row.journal_name);
				if (name === null) continue;
				const entry = {
					journal_name: name,
					issn_l: asText(row.issn_l),
					tier: asText(row.tier),
					family: asText(row.family),
					line: typeof row.line === "number" ? row.line : null
				};
				active.push(entry);
				const key = issnKey(entry.issn_l);
				if (key !== null && !byIssn.has(key)) byIssn.set(key, entry);
				const normalized = normalizeJournalName(name);
				if (normalized !== null && !byName.has(normalized)) byName.set(normalized, entry);
				for (const variant of nameVariants(name)) {
					if (variant !== normalized && !byAlias.has(variant)) byAlias.set(variant, entry);
				}
				for (const alias of asList(row.aliases)) {
					const normalizedAlias = normalizeJournalName(alias);
					if (normalizedAlias !== null && !byAlias.has(normalizedAlias) && !byName.has(normalizedAlias)) {
						byAlias.set(normalizedAlias, entry);
					}
				}
			}
			return {
				active,
				byIssn,
				byName,
				byAlias,
				counts: { active: active.length, issn: byIssn.size, name: byName.size, alias: byAlias.size }
			};
		}

		const MATCH_REASON_LABEL = {
			issn: "ISSN 精确匹配",
			title: "刊名精确匹配",
			alias: "别名匹配"
		};

		function matchJournal(node, index) {
			const miss = { hit: false, reason: null, matched: null, journal: null };
			if (!index || !node) return miss;
			for (const key of node.issnKeys) {
				const entry = index.byIssn.get(key);
				if (entry !== undefined) return { hit: true, reason: "issn", matched: key, journal: entry };
			}
			const normalized = normalizeJournalName(node.journal);
			if (normalized !== null) {
				const entry = index.byName.get(normalized);
				if (entry !== undefined) return { hit: true, reason: "title", matched: normalized, journal: entry };
			}
			// Alias tier also covers rewrites of the node's own journal name
			// ("Nature (London)" -> "nature"): the row's exact name is the title tier,
			// anything that only matches after a variant rewrite is an alias match.
			for (const variant of nameVariants(node.journal)) {
				if (variant === normalized) continue;
				const entry = index.byName.get(variant) ?? index.byAlias.get(variant);
				if (entry !== undefined) return { hit: true, reason: "alias", matched: variant, journal: entry };
			}
			for (const alias of node.journalAliases) {
				const normalizedAlias = normalizeJournalName(alias);
				if (normalizedAlias === null) continue;
				const entry = index.byName.get(normalizedAlias) ?? index.byAlias.get(normalizedAlias);
				if (entry !== undefined) return { hit: true, reason: "alias", matched: normalizedAlias, journal: entry };
			}
			if (normalized !== null) {
				const entry = index.byAlias.get(normalized);
				if (entry !== undefined) return { hit: true, reason: "alias", matched: normalized, journal: entry };
			}
			return miss;
		}

		/* ---- node / edge normalisation ---- */

		function normalizeTracking(raw) {
			const direct = pick(raw, "tracking.enabled");
			if (typeof direct === "boolean") return direct;
			const flagged = raw.tracked;
			if (typeof flagged === "boolean") return flagged;
			const state = asText(pick(raw, "tracking.status"));
			if (state === "tracked" || state === "enabled" || state === "active") return true;
			if (state === "untracked" || state === "disabled" || state === "paused") return false;
			return null; // unknown: not evidence of tracking
		}

		function normalizeNode(raw) {
			const source = isPlainObject(raw) ? raw : {};
			const type = asText(source.type) ?? "unknown";
			const id = asText(source.id) ?? asText(source.label) ?? "unknown";
			const ids = isPlainObject(source.ids) ? source.ids : {};
			const node = {
				id,
				type,
				label: asText(source.label) ?? id,
				needsReview: source.needs_review === true,
				identityStatus: asText(source.identity_status),
				degree: asNumber(source.degree),
				sourceMd: asText(source.source_md),
				title: null,
				name: null,
				year: null,
				journal: null,
				issnKeys: [],
				journalAliases: [],
				links: {},
				roles: [],
				tracking: normalizeTracking(source),
				journalMatch: null
			};

			node.name = asText(firstValue(source, ["name", "author_name", "institution_name"]));
			node.title = asText(firstValue(source, ["title", "paper_title"]));
			if (type === "paper" && node.title === null) node.title = asText(source.label);
			if ((type === "author" || type === "institution") && node.name === null) node.name = asText(source.label);
			node.year = asYear(firstValue(source, ["year", "pub_year", "published_year", "publication_year"]));
			node.journal = asText(firstValue(source, ["journal", "journal_name", "venue", "container_title", "ids.journal"]));

			const issnCandidates = [
				pick(source, "issn"),
				pick(source, "issn_l"),
				pick(source, "journal_issn"),
				pick(source, "venue.issn"),
				pick(ids, "issn"),
				pick(ids, "issn_l")
			];
			const keys = new Set();
			for (const candidate of issnCandidates) {
				for (const entry of Array.isArray(candidate) ? candidate : [candidate]) {
					const key = issnKey(entry);
					if (key !== null) keys.add(key);
				}
			}
			node.issnKeys = Array.from(keys).sort();

			const aliasList = new Set();
			for (const candidate of asList(firstValue(source, ["journal_aliases", "venue_aliases", "aliases"]))) aliasList.add(candidate);
			node.journalAliases = Array.from(aliasList);

			const linkIds = {
				doi: asText(firstValue(source, ["doi", "ids.doi", "external_ids.doi"])),
				pmid: asText(firstValue(source, ["pmid", "ids.pmid", "external_ids.pmid"])),
				pmcid: asText(firstValue(source, ["pmcid", "ids.pmcid", "external_ids.pmcid"])),
				arxiv: asText(firstValue(source, ["arxiv", "arxiv_id", "ids.arxiv", "external_ids.arxiv"])),
				orcid: asText(firstValue(source, ["orcid", "ids.orcid", "external_ids.orcid"])),
				ror: asText(firstValue(source, ["ror", "ror_id", "ids.ror", "external_ids.ror"])),
				openalex: asText(firstValue(source, ["openalex_id", "ids.openalex", "external_ids.openalex"]))
			};
			node.links = linkIds;

			node.roles = asList(firstValue(source, ["roles", "author_roles", "roles_declared"]));

			/*  A0 投影新增字段：文本框与层级过滤要用，缺一律 null / [] */
			node.keywords = asList(firstValue(source, ["keywords", "keyword", "topics"]));
			node.topics = asList(firstValue(source, ["topics"]));
			node.abstractShort = asText(firstValue(source, ["abstract_short", "abstract"]));
			node.isPreprint = typeof source.is_preprint === "boolean" ? source.is_preprint : null;
			node.issnSource = asText(source.issn_source);
			const affiliationsRaw = Array.isArray(source.affiliations) ? source.affiliations.filter(isPlainObject) : [];
			node.affiliations = affiliationsRaw;
			const currentRaw = isPlainObject(source.affiliation_current) ? source.affiliation_current : null;
			const latestRaw = affiliationsRaw.filter((row) => row.is_latest === true);
			node.affiliationCurrent = currentRaw ?? (latestRaw.length > 0 ? latestRaw[0] : null);
			node.kbEntries = Array.isArray(source.kb_entries) ? source.kb_entries.filter(isPlainObject) : [];
			node.kbCitekey = asText(source.kb_citekey);
			node.roleSet = isPlainObject(source.role_set) ? source.role_set : null;
			node.country = asText(source.country);
		/* C2-7：未入库 / 无 PDF 节点的「公开渠道信息」要显示作者数；没有明确字段就数 authors 数组。 */
		node.authorCount = asNumber(firstValue(source, ["author_count", "authors_count", "n_authors"]))
			?? (Array.isArray(source.authors) && source.authors.length > 0 ? source.authors.length : null);
			return node;
		}

		function normalizeEdge(raw) {
			const source = isPlainObject(raw) ? raw : {};
			const score = asNumber(source.score);
			return {
				id: asText(source.id) ?? asText(source.from) + "->" + asText(source.to),
				type: asText(source.type) ?? "unknown",
				from: asText(source.from),
				to: asText(source.to),
				klass: asText(source.class),
				score,
				override: source.override === true,
				evidence: asText(firstValue(source, ["evidence", "evidence_note", "note", "reason"])),
				grade: asText(firstValue(source, ["grade", "edge_grade"])),
				subscores: isPlainObject(source.subscores) ? source.subscores : null,
				evidenceRef: asList(firstValue(source, ["evidence_ref", "source_records"])),
				evidenceLevel: asText(firstValue(source, ["evidence_level", "evidenceLevel"])),
				role: asText(source.role),
				formulaVersion: asText(firstValue(source, ["formula_version", "formula"])),
				missingFields: asList(firstValue(source, ["missing_fields"]))
			};
		}

		function formatNode(raw, index) {
			const node = normalizeNode(raw);
			node.journalMatch = type_allows_journal(node) ? matchJournal(node, index) : { hit: false, reason: null, matched: null, journal: null };
			return node;
		}

		function type_allows_journal(node) {
			return node.type === "paper";
		}

		/* ---- filtering (requirement 4: three conditions AND-ed) ---- */

		function applyFilters(input) {
			const nodes = Array.isArray(input && input.nodes) ? input.nodes : [];
			const edges = Array.isArray(input && input.edges) ? input.edges : [];
			const filters = isPlainObject(input && input.filters) ? input.filters : {};
			const typeFilter = Array.isArray(filters.types) ? new Set(filters.types) : null;
			const highlightOnly = filters.highlightOnly === true;
			const trackedOnly = filters.trackedOnly === true;

			const visible = [];
			const visibleIds = new Set();
			const byType = {};
			for (const node of nodes) {
				if (typeFilter !== null && !typeFilter.has(node.type)) continue;
				if (highlightOnly && !(node.journalMatch && node.journalMatch.hit === true)) continue;
				if (trackedOnly && node.tracking !== true) continue;
				visible.push(node);
				visibleIds.add(node.id);
				byType[node.type] = (byType[node.type] ?? 0) + 1;
			}
			visible.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
			const keptEdges = edges.filter((edge) => visibleIds.has(edge.from) && visibleIds.has(edge.to));
			return {
				nodes: visible,
				edges: keptEdges,
				counts: {
					nodes: { shown: visible.length, total: nodes.length },
					edges: { shown: keptEdges.length, total: edges.length },
					byType,
					highlightShown: visible.filter((node) => node.journalMatch && node.journalMatch.hit === true).length
				}
			};
		}

		/* ---- layout ---- */

		function clamp(value, low, high) {
			return Math.min(high, Math.max(low, value));
		}

		/** Deterministic golden-angle orbit per node type; no RNG, so two calls agree. */
		function computeLayout(nodes, options) {
			const settings = isPlainObject(options) ? options : {};
			const width = asNumber(settings.width) ?? CANVAS_WIDTH;
			const height = asNumber(settings.height) ?? CANVAS_HEIGHT;
			const padding = asNumber(settings.padding) ?? CANVAS_PADDING;
			const centerX = width / 2;
			const centerY = height / 2;
			const span = Math.max(0, Math.min(width, height) / 2 - padding);
			const groups = new Map();
			for (const node of Array.isArray(nodes) ? nodes : []) {
				if (!groups.has(node.type)) groups.set(node.type, []);
				groups.get(node.type).push(node);
			}
			const order = NODE_TYPES.concat(Array.from(groups.keys()).filter((type) => !NODE_TYPES.includes(type)).sort());
			const positions = new Map();
			order.forEach((type, ringIndex) => {
				const list = groups.get(type);
				if (list === undefined) return;
				list.sort((left, right) => {
					const degreeDelta = (right.degree ?? 0) - (left.degree ?? 0);
					if (degreeDelta !== 0) return degreeDelta;
					return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
				});
				const orbit = TYPE_ORBIT[type] ?? Math.max(0.14, 0.62 - ringIndex * 0.14);
				const radius = span * orbit;
				const count = list.length;
				list.forEach((node, index) => {
					const angle = index * GOLDEN_ANGLE + ringIndex * 0.7;
					const spread = Math.sqrt((index + 0.5) / count);
					positions.set(node.id, {
						x: centerX + radius * spread * Math.cos(angle),
						y: centerY + radius * spread * Math.sin(angle)
					});
				});
			});
			return positions;
		}

		/** Transform that fits a position map into the logical canvas: screen = translate(x,y) then scale. */
		function fitTransform(positions, options) {
			const settings = isPlainObject(options) ? options : {};
			const width = asNumber(settings.width) ?? CANVAS_WIDTH;
			const height = asNumber(settings.height) ?? CANVAS_HEIGHT;
			const padding = asNumber(settings.padding) ?? CANVAS_PADDING;
			const points = positions instanceof Map ? Array.from(positions.values()) : Array.isArray(positions) ? positions : [];
			if (points.length === 0) return { scale: 1, x: 0, y: 0 };
			let minX = Infinity;
			let minY = Infinity;
			let maxX = -Infinity;
			let maxY = -Infinity;
			for (const point of points) {
				if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
				minX = Math.min(minX, point.x);
				minY = Math.min(minY, point.y);
				maxX = Math.max(maxX, point.x);
				maxY = Math.max(maxY, point.y);
			}
			if (!Number.isFinite(minX) || !Number.isFinite(minY)) return { scale: 1, x: 0, y: 0 };
			const boxWidth = Math.max(1, maxX - minX);
			const boxHeight = Math.max(1, maxY - minY);
			const scale = clamp(Math.min((width - padding * 2) / boxWidth, (height - padding * 2) / boxHeight), MIN_ZOOM, MAX_ZOOM);
			return {
				scale,
				x: width / 2 - scale * ((minX + maxX) / 2),
				y: height / 2 - scale * ((minY + maxY) / 2)
			};
		}

		function edgeWidth(score) {
			if (score === null || score === undefined || !Number.isFinite(score)) return 1;
			return 1 + 3.5 * clamp(score, 0, 1);
		}

		/* ---- breathing-ring state machine (requirement 3) ---- */

		function decideBreath(input) {
			const settings = isPlainObject(input) ? input : {};
			const count = Math.max(0, Math.trunc(asNumber(settings.highlightCount) ?? 0));
			const maxAnimated = Math.max(0, Math.trunc(asNumber(settings.maxAnimated) ?? BREATH_RING.MAX_ANIMATED));
			if (count === 0) return { mode: "off", reason: "no-highlight", count, animatedCount: 0 };
			if (settings.reducedMotion === true) return { mode: "static", reason: "reduced-motion", count, animatedCount: 0 };
			if (count > maxAnimated) return { mode: "static", reason: "too-many", count, animatedCount: 0 };
			return { mode: "animated", reason: "animated", count, animatedCount: count };
		}

		function breathPhase(elapsedMs) {
			const period = BREATH_RING.PERIOD_MS;
			const elapsed = Number.isFinite(elapsedMs) ? elapsedMs : 0;
			return (((elapsed % period) + period) % period) / period;
		}

		/** Cosine ease between OPACITY_LOW and OPACITY_HIGH; the CSS keyframes mirror this curve. */
		function breathOpacity(phase) {
			const normalized = ((Number.isFinite(phase) ? phase : 0) % 1 + 1) % 1;
			const eased = (1 - Math.cos(2 * Math.PI * normalized)) / 2;
			return BREATH_RING.OPACITY_LOW + (BREATH_RING.OPACITY_HIGH - BREATH_RING.OPACITY_LOW) * eased;
		}

		function breathOpacityAt(elapsedMs) {
			return breathOpacity(breathPhase(elapsedMs));
		}

		/* ---- tracking badge vs breathing ring geometry (  / D2) ---- */

		function degToRad(deg) {
			return (Number.isFinite(deg) ? deg : 0) * Math.PI / 180;
		}

		/** 极坐标 → SVG 直角坐标（y 向下，所以正角朝下）。 */
		function polarOffset(radius, angleDeg) {
			const value = Number.isFinite(radius) ? radius : 0;
			return { x: Math.cos(degToRad(angleDeg)) * value, y: Math.sin(degToRad(angleDeg)) * value };
		}

		/** 呼吸环内沿半径（环带宽 RING_STROKE_WIDTH，中心线在 radius + RING_GAP）。 */
		function breathRingInnerRadius(radius) {
			return radius + RING_GAP - RING_STROKE_WIDTH / 2;
		}

		function breathRingOuterRadius(radius) {
			return radius + RING_GAP + RING_STROKE_WIDTH / 2;
		}

		function centerRingOuterRadius(radius) {
			return radius + CENTER_RING_GAP + CENTER_RING_WIDTH / 2;
		}

		function trackBadgeOffset(radius) {
			return polarOffset(radius, TRACK_BADGE.ANGLE_DEG);
		}

		/** 角标离节点中心的距离 + 角标半径 = 角标占据的最大离心半径。 */
		function trackBadgeOuterRadius(radius) {
			return radius + TRACK_BADGE.RADIUS;
		}

		/**
		 * 角标外沿到呼吸环内沿的径向净空。恒 > 0 ⇒ 角标整个落在呼吸环内侧，
		 * 环不会被角标挤占（也不会有「为了让开而缩环」的退化）。
		 */
		function trackBadgeClearance(radius) {
			return breathRingInnerRadius(radius) - trackBadgeOuterRadius(radius);
		}

		function pinDotOffset(radius) {
			return polarOffset(radius * PIN_DOT.RATIO, PIN_DOT.ANGLE_DEG);
		}

		/** 角标与 pin 点的圆心距再减掉两者半径：> 0 即两个标记画出来不会叠在一起。 */
		function trackBadgePinGap(radius) {
			const badge = trackBadgeOffset(radius);
			const pin = pinDotOffset(radius);
			const centers = Math.hypot(badge.x - pin.x, badge.y - pin.y);
			return centers - TRACK_BADGE.RADIUS - PIN_DOT.RADIUS;
		}

		/** 角标与 pin 点的夹角（取最小夹角，恒 180°）。 */
		function trackBadgePinAngleDeg() {
			const raw = Math.abs(TRACK_BADGE.ANGLE_DEG - PIN_DOT.ANGLE_DEG) % 360;
			return raw > 180 ? 360 - raw : raw;
		}

		/* ---- empty / error state (requirement 6) ---- */

		function emptyViewModel(input) {
			const settings = isPlainObject(input) ? input : {};
			if (settings.loading === true) {
				return { kind: "loading", title: "正在读取图谱…", hint: null, retryable: false };
			}
			if (typeof settings.graphError === "string" && settings.graphError.length > 0) {
				return { kind: "error", title: "图谱读取失败", hint: settings.graphError, retryable: true };
			}
			if (!isPlainObject(settings.graph)) {
				return { kind: "error", title: "图谱没有返回内容", hint: "GET /api/scholar-graph/graph 没有返回 JSON 对象。", retryable: true };
			}
			if (settings.graph.empty === true) {
				return {
					kind: "empty",
					title: "还没有图谱快照",
					hint: "scholar_graph/data/graph.json 尚不存在。先跑 sg_cli.py sync 生成派生快照，再回到本页点「刷新」。",
					retryable: true
				};
			}
			const nodes = Array.isArray(settings.graph.nodes) ? settings.graph.nodes : [];
			if (nodes.length === 0) {
				return { kind: "empty", title: "图谱是空的", hint: "records/ 下还没有 paper / author / institution 记录。", retryable: true };
			}
			return { kind: "ready", title: null, hint: null, retryable: false };
		}

		/* ---- detail rows (requirement 2: 未知 instead of 0/false) ---- */

		/** #4：keywords / topics 行。只显示前 KEYWORD_ROW_LIMIT 个，其余折成「+N」；空列表 ⇒ 整行不出现。 */
		function keywordRowValue(list) {
			const items = [];
			for (const entry of Array.isArray(list) ? list : []) {
				const text = asText(entry);
				if (text !== null && text.length > 0 && items.indexOf(text) === -1) items.push(text);
			}
			if (items.length === 0) return null;
			const shown = items.slice(0, KEYWORD_ROW_LIMIT);
			const rest = items.length - shown.length;
			return shown.join(" · ") + (rest > 0 ? " · +" + String(rest) : "");
		}

		function detailRowsForNode(node) {
			const rows = [];
			const push = (label, value) => rows.push({ label, value: fmtUnknown(value) });
			push("节点编号", node.id);
			push("类型", TYPE_LABEL[node.type] ?? node.type);
			if (node.type === "paper") {
				push("标题", node.title);
				push("年份", node.year);
				push("期刊", node.journal);
				push("ISSN", node.issnKeys.length > 0 ? node.issnKeys.join(", ") : null);
			} else if (node.type === "author") {
				push("姓名", displayName(node.name) ?? node.name);
				push("ORCID", node.links.orcid);
				push("身份状态", node.identityStatus);
			} else if (node.type === "institution") {
				push("名称", node.name);
				push("ROR", node.links.ror);
			} else {
				push("名称", node.label);
			}
			/* #4：右侧信息栏补关键词与主题（作者与论文都吃同一份 graph.json 字段，缺就整行不出现）。 */
			const keywordText = keywordRowValue(node.keywords);
			if (keywordText !== null) push("关键词", keywordText);
			const topicText = keywordRowValue(node.topics);
			if (topicText !== null) push("主题", topicText);
			push("DOI", node.links.doi);
			push("PMID", node.links.pmid);
			push("PMCID", node.links.pmcid);
			push("arXiv", node.links.arxiv);
			if (node.roles.length > 0) push("角色", node.roles.join(" / "));
			push("追踪状态", node.tracking === null ? null : node.tracking ? "已追踪" : "未追踪");
			push("待复核", node.needsReview ? "是" : "否");
			push("连边数", node.degree);
			if (node.type === "paper") {
				const match = node.journalMatch;
				push("高亮期刊", match && match.hit ? match.journal.journal_name : null);
				push("命中理由", match && match.hit ? (MATCH_REASON_LABEL[match.reason] ?? match.reason) + "（" + fmtUnknown(match.matched) + "）" : null);
			}
			push("记录文件", node.sourceMd);
			return rows;
		}

		function incidentEdges(edgeList, nodeId) {
			const out = [];
			for (const edge of edgeList) {
				if (edge.from === nodeId || edge.to === nodeId) out.push(edge);
			}
			out.sort((left, right) => {
				const scoreDelta = (right.score ?? -1) - (left.score ?? -1);
				if (scoreDelta !== 0) return scoreDelta;
				return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
			});
			return out;
		}

		function describeEdge(edge, nodeIndex, nodeId, thresholds) {
			const neighborId = edge.from === nodeId ? edge.to : edge.from;
			const neighbor = nodeIndex instanceof Map ? nodeIndex.get(neighborId) : undefined;
			return {
				id: edge.id,
				type: edge.type,
				klass: edge.klass,
				score: edge.score,
				grade: edgeLevel(edge, thresholds),
				evidence: edge.evidence,
				override: edge.override,
				direction: edge.from === nodeId ? "出" : "入",
				neighborId,
				neighborLabel: neighbor ? neighbor.label : neighborId
			};
		}


		/* ====  A1：中心关联强度 / 连续尺寸 / Ⅰ-Ⅱ-Ⅲ 分层 / 力导向 / 搜索 / 文本盒 ==== */

		const LEVELS = Object.freeze(["I", "II", "III"]);
		const LEVEL_LABEL = Object.freeze({ I: "Ⅰ", II: "Ⅱ", III: "Ⅲ" });
		/** 边等级 → 可读标签；等级缺失时明确写「未分级」，不把 null/undefined 漏进文案。 */
		function edgeGradeLabel(grade) {
			return LEVELS.includes(grade) ? LEVEL_LABEL[grade] + " 级" : "未分级";
		}
		const VIEW_DEFAULTS = Object.freeze({
			nodeSize: Object.freeze({ min: 2, max: 18, gamma: 1.6 }),
			levelThresholds: Object.freeze({ I: 0.66, II: 0.33 }),
			hopDefault: 2,
			neighborhoodNodes: 300,
			neighborhoodEdges: 1500
		});
		const TRANSITION_MS = 450;
		const TEXT_FONT_MIN = 10;
		/* 视图可见下限：scoring.yaml 的 node_size.min（2px）是评分尺度下界，画到 2px 的节点等于看不见，
		   所以 nodeRadii 再抬到 4px（只影响显示，不改评分与 node_size 配置）。 */
		const MIN_VISIBLE_RADIUS = 4;
		const TEXT_FONT_MAX = 14;
		const TEXT_LINES_CENTER = 3;
		const TEXT_LINES_EDGE = 2;
		const SEARCH_LIMIT = 8;
		const MAX_FORCE_NODES = 400;
		const FORCE_LINK_DISTANCE = 120;
		const EDGE_ALPHA = Object.freeze({ I: 0.95, II: 0.6, III: 0.35, none: 0.18 });
		const NODE_STROKE = Object.freeze({ I: 2.6, II: 1.9, III: 1.2, none: 1.2 });
		/* #11：邻居层级（原「直接邻居」勾选的推广）；hop 语义 = 中心 N 跳内的节点及其之间的边。 */
		const HOP_OPTIONS = Object.freeze([1, 2, 3, 5]);
		const DEFAULT_HOP = 1;
		/* #10：中心/选中历史栈深度上限 */
		const HISTORY_LIMIT = 50;
		/* Q-G8：「查看提案」只读视图的默认条数 / 上限 / 单节点差异要点上限 */
		const PROPOSALS_LIMIT = 6;
		const PROPOSALS_LIMIT_MAX = 20;
		const PROPOSALS_DIFF_MAX = 8;
		/* #8：画布高度（与右侧信息栏等高）拖拽范围 */
		const GRAPH_HEIGHT_MIN = 420;
		const GRAPH_HEIGHT_MAX_RESERVE = 160;
		const GRAPH_VIEWPORT_FALLBACK = 900;
		/* #8：宿主视图状态键是封闭白名单（lib/index.js 的 VIEW_KEYS 没有 height），
		   所以高度与超出 0..4 的 hop 用 pins 里的保留哨兵字符串携带，读回时再剥掉。 */
		const VIEW_SENTINEL_PREFIX = "#sgv:";
		/*  #K2：高度已改真实键 graphHeight（宿主 VIEW_KEYS 与 sg_edit.py 白名单都已扩）；
		 * 这两个 height/hop 哨兵现在只用于**读回老视图**（写路径不再产生 #sgv:height）。 */
		const VIEW_SENTINEL_HEIGHT = "height";
		const VIEW_SENTINEL_HOP = "hop";
		/** 与宿主 VIEW_KEYS 同名，改一处必须同时改 sg_edit.py 的白名单。 */
		const VIEW_HEIGHT_KEY = "graphHeight";
		/* ----  #C1-c：视觉尺寸（图标略缩、点击判定区外扩、每档缩放加大） ---- */
		const NODE_ICON_SCALE = 0.88;
		const NODE_HIT_PAD = 5;
		const ZOOM_STEP = 1.4;
		/* ----  #C1-c：布局间距（斥力 / 理想边长 / 跨类型簇间距） ---- */
		const LAYOUT_SPACING = 1.05;
		const LAYOUT_LINK_FACTOR = 1.3;
		const LAYOUT_REPULSION = 0.028;
		const LAYOUT_CROSS_TYPE_BOOST = 1.3;
		const LAYOUT_CENTER_PULL = 0.016;
		/* ----  #C1-a：节点视觉权重分档（默认只把「其他作者」压暗） ---- */
		const WEIGHT_BUCKETS = Object.freeze(["paper", "role", "tracked", "institution", "other"]);
		const WEIGHT_BUCKET_LABEL = Object.freeze({
			paper: "论文",
			role: "一作 / 通讯作者",
			tracked: "已追踪作者",
			institution: "机构",
			other: "其他作者"
		});
		const WEIGHT_BUCKET_HINT = Object.freeze({
			paper: "paper 节点（卷轴图标）",
			role: "first_author / co_first_author / corresponding / co_corresponding",
			tracked: "tracking.enabled = true 的作者",
			institution: "institution 节点（柱廊图标）",
			other: "既非一作 / 通讯、也未被追踪的作者"
		});
		const WEIGHT_ROLE_VALUES = Object.freeze(["first_author", "co_first_author", "corresponding", "co_corresponding"]);
		const WEIGHT_DEFAULTS = Object.freeze({
			faded: Object.freeze({ paper: false, role: false, tracked: false, institution: false, other: true }),
			opacity: 0.35
		});
		const WEIGHT_OPACITY_MIN = 0.15;
		const WEIGHT_OPACITY_MAX = 0.6;
		const WEIGHT_OPACITY_STEP = 0.05;
		/* C2-5（第四轮 F2 裁决）：旧常量 WEIGHT_ALPHA_FLOOR（0.85 地板）整条链路已删除 ——
		   新语义：已追踪 / 一作 / 通讯 / 共同一作 / 共同通讯 的节点 alpha **恒为 1**（完全不透明），
		   既不受「节点透明度」滑杆影响，也不被分档压低；其余档位一律取滑杆值（下限 0）。
		   nodeOpacity 的默认值与 0.15..0.6 的滑杆范围只是「其他档位」的默认淡出程度，不再是任何地板。 */
		const WEIGHT_SENTINEL_KEY = "weights";
		/* ----  #C3：局部视图分区（论文 / 作者 / 机构各一栏） ---- */
		const PARTITION_BANDS = Object.freeze([
			Object.freeze({ key: "paper", label: "论文" }),
			Object.freeze({ key: "author", label: "作者" }),
			Object.freeze({ key: "institution", label: "机构" })
		]);

		/* ---- 节点图显示设置（透明度 / 尺寸 / Miscellaneous）----
			   六项键名与默认值沿用宿主 DISPLAY_SETTINGS（lib/index.js，本轮标 deprecated 但保留）；
			   权威链路已改为 view.json 的 pins 哨兵 #sgv:display（P1 撤掉插件页设置卡），localStorage 不是真源。 */
		const DISPLAY_NS = "ui-scholar-graph";
		const DISPLAY_KEYS = Object.freeze(["nodeOpacity", "edgeOpacity", "iconSize", "edgeWidthScale", "nodeGap", "bandGap"]);
		const DISPLAY_DEFAULTS = Object.freeze({
			nodeOpacity: 0.35,
			edgeOpacity: 0.25,
			iconSize: 1,
			edgeWidthScale: 1,
			nodeGap: 1,
			bandGap: 1
		});
		const DISPLAY_RANGE = Object.freeze({
			/* 透明度下限从 0.05 调到 0（= 完全不可见，且不参与命中判定）。 */
			nodeOpacity: Object.freeze([0, 1, 0.05]),
			edgeOpacity: Object.freeze([0, 1, 0.05]),
			iconSize: Object.freeze([0.6, 2, 0.05]),
			edgeWidthScale: Object.freeze([0.5, 3, 0.1]),
			nodeGap: Object.freeze([0.5, 3, 0.1]),
			bandGap: Object.freeze([1, 4, 0.1])
		});
		const DISPLAY_LABEL = Object.freeze({
			nodeOpacity: "节点透明度",
			edgeOpacity: "边透明度",
			iconSize: "节点图标大小",
			edgeWidthScale: "边粗细系数",
			nodeGap: "节点间距",
			bandGap: "不相关簇间距"
		});
		const DISPLAY_HINT = Object.freeze({
			nodeOpacity: "「显示全部」时被淡化的节点有多淡（已追踪 / 一作 / 通讯恒为不透明，不跟这条滑杆）；被淡化的节点其边同比例变淡。",
			edgeOpacity: "所有边的整体不透明度，再乘各强度等级的基数。",
			iconSize: "图标半径倍率；点击判定区不缩小，仍比图标大一圈。",
			edgeWidthScale: "边宽倍率（只改粗细，不改强度配色）。",
			nodeGap: "力导向的理想边长倍率：越大整图越松。",
			bandGap: "跨类型（论文 / 作者 / 机构）斥力倍率：越大无关簇分得越开。"
		});
		/* ---- 每人「跟踪数量」----
		   范围 1–50、默认 10；真源是宿主 GET/POST /api/scholar-graph/display-limits（提供）。
		   宿主路由未就绪（404 / 501）时输入框禁用并写「需要重启 dsh web 后可用」，绝不假装保存成功。 */
		const TRACKING_LIMIT_MIN = 1;
		const TRACKING_LIMIT_MAX = 50;
		const TRACKING_LIMIT_DEFAULT = 10;
		const TRACKING_LIMIT_HINT = "可能提升视觉冗杂度，且需要重新抓取后才生效";
		const DISPLAY_LIMITS_PATH = "/display-limits";
		const DISPLAY_LIMITS_RESTART_HINT = "需要重启 dsh web 后可用";
		/* 宿主 loader entry id（补丁 insert 的 id）；起客户端不再注册 plugins.item 卡片，
			   常量保留给宿主补丁与自检对齐，不再被任何注册路径读取。 */
		const DISPLAY_CARD_ID = DISPLAY_NS;
		/* 视图态载荷 = 六项数值 + centerCardAlways（中心常显卡），一起进 #sgv:display。 */
		const DISPLAY_SENTINEL_KEY = "display";
		const DISPLAY_VIEW_KEYS = Object.freeze(DISPLAY_KEYS.concat(["centerCardAlways"]));
		const DISPLAY_VIEW_DEFAULTS = Object.freeze(Object.assign({}, DISPLAY_DEFAULTS, { centerCardAlways: false }));

		/** graph.view 携带的视图参数（A0 投影写入）；缺字段时用上面的缺省值。 */
		function viewConfig(graph) {
			const raw = isPlainObject(graph) && isPlainObject(graph.view) ? graph.view : {};
			const size = isPlainObject(raw.node_size) ? raw.node_size : {};
			const thresholds = isPlainObject(raw.level_thresholds) ? raw.level_thresholds : {};
			const minRaw = asNumber(size.min);
			const maxRaw = asNumber(size.max);
			const gammaRaw = asNumber(size.gamma);
			const levelIRaw = asNumber(thresholds.I ?? thresholds.i);
			const levelIIRaw = asNumber(thresholds.II ?? thresholds.ii);
			const hopRaw = asNumber(raw.hop_default);
			const min = minRaw === null || minRaw <= 0 ? VIEW_DEFAULTS.nodeSize.min : minRaw;
			const max = maxRaw === null || maxRaw <= min ? Math.max(min + 1, VIEW_DEFAULTS.nodeSize.max) : maxRaw;
			return {
				nodeSize: {
					min,
					max,
					gamma: gammaRaw === null || gammaRaw <= 0 ? VIEW_DEFAULTS.nodeSize.gamma : gammaRaw
				},
				levelThresholds: {
					I: levelIRaw === null || levelIRaw <= 0 || levelIRaw > 1 ? VIEW_DEFAULTS.levelThresholds.I : levelIRaw,
					II: levelIIRaw === null || levelIIRaw < 0 || levelIIRaw > 1 ? VIEW_DEFAULTS.levelThresholds.II : levelIIRaw
				},
				hopDefault: hopRaw === null || hopRaw < 1 ? VIEW_DEFAULTS.hopDefault : Math.trunc(hopRaw),
				neighborhoodNodes: asNumber(raw.neighborhood_nodes) ?? VIEW_DEFAULTS.neighborhoodNodes,
				neighborhoodEdges: asNumber(raw.neighborhood_edges) ?? VIEW_DEFAULTS.neighborhoodEdges
			};
		}

		/** 0..1 的分数 → Ⅰ / Ⅱ / Ⅲ；分数缺失时返回 null（不猜）。 */
		function levelForScore(score, thresholds) {
			const value = asNumber(score);
			if (value === null) return null;
			const bars = isPlainObject(thresholds) ? thresholds : VIEW_DEFAULTS.levelThresholds;
			const levelI = asNumber(bars.I) ?? VIEW_DEFAULTS.levelThresholds.I;
			const levelII = asNumber(bars.II) ?? VIEW_DEFAULTS.levelThresholds.II;
			if (value >= levelI) return "I";
			if (value >= levelII) return "II";
			return "III";
		}

		/**
		 * 边的分层：优先用 edge sidecar 已落盘的 grade（评分侧权威），
		 * 没有 grade 时按 score + level_thresholds 现场分档。
		 */
		function edgeLevel(edge, thresholds) {
			const grade = asText(edge && edge.grade);
			if (grade !== null && LEVELS.includes(grade.toUpperCase())) return grade.toUpperCase();
			return levelForScore(edge ? edge.score : null, thresholds);
		}

		/**
		 * 相对中心关联强度 s ∈ [0,1]：中心 s=1；其余节点取它与中心之间最强的那条边
		 * （二跳按 min(前一段, 本段) · 0.85 衰减），直接使用边自己的 0–1 分数。
		 *
		 * 不按峰值归一 —— 评分层实测有 66 条边并列 0.446、15 条并列 0.3，峰值归一会把它们
		 * 全部压成 Ⅰ 档（实测 15/15 都是 Ⅰ），而用户原话是「0-1 划 Ⅰ/Ⅱ/Ⅲ 三级」。
		 * 没有中心（或中心不在可见集里）时返回空 Map，调用方回落到类型常量半径。
		 */
		function strengthMap(nodes, edges, centerId, options) {
			const result = new Map();
			const list = Array.isArray(nodes) ? nodes : [];
			const center = asText(centerId);
			if (center === null) return result;
			const known = new Set(list.map((node) => node.id).filter((id) => typeof id === "string"));
			if (!known.has(center)) return result;
			const settings = isPlainObject(options) ? options : {};
			const hopLimit = asNumber(settings.hop) ?? VIEW_DEFAULTS.hopDefault;
			const thresholds = isPlainObject(settings.levelThresholds) ? settings.levelThresholds : VIEW_DEFAULTS.levelThresholds;

			const adjacency = new Map();
			for (const node of list) adjacency.set(node.id, []);
			for (const edge of Array.isArray(edges) ? edges : []) {
				if (edge === null || edge === undefined) continue;
				if (!known.has(edge.from) || !known.has(edge.to)) continue;
				const weight = asNumber(edge.score) ?? 0;
				adjacency.get(edge.from).push({ id: edge.to, weight, edge });
				adjacency.get(edge.to).push({ id: edge.from, weight, edge });
			}

			const best = new Map([[center, 1]]);
			const hopOf = new Map([[center, 0]]);
			let frontier = [center];
			for (let hop = 1; hop <= hopLimit; hop += 1) {
				const next = [];
				for (const fromId of frontier) {
					const fromStrength = best.get(fromId) ?? 0;
					for (const step of adjacency.get(fromId) ?? []) {
						if (step.id === center) continue;
						const strength = hop === 1 ? step.weight : Math.min(fromStrength, step.weight) * 0.85;
						const known0 = best.get(step.id);
						if (known0 !== undefined && known0 >= strength) continue;
						best.set(step.id, strength);
						if (hopOf.has(step.id) === false) hopOf.set(step.id, hop);
						next.push(step.id);
					}
				}
				frontier = next;
				if (next.length === 0) break;
			}

			result.set(center, { s: 1, hop: 0, edgeScore: null, level: "I" });
			for (const [id, strength] of best.entries()) {
				if (id === center) continue;
				const relative = clamp(strength, 0, 1);
				result.set(id, {
					s: relative,
					hop: hopOf.get(id) ?? 1,
					edgeScore: strength,
					level: levelForScore(relative, thresholds)
				});
			}
			return result;
		}

		/** r = min + (max-min) * s^gamma；没有强度时回落到类型常量（A1-2）。 */
		function radiusForScore(entry, nodeSize, fallback) {
			const size = isPlainObject(nodeSize) ? nodeSize : VIEW_DEFAULTS.nodeSize;
			if (entry === null || entry === undefined || asNumber(entry.s) === null) return fallback;
			const s = clamp(asNumber(entry.s), 0, 1);
			return size.min + (size.max - size.min) * Math.pow(s, size.gamma);
		}

		/**
		 * 半径表：有中心（strengths 非空）时一律按 s 算，落在中心邻域外的节点 s 视作 0
		 * （否则类型常量 7–9px 会比 Ⅱ 档邻居 6.4px 还大，视觉上主次颠倒）；
		 * 完全没有分数体系（无中心）时才回落类型常量。两种情形都抬到可见下限。
		 */
		function nodeRadii(nodes, strengths, view) {
			const radii = new Map();
			const size = isPlainObject(view) && isPlainObject(view.nodeSize) ? view.nodeSize : VIEW_DEFAULTS.nodeSize;
			const scored = strengths instanceof Map && strengths.size > 0;
			for (const node of Array.isArray(nodes) ? nodes : []) {
				const fallback = NODE_RADIUS[node.type] ?? NODE_RADIUS.unknown;
				const radius = scored
					? radiusForScore(strengths.get(node.id), size, size.min)
					: fallback;
				radii.set(node.id, Math.max(radius, MIN_VISIBLE_RADIUS));
			}
			return radii;
		}

		/** 默认中心 = 度数最高的节点（同分按 id 序），保证首屏就有分层而不是空白分层。 */
		function resolveCenterId(nodes, centerId) {
			const list = Array.isArray(nodes) ? nodes : [];
			const requested = asText(centerId);
			if (requested !== null && list.some((node) => node.id === requested)) return requested;
			let bestId = null;
			let bestDegree = -1;
			for (const node of list) {
				const degree = asNumber(node.degree) ?? 0;
				if (degree > bestDegree || (degree === bestDegree && bestId !== null && String(node.id) < bestId)) {
					bestDegree = degree;
					bestId = node.id;
				}
			}
			return bestId;
		}

		function tierCounts(nodes, strengths) {
			const counts = { I: 0, II: 0, III: 0, none: 0 };
			for (const node of Array.isArray(nodes) ? nodes : []) {
				const entry = strengths.get(node.id);
				const level = entry === undefined ? null : entry.level;
				if (level === null || level === undefined) counts.none += 1;
				else counts[level] += 1;
			}
			return counts;
		}

		/**
		 * A1-5 的层级过滤：只保留中心 + 选中档位的节点，hop=1 时再限制成直接邻居。
		 * 返回的 counts 同时给图例用。levels 为 null/空 ⇒ 不过滤（等价"显示全部"）。
		 */
		function tierFilter(input) {
			const nodes = Array.isArray(input && input.nodes) ? input.nodes : [];
			const edges = Array.isArray(input && input.edges) ? input.edges : [];
			const strengths = input && input.strengths instanceof Map ? input.strengths : new Map();
			const levels = Array.isArray(input && input.levels) ? input.levels.filter((level) => LEVELS.includes(level)) : null;
			/* #11：hop 数值 = 中心 N 跳内；legacy hop1 === true 等价 hop = 1。都不给 ⇒ 不做 hop 过滤。 */
			const hopRaw = asNumber(input && input.hop);
			const hopLimit = hopRaw === null
				? (input !== null && input !== undefined && input.hop1 === true ? 1 : null)
				: hopRaw;
			const hopOnly = hopLimit !== null;
			const centerId = asText(input && input.centerId);
			const active = Array.isArray(levels) && levels.length > 0 && levels.length < LEVELS.length;
			/* #6-b：勾选集就是可见集（空集 = 不过滤）。以前这里硬保 Ⅰ 档，导致「Ⅱ」与「Ⅰ+Ⅱ」读数一样。 */
			const visible = visibleLevels(levels);
			const counts = { I: 0, II: 0, III: 0, none: 0, hidden: 0 };
			if (centerId === null) {
				return { nodes, edges, counts, active: false, centerId: null };
			}
			const keep = new Set();
			for (const node of nodes) {
				const entry = strengths.get(node.id);
				const level = entry === undefined ? null : entry.level;
				if (level === null || level === undefined) {
					counts.none += 1;
					continue;
				}
				counts[level] += 1;
				if (hopOnly && asNumber(entry.hop) !== null && asNumber(entry.hop) > hopLimit) continue;
				if (active && !visible.has(level)) continue;
				keep.add(node.id);
			}
			if (!active && !hopOnly) {
				return { nodes, edges, counts, active: false, centerId };
			}
			keep.add(centerId);
			const kept = nodes.filter((node) => keep.has(node.id));
			const keptEdges = edges.filter((edge) => keep.has(edge.from) && keep.has(edge.to));
			counts.hidden = nodes.length - kept.length;
			/*
			 * Q-E1（孤岛剪枝）：层级过滤是两段规则 —— 节点看自身档位留下、边要求两端都留下。取消 Ⅲ 档后，
			 * 只靠 Ⅲ 档连到别人的 Ⅱ 档节点会「留下但一条边都不剩」，于是散落成孤岛（用户截图那一幕）。
			 * 所以在可见集合算完之后再剪一遍孤立点：度数 0、且既不是中心、也不是被选中的节点先不显示。
			 * 只作用于视图，不动 strengths / 图数据：把该档勾回来，节点与边自动回来。
			 * 勾了「邻居层级」时可见集合已由 hop 规则定好，不在这里二次裁剪（避免双剪剪成空图）。
			 * pruneIsolated === false 可整体关掉剪枝（自检与负控用），默认开。
			 */
			const pruning = input !== null && input !== undefined && input.pruneIsolated === false
				? null
				: pruneIsolatedNodes({
					nodes: kept,
					edges: keptEdges,
					centerId,
					selectedId: asText(input === null || input === undefined ? null : input.selectedId),
					enabled: hopOnly === false
				});
			const shownNodes = pruning === null ? kept : pruning.nodes;
			const shownEdges = pruning === null ? keptEdges : pruning.edges;
			counts.isolated = kept.length - shownNodes.length;
			if (shownNodes.length === 0) {
				/* 剪完一条不剩：能保底就保底显示中心（画布不能空到毫无参照物），页面据此给「放宽等级 / 关闭过滤」的提示。 */
				const fallback = nodes.filter((node) => node.id === centerId);
				const countsEmpty = { ...counts, hidden: nodes.length - fallback.length, empty: true };
				return { nodes: fallback, edges: [], counts: countsEmpty, active: true, centerId };
			}
			/* 只剩中心 = 一个可显示的邻居都没有：也算「空图」，页面据此给同一句放宽提示。 */
			counts.empty = shownNodes.length === 1 && shownNodes[0].id === centerId;
			return { nodes: shownNodes, edges: shownEdges, counts, active: true, centerId };
		}

		/**
		 * Q-E1：过滤后的孤立点剪枝（纯函数）—— 度数 0、且不是中心、也不是当前选中的节点，从视图里隐去。
		 * 返回 hidden（被隐去的 id 列表，供图例/断言读数）与 pruned（真的剪掉了东西没有）。
		 * enabled === false 原样返回：给「邻居层级」模式留绕开路径，也让负控能直接关掉剪枝。
		 */
		function pruneIsolatedNodes(input) {
			const settings = isPlainObject(input) ? input : {};
			const nodes = Array.isArray(settings.nodes) ? settings.nodes : [];
			const edges = Array.isArray(settings.edges) ? settings.edges : [];
			if (settings.enabled === false) return { nodes, edges, hidden: [], pruned: false };
			const centerId = asText(settings.centerId);
			const selectedId = asText(settings.selectedId);
			const degree = new Map();
			for (const node of nodes) degree.set(node.id, 0);
			for (const edge of edges) {
				if (degree.has(edge.from)) degree.set(edge.from, degree.get(edge.from) + 1);
				if (degree.has(edge.to)) degree.set(edge.to, degree.get(edge.to) + 1);
			}
			const hidden = [];
			const keep = new Set();
			for (const node of nodes) {
				const pinned = node.id === centerId || (selectedId !== null && node.id === selectedId);
				if (pinned === true || (degree.get(node.id) ?? 0) > 0) {
					keep.add(node.id);
					continue;
				}
				hidden.push(node.id);
			}
			if (hidden.length === 0) return { nodes, edges, hidden: [], pruned: false };
			return {
				nodes: nodes.filter((node) => keep.has(node.id)),
				edges: edges.filter((edge) => keep.has(edge.from) && keep.has(edge.to)),
				hidden,
				pruned: true
			};
		}
		function easeOutCubic(t) {
			const raw = clamp(asNumber(t) ?? 0, 0, 1);
			return 1 - Math.pow(1 - raw, 3);
		}

		/** 力导向布局（斥力 + 弹簧 + 向心），确定性：种子来自 computeLayout，无 RNG。 */
		function forceLayout(nodes, edges, options) {
			const settings = isPlainObject(options) ? options : {};
			const list = (Array.isArray(nodes) ? nodes.slice() : []).filter((node) => node !== null && typeof node === "object");
			list.sort((left, right) => (String(left.id) < String(right.id) ? -1 : String(left.id) > String(right.id) ? 1 : 0));
			const positions = new Map();
			if (list.length === 0) return positions;
			const width = asNumber(settings.width) ?? CANVAS_WIDTH;
			const height = asNumber(settings.height) ?? CANVAS_HEIGHT;
			const padding = asNumber(settings.padding) ?? CANVAS_PADDING;
			const seed = settings.seed instanceof Map ? settings.seed : computeLayout(list, { width, height, padding });
			const iterations = asNumber(settings.iterations) ?? (list.length <= 120 ? 140 : list.length <= 300 ? 80 : 50);
			const index = new Map(list.map((node, position) => [node.id, position]));
			const xs = new Array(list.length);
			const ys = new Array(list.length);
			for (let i = 0; i < list.length; i += 1) {
				const point = seed.get(list[i].id) ?? { x: width / 2, y: height / 2 };
				xs[i] = point.x;
				ys[i] = point.y;
			}
			const dxy = [];
			for (const edge of Array.isArray(edges) ? edges : []) {
				const from = index.get(edge === null || edge === undefined ? null : edge.from);
				const to = index.get(edge === null || edge === undefined ? null : edge.to);
				if (from === undefined || to === undefined || from === to) continue;
				dxy.push([from, to]);
			}
			const area = Math.max(1, (width - 2 * padding) * (height - 2 * padding));
			/* #C1-c：理想边长系数 0.75 → LAYOUT_SPACING（节点间距整体拉开）。
			   #9（S-I）：再乘宿主设置的 nodeGap（0.5..3）；不传 display 时系数 1 = 旧读数。 */
			const factors = layoutFactors(settings.display);
			const ideal = Math.sqrt(area / Math.max(1, list.length)) * LAYOUT_SPACING * factors.spacing;
			const linkDistance = asNumber(settings.linkDistance) ?? Math.max(40, Math.min(FORCE_LINK_DISTANCE, ideal * LAYOUT_LINK_FACTOR));
			const centerX = width / 2;
			const centerY = height / 2;
			const minX = padding * 0.6;
			const maxX = width - padding * 0.6;
			const minY = padding * 0.6;
			const maxY = height - padding * 0.6;

			for (let step = 0; step < iterations; step += 1) {
				const dx = new Array(list.length).fill(0);
				const dy = new Array(list.length).fill(0);
				const cutoff = ideal * 3;
				const cutoffSq = cutoff * cutoff;
				for (let i = 0; i < list.length; i += 1) {
					for (let j = i + 1; j < list.length; j += 1) {
						let deltaX = xs[i] - xs[j];
						let deltaY = ys[i] - ys[j];
						if (deltaX === 0 && deltaY === 0) {
							deltaX = ((i % 3) - 1) * 0.5;
							deltaY = ((j % 3) - 1) * 0.5;
						}
						const distanceSq = deltaX * deltaX + deltaY * deltaY;
						if (distanceSq > cutoffSq) continue;
						const distance = Math.sqrt(distanceSq) || 0.01;
						/* 斥力 k²/d 乘一个小系数：不乘的话最近的一对每步被推开几百像素，叶片节点会被顶到画布角上 */
						/* #C1-c：跨类型（论文 ↔ 作者 ↔ 机构）之间再乘一个系数，把无关簇推开。 */
						/* #9（S-I）：同类型恒 ×1；跨类型再乘宿主设置的 bandGap（不相关簇间距）。 */
						const crossType = list[i].type === list[j].type ? 1 : LAYOUT_CROSS_TYPE_BOOST * factors.crossType;
						const force = ((ideal * ideal) / distance) * LAYOUT_REPULSION * crossType;
						const unitX = deltaX / distance;
						const unitY = deltaY / distance;
						dx[i] += unitX * force;
						dy[i] += unitY * force;
						dx[j] -= unitX * force;
						dy[j] -= unitY * force;
					}
				}
				for (const [from, to] of dxy) {
					const deltaX = xs[to] - xs[from];
					const deltaY = ys[to] - ys[from];
					const distance = Math.sqrt(deltaX * deltaX + deltaY * deltaY) || 0.01;
					const force = (distance - linkDistance) * 0.35;
					const unitX = deltaX / distance;
					const unitY = deltaY / distance;
					dx[from] += unitX * force;
					dy[from] += unitY * force;
					dx[to] -= unitX * force;
					dy[to] -= unitY * force;
				}
				const cooling = 0.9 - 0.85 * (step / Math.max(1, iterations));
				const limit = Math.max(1.5, ideal * 0.28 * cooling);
				for (let i = 0; i < list.length; i += 1) {
					dx[i] += (centerX - xs[i]) * LAYOUT_CENTER_PULL;
					dy[i] += (centerY - ys[i]) * LAYOUT_CENTER_PULL;
					const magnitude = Math.sqrt(dx[i] * dx[i] + dy[i] * dy[i]);
					if (magnitude > limit) {
						dx[i] = (dx[i] / magnitude) * limit;
						dy[i] = (dy[i] / magnitude) * limit;
					}
					xs[i] = clamp(xs[i] + dx[i], minX, maxX);
					ys[i] = clamp(ys[i] + dy[i], minY, maxY);
				}
			}
			for (let i = 0; i < list.length; i += 1) positions.set(list[i].id, { x: xs[i], y: ys[i] });
			return positions;
		}

		/** 超过 MAX_FORCE_NODES 只渲染中心的 hop 邻域，并给出"已折叠"提示（A1-7）。 */
		function pruneNeighborhood(nodes, edges, centerId, options) {
			const list = Array.isArray(nodes) ? nodes : [];
			const settings = isPlainObject(options) ? options : {};
			const cap = asNumber(settings.maxNodes) ?? MAX_FORCE_NODES;
			if (list.length <= cap) return { nodes: list, edges: Array.isArray(edges) ? edges : [], folded: null };
			const view = viewConfig(settings.graph);
			const strengths = strengthMap(list, edges, centerId, { hop: view.hopDefault, levelThresholds: view.levelThresholds });
			const keep = new Set(strengths.keys());
			keep.add(asText(centerId) ?? "");
			const kept = list.filter((node) => keep.has(node.id));
			const keptIds = new Set(kept.map((node) => node.id));
			const keptEdges = (Array.isArray(edges) ? edges : []).filter((edge) => keptIds.has(edge.from) && keptIds.has(edge.to));
			return {
				nodes: kept,
				edges: keptEdges,
				folded: { shown: kept.length, total: list.length, cap }
			};
		}

		/** 节点体内的文本盒内容：作者 = 姓名 + 关键词前 3 + 最新单位简称；论文 = 标题 + 年份·期刊 + 摘要首句。 */
		function firstSentence(text) {
			const value = asText(text);
			if (value === null) return null;
			const cut = /^(.{0,80}?[。.!?！？])(\s|$)/.exec(value);
			if (cut !== null) return cut[1];
			return value.length > 80 ? value.slice(0, 80) : value;
		}

		function shortOrg(org) {
			const value = asText(org);
			if (value === null) return null;
			const head = value.split(/[,;，；]/)[0].trim();
			const cleaned = head.replace(/^(the|a|an)\s+/i, "");
			return cleaned.length > 24 ? cleaned.slice(0, 23) + "…" : cleaned;
		}

		function nodeTextRows(node, options) {
			const settings = isPlainObject(options) ? options : {};
			const centerFlag = settings.center === true;
			const limit = centerFlag ? TEXT_LINES_CENTER : TEXT_LINES_EDGE;
			const lines = [];
			if (node === null || node === undefined) return lines;
			/* 防御：未经 normalizeNode 的裸节点也必须能画（折叠路径与自检都会用到） */
			const keywords = Array.isArray(node.keywords) ? node.keywords : [];
			const links = isPlainObject(node.links) ? node.links : {};
			if (node.type === "paper") {
				lines.push(truncate(node.title ?? node.label, centerFlag ? 34 : 24));
				const meta = [node.year === null ? null : String(node.year), node.journal].filter((entry) => entry !== null && entry !== undefined && entry !== "").join(" · ");
				if (meta.length > 0) lines.push(truncate(meta, 30));
				const sentence = firstSentence(node.abstractShort);
				if (sentence !== null) lines.push(truncate(sentence, centerFlag ? 60 : 42));
				else if (keywords.length > 0) lines.push(truncate(keywords.slice(0, 3).join(" / "), 34));
				else if (asText(links.doi) !== null) lines.push(truncate("DOI " + links.doi, 34));
			} else if (node.type === "author") {
				lines.push(truncate(displayName(node.name) ?? displayName(node.label) ?? node.label, 22));
				if (keywords.length > 0) lines.push("关键词 " + truncate(keywords.slice(0, 3).join(" / "), 30));
				const current = isPlainObject(node.affiliationCurrent) ? node.affiliationCurrent : null;
				const org = current === null ? null : shortOrg(current.org);
				if (org !== null) lines.push("单位 " + truncate(org, 20));
				if (lines.length === 1) lines.push("作者 · 连边 " + String(asNumber(node.degree) ?? 0));
			} else if (node.type === "institution") {
				lines.push(truncate(node.name ?? node.label, 24));
				const country = asText(node.country);
				if (country !== null) lines.push(country);
				const ror = asText(links.ror);
				if (ror !== null) lines.push(truncate(ror.replace(/^https?:\/\/ror\.org\//, "ROR "), 24));
			} else {
				lines.push(truncate(node.label, 20));
			}
			return lines.filter((line) => typeof line === "string" && line.length > 0).slice(0, limit);
		}

		/** 字号随半径线性自适应，下限 10px（A1-1）。 */
		function textFontSize(radius, view) {
			const size = isPlainObject(view) && isPlainObject(view.nodeSize) ? view.nodeSize : VIEW_DEFAULTS.nodeSize;
			const span = Math.max(1, size.max - size.min);
			const ratio = clamp(((asNumber(radius) ?? size.min) - size.min) / span, 0, 1);
			return clamp(TEXT_FONT_MIN + ratio * (TEXT_FONT_MAX - TEXT_FONT_MIN), TEXT_FONT_MIN, TEXT_FONT_MAX);
		}

		/** 搜索：匹配 label / title / doi / orcid / keywords，返回候选 + 命中理由（A1-6）。 */
		function searchCandidates(nodes, query, limit) {
			const raw = asText(query);
			if (raw === null) return [];
			const needle = raw.toLowerCase();
			const cap = asNumber(limit) ?? SEARCH_LIMIT;
			const hits = [];
			for (const node of Array.isArray(nodes) ? nodes : []) {
				const reasons = [];
				const label = asText(node.label);
				if (label !== null && label.toLowerCase().includes(needle)) reasons.push("名称");
				const title = asText(node.title);
				if (title !== null && title.toLowerCase().includes(needle)) reasons.push("标题");
				for (const term of node.keywords ?? []) {
					if (String(term).toLowerCase().includes(needle)) { reasons.push("关键词：" + term); break; }
				}
				const links = node.links ?? {};
				for (const key of ["doi", "orcid", "pmid", "ror"]) {
					const value = asText(links[key]);
					if (value !== null && value.toLowerCase().includes(needle)) reasons.push(key.toUpperCase());
				}
				if (reasons.length === 0) continue;
				hits.push({ node, reasons });
			}
			hits.sort((left, right) => {
				const leftName = String(left.node.label ?? left.node.id);
				const rightName = String(right.node.label ?? right.node.id);
				if (left.reasons.length !== right.reasons.length) return right.reasons.length - left.reasons.length;
				return leftName < rightName ? -1 : leftName > rightName ? 1 : 0;
			});
			return hits.slice(0, cap);
		}

		/* ---- 补间：位置 / 半径 / 边宽 / 边透明度统一走 450ms ease-out ---- */

		function cloneTargets(targets) {
			return {
				pos: new Map(targets.pos),
				radius: new Map(targets.radius),
				edgeWidth: new Map(targets.edgeWidth),
				edgeAlpha: new Map(targets.edgeAlpha)
			};
		}

		/* #9（S-I）：display 可选 —— 传了就把「边粗细系数 / 边透明度」乘进目标值；
		   不传时读数与既有断言完全一致（宽度 edgeWidth(score)、alpha = EDGE_ALPHA[level]）。 */
		function targetsFrom(nodes, edges, positions, radii, thresholds, display) {
			const factors = normalizeDisplaySettings(display);
			const edgeWidths = new Map();
			const edgeAlpha = new Map();
			for (const edge of Array.isArray(edges) ? edges : []) {
				edgeWidths.set(edge.id, Math.round(edgeWidth(edge.score) * factors.edgeWidthScale * 1000) / 1000);
				const level = edgeLevel(edge, thresholds);
				edgeAlpha.set(edge.id, edgeAlphaFor(level, factors));
			}
			return { pos: new Map(positions), radius: new Map(radii), edgeWidth: edgeWidths, edgeAlpha };
		}

		function targetsSignature(targets) {
			const parts = [];
			for (const [id, point] of targets.pos.entries()) parts.push(id + ":" + point.x.toFixed(2) + "," + point.y.toFixed(2));
			for (const [id, radius] of targets.radius.entries()) parts.push(id + ":" + radius.toFixed(2));
			for (const [id, width] of targets.edgeWidth.entries()) parts.push(id + ":" + width.toFixed(2));
			for (const [id, alpha] of targets.edgeAlpha.entries()) parts.push(id + ":" + alpha.toFixed(2));
			return parts.join("|");
		}

		function lerpNumber(from, to, k) {
			if (from === undefined || from === null || !Number.isFinite(from)) return to;
			return from + (to - from) * k;
		}

		function lerpTargets(from, to, k) {
			const pos = new Map();
			for (const [id, point] of to.pos.entries()) {
				const start = from.pos.get(id);
				pos.set(id, start === undefined
					? { x: point.x, y: point.y }
					: { x: lerpNumber(start.x, point.x, k), y: lerpNumber(start.y, point.y, k) });
			}
			const lerpMap = (source, target) => {
				const out = new Map();
				for (const [id, value] of target.entries()) out.set(id, lerpNumber(source.get(id), value, k));
				return out;
			};
			return {
				pos,
				radius: lerpMap(from.radius, to.radius),
				edgeWidth: lerpMap(from.edgeWidth, to.edgeWidth),
				edgeAlpha: lerpMap(from.edgeAlpha, to.edgeAlpha)
			};
		}

		/**
		 * 目标值变化时启动一次 450ms 的 rAF 补间；没有 requestAnimationFrame（离线自检）
		 * 时直接跳到目标值。返回值 blur: 每帧读一次 Date.now() 推进，不需要外部计时器。
		 */
		function useTweenedTargets(targets, duration) {
			const displayRef = React.useRef(null);
			const animRef = React.useRef(null);
			const frameRef = React.useState(0)[1];
			const signature = targetsSignature(targets);

			React.useEffect(() => {
				const from = displayRef.current === null ? cloneTargets(targets) : displayRef.current;
				if (targetsSignature(from) === signature) {
					displayRef.current = targets;
					animRef.current = null;
					return undefined;
				}
				if (typeof requestAnimationFrame !== "function") {
					displayRef.current = targets;
					animRef.current = null;
					return undefined;
				}
				animRef.current = { from, to: targets, t0: Date.now(), duration: Math.max(1, asNumber(duration) ?? TRANSITION_MS) };
				let handle = null;
				const step = () => {
					const anim = animRef.current;
					if (anim === null) return;
					const elapsed = Date.now() - anim.t0;
					frameRef(anim === null ? 0 : elapsed);
					if (elapsed >= anim.duration) {
						displayRef.current = anim.to;
						animRef.current = null;
						frameRef(-1);
						return;
					}
					if (typeof requestAnimationFrame === "function") handle = requestAnimationFrame(step);
				};
				handle = requestAnimationFrame(step);
				return () => {
					if (handle !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(handle);
				};
			}, [signature]);

			const anim = animRef.current;
			if (anim === null) {
				if (displayRef.current === null) displayRef.current = cloneTargets(targets);
				return displayRef.current;
			}
			const raw = clamp((Date.now() - anim.t0) / Math.max(1, anim.duration), 0, 1);
			const shown = lerpTargets(anim.from, anim.to, easeOutCubic(raw));
			displayRef.current = shown;
			return shown;
		}

		/* ---- A1 新增控件：搜索框 / 层级弹窗 / 可点图例 ---- */

		/* #7：候选下拉是否可见——点过候选（已回填）后立即收起，只有输入再变化才重开。 */
		function searchDropdownVisible(input) {
			const state = isPlainObject(input) ? input : {};
			if (state.picked === true) return false;
			return asText(state.query) !== null;
		}

		/*
		 * #2（用户第二轮 #C2）：Space 与 Enter 等效，但**只在候选面板真的开着、
		 * 且有落在候选范围内的 activeIndex 时**。两个搜索框（画布 SearchBox /
		 * 期刊 JournalManager）共用这一个判定，避免各写一份而漏掉某一边；
		 * 面板没开或没有高亮项时返回 "type"，空格原样进入输入值
		 * （"van den Oord"、带空格的期刊名不能被吞）。
		 */
		const SEARCH_SPACE_KEY = " ";

		/*
		 * C1-1「什么叫高亮存在」——语义名 EXPLICIT_SEARCH_HIGHLIGHT（唯一真源 = searchHighlightModel）。
		 * 只有 ↑/↓ 或鼠标 hover **显式置位**了 highlightIndex 才算「高亮存在」；「有候选」本身不算。
		 * 旧实现把「输入一变就 setActive(0)」当成默认高亮，于是空格永远被解释成"选中第一条候选"
		 * —— "chromatin accessibility"、"Nature Reviews Microbiology" 这类带空格的检索词根本打不进去（C1-1 的病根）。
		 * 分工：输入变化只走 searchChangeModel（只重新检索、不改高亮）；键位只走 searchKeyAction
		 * （画布 SearchBox 与期刊 JournalManager 共用一份，避免各写一份漏掉一边）。
		 */
		const EXPLICIT_SEARCH_HIGHLIGHT = "explicit-search-highlight";

		function searchHighlightModel(input) {
			const state = isPlainObject(input) ? input : {};
			const count = asNumber(state.candidateCount);
			const size = count !== null && count > 0 ? count : 0;
			const raw = state.highlightIndex;
			/* undefined / null = 从未置位（不是「第 0 条」）；越界 = 候选表刚变短，视为不存在。 */
			const seeded = raw !== undefined && raw !== null;
			const index = seeded === true ? asNumber(raw) : null;
			const present = size > 0 && index !== null && index >= 0 && index < size;
			return { present, index: present === true ? index : null, candidateCount: size, source: EXPLICIT_SEARCH_HIGHLIGHT };
		}

		/* ↑/↓ 才移动高亮：未置位时 ↓ 进第一条、↑ 进最后一条；越界夹取（不循环）。 */
		function searchHighlightStep(input) {
			const state = isPlainObject(input) ? input : {};
			const count = asNumber(state.candidateCount);
			const size = count !== null && count > 0 ? count : 0;
			const delta = asNumber(state.delta);
			const direction = delta !== null && delta < 0 ? -1 : 1;
			if (size === 0) return { highlightIndex: null, moved: false };
			const current = searchHighlightModel({ highlightIndex: state.highlightIndex, candidateCount: size });
			if (current.present !== true) return { highlightIndex: direction < 0 ? size - 1 : 0, moved: true };
			const next = clamp(current.index + direction, 0, size - 1);
			return { highlightIndex: next, moved: next !== current.index };
		}

		/* 输入变化：只重新检索。未置位仍是未置位；已置位保持原位（不跳第一条）。退格到空串 ⇒ 收栏 + 高亮清零。 */
		function searchChangeModel(input) {
			const state = isPlainObject(input) ? input : {};
			const query = typeof state.query === "string" ? state.query : String(state.query === undefined || state.query === null ? "" : state.query);
			if (query.length === 0) return { query, highlightIndex: null, picked: false, cleared: true };
			return { query, highlightIndex: state.highlightIndex === undefined ? null : state.highlightIndex, picked: false, cleared: false };
		}

		/* 键位唯一决策点：move / select / type / clear / none。 */
		function searchKeyAction(input) {
			const state = isPlainObject(input) ? input : {};
			const key = typeof state.key === "string" ? state.key : "";
			const count = asNumber(state.candidateCount);
			const size = count !== null && count > 0 ? count : 0;
			const panelOpen = state.panelOpen === true;
			const highlight = searchHighlightModel({ highlightIndex: state.highlightIndex, candidateCount: size });
			if (key === "ArrowDown") return { action: "move", highlightIndex: searchHighlightStep({ highlightIndex: state.highlightIndex, candidateCount: size, delta: 1 }).highlightIndex, prevent: true };
			if (key === "ArrowUp") return { action: "move", highlightIndex: searchHighlightStep({ highlightIndex: state.highlightIndex, candidateCount: size, delta: -1 }).highlightIndex, prevent: true };
			if (key === SEARCH_SPACE_KEY || key === "Spacebar") {
				/* 只有「候选面板开着 + 显式高亮」才吃空格；否则空格照常进输入值。 */
				const select = panelOpen === true && highlight.present === true;
				return { action: select === true ? "select" : "type", highlightIndex: highlight.index, prevent: select };
			}
			if (key === "Enter") {
				/* 回车保持既有行为：有候选就选中（高亮项优先，否则第一条）。 */
				const index = panelOpen === true && size > 0 ? (highlight.present === true ? highlight.index : 0) : null;
				return { action: index === null ? "none" : "select", highlightIndex: index, prevent: index !== null };
			}
			if (key === "Escape") return { action: "clear", highlightIndex: null, prevent: true };
			return { action: "none", highlightIndex: highlight.index, prevent: false };
		}

		/* 旧入口保留（历史调用点 / 旧断言仍用它）：把 activeIndex 当**显式**高亮下标转给 searchKeyAction。 */
		function spaceKeyAction(input) {
			const state = isPlainObject(input) ? input : {};
			const raw = state.highlightIndex !== undefined ? state.highlightIndex : asNumber(state.activeIndex);
			const action = searchKeyAction({
				key: SEARCH_SPACE_KEY,
				panelOpen: state.panelOpen === true,
				highlightIndex: raw === undefined ? null : raw,
				candidateCount: state.candidateCount
			});
			return action.action === "select" ? "select" : "type";
		}

		function SearchBox(props) {
			const nodes = Array.isArray(props.nodes) ? props.nodes : [];
			const [typed, setTyped] = React.useState(typeof props.query === "string" ? props.query : "");
			/* props.query 给了就作为初始串（自检要能固定查询串），之后由用户输入接管；props.picked 供自检注入「已点选」态 */
			const query = asText(props.query) === null ? typed : (typed === "" ? props.query : typed);
			/* C1-1：高亮默认 **不存在**（null = 从未置位），只有 ↑/↓ 或 hover 才置位；props.highlightIndex 供自检注入。 */
			const [highlightIndex, setHighlightIndex] = React.useState(props.highlightIndex === undefined ? null : props.highlightIndex);
			const [picked, setPicked] = React.useState(props.picked === true);
			const candidates = searchCandidates(nodes, query, SEARCH_LIMIT);
			const showList = searchDropdownVisible({ query, picked });
			const highlight = searchHighlightModel({ highlightIndex, candidateCount: showList === true ? candidates.length : 0 });
			const activeRef = React.useRef(null);
			/* C1-1 ②：↑/↓ 之后让高亮项留在可视区（长候选表里不滚动 = 看不见高亮，等于没移动）。 */
			React.useEffect(() => {
				const element = activeRef.current;
				if (element !== null && element !== undefined && typeof element.scrollIntoView === "function") element.scrollIntoView({ block: "nearest" });
			}, [highlightIndex]);
			/* #7：点候选 ⇒ 收起候选并把所选名称回填进输入框；收栏后没有"高亮项"可言，一并清零。 */
			const commit = (index) => {
				const at = asNumber(index);
				const hit = at === null ? undefined : candidates[at];
				if (hit === undefined) return;
				setTyped(asText(displayNodeLabel(hit.node)) ?? asText(hit.node.label) ?? "");
				setPicked(true);
				setHighlightIndex(null);
				if (typeof props.onPick === "function") props.onPick(hit.node);
			};
			return h("div", { className: "sgg-search" },
				h("input", {
					className: "sgg-searchInput",
					type: "search",
					value: query,
					placeholder: "搜索名称 / 标题 / DOI / ORCID / 关键词",
					"aria-label": "搜索节点",
					onChange: (event) => {
						/* C1-1 ①：输入只检索 —— 不清高亮、也不跳到第一条。 */
						const next = searchChangeModel({ query: event.target.value, highlightIndex });
						setTyped(next.query);
						setPicked(next.picked);
						setHighlightIndex(next.highlightIndex);
					},
					onKeyDown: (event) => {
						/* C1-1 ①–⑤：键位决策全在 searchKeyAction（↑/↓ 移动 · 空格/回车选中 · Esc 清空 · 其余照常输入）。 */
						const decision = searchKeyAction({
							key: event.key,
							panelOpen: showList === true,
							highlightIndex,
							candidateCount: candidates.length
						});
						if (decision.prevent === true) event.preventDefault();
						if (decision.action === "move") { setHighlightIndex(decision.highlightIndex); return; }
						if (decision.action === "select") { commit(decision.highlightIndex); return; }
						if (decision.action === "clear") { setTyped(""); setPicked(false); setHighlightIndex(null); }
					}
				}),
				showList === false ? null : h("div", { className: "sgg-searchList", role: "listbox" },
					candidates.length === 0
						? h("div", { className: "sgg-searchEmpty" }, "没有匹配的节点：换个名称、DOI 或关键词再试。")
						: candidates.map((hit, index) => {
							const on = highlight.present === true && highlight.index === index;
							return h("button", {
								key: "hit-" + hit.node.id,
								type: "button",
								className: "sgg-searchItem",
								role: "option",
								"aria-selected": on === true ? "true" : "false",
								"data-active": on === true ? "1" : "0",
								/* C1-1 ④：hover 也置位 —— 鼠标停在哪个候选项上，空格就选它。 */
								onMouseEnter: () => setHighlightIndex(index),
								ref: on === true ? activeRef : undefined,
								onClick: () => commit(index)
							},
								h("span", { className: "sgg-searchName" }, (TYPE_LABEL[hit.node.type] ?? hit.node.type) + " · " + hit.node.label),
								h("span", { className: "sgg-searchWhy" }, hit.reasons.join(" / "))
							);
						})
				)
			);
		}

		function normalizeTierHop(value) {
			const hop = asNumber(value);
			return hop !== null && HOP_OPTIONS.includes(hop) ? hop : DEFAULT_HOP;
		}

		function normalizeTiers(value) {
			if (Array.isArray(value)) return { levels: value.filter((level) => LEVELS.includes(level)), hop: DEFAULT_HOP, hopActive: false, incidentOnly: false };
			if (isPlainObject(value)) {
				const levels = Array.isArray(value.levels) ? value.levels.filter((level) => LEVELS.includes(level)) : LEVELS.slice();
				/* legacy：hop1 === true 等价于「邻居层级 = 1 跳且已生效」，hop1 === false 等价于「不做 hop 过滤」 */
				const hasHop = value.hop !== undefined;
				const hop = hasHop ? normalizeTierHop(value.hop) : (value.hop1 === true ? 1 : DEFAULT_HOP);
				const hopActive = hasHop ? value.hopActive !== false : value.hop1 === true;
				return { levels, hop, hopActive, incidentOnly: value.incidentOnly === true };
			}
			return { levels: LEVELS.slice(), hop: DEFAULT_HOP, hopActive: false, incidentOnly: false };
		}

		function TierPopup(props) {
			const tiers = normalizeTiers(props.tiers);
			const counts = props.counts ?? { I: 0, II: 0, III: 0, none: 0 };
			const toggle = (level) => {
				const has = tiers.levels.includes(level);
				const levels = has ? tiers.levels.filter((entry) => entry !== level) : tiers.levels.concat(level);
				if (typeof props.onChange === "function") props.onChange({ ...tiers, levels });
			};
			return h("div", { className: "sgg-tierPopup", role: "dialog", "aria-label": "层级过滤" },
				h("div", { className: "sgg-tierTitle" }, "只看这些层级（以当前中心为准）"),
			/* Q-E1：等级不是节点固有属性，而是「相对当前中心的关联强度」分档 —— 必须让用户看见这层语义。 */
			h("div", { className: "sgg-tierHint" }, "等级是「相对当前中心的关联强度」分档；取消某档会把只靠该档连接的节点一起隐去。"),
				LEVELS.map((level) => h("label", { key: "tp-" + level, className: "sgg-tierRow", "data-level": level },
					h("input", {
						type: "checkbox",
						checked: tiers.levels.includes(level),
						onChange: () => toggle(level)
					}),
					h("span", { className: "sgg-tierSwatch", "data-level": level }),
					h("span", null, LEVEL_LABEL[level] + " 档"),
					h("span", { className: "sgg-tierCount" }, String(counts[level] ?? 0))
				)),
				h("label", { className: "sgg-tierRow", "data-role": "hop" },
					h("span", null, "邻居层级"),
					h("select", {
						className: "sgg-select sgg-hopSelect",
						"aria-label": "邻居层级（中心 N 跳内）",
						title: "只保留中心 N 跳内的节点及其之间的边（原「直接邻居」勾选的推广）",
						/* #5：未启用时给空串（落在「不限」占位项），这样再选 1 跳也一定触发一次变更。 */
						value: hopSelectValue(tiers),
						onChange: (event) => {
							if (typeof props.onChange === "function") props.onChange(hopFromSelect(event.target.value, tiers));
						}
					},
						h("option", { key: "hop-none", value: "" }, "不限（全部）"),
						HOP_OPTIONS.map((hop) => h("option", { key: "hop-" + hop, value: String(hop) }, hop === 1 ? "1 跳（直接邻居）" : hop + " 跳"))),
					h("span", { className: "sgg-tierCount" }, tiers.hopActive === true ? "生效中" : "未生效")
				),
				h("label", { className: "sgg-tierRow", "data-disabled": tiers.hop === 1 ? "false" : "true", title: tiers.hop === 1 ? "只画中心直接连出去的边" : "先把「邻居层级」设为 1 跳才能用" },
					h("input", {
						type: "checkbox",
						disabled: tiers.hop !== 1,
						checked: tiers.hop === 1 && tiers.incidentOnly === true,
						onChange: () => {
							if (tiers.hop !== 1) return;
							if (typeof props.onChange === "function") props.onChange({ ...tiers, incidentOnly: tiers.incidentOnly !== true });
						}
					}),
					h("span", null, "只看中心入射边（去掉邻居之间的边）")
				),
				/* #1：卡片里直接放「开始追踪 / 停止追踪」，绑定该节点的真实追踪状态（复用既有 POST /tracking 封装）。 */
				props.trackingNode === null || props.trackingNode === undefined ? null : h("div", { className: "sgg-tierTracking" },
					h("div", { className: "sgg-tierTrackingTitle" }, "该节点的追踪"),
					h(TrackingToggle, {
						node: props.trackingNode,
						initialState: props.trackingInitialState,
						onSaved: props.onTrackingSaved
					})
				),
				h("div", { className: "sgg-tierActions" },
					h("button", { type: "button", className: "sgg-button", "data-variant": "primary", onClick: props.onConfirm }, "确认"),
					h("button", { type: "button", className: "sgg-button", "data-variant": "secondary", onClick: props.onCancel }, "取消")
				)
			);
		}

		/* Q-G8：只读提案摘要面板 —— 只给「文件在 <相对路径>」+ 差异要点，不自造第二套文件浏览器。 */
		function ProposalsPanel(props) {
			const view = isPlainObject(props.view) ? props.view : {};
			const rows = proposalsRows(view.data);
			const note = proposalsNote(view.data);
			const error = isPlainObject(view.error) ? view.error : null;
			const onClose = typeof props.onClose === "function" ? props.onClose : null;
			let body;
			if (view.loading === true) {
				body = h("div", { className: "sgg-proposalsEmpty" }, "读取提案摘要中…");
			} else if (error !== null) {
				body = h("div", { className: "sgg-proposalsError" }, (asText(error.message) ?? "读取提案失败") + "（提案文件仍在 scholar_graph/data/proposals/ 下，可按相对路径用记录查看器打开）");
			} else if (rows.length === 0) {
				body = h("div", { className: "sgg-proposalsEmpty" }, "没有待查看的提案差异：外部源与现有记录一致，或该节点还没跑过刷新。");
			} else {
				body = h("div", { className: "sgg-proposalsList" }, rows.map((row) => h("div", { key: "pp-" + row.key, className: "sgg-proposalRow", "data-node": row.nodeId },
					h("div", { className: "sgg-proposalMeta" }, row.meta),
					row.diff.length === 0 ? null : h("ul", { className: "sgg-proposalDiff" }, row.diff.map((line, index) => h("li", { key: "pd-" + index }, line))),
					h("div", { className: "sgg-proposalPath" }, row.fileLine),
					row.recordPath === null ? null : h("div", { className: "sgg-proposalPath" }, "现有记录：" + row.recordPath),
					h("div", { className: "sgg-proposalHint" }, "采纳 ≠ 自动写入：复核后由 reviews/ 的流程人工确认。")
				)));
			}
			return h("div", { className: "sgg-proposalsPanel", "data-role": "proposals-panel" },
				h("div", { className: "sgg-proposalsHead" },
					h("span", { className: "sgg-proposalsTitle" }, "提案摘要（只读）"),
					onClose === null ? null : h("button", { type: "button", className: "sgg-button", "data-role": "proposals-close", "aria-label": "关闭提案摘要", onClick: onClose }, "关闭")
				),
				h("div", { className: "sgg-proposalsNote" }, note),
				body
			);
		}

		function GraphLegend(props) {			const counts = props.counts ?? { I: 0, II: 0, III: 0, none: 0 };
			const tiers = normalizeTiers(props.tiers);
			const onToggle = props.onToggle;
			return h("div", { className: "sgg-legend" },
				LEVELS.map((level) => h("button", {
					key: "lg-" + level,
					type: "button",
					className: "sgg-legendTier",
					"data-level": level,
					"aria-pressed": tiers.levels.includes(level) ? "true" : "false",
					onClick: () => { if (typeof onToggle === "function") onToggle(level); }
				},
					h("span", { className: "sgg-tierSwatch", "data-level": level }),
					LEVEL_LABEL[level] + " " + String(counts[level] ?? 0)
				)),
				/* #14：形状图例与节点共用几何（不再是色块）。 */
				/* #6：形状只说「是哪种类型」，三个缩略图统一中性灰 —— 颜色留给层级那一行。 */
				h("span", { className: "sgg-legendItem sgg-shapeLegend" },
					NODE_TYPES.map((type) => h(ShapeGlyph, { key: "gl-" + type, type, size: 14 })),
					"形状 = 类型（论文 / 作者 / 机构）"
				),
				/* #6：颜色 = 层级（Ⅰ 蓝 / Ⅱ 绿 / Ⅲ 灰）；未分级用中性浅灰，与 Ⅲ 不是同一个色阶。 */
				h("span", { className: "sgg-legendItem sgg-colorLegend" },
					h("span", { className: "sgg-colorSwatch", "data-level": "I", "aria-hidden": "true" }),
					h("span", { className: "sgg-colorSwatch", "data-level": "II", "aria-hidden": "true" }),
					h("span", { className: "sgg-colorSwatch", "data-level": "III", "aria-hidden": "true" }),
					h("span", { className: "sgg-colorSwatch", "data-level": "none", "aria-hidden": "true" }),
				"颜色 = 层级 Ⅰ 主题强调色 · Ⅱ 绿 · Ⅲ 灰（未分级=浅灰）",
				),
				/* #10：颜色与粗细都是 score 的读法，等级用透明度叠加，互不覆盖。 */
				h("span", { className: "sgg-legendItem sgg-scoreLegend", title: "边的颜色与粗细都表示 score：冷色细线=弱，暖色粗线=强" },
					h("span", { className: "sgg-scoreBar", "aria-hidden": "true" }),
					"颜色/粗细 ↔ score：弱 → 强"
				),
				h("span", { className: "sgg-legendItem sgg-widthLegend" },
					EDGE_WIDTH_SAMPLES.map((score, index) => h("svg", {
						key: "wlg-" + index,
						className: "sgg-widthGlyph",
						width: "26",
						height: "10",
						viewBox: "0 0 26 10",
						"aria-hidden": "true"
					}, h("line", { className: "sgg-widthLine", x1: 1, y1: 5, x2: 25, y2: 5, strokeWidth: edgeWidth(score) }))),
					"score 0 → 1"
				),
				h("span", { className: "sgg-legendItem" }, "等级 Ⅰ/Ⅱ/Ⅲ 只叠透明度，不覆盖颜色与粗细"),
				h("span", { className: "sgg-legendItem" }, "呼吸环 = 高亮期刊 · 单击设中心 · 拖拽只移动节点（不换中心）· 双击 = 进入 1 跳视图 · 长按 1 秒 = 层级卡片"),
				h("span", { className: "sgg-legendItem" }, "文字只在中心/选中/悬浮 0.5 秒时出现 · 合作边仅两端已追踪时显示")
			);
		}
		function buildCss() {
			const periodSeconds = BREATH_RING.PERIOD_MS / 1000;
			return [
				".sgg-root{box-sizing:border-box;display:flex;flex-direction:column;gap:16px;height:100%;min-height:0;padding:24px 28px;overflow:auto;background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit}",
				/* 三级 + 未分级改用自有变量，亮/暗各一套；不再直接用 label-dimmed（白底 ~1.2:1 看不见）。 */
				".sgg-root{--sgg-level-1:#0f1115;--sgg-level-2:#1f7a4d;--sgg-level-3:#5b6270;--sgg-level-none:#6f7681}",
				"body[data-ds-dark-theme] .sgg-root,.sgg-root[data-theme='dark']{--sgg-level-1:#f9fafb;--sgg-level-2:#4ade80;--sgg-level-3:#9aa3b2;--sgg-level-none:#6b7280}",
				".sgg-root[data-theme='light']{--sgg-level-1:#0f1115;--sgg-level-2:#1f7a4d;--sgg-level-3:#5b6270;--sgg-level-none:#6f7681}",
				".sgg-title{margin:0;font-size:20px;line-height:28px;font-weight:600;letter-spacing:-.2px}",
				".sgg-subtitle{margin:6px 0 0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary)}",
				/* #11：按钮配色对齐 dsh-mnemon —— 主色实心 + 前景字、次色中性底 + 主色字/描边，不再出现「浅底浅字」。 */
				".sgg-button{appearance:none;box-sizing:border-box;height:32px;padding:0 14px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;cursor:pointer;transition:border-color .16s,background .16s,color .16s}",
				".sgg-button:hover:not(:disabled){border-color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-interactive-bg-hover)}",
				".sgg-button:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}",
				".sgg-button:disabled{opacity:.5;cursor:default}",
				".sgg-button:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}",
				".sgg-button[aria-pressed='true']{border-color:var(--dsw-alias-button-primary-fill);background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}",
				".sgg-button[aria-pressed='true']:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover);border-color:var(--dsw-alias-button-primary-hover)}",
				".sgg-button[data-variant='primary']{border-color:var(--dsw-alias-button-primary-fill);background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}",
				".sgg-button[data-variant='primary']:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover);border-color:var(--dsw-alias-button-primary-hover)}",
				".sgg-button[data-variant='secondary']{border-color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-state-business-primary)}",
				".sgg-button[data-variant='secondary']:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}",
				".sgg-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}",
				".sgg-rightbarAction{display:flex;align-items:center;gap:8px;flex-wrap:wrap}",
				".sgg-rightbarAction .sgg-subtitle{margin:0}",
				".sgg-subtitle[data-tone='error']{color:var(--dsw-alias-state-error-primary)}",
				".sgg-rightbarBox{box-sizing:border-box;display:flex;flex-direction:column;height:100%;min-height:0;overflow:hidden}",
				".sgg-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}",
				".sgg-stat{padding:14px 16px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1)}",
				".sgg-statLabel{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}",
				".sgg-statValue{margin-top:6px;font-size:26px;line-height:32px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary)}",
				".sgg-statHint{margin-top:4px;font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary)}",
				".sgg-section{display:flex;flex-direction:column;gap:10px;min-height:0}",
				".sgg-sectionTitle{font-size:14px;font-weight:600;line-height:22px}",
				".sgg-path{display:flex;flex-direction:column;gap:4px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}",
				".sgg-mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;word-break:break-all;color:var(--dsw-alias-label-secondary)}",
				".sgg-tableWrap{overflow:auto;max-height:44vh;border:0.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1)}",
				".sgg-table{width:100%;border-collapse:collapse;font-size:11.5px;line-height:18px}",
				".sgg-table th{position:sticky;top:0;z-index:1;padding:8px 10px;text-align:left;font-weight:600;white-space:nowrap;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);border-bottom:0.5px solid var(--dsw-alias-border-l2)}",
				".sgg-table td{padding:8px 12px;border-bottom:0.5px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);vertical-align:top}",
				".sgg-table tr:last-child td{border-bottom:0}",
				".sgg-empty{padding:18px 14px;text-align:center;font-size:12px;color:var(--dsw-alias-label-tertiary)}",
				".sgg-pill{display:inline-flex;align-items:center;padding:1px 8px;border-radius:999px;font-size:11px;line-height:17px;white-space:nowrap;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}",
				".sgg-pill[data-status='active']{color:var(--dsw-alias-state-success-primary)}",
				".sgg-pill[data-status='needs_review']{color:var(--dsw-alias-state-warn-primary)}",
				".sgg-pill[data-status='retired']{color:var(--dsw-alias-label-tertiary)}",
				".sgg-notice{padding:10px 12px;border:0.5px solid var(--dsw-alias-border-l2);border-left-width:2px;border-radius:10px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1)}",
				".sgg-notice[data-tone='warn']{border-left-color:var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-state-warn-primary)}",
				".sgg-notice[data-tone='error']{border-left-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}",

				/* ---- ：作者右栏「单位沿革」+「常合作作者」 ---- */
				".sgg-authorProfile{display:flex;flex-direction:column;gap:14px}",
				".sgg-profileBlock{display:flex;flex-direction:column;gap:8px}",
				".sgg-affilGroup{display:flex;flex-direction:column;gap:6px}",
				".sgg-affilGroupTitle{font-size:12px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-secondary)}",
				".sgg-affilList{display:flex;flex-direction:column;gap:8px}",
				".sgg-affilRow{display:flex;flex-direction:column;gap:4px;padding:8px 10px;border:0.5px solid var(--dsw-alias-border-l2);border-left-width:2px;border-left-color:var(--dsw-alias-border-l3);border-radius:10px;background:var(--dsw-alias-bg-layer-1);font-size:12px;line-height:18px}",
				".sgg-affilRow[data-current='1']{border-left-color:var(--dsw-alias-state-success-primary)}",
				".sgg-affilRow[data-year-known='0']{opacity:.9}",
				".sgg-affilRow[data-conflicting='1']{border-left-color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-bg-layer-2)}",
				".sgg-affilHead{display:flex;flex-wrap:wrap;gap:6px;align-items:baseline}",
				".sgg-affilInstitution{font-weight:600;color:var(--dsw-alias-label-primary)}",
				".sgg-affilDept{color:var(--dsw-alias-label-secondary)}",
				".sgg-affilMeta{color:var(--dsw-alias-label-tertiary);font-size:11.5px}",
				".sgg-affilBadges{display:flex;flex-wrap:wrap;gap:6px}",
				".sgg-pill[data-verified='verified']{color:var(--dsw-alias-state-success-primary)}",
				".sgg-pill[data-verified='single_source']{color:var(--dsw-alias-label-secondary)}",
				".sgg-pill[data-verified='unverified']{color:var(--dsw-alias-state-warn-primary)}",
				".sgg-pill[data-verified='conflicting']{color:var(--dsw-alias-state-error-primary)}",
				".sgg-conflictLine{color:var(--dsw-alias-state-error-primary);font-size:11.5px}",
				".sgg-collabRow{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px;padding:6px 8px;border:0.5px solid transparent;border-radius:8px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary)}",
				".sgg-collabRow[data-clickable='1']{cursor:pointer}",
				".sgg-collabRow[data-clickable='1']:hover{background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-border-l2)}",
				".sgg-collabRow[data-clickable='1']:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}",
				".sgg-collabRow[data-clickable='0']{color:var(--dsw-alias-label-tertiary)}",
				".sgg-collabName{font-weight:600}",
				".sgg-collabPapers{color:var(--dsw-alias-state-business-primary);font-variant-numeric:tabular-nums}",
				".sgg-collabYears{color:var(--dsw-alias-label-tertiary);font-size:11.5px}",
				".sgg-collabOffGraph{color:var(--dsw-alias-label-dimmed);font-size:11px}",
				".sgg-foldToggle{margin-top:4px;height:26px;padding:0 10px;font-size:12px}",
				/* ---- graph view ---- */
				".sgg-graphWrap{--sgg-graph-h:62vh;display:flex;align-items:stretch;gap:0;width:100%;min-height:380px}",
				".sgg-graphColumn{display:flex;flex-direction:column;width:100%;min-width:0}",
				".sgg-heightHandle{display:flex;align-items:center;justify-content:center;height:12px;cursor:row-resize;touch-action:none;background:transparent;color:var(--dsw-alias-label-tertiary)}",
				".sgg-heightGrip{display:inline-block;width:44px;height:5px;border-radius:3px;background:var(--dsw-alias-border-l2)}",
				".sgg-heightHandle:hover .sgg-heightGrip,.sgg-heightHandle:focus-visible .sgg-heightGrip{background:var(--dsw-alias-state-business-primary)}",
				".sgg-heightHandle:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}",
				".sgg-canvasBox{position:relative;border:0.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);overflow:hidden;min-height:380px}",
				".sgg-canvas{display:block;width:100%;height:var(--sgg-graph-h,62vh);min-height:380px;max-height:var(--sgg-graph-h,62vh);touch-action:none;cursor:grab;user-select:none}",
				".sgg-canvas[data-dragging='pan']{cursor:grabbing}",
				".sgg-canvas[data-dragging='node']{cursor:grabbing}",
				".sgg-canvasBg{fill:var(--dsw-alias-bg-layer-1)}",
				".sgg-edge{stroke:var(--dsw-alias-label-dimmed);stroke-opacity:.55;fill:none}",
				".sgg-edge[data-override='1']{stroke-dasharray:4 3;stroke-opacity:.9}",
				".sgg-nodeShape{stroke:var(--dsw-alias-bg-layer-1);stroke-width:1.2;fill:var(--dsw-alias-label-tertiary)}",
				/*
				 * #1：论文节点改镂空卷轴 —— 只描边不填充（纸面留白才看得出卷轴），纸面里的横线由 geometry 给出。
				 * #6：类型只决定「底色基线」，颜色改由层级决定（下面 [data-level] 规则）。
				 *   未分级的中性灰用 label-secondary（比 Ⅲ 的 label-dimmed 深一档，两者可区分）。
				 */
				".sgg-nodeShape[data-type='paper']{fill:none;stroke:var(--dsw-alias-label-secondary);stroke-width:1.6}",
				/* #6：羊皮纸上的文字横线加粗到 1.5（原 1.1），小半径下不再糊成一根。 */
				".sgg-nodeShape[data-type='paper'] line{stroke-width:1.5;stroke-linecap:round}",
				".sgg-nodeShape[data-type='author']{fill:var(--dsw-alias-label-secondary)}",
				/* #6：机构不着色 —— 恒中性灰，不吃任何层级色（下面 [data-type='institution'] 再次钉住）。 */
				".sgg-nodeShape[data-type='institution']{fill:var(--dsw-alias-label-tertiary)}",
				".sgg-nodeGroup{cursor:pointer}",
				".sgg-nodeLabel{fill:var(--dsw-alias-label-secondary);font-size:10px;font-family:inherit;pointer-events:none;paint-order:stroke;stroke:var(--dsw-alias-bg-layer-1);stroke-width:2.4px;stroke-linejoin:round}",
				".sgg-halo{fill:none;stroke:var(--dsw-alias-brand-primary);stroke-width:2;stroke-dasharray:3 3;opacity:.9;vector-effect:non-scaling-stroke}",
				".sgg-ring{fill:none;stroke:var(--dsw-alias-state-warn-primary);stroke-width:" + RING_STROKE_WIDTH + "px;vector-effect:non-scaling-stroke;animation:sgg-breath " + periodSeconds + "s ease-in-out infinite}",
				".sgg-ring[data-motion='static']{animation:none;opacity:.7}",
				".sgg-legend{position:absolute;left:10px;bottom:10px;display:flex;gap:12px;flex-wrap:wrap;padding:6px 10px;border-radius:8px;background:var(--dsw-alias-bg-layer-2);font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);pointer-events:none}",
				".sgg-legendItem{display:inline-flex;align-items:center;gap:5px}",
				/* #14：图例里的形状缩略图（与节点同一份几何，不是色块） */
				/* #6：图例里的三个形状缩略图统一中性灰（形状只说类型，颜色留给「颜色 = 层级」那一行）。 */
				".sgg-shapeGlyph{display:inline-block;vertical-align:-3px;margin-right:2px;fill:var(--dsw-alias-label-tertiary);stroke:var(--dsw-alias-label-tertiary);stroke-width:1.2;stroke-linejoin:round;stroke-linecap:round}",
				".sgg-shapeGlyph[data-type='paper']{fill:none;stroke:var(--dsw-alias-label-tertiary);stroke-width:1.3}",
				".sgg-shapeGlyph[data-type='author']{fill:var(--dsw-alias-label-tertiary)}",
				".sgg-shapeGlyph[data-type='institution']{fill:var(--dsw-alias-label-tertiary)}",
				/* #6：颜色图例的四枚色块（Ⅰ 蓝 / Ⅱ 绿 / Ⅲ 灰 / 未分级浅灰）。 */
				".sgg-colorSwatch{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:3px;background:var(--dsw-alias-label-tertiary)}",
				".sgg-colorSwatch[data-level='I']{background:var(--sgg-level-1)}",
				".sgg-colorSwatch[data-level='II']{background:var(--sgg-level-2)}",
				".sgg-colorSwatch[data-level='III']{background:var(--sgg-level-3)}",
				".sgg-colorSwatch[data-level='none']{background:var(--sgg-level-none)}",
				".sgg-scoreBar{display:inline-block;width:66px;height:6px;border-radius:3px;background:linear-gradient(90deg,var(--dsw-alias-state-business-primary) 0%,var(--dsw-alias-state-warn-primary) 100%)}",
				".sgg-widthGlyph{display:inline-block;vertical-align:middle}",
				".sgg-widthLine{stroke:var(--dsw-alias-label-secondary)}",
				".sgg-zoomBar{position:absolute;right:10px;top:10px;display:flex;gap:6px}",
				".sgg-detail{display:flex;flex-direction:column;gap:10px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);padding:12px 14px;min-height:0;overflow:auto;max-height:100%}",
				".sgg-detailTitle{font-size:13px;font-weight:600;line-height:20px;max-width:none;white-space:normal;overflow-wrap:anywhere;word-break:break-word;text-overflow:clip}",
				".sgg-detailTable{display:grid;grid-template-columns:88px minmax(0,1fr);gap:4px 10px;font-size:12px;line-height:18px}",
				".sgg-detailKey{color:var(--dsw-alias-label-tertiary)}",
				".sgg-detailValue{color:var(--dsw-alias-label-primary);word-break:break-word}",
				".sgg-detailValue[data-unknown='1']{color:var(--dsw-alias-label-tertiary)}",
				".sgg-edgeList{display:flex;flex-direction:column;gap:6px;font-size:12px;line-height:18px}",
				".sgg-edgeRow{padding:6px 8px;border-radius:8px;background:var(--dsw-alias-bg-layer-2)}",
				".sgg-edgeMeta{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:17px}",
				".sgg-emptyState{display:flex;flex-direction:column;align-items:flex-start;gap:10px;padding:22px 20px;border:0.5px dashed var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1)}",
				".sgg-emptyTitle{font-size:14px;font-weight:600;line-height:22px;color:var(--dsw-alias-label-primary)}",
				".sgg-emptyHint{font-size:12.5px;line-height:19px;color:var(--dsw-alias-label-secondary);max-width:70ch}",
				".sgg-kbRecord{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px}",
				".sgg-kbOpenList{display:flex;flex-wrap:wrap;align-items:center}",
				".sgg-kbOpenRow{display:inline-flex;align-items:center;gap:6px;margin:0 8px 6px 0}",
				".sgg-kbOpen{appearance:none;padding:1px 7px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:11px;line-height:17px;cursor:pointer}",
				".sgg-kbOpen[data-open='0']{color:var(--dsw-alias-label-secondary)}",
				".sgg-kbOpen:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}",
				/* PDF 右栏打开按钮 / 右栏详情 tab 内的空态 */
				".sgg-pdfOpen{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:6px 0 2px}",
				".sgg-pdfOpen>button{appearance:none;padding:2px 10px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:7px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:11.5px;line-height:19px;cursor:pointer}",
				".sgg-pdfOpen>button[data-open='0']{color:var(--dsw-alias-label-secondary);cursor:not-allowed;opacity:.7}",
				".sgg-detailTab{display:flex;flex-direction:column;gap:10px;padding:2px}",
				".sgg-detailTab[data-visible='0']{padding:10px}",
				"@keyframes sgg-breath{0%{opacity:" + BREATH_RING.OPACITY_LOW + "}50%{opacity:" + BREATH_RING.OPACITY_HIGH + "}100%{opacity:" + BREATH_RING.OPACITY_LOW + "}}",
				"@media (prefers-reduced-motion: reduce){.sgg-ring{animation:none;opacity:.7}}",
				/* ----  A1: 文本盒 / 层级描边 / 搜索 / 层级弹窗 ---- */
				".sgg-nodeText{pointer-events:none}",
				/* #3：悬浮卡（只读信息卡，和层级弹窗是两回事） */
				".sgg-hoverCard{pointer-events:none}",
				".sgg-hoverCardBg{fill:var(--dsw-alias-bg-layer-1);fill-opacity:.96;stroke:var(--dsw-alias-border-l3);stroke-width:.8}",
				".sgg-hoverCardLine{fill:var(--dsw-alias-label-secondary);font-size:10px}",
				".sgg-textBg{fill:var(--dsw-alias-bg-layer-1);fill-opacity:.86;stroke:var(--dsw-alias-border-l2);stroke-width:.6}",
				".sgg-textLine{fill:var(--dsw-alias-label-secondary);font-family:inherit;paint-order:stroke;stroke:var(--dsw-alias-bg-layer-1);stroke-width:2px;stroke-linejoin:round}",
				".sgg-textLine[data-bold='1']{fill:var(--dsw-alias-label-primary);font-weight:600}",
				/*
				 * #6：颜色 = 层级，且按类型换「用色位置」：
				 *   作者 = 填充（人形实心块，填层级色），论文 = 描边（镂空卷轴只能靠描边），机构 = 不着色。
				 *   三级色：Ⅰ 蓝（brand）/ Ⅱ 绿（state-success）/ Ⅲ 灰（label-dimmed）。
				 */
				".sgg-nodeShape[data-type='author'][data-level='I']{fill:var(--sgg-level-1)}",
				".sgg-nodeShape[data-type='author'][data-level='II']{fill:var(--sgg-level-2)}",
				".sgg-nodeShape[data-type='author'][data-level='III']{fill:var(--sgg-level-3)}",
				".sgg-nodeShape[data-type='paper'][data-level='I']{stroke:var(--sgg-level-1);stroke-width:2.2}",
				".sgg-nodeShape[data-type='paper'][data-level='II']{stroke:var(--sgg-level-2);stroke-width:1.9}",
				".sgg-nodeShape[data-type='paper'][data-level='III']{stroke:var(--sgg-level-3);stroke-width:1.6}",
				/* #6：机构不吃层级色 —— 放在层级规则之后，同特异性下覆盖回来（不着色是硬要求）。 */
				".sgg-nodeShape[data-type='institution'][data-level='I'],.sgg-nodeShape[data-type='institution'][data-level='II'],.sgg-nodeShape[data-type='institution'][data-level='III']{fill:var(--dsw-alias-label-tertiary);stroke:var(--dsw-alias-bg-layer-1);stroke-width:1.2}",
				".sgg-nodeGroup[data-center='1'] .sgg-nodeShape{stroke:var(--dsw-alias-brand-primary);stroke-width:3}",
				".sgg-centerRing{fill:none;stroke:var(--dsw-alias-brand-primary);stroke-opacity:.55;stroke-width:1.6;vector-effect:non-scaling-stroke}",
				".sgg-pinDot{fill:var(--dsw-alias-label-secondary)}",
				// 追踪角标：固定左下象限，整个落在呼吸环内沿之内（几何见 trackBadgeClearance）
				".sgg-trackDot{fill:var(--dsw-alias-label-primary);stroke:var(--dsw-alias-bg-layer-1);stroke-width:0.9}",
				".sgg-statusGrid{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:4px 10px;margin:6px 0 8px}",
				".sgg-statusKey{color:var(--dsw-alias-label-secondary);font-size:12px}",
				".sgg-statusValue{color:var(--dsw-alias-label-primary);font-size:12px;overflow-wrap:anywhere}",
				".sgg-statusValue[data-never-run='1']{color:var(--dsw-alias-label-tertiary)}",
				".sgg-routeTable{display:flex;flex-direction:column;gap:4px;margin:6px 0}",
				".sgg-routeRow{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr) minmax(0,1fr) 56px minmax(0,0.9fr);gap:6px;font-size:12px;align-items:baseline}",
				".sgg-routeHead{color:var(--dsw-alias-label-secondary)}",
				".sgg-routeCell{overflow-wrap:anywhere}",
				".sgg-missingKey{color:var(--dsw-alias-state-warn-primary);font-size:12px}",
				".sgg-edge[data-level='II']{stroke-opacity:.6}",
				".sgg-edge[data-level='III']{stroke-opacity:.35}",
				".sgg-edge[data-level='none']{stroke-opacity:.18}",
				".sgg-legend{pointer-events:auto;flex-wrap:wrap;max-width:calc(100% - 20px)}",
				".sgg-legendTier{appearance:none;display:inline-flex;align-items:center;gap:5px;padding:1px 6px;border:0.5px solid transparent;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:16px;cursor:pointer}",
				".sgg-legendTier[aria-pressed='true']{border-color:var(--dsw-alias-border-l2)}",
				".sgg-legendTier[aria-pressed='false']{opacity:.45;text-decoration:line-through}",
				".sgg-tierSwatch[data-level='I']{background:var(--sgg-level-1)}",
				".sgg-tierSwatch[data-level='II']{background:var(--sgg-level-2)}",
				".sgg-tierSwatch[data-level='III']{background:var(--sgg-level-3)}",
				".sgg-tierSwatch[data-level='none']{background:var(--sgg-level-none)}",
				".sgg-graphTools{display:flex;align-items:center;gap:12px;flex-wrap:wrap}",
				".sgg-search{position:relative;display:flex;flex:1;min-width:260px;max-width:420px}",
				".sgg-searchInput{box-sizing:border-box;width:100%;height:32px;padding:0 10px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px}",
				".sgg-searchInput:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}",
				".sgg-searchList{position:absolute;left:0;right:0;top:36px;z-index:5;display:flex;flex-direction:column;gap:2px;padding:4px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2);max-height:280px;overflow:auto}",
				".sgg-searchItem{display:flex;flex-direction:column;gap:1px;padding:6px 8px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:11.5px;text-align:left;cursor:pointer}",
				".sgg-searchItem[data-active='1']{background:var(--dsw-alias-interactive-bg-hover)}",
				".sgg-searchName{font-weight:500}",
				".sgg-searchWhy{font-size:10.5px;color:var(--dsw-alias-label-tertiary)}",
				".sgg-searchEmpty{padding:10px;font-size:12px;color:var(--dsw-alias-label-tertiary)}",
				".sgg-popupBackdrop{position:fixed;inset:0;z-index:30;display:flex;align-items:center;justify-content:center;background:var(--dsw-alias-interactive-bg-hover)}",
				".sgg-tierPopup{display:flex;flex-direction:column;gap:8px;min-width:280px;padding:16px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 12px 40px var(--dsw-alias-border-l2)}",
				".sgg-tierTitle{font-size:12.5px;font-weight:600;line-height:19px;color:var(--dsw-alias-label-primary);white-space:normal;overflow-wrap:anywhere}",
				".sgg-tierRow{display:flex;align-items:center;gap:8px;font-size:12px;line-height:20px;color:var(--dsw-alias-label-secondary);cursor:pointer}",
				".sgg-tierRow[data-disabled='true']{opacity:.5;cursor:default}",
				".sgg-tierCount{margin-left:auto;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary)}",
				".sgg-tierActions{display:flex;gap:8px;justify-content:flex-end;margin-top:4px}",
				".sgg-tierHint{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);max-width:320px;white-space:normal}",
				".sgg-tierEmptyHint{color:var(--dsw-alias-state-warn-primary)}",
				".sgg-proposalsPanel{display:flex;flex-direction:column;gap:8px;margin-top:8px;padding:12px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2)}",
				".sgg-proposalsHead{display:flex;align-items:center;gap:8px}",
				".sgg-proposalsTitle{font-size:12.5px;font-weight:600;color:var(--dsw-alias-label-primary)}",
				".sgg-proposalsHead .sgg-button{margin-left:auto}",
				".sgg-proposalsNote{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}",
				".sgg-proposalsEmpty{font-size:11.5px;color:var(--dsw-alias-label-tertiary)}",
				".sgg-proposalsError{font-size:11.5px;color:var(--dsw-alias-state-warn-primary)}",
				".sgg-proposalsList{display:flex;flex-direction:column;gap:8px;max-height:260px;overflow:auto}",
				".sgg-proposalRow{display:flex;flex-direction:column;gap:3px;padding:6px 8px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:8px}",
				".sgg-proposalMeta{font-size:11px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}",
				".sgg-proposalDiff{margin:0;padding-left:16px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-primary)}",
				".sgg-proposalPath{font-size:10.5px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}",
				".sgg-proposalHint{font-size:10.5px;color:var(--dsw-alias-label-tertiary)}",
				".sgg-foldNote{position:absolute;left:10px;top:10px;padding:4px 8px;border-radius:6px;background:var(--dsw-alias-bg-layer-2);font-size:11px;line-height:16px;color:var(--dsw-alias-state-warn-primary)}",
				".sgg-notice[data-tone='info']{border-left-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-secondary)}",
				".sgg-editor{display:flex;flex-direction:column;gap:8px;border-top:0.5px solid var(--dsw-alias-border-l2);padding-top:10px}",
				".sgg-editRow{display:grid;grid-template-columns:64px minmax(0,1fr) 72px;gap:8px;align-items:start}",
				".sgg-editLabel{font-size:12px;line-height:28px;color:var(--dsw-alias-label-secondary)}",
				".sgg-input,.sgg-textarea,.sgg-select{box-sizing:border-box;width:100%;min-height:28px;padding:4px 8px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px}",
				".sgg-textarea{resize:vertical;line-height:18px}",
				".sgg-input:focus-visible,.sgg-textarea:focus-visible,.sgg-select:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}",
				".sgg-roleList{display:flex;flex-direction:column;gap:6px}",
				".sgg-roleRow{display:grid;grid-template-columns:minmax(0,1fr) 132px;gap:8px;align-items:center}",
				".sgg-roleId{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);white-space:normal;overflow-wrap:anywhere}",
				".sgg-tracking{display:flex;flex-direction:column;gap:6px;border-top:0.5px solid var(--dsw-alias-border-l2);padding-top:10px}",
				".sgg-trackingHead{display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}",
				".sgg-trackingState{font-size:12px;font-weight:600;color:var(--dsw-alias-label-tertiary)}",
				".sgg-trackingState[data-on='1']{color:var(--dsw-alias-state-success-primary,var(--dsw-alias-brand-primary))}",
				".sgg-trackingMeta{font-size:11.5px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}",
				".sgg-trackingMeta[data-tone='error']{color:var(--dsw-alias-state-error-primary)}",
				".sgg-trackingActions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}",
				".sgg-toast{display:flex;gap:8px;align-items:center;padding:6px 10px;border-radius:8px;border:0.5px solid var(--dsw-alias-border-l2);border-left-width:2px;background:var(--dsw-alias-bg-layer-2);font-size:12px;color:var(--dsw-alias-label-secondary)}",
				".sgg-toast[data-tone='ok']{border-left-color:var(--dsw-alias-brand-primary)}",
				".sgg-toast[data-tone='warn']{border-left-color:var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-state-warn-primary)}",
				".sgg-toast[data-tone='error']{border-left-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}",
				".sgg-toastText{flex:1 1 auto}",
				".sgg-toastClose{border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;padding:0 2px}",
				".sgg-conflict{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border:0.5px solid var(--dsw-alias-state-warn-primary);border-left-width:2px;border-radius:10px;background:var(--dsw-alias-bg-layer-1)}",
				".sgg-conflictTitle{font-size:12.5px;font-weight:600;color:var(--dsw-alias-state-warn-primary)}",
				".sgg-conflictRow{display:flex;gap:8px;align-items:baseline;font-size:12px;color:var(--dsw-alias-label-secondary)}",
				".sgg-conflictKey{min-width:66px;color:var(--dsw-alias-label-tertiary)}",
				".sgg-code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;word-break:break-all}",
				".sgg-conflictHint{font-size:11.5px;color:var(--dsw-alias-label-tertiary)}",
				".sgg-conflictActions{display:flex;gap:8px;justify-content:flex-end}",
				/* ----  B：#8 三块横排 · #12 分栏 · #7 期刊管理 · #13 浮窗 · #18 正文编辑器 ---- */
				".sgg-board{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;align-items:start}",
				".sgg-card{position:relative;z-index:0;display:flex;flex-direction:column;gap:8px;min-width:0;padding:12px 14px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);isolation:isolate}",
				".sgg-card>.sgg-section{gap:8px}",
				".sgg-cardTitle{font-size:13px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-primary)}",
				".sgg-cardActions{display:flex;gap:8px;flex-wrap:wrap}",
				".sgg-cardHint{font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-tertiary)}",
				".sgg-statButton{appearance:none;position:relative;display:flex;flex-direction:column;align-items:flex-start;gap:0;width:100%;text-align:left;font:inherit;color:var(--dsw-alias-label-primary);cursor:pointer}",
				".sgg-statButton:hover{border-color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-interactive-bg-hover)}",
				".sgg-statButton:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}",
				".sgg-statCaret{position:absolute;right:12px;top:12px;font-size:11px;line-height:12px;color:var(--dsw-alias-label-tertiary);transition:transform .16s}",
				".sgg-statButton[aria-expanded='true'] .sgg-statCaret{transform:rotate(90deg);color:var(--dsw-alias-brand-primary)}",
				".sgg-canvasPane{display:flex;min-width:0;flex-basis:0;flex-shrink:1}",
				".sgg-canvasPane>.sgg-canvasBox{flex:1 1 auto;min-width:0}",
				".sgg-detailPane{display:flex;min-width:0;flex-basis:0;flex-shrink:1;height:var(--sgg-graph-h,62vh);min-height:0}",
				".sgg-detailPane>.sgg-detail{flex:1 1 auto;min-height:0}",
				".sgg-split{flex:0 0 8px;display:flex;align-items:center;justify-content:center;cursor:col-resize;touch-action:none;background:transparent;color:var(--dsw-alias-label-tertiary)}",
				".sgg-splitGrip{display:inline-flex;align-items:center;justify-content:center;width:5px;height:44px;border-radius:3px;background:var(--dsw-alias-border-l2);font-size:9px;line-height:9px}",
				".sgg-split:hover .sgg-splitGrip,.sgg-split:focus-visible .sgg-splitGrip{background:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-label-primary-foreground)}",
				".sgg-split:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}",
				".sgg-infoBackdrop{position:fixed;inset:0;z-index:40;display:flex;align-items:center;justify-content:center;padding:24px;background:var(--dsw-alias-interactive-bg-hover)}",
				".sgg-infoPanel{box-sizing:border-box;display:flex;flex-direction:column;gap:10px;width:min(1040px,100%);max-height:min(86vh,860px);padding:16px 18px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 16px 48px var(--dsw-alias-border-l2);overflow:hidden}",
				".sgg-infoHead{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}",
				".sgg-infoTabs{display:flex;gap:8px;flex-wrap:wrap;min-width:0}",
				".sgg-infoTitle{flex:1 1 240px;min-width:0;font-size:13px;font-weight:600;line-height:20px;white-space:normal;overflow-wrap:anywhere;word-break:break-word;max-width:none;text-overflow:clip}",
				".sgg-infoPanel .sgg-button{font-size:12px}",
				".sgg-hopSelect{width:auto;min-width:132px;font-size:12px}",
				".sgg-hopField{display:inline-flex;align-items:center;gap:6px}",
				".sgg-infoScroll{min-height:0;overflow:auto;border:0.5px solid var(--dsw-alias-border-l2);border-radius:10px}",
				".sgg-infoHint{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}",
				/* #6：表头排序 + 每表筛选框；#5：浮窗内的期刊统计条。 */
				".sgg-infoTableWrap{display:flex;flex-direction:column;min-height:0}",
				".sgg-tableBar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 12px;border-bottom:0.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}",
				".sgg-tableBar .sgg-searchInput{flex:1 1 240px;max-width:420px}",
				".sgg-tableCount{font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}",
				".sgg-sortHeader{appearance:none;display:inline-flex;align-items:center;gap:4px;padding:0;border:0;background:transparent;color:inherit;font:inherit;font-weight:600;cursor:pointer}",
				".sgg-sortHeader:hover{color:var(--dsw-alias-label-primary)}",
				".sgg-sortHeader:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px;border-radius:4px}",
				".sgg-sortHeader[data-direction='asc'],.sgg-sortHeader[data-direction='desc']{color:var(--dsw-alias-state-business-primary)}",
				".sgg-sortCaret{font-size:9px;line-height:9px;color:var(--dsw-alias-label-tertiary)}",
				".sgg-infoClose{appearance:none;flex:0 0 auto;width:26px;height:26px;padding:0;border:0.5px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:16px;line-height:24px;cursor:pointer}",
				".sgg-infoClose:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}",
				".sgg-infoClose:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}",
				".sgg-journalStats{display:flex;gap:14px;flex-wrap:wrap;padding:8px 12px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2);font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}",
				".sgg-journalStat{white-space:nowrap}",
				".sgg-journals{display:flex;flex-direction:column;gap:10px;min-height:0}",
				".sgg-journalSearch{display:flex;align-items:center;gap:10px;flex-wrap:wrap}",
				".sgg-journalSearch .sgg-searchInput{flex:1 1 260px;max-width:420px}",
				".sgg-candidateList{display:flex;flex-direction:column;gap:4px;max-height:34vh;overflow:auto;padding:6px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2)}",
				".sgg-candidate{appearance:none;display:grid;grid-template-columns:minmax(0,1.6fr) 96px minmax(0,1.2fr) minmax(0,1fr);gap:8px;align-items:baseline;padding:6px 8px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:11.5px;text-align:left;cursor:pointer}",
				".sgg-candidate:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}",
				".sgg-candidate:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}",
				".sgg-candidate[data-in-list='1']{opacity:.72}",
				".sgg-candidateName{font-weight:500;word-break:break-word}",
				".sgg-candidateMeta{font-size:10.5px;line-height:15px;color:var(--dsw-alias-label-tertiary);word-break:break-word}",
				".sgg-candidateWhy{grid-column:1 / -1;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}",
				".sgg-statusSelect{min-height:24px;width:auto;padding:1px 6px;font-size:11.5px}",
				".sgg-markdown{display:flex;flex-direction:column;gap:8px}",
				".sgg-markdownView{max-height:22vh;overflow:auto;margin:0;padding:8px 10px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;line-height:17px;white-space:pre-wrap;color:var(--dsw-alias-label-secondary)}",
				".sgg-markdownEditor{min-height:180px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:18px}",
				".sgg-recordActions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}",
				/* ---- ：视觉权重 / 设置页 / 分区布局 / 固定（只用主题令牌，无硬编码颜色） ---- */
				".sgg-nodeHit{pointer-events:all}",
				".sgg-nodeBody{transition:opacity .2s ease}",
				".sgg-bandRect{fill:var(--dsw-alias-bg-layer-2);stroke:var(--dsw-alias-border-l2);stroke-width:1;stroke-dasharray:4 6;opacity:.55}",
				".sgg-bandLabel{fill:var(--dsw-alias-label-tertiary);font-size:11px;letter-spacing:.08em}",
				".sgg-paneTabs{display:flex;gap:6px;align-items:center;padding:2px 0 4px}",
				".sgg-paneTab{appearance:none;padding:4px 12px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}",
				".sgg-paneTab:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}",
				".sgg-paneTab:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}",
				".sgg-paneTab[data-active='1']{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2)}",
				".sgg-paneBody{display:flex;flex-direction:column;gap:12px}",
				".sgg-addPane{display:flex;flex-direction:column;gap:12px}",
				".sgg-addSection{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1)}",
				".sgg-addControls{display:flex;flex-wrap:wrap;gap:8px;align-items:center}",
				".sgg-addInput{flex:1 1 260px;min-width:0}",
				".sgg-addName{flex:1 1 200px;min-width:0}",
				".sgg-addPath{flex:1 1 320px;min-width:0}",
				".sgg-addTextarea{width:100%;min-height:96px;resize:vertical;box-sizing:border-box;padding:8px 10px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px}",
				".sgg-addFile{font:inherit;font-size:12px;color:var(--dsw-alias-label-secondary)}",
				".sgg-addTable{display:flex;flex-direction:column;gap:2px;max-height:320px;overflow:auto}",
				".sgg-addRow{display:grid;grid-template-columns:34px minmax(0,1.6fr) 64px 96px minmax(0,1.6fr);gap:8px;align-items:center;padding:4px 6px;border-radius:8px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}",
				".sgg-addRow.sgg-addHead{font-weight:600;color:var(--dsw-alias-label-primary)}",
				".sgg-addRow[data-status='add']{color:var(--dsw-alias-label-primary)}",
				".sgg-addRow[data-status='exists'] .sgg-addStatus{color:var(--dsw-alias-state-business-primary)}",
				".sgg-addRow[data-status='unsupported'] .sgg-addStatus,.sgg-addRow[data-status='failed'] .sgg-addStatus{color:var(--dsw-alias-state-error-primary)}",
				".sgg-addRow[data-status='limit'] .sgg-addStatus{color:var(--dsw-alias-label-tertiary)}",
				".sgg-addLocked{color:var(--dsw-alias-label-tertiary)}",
				".sgg-addIdent{overflow-wrap:anywhere}",
				".sgg-addNote{overflow-wrap:anywhere;color:var(--dsw-alias-label-tertiary)}",
				".sgg-addConfirm{display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding:10px 12px;border:0.5px solid var(--dsw-alias-state-business-primary);border-radius:12px;background:var(--dsw-alias-bg-layer-2);font-size:12px;line-height:18px}",
				/* C3-1：右栏整图 tab —— 撑满右栏高度，画布自己量尺寸。 */
				".sgg-detailTab[data-visible='1']{min-height:100%}",
				".sgg-settings{display:flex;flex-direction:column;gap:10px;padding:12px 14px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1)}",
				".sgg-settingsHead{display:flex;flex-direction:column;gap:4px}",
				".sgg-settingsTitle{margin:0;font-size:14px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-primary)}",
				".sgg-switchRow{display:flex;align-items:center;gap:14px;justify-content:space-between;padding:8px 10px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2)}",
				".sgg-switchText{display:flex;flex-direction:column;gap:2px;min-width:0}",
				".sgg-switchLabel{font-size:12.5px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-primary)}",
				".sgg-switchHint{font-size:11px;line-height:15px;color:var(--dsw-alias-label-tertiary);word-break:break-word}",
				".sgg-switch{appearance:none;flex:0 0 auto;position:relative;width:44px;height:24px;padding:0;border:0.5px solid var(--dsw-alias-border-l2);border-radius:999px;background:var(--dsw-alias-bg-layer-1);cursor:pointer;transition:background .18s ease}",
				".sgg-switch[data-on='1']{background:var(--dsw-alias-state-business-primary)}",
				".sgg-switch:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}",
				".sgg-switchKnob{position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:50%;background:var(--dsw-alias-label-primary);transition:transform .18s ease}",
				".sgg-switch[data-on='1'] .sgg-switchKnob{transform:translateX(20px);background:var(--dsw-alias-bg-layer-1)}",
				".sgg-opacityRow{display:flex;align-items:center;gap:12px;flex-wrap:wrap}",
				".sgg-slider{flex:1 1 220px;accent-color:var(--dsw-alias-state-business-primary)}",
				".sgg-settingsMeta{display:flex;gap:14px;flex-wrap:wrap;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}",
				".sgg-settingsError{font-size:11.5px;line-height:17px;color:var(--dsw-alias-state-error-primary)}",
				"@media (max-width:1180px){.sgg-board{gap:10px}}",
				"@media (max-width:980px){.sgg-graphWrap{flex-direction:column;--sgg-graph-h:52vh}.sgg-detailPane{height:52vh}.sgg-split{display:none}}",
				"@media (max-width:760px){.sgg-board{grid-template-columns:minmax(0,1fr)}}",
				/* 齿轮按钮 + 设置悬浮窗。 */
				".sgg-gearButton{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:0.5px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}",
				".sgg-gearButton:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}",
				".sgg-gearButton[data-open='1']{color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}",
				".sgg-gearGlyph{display:block}",
				/* C2-1：标题行 —— 齿轮与「追踪节点图」标题同一行、垂直居中，窄屏不换行（标题省略号）。 */
				".sgg-titleRow{display:flex;align-items:center;gap:8px;flex-wrap:nowrap;min-width:0;max-width:100%}",
				".sgg-titleRow .sgg-title{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin:0}",
				".sgg-titleRow .sgg-gearButton{flex:0 0 auto}",
				/* C2-2：「半透明分档」并入「透明度」—— 两条透明度滑杆渲染在原「半透明程度」的位置。 */
				".sgg-settingsPaneTitle{margin:0 0 2px;font-size:13px;font-weight:600}",
				".sgg-opacitySliders{display:flex;flex-direction:column;gap:8px}",
				/* C2-6：跟踪数量输入框（禁用态也保持同样尺寸，避免布局跳动）。 */
				".sgg-numberInput{width:74px;padding:2px 6px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:6px;background:transparent;color:inherit;font:inherit}",
				".sgg-numberInput:disabled{opacity:.55;cursor:not-allowed}",
				".sgg-limitsRow{display:flex;align-items:center;gap:8px;flex-wrap:wrap}",
				/* C2-7：未入库 / 无 PDF 节点的「公开渠道信息」段。 */
				".sgg-publicInfo{display:flex;flex-direction:column;gap:6px;margin-bottom:8px}",
				".sgg-publicInfo .sgg-detailTable{margin:0}",
				".sgg-settingsBackdrop{position:fixed;inset:0;z-index:70;background:rgba(0,0,0,.18)}",
				".sgg-settingsWindow{position:fixed;top:64px;right:28px;z-index:71;display:flex;flex-direction:column;gap:12px;width:min(440px,calc(100vw - 48px));max-height:78vh;overflow:auto;padding:14px 16px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 18px 48px rgba(0,0,0,.24)}",
				".sgg-settingsWindowHead{display:flex;align-items:center;justify-content:space-between;gap:10px}",
				".sgg-settingsClose{width:24px;height:24px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:16px;line-height:1;cursor:pointer}",
				".sgg-settingsClose:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}",
				".sgg-settingsBlock{display:flex;flex-direction:column;gap:10px;padding-top:10px;border-top:0.5px solid var(--dsw-alias-border-l2)}",
				".sgg-settingsBlockTitle{font-size:12px;font-weight:600;line-height:18px;color:var(--dsw-alias-label-primary);margin:0}",
				".sgg-settingsRow{grid-template-columns:minmax(0,1fr) 148px 44px}",
				".sgg-settingsRowValue{font-variant-numeric:tabular-nums;text-align:right}",
				"@media (max-width:720px){.sgg-stats{grid-template-columns:1fr}}"
			].join("");
		}

		const CSS = buildCss();

		function ensureStyle() {
			if (typeof document === "undefined") return;
			if (document.getElementById(STYLE_ID) !== null) return;
			const tag = document.createElement("style");
			tag.id = STYLE_ID;
			tag.textContent = CSS;
			(document.head ?? document.documentElement).appendChild(tag);
		}

		async function fetchJson(path) {
			const response = await fetch(API_PREFIX + path, {
				headers: { accept: "application/json" },
				cache: "no-store"
			});
			const text = await response.text();
			let body = null;
			try {
				body = text.length > 0 ? JSON.parse(text) : null;
			} catch {
				body = null;
			}
			if (!response.ok) {
				const described = body && body.error && typeof body.error.message === "string" ? body.error.message : "HTTP " + response.status;
				const error = new Error(described);
				error.status = response.status;
				throw error;
			}
			return body;
		}

		/* ---- Phase 4: 入库状态（只读 GET /kb-status） ---- */

		const KB_STATUS_LABEL = { ingested: "已入库", partial: "部分入库", absent: "未入库", unknown: "状态未知" };
		const KB_STATUS_TONE = { ingested: "ok", partial: "warn", absent: "muted", unknown: "warn" };


		/* ----   资源地址与 paper id 归一化 ---- */

		const FILE_ADDRESS_PREFIX = "dsh-resource://file/";
		/* 仅当宿主没回 kb_root 时兜底；正常路径一律取自 /kb-status 的 kb_root。 */
		const KB_ROOT_FALLBACK = "/kb";
		/* 宿主 buildKbStatus 的同一正则（PAPER_ID_RE）：客户端先自检，不把必然 400 的请求发出去。 */
		const HOST_PAPER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
		const PAPER_ID_SOURCE = HOST_PAPER_ID_RE.source;

		/**
		 * Mirror of dsh-util-workspace-path's encodeSegment: encodeURIComponent keeps
		 * ":" so Windows drive letters survive; "/" is the separator and never encoded.
		 */
		function encodeAddressSegment(segment) {
			return encodeURIComponent(String(segment)).replace(/%3A/gi, ":");
		}

		function encodeAddressPath(path) {
			return String(path).split("/").map(encodeAddressSegment).join("/");
		}

		/**
		 * Mirror of dsh-util-workspace-path's sessionFileAddress. The right sidebar's
		 * document preview refuses an "absolute" address (it carries no Session to read
		 * under), so the only openable shape is file/session/<sessionId>/<path> — even for
		 * an absolute path, which becomes session/<id>//path/to/file and is parsed back
		 * to its absolute path on the host side.
		 */
		function sessionFileAddress(sessionId, path) {
			const session = encodeAddressSegment(sessionId);
			const normalized = String(path).replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
			return FILE_ADDRESS_PREFIX + "session/" + session + "/" + encodeAddressPath(normalized);
		}

		/** POSIX absolute path with "." / ".." / "//" collapsed; null when not absolute. */
		function normalizeAbsolutePath(value) {
			if (typeof value !== "string") return null;
			const raw = value.trim();
			if (raw === "" || raw.indexOf("\0") >= 0 || raw.indexOf("\\") >= 0 || raw.charAt(0) !== "/") return null;
			const stack = [];
			for (const segment of raw.split("/")) {
				if (segment === "" || segment === ".") continue;
				if (segment === "..") {
					if (stack.length === 0) return null;
					stack.pop();
					continue;
				}
				stack.push(segment);
			}
			return "/" + stack.join("/");
		}

		/**
		 * Join a record / artifact path to the host root and refuse anything that is not
		 * under it. Allowed: <kb>/ and <kb>/scholar_graph/ (segment boundary, so
		 * <kb>/scholar_graphx is rejected). Returns { ok, absPath } or { ok:false, code, message }.
		 */
		function kbPathModel(path, kbRoot) {
			const root = normalizeAbsolutePath(typeof kbRoot === "string" && kbRoot !== "" ? kbRoot : KB_ROOT_FALLBACK);
			if (root === null) return { ok: false, code: "bad-root", message: "知识库根路径不可用", absPath: null };
			const candidate = typeof path === "string" && path.charAt(0) === "/" ? path : root + "/" + String(path ?? "");
			const absPath = normalizeAbsolutePath(candidate);
			if (absPath === null) return { ok: false, code: "bad-path", message: "路径为空或不是绝对路径", absPath: null };
			if (absPath !== root && absPath.indexOf(root + "/") !== 0) {
				return { ok: false, code: "outside-kb", message: "路径不在知识库内：" + absPath, absPath };
			}
			const scope = absPath === root ? "kb" : (absPath.indexOf(root + "/scholar_graph/") === 0 ? "scholar_graph" : "kb");
			return { ok: true, code: null, message: null, absPath, scope };
		}

		/** Path -> { absPath, address } for tab.actions.openResource, or a refusal reason. */
		function openTargetFor(path, options) {
			const opts = options === null || options === undefined ? {} : options;
			const resolved = kbPathModel(path, opts.kbRoot);
			if (resolved.ok !== true) return resolved;
			const sessionId = typeof opts.sessionId === "string" && opts.sessionId !== "" ? opts.sessionId : null;
			if (sessionId === null) {
				return { ok: false, code: "no-session", message: "没有会话 id：只能复制路径", absPath: resolved.absPath };
			}
			return {
				ok: true,
				code: null,
				message: null,
				absPath: resolved.absPath,
				scope: resolved.scope,
				address: sessionFileAddress(sessionId, resolved.absPath)
			};
		}

		/**
		 * Graph node -> the "paper" query value. Node ids carry a "paper:" type prefix
		 * (graph.json: "paper:10-9999-fixture-5") while the route accepts only the
		 * bare slug, so the prefix is stripped here; a non-paper node (or an id the host
		 * regex would reject) yields null -> no request at all.
		 */
		function paperIdOf(node) {
			if (node === null || node === undefined || node.type !== "paper") return null;
			const id = typeof node.id === "string" ? node.id : "";
			if (id.slice(0, "paper:".length) !== "paper:") return null;
			const slug = id.slice("paper:".length);
			return HOST_PAPER_ID_RE.test(slug) ? slug : null;
		}

		function kbStatusModel(data) {
			if (data === null || data === undefined || typeof data !== "object") return null;
			const status = typeof data.status === "string" ? data.status : "unknown";
			const artifacts = data.artifacts && typeof data.artifacts === "object" ? data.artifacts : {};
			const kbRoot = typeof data.kb_root === "string" && data.kb_root !== "" ? data.kb_root : null;
			const record = typeof data.record === "string" && data.record !== "" ? data.record : null;
			/* record is relative to <kb>/scholar_graph (sg_kb_link.py kb_rel_sg), unlike artifacts. */
			const sgRoot = (kbRoot === null ? KB_ROOT_FALLBACK : kbRoot) + "/scholar_graph";
			const artifactRows = Object.keys(artifacts).map((kind) => {
				const raw = artifacts[kind] && typeof artifacts[kind] === "object" ? artifacts[kind] : {};
				const rel = typeof raw.path === "string" && raw.path !== "" ? raw.path : null;
				const realpath = typeof raw.realpath === "string" && raw.realpath !== "" ? raw.realpath : null;
				return {
					kind,
					present: raw.present === true,
					path: rel,
					bytes: typeof raw.bytes === "number" ? raw.bytes : null,
					absPath: realpath !== null ? realpath : (rel === null || kbRoot === null ? null : kbRoot + "/" + rel)
				};
			});
			return {
				status,
				label: KB_STATUS_LABEL[status] ?? status,
				tone: KB_STATUS_TONE[status] ?? "muted",
				citekey: typeof data.citekey === "string" ? data.citekey : null,
				conflict: data.citekey_conflict === true,
				kbRoot,
				recordPath: record === null ? null : (record.charAt(0) === "/" ? record : sgRoot + "/" + record),
				artifactRows,
				gaps: Array.isArray(data.gaps) ? data.gaps.map((gap) => ({
					code: String(gap.code ?? "gap"),
					message: String(gap.message ?? ""),
					cause: typeof gap.cause === "string" ? gap.cause : null
				})) : [],
				actions: Array.isArray(data.next_actions) ? data.next_actions.map((action) => ({
					id: String(action.action ?? ""),
					label: String(action.label ?? action.action ?? ""),
					safe: action.safe !== false,
					path: typeof action.path === "string" ? action.path : null
				})) : [],
				warnings: Array.isArray(data.warnings) ? data.warnings.map((item) => String(item.code ?? item.message ?? item)) : []
			};
		}


		function kbActionText(action, paperId, model) {
			const id = paperId ?? "<paper_id>";
			if (action.id === "ingest-with-pdf" || action.id === "ingest-needs-pdf") {
				const pdf = action.path === null ? "# 先用 --pdf <本地PDF> 指定来源" : "# PDF: " + action.path;
				return "sg_cli.py ingest run --paper " + id + " --yes\n" + pdf;
			}
			if (action.id === "fetch-oa-candidates") {
				return "sg_cli.py ingest oa-candidates --paper " + id + " --json";
			}
			if (action.id === "run-summary-pipeline") {
				const key = model && model.citekey ? model.citekey : "<citekey>";
				return "python scripts/slice_extract.py --citekey " + key + " --results-dir /tmp/r4_" + key + "\n"
					+ "python scripts/assemble_summary.py --citekey " + key + " --extraction /tmp/r4_" + key + "/<file>.json";
			}
			const present = model ? model.artifactRows.filter((row) => row.present && row.path !== null).map((row) => row.path) : [];
			return present.length > 0 ? present.join("\n") : "10_literature/";
		}

		function copyText(text) {
			try {
				if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
					navigator.clipboard.writeText(text);
					return true;
				}
			} catch {
				// fall through to the failure return
			}
			return false;
		}

		function kbActionActivate(action, paperId, model, onActivate) {
			const text = kbActionText(action, paperId, model);
			if (!action.safe && typeof window !== "undefined" && typeof window.confirm === "function") {
				if (!window.confirm("这一步会写知识库或联网：" + action.label + "。不自动执行，只复制命令。继续？")) return false;
			}
			if (typeof onActivate === "function") return onActivate(action, text) !== false;
			return copyText(text);
		}

		function KbActionButton(props) {
			const [hint, setHint] = React.useState(null);
			const action = props.action;
			return h("button", {
				type: "button",
				className: "sgg-button",
				"data-safe": action.safe ? "1" : "0",
				title: action.safe ? "复制到剪贴板" : "会写知识库或联网：先二次确认，且只复制命令",
				onClick: () => {
					const copied = kbActionActivate(action, props.paperId, props.model, props.onActivate);
					setHint(copied ? "已复制" : "未复制");
				}
			}, action.label + (action.safe ? "" : "（需确认）") + (hint === null ? "" : " · " + hint));
		}

		function KbOpenButton(props) {
			const [hint, setHint] = React.useState(null);
			const target = props.target === undefined ? null : props.target;
			const canOpen = props.canOpen === true;
			const title = canOpen
				? "用宿主原生 openResource 在右栏打开：" + target.absPath
				: (typeof props.openResource === "function"
					? (target === null ? "没有可用路径" : (target.message ?? "只能复制路径"))
					: "左栏没有原生打开能力：点击复制路径");
			return h("button", {
				type: "button",
				className: "sgg-kbOpen",
				"data-open": canOpen ? "1" : "0",
				title,
				onClick: () => {
					if (canOpen && typeof props.openResource === "function") {
						try {
							props.openResource(target.address);
							setHint("已打开");
						} catch (error) {
							setHint("打开失败：" + (error instanceof Error ? error.message : String(error)));
						}
						return;
					}
					const copied = target !== null && typeof target.absPath === "string" ? copyText(target.absPath) : false;
					setHint(copied ? "已复制路径" : "未能复制");
				}
			}, props.label + (hint === null ? "" : " · " + hint));
		}

		/** Open-or-copy row: the right pane opens for real, the left page copies and says so. */
		function kbOpenRow(path, props, model, label, key) {
			const target = path === null ? null : openTargetFor(path, { kbRoot: model.kbRoot, sessionId: props.sessionId });
			const canOpen = target !== null && target.ok === true && typeof props.openResource === "function";
			return h("span", { className: "sgg-kbOpenRow", key },
				h(KbOpenButton, { label, target, canOpen, openResource: props.openResource }),
				canOpen === false && typeof props.openResource === "function" && target !== null && target.ok === false
					? h("span", { className: "sgg-subtitle" }, target.message)
					: null);
		}

		/* ---- 论文节点的 PDF 走右栏「文件」方式打开 ---- */

		/** First PDF artifact of kb_entries ({ kind, path, citekey, ... }) or null. */
		function pdfEntryOf(kbEntries) {
			if (!Array.isArray(kbEntries)) return null;
			for (const entry of kbEntries) {
				if (entry === null || typeof entry !== "object") continue;
				const path = typeof entry.path === "string" && entry.path !== "" ? entry.path : null;
				if (path === null) continue;
				if (entry.kind === "pdf" || path.slice(-4).toLowerCase() === ".pdf") return entry;
			}
			return null;
		}

		/**
		 * One value for the PDF button: { ok:true, absPath, title, type } or a refusal with
		 * code + message. absPath only ever comes from kbPathModel, so a path outside <kb> is
		 * refused here instead of being handed to the host as a resource address.
		 */
		function pdfOpenModel(input) {
			const src = input === null || input === undefined ? {} : input;
			const entry = pdfEntryOf(src.kbEntries);
			if (entry === null){
				return { ok: false, code: "no-pdf-entry", message: "该论文没有 PDF 产物：先走入库流程再打开", absPath: null, title: null, type: PDF_TAB_TYPE };
			}
			const resolved = kbPathModel(entry.path, src.kbRoot);
			if (resolved.ok !== true) {
				return { ok: false, code: resolved.code, message: resolved.message, absPath: resolved.absPath, title: null, type: PDF_TAB_TYPE };
			}
			const absPath = resolved.absPath;
			const status = kbStatusModel(src.status);
			const citekey = typeof entry.citekey === "string" && entry.citekey !== ""
				? entry.citekey
				: (status !== null && typeof status.citekey === "string" && status.citekey !== "" ? status.citekey : null);
			const filename = absPath === null ? null : absPath.slice(absPath.lastIndexOf("/") + 1);
			const title = citekey !== null ? citekey : (filename === null ? PDF_TITLE_FALLBACK : filename);
			if (src.hasService !== true) {
				return { ok: false, code: "no-service", message: BETTER_SIDEBAR_MISSING_HINT + "：" + absPath, absPath, title, type: PDF_TAB_TYPE };
			}
			const pdfRow = status === null ? null : (status.artifactRows.find((row) => row.kind === "pdf") ?? null);
			if (pdfRow !== null && pdfRow.present !== true) {
				return { ok: false, code: "missing-file", message: "记录里有 PDF，但磁盘上缺失：" + (pdfRow.path ?? absPath), absPath, title, type: PDF_TAB_TYPE };
			}
			return { ok: true, code: null, message: null, absPath, title, type: PDF_TAB_TYPE };
		}

		/** True while the soft injection holds and we can really open a tab. */
		function betterSidebarMounted() {
			return betterSidebarService !== null && typeof betterSidebarService.openTab === "function";
		}

		/**
		 * Hand the PDF to better-sidebar: type 'editor' + an absolute path is the only call
		 * that ends up as a host resource open (right column, "file" way). Never throws; the
		 * seed it sent is returned so tests can assert the exact object.
		 */
		function openPdfInSidebar(model) {
			const m = model === null || model === undefined ? {} : model;
			if (m.ok !== true) return { ok: false, message: typeof m.message === "string" ? m.message : "没有可打开的 PDF", seed: null };
			if (typeof m.absPath !== "string" || m.absPath === "") return { ok: false, message: "没有可打开的 PDF 路径", seed: null };
			const service = betterSidebarService;
			if (service === null || typeof service.openTab !== "function") return { ok: false, message: BETTER_SIDEBAR_MISSING_HINT, seed: null };
			const seed = { type: typeof m.type === "string" && m.type !== "" ? m.type : PDF_TAB_TYPE, path: m.absPath, title: m.title };
			try {
				service.openTab(seed);
				return { ok: true, message: null, seed };
			} catch (error) {
				return { ok: false, message: "右栏打开失败：" + (error instanceof Error ? error.message : String(error)), seed };
			}
		}

		/**
		 * R2 button. Greyed out (data-open='0' + disabled) and explained in plain text whenever
		 * the model refuses: no PDF artifact / outside the kb root / better-sidebar absent / file
		 * missing on disk. The same path stays copyable from the artifact rows above it.
		 */
		function PdfSidebarButton(props) {
			const [hint, setHint] = React.useState(null);
			const model = props === null || props === undefined || props.model === undefined ? null : props.model;
			const canOpen = model !== null && model.ok === true;
			const reason = model === null ? BETTER_SIDEBAR_MISSING_HINT : model.message;
			const title = canOpen ? "用 better-sidebar 的 " + model.type + " tab 在右栏打开：" + model.absPath : reason;
			return h("div", { className: "sgg-pdfOpen", "data-pdf-type": PDF_TAB_TYPE, "data-pdf-source": PDF_TAB_TYPE_SOURCE },
				h("button", {
					type: "button",
					"data-open": canOpen ? "1" : "0",
					"aria-disabled": canOpen ? "0" : "1",
					disabled: canOpen !== true,
					title,
					onClick: () => {
						if (canOpen !== true) return;
						const result = openPdfInSidebar(model);
						setHint(result.ok ? "已发送到右栏" : result.message);
					}
				}, PDF_BUTTON_LABEL + (hint === null ? "" : " · " + hint)),
				h("span", { className: "sgg-subtitle" }, canOpen ? "右栏「文件」方式（宿主 documentpreview 认领）" : reason));
		}

		/* ----  : read-only status sections (service status + model routes) ---- */

		const SERVICE_STATUS_NEVER_RUN = "从未运行";
		const SCHEDULER_NOTE_FALLBACK = "本机未安装常驻调度器；到期检查需手动或由看板卡触发";
		const MODEL_ROUTE_STATUS_LABEL = Object.freeze({
			ready: "key 就绪",
			missing_key: "缺 key",
			local: "本地端点（无需 key）",
			unknown: "状态未知"
		});

		/**
		 * 「最近一次周期检查」的人话。没有 cycle_runs 报告就是「从未运行」——
		 * 本机没有常驻调度器，所以任何「运行中」的说法都是虚构状态，这里不提供。
		 */
		function cycleResultLabel(lastRun) {
			if (!isPlainObject(lastRun)) return SERVICE_STATUS_NEVER_RUN;
			const finished = typeof lastRun.finished_at === "string" && lastRun.finished_at.length > 0 ? lastRun.finished_at : null;
			const started = typeof lastRun.started_at === "string" && lastRun.started_at.length > 0 ? lastRun.started_at : null;
			const at = finished !== null ? finished : (started !== null ? started : "时间未知");
			const outcome = lastRun.ok === true ? "成功" : (lastRun.ok === false ? "失败" : "结果未知");
			const exitCode = typeof lastRun.exit_code === "number" ? "退出码 " + String(lastRun.exit_code) : "退出码未知";
			const dryRun = lastRun.dry_run === true ? " · dry-run" : "";
			return at + " · " + outcome + " · " + exitCode + dryRun;
		}

		function serviceStatusModel(data) {
			if (!isPlainObject(data)) return null;
			const tracking = isPlainObject(data.tracking) ? data.tracking : {};
			const params = isPlainObject(data.params) ? data.params : {};
			const scheduler = isPlainObject(data.scheduler) ? data.scheduler : {};
			const retry = isPlainObject(tracking.retry) ? tracking.retry : (isPlainObject(params.retry) ? params.retry : {});
			const numberOr = (value) => (typeof value === "number" ? value : null);
			const total = numberOr(tracking.entries);
			const enabled = numberOr(tracking.enabled);
			const overdue = numberOr(tracking.overdue);
			const attention = numberOr(tracking.needs_attention);
			const intervalDays = numberOr(tracking.interval_days) !== null ? numberOr(tracking.interval_days) : numberOr(params.interval_days);
			const intervalSource = typeof tracking.interval_source === "string" ? tracking.interval_source : null;
			const graceHours = numberOr(params.grace_hours);
			const timezone = typeof tracking.timezone === "string" ? tracking.timezone : (typeof params.timezone === "string" ? params.timezone : null);
			const nextDue = typeof tracking.next_due === "string" && tracking.next_due.length > 0 ? tracking.next_due : null;
			const nextDueNode = typeof tracking.next_due_node === "string" && tracking.next_due_node.length > 0 ? tracking.next_due_node : null;
			const retryText = numberOr(retry.max_attempts) === null
				? "retry 未知"
				: "retry " + String(retry.max_attempts) + " 次 / 退避 " + String(retry.base_seconds ?? "?") + "s×" + String(retry.factor ?? "?") + "（上限 " + String(retry.max_seconds ?? "?") + "s）";
			return {
				trackTotal: total,
				trackEnabled: enabled,
				trackText: total === null ? "追踪表读数不可用" : String(enabled === null ? 0 : enabled) + " / " + String(total),
				nextDue,
				nextDueNode,
				nextDueText: nextDue === null ? "未安排" : nextDue + (nextDueNode === null ? "" : "（" + nextDueNode + "）"),
				overdue,
				attention,
				overdueText: (overdue === null ? "未知" : String(overdue)) + " / " + (attention === null ? "未知" : String(attention)),
				neverRun: !isPlainObject(data.last_run),
				lastRunText: cycleResultLabel(data.last_run),
				schedulerInstalled: scheduler.installed === true,
				schedulerNote: typeof scheduler.note === "string" && scheduler.note.length > 0 ? scheduler.note : SCHEDULER_NOTE_FALLBACK,
				paramsText: [
					intervalDays === null ? "interval_days 未知" : "interval_days " + String(intervalDays) + (intervalSource === null ? "" : "（来源 " + intervalSource + "）"),
					graceHours === null ? "grace_hours 未知" : "grace_hours " + String(graceHours),
					timezone === null ? "timezone 未知" : "timezone " + timezone,
					retryText
				].join(" · "),
				errors: Array.isArray(data.errors) ? data.errors : []
			};
		}

		function errorRowsText(errors) {
			return errors.map((item) => {
				const scope = typeof item.scope === "string" && item.scope.length > 0 ? item.scope + " · " : "";
				return scope + String(item.code ?? "error") + (item.message ? " — " + String(item.message) : "");
			}).join("；");
		}

		/** 追踪与运行状态（默认折叠）：只读既有状态文件，不触发刷新、不写 tracking.json。 */
		function ServiceStatusSection(props) {
			const state = props.state || { loading: true, data: null, error: null };
			const model = serviceStatusModel(state.data);
			const children = [h("summary", { className: "sgg-sectionTitle", key: "service-summary" }, "追踪与运行状态")];
			if (model !== null) {
				children.push(h("div", { className: "sgg-statusGrid", key: "service-grid" },
					h("div", { className: "sgg-statusKey" }, "追踪条目（启用 / 总数）"),
					h("div", { className: "sgg-statusValue", "data-on": model.trackEnabled !== null && model.trackEnabled > 0 ? "1" : "0" }, model.trackText),
					h("div", { className: "sgg-statusKey" }, "下次到期"),
					h("div", { className: "sgg-statusValue" }, model.nextDueText),
					h("div", { className: "sgg-statusKey" }, "已过期 / 需关注"),
					h("div", { className: "sgg-statusValue" }, model.overdueText),
					h("div", { className: "sgg-statusKey" }, "最近一次 cycle"),
					h("div", { className: "sgg-statusValue", "data-never-run": model.neverRun ? "1" : "0", "data-last-run": model.neverRun ? "never" : "report" }, model.lastRunText),
					h("div", { className: "sgg-statusKey" }, "调度器"),
					h("div", { className: "sgg-statusValue" }, model.schedulerNote),
					h("div", { className: "sgg-statusKey" }, "到期判定参数"),
					h("div", { className: "sgg-statusValue" }, model.paramsText)
				));
				if (model.errors.length > 0) {
					children.push(h("div", { className: "sgg-emptyHint", key: "service-errors" }, "状态读取有缺口：" + errorRowsText(model.errors)));
				}
				children.push(h("div", { className: "sgg-emptyHint", key: "service-hint" }, "只读：不改 tracking.json、不触发刷新、不启动任何调度器；读数来自 tracking.json、config/tracking.yaml 与 state/cycle_runs/"));
			} else if (state.loading === true) {
				children.push(h("div", { className: "sgg-emptyHint", key: "service-loading" }, "读取追踪与运行状态…"));
			} else if (state.error) {
				children.push(h("div", { className: "sgg-emptyHint", key: "service-error" }, "追踪与运行状态读取失败：" + state.error));
			} else {
				children.push(h("div", { className: "sgg-emptyHint", key: "service-empty" }, "追踪与运行状态：宿主未返回数据。"));
			}
			return h("details", { className: "sgg-section", "data-section": "service-status" }, children);
		}

		function modelRoutesModel(data) {
			if (!isPlainObject(data)) return null;
			const list = Array.isArray(data.routes) ? data.routes : [];
			const rows = list.map((route) => {
				const apiKeyEnv = typeof route.api_key_env === "string" && route.api_key_env.length > 0 ? route.api_key_env : null;
				const hasKey = route.has_key === true ? true : (route.has_key === false ? false : null);
				const status = typeof route.status === "string" ? route.status : "unknown";
				return {
					name: String(route.name ?? "?"),
					label: typeof route.label === "string" && route.label.length > 0 ? route.label : null,
					provider: typeof route.provider === "string" && route.provider.length > 0 ? route.provider : "未指定",
					model: typeof route.model === "string" && route.model.length > 0 ? route.model : "未指定",
					enabled: route.enabled === true,
					apiKeyEnv,
					hasKey,
					status,
					statusLabel: MODEL_ROUTE_STATUS_LABEL[status] ?? MODEL_ROUTE_STATUS_LABEL.unknown,
					keyText: apiKeyEnv === null ? "无需 key" : (hasKey === true ? apiKeyEnv + " 已设置" : apiKeyEnv + " 缺失")
				};
			});
			const missing = Array.isArray(data.missing) ? data.missing : [];
			return {
				exists: data.exists === true,
				version: typeof data.version === "string" ? data.version : null,
				rows,
				missing: missing.map((item) => ({
					route: typeof item.route === "string" ? item.route : "?",
					message: typeof item.message === "string" && item.message.length > 0
						? item.message
						: "缺少环境变量 " + String(item.api_key_env ?? "?") + "：在 shell 里 export " + String(item.api_key_env ?? "?") + "=<你的 key> 后重启宿主"
				})),
				warnings: Array.isArray(data.warnings) ? data.warnings : []
			};
		}

		/** 模型路由（只读）：只显示 provider/model/enabled 与环境变量名的存在性，永不显示 key 内容。 */
		function ModelRoutesSection(props) {
			const state = props.state || { loading: true, data: null, error: null };
			const model = modelRoutesModel(state.data);
			const children = [h("summary", { className: "sgg-sectionTitle", key: "routes-summary" }, "模型路由（只读）")];
			if (model === null) {
				if (state.loading === true) children.push(h("div", { className: "sgg-emptyHint", key: "routes-loading" }, "读取模型路由…"));
				else if (state.error) children.push(h("div", { className: "sgg-emptyHint", key: "routes-error" }, "模型路由读取失败：" + state.error));
				else children.push(h("div", { className: "sgg-emptyHint", key: "routes-empty" }, "模型路由（只读）：宿主未返回数据。"));
			} else if (model.exists !== true) {
				children.push(h("div", { className: "sgg-emptyHint", key: "routes-missing-file" }, "还没有 config/model-routes.yaml：该文件是人工权威，agent 只提议；新建后刷新页面即可，无需重启宿主。"));
			} else {
				children.push(h("div", { className: "sgg-routeTable", key: "routes-table" },
					h("div", { className: "sgg-routeRow sgg-routeHead" },
						h("div", { className: "sgg-routeCell" }, "路由"),
						h("div", { className: "sgg-routeCell" }, "provider"),
						h("div", { className: "sgg-routeCell" }, "model"),
						h("div", { className: "sgg-routeCell" }, "enabled"),
						h("div", { className: "sgg-routeCell" }, "key")),
					model.rows.map((row) => h("div", { key: "route-" + row.name, className: "sgg-routeRow", "data-route": row.name },
						h("div", { className: "sgg-routeCell" }, row.name + (row.label === null ? "" : "（" + row.label + "）")),
						h("div", { className: "sgg-routeCell" }, row.provider),
						h("div", { className: "sgg-routeCell" }, row.model),
						h("div", { className: "sgg-routeCell", "data-enabled": row.enabled ? "1" : "0" }, row.enabled ? "已启用" : "未启用"),
						h("div", { className: "sgg-routeCell", "data-has-key": row.hasKey === true ? "1" : "0" }, row.statusLabel))
					)));
				if (model.missing.length > 0) {
					children.push(h("div", { className: "sgg-routeTable", key: "routes-missing" },
						model.missing.map((item, index) => h("div", { key: "route-missing-" + index, className: "sgg-missingKey" }, item.route + "：" + item.message))));
				}
				if (model.warnings.length > 0) {
					children.push(h("div", { className: "sgg-emptyHint", key: "routes-warn" }, "配置告警：" + model.warnings.map((item) => String(item.code ?? "warning") + (item.route ? "（" + String(item.route) + "）" : "")).join("；")));
				}
				children.push(h("div", { className: "sgg-emptyHint", key: "routes-hint" }, "只读：这里只显示环境变量名与「是否已设置」，永不显示 key 内容；enabled 由人工在 config/model-routes.yaml 里改。"));
			}
			return h("details", { className: "sgg-section", "data-section": "model-routes" }, children);
		}

		/* ----  #K1：入库三按钮（POST /ingest-paper） ---- */

		/* 宿主 handleIngestPaper 的同一份 mode 白名单；多了会被 400 挡，不如在这里就不给按。 */
		const INGEST_MODES = Object.freeze([
			{ mode: "existing-pdf", label: "入库（本地 PDF）", hint: "只认 00_inbox/scholar_graph_oa/<paperId>.pdf 与 00_inbox/pdf/<paperId>.pdf 的同名文件（不猜）" },
			{ mode: "oa", label: "联网取 OA 再入库", hint: "先找本地 PDF；没有才查 OA 候选（https + 非空许可证）后下载，再走同一个入库脚本" },
			{ mode: "queue", label: "加入入库队列", hint: "只排队：不下载、不写库，之后由会话或定时卡消费" }
		]);

		function ingestLabel(mode) {
			const found = INGEST_MODES.find((item) => item.mode === mode);
			return found === undefined ? String(mode) : found.label;
		}

		/**
		 * 三按钮的可用性：只由 /kb-link 的 status（一个真源）与「本机是否在飞」决定，
		 * 不做第二套本地推断 —— 前端两种状态必须来自脚本真实输出。
		 */
		function ingestButtons(paperId, status, busy) {
			const hasPaper = typeof paperId === "string" && HOST_PAPER_ID_RE.test(paperId);
			const inFlight = typeof busy === "string" && busy !== "";
			const ingested = status === "ingested";
			return INGEST_MODES.map((item) => {
				let disabled = false;
				let reason = "";
				if (!hasPaper) {
					disabled = true;
					reason = "缺少可用 paper id（宿主只接受 " + PAPER_ID_SOURCE + "）";
				} else if (ingested) {
					disabled = true;
					reason = "已入库：不再提供入库动作（要重跑请在会话里用 force）";
				} else if (inFlight) {
					disabled = true;
					reason = "正在执行 " + busy + "，等它结束";
				}
				return { mode: item.mode, label: item.label, hint: item.hint, disabled, reason };
			});
		}

		/** POST /ingest-paper 的载荷：客户端永不传 pdf / path（宿主也刻意忽略它们）。 */
		function ingestPayload(paperId, mode) {
			return { paperId, mode };
		}

		/** 宿主失败约定 {ok:false, stage, reason} -> 一行可读文本（不吞阶段）。 */
		function ingestFailureText(body, status) {
			const data = body !== null && typeof body === "object" ? body : {};
			const stage = typeof data.stage === "string" && data.stage !== "" ? data.stage : null;
			const reason = typeof data.reason === "string" && data.reason !== ""
				? data.reason
				: (data.error && typeof data.error.code === "string" ? data.error.code : "ingest_failed");
			const tail = typeof data.stderr_tail === "string" && data.stderr_tail !== "" ? data.stderr_tail.split("\n").slice(-1)[0] : null;
			return (stage === null ? "" : "阶段 " + stage + " · ") + reason
				+ (typeof status === "number" ? "（HTTP " + status + "）" : "")
				+ (tail === null ? "" : "：" + tail.slice(0, 200));
		}

		/**
		 * 成功响应 -> 一行摘要（dry-run 与真跑分开说，避免把计划当成已入库）。
		 * 真流水线天然停在 partial（PDF/正文/元数据/参考文献已落盘，11 段摘要要另跑本地模型），
		 * 所以 ingested 说「已完成」、partial 只说「已写入」并把 verify_note 原样带出来 —— 不许把
		 * 部分入库说成全齐（宿主 closed_loop 只对 ingested 为 true）。
		 */
		function ingestSuccessText(body) {
			const data = body !== null && typeof body === "object" ? body : {};
			if (data.dry_run === true) return "只生成计划（dry-run）：没有下载、没有写库";
			const link = data.link !== null && typeof data.link === "object" ? data.link : null;
			const status = link !== null && typeof link.status === "string" ? link.status : null;
			const citekey = typeof data.citekey === "string" && data.citekey !== "" ? data.citekey : (link !== null && typeof link.citekey === "string" ? link.citekey : null);
			const closedLoop = data.closed_loop === true;
			const head = status === null
				? "已完成"
				: (closedLoop ? "已完成 · 状态 " : "已写入 · 状态 ") + (KB_STATUS_LABEL[status] ?? status);
			const parts = [head];
			if (citekey !== null) parts.push("citekey " + citekey);
			if (data.mode === "queue") parts.push("已排队");
			const note = typeof data.verify_note === "string" && data.verify_note !== "" ? data.verify_note : null;
			if (note !== null) parts.push(note);
			else if (status === "partial") parts.push("摘要（11 段）仍待跑，不算全齐");
			return parts.join(" · ");
		}

		/**
		 * 自己读完整响应体：postJson 只保留 code/message，而入库失败必须显示 stage 与
		 * stderr 尾行（否则用户看到「失败」却不知道卡在下载、校验还是入库）。
		 */
		async function postIngestPaper(paperId, mode) {
			const response = await fetch(API_PREFIX + "/ingest-paper", {
				method: "POST",
				headers: { "content-type": "application/json", accept: "application/json" },
				cache: "no-store",
				body: JSON.stringify(ingestPayload(paperId, mode))
			});
			const text = await response.text();
			let body = null;
			try {
				body = text.length > 0 ? JSON.parse(text) : null;
			} catch {
				body = null;
			}
			if (!response.ok || (body !== null && body.ok === false)) {
				const error = new Error(ingestFailureText(body, response.status));
				error.status = response.status;
				error.stage = body && typeof body.stage === "string" ? body.stage : null;
				error.reason = body && typeof body.reason === "string" ? body.reason : null;
				error.stdoutTail = body && typeof body.stdout_tail === "string" ? body.stdout_tail : null;
				error.stderrTail = body && typeof body.stderr_tail === "string" ? body.stderr_tail : null;
				error.retryAfterMs = body && typeof body.retry_after_ms === "number" && Number.isFinite(body.retry_after_ms) ? body.retry_after_ms : null;
				throw error;
			}
			return body;
		}

		function IngestSection(props) {
			const paperId = props.paperId === undefined ? null : props.paperId;
			const model = props.model === undefined ? null : props.model;
			const status = model === null || model === undefined ? null : model.status;
			const [busy, setBusy] = React.useState(null);
			const [result, setResult] = React.useState(null);
			const buttons = ingestButtons(paperId, status, busy);
			const run = async (mode) => {
				if (busy !== null) return;
				setBusy(mode);
				setResult(null);
				try {
					const body = await postIngestPaper(paperId, mode);
					/* 只有闭环（ingested）给绿灯；partial 是"写成功但摘要未跑"，用提醒色，不冒充全齐。 */
					const tone = body !== null && body.closed_loop === true ? "ok" : "warn";
					setResult({ tone, text: ingestLabel(mode) + "：" + ingestSuccessText(body) });
					/* 成功才刷新 /kb-link 状态：状态永远来自脚本真实输出，不由客户端推断。 */
					if (typeof props.onDone === "function") props.onDone();
				} catch (error) {
					const text = error && typeof error.message === "string" ? error.message : String(error);
					setResult({ tone: "warn", text: ingestLabel(mode) + " 失败：" + text });
				} finally {
					setBusy(null);
				}
			};
			return h("div", { className: "sgg-kbIngest", "data-busy": busy === null ? "0" : "1" },
				h("div", { className: "sgg-toolbar", key: "ingest-btns" }, buttons.map((item) => h("button", {
					key: "ingest-" + item.mode,
					type: "button",
					className: "sgg-button",
					"data-mode": item.mode,
					"data-busy": busy === item.mode ? "1" : "0",
					disabled: item.disabled,
					title: item.disabled ? item.reason : item.hint,
					onClick: () => { run(item.mode); }
				}, (busy === item.mode ? "执行中… " : "") + item.label))),
				busy === null
					? null
					: h("div", { className: "sgg-emptyHint", key: "ingest-busy" }, "正在跑 " + ingestLabel(busy) + "：宿主最多等 300 秒，期间同篇论文的请求会收到 busy。"),
				result === null
					? null
					: h("div", { className: "sgg-notice", "data-tone": result.tone, key: "ingest-result" }, result.text),
				h("div", { className: "sgg-emptyHint", key: "ingest-hint" }, "按钮走宿主 POST /ingest-paper：真写知识库、可能联网取 PDF；入库后回读到 ingested 或 partial 才算写成功（partial = 摘要未跑，会列出缺口），失败会显示阶段与脚本尾行。")
			);
		}

		function KbStatusSection(props) {
			const state = props.state || { loading: false, data: null, error: null };
			const model = kbStatusModel(state.data);
			const openable = typeof props.openResource === "function";
			const children = [h("div", { className: "sgg-sectionTitle", key: "kb-title" }, "入库状态（只读）")];
			if (state.loading) {
				children.push(h("div", { className: "sgg-emptyHint", key: "kb-loading" }, "读取入库状态…"));
			} else if (state.error) {
				children.push(h("div", { className: "sgg-notice", "data-tone": "warn", key: "kb-error" }, "入库状态读取失败：" + state.error));
				/* 状态读不到时不假装知道状态：三个按钮照常给（run 结果与状态都由宿主返回），但不敢按状态禁用。 */
				children.push(h(IngestSection, { key: "kb-ingest", paperId: props.paperId ?? null, model: null, onDone: props.onReload }));
				children.push(h("div", { className: "sgg-emptyHint", key: "kb-error-hint" }, "节点详情与图谱仍可用；重选节点或点「刷新」再试。"));
			} else if (model === null) {
				children.push(h("div", { className: "sgg-emptyHint", key: "kb-empty" }, "没有入库状态数据。"));
			} else {
				children.push(h("div", { className: "sgg-kbHead", key: "kb-head", "data-status": model.status },
					h("span", { className: "sgg-badge", "data-tone": model.tone }, model.label),
					model.citekey === null
						? h("span", { className: "sgg-subtitle" }, "无 citekey")
						: h("span", { className: "sgg-subtitle" }, "citekey " + model.citekey),
					model.conflict ? h("span", { className: "sgg-badge", "data-tone": "warn" }, "citekey 冲突") : null
				));
				children.push(h(IngestSection, { key: "kb-ingest", paperId: props.paperId ?? null, model, onDone: props.onReload }));
				children.push(h("div", { className: "sgg-kbRecord", key: "kb-record" },
					h("span", { className: "sgg-subtitle" }, "记录 md"),
					model.recordPath === null
						? h("span", { className: "sgg-subtitle" }, "宿主未返回 record 路径")
						: kbOpenRow(model.recordPath, props, model, openable ? "打开记录" : "复制记录路径", "kb-record-open")
				));
				children.push(h("div", { className: "sgg-kbArtifacts", key: "kb-artifacts" },
					model.artifactRows.map((row) => h("span", {
						key: "kb-a-" + row.kind,
						className: "sgg-kbChip",
						"data-present": row.present ? "1" : "0",
						title: row.path === null ? row.kind + "：缺失" : row.path
					}, row.kind + (row.present ? " ✓" : " ✗")))));
				const presentRows = model.artifactRows.filter((row) => row.present === true && row.absPath !== null);
				if (presentRows.length > 0) {
					children.push(h("div", { className: "sgg-kbOpenList", key: "kb-open-list" },
						presentRows.map((row) => kbOpenRow(row.absPath, props, model, (openable ? "打开 " : "复制 ") + row.kind, "kb-open-" + row.kind))));
				}
				if (Array.isArray(props.kbEntries) && props.kbEntries.length === 0) {
					children.push(h("div", { className: "sgg-emptyHint", key: "kb-entries" }, "图谱 kb_entries 为空：这里显示的是记录与产物路径，不是图谱关联条目。"));
				}
				if (model.gaps.length > 0) {
					children.push(h("div", { className: "sgg-sectionTitle", key: "kb-gap-title" }, "缺口（" + model.gaps.length + "）"));
					children.push(h("div", { className: "sgg-kbGaps", key: "kb-gaps" }, model.gaps.map((gap, index) => h("div", {
						key: "kb-gap-" + index,
						className: "sgg-kbGap"
					}, gap.code + (gap.cause === null ? "" : " · 成因 " + gap.cause) + (gap.message ? " — " + gap.message : "")))));
				}
				if (model.actions.length > 0) {
					children.push(h("div", { className: "sgg-sectionTitle", key: "kb-act-title" }, "下一步"));
					children.push(h("div", { className: "sgg-toolbar", key: "kb-actions" }, model.actions.map((action) => h(KbActionButton, {
						key: "kb-act-" + action.id,
						action,
						paperId: props.paperId ?? null,
						model,
						onActivate: props.onActivate
					}))));
				}
				children.push(h("div", { className: "sgg-emptyHint", key: "kb-hint" },
					openable
						? "「打开」按钮用宿主原生 openResource 在右侧栏打开；safe=false 的写库/联网动作仍只复制命令，需在会话里确认后执行。"
						: "左栏没有原生打开能力：按钮只复制路径；要直接打开请到右栏的 Scholar Graph 标签页，或在会话里用 sidebar_open。"));
			}
			return h("div", { className: "sgg-kbStatus" }, children);
		}


		function useKbStatus(paperId) {
			const [state, setState] = React.useState({ loading: false, data: null, error: null });
			/* #K1：入库成功后必须能重读状态（reload 只改 nonce，不新开一套状态机）。 */
			const [nonce, setNonce] = React.useState(0);
			React.useEffect(() => {
				if (paperId === null || paperId === undefined || paperId === "") {
					setState({ loading: false, data: null, error: null });
					return undefined;
				}
				let alive = true;
				setState({ loading: true, data: null, error: null });
				fetchJson("/kb-status?paper=" + encodeURIComponent(paperId))
					.then((body) => {
						if (!alive) return;
						setState({ loading: false, data: body && body.ok ? body.data : null, error: body && body.ok ? null : "unexpected payload" });
					})
					.catch((error) => {
						if (!alive) return;
						setState({ loading: false, data: null, error: error instanceof Error ? error.message : String(error) });
					});
				return () => { alive = false; };
			}, [paperId, nonce]);
			return { loading: state.loading, data: state.data, error: state.error, reload: () => setNonce((value) => value + 1) };
		}

		function useServiceStatus() {
			const [state, setState] = React.useState({ loading: true, data: null, error: null });
			React.useEffect(() => {
				let alive = true;
				fetchJson("/service-status")
					.then((body) => {
						if (!alive) return;
						setState({ loading: false, data: body && body.ok ? body.data : null, error: body && body.ok ? null : "unexpected payload" });
					})
					.catch((error) => {
						if (!alive) return;
						setState({ loading: false, data: null, error: error instanceof Error ? error.message : String(error) });
					});
				return () => { alive = false; };
			}, []);
			return state;
		}

		function useModelRoutes() {
			const [state, setState] = React.useState({ loading: true, data: null, error: null });
			React.useEffect(() => {
				let alive = true;
				fetchJson("/model-routes")
					.then((body) => {
						if (!alive) return;
						setState({ loading: false, data: body && body.ok ? body.data : null, error: body && body.ok ? null : "unexpected payload" });
					})
					.catch((error) => {
						if (!alive) return;
						setState({ loading: false, data: null, error: error instanceof Error ? error.message : String(error) });
					});
				return () => { alive = false; };
			}, []);
			return state;
		}

		/* ===================== React view ===================== */

		/**
		 * 「追踪节点图」有两个挂载点：左栏面板（slots "main"）与宿主原生右栏 tab
		 * （better-sidebar 的 ui-scholar-graph:details）。它们是**同一张图的两个视图**，不是两份实现 ——
		 * 所以数据（GET summary/journals/graph）与视图语义（过滤 / 中心 / 选中 / 层级 / 回退栈 / 淡化 /
		 * 权重 / 显示设置 / 当前页签 / 固定态）只有这一份真源。
		 *
		 * 刻意**不**进 store 的是「几何」：画布高度、缩放、平移 pins、左右分隔比例。右栏与面板宽度不同，
		 * 两处画布尺寸各自自适应；共享这些只会互相打架。
		 */
		function createGraphStore() {
			const data = {
				value: { loading: true, summary: null, journals: null, graph: null, errors: {}, loadedAt: null },
				listeners: new Set(),
				inflight: null
			};
			const view = { value: {}, listeners: new Set() };
			const emit = (bucket, payload) => {
				for (const listener of Array.from(bucket)) {
					try {
						listener(payload);
					} catch (error) {
						/* 单个订阅者抛错既不打断其它订阅者，也不打断渲染。 */
					}
				}
			};
			const readView = (key) => (Object.prototype.hasOwnProperty.call(view.value, key) ? view.value[key] : sharedViewDefaults()[key]);
			return {
				/* ---- 数据切片：一份请求，两处渲染 ---- */
				dataSnapshot() { return data.value; },
				subscribeData(listener) {
					if (typeof listener !== "function") return () => {};
					data.listeners.add(listener);
					return () => { data.listeners.delete(listener); };
				},
				dataReady() { return data.value.loadedAt !== null || data.inflight !== null; },
				loadData() {
					if (data.inflight !== null) return data.inflight;
					data.value = Object.assign({}, data.value, { loading: true });
					emit(data.listeners, data.value);
					const unwrap = (result, key, errors) => {
						if (result.status === "fulfilled") return result.value;
						errors[key] = result.reason instanceof Error ? result.reason.message : String(result.reason);
						return null;
					};
					data.inflight = Promise.allSettled([fetchJson("/summary"), fetchJson("/journals"), fetchJson("/graph")])
						.then((settled) => {
							const errors = {};
							data.value = {
								loading: false,
								summary: unwrap(settled[0], "summary", errors),
								journals: unwrap(settled[1], "journals", errors),
								graph: unwrap(settled[2], "graph", errors),
								errors,
								loadedAt: new Date().toISOString()
							};
							return data.value;
						},
						(error) => {
							data.value = Object.assign({}, data.value, {
								loading: false,
								errors: { graph: error instanceof Error ? error.message : String(error) }
							});
							return data.value;
						})
						.then((snapshot) => {
							data.inflight = null;
							emit(data.listeners, snapshot);
							return snapshot;
						});
					return data.inflight;
				},
				/* ---- 视图切片：键级订阅，改「选中」不会让过滤面板重渲染 ---- */
				viewGet(key) { return readView(key); },
				viewSet(key, next) {
					const current = readView(key);
					if (current === next) return current;
					view.value = Object.assign({}, view.value, { [key]: next });
					emit(view.listeners, { key, value: next });
					return next;
				},
				viewKeys() { return Object.keys(view.value); },
				subscribeView(listener) {
					if (typeof listener !== "function") return () => {};
					view.listeners.add(listener);
					return () => { view.listeners.delete(listener); };
				},
				resetView() {
					view.value = {};
					emit(view.listeners, { key: null, value: null });
					return view.value;
				}
			};
		}

		/** 视图语义的初值：过滤/层级全开、无中心无选中、无回退栈、不淡化、页签停在「图谱」。 */
		function sharedViewDefaults() {
			return {
				filters: { types: NODE_TYPES.slice(), highlightOnly: false, trackedOnly: false, connectedOnly: false, coauthorBothOnly: true },
				selectedId: null,
				centerId: null,
				tiers: { levels: LEVELS.slice(), hop: DEFAULT_HOP, hopActive: false, incidentOnly: false },
				history: [],
				hideFaded: false,
				weights: null,
				display: null,
				unfoldAll: false,
				panelTab: "graph",
				frozen: false,
				frozenCenter: null,
				frozenSnapshot: null
			};
		}

		const graphStore = createGraphStore();

		/** 读 / 写共享视图语义的一个键。setter 支持函数式更新（与 useState 同形）。 */
		function useSharedView(key) {
			const [value, setValue] = React.useState(() => graphStore.viewGet(key));
			React.useEffect(() => graphStore.subscribeView((change) => {
				if (change !== null && change !== undefined && change.key !== null && change.key !== undefined && change.key !== key) return;
				setValue(graphStore.viewGet(key));
			}), [key]);
			const set = React.useCallback((next) => {
				graphStore.viewSet(key, typeof next === "function" ? next(graphStore.viewGet(key)) : next);
			}, [key]);
			return [value, set];
		}

		function useScholarGraph() {
			const [state, setState] = React.useState(() => graphStore.dataSnapshot());
			React.useEffect(() => graphStore.subscribeData(setState), []);
			const load = React.useCallback(() => graphStore.loadData(), []);
			React.useEffect(() => {
				/* 两个挂载点共享同一份数据：已经有人拉过（或正在拉）就不再重复请求后端。 */
				if (graphStore.dataReady() === false) load();
			}, [load]);
			return { state, reload: load };
		}

		function useReducedMotion() {
			const [reduced, setReduced] = React.useState(false);
			React.useEffect(() => {
				if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
				const query = window.matchMedia("(prefers-reduced-motion: reduce)");
				const update = () => setReduced(query.matches === true);
				update();
				if (typeof query.addEventListener === "function") {
					query.addEventListener("change", update);
					return () => query.removeEventListener("change", update);
				}
				if (typeof query.addListener === "function") {
					query.addListener(update);
					return () => query.removeListener(update);
				}
				return undefined;
			}, []);
			return reduced;
		}

		function StatBlock(props) {
			const value = typeof props.value === "number" ? props.value.toLocaleString("zh-CN") : String(props.value ?? "—");
			return h("div", { className: "sgg-stat" },
				h("div", { className: "sgg-statLabel" }, props.label),
				h("div", { className: "sgg-statValue" }, value),
				props.hint === undefined || props.hint === null ? null : h("div", { className: "sgg-statHint" }, props.hint)
			);
		}

		function StatusPill(props) {
			const value = typeof props.status === "string" && props.status.length > 0 ? props.status : "unknown";
			return h("span", { className: "sgg-pill", "data-status": value }, value);
		}

		/* ===================================================================
		 *  B：用户目视批次剩余 7 条的上层件与纯逻辑。
		 * #7 期刊搜索/状态 · #10 边色渐变 · #12 分栏比例 · #13 顶栏浮窗 ·
		 * #14 节点形状 · #18 记录正文（CAS）编辑。
		 * 纯函数无 DOM 依赖，test/render_selfcheck.mjs 直接断言。
		 * =================================================================== */

		function shapeNum(value) {
			return Math.round(Number(value) * 1000) / 1000;
		}

		/**
		 * #14 形状几何：返回基元数组（rect / circle / path），坐标以节点半径 r 为单位。
		 * 节点与图例缩略图共用这一份几何 ⇒ 图例永远和图上一致；线条语言对齐
		 * ScholarGraphIcon（round linecap/linejoin、细描边、圆角）。
		 * 所有点落在 ±1.05r 内：12px 直径下仍可辨识，也不会撑破节点半径。
		 */
		function shapePrimitives(type, radius) {
			const r = typeof radius === "number" && Number.isFinite(radius) && radius > 0 ? radius : NODE_RADIUS.unknown;
			const u = (value) => shapeNum(value * r);
			if (type === "paper") {
				/* 镂空卷轴：竖长纸面 + 右侧上下两处卷边 + 纸面里三条横线（表示文字）。
				 * 卷轴本身只有描边（CSS fill:none），所以横线必须真的画出来，否则小尺寸下会退化成空框。 */
				return [
					{ kind: "rect", x: u(-0.66), y: u(-0.9), width: u(1.24), height: u(1.8), rx: u(0.2) },
					{ kind: "path", d: "M" + u(0.58) + " " + u(-0.9) + " C" + u(1.04) + " " + u(-0.9) + " " + u(1.04) + " " + u(-0.42) + " " + u(0.58) + " " + u(-0.42) + " Z" },
					{ kind: "path", d: "M" + u(0.58) + " " + u(0.9) + " C" + u(1.04) + " " + u(0.9) + " " + u(1.04) + " " + u(0.42) + " " + u(0.58) + " " + u(0.42) + " Z" },
					{ kind: "line", x1: u(-0.42), y1: u(-0.48), x2: u(0.34), y2: u(-0.48) },
					{ kind: "line", x1: u(-0.42), y1: u(-0.08), x2: u(0.34), y2: u(-0.08) },
					{ kind: "line", x1: u(-0.42), y1: u(0.32), x2: u(0.06), y2: u(0.32) }
				];
			}
			if (type === "author") {
				/* 人形：头 + 肩（两段曲线合成躯干） */
				return [
					{ kind: "circle", cx: 0, cy: u(-0.5), r: u(0.34) },
					{ kind: "path", d: "M" + u(-0.82) + " " + u(0.95) + " C" + u(-0.82) + " " + u(0.28) + " " + u(-0.44) + " " + u(0.02) + " 0 " + u(0.02) + " C" + u(0.44) + " " + u(0.02) + " " + u(0.82) + " " + u(0.28) + " " + u(0.82) + " " + u(0.95) + " Z" }
				];
			}
			if (type === "institution") {
				/* 机构：柱廊建筑（山花 + 台基 + 三根柱子） */
				const columns = [-0.55, 0, 0.55].map((center) => ({
					kind: "rect",
					x: u(center - 0.14),
					y: u(-0.14),
					width: u(0.28),
					height: u(0.7)
				}));
				return [
					{ kind: "path", d: "M" + u(-0.95) + " " + u(-0.3) + " L0 " + u(-0.95) + " L" + u(0.95) + " " + u(-0.3) + " Z" },
					{ kind: "rect", x: u(-0.9), y: u(0.62), width: u(1.8), height: u(0.3), rx: u(0.06) }
				].concat(columns);
			}
			return [{ kind: "circle", cx: 0, cy: 0, r: r }];
		}

		function shapeElement(primitive, key) {
			if (primitive.kind === "rect") {
				return h("rect", { key, x: primitive.x, y: primitive.y, width: primitive.width, height: primitive.height, rx: primitive.rx });
			}
			if (primitive.kind === "circle") {
				return h("circle", { key, cx: primitive.cx, cy: primitive.cy, r: primitive.r });
			}
			if (primitive.kind === "line") {
				return h("line", { key, x1: primitive.x1, y1: primitive.y1, x2: primitive.x2, y2: primitive.y2 });
			}
			return h("path", { key, d: primitive.d });
		}

		/** #14 图例缩略图：与节点共用几何，尺寸由 width/height 控制（默认 14px）。 */
		function ShapeGlyph(props) {
			const type = typeof props.type === "string" ? props.type : "unknown";
			const size = typeof props.size === "number" ? props.size : 14;
			return h("svg", {
				className: "sgg-shapeGlyph",
				"data-type": type,
				width: size,
				height: size,
				viewBox: "-8 -8 16 16",
				"aria-hidden": "true",
				focusable: "false"
			}, shapePrimitives(type, size / 2.3).map((primitive, index) => shapeElement(primitive, "sg-" + type + "-" + index)));
		}

		/* ---- #10：边的颜色/粗细都表强度（颜色=score 连续映射） ---- */

		/**
		 * score → 颜色：0（弱）= 冷色主题 accent，1（强）= 暖色主题 warn；
		 * 用 color-mix 在主题令牌之间连续插值 ⇒ 不写死 hex，跟随主题换肤。
		 * 未知/缺失分数按 0 处理（与 edgeWidth(null) 的兜底一致）。
		 */
		function edgeScoreColor(score) {
			const value = typeof score === "number" && Number.isFinite(score) ? Math.min(1, Math.max(0, score)) : 0;
			return "color-mix(in oklab, " + EDGE_SCORE_WARM + " " + Math.round(value * 100) + "%, " + EDGE_SCORE_COOL + ")";
		}

		/** #10 图例的连续渐变条：与 edgeScoreColor 同一组令牌，语义不会漂。 */
		function edgeScoreGradient() {
			return "linear-gradient(90deg, " + EDGE_SCORE_COOL + " 0%, " + EDGE_SCORE_WARM + " 100%)";
		}

		/* ---- #12：画布/详情分栏比例 ---- */

		function clampSplitRatio(value) {
			if (typeof value !== "number" || !Number.isFinite(value)) return SPLIT_DEFAULT;
			return Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, Math.round(value * 1000) / 1000));
		}

		/** 两栏 flex-grow：两者相加恒为 1；窄屏由 CSS 改成上下堆叠。 */
		function splitPanes(ratio) {
			const canvas = clampSplitRatio(ratio);
			return { canvas, detail: Math.round((1 - canvas) * 1000) / 1000 };
		}

		/** 指针 x → 画布占比（扣掉分隔条宽度）；拿不到 rect 就返回 null（不改状态）。 */
		function splitFromPointer(pointer) {
			const rect = pointer && pointer.rect ? pointer.rect : null;
			const clientX = pointer && typeof pointer.clientX === "number" ? pointer.clientX : null;
			if (rect === null || clientX === null || !(rect.width > 0)) return null;
			const usable = Math.max(1, rect.width - SPLIT_HANDLE_PX);
			return clampSplitRatio((clientX - rect.left) / usable);
		}

		function SplitHandle(props) {
			const ratio = clampSplitRatio(props.ratio);
			const onDrag = typeof props.onDrag === "function" ? props.onDrag : null;
			return h("div", {
				className: "sgg-split",
				role: "separator",
				"aria-orientation": "vertical",
				"aria-valuemin": SPLIT_MIN,
				"aria-valuemax": SPLIT_MAX,
				"aria-valuenow": ratio,
				"aria-label": "拖动调整画布 / 详情宽度",
				tabIndex: 0,
				title: "拖动调整宽度（双击复位；聚焦后可用 ←/→）",
				onDoubleClick: () => { if (onDrag !== null) onDrag(SPLIT_DEFAULT); },
				onKeyDown: (event) => {
					if (onDrag === null) return;
					if (event.key === "ArrowLeft") { event.preventDefault(); onDrag(clampSplitRatio(ratio - 0.02)); }
					if (event.key === "ArrowRight") { event.preventDefault(); onDrag(clampSplitRatio(ratio + 0.02)); }
				},
				onPointerDown: (event) => {
					if (onDrag === null) return;
					event.preventDefault();
					event.stopPropagation();
					const box = event.currentTarget && event.currentTarget.parentElement ? event.currentTarget.parentElement : null;
					const rect = box !== null && typeof box.getBoundingClientRect === "function" ? box.getBoundingClientRect() : null;
					const first = splitFromPointer({ clientX: event.clientX, rect });
					if (first !== null) onDrag(first);
					const move = (moveEvent) => {
						const next = splitFromPointer({ clientX: moveEvent.clientX, rect });
						if (next !== null) onDrag(next);
					};
					const end = () => {
						window.removeEventListener("pointermove", move);
						window.removeEventListener("pointerup", end);
						window.removeEventListener("pointercancel", end);
					};
					window.addEventListener("pointermove", move);
					window.addEventListener("pointerup", end);
					window.addEventListener("pointercancel", end);
				}
			}, h("span", { className: "sgg-splitGrip", "aria-hidden": "true" }, "⋮"));
		}

		/* ----  #8：画布高度的竖向拖拽柄（与 SplitHandle 同一套 pointer 语义，方向相反） ---- */

		function HeightHandle(props) {
			const height = resolveGraphHeight({ viewportHeight: props.viewportHeight, saved: props.height });
			const onResize = typeof props.onResize === "function" ? props.onResize : null;
			const max = clampGraphHeight(Number.MAX_SAFE_INTEGER, props.viewportHeight);
			return h("div", {
				className: "sgg-heightHandle",
				role: "separator",
				"aria-orientation": "horizontal",
				"aria-valuemin": GRAPH_HEIGHT_MIN,
				"aria-valuemax": max,
				"aria-valuenow": height,
				"aria-label": "拖动调整节点图高度",
				tabIndex: 0,
				title: "上下拖动调整画布高度（与右侧信息栏等高；双击复位；聚焦后可用 ↑/↓）",
				onDoubleClick: () => { if (onResize !== null) onResize(null); },
				onKeyDown: (event) => {
					if (onResize === null) return;
					if (event.key === "ArrowUp") {
						event.preventDefault();
						onResize(heightFromDrag({ startHeight: height, deltaY: -24, viewportHeight: props.viewportHeight }));
					}
					if (event.key === "ArrowDown") {
						event.preventDefault();
						onResize(heightFromDrag({ startHeight: height, deltaY: 24, viewportHeight: props.viewportHeight }));
					}
				},
				onPointerDown: (event) => {
					if (onResize === null) return;
					event.preventDefault();
					event.stopPropagation();
					const startY = event.clientY;
					const startHeight = height;
					const move = (moveEvent) => {
						onResize(heightFromDrag({ startHeight, deltaY: moveEvent.clientY - startY, viewportHeight: props.viewportHeight }));
					};
					const end = () => {
						window.removeEventListener("pointermove", move);
						window.removeEventListener("pointerup", end);
						window.removeEventListener("pointercancel", end);
					};
					window.addEventListener("pointermove", move);
					window.addEventListener("pointerup", end);
					window.addEventListener("pointercancel", end);
				}
			}, h("span", { className: "sgg-heightGrip", "aria-hidden": "true" }));
		}

		/* ---- #13：可点击的统计卡 ---- */

		function StatEntry(props) {
			const value = typeof props.value === "number" ? props.value.toLocaleString("zh-CN") : String(props.value ?? "—");
			return h("button", {
				type: "button",
				className: "sgg-stat sgg-statButton",
				"data-tab": props.tab,
				"aria-expanded": props.active === true ? "true" : "false",
				title: "点击展开完整明细（节点 / 边 / 高亮期刊）",
				onClick: props.onClick
			},
				h("span", { className: "sgg-statLabel" }, props.label),
				h("span", { className: "sgg-statValue" }, value),
				props.hint === undefined || props.hint === null ? null : h("span", { className: "sgg-statHint" }, props.hint),
				h("span", { className: "sgg-statCaret", "aria-hidden": "true" }, "▸")
			);
		}

		/* ---- #18：记录正文（frontmatter + body）编辑 ---- */

		/**
		 * 节点的记录路径：normalizeNode 把磁盘字段 source_md 规范化成 sourceMd，
		 * 但 /graph 的原始节点仍可能带 source_md —— 两个都认，别让编辑器假性「没有 source_md」。
		 */
		function nodeRecordPath(node) {
			if (node === null || node === undefined) return null;
			if (typeof node.sourceMd === "string" && node.sourceMd.length > 0) return node.sourceMd;
			if (typeof node.source_md === "string" && node.source_md.length > 0) return node.source_md;
			return null;
		}

		function fetchRecordBody(relPath) {
			return fetchJson("/record-body?path=" + encodeURIComponent(relPath));
		}

		function shortSha(value) {
			return typeof value === "string" && value.length > 0 ? value.slice(0, 12) : "?";
		}

		/**
		 * 客户端侧的路径守门（宿主还会再校验一次）：只接受 records/ 下的相对 .md 路径，
		 * 拒绝绝对路径、盘符、任何 . / .. 段与非 .md 后缀。
		 */
		function recordPathGuard(rel) {
			const text = typeof rel === "string" ? rel.trim() : "";
			if (text.length === 0) return { ok: false, code: "missing_path", message: "这条节点没有 source_md，无法定位记录" };
			if (text.startsWith("/") || /^[A-Za-z]:[\\/]/.test(text) || text.startsWith("~")) {
				return { ok: false, code: "path_outside_records", message: "只接受 records/ 下的相对路径（绝对路径 / 盘符 / ~ 一律拒绝）" };
			}
			const segments = text.split("/");
			if (segments.some((segment) => segment === ".." || segment === ".")) {
				return { ok: false, code: "path_outside_records", message: "路径里不允许 . 或 .. 段（越界）" };
			}
			if (!text.startsWith("records/") || !text.endsWith(".md")) {
				return { ok: false, code: "path_outside_records", message: "路径必须形如 records/<type>/<slug>.md" };
			}
			return { ok: true, code: null, message: null, path: text };
		}

		/**
		 * 把整份 markdown 拆成 frontmatter 段与正文段。frontmatter 必须是文件开头的
		 * 一段 --- … ---（与 sg_edit.py split_doc 同一口径：首行不许有前导内容）。
		 */
		function splitMarkdownDoc(text) {
			const source = typeof text === "string" ? text : "";
			const lines = source.split(/\r?\n/);
			if (lines.length === 0 || lines[0].trim() !== "---") {
				return { ok: false, error: "记录不以 --- 开头（no_frontmatter）", frontmatterText: "", body: source };
			}
			let close = -1;
			for (let index = 1; index < lines.length; index += 1) {
				if (lines[index].trim() === "---") { close = index; break; }
			}
			if (close === -1) {
				return { ok: false, error: "frontmatter 没有闭合的 ---（no_frontmatter）", frontmatterText: "", body: source };
			}
			return {
				ok: true,
				error: null,
				frontmatterText: lines.slice(0, close + 1).join("\n"),
				body: lines.slice(close + 1).join("\n")
			};
		}

		/**
		 * 保存前的守门：正文通道只重写 body（行级手术，frontmatter 逐字节不动）。
		 * 若用户在编辑器里动了 frontmatter，就明确拒绝并指向「字段编辑」，不静默丢弃。
		 */
		function markdownSaveModel(input) {
			const draft = input && typeof input.draft === "string" ? input.draft : "";
			const original = input && typeof input.frontmatterText === "string" ? input.frontmatterText : null;
			const parsed = splitMarkdownDoc(draft);
			if (parsed.ok !== true) return { ok: false, code: "bad_markdown", message: parsed.error };
			if (original !== null && parsed.frontmatterText !== original) {
				return {
					ok: false,
					code: "frontmatter_locked",
					message: "frontmatter 不走正文通道（正文通道只重写 body，保留行级手术）：请用「字段编辑」改它，本次未提交"
				};
			}
			return { ok: true, code: null, message: null, content: parsed.body };
		}

		function recordBodyModel(payload) {
			if (!isPlainObject(payload)) return null;
			const frontmatterText = typeof payload.frontmatterText === "string" ? payload.frontmatterText : "";
			const body = typeof payload.body === "string" ? payload.body : "";
			return {
				path: asText(payload.path),
				sha256: asText(payload.sha256),
				type: asText(payload.type),
				frontmatterText,
				body,
				bodyBytes: typeof payload.bodyBytes === "number" ? payload.bodyBytes : body.length,
				draft: frontmatterText.length > 0 ? frontmatterText + "\n" + body : body
			};
		}

		/** 409 的正文冲突文案：说清「没写入 + 先重新加载」，禁止静默覆盖。 */
		function recordBodyConflictText(error) {
			const model = writeErrorModel(error);
			if (model.status !== 409) return null;
			return "记录已被别处改过（409 " + model.code + "）：磁盘 sha " + shortSha(model.currentSha256)
				+ " …没有写入任何内容。先「重新加载」读到最新正文再保存，绝不静默覆盖。";
		}

		/* ---- #7：期刊候选（带出版社）与名单行 ---- */

		function journalCandidateModel(payload) {
			const list = payload && Array.isArray(payload.candidates) ? payload.candidates : [];
			return list.slice(0, JOURNAL_CANDIDATE_LIMIT).map((candidate) => {
				const name = asText(candidate && candidate.name) ?? "（无刊名）";
				const issn = asText(candidate && candidate.issn_l) ?? "";
				const publisher = asText(candidate && candidate.publisher) ?? (asText(candidate && candidate.press) ?? "");
				return {
					key: (issn.length > 0 ? issn : name) + "|" + name,
					name,
					issn,
					publisher,
					publisherText: publisher.length > 0 ? publisher : "注册表未记（仅名单行）",
					origin: asText(candidate && candidate.origin) ?? "registry",
					inList: candidate && candidate.in_list === true,
					listStatus: asText(candidate && candidate.list_status),
					reason: asText(candidate && candidate.reason) ?? ""
				};
			});
		}

		function journalRowCells(row) {
			return {
				name: asText(row && row.journal_name) ?? "—",
				issn: asText(row && row.issn_l) ?? "",
				family: asText(row && row.family) ?? "",
				tier: asText(row && row.tier) ?? "",
				status: asText(row && row.status) ?? "unknown"
			};
		}

		/* ---- #13：浮窗三张表 ---- */

		function kbBrief(node) {
			if (node === null || node === undefined || node.type !== "paper") return "—";
			const entries = Array.isArray(node.kbEntries) ? node.kbEntries.filter(isPlainObject) : [];
			if (entries.length === 0) return "未入库（快照无条目）";
			const ingested = entries.filter((entry) => entry.status === "ingested").length;
			if (ingested === entries.length) return "已入库";
			return "部分入库 " + ingested + "/" + entries.length;
		}

		function infoNodeRows(nodes) {
			return (Array.isArray(nodes) ? nodes : []).map((node) => ({
				id: node.id,
				type: TYPE_LABEL[node.type] ?? node.type ?? "未知",
				label: displayNodeLabel(node) ?? node.label ?? "—",
				tracking: node.tracking === true ? "已追踪" : "未追踪",
				kb: kbBrief(node)
			}));
		}

		function infoEdgeRows(edges) {
			return (Array.isArray(edges) ? edges : []).map((edge) => ({
				from: edge.from,
				to: edge.to,
				type: edge.type,
				score: fmtUnknown(edge.score),
				grade: edgeGradeLabel(edge.grade),
				role: asText(edge.role) ?? "—"
			}));
		}

		/* ---- #7 期刊管理：搜索候选（带出版社）+ 点选加入 + 每行 status 直接切换 ---- */

		/**
		 * 名单与搜索都读宿主：GET /journals（含 sha256 = CAS 基线）与
		 * GET /journals-search?q=。写入只发 POST /journals（add / set-status），
		 * 客户端不拼 shell、不直接写 markdown。
		 * initialState 是离线自检的注入入口；运行时调用方不传，行为不变。
		 */
		/* #7：点过候选就收起候选栏（焦点留在输入框也不重弹）；输入一变（search 里 picked 置空）才重开。 */
		function journalDropdownVisible(input) {
			const value = isPlainObject(input) ? input : {};
			if (value.picked !== null && value.picked !== undefined) return false;
			return true;
		}

		function JournalManager(props) {
			const toast = useToast();
			const [state, setState] = React.useState(() => {
				const injected = props.initialState !== undefined && props.initialState !== null ? props.initialState : null;
				if (injected !== null) return injected;
				return {
					rows: Array.isArray(props.rows) ? props.rows : [],
					sha: null,
					loading: true,
					error: null,
					query: "",
					results: [],
					resultsFor: "",
					picked: null,
					/* C1-1 ⑦（期刊侧同类缺陷）：候选高亮**默认不存在**（null = 从未置位），只有 ↑/↓ 或 hover 才置位。
					   旧实现新结果一律回到第一条 ⇒ 带空格的刊名（"Nature Reviews Microbiology"）会被第一条候选吃掉。 */
					activeIndex: null,
					searching: false,
					searchError: null,
					busy: null
				};
			});
			const reload = React.useCallback(async () => {
				try {
					const payload = await fetchJson("/journals");
					setState((prev) => ({
						...prev,
						rows: payload && Array.isArray(payload.rows) ? payload.rows : [],
						sha: payload && typeof payload.sha256 === "string" ? payload.sha256 : null,
						loading: false,
						error: null
					}));
				} catch (error) {
					setState((prev) => ({ ...prev, loading: false, error: error && error.message ? error.message : String(error) }));
				}
			}, []);
			React.useEffect(() => {
				if (props.initialState !== undefined && props.initialState !== null) return;
				if (state.sha === null && state.loading === true) reload();
			}, [reload]);

			const search = async (text) => {
				const raw = String(text === undefined || text === null ? "" : text);
				const query = raw.trim();
				setState((prev) => ({ ...prev, query: raw, picked: null }));
				if (query.length < JOURNAL_SEARCH_MIN_CHARS) {
					setState((prev) => ({ ...prev, results: [], resultsFor: "", activeIndex: null, searching: false, searchError: null }));
					return;
				}
				setState((prev) => ({ ...prev, searching: true, searchError: null }));
				try {
					const payload = await fetchJson("/journals-search?q=" + encodeURIComponent(query));
					setState((prev) => ({ ...prev, searching: false, results: journalCandidateModel(payload), resultsFor: query, activeIndex: null, searchError: null }));
				} catch (error) {
					setState((prev) => ({ ...prev, searching: false, results: [], resultsFor: query, activeIndex: null, searchError: error && error.message ? error.message : String(error) }));
				}
			};

			const patchRow = (line, status) => {
				setState((prev) => ({
					...prev,
					rows: prev.rows.map((row) => (row && row.line === line ? { ...row, status } : row))
				}));
			};

			/* #7：失败必须 toast + 把 UI 回滚成磁盘上的旧值（乐观更新只活到错误为止）。 */
			const setStatus = async (row, next) => {
				if (row === null || row === undefined || state.sha === null || state.busy !== null) return;
				const status = String(next);
				const previous = row.status;
				patchRow(row.line, status);
				setState((prev) => ({ ...prev, busy: row.line }));
				try {
					const result = await postJson("/journals", {
						action: "set-status",
						journal: row.journal_name,
						issn_l: row.issn_l,
						status,
						actor: WRITE_ACTOR,
						ifMatchSha256: state.sha
					});
					toast.show("「" + row.journal_name + "」→ " + status + "（" + String(result && result.route ? result.route : "ok") + "）", "ok");
					await reload();
					if (typeof props.onSaved === "function") props.onSaved();
				} catch (error) {
					const model = writeErrorModel(error);
					patchRow(row.line, previous);
					toast.show("切换 status 失败：" + model.message + "（" + model.code + "），已回滚显示", "error");
					if (model.status === 409) await reload();
				} finally {
					setState((prev) => ({ ...prev, busy: null }));
				}
			};

			const add = async (candidate) => {
				if (candidate === null || candidate === undefined) return;
				/* #7：点候选即回填刊名并收起候选栏（不论是否已在名单里，用户点了就该收到反馈）。 */
				setState((prev) => ({ ...prev, query: candidate.name, results: [], resultsFor: "", picked: candidate.key, searchError: null }));
				if (candidate.inList === true) {
					toast.show("「" + candidate.name + "」已在名单中（" + String(candidate.listStatus ?? "?") + "），未写入", "warn");
					return;
				}
				if (state.sha === null || state.busy !== null) return;
				setState((prev) => ({ ...prev, busy: candidate.key }));
				try {
					const result = await postJson("/journals", {
						action: "add",
						journal: candidate.name,
						issn_l: candidate.issn,
						publisher: candidate.publisher,
						family: "other",
						tier: "C",
						status: "active",
						actor: WRITE_ACTOR,
						ifMatchSha256: state.sha
					});
					const unchanged = result && result.unchanged === true;
					toast.show(unchanged ? "「" + candidate.name + "」已存在，未改动" : "已加入高亮名单：" + candidate.name, "ok");
					await reload();
					if (typeof props.onSaved === "function") props.onSaved();
				} catch (error) {
					const model = writeErrorModel(error);
					toast.show("加入失败：" + model.message + "（" + model.code + "）", "error");
					if (model.status === 409) await reload();
				} finally {
					setState((prev) => ({ ...prev, busy: null }));
				}
			};

			const rows = Array.isArray(state.rows) ? state.rows : [];
			const candidates = Array.isArray(state.results) ? state.results : [];
			/* #2：候选栏是否真的开着（有结果且没被点选收起）——Space/Enter 的拦截条件就是它。 */
			const listOpen = candidates.length > 0 && journalDropdownVisible({ picked: state.picked }) !== false;
			/* C1-1 ⑦：与画布同一个语义（searchHighlightModel）—— 只有显式置位（↑/↓ 或 hover）才算高亮存在，有候选不算。 */
			const highlight = searchHighlightModel({
				highlightIndex: state.activeIndex === undefined ? null : state.activeIndex,
				candidateCount: listOpen === true ? candidates.length : 0
			});
			const activeIndex = highlight.index;
			const statusCounts = { active: 0, needs_review: 0, retired: 0 };
			for (const row of rows) {
				const key = String(row && row.status ? row.status : "unknown");
				statusCounts[key] = (statusCounts[key] ?? 0) + 1;
			}
			return h("div", { className: "sgg-journals" },
				h("div", { className: "sgg-journalSearch" },
					h("input", {
						className: "sgg-searchInput",
						type: "search",
						value: state.query,
						placeholder: "搜刊名或 ISSN（≥" + JOURNAL_SEARCH_MIN_CHARS + " 字符），候选带出版社",
						"aria-label": "搜索期刊注册表",
						onChange: (event) => { search(event.target.value); },
						/*
						 * #7：ESC 清空并收起候选，回到未选中态。
						 * #2：候选栏开着时 Space / Enter 都选中当前高亮项（等同点击）；
						 *      候选栏没开时 Space 原样进输入值（带空格的刊名照常输入）。
						 */
						onKeyDown: (event) => {
							if (event.key === SEARCH_SPACE_KEY || event.key === "Spacebar") {
								if (spaceKeyAction({ panelOpen: listOpen, highlightIndex: activeIndex, candidateCount: candidates.length }) === "select") {
									event.preventDefault();
									add(candidates[activeIndex]);
								}
								return;
							}
							if (event.key === "ArrowDown" || event.key === "ArrowUp") {
								if (listOpen === false) return;
								event.preventDefault();
								setState((prev) => ({
									...prev,
									/* C1-1 ②：↑/↓ 才移动高亮（未置位时 ↓ 进第一条、↑ 进最后一条）。 */
									activeIndex: searchHighlightStep({ highlightIndex: activeIndex, candidateCount: candidates.length, delta: event.key === "ArrowDown" ? 1 : -1 }).highlightIndex
								}));
								return;
							}
							if (event.key === "Enter") {
								const decision = searchKeyAction({ key: "Enter", panelOpen: listOpen, highlightIndex: activeIndex, candidateCount: candidates.length });
								if (decision.action !== "select") return;
								event.preventDefault();
								add(candidates[decision.highlightIndex]);
								return;
							}
							if (event.key !== "Escape") return;
							event.stopPropagation();
							setState((prev) => ({ ...prev, query: "", results: [], resultsFor: "", activeIndex: null, picked: null, searching: false, searchError: null }));
						}
					}),
					h("span", { className: "sgg-subtitle" }, "名单 " + rows.length + " 行 · active " + statusCounts.active
						+ " / needs_review " + statusCounts.needs_review + " / retired " + statusCounts.retired
						+ (state.sha === null ? "" : " · sha " + shortSha(state.sha)))
				),
				state.searching === true ? h("div", { className: "sgg-emptyHint" }, "搜索中…") : null,
				state.searchError === null ? null : h("div", { className: "sgg-notice", "data-tone": "error" }, "搜索失败：" + state.searchError),
				listOpen === false ? null : h("div", { className: "sgg-candidateList" },
					h("div", { className: "sgg-emptyHint" }, "候选 " + candidates.length + " 条（点行加入；出版社用来区分同名刊）："),
					candidates.map((candidate, index) => h("button", {
						key: "cand-" + candidate.key,
						type: "button",
						className: "sgg-candidate",
							"aria-selected": listOpen === true && highlight.present === true && highlight.index === index ? "true" : "false",
							"data-active": listOpen === true && highlight.present === true && highlight.index === index ? "1" : "0",
						"data-in-list": candidate.inList === true ? "1" : "0",
							/* C1-1 ⑦：hover 也置位高亮（与画布搜索框一致）。 */
							onMouseEnter: () => setState((prev) => ({ ...prev, activeIndex: index })),
						"data-issn": candidate.issn,
						disabled: state.busy === candidate.key,
						title: candidate.inList === true ? "已在名单（" + String(candidate.listStatus ?? "?") + "）" : "点击加入高亮名单",
						onClick: () => { add(candidate); }
					},
						h("span", { className: "sgg-candidateName" }, candidate.name),
						h("span", { className: "sgg-candidateMeta sgg-mono" }, candidate.issn.length > 0 ? candidate.issn : "ISSN 未知"),
						h("span", { className: "sgg-candidateMeta" }, "出版社 " + candidate.publisherText),
						h("span", { className: "sgg-candidateMeta" }, candidate.inList === true ? "已在名单：" + String(candidate.listStatus ?? "?") : "点击加入"),
						candidate.reason.length === 0 ? null : h("span", { className: "sgg-candidateWhy" }, candidate.reason)
					))
				),
				state.error === null ? null : h("div", { className: "sgg-notice", "data-tone": "error" }, "名单读取失败：" + state.error),
				h(JournalTable, { rows, onSetStatus: setStatus, busyLine: state.busy }),
				h(ToastBar, { toast: toast.toast, onClose: toast.clear })
			);
		}

		/* ---- #6 表头排序 + 筛选（纯函数，自检可直接调用） ---- */

		/** 三态切换：未排序 → 升序 → 降序 → 未排序。切换列时从升序重新开始。 */
		function infoSortToggle(current, column) {
			const key = asText(column);
			const state = isPlainObject(current) ? current : null;
			if (key === null) return { column: null, direction: "none" };
			if (state === null || asText(state.column) !== key) return { column: key, direction: "asc" };
			if (state.direction === "asc") return { column: key, direction: "desc" };
			if (state.direction === "desc") return { column: null, direction: "none" };
			return { column: key, direction: "asc" };
		}

		/** 单元格比较：两边都能当数字（score 之类）就按数值比，否则按本地化文本比。 */
		function infoCompare(left, right) {
			const a = asNumber(left);
			const b = asNumber(right);
			if (a !== null && b !== null) return a === b ? 0 : a < b ? -1 : 1;
			const x = asText(left) ?? "";
			const y = asText(right) ?? "";
			return x.localeCompare(y, "zh-Hans");
		}

		/** 全列不区分大小写的子串筛选；空查询原样返回。 */
		function infoFilterRows(rows, query) {
			const list = Array.isArray(rows) ? rows : [];
			const needle = (asText(query) ?? "").trim().toLowerCase();
			if (needle.length === 0) return list.slice();
			return list.filter((row) => {
				if (!isPlainObject(row)) return false;
				return Object.keys(row).some((key) => {
					const text = asText(row[key]);
					return text !== null && text.toLowerCase().indexOf(needle) !== -1;
				});
			});
		}

		/** 稳定排序：同值行保持原顺序；direction 为 none / 列不在 columns 里 ⇒ 原样返回。 */
		function infoSortRows(rows, sort, columns) {
			const list = Array.isArray(rows) ? rows : [];
			const state = isPlainObject(sort) ? sort : {};
			const key = asText(state.column);
			const direction = asText(state.direction) ?? "none";
			if (key === null || direction === "none") return list.slice();
			const keys = (Array.isArray(columns) ? columns : []).map((entry) => asText(isPlainObject(entry) ? entry.key : entry));
			if (keys.indexOf(key) === -1) return list.slice();
			const sign = direction === "desc" ? -1 : 1;
			return list
				.map((row, index) => ({ row: row, index: index }))
				.sort((left, right) => {
					const diff = infoCompare(isPlainObject(left.row) ? left.row[key] : null, isPlainObject(right.row) ? right.row[key] : null);
					return diff === 0 ? left.index - right.index : diff * sign;
				})
				.map((entry) => entry.row);
		}

		/** #6 只读表的列定义（顺序即列顺序）。 */
		const INFO_NODE_COLUMNS = Object.freeze([
			{ key: "id", label: "id", mono: true },
			{ key: "type", label: "类型" },
			{ key: "label", label: "名称" },
			{ key: "tracking", label: "追踪" },
			{ key: "kb", label: "KB 状态" }
		]);
		const INFO_EDGE_COLUMNS = Object.freeze([
			{ key: "from", label: "from", mono: true },
			{ key: "to", label: "to", mono: true },
			{ key: "type", label: "type" },
			{ key: "score", label: "score" },
			{ key: "grade", label: "grade" },
			{ key: "role", label: "role" }
		]);

		/** #6：表头可排序 + 每表一个筛选框的只读表（排序/筛选都只改本地视图，不回写路由）。 */
		function InfoTable(props) {
			const columns = Array.isArray(props.columns) ? props.columns : [];
			const rows = Array.isArray(props.rows) ? props.rows : [];
			const label = asText(props.label) ?? "明细";
			const [query, setQuery] = React.useState("");
			const [sort, setSort] = React.useState({ column: null, direction: "none" });
			const shown = infoSortRows(infoFilterRows(rows, query), sort, columns);
			return h("div", { className: "sgg-infoTableWrap", "data-table": asText(props.tableId) ?? label },
				h("div", { className: "sgg-tableBar" },
					h("input", {
						className: "sgg-searchInput",
						type: "search",
						value: query,
						placeholder: "筛选" + label + "（全列，不区分大小写）",
						"aria-label": label + "筛选",
						onChange: (event) => { setQuery(asText(event.target.value) ?? ""); }
					}),
					h("span", { className: "sgg-tableCount" }, String(shown.length) + " / " + String(rows.length) + " 行")
				),
				h("table", { className: "sgg-table" },
					h("thead", null, h("tr", null, columns.map((column) => {
						const active = asText(sort.column) === column.key;
						const direction = active ? sort.direction : "none";
						return h("th", { key: "th-" + column.key },
							h("button", {
								type: "button",
								className: "sgg-sortHeader",
								"data-column": column.key,
								"data-direction": direction,
								"aria-label": column.label + "排序",
								onClick: () => { setSort((current) => infoSortToggle(current, column.key)); }
							},
								column.label,
								h("span", { className: "sgg-sortCaret", "aria-hidden": "true" }, direction === "asc" ? "▲" : direction === "desc" ? "▼" : "↕")
							)
						);
					}))),
					h("tbody", null, shown.map((row, index) => h("tr", { key: "row-" + index },
						columns.map((column) => h("td", {
							key: "td-" + column.key,
							className: column.mono === true ? "sgg-mono" : null
						}, asText(isPlainObject(row) ? row[column.key] : null) ?? ""))
					)))
				)
			);
		}

		/** #5：入口卡删除后，外层两项统计搬进浮窗「高亮期刊」页签（表单按钮下方、只读快照上方）。 */
		function infoJournalStats(stats) {
			const source = isPlainObject(stats) ? stats : null;
			if (source === null) return null;
			const active = asNumber(source.active);
			const total = asNumber(source.total);
			return h("div", { className: "sgg-journalStats" },
				h("span", { className: "sgg-journalStat" }, "active / 总行数：" + (active === null ? "—" : String(active)) + " / " + (total === null ? "—" : String(total))),
				h("span", { className: "sgg-journalStat" }, "呼吸环命中：" + (asText(source.breath) ?? "无高亮"))
			);
		}

		/* ---- #13 顶栏三入口 → 一个浮窗（节点 / 边 / 高亮期刊） ---- */

		function GraphInfoPopover(props) {
			const open = props.open === true;
			const tab = INFO_TABS.some((entry) => entry.id === props.tab) ? props.tab : "nodes";
			const toast = useToast();
			const onClose = typeof props.onClose === "function" ? props.onClose : null;
			React.useEffect(() => {
				if (open !== true || onClose === null) return undefined;
				const onKey = (event) => { if (event.key === "Escape") onClose(); };
				window.addEventListener("keydown", onKey);
				return () => window.removeEventListener("keydown", onKey);
			}, [open, onClose]);
			if (open !== true) return null;
			const nodeRows = infoNodeRows(props.nodes);
			const edgeRows = infoEdgeRows(props.edges);
			const journalRows = Array.isArray(props.rows) ? props.rows : [];
			const counts = { nodes: nodeRows.length, edges: edgeRows.length, journals: journalRows.length };
			/* #6：表格换成 InfoTable（表头三态排序 + 每表筛选框）；列定义走 INFO_*_COLUMNS。 */
			const body = tab === "journals"
				? h(JournalManager, { rows: journalRows, onSaved: props.onSaved })
				: tab === "edges"
					? h(InfoTable, { tableId: "edges", label: "边", columns: INFO_EDGE_COLUMNS, rows: edgeRows })
					: h(InfoTable, { tableId: "nodes", label: "节点", columns: INFO_NODE_COLUMNS, rows: nodeRows });
			/* #5：期刊统计条只在「高亮期刊」页签出现，排在表单按钮之后、只读快照之前。 */
			const statsBar = tab === "journals" ? infoJournalStats(props.journalStats) : null;
			const hint = h("div", { className: "sgg-infoHint" }, "只读快照：节点/边取自 GET /graph，期刊取自 GET /journals；「高亮期刊」页签里的加入与 status 切换走 CAS 写路由（校验和写在请求体里，客户端不写文件）。");
			return h("div", {
				className: "sgg-infoBackdrop",
				role: "presentation",
				onPointerDown: (event) => { if (event.target === event.currentTarget && onClose !== null) onClose(); }
			},
				h("div", { className: "sgg-infoPanel", role: "dialog", "aria-modal": "true", "aria-label": "节点 / 边 / 高亮期刊明细" },
					h("div", { className: "sgg-infoHead" },
						/* #12：标题完整显示（不 truncate、不 ellipsis，窄屏换行）。 */
						h("div", { className: "sgg-infoTitle" }, "节点 / 边 / 高亮期刊明细"),
						h("div", { className: "sgg-infoTabs" },
							INFO_TABS.map((entry) => h("button", {
								key: "itab-" + entry.id,
								type: "button",
								className: "sgg-button",
								"data-variant": entry.id === tab ? "primary" : "secondary",
								"data-tab": entry.id,
								"aria-pressed": entry.id === tab ? "true" : "false",
								onClick: () => { if (typeof props.onTab === "function") props.onTab(entry.id); }
							}, entry.label + " " + String(counts[entry.id]))),
							h("button", {
								type: "button",
								className: "sgg-button",
								onClick: () => {
									const payload = { nodes: nodeRows, edges: edgeRows, journals: journalRows.map((row) => journalRowCells(row)) };
									const copied = copyText(JSON.stringify(payload, null, 2));
									toast.show(copied ? "已复制当前明细 JSON" : "复制失败：浏览器拒绝剪贴板", copied ? "ok" : "error");
								}
							}, "复制 JSON")
						),
						/* #6：关闭按钮移到浮窗右上角（×）；ESC 与点遮罩空白仍可关。 */
						onClose === null ? null : h("button", {
							type: "button",
							className: "sgg-infoClose",
							"aria-label": "关闭（ESC）",
							title: "关闭（ESC）",
							onClick: onClose
						}, "×")
					),
					statsBar === null ? hint : null,
					h("div", { className: "sgg-infoScroll" }, body),
					statsBar,
					statsBar === null ? null : hint,
					h(ToastBar, { toast: toast.toast, onClose: toast.clear })
				)
			);
		}

		/* ---- #18 记录正文：整份 markdown 可编辑，只有正文写回（frontmatter 走字段通道） ---- */

		function RecordBodyEditor(props) {
			const node = props.node;
			const rel = nodeRecordPath(node);
			const toast = useToast();
			const [state, setState] = React.useState({ open: false, loading: false, error: null, model: null, draft: "", busy: false, conflict: null });
			const load = React.useCallback(async () => {
				if (rel === null) return;
				const guard = recordPathGuard(rel);
				setState((prev) => ({ ...prev, open: true, loading: true, error: guard.ok === true ? null : guard.message, conflict: null }));
				if (guard.ok !== true) return;
				try {
					const payload = await fetchRecordBody(guard.path);
					const model = recordBodyModel(payload);
					if (model === null) throw new Error("宿主返回的记录正文不是对象");
					setState({ open: true, loading: false, error: null, model, draft: model.draft, busy: false, conflict: null });
				} catch (error) {
					setState((prev) => ({ ...prev, open: true, loading: false, error: error && error.message ? error.message : String(error) }));
				}
			}, [rel]);
			if (rel === null) return null;
			const model = state.model;
			const dirty = model !== null && state.draft !== model.draft;
			const save = async () => {
				if (model === null || state.busy === true) return;
				const verdict = markdownSaveModel({ draft: state.draft, frontmatterText: model.frontmatterText });
				if (verdict.ok !== true) { toast.show(verdict.message, "warn"); return; }
				setState((prev) => ({ ...prev, busy: true, conflict: null }));
				try {
					const result = await postJson("/record-body", {
						path: model.path ?? rel,
						content: verdict.content,
						ifMatchSha256: model.sha256,
						actor: WRITE_ACTOR
					});
					const sync = result && result.sync ? result.sync : null;
					const syncText = sync === null
						? ""
						: "，已自动 sync（written " + String(sync.written ?? "?") + " / unchanged " + String(sync.unchanged ?? "?") + "）";
					toast.show((result && result.unchanged === true ? "正文没有变化（未写盘）" : "已保存记录正文") + syncText, "ok");
					await load();
					if (typeof props.onSaved === "function") props.onSaved();
				} catch (error) {
					const conflict = recordBodyConflictText(error);
					const described = writeErrorModel(error);
					setState((prev) => ({ ...prev, busy: false, conflict }));
					if (conflict === null) toast.show("保存正文失败：" + described.message + "（" + described.code + "）", "error");
				}
			};
			const children = [h("div", { className: "sgg-sectionTitle", key: "rb-title" }, "记录正文（markdown，CAS 写回）")];
			if (state.open !== true) {
				children.push(h("div", { className: "sgg-recordActions", key: "rb-open" },
					h("button", { type: "button", className: "sgg-button", "data-variant": "secondary", onClick: () => { load(); } }, state.loading === true ? "读取中…" : "打开记录"),
					h("span", { className: "sgg-emptyHint" }, "在面板内编辑整份记录并保存；写回走 /record-body 的 CAS 通道，成功后自动 sync。")
				));
				return h("div", { className: "sgg-editor sgg-markdown", key: "rb-closed" }, children.concat([h(ToastBar, { key: "rb-toast0", toast: toast.toast, onClose: toast.clear })]));
			}
			if (state.loading === true) children.push(h("div", { className: "sgg-emptyHint", key: "rb-loading" }, "读取记录正文…"));
			if (state.error !== null) children.push(h("div", { className: "sgg-notice", "data-tone": "error", key: "rb-error" }, "读取失败：" + state.error));
			if (model !== null) {
				children.push(h("div", { className: "sgg-emptyHint", key: "rb-meta" },
					"sha " + shortSha(model.sha256) + " · 正文 " + String(model.bodyBytes) + " 字节 · " + (dirty ? "有未保存修改" : "无改动")));
				children.push(h("pre", { className: "sgg-markdownView", key: "rb-fm" }, model.frontmatterText));
				children.push(h("textarea", {
					key: "rb-draft",
					className: "sgg-textarea sgg-markdownEditor",
					rows: 12,
					value: state.draft,
					disabled: state.busy === true,
					"aria-label": "记录 markdown（frontmatter 只读呈现，正文可编辑）",
					onChange: (event) => setState((prev) => ({ ...prev, draft: event.target.value }))
				}));
				children.push(h("div", { className: "sgg-recordActions", key: "rb-actions" },
					h("button", { type: "button", className: "sgg-button", "data-variant": "primary", disabled: state.busy === true || dirty !== true, onClick: () => { save(); } }, state.busy === true ? "保存中…" : "保存并 sync"),
					h("button", {
						type: "button",
						className: "sgg-button",
						disabled: state.busy === true || dirty !== true,
						onClick: () => { setState((prev) => ({ ...prev, draft: model.draft })); toast.show("已丢弃本地改动", "warn"); }
					}, "撤销改动"),
					h("button", { type: "button", className: "sgg-button", disabled: state.busy === true, onClick: () => { load(); } }, "重新加载")
				));
				if (state.conflict !== null) {
					children.push(h("div", { className: "sgg-notice", "data-tone": "warn", key: "rb-conflict" }, state.conflict,
						h("button", { type: "button", className: "sgg-button", onClick: () => { load(); } }, "重新加载（丢弃本地改动）")));
				}
			}
			children.push(h(ToastBar, { key: "rb-toast", toast: toast.toast, onClose: toast.clear }));
			return h("div", { className: "sgg-editor sgg-markdown", key: "rb-editor" }, children);
		}

		function JournalTable(props) {
			const rows = Array.isArray(props.rows) ? props.rows : [];
			const shown = rows.slice(0, JOURNAL_PREVIEW_ROWS);
			const onSetStatus = typeof props.onSetStatus === "function" ? props.onSetStatus : null;
			const busyLine = props.busyLine === undefined ? null : props.busyLine;
			if (rows.length === 0) {
				return h("div", { className: "sgg-tableWrap" }, h("div", { className: "sgg-empty" }, "名单里还没有期刊行。"));
			}
			return h("div", { className: "sgg-tableWrap" },
				h("table", { className: "sgg-table" },
					h("thead", null, h("tr", null,
						h("th", null, "刊名"),
						h("th", null, "issn_l"),
						h("th", null, "family"),
						h("th", null, "tier"),
						h("th", null, "status")
					)),
					h("tbody", null, shown.map((row, index) => h("tr", { key: String(row.line ?? index), "data-line": String(row.line ?? "") },
						h("td", null, row.journal_name),
						h("td", { className: "sgg-mono" }, row.issn_l),
						h("td", null, row.family),
						h("td", null, row.tier),
						h("td", null, onSetStatus === null
							? h(StatusPill, { status: row.status })
							: h("select", {
								className: "sgg-select sgg-statusSelect",
								value: row.status,
								disabled: busyLine !== null && busyLine === row.line,
								"aria-label": "切换 " + row.journal_name + " 的 status",
								onChange: (event) => onSetStatus(row, event.target.value)
							}, JOURNAL_STATUS_OPTIONS.map((status) => h("option", { key: status, value: status }, JOURNAL_STATUS_LABEL[status] ?? status)))
						)
					)))
				),
				rows.length > shown.length ? h("div", { className: "sgg-empty" }, "显示前 " + shown.length + " 行，共 " + rows.length + " 行。") : null
			);
		}
		function nodeRadius(node) {
			const base = NODE_RADIUS[node.type] ?? NODE_RADIUS.unknown;
			return base;
		}

		/**
		 * #14 节点形状：论文=羊皮纸/卷轴，作者=人形（头+肩），机构=柱廊建筑。
		 * 返回一个 <g class="sgg-nodeShape"> 包住基元 ⇒ 选中/中心/等级的描边规则
		 * 依旧只作用在描边上，不替换或盖住形状本身。
		 */
		function nodeShape(node, radius, level) {
			const band = level === null || level === undefined ? "none" : String(level);
			const type = node !== null && node !== undefined && typeof node.type === "string" ? node.type : "unknown";
			const primitives = shapePrimitives(type, radius);
			return h("g", { className: "sgg-nodeShape", "data-level": band, "data-type": type },
				primitives.map((primitive, index) => shapeElement(primitive, "ns-" + type + "-" + index))
			);
		}
		function truncate(text, limit) {
			const value = asText(text) ?? "";
			return value.length > limit ? value.slice(0, limit - 1) + "…" : value;
		}

		function nodeTooltip(node) {
			const lines = [node.label];
			lines.push(TYPE_LABEL[node.type] ?? node.type);
			if (node.journalMatch && node.journalMatch.hit) {
				lines.push("高亮：" + node.journalMatch.journal.journal_name + "（" + (MATCH_REASON_LABEL[node.journalMatch.reason] ?? node.journalMatch.reason) + "）");
			}
			if (node.tracking === true) lines.push("已追踪");
			if (node.needsReview) lines.push("待复核");
			return lines.join("\n");
		}


		function GraphCanvas(props) {
			const nodes = Array.isArray(props.nodes) ? props.nodes : [];
			const edges = Array.isArray(props.edges) ? props.edges : [];
			const breath = props.breath ?? { mode: "off", reason: "no-highlight" };
			const selectedId = props.selectedId ?? null;
			const onSelect = props.onSelect;
			const onCenter = props.onCenter;
			const view = props.view ?? VIEW_DEFAULTS;
			const strengths = props.strengths instanceof Map ? props.strengths : new Map();
			const centerId = props.centerId ?? null;
			const folded = props.folded ?? null;
			const tiers = props.tiers ?? { levels: LEVELS.slice(), hop1: false, incidentOnly: false };
			const tierCountsProp = props.tierCounts ?? { I: 0, II: 0, III: 0, none: 0 };
			const onOpenTierCard = props.onOpenTierCard;
			/* #5：双击节点 = 设为中心并进入 1 跳（直接邻居）视图；单击只定位，不换层级。 */
			const onEnterOneHop = props.onEnterOneHop;
			/* #C1-a：视觉权重设置与「此刻是否做分级」；#C3：分区布局 + 固定态。 */
			/* 七项显示设置（六项数值 + centerCardAlways）来自页面状态（权威 = view.json 的 #sgv:display）；
			   不传时就是默认值 ⇒ 既有渲染读数逐值不变。useMemo 保住引用，免得布局每次渲染重算。 */
			const displayRaw = props.display;
			const display = React.useMemo(() => normalizeDisplayView(displayRaw), [displayRaw]);
			/* 画布上方「隐藏淡化」把 alpha < 1 的节点 / 边压到 0。 */
			const hideFaded = props.hideFaded === true;
			const weights = normalizeWeightSettings(props.weights);
			const graded = props.graded === true;
			const partition = props.partition === true;
			const frozen = props.frozen === true;
			const trackedIdsProp = props.trackedIds instanceof Set ? props.trackedIds : null;

			const baseLayout = React.useMemo(() => {
				/* #9：nodeGap / bandGap 进这两个系数（默认 1 / 1 ⇒ 与 #C1-c 的读数完全一致）。 */
				const force = forceLayout(nodes, edges, { width: CANVAS_WIDTH, height: CANVAS_HEIGHT, padding: CANVAS_PADDING, display });
				/* #C3：局部视图把论文 / 作者 / 机构各收进一栏；切换时靠既有 tween 平滑过渡。 */
				/* 只有局部视图（邻居层级）显式传 true 才分区；默认/「显示全部」保持原力导向。 */
				if (partition !== true) return force;
				return partitionLayout(nodes, force, { width: CANVAS_WIDTH, height: CANVAS_HEIGHT, padding: CANVAS_PADDING });
			}, [nodes, edges, partition, display]);
			const [pinned, setPinned] = React.useState(() => {
				const seeded = new Map();
				const ids = Array.isArray(props.initialPins) ? props.initialPins : [];
				for (const id of ids) {
					const base = baseLayout.get(id);
					if (base !== undefined) seeded.set(id, base);
				}
				return seeded;
			});
			const [pan, setPan] = React.useState({ x: 0, y: 0 });
			const [zoom, setZoom] = React.useState(() => (typeof props.initialZoom === "number" && props.initialZoom > 0 ? props.initialZoom : 1));
			const [dragKind, setDragKind] = React.useState(null);
			const hostRef = React.useRef(null);
			const dragRef = React.useRef(null);
			/* #2：按下位置留着给 click 判断「这一次是点击还是拖拽的尾巴」。 */
			const lastPressRef = React.useRef(null);
			/* #5：滚轮缩放要读「此刻」的 zoom/pan，不能闭包住首帧值（旧实现 setZoom 只看 zoom）。 */
			const viewportRef = React.useRef({ zoom, pan });
			viewportRef.current = { zoom, pan };
			/* #3：悬浮 0.5 秒才出文字与悬浮卡；离开立刻收。 */
			const [hover, setHover] = React.useState({ id: null, ready: false });
			const hoverTimerRef = React.useRef(null);
			/* #1：长按 1 秒开层级卡片（与双击同一动作）。 */
			const longPressRef = React.useRef(null);
			const clearLongPress = () => {
				if (longPressRef.current !== null) {
					clearTimeout(longPressRef.current);
					longPressRef.current = null;
				}
			};
			const clearHoverTimer = () => {
				if (hoverTimerRef.current !== null) {
					clearTimeout(hoverTimerRef.current);
					hoverTimerRef.current = null;
				}
			};
			React.useEffect(() => () => {
				clearLongPress();
				clearHoverTimer();
				clearClickTimer();
			}, []);
			const openTierCardFor = (id) => {
				if (typeof onOpenTierCard !== "function") return;
				onOpenTierCard(id);
			};

			/*
			 * #5：单击定位延后到双击窗口结束才执行（窗口内不动画布），
			 * 窗口内同一节点再点一次则取消定位、改走「进入 1 跳视图」。
			 * pendingClickRef/clickTimerRef 是这次点击仲裁的全部状态。
			 */
			const pendingClickRef = React.useRef(null);
			const clickTimerRef = React.useRef(null);
			const oneHopAtRef = React.useRef(null);
			const clearClickTimer = () => {
				if (clickTimerRef.current !== null) {
					clearTimeout(clickTimerRef.current);
					clickTimerRef.current = null;
				}
			};
			const runSingleClick = (id) => {
				if (typeof onSelect === "function") onSelect(id);
				if (typeof onCenter === "function") onCenter(id);
			};
			/* 双击入口（第二次点击与浏览器 dblclick 都会走到这里）：600ms 内同一节点只执行一次。 */
			const enterOneHopFor = (id) => {
				const now = Date.now();
				const last = oneHopAtRef.current;
				if (last !== null && last.id === id && now - last.at <= DOUBLE_CLICK_MS * 2) return;
				oneHopAtRef.current = { id, at: now };
				clearClickTimer();
				pendingClickRef.current = null;
				if (typeof onEnterOneHop === "function") onEnterOneHop(id);
				else runSingleClick(id);
			};

			React.useEffect(() => {
				if (typeof props.onViewport !== "function") return;
				props.onViewport({ zoom, pins: Array.from(pinned.keys()) });
			}, [zoom, pinned, props.onViewport]);

			const positions = React.useMemo(() => {
				const merged = new Map();
				for (const node of nodes) {
					const base = baseLayout.get(node.id) ?? { x: CANVAS_WIDTH / 2, y: CANVAS_HEIGHT / 2 };
					const fixed = pinned.get(node.id);
					merged.set(node.id, fixed === undefined ? base : fixed);
				}
				return merged;
			}, [nodes, baseLayout, pinned]);

			const radii = React.useMemo(() => nodeRadii(nodes, strengths, view), [nodes, strengths, view]);
			/* #9：边粗细系数 / 边透明度也进补间目标（改设置后与位置一起 450ms 过渡）。 */
			const targets = React.useMemo(
				() => targetsFrom(nodes, edges, positions, radii, view.levelThresholds, display),
				[nodes, edges, positions, radii, view, display]
			);
			const shown = useTweenedTargets(targets, TRANSITION_MS);

			const viewportScale = () => {
				const element = hostRef.current;
				if (element === null || typeof element.getBoundingClientRect !== "function") return 1;
				const rect = element.getBoundingClientRect();
				if (rect.width <= 0 || rect.height <= 0) return 1;
				return Math.min(rect.width / CANVAS_WIDTH, rect.height / CANVAS_HEIGHT) || 1;
			};

			const beginPan = (event) => {
				if (event.button !== undefined && event.button !== 0 && event.pointerType === "mouse") return;
				dragRef.current = { kind: "pan", startX: event.clientX, startY: event.clientY, scale: viewportScale(), panX: pan.x, panY: pan.y };
				setDragKind("pan");
			};

			const beginNodeDrag = (event, node) => {
				event.stopPropagation();
				if (event.button !== undefined && event.button !== 0 && event.pointerType === "mouse") return;
				const position = positions.get(node.id) ?? { x: CANVAS_WIDTH / 2, y: CANVAS_HEIGHT / 2 };
				dragRef.current = {
					kind: "node",
					id: node.id,
					startX: event.clientX,
					startY: event.clientY,
					scale: viewportScale(),
					zoom,
					nodeX: position.x,
					nodeY: position.y
				};
				setDragKind("node");
				/* #2：选中与设中心都留到 click（拖拽松手不执行），这里只记下按下的位置。 */
				lastPressRef.current = { id: node.id, x: event.clientX, y: event.clientY };
				dragRef.current.moved = false;
				/* #1：按住不动 1000ms = 打开层级卡片（与双击等价）；拖拽或提前松手都作废。 */
				clearLongPress();
				longPressRef.current = setTimeout(() => {
					longPressRef.current = null;
					const drag = dragRef.current;
					const verdict = longPressVerdict({ elapsedMs: LONG_PRESS_MS, movedPx: drag === null || drag.moved === true ? DRAG_CANCEL_PX + 1 : 0, cancelled: drag === null });
					if (verdict.fire === true) openTierCardFor(node.id);
				}, LONG_PRESS_MS);
			};

			React.useEffect(() => {
				if (dragKind === null) return undefined;
				const move = (event) => {
					const drag = dragRef.current;
					if (drag === null) return;
					const deltaX = event.clientX - drag.startX;
					const deltaY = event.clientY - drag.startY;
					if (drag.kind === "pan") {
						setPan({ x: drag.panX + deltaX / drag.scale, y: drag.panY + deltaY / drag.scale });
						return;
					}
					const step = drag.scale * drag.zoom || 1;
					if (Math.hypot(deltaX, deltaY) > DRAG_CANCEL_PX) dragRef.current.moved = true;
					setPinned((previous) => {
						const next = new Map(previous);
						next.set(drag.id, { x: drag.nodeX + deltaX / step, y: drag.nodeY + deltaY / step });
						return next;
					});
				};
				const end = () => {
					clearLongPress();
					dragRef.current = null;
					setDragKind(null);
				};
				window.addEventListener("pointermove", move);
				window.addEventListener("pointerup", end);
				window.addEventListener("pointercancel", end);
				return () => {
					window.removeEventListener("pointermove", move);
					window.removeEventListener("pointerup", end);
					window.removeEventListener("pointercancel", end);
				};
			}, [dragKind]);

			React.useEffect(() => {
				const element = hostRef.current;
				if (element === null || typeof element.addEventListener !== "function") return undefined;
				const onWheel = (event) => {
					event.preventDefault();
					const factor = Math.exp(-event.deltaY * 0.0012);
					const current = viewportRef.current;
					/* #5：把指针位置换算成 viewBox 世界坐标（preserveAspectRatio=meet 含居中留白），
					 * 再按 t' = s − (k'/k)·(s − t) 反解 pan，让光标下的那一点原地不动。 */
					const rect = typeof element.getBoundingClientRect === "function" ? element.getBoundingClientRect() : null;
					let pointer = { x: CANVAS_WIDTH / 2, y: CANVAS_HEIGHT / 2 };
					if (rect !== null && rect.width > 0 && rect.height > 0) {
						const scale = Math.min(rect.width / CANVAS_WIDTH, rect.height / CANVAS_HEIGHT) || 1;
						const offsetX = (rect.width - CANVAS_WIDTH * scale) / 2;
						const offsetY = (rect.height - CANVAS_HEIGHT * scale) / 2;
						pointer = { x: (event.clientX - rect.left - offsetX) / scale, y: (event.clientY - rect.top - offsetY) / scale };
					}
					const next = zoomAtPoint({ zoom: current.zoom, pan: current.pan, pointer, factor, minZoom: MIN_ZOOM, maxZoom: MAX_ZOOM });
					viewportRef.current = { zoom: next.zoom, pan: next.pan };
					setZoom(next.zoom);
					setPan(next.pan);
				};
				element.addEventListener("wheel", onWheel, { passive: false });
				return () => element.removeEventListener("wheel", onWheel);
			}, []);

			const applyFit = () => {
				const transform = fitTransform(shown.pos, { width: CANVAS_WIDTH, height: CANVAS_HEIGHT, padding: CANVAS_PADDING });
				setZoom(clamp(transform.scale, MIN_ZOOM, MAX_ZOOM));
				setPan({ x: transform.x, y: transform.y });
			};

			/* #9：复位 = 清 pin + 回到 fit（旧实现 setZoom(1)，与「适应」重复且不等于 fit 值）。 */
			const resetView = () => {
				setPinned(new Map());
				applyFit();
			};

			/* #9：中心变化后只把该节点平移进视野中心 —— 不改 zoom。
			 * 旧实现在这里 setZoom(clamp(max(fit, 1.1)))：连锁点节点会让画布一路放大，
			 * 而且用户自己缩到的比例会被点节点覆盖。缩放只由复位/适应/滚轮/± 按钮决定。 */
			const fitNeighborhood = (target) => {
				const ids = new Set();
				if (target !== null && target !== undefined) ids.add(target);
				for (const edge of edges) {
					if (edge.from === target) ids.add(edge.to);
					else if (edge.to === target) ids.add(edge.from);
				}
				const subset = new Map();
				for (const id of ids) {
					const position = positions.get(id);
					if (position !== undefined) subset.set(id, position);
				}
				if (subset.size === 0) return;
				const first = subset.values().next();
				const anchor = subset.get(target) ?? (first.done === true ? null : first.value);
				if (anchor === null) return;
				const scale = clamp(asNumber(viewportRef.current === null || viewportRef.current === undefined ? zoom : viewportRef.current.zoom) ?? zoom, MIN_ZOOM, MAX_ZOOM);
				setPan(centerOnPoint({ zoom: scale, anchor, width: CANVAS_WIDTH, height: CANVAS_HEIGHT }));
			};

			React.useEffect(() => {
				if (centerId === null || centerId === undefined) return;
				fitNeighborhood(centerId);
			}, [centerId]);

			const zoomBy = (factor) => setZoom((current) => clamp(current * factor, MIN_ZOOM, MAX_ZOOM));
			const transform = "translate(" + pan.x + " " + pan.y + ") scale(" + zoom + ")";

			return h("div", { className: "sgg-canvasBox", "data-pinned": String(pinned.size), "data-folded": folded === null ? "0" : "1" },
				h("svg", {
					ref: hostRef,
					className: "sgg-canvas",
					viewBox: "0 0 " + CANVAS_WIDTH + " " + CANVAS_HEIGHT,
					preserveAspectRatio: "xMidYMid meet",
					role: "img",
					"aria-label": "Scholar Graph 节点图",
					"data-dragging": dragKind === null ? "none" : dragKind,
					onPointerDown: beginPan
				},
					h("rect", { className: "sgg-canvasBg", x: 0, y: 0, width: CANVAS_WIDTH, height: CANVAS_HEIGHT }),
					h("g", { transform },
						/* #C3：分区视图的三块引导区（只画底与标题，节点仍然可拖）。 */
						partition !== true ? null : partitionBands({ width: CANVAS_WIDTH, height: CANVAS_HEIGHT, padding: CANVAS_PADDING }).map((band) => h("g", {
							key: "band-" + band.key,
							className: "sgg-band",
							"data-band": band.key
						},
							h("rect", { className: "sgg-bandRect", x: band.x, y: band.y, width: band.width, height: band.height, rx: 10 }),
							h("text", { className: "sgg-bandLabel", x: band.x + 10, y: band.y + 16 }, band.label)
						)),
						edges.map((edge) => {
							const from = shown.pos.get(edge.from);
							const to = shown.pos.get(edge.to);
							if (from === undefined || to === undefined) return null;
							const level = edgeLevel(edge, view.levelThresholds);
							const edgeAlpha = shown.edgeAlpha.get(edge.id) ?? edgeAlphaFor(level, display);
							/* 「隐藏淡化」时 alpha < 1 的边按 0 处理（不画），中心与常规边照旧。 */
							const edgeAlphaShown = effectiveNodeAlpha({ alpha: edgeAlpha, center: false, hideFaded });
							return h("line", {
								key: "e-" + edge.id,
								className: "sgg-edge",
								"data-type": edge.type,
								"data-override": edge.override ? "1" : "0",
								"data-level": level === null ? "none" : level,
								"data-alpha": String(edgeAlphaShown),
								x1: from.x,
								y1: from.y,
								x2: to.x,
								y2: to.y,
								strokeWidth: shown.edgeWidth.get(edge.id) ?? Math.round(edgeWidth(edge.score) * display.edgeWidthScale * 1000) / 1000,
								/* #9（S-I）：透明度必须走 inline style —— 样式表里的 .sgg-edge{stroke-opacity:.55}
									   与 [data-level] 规则会压过 SVG 呈现属性，这正是以前「边透明度」链路失效的原因。 */
								strokeOpacity: edgeAlphaShown,
								/* #10：颜色与粗细同时表强度（冷→暖 / 细→粗）；等级仍由 data-level 的 opacity 表达，互不覆盖。 */
								style: {
									stroke: edgeScoreColor(edge.score),
									strokeOpacity: edgeAlphaShown
								}
							});
						}),
						nodes.map((node) => {
							const position = shown.pos.get(node.id);
							if (position === undefined) return null;
							const radius = shown.radius.get(node.id) ?? NODE_RADIUS[node.type] ?? NODE_RADIUS.unknown;
							const entry = strengths.get(node.id);
							const level = entry === undefined ? null : entry.level;
							const isCenter = centerId !== null && node.id === centerId;
							const isPinned = pinned.has(node.id);
							const matched = node.journalMatch !== null && node.journalMatch !== undefined && node.journalMatch.hit === true;
							const ring = matched && breath.mode !== "off"
								? h("circle", {
									key: "r-" + node.id,
									className: "sgg-ring",
									"data-motion": breath.mode === "animated" ? "animated" : "static",
									r: radius + RING_GAP,
									cx: 0,
									cy: 0
								})
								: null;
							/* #3：文字盒只在中心 / 选中 / 悬浮满 1500ms 时出现（旧实现给每个节点都画）。 */
							const textState = nodeTextState({
								center: isCenter,
								selected: selectedId === node.id,
								hovered: hover.id === node.id,
								hoverMs: hover.id === node.id && hover.ready === true ? HOVER_DWELL_MS : 0
							});
							/* C2-4：文字盒与悬浮卡二选一，同一时刻画布上最多一个卡片元素。 */
							const overlay = nodeOverlayModel({ node, textState, center: isCenter, centerCardAlways: display.centerCardAlways === true });
							const rows = overlay.rows;
							const fontSize = textFontSize(radius, view);
							const longest = rows.reduce((longest0, line) => Math.max(longest0, line.length), 0);
							const boxWidth = Math.max(28, longest * fontSize * 0.64 + 12);
							const lineHeight = fontSize * 1.32;
							/* #C1-a：本节点的透明度（只有「显示全部」+ 该档切到半透明时才会 < 1）。 */
							const baseWeight = nodeAlphaModel({ bucket: nodeWeightBucket(node, trackedIdsProp), settings: Object.assign({}, weights, { opacityOverride: display.nodeOpacity }), graded });
							/* 下限 0 生效；被选为中心的节点临时拉满（不改用户设定）；「隐藏淡化」把 < 1 的压到 0。 */
							const weight = Object.assign({}, baseWeight, { alpha: effectiveNodeAlpha({ alpha: baseWeight.alpha, center: isCenter, hideFaded }) });
							/* 命中判定必须与视觉一致 —— alpha = 0 的节点不可点击。 */
							const clickable = nodeClickable({ alpha: weight.alpha });
							const iconRadius = radius * NODE_ICON_SCALE * display.iconSize;
							/* Miscellaneous 的「中心节点始终显示悬浮信息卡片」。 */
							const cardRows = overlay.cardRows;
							const cardWidth = Math.max(96, cardRows.reduce((widest, row) => Math.max(widest, (row.key.length + row.value.length) * 5.6), 0) + 16);
							const cardHeight = cardRows.length * 14 + 10;
							return h("g", {
								key: "n-" + node.id,
								className: "sgg-nodeGroup",
								"data-node-id": node.id,
								"data-type": node.type,
								"data-level": level === null ? "none" : level,
								"data-center": isCenter ? "1" : "0",
								"data-pinned": isPinned ? "1" : "0",
								transform: "translate(" + position.x + " " + position.y + ")",
								onPointerDown: (event) => beginNodeDrag(event, node),
								onPointerEnter: () => {
									clearHoverTimer();
									setHover({ id: node.id, ready: false });
									hoverTimerRef.current = setTimeout(() => {
										hoverTimerRef.current = null;
										setHover((current) => (current.id === node.id ? { id: node.id, ready: true } : current));
									}, HOVER_DWELL_MS);
								},
								onPointerLeave: () => {
									clearHoverTimer();
									setHover({ id: null, ready: false });
								},
								/* #5：双击 = 设为中心并进入 1 跳（直接邻居）视图。层级卡片仍由长按 1 秒打开。 */
								onDoubleClick: (event) => {
									event.stopPropagation();
									clearLongPress();
									enterOneHopFor(node.id);
								},
								/* #2：拖拽与点击解绑 —— 按下点与松手点不是同一个地方（位移 > DRAG_CANCEL_PX）
								 * 就只是移动了节点：不设中心、也不换选中；原地按下松手才算一次点击。 */
								onClick: (event) => {
									if (clickIsDrag({ press: lastPressRef.current, click: event, nodeId: node.id }) === true) return;
									const drag = dragRef.current;
									if (drag !== null && drag.moved === true) return;
									const pending = pendingClickRef.current;
									const intent = clickIntent({
										id: node.id,
										pendingId: pending === null ? null : pending.id,
										pendingAt: pending === null ? null : pending.at,
										now: Date.now(),
										windowMs: DOUBLE_CLICK_MS
									});
									if (intent === "double") {
										enterOneHopFor(node.id);
										return;
									}
									/* 点了另一个节点：上一笔待定定位立刻结算，不拖慢连续操作。 */
									if (pending !== null && pending.id !== node.id) {
										clearClickTimer();
										pendingClickRef.current = null;
										runSingleClick(pending.id);
									}
									clearClickTimer();
									pendingClickRef.current = { id: node.id, at: Date.now() };
									clickTimerRef.current = setTimeout(() => {
										clickTimerRef.current = null;
										pendingClickRef.current = null;
										runSingleClick(node.id);
									}, DOUBLE_CLICK_MS);
								}
							},
								/* #C1-c：透明命中圈 —— 判定区比图标大一圈（绘制仍用缩放后的图标半径）。 */
								/* #C1-c：透明命中圈 —— 判定区比图标大一圈；alpha = 0 时不渲染（点不中）。 */
								clickable === true ? h("circle", { className: "sgg-nodeHit", r: radius + NODE_HIT_PAD, cx: 0, cy: 0, fill: "transparent", "aria-hidden": "true" }) : null,
								isCenter ? h("circle", { className: "sgg-centerRing", r: radius + CENTER_RING_GAP, cx: 0, cy: 0 }) : null,
								selectedId === node.id ? h("circle", { className: "sgg-halo", r: radius + 9, cx: 0, cy: 0 }) : null,
								ring,
								/* #C1-a：透明度只作用节点本体与文字，不吃呼吸环 / 角标 / 中心环 / 光晕。 */
								/* #9（S-I）：**真正**让图标半透明的只有这一处 inline opacity ——
								   旧实现只写 data-alpha，而样式表里没有任何规则消费它（那正是「半透明设置无效」的根因）。 */
								h("g", { className: "sgg-nodeBody", "data-weight": weight.bucket, "data-alpha": String(weight.alpha), opacity: weight.alpha < 1 ? weight.alpha : undefined }, nodeShape(node, iconRadius, level)),
								/* #3：不再挂 SVG <title>（那是浏览器原生提示，会盖住插件浮框）；解释性信息只在 nodeTextRows / hoverCardRows 里出现。 */
								// 追踪角标（左上/左下象限，135°）与 pin 点（右上，-45°）分居对角，且角标在呼吸环内侧
								node.tracking === true
									? h("circle", {
										key: "td-" + node.id,
										className: "sgg-trackDot",
										"data-tracking": "1",
										r: TRACK_BADGE.RADIUS,
										cx: trackBadgeOffset(radius).x,
										cy: trackBadgeOffset(radius).y
									})
									: null,
								isPinned ? h("circle", { className: "sgg-pinDot", r: PIN_DOT.RADIUS, cx: pinDotOffset(radius).x, cy: pinDotOffset(radius).y }) : null,
								rows.length === 0 ? null : h("g", { className: "sgg-nodeText", "data-center": isCenter ? "1" : "0", "data-alpha": String(weight.alpha), opacity: weight.alpha < 1 ? weight.alpha : undefined },
									h("rect", {
										className: "sgg-textBg",
										x: radius + 5,
										y: -lineHeight * 0.85,
										width: boxWidth,
										height: rows.length * lineHeight + 4,
										rx: 4
									}),
									rows.map((line, index) => h("text", {
										key: "t-" + node.id + "-" + index,
										className: "sgg-textLine",
										x: radius + 11,
										y: -lineHeight * 0.85 + (index + 1) * lineHeight - lineHeight * 0.3,
										fontSize,
										"data-bold": isCenter && index === 0 ? "1" : "0"
									}, line))
								),
								/* #3：悬浮卡（与层级卡片不同的东西：只读信息卡，不再弹窗） */
								cardRows.length === 0 ? null : h("g", { className: "sgg-hoverCard", "data-node-id": node.id },
									h("rect", {
										className: "sgg-hoverCardBg",
										x: radius + 8,
										y: radius + 8,
										width: cardWidth,
										height: cardHeight,
										rx: 6
									}),
									cardRows.map((row, index) => h("text", {
										key: "hc-" + node.id + "-" + index,
										className: "sgg-hoverCardLine",
										x: radius + 16,
										y: radius + 8 + 12 + index * 14
									}, row.key + " " + row.value))
								)
							);
						})
					)
				),
				h("div", { className: "sgg-zoomBar" },
					/* #C1-c：每档缩放 ×ZOOM_STEP（1.4），不再 1.25。 */
					h("button", { type: "button", className: "sgg-button", "data-role": "zoom-in", onClick: () => zoomBy(ZOOM_STEP) }, "＋"),
					h("button", { type: "button", className: "sgg-button", "data-role": "zoom-out", onClick: () => zoomBy(1 / ZOOM_STEP) }, "－"),
					h("button", { type: "button", className: "sgg-button", onClick: applyFit }, "适应"),
					h("button", { type: "button", className: "sgg-button", onClick: resetView }, "复位"),
					/* #C3：「固定」在「复位」右侧 —— 钉住当前中心与可见集合。 */
					h("button", {
						type: "button",
						className: "sgg-button",
						"data-role": "freeze",
						"data-frozen": frozen ? "1" : "0",
						"aria-pressed": frozen ? "true" : "false",
						title: frozen ? "已固定：点其他节点只改选中；再点一次解除并把中心切到选中节点" : "固定当前中心与可见集合（点其他节点不再改变中心）",
						onClick: () => {
							if (typeof props.onToggleFreeze === "function") props.onToggleFreeze();
						}
					}, frozen ? "已固定" : "固定"),
					h("button", {
						type: "button",
						className: "sgg-button",
						"data-role": "back",
						disabled: props.canBack !== true,
						title: props.canBack === true ? "回退到上一个中心节点（快捷键 ESC）" : "没有可回退的历史",
						onClick: () => {
							if (props.canBack !== true) return;
							if (typeof props.onBack === "function") props.onBack();
						}
					}, "回退")
				),
				folded === null ? null : h("div", { className: "sgg-foldNote" }, "已折叠：只画中心邻域 " + String(folded.shown) + " / " + String(folded.total) + " 个节点（上限 " + String(folded.cap) + "）。"),
				h(GraphLegend, {
					counts: tierCountsProp,
					tiers,
					onToggle: props.onToggleTier
				})
			);
		}

		/* ===================================================================
		 *  A：11 条交互缺陷的纯逻辑（无 DOM 依赖，可离线自检）
		 * 每个函数只吃纯数据、只吐纯数据；定时器/事件/状态都留在组件里。
		 * =================================================================== */
		
		/** 长按阈值：按住 1000ms 且指针没移动才开层级卡片（旧值 1500ms）。 */
		const LONG_PRESS_MS = 1000;
		/** 悬浮 500ms 就显示非中心节点的文字盒与悬浮卡（旧值 1500ms；与长按分开，悬浮要更灵敏）。 */
		const HOVER_DWELL_MS = 500;
		/** 指针位移超过这个像素数即判定「在拖拽」：长按作废，松手后的 click 也不设中心。 */
		const DRAG_CANCEL_PX = 4;
		/** #5：单击 → 双击的判定窗口（ms）。窗口内第一次点击不做位移，第二次点同一点 = 进入 1 跳视图。 */
		const DOUBLE_CLICK_MS = 280;
		/** #4：信息栏里 keywords / topics 最多显示几个，其余折成「+N」。 */
		const KEYWORD_ROW_LIMIT = 8;
		
		/**
		 * Crossref 署名是 "Family, Given"（"Example, Ada"），展示要转成 "Given Family"。
		 * 只处理「恰好一个逗号」的形态：没有逗号（论文标题 / 机构名）与多逗号（带后缀）
		 * 一律原样返回，绝不猜。
		 */
		function displayName(raw) {
			const value = asText(raw);
			if (value === null) return null;
			const cut = value.indexOf(", ");
			if (cut <= 0) return value;
			const family = value.slice(0, cut).trim();
			const given = value.slice(cut + 2).trim();
			if (family.length === 0 || given.length === 0) return value;
			return given + " " + family;
		}
		
		/** 节点展示名：只有 author 做 Family/Given 调序；论文标题、机构名一律不动。 */
		function displayNodeLabel(node) {
			if (node === null || node === undefined) return null;
			const label = asText(node.label);
			if (label === null) return null;
			if (node.type !== "author") return label;
			return displayName(label) ?? label;
		}
		
		/* ====  #8 画布/信息栏等高 + 拖拽调高 ==== */

		/** 高度夹取：下限 420px，上限 = 视口高 - 160px（视口异常时用 900 的兜底）。 */
		function clampGraphHeight(value, viewportHeight) {
			const vhRaw = asNumber(viewportHeight);
			const vh = vhRaw === null || vhRaw <= 0 ? GRAPH_VIEWPORT_FALLBACK : vhRaw;
			const max = Math.max(GRAPH_HEIGHT_MIN, Math.round(vh - GRAPH_HEIGHT_MAX_RESERVE));
			const raw = asNumber(value);
			if (raw === null) return Math.min(GRAPH_HEIGHT_MIN, max);
			return Math.min(max, Math.max(GRAPH_HEIGHT_MIN, Math.round(raw)));
		}

		/** 当前画布高度：没存过就取视口 62%（旧 --sgg-graph-h:62vh 的等价值），再夹进范围。 */
		function resolveGraphHeight(input) {
			const state = isPlainObject(input) ? input : {};
			const vhRaw = asNumber(state.viewportHeight);
			const vh = vhRaw === null || vhRaw <= 0 ? GRAPH_VIEWPORT_FALLBACK : vhRaw;
			const saved = asNumber(state.saved);
			return clampGraphHeight(saved === null ? Math.round(vh * 0.62) : saved, vh);
		}

		/** 竖向拖拽：起点高度 + 位移，再夹进范围。 */
		function heightFromDrag(input) {
			const state = isPlainObject(input) ? input : {};
			const start = asNumber(state.startHeight) ?? GRAPH_HEIGHT_MIN;
			const delta = asNumber(state.deltaY) ?? 0;
			return clampGraphHeight(start + delta, state.viewportHeight);
		}

		/** 视图状态携带：真实 pins + hop 哨兵。
		 *  #K2：高度不再寄生（已进 view.json 的 graphHeight 真实键），
		 * 这里仍会把一切 #sgv: 前缀项剥掉 —— 因此老视图里的 #sgv:height 在第一次保存时被清掉（幂等迁移）。 */
		function encodeViewStatePins(pins, extra) {
			const list = Array.isArray(pins)
				? pins.filter((id) => typeof id === "string" && id.length > 0 && id.startsWith(VIEW_SENTINEL_PREFIX) === false)
				: [];
			const seen = new Set();
			const out = [];
			for (const id of list) {
				if (seen.has(id)) continue;
				seen.add(id);
				out.push(id);
			}
			const state = isPlainObject(extra) ? extra : {};
			const hop = asNumber(state.hop);
			/* 高度写 view.json 的 graphHeight；hop>4 宿主不收，仍然只有哨兵能带。 */
			if (hop !== null) out.push(VIEW_SENTINEL_PREFIX + VIEW_SENTINEL_HOP + "=" + String(Math.round(hop)));
			return out;
		}

		/** 读回 pins：剥掉哨兵，返回 { pins, height, hop }；哨兵不存在时 height/hop 为 null。
		 * height 只可能来自**老视图**（新视图走 graphHeight 真实键），保留它是为了老视图不丢高度。 */
		function decodeViewStatePins(pins) {
			const list = Array.isArray(pins) ? pins : [];
			let height = null;
			let hop = null;
			const rest = [];
			for (const raw of list) {
				if (typeof raw !== "string") continue;
				if (raw.startsWith(VIEW_SENTINEL_PREFIX)) {
					const body = raw.slice(VIEW_SENTINEL_PREFIX.length);
					const cut = body.indexOf("=");
					if (cut <= 0) continue;
					const key = body.slice(0, cut);
					const value = asNumber(body.slice(cut + 1));
					if (value === null) continue;
					if (key === VIEW_SENTINEL_HEIGHT) height = Math.round(value);
					if (key === VIEW_SENTINEL_HOP) hop = Math.round(value);
					continue;
				}
				rest.push(raw);
			}
			return { pins: rest, height, hop };
		}

		/**
		 *  #K2：视图高度的来源解析（真实键优先，其次老哨兵）。
		 * source 只用于自检与「是否还需迁移」的判断：
		 *   "real"  = view.json 已有 graphHeight；
		 *   "legacy"= 只有老 #sgv:height，下一次保存会写成真实键（幂等：写两遍结果相同）；
		 *   null    = 都没有，用视口 62% 的默认值。
		 */
		function viewStateHeight(restored) {
			const state = isPlainObject(restored) ? restored : {};
			const real = asNumber(state[VIEW_HEIGHT_KEY]);
			if (real !== null) return { height: Math.round(real), source: "real" };
			const legacy = decodeViewStatePins(state.pins).height;
			if (legacy !== null) return { height: Math.round(legacy), source: "legacy" };
			return { height: null, source: null };
		}

		/* ====  #9 点击节点只平移不放大 ==== */

		/** 把锚点平移到视口中心：只算 pan，不含 scale（scale 由调用方决定，保持不动）。 */
		function centerOnPoint(input) {
			const state = isPlainObject(input) ? input : {};
			const zoomRaw = asNumber(state.zoom);
			const zoom = zoomRaw === null || zoomRaw <= 0 ? 1 : zoomRaw;
			const anchor = isPlainObject(state.anchor) ? state.anchor : {};
			const ax = asNumber(anchor.x) ?? 0;
			const ay = asNumber(anchor.y) ?? 0;
			const width = asNumber(state.width) ?? CANVAS_WIDTH;
			const height = asNumber(state.height) ?? CANVAS_HEIGHT;
			return { x: width / 2 - zoom * ax, y: height / 2 - zoom * ay };
		}

		/* ====  #10 中心/选中历史栈 + ESC 优先级 ==== */

		/** 入栈：空 id 忽略、连续重复不记、超出上限保留最新 HISTORY_LIMIT 条。 */
		function historyPush(stack, id) {
			const list = Array.isArray(stack) ? stack.filter((entry) => asText(entry) !== null) : [];
			const value = asText(id);
			if (value === null) return list;
			const last = list.length === 0 ? null : asText(list[list.length - 1]);
			if (last === value) return list;
			const next = list.concat(value);
			return next.length > HISTORY_LIMIT ? next.slice(next.length - HISTORY_LIMIT) : next;
		}

		/** 出栈：返回 { stack, id }；空栈 id = null（ESC/回退按钮此时无动作）。 */
		function historyPop(stack) {
			const list = Array.isArray(stack) ? stack.slice() : [];
			if (list.length === 0) return { stack: [], id: null };
			const id = list.pop();
			return { stack: list, id: asText(id) };
		}
		/**
		 * Q-E2（吞层根因）：这次切换中心该把谁压进历史栈 —— 永远是「切换前的中心」，不是切换后的。
		 * 旧接线压的是 pickCenterModel 返回的新中心，于是 paper→author 之后栈里是 [author]，
		 * 回退一次只是把 author 再设一遍（看起来吞了一层），要按两次才回去。
		 * 同一节点不压（reason: same）、固定期间不压（frozen）、没有上一个（no-previous）也不压。
		 */
		function historyEntryModel(input) {
			const settings = isPlainObject(input) ? input : {};
			const from = asText(settings.from);
			const to = asText(settings.to);
			if (settings.frozen === true) return { push: false, id: null, reason: "frozen" };
			if (to === null) return { push: false, id: null, reason: "empty" };
			if (from === null) return { push: false, id: null, reason: "no-previous" };
			if (from === to) return { push: false, id: null, reason: "same" };
			return { push: true, id: from, reason: "live" };
		}

		/**
		 * Q-E2：回退一层 —— 栈顶若就是当前中心（旧实现留下的脏条目 / 同 id 反复设中心），继续往下弹，
		 * 直到真的不一样；弹干净还一样 ⇒ id = null（调用方按「已在最早位置」处理，不发指向自己的假提示）。
		 * 每轮只弹一个元素，最多弹 stack.length 次，不可能成环。
		 */
		function historyBackModel(input) {
			const settings = isPlainObject(input) ? input : {};
			let stack = Array.isArray(settings.stack) ? settings.stack.slice() : [];
			const centerId = asText(settings.centerId);
			let skipped = 0;
			while (stack.length > 0) {
				const popped = historyPop(stack);
				stack = popped.stack;
				if (popped.id === null) break;
				if (centerId !== null && popped.id === centerId) {
					skipped += 1;
					continue;
				}
				return { stack, id: popped.id, skipped, reason: "ok" };
			}
			return { stack, id: null, skipped, reason: skipped > 0 ? "only-self" : "empty" };
		}

		/** Q-E2：回退提示要写「要去的地方」（旧文案把当前节点当目标，用户以为没动）。 */
		function backNoticeText(node) {
			const name = displayNodeLabel(node) ?? (node === null || node === undefined ? null : asText(node.id));
			if (name === null) return "已回退到上一个中心。";
			const type = node !== null && node !== undefined && TYPE_LABEL[node.type] !== undefined ? TYPE_LABEL[node.type] : null;
			return "已回退到：" + (type === null ? name : type + " · " + name);
		}

		/* ESC 一次只做一件事：设置悬浮窗 > 明细浮窗 > 层级过滤浮窗，最后才回退中心（把设置窗排最前）。 */
		function escapeAction(input) {
			const state = isPlainObject(input) ? input : {};
			if (state.settingsOpen === true) return "close-settings";
			if (state.infoOpen === true) return "close-info";
			if (state.tierOpen === true) return "close-tier";
			if (state.canBack === true) return "back";
			return "none";
		}

		/** strengthMap 的 BFS 深度：至少覆盖当前 hop 过滤，否则 hop=3/5 时可见集合不变。 */
		function strengthHopDepth(input) {
			const state = isPlainObject(input) ? input : {};
			const hopDefault = asNumber(state.hopDefault) ?? VIEW_DEFAULTS.hopDefault;
			const hop = asNumber(state.hop);
			/*
			 * #5：用户显式选的「邻居层级」优先于视图默认深度。
			 * 旧实现 Math.max(hopDefault=2, hop=1) 恒等于 2 —— 选 1 跳时 BFS 仍按 2 跳算，
			 * 于是「1 跳」永远看不到差别（必须先切 2 再切回 1 才偶然生效）。
			 */
			if (hop !== null) return Math.max(1, hop);
			return hopDefault;
		}

		/** 整张图统一换展示名：页面入口调一次，工具提示/文本盒/搜索/图例/详情标题全部跟着走。 */
		function withDisplayLabels(nodes) {
			const list = Array.isArray(nodes) ? nodes : [];
			return list.map((node) => {
				const label = displayNodeLabel(node);
				if (label === null || label === node.label) return node;
				return { ...node, label };
			});
		}
		
		/** 层级勾选集 → 可见层级集合：空集 = 不过滤（全部可见）。不再偷偷保留 Ⅰ 档。 */
		function visibleLevels(selected) {
			const list = Array.isArray(selected) ? selected.filter((level) => LEVELS.includes(level)) : [];
			if (list.length === 0) return new Set(LEVELS);
			return new Set(list);
		}
		
		/** 与中心连通的节点集合（无向 BFS）。没有中心 ⇒ 全图原样返回，不做任何裁剪。 */
		function connectedSet(nodes, edges, centerId) {
			const list = Array.isArray(nodes) ? nodes : [];
			const edgeList = Array.isArray(edges) ? edges : [];
			const center = asText(centerId);
			if (center === null) return { ids: new Set(list.map((node) => node.id)), nodes: list, edges: edgeList, hidden: 0, centerId: null };
			const adjacency = new Map();
			const link = (a, b) => {
				if (!adjacency.has(a)) adjacency.set(a, []);
				adjacency.get(a).push(b);
			};
			for (const edge of edgeList) {
				link(edge.from, edge.to);
				link(edge.to, edge.from);
			}
			const ids = new Set([center]);
			const queue = [center];
			while (queue.length > 0) {
				const current = queue.shift();
				for (const next of adjacency.get(current) ?? []) {
					if (ids.has(next)) continue;
					ids.add(next);
					queue.push(next);
				}
			}
			const kept = list.filter((node) => ids.has(node.id));
			const keptEdges = edgeList.filter((edge) => ids.has(edge.from) && ids.has(edge.to));
			return { ids, nodes: kept, edges: keptEdges, hidden: list.length - kept.length, centerId: center };
		}
		
		/**
		 * #9 边的可见性：COAUTHORED_WITH 只在两端都被追踪时画；论文/机构等其它关系始终画。
		 * incidentOnly 只在有中心时生效：只留与中心直接相连的边（hop = 1 时用户点名的「入射边」）。
		 * trackedIds 为 null（追踪表读失败）时不做任何合作边裁剪——不知道就不猜。
		 */
		function edgeVisibilityModel(edges, options) {
			const edgeList = Array.isArray(edges) ? edges : [];
			const settings = isPlainObject(options) ? options : {};
			const centerId = asText(settings.centerId);
			const incidentOnly = settings.incidentOnly === true && centerId !== null;
			const coauthorPolicy = settings.coauthorPolicy !== false;
			const tracked = settings.trackedIds instanceof Set ? settings.trackedIds : null;
			/* #C2：显式 opt-in —— 两端都追踪的合作边不因「只看入射边」被藏起来。
			   默认 false 保持旧语义（老自检 #9 的 incidentOnly 负控依赖这一点）。 */
			const alwaysCoauthor = settings.alwaysCoauthor === true ? alwaysCoauthorEdgeIds(edgeList, tracked) : null;
			const kept = [];
			const hidden = { incident: 0, coauthor: 0 };
			for (const edge of edgeList) {
				if (incidentOnly === true && edge.from !== centerId && edge.to !== centerId) {
					/* #C2：两端追踪的合作边常显 —— 与「只看入射边」冲突时以本条为准。 */
					if (alwaysCoauthor !== null && alwaysCoauthor.has(edge.id)) {
						kept.push(edge);
						continue;
					}
					hidden.incident += 1;
					continue;
				}
				if (coauthorPolicy === true && tracked !== null && edge.type === "COAUTHORED_WITH") {
					if (!(tracked.has(edge.from) && tracked.has(edge.to))) {
						hidden.coauthor += 1;
						continue;
					}
				}
				kept.push(edge);
			}
			const byType = {};
			for (const edge of kept) byType[edge.type] = (byType[edge.type] ?? 0) + 1;
			return { edges: kept, hidden, total: edgeList.length, shown: kept.length, byType };
		}
		
		/* ===================================================================
		 * ：视觉权重（#C1-a/c）、两端追踪合作边常显（#C2）、分区布局 + 固定（#C3）
		 * 需求真源 prompts/SG_S_C_FEATURES.md。全部是纯函数 / 纯组件，可离线自检。
		 * =================================================================== */

		/** 作者是否带「一作 / 共同一作 / 通讯 / 共同通讯」身份（roles 或 roleSet 任一命中即可）。 */
		function authorHasRole(node) {
			if (node === null || node === undefined || typeof node !== "object") return false;
			const roles = Array.isArray(node.roles) ? node.roles : [];
			if (roles.some((role) => WEIGHT_ROLE_VALUES.includes(role))) return true;
			const set = isPlainObject(node.roleSet) ? node.roleSet : null;
			if (set === null) return false;
			return ROLE_BUCKET_KEYS.some((key) => Array.isArray(set[key]) && set[key].length > 0);
		}

		/** #C1-a 分档：论文 / 一作·通讯（角色）/ 已追踪作者 / 机构 / 其他作者。 */
		function nodeWeightBucket(node, trackedIds) {
			if (node === null || node === undefined || typeof node !== "object") return "other";
			const type = asText(node.type) ?? "unknown";
			if (type === "paper") return "paper";
			if (type === "institution") return "institution";
			if (type !== "author") return "other";
			const tracked = node.tracking === true || (trackedIds instanceof Set && trackedIds.has(node.id));
			if (tracked) return "tracked";
			return authorHasRole(node) ? "role" : "other";
		}

		/** 设置归一化：缺字段回默认、透明度夹进 0.15..0.6、保留两位小数。 */
		function normalizeWeightSettings(raw) {
			const settings = isPlainObject(raw) ? raw : {};
			const fadedRaw = isPlainObject(settings.faded) ? settings.faded : {};
			const faded = {};
			for (const bucket of WEIGHT_BUCKETS) {
				faded[bucket] = typeof fadedRaw[bucket] === "boolean" ? fadedRaw[bucket] : WEIGHT_DEFAULTS.faded[bucket];
			}
			const opacityRaw = asNumber(settings.opacity);
			const opacity = clamp(opacityRaw === null ? WEIGHT_DEFAULTS.opacity : opacityRaw, WEIGHT_OPACITY_MIN, WEIGHT_OPACITY_MAX);
			return { faded, opacity: Math.round(opacity * 100) / 100 };
		}

		/** #9 / 显示设置归一化：逐键夹进 bounds（缺省 = 宿主那套六键范围）；未知键丢弃；永不抛。 */
		function normalizeDisplaySettings(raw, bounds) {
			const settings = isPlainObject(raw) ? raw : {};
			const table = isPlainObject(bounds) ? bounds : DISPLAY_RANGE;
			const out = {};
			for (const key of DISPLAY_KEYS) {
				const range = Array.isArray(table[key]) ? table[key] : DISPLAY_RANGE[key];
				/* 投影既可能给数字，也可能给 cosmokit volatile 引用 —— 两种都读得出来。 */
				const raw = settings[key];
				const value = asNumber(raw !== null && typeof raw === "object" && typeof raw.get === "function" ? raw.get() : raw);
				const base = value === null ? DISPLAY_DEFAULTS[key] : value;
				out[key] = Math.round(clamp(base, range[0], range[1]) * 1000) / 1000;
			}
			return out;
		}

		/** 七键载荷归一化 —— 六项数值 + centerCardAlways（只有真 true 才算开）。 */
		function normalizeDisplayView(raw) {
			const settings = isPlainObject(raw) ? raw : {};
			const out = normalizeDisplaySettings(settings);
			out.centerCardAlways = settings.centerCardAlways === true;
			return out;
		}

		/** #9 边的最终不透明度 = 等级基数 × 全局系数（写进 inline style，样式表压不过它）。 */
		function edgeAlphaFor(level, display) {
			const settings = normalizeDisplaySettings(display);
			const base = EDGE_ALPHA[level] ?? EDGE_ALPHA.none;
			return Math.round(clamp(base * settings.edgeOpacity, 0, 1) * 1000) / 1000;
		}

		/** #9 布局系数：nodeGap 缩放进理想边长，bandGap 缩放跨类型斥力（同类型始终 ×1）。 */
		function layoutFactors(display) {
			const settings = normalizeDisplaySettings(display);
			return { spacing: settings.nodeGap, crossType: settings.bandGap };
		}

		/**
			 * 显示设置的客户端镜像。权威是 view.json 的 pins 哨兵 #sgv:display（页面用 useState 持实时值），
			 * 这个 store 留给非页面消费者（右栏 / 自检）读同一份归一化快照；不再 attach 宿主 configForms。
			 */
		function createDisplayStore() {
			let current = normalizeDisplayView(DISPLAY_VIEW_DEFAULTS);
			const listeners = new Set();
			const emit = () => {
				for (const listener of Array.from(listeners)) {
					try {
						listener(current);
					} catch (error) {
						/* 单个订阅者抛错不影响其它订阅者，也不打断渲染。 */
					}
				}
			};
			return {
				getSnapshot() {
					return current;
				},
				accept(next) {
					const merged = normalizeDisplayView(Object.assign({}, current, isPlainObject(next) ? next : {}));
					const changed = DISPLAY_VIEW_KEYS.some((key) => merged[key] !== current[key]);
					current = merged;
					if (changed === true) emit();
					return current;
				},
				reset() {
					current = normalizeDisplayView(DISPLAY_VIEW_DEFAULTS);
					emit();
					return current;
				},
				subscribe(listener) {
					if (typeof listener !== "function") return () => {};
					listeners.add(listener);
					return () => {
						listeners.delete(listener);
					};
				}
			};
		}
		const displayStore = createDisplayStore();

		/** 页面订阅宿主显示设置（只读；写入口在插件设置页的卡片里）。 */
		function useDisplaySettings() {
			const [snapshot, setSnapshot] = React.useState(() => displayStore.getSnapshot());
			React.useEffect(() => displayStore.subscribe(setSnapshot), []);
			return snapshot;
		}

		/**
		 * 单个节点最终使用的 alpha：只有「显示全部」（graded === true）且该档被切到「半透明」时才降。
		 * C2-5（第四轮 F2）：已追踪 / 一作·通讯（含共同一作 / 共同通讯）**恒为 1**，不再有 0.85 地板，
		 * 也不读滑杆；其余档位直接取滑杆值（下限 0，0 = 完全不可见且不可命中）。
		 * 呼吸环、追踪角标、中心环、选中光晕不吃这个 alpha（只作用节点本体与文字）。
		 */
		function nodeAlphaModel(input) {
			const settings = isPlainObject(input) ? input : {};
			const weights = normalizeWeightSettings(settings.settings);
			/* 淡化程度由 nodeOpacity（0..1）驱动；不传 opacityOverride 时仍是面板旧语义
				   （既有断言读数不变）。 */
			/* 兼容两种传法：顶层 opacityOverride（纯逻辑直接调）与包在 settings 里（画布把整袋权重传进来）。 */
			const nested = isPlainObject(settings.settings) ? settings.settings.opacityOverride : undefined;
			const override = asNumber(settings.opacityOverride ?? nested);
			/* 下限 0 —— 0 表示完全不可见，且同层命中判定同步失效。 */
			const opacity = override === null ? weights.opacity : clamp(override, 0, 1);
			const bucket = WEIGHT_BUCKETS.includes(settings.bucket) ? settings.bucket : "other";
			if (settings.graded !== true) return { alpha: 1, bucket, faded: false, locked: false };
			if (weights.faded[bucket] !== true) return { alpha: 1, bucket, faded: false, locked: false };
			/* C2-5：这两档恒 1（不透明）—— 不读滑杆、不读分档压暗；locked 让设置页能如实解释。 */
			if (bucket === "tracked" || bucket === "role") return { alpha: 1, bucket, faded: true, locked: true };
			return { alpha: opacity, bucket, faded: true, locked: false };
		}

		/** #C1-b 持久化：权重设置编成 pins 里的保留哨兵（宿主 VIEW_KEYS 封闭，不能新增键）。 */
		function encodeWeightToken(settings) {
			const normalized = normalizeWeightSettings(settings);
			const bits = WEIGHT_BUCKETS.map((bucket) => (normalized.faded[bucket] === true ? "1" : "0")).join("");
			return VIEW_SENTINEL_PREFIX + WEIGHT_SENTINEL_KEY + "=" + String(Math.round(normalized.opacity * 100)) + "-" + bits;
		}

		/** 解析 #sgv:weights=<百分数>-<5 位 0/1>；不是这个键就返回 null（交给 decodeViewStatePins 当未知键丢掉）。 */
		function decodeWeightToken(token) {
			const text = asText(token);
			if (text === null) return null;
			const prefix = VIEW_SENTINEL_PREFIX + WEIGHT_SENTINEL_KEY + "=";
			if (text.startsWith(prefix) !== true) return null;
			const body = text.slice(prefix.length);
			const cut = body.indexOf("-");
			if (cut <= 0) return null;
			const percent = asNumber(body.slice(0, cut));
			const bits = body.slice(cut + 1);
			if (percent === null || bits.length !== WEIGHT_BUCKETS.length || /^[01]+$/.test(bits) !== true) return null;
			const faded = {};
			for (let index = 0; index < WEIGHT_BUCKETS.length; index += 1) faded[WEIGHT_BUCKETS[index]] = bits.charAt(index) === "1";
			return normalizeWeightSettings({ faded, opacity: percent / 100 });
		}

		/** 从恢复出来的 pins 原始数组里取权重设置；没有哨兵就用默认（默认只压暗「其他作者」）。 */
		function weightsFromPins(pins) {
			for (const entry of Array.isArray(pins) ? pins : []) {
				const parsed = decodeWeightToken(entry);
				if (parsed !== null) return parsed;
			}
			return normalizeWeightSettings(WEIGHT_DEFAULTS);
		}
		/** 显示设置编成 pins 里的保留哨兵 #sgv:display=<URL 编码 JSON>（宿主 VIEW_KEYS 封闭，不能新增键）。 */
		function encodeDisplayToken(settings) {
			const normalized = normalizeDisplayView(settings);
			return VIEW_SENTINEL_PREFIX + DISPLAY_SENTINEL_KEY + "=" + encodeURIComponent(JSON.stringify(normalized));
		}

		/** 解析 #sgv:display=…；不是这个键 → { hit:false }；是本键但载荷坏了 → { hit:true, settings:null }。 */
		function decodeDisplayToken(token) {
			const text = asText(token);
			if (text === null) return { hit: false, settings: null };
			const prefix = VIEW_SENTINEL_PREFIX + DISPLAY_SENTINEL_KEY + "=";
			if (text.startsWith(prefix) !== true) return { hit: false, settings: null };
			let parsed = null;
			try {
				parsed = JSON.parse(decodeURIComponent(text.slice(prefix.length)));
			} catch (error) {
				parsed = null;
			}
			if (!isPlainObject(parsed)) return { hit: true, settings: null };
			return { hit: true, settings: normalizeDisplayView(parsed) };
		}

		/** 从 pins 取七项显示设置：没有哨兵 → 默认（error=null）；坏载荷 → 默认 + 可见原因。 */
		function displayViewFromPins(pins) {
			const fallback = normalizeDisplayView(DISPLAY_VIEW_DEFAULTS);
			for (const entry of Array.isArray(pins) ? pins : []) {
				const parsed = decodeDisplayToken(entry);
				if (parsed.hit !== true) continue;
				if (parsed.settings === null) return { settings: fallback, error: "pins 里的 #sgv:display 载荷无法解析，已回落到默认显示设置" };
				return { settings: parsed.settings, error: null };
			}
			return { settings: fallback, error: null };
		}

		/** 最终 alpha —— 中心节点临时拉满（不改用户设定）；「隐藏淡化」把 < 1 的压到 0。 */
		function effectiveNodeAlpha(input) {
			const state = isPlainObject(input) ? input : {};
			const alpha = clamp(asNumber(state.alpha) ?? 1, 0, 1);
			if (state.center === true) return 1;
			if (state.hideFaded === true && alpha < 1) return 0;
			return alpha;
		}

		/** alpha = 0 的节点不可点击（命中判定必须与视觉一致）。 */
		function nodeClickable(input) {
			const state = isPlainObject(input) ? input : {};
			return clamp(asNumber(state.alpha) ?? 1, 0, 1) > 0;
		}
		/** #C2：两端都被追踪的 COAUTHORED_WITH 边 id 集合（这些边在任何层级 / hop 下都要显示）。 */
		function alwaysCoauthorEdgeIds(edges, trackedIds) {
			const ids = new Set();
			if (!(trackedIds instanceof Set)) return ids;
			for (const edge of Array.isArray(edges) ? edges : []) {
				if (edge === null || edge === undefined || typeof edge !== "object") continue;
				if (edge.type !== "COAUTHORED_WITH") continue;
				const id = asText(edge.id);
				if (id === null) continue;
				if (!(trackedIds.has(edge.from) && trackedIds.has(edge.to))) continue;
				ids.add(id);
			}
			return ids;
		}

		/**
		 * #C2 兜底：层级 Ⅰ/Ⅱ/Ⅲ 与 hop 会把「两端追踪的合作边」裁掉（它可能不在中心 N 跳内）。
		 * 这里把该边与它的两个端点补回可见集合 —— 需求明确「与邻居层级矛盾时以合作边常显为准」。
		 */
		function preserveAlwaysEdges(input) {
			const settings = isPlainObject(input) ? input : {};
			const nodes = Array.isArray(settings.nodes) ? settings.nodes : [];
			const edges = Array.isArray(settings.edges) ? settings.edges : [];
			const sourceNodes = Array.isArray(settings.sourceNodes) ? settings.sourceNodes : nodes;
			const sourceEdges = Array.isArray(settings.sourceEdges) ? settings.sourceEdges : edges;
			const tracked = settings.trackedIds instanceof Set ? settings.trackedIds : null;
			const always = alwaysCoauthorEdgeIds(sourceEdges, tracked);
			if (always.size === 0) return { nodes, edges, always: 0, addedNodes: 0, addedEdges: 0 };
			const nodeIds = new Set(nodes.map((node) => node.id));
			const edgeIds = new Set(edges.map((edge) => edge.id));
			const nodeIndex = new Map(sourceNodes.map((node) => [node.id, node]));
			const edgeIndex = new Map(sourceEdges.map((edge) => [edge.id, edge]));
			const extraNodes = [];
			const extraEdges = [];
			for (const id of always) {
				const edge = edgeIndex.get(id);
				if (edge === undefined) continue;
				for (const endpoint of [edge.from, edge.to]) {
					if (nodeIds.has(endpoint)) continue;
					const node = nodeIndex.get(endpoint);
					if (node === undefined) continue;
					nodeIds.add(endpoint);
					extraNodes.push(node);
				}
				if (edgeIds.has(id)) continue;
				edgeIds.add(id);
				extraEdges.push(edge);
			}
			return {
				nodes: nodes.concat(extraNodes),
				edges: edges.concat(extraEdges),
				always: always.size,
				addedNodes: extraNodes.length,
				addedEdges: extraEdges.length
			};
		}

		/** #C3 分区槽位：论文 / 机构各占一栏，其余（作者 + 未知类型）都进作者栏，避免节点掉落。 */
		function partitionSlotFor(type) {
			if (type === "paper") return 0;
			if (type === "institution") return 2;
			return 1;
		}

		/** #C3 三块分区的几何（画布坐标）：等宽三竖栏 + 栏间 gap；布局与引导框共用同一份几何。 */
		function partitionBands(options) {
			const settings = isPlainObject(options) ? options : {};
			const width = asNumber(settings.width) ?? CANVAS_WIDTH;
			const height = asNumber(settings.height) ?? CANVAS_HEIGHT;
			const padding = asNumber(settings.padding) ?? CANVAS_PADDING;
			/*
			 * #8：栏间留白从 Math.max(8, width*0.014)（1000 宽时 14）加到 Math.max(28, width*0.05)（50），
			 * 三块分区的簇不再贴边重叠。纯宽度比例 ⇒ 确定性，无随机。
			 */
			const gap = Math.max(28, Math.round(width * 0.05));
			const bandWidth = (width - 2 * padding - gap * (PARTITION_BANDS.length - 1)) / PARTITION_BANDS.length;
			return PARTITION_BANDS.map((band, index) => ({
				key: band.key,
				label: band.label,
				x: padding + index * (bandWidth + gap),
				y: padding,
				width: bandWidth,
				height: height - 2 * padding
			}));
		}

		/**
		 * #C3 局部视图分区布局：把力导向结果按类型投影进三栏 —— 栏内保留相对位置（归一化后映射），
		 * 因此同一份输入仍然确定性；切换中心时靠既有 450ms tween 平滑过渡。
		 */
		function partitionLayout(nodes, positions, options) {
			const list = Array.isArray(nodes) ? nodes : [];
			const base = positions instanceof Map ? positions : new Map();
			const settings = isPlainObject(options) ? options : {};
			const bands = partitionBands(settings);
			const insetX = Math.max(10, Math.round(bands[0].width * 0.08));
			const insetY = Math.max(10, Math.round(bands[0].height * 0.04));
			const groups = PARTITION_BANDS.map(() => []);
			for (const node of list) groups[partitionSlotFor(node.type)].push(node);
			const out = new Map();
			groups.forEach((group, index) => {
				if (group.length === 0) return;
				const band = bands[index];
				const xs = group.map((node) => {
					const point = base.get(node.id);
					return point === undefined ? band.x + band.width / 2 : point.x;
				});
				const ys = group.map((node) => {
					const point = base.get(node.id);
					return point === undefined ? band.y + band.height / 2 : point.y;
				});
				const minX = Math.min(...xs);
				const maxX = Math.max(...xs);
				const minY = Math.min(...ys);
				const maxY = Math.max(...ys);
				const innerW = Math.max(1, band.width - 2 * insetX);
				const innerH = Math.max(1, band.height - 2 * insetY);
				group.forEach((node, position) => {
					const nx = maxX - minX < 1e-6 ? 0.5 : (xs[position] - minX) / (maxX - minX);
					const ny = maxY - minY < 1e-6 ? 0.5 : (ys[position] - minY) / (maxY - minY);
					out.set(node.id, { x: band.x + insetX + nx * innerW, y: band.y + insetY + ny * innerH });
				});
			});
			return out;
		}

		/** #C3 固定：点节点时的决策 —— 固定期间只改选中，不动中心、也不入历史栈。 */
		function pickCenterModel(input) {
			const settings = isPlainObject(input) ? input : {};
			const id = asText(settings.id);
			const centerId = asText(settings.centerId);
			if (id === null) return { centerId, selectId: null, pushHistory: false, reason: "empty" };
			if (settings.frozen === true) return { centerId, selectId: id, pushHistory: false, reason: "frozen" };
			return { centerId: id, selectId: id, pushHistory: centerId !== id, reason: "live" };
		}

		/** #C3 解除固定：中心切到当前选中；没有选中就保持固定时的中心（不产生假回退）。 */
		function unfreezeCenter(input) {
			const settings = isPlainObject(input) ? input : {};
			const selected = asText(settings.selectedId);
			if (selected !== null) return selected;
			return asText(settings.frozenCenter);
		}

		/** #C1-b 设置页（降级方案）：每类节点一行可左右滑动的 switch + 一条透明度滑杆。 */
		function SettingsPane(props) {
			const bag = isPlainObject(props) ? props : {};
			const settings = normalizeWeightSettings(bag.weights);
			const savedText = typeof bag.savedText === "string"
				? bag.savedText
				: "随视图状态写入 scholar_graph/state/view.json（pins 哨兵 #sgv:weights），刷新后保持；localStorage 不是真源。";
			const error = typeof bag.error === "string" ? bag.error : null;
			const toggle = (bucket) => {
				if (typeof bag.onChange !== "function") return;
				const faded = { ...settings.faded, [bucket]: settings.faded[bucket] !== true };
				bag.onChange({ ...settings, faded });
			};
			const setOpacity = (value) => {
				if (typeof bag.onChange !== "function") return;
				const next = asNumber(value);
				if (next === null) return;
				bag.onChange({ ...settings, opacity: next });
			};
			/* 节点 / 边透明度与四项尺寸已搬到「追踪节点图」面板右上角齿轮的悬浮设置窗
				   （#sgg-display-<key> 六项 + 杂项）；面板这里只留入口提示与当前生效值。
				   hostOpacity 缺省（离线自检 / 未接 display）时保留原滑杆 ⇒ 旧读数零改动。
			   C2-2（第四轮 D 组）：悬浮窗里「半透明分档」并入「透明度」模块 —— 两条透明度滑杆
				   （节点 / 边，data-display-key）由 SettingsDialog 以 sliders 传入，渲染位置正是旧「半透明程度」那一行；
				   旧的 weights.opacity 滑杆不再单独出现（持久化键 #sgv:weights 与载荷格式一个字都没改）。 */
			const sliderNodes = bag.sliders === undefined || bag.sliders === null
				? null
				: (Array.isArray(bag.sliders) ? bag.sliders : [bag.sliders]);
			const hostOpacity = asNumber(bag.hostOpacity);
			const usingHost = hostOpacity !== null && sliderNodes === null;
			const shownOpacity = usingHost ? hostOpacity : settings.opacity;
			return h("div", { className: "sgg-settings", "data-dsh-scholar-graph-settings": "" },
				h("div", { className: "sgg-settingsHead" },
					h("h3", { className: "sgg-settingsPaneTitle" }, "半透明分档"),
					h("p", { className: "sgg-subtitle" }, "「显示全部」时按类型决定不透明 / 半透明（拨到右侧 = 半透明）；局部视图（邻居层级 / 连通过滤）下不做分级，整图恢复不透明。")
				),
				WEIGHT_BUCKETS.map((bucket) => {
					const faded = settings.faded[bucket] === true;
						/* C2-5：这两档恒不透明（第四轮 F2），开关只记录偏好，画布上永远 alpha = 1。 */
				const locked = bucket === "tracked" || bucket === "role";
					return h("div", { key: "sw-" + bucket, className: "sgg-switchRow", "data-bucket": bucket, "data-faded": faded ? "1" : "0" },
						h("div", { className: "sgg-switchText" },
							h("div", { className: "sgg-switchLabel" }, WEIGHT_BUCKET_LABEL[bucket]),
							h("div", { className: "sgg-switchHint" }, (locked ? "恒不透明（不随滑杆与分档变化） · " : "") + WEIGHT_BUCKET_HINT[bucket])
						),
						h("button", {
							type: "button",
							className: "sgg-switch",
							role: "switch",
							"data-switch": bucket,
							"data-on": faded ? "1" : "0",
							"aria-checked": faded ? "true" : "false",
							"aria-label": WEIGHT_BUCKET_LABEL[bucket] + (faded ? "：半透明" : "：不透明"),
							title: faded ? "当前半透明，点一下恢复不透明" : "当前不透明，点一下切到半透明",
							onClick: () => toggle(bucket)
						}, h("span", { className: "sgg-switchKnob" }))
					);
				}),
				sliderNodes === null
					? h("div", { className: "sgg-opacityRow", "data-host-settings": usingHost ? "1" : "0" },
						h("label", { className: "sgg-switchLabel", htmlFor: usingHost ? undefined : "sgg-weight-opacity" }, "半透明程度"),
						usingHost
							? h("span", { className: "sgg-switchHint sgg-opacityHint" }, "已移到本面板右上角齿轮按钮的「透明度」/「尺寸」/「杂项」区块：节点透明度 / 边透明度 / 节点图标大小 / 边粗细系数 / 节点间距 / 不相关簇间距都在那里，改了即时生效（画布内不再重复一条滑杆）。")
							: h("input", {
								id: "sgg-weight-opacity",
								className: "sgg-slider",
								type: "range",
								min: WEIGHT_OPACITY_MIN,
								max: WEIGHT_OPACITY_MAX,
								step: WEIGHT_OPACITY_STEP,
								value: settings.opacity,
								"aria-label": "半透明节点的透明度（0.15 至 0.6）",
								onChange: (event) => setOpacity(event && event.target ? event.target.value : null)
							}),
						h("span", { className: "sgg-mono" }, shownOpacity.toFixed(2))

					)
					: h("div", { className: "sgg-opacitySliders", "data-opacity-sliders": "1" },
						h("div", { className: "sgg-switchHint" }, "这两条滑杆就是「透明度」：节点透明度 / 边透明度（位置正是原「半透明程度」；改了即时生效）。"),
						sliderNodes
					),
				h("div", { className: "sgg-settingsMeta" },
					h("span", null, "越接近 " + WEIGHT_OPACITY_MIN + " 越淡；已追踪作者与一作 / 通讯（含共同一作 / 共同通讯）恒为不透明，不跟这条滑杆（第四轮 F2）。"),
					h("span", null, "布局尺寸：间距系数 " + LAYOUT_SPACING + " · 跨类型簇斥力 ×" + LAYOUT_CROSS_TYPE_BOOST + " · 每档缩放 ×" + ZOOM_STEP + " · 图标半径 ×" + NODE_ICON_SCALE + " · 判定区 +" + NODE_HIT_PAD + "px。")
				),
				h("div", { className: "sgg-settingsMeta" }, h("span", null, "保存：" + savedText)),
				error === null ? null : h("div", { className: "sgg-settingsError", "data-tone": "warn" }, "保存失败：" + error)
			);
		}

		/** 设置悬浮窗 —— 齿轮打开；× / ESC / 点背景空白三条关闭路径。 */
		function SettingsDialog(props) {
			const bag = isPlainObject(props) ? props : {};
			if (bag.open !== true) return null;
			const display = normalizeDisplayView(bag.display);
			const write = (key, value) => {
				if (typeof bag.onDisplay !== "function") return;
				const next = asNumber(value);
				if (next === null) return;
				bag.onDisplay(key, next);
			};
			const close = () => {
				if (typeof bag.onClose === "function") bag.onClose();
			};
			const row = (key) => {
				const range = DISPLAY_RANGE[key];
				const value = display[key];
				return h("div", { key: "row-" + key, className: "sgg-switchRow sgg-settingsRow", "data-key": key },
					h("div", { className: "sgg-switchText" },
						h("label", { className: "sgg-switchLabel", htmlFor: "sgg-display-" + key }, DISPLAY_LABEL[key]),
						h("div", { className: "sgg-switchHint" }, DISPLAY_HINT[key])
					),
					h("input", {
						id: "sgg-display-" + key,
						className: "sgg-slider",
						type: "range",
						min: range[0],
						max: range[1],
						step: range[2],
						value,
						"data-display-key": key,
						"aria-label": DISPLAY_LABEL[key],
						onChange: (event) => write(key, event && event.target ? event.target.value : null)
					}),
					h("span", { className: "sgg-mono sgg-settingsRowValue" }, value.toFixed(2))
				);
			};
			const centerCardOn = display.centerCardAlways === true;
			return h("div", {
				className: "sgg-settingsBackdrop",
				"data-settings-backdrop": "",
				onMouseDown: (event) => {
					if (event === null || event === undefined) return;
					if (event.target !== event.currentTarget) return;
					close();
				}
			},
				h("div", {
					className: "sgg-settingsWindow",
					role: "dialog",
					"aria-modal": "true",
					"aria-labelledby": "sgg-settings-title",
					"data-settings-window": "",
					onMouseDown: (event) => {
						if (event !== null && event !== undefined && typeof event.stopPropagation === "function") event.stopPropagation();
					}
				},
					h("div", { className: "sgg-settingsWindowHead" },
						h("h2", { className: "sgg-settingsTitle", id: "sgg-settings-title" }, "节点图显示设置"),
						h("button", {
							type: "button",
							className: "sgg-settingsClose",
							"data-role": "settings-close",
							"aria-label": "关闭设置（ESC）",
							title: "关闭（ESC / 点背后空白）",
							onClick: close
						}, "×")
					),
					h("p", { className: "sgg-subtitle" }, "改动即时生效，并随视图状态写入 scholar_graph/state/view.json 的 pins 哨兵 #sgv:display（刷新后保持；localStorage 不是真源）。"),
					/* C2-2（第四轮 D 组）：把「半透明分档」与「透明度」合并成一个模块 —— 两个透明度滑杆
							由 SettingsPane 渲染在旧「半透明程度」那一行的位置；持久化键 #sgg-display-<key>
							与 #sgv:display 载荷一个字都没改（旧键与旧载荷仍可读回）。 */
					h("section", { className: "sgg-settingsBlock", "data-block": "opacity" },
						h("h3", { className: "sgg-settingsBlockTitle" }, "透明度"),
						h(SettingsPane, {
							weights: bag.weights,
							sliders: [row("nodeOpacity"), row("edgeOpacity")],
							onChange: bag.onWeights,
							savedText: bag.savedText,
							error: bag.error
						})
					),
					h("section", { className: "sgg-settingsBlock", "data-block": "size" },
						h("h3", { className: "sgg-settingsBlockTitle" }, "尺寸"),
						row("iconSize"),
						row("edgeWidthScale"),
						row("nodeGap"),
						row("bandGap")
					),
					h("section", { className: "sgg-settingsBlock", "data-block": "misc" },
						h("h3", { className: "sgg-settingsBlockTitle" }, "杂项"),
						h("div", { className: "sgg-switchRow", "data-switch-row": "centerCardAlways", "data-faded": centerCardOn ? "1" : "0" },
							h("div", { className: "sgg-switchText" },
								h("div", { className: "sgg-switchLabel" }, "中心节点始终显示悬浮信息卡片"),
								h("div", { className: "sgg-switchHint" }, "开着时不必悬停 0.5s：当前中心节点总是带那张（合并后的）只读信息卡 —— 标题 / 年份·期刊 / 关键词·主题 / 摘要要点，同一时刻画布上只有这一张。")
							),
							h("button", {
								type: "button",
								className: "sgg-switch",
								role: "switch",
								"data-switch": "centerCardAlways",
								"data-on": centerCardOn ? "1" : "0",
								"aria-checked": centerCardOn ? "true" : "false",
								"aria-label": "中心节点始终显示悬浮信息卡片",
								onClick: () => {
									if (typeof bag.onDisplay !== "function") return;
									bag.onDisplay("centerCardAlways", centerCardOn !== true);
								}
							}, h("span", { className: "sgg-switchKnob" }))
						)
					),
					/* C2-6：跟踪数量（每人最近 N 篇）。真源是宿主 state/config 的 display 限额路由，
							读不到就禁用并明说「需要重启 dsh web 后可用」，绝不假装保存成功。 */
					h("section", { className: "sgg-settingsBlock", "data-block": "limits" },
						h("h3", { className: "sgg-settingsBlockTitle" }, "跟踪"),
						h(TrackingLimitSection, {
							state: bag.limits,
							onSave: bag.onSaveLimit
						})
					),
					typeof bag.displayError === "string" && bag.displayError.length > 0
						? h("div", { className: "sgg-settingsError", "data-tone": "warn", "data-role": "display-error" }, bag.displayError)
						: null
				)
			);
		}

		/** 面板右上角齿轮 —— 图标形制对齐 DSH 左下角「设置」（外圈 8 齿 + 中心圆孔）。 */
		function SettingsGearButton(props) {
			const bag = isPlainObject(props) ? props : {};
			const open = bag.open === true;
			return h("button", {
				type: "button",
				className: "sgg-gearButton",
				"data-role": "settings-gear",
				"data-open": open ? "1" : "0",
				"aria-expanded": open ? "true" : "false",
				"aria-label": open ? "关闭节点图显示设置" : "打开节点图显示设置",
				title: open ? "关闭显示设置（ESC）" : "显示设置：透明度 / 尺寸 / 杂项 / 跟踪",
				onClick: () => {
					if (typeof bag.onClick === "function") bag.onClick();
				}
			}, h(GearGlyph, { size: 16 }));
		}

		/**
		 * Settings gear icon: the two `<path>` `d` strings are copied verbatim from
		 * DeepSeek Harness `@deepseek-ai/dsh-client-ui-primitives` (`settings-outline`
		 * artwork), MIT License, Copyright (c) 2026 DeepSeek.
		 * Source: https://github.com/deepseek-ai/deepseek-harness
		 *         packages/client/ui-primitives/src/client/icons/artwork.ts
		 * Modifications: viewBox normalized from `.5 .5 15 15` to `0 0 16 16`;
		 * `vector-effect` omitted; stroke width set to 1.3 on the parent <svg>.
		 * See THIRD_PARTY_NOTICES.md in the repository root.
		 */
		function GearGlyph(props) {
			const bag = isPlainObject(props) ? props : {};
			const dimension = asNumber(bag.size) ?? 16;
			return h("svg", {
				className: "sgg-gearGlyph",
				width: dimension,
				height: dimension,
				viewBox: "0 0 16 16",
				fill: "none",
				xmlns: "http://www.w3.org/2000/svg",
				"aria-hidden": "true",
				focusable: "false",
				strokeWidth: 1.3
			},
				/* Inner circle path: verbatim from the `settings-outline` artwork. */
				h("path", { d: "M8 9.75012C8.9665 9.75012 9.75 8.96662 9.75 8.00012C9.75 7.03362 8.9665 6.25012 8 6.25012C7.0335 6.25012 6.25 7.03362 6.25 8.00012C6.25 8.96662 7.0335 9.75012 8 9.75012Z", stroke: "currentColor" }),
				/* Gear ring path: verbatim from the `settings-outline` artwork. */
				h("path", { d: "M13.0107 7.79377C12.9505 7.89401 12.9205 7.94413 12.9205 7.99951C12.9205 8.0549 12.9505 8.10502 13.0106 8.20528L13.9849 9.83006C14.045 9.93029 14.0751 9.9804 14.0751 10.0358C14.0751 10.0911 14.045 10.1413 13.9849 10.2415L13.0037 11.8777C12.9468 11.9726 12.9184 12.0201 12.8725 12.0461C12.8267 12.072 12.7713 12.072 12.6607 12.072H10.6704C10.5598 12.072 10.5045 12.072 10.4586 12.098C10.4128 12.1239 10.3843 12.1714 10.3274 12.2662L9.33825 13.9142C9.28133 14.009 9.25287 14.0564 9.20703 14.0823C9.16118 14.1083 9.10588 14.1083 8.99529 14.1083H7.00486C6.89426 14.1083 6.83896 14.1083 6.79312 14.0823C6.74727 14.0564 6.71881 14.009 6.6619 13.9142L5.67273 12.2662C5.61581 12.1714 5.58735 12.1239 5.54151 12.098C5.49566 12.072 5.44036 12.072 5.32977 12.072H3.33945C3.2288 12.072 3.17347 12.072 3.12761 12.0461C3.08176 12.0201 3.0533 11.9726 2.9964 11.8777L2.0152 10.2415C1.9551 10.1413 1.92505 10.0911 1.92505 10.0358C1.92505 9.9804 1.9551 9.93029 2.0152 9.83006L2.98951 8.20528C3.04963 8.10502 3.07969 8.0549 3.07969 7.99951C3.07968 7.94413 3.04961 7.89401 2.98946 7.79377L2.01529 6.17011C1.95514 6.06987 1.92507 6.01975 1.92507 5.96437C1.92506 5.90899 1.95512 5.85886 2.01524 5.7586L2.9964 4.1224C3.0533 4.0275 3.08176 3.98005 3.12761 3.95408C3.17347 3.92811 3.2288 3.92811 3.33945 3.92811H5.32977C5.44036 3.92811 5.49566 3.92811 5.54151 3.90216C5.58735 3.87621 5.61581 3.82879 5.67273 3.73397L6.6619 2.08599C6.71881 1.99116 6.74727 1.94375 6.79312 1.9178C6.83896 1.89185 6.89426 1.89185 7.00486 1.89185H8.99529C9.10588 1.89185 9.16118 1.89185 9.20703 1.9178C9.25287 1.94375 9.28133 1.99116 9.33825 2.08599L10.3274 3.73397C10.3843 3.82879 10.4128 3.87621 10.4586 3.90216C10.5045 3.92811 10.5598 3.92811 10.6704 3.92811H12.6607C12.7713 3.92811 12.8267 3.92811 12.8725 3.95408C12.9184 3.98005 12.9468 4.0275 13.0037 4.1224L13.9849 5.7586C14.045 5.85886 14.0751 5.90899 14.0751 5.96437C14.0751 6.01975 14.045 6.06987 13.9849 6.17011L13.0107 7.79377Z", stroke: "currentColor", strokeMiterlimit: "10" })
			);
		}

		/* ==== 设置悬浮窗的「跟踪数量」（每人最近 N 篇） ==== */

		/** 跟踪数量归一化：整数、夹在 1..50；非数字回落默认 10（不猜用户意图）。 */
		function normalizeTrackingLimit(value) {
			const raw = asNumber(value);
			if (raw === null) return TRACKING_LIMIT_DEFAULT;
			return clamp(Math.trunc(raw), TRACKING_LIMIT_MIN, TRACKING_LIMIT_MAX);
		}

		/**
		 * GET /display-limits 的判读。宿主路由未就绪（404 / 501）是**可预期状态**：
		 * 界面必须禁用输入并写「需要重启 dsh web 后可用」，不许假装保存成功。
		 */
		function displayLimitsVerdict(input) {
			const settings = isPlainObject(input) ? input : {};
			const status = asNumber(settings.httpStatus);
			const body = isPlainObject(settings.body) ? settings.body : {};
			if (status === 200 && body.ok !== false) {
				const value = normalizeTrackingLimit(firstValue(body, ["value", "limit", "trackingLimit", "perAuthorLimit", "tracking_limit"]));
				return { status: "ready", value, message: null };
			}
			if (status === 404 || status === 501) {
				return { status: "unavailable", value: null, message: DISPLAY_LIMITS_RESTART_HINT };
			}
			const info = isPlainObject(body.error) ? body.error : {};
			const reason = asText(info.message) ?? asText(body.message) ?? "HTTP " + (status === null ? "?" : status);
			return { status: "error", value: null, message: reason };
		}

		/**
		 * POST /display-limits 的判读：成功才采纳新值；失败**保留旧值**并把原因带出去
		 * （不许乐观 UI：输入框不会先跳到新数字）。
		 */
		function trackingLimitSaveVerdict(input) {
			const settings = isPlainObject(input) ? input : {};
			const previous = normalizeTrackingLimit(settings.previous);
			const verdict = displayLimitsVerdict({ httpStatus: settings.httpStatus, body: settings.body });
			if (verdict.status === "ready") return { ok: true, value: verdict.value, error: null };
			return { ok: false, value: previous, error: verdict.message };
		}

		/** 读 /display-limits（只读；404/501 ⇒ unavailable，界面据此禁用）。 */
		function useDisplayLimits() {
			const [state, setState] = React.useState({ status: "loading", value: null, message: null });
			const [nonce, setNonce] = React.useState(0);
			React.useEffect(() => {
				let alive = true;
				fetchJson(DISPLAY_LIMITS_PATH).then(
					(body) => { if (alive) setState(displayLimitsVerdict({ httpStatus: 200, body })); },
					(error) => {
						if (!alive) return;
						const status = error !== null && error !== undefined && typeof error.status === "number" ? error.status : 0;
						setState(displayLimitsVerdict({ httpStatus: status, body: null }));
					}
				);
				return () => { alive = false; };
			}, [nonce]);
			return { state, reload: () => setNonce((value) => value + 1) };
		}

		/** 「跟踪数量」控件：1..50，默认 10；readiness 只由宿主路由决定，失败回滚旧值。 */
		function TrackingLimitSection(props) {
			const bag = isPlainObject(props) ? props : {};
			const state = isPlainObject(bag.state) ? bag.state : { status: "loading", value: null, message: null };
			const ready = state.status === "ready";
			const saved = normalizeTrackingLimit(state.value);
			const [draft, setDraft] = React.useState(String(saved));
			const [failure, setFailure] = React.useState(null);
			React.useEffect(() => { setDraft(String(saved)); }, [saved]);
			const commit = () => {
				if (!ready || typeof bag.onSave !== "function") return;
				const requested = normalizeTrackingLimit(draft);
				Promise.resolve(bag.onSave(requested)).then((verdict) => {
					const result = isPlainObject(verdict) ? verdict : { ok: false, value: saved, error: "保存失败" };
					setDraft(String(result.value));
					setFailure(result.ok === true ? null : (result.error ?? "保存失败"));
				}, (error) => {
					setDraft(String(saved));
					setFailure(error !== null && error !== undefined && error.message ? error.message : String(error));
				});
			};
			return h("div", { className: "sgg-limitsRow", "data-role": "display-limits", "data-status": state.status },
				h("label", { className: "sgg-switchLabel", htmlFor: "sgg-tracking-limit" }, "跟踪数量（每人最近 N 篇）"),
				h("input", {
					id: "sgg-tracking-limit",
					className: "sgg-numberInput",
					type: "number",
					min: TRACKING_LIMIT_MIN,
					max: TRACKING_LIMIT_MAX,
					step: 1,
					value: draft,
					disabled: !ready,
					"aria-label": "跟踪数量（每人最近 N 篇）",
					onChange: (event) => setDraft(event !== null && event !== undefined && event.target ? String(event.target.value) : "")
				}),
				h("button", { className: "sgg-button", type: "button", disabled: !ready, "data-role": "display-limits-save", onClick: commit }, "保存"),
				state.status === "unavailable"
					? h("span", { className: "sgg-switchHint", "data-role": "display-limits-unavailable" }, state.message ?? DISPLAY_LIMITS_RESTART_HINT)
					: null,
				failure === null ? null : h("div", { className: "sgg-settingsError", "data-tone": "warn", "data-role": "display-limits-error" }, failure),
			h("div", { className: "sgg-switchHint", "data-role": "display-limits-hint" }, TRACKING_LIMIT_HINT)
			);
		}

		/* ==== 未入库 / 无 PDF 节点的「公开渠道信息」 ==== */

		/**
		 * 论文节点在「已入库且有 PDF 产物」时不需要这一段（下方入库信息已覆盖）；
		 * 其余情况（未入库 / 部分入库但无 PDF / 状态读不到）都给出公开渠道里的基本信息，并明说「无 PDF · 未入库」。
		 * 条件由 kb 的真实状态推导，不做恒真短路。
		 */
		function publicChannelModel(input) {
			const settings = isPlainObject(input) ? input : {};
			const node = isPlainObject(settings.node) ? settings.node : null;
			if (node === null || node.type !== "paper") return null;
			const kb = isPlainObject(settings.kb) ? settings.kb : {};
			const model = kb.data === null || kb.data === undefined ? null : kbStatusModel(kb.data);
			const ingested = model !== null && (model.status === "ingested" || model.status === "partial");
			const pdfPresent = model !== null && Array.isArray(model.artifactRows) && model.artifactRows.some((row) => String(row.kind).toLowerCase().indexOf("pdf") >= 0 && row.present === true);
			if (ingested === true && pdfPresent === true) return null;
			const links = isPlainObject(node.links) ? node.links : {};
			const journal = asText(node.journal);
			const doi = asText(links.doi);
			const source = doi !== null ? "https://doi.org/" + doi : (asText(links.pmid) !== null ? "https://pubmed.ncbi.nlm.nih.gov/" + asText(links.pmid) + "/" : (asText(links.openalex) !== null ? "https://openalex.org/" + asText(links.openalex) : null));
			const rows = [
				{ label: "标题", value: asText(node.title) ?? asText(node.label) ?? "未知" },
				{ label: "年份", value: node.year === null || node.year === undefined ? "未知" : String(node.year) },
				{ label: "期刊", value: journal ?? "未知" },
				{ label: "DOI", value: doi ?? "未知" },
				{ label: "作者数", value: node.authorCount === null || node.authorCount === undefined ? "未知" : String(node.authorCount) },
				{ label: "来源链接", value: source ?? "未知", href: source }
			];
			return {
				label: ingested === true ? "无 PDF · 已入库但缺 PDF 产物" : "无 PDF · 未入库",
				ingested,
				pdfPresent,
				rows
			};
		}

		/** 「公开渠道信息」段：只在 publicChannelModel 非 null 时渲染（未入库 / 无 PDF）。 */
		function PublicChannelSection(props) {
			const bag = isPlainObject(props) ? props : {};
			const model = isPlainObject(bag.model) ? bag.model : null;
			if (model === null) return null;
			return h("div", { className: "sgg-publicInfo", "data-role": "public-channel" },
				h("div", { className: "sgg-sectionTitle" }, "公开渠道信息"),
				h("span", { className: "sgg-badge", "data-tone": "warn", "data-role": "public-channel-badge" }, model.label),
				h("div", { className: "sgg-detailTable" },
					model.rows.map((row) => h(React.Fragment, { key: "pub-" + row.label },
						h("div", { className: "sgg-detailKey" }, row.label),
						h("div", { className: "sgg-detailValue", "data-unknown": row.value === "未知" ? "1" : "0" }, row.value)
					))
				)
			);
		}

		/** 追踪表（GET /tracking）→ Map(node_id → enabled)。读不到就是 null（不知道 ≠ 未追踪）。 */
		function trackingIndex(payload) {
			const entries = payload !== null && payload !== undefined && Array.isArray(payload.entries) ? payload.entries : null;
			if (entries === null) return null;
			const index = new Map();
			for (const entry of entries) {
				const id = asText(entry === null || entry === undefined ? null : entry.node_id);
				if (id === null) continue;
				index.set(id, entry.enabled === true);
			}
			return index;
		}
		
		/**
		 * 用活追踪表覆盖快照里的 tracking 字段（graph.json 的 tracking 是生成时的快照，会过期）。
		 * index 为 null（读失败）时原样返回：宁可显示快照值，也不拿默认值假装。
		 */
		function applyTrackingIndex(nodes, index) {
			const list = Array.isArray(nodes) ? nodes : [];
			if (!(index instanceof Map)) return list;
			return list.map((node) => {
				const tracked = index.get(node.id) === true;
				if (node.tracking === tracked) return node;
				return { ...node, tracking: tracked };
			});
		}
		
		/** 「显示全部」开关的真实语义：全量视图 = 文案「显示全部」并点亮；局部视图 = 「切至全部」并置暗。 */
		function showAllModel(viewActive) {
			if (viewActive === true) return { label: "切至全部", pressed: false, hint: "当前是局部视图（层级 / 连通过滤生效），点一下回到全部" };
			return { label: "显示全部", pressed: true, hint: "当前显示全部节点" };
		}
		
		/**
		 * C1-2「显示全部」的唯一定义 —— 语义名 FULL_VIEW_PLAN。
		 * 点一次必须回到**全量视图**：复位所有能让视图变窄的状态，而不是只复位 connectedOnly + 层级档。
		 * 收窄源共 8 个：类型开关 / 只看高亮期刊 / 只看已追踪 / 仅显示与中心连通 / 层级档 /
		 * 邻居层级（hop）/ 「固定」快照 / 「隐藏淡化」，再加渲染侧的 400 节点折叠上限（unfoldAll）。
		 * 语义裁定（写进报告）：**「固定」钉住的是"当前可见集合与布局"，与"全量视图"互斥**
		 * —— 所以固定态下点「显示全部」= 解除固定 + 复原全量，并在 notice 里明说这件事；
		 * view.json 的 pins（用户钉住的节点位置）**不动** —— 那是布局状态，不是可见性状态。
		 */
		const FULL_VIEW_PLAN = "full-view-plan";

		function showAllPlan(input) {
			const state = isPlainObject(input) ? input : {};
			const filters = isPlainObject(state.filters) ? state.filters : {};
			return {
				plan: FULL_VIEW_PLAN,
				filters: {
					...filters,
					types: NODE_TYPES.slice(),
					highlightOnly: false,
					trackedOnly: false,
					connectedOnly: false
				},
				tiers: { levels: LEVELS.slice(), hop: DEFAULT_HOP, hopActive: false, incidentOnly: false },
				frozen: false,
				hideFaded: false,
				unfoldAll: true,
				notice: "已回到全量视图：类型 / 高亮期刊 / 已追踪 / 连通 / 层级 / 邻居层级过滤全部解除"
					+ (state.frozen === true ? "，固定已解除" : "")
					+ (state.hideFaded === true ? "，淡化隐藏已复原" : "")
					+ "，画布不再按中心邻域折叠。"
			};
		}

		/**
		 * C1-2：当前视图还剩哪些收窄源 —— 语义名 VIEW_NARROW_SOURCES。
		 * 按钮文案必须由它诚实地决定：还有任何收窄源时就不能自称「显示全部」。
		 */
		function viewNarrowSources(input) {
			const state = isPlainObject(input) ? input : {};
			const filters = isPlainObject(state.filters) ? state.filters : {};
			const tiers = isPlainObject(state.appliedTiers) ? state.appliedTiers : {};
			const types = Array.isArray(filters.types) ? filters.types.filter((type) => NODE_TYPES.includes(type)) : NODE_TYPES.slice();
			const levels = Array.isArray(tiers.levels) ? tiers.levels.filter((level) => LEVELS.includes(level)) : LEVELS.slice();
			const sources = [];
			if (types.length < NODE_TYPES.length) sources.push("types");
			if (filters.highlightOnly === true) sources.push("highlight");
			if (filters.trackedOnly === true) sources.push("tracked");
			if (filters.connectedOnly === true) sources.push("connected");
			if (levels.length > 0 && levels.length < LEVELS.length) sources.push("tiers");
			if (tiers.hopActive === true) sources.push("hop");
			if (state.frozen === true) sources.push("frozen");
			if (state.hideFaded === true) sources.push("faded");
			return sources;
		}

		/**
		 * 滚轮缩放的指针锚点：让指针下的世界坐标保持不动 —— t' = s − (k'/k)·(s − t)。
		 * 未撞到 MIN_ZOOM/MAX_ZOOM 时 clamped=false，撞到时 pan 仍按实际缩放比算，绝不漂移。
		 */
		function zoomAtPoint(input) {
			const settings = isPlainObject(input) ? input : {};
			const zoom = asNumber(settings.zoom) ?? 1;
			const pan = isPlainObject(settings.pan) ? settings.pan : {};
			const point = isPlainObject(settings.pointer) ? settings.pointer : {};
			const factor = asNumber(settings.factor) ?? 1;
			const minZoom = asNumber(settings.minZoom) ?? MIN_ZOOM;
			const maxZoom = asNumber(settings.maxZoom) ?? MAX_ZOOM;
			const current = clamp(zoom, minZoom, maxZoom);
			const wanted = current * factor;
			const next = clamp(wanted, minZoom, maxZoom);
			const sx = asNumber(point.x) ?? 0;
			const sy = asNumber(point.y) ?? 0;
			const tx = asNumber(pan.x) ?? 0;
			const ty = asNumber(pan.y) ?? 0;
			const ratio = current === 0 ? 1 : next / current;
			return {
				zoom: next,
				pan: { x: sx - ratio * (sx - tx), y: sy - ratio * (sy - ty) },
				clamped: next !== wanted
			};
		}
		
		/**
		 * #2 点击意图判定：按下点 → 松手点（click 事件坐标）位移超过 DRAG_CANCEL_PX 就是拖拽的尾巴，
		 * 这次 click 只算移动节点，不设中心也不换选中。缺坐标/换节点 ⇒ 按普通点击处理（不猜）。
		 */
		function clickIsDrag(input) {
			const settings = isPlainObject(input) ? input : {};
			const press = isPlainObject(settings.press) ? settings.press : null;
			const click = isPlainObject(settings.click) ? settings.click : null;
			if (press === null || click === null) return false;
			if (asText(press.id) !== asText(settings.nodeId)) return false;
			const x = asNumber(click.clientX);
			const y = asNumber(click.clientY);
			if (x === null || y === null) return false;
			const startX = asNumber(press.x);
			const startY = asNumber(press.y);
			if (startX === null || startY === null) return false;
			return Math.hypot(x - startX, y - startY) > DRAG_CANCEL_PX;
		}

		/*
		 * #5（用户第二轮 #C5）：双击失效的根因是第一次点击就触发定位/设中心，画布先动了，
		 * 第二次点击落空。这里把「点击」拆成两步判定：
		 *   single = 记下待定点击，窗口到期（DOUBLE_CLICK_MS）才执行定位副作用；
		 *   double = 同一节点在窗口内第二次点击 ⇒ 取消待定定位，改走「进入 1 跳视图」。
		 * 纯函数、无定时器，定时器留在 GraphCanvas 里。
		 */
		function clickIntent(input) {
			const settings = isPlainObject(input) ? input : {};
			const id = asText(settings.id);
			const pendingId = asText(settings.pendingId);
			const now = asNumber(settings.now);
			const at = asNumber(settings.pendingAt);
			const rawWindow = asNumber(settings.windowMs);
			const windowMs = rawWindow === null || rawWindow <= 0 ? DOUBLE_CLICK_MS : rawWindow;
			const same = id !== null && pendingId !== null && id === pendingId;
			const fresh = now !== null && at !== null && now >= at && now - at <= windowMs;
			return same && fresh ? "double" : "single";
		}

		/*
		 * #5：「邻居层级」下拉的取值。根因是初始值就是 "1"（DEFAULT_HOP）而视图并未启用，
		 * 用户从「1」再选「1」不产生 change ⇒ 永远进不了 1 跳视图。
		 * 未启用时给空串（落在「不限（全部）」占位项），任何一次选择都会真的触发一次变更。
		 */
		function hopSelectValue(tiers) {
			const state = isPlainObject(tiers) ? tiers : {};
			if (state.hopActive !== true) return "";
			const hop = asNumber(state.hop);
			return hop !== null && HOP_OPTIONS.includes(hop) ? String(hop) : String(DEFAULT_HOP);
		}

		/** #5：下拉 → tiers。空串 = 不限（全部）；1/2/3/5 = 进入该跳局部视图（hop=1 才允许入射边过滤）。 */
		function hopFromSelect(value, tiers) {
			const current = isPlainObject(tiers) ? tiers : normalizeTiers(null);
			const raw = asText(value);
			if (raw === null || raw === "") {
				return { ...current, hop: DEFAULT_HOP, hopActive: false, incidentOnly: false };
			}
			const hop = normalizeTierHop(raw);
			return { ...current, hop, hopActive: true, incidentOnly: hop === 1 ? current.incidentOnly === true : false };
		}

		/** #5：双击 = 设为中心并进入 1 跳（直接邻居）视图，其余过滤条件原样保留。 */
		function oneHopTiers(tiers) {
			const current = isPlainObject(tiers) ? tiers : normalizeTiers(null);
			return { ...current, hop: 1, hopActive: true, incidentOnly: current.incidentOnly === true };
		}

		/**
		 * #3「立即更新」按钮态。限流权威在宿主（60 秒一次、120 秒超时），客户端只负责
		 * 「跑的时候禁用 + 换文案」，不自己造倒计时：否则界面说「可以了」而宿主仍 429。
		 */
		function refreshButtonModel(input) {
			const state = isPlainObject(input) ? input : {};
			const running = state.running === true;
			return {
				label: running ? "更新中…" : "立即更新",
				disabled: running,
				hint: running
					? "正在刷新被追踪节点（dry-run，不写盘）"
					: "手动刷新被追踪节点的最新信息（dry-run 预览，不写盘；每 60 秒最多一次）"
			};
		}

		/** #3 结果摘要：成功给真实读数，失败给宿主的原因（不吞错、不假装成功）。 */
		function refreshSummaryText(input) {
			const state = isPlainObject(input) ? input : {};
			const error = isPlainObject(state.error) ? state.error : null;
			if (error !== null) {
				const message = asText(error.message) ?? "刷新失败";
				const retry = asNumber(error.retryAfterMs);
				return retry !== null && retry > 0 ? message + "（约 " + Math.ceil(retry / 1000) + " 秒后可再试）" : message;
			}
			if (state.running === true) return "更新中…已向宿主发起 dry-run 刷新（单次最长 120 秒）";
			const result = isPlainObject(state.result) ? state.result : null;
			if (result === null) return "尚未刷新";
			const checked = asNumber(result.checked) ?? 0;
			if (checked === 0) return "没有已追踪的作者节点，无需刷新";
			const parts = ["已检查 " + checked + " 个节点"];
			parts.push("新提案 " + (asNumber(result.proposals) ?? 0));
			parts.push("复核 " + (asNumber(result.reviews) ?? 0));
			const failed = asNumber(result.failed_sources) ?? 0;
			if (failed > 0) parts.push("失败源 " + failed);
			parts.push("用时 " + ((asNumber(result.elapsed_ms) ?? 0) / 1000).toFixed(1) + "s");
			if (result.dry_run === true) parts.push("dry-run 未写盘");
			const body = parts.join(" · ");
			/* Q-G8：作用域只作可选前缀 —— 不传 scope 时输出与旧格式逐字相同（旧断言不传 scope）。 */
			const scope = isPlainObject(state.scope) ? state.scope : null;
			return scope === null ? body : refreshScopePrefix(scope) + body;
		}

		/* ==== 作用域显式化 + 只读提案摘要 ==== */

		/** Q-G8 作用域：选中作者/论文 ⇒ 该节点（tracked=false 也允许一次性刷新）；否则 = 全部追踪节点。 */
		function refreshScopeModel(input) {
			const settings = isPlainObject(input) ? input : {};
			const selectedNode = isPlainObject(settings.selectedNode) ? settings.selectedNode : null;
			const trackedRaw = asNumber(settings.trackedCount);
			const allCount = trackedRaw === null ? null : Math.max(0, Math.trunc(trackedRaw));
			if (selectedNode !== null) {
				const id = asText(selectedNode.id);
				const type = asText(selectedNode.type);
				if (id !== null && (type === "author" || type === "paper")) {
					const label = displayNodeLabel(selectedNode) ?? asText(selectedNode.label) ?? id;
					/* 追踪状态在快照里是 node.tracking（布尔）；node.tracked 只是兼容旧字段名。 */
					const tracked = selectedNode.tracking === true || selectedNode.tracked === true;
					return { scope: "node", nodeId: id, nodeType: type, label, allCount, oneShot: tracked !== true };
				}
			}
			return { scope: "all", nodeId: null, nodeType: null, label: null, allCount, oneShot: false };
		}

		/** 作用域文案（按钮 tooltip）：把「这一次到底刷了谁」写清。 */
		function refreshScopeText(scope) {
			if (!isPlainObject(scope)) return "";
			if (scope.scope === "node") {
				const name = asText(scope.label) ?? asText(scope.nodeId) ?? "当前节点";
				return "作用域：当前节点 " + name + (scope.oneShot === true ? "（一次性刷新，未开启追踪）" : "");
			}
			const count = asNumber(scope.allCount);
			return count === null ? "作用域：全部追踪节点" : "作用域：全部追踪节点（" + Math.max(0, Math.trunc(count)) + " 个）";
		}

		/** 结果摘要前缀：作用域为空串时，拼出来的字符串与旧格式完全一致。 */
		function refreshScopePrefix(scope) {
			if (!isPlainObject(scope)) return "";
			if (scope.scope === "node") {
				const name = asText(scope.label) ?? asText(scope.nodeId) ?? "当前节点";
				const oneShot = scope.oneShot === true ? " · 一次性刷新，未开启追踪" : "";
				return "已刷新：" + name + "（作用域：当前节点" + oneShot + "）· ";
			}
			if (scope.scope === "all") {
				const count = asNumber(scope.allCount);
				const n = count === null ? "全部追踪节点" : "全部追踪 " + Math.max(0, Math.trunc(count)) + " 个";
				return "已刷新：全部追踪节点（作用域：" + n + "）· ";
			}
			return "";
		}

		/** POST /refresh-tracking 的 body：有显式节点才带 nodeId；否则空对象 = 全部追踪节点（旧行为）。 */
		function refreshPayload(scope) {
			if (!isPlainObject(scope) || scope.scope !== "node") return {};
			const nodeId = asText(scope.nodeId);
			return nodeId === null ? {} : { nodeId };
		}

		/** 顶部通知：作用域 + 是否真写盘（dry-run 必须说清）。 */
		function refreshNoticeText(input) {
			const settings = isPlainObject(input) ? input : {};
			const result = isPlainObject(settings.result) ? settings.result : {};
			const head = refreshScopePrefix(settings.scope).replace(/·\s*$/, "").trim();
			const tail = result.dry_run === true ? "dry-run 预览，未写盘。" : "已完成。";
			return (head.length > 0 ? head : "已刷新") + " · " + tail;
		}

		/** GET /proposals 查询串：node 缺省 = all；limit 夹在 1..PROPOSALS_LIMIT_MAX。 */
		function proposalsQuery(scope, limit) {
			const nodeId = isPlainObject(scope) && scope.scope === "node" ? asText(scope.nodeId) : null;
			const raw = asNumber(limit);
			const cap = clamp(raw === null ? PROPOSALS_LIMIT : Math.trunc(raw), 1, PROPOSALS_LIMIT_MAX);
			return "/proposals?node=" + encodeURIComponent(nodeId ?? "all") + "&limit=" + cap;
		}

		/** 只读提案摘要 → 视图行（只留真的有差异的节点，差异要点截到 PROPOSALS_DIFF_MAX 条）。 */
		function proposalsRows(payload) {
			const data = isPlainObject(payload) ? payload : {};
			const items = Array.isArray(data.items) ? data.items : [];
			const rows = [];
			for (const item of items) {
				if (!isPlainObject(item)) continue;
				const nodeId = asText(item.node_id) ?? "未知节点";
				const observedAt = asText(item.observed_at) ?? "未知时间";
				const count = asNumber(item.proposal_count) ?? 0;
				const sources = Array.isArray(item.sources) ? item.sources.filter((entry) => typeof entry === "string" && entry.length > 0) : [];
				const diff = Array.isArray(item.diff) ? item.diff.filter((entry) => typeof entry === "string" && entry.length > 0).slice(0, PROPOSALS_DIFF_MAX) : [];
				if (count <= 0 && diff.length === 0) continue;
				const proposalPath = asText(item.proposal_path);
				const meta = observedAt + " · 提案 " + count + " 条 · 差异 " + diff.length + " 条" + (sources.length > 0 ? " · 来源 " + sources.join(" / ") : "") + (item.needs_review === true ? " · 需人工复核" : "");
				rows.push({
					key: nodeId + "@" + observedAt,
					nodeId,
					nodeType: asText(item.node_type),
					observedAt,
					sources,
					proposalCount: count,
					needsReview: item.needs_review === true,
					meta,
					diff,
					proposalPath,
					recordPath: asText(item.record_path),
					fileLine: proposalPath === null ? "提案文件：未知" : "文件在 " + proposalPath
				});
			}
			return rows;
		}

		/** 提案语义说明（宿主给了 note 就用宿主的，否则用这句固定的）。 */
		function proposalsNote(payload) {
			const data = isPlainObject(payload) ? payload : {};
			const note = asText(data.note);
			if (note !== null) return note;
			return "提案 = 外部源（ORCID / OpenAlex / Crossref）与现有记录的差异建议，只落在 data/proposals/，没有写进 records；采纳要走人工复核（reviews/）";
		}

		/** 长按判定：按住满 1000ms 且没位移才开卡片；松手/拖拽/提前都返回 fire:false。 */
		function longPressVerdict(input) {
			const settings = isPlainObject(input) ? input : {};
			const elapsed = asNumber(settings.elapsedMs) ?? 0;
			const moved = asNumber(settings.movedPx) ?? 0;
			if (settings.cancelled === true) return { fire: false, reason: "cancelled" };
			if (moved > DRAG_CANCEL_PX) return { fire: false, reason: "moved" };
			if (elapsed < LONG_PRESS_MS) return { fire: false, reason: "too-early" };
			return { fire: true, reason: "held" };
		}
		
		/** 文字盒/悬浮卡判定：中心与选中常显；其余节点只有悬浮满 500ms 才显示，离开即消失。 */
		function nodeTextState(input) {
			const settings = isPlainObject(input) ? input : {};
			const hovered = settings.hovered === true;
			if (settings.center === true || settings.selected === true) return { text: true, card: hovered, permanent: true };
			const dwell = asNumber(settings.hoverMs) ?? 0;
			const ready = hovered === true && dwell >= HOVER_DWELL_MS;
			return { text: ready, card: ready, permanent: false };
		}
		
		/** 悬浮卡的行内容（与层级卡片完全不同的东西）：名称/类型/追踪/期刊或单位/DOI。 */
		function hoverCardRows(node) {
			const rows = [];
			if (node === null || node === undefined) return rows;
			const links = isPlainObject(node.links) ? node.links : {};
			/* #12：标题行不截断（原来 42 字符就砍，长刊名/长标题看不全）；其余行仍限宽以免卡片失控。 */
			const push = (key, value, options) => {
				const text = asText(value);
				if (text === null) return;
				const full = isPlainObject(options) && options.full === true;
				rows.push({ key, value: full ? text : truncate(text, 42) });
			};
			push("名称", displayNodeLabel(node) ?? node.id, { full: true });
			push("类型", TYPE_LABEL[node.type] ?? node.type);
			push("追踪", node.tracking === true ? "已追踪" : node.tracking === false ? "未追踪" : "未知");
			if (node.type === "paper") {
				const meta = [node.year === null || node.year === undefined ? null : String(node.year), node.journal].filter((entry) => entry !== null && entry !== undefined && entry !== "").join(" · ");
				push("发表于", meta);
			} else if (node.type === "author") {
				const current = isPlainObject(node.affiliationCurrent) ? node.affiliationCurrent : null;
				push("单位", current === null ? null : current.org);
			} else if (node.type === "institution") {
				push("国家", node.country);
			}
			/* C2-4：合并成一张卡以后，论文摘要卡的关键词 / 主题与摘要要点都搬进这张卡，不再有第二张卡。 */
			const keywordList = Array.isArray(node.keywords) ? node.keywords.filter((entry) => typeof entry === "string" && entry.length > 0) : [];
			const topicList = Array.isArray(node.topics) ? node.topics.filter((entry) => typeof entry === "string" && entry.length > 0) : [];
			const terms = [];
			for (const entry of keywordList.concat(topicList)) {
				if (!terms.includes(entry)) terms.push(entry);
				if (terms.length >= 3) break;
			}
			if (terms.length > 0) push("关键词", terms.join(" / "));
			if (node.type === "paper") push("摘要要点", firstSentence(node.abstractShort));
			if (node.journalMatch !== null && node.journalMatch !== undefined && node.journalMatch.hit === true) {
				push("高亮期刊", node.journalMatch.journal.journal_name);
			}
			push("DOI", links.doi);
			return rows;
		}
				/**
		 * C2-4：节点文字盒与悬浮卡只能二选一 —— 同一时刻画布上最多一个卡片元素。
		 * 优先级：合并后的卡片（悬浮满 500ms，或「杂项」开着且是中心节点）> 文字盒 > 什么都不画。
		 * 这张卡就是论文摘要卡与节点信息卡合并后的唯一产物（名称 / 类型 / 追踪 / 年份·期刊 / 关键词·主题 / 摘要要点）。
		 */
		function nodeOverlayModel(input) {
			const settings = isPlainObject(input) ? input : {};
			const node = settings.node === undefined ? null : settings.node;
			const textState = isPlainObject(settings.textState) ? settings.textState : {};
			const center = settings.center === true;
			const always = settings.centerCardAlways === true;
			const cardOn = textState.card === true || (always && center);
			if (cardOn) return { rows: [], cardRows: hoverCardRows(node), card: true, text: false };
			if (textState.text === true) return { rows: nodeTextRows(node, { center }), cardRows: [], card: false, text: true };
			return { rows: [], cardRows: [], card: false, text: false };
		}

		/* ===================================================================
		 *  ：写通道
		 * 所有写入都走 POST /record | /tracking | /view，全部带 ifMatchSha256
		 * （CAS）。这里不做乐观更新：只有服务端返回 ok 之后才重新读取真实数据；
		 * 409 一定弹冲突面板（磁盘现值 vs 你的值）而不是假装成功。
		 * =================================================================== */

		const WRITE_ACTOR = "client:web-ui";
		const TOAST_MS = 4000;
		const VIEW_SAVE_DEBOUNCE_MS = 500;
		const ROLE_BUCKET_KEYS = Object.freeze(["first_author", "co_first", "corresponding", "co_corresponding"]);
		const ROLE_BUCKET_ROLE = Object.freeze({
			first_author: "first_author",
			co_first: "co_first_author",
			corresponding: "corresponding",
			co_corresponding: "co_corresponding"
		});
		const ROLE_BUCKET_LABEL = Object.freeze({
			first_author: "一作",
			co_first: "共同一作",
			corresponding: "通讯作者",
			co_corresponding: "共同通讯作者"
		});
		const ROLE_OPTIONS = Object.freeze([
			"first_author",
			"co_first_author",
			"corresponding",
			"co_corresponding",
			"middle_author",
			"last_author"
		]);
		const ROLE_OPTION_LABEL = Object.freeze({
			first_author: "一作",
			co_first_author: "共同一作",
			corresponding: "通讯作者",
			co_corresponding: "共同通讯作者",
			middle_author: "中间作者",
			last_author: "末位作者"
		});
		const EDITABLE_FIELDS = Object.freeze([
			{ field: "notes", label: "笔记", kind: "text" },
			{ field: "topics", label: "主题", kind: "list" },
			{ field: "keywords", label: "关键词", kind: "list" },
			{ field: "aliases", label: "别名", kind: "list" }
		]);

		async function postJson(path, payload) {
			const response = await fetch(API_PREFIX + path, {
				method: "POST",
				headers: { "content-type": "application/json", accept: "application/json" },
				cache: "no-store",
				body: JSON.stringify(payload)
			});
			const text = await response.text();
			let body = null;
			try {
				body = text.length > 0 ? JSON.parse(text) : null;
			} catch {
				body = null;
			}
			if (!response.ok || (body !== null && body.ok === false)) {
				const info = body && body.error && typeof body.error === "object" ? body.error : {};
				const error = new Error(typeof info.message === "string" ? info.message : "HTTP " + response.status);
				error.status = response.status;
				error.code = typeof info.code === "string" ? info.code : "write_failed";
				error.currentSha256 = typeof info.currentSha256 === "string" ? info.currentSha256 : null;
				error.currentValue = info.currentValue;
				/* #3：429 的 retry_after_ms 要能显示成「约 N 秒后可再试」，否则用户只看到一句失败。 */
				error.retryAfterMs = typeof info.retry_after_ms === "number" && Number.isFinite(info.retry_after_ms) ? info.retry_after_ms : null;
				throw error;
			}
			return body;
		}

		function fetchRecord(relPath) {
			return fetchJson("/record?path=" + encodeURIComponent(relPath));
		}

		function fetchTracking() {
			return fetchJson("/tracking");
		}

		/* Q-G8：只读提案摘要（GET /proposals，只读，不写盘） */
		function fetchProposals(scope, limit) {
			return fetchJson(proposalsQuery(scope, limit));
		}

		function fetchView() {
			return fetchJson("/view");
		}

		function writeErrorModel(error) {
			return {
				status: error && typeof error.status === "number" ? error.status : 0,
				code: error && typeof error.code === "string" ? error.code : "write_failed",
				message: error && typeof error.message === "string" ? error.message : "写入失败",
				currentSha256: error && typeof error.currentSha256 === "string" ? error.currentSha256 : null,
				currentValue: error ? error.currentValue : undefined
			};
		}

		function listToDraft(value) {
			return Array.isArray(value) ? value.join(", ") : "";
		}

		function draftToList(text) {
			return String(text === null || text === undefined ? "" : text)
				.split(/[,\n]/)
				.map((entry) => entry.trim())
				.filter((entry) => entry.length > 0);
		}

		function roleRowsFromFm(fm) {
			const list = fm && Array.isArray(fm.authors_resolved) ? fm.authors_resolved : [];
			const rows = [];
			for (const item of list) {
				if (item === null || typeof item !== "object") continue;
				const author = typeof item.author === "string" ? item.author : null;
				if (author === null) continue;
				rows.push({ author, role: typeof item.role === "string" ? item.role : "middle_author" });
			}
			return rows;
		}

		function shortAuthorId(author) {
			const text = String(author);
			return text.startsWith("author:") ? text.slice("author:".length) : text;
		}

		function roleLabel(role) {
			return ROLE_OPTION_LABEL[role] ?? role;
		}

		function useToast() {
			const [toast, setToast] = React.useState(null);
			const timerRef = React.useRef(null);
			const clear = React.useCallback(() => {
				if (timerRef.current !== null) {
					clearTimeout(timerRef.current);
					timerRef.current = null;
				}
				setToast(null);
			}, []);
			const show = React.useCallback((text, tone) => {
				if (timerRef.current !== null) clearTimeout(timerRef.current);
				setToast({ text: String(text), tone: tone === undefined ? "ok" : tone });
				timerRef.current = setTimeout(() => {
					timerRef.current = null;
					setToast(null);
				}, TOAST_MS);
			}, []);
			React.useEffect(() => () => {
				if (timerRef.current !== null) clearTimeout(timerRef.current);
			}, []);
			return { toast, show, clear };
		}

		function ToastBar(props) {
			const toast = props.toast;
			if (toast === null || toast === undefined) return null;
			return h("div", { className: "sgg-toast", "data-tone": toast.tone, role: "status" },
				h("span", { className: "sgg-toastText" }, toast.text),
				typeof props.onClose === "function"
					? h("button", { type: "button", className: "sgg-toastClose", onClick: props.onClose, "aria-label": "关闭提示" }, "×")
					: null
			);
		}

		function ConflictDialog(props) {
			const conflict = props.conflict;
			if (conflict === null || conflict === undefined) return null;
			const fmt = (value) => (typeof value === "string" ? value : JSON.stringify(value));
			return h("div", { className: "sgg-conflict", role: "alertdialog" },
				h("div", { className: "sgg-conflictTitle" }, "「" + conflict.label + "」已被别处改过（409 stale_record）"),
				h("div", { className: "sgg-conflictRow" },
					h("span", { className: "sgg-conflictKey" }, "你的值"),
					h("code", { className: "sgg-code" }, fmt(conflict.mine))
				),
				h("div", { className: "sgg-conflictRow" },
					h("span", { className: "sgg-conflictKey" }, "磁盘现值"),
					h("code", { className: "sgg-code" }, fmt(conflict.disk))
				),
				h("div", { className: "sgg-conflictHint" }, "没有写入任何内容。重新读取后再改，或直接采用磁盘现值。"),
				h("div", { className: "sgg-conflictActions" },
					h("button", { type: "button", className: "sgg-button", onClick: props.onReload }, "重新读取磁盘值"),
					h("button", { type: "button", className: "sgg-button", onClick: props.onAdoptDisk }, "用磁盘值重试")
				)
			);
		}

		function RoleEditor(props) {
			const rows = props.rows;
			if (rows.length === 0) {
				return h("div", { className: "sgg-emptyHint" }, "这条记录还没有 authors_resolved，先跑一次 sync 再改角色。");
			}
			return h("div", { className: "sgg-roleList" },
				rows.map((row) => h("div", { className: "sgg-roleRow", key: "role-" + row.author },
					h("span", { className: "sgg-roleId", title: row.author }, shortAuthorId(row.author)),
					h("select", {
						className: "sgg-select",
						value: row.role,
						disabled: props.busy === true,
						onChange: (event) => props.onPick(row.author, event.target.value)
					}, ROLE_OPTIONS.map((role) => h("option", { key: role, value: role }, roleLabel(role))))
				))
			);
		}

		function RecordEditor(props) {
			const node = props.node;
			const rel = nodeRecordPath(node);
			const toast = useToast();
			const [state, setState] = React.useState({ loading: rel !== null, error: null, sha: null, fm: null, drafts: {}, busy: false, conflict: null });

			const load = React.useCallback(async () => {
				if (rel === null) return;
				try {
					const record = await fetchRecord(rel);
					const fm = record && record.frontmatter !== undefined && record.frontmatter !== null ? record.frontmatter : {};
					const drafts = {};
					for (const entry of EDITABLE_FIELDS) {
						drafts[entry.field] = entry.kind === "list" ? listToDraft(fm[entry.field]) : (typeof fm[entry.field] === "string" ? fm[entry.field] : "");
					}
					setState({ loading: false, error: null, sha: record.sha256, fm, drafts, busy: false, conflict: null });
				} catch (error) {
					setState((prev) => ({ ...prev, loading: false, error: error && error.message ? error.message : String(error) }));
				}
			}, [rel]);

			React.useEffect(() => { load(); }, [load]);

			const submit = async (field, label, value) => {
				if (state.sha === null || state.busy === true) return;
				setState((prev) => ({ ...prev, busy: true }));
				try {
					const result = await postJson("/record", {
						path: rel,
						field,
						value,
						ifMatchSha256: state.sha,
						actor: WRITE_ACTOR
					});
					setState((prev) => ({ ...prev, busy: false, conflict: null }));
					toast.show("已保存「" + label + "」" + (result && result.unchanged === true ? "（没有变化）" : "，派生层已重算"), "ok");
					await load();
					if (typeof props.onSaved === "function") props.onSaved();
				} catch (error) {
					const model = writeErrorModel(error);
					if (model.status === 409) {
						setState((prev) => ({ ...prev, busy: false, conflict: { field, label, mine: value, disk: model.currentValue } }));
						return;
					}
					setState((prev) => ({ ...prev, busy: false }));
					toast.show("保存失败：" + model.message + "（" + model.code + "）", "error");
				}
			};

			const setDraft = (field, text) => {
				setState((prev) => ({ ...prev, drafts: { ...prev.drafts, [field]: text } }));
			};

			if (rel === null) {
				return h("div", { className: "sgg-notice", "data-tone": "warn" }, "这个节点没有 source_md，不能编辑记录。");
			}

			const children = [
				h("div", { className: "sgg-sectionTitle", key: "ed-title" }, "字段编辑（CAS 写回 records）"),
				state.loading === true ? h("div", { className: "sgg-emptyHint", key: "ed-loading" }, "读取记录…") : null,
				state.error === null ? null : h("div", { className: "sgg-notice", "data-tone": "error", key: "ed-error" }, "读取失败：" + state.error)
			];

			if (state.error === null && state.loading === false) {
				for (const entry of EDITABLE_FIELDS) {
					const key = "field-" + entry.field;
					const draft = state.drafts[entry.field] ?? "";
					children.push(h("div", { className: "sgg-editRow", key },
						h("div", { className: "sgg-editLabel" }, entry.label),
						entry.kind === "list"
							? h("input", {
								className: "sgg-input",
								type: "text",
								value: draft,
								placeholder: "逗号分隔",
								disabled: state.busy === true,
								onChange: (event) => setDraft(entry.field, event.target.value)
							})
							: h("textarea", {
								className: "sgg-textarea",
								rows: 2,
								value: draft,
								disabled: state.busy === true,
								onChange: (event) => setDraft(entry.field, event.target.value)
							}),
						h("button", {
							type: "button",
							className: "sgg-button",
							disabled: state.busy === true,
							onClick: () => submit(entry.field, entry.label, entry.kind === "list" ? draftToList(draft) : draft)
						}, state.busy === true ? "保存中…" : "保存")
					));
				}
				if (node !== null && node !== undefined && node.type === "paper") {
					children.push(h("div", { className: "sgg-sectionTitle", key: "role-title" }, "作者角色（逐人保存，等价证据字段）"));
					children.push(h(RoleEditor, {
						key: "role-editor",
						rows: roleRowsFromFm(state.fm),
						busy: state.busy,
						onPick: (author, role) => submit("authors_resolved." + author + ".role", "角色 " + shortAuthorId(author), role)
					}));
				}
			}

			children.push(h(ConflictDialog, {
				key: "ed-conflict",
				conflict: state.conflict,
				onReload: () => { setState((prev) => ({ ...prev, conflict: null })); load(); },
				onAdoptDisk: () => {
					const conflict = state.conflict;
					setState((prev) => {
						const drafts = { ...prev.drafts, [conflict.field]: typeof conflict.disk === "string" ? conflict.disk : listToDraft(conflict.disk) };
						return { ...prev, drafts, conflict: null };
					});
					toast.show("已采用磁盘现值，未写入任何内容", "warn");
					load();
				}
			}));
			children.push(h(ToastBar, { key: "ed-toast", toast: toast.toast, onClose: toast.clear }));

			return h("div", { className: "sgg-editor" }, children);
		}

		function TrackingToggle(props) {
			const node = props.node;
			const nodeId = node !== null && node !== undefined && typeof node.id === "string" ? node.id : null;
			const toast = useToast();
			// initialState 是给离线自检注入「已读到追踪表」起点的可选入口；运行时调用方不传，行为不变。
			const [state, setState] = React.useState(() => (props.initialState !== undefined && props.initialState !== null
				? props.initialState
				: { loading: true, error: null, sha: null, entry: null, busy: false }));
			const load = React.useCallback(async () => {
				if (nodeId === null) return;
				try {
					const payload = await fetchTracking();
					const entries = payload && Array.isArray(payload.entries) ? payload.entries : [];
					const entry = entries.find((item) => item && item.node_id === nodeId) ?? null;
					setState({ loading: false, error: null, sha: payload ? payload.sha256 : null, entry, busy: false });
				} catch (error) {
					setState((prev) => ({ ...prev, loading: false, error: error && error.message ? error.message : String(error) }));
				}
			}, [nodeId]);
			React.useEffect(() => { load(); }, [load]);
			if (nodeId === null) return null;
			const entry = state.entry;
			const enabled = entry !== null && entry.enabled === true;
			const nextDue = entry !== null && typeof entry.next_due === "string" ? entry.next_due : null;
			return h("div", { className: "sgg-tracking" },
				h("div", { className: "sgg-trackingHead" },
					h("span", { className: "sgg-trackingState", "data-on": enabled ? "1" : "0" }, enabled ? "追踪已开" : "追踪已关"),
					h("span", { className: "sgg-trackingMeta" }, nextDue === null ? "下次刷新：未安排" : "下次刷新：" + nextDue)
				),
				h("div", { className: "sgg-trackingActions" },
					h("button", {
						type: "button",
						className: "sgg-button",
						disabled: state.busy === true || state.sha === null,
						onClick: async () => {
							if (state.sha === null || state.busy === true) return;
							setState((prev) => ({ ...prev, busy: true }));
							try {
								const result = await postJson("/tracking", {
									nodeId,
									enabled: !enabled,
									ifMatchSha256: state.sha,
									actor: WRITE_ACTOR
								});
								toast.show((enabled ? "已停止追踪" : "已开始追踪") + (result && result.unchanged === true ? "（没有变化）" : ""), "ok");
								setState((prev) => ({ ...prev, busy: false }));
								await load();
								if (typeof props.onSaved === "function") props.onSaved();
							} catch (error) {
								const model = writeErrorModel(error);
								setState((prev) => ({ ...prev, busy: false }));
								toast.show("追踪开关失败：" + model.message + "（" + model.code + "）", "error");
								load();
							}
						}
					}, state.busy === true ? "提交中…" : (enabled ? "停止追踪" : "开始追踪")),
					state.loading === true ? h("span", { className: "sgg-trackingMeta" }, "读取追踪表…") : null,
					state.error === null ? null : h("span", { className: "sgg-trackingMeta", "data-tone": "error" }, "追踪表读取失败：" + state.error)
				),
				h(ToastBar, { toast: toast.toast, onClose: toast.clear })
			);
		}

		/**
		 * 视图状态（GET/POST /view）：中心 / 层级 / 缩放 / pins / 画布高 / 分隔比例。
		 * C3-1：右栏整图与主面板会同时挂载 —— 两边都写 view.json 只会互相覆盖（还会打出 CAS 409）。
		 * 所以只有一个「主实例」读写它（options.enabled !== false）；右栏 tab 传 enabled:false，
		 * 它的视图语义来自同一个 graphStore，看到的仍是同一份状态。
		 */
		function useViewState(options) {
			const opts = options === null || options === undefined ? {} : options;
			const enabled = opts.enabled !== false;
			const [restored, setRestored] = React.useState(null);
			const [loaded, setLoaded] = React.useState(false);
			/* ：保存状态要能被界面看到（旧实现失败只 console.warn，用户以为存上了）。 */
			const [status, setStatus] = React.useState({ savedAt: null, error: null });
			const timerRef = React.useRef(null);
			const latestRef = React.useRef(null);
			React.useEffect(() => {
				if (enabled !== true) {
					/* 非主实例：不读 view.json（共享 store 里已有主实例恢复出来的值）。 */
					setLoaded(true);
					return undefined;
				}
				let alive = true;
				fetchView()
					.then((payload) => {
						if (!alive) return;
						setRestored(payload && payload.state !== undefined && payload.state !== null ? payload.state : null);
						setLoaded(true);
					})
					.catch((error) => {
						if (!alive) return;
						console.warn("[scholar-graph] view restore failed:", error && error.message ? error.message : error);
						setLoaded(true);
					});
				return () => { alive = false; };
			}, [enabled]);
			const save = React.useCallback((next) => {
				if (enabled !== true) return;
				latestRef.current = next;
				if (timerRef.current !== null) clearTimeout(timerRef.current);
				timerRef.current = setTimeout(() => {
					timerRef.current = null;
					const payload = Object.assign({ actor: WRITE_ACTOR }, latestRef.current === null ? {} : latestRef.current);
					postJson("/view", payload)
						.then(() => { setStatus({ savedAt: Date.now(), error: null }); })
						.catch((error) => {
							const message = error && error.message ? error.message : String(error);
							console.warn("[scholar-graph] view save failed:", message);
							setStatus({ savedAt: Date.now(), error: message });
						});
				}, VIEW_SAVE_DEBOUNCE_MS);
			}, [enabled]);
			React.useEffect(() => () => {
				if (timerRef.current !== null) clearTimeout(timerRef.current);
			}, []);
			return { restored, loaded, save, status };
		}

		/* ===================== ：作者右栏「单位沿革」+「常合作作者」 ===================== */
		/*
		 * 真源是 records/authors/<slug>.md 的 frontmatter（affiliation_history /
		 * frequent_collaborators）。sg_sync 不把这两个字段投影进 data/graph.json，
		 * 所以右栏走宿主已有的 GET /record?path=…（buildRecord → sg_edit.py read --json，
		 * 返回已解析的 frontmatter），不新增宿主路由、不改 lib/index.js。
		 */
		const AFFILIATION_EMPTY = "暂无带来源的沿革记录";
		const COLLAB_EMPTY = "暂无共同署名记录";
		const CURRENT_EMPTY = "记录未标记 is_current: true 的任职（不臆造当前单位）";
		const LATEST_PUB_EMPTY = "记录中没有带论文署名来源（pub_affiliation）的单位";
		const NO_RECORD_HINT = "该节点没有记录文件，无法读取沿革与合作者";
		const COLLAB_FOLD_LIMIT = 6;
		const AFFILIATION_SOURCE_LABEL = Object.freeze({
			orcid_employment: "ORCID 任职",
			orcid_education: "ORCID 学历",
			pub_affiliation: "论文署名",
			official_page: "官方主页"
		});
		const AFFILIATION_STATUS_LABEL = Object.freeze({
			verified: "已交叉验证",
			single_source: "单一来源",
			unverified: "未验证",
			conflicting: "来源冲突"
		});

		function asRecordList(value) {
			return Array.isArray(value) ? value.filter((entry) => isPlainObject(entry)) : [];
		}

		/** 年份区间文案：同年 → 2015；跨年 → 2010–2015；只有起 → 2010 起；只有止 → 至 2015；都无 → 年份未知。 */
		function yearSpanText(startYear, endYear) {
			if (startYear !== null && endYear !== null) return startYear === endYear ? String(startYear) : String(startYear) + "–" + String(endYear);
			if (startYear !== null) return String(startYear) + " 起";
			if (endYear !== null) return "至 " + String(endYear);
			return "年份未知";
		}

		/*
		 * affiliation_history 一条 → 视图行。sortYear 只认 start_year / end_year（机构自身年份）；
		 * evidence_year 是「证据年份」，不能拿它冒充任职年份 ⇒ 只进 evidenceText，
		 * 该行按「年份未知」排到最后并标 sgg-yearUnknown。
		 */
		function affiliationEntryModel(raw, index) {
			const institution = asText(raw.institution);
			const department = asText(raw.department);
			const role = asText(raw.role);
			const startYear = asYear(raw.start_year);
			const endYear = asYear(raw.end_year);
			const evidenceYear = asYear(raw.evidence_year);
			const source = asText(raw.source);
			const status = asText(raw.verified_status);
			const sortYear = startYear !== null ? startYear : endYear;
			return {
				index,
				institution: institution !== null ? institution : department,
				department: institution !== null ? department : null,
				role,
				startYear,
				endYear,
				evidenceYear,
				isCurrent: raw.is_current === true,
				source: source !== null ? source : "unknown",
				sourceLabel: (source !== null && AFFILIATION_SOURCE_LABEL[source]) || "来源未知",
				status: status !== null ? status : "unverified",
				statusLabel: (status !== null && AFFILIATION_STATUS_LABEL[status]) || "未验证",
				conflicting: status === "conflicting",
				corroboratedBy: asText(raw.corroborated_by),
				sortYear,
				yearUnknown: sortYear === null,
				spanText: yearSpanText(startYear, endYear),
				evidenceText: evidenceYear !== null ? "证据年份 " + String(evidenceYear) : null
			};
		}

		/** #7：时间序（新 → 旧，最近的一段在最上面）；未知年份一律置后（标「年份未知」）；同年按 institution 字典序，保证顺序确定。 */
		function affiliationTimeline(list) {
			const rows = [];
			const raws = asRecordList(list);
			for (let index = 0; index < raws.length; index += 1) {
				const model = affiliationEntryModel(raws[index], index);
				if (model.institution === null) continue;
				rows.push(model);
			}
			rows.sort((left, right) => {
				if (left.sortYear === null && right.sortYear === null) return left.institution.localeCompare(right.institution);
				if (left.sortYear === null) return 1;
				if (right.sortYear === null) return -1;
				/* #7：#2 用户要求改成「从新到旧」—— 最近的一段排最上面；无年份的仍被上面两支压在最后。 */
				if (left.sortYear !== right.sortYear) return right.sortYear - left.sortYear;
				const leftStart = left.startYear === null ? -1 : left.startYear;
				const rightStart = right.startYear === null ? -1 : right.startYear;
				if (leftStart !== rightStart) return rightStart - leftStart;
				return left.institution.localeCompare(right.institution);
			});
			return rows;
		}

		/**
		 * 三块互斥分区：当前任职（is_current）／最近论文署名（pub_affiliation 的最新一条）／其余沿革。
		 * 同一行不会既进「当前任职」又进「最近论文署名」；两者绝不合并成一行。
		 */
		function affiliationSections(rows) {
			const list = Array.isArray(rows) ? rows : [];
			const current = list.filter((row) => row.isCurrent === true);
			const used = new Set(current.map((row) => row.index));
			let latestPub = null;
			let latestYear = null;
			for (const row of list) {
				if (row.source !== "pub_affiliation" || used.has(row.index)) continue;
				const year = row.endYear !== null ? row.endYear : (row.startYear !== null ? row.startYear : -1);
				if (latestPub === null || year >= latestYear) { latestPub = row; latestYear = year; }
			}
			if (latestPub !== null) used.add(latestPub.index);
			return {
				current,
				latestPub: latestPub === null ? [] : [latestPub],
				rest: list.filter((row) => !used.has(row.index))
			};
		}

		/** frequent_collaborators 一条 → 视图行；author_id 在图内且节点真的存在才可点。 */
		function collaboratorEntryModel(raw, nodeIndex) {
			const name = asText(raw.name);
			if (name === null) return null;
			const authorId = asText(raw.author_id);
			const sharedPapers = asNumber(raw.shared_papers);
			const firstYear = asYear(raw.first_year);
			const lastYear = asYear(raw.last_year);
			const inGraph = authorId !== null && nodeIndex instanceof Map ? nodeIndex.has(authorId) : false;
			return {
				name,
				label: displayName(name) === null ? name : displayName(name),
				orcid: asText(raw.orcid),
				authorId,
				sharedPapers: sharedPapers === null ? null : Math.trunc(sharedPapers),
				firstYear,
				lastYear,
				yearText: yearSpanText(firstYear, lastYear),
				inGraph,
				clickable: inGraph,
				sourceUrl: asText(raw.source_url)
			};
		}

		/** 共同署名数降序（真实值不截断）；缺失数排最后；并列按显示名，保证稳定。 */
		function collaboratorsModel(list, nodeIndex) {
			const rows = [];
			for (const raw of asRecordList(list)) {
				const model = collaboratorEntryModel(raw, nodeIndex);
				if (model !== null) rows.push(model);
			}
			rows.sort((left, right) => {
				const a = left.sharedPapers === null ? -1 : left.sharedPapers;
				const b = right.sharedPapers === null ? -1 : right.sharedPapers;
				if (a !== b) return b - a;
				return left.label.localeCompare(right.label);
			});
			return rows;
		}

		/** >limit 条默认折叠：给出该显示的条数与被藏起来的条数。 */
		function foldRows(rows, expanded, limit) {
			const list = Array.isArray(rows) ? rows : [];
			const cap = typeof limit === "number" && limit > 0 ? limit : COLLAB_FOLD_LIMIT;
			if (list.length <= cap) return { shown: list, hiddenCount: 0, canExpand: false, total: list.length, expanded: false };
			if (expanded === true) return { shown: list, hiddenCount: 0, canExpand: true, total: list.length, expanded: true };
			return { shown: list.slice(0, cap), hiddenCount: list.length - cap, canExpand: true, total: list.length, expanded: false };
		}

		/** frontmatter → 两区完整视图模型（纯函数；自检直接喂数据）。 */
		function authorProfileModel(frontmatter, nodeIndex) {
			const fm = isPlainObject(frontmatter) ? frontmatter : {};
			const timeline = affiliationTimeline(fm.affiliation_history);
			const sections = affiliationSections(timeline);
			const collaborators = collaboratorsModel(fm.frequent_collaborators, nodeIndex);
			return {
				timeline,
				current: sections.current,
				latestPub: sections.latestPub,
				rest: sections.rest,
				collaborators,
				affiliationEmpty: timeline.length === 0,
				collaborationEmpty: collaborators.length === 0,
				foldLimit: COLLAB_FOLD_LIMIT
			};
		}

		/* 三个视图零件都是**普通函数**（不是组件）：不占组件层、不引 hook，
		 * 这样自检能直接看渲染树，而不是只看到 <AffiliationRow /> 占位。 */
		function affiliationRowNode(item) {
			const meta = [];
			if (item.role !== null) meta.push(item.role);
			meta.push(item.spanText);
			return h("div", {
				key: "affil-" + item.index,
				className: "sgg-affilRow",
				"data-status": item.status,
				"data-conflicting": item.conflicting ? "1" : "0",
				"data-year-known": item.yearUnknown ? "0" : "1",
				"data-current": item.isCurrent ? "1" : "0"
			},
				h("div", { className: "sgg-affilHead" },
					h("span", { className: "sgg-affilInstitution" }, item.institution),
					item.department === null ? null : h("span", { className: "sgg-affilDept" }, item.department)
				),
				h("div", { className: "sgg-affilMeta" }, meta.join(" · ")),
				h("div", { className: "sgg-affilBadges" },
					h("span", { className: "sgg-pill", "data-source": item.source }, item.sourceLabel),
					h("span", { className: "sgg-pill", "data-verified": item.status }, item.statusLabel),
					item.corroboratedBy === null ? null : h("span", { className: "sgg-pill", "data-corroborated": "1" }, "印证 " + item.corroboratedBy)
				),
				item.conflicting ? h("div", { className: "sgg-conflictLine" }, "来源冲突：多条来源给出不同结果 —— 两条都保留，未合并、未隐藏") : null,
				item.evidenceText === null ? null : h("div", { className: "sgg-affilMeta", "data-evidence": "1" }, item.evidenceText)
			);
		}

		function affiliationGroupNode(opts) {
			const rows = Array.isArray(opts.rows) ? opts.rows : [];
			return h("div", { className: "sgg-affilGroup", "data-group": opts.group },
				h("div", { className: "sgg-affilGroupTitle" }, opts.title),
				rows.length === 0
					? h("div", { className: "sgg-emptyHint", "data-empty": opts.group }, opts.emptyText)
					: (typeof opts.onToggle === "function"
						? foldBlockNode({ rows, expanded: opts.expanded, limit: opts.limit, emptyKey: opts.group, emptyText: opts.emptyText, onToggle: opts.onToggle, renderRow: affiliationRowNode })
						: h("div", { className: "sgg-affilList" }, rows.map(affiliationRowNode)))
			);
		}

		function collaboratorRowNode(row, onPickCenter) {
			const clickable = row.clickable === true;
			const onClick = clickable && typeof onPickCenter === "function" ? () => onPickCenter(row.authorId) : undefined;
			return h("div", {
				key: "collab-" + row.name,
				className: "sgg-collabRow",
				"data-clickable": clickable ? "1" : "0",
				"data-in-graph": row.inGraph ? "1" : "0",
				role: clickable ? "button" : undefined,
				tabIndex: clickable ? 0 : undefined,
				onClick
			},
				h("span", { className: "sgg-collabName" }, row.label),
				h("span", { className: "sgg-collabPapers" }, "共同 " + fmtUnknown(row.sharedPapers) + " 篇"),
				h("span", { className: "sgg-collabYears" }, row.yearText),
				clickable ? null : h("span", { className: "sgg-collabOffGraph" }, "不在当前图中")
			);
		}

		/** 通用折叠块：>limit 条默认收起，按钮文案「展开全部 N 条」。 */
		function foldBlockNode(opts) {
			const rows = Array.isArray(opts.rows) ? opts.rows : [];
			const fold = foldRows(rows, opts.expanded === true, opts.limit);
			if (fold.total === 0) return h("div", { className: "sgg-emptyHint", "data-empty": opts.emptyKey }, opts.emptyText);
			return h("div", { className: "sgg-foldList", "data-expanded": opts.expanded === true ? "1" : "0", "data-folded": fold.canExpand && opts.expanded !== true ? "1" : "0" },
				fold.shown.map(opts.renderRow),
				fold.canExpand
					? h("button", {
						type: "button",
						className: "sgg-button sgg-foldToggle",
						"data-fold-toggle": opts.emptyKey,
						"aria-expanded": opts.expanded === true ? "true" : "false",
						onClick: opts.onToggle
					}, opts.expanded === true ? "收起（共 " + String(fold.total) + " 条）" : "展开全部 " + String(fold.total) + " 条")
					: null,
				fold.hiddenCount > 0 ? h("div", { className: "sgg-foldNote" }, "已折叠 " + String(fold.hiddenCount) + " 条") : null
			);
		}

		/** 两区主体：单位沿革三块分区 + 常合作作者（折叠）。取数在 AuthorProfileSection。 */
		function AuthorProfileBlocks(props) {
			const profile = props.profile;
			const [affExpanded, setAffExpanded] = React.useState(false);
			const [collabExpanded, setCollabExpanded] = React.useState(false);
			if (profile === null || profile === undefined) return null;
			return h("div", {
				className: "sgg-authorProfile",
				"data-affiliation-empty": profile.affiliationEmpty ? "1" : "0",
				"data-collab-empty": profile.collaborationEmpty ? "1" : "0"
			},
				h("div", { className: "sgg-profileBlock", "data-block": "affiliation" },
					h("div", { className: "sgg-sectionTitle" }, "单位沿革（旧 → 新）"),
					profile.affiliationEmpty
						? h("div", { className: "sgg-emptyHint", "data-empty": "affiliation" }, AFFILIATION_EMPTY)
						: h(React.Fragment, null,
							affiliationGroupNode({ group: "current", title: "当前任职", rows: profile.current, emptyText: CURRENT_EMPTY }),
							affiliationGroupNode({ group: "latest-pub", title: "最近论文署名", rows: profile.latestPub, emptyText: LATEST_PUB_EMPTY }),
							affiliationGroupNode({ group: "timeline", title: "其余沿革", rows: profile.rest, emptyText: "没有更早的沿革记录", expanded: affExpanded, limit: profile.foldLimit, onToggle: () => setAffExpanded(!affExpanded) })
						),
				),
				h("div", { className: "sgg-profileBlock", "data-block": "collaborators" },
					h("div", { className: "sgg-sectionTitle" }, "常合作作者"),
					foldBlockNode({
						rows: profile.collaborators,
						expanded: collabExpanded,
						limit: profile.foldLimit,
						emptyKey: "collaborators",
						emptyText: COLLAB_EMPTY,
						onToggle: () => setCollabExpanded(!collabExpanded),
						renderRow: (row) => collaboratorRowNode(row, props.onPickCenter)
					})
				)
			);
		}

		/** 取数壳：作者节点才出现；直读 /record 的 frontmatter（宿主已解析），失败就如实报错。 */
		function AuthorProfileSection(props) {
			const node = props.node;
			const rel = nodeRecordPath(node);
			const [state, setState] = React.useState({ status: "idle", error: null, frontmatter: null });
			const load = React.useCallback(async () => {
				if (rel === null) return;
				const guard = recordPathGuard(rel);
				if (guard.ok !== true) {
					setState({ status: "error", error: guard.message, frontmatter: null });
					return;
				}
				setState({ status: "loading", error: null, frontmatter: null });
				try {
					const payload = await fetchRecord(guard.path);
					const frontmatter = isPlainObject(payload) && isPlainObject(payload.frontmatter) ? payload.frontmatter : null;
					if (frontmatter === null) throw new Error("宿主返回的记录没有 frontmatter 对象");
					setState({ status: "ready", error: null, frontmatter });
				} catch (error) {
					setState({ status: "error", error: error && error.message ? error.message : String(error), frontmatter: null });
				}
			}, [rel]);
			React.useEffect(() => { load(); }, [load]);
			if (node === null || node === undefined || node.type !== "author") return null;
			if (rel === null) {
				return h("div", { className: "sgg-authorProfile", "data-status": "no-record" },
					h("div", { className: "sgg-emptyHint" }, NO_RECORD_HINT)
				);
			}
			if (state.status === "error") {
				return h("div", { className: "sgg-authorProfile", "data-status": "error" },
					h("div", { className: "sgg-notice", "data-tone": "warn" }, "沿革/合作者读取失败：" + (state.error === null ? "未知错误" : state.error))
				);
			}
			if (state.status !== "ready") {
				return h("div", { className: "sgg-authorProfile", "data-status": "loading" },
					h("div", { className: "sgg-emptyHint" }, "读取作者记录中的沿革与合作者…")
				);
			}
			return h(AuthorProfileBlocks, { profile: authorProfileModel(state.frontmatter, props.nodeIndex), onPickCenter: props.onPickCenter });
		}

		function NodeDetail(props) {
			const node = props.node;
			const edgeRows = props.edgeRows;
			const paperId = paperIdOf(node);
			const kbState = useKbStatus(paperId);
			if (node === null || node === undefined) {
				return h("div", { className: "sgg-detail" },
					h("div", { className: "sgg-detailTitle" }, "节点详情"),
					h("div", { className: "sgg-emptyHint" }, "点一个节点，这里显示它的核心字段、缺失项与入射边的类型/分数/证据。")
				);
			}
			const rows = detailRowsForNode(node);
			/* C2-7：未入库 / 无 PDF 的论文节点，在「入库信息」上方先给公开渠道信息（条件由 kb 真实状态推导）。 */
			const publicInfo = publicChannelModel({ node, kb: kbState });
			return h("div", { className: "sgg-detail" },
				h("div", { className: "sgg-detailTitle" }, (TYPE_LABEL[node.type] ?? node.type) + " · " + node.label),
				node.journalMatch && node.journalMatch.hit
					? h("div", { className: "sgg-notice" }, "呼吸环命中：" + node.journalMatch.journal.journal_name + "（" + (MATCH_REASON_LABEL[node.journalMatch.reason] ?? node.journalMatch.reason) + "）")
					: null,
				h("div", { className: "sgg-detailTable" },
					rows.map((row) => h(React.Fragment, { key: "row-" + row.label },
						h("div", { className: "sgg-detailKey" }, row.label),
						h("div", { className: "sgg-detailValue", "data-unknown": row.value === "未知" ? "1" : "0" }, row.value)
					))
				),
				node.type === "author"
					? h(AuthorProfileSection, {
						key: "author-profile",
						node,
						nodeIndex: props.nodeIndex,
						onPickCenter: props.onPickCenter
					})
					: null,
				publicInfo === null ? null : h(PublicChannelSection, { key: "public-channel", model: publicInfo }),
				node.type !== "paper"
					? h("div", { className: "sgg-emptyHint", key: "kb-not-paper" }, "该节点不是论文节点：没有入库状态，也没有可打开的记录或产物。")
					: paperId === null
						? h("div", { className: "sgg-notice", "data-tone": "warn", key: "kb-bad-id" }, "论文节点 id 不能作为查询参数（宿主只接受 " + PAPER_ID_SOURCE + "），已跳过入库状态请求。")
						: h(KbStatusSection, { key: "kb-status", state: kbState, paperId, kbEntries: Array.isArray(node.kbEntries) ? node.kbEntries : null, openResource: props.openResource, sessionId: props.sessionId, onReload: kbState.reload }),
				/* PDF 走右栏「文件」方式打开（服务缺席 / 无 PDF / 越界 / 文件缺失都在这里置灰）。 */
				node.type !== "paper" || paperId === null
					? null
					: h(PdfSidebarButton, {
						key: "pdf-sidebar",
						model: pdfOpenModel({
							kbEntries: Array.isArray(node.kbEntries) ? node.kbEntries : null,
							kbRoot: kbState.data !== null && kbState.data !== undefined && typeof kbState.data.kb_root === "string" ? kbState.data.kb_root : null,
							status: kbState.data,
							hasService: betterSidebarMounted()
						})
					}),
				h(TrackingToggle, { key: "tracking", node, onSaved: props.onSaved }),
				h(RecordEditor, { key: "record-editor", node, onSaved: props.onSaved }),
				h(RecordBodyEditor, { key: "record-body-editor", node, onSaved: props.onSaved }),
				h("div", { className: "sgg-sectionTitle" }, "入射边（" + edgeRows.length + "）"),
				edgeRows.length === 0
					? h("div", { className: "sgg-emptyHint" }, "没有连接到该节点的边。")
					: h("div", { className: "sgg-edgeList" }, edgeRows.slice(0, DETAIL_EDGE_LIMIT).map((edge) => h("div", { key: "ed-" + edge.id, className: "sgg-edgeRow" },
						h("div", null, edge.type + " · " + edge.direction + " · " + edge.neighborLabel),
						h("div", { className: "sgg-edgeMeta" }, "分数 " + fmtUnknown(edge.score) + " · " + edgeGradeLabel(edge.grade) + " · " + fmtUnknown(edge.klass) + (edge.override ? " · 人工覆盖" : "")),
						h("div", { className: "sgg-edgeMeta" }, "证据 " + fmtUnknown(edge.evidence))
					)))
			);
		}

		function GraphSection(props) {
			const graph = props.graph;
			const view = emptyViewModel({ graph, loading: props.loading, graphError: props.graphError });
			if (view.kind !== "ready") {
				return h("div", { className: "sgg-emptyState" },
					h("div", { className: "sgg-emptyTitle" }, view.title),
					view.hint === null ? null : h("div", { className: "sgg-emptyHint" }, view.hint),
					view.retryable ? h("button", { type: "button", className: "sgg-button", disabled: props.loading, onClick: props.onRetry }, props.loading ? "读取中…" : "重试") : null
				);
			}
			// 视图状态（center/tier/hop/zoom/pins）必须先读回来再挂画布，
			// 否则 initialZoom/initialPins 会被「默认值先挂载」吃掉。
			if (props.viewStateLoaded === false) {
				return h("div", { className: "sgg-emptyHint" }, "恢复视图状态…");
			}
			return props.render();
		}


		function Filters(props) {
			const filters = props.filters;
			const counts = props.counts;
			const setFilters = props.setFilters;
			const centerId = asText(props.centerId);
			const edgeCounts = props.edgeCounts ?? null;
			const showAll = showAllModel(props.viewActive === true);
			const toggleType = (type) => {
				const has = filters.types.includes(type);
				const types = has ? filters.types.filter((entry) => entry !== type) : filters.types.concat(type);
				setFilters({ ...filters, types });
			};
			const coauthorBothOnly = filters.coauthorBothOnly !== false;
			return h("div", { className: "sgg-toolbar" },
				NODE_TYPES.map((type) => h("button", {
					key: "f-" + type,
					type: "button",
					className: "sgg-button",
					"aria-pressed": filters.types.includes(type) ? "true" : "false",
					onClick: () => toggleType(type)
				}, TYPE_LABEL[type])),
				h("button", {
					type: "button",
					className: "sgg-button",
					"aria-pressed": filters.highlightOnly ? "true" : "false",
					onClick: () => setFilters({ ...filters, highlightOnly: !filters.highlightOnly })
				}, "只看高亮期刊"),
				h("button", {
					type: "button",
					className: "sgg-button",
					"aria-pressed": filters.trackedOnly ? "true" : "false",
					onClick: () => setFilters({ ...filters, trackedOnly: !filters.trackedOnly })
				}, "只看已追踪"),
				h("button", {
					type: "button",
					className: "sgg-button",
					"aria-pressed": filters.connectedOnly === true ? "true" : "false",
					disabled: centerId === null,
					title: centerId === null ? "先在图上单击一个节点设为中心" : "隐藏与中心不连通的节点（孤立岛屿）",
					onClick: () => setFilters({ ...filters, connectedOnly: filters.connectedOnly !== true })
				}, "仅显示与中心连通"),
				h("button", {
					type: "button",
					className: "sgg-button",
					"aria-pressed": coauthorBothOnly ? "true" : "false",
					title: "合作边（COAUTHORED_WITH）只在两端都已追踪时画；论文/机构关系边始终画",
					onClick: () => setFilters({ ...filters, coauthorBothOnly: !coauthorBothOnly })
				}, "合作边仅两端追踪"),
				typeof props.onOpenTiers === "function"
					? h("button", { type: "button", className: "sgg-button", onClick: props.onOpenTiers, title: "单击「层级过滤」在此打开；也可双击节点或长按 1 秒" }, "层级过滤")
					: null,
				/* #11：「直接邻居」勾选升级成「邻居层级」下拉 —— 数值 hop 直接进 strengthMap/tierFilter，真的改可见集合。 */
				typeof props.onHop === "function"
					? h("label", { className: "sgg-hopField", title: "只显示中心节点 N 跳内的节点与其之间的边（1 = 直接邻居）" },
						h("span", { className: "sgg-subtitle" }, "邻居层级"),
						h("select", {
							className: "sgg-select sgg-hopSelect",
							"aria-label": "邻居层级（中心 N 跳内）",
							/* #5：未启用时停在「不限（全部）」空串上 —— 这样从 1 跳再选 1 跳也会触发变更。 */
							value: hopSelectValue({ hop: props.hop, hopActive: props.hopActive === true }),
							onChange: (event) => props.onHop(event.target.value)
						},
							h("option", { key: "hop-none", value: "" }, "不限（全部）"),
							HOP_OPTIONS.map((value) => h("option", { key: "hop-" + value, value: String(value) }, value === 1 ? "1 跳（直接邻居）" : value + " 跳")))
					)
					: null,
				typeof props.onShowAll === "function"
					? h("button", { type: "button", className: "sgg-button", "data-variant": showAll.pressed ? "primary" : "secondary", onClick: props.onShowAll, "aria-pressed": props.viewActive === true ? "true" : "false", title: showAll.hint }, showAll.label)
					: null,
				h("span", { className: "sgg-subtitle" },
					"显示 " + counts.nodes.shown + " / " + counts.nodes.total + " 节点 · 边 " + counts.edges.shown + " / " + counts.edges.total
					+ (edgeCounts !== null && edgeCounts.hidden.coauthor > 0 ? "（合作边隐藏 " + edgeCounts.hidden.coauthor + "）" : ""))
			);
		}

		/* ===================== 图内「添加节点」子页签 ===================== */

		/*
		 * 三条输入口径都对应宿主 B4 路由（本批不动 lib/index.js）：
		 *   单条    GET  /lookup?input=&kind=            → sg_lookup.py（查重 + 预览）
		 *   批量    POST /parse-list {name,text}         → 逐行分类（items + skipped）
		 *   文件    GET  /local-file?path=&mode=read     → 宿主侧绝对路径读文本（≤1MiB，仅 txt/csv/tsv/md/json）
		 *           WebUI 上传则走浏览器 FileReader（上传路径根本不经过宿主磁盘）
		 *   写图    POST /add-nodes {items,dryRun}       → dryRun 默认 true，只有显式 false 才落盘
		 */
		const LOOKUP_PATH = "/lookup";
		const PARSE_LIST_PATH = "/parse-list";
		const ADD_NODES_PATH = "/add-nodes";
		const LOCAL_FILE_PATH = "/local-file";
		/** 单条 / 批量的查重结果状态（表里逐行显示这一列）。 */
		const ADD_ROW_STATUS_TEXT = Object.freeze({
			checking: "检查中…",
			exists: "已在图",
			add: "可加入",
			unsupported: "不支持",
			failed: "检查失败",
			limit: "超上限（未查重）"
		});
		/** /add-nodes 逐条返回的状态（写入结果）。 */
		const ADD_RESULT_STATUS_TEXT = Object.freeze({
			planned: "可加入（干跑）",
			added: "已加入",
			skipped_exists: "已在图（未重复添加）",
			needs_orcid: "需要 ORCID",
			failed: "加入失败"
		});
		/** /parse-list 的 skipped.reason 必须是可读原因，不许静默丢行。 */
		const PARSE_SKIP_TEXT = Object.freeze({
			empty: "空行",
			too_long: "过长（超过单条上限）",
			unsupported_source: "不支持的来源（学术主页 / 需登录页）",
			duplicate: "重复行",
			limit: "超出本次条数上限"
		});
		const ADD_SINGLE_MAX = 400;
		const ADD_LIST_MAX_ITEMS = 20;

		function parseSkippedReason(reason) {
			const key = typeof reason === "string" ? reason : "";
			return Object.prototype.hasOwnProperty.call(PARSE_SKIP_TEXT, key) ? PARSE_SKIP_TEXT[key] : ("不支持：" + (key === "" ? "未知原因" : key));
		}

		function addRowKey(kind, input) {
			return String(kind ?? "auto") + "|" + String(input ?? "");
		}

		/** 一行查重结果：/lookup 的 data → 表格行（exists / add / unsupported 三态）。 */
		function addLookupRowModel(input, data) {
			const record = isPlainObject(data) ? data : {};
			const kind = record.kind === "author" || record.kind === "paper" ? record.kind : null;
			const nodeId = typeof record.node_id === "string" && record.node_id !== "" ? record.node_id : null;
			const recordPath = typeof record.record_path === "string" && record.record_path !== "" ? record.record_path : null;
			const base = { key: addRowKey(kind, input), input: String(input ?? ""), kind, nodeId, recordPath, checked: false };
			if (record.existing === true) {
				return Object.assign(base, {
					status: "exists",
					message: typeof record.matched_by === "string" && record.matched_by !== "" ? "已在图中（" + record.matched_by + " 命中）" : "已在图中"
				});
			}
			if (record.ambiguous === true) {
				const many = Array.isArray(record.candidates) ? record.candidates.length : 0;
				return Object.assign(base, {
					status: "unsupported",
					message: "同名作者 " + many + " 条，姓名不足以判定：先用 ORCID 指定"
				});
			}
			if (record.supported === false) {
				return Object.assign(base, { status: "unsupported", message: "不支持：" + (typeof record.reason === "string" ? record.reason : "来源不受支持") });
			}
			return Object.assign(base, { status: "add", checked: true, message: null });
		}

		/** /lookup 抛错（例如 422 unsupported_source）→ 仍是表格里的一行「不支持：<原因>」，不许静默失败。 */
		function addLookupErrorRowModel(input, error) {
			const message = error !== null && error !== undefined && typeof error.message === "string" ? error.message : String(error ?? "检查失败");
			const code = error !== null && error !== undefined && typeof error.code === "string" ? error.code : null;
			const unsupported = code === "unsupported_source" || message.indexOf("unsupported_source") >= 0 || message.indexOf("不支持") >= 0;
			return {
				key: addRowKey(null, input),
				input: String(input ?? ""),
				kind: null,
				nodeId: null,
				recordPath: null,
				checked: false,
				status: unsupported ? "unsupported" : "failed",
				message: unsupported ? "不支持：" + message : "检查失败：" + message
			};
		}

		/** /parse-list 的 payload → 初表：items 待查重（checking），skipped 直接标「不支持：<原因>」。 */
		function addRowsFromParseList(payload) {
			const data = isPlainObject(payload) ? payload : {};
			const items = Array.isArray(data.items) ? data.items : [];
			const skipped = Array.isArray(data.skipped) ? data.skipped : [];
			const rows = [];
			for (const item of items) {
				const kind = item !== null && typeof item === "object" && (item.kind === "author" || item.kind === "paper") ? item.kind : null;
				const identifier = item !== null && typeof item === "object" && typeof item.identifier === "string" ? item.identifier : "";
				if (identifier === "") continue;
				rows.push({ key: addRowKey(kind, identifier), input: identifier, kind, nodeId: null, recordPath: null, checked: false, status: "checking", message: null });
			}
			for (const entry of skipped) {
				const raw = entry !== null && typeof entry === "object" && typeof entry.raw === "string" ? entry.raw : "";
				const reason = entry !== null && typeof entry === "object" ? entry.reason : null;
				if (raw === "") continue;
				rows.push({
					key: addRowKey(null, raw),
					input: raw,
					kind: null,
					nodeId: null,
					recordPath: null,
					checked: false,
					status: "unsupported",
					message: parseSkippedReason(reason)
				});
			}
			return rows;
		}

		/** 「加入图谱」的提交计划：只有 add 行可勾选，没有可加项就禁用。 */
		function addPlanModel(rows) {
			const list = Array.isArray(rows) ? rows : [];
			const selectable = list.filter((row) => row.status === "add");
			const selected = selectable.filter((row) => row.checked === true);
			const items = selected.map((row) => ({ identifier: row.input, kind: row.kind === "paper" ? "paper" : "author" }));
			return {
				selectable: selectable.length,
				selected: selected.length,
				items,
				canSubmit: items.length > 0,
				hint: selectable.length === 0
					? "没有可加入的行：先在上面的输入框里检查 / 解析"
					: (items.length === 0 ? "勾选要加入的行（共 " + selectable.length + " 行可加）" : "将加入 " + items.length + " 个节点（先干跑，确认后再写入）")
			};
		}

		/** /add-nodes 的返回 → 逐条结果行 + 汇总；items 里的失败逐条保留原因，绝不整批当成功。 */
		function addRunModel(payload) {
			const data = isPlainObject(payload) ? payload : {};
			const rows = Array.isArray(data.items) ? data.items : [];
			const summary = isPlainObject(data.summary) ? data.summary : {};
			const mapped = rows.map((row) => {
				const status = row !== null && typeof row === "object" && typeof row.status === "string" ? row.status : "failed";
				return {
					input: row !== null && typeof row === "object" && typeof row.identifier === "string" ? row.identifier : "",
					kind: row !== null && typeof row === "object" ? row.kind : null,
					status,
					label: Object.prototype.hasOwnProperty.call(ADD_RESULT_STATUS_TEXT, status) ? ADD_RESULT_STATUS_TEXT[status] : status,
					nodeId: row !== null && typeof row === "object" && typeof row.node_id === "string" ? row.node_id : null,
					recordPath: row !== null && typeof row === "object" && typeof row.record_path === "string" ? row.record_path : null,
					detail: row !== null && typeof row === "object" && typeof row.detail === "string" ? row.detail : null
				};
			});
			return {
				dryRun: data.dry_run !== false,
				ok: data.ok === true,
				applied: data.applied === true,
				rows: mapped,
				summary: {
					requested: typeof summary.requested === "number" ? summary.requested : mapped.length,
					planned: typeof summary.planned === "number" ? summary.planned : 0,
					added: typeof summary.added === "number" ? summary.added : 0,
					skippedExists: typeof summary.skipped_exists === "number" ? summary.skipped_exists : 0,
					needsOrcid: typeof summary.needs_orcid === "number" ? summary.needs_orcid : 0,
					failed: typeof summary.failed === "number" ? summary.failed : 0
				}
			};
		}

		function addRunText(model) {
			if (model === null || model === undefined) return null;
			const parts = ["请求 " + model.summary.requested];
			if (model.dryRun === true) parts.push("干跑：可加 " + model.summary.planned);
			if (model.summary.added > 0) parts.push("已加入 " + model.summary.added);
			if (model.summary.skippedExists > 0) parts.push("已在图 " + model.summary.skippedExists);
			if (model.summary.needsOrcid > 0) parts.push("需要 ORCID " + model.summary.needsOrcid);
			if (model.summary.failed > 0) parts.push("失败 " + model.summary.failed);
			return parts.join(" · ");
		}

		/**
		 * 「添加节点」子页签正文。
		 * 三块输入（单条 / 批量 / 文件）+ 一张查重结果表 + 两步写入（干跑 → 确认）。
		 * 只有 status === "add" 的行能勾选；「加入图谱」在无可加项时禁用。
		 */
		function AddNodePane(props) {
			const paneProps = isPlainObject(props) ? props : {};
			const [single, setSingle] = React.useState("");
			const [singleKind, setSingleKind] = React.useState("auto");
			const [listName, setListName] = React.useState("");
			const [listText, setListText] = React.useState("");
			const [hostPath, setHostPath] = React.useState("");
			const [rows, setRows] = React.useState([]);
			const [busy, setBusy] = React.useState(null);
			const [error, setError] = React.useState(null);
			const [plan, setPlan] = React.useState(null);
			const [run, setRun] = React.useState(null);
			const [uploadName, setUploadName] = React.useState(null);
			const [fileHint, setFileHint] = React.useState(null);
			const planModel = addPlanModel(rows);

			/** 合并 / 替换行（按 key 去重，保持首次出现顺序）。 */
			const mergeRows = (incoming) => {
				setRows((previous) => {
					const next = previous.slice();
					for (const row of incoming) {
						const index = next.findIndex((entry) => entry.key === row.key);
						if (index >= 0) next[index] = row;
						else next.push(row);
					}
					return next;
				});
			};

			/** 单条：GET /lookup?input=&kind= → 一行结果（已在图 / 可加入 / 不支持）。 */
			const checkSingle = () => {
				const input = single.trim();
				if (input === "") { setError("先输入 ORCID / 学术主页 URL / 论文 URL / DOI"); return Promise.resolve(); }
				if (input.length > ADD_SINGLE_MAX) { setError("单条输入超过 " + ADD_SINGLE_MAX + " 字符"); return Promise.resolve(); }
				setError(null);
				setBusy("lookup");
				setPlan(null);
				setRun(null);
				return fetchJson(LOOKUP_PATH + "?input=" + encodeURIComponent(input) + "&kind=" + encodeURIComponent(singleKind))
					.then((payload) => {
						const data = payload !== null && payload !== undefined && payload.ok === true ? payload.data : null;
						mergeRows([data === null ? addLookupErrorRowModel(input, new Error("宿主未返回 data")) : addLookupRowModel(input, data)]);
						setBusy(null);
					}, (failure) => {
						mergeRows([addLookupErrorRowModel(input, failure)]);
						setBusy(null);
					});
			};

			/** 逐行查重（顺序执行：宿主侧 lookup 会联网，不并发打）。 */
			const checkRowsAgainstGraph = (base) => {
				let chain = Promise.resolve();
				for (const row of base.filter((entry) => entry.status === "checking")) {
					chain = chain.then(() => fetchJson(LOOKUP_PATH + "?input=" + encodeURIComponent(row.input) + "&kind=" + (row.kind === null ? "auto" : row.kind))
						.then((payload) => {
							const data = payload !== null && payload !== undefined && payload.ok === true ? payload.data : null;
							mergeRows([data === null ? addLookupErrorRowModel(row.input, new Error("宿主未返回 data")) : addLookupRowModel(row.input, data)]);
						}, (failure) => {
							mergeRows([addLookupErrorRowModel(row.input, failure)]);
						}));
				}
				return chain;
			};

			/** 批量 / 文件共用：POST /parse-list → 初表 → 逐行查重（超出单批上限的行如实标「超上限」）。 */
			const parseList = () => {
				if (listText.trim() === "") { setError("先粘贴多行清单，或从文件导入"); return Promise.resolve(); }
				setError(null);
				setBusy("parse");
				setPlan(null);
				setRun(null);
				setFileHint(null);
				return postJson(PARSE_LIST_PATH, { name: listName === "" ? "手动输入" : listName, text: listText })
					.then((payload) => {
						const base = addRowsFromParseList(payload).map((row, index) => (row.status === "checking" && index >= ADD_LIST_MAX_ITEMS
							? Object.assign({}, row, { status: "limit", message: "超出单批 " + ADD_LIST_MAX_ITEMS + " 条上限：分批提交" })
							: row));
						setRows(base);
						return checkRowsAgainstGraph(base).then(() => { setBusy(null); });
					}, (failure) => {
						setError("解析失败：" + (failure !== null && failure !== undefined && failure.message ? failure.message : String(failure)));
						setBusy(null);
					});
			};

			/** WebUI 上传：浏览器 FileReader 读成文本 —— 上传的文件根本不在宿主磁盘上。 */
			const onUpload = (event) => {
				const target = event !== null && event !== undefined ? event.target : null;
				const files = target !== null && target !== undefined ? target.files : null;
				const file = files !== null && files !== undefined ? files[0] : null;
				if (file === null || file === undefined) return;
				setUploadName(file.name);
				setListName(file.name);
				setError(null);
				setBusy("upload");
				const done = (text) => {
					setListText(text);
					setBusy(null);
					setFileHint("已读入上传文件 " + file.name + "（" + text.length + " 字符）：点「解析」查重");
				};
				const failed = (failure) => {
					setError("读取上传文件失败：" + (failure !== null && failure !== undefined && failure.message ? failure.message : String(failure)));
					setBusy(null);
				};
				if (typeof FileReader === "function") {
					try {
						const reader = new FileReader();
						reader.onload = () => done(typeof reader.result === "string" ? reader.result : String(reader.result ?? ""));
						reader.onerror = () => failed(reader.error ?? new Error("FileReader 失败"));
						reader.readAsText(file);
						return;
					} catch (error) {
						failed(error);
						return;
					}
				}
				if (typeof file.text === "function") {
					file.text().then(done, failed);
					return;
				}
				failed(new Error("这个浏览器既不支持 FileReader 也没有 File.text()"));
			};

			/** 宿主 Linux 路径：GET /local-file（read = 读文本后走 parse-list；list = 列可读文件）。 */
			const readHostFile = (mode) => {
				const path = hostPath.trim();
				if (path === "") { setError("先输入宿主绝对路径（例如 /path/to/authors.txt）"); return Promise.resolve(); }
				setError(null);
				setBusy(mode === "list" ? "list-dir" : "read-file");
				return fetchJson(LOCAL_FILE_PATH + "?mode=" + (mode === "list" ? "list" : "read") + "&path=" + encodeURIComponent(path))
					.then((payload) => {
						const data = payload !== null && payload !== undefined && payload.ok === true ? payload.data : null;
						if (data === null) { setError("宿主未返回 data"); setBusy(null); return; }
						if (data.mode === "list") {
							const names = Array.isArray(data.entries)
								? data.entries.filter((entry) => entry !== null && entry !== undefined && entry.type === "file").map((entry) => entry.name)
								: [];
							setFileHint("目录 " + String(data.path ?? path) + "：文件 " + names.length + " 个"
								+ (names.length > 0 ? "（" + names.slice(0, 12).join("、") + (names.length > 12 ? " …" : "") + "）" : "")
								+ "；可读扩展名 " + (Array.isArray(data.read_exts) ? data.read_exts.join(" ") : "txt csv tsv md json"));
							setBusy(null);
							return;
						}
						const content = typeof data.content === "string" ? data.content : "";
						setListText(content);
						setListName(typeof data.name === "string" && data.name !== "" ? data.name : path.split("/").pop());
						setFileHint("已读入 " + String(data.name ?? path) + "（" + String(data.bytes ?? content.length) + " 字节）：点「解析」查重");
						setBusy(null);
					}, (failure) => {
						setError("读取失败：" + (failure !== null && failure !== undefined && failure.message ? failure.message : String(failure))
							+ "（越界 / 不存在 / 非文本都会被宿主拒绝；可读范围见 lib/index.js 的 SG_LOCAL_ROOTS）");
						setBusy(null);
					});
			};

			/** 只有 status === "add" 的行能勾选（exists / unsupported / limit 一律锁死）。 */
			const toggleRow = (key) => {
				setRows((previous) => previous.map((row) => (row.key === key && row.status === "add"
					? Object.assign({}, row, { checked: row.checked !== true })
					: row)));
			};

			/**
			 * 写入两步：先 dryRun:true 出计划（不写盘），确认框里再显式 dryRun:false。
			 * 逐条结果同步回查重表：added → 已在图（本次），skipped_exists → 已在图（幂等），其余 → 失败原因。
			 */
			const submit = (dryRun) => {
				const items = planModel.items;
				if (items.length === 0) return Promise.resolve();
				setError(null);
				setBusy(dryRun === true ? "dry-run" : "apply");
				return postJson(ADD_NODES_PATH, { items, dryRun: dryRun === true }).then((payload) => {
					const model = addRunModel(payload);
					setRun(model);
					setPlan(dryRun === true ? model : null);
					setBusy(null);
					if (dryRun === true) return;
					setRows((previous) => previous.map((row) => {
						const hit = model.rows.filter((entry) => entry.input === row.input)[0];
						if (hit === undefined) return row;
						if (hit.status === "added") return Object.assign({}, row, { status: "exists", nodeId: hit.nodeId, recordPath: hit.recordPath, checked: false, message: "已加入（本次）" });
						if (hit.status === "skipped_exists") return Object.assign({}, row, { status: "exists", nodeId: hit.nodeId, recordPath: hit.recordPath, checked: false, message: hit.detail !== null ? hit.detail : "已在图中" });
						return Object.assign({}, row, { status: "failed", checked: false, message: (hit.label ?? "加入失败") + (hit.detail !== null ? "：" + hit.detail : "") });
					}));
					const touched = model.rows
						.filter((entry) => entry.status === "added" || entry.status === "skipped_exists")
						.map((entry) => entry.nodeId)
						.filter((id) => typeof id === "string" && id !== "");
					if (touched.length > 0 && typeof paneProps.onAdded === "function") paneProps.onAdded(touched);
				}, (failure) => {
					setError((dryRun === true ? "干跑失败：" : "写入失败：") + (failure !== null && failure !== undefined && failure.message ? failure.message : String(failure)));
					setBusy(null);
				});
			};

			const sectionTitle = (text) => h("h3", { className: "sgg-settingsBlockTitle sgg-addTitle" }, text);
			const submitDisabled = planModel.canSubmit !== true || busy !== null;
			return h("div", { className: "sgg-addPane", "data-dsh-scholar-graph-add": "1" },
				h("p", { className: "sgg-subtitle" },
					"手动添加作者 / 论文：先查重，只有「可加入」的行能勾选；「加入图谱」先干跑（dryRun:true），确认后才写入。"
					+ "不支持的形式（学术主页 / 需登录页）会逐条写「不支持：<原因>」，不会静默丢掉。"),
				error === null ? null : h("div", { className: "sgg-notice", "data-tone": "error" }, error),
				busy === null ? null : h("div", { className: "sgg-notice", "data-tone": "info" }, "进行中：" + busy + "…"),

				h("section", { className: "sgg-addSection", "data-section": "single" },
					sectionTitle("① 单条输入"),
					h("div", { className: "sgg-addControls" },
						h("input", {
							type: "text",
							className: "sgg-input sgg-addInput",
							"data-role": "add-single-input",
							placeholder: "ORCID / 学术主页 URL / 论文 URL / DOI",
							value: single,
							onChange: (event) => setSingle(event.target.value)
						}),
						h("select", {
							className: "sgg-select",
							"data-role": "add-single-kind",
							"aria-label": "输入类型（自动 / 作者 / 论文）",
							value: singleKind,
							onChange: (event) => setSingleKind(event.target.value)
						},
							h("option", { value: "auto" }, "自动判断"),
							h("option", { value: "author" }, "作者"),
							h("option", { value: "paper" }, "论文")),
						h("button", {
							type: "button",
							className: "sgg-button",
							"data-role": "add-check",
							disabled: busy !== null,
							onClick: () => { checkSingle(); }
						}, "检查")
					)
				),

				h("section", { className: "sgg-addSection", "data-section": "list" },
					sectionTitle("② 批量输入（一行一个）"),
					h("textarea", {
						className: "sgg-addTextarea",
						"data-role": "add-list-text",
						rows: 6,
						placeholder: "一行一个：ORCID、DOI、论文 URL 或作者姓名（支持 tab / 逗号分隔，第一格当标识）",
						value: listText,
						onChange: (event) => setListText(event.target.value)
					}),
					h("div", { className: "sgg-addControls" },
						h("input", {
							type: "text",
							className: "sgg-input sgg-addName",
							"data-role": "add-list-name",
							placeholder: "这批的名字（可选，进结果表标题）",
							value: listName,
							onChange: (event) => setListName(event.target.value)
						}),
						h("button", {
							type: "button",
							className: "sgg-button",
							"data-role": "add-parse",
							disabled: busy !== null,
							onClick: () => { parseList(); }
						}, "解析")
					)
				),

				h("section", { className: "sgg-addSection", "data-section": "file" },
					sectionTitle("③ 从文件导入"),
					h("div", { className: "sgg-addControls" },
						h("input", {
							type: "file",
							className: "sgg-addFile",
							"data-role": "add-upload",
							accept: ".txt,.csv,.tsv,.md,.json,text/plain",
							onChange: onUpload
						}),
						uploadName === null ? null : h("span", { className: "sgg-subtitle" }, "WebUI 上传（浏览器读，不经宿主磁盘）：" + uploadName)
					),
					h("div", { className: "sgg-addControls" },
						h("input", {
							type: "text",
							className: "sgg-input sgg-addPath",
							"data-role": "add-host-path",
							placeholder: "宿主 Linux 绝对路径（/path/to/... 或 ~/Documents 下）",
							value: hostPath,
							onChange: (event) => setHostPath(event.target.value)
						}),
						h("button", {
							type: "button",
							className: "sgg-button",
							"data-role": "add-list-dir",
							disabled: busy !== null,
							onClick: () => { readHostFile("list"); }
						}, "列目录"),
						h("button", {
							type: "button",
							className: "sgg-button",
							"data-role": "add-read",
							disabled: busy !== null,
							onClick: () => { readHostFile("read"); }
						}, "读取")
					),
					fileHint === null ? null : h("span", { className: "sgg-subtitle", "data-role": "add-file-hint" }, fileHint)
				),

				h("section", { className: "sgg-addSection", "data-section": "result" },
					sectionTitle("查重结果"),
					rows.length === 0
						? h("p", { className: "sgg-subtitle", "data-role": "add-empty" }, "还没有结果：先「检查」一条，或「解析」一批。")
						: h("div", { className: "sgg-addTable" },
							h("div", { className: "sgg-addRow sgg-addHead" },
								h("span", null, "选"),
								h("span", null, "标识"),
								h("span", null, "类型"),
								h("span", null, "状态"),
								h("span", null, "说明 / 节点 · 记录路径")),
							rows.map((row, index) => h("div", {
								className: "sgg-addRow",
								key: row.key + "#" + String(index),
								"data-status": row.status,
								"data-checked": row.checked === true ? "1" : "0"
							},
								h("span", null, row.status === "add"
									? h("input", {
										type: "checkbox",
										checked: row.checked === true,
										onChange: () => { toggleRow(row.key); },
										"aria-label": "勾选加入：" + row.input
									})
									: h("span", { className: "sgg-addLocked", title: "只有「可加入」的行能勾选" }, "—")),
								h("span", { className: "sgg-mono sgg-addIdent" }, row.input),
								h("span", null, row.kind === "author" ? "作者" : (row.kind === "paper" ? "论文" : "—")),
								h("span", { className: "sgg-addStatus" }, Object.prototype.hasOwnProperty.call(ADD_ROW_STATUS_TEXT, row.status) ? ADD_ROW_STATUS_TEXT[row.status] : row.status),
								h("span", { className: "sgg-addNote" }, row.status === "exists" && row.nodeId !== null
									? row.nodeId + (row.recordPath === null ? "" : " · " + row.recordPath)
									: (row.message === null || row.message === undefined ? "—" : row.message))))
						),
					h("div", { className: "sgg-addControls" },
						h("button", {
							type: "button",
							className: "sgg-button",
							"data-role": "add-submit",
							"data-enabled": submitDisabled ? "0" : "1",
							disabled: submitDisabled,
							title: planModel.hint,
							onClick: () => { submit(true); }
						}, "加入图谱"),
						h("span", { className: "sgg-subtitle", "data-role": "add-plan-hint" }, planModel.hint),
						rows.length === 0 ? null : h("button", {
							type: "button",
							className: "sgg-button",
							"data-role": "add-clear",
							onClick: () => { setRows([]); setPlan(null); setRun(null); setError(null); }
						}, "清空结果")
					)
				),

				plan !== null && plan.dryRun === true
					? h("div", { className: "sgg-addConfirm", "data-role": "add-confirm" },
						h("span", null, addRunText(plan) + " —— 干跑没有写盘。确认按这些条目写入图谱？"),
						h("button", {
							type: "button",
							className: "sgg-button",
							"data-role": "add-confirm-yes",
							disabled: busy !== null,
							onClick: () => { submit(false); }
						}, "确认写入（dryRun:false）"),
						h("button", {
							type: "button",
							className: "sgg-button",
							"data-role": "add-confirm-no",
							onClick: () => { setPlan(null); }
						}, "取消"))
					: null,

				run === null ? null : h("section", { className: "sgg-addSection", "data-section": "run" },
					sectionTitle("写入结果"),
					h("p", { className: "sgg-subtitle", "data-role": "add-run-summary", "data-dry-run": run.dryRun ? "1" : "0" }, addRunText(run)),
					h("div", { className: "sgg-addTable" },
						run.rows.map((entry, index) => h("div", {
							className: "sgg-addRow",
							key: "run-" + String(index),
							"data-status": entry.status
						},
							h("span", null, "—"),
							h("span", { className: "sgg-mono sgg-addIdent" }, entry.input),
							h("span", null, entry.kind === "author" ? "作者" : (entry.kind === "paper" ? "论文" : "—")),
							h("span", { className: "sgg-addStatus" }, entry.label),
							h("span", { className: "sgg-addNote" }, entry.detail === null
								? (entry.nodeId === null ? "—" : entry.nodeId)
								: entry.detail))))
				)
			);
		}


		function ScholarGraphPage(props) {
			const pageProps = props === null || props === undefined ? {} : props;
			const { state, reload } = useScholarGraph();
			const serviceStatus = useServiceStatus();
			const modelRoutes = useModelRoutes();
			const reducedMotion = useReducedMotion();
			const summary = state.summary;
			const journals = state.journals;
			const rows = journals && Array.isArray(journals.rows) ? journals.rows : [];
					/* C3-1：下面这些都是**视图语义**，进共享 store（右栏整图与面板共用同一份）；几何量（高度/缩放/pins/分隔）留在本地。 */
					const [filters, setFilters] = useSharedView("filters");
					const [selectedId, setSelectedId] = useSharedView("selectedId");
					const [centerId, setCenterId] = useSharedView("centerId");
					const [appliedTiers, setAppliedTiers] = useSharedView("tiers");
					/* 草稿只是层级弹窗里的临时编辑态：不进 store（关掉弹窗即丢弃）。 */
					const [draftTiers, setDraftTiers] = React.useState(() => ({ levels: LEVELS.slice(), hop: DEFAULT_HOP, hopActive: false, incidentOnly: false }));
					/* #10：中心/选中历史栈（ESC 与「回退」共用）；只记中心变化，回退本身不入栈。共享给右栏整图。 */
					const [history, setHistoryRaw] = useSharedView("history");
					const historyRef = React.useRef(history);
					historyRef.current = history;
					const setHistory = (next) => {
						const value = typeof next === "function" ? next(historyRef.current) : next;
						historyRef.current = value;
						setHistoryRaw(value);
					};
			/* #8：画布高度（与右侧信息栏等高）与视口高；null = 未手动调过，取视口 62%。 */
			const [graphHeight, setGraphHeight] = React.useState(null);
			const [viewportH, setViewportH] = React.useState(() => (typeof window !== "undefined" && typeof window.innerHeight === "number" && window.innerHeight > 0 ? window.innerHeight : GRAPH_VIEWPORT_FALLBACK));
			/* #15：追踪角标读的是「活」追踪表（GET /tracking），不是 graph.json 里那份生成时的快照。 */
			const [trackingLive, setTrackingLive] = React.useState({ index: null, error: null, loaded: false });
			const [trackingReload, setTrackingReload] = React.useState(0);
			React.useEffect(() => {
				let alive = true;
				(async () => {
					try {
						const payload = await fetchTracking();
						if (alive === false) return;
						setTrackingLive({ index: trackingIndex(payload), error: null, loaded: true });
					} catch (error) {
						if (alive === false) return;
						setTrackingLive({ index: null, error: error && error.message ? error.message : String(error), loaded: true });
					}
				})();
				return () => { alive = false; };
			}, [trackingReload]);
			const [tierPopupOpen, setTierPopupOpen] = React.useState(false);
			const [notice, setNotice] = React.useState(null);
			/* Q-G8「立即更新」：作用域显式化 —— 有选中的作者/论文就刷该节点（tracked=false 也允许一次性），
			   否则刷全部追踪节点；body 只带 { nodeId }，其余（限流/超时/busy/是否 dry-run）由宿主裁决。 */
			const [refreshRun, setRefreshRun] = React.useState({ running: false, result: null, error: null, scope: null });
			const runRefreshTracking = React.useCallback(async (scope) => {
				const activeScope = scope === undefined ? null : scope;
				setRefreshRun({ running: true, result: null, error: null, scope: activeScope });
				try {
					const body = await postJson("/refresh-tracking", refreshPayload(activeScope));
					setRefreshRun({ running: false, result: body, error: null, scope: activeScope });
					setNotice(refreshNoticeText({ scope: activeScope, result: body }));
				} catch (error) {
					setRefreshRun({
						running: false,
						result: null,
						scope: activeScope,
						error: {
							code: error && typeof error.code === "string" ? error.code : "refresh_failed",
							message: error && typeof error.message === "string" ? error.message : "刷新失败",
							retryAfterMs: error && typeof error.retryAfterMs === "number" ? error.retryAfterMs : null
						}
					});
				}
			}, []);
			/* Q-G8：只读「查看提案」—— GET /proposals，宿主只读不写盘；点条目只给「文件在 <相对路径>」，不另造查看器。 */
			const [proposalsView, setProposalsView] = React.useState({ open: false, loading: false, data: null, error: null });
					/* C3-1：只有主实例（面板）读写 view.json；右栏整图实例传 enabled:false，避免两个实例互相覆盖 / CAS 409。 */
					const ownViewState = pageProps.compact !== true;
					const viewState = useViewState({ enabled: ownViewState });
			const viewStateSave = viewState.save;
			const [viewport, setViewport] = React.useState({ zoom: 1, pins: [] });
			const [viewRestored, setViewRestored] = React.useState(false);
			const [restoredZoom, setRestoredZoom] = React.useState(1);
			const [restoredPins, setRestoredPins] = React.useState([]);
			/* #12：画布/详情分栏比例（持久化进 view.json 的 splitRatio，键已进宿主 VIEW_KEYS）。 */
			const [splitRatio, setSplitRatio] = React.useState(SPLIT_DEFAULT);
			/* #13：顶栏「节点 / 边 / 高亮期刊」浮窗。 */
			const [info, setInfo] = React.useState({ open: false, tab: "nodes" });
			/* 设置改为「面板右上角齿轮 → 悬浮窗」；面板内不再有「图谱 | 设置」页签。 */
			const [settingsOpen, setSettingsOpen] = React.useState(false);
			/* C2-6：跟踪数量 —— 真源是宿主 /display-limits；读不到就禁用，失败回滚旧值（不乐观 UI）。 */
			const displayLimits = useDisplayLimits();
			const saveTrackingLimit = (value) => {
				const previous = displayLimits.state.value;
				const requested = normalizeTrackingLimit(value);
				return postJson(DISPLAY_LIMITS_PATH, { value: requested }).then((body) => {
					const verdict = trackingLimitSaveVerdict({ httpStatus: 200, body, previous });
					if (verdict.ok === true) {
						setNotice("跟踪数量已保存为每人最近 " + verdict.value + " 篇；重新抓取后才生效。" );
						displayLimits.reload();
					}
					return verdict;
				}, (error) => {
					const status = error !== null && error !== undefined && typeof error.status === "number" ? error.status : 0;
					const message = error !== null && error !== undefined && error.message ? error.message : "保存失败";
					return trackingLimitSaveVerdict({ httpStatus: status, body: { error: { message } }, previous });
				});
			};
			/* 一键把被淡化（alpha < 1）的节点 / 边切到 0，再点回到滑杆设定值。 */
					const [hideFaded, setHideFaded] = useSharedView("hideFaded");
					/* 权重 / 显示设置的真源仍是 view.json 的 pins 哨兵（#sgv:weights / #sgv:display）；store 里存归一化值，
					   两处挂载点读同一份；null = 还没人写过，取归一化默认。 */
					const [weightsStored, setWeightsRaw] = useSharedView("weights");
					const [displayStored, setDisplayRaw] = useSharedView("display");
					const weights = React.useMemo(() => normalizeWeightSettings(weightsStored === null ? WEIGHT_DEFAULTS : weightsStored), [weightsStored]);
					const display = React.useMemo(() => normalizeDisplayView(displayStored === null ? DISPLAY_VIEW_DEFAULTS : displayStored), [displayStored]);
					const setWeights = (next) => { setWeightsRaw(normalizeWeightSettings(next)); };
					const setDisplay = (next) => { setDisplayRaw(normalizeDisplayView(next)); };
					const [displayError, setDisplayError] = React.useState(null);
			/*  #C3：「固定」—— 钉住当前中心 / 可见集合 / 强度，期间点节点只改选中。 */
					/*  #C3：固定态是**视图语义**（C3-1 起进共享 store：两处挂载点看到同一份固定中心与快照）。 */
					const [frozen, setFrozen] = useSharedView("frozen");
					const [frozenCenter, setFrozenCenter] = useSharedView("frozenCenter");
					const [frozenSnapshot, setFrozenSnapshot] = useSharedView("frozenSnapshot");
					/* C1-2：点过「显示全部」后本次视图不再按中心邻域折叠 —— 否则 497 > 400 时"全量"仍只画 298 个节点。 */
					const [unfoldAll, setUnfoldAll] = useSharedView("unfoldAll");
					/* C3-2：面板内容页签（图谱 | 添加节点）；共享，右栏整图实例也停在同一个页签。 */
					const [panelTab, setPanelTab] = useSharedView("panelTab");

			React.useEffect(() => {
				if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
				const onResize = () => setViewportH(window.innerHeight > 0 ? window.innerHeight : GRAPH_VIEWPORT_FALLBACK);
				window.addEventListener("resize", onResize);
				return () => window.removeEventListener("resize", onResize);
			}, []);
			/* #8：画布高度 = 用户拖出来的值（恢复自视图状态）或视口 62%，统一夹进 420..视口高-160。 */
			const resolvedHeight = resolveGraphHeight({ viewportHeight: viewportH, saved: graphHeight });

			const journalIndex = React.useMemo(() => buildJournalIndex(rows), [rows]);
			const nodes = React.useMemo(() => {
				const list = state.graph && Array.isArray(state.graph.nodes) ? state.graph.nodes : [];
				/* #2：入口一次换展示名，后续 tooltip/详情/搜索/图例/卡片标题全部共用这一份 label。 */
				const formatted = withDisplayLabels(list.map((raw) => formatNode(raw, journalIndex)));
				/* #15：活追踪表覆盖快照；读失败（index=null）时保留快照值，不注入假默认。 */
				return applyTrackingIndex(formatted, trackingLive.index);
			}, [state.graph, journalIndex, trackingLive.index]);
			const trackedIds = React.useMemo(() => new Set(nodes.filter((node) => node.tracking === true).map((node) => node.id)), [nodes]);
			const edges = React.useMemo(() => {
				const list = state.graph && Array.isArray(state.graph.edges) ? state.graph.edges : [];
				return list.map(normalizeEdge);
			}, [state.graph]);
			const nodeIndex = React.useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
			const view = React.useMemo(() => viewConfig(state.graph), [state.graph]);

			React.useEffect(() => {
				if (viewRestored === true || viewState.loaded !== true) return;
				setViewRestored(true);
				const restored = viewState.restored;
				if (restored === null || restored === undefined) return;
				if (typeof restored.centerId === "string" && restored.centerId.length > 0) {
					setCenterId(restored.centerId);
					setSelectedId(restored.centerId);
				}
				const decoded = decodeViewStatePins(restored.pins);
				/* #K2：高度先看真实键 graphHeight，没有才回落老 #sgv:height 哨兵。 */
				const savedHeight = viewStateHeight(restored);
				const levels = Array.isArray(restored.tierFilter) && restored.tierFilter.length > 0
					? restored.tierFilter.filter((level) => LEVELS.includes(level))
					: [];
				const hop = decoded.hop !== null ? normalizeTierHop(decoded.hop) : (restored.hop === 1 ? 1 : null);
				if (levels.length > 0 || hop !== null) {
					const nextTiers = {
						levels: levels.length > 0 ? levels : LEVELS.slice(),
						hop: hop === null ? DEFAULT_HOP : hop,
						hopActive: hop !== null,
						incidentOnly: false
					};
					setAppliedTiers(nextTiers);
					setDraftTiers(nextTiers);
				}
				if (savedHeight.height !== null) setGraphHeight(savedHeight.height);
				if (typeof restored.zoom === "number" && restored.zoom > 0) setRestoredZoom(restored.zoom);
				setRestoredPins(decoded.pins.filter((id) => typeof id === "string" && id.length > 0));
				if (typeof restored.splitRatio === "number") setSplitRatio(clampSplitRatio(restored.splitRatio));
				/* #C1-b：视觉权重也从 pins 哨兵恢复（decodeViewStatePins 会把未知 #sgv: 键丢掉，所以直接读原始数组）。 */
				setWeights(weightsFromPins(restored.pins));
				/* 七项显示设置同样从 pins 恢复；坏载荷回默认并在悬浮窗里给可见原因。 */
				const restoredDisplay = displayViewFromPins(restored.pins);
				setDisplay(restoredDisplay.settings);
				setDisplayError(restoredDisplay.error);
			}, [viewState.loaded, viewState.restored, viewRestored]);

			React.useEffect(() => {
				if (viewRestored !== true) return;
				viewStateSave({
					centerId: centerId === null || centerId === undefined ? null : centerId,
					tierFilter: appliedTiers.levels.slice(),
					/* sg_edit.py 只收 0..4 的 hop；5 跳以上的真实值由 pins 哨兵携带。 */
					hop: Math.min(appliedTiers.hopActive === true ? appliedTiers.hop : DEFAULT_HOP, 4),
					zoom: viewport.zoom,
					/* #K2：高度走真实键 graphHeight；pins 里只剩 hop 与视觉权重哨兵（老 #sgv:height 在这里被剥掉）。 */
						pins: encodeViewStatePins(viewport.pins, { hop: appliedTiers.hop }).concat([encodeWeightToken(weights), encodeDisplayToken(display)]),
					graphHeight: resolvedHeight,
					/* #12：分栏比例也进 view.json（宿主 VIEW_KEYS 已含 splitRatio，0.2..0.85 由 sg_edit.py 校验）。 */
					splitRatio: clampSplitRatio(splitRatio)
				});
				}, [viewRestored, viewStateSave, centerId, appliedTiers, viewport, splitRatio, resolvedHeight, weights, display]);

			const filtered = React.useMemo(() => applyFilters({ nodes, edges, filters }), [nodes, edges, filters]);
			const center = React.useMemo(() => resolveCenterId(filtered.nodes, centerId), [filtered.nodes, centerId]);
			/* #19：仅显示与中心连通的节点（无中心时 connectedSet 原样返回，按钮也置灰）。 */
			const connected = React.useMemo(
				() => (filters.connectedOnly === true ? connectedSet(filtered.nodes, filtered.edges, center) : { ids: null, nodes: filtered.nodes, edges: filtered.edges, hidden: 0, centerId: center }),
				[filtered, center, filters.connectedOnly]
			);
			const strengths = React.useMemo(
				() => strengthMap(connected.nodes, connected.edges, center, {
					/* #11：BFS 至少要覆盖当前「邻居层级」，否则 hop=3/5 时可见集合不会变（只改了文案）。 */
					hop: strengthHopDepth({ hopDefault: view.hopDefault, hop: appliedTiers.hopActive === true ? appliedTiers.hop : null }),
					levelThresholds: view.levelThresholds
				}),
				[connected, center, view, appliedTiers.hop, appliedTiers.hopActive]
			);
			/* #9：合作边只在两端都追踪时画；incidentOnly 只在 hop=1 时由用户开启。 */
			const edgeModel = React.useMemo(
				() => edgeVisibilityModel(connected.edges, {
					centerId: center,
					incidentOnly: appliedTiers.incidentOnly === true && appliedTiers.hopActive === true && appliedTiers.hop === 1,
					coauthorPolicy: filters.coauthorBothOnly !== false,
					/* #C2：两端都追踪的合作边在任何层级 / hop 下都显示（与「只看入射边」冲突时以本条为准）。 */
					alwaysCoauthor: true,
					trackedIds
				}),
				[connected, center, appliedTiers, filters.coauthorBothOnly, trackedIds]
			);
			const tiered = React.useMemo(
				() => tierFilter({
					nodes: connected.nodes,
					edges: edgeModel.edges,
					strengths,
					levels: appliedTiers.levels,
					/* #11：只有用户显式启用「邻居层级」才收窄可见集合（首屏保持全集）。 */
					hop: appliedTiers.hopActive === true ? appliedTiers.hop : null,
					centerId: center,
					/* Q-E1：pinned 选中节点 = 度数 0 也不剪（用户刚点过它，剪掉会显得点击失效）。 */
					selectedId: selectedId === null ? null : selectedId
				}),
				[connected, edgeModel, strengths, appliedTiers, center, selectedId]
			);
			/* #C2 兜底：层级 Ⅰ/Ⅱ/Ⅲ 或 hop 会把两端追踪的合作边裁掉 —— 把它与端点补回来。 */
			const preserved = React.useMemo(
				() => preserveAlwaysEdges({
					nodes: tiered.nodes,
					edges: tiered.edges,
					sourceNodes: connected.nodes,
					sourceEdges: edgeModel.edges,
					trackedIds
				}),
				[tiered, connected, edgeModel, trackedIds]
			);
			const pruned = React.useMemo(
				() => pruneNeighborhood(preserved.nodes, preserved.edges, center, {
					/* C1-2：显式点过「显示全部」才放开折叠上限；任何收窄动作都会把 unfoldAll 复位。 */
					maxNodes: unfoldAll === true ? Math.max(MAX_FORCE_NODES, preserved.nodes.length) : MAX_FORCE_NODES,
					graph: state.graph
				}),
				[preserved, center, state.graph, unfoldAll]
			);
			const tierCountsNow = React.useMemo(() => tierCounts(connected.nodes, strengths), [connected, strengths]);
			/* #C1-a：只有「显示全部」才做半透明分级；局部视图（层级 / 连通 / 邻居层级）整图不透明。 */
			const viewActive = tiered.active === true || filters.connectedOnly === true || appliedTiers.hopActive === true;
			/* C1-2：按钮文案要诚实 —— 旧定义只看层级/连通/hop，于是「只看高亮期刊」「只看已追踪」「取消某类型」
			   时按钮仍自称「显示全部」，点它什么都不会变（这就是用户看到的"失效"之一）。
			   graded 仍按旧定义（半透明分级的视觉口径不在本批范围内，不顺手改）。 */
			const narrowSources = viewNarrowSources({ filters, appliedTiers, frozen, hideFaded });
			const viewNarrowed = viewActive === true || narrowSources.length > 0;
			const graded = viewActive === false;
			/* #C3：选「邻居层级」局部查看时，论文 / 作者 / 机构各占画布一块。 */
			const partition = appliedTiers.hopActive === true;
			/* #C3：固定期间画布只认快照 —— 点节点不改变中心、可见集合与布局。 */
			const frozenView = frozen === true && frozenSnapshot !== null ? frozenSnapshot : null;
			const canvasNodes = frozenView === null ? pruned.nodes : frozenView.nodes;
			const canvasEdges = frozenView === null ? pruned.edges : frozenView.edges;
			const canvasCenter = frozenView === null ? center : frozenView.center;
			const canvasStrengths = frozenView === null ? strengths : frozenView.strengths;

			const breath = decideBreath({
				highlightCount: filtered.counts.highlightShown,
				reducedMotion
			});
			const selected = selectedId === null ? null : nodeIndex.get(selectedId) ?? null;
			const edgeRows = selected === null ? [] : incidentEdges(edges, selected.id).map((edge) => describeEdge(edge, nodeIndex, selected.id, view.levelThresholds));

			/* #10：中心每变一次就把旧中心压栈（连续相同不重复，上限 50）；回退不再入栈。 */
			const pushHistory = (id) => {
				setHistory((previous) => {
					const next = historyPush(previous, id);
					historyRef.current = next;
					return next;
				});
			};
			/* Q-E2：一次回退只走一层 —— 栈里只放真正的上一个中心；栈顶若仍是当前中心（旧实现的脏条目）继续弹。 */
			const goBack = () => {
				const back = historyBackModel({ stack: historyRef.current, centerId });
				if (back.skipped > 0) {
					historyRef.current = back.stack;
					setHistory(back.stack);
				}
				if (back.id === null) {
					/* 空栈：旧行为是静默无动作（ESC / 回退按钮此时不该冒提示）。 */
					if (back.reason === "empty") return;
					setNotice("已在最早位置：没有更早的中心可回退。");
					return;
				}
				historyRef.current = back.stack;
				setHistory(back.stack);
				setCenterId(back.id);
				setSelectedId(back.id);
				/* 提示写「要去的地方」，不再把当前节点当目标。 */
				setNotice(backNoticeText(nodeIndex.get(back.id) ?? null));
			};
			const canBack = history.length > 0;
			/* #6-a：单击只设中心，不再顺手弹层级卡片（旧实现每次点节点都重开弹窗、并把草稿重置成默认）。 */
			const pickCenter = (id) => {
				const decision = pickCenterModel({ frozen, id, centerId });
				if (decision.selectId === null) return;
				/* Q-E2：压栈的是「切换前的中心」；同一节点、固定态都不压（旧接线压了 decision.centerId = 新中心）。 */
				const historyEntry = historyEntryModel({ from: centerId, to: decision.centerId, frozen });
				if (decision.pushHistory === true && historyEntry.push === true) pushHistory(historyEntry.id);
				if (decision.reason !== "frozen") setCenterId(decision.centerId);
				setSelectedId(decision.selectId);
				/* #C3：固定期间点节点只改选中 —— 不换中心、不重排、也不写回退栈。 */
				setNotice(decision.reason === "frozen"
					? "已固定：只改了选中节点（中心仍是 " + (decision.centerId ?? "无") + "）；点「已固定」解除。"
					: null);
			};
			/*
			 * #5：双击节点 = 设为中心并进入 1 跳（直接邻居）视图。
			 * 与单击定位的区别只在「同时把邻居层级切成 1 跳」；固定期间不换中心（与 pickCenter 同口径）。
			 */
			const enterOneHop = (id) => {
				const nodeId = asText(id);
				if (nodeId === null || nodeIndex.has(nodeId) === false) return;
				const next = oneHopTiers(appliedTiers);
				setAppliedTiers(next);
				setDraftTiers(next);
				if (frozen === true) {
					setSelectedId(nodeId);
					setNotice("已固定：双击只改了选中节点，未切换中心与可见集合；点「已固定」解除后再双击进入 1 跳视图。");
					return;
				}
				const oneHopEntry = historyEntryModel({ from: center, to: nodeId, frozen: false });
				if (oneHopEntry.push === true) pushHistory(oneHopEntry.id);
				setCenterId(nodeId);
				setSelectedId(nodeId);
				setNotice("已进入 1 跳（直接邻居）视图 · 中心 " + nodeId);
			};
			/* #C3：「固定」—— 钉住当前中心 / 可见集合 / 强度；再点一次解除，并把中心切到当前选中。 */
			const toggleFreeze = () => {
				if (frozen === true) {
					const next = unfreezeCenter({ selectedId, frozenCenter });
					setFrozen(false);
					setFrozenSnapshot(null);
					setFrozenCenter(null);
					if (next !== null && next !== center && nodeIndex.has(next)) {
						setCenterId(next);
						setSelectedId(next);
						setNotice("已解除固定：中心切到当前选中节点 " + next + "（不写回退栈，避免假回退条目）。");
					} else {
						setNotice("已解除固定：沿用固定时的中心 " + (center ?? "无") + "。");
					}
					return;
				}
				setFrozen(true);
				setUnfoldAll(false);
				setFrozenCenter(center);
				setFrozenSnapshot({ nodes: pruned.nodes, edges: pruned.edges, center, strengths });
				setNotice("已固定：当前中心与可见集合被钉住，点其他节点只改选中；再点一次「已固定」解除。");
			};
			/* #10：ESC 一次只做一件事 —— 明细浮窗 > 层级卡片 > 回退中心；都没有就无动作。 */
			React.useEffect(() => {
				if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
				const onKeyDown = (event) => {
					if (event.key !== "Escape") return;
						const action = escapeAction({
							settingsOpen: settingsOpen === true,
							infoOpen: info.open === true,
							tierOpen: tierPopupOpen === true,
							canBack: historyRef.current.length > 0
						});
						if (action === "close-settings") setSettingsOpen(false);
						else if (action === "close-info") setInfo((previous) => ({ ...previous, open: false }));
						else if (action === "close-tier") setTierPopupOpen(false);
						else if (action === "back") goBack();
				};
				window.addEventListener("keydown", onKeyDown);
				return () => window.removeEventListener("keydown", onKeyDown);
				}, [settingsOpen, info.open, tierPopupOpen]);
			/* #1：双击或长按 1 秒才开层级卡片；打开时回显「已生效」的层级（#6-a 的另一半）。 */
			const openTierCard = (id) => {
				const next = asText(id);
				if (next !== null) {
					const tierEntry = historyEntryModel({ from: centerId, to: next, frozen: false });
					if (tierEntry.push === true) pushHistory(tierEntry.id);
					setCenterId(next);
					setSelectedId(next);
				}
				setDraftTiers(appliedTiers);
				setTierPopupOpen(true);
				setNotice(null);
			};
			/* C1-2：一次点掉全部 8 个收窄源（定义见 showAllPlan）；旧实现只清 connectedOnly + 层级档，
			   固定快照 / 淡化隐藏 / 折叠上限 / 类型 / 高亮 / 追踪都没动 ⇒ 点了画布不变，看起来就是"失效"。 */
			const showAll = () => {
				const plan = showAllPlan({ filters, appliedTiers, frozen, hideFaded });
				setFilters(plan.filters);
				setAppliedTiers(plan.tiers);
				setDraftTiers(plan.tiers);
				setFrozen(false);
				setFrozenCenter(null);
				setFrozenSnapshot(null);
				setHideFaded(false);
				setUnfoldAll(true);
				setTierPopupOpen(false);
				setNotice(plan.notice);
			};
			/* C1-2：任何收窄动作都撤掉"本次不折叠"的豁免（否则用户以为还在全量，其实折叠豁免一直生效）。 */
			const setFiltersNarrowing = (next) => {
				setUnfoldAll(false);
				setFilters(next);
			};
			const onSearchPick = (node) => {
				if (node === null || node === undefined) return;
				pickCenter(node.id);
				setNotice("搜索命中：" + (TYPE_LABEL[node.type] ?? node.type) + " · " + (displayNodeLabel(node) ?? node.label) + "（已设为中心；双击节点或长按 1 秒开层级卡片）");
			};

			const nodeCounts = summary && summary.node_counts ? summary.node_counts : null;
			const edgeCounts = summary && summary.edge_counts ? summary.edge_counts : null;
			const dataDir = summary && typeof summary.root === "string"
				? summary.root + "/scholar_graph/data"
				: "<knowledge base>/scholar_graph/data";
			const summaryErrors = summary && Array.isArray(summary.errors) ? summary.errors : [];
			const graphError = state.errors && typeof state.errors.graph === "string" ? state.errors.graph : null;
			const centerNode = center === null ? null : nodeIndex.get(center) ?? null;
			const refreshModel = refreshButtonModel(refreshRun);
			/* Q-G8：全部追踪节点数（活追踪表优先；读失败退回快照值，不假装 0）。作用域文案要用它。 */
			const trackedCount = React.useMemo(() => {
				if (trackingLive.index instanceof Map) {
					let count = 0;
					for (const value of trackingLive.index.values()) {
						if (value === true) count += 1;
					}
					return count;
				}
				const nodes = state.graph && Array.isArray(state.graph.nodes) ? state.graph.nodes : [];
				return nodes.filter((node) => node && node.tracking === true).length;
			}, [trackingLive.index, state.graph]);
			/* Q-G8：作用域 = 选中的作者/论文优先；没有选中才 = 全部追踪节点。 */
			const refreshScope = React.useMemo(
				() => refreshScopeModel({ selectedNode: selected, trackedCount }),
				[selected, trackedCount]
			);
			const closeProposals = () => {
				setProposalsView({ open: false, loading: false, data: null, error: null });
			};
			/* Q-G8：开着就收起；否则按当前作用域拉一次只读提案摘要（不写盘、不新增持久化键）。 */
			const openProposals = (scope) => {
				if (proposalsView.open === true) {
					closeProposals();
					return;
				}
				setProposalsView({ open: true, loading: true, data: null, error: null });
				fetchProposals(scope, PROPOSALS_LIMIT)
					.then((data) => { setProposalsView({ open: true, loading: false, data, error: null }); })
					.catch((error) => {
						const message = error && typeof error.message === "string" ? error.message : "读取提案失败";
						setProposalsView({ open: true, loading: false, data: null, error: { message } });
					});
			};


			/* C3-1：右栏 tab 里挂同一个页面组件（compact）—— 隐藏只在主面板才有意义的头 / 统计 / 路径 / 底栏卡片。 */
			const compact = pageProps.compact === true;
			/* C3-2：「图谱 | 添加节点」子页签。新增是低频、大表单的导入流程，与高频检索分离，避免误触。 */
			const activePane = panelTab === "add" ? "add" : "graph";
			/**
			 * C3-2 第 4 条：加入图谱成功后的刷新 + 选中高亮。
			 * 图数据在共享 store 里（右栏 tab 是同一份），reload() 广播给所有挂载实例；
			 * 只有当前 graph 快照里真有该 id 才把它设为中心 / 选中 —— 不假装选中一个还没进图的节点。
			 */
			const onNodesAdded = (nodeIds) => {
				const list = Array.isArray(nodeIds) ? nodeIds.filter((id) => typeof id === "string" && id !== "") : [];
				if (list.length === 0) return;
				reload();
				setTrackingReload((count) => count + 1);
				const known = list.filter((id) => nodes.some((node) => node.id === id));
				const target = known.length > 0 ? known[known.length - 1] : list[list.length - 1];
				setSelectedId(target);
				if (known.length > 0) setCenterId(target);
				setNotice("已加入 " + String(list.length) + " 个节点（" + list.join("、") + "）：图数据已刷新"
					+ (known.length > 0
						? "，并已选中 " + target
						: "；这些节点要等 graph.json 重建后才出现在图上（已记下 id " + target + "）"));
			};
			const panes = splitPanes(splitRatio);
			return h("div", { className: "sgg-root", "data-dsh-scholar-graph-view": "" },
				compact ? null : h("div", { className: "sgg-header" },
					h("div", null,
						h("div", { className: "sgg-titleRow" },
							h("h1", { className: "sgg-title" }, PANEL_LABEL),
							h(SettingsGearButton, {
								open: settingsOpen,
								onClick: () => { setSettingsOpen((previous) => previous !== true); }
							})
						),
						h("p", { className: "sgg-subtitle" }, "Scholar Graph 视图：paper / author / institution 节点图、高亮期刊呼吸环与节点详情；写入一律走 CAS 路由（字段 / 正文 / 追踪 / 期刊 / 视图状态）。")
					),
					h("div", { className: "sgg-toolbar" },
						state.loadedAt === null ? null : h("span", { className: "sgg-subtitle" }, "读取于 " + state.loadedAt.replace("T", " ").slice(0, 19)),
						h(RightbarOpenAction),
						/* 面板右上角齿轮 —— 打开设置悬浮窗（图形复用 DSH 左下角设置图标的形制）。 */
						/* C3-2 第 1 条：顶栏直达入口 —— 点一下切到「添加节点」子页签。 */
						h("button", {
							type: "button",
							className: "sgg-button",
							"data-role": "add-node-entry",
							"data-pane": activePane,
							"aria-pressed": activePane === "add" ? "true" : "false",
							title: "直达「添加节点」子页签：单条 / 批量 / 从文件导入 → 查重 → 加入图谱",
							onClick: () => { setPanelTab(activePane === "add" ? "graph" : "add"); }
						}, "＋ 添加节点"),
						h("button", {
							type: "button",
							className: "sgg-button",
							disabled: state.loading,
							onClick: () => { reload(); }
						}, state.loading ? "读取中…" : "刷新")
					)
				),
					/* 面板只留图谱 —— 原「图谱 | 设置」两个页签与设置页签内容已搬进齿轮悬浮窗。 */
					h("div", { className: "sgg-paneBody", "data-pane": activePane },
						/* C3-2：面板内的子页签条（图谱 | 添加节点）—— 顶栏「＋ 添加节点」直达第二页。 */
						h("div", { className: "sgg-paneTabs", role: "tablist" },
							h("button", {
								type: "button",
								className: "sgg-paneTab",
								role: "tab",
								"data-tab": "graph",
								"data-active": activePane === "graph" ? "1" : "0",
								"aria-selected": activePane === "graph" ? "true" : "false",
								onClick: () => { setPanelTab("graph"); }
							}, "图谱"),
							h("button", {
								type: "button",
								className: "sgg-paneTab",
								role: "tab",
								"data-tab": "add",
								"data-active": activePane === "add" ? "1" : "0",
								"aria-selected": activePane === "add" ? "true" : "false",
								onClick: () => { setPanelTab("add"); }
							}, "添加节点")
						),
						/* 两个页签只挂一个：画布在 display:none 下量不到尺寸，绝不能用 CSS 藏。 */
						activePane === "add" ? h(AddNodePane, { onAdded: onNodesAdded }) : h(React.Fragment, null,
				summaryErrors.map((entry, index) => h("div", {
					key: "err-" + index,
					className: "sgg-notice",
					"data-tone": "warn"
				}, (entry.scope ?? "source") + "：" + (entry.code ?? "error") + " — " + (entry.message ?? ""))),
				notice === null ? null : h("div", { className: "sgg-notice", "data-tone": "info" }, notice),
				/* #13：三张统计卡可点击，点开同一浮窗的三个页签（数值语义不变）。 */
				compact ? null : h("div", { className: "sgg-stats" },
					h(StatEntry, {
						tab: "nodes",
						label: "节点",
						value: nodeCounts ? nodeCounts.total : nodes.length,
						hint: nodeCounts && nodeCounts.by_type ? Object.keys(nodeCounts.by_type).length + " 种类型" : null,
						active: info.open === true && info.tab === "nodes",
						onClick: () => setInfo({ open: true, tab: "nodes" })
					}),
					h(StatEntry, {
						tab: "edges",
						label: "边",
						value: edgeCounts ? edgeCounts.total : edges.length,
						hint: edgeCounts && edgeCounts.by_type ? Object.keys(edgeCounts.by_type).length + " 种类型" : null,
						active: info.open === true && info.tab === "edges",
						onClick: () => setInfo({ open: true, tab: "edges" })
					}),
					h(StatEntry, {
						tab: "journals",
						label: "高亮期刊（active）",
						value: journalIndex.counts.active,
						/* #5：这张卡的提示改回「名单文件路径」；呼吸环命中的统计搬进浮窗的「高亮期刊」页签。 */
						hint: "名单文件 " + (summary && summary.journals_path ? summary.journals_path : "config/journals_highlight.md"),
						active: info.open === true && info.tab === "journals",
						onClick: () => setInfo({ open: true, tab: "journals" })
					})
				),
				compact ? null : h("div", { className: "sgg-path" },
					h("span", null, "数据目录 ", h("span", { className: "sgg-mono" }, dataDir)),
					h("span", null, "快照文件 ", h("span", { className: "sgg-mono" }, summary ? summary.graph_path : "scholar_graph/data/graph.json")),
					h("span", null, "期刊名单 ", h("span", { className: "sgg-mono" }, summary ? summary.journals_path : "config/journals_highlight.md")),
					summary && summary.generated_at ? h("span", null, "快照生成于 ", h("span", { className: "sgg-mono" }, summary.generated_at)) : null
				),
				h("div", { className: "sgg-graphTools" },
					h(SearchBox, { nodes: filtered.nodes, onPick: onSearchPick }),
					h("button", {
						type: "button",
						className: "sgg-button sgg-refreshButton",
						"data-role": "refresh-tracking",
						/* Q-G8：作用域挂在按钮上，供人肉核对与断言（node = 当前选中节点 / all = 全部追踪节点）。 */
						"data-scope": refreshScope.scope,
						"data-running": refreshModel.disabled ? "1" : "0",
						disabled: refreshModel.disabled,
						title: refreshScopeText(refreshScope) + "；" + refreshModel.hint,
						onClick: () => { runRefreshTracking(refreshScope); }
					}, refreshModel.label),
					h("span", {
						className: "sgg-subtitle sgg-refreshSummary",
						"data-tone": refreshRun.error === null ? "info" : "error"
					}, refreshSummaryText(refreshRun)),
					/* Q-G8：只读「查看提案」入口 —— 摘要 + 文件相对路径，点条目不自造查看器。 */
					h("button", {
						type: "button",
						className: "sgg-button",
						"data-role": "view-proposals",
						"aria-pressed": proposalsView.open === true ? "true" : "false",
						title: "只读：查看最近提案摘要（GET /api/scholar-graph/proposals）。" + proposalsNote(null),
						onClick: () => { openProposals(refreshScope); }
					}, proposalsView.open === true ? "收起提案" : "查看提案"),
					proposalsView.open === true ? h(ProposalsPanel, { view: proposalsView, onClose: closeProposals }) : null,
					/* 把被淡化（alpha < 1）的节点 / 边一键切到 0；再点恢复滑杆设定值。 */
					h("button", {
						type: "button",
						className: "sgg-button",
						"data-role": "hide-faded",
						"data-on": hideFaded ? "1" : "0",
						"aria-pressed": hideFaded ? "true" : "false",
						title: hideFaded ? "当前：被淡化的节点 / 边已切到 0（不可点击）；点一下恢复滑杆设定值" : "把被淡化（半透明）的节点 / 边切到 0；再点一下恢复",
						onClick: () => { setHideFaded((previous) => previous !== true); }
					}, hideFaded ? "恢复淡化" : "隐藏淡化"),
					h("span", { className: "sgg-subtitle" }, centerNode === null
						? "当前中心：无"
						: "当前中心：" + (TYPE_LABEL[centerNode.type] ?? centerNode.type) + " · " + centerNode.label + "（单击任一节点可切换）")
					/* Q-E1 ②：剪完为 0 时保底只显示中心，并明确告诉用户下一步怎么放宽。 */,
					tiered.counts && tiered.counts.empty === true ? h("span", { className: "sgg-subtitle sgg-tierEmptyHint", "data-role": "tier-empty-hint" }, "当前等级筛选下没有可显示的邻居，试试放宽等级或关闭过滤。") : null
				),
				h(Filters, {
					filters,
					counts: filtered.counts,
					setFilters: setFiltersNarrowing,
					centerId: center,
					edgeCounts: { shown: pruned.edges.length, total: edges.length, hidden: edgeModel.hidden },
					onOpenTiers: () => { setDraftTiers(appliedTiers); setTierPopupOpen(true); },
					onShowAll: showAll,
					hop: appliedTiers.hop,
					hopActive: appliedTiers.hopActive === true,
					/* #5：空串 = 不限（全部）；1/2/3/5 = 进入该跳局部视图（首次选 1 跳即生效，不需先切 2 再切回）。 */
					onHop: (value) => {
						const next = hopFromSelect(value, appliedTiers);
						setUnfoldAll(false);
						setAppliedTiers(next);
						setDraftTiers(next);
					},
					viewActive: viewNarrowed
				}),
				tierPopupOpen === false ? null : h("div", { className: "sgg-popupBackdrop" },
					h(TierPopup, {
						tiers: draftTiers,
						counts: tierCountsNow,
						trackingNode: centerNode,
						onTrackingSaved: () => { reload(); setTrackingReload((count) => count + 1); },
						onChange: setDraftTiers,
						onConfirm: () => { setUnfoldAll(false); setAppliedTiers(draftTiers); setTierPopupOpen(false); },
						onCancel: () => { setTierPopupOpen(false); setNotice("已取消层级过滤：图仍显示当前全部节点。"); }
					})
				),
				/* #13：节点 / 边 / 高亮期刊的完整信息全部收进浮窗（原独立的期刊名单区块已移除）。 */
				h(GraphInfoPopover, {
					open: info.open,
					tab: info.tab,
					onTab: (tab) => { setInfo({ open: true, tab }); },
					onClose: () => { setInfo({ open: false, tab: info.tab }); },
					nodes,
					edges,
					rows,
					/* #5：入口卡删除后，这两项统计改由浮窗「高亮期刊」页签显示。 */
					journalStats: {
						active: journalIndex.counts.active,
						total: rows.length,
						breath: String(filtered.counts.highlightShown) + " 个可见节点 · " + (breath.mode === "animated" ? "动态" : breath.mode === "static" ? "静态降级（" + breath.reason + "）" : "无高亮")
					},
					onSaved: () => { reload(); setTrackingReload((count) => count + 1); }
				}),
				h(GraphSection, {
					graph: state.graph,
					loading: state.loading,
					graphError,
					onRetry: () => { reload(); },
					viewStateLoaded: viewState.loaded === true,
					render: () => h("div", { className: "sgg-graphColumn" },
						h("div", { className: "sgg-graphWrap", style: { "--sgg-graph-h": resolvedHeight + "px" } },
						/* #12：左栏画布 / 右栏详情的宽度由拖拽分隔条控制（比例持久化），高度由同一行拉伸绑定。 */
						h("div", { className: "sgg-canvasPane", style: { flexGrow: panes.canvas } },
							h(GraphCanvas, {
								/* #C3：固定期间换成冻结快照（点节点只改选中，图不重排）。 */
								nodes: canvasNodes,
								edges: canvasEdges,
								breath,
								selectedId,
								onSelect: setSelectedId,
								onCenter: pickCenter,
								/* #5：双击 = 设为中心 + 进入 1 跳视图（长按 1 秒仍是层级卡片）。 */
								onEnterOneHop: enterOneHop,
								onOpenTierCard: openTierCard,
								view,
								centerId: canvasCenter,
								strengths: canvasStrengths,
									/* #C1-a：视觉权重与「是否分级」；#C3：分区布局与固定态；P：七项显示设置 + 「隐藏淡化」。 */
									weights,
									display,
									hideFaded,
								graded,
								partition,
								frozen,
								onToggleFreeze: toggleFreeze,
								trackedIds,
								tiers: appliedTiers,
								tierCounts: tierCountsNow,
								onToggleTier: (level) => {
									const has = appliedTiers.levels.includes(level);
									const levels = has ? appliedTiers.levels.filter((entry) => entry !== level) : appliedTiers.levels.concat(level);
									setAppliedTiers({ ...appliedTiers, levels });
								},
								folded: pruned.folded,
								initialZoom: restoredZoom,
								initialPins: restoredPins,
								onViewport: setViewport,
								canBack,
								onBack: goBack
							})
						),
						h(SplitHandle, { ratio: splitRatio, onDrag: setSplitRatio }),
						h("div", { className: "sgg-detailPane", style: { flexGrow: panes.detail } },
							h(NodeDetail, {
								node: selected,
								edgeRows,
								nodeIndex,
								onPickCenter: pickCenter,
								onSaved: () => { reload(); setTrackingReload((count) => count + 1); },
								openResource: pageProps.openResource,
								sessionId: pageProps.sessionId
							})
						)
						),
						/* #8：竖向拖拽柄 —— 拖高画布与右侧信息栏（同一 --sgg-graph-h，两栏恒等高）。 */
						h(HeightHandle, { height: graphHeight, viewportHeight: viewportH, onResize: setGraphHeight })
					)
				}),
				/* #8：两块同一横排（窄屏换行）。#5 已删掉「高亮期刊（入口卡）」：期刊名单与搜索只在浮窗里，
				 * 统计条也在浮窗页签内，这里不再留空槽。 */
				compact ? null : h("div", { className: "sgg-board" },
					h("div", { className: "sgg-card", "data-card": "service-status" }, h(ServiceStatusSection, { state: serviceStatus })),
					h("div", { className: "sgg-card", "data-card": "model-routes" }, h(ModelRoutesSection, { state: modelRoutes }))
				)
						)
					),
				/* 设置悬浮窗 —— 挂在根节点下，覆盖面板内容。 */
				h(SettingsDialog, {
					open: settingsOpen === true,
					display,
					displayError,
					onDisplay: (key, value) => {
						const next = normalizeDisplayView(Object.assign({}, display, { [key]: value }));
						setDisplay(next);
						setDisplayError(null);
						setNotice("显示设置已更新：随视图状态写入 view.json（#sgv:display 哨兵，刷新后保持）。");
					},
					onClose: () => { setSettingsOpen(false); },
					weights,
					/* C2-6：跟踪数量（GET/POST /display-limits）。 */
					limits: displayLimits.state,
					onSaveLimit: saveTrackingLimit,
					hostOpacity: display.nodeOpacity,
					onWeights: (next) => {
						setWeights(normalizeWeightSettings(next));
						setNotice("节点视觉权重已更新：随视图状态写入 view.json（刷新后保持）。");
					},
					savedText: viewState.status.savedAt === null
						? "尚未写入（改动后随视图状态保存；localStorage 不是真源）"
						: "已保存于 " + new Date(viewState.status.savedAt).toLocaleTimeString() + "（view.json 的 pins 哨兵 #sgv:weights / #sgv:display）",
					error: viewState.status.error
				})
			);
		}

		function ScholarGraphIcon(props) {
			const dimension = typeof props.size === "number" ? props.size : 16;
			return h("svg", {
				"data-dsh-panel-entry": PANEL_ID,
				viewBox: "0 0 16 16",
				width: dimension,
				height: dimension,
				fill: "none",
				stroke: "currentColor",
				strokeWidth: "1.3",
				strokeLinecap: "round",
				strokeLinejoin: "round",
				"aria-hidden": "true"
			},
				h("circle", { cx: "8", cy: "3.6", r: "1.9" }),
				h("circle", { cx: "3.6", cy: "12", r: "1.9" }),
				h("circle", { cx: "12.4", cy: "12", r: "1.9" }),
				h("path", { d: "M7.05 5.25 4.55 10.35M8.95 5.25l2.5 5.1M5.5 12h5" })
			);
		}

		/* ===================== native right sidebar tab (2b-1c) ===================== */

		/**
		 * The body the right column renders for our tab type. A thin wrapper only:
		 * ScholarGraphPage stays the single implementation (no second page, no second
		 * stylesheet), the box exists just because the column, not the page, scrolls.
		 */
		function ScholarGraphRightPane(props) {
			const paneProps = props === null || props === undefined ? {} : props;
			/* sidebar.right.pane.tab is a session-scope keyed seat: the host injects
				 useTabInfo (hookContext.hooks.tabInfo) and spreads the binding's sessionId. */
			let tabInfo = null;
			if (typeof paneProps.useTabInfo === "function") {
				try {
					tabInfo = paneProps.useTabInfo();
				} catch {
					tabInfo = null;
				}
			}
			/* useTabInfo() returns { sidebar, panel, tab }; the tab-bound actions live on tab.actions. */
			const tabContext = tabInfo !== null && tabInfo !== undefined && tabInfo.tab !== null && typeof tabInfo.tab === "object" ? tabInfo.tab : null;
			const actions = tabContext !== null && tabContext.actions !== null && typeof tabContext.actions === "object" ? tabContext.actions : null;
			const openResource = actions !== null && typeof actions.openResource === "function"
				? (address, options) => actions.openResource(address, options)
				: null;
			const sessionId = typeof paneProps.sessionId === "string" && paneProps.sessionId !== "" ? paneProps.sessionId : null;
			return h("div", { className: "sgg-rightbarBox", "data-dsh-scholar-graph-rightbar": RIGHTBAR_ID },
				h(ScholarGraphPage, { openResource, sessionId })
			);
		}

		/* ---- 右栏承载整张「追踪节点图」（与主面板同一份数据源 / 视图状态） ---- */

		/**
		 * 右栏 tab 里的「打开文件」（C3-1 第 5 条）。
		 * NodeDetail 在主面板拿的是宿主注入的 openResource(address)；右栏 tab 里没有那个 action，
		 * 所以这里把会话内资源地址还原成绝对路径，再交给 better-sidebar 的 editor 页签 ——
		 * 仍然是「在会话右栏打开」，不自造查看器、不弹新窗口。
		 */
		function absPathFromAddress(address) {
			if (typeof address !== "string" || address === "") return null;
			const prefix = "dsh-resource://file/session/";
			if (address.indexOf(prefix) !== 0) return null;
			const rest = address.slice(prefix.length);
			const slash = rest.indexOf("/");
			if (slash <= 0) return null;
			const segments = rest.slice(slash + 1).split("/").filter((entry) => entry !== "");
			if (segments.length === 0) return null;
			try {
				/* 首段是绝对路径的编码形式（%2Fkb%2F...），解出来自带前导斜杠，别再补一个（否则 //kb/...）。 */
				return "/" + segments.map((entry) => decodeURIComponent(entry)).join("/").replace(/^\/+/, "");
			} catch {
				return null;
			}
		}

		/** 文件名兜底标题（不带路径），给右栏 tab 的 title 用。 */
		function fileTitleOfPath(absPath) {
			if (typeof absPath !== "string" || absPath === "") return PDF_TITLE_FALLBACK;
			const parts = absPath.split("/").filter((entry) => entry !== "");
			return parts.length === 0 ? PDF_TITLE_FALLBACK : parts[parts.length - 1];
		}

		/**
		 * 右栏 tab 内的 openResource 替身：地址 → 绝对路径 → better-sidebar.openTab({type:"editor"})。
		 * 返回形状与 openPdfInSidebar 一致（{ok,message,seed}），按钮的置灰逻辑因此不用改。
		 */
		function graphTabOpenFile(address) {
			const absPath = absPathFromAddress(address);
			if (absPath === null) {
				return { ok: false, message: "这条地址不是会话内文件，无法在右栏打开：" + String(address), seed: null };
			}
			const result = openPdfInSidebar({ ok: true, absPath, title: fileTitleOfPath(absPath), type: PDF_TAB_TYPE });
			if (result.ok === true) return result;
			return { ok: false, message: result.message === null ? BETTER_SIDEBAR_MISSING_HINT : result.message, seed: result.seed };
		}

		/**
		 * Body of the native right-column tab (better-sidebar "ui-scholar-graph:details").
		 *
		 * C3-1：这里挂的是**整张追踪节点图** —— 与主面板同一个组件（ScholarGraphPage compact），
		 * 同一份共享 store（graph 数据切片 + view 切片），所以选中 / 中心 / 层级 / 显示设置天然同步，
		 * 不存在第二份真源；两处画布各自量自己的容器尺寸（GraphCanvas 内部量尺寸，不写死宽高）。
		 * visible 为 false（页签未激活 / 面板关闭）时不挂页面：不取数、不跑画布。
		 */
		function ScholarGraphDetailPane(props) {
			const paneProps = props === null || props === undefined ? {} : props;
			const visible = paneProps.visible !== false;
			if (visible !== true) {
				return h("div", { className: "sgg-detailTab", "data-visible": "0", "data-dsh-scholar-graph-detail-tab": DETAIL_TAB_ID },
					h("div", { className: "sgg-emptyTitle" }, DETAIL_TAB_TITLE),
					h("div", { className: "sgg-emptyHint" }, DETAIL_TAB_HIDDEN_HINT));
			}
			const scope = paneProps.scope !== null && typeof paneProps.scope === "object" ? paneProps.scope : null;
			const sessionId = typeof paneProps.sessionId === "string" && paneProps.sessionId !== ""
				? paneProps.sessionId
				: (scope !== null && typeof scope.sessionId === "string" && scope.sessionId !== "" ? scope.sessionId : null);
			return h("div", { className: "sgg-detailTab", "data-visible": "1", "data-dsh-scholar-graph-detail-tab": DETAIL_TAB_ID },
				h(ScholarGraphPage, { openResource: graphTabOpenFile, sessionId, compact: true })
			);
		}


		/**
		 * Register the detail tab on dsh-better-sidebar, softly: no service => the plugin boots
		 * exactly as before (better-sidebar is never a hard dependency, no bottomOnly flag, so
		 * the id also becomes a native DSH right-column tab type). registerTab throws on a
		 * duplicate id, hence the disposer it returns is handed to effect() like any other.
		 */
		function applyDetailTab(ctx) {
			if (ctx === null || ctx === undefined || typeof ctx.inject !== "function") return;
			ctx.inject(DETAIL_TAB_DEPS, (native) => {
				const service = native === null || native === undefined ? null : native.betterSidebar;
				if (service === null || service === undefined || typeof service.registerTab !== "function") {
					/* 依赖解析到了但服务缺席：把句柄清掉，按钮与 tab 都按「没有服务」降级。 */
					betterSidebarService = null;
					return;
				}
				betterSidebarService = service;
				native.effect(() => service.registerTab({
					id: DETAIL_TAB_ID,
					title: DETAIL_TAB_TITLE,
					description: DETAIL_TAB_DESCRIPTION,
					order: DETAIL_TAB_ORDER,
					single: true,
					/* C3-1 第 2 条：页签图标与左侧栏入口同一份 SVG 源（ScholarGraphIcon），
					 * better-sidebar 的 TabDescriptor.icon 支持 (size) => ReactNode。 */
					icon: (size) => h(ScholarGraphIcon, { size }),
					component: ScholarGraphDetailPane
				}), "scholar-graph: better-sidebar detail tab");
				native.effect(() => () => {
					if (betterSidebarService === service) betterSidebarService = null;
				}, "scholar-graph: better-sidebar service");
			});
		}

		/**
		 * The navigation half of client-ui-sidebar-right, set only while both services
		 * exist and this plugin is mounted; also the only thing the left page's button reads.
		 */
		let rightbarBridge = null;

		function rightbarMounted() {
			if (rightbarBridge === null) return false;
			const mounted = rightbarBridge.mounted;
			if (mounted === undefined || mounted === null || typeof mounted.getSnapshot !== "function") return false;
			try {
				return mounted.getSnapshot() !== undefined;
			} catch {
				return false;
			}
		}

		/**
		 * Open our tab in the right column. The controller is written for "the Session on
		 * screen": with no Session mounted it throws `no session surface is mounted`, so
		 * every failure becomes a readable line instead of a dead button or a console error.
		 */
		function openRightbarTab() {
			if (rightbarBridge === null) {
				return { ok: false, message: "右侧栏服务未就绪（宿主未加载 client-ui-sidebar-right）" };
			}
			if (typeof rightbarBridge.openTab !== "function") {
				return { ok: false, message: "右侧栏服务缺少 openTab，契约可能已变更" };
			}
			if (!rightbarMounted()) {
				return { ok: false, message: RIGHTBAR_UNMOUNTED_HINT };
			}
			try {
				rightbarBridge.openTab(RIGHTBAR_KIND);
				return { ok: true, message: null };
			} catch (error) {
				return { ok: false, message: "打开右栏失败：" + (error !== null && error !== undefined && error.message ? error.message : String(error)) };
			}
		}

		function useRightbarMounted() {
			const [mounted, setMounted] = React.useState(rightbarMounted);
			React.useEffect(() => {
				const store = rightbarBridge === null ? undefined : rightbarBridge.mounted;
				if (store === undefined || store === null || typeof store.subscribe !== "function") return undefined;
				const sync = () => setMounted(rightbarMounted());
				const dispose = store.subscribe(sync);
				sync();
				return typeof dispose === "function" ? dispose : undefined;
			}, []);
			return mounted;
		}

		function RightbarOpenAction() {
			const mounted = useRightbarMounted();
			const [message, setMessage] = React.useState(null);
			const open = () => {
				const result = openRightbarTab();
				setMessage(result.ok ? null : result.message);
			};
			const note = message !== null ? message : mounted ? null : RIGHTBAR_UNMOUNTED_HINT;
			return h("div", { className: "sgg-rightbarAction" },
				h("button", {
					type: "button",
					className: "sgg-button",
					"data-dsh-rightbar-open": RIGHTBAR_ID,
					disabled: !mounted,
					title: mounted ? "在右侧栏打开 Scholar Graph" : RIGHTBAR_UNMOUNTED_HINT,
					onClick: open
				}, "在右栏打开"),
				note === null ? null : h("span", {
					className: "sgg-subtitle",
					"data-tone": message === null ? "hint" : "error"
				}, note)
			);
		}

		/**
		 * Mount the sidebar row and the page. Both seats belong to shell plugins, so
		 * each registration is wrapped in slots.inject: it runs only once the owning
		 * entry declares the seat, and a shell without the seat leaves this plugin
		 * simply absent instead of failing boot.
		 */

		/* ======================================================================
		 * 知识库（Knowledge Base）—— 主面板、顶部页签、左侧栏与插件设置卡
		 *
		 * 设计约束（与 scholar-graph 面板一致的承载方式）：
		 *   - 左侧栏一行：id = KB_ID，点开主面板；顶部 conversation.view 再挂一个
		 *     「知识库」页签，两个入口渲染同一个 KbShellPage（只注册一次实现）。
		 *   - 每个页签都是**插件内的一个 bundle**：lib/client.js 里一个自包含的
		 *     Tab 组件 + 自己的数据端点 + 自己的空态/错误态；shell 只负责枚举
		 *     KB_TABS 并渲染当前项。页签的启用/默认项由宿主设置卡写盘
		 *     （~/.dsh/storages/knowledge-base/config.json），不是 localStorage。
		 *   - 知识库本体只由宿主路由读写（/api/scholar-graph/kb-*）：写动作只有
		 *     两条，都转交已经拥有 CAS+锁+审计的脚本（accept_review.py /
		 *     build_index.py），前端从不直接改 Markdown。
		 * ====================================================================== */

		const KB_ID = "kb";
		const KB_LABEL = "知识库";
		const KB_ORDER = 30;
		const KB_PACKAGE = "dsh-knowledge-base-plugin";
		const KB_VIEW_ID = "dsh-knowledge-base-plugin/view";
		const KB_VIEW_ORDER = 40;
		const KB_PREF_KEY = "dsh-kb.view.v1";
		const KB_COMPARE_DEFAULT_LINES = 400;

		/** 页签清单。id 同时是设置卡里的开关键，改名会让已保存的设置失效。 */
		const KB_TABS = Object.freeze([
			Object.freeze({ id: "overview", label: "概览" }),
			Object.freeze({ id: "review", label: "审阅队列" }),
			Object.freeze({ id: "literature", label: "文献库" }),
			Object.freeze({ id: "compare", label: "原文对照" }),
			Object.freeze({ id: "inbox", label: "入库管理" }),
			Object.freeze({ id: "diagnostics", label: "体检" }),
			Object.freeze({ id: "graph", label: PANEL_LABEL })
		]);
		const KB_TAB_BY_ID = new Map(KB_TABS.map((tab) => [tab.id, tab]));

		/** 跨页签跳转总线：文献库点「原文对照」时把 citekey 带过去。 */
		const kbNav = { tab: null, citekey: null, listeners: new Set() };
		function kbOpenTab(tab, citekey) {
			if (KB_TAB_BY_ID.has(tab) === false) return;
			kbNav.tab = tab;
			kbNav.citekey = typeof citekey === "string" && citekey.length > 0 ? citekey : null;
			for (const listener of [...kbNav.listeners]) {
				try {
					listener();
				} catch (error) {
					console.warn("[knowledge-base] nav listener failed:", error);
				}
			}
		}

		function readKbPref() {
			try {
				const raw = window.localStorage.getItem(KB_PREF_KEY);
				const parsed = raw === null ? null : JSON.parse(raw);
				return parsed !== null && typeof parsed === "object" ? parsed : {};
			} catch {
				return {};
			}
		}

		function writeKbPref(patch) {
			try {
				const next = Object.assign({}, readKbPref(), patch === null || patch === undefined ? {} : patch);
				window.localStorage.setItem(KB_PREF_KEY, JSON.stringify(next));
			} catch {
				/* 隐私模式：偏好存不下不影响使用 */
			}
		}

		/* ------------------------------ 数据层 ------------------------------ */

		function kbQueryString(params) {
			const query = new URLSearchParams();
			const source = params === null || params === undefined ? {} : params;
			for (const key of Object.keys(source)) {
				const value = source[key];
				if (value === undefined || value === null || value === "") continue;
				query.set(key, String(value));
			}
			const suffix = query.toString();
			return suffix.length > 0 ? "?" + suffix : "";
		}

		/* Never throws for a logical failure: the host answers {ok,data} or {ok:false,error}. */
		async function kbGet(name, params) {
			const body = await fetchJson("/" + name + kbQueryString(params));
			if (body !== null && typeof body === "object" && body.ok === false) {
				throw new Error(body.error && typeof body.error.message === "string" ? body.error.message : "读取失败");
			}
			return body !== null && typeof body === "object" && body.data !== undefined ? body.data : body;
		}

		async function kbSend(name, payload) {
			const body = await postJson("/" + name, payload === null || payload === undefined ? {} : payload);
			return body !== null && typeof body === "object" && body.data !== undefined ? body.data : body;
		}

		/**
		 * One HTTP read per (name, params) pair, with an explicit reload. `deps` is the
		 * dependency array (same contract as useEffect); pass `null` to stay idle until
		 * the caller flips `enabled`.
		 */
		function useKbQuery(name, params, deps) {
			const stateRef = React.useRef(null);
			if (stateRef.current === null) stateRef.current = { loading: true, data: null, error: null, at: 0 };
			const [state, setState] = React.useState(stateRef.current);
			const serialized = name + kbQueryString(params);
			const aliveRef = React.useRef(true);
			React.useEffect(() => () => {
				aliveRef.current = false;
			}, []);
			const run = React.useCallback((silent) => {
				const mine = { cancelled: false };
				if (silent !== true) {
					setState((previous) => Object.assign({}, previous, { loading: true, error: null }));
				}
				kbGet(name, params)
					.then((data) => {
						if (mine.cancelled) return;
						setState({ loading: false, data, error: null, at: Date.now() });
					})
					.catch((error) => {
						if (mine.cancelled) return;
						setState({ loading: false, data: null, error: error instanceof Error ? error.message : String(error), at: Date.now() });
					});
				return () => {
					mine.cancelled = true;
				};
			}, [serialized]);
			React.useEffect(() => {
				const cleanup = run(false);
				return () => {
					cleanup();
				};
			}, [serialized]);
			return [state, React.useCallback(() => run(true), [serialized])];
		}

		/* ------------------------------ 视觉原子 ------------------------------ */

		function KbButton(props) {
			const p = props === null || props === undefined ? {} : props;
			return h("button", {
				type: "button",
				className: "kb-button" + (p.tone ? " is-" + p.tone : "") + (p.active === true ? " is-active" : ""),
				disabled: p.disabled === true,
				onClick: p.onClick,
				title: p.title
			}, p.children);
		}

		function KbChip(props) {
			const p = props === null || props === undefined ? {} : props;
			return h("span", { className: "kb-chip" + (p.tone ? " is-" + p.tone : "") }, p.children);
		}

		function KbStat(props) {
			const p = props === null || props === undefined ? {} : props;
			return h("div", { className: "kb-stat" + (p.tone ? " is-" + p.tone : "") },
				h("div", { className: "kb-statValue" }, p.value === undefined || p.value === null ? "—" : String(p.value)),
				h("div", { className: "kb-statLabel" }, p.label),
				p.hint === undefined || p.hint === null ? null : h("div", { className: "kb-statHint" }, p.hint)
			);
		}

		function KbSection(props) {
			const p = props === null || props === undefined ? {} : props;
			return h("section", { className: "kb-section" },
				h("div", { className: "kb-sectionHead" },
					h("h2", { className: "kb-sectionTitle" }, p.title),
					p.tools === undefined || p.tools === null ? null : h("div", { className: "kb-sectionTools" }, p.tools)
				),
				p.children
			);
		}

		function KbLoading(props) {
			return h("div", { className: "kb-empty" }, props === undefined || props === null || props.text === undefined ? "读取中…" : props.text);
		}

		function KbErrorBox(props) {
			const p = props === null || props === undefined ? {} : props;
			return h("div", { className: "kb-error" },
				h("div", { className: "kb-errorHead" }, "读取失败"),
				h("div", { className: "kb-errorBody" }, p.message === undefined ? "未知错误" : p.message),
				p.onRetry === undefined ? null : h(KbButton, { tone: "quiet", onClick: p.onRetry }, "重试")
			);
		}

		function KbEmpty(props) {
			const p = props === null || props === undefined ? {} : props;
			return h("div", { className: "kb-empty" }, p.children);
		}

		function KbToneForStatus(status) {
			const value = String(status === undefined || status === null ? "" : status);
			if (value === "ok" || value === "accepted" || value === "done" || value === "yes") return "ok";
			if (value === "needs_review" || value === "pending" || value === "partial" || value === "warn") return "warn";
			if (value === "rejected" || value === "error" || value === "missing") return "danger";
			return "muted";
		}

		/** 只读渲染一段 Markdown：标题/列表/引用有层级，其余按行保留。 */
		function KbMarkdown(props) {
			const p = props === null || props === undefined ? {} : props;
			const source = typeof p.text === "string" ? p.text : "";
			const lines = source.split("\n");
			const limit = typeof p.limit === "number" ? p.limit : lines.length;
			return h("div", { className: "kb-md" }, lines.slice(0, limit).map((line, index) => {
				const key = "kb-md-" + index;
				if (/^#{1,2}\s+/.test(line)) {
					return h("div", { key, className: "kb-mdH2" }, line.replace(/^#+\s+/, ""));
				}
				if (/^#{3,4}\s+/.test(line)) {
					return h("div", { key, className: "kb-mdH3" }, line.replace(/^#+\s+/, ""));
				}
				if (/^\s*[-*+]\s+/.test(line)) {
					return h("div", { key, className: "kb-mdLi" }, line.replace(/^\s*[-*+]\s+/, ""));
				}
				if (/^\s*\d+[.)]\s+/.test(line)) {
					return h("div", { key, className: "kb-mdLi" }, line);
				}
				if (/^>\s?/.test(line)) {
					return h("div", { key, className: "kb-mdQuote" }, line.replace(/^>\s?/, ""));
				}
				if (/^\s*```/.test(line)) {
					return h("div", { key, className: "kb-mdRule" }, "···");
				}
				if (/^\s*$/.test(line)) {
					return h("div", { key, className: "kb-mdGap" });
				}
				if (/^\|/.test(line)) {
					return h("div", { key, className: "kb-mdTableRow" }, line);
				}
				return h("div", { key, className: "kb-mdP" }, line);
			}));
		}

		/* ------------------------------ 概览 ------------------------------ */

		function KbOverviewTab(props) {
			const [state, reload] = useKbQuery("kb-overview", {}, []);
			const data = state.data;
			const go = props !== null && props !== undefined && typeof props.onNavigate === "function" ? props.onNavigate : kbOpenTab;
			if (state.error !== null) return h(KbErrorBox, { message: state.error, onRetry: reload });
			if (state.loading === true || data === null) return h(KbLoading, null);
			const counts = data.counts || {};
			const diag = data.diagnostics || { state: "idle" };
			return h("div", { className: "kb-tab" },
				h("div", { className: "kb-statGrid" },
					h(KbStat, { label: "论文（元数据）", value: counts.papers }),
					h(KbStat, { label: "文献摘要", value: counts.summaries, hint: "缺小节 " + String(data.summaryIssueCount || 0) + " 篇" }),
					h(KbStat, { label: "深度阅读", value: counts.deepReadings }),
					h(KbStat, { label: "待复核", value: counts.pendingReviews, tone: counts.pendingReviews > 0 ? "warn" : "ok", hint: "记录共 " + String(counts.totalReviews || 0) + " 条" }),
					h(KbStat, { label: "入箱 PDF", value: counts.inboxPdfs, hint: "未入账 " + String(counts.inboxNotIngested || 0) + " 个" }),
					h(KbStat, { label: "图谱节点", value: counts.graphNodes, hint: "边 " + String(counts.graphEdges || 0) }),
					h(KbStat, {
						label: "校验",
						value: diag.state === "ready" ? String(diag.errors) + " 错 / " + String(diag.warnings) + " 警" : "未运行",
						tone: diag.state === "ready" && diag.errors > 0 ? "danger" : "muted"
					})
				),
				h(KbSection, { title: "待裁决队列", tools: h(KbButton, { tone: "quiet", onClick: () => go("review", null) }, "去审阅") },
					(data.pending || []).length === 0
						? h(KbEmpty, null, "当前没有 pending 的复核记录。新装配的摘要会出现在这里。")
						: h("div", { className: "kb-list" }, data.pending.map((row) => h("button", {
							key: row.path,
							type: "button",
							className: "kb-listRow",
							onClick: () => go("review", null)
						},
							h("span", { className: "kb-listTitle" }, row.title || row.path),
							h("span", { className: "kb-listMeta" }, (row.created || "") + " · " + (row.target || ""))
						)))
				),
				data.summaryIssueCount > 0 ? h(KbSection, { title: "摘要小节缺口（" + String(data.summaryIssueCount) + "）", tools: h(KbButton, { tone: "quiet", onClick: () => go("literature", null) }, "去文献库") },
					h("div", { className: "kb-list" }, data.summaryIssues.map((row) => h("div", { key: row.path, className: "kb-listRow" },
						h("span", { className: "kb-listTitle" }, row.citekey),
						h("span", { className: "kb-listMeta" }, "缺 " + row.missing.join(" / "))
					)))
				) : null,
				h(KbSection, { title: "最近裁决", tools: h(KbButton, { tone: "quiet", onClick: () => go("review", null) }, "全部记录") },
					(data.recent || []).length === 0
						? h(KbEmpty, null, "还没有裁决记录。")
						: h("div", { className: "kb-list" }, data.recent.map((row) => h("div", { key: row.path, className: "kb-listRow" },
							h("span", { className: "kb-listTitle" }, row.title || row.path),
							h(KbChip, { tone: row.verdict === "accept" ? "ok" : row.verdict === "reject" ? "danger" : "warn" }, row.verdict),
							h("span", { className: "kb-listMeta" }, (row.updated || "") + " · " + (row.reviewedBy || "none"))
						)))
				),
				h("div", { className: "kb-footNote" }, "读取于 " + String(data.generatedAt || "").replace("T", " ").slice(0, 19) + " · 根目录 " + String((data.paths || {}).root || ""))
			);
		}

		/* ------------------------------ 审阅队列 ------------------------------ */

		function KbReviewTab(props) {
			const [filter, setFilter] = React.useState("pending");
			const [query, setQuery] = React.useState("");
			const [selected, setSelected] = React.useState(null);
			const [reloadToken, setReloadToken] = React.useState(0);
			const [listState] = useKbQuery("kb-review-queue", { status: filter, q: query }, [filter, query, reloadToken]);
			const rows = (listState.data && listState.data.rows) || [];
			const counts = (listState.data && listState.data.counts) || {};
			React.useEffect(() => {
				if (rows.length === 0) {
					if (selected !== null && (query.length > 0 || filter !== "pending")) setSelected(null);
					return;
				}
				const stillThere = selected !== null && rows.some((row) => row.path === selected);
				if (stillThere === false) setSelected(rows[0].path);
			}, [listState.data]);
			const [itemState, reloadItem] = useKbQuery("kb-review-item", { path: selected === null ? "" : selected }, [selected]);
			const item = itemState.data;
			const [verdict, setVerdict] = React.useState("accept");
			const [reason, setReason] = React.useState("");
			const [busy, setBusy] = React.useState(false);
			const [notice, setNotice] = React.useState(null);
			const submit = () => {
				if (selected === null || busy === true) return;
				setBusy(true);
				setNotice(null);
				kbSend("kb-verdict", { records: [selected], verdict, reason })
					.then((result) => {
						const rc = result && typeof result.rc === "number" ? result.rc : -1;
						const records = result && Array.isArray(result.result) ? result.result : [];
						const rejected = records.filter((entry) => entry !== null && entry !== undefined && entry.ok === false);
						if (rc !== 0 || rejected.length > 0) {
							const reason = rejected.length > 0
								? rejected.map((entry) => String(entry.reason || entry.ok)).join("; ")
								: (result && (result.stderr || result.stdout) ? String(result.stderr || result.stdout).slice(-600) : "脚本返回码 " + String(rc));
							setNotice({ tone: "danger", text: "裁决写入失败：" + reason });
							return;
						}
						setNotice({ tone: "ok", text: "已记录裁决：" + verdict });
						setReloadToken((value) => value + 1);
						reloadItem();
					})
					.catch((error) => setNotice({ tone: "danger", text: error instanceof Error ? error.message : String(error) }))
					.finally(() => setBusy(false));
			};
			return h("div", { className: "kb-split" },
				h("div", { className: "kb-splitLeft" },
					h("div", { className: "kb-toolbar" },
						h(KbButton, { active: filter === "pending", onClick: () => setFilter("pending") }, "待裁决 " + String(counts.pending === undefined ? "?" : counts.pending)),
						h(KbButton, { active: filter === "resolved", onClick: () => setFilter("resolved") }, "已裁决 " + String(counts.resolved === undefined ? "?" : counts.resolved)),
						h(KbButton, { active: filter === "all", onClick: () => setFilter("all") }, "全部 " + String(counts.total === undefined ? "?" : counts.total))
					),
					h("div", { className: "kb-toolbar" },
						h("input", {
							className: "kb-input",
							placeholder: "搜索标题 / 目标 / 记录名",
							value: query,
							onChange: (event) => setQuery(event.target.value)
						})
					),
					listState.error !== null ? h(KbErrorBox, { message: listState.error }) : null,
					listState.loading === true && rows.length === 0 ? h(KbLoading, null) : null,
					rows.length === 0 ? h(KbEmpty, null, "没有符合条件的复核记录。") : null,
					h("div", { className: "kb-list kb-scroll" }, rows.map((row) => h("button", {
						key: row.path,
						type: "button",
						className: "kb-listRow" + (row.path === selected ? " is-selected" : ""),
						onClick: () => setSelected(row.path)
					},
						h("span", { className: "kb-listTitle" }, row.title || row.path),
						h(KbChip, { tone: row.pending ? "warn" : "ok" }, row.pending ? "待裁决" : String(row.verdict)),
						h("span", { className: "kb-listMeta" }, (row.updated || row.created || "") + " · " + row.path.replace("_meta/review_queue/", ""))
					)))
				),
				h("div", { className: "kb-splitRight kb-scroll" },
					selected === null ? h(KbEmpty, null, "左侧选一条复核记录。") : null,
					itemState.error !== null ? h(KbErrorBox, { message: itemState.error, onRetry: reloadItem }) : null,
					item === null || item === undefined ? (selected === null ? null : h(KbLoading, null)) : h("div", { className: "kb-detail" },
						h("div", { className: "kb-detailHead" },
							h("h2", { className: "kb-detailTitle" }, String((item.record.frontmatter || {}).title || selected)),
							h("div", { className: "kb-metaLine" },
								h(KbChip, { tone: "muted" }, String((item.record.frontmatter || {}).type || "review_item")),
								h(KbChip, { tone: TONE_FOR_VERDICT[(item.record.frontmatter || {}).verdict] || "muted" }, "verdict: " + String((item.record.frontmatter || {}).verdict || "pending")),
								h("span", { className: "kb-metaText" }, "目标 " + String((item.record.frontmatter || {}).target || "—"))
							)
						),
						h(KbSection, { title: "裁决" },
							h("div", { className: "kb-toolbar" },
								h(KbButton, { tone: "ok", active: verdict === "accept", onClick: () => setVerdict("accept") }, "接受"),
								h(KbButton, { tone: "warn", active: verdict === "accept_with_edit", onClick: () => setVerdict("accept_with_edit") }, "接受（已改）"),
								h(KbButton, { tone: "danger", active: verdict === "reject", onClick: () => setVerdict("reject") }, "拒绝")
							),
							h("div", { className: "kb-toolbar" },
								h("input", {
									className: "kb-input kb-inputWide",
									placeholder: verdict === "accept_with_edit" ? "写明改了哪里（必填）" : "理由（可选）",
									value: reason,
									onChange: (event) => setReason(event.target.value)
								}),
								h(KbButton, { tone: "primary", disabled: busy, onClick: submit }, busy ? "写入中…" : "记录裁决"),
								h(KbButton, { tone: "quiet", onClick: reloadItem }, "重新读取")
							),
							notice === null ? null : h("div", { className: "kb-notice is-" + notice.tone }, notice.text),
							h("div", { className: "kb-footNote" }, "写入走 scripts/accept_review.py（CAS + 锁 + 审计）：前端不直接改 Markdown。")
						),
						h(KbSection, { title: "复核记录正文" },
							h("div", { className: "kb-preview" }, h(KbMarkdown, { text: String(item.record.body || ""), limit: 400 }))
						),
						item.target === null || item.target === undefined
							? h(KbSection, { title: "目标条目" }, h(KbEmpty, null, "这条记录没有关联到可读取的目标条目（target 可能不在 summaries/cards/notes 里）。"))
							: h(KbSection, { title: "目标条目 · " + String(item.target.path || "") + (item.target.truncated ? "（已截断）" : "") },
								h("div", { className: "kb-metaLine" },
									h(KbChip, { tone: "muted" }, String((item.target.frontmatter || {}).type || "?")),
									h(KbChip, { tone: KbToneForStatus((item.target.frontmatter || {}).status) }, "status: " + String((item.target.frontmatter || {}).status || "?")),
									h("span", { className: "kb-metaText" }, "reviewed_by " + String((item.target.frontmatter || {}).reviewed_by || "none"))
								),
								h("div", { className: "kb-preview" }, h(KbMarkdown, { text: String(item.target.body || ""), limit: 400 }))
							)
					)
				)
			);
		}

		const TONE_FOR_VERDICT = { accept: "ok", accept_with_edit: "warn", reject: "danger", pending: "muted" };

		/* ------------------------------ 文献库 ------------------------------ */

		function KbLiteratureTab(props) {
			const [query, setQuery] = React.useState("");
			const [status, setStatus] = React.useState("");
			const [flag, setFlag] = React.useState("");
			const [selected, setSelected] = React.useState(null);
			const [state, reload] = useKbQuery("kb-literature", { q: query, status, flag }, [query, status, flag]);
			const data = state.data;
			const rows = (data && data.rows) || [];
			const counts = (data && data.counts) || {};
			const current = selected === null ? null : rows.find((row) => row.citekey === selected) || null;
			const summaryPath = current !== null && current.summary !== null ? current.summary.path : null;
			const [entryState] = useKbQuery("kb-entry", { path: summaryPath === null ? "" : summaryPath }, [summaryPath]);
			const entry = entryState.data;
			return h("div", { className: "kb-tab" },
				h("div", { className: "kb-toolbar" },
					h("input", { className: "kb-input kb-inputWide", placeholder: "搜索 citekey / 标题 / 作者 / 期刊 / DOI", value: query, onChange: (event) => setQuery(event.target.value) }),
					h("select", { className: "kb-select", value: status, onChange: (event) => setStatus(event.target.value) },
						h("option", { value: "" }, "全部状态"),
						h("option", { value: "needs_review" }, "needs_review"),
						h("option", { value: "accepted" }, "accepted"),
						h("option", { value: "rejected" }, "rejected"),
						h("option", { value: "missing" }, "无摘要")
					),
					h(KbButton, { tone: "quiet", active: flag === "missing_sections", onClick: () => setFlag(flag === "missing_sections" ? "" : "missing_sections") }, "缺小节 " + String(counts.summariesMissingSections === undefined ? "" : counts.summariesMissingSections)),
					h(KbButton, { tone: "quiet", active: flag === "no_summary", onClick: () => setFlag(flag === "no_summary" ? "" : "no_summary") }, "无摘要 " + String(counts.withoutSummary === undefined ? "" : counts.withoutSummary)),
					h(KbButton, { tone: "quiet", onClick: reload }, "刷新")
				),
				state.error !== null ? h(KbErrorBox, { message: state.error, onRetry: reload }) : null,
				h("div", { className: "kb-split" },
					h("div", { className: "kb-splitLeft kb-scroll" },
						state.loading === true && rows.length === 0 ? h(KbLoading, null) : null,
						rows.length === 0 && state.loading === false ? h(KbEmpty, null, "没有匹配的论文。") : null,
						h("table", { className: "kb-table" },
							h("thead", null, h("tr", null,
								h("th", null, "论文"),
								h("th", null, "年"),
								h("th", null, "摘要"),
								h("th", null, "深读"),
								h("th", null, "原文")
							)),
							h("tbody", null, rows.map((row) => h("tr", {
								key: row.citekey,
								className: row.citekey === selected ? "is-selected" : "",
								onClick: () => setSelected(row.citekey)
							},
								h("td", null,
									h("div", { className: "kb-cellTitle" }, row.title),
									h("div", { className: "kb-cellMeta" }, row.citekey + (row.journal ? " · " + row.journal : ""))
								),
								h("td", null, row.year === null ? "—" : String(row.year)),
								h("td", null,
									row.summary === null
										? h(KbChip, { tone: "danger" }, "缺")
										: h(KbChip, { tone: row.summary.ok ? "ok" : "warn" }, row.summary.ok ? "完整" : "缺 " + String(row.summary.missing.length)),
									h("div", { className: "kb-cellMeta" }, row.summaryStatus)
								),
								h("td", null, row.deepReading === null ? h("span", { className: "kb-cellMeta" }, "—") : h(KbChip, { tone: row.deepReading.ok ? "ok" : "warn" }, row.deepReading.ok ? "有" : "缺节")),
								h("td", null, row.text === null ? h(KbChip, { tone: "danger" }, "无") : h(KbChip, { tone: "ok" }, "有"))
							)))
						)
					),
					h("div", { className: "kb-splitRight kb-scroll" },
						current === null ? h(KbEmpty, null, "左侧选一篇论文，查看摘要与原文入口。") : h("div", { className: "kb-detail" },
							h("div", { className: "kb-detailHead" },
								h("h2", { className: "kb-detailTitle" }, current.title),
								h("div", { className: "kb-metaLine" },
									h(KbChip, { tone: "muted" }, current.citekey),
									current.year === null ? null : h(KbChip, { tone: "muted" }, String(current.year)),
									current.journal === null ? null : h(KbChip, { tone: "muted" }, current.journal),
									h(KbChip, { tone: KbToneForStatus(current.summaryStatus) }, "摘要 " + current.summaryStatus)
								),
								h("div", { className: "kb-metaText" }, current.authorsLabel + (current.doi ? " · DOI " + current.doi : ""))
							),
							h("div", { className: "kb-toolbar" },
								h(KbButton, { tone: "primary", onClick: () => kbOpenTab("compare", current.citekey) }, "原文对照"),
								current.pdfPath === null || current.pdfPath === undefined
									? h(KbButton, { tone: "quiet", disabled: true, title: "没有 PDF" }, "打开 PDF（右栏）")
									: h(KbButton, {
										tone: "quiet",
										title: current.pdfPath,
										onClick: () => {
											const opened = openPdfInSidebar({ ok: true, absPath: current.pdfPath, title: current.citekey, type: PDF_TAB_TYPE });
											if (opened.ok !== true) console.warn("[knowledge-base] pdf:", opened.message);
										}
									}, "打开 PDF（右栏）"),
								h(KbButton, { tone: "quiet", onClick: () => kbOpenTab("review", null) }, "去审阅队列")
							),
							current.summary === null
								? h(KbSection, { title: "文献摘要" }, h(KbEmpty, null, "这篇论文还没有摘要条目（scripts/assemble_summary.py 未跑）。"))
								: h(KbSection, { title: "文献摘要 · " + current.summary.path },
									h("div", { className: "kb-metaLine" },
										h(KbChip, { tone: current.summary.ok ? "ok" : "warn" }, current.summary.ok ? "小节完整" : "缺 " + current.summary.missing.join(" / ")),
										h(KbChip, { tone: "muted" }, "reviewed_by " + current.summary.reviewedBy),
										h(KbChip, { tone: "muted" }, "confidence " + String(current.summary.confidence || "—"))
									),
									entryState.error !== null ? h(KbErrorBox, { message: entryState.error }) : null,
									entry === null ? h(KbLoading, null) : h("div", { className: "kb-preview" }, h(KbMarkdown, { text: String(entry.body || ""), limit: 500 })),
									h("div", { className: "kb-footNote" }, "完整正文在「原文对照」里和原文逐行并排看。")
								),
							current.deepReading === null ? null : h(KbSection, { title: "深度阅读" },
								h("div", { className: "kb-metaLine" },
									h(KbChip, { tone: current.deepReading.ok ? "ok" : "warn" }, current.deepReading.ok ? "小节完整" : "缺 " + current.deepReading.missing.join(" / ")),
									h("span", { className: "kb-metaText" }, current.deepReading.path)
								)
							)
						)
					)
				)
			);
		}

		/* ------------------------------ 原文对照 ------------------------------ */

		function kbRefTokens(line, onJump) {
			const pattern = /(\[\s*(?:text\s*)?L(\d+)(?:\s*[-–]\s*L?(\d+))?\s*\])/g;
			const parts = [];
			let last = 0;
			let match = pattern.exec(line);
			while (match !== null) {
				if (match.index > last) parts.push(line.slice(last, match.index));
				const start = Number(match[2]);
				const end = match[3] === undefined ? start : Number(match[3]);
				parts.push(h("button", {
					key: "ref-" + match.index + "-" + start,
					type: "button",
					className: "kb-ref",
					title: "跳到原文 L" + String(start),
					onClick: () => onJump(start, end)
				}, match[1]));
				last = match.index + match[1].length;
				match = pattern.exec(line);
			}
			if (last < line.length) parts.push(line.slice(last));
			return parts.length === 0 ? [line] : parts;
		}

		function KbCompareTab() {
			const [citekey, setCitekey] = React.useState(kbNav.citekey || "");
			const [entryKind, setEntryKind] = React.useState("summary");
			const [sourceKind, setSourceKind] = React.useState("text");
			const [center, setCenter] = React.useState(1);
			const [highlight, setHighlight] = React.useState(null);
			const [catalog, reloadCatalog] = useKbQuery("kb-literature", { flag: "no_summary" }, []);
			const rows = (catalog.data && catalog.data.rows) || [];
			const active = citekey.length > 0 ? citekey : rows.length > 0 ? rows[0].citekey : "";
			const entryPaths = React.useMemo(() => {
				const row = rows.find((item) => item.citekey === active);
				if (row === undefined || row === null) return [];
				const list = [];
				if (row.summary !== null) list.push({ id: "summary", label: "文献摘要", path: row.summary.path });
				if (row.card !== null) list.push({ id: "card", label: "文献卡片", path: row.card });
				if (row.note !== null) list.push({ id: "note", label: "文献笔记", path: row.note });
				if (row.deepReading !== null) list.push({ id: "deep", label: "深度阅读", path: row.deepReading.path });
				return list;
			}, [rows, active]);
			const chosenPath = (entryPaths.find((item) => item.id === entryKind) || entryPaths[0] || null);
			const [entryState] = useKbQuery("kb-entry", { path: chosenPath === null ? "" : chosenPath.path }, [chosenPath === null ? "" : chosenPath.path]);
			const windowSize = KB_COMPARE_DEFAULT_LINES;
			const offset = Math.max(0, center - 1 - Math.floor(windowSize / 3));
			const [sourceState, reloadSource] = useKbQuery("kb-source", { citekey: active, kind: sourceKind, offset, limit: windowSize }, [active, sourceKind, offset, windowSize]);
			const source = sourceState.data;
			const jump = (start, end) => {
				setHighlight({ start, end });
				setCenter(Math.max(1, start - 2));
			};
			const entryBody = entryState.data && typeof entryState.data.body === "string" ? entryState.data.body : "";
			const entryLines = entryBody.split("\n");
			return h("div", { className: "kb-tab" },
				h("div", { className: "kb-toolbar" },
					h("input", {
						className: "kb-input kb-inputWide",
						placeholder: "citekey（从文献库带入，或直接输入）",
						value: citekey,
						onChange: (event) => setCitekey(event.target.value.trim())
					}),
					h("select", { className: "kb-select", value: entryKind, onChange: (event) => setEntryKind(event.target.value) },
						entryPaths.length === 0 ? h("option", { value: "summary" }, "无可读条目") : entryPaths.map((item) => h("option", { key: item.id, value: item.id }, item.label))
					),
					h("select", { className: "kb-select", value: sourceKind, onChange: (event) => setSourceKind(event.target.value) },
						h("option", { value: "text" }, "提取文本"),
						h("option", { value: "md" }, "手工文本"),
						h("option", { value: "bib" }, "BibTeX"),
						h("option", { value: "pdf" }, "PDF（右栏打开）")
					),
					h(KbButton, { tone: "quiet", onClick: () => setCenter(1) }, "回到开头"),
					h(KbButton, { tone: "quiet", onClick: reloadSource }, "刷新原文")
				),
				active.length === 0 ? h(KbEmpty, null, "先选一篇论文（或从「文献库」点「原文对照」）。") : h("div", { className: "kb-compare" },
					h("div", { className: "kb-comparePane" },
						h("div", { className: "kb-paneHead" },
							h("span", null, "条目 · " + (chosenPath === null ? "无" : chosenPath.label)),
							chosenPath === null ? null : h("span", { className: "kb-paneMeta" }, chosenPath.path)
						),
						entryState.error !== null ? h(KbErrorBox, { message: entryState.error }) : null,
						entryState.loading === true && entryBody.length === 0 ? h(KbLoading, null) : null,
						h("div", { className: "kb-lines" }, entryLines.map((line, index) => {
							const lineNo = index + 1;
							const isHeading = /^#{1,3}\s+/.test(line);
							return h("div", { key: "el-" + lineNo, className: "kb-line" + (isHeading ? " is-heading" : "") + (line.trim().length === 0 ? " is-blank" : "") },
								h("span", { className: "kb-lineNo" }, String(lineNo)),
								h("span", { className: "kb-lineText" }, kbRefTokens(line, jump))
							);
						}))
					),
					h("div", { className: "kb-comparePane" },
						h("div", { className: "kb-paneHead" },
							h("span", null, "原文 · " + String(source === null ? "" : (source.kind === "pdf" ? "PDF" : source.path || ""))),
							source === null ? null : h("span", { className: "kb-paneMeta" }, "共 " + String(source.totalLines || 0) + " 行 · 窗口起始 L" + String((source.offset || 0) + 1))
						),
						sourceState.error !== null ? h(KbErrorBox, { message: sourceState.error, onRetry: reloadSource }) : null,
						source !== null && source.kind !== null && source.kind !== sourceKind
							? h("div", { className: "kb-notice is-warn" }, "没有「" + sourceKind + "」材料，已回退到「" + source.kind + "」。")
							: null,
						sourceState.loading === true && source === null ? h(KbLoading, null) : null,
						source !== null && source.kind === "pdf"
							? h("div", { className: "kb-empty" },
								"这篇论文只有 PDF（" + String(source.size || 0) + " 字节）。",
								h("div", { className: "kb-footNote" }, "PDF 用右栏「文件」方式打开：在文献库里点「打开 PDF（右栏）」。")
							)
							: h("div", { className: "kb-lines" }, ((source === null ? [] : source.lines) || []).map((line) => {
								const inRange = highlight !== null && line.n >= highlight.start && line.n <= (highlight.end === undefined ? highlight.start : highlight.end);
								return h("div", { key: "sl-" + line.n, className: "kb-line" + (inRange ? " is-hit" : "") },
									h("span", { className: "kb-lineNo" }, String(line.n)),
									h("span", { className: "kb-lineText" }, line.text)
								);
							}))
					)
				)
			);
		}

		/* ------------------------------ 入库管理 ------------------------------ */

		function KbInboxTab() {
			const [state, reload] = useKbQuery("kb-inbox", {}, []);
			const data = state.data;
			if (state.error !== null) return h(KbErrorBox, { message: state.error, onRetry: reload });
			if (state.loading === true && data === null) return h(KbLoading, null);
			const counts = data.counts || {};
			const rows = data.pdfs || [];
			const dirs = data.summary || [];
			const STATUS_LABEL = { ingested: "已入库完整流程", partial: "部分阶段", progress: "仅登记", unseen: "账本未记录" };
			const STATUS_TONE = { ingested: "ok", partial: "warn", progress: "warn", unseen: "danger" };
			return h("div", { className: "kb-tab" },
				h("div", { className: "kb-statGrid" },
					h(KbStat, { label: "入箱 PDF", value: counts.pdfs }),
					h(KbStat, { label: "流程已跑完", value: counts.ingested, tone: "ok" }),
					h(KbStat, { label: "部分阶段", value: counts.partial, tone: counts.partial > 0 ? "warn" : "muted" }),
					h(KbStat, { label: "未登记", value: counts.unseen, tone: counts.unseen > 0 ? "danger" : "muted" })
				),
				h(KbSection, { title: "00_inbox 各目录", tools: h(KbButton, { tone: "quiet", onClick: reload }, "刷新") },
					h("div", { className: "kb-chipRow" }, dirs.map((dir) => h(KbChip, { key: dir.name, tone: dir.entries > 0 ? "muted" : "quiet" }, dir.name + " " + String(dir.entries))))
				),
				h(KbSection, { title: "PDF 与账本对账" },
					h("table", { className: "kb-table" },
						h("thead", null, h("tr", null,
							h("th", null, "文件"),
							h("th", null, "状态"),
							h("th", null, "citekey"),
							h("th", null, "阶段"),
							h("th", null, "大小")
						)),
						h("tbody", null, rows.map((row) => h("tr", { key: row.path },
							h("td", null,
								h("div", { className: "kb-cellTitle" }, row.name),
								h("div", { className: "kb-cellMeta" }, (row.mtime || "").replace("T", " ").slice(0, 19))
							),
							h("td", null, h(KbChip, { tone: STATUS_TONE[row.status] || "muted" }, STATUS_LABEL[row.status] || row.status)),
							h("td", null, row.citekey === null ? h("span", { className: "kb-cellMeta" }, "—") : row.citekey),
							h("td", null, h("span", { className: "kb-cellMeta" }, (row.stages || []).join(" · ") || "—")),
							h("td", null, String(Math.round((row.size || 0) / 1024)) + " KB")
						)))
					),
					h("div", { className: "kb-footNote" }, "「账本未记录」= 00_inbox/pdf 里有这个文件，但 _meta/ingest_ledger.jsonl 里找不到同名或同大小的记录；入库仍走 /kb ingest 或 scripts 流程。")
				)
			);
		}

		/* ------------------------------ 体检 ------------------------------ */

		function KbDiagnosticsTab() {
			const [validate, setValidate] = React.useState({ loading: false, data: null, error: null });
			const [doctor, setDoctor] = React.useState({ loading: false, data: null, error: null });
			const [rebuild, setRebuild] = React.useState({ loading: false, data: null, error: null });
			const runValidate = () => {
				setValidate({ loading: true, data: null, error: null });
				kbGet("kb-validate", {}).then((data) => setValidate({ loading: false, data, error: null })).catch((error) => setValidate({ loading: false, data: null, error: error.message }));
			};
			const runDoctor = () => {
				setDoctor({ loading: true, data: null, error: null });
				kbGet("kb-doctor", {}).then((data) => setDoctor({ loading: false, data, error: null })).catch((error) => setDoctor({ loading: false, data: null, error: error.message }));
			};
			const runRebuild = () => {
				setRebuild({ loading: true, data: null, error: null });
				kbSend("kb-rebuild-index", {}).then((data) => setRebuild({ loading: false, data, error: null })).catch((error) => setRebuild({ loading: false, data: null, error: error.message }));
			};
			const grouped = React.useMemo(() => {
				const parsed = validate.data && validate.data.parsed ? validate.data.parsed : null;
				if (parsed === null || Array.isArray(parsed.findings) === false) return [];
				const map = new Map();
				for (const finding of parsed.findings) {
					const code = String(finding.code || "?");
					if (!map.has(code)) map.set(code, { code, severity: String(finding.severity || "?"), count: 0, sample: "" });
					const row = map.get(code);
					row.count += 1;
					if (row.sample.length === 0) row.sample = String(finding.message || finding.path || "");
				}
				return [...map.values()].sort((left, right) => right.count - left.count);
			}, [validate.data]);
			const doctorRows = doctor.data && doctor.data.parsed && Array.isArray(doctor.data.parsed.rows) ? doctor.data.parsed.rows : [];
			return h("div", { className: "kb-tab" },
				h(KbSection, { title: "校验器 validate_kb.py", tools: h("div", { className: "kb-toolbar" }, h(KbButton, { tone: "primary", disabled: validate.loading, onClick: runValidate }, validate.loading ? "运行中…" : "运行校验")) },
					validate.error !== null ? h(KbErrorBox, { message: validate.error }) : null,
					validate.data === null
						? h(KbEmpty, null, "点「运行校验」读取全库结构契约的失败项（只读，不改任何条目）。")
						: h("div", null,
							h("div", { className: "kb-metaLine" },
								h(KbChip, { tone: validate.data.rc === 0 ? "ok" : "danger" }, "rc " + String(validate.data.rc)),
								h(KbChip, { tone: "muted" }, "耗时 " + String(Math.round((validate.data.durationMs || 0) / 100) / 10) + "s"),
								validate.data.parsed && validate.data.parsed.stats
									? h(KbChip, { tone: "muted" }, "扫描 " + String(validate.data.parsed.stats.docs_scanned) + " 文档 · " + String(validate.data.parsed.stats.errors) + " 错 · " + String(validate.data.parsed.stats.warnings) + " 警")
									: null
							),
							grouped.length === 0
								? h(KbEmpty, null, "没有失败项。")
								: h("table", { className: "kb-table" },
									h("thead", null, h("tr", null, h("th", null, "code"), h("th", null, "级别"), h("th", null, "条数"), h("th", null, "样例"))),
									h("tbody", null, grouped.map((row) => h("tr", { key: row.code },
										h("td", null, row.code),
										h("td", null, h(KbChip, { tone: row.severity === "error" ? "danger" : "warn" }, row.severity)),
										h("td", null, String(row.count)),
										h("td", null, h("span", { className: "kb-cellMeta" }, row.sample))
									)))
								)
						)
				),
				h(KbSection, { title: "体检 kb_doctor.py", tools: h("div", { className: "kb-toolbar" }, h(KbButton, { tone: "primary", disabled: doctor.loading, onClick: runDoctor }, doctor.loading ? "运行中…" : "运行体检")) },
					doctor.error !== null ? h(KbErrorBox, { message: doctor.error }) : null,
					doctor.data === null
						? h(KbEmpty, null, "点「运行体检」检查框架就绪度（模板/目录/索引/复核队列一致性）。")
						: h("table", { className: "kb-table" },
							h("thead", null, h("tr", null, h("th", null, "级别"), h("th", null, "检查项"), h("th", null, "详情"))),
							h("tbody", null, doctorRows.map((row, index) => h("tr", { key: "doc-" + index },
								h("td", null, h(KbChip, { tone: row.level === "OK" ? "ok" : row.level === "WARN" ? "warn" : "danger" }, String(row.level))),
								h("td", null, String(row.check)),
								h("td", null, h("span", { className: "kb-cellMeta" }, String(row.detail || "")))
							)))
						)
				),
				h(KbSection, { title: "索引", tools: h("div", { className: "kb-toolbar" }, h(KbButton, { tone: "quiet", disabled: rebuild.loading, onClick: runRebuild }, rebuild.loading ? "重建中…" : "重建索引")) },
					rebuild.error !== null ? h(KbErrorBox, { message: rebuild.error }) : null,
					rebuild.data === null
						? h(KbEmpty, null, "重建 scripts/build_index.py 的词汇索引（确定性、无 LLM 调用）。")
						: h("div", { className: "kb-metaLine" },
							h(KbChip, { tone: rebuild.data.rc === 0 ? "ok" : "danger" }, "rc " + String(rebuild.data.rc)),
							h(KbChip, { tone: "muted" }, "耗时 " + String(Math.round((rebuild.data.durationMs || 0) / 100) / 10) + "s"),
							h("span", { className: "kb-metaText" }, rebuild.data.result === null ? "" : JSON.stringify(rebuild.data.result).slice(0, 400))
						)
				)
			);
		}

		/* ------------------------------ 插件设置卡 ------------------------------ */

		function KnowledgeBaseSettingsCard() {
			const [state, reload] = useKbQuery("kb-config", {}, []);
			const config = state.data;
			const settings = config !== null && config !== undefined && config.settings !== null && typeof config.settings === "object" ? config.settings : {};
			const [defaultTab, setDefaultTab] = React.useState(null);
			const [enabled, setEnabled] = React.useState(null);
			const [notice, setNotice] = React.useState(null);
			const [busy, setBusy] = React.useState(false);
			React.useEffect(() => {
				if (config === null || config === undefined) return;
				setDefaultTab((previous) => previous !== null ? previous : (settings.defaultTab || "overview"));
				setEnabled((previous) => previous !== null ? previous : (Array.isArray(settings.enabledTabs) && settings.enabledTabs.length > 0 ? settings.enabledTabs : KB_TABS.map((tab) => tab.id)));
			}, [config]);
			if (state.error !== null) return h(KbErrorBox, { message: state.error, onRetry: reload });
			if (config === null || config === undefined) return h(KbLoading, null);
			const toggle = (id) => {
				setEnabled((previous) => {
					const list = Array.isArray(previous) ? previous : [];
					return list.includes(id) ? list.filter((item) => item !== id) : list.concat([id]);
				});
			};
			const save = () => {
				setBusy(true);
				setNotice(null);
				kbSend("kb-settings", { defaultTab, enabledTabs: enabled })
					.then((result) => {
						setNotice({ tone: "ok", text: "已保存到 " + String(result.path || "config.json") });
					})
					.catch((error) => setNotice({ tone: "danger", text: error instanceof Error ? error.message : String(error) }))
					.finally(() => setBusy(false));
			};
			return h("div", { className: "kb-settings" },
				h("div", { className: "kb-settingsHead" },
					h("div", { className: "kb-settingsTitle" }, "知识库"),
					h("div", { className: "kb-settingsDesc" }, "左侧栏 · 顶部页签 · 插件内页签开关；真源 ~/.dsh/storages/knowledge-base/config.json")
				),
				h("div", { className: "kb-settingsRow" },
					h("span", { className: "kb-settingsLabel" }, "知识库根目录"),
					h("code", { className: "kb-code" }, String(config.kbRoot || ""))
				),
				h("div", { className: "kb-settingsRow" },
					h("span", { className: "kb-settingsLabel" }, "Python"),
					h("code", { className: "kb-code" }, String(config.python || ""))
				),
				h("div", { className: "kb-settingsRow" },
					h("span", { className: "kb-settingsLabel" }, "默认页签"),
					h("select", { className: "kb-select", value: defaultTab || "overview", onChange: (event) => setDefaultTab(event.target.value) },
						KB_TABS.map((tab) => h("option", { key: tab.id, value: tab.id }, tab.label))
					)
				),
				h("div", { className: "kb-settingsRow kb-settingsRowTall" },
					h("span", { className: "kb-settingsLabel" }, "启用的页签"),
					h("div", { className: "kb-checkGrid" }, KB_TABS.map((tab) => h("label", { key: tab.id, className: "kb-check" },
						h("input", { type: "checkbox", checked: Array.isArray(enabled) && enabled.includes(tab.id), onChange: () => toggle(tab.id) }),
						h("span", null, tab.label)
					)))
				),
				h("div", { className: "kb-settingsRow" },
					h("span", { className: "kb-settingsLabel" }, "期刊高亮名单"),
					h("code", { className: "kb-code" }, String((config.paths || {}).journals || "") + " · " + String((config.journals || {}).trackedRows || 0) + " 行")
				),
				h("div", { className: "kb-toolbar" },
					h(KbButton, { tone: "primary", disabled: busy, onClick: save }, busy ? "保存中…" : "保存"),
					h(KbButton, { tone: "quiet", onClick: reload }, "重新读取")
				),
				notice === null ? null : h("div", { className: "kb-notice is-" + notice.tone }, notice.text),
				h("div", { className: "kb-footNote" }, "关闭某个页签只影响界面枚举，不移除数据、不删条目；「追踪节点图」页签被关闭时，图数据仍可由 /api/scholar-graph/graph 读取。")
			);
		}

		/* ------------------------------ 主面板 ------------------------------ */

		function KbShellPage() {
			const [configState] = useKbQuery("kb-config", {}, []);
			const settings = configState.data !== null && configState.data !== undefined && configState.data.settings !== null && typeof configState.data.settings === "object" ? configState.data.settings : {};
			const enabledIds = Array.isArray(settings.enabledTabs) && settings.enabledTabs.length > 0 ? settings.enabledTabs : KB_TABS.map((tab) => tab.id);
			const tabs = KB_TABS.filter((tab) => enabledIds.includes(tab.id));
			const fallback = tabs.length > 0 ? tabs[0].id : KB_TABS[0].id;
			const saved = readKbPref();
			const initial = typeof saved.tab === "string" && KB_TAB_BY_ID.has(saved.tab) && tabs.some((tab) => tab.id === saved.tab)
				? saved.tab
				: (typeof settings.defaultTab === "string" && tabs.some((tab) => tab.id === settings.defaultTab) ? settings.defaultTab : fallback);
			const [active, setActive] = React.useState(initial);
			React.useEffect(() => {
				const sync = () => {
					const tab = kbNav.tab === null ? null : kbNav.tab;
					if (tab !== null && KB_TAB_BY_ID.has(tab)) {
						setActive(tab);
						writeKbPref({ tab });
					}
				};
				kbNav.listeners.add(sync);
				sync();
				return () => {
					kbNav.listeners.delete(sync);
				};
			}, []);
			const currentId = tabs.some((tab) => tab.id === active) ? active : fallback;
			const pick = (id) => {
				setActive(id);
				writeKbPref({ tab: id });
			};
			const renderTab = () => {
				if (currentId === "graph") return h("div", { className: "kb-graphHost" }, h(ScholarGraphPage, {}));
				const component = currentId === "overview" ? KbOverviewTab
					: currentId === "review" ? KbReviewTab
						: currentId === "literature" ? KbLiteratureTab
							: currentId === "compare" ? KbCompareTab
								: currentId === "inbox" ? KbInboxTab
									: currentId === "diagnostics" ? KbDiagnosticsTab
										: KbOverviewTab;
				return h(component, { onNavigate: (tab, citekey) => { pick(tab); kbOpenTab(tab, citekey); } });
			};
			return h("div", { className: "kb-root", "data-dsh-kb-view": "" },
				h("div", { className: "kb-header" },
					h("div", { className: "kb-titleRow" },
						h("h1", { className: "kb-title" }, KB_LABEL),
						h("span", { className: "kb-subtitle" }, "科研本地知识库：条目 / 复核 / 摘要 / 原文对照 / 入库对账 / 契约体检 / 追踪节点图")
					),
					h("div", { className: "kb-tabBar" }, tabs.map((tab) => h("button", {
						key: tab.id,
						type: "button",
						className: "kb-tabButton" + (tab.id === currentId ? " is-active" : ""),
						onClick: () => pick(tab.id)
					},
						tab.id === "graph" ? h(ScholarGraphIcon, { size: 13 }) : h(KbTabGlyph, null),
						h("span", null, tab.label)
					)))
				),
				h("div", { className: "kb-body" }, renderTab())
			);
		}

		/** 页签小图标：三个方块 = 条目的分类格子。 */
		function KbTabGlyph() {
			return h("svg", { width: 12, height: 12, viewBox: "0 0 12 12", fill: "none", stroke: "currentColor", strokeWidth: 1.1, "aria-hidden": "true" },
				h("rect", { x: 1.2, y: 1.2, width: 4, height: 4, rx: 0.8 }),
				h("rect", { x: 6.8, y: 1.2, width: 4, height: 4, rx: 0.8 }),
				h("rect", { x: 1.2, y: 6.8, width: 4, height: 4, rx: 0.8 }),
				h("path", { d: "M7.2 8.8h3.4M8.9 7.1v3.4" })
			);
		}

		/** 知识库图标（新绘）：摊开的书 + 书脊 + 索引页签；与节点图图标区分。 */
		function KnowledgeBaseIcon(props) {
			const p = props === null || props === undefined ? {} : props;
			const size = typeof p.size === "number" ? p.size : 16;
			return h("svg", {
				width: size,
				height: size,
				viewBox: "0 0 16 16",
				fill: "none",
				stroke: "currentColor",
				strokeWidth: 1.25,
				strokeLinecap: "round",
				strokeLinejoin: "round",
				"aria-hidden": "true",
				"data-dsh-panel-entry": KB_ID
			},
				h("path", { d: "M1.8 3.1h4.1c.7 0 1.2.5 1.2 1.2v8.6c0-.7-.5-1.2-1.2-1.2H1.8z" }),
				h("path", { d: "M14.2 3.1H10c-.7 0-1.2.5-1.2 1.2v8.6c0-.7.5-1.2 1.2-1.2h4.2z" }),
				h("path", { d: "M3.4 5.6h2.2M3.4 7.5h2.2M10.4 5.6h2.2M10.4 7.5h2.2", strokeWidth: 1 }),
				h("path", { d: "M6.2 2.1v3.2M9.8 2.1v3.2", strokeWidth: 0.9, opacity: 0.55 })
			);
		}

		function ensureKbStyle() {
			if (typeof document === "undefined") return;
			if (document.getElementById(KB_STYLE_ID) !== null) return;
			const style = document.createElement("style");
			style.id = KB_STYLE_ID;
			style.textContent = buildKbCss();
			document.head.appendChild(style);
		}

		const KB_STYLE_ID = "dsh-knowledge-base-style";

		function buildKbCss() {
			return [
				".kb-root{box-sizing:border-box;display:flex;flex-direction:column;height:100%;min-height:0;background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit}",
				".kb-header{display:flex;flex-direction:column;gap:10px;padding:18px 22px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}",
				".kb-titleRow{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap}",
				".kb-title{margin:0;font-size:17px;font-weight:600;letter-spacing:.2px}",
				".kb-subtitle{font-size:12px;color:var(--dsw-alias-label-tertiary)}",
				".kb-tabBar{display:flex;gap:2px;flex-wrap:wrap}",
				".kb-tabButton{display:inline-flex;align-items:center;gap:6px;padding:7px 12px;border:none;border-bottom:2px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font-size:13px;cursor:pointer;border-radius:6px 6px 0 0}",
				".kb-tabButton:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}",
				".kb-tabButton.is-active{color:var(--dsw-alias-label-primary);border-bottom-color:var(--dsw-alias-brand-primary);font-weight:600}",
				".kb-body{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}",
				".kb-graphHost{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}",
				".kb-tab{flex:1;min-height:0;overflow:auto;padding:16px 22px 26px;display:flex;flex-direction:column;gap:14px}",
				".kb-statGrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}",
				".kb-stat{border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:10px 12px;background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;gap:2px}",
				".kb-statValue{font-size:19px;font-weight:600;line-height:1.2}",
				".kb-statLabel{font-size:12px;color:var(--dsw-alias-label-secondary)}",
				".kb-statHint{font-size:11px;color:var(--dsw-alias-label-tertiary)}",
				".kb-stat.is-warn .kb-statValue{color:var(--dsw-alias-state-warn-primary)}",
				".kb-stat.is-danger .kb-statValue{color:var(--dsw-alias-state-error-primary)}",
				".kb-stat.is-ok .kb-statValue{color:var(--dsw-alias-state-success-primary)}",
				".kb-section{border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);padding:12px 14px;display:flex;flex-direction:column;gap:10px}",
				".kb-sectionHead{display:flex;align-items:center;justify-content:space-between;gap:10px}",
				".kb-sectionTitle{margin:0;font-size:13px;font-weight:600}",
				".kb-sectionTools{display:flex;gap:6px}",
				".kb-toolbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}",
				".kb-button{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border-radius:7px;padding:5px 10px;font-size:12px;cursor:pointer;line-height:1.4}",
				".kb-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}",
				".kb-button:disabled{opacity:.5;cursor:not-allowed}",
				".kb-button.is-active{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}",
				".kb-button.is-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);border-color:transparent}",
				".kb-button.is-quiet{background:transparent}",
				".kb-button.is-ok{border-color:var(--dsw-alias-state-success-primary)}",
				".kb-button.is-warn{border-color:var(--dsw-alias-state-warn-primary)}",
				".kb-button.is-danger{border-color:var(--dsw-alias-state-error-primary)}",
				".kb-chip{display:inline-flex;align-items:center;gap:3px;border-radius:999px;padding:1px 8px;font-size:11px;line-height:1.6;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);white-space:nowrap}",
				".kb-chip.is-ok{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}",
				".kb-chip.is-warn{border-color:var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-state-warn-primary)}",
				".kb-chip.is-danger{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}",
				".kb-chipRow{display:flex;gap:6px;flex-wrap:wrap}",
				".kb-input{box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border-radius:7px;padding:5px 9px;font-size:12px;min-width:180px}",
				".kb-inputWide{flex:1;min-width:240px}",
				".kb-select{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border-radius:7px;padding:5px 8px;font-size:12px}",
				".kb-list{display:flex;flex-direction:column;gap:4px}",
				".kb-listRow{display:flex;align-items:center;gap:8px;width:100%;text-align:left;padding:6px 8px;border:1px solid transparent;border-radius:7px;background:transparent;color:inherit;font-size:12px;cursor:pointer}",
				".kb-listRow:hover{background:var(--dsw-alias-interactive-bg-hover)}",
				".kb-listRow.is-selected{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-interactive-bg-active)}",
				".kb-listTitle{flex:1;overflow:hidden;white-space:nowrap;text-wrap:balance}",
				".kb-listMeta{font-size:11px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}",
				".kb-split{flex:1;min-height:0;display:grid;grid-template-columns:minmax(300px,0.9fr) minmax(360px,1.4fr);gap:12px;padding:14px 18px 20px}",
				".kb-splitLeft,.kb-splitRight{min-height:0;display:flex;flex-direction:column;gap:8px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);padding:10px 12px}",
				".kb-scroll{overflow:auto}",
				".kb-detail{display:flex;flex-direction:column;gap:12px}",
				".kb-detailHead{display:flex;flex-direction:column;gap:4px}",
				".kb-detailTitle{margin:0;font-size:14px;font-weight:600;line-height:1.4}",
				".kb-metaLine{display:flex;align-items:center;gap:6px;flex-wrap:wrap}",
				".kb-metaText{font-size:11px;color:var(--dsw-alias-label-tertiary)}",
				".kb-table{width:100%;border-collapse:collapse;font-size:12px}",
				".kb-table th{text-align:left;font-weight:600;color:var(--dsw-alias-label-secondary);border-bottom:1px solid var(--dsw-alias-border-l2);padding:5px 8px;position:sticky;top:0;background:var(--dsw-alias-bg-layer-1)}",
				".kb-table td{border-bottom:1px solid var(--dsw-alias-border-l2);padding:5px 8px;vertical-align:top}",
				".kb-table tr.is-selected td{background:var(--dsw-alias-interactive-bg-active)}",
				".kb-cellTitle{font-weight:500;line-height:1.35}",
				".kb-cellMeta{font-size:11px;color:var(--dsw-alias-label-tertiary)}",
				".kb-preview{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);padding:10px 12px;max-height:420px;overflow:auto}",
				".kb-md{display:flex;flex-direction:column;gap:2px;font-size:12px;line-height:1.55}",
				".kb-mdH2{font-weight:600;font-size:13px;margin-top:8px}",
				".kb-mdH3{font-weight:600;margin-top:6px}",
				".kb-mdP{white-space:pre-wrap}",
				".kb-mdLi{padding-left:12px;white-space:pre-wrap}",
				".kb-mdQuote{border-left:2px solid var(--dsw-alias-border-l3);padding-left:8px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap}",
				".kb-mdTableRow{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap;font-size:11px}",
				".kb-mdGap{height:6px}",
				".kb-mdRule{color:var(--dsw-alias-label-tertiary);font-size:11px}",
				".kb-compare{flex:1;min-height:0;display:grid;grid-template-columns:1fr 1fr;gap:10px;padding:12px 18px 18px}",
				".kb-comparePane{min-height:0;display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);overflow:hidden}",
				".kb-paneHead{display:flex;justify-content:space-between;gap:8px;padding:7px 10px;border-bottom:1px solid var(--dsw-alias-border-l2);font-size:12px;font-weight:600}",
				".kb-paneMeta{font-size:11px;color:var(--dsw-alias-label-tertiary);font-weight:400;overflow:hidden;white-space:nowrap}",
				".kb-lines{flex:1;min-height:0;overflow:auto;padding:6px 0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;line-height:1.6}",
				".kb-line{display:flex;gap:8px;padding:0 10px}",
				".kb-line.is-heading{font-weight:600;color:var(--dsw-alias-brand-primary)}",
				".kb-line.is-blank{height:8px}",
				".kb-line.is-hit{background:var(--dsw-alias-interactive-bg-active)}",
				".kb-lineNo{flex:0 0 44px;text-align:right;color:var(--dsw-alias-label-tertiary);user-select:none}",
				".kb-lineText{white-space:pre-wrap;word-break:break-word;flex:1}",
				".kb-ref{display:inline;border:none;background:transparent;color:var(--dsw-alias-state-business-primary);cursor:pointer;padding:0;font:inherit;text-decoration:underline dotted}",
				".kb-empty{border:1px dashed var(--dsw-alias-border-l2);border-radius:8px;padding:14px;color:var(--dsw-alias-label-tertiary);font-size:12px;text-align:center}",
				".kb-error{border:1px solid var(--dsw-alias-state-error-primary);border-radius:8px;padding:8px 10px;display:flex;flex-direction:column;gap:4px;font-size:12px}",
				".kb-errorHead{font-weight:600;color:var(--dsw-alias-state-error-primary)}",
				".kb-errorBody{color:var(--dsw-alias-label-secondary);white-space:pre-wrap}",
				".kb-notice{border-radius:7px;padding:6px 10px;font-size:12px;border:1px solid var(--dsw-alias-border-l2)}",
				".kb-notice.is-ok{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}",
				".kb-notice.is-danger{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}",
				".kb-notice.is-warn{border-color:var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-state-warn-primary)}",
				".kb-footNote{font-size:11px;color:var(--dsw-alias-label-tertiary);line-height:1.5}",
				".kb-settings{display:flex;flex-direction:column;gap:10px}",
				".kb-settingsHead{display:flex;flex-direction:column;gap:2px}",
				".kb-settingsTitle{font-weight:600;font-size:13px}",
				".kb-settingsDesc{font-size:11px;color:var(--dsw-alias-label-tertiary)}",
				".kb-settingsRow{display:flex;align-items:center;gap:10px;font-size:12px}",
				".kb-settingsRowTall{align-items:flex-start}",
				".kb-settingsLabel{flex:0 0 96px;color:var(--dsw-alias-label-secondary)}",
				".kb-code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:2px 6px;overflow-wrap:anywhere}",
				".kb-checkGrid{display:flex;gap:10px;flex-wrap:wrap}",
				".kb-check{display:inline-flex;align-items:center;gap:5px;font-size:12px}",
				"@media (max-width:820px){.kb-split{grid-template-columns:1fr}.kb-compare{grid-template-columns:1fr}}"
			].join("\n");
		}

		function apply(ctx) {
			ensureStyle();
			ensureKbStyle();
			const slots = ctx.slots;
			/* 左侧栏一行：知识库主面板 */
			ctx.effect(
				() => slots.inject("sidebar.panellist", () => slots.register({
					name: "sidebar.panellist",
					id: KB_ID,
					order: KB_ORDER,
					label: () => KB_LABEL
				}, KnowledgeBaseIcon)),
				"knowledge-base: sidebar row"
			);
			/* 主面板：与左侧栏同一个 id */
			ctx.effect(
				() => slots.inject("main", () => slots.register({
					name: "main",
					key: KB_ID
				}, KbShellPage)),
				"knowledge-base: main page"
			);
			/* 顶部页签栏：conversation.view = 对话|轨迹|上下文|人民币压缩|编队 那一排 */
			ctx.effect(
				() => slots.inject("conversation.view", () => slots.register({
					name: "conversation.view",
					id: KB_VIEW_ID,
					order: KB_VIEW_ORDER,
					label: () => KB_LABEL
				}, KbShellPage)),
				"knowledge-base: top tab"
			);
			/* 插件设置页：左侧栏「插件」→ 本插件 bundle 页里的设置卡 */
			ctx.effect(
				() => slots.inject("plugins.bundle.config", () => slots.register({
					name: "plugins.bundle.config",
					key: KB_PACKAGE
				}, KnowledgeBaseSettingsCard)),
				"knowledge-base: plugin settings card"
			);
			applyRightbar(ctx);
			/* 原生右栏详情 tab；服务缺席时静默返回，不改动其它接线。 */
			applyDetailTab(ctx);
		}

		/**
		 * The right column is its own entry ("rightbar.session"), so its services may be
		 * absent in a profile that never mounts it. They are injected softly: a shell
		 * without them leaves this tab absent instead of failing the plugin's boot.
		 */
		function applyRightbar(ctx) {
			if (typeof ctx.inject !== "function") return;
			ctx.inject(RIGHTBAR_DEPS, (native) => {
				const slots = native.slots === undefined ? ctx.slots : native.slots;
				native.effect(() => native.sidebarRightTabs.register({
					id: RIGHTBAR_ID,
					kind: RIGHTBAR_KIND,
					title: () => RIGHTBAR_TITLE
				}), "scholar-graph: rightbar tab type");
				rightbarBridge = native.sidebarRight;
				native.effect(() => () => {
					if (rightbarBridge === native.sidebarRight) rightbarBridge = null;
				}, "scholar-graph: rightbar bridge");
				native.effect(() => slots.inject("sidebar.right.pane.tab", () => slots.register({
					name: "sidebar.right.pane.tab",
					key: RIGHTBAR_ID
				}, ScholarGraphRightPane)), "scholar-graph: rightbar pane body");
			});
		}

		/* 插件页设置卡已撤（ctx.configForms 与 slots "plugins.item" 都不再使用）。
			   显示设置的唯一写入口 = 面板右上角齿轮 → SettingsDialog；持久化 = view.json 的 #sgv:display。
			   宿主 Config 里那六项本轮保留并标 deprecated（少一次重启风险），但客户端不再读它。 */

		const inject = ["slots"];

		/* 知识库改造（2026-10-28）：外壳与各页签的独立自检出口（不参与运行时逻辑）。 */
		exports.__kb = Object.freeze({
			KB_ID,
			KB_LABEL,
			KB_PACKAGE,
			KB_VIEW_ID,
			KB_TABS,
			KB_TAB_BY_ID,
			buildKbCss,
			kbOpenTab,
			KbShellPage,
			KbOverviewTab,
			KbReviewTab,
			KbLiteratureTab,
			KbCompareTab,
			KbInboxTab,
			KbDiagnosticsTab,
			KnowledgeBaseIcon,
			ScholarGraphIcon,
			KnowledgeBaseSettingsCard,
			kbRefTokens
		});

		exports.apply = apply;
		exports.inject = inject;
		/**
		 * Test-only face: test/render_selfcheck.mjs loads this file with a stub module
		 * loader and asserts the pure model directly, so the shipped file is what is
		 * tested (no copy can drift). The runtime never reads this key.
		 */
		exports.__internals = Object.freeze({
			/*  A：11 条交互缺陷对应的纯逻辑（每个都有自检断言 + 负控） */
			LONG_PRESS_MS,
			HOVER_DWELL_MS,
			DRAG_CANCEL_PX,
			MIN_ZOOM,
			MAX_ZOOM,
			displayName,
			displayNodeLabel,
			withDisplayLabels,
			visibleLevels,
			connectedSet,
			edgeVisibilityModel,
			trackingIndex,
			applyTrackingIndex,
			showAllModel,
			zoomAtPoint,
			longPressVerdict,
			nodeTextState,
			hoverCardRows,
			nodeTooltip,
			TierPopup,
			GraphLegend,
			Filters,
			BREATH_RING,
			NODE_TYPES,
			CSS,
			RIGHTBAR_ID,
			RIGHTBAR_KIND,
			RIGHTBAR_TITLE,
			RIGHTBAR_DEPS,
			RIGHTBAR_UNMOUNTED_HINT,
			FILE_ADDRESS_PREFIX,
			KB_ROOT_FALLBACK,
			PAPER_ID_SOURCE,
			sessionFileAddress,
			normalizeAbsolutePath,
			kbPathModel,
			openTargetFor,
			paperIdOf,
			KbOpenButton,
			rightbarMounted,
			openRightbarTab,
			buildJournalIndex,
			matchJournal,
			normalizeNode,
			normalizeEdge,
			formatNode,
			applyFilters,
			computeLayout,
			fitTransform,
			edgeWidth,
			decideBreath,
			breathPhase,
			breathOpacity,
			breathOpacityAt,
			TRACK_BADGE,
			PIN_DOT,
			SERVICE_STATUS_NEVER_RUN,
			SCHEDULER_NOTE_FALLBACK,
			MODEL_ROUTE_STATUS_LABEL,
			degToRad,
			polarOffset,
			breathRingInnerRadius,
			breathRingOuterRadius,
			centerRingOuterRadius,
			trackBadgeOffset,
			trackBadgeOuterRadius,
			trackBadgeClearance,
			pinDotOffset,
			trackBadgePinGap,
			trackBadgePinAngleDeg,
			cycleResultLabel,
			serviceStatusModel,
			modelRoutesModel,
			ServiceStatusSection,
			ModelRoutesSection,
			emptyViewModel,
			detailRowsForNode,
			kbStatusModel,
			kbActionText,
			KbStatusSection,
			/* ：入库三按钮（POST /ingest-paper）与高度真实键。 */
			INGEST_MODES,
			ingestLabel,
			ingestButtons,
			ingestPayload,
			ingestSuccessText,
			ingestFailureText,
			IngestSection,
			VIEW_HEIGHT_KEY,
			viewStateHeight,
			incidentEdges,
			describeEdge,
			fmtUnknown,
			LEVELS,
			LEVEL_LABEL,
			VIEW_DEFAULTS,
			EDGE_ALPHA,
			TRANSITION_MS,
			TEXT_FONT_MIN,
			TEXT_FONT_MAX,
			MIN_VISIBLE_RADIUS,
			MAX_FORCE_NODES,
			viewConfig,
			levelForScore,
			edgeLevel,
			edgeGradeLabel,
			strengthMap,
			radiusForScore,
			nodeRadii,
			resolveCenterId,
			tierCounts,
			tierFilter,
			/* 过滤后可见性剪枝 —— 度数 0 且非中心、非 pinned 的节点保持隐藏（不删数据） */
			pruneIsolatedNodes,
			forceLayout,
			pruneNeighborhood,
			nodeTextRows,
			textFontSize,
			searchCandidates,
			easeOutCubic,
			targetsFrom,
			lerpTargets,
			targetsSignature,
			firstSentence,
			shortOrg,
			/*  B：7 条目视缺陷对应的纯逻辑（每个都有自检断言 + 负控） */
			SPLIT_MIN,
			SPLIT_MAX,
			SPLIT_DEFAULT,
			EDGE_SCORE_COOL,
			EDGE_SCORE_WARM,
			EDGE_WIDTH_SAMPLES,
			JOURNAL_STATUS_OPTIONS,
			JOURNAL_STATUS_LABEL,
			JOURNAL_SEARCH_MIN_CHARS,
			JOURNAL_CANDIDATE_LIMIT,
			INFO_TABS,
			shapeNum,
			shapePrimitives,
			shapeElement,
			edgeScoreColor,
			edgeScoreGradient,
			clampSplitRatio,
			splitPanes,
			splitFromPointer,
			shortSha,
			recordPathGuard,
			splitMarkdownDoc,
			markdownSaveModel,
			recordBodyModel,
			recordBodyConflictText,
			journalCandidateModel,
			journalRowCells,
			kbBrief,
			infoNodeRows,
			infoEdgeRows,
			nodeShape,
			/* ：#7–#12 新增的纯逻辑与组件（每个都有自检断言 + 负控） */
			searchDropdownVisible,
			journalDropdownVisible,
			normalizeTierHop,
			normalizeTiers,
			HOP_OPTIONS,
			DEFAULT_HOP,
			HISTORY_LIMIT,
			GRAPH_HEIGHT_MIN,
			GRAPH_HEIGHT_MAX_RESERVE,
			GRAPH_VIEWPORT_FALLBACK,
			VIEW_SENTINEL_PREFIX,
			/* ：#C1-a/b/c / #C2 / #C3 新增的纯逻辑与组件（每个都有自检断言 + 负控） */
			NODE_ICON_SCALE,
			NODE_HIT_PAD,
			ZOOM_STEP,
			LAYOUT_SPACING,
			LAYOUT_LINK_FACTOR,
			LAYOUT_REPULSION,
			LAYOUT_CROSS_TYPE_BOOST,
			LAYOUT_CENTER_PULL,
			WEIGHT_BUCKETS,
			WEIGHT_BUCKET_LABEL,
			WEIGHT_DEFAULTS,
			WEIGHT_OPACITY_MIN,
			WEIGHT_OPACITY_MAX,
			WEIGHT_OPACITY_STEP,
			WEIGHT_SENTINEL_KEY,
			PARTITION_BANDS,
			authorHasRole,
			nodeWeightBucket,
			normalizeWeightSettings,
			nodeAlphaModel,
			encodeWeightToken,
			decodeWeightToken,
			weightsFromPins,
			alwaysCoauthorEdgeIds,
			preserveAlwaysEdges,
			partitionSlotFor,
			partitionBands,
			partitionLayout,
			pickCenterModel,
			unfreezeCenter,
			SettingsPane,
			clampGraphHeight,
			resolveGraphHeight,
			heightFromDrag,
			encodeViewStatePins,
			decodeViewStatePins,
			centerOnPoint,
			historyPush,
			historyPop,
			/* 栈里只放「真正的上一个中心」；回退跳过与当前中心同 id 的项 */
			historyEntryModel,
			historyBackModel,
			backNoticeText,
			escapeAction,
			strengthHopDepth,
			HeightHandle,
			/* ：#1–#6 新增的纯逻辑与组件（每个都有自检断言 + 负控） */
			clickIsDrag,
			keywordRowValue,
			KEYWORD_ROW_LIMIT,
			infoSortToggle,
			infoCompare,
			infoFilterRows,
			infoSortRows,
			infoJournalStats,
			INFO_NODE_COLUMNS,
			INFO_EDGE_COLUMNS,
			InfoTable,
			StatusPill,
			/* （）：#2 空格=Enter / #5 双击=1 跳 / #11 邻居层级下拉 的纯逻辑（每个都有自检断言 + 负控） */
			SEARCH_SPACE_KEY,
			spaceKeyAction,
			/* 搜索高亮语义（EXPLICIT_SEARCH_HIGHLIGHT）与「显示全部」的全量定义（FULL_VIEW_PLAN） */
			EXPLICIT_SEARCH_HIGHLIGHT,
			searchHighlightModel,
			searchHighlightStep,
			searchChangeModel,
			searchKeyAction,
			FULL_VIEW_PLAN,
			showAllPlan,
			viewNarrowSources,
			DOUBLE_CLICK_MS,
			clickIntent,
			hopSelectValue,
			hopFromSelect,
			oneHopTiers,
			/* （）#3：工具条「立即更新」的按钮态与结果摘要 */
			refreshButtonModel,
			refreshSummaryText,
			/* 作用域显式化 + 只读提案摘要（GET /proposals）的纯逻辑 */
			refreshScopeModel,
			refreshScopeText,
			refreshScopePrefix,
			refreshPayload,
			refreshNoticeText,
			proposalsQuery,
			proposalsRows,
			proposalsNote,
			PROPOSALS_LIMIT,
			PROPOSALS_LIMIT_MAX,
			PROPOSALS_DIFF_MAX,
			VIEWS: Object.freeze({				Filters,
				SearchBox,
				TierPopup,
				ProposalsPanel,
				GraphLegend,
				JournalTable,
				GraphCanvas,
				NodeDetail,
				GraphSection,
				ScholarGraphPage,
				ScholarGraphRightPane,
				RightbarOpenAction,
				RecordEditor,
				RoleEditor,
				TrackingToggle,
				ConflictDialog,
				ToastBar,
				ServiceStatusSection,
				ModelRoutesSection,
				/*  B 新增组件 */
				SplitHandle,
				HeightHandle,
				StatEntry,
				ShapeGlyph,
				JournalManager,
				GraphInfoPopover,
				InfoTable,
				RecordBodyEditor,
				/*  新增组件 */
				SettingsPane,
				/* 新增组件：跟踪数量控件 + 公开渠道信息段 */
				TrackingLimitSection,
				PublicChannelSection,
				/*  新增组件 */
				AuthorProfileBlocks,
				AuthorProfileSection,
				/* 新增组件：原生右栏详情 tab + PDF 右栏打开按钮 */
				ScholarGraphDetailPane,
				PdfSidebarButton,
				/* 新增组件：手动添加作者 / 论文（单条 / 批量 / 文件导入 → 查重 → 加入图谱） */
				AddNodePane,
				/* C3-1：右栏 tab 的图标就是左侧栏入口那一份（测试要能按引用断言「同一份 SVG 源」） */
				ScholarGraphIcon
			}),
			WRITE_ACTOR,
			WRITE_BUCKETS: ROLE_BUCKET_KEYS,
			WRITE_ROLE_OPTIONS: ROLE_OPTIONS,
			roleRowsFromFm,
			draftToList,
			listToDraft,
			writeErrorModel,
			ISSN_KEY: issnKey,
			NORMALIZE_NAME: normalizeJournalName,
			nameVariants,
			/* ：作者右栏两区的常量 / 纯模型 / 组件（自检直接调用） */
			AFFILIATION_EMPTY,
			COLLAB_EMPTY,
			CURRENT_EMPTY,
			NO_RECORD_HINT,
			COLLAB_FOLD_LIMIT,
			AFFILIATION_SOURCE_LABEL,
			AFFILIATION_STATUS_LABEL,
			yearSpanText,
			affiliationEntryModel,
			affiliationTimeline,
			affiliationSections,
			collaboratorEntryModel,
			collaboratorsModel,
			foldRows,
			authorProfileModel,
			affiliationRowNode,
			affiliationGroupNode,
			collaboratorRowNode,
			foldBlockNode,
			/*  #9 / 显示设置（view.json 的 #sgv:display 哨兵 → 画布）与设置悬浮窗 */
			DISPLAY_NS,
			DISPLAY_KEYS,
			DISPLAY_DEFAULTS,
			DISPLAY_RANGE,
			DISPLAY_LABEL,
			DISPLAY_HINT,
			DISPLAY_CARD_ID,
			DISPLAY_SENTINEL_KEY,
			DISPLAY_VIEW_KEYS,
			DISPLAY_VIEW_DEFAULTS,
			normalizeDisplaySettings,
			normalizeDisplayView,
			edgeAlphaFor,
			layoutFactors,
			createDisplayStore,
			displayStore,
			useDisplaySettings,
			encodeDisplayToken,
			decodeDisplayToken,
			displayViewFromPins,
			effectiveNodeAlpha,
			nodeClickable,
			GearGlyph,
			/* 单卡合并 / 跟踪数量 / 公开渠道信息（每个都有自检断言 + 负控） */
			nodeOverlayModel,
			TRACKING_LIMIT_MIN,
			TRACKING_LIMIT_MAX,
			TRACKING_LIMIT_DEFAULT,
			TRACKING_LIMIT_HINT,
			DISPLAY_LIMITS_PATH,
			DISPLAY_LIMITS_RESTART_HINT,
			normalizeTrackingLimit,
			displayLimitsVerdict,
			trackingLimitSaveVerdict,
			useDisplayLimits,
			TrackingLimitSection,
			publicChannelModel,
			PublicChannelSection,
			SettingsGearButton,
			SettingsDialog,
			/* better-sidebar 原生右栏详情 tab + PDF 走右栏「文件」打开（自检直接调用） */
			DETAIL_TAB_ID,
			DETAIL_TAB_TITLE,
			DETAIL_TAB_DESCRIPTION,
			DETAIL_TAB_ORDER,
			DETAIL_TAB_DEPS,
			PDF_TAB_TYPE,
			PDF_TAB_TYPE_SOURCE,
			PDF_BUTTON_LABEL,
			BETTER_SIDEBAR_MISSING_HINT,
			BETTER_SIDEBAR_HIDDEN_HINT,
			DETAIL_TAB_HIDDEN_HINT,
			PDF_TITLE_FALLBACK,
			pdfEntryOf,
			pdfOpenModel,
			openPdfInSidebar,
			betterSidebarMounted,
			absPathFromAddress,
			fileTitleOfPath,
			graphTabOpenFile,
			/* C3-1 共享真源：右栏 tab 与主面板读同一份 graph / view 切片。 */
			createGraphStore,
			graphStore,
			useSharedView,
			/* C3-2 手动添加：常量 / 纯模型 / 组件。 */
			LOOKUP_PATH,
			PARSE_LIST_PATH,
			ADD_NODES_PATH,
			LOCAL_FILE_PATH,
			ADD_ROW_STATUS_TEXT,
			ADD_RESULT_STATUS_TEXT,
			PARSE_SKIP_TEXT,
			ADD_SINGLE_MAX,
			ADD_LIST_MAX_ITEMS,
			parseSkippedReason,
			addRowKey,
			addLookupRowModel,
			addLookupErrorRowModel,
			addRowsFromParseList,
			addPlanModel,
			addRunModel,
			addRunText,
			AddNodePane,
			applyDetailTab
		});
		return module.exports;
	}
});
//# sourceURL=dsh-client-ui-knowledge-base/client.js
