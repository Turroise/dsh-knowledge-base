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
		const RIGHTBAR_TITLE = "知识库";
		/** Services of client-ui-sidebar-right; both are soft (see applyRightbar). */
		const RIGHTBAR_DEPS = Object.freeze(["sidebarRight", "sidebarRightTabs"]);
		const RIGHTBAR_UNMOUNTED_HINT = "右侧栏未挂载：先在会话里展开右侧栏，再点「刷新」";
		/* ---- 阶段 R：better-sidebar 原生右栏 tab + PDF 走右栏「文件」打开 ----
		   R1：软接线 ctx.inject(["betterSidebar"]) 注册一个原生右栏 tab 类型（不写 bottomOnly，
		   这样它同时成为宿主原生右栏的标签类型）。
		   C3-1（第四轮 C）：该 tab 的正文从「节点详情」升级为**整张追踪节点图** —— 复用
		   ScholarGraphPage 同一个实现（compact 模式），与主面板共享同一个 graphStore
		   （数据 + 视图语义），不复制第二份渲染、也不做第二份真源。
		   R2：论文详情里的 PDF 用 openTab({ type: 'editor', path }) —— 'editor' 是 better-sidebar
		   唯一把 path 翻成 dsh-resource://file/ 地址交给宿主的 tab 类型（见 PDF_TAB_TYPE_SOURCE）。 */
		const DETAIL_TAB_ID = "ui-scholar-graph:details";
		/** 右栏 tab 的外层名称是「知识库」；「追踪节点图」只作为知识库里的图页签名，不再占外层入口名。 */
		const DETAIL_TAB_TITLE = "知识库";
		const DETAIL_TAB_DESCRIPTION = "知识库：追踪节点图与入库状态（与主面板同一份数据源与视图状态）";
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
		const DETAIL_TAB_HIDDEN_HINT = "右栏「知识库」页签未激活：切到该标签页时才取数渲染";
		/** Live betterSidebar service, set only while the soft injection holds (see applyDetailTab). */
		let betterSidebarService = null;
		const API_PREFIX = "/api/scholar-graph";
		const STYLE_ID = "dsh-scholar-graph-style";
		const JOURNAL_PREVIEW_ROWS = 50;

		/* ---- canvas geometry (logical space; pan/zoom are applied on top) ---- */
		const CANVAS_WIDTH = 1000;
		const CANVAS_HEIGHT = 700;
		const CANVAS_PADDING = 64;
		/* C7：画布世界尺寸 = 容器实测尺寸；无 DOM / 尺寸异常时才回落到旧的 1000×700。 */
		const GRAPH_WORLD_FALLBACK = Object.freeze({ width: CANVAS_WIDTH, height: CANVAS_HEIGHT });
		/* C7：布局包围盒映射后，节点到 viewBox 四边的硬下限（像素）。 */
		const GRAPH_WORLD_MARGIN = 24;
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
		 * 需求 D2（阶段 D）：追踪角标与呼吸环互不遮蔽 —— 几何只在这里定义一次。
		 * SVG 的 y 轴向下，所以 135° 落在左下象限；pin 点在 -45°（右上），
		 * 两者角度差恒为 180°，径向又分处环内/环外（见 trackBadgeClearance），几何上不可能重叠。
		 */
		const TRACK_BADGE = Object.freeze({ RADIUS: 2.4, ANGLE_DEG: 135 });
		const PIN_DOT = Object.freeze({ RADIUS: 2.2, RATIO: 0.72, ANGLE_DEG: -45 });
		const CENTER_RING_GAP = 12;
		const CENTER_RING_WIDTH = 1.6;

		/**
		 * B 常量：分栏比例（#12）、边强度配色（#10）、期刊状态/检索（#7）、浮窗页签（#13）。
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

		/**
		 * T11（方案 C）：论文关系模式。
		 * 图里 paper-paper 目前只有主题相似与版本关系；支持/矛盾/引用等类型先保留白名单，
		 * 有数据时才显示，绝不把「主题相似」说成「支持」。
		 */
		const RELATION_EDGE_TYPES = Object.freeze([
			"SHARES_TOPIC_WITH",
			"VERSION_OF",
			"SUPPORTS",
			"CONTRADICTS",
			"CITES",
			"CITED_BY",
			"CONTENT_SIMILAR_TO"
		]);
		const RELATION_EDGE_LABELS = Object.freeze({
			SHARES_TOPIC_WITH: "主题相似",
			VERSION_OF: "版本关系",
			SUPPORTS: "支持",
			CONTRADICTS: "矛盾",
			CITES: "引用",
			CITED_BY: "被引用",
			CONTENT_SIMILAR_TO: "内容相似"
		});
		const RELATION_MODE_NOTE = "当前只有主题相似/版本关系；支持/矛盾关系需人工标注，尚未产生。";
		const RELATION_MODE_EMPTY = "当前只有主题相似/版本关系；支持/矛盾关系需人工标注，尚未产生。";
		const RELATION_FILTERS = Object.freeze({
			types: Object.freeze(["paper"]),
			highlightOnly: false,
			trackedOnly: false,
			connectedOnly: false,
			coauthorBothOnly: true
		});
		const RELATION_EDGE_STYLES = Object.freeze({
			SHARES_TOPIC_WITH: Object.freeze({ color: "var(--dsw-alias-label-tertiary)", dash: null }),
			VERSION_OF: Object.freeze({ color: "var(--dsw-alias-brand-primary)", dash: "6 3" }),
			SUPPORTS: Object.freeze({ color: "var(--dsw-alias-state-success-primary)", dash: null }),
			CONTRADICTS: Object.freeze({ color: "var(--dsw-alias-state-error-primary)", dash: "3 3" }),
			CITES: Object.freeze({ color: "var(--dsw-alias-state-business-primary)", dash: "1 3" }),
			CITED_BY: Object.freeze({ color: "var(--dsw-alias-state-business-primary)", dash: "6 3" }),
			CONTENT_SIMILAR_TO: Object.freeze({ color: "var(--dsw-alias-state-warn-primary)", dash: "2 4" })
		});
		const RELATION_EDGE_FALLBACK = Object.freeze({ color: "var(--dsw-alias-label-dimmed)", dash: null });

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

			/* A0 投影新增字段：文本框与层级过滤要用，缺一律 null / [] */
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

		/** 追踪状态兼容两种载荷：布尔（活索引覆盖后）与 { enabled }（graph.json 原始）。 */
		function nodeTracked(node) {
			const value = node === null || node === undefined ? null : node.tracking;
			return value === true || (isPlainObject(value) && value.enabled === true);
		}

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
				if (trackedOnly && !nodeTracked(node)) continue;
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

		/** 极简版 3099 的「追踪圈层」：已追踪节点 + 每个追踪作者分数最高的 14 位合作者
		 *  + 其论文 + 与这些节点相连的机构。默认只显示这一层，孤立小岛与无关两节点簇自然消失；
		 *  「显示全部」仍可回到 600 节点全图。没有任何追踪数据时返回 null（不擅自隐藏全图）。 */
		function trackedCoreIds(nodes, edges) {
			const list = Array.isArray(nodes) ? nodes : [];
			const edgeList = Array.isArray(edges) ? edges : [];
			const trackedIds = new Set(list.filter((node) => nodeTracked(node)).map((node) => node.id));
			if (trackedIds.size === 0) return null;
			const byId = new Map(list.map((node) => [node.id, node]));
			const adjacency = new Map();
			for (const edge of edgeList) {
				if (!byId.has(edge.from) || !byId.has(edge.to)) continue;
				if (!adjacency.has(edge.from)) adjacency.set(edge.from, []);
				if (!adjacency.has(edge.to)) adjacency.set(edge.to, []);
				adjacency.get(edge.from).push(edge);
				adjacency.get(edge.to).push(edge);
			}
			const trackedAuthors = list.filter((node) => node.type === "author" && nodeTracked(node));
			const topCoauthors = new Set();
			const paperIds = new Set();
			for (const author of trackedAuthors) {
				const links = adjacency.get(author.id) || [];
				const coauthors = links
					.filter((edge) => edge.type === "COAUTHORED_WITH")
					.map((edge) => ({ id: edge.from === author.id ? edge.to : edge.from, score: asNumber(edge.score) ?? 0 }))
					.filter((entry) => byId.has(entry.id))
					.sort((left, right) => right.score - left.score)
					.slice(0, 14);
				for (const entry of coauthors) topCoauthors.add(entry.id);
				for (const edge of links) {
					const otherId = edge.from === author.id ? edge.to : edge.from;
					if (byId.get(otherId)?.type === "paper") paperIds.add(otherId);
				}
			}
			const keep = new Set([...trackedIds, ...topCoauthors, ...paperIds]);
			for (const node of list) {
				if (node.type !== "institution") continue;
				const links = adjacency.get(node.id) || [];
				if (links.some((edge) => keep.has(edge.from) || keep.has(edge.to))) keep.add(node.id);
			}
			return keep;
		}

		/* ---- paper-paper relation mode (T11) ---- */

		function isRelationEdgeType(type) {
			return RELATION_EDGE_TYPES.includes(type);
		}

		function relationEdgeLabel(type) {
			return RELATION_EDGE_LABELS[type] ?? (typeof type === "string" && type !== "" ? type : "关系");
		}

		function relationEdgeStyle(type) {
			return RELATION_EDGE_STYLES[type] ?? RELATION_EDGE_FALLBACK;
		}

		/** 关系边悬浮提示：类型 + 分数 + 等级；缺失字段明确写「未知」，不输出 undefined。 */
		function relationEdgeTooltip(edge) {
			const item = isPlainObject(edge) ? edge : {};
			const score = asNumber(item.score);
			const scoreText = score === null ? "未知" : String(Math.round(score * 1000) / 1000);
			return relationEdgeLabel(item.type) + " · 分数 " + scoreText + " · " + edgeGradeLabel(item.grade);
		}

		/** 只保留论文节点和两端都是论文、类型在白名单里的边；不伪造任何关系。 */
		function buildRelationGraph(input) {
			const nodes = Array.isArray(input && input.nodes) ? input.nodes : [];
			const edges = Array.isArray(input && input.edges) ? input.edges : [];
			const paperNodes = nodes
				.filter((node) => isPlainObject(node) && node.type === "paper" && typeof node.id === "string" && node.id !== "")
				.slice()
				.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
			const paperIds = new Set(paperNodes.map((node) => node.id));
			const relationEdges = edges.filter((edge) => {
				if (!isPlainObject(edge) || !isRelationEdgeType(edge.type)) return false;
				return paperIds.has(edge.from) && paperIds.has(edge.to);
			});
			const byType = {};
			for (const edge of relationEdges) byType[edge.type] = (byType[edge.type] ?? 0) + 1;
			return {
				nodes: paperNodes,
				edges: relationEdges,
				papers: paperNodes.length,
				edgeCount: relationEdges.length,
				byType
			};
		}

		/** 模式条：计数、图例、语义缺口提示、空态。 */
		function relationModeBarModel(graph) {
			const item = isPlainObject(graph) ? graph : {};
			const byType = isPlainObject(item.byType) ? item.byType : {};
			const papers = asNumber(item.papers) ?? 0;
			const edgeCount = asNumber(item.edgeCount) ?? 0;
			const legend = RELATION_EDGE_TYPES
				.filter((type) => (byType[type] ?? 0) > 0)
				.map((type) => ({
					type,
					label: relationEdgeLabel(type),
					count: byType[type],
					color: relationEdgeStyle(type).color,
					dash: relationEdgeStyle(type).dash
				}));
			const semanticTypes = ["SUPPORTS", "CONTRADICTS", "CITES", "CITED_BY", "CONTENT_SIMILAR_TO"];
			const semanticCount = semanticTypes.reduce((sum, type) => sum + (byType[type] ?? 0), 0);
			return {
				title: "论文—论文关系：" + papers + " 篇 / " + edgeCount + " 条",
				papers,
				edgeCount,
				legend,
				note: semanticCount === 0 && edgeCount > 0 ? RELATION_MODE_NOTE : null,
				emptyText: edgeCount === 0 ? RELATION_MODE_EMPTY : null
			};
		}

		/**
		 * 进入模式前保存「选中/中心/缩放/固定」；选中收敛到论文，中心只保留论文中心。
		 * 固定状态临时关闭，否则点其他论文不会切换中心；退出时原样恢复。
		 */
		function relationModeEnterPlan(input) {
			const item = isPlainObject(input) ? input : {};
			const nodes = Array.isArray(item.nodes) ? item.nodes : [];
			const paperIds = nodes
				.filter((node) => isPlainObject(node) && node.type === "paper" && typeof node.id === "string")
				.map((node) => node.id)
				.sort();
			const paperSet = new Set(paperIds);
			const selectedId = paperSet.has(item.selectedId) ? item.selectedId : (paperIds[0] ?? null);
			const centerId = paperSet.has(item.centerId) ? item.centerId : null;
			return {
				saved: {
					selectedId: typeof item.selectedId === "string" ? item.selectedId : null,
					centerId: typeof item.centerId === "string" ? item.centerId : null,
					zoom: asNumber(item.zoom) ?? 1,
					frozen: item.frozen === true,
					frozenCenter: typeof item.frozenCenter === "string" ? item.frozenCenter : null,
					frozenSnapshot: isPlainObject(item.frozenSnapshot) ? item.frozenSnapshot : null
				},
				selectedId,
				centerId
			};
		}

		function relationModeExitPlan(saved) {
			const item = isPlainObject(saved) ? saved : {};
			return {
				selectedId: typeof item.selectedId === "string" ? item.selectedId : null,
				centerId: typeof item.centerId === "string" ? item.centerId : null,
				zoom: asNumber(item.zoom) ?? 1,
				frozen: item.frozen === true,
				frozenCenter: typeof item.frozenCenter === "string" ? item.frozenCenter : null,
				frozenSnapshot: isPlainObject(item.frozenSnapshot) ? item.frozenSnapshot : null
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
			/* C7：种子轨道跟随画布宽高比（旧实现取 min 边长，宽屏下种子天然是方块，
			   后续无论怎么缩放都填不满横向）。 */
			const spanX = Math.max(0, width / 2 - padding);
			const spanY = Math.max(0, height / 2 - padding);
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
				const radiusX = spanX * orbit;
				const radiusY = spanY * orbit;
				const count = list.length;
				list.forEach((node, index) => {
					const angle = index * GOLDEN_ANGLE + ringIndex * 0.7;
					const spread = Math.sqrt((index + 0.5) / count);
					positions.set(node.id, {
						x: centerX + radiusX * spread * Math.cos(angle),
						y: centerY + radiusY * spread * Math.sin(angle)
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

		/**
		 * C7：画布世界尺寸只由容器实测矩形决定；拿不到 DOM / 尺寸为 0 时回落 1000×700。
		 * 返回整数像素，宽高比与容器一致（1600×600 → 1600×600）。
		 */
		function graphWorldSize(rect) {
			const box = isPlainObject(rect) ? rect : null;
			const width = box === null ? null : asNumber(box.width);
			const height = box === null ? null : asNumber(box.height);
			if (width === null || height === null || width <= 0 || height <= 0) {
				return { width: GRAPH_WORLD_FALLBACK.width, height: GRAPH_WORLD_FALLBACK.height };
			}
			return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
		}

		/**
		 * C7：把布局包围盒映射进带 padding 的画布。x / y 各自独立映射 —— 等比缩放时，
		 * 1600×600 这类宽画布会被高度卡住，横向仍只用到约一半（与截图同一种留白）。
		 * 节点半径不参与缩放，只有坐标被映射，所以图标/文字尺寸保持可读。
		 */
		function fitPositionsToBox(positions, options) {
			const settings = isPlainObject(options) ? options : {};
			const width = asNumber(settings.width) ?? CANVAS_WIDTH;
			const height = asNumber(settings.height) ?? CANVAS_HEIGHT;
			const padding = Math.max(0, asNumber(settings.padding) ?? CANVAS_PADDING);
			const out = new Map();
			const source = positions instanceof Map ? positions : new Map();
			const entries = Array.from(source.entries()).filter(([, point]) => isPlainObject(point) && Number.isFinite(point.x) && Number.isFinite(point.y));
			if (entries.length === 0) return out;
			let minX = Infinity;
			let minY = Infinity;
			let maxX = -Infinity;
			let maxY = -Infinity;
			for (const [, point] of entries) {
				minX = Math.min(minX, point.x);
				minY = Math.min(minY, point.y);
				maxX = Math.max(maxX, point.x);
				maxY = Math.max(maxY, point.y);
			}
			const insetX = Math.min(padding, Math.max(0, width / 2 - 1));
			const insetY = Math.min(padding, Math.max(0, height / 2 - 1));
			const availableW = Math.max(1, width - insetX * 2);
			const availableH = Math.max(1, height - insetY * 2);
			const spanX = maxX - minX;
			const spanY = maxY - minY;
			for (const [id, point] of entries) {
				const nx = spanX < 1e-6 ? 0.5 : (point.x - minX) / spanX;
				const ny = spanY < 1e-6 ? 0.5 : (point.y - minY) / spanY;
				out.set(id, { x: insetX + nx * availableW, y: insetY + ny * availableH });
			}
			return out;
		}

		/** C7：SVG viewBox 与 world 一一对应；渲染处不再写死 "0 0 1000 700"。 */
		function graphViewBox(world) {
			const size = graphWorldSize(world);
			return "0 0 " + size.width + " " + size.height;
		}

		/** C7：viewBox→屏幕的换算（保留 preserveAspectRatio=meet 的居中留白，初始帧也能算对）。 */
		function graphPointerTransform(rect, world) {
			const box = isPlainObject(rect) ? rect : null;
			const size = graphWorldSize(world);
			const width = box === null ? 0 : asNumber(box.width) ?? 0;
			const height = box === null ? 0 : asNumber(box.height) ?? 0;
			if (width <= 0 || height <= 0) return { scale: 1, offsetX: 0, offsetY: 0 };
			const scale = Math.min(width / size.width, height / size.height) || 1;
			return { scale, offsetX: (width - size.width * scale) / 2, offsetY: (height - size.height * scale) / 2 };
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

		/* ---- tracking badge vs breathing ring geometry (batch D / D2) ---- */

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


		/* ==== A1：中心关联强度 / 连续尺寸 / Ⅰ-Ⅱ-Ⅲ 分层 / 力导向 / 搜索 / 文本盒 ==== */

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
		const PROPOSALS_TIMEOUT_MS = 8000;
		const APPLY_PROPOSAL_PATH = "/apply-proposal";
		const PROPOSALS_DIFF_MAX = 8;
		/* #8：画布高度（与右侧信息栏等高）拖拽范围 */
		const GRAPH_HEIGHT_MIN = 420;
		const GRAPH_HEIGHT_MAX_RESERVE = 160;
		const GRAPH_VIEWPORT_FALLBACK = 900;
		/* #8：宿主视图状态键是封闭白名单（lib/index.js 的 VIEW_KEYS 没有 height），
		   所以高度与超出 0..4 的 hop 用 pins 里的保留哨兵字符串携带，读回时再剥掉。 */
		const VIEW_SENTINEL_PREFIX = "#sgv:";
		/* #K2：高度已改真实键 graphHeight（宿主 VIEW_KEYS 与 sg_edit.py 白名单都已扩）；
		 * 这两个 height/hop 哨兵现在只用于**读回老视图**（写路径不再产生 #sgv:height）。 */
		const VIEW_SENTINEL_HEIGHT = "height";
		const VIEW_SENTINEL_HOP = "hop";
		/** 与宿主 VIEW_KEYS 同名，改一处必须同时改 sg_edit.py 的白名单。 */
		const VIEW_HEIGHT_KEY = "graphHeight";
		/* ---- #C1-c：视觉尺寸（图标略缩、点击判定区外扩、每档缩放加大） ---- */
		const NODE_ICON_SCALE = 0.88;
		const NODE_HIT_PAD = 5;
		const ZOOM_STEP = 1.4;
		/* ---- #C1-c：布局间距（斥力 / 理想边长 / 跨类型簇间距） ---- */
		const LAYOUT_SPACING = 1.05;
		const LAYOUT_LINK_FACTOR = 1.3;
		const LAYOUT_REPULSION = 0.028;
		const LAYOUT_CROSS_TYPE_BOOST = 1.3;
		const LAYOUT_CENTER_PULL = 0.016;
		/* ---- #C1-a：节点视觉权重分档（默认只把「其他作者」压暗） ---- */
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
		/* ---- #C3：局部视图分区（论文 / 作者 / 机构各一栏） ---- */
		const PARTITION_BANDS = Object.freeze([
			Object.freeze({ key: "paper", label: "论文" }),
			Object.freeze({ key: "author", label: "作者" }),
			Object.freeze({ key: "institution", label: "机构" })
		]);

		/* ---- 阶段 P：节点图显示设置（透明度 / 尺寸 / Miscellaneous）----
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
			/* 阶段 P（P7）：透明度下限从 0.05 调到 0（= 完全不可见，且不参与命中判定）。 */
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
			nodeOpacity: "被淡化的节点有多淡，全部视图（含追踪圈层 / 邻居层级 / 连通过滤）都生效（已追踪 / 一作 / 通讯恒为不透明，不跟这条滑杆）；被淡化的节点其边同比例变淡。",
			edgeOpacity: "所有边的整体不透明度，再乘各强度等级的基数。",
			iconSize: "图标半径倍率；点击判定区不缩小，仍比图标大一圈。",
			edgeWidthScale: "边宽倍率（只改粗细，不改强度配色）。",
			nodeGap: "力导向的理想边长倍率：越大整图越松。",
			bandGap: "跨类型（论文 / 作者 / 机构）斥力倍率：越大无关簇分得越开。"
		});
		/* ---- 阶段 C2-6（第四轮 F5 裁决）：每人「跟踪数量」----
		   范围 1–50、默认 10；真源是宿主 GET/POST /api/scholar-graph/display-limits（阶段 B 提供）。
		   宿主路由未就绪（404 / 501）时输入框禁用并写「需要重启 dsh web 后可用」，绝不假装保存成功。 */
		const TRACKING_LIMIT_MIN = 1;
		const TRACKING_LIMIT_MAX = 50;
		const TRACKING_LIMIT_DEFAULT = 10;
		const TRACKING_LIMIT_HINT = "可能提升视觉冗杂度，且需要重新抓取后才生效";
		/* §7.3：每位追踪作者额外抓引用量最高的 N 篇代表作（1–5，默认 2）。 */
		const REPRESENTATIVE_PAPERS_MIN = 1;
		const REPRESENTATIVE_PAPERS_MAX = 5;
		const REPRESENTATIVE_PAPERS_DEFAULT = 2;
		const REPRESENTATIVE_PAPERS_HINT = "代表作 = 引用量最高的 N 篇；改后重新抓取才生效";
		const DISPLAY_LIMITS_PATH = "/display-limits";
		const DISPLAY_LIMITS_RESTART_HINT = "需要重启 dsh web 后可用";
		/* 宿主 loader entry id（补丁 insert 的 id）；阶段 P（P1）起客户端不再注册 plugins.item 卡片，
			   常量保留给宿主补丁与自检对齐，不再被任何注册路径读取。 */
		const DISPLAY_CARD_ID = DISPLAY_NS;
		/* 阶段 P（P6）：视图态载荷 = 六项数值 + centerCardAlways（中心常显卡），一起进 #sgv:display。 */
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
					/* R14-C（P2-d）：hop 模式同样需要剪孤立点 —— 以前这里写 enabled: hopOnly === false，
					   恰好让「邻居层级」视图里的 0 度孤儿全部留下（中心与选中节点由 pinned 规则豁免）。 */
					enabled: true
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
					/* C7：不再把节点钉在矩形边界（旧 clamp 正是「沿四边一圈节点」的来源）。
					   自由演化，循环结束后统一按包围盒映射进带 padding 的画布。 */
					xs[i] += dx[i];
					ys[i] += dy[i];
				}
			}
			for (let i = 0; i < list.length; i += 1) positions.set(list[i].id, { x: xs[i], y: ys[i] });
			return fitPositionsToBox(positions, { width, height, padding });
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
				/* 节点 id 整串（paper:… / author:…）与去掉前缀的 slug 都可搜。 */
				const nodeId = asText(node.id);
				if (nodeId !== null) {
					const lowerId = nodeId.toLowerCase();
					const colon = lowerId.indexOf(":");
					const slug = colon >= 0 ? lowerId.slice(colon + 1) : lowerId;
					if (lowerId.includes(needle) || (needle.length > 0 && slug.includes(needle))) reasons.push("id：" + nodeId);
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

		/* 性能：结构化比较替代拼接签名。逐项比对四张 Map 的键与数值，不分配大字符串；仅在 effect 内比较。 */
		function targetsEqual(left, right) {
			if (left === right) return true;
			if (!isPlainObject(left) || !isPlainObject(right)) return false;
			const maps = ["pos", "radius", "edgeWidth", "edgeAlpha"];
			for (const key of maps) {
				const a = left[key];
				const b = right[key];
				if (!(a instanceof Map) || !(b instanceof Map) || a.size !== b.size) return false;
				for (const [id, value] of a.entries()) {
					if (!b.has(id)) return false;
					const other = b.get(id);
					if (key === "pos") {
						if (other === undefined || other === null || value === undefined || value === null) return false;
						if (value.x !== other.x || value.y !== other.y) return false;
					} else if (value !== other) return false;
				}
			}
			return true;
		}

		/**
		 * 目标值变化时启动一次 450ms 的 rAF 补间；没有 requestAnimationFrame（离线自检）
		 * 时直接跳到目标值。返回值 blur: 每帧读一次 Date.now() 推进，不需要外部计时器。
		 * 性能：依赖具体的 targets 引用而不是每次 render 拼接的字符串签名；
		 * instant（拖动中）不进入补间，避免每次 pointermove 重置 450ms 动画。
		 */
		function useTweenedTargets(targets, duration, options) {
			const instant = isPlainObject(options) && options.instant === true;
			const displayRef = React.useRef(null);
			const animRef = React.useRef(null);
			const frameRef = React.useState(0)[1];

			React.useEffect(() => {
				const from = displayRef.current;
				if (instant === true || from === null || from.pos.size === 0 || typeof requestAnimationFrame !== "function" || targetsEqual(from, targets)) {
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
			}, [targets, instant]);

			if (instant === true) {
				displayRef.current = targets;
				animRef.current = null;
				return targets;
			}
			const anim = animRef.current;
			if (anim === null) {
				if (displayRef.current === null) displayRef.current = targets;
				return displayRef.current;
			}
			const raw = clamp((Date.now() - anim.t0) / Math.max(1, anim.duration), 0, 1);
			const shown = lerpTargets(anim.from, anim.to, easeOutCubic(raw));
			displayRef.current = shown;
			return shown;
		}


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
					placeholder: "搜索名称 / 标题 / DOI / ORCID / 节点 id / 关键词",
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
						? h("div", { className: "sgg-searchEmpty" }, "没有匹配的节点：换个名称、DOI、节点 id 或关键词再试。")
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
						onSaved: props.onTrackingSaved,
						refresh: props.refresh,
						onViewProposals: props.onViewProposals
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
			const apply = isPlainObject(props.apply) ? props.apply : {};
			const results = isPlainObject(apply.results) ? apply.results : {};
			let body;
			if (view.loading === true) {
				body = h("div", { className: "sgg-proposalsEmpty" }, "读取提案摘要中…");
			} else if (error !== null) {
				body = h("div", { className: "sgg-proposalsError" }, (asText(error.message) ?? "读取提案失败") + "（提案文件仍在 scholar_graph/data/proposals/ 下，可按相对路径用记录查看器打开）");
			} else if (rows.length === 0) {
				body = h("div", { className: "sgg-proposalsEmpty" }, "没有待查看的提案差异：外部源与现有记录一致，或该节点还没跑过刷新。");
			} else {
				body = h("div", { className: "sgg-proposalsList" }, rows.map((row) => {
					const rowResult = isPlainObject(results[row.nodeId]) ? results[row.nodeId] : null;
					const busy = apply.busy === row.nodeId;
					return h("div", { key: "pp-" + row.key, className: "sgg-proposalRow", "data-node": row.nodeId },
						h("div", { className: "sgg-proposalMeta" }, row.meta),
						row.diff.length === 0 ? null : h("ul", { className: "sgg-proposalDiff" }, row.diff.map((line, index) => h("li", { key: "pd-" + index }, line))),
						h("div", { className: "sgg-proposalPath" }, row.fileLine),
						row.recordPath === null ? null : h("div", { className: "sgg-proposalPath" }, "现有记录：" + row.recordPath),
						h("div", { className: "sgg-proposalsActions" },
							h("button", {
								type: "button",
								className: "sgg-button",
								"data-role": "proposal-apply",
								"data-node": row.nodeId,
								disabled: busy || row.nodeId === "未知节点",
								title: "调用宿主 POST /apply-proposal（人工采纳，写 records；失败保留原因）",
								onClick: () => { if (typeof props.onApply === "function") props.onApply(row); }
							}, busy ? "采纳中…" : "采纳提案"),
							rowResult === null ? null : h("span", {
								className: "sgg-proposalResult",
								"data-role": "proposal-result",
								"data-tone": rowResult.ok === true ? "ok" : "error"
							}, rowResult.text)
						),
						h("div", { className: "sgg-proposalHint" }, "「采纳提案」由宿主按人工采纳通道写 records；客户端只发 nodeId，不直接写盘。")
					);
				}));
			}
			return h("div", { className: "sgg-proposalsPanel", "data-role": "proposals-panel" },
				h("div", { className: "sgg-proposalsHead" },
					h("span", { className: "sgg-proposalsTitle" }, "提案摘要（可采纳）"),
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
				/* #6：颜色 = 层级（Ⅰ 主题强调色 / Ⅱ 绿 / Ⅲ 灰）；未分级用中性浅灰，与 Ⅲ 不是同一个色阶。 */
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
				".sgg-root{box-sizing:border-box;display:flex;flex-direction:column;gap:16px;height:100%;min-height:0;padding:var(--kb-pad-top,24px) var(--kb-pad-x,28px) 24px;overflow:auto;background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit}",
				/* 阶段 P（P9/P10）：三级 + 未分级改用自有变量，亮/暗各一套；不再直接用 label-dimmed（白底 ~1.2:1 看不见）。 */
				".sgg-root{--sgg-level-1:var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary));--sgg-level-2:#1f7a4d;--sgg-level-3:#5b6270;--sgg-level-none:#6f7681}",
				"body[data-ds-dark-theme] .sgg-root,.sgg-root[data-theme='dark']{--sgg-level-1:var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary));--sgg-level-2:#4ade80;--sgg-level-3:#9aa3b2;--sgg-level-none:#6b7280}",
				".sgg-root[data-theme='light']{--sgg-level-1:var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary));--sgg-level-2:#1f7a4d;--sgg-level-3:#5b6270;--sgg-level-none:#6f7681}",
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
				".sgg-relationsBar{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}",
				".sgg-relationsHead{display:flex;align-items:center;gap:8px;flex-wrap:wrap}",
				".sgg-relationsTitle{font-size:13px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-primary)}",
				".sgg-relationsLegend{display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:11px;line-height:17px;color:var(--dsw-alias-label-secondary)}",
				".sgg-relationsLegendItem{display:inline-flex;align-items:center;gap:5px}",
				".sgg-relationsSwatch{flex:0 0 auto;overflow:visible}",
				".sgg-relationsNote,.sgg-relationsEmpty{font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary)}",
				".sgg-relationsEmpty{color:var(--dsw-alias-state-warn-primary)}",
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
				".sgg-kbAcquire{display:flex;flex-direction:column;gap:7px;border-top:0.5px solid var(--dsw-alias-border-l2);padding-top:9px;margin-top:2px}",
				".sgg-kbAcquireResult{display:flex;flex-direction:column;gap:6px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-2);padding:8px 10px}",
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
				".sgg-edgeBatch{pointer-events:none}",
				".sgg-edge{stroke:var(--dsw-alias-label-dimmed);stroke-opacity:.55;fill:none}",
				".sgg-edge[data-relation='1']{stroke-opacity:.9}",
				".sgg-edgeTooltip{position:fixed;z-index:60;pointer-events:none;max-width:320px;padding:5px 8px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:7px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:11px;line-height:17px;box-shadow:0 4px 14px var(--dsw-alias-border-l2)}",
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
				/* C4（issue 12）：三处 New! 标记共用一套视觉；通知呼吸但 reduced-motion 时静态。 */
				".sgg-newNotice{position:absolute;left:12px;top:10px;z-index:6;padding:4px 10px;border-radius:999px;border:1px solid var(--sgg-level-1);background:var(--dsw-alias-bg-layer-1);color:var(--sgg-level-1);font-size:11px;font-weight:600;letter-spacing:.2px;pointer-events:none;animation:sgg-newBreath 2.4s ease-in-out infinite}",
				"@keyframes sgg-newBreath{0%,100%{opacity:.5}50%{opacity:1}}",
				"@media (prefers-reduced-motion: reduce){.sgg-newNotice{animation:none;opacity:.9}}",
				".sgg-newBadge{fill:var(--sgg-level-1);font-size:10px;font-weight:700;font-style:italic;pointer-events:none;paint-order:stroke;stroke:var(--dsw-alias-bg-layer-1);stroke-width:2.4px}",
				".sgg-newBadgeInline{display:inline-block;margin-left:8px;padding:0 6px;border:1px solid var(--sgg-level-1);border-radius:999px;font-size:11px;line-height:1.5;vertical-align:middle;cursor:pointer;user-select:none}",
				".sgg-detail{display:flex;flex-direction:column;gap:10px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);padding:12px 14px;min-height:0;overflow:auto;max-height:100%}",
				".sgg-detailTitle{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;line-height:20px;max-width:none;white-space:normal;overflow-wrap:anywhere;word-break:break-word;text-overflow:clip}",
				".sgg-detailTitle .sgg-newBadgeInline{margin-left:auto;flex:0 0 auto}",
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
				/* 阶段 R：PDF 右栏打开按钮 / 右栏详情 tab 内的空态 */
				".sgg-pdfOpen{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:6px 0 2px}",
				".sgg-pdfOpen>button{appearance:none;padding:2px 10px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:7px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:11.5px;line-height:19px;cursor:pointer}",
				".sgg-pdfOpen>button[data-open='0']{color:var(--dsw-alias-label-secondary);cursor:not-allowed;opacity:.7}",
				".sgg-detailTab{display:flex;flex-direction:column;gap:10px;padding:2px}",
				".sgg-detailTab[data-visible='0']{padding:10px}",
				"@keyframes sgg-breath{0%{opacity:" + BREATH_RING.OPACITY_LOW + "}50%{opacity:" + BREATH_RING.OPACITY_HIGH + "}100%{opacity:" + BREATH_RING.OPACITY_LOW + "}}",
				"@media (prefers-reduced-motion: reduce){.sgg-ring{animation:none;opacity:.7}}",
				/* ---- A1: 文本盒 / 层级描边 / 搜索 / 层级弹窗 ---- */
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
				".sgg-searchInput{box-sizing:border-box;width:100%;height:32px;padding:0 10px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px}",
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
				".sgg-roleSource{grid-column:1/-1;font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}",
				".sgg-tracking{display:flex;flex-direction:column;gap:6px;border-top:0.5px solid var(--dsw-alias-border-l2);padding-top:10px}",
				".sgg-trackingHead{display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}",
				".sgg-trackingState{font-size:12px;font-weight:600;color:var(--dsw-alias-label-tertiary)}",
				".sgg-trackingState[data-on='1']{color:var(--dsw-alias-state-success-primary,var(--dsw-alias-brand-primary))}",
				".sgg-trackingMeta{font-size:11.5px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}",
				".sgg-trackingMeta[data-tone='error']{color:var(--dsw-alias-state-error-primary)}",
				".sgg-trackingActions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}",
				".sgg-trackingRefresh{display:flex;flex-direction:column;gap:4px;padding:7px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);font-size:11.5px;line-height:1.45;color:var(--dsw-alias-label-secondary)}",
				".sgg-trackingRefresh[data-state='error']{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}",
				".sgg-trackingRefreshLine{font-weight:600;color:var(--dsw-alias-label-primary)}",
				".sgg-trackingRefresh[data-state='error'] .sgg-trackingRefreshLine{color:var(--dsw-alias-state-error-primary)}",
				".sgg-trackingRefreshMeta{display:flex;gap:6px;align-items:baseline;flex-wrap:wrap;color:var(--dsw-alias-label-tertiary)}",
				".sgg-trackingRefreshMeta .sgg-mono{word-break:break-all}",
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
				/* ---- B：#8 三块横排 · #12 分栏 · #7 期刊管理 · #13 浮窗 · #18 正文编辑器 ---- */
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
				".sgg-addHistory{display:flex;flex-direction:column;gap:4px;max-height:220px;overflow:auto}",
				".sgg-addHistoryRow{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px;width:100%;padding:6px 8px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px;text-align:left;cursor:pointer}",
				".sgg-addHistoryRow:hover{background:var(--dsw-alias-bg-layer-3)}",
				".sgg-addHistoryTime,.sgg-addHistorySep{color:var(--dsw-alias-label-tertiary)}",
				".sgg-addHistoryIdent{overflow-wrap:anywhere}",
				".sgg-addHistoryNode{overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary)}",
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
				/* 阶段 P（P2/P4/P5）：齿轮按钮 + 设置悬浮窗。 */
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
				".sgg-settingsWindow{position:fixed;top:48px;bottom:24px;right:28px;z-index:71;display:flex;flex-direction:column;gap:12px;width:min(440px,calc(100vw - 48px));max-height:none;overflow:auto;padding:14px 16px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 18px 48px rgba(0,0,0,.24)}",
				".sgg-settingsWindowHead{display:flex;align-items:center;justify-content:space-between;gap:10px}",
				".sgg-settingsClose{width:24px;height:24px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:16px;line-height:1;cursor:pointer}",
				".sgg-settingsClose:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}",
				".sgg-settingsBlock{display:flex;flex-direction:column;gap:10px;padding-top:10px;border-top:0.5px solid var(--dsw-alias-border-l2)}",
				".sgg-settingsBlockTitle{font-size:12px;font-weight:600;line-height:18px;color:var(--dsw-alias-label-primary);margin:0}",
				".sgg-settingsRow{grid-template-columns:minmax(0,1fr) 148px 44px}",
				".sgg-settingsRowValue{font-variant-numeric:tabular-nums;text-align:right}",
				/* 拖高底栏时防压缩 —— 画布上方按钮/工具条固定 flex-shrink:0 + 最小高度（full/shell/scroll 通用）。 */
				".sgg-root>.sgg-header,.sgg-root>.sgg-paneBody,.sgg-root>.sgg-stats,.sgg-root>.sgg-path,.sgg-root>.sgg-notice{flex:0 0 auto}",
				".sgg-paneBody>*{flex:0 0 auto}",
				".sgg-header{min-height:48px}",
				".sgg-paneTabs{min-height:30px}",
				".sgg-graphTools{min-height:48px}",
				".sgg-filterBar{min-height:42px}",
				".sgg-relationsBar{min-height:52px}",
				".sgg-header>.sgg-toolbar{flex:0 0 auto;min-height:32px}",
				".sgg-graphTools .sgg-button{flex:0 0 auto;height:32px;min-height:32px}",
				".sgg-graphTools .sgg-searchInput{flex:0 0 auto;height:32px;min-height:32px}",
				".sgg-header .sgg-button{flex:0 0 auto;height:32px;min-height:32px}",
				".sgg-filterBar .sgg-button{flex:0 0 auto;height:26px;min-height:26px}",
				".sgg-paneTab{flex:0 0 auto;min-height:26px}",
				".sgg-graphWrap,.sgg-graphColumn,.sgg-heightHandle{flex-shrink:0}",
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

		async function fetchJson(path, options) {
			const init = {
				headers: { accept: "application/json" },
				cache: "no-store"
			};
			if (isPlainObject(options) && options.signal !== undefined && options.signal !== null) init.signal = options.signal;
			const response = await fetch(API_PREFIX + path, init);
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


		/* ---- 资源地址与 paper id 归一化 ---- */

		const FILE_ADDRESS_PREFIX = "dsh-resource://file/";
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
		 * Adapted from @deepseek-ai/dsh-util-workspace-path (MIT License,
		 * Copyright (c) 2026 DeepSeek); see THIRD_PARTY_NOTICES.md.
		 * Source: https://github.com/deepseek-ai/deepseek-harness
		 *         packages/util/workspace-path/src/file-address.ts
		 *
		 * Browser-safe pure helpers; the official package is not requireable from
		 * this single-file client bundle, so the functions are mirrored here. Keep
		 * parity with encodeSegment/encodePath/sessionFileAddress/absoluteFileAddress/
		 * fileAddressFor/resolveWorkspacePath/parseFileAddress; see
		 * test/test_client_address_mirror.mjs.
		 */
		function sessionFileAddress(sessionId, path) {
			const session = encodeAddressSegment(sessionId);
			const normalized = String(path).replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
			return FILE_ADDRESS_PREFIX + "session/" + session + "/" + encodeAddressPath(normalized);
		}

		function absoluteFileAddress(path) {
			const normalized = String(path).replace(/\\/g, "/");
			const unc = normalized.startsWith("//");
			const absolute = normalized.replace(/^\/+/, "");
			return FILE_ADDRESS_PREFIX + "absolute/" + (unc ? "/" : "") + encodeAddressPath(absolute);
		}

		function isWindowsStyleAddressPath(value) {
			return /^[A-Za-z]:[/\\]/.test(value) || value.startsWith("\\\\");
		}

		function isAbsoluteWorkspacePath(value) {
			return typeof value === "string" && (value.startsWith("/") || isWindowsStyleAddressPath(value));
		}

		function resolveWorkspacePath(cwd, path) {
			if (isAbsoluteWorkspacePath(path)) return path;
			if (cwd === undefined || cwd === "") return path;
			const separator = isWindowsStyleAddressPath(cwd) && cwd.includes("\\") ? "\\" : "/";
			return cwd.replace(/[/\\]+$/, "") + separator + path.replace(/^(?:\.?[/\\])+/, "");
		}

		function fileAddressFor(sessionId, cwd, path) {
			return sessionFileAddress(sessionId, resolveWorkspacePath(cwd, path));
		}

		/** Mirror of parseFileAddress: query/fragment ignored, percent-decoded, Windows drive or UNC preserved. */
		function parseFileAddress(address) {
			try {
				if (typeof address !== "string" || !address.startsWith(FILE_ADDRESS_PREFIX)) return undefined;
				const end = address.search(/[?#]/);
				const raw = address.slice(FILE_ADDRESS_PREFIX.length, end === -1 ? undefined : end);
				const parts = raw.split("/");
				const scope = parts[0];
				const rest = parts.slice(1);
				if (scope === "session") {
					const id = rest[0];
					const segments = rest.slice(1);
					if (id === undefined || id === "" || segments.length === 0) return undefined;
					return { scope, sessionId: decodeURIComponent(id), path: segments.map((segment) => decodeURIComponent(segment)).join("/") };
				}
				if (scope === "absolute") {
					const unc = rest[0] === "" && rest.length > 1;
					const segments = (unc ? rest.slice(1) : rest).map((segment) => decodeURIComponent(segment));
					if (segments.length === 0 || segments[0] === "") return undefined;
					if (unc) return { scope, path: "//" + segments.join("/") };
					return { scope, path: /^[A-Za-z]:$/.test(segments[0]) ? segments.join("/") : "/" + segments.join("/") };
				}
				return undefined;
			} catch {
				return undefined;
			}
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
			const root = normalizeAbsolutePath(typeof kbRoot === "string" ? kbRoot : "");
			if (root === null) return { ok: false, code: "bad-root", message: "宿主未返回可用的知识库根路径（kbRoot）", absPath: null };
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
		 * (graph.json: "paper:<slug>") while the route accepts only the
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
			const sgRoot = kbRoot === null ? null : kbRoot + "/scholar_graph";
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
				recordPath: record === null || sgRoot === null ? null : (record.charAt(0) === "/" ? record : sgRoot + "/" + record),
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

		/* ---- 阶段 R（R2）：论文节点的 PDF 走右栏「文件」方式打开 ---- */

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
		function openPdfInSidebar(model, serviceOverride) {
			const m = model === null || model === undefined ? {} : model;
			if (m.ok !== true) return { ok: false, message: typeof m.message === "string" ? m.message : "没有可打开的 PDF", seed: null };
			if (typeof m.absPath !== "string" || m.absPath === "") return { ok: false, message: "没有可打开的 PDF 路径", seed: null };
			const service = serviceOverride !== undefined ? serviceOverride : betterSidebarService;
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
		/** R15-C4：Agentero ambiguous 候选列表（文献库与图谱共用）。 */
		function KbPdfPicker(props) {
			const p = isPlainObject(props) ? props : {};
			const candidates = (Array.isArray(p.candidates) ? p.candidates : []).filter((entry) => isPlainObject(entry) && typeof entry.openId === "string" && entry.openId.length > 0);
			if (candidates.length === 0) return null;
			return h("div", { className: "kb-agenteroCandidates", "data-role": "pdf-picker", "data-pdf-action": "picker", "data-pdf-via": "", "data-pdf-code": "ambiguous" },
				h("div", { className: "kb-footNote" }, "Agentero 命中多个候选，请选择一篇："),
				candidates.map((entry) => h("button", {
					key: entry.openId,
					type: "button",
					className: "kb-button is-quiet",
					"data-role": "pdf-picker-choice",
					"data-pdf-open-id": entry.openId,
					"data-pdf-action": "picker",
					"data-pdf-via": "",
					"data-pdf-code": "ambiguous",
					onClick: () => { if (typeof p.onPick === "function") p.onPick(entry); }
				}, entry.title || entry.doi || entry.openId)));
		}

		function PdfSidebarButton(props) {
			const [decision, setDecision] = React.useState(null);
			const [busy, setBusy] = React.useState(false);
			const [hint, setHint] = React.useState(null);
			const [picker, setPicker] = React.useState([]);
			const [via, setVia] = React.useState(null);
			const [code, setCode] = React.useState(null);
			const p = props === null || props === undefined ? {} : props;
			const model = p.model === undefined ? null : p.model;
			/* R15-A：图谱详情也走统一入口 —— 论文节点有 DOI/标题时先 Agentero，未命中回退本地 PDF。 */
			const row = isPlainObject(p.row) ? p.row : null;
			const services = kbAgenteroServices();
			const caps = kbPdfCaps(services);
			const target = kbPdfTargets({ source: row, pdf: model });
			const ready = decision !== null ? decision : kbPdfOpenModel({ target, agentero: null, caps });
			const clickable = ready.clickable === true;
			const refusal = model !== null && typeof model.message === "string" && model.message.length > 0 ? model.message : null;
			const run = () => {
				if (clickable !== true || busy === true) return;
				setBusy(true);
				setPicker([]);
				setVia(null);
				setCode(null);
				Promise.resolve(kbPdfOpenFlow({ target, services, caps })).then((out) => {
					setBusy(false);
					setDecision(out.decision);
					const result = out.result === null || out.result === undefined ? {} : out.result;
					if (out.decision.action === "picker") {
						const model = isPlainObject(out.agentero) ? out.agentero : null;
						setPicker(model !== null && Array.isArray(model.candidates) ? model.candidates : []);
						setCode("ambiguous");
						setHint(out.decision.hint || "Agentero 命中多个候选，请选择一篇");
						return;
					}
					setVia(result.via ?? null);
					setCode(result.code ?? (out.decision.code ?? null));
					if (out.decision.action === "manual") {
						const value = target.doi !== null ? target.doi : (target.title !== null ? target.title : target.absPath);
						if (typeof value === "string" && value.length > 0 && typeof copyKbText === "function") {
							Promise.resolve(copyKbText(value)).then((ok) => setHint((ok === true ? "已复制：" : "复制失败：") + value), () => setHint("复制失败：" + value));
							return;
						}
					}
					setHint(kbPdfOpenNotice(result, ""));
				}, (error) => {
					setBusy(false);
					setCode("error");
					setHint("打开失败：" + (error !== null && error !== undefined && error.message ? error.message : String(error)));
				});
			};
			const choose = (entry) => {
				if (busy === true) return;
				setPicker([]);
				setDecision(kbPdfOpenModel({ target, agentero: { status: "hit", openId: entry.openId, address: entry.address }, caps }));
				const result = kbPdfOpenDispatch({ action: "agentero", openId: entry.openId, address: entry.address, absPath: target.absPath, label: target.title }, services);
				setVia(result.via ?? null);
				setCode(result.code ?? null);
				setHint(kbPdfOpenNotice(result, ""));
			};
			return h("div", { className: "sgg-pdfOpen", "data-pdf-type": PDF_TAB_TYPE, "data-pdf-source": PDF_TAB_TYPE_SOURCE, "data-pdf-action": ready.action, "data-pdf-via": via ?? "", "data-pdf-code": code ?? ready.code ?? "" },
				h("button", {
					type: "button",
					"data-pdf-action": ready.action,
					"data-pdf-via": via ?? "",
					"data-pdf-code": code ?? ready.code ?? "",
					"data-open": clickable ? "1" : "0",
					"aria-disabled": clickable ? "0" : "1",
					disabled: clickable !== true || busy === true,
					title: [ready.hint, refusal].filter((part) => typeof part === "string" && part.length > 0).join(" · "),
					onClick: run
				}, (busy === true ? "打开中…" : PDF_BUTTON_LABEL) + (hint === null ? "" : " · " + hint)),
				h("span", { className: "sgg-subtitle" }, clickable === true ? (typeof ready.label === "string" ? ready.label : (ready.hint ?? "")) : (refusal ?? ready.hint ?? "")),
				h(KbPdfPicker, { candidates: picker, onPick: choose }));
		}
		/* ---- batch D: read-only status sections (service status + model routes) ---- */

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

		/* ---- #K1：入库三按钮（POST /ingest-paper） ---- */

		/* 宿主 handleIngestPaper 的同一份 mode 白名单；多了会被 400 挡，不如在这里就不给按。 */
		const INGEST_MODES = Object.freeze([
			{ mode: "existing-pdf", label: "入库（本地 PDF）", hint: "同名文件优先（00_inbox/scholar_graph_oa|pdf/<paperId>.pdf）；没有同名时按图谱论文标题唯一匹配，歧义不猜" },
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

		/* ---- R5-T7：上传入库 UI ---- */

		const KB_UPLOAD_DEFAULT_DEST = "00_inbox/pdf";
		const KB_UPLOAD_ACCEPT = ".pdf,.md,.txt,.bib,.ris,image/*";
		const KB_NO_OA_CANDIDATE_TEXT = "该论文没有可程序化下载的开放获取 PDF（出版商反爬或仅 landing page）；请用『上传 PDF』把机构订阅下载的 PDF 放进 00_inbox/pdf 后再入库";

		/** 宿主 POST /kb-upload 的 URL：filename 必填，dest 可选（默认让 PDF 落到 00_inbox/pdf，由宿主按类型纠正）。 */
		function kbUploadUrl(fileName, dest) {
			const query = new URLSearchParams();
			query.set("filename", typeof fileName === "string" ? fileName : String(fileName === undefined || fileName === null ? "" : fileName));
			const target = dest === undefined ? KB_UPLOAD_DEFAULT_DEST : dest;
			if (typeof target === "string" && target.length > 0) query.set("dest", target);
			return API_PREFIX + "/kb-upload?" + query.toString();
		}

		/** 上传成功响应（宿主是扁平 {ok,path,dest,...}，不是 {data}）→ 一行可读结果。 */
		function kbUploadResultText(body) {
			const data = body !== null && typeof body === "object" ? body : {};
			const path = typeof data.path === "string" && data.path.length > 0 ? data.path : null;
			const dest = typeof data.dest === "string" && data.dest.length > 0 ? data.dest : null;
			const correctedFrom = typeof data.correctedFrom === "string" && data.correctedFrom.length > 0 ? data.correctedFrom : null;
			const renamedFrom = typeof data.renamedFrom === "string" && data.renamedFrom.length > 0 ? data.renamedFrom : null;
			const bytes = typeof data.bytes === "number" && Number.isFinite(data.bytes) ? data.bytes : null;
			const parts = [];
			if (path !== null) parts.push("已保存：" + path);
			if (dest !== null) parts.push("目录：" + dest);
			if (correctedFrom !== null) parts.push("已按类型纠正到 " + (dest === null ? "目标目录" : dest) + "（请求的是 " + correctedFrom + "）");
			if (renamedFrom !== null) parts.push("同名文件已存在，保存为 " + String(data.filename || "新文件名"));
			if (bytes !== null && bytes > 0) parts.push(String(bytes) + " 字节");
			if (typeof data.reason === "string" && data.reason.length > 0) parts.push(data.reason);
			return parts.length > 0 ? parts.join(" · ") : "上传完成，但宿主没有返回路径";
		}

		/** 上传失败响应 → 可读错误（保留 code / message / 状态码，不吞成「失败」两个字）。 */
		function kbUploadFailureText(body, status) {
			const data = body !== null && typeof body === "object" ? body : {};
			const error = data.error !== null && typeof data.error === "object" ? data.error : null;
			const code = error !== null && typeof error.code === "string"
				? error.code
				: (typeof data.code === "string" ? data.code : null);
			const message = error !== null && typeof error.message === "string"
				? error.message
				: (typeof data.message === "string" ? data.message : null);
			const reason = typeof data.reason === "string" && data.reason.length > 0 ? data.reason : null;
			const text = message !== null ? message : (reason !== null ? reason : (code !== null ? code : "上传失败"));
			return text
				+ (code !== null && message !== null ? "（" + code + "）" : "")
				+ (typeof status === "number" ? "（HTTP " + status + "）" : "");
		}

		/** 队列更新只增不删：失败的条目留在列表里，成功也不会把别的行挤掉。 */
		function kbUploadQueuePatch(items, id, patch) {
			const source = Array.isArray(items) ? items : [];
			const next = patch !== null && typeof patch === "object" ? patch : {};
			return source.map((item) => item !== null && typeof item === "object" && item.id === id
				? Object.assign({}, item, next)
				: item);
		}

		function kbUploadQueueSummary(items) {
			const source = Array.isArray(items) ? items : [];
			const summary = { total: source.length, pending: 0, uploading: 0, done: 0, error: 0 };
			for (const item of source) {
				const status = item !== null && typeof item === "object" && typeof item.status === "string" ? item.status : "pending";
				if (summary[status] !== undefined) summary[status] += 1;
			}
			return summary;
		}

		/** 入库管理里的 PDF 行：优先用宿主返回的 paperId（可能来自标题匹配），再退回文件名 <paperId>.pdf。 */
		function kbInboxPaperId(row) {
			const source = row !== null && typeof row === "object" ? row : {};
			if (typeof source.paperId === "string" && HOST_PAPER_ID_RE.test(source.paperId)) return source.paperId;
			/* An explicit ambiguity verdict from the host must not be overridden by the legacy
			   "filename looks like a slug" fallback: two title matches are not a decision. */
			if (Array.isArray(source.paperCandidates) && source.paperCandidates.length > 0) return null;
			const name = typeof source.name === "string" ? source.name : "";
			if (!/\.pdf$/i.test(name)) return null;
			const stem = name.replace(/\.pdf$/i, "");
			return HOST_PAPER_ID_RE.test(stem) ? stem : null;
		}

		function kbInboxIngestModel(row, busy) {
			const paperId = kbInboxPaperId(row);
			const status = row !== null && typeof row === "object" && typeof row.status === "string" ? row.status : null;
			const inFlight = busy === true;
			let disabled = false;
			let reason = row !== null && row !== undefined && row.paperMatch === "title"
				? "按标题唯一匹配到「" + String(row.paperTitle || "") + "」→ paper:" + String(paperId) + "；同名文件优先，其次使用这份匹配"
				: "用 existing-pdf 模式入库：同名文件优先，其次按图谱论文标题唯一匹配（不猜）";
			if (paperId === null) {
				disabled = true;
				const candidates = row !== null && row !== undefined && Array.isArray(row.paperCandidates) ? row.paperCandidates : [];
				reason = candidates.length > 0
					? "文件名同时匹配到多篇论文，无法唯一确定；请把文件名改成 <paperId>.pdf"
					: "未匹配到图谱论文节点：请把文件名改成 <paperId>.pdf，或先在追踪节点图中添加/追踪该论文";
			} else if (status === "ingested") {
				disabled = true;
				reason = "已入库：不再提供入库动作（要重跑请在会话里用 force）";
			} else if (inFlight) {
				disabled = true;
				reason = "正在执行 existing-pdf，等它结束";
			}
			return { paperId, mode: "existing-pdf", disabled, reason, label: inFlight ? "入库中…" : "入库" };
		}

		function isNoOaCandidateFailure(input, status) {
			const body = input !== null && typeof input === "object" ? input : {};
			const stage = typeof body.stage === "string" ? body.stage : null;
			const reason = typeof body.reason === "string" ? body.reason : null;
			const code = body.error !== null && typeof body.error === "object" && typeof body.error.code === "string" ? body.error.code : null;
			if (reason === "no_oa_candidate" || code === "no_oa_candidate") return true;
			if (stage === "oa_candidates") return true;
			return status === 404 && reason !== null && /oa/i.test(reason);
		}

		/** 宿主失败约定 {ok:false, stage, reason} -> 一行可读文本（不吞阶段）。 */
		function ingestFailureText(body, status) {
			const data = body !== null && typeof body === "object" ? body : {};
			const stage = typeof data.stage === "string" && data.stage !== "" ? data.stage : null;
			const reason = typeof data.reason === "string" && data.reason !== ""
				? data.reason
				: (data.error && typeof data.error.code === "string" ? data.error.code : "ingest_failed");
			const tail = typeof data.stderr_tail === "string" && data.stderr_tail !== "" ? data.stderr_tail.split("\n").slice(-1)[0] : null;
			if (isNoOaCandidateFailure(data, status)) {
				const technical = [reason, stage === null ? null : "阶段 " + stage, typeof status === "number" ? "HTTP " + status : null].filter((part) => part !== null).join(" · ");
				return KB_NO_OA_CANDIDATE_TEXT + (technical.length > 0 ? "（" + technical + "）" : "");
			}
			return (stage === null ? "" : "阶段 " + stage + " · ") + reason
				+ (typeof status === "number" ? "（HTTP " + status + "）" : "")
				+ (tail === null ? "" : "：" + tail.slice(0, 200));
		}

		/** OA 失败体里的论文/landing 链接；只放行 http(s)，拒绝 javascript: 等伪协议。 */
		function safeExternalUrl(value) {
			const text = asText(value);
			if (text === null || /^https?:\/\/\S+$/i.test(text) !== true) return null;
			return text;
		}

		function oaFailureModel(body) {
			const data = body !== null && typeof body === "object" ? body : {};
			return {
				paperUrl: safeExternalUrl(data.paper_url),
				landingUrl: safeExternalUrl(data.landing_url),
				manualHint: asText(data.manual_hint) ?? "下载 PDF 后放到 00_inbox/pdf 再执行入库"
			};
		}

		/** OA 失败的可点击链接区；上传入口仍由调用方保留在下方。 */
		function OaFailureLinks(props) {
			const model = isPlainObject(props) && isPlainObject(props.model) ? props.model : oaFailureModel(null);
			if (model.paperUrl === null && model.landingUrl === null) return null;
			return h("div", { className: "sgg-notice", "data-tone": "warn", "data-role": "oa-failure-links" },
				h("div", null, "没有可直接下载的 OA PDF。请先手动下载，放到 00_inbox/pdf，再执行入库。"),
				h("div", { className: "sgg-toolbar" },
					model.paperUrl === null ? null : h("a", {
						className: "sgg-button",
						"data-role": "oa-paper-link",
						href: model.paperUrl,
						target: "_blank",
						rel: "noopener noreferrer"
					}, "打开论文页"),
					model.landingUrl === null ? null : h("a", {
						className: "sgg-button",
						"data-role": "oa-landing-link",
						href: model.landingUrl,
						target: "_blank",
						rel: "noopener noreferrer"
					}, "打开 OA landing 页")),
				h("div", { className: "sgg-emptyHint" }, model.manualHint + "；上传入口仍可用。")
			);
		}

		/** 从任意页签跳到入库管理并把焦点送到上传区（缺失 DOM 时静默降级；不伪造文件对话框）。 */
		function kbFocusUploadZone() {
			try {
				kbOpenTab("inbox");
			} catch {
				/* 离线/测试桩没有导航，继续只做 DOM 聚焦 */
			}
			const focus = () => {
				try {
					if (typeof document === "undefined" || document === null) return;
					const zone = document.getElementById("kb-upload-zone");
					if (zone === null || zone === undefined) return;
					if (typeof zone.scrollIntoView === "function") zone.scrollIntoView({ block: "center", behavior: "smooth" });
					if (typeof zone.focus === "function") zone.focus();
					const input = typeof zone.querySelector === "function" ? zone.querySelector("input[type=file]") : null;
					if (input !== null && input !== undefined && typeof input.focus === "function") input.focus();
				} catch {
					/* 不做第二次尝试 */
				}
			};
			if (typeof setTimeout === "function") setTimeout(focus, 80);
			else focus();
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
				error.noOaCandidate = isNoOaCandidateFailure(body, response.status);
				error.oa = oaFailureModel(body);
				throw error;
			}
			return body;
		}

		/* ---- B-P2 / 会话式入库。宿主只构建提示词；客户端填入可编辑草稿，不自动发送。 ---- */
		const KB_INGEST_SESSION_PATH = "/kb-ingest-session";

		function ingestSessionPayload(paperId, options) {
			const opts = options !== null && options !== undefined && typeof options === "object" ? options : {};
			const payload = { mode: "session" };
			if (typeof paperId === "string" && paperId !== "") payload.paperId = paperId;
			if (typeof opts.citekey === "string" && opts.citekey !== "") payload.citekey = opts.citekey;
			if (typeof opts.pdfPath === "string" && opts.pdfPath !== "") payload.pdfPath = opts.pdfPath;
			if (typeof opts.paperTitle === "string" && opts.paperTitle !== "") payload.paperTitle = opts.paperTitle;
			if (typeof opts.status === "string" && opts.status !== "") payload.status = opts.status;
			if (Array.isArray(opts.gaps)) payload.gaps = opts.gaps;
			return payload;
		}

		async function postIngestSession(payload) {
			const response = await fetch(API_PREFIX + KB_INGEST_SESSION_PATH, {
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
			if (!response.ok || (body !== null && typeof body === "object" && body.ok === false)) {
				const code = body && body.error && typeof body.error.code === "string" ? body.error.code : "HTTP " + response.status;
				const message = body && body.error && typeof body.error.message === "string" ? body.error.message : "生成入库提示词失败";
				const error = new Error(code + "：" + message);
				error.status = response.status;
				error.code = code;
				error.workspaceId = body && typeof body.workspaceId === "string" ? body.workspaceId : null;
				throw error;
			}
			return body;
		}

		/** 宿主只返回提示词草稿；这里把它放进 uiWorkspace.startSession 的输入框，绝不发送。 */
		async function kbStartSessionDraft(workspaceId, prompt, preset, ctxOverride) {
			const workspace = typeof workspaceId === "string" ? workspaceId.trim() : "";
			const text = typeof prompt === "string" ? prompt : "";
			const agentPreset = typeof preset === "string" && preset.length > 0 ? preset : "kb-curator-ptc";
			if (workspace.length === 0 || text.length === 0) {
				return { ok: false, message: "宿主没有返回 workspaceId 或 prompt，无法创建草稿" };
			}
			const ctx = ctxOverride !== undefined ? ctxOverride : kbPluginCtx;
			if (ctx === null || ctx === undefined) return { ok: false, message: "插件上下文未就绪" };
			let ui = null;
			try {
				ui = ctx.uiWorkspace;
			} catch {
				ui = null;
			}
			if ((ui === null || ui === undefined || typeof ui.startSession !== "function") && typeof ctx.get === "function") {
				try {
					ui = ctx.get("uiWorkspace");
				} catch {
					ui = null;
				}
			}
			if (ui === null || ui === undefined || typeof ui.startSession !== "function") {
				return { ok: false, message: "当前宿主没有 uiWorkspace.startSession（服务缺席或契约变更）" };
			}
			try {
				const result = await ui.startSession(workspace, {
					agentPreset,
					prompt: text,
					whenDraftExists: "append"
				});
				if (result === false) return { ok: false, message: "uiWorkspace.startSession 返回 false" };
				return { ok: true, message: null, result };
			} catch (error) {
				return { ok: false, message: error !== null && error !== undefined && error.message ? error.message : String(error) };
			}
		}

		/** 会话结果：成功只表示草稿已填入，不表示已发送；失败时把 prompt、workspace、preset 留在面板里可复制。 */
		function ingestSessionResultModel(body, start) {
			const data = body !== null && typeof body === "object" ? body : {};
			const prompt = typeof data.prompt === "string" ? data.prompt : "";
			const workspaceId = typeof data.workspaceId === "string" ? data.workspaceId : "";
			const preset = typeof data.preset === "string" && data.preset.length > 0 ? data.preset : "kb-curator-ptc";
			const started = start !== null && start !== undefined && typeof start === "object" && start.ok === true;
			if (prompt.length === 0 || workspaceId.length === 0) {
				return { tone: "warn", rawStatus: "contract", started: false, text: "宿主没有返回 prompt、workspaceId（契约变更），草稿未创建；请复制工作区与预设后手动新建会话。", prompt, workspaceId, preset };
			}
			return {
				tone: started ? "ok" : "warn",
				rawStatus: started ? "draft" : "manual",
				started,
				prompt,
				workspaceId,
				preset,
				text: started
					? "已把入库提示词填入可编辑草稿，未发送；请在输入框修改后自行发送。"
					: "未能自动打开草稿：" + ((start !== null && start !== undefined && typeof start.message === "string") ? start.message : "uiWorkspace.startSession 不可用") + "；请复制下方提示词，在工作区手动新建会话。"
			};
		}

		/** 会话草稿结果：成功要说「未发送」；失败要把 prompt、workspace、preset 留在可复制控件里。 */
		function IngestSessionNotice(props) {
			const result = props !== null && props !== undefined && typeof props === "object" ? props.result : null;
			if (result === null || result === undefined) return null;
			return h("div", { className: typeof props.className === "string" ? props.className : "sgg-notice", "data-tone": result.tone, "data-role": "ingest-session-result" },
				h("div", null, result.text),
				result.workspaceId === undefined || result.preset === undefined
					? null
					: h("div", { className: "sgg-emptyHint" }, "workspace " + result.workspaceId + " · preset " + result.preset),
				typeof result.prompt === "string" && result.prompt.length > 0
					? h("textarea", {
						className: "sgg-textarea",
						"data-role": "ingest-session-prompt",
						readOnly: true,
						rows: 8,
						value: result.prompt,
						title: "可选中复制；不会自动发送"
					})
					: null
			);
		}

		function IngestSection(props) {
			const paperId = props.paperId === undefined ? null : props.paperId;
			const model = props.model === undefined ? null : props.model;
			const status = model === null || model === undefined ? null : model.status;
			const [busy, setBusy] = React.useState(null);
			const [result, setResult] = React.useState(null);
			const [sessionBusy, setSessionBusy] = React.useState(false);
			const [sessionResult, setSessionResult] = React.useState(null);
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
					const noOa = error !== null && error !== undefined && error.noOaCandidate === true;
					setResult({ tone: "warn", text: ingestLabel(mode) + " 失败：" + text, noOa, oa: error !== null && error !== undefined ? error.oa : null });
				} finally {
					setBusy(null);
				}
			};
			const startSession = async () => {
				if (sessionBusy === true) return;
				setSessionBusy(true);
				setSessionResult(null);
				try {
					const body = await postIngestSession(ingestSessionPayload(paperId, {
						citekey: model !== null && model !== undefined ? model.citekey : null,
						status,
						gaps: model !== null && model !== undefined ? model.gaps : null
					}));
					const data = body !== null && typeof body === "object" ? body : {};
					const started = await kbStartSessionDraft(data.workspaceId, data.prompt, data.preset);
					setSessionResult(ingestSessionResultModel(data, started));
				} catch (error) {
					const text = error !== null && error !== undefined && typeof error.message === "string" ? error.message : String(error);
					setSessionResult({ tone: "warn", text: "生成入库草稿失败：" + text, prompt: "", workspaceId: "", preset: "kb-curator-ptc" });
				} finally {
					setSessionBusy(false);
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
				h("div", { className: "sgg-toolbar", key: "ingest-session" },
					h("button", {
						type: "button",
						className: "sgg-button",
						"data-mode": "session",
						disabled: sessionBusy === true || typeof paperId !== "string" || HOST_PAPER_ID_RE.test(paperId) === false,
						title: typeof paperId !== "string" || HOST_PAPER_ID_RE.test(paperId) === false
							? "缺少可用 paper id，无法为这篇论文生成入库草稿"
							: "只生成可编辑草稿并填入输入框，不自动发送；用户自行决定何时发送",
						onClick: startSession
					}, sessionBusy === true ? "生成会话草稿中…" : "入库（会话草稿）"),
					h("span", { className: "sgg-emptyHint" }, "会话式：只把提示词放进可编辑草稿，不自动发送；发送前请核对 PDF/论文。")),
				sessionResult === null
					? null
					: h(IngestSessionNotice, { key: "ingest-session-result", result: sessionResult }),
				busy === null
					? null
					: h("div", { className: "sgg-emptyHint", key: "ingest-busy" }, "正在跑 " + ingestLabel(busy) + "：宿主最多等 300 秒，期间同篇论文的请求会收到 busy。"),
				result === null
					? null
					: h("div", { className: "sgg-notice", "data-tone": result.tone, key: "ingest-result" }, result.text),
				result !== null && result.noOa === true
					? h(OaFailureLinks, { key: "ingest-oa-links", model: result.oa })
					: null,
				result !== null && result.noOa === true
					? h("div", { className: "sgg-toolbar", key: "ingest-no-oa", "data-role": "ingest-upload-recovery" },
						h("button", {
							type: "button",
							className: "sgg-button",
							"data-role": "focus-upload-zone",
							onClick: () => { kbFocusUploadZone(); }
						}, "上传 PDF 到 00_inbox/pdf"),
						h("span", { className: "sgg-emptyHint" }, "浏览器下载的机构订阅 PDF 先上传，再对同一 paperId 用 existing-pdf 入库；不绕过 Cloudflare / 订阅权限。")
					)
					: null,
				h("div", { className: "sgg-emptyHint", key: "ingest-hint" }, "按钮走宿主 POST /ingest-paper：真写知识库、可能联网取 PDF；入库后回读到 ingested 或 partial 才算写成功（partial = 摘要未跑，会列出缺口），失败会显示阶段与脚本尾行。")
			);
		}

		/**
		 * R15-C3：获取全文（单篇）。只调宿主 /kb-sources/acquire，合法 OA / 机构订阅；
		 * no gray / Sci-Hub / Tor；成功只落 inbox，不自动入库。
		 */
		function KbAcquireSection(props) {
			const p = props !== null && props !== undefined && typeof props === "object" ? props : {};
			const paperId = typeof p.paperId === "string" && HOST_PAPER_ID_RE.test(p.paperId) ? p.paperId : null;
			const identifier = typeof p.identifier === "string" && p.identifier.length > 0
				? p.identifier
				: (paperId === null ? null : "paper:" + paperId);
			/* initialResult / initialFailure 是离线自检注入入口；运行时调用方不传。 */
			const [busy, setBusy] = React.useState(false);
			const [result, setResult] = React.useState(() => (isPlainObject(p.initialResult) ? p.initialResult : null));
			const [failure, setFailure] = React.useState(() => (isPlainObject(p.initialFailure) ? p.initialFailure : null));
			const [sessionBusy, setSessionBusy] = React.useState(false);
			const [sessionResult, setSessionResult] = React.useState(null);
			const navigateInbox = () => {
				if (typeof p.onNavigate === "function") p.onNavigate("inbox");
				else if (typeof kbOpenTab === "function") kbOpenTab("inbox");
			};
			const acquire = () => {
				if (busy === true || identifier === null) return;
				setBusy(true);
				setResult(null);
				setFailure(null);
				setSessionResult(null);
				postJson(KB_SOURCES_PATH + "/acquire", { identifier }).then((body) => {
					const data = kbAcquireResultModel(body);
					if (data.found !== true) {
						setFailure({ code: "acquire_no_file", message: "宿主没有返回已获取的全文", manualUpload: null, path: data.path });
						return;
					}
					setResult(data);
				}, (error) => {
					setFailure(kbAcquireFailureModel(error));
				}).finally(() => { setBusy(false); });
			};
			const startSession = () => {
				if (sessionBusy === true || paperId === null) return;
				setSessionBusy(true);
				setSessionResult(null);
				postIngestSession(ingestSessionPayload(paperId, { status: "absent" })).then(async (body) => {
					const data = body !== null && typeof body === "object" ? body : {};
					const started = await kbStartSessionDraft(data.workspaceId, data.prompt, data.preset);
					setSessionResult(ingestSessionResultModel(data, started));
				}, (error) => {
					const message = error && error.message ? error.message : String(error);
					setSessionResult({ tone: "warn", text: "生成入库草稿失败：" + message, prompt: "", workspaceId: "", preset: "kb-curator-ptc" });
				}).finally(() => { setSessionBusy(false); });
			};
			if (identifier === null) {
				return h("div", { className: "sgg-kbAcquire", "data-role": "acquire-section" },
					h("div", { className: "sgg-sectionTitle" }, "获取全文（插件）"),
					h("div", { className: "sgg-emptyHint" }, "缺少可用 paperId / DOI / arXiv，无法自动获取；请从文献源条目或手动上传。"));
			}
			const manual = failure !== null && isPlainObject(failure.manualUpload) ? failure.manualUpload : null;
			return h("div", { className: "sgg-kbAcquire", "data-role": "acquire-section", "data-busy": busy === true ? "1" : "0" },
				h("div", { className: "sgg-sectionTitle" }, "获取全文（插件）"),
				h("div", { className: "sgg-toolbar" },
					h("button", {
						type: "button",
						className: "sgg-button",
						"data-role": "acquire-button",
						disabled: busy === true,
						title: "POST /kb-sources/acquire；一次一篇；只使用合法 OA / 机构订阅，不启用 gray/Sci-Hub/Tor",
						onClick: acquire
					}, busy === true ? "获取中…" : "获取全文（插件）"),
					h("span", { className: "sgg-emptyHint" }, "单篇；宿主先查本地 inbox，再走合法 OA / 机构订阅；不抓 gray/Sci-Hub/Tor。")),
				failure === null ? null : h("div", { className: "sgg-notice", "data-tone": "warn", "data-role": "acquire-error", "data-code": failure.code },
					h("div", null, "[" + failure.code + "] " + failure.message),
					failure.path === null ? null : h("div", { className: "sgg-emptyHint" }, "已保留文件：" + failure.path),
					manual === null ? null : h("div", { "data-role": "acquire-manual-upload" },
						h("div", { className: "sgg-emptyHint" }, "手动上传：" + (typeof manual.ui === "string" ? manual.ui : "入库管理 → 上传 PDF")),
						typeof manual.hint === "string" ? h("div", { className: "sgg-emptyHint" }, manual.hint) : null,
						h("div", { className: "sgg-toolbar" },
							h("button", { type: "button", className: "sgg-button", "data-role": "acquire-go-inbox", onClick: navigateInbox }, "去入库管理"),
							typeof manual.route === "string" ? h("code", { className: "sgg-mono" }, manual.route) : null))),
				result === null ? null : h("div", { className: "sgg-kbAcquireResult", "data-role": "acquire-result", "data-source": result.source || "unknown", "data-reused": result.reused === true ? "1" : "0" },
					h("div", { className: "sgg-kbHead" },
						h("span", { className: "sgg-badge", "data-tone": result.reused === true ? "ok" : "warn" }, result.reused === true ? "复用本地 PDF" : "已获取全文"),
						h("span", { className: "sgg-subtitle" }, result.source === "local" ? "local · 未联网" : ("source " + String(result.source || "unknown") + " · " + String(result.kind || "unknown")))),
					result.path === undefined || result.path === null ? null : h("div", { className: "sgg-kbRecord" }, h("span", { className: "sgg-subtitle" }, "下载路径"), h("code", { className: "sgg-mono" }, String(result.path)), result.bytes === undefined ? null : h("span", { className: "sgg-subtitle" }, String(result.bytes) + " bytes")),
					result.note === undefined || result.note === null ? null : h("div", { className: "sgg-emptyHint" }, String(result.note)),
					h("div", { className: "sgg-toolbar" },
						h("button", {
							type: "button",
							className: "sgg-button",
							"data-role": "acquire-start-ingest",
							disabled: sessionBusy === true || paperId === null,
							title: paperId === null ? "缺 paperId，无法生成入库草稿" : "只把入库提示词填入可编辑草稿，不自动发送",
							onClick: startSession
						}, sessionBusy === true ? "生成会话草稿中…" : "开始入库（会话草稿）"),
						h("button", { type: "button", className: "sgg-button", "data-role": "acquire-go-inbox", onClick: navigateInbox }, "去入库管理"))),
				sessionResult === null ? null : h(IngestSessionNotice, { key: "acquire-session-result", result: sessionResult }),
				h("div", { className: "sgg-emptyHint" }, "只走宿主 /kb-sources/acquire；下载成功不等于入库，需再走 /kb-ingest-session 或手动上传。")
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
				children.push(h(KbAcquireSection, { key: "kb-acquire", paperId: props.paperId ?? null, onNavigate: props.onNavigate }));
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
				children.push(h(KbAcquireSection, { key: "kb-acquire", paperId: props.paperId ?? null, onNavigate: props.onNavigate }));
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
				focusCore: true,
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
		 * B：用户目视阶段剩余 7 条的上层件与纯逻辑。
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

		/* ---- #8：画布高度的竖向拖拽柄（与 SplitHandle 同一套 pointer 语义，方向相反） ---- */

		function HeightHandle(props) {
			const onResize = typeof props.onResize === "function" ? props.onResize : null;
			const rawMax = clampGraphHeight(Number.MAX_SAFE_INTEGER, props.viewportHeight);
			const capRaw = asNumber(props.maxHeight);
			const max = capRaw === null ? rawMax : Math.min(rawMax, Math.max(GRAPH_HEIGHT_MIN, Math.round(capRaw)));
			const height = Math.min(resolveGraphHeight({ viewportHeight: props.viewportHeight, saved: props.height }), max);
			const apply = (value) => { if (onResize !== null) onResize(value === null ? null : Math.min(max, Math.max(GRAPH_HEIGHT_MIN, Math.round(value)))); };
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
				onDoubleClick: () => { apply(null); },
				onKeyDown: (event) => {
					if (onResize === null) return;
					if (event.key === "ArrowUp") {
						event.preventDefault();
						apply(heightFromDrag({ startHeight: height, deltaY: -24, viewportHeight: props.viewportHeight }));
					}
					if (event.key === "ArrowDown") {
						event.preventDefault();
						apply(heightFromDrag({ startHeight: height, deltaY: 24, viewportHeight: props.viewportHeight }));
					}
				},
				onPointerDown: (event) => {
					if (onResize === null) return;
					event.preventDefault();
					event.stopPropagation();
					const startY = event.clientY;
					const startHeight = height;
					const move = (moveEvent) => {
						apply(heightFromDrag({ startHeight, deltaY: moveEvent.clientY - startY, viewportHeight: props.viewportHeight }));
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


		/* P1：节点组独立 memo —— 拖动单个节点时其余 NodeGroup 的 props 引用不变，直接跳过重渲染。 */
		function nodeIdFromEvent(event) {
			const target = event === null || event === undefined ? null : event.target;
			if (target === null || target === undefined || typeof target.closest !== "function") return null;
			const group = target.closest(".sgg-nodeGroup");
			if (group === null || group === undefined || typeof group.getAttribute !== "function") return null;
			return group.getAttribute("data-node-id");
		}

		function NodeGroupImpl(input) {
			const node = input.node;
			const position = input.position;
			const radius = input.radius;
			const level = input.level;
			const isCenter = input.isCenter === true;
			const isPinned = input.isPinned === true;
			const selected = input.selected === true;
			const hovered = input.hovered === true;
			const hoverReady = input.hoverReady === true;
			const view = input.view;
			const display = input.display;
			const alpha = input.alpha;
			const bucket = input.bucket;
			const weight = { bucket, alpha };
			const matched = input.matched === true;
			const breathMode = input.breathMode;
			const newBadge = input.newBadge === true;
			const ring = matched && breathMode !== "off"
				? h("circle", {
					key: "r-" + node.id,
					className: "sgg-ring",
					"data-motion": breathMode === "animated" ? "animated" : "static",
					r: radius + RING_GAP,
					cx: 0,
					cy: 0
				})
				: null;
			/* #3：文字盒只在中心 / 选中 / 悬浮满 1500ms 时出现（旧实现给每个节点都画）。 */
			const textState = nodeTextState({
				center: isCenter,
				selected,
				hovered,
				hoverMs: hovered && hoverReady === true ? HOVER_DWELL_MS : 0
			});
			/* C2-4：文字盒与悬浮卡二选一，同一时刻画布上最多一个卡片元素。 */
			const overlay = nodeOverlayModel({ node, textState, center: isCenter, centerCardAlways: display.centerCardAlways === true });
			const rows = overlay.rows;
			const fontSize = textFontSize(radius, view);
			const longest = rows.reduce((longest0, line) => Math.max(longest0, line.length), 0);
			const boxWidth = Math.max(28, longest * fontSize * 0.64 + 12);
			const lineHeight = fontSize * 1.32;
			/* 阶段 P（P7-2）：命中判定必须与视觉一致 —— alpha = 0 的节点不可点击。 */
			const clickable = nodeClickable({ alpha: weight.alpha });
			const iconRadius = radius * NODE_ICON_SCALE * display.iconSize;
			/* 阶段 P（P12）：Miscellaneous 的「中心节点始终显示悬浮信息卡片」。 */
			const cardRows = overlay.cardRows;
			const cardWidth = Math.max(96, cardRows.reduce((widest, row) => Math.max(widest, (row.key.length + row.value.length) * 5.6), 0) + 16);
			const cardHeight = cardRows.length * 14 + 10;
			return h("g", {
				className: "sgg-nodeGroup",
				"data-node-id": node.id,
				"data-type": node.type,
				"data-level": level === null ? "none" : level,
				"data-center": isCenter ? "1" : "0",
				"data-pinned": isPinned ? "1" : "0",
				transform: "translate(" + position.x + " " + position.y + ")"
			},
				/* #C1-c：透明命中圈 —— 判定区比图标大一圈；阶段 P（P7-2）alpha = 0 时不渲染（点不中）。 */
				clickable === true ? h("circle", { className: "sgg-nodeHit", r: radius + NODE_HIT_PAD, cx: 0, cy: 0, fill: "transparent", "aria-hidden": "true" }) : null,
				isCenter ? h("circle", { className: "sgg-centerRing", r: radius + CENTER_RING_GAP, cx: 0, cy: 0 }) : null,
				selected ? h("circle", { className: "sgg-halo", r: radius + 9, cx: 0, cy: 0 }) : null,
				ring,
				/* #C1-a：透明度只作用节点本体与文字，不吃呼吸环 / 角标 / 中心环 / 光晕。 */
				/* #9（S-I）：**真正**让图标半透明的只有这一处 inline opacity ——
				   旧实现只写 data-alpha，而样式表里没有任何规则消费它（那正是「半透明设置无效」的根因）。 */
				h("g", { className: "sgg-nodeBody", "data-weight": bucket, "data-alpha": String(alpha), opacity: alpha < 1 ? alpha : undefined }, nodeShape(node, iconRadius, level)),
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
				rows.length === 0 ? null : h("g", { className: "sgg-nodeText", "data-center": isCenter ? "1" : "0", "data-alpha": String(alpha), opacity: alpha < 1 ? alpha : undefined },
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
				/* C4（issue 12）：节点右上角斜体 New!（判定与左上通知、右侧信息栏同一份）。 */
				newBadge
					? h("text", { className: "sgg-newBadge", x: radius + 5, y: -radius - 5, "data-node-id": node.id }, "New!")
					: null,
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
		}
		const NODE_GROUP_MEMO = typeof React.memo === "function";
		const NodeGroup = NODE_GROUP_MEMO === true ? React.memo(NodeGroupImpl) : NodeGroupImpl;


		/* 性能：视口上报做尾部合并，拖动期间绝不上报父页（松手后只报一次）。 */
		const VIEWPORT_REPORT_DEBOUNCE_MS = 80;
		function GraphCanvasImpl(props) {
			const nodes = Array.isArray(props.nodes) ? props.nodes : [];
			const edges = Array.isArray(props.edges) ? props.edges : [];
			/* T11：论文关系专用模式；只换边的读法，不改 sigma/画布内部布局计算。 */
			const relationsMode = props.relationsMode === true;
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
			/* 阶段 P：七项显示设置（六项数值 + centerCardAlways）来自页面状态（权威 = view.json 的 #sgv:display）；
			   不传时就是默认值 ⇒ 既有渲染读数逐值不变。useMemo 保住引用，免得布局每次渲染重算。 */
			const displayRaw = props.display;
			const display = React.useMemo(() => normalizeDisplayView(displayRaw), [displayRaw]);
			/* 阶段 P（D4）：画布上方「隐藏淡化」把 alpha < 1 的节点 / 边压到 0。 */
			const hideFaded = props.hideFaded === true;
			/* T11：关系边的悬浮提示用 HTML 浮层（画布禁用 SVG <title>，旧负控仍生效）。 */
			const [edgeTip, setEdgeTip] = React.useState(null);
			const weights = React.useMemo(() => normalizeWeightSettings(props.weights), [props.weights]);
			const graded = props.graded === true;
			const partition = props.partition === true;
			const frozen = props.frozen === true;
			const trackedIdsProp = props.trackedIds instanceof Set ? props.trackedIds : null;
			/* C4（issue 12）：需要打 New! 的节点 id；不传 = 不做标记。 */
			const newBadgeIds = props.newBadgeIds instanceof Set ? props.newBadgeIds : null;
			const newBadgeDays = kbNewBadgeWindow(props.newBadgeDays);
			/* P1：回调走 ref，memo 比较器才能忽略父页每次 render 重建的函数身份，同时事件总是调用最新闭包。 */
			const handlersRef = React.useRef(null);
			handlersRef.current = {
				onSelect: props.onSelect,
				onCenter: props.onCenter,
				onEnterOneHop: props.onEnterOneHop,
				onOpenTierCard: props.onOpenTierCard,
				onToggleFreeze: props.onToggleFreeze,
				onBack: props.onBack,
				onToggleTier: props.onToggleTier
			};
			/* C7：世界尺寸 = 容器实测尺寸；首帧与无 DOM 时回落 1000×700。 */
			/* 性能：浏览器里首帧用 layoutEffect 同步量容器，量到之前不跑力导向（避免先用 1000×700 算一次再重算）。 */
			const measureBeforePaint = typeof document !== "undefined" && typeof React.useLayoutEffect === "function";
			const [worldState, setWorld] = React.useState(() => (measureBeforePaint ? null : graphWorldSize(null)));
			const measured = worldState !== null;
			const world = measured ? worldState : graphWorldSize(null);
			const worldRef = React.useRef(world);
			worldRef.current = world;

			const baseLayout = React.useMemo(() => {
				/* 未测量前只返回空布局，不跑一遍 fallback 尺寸的力导向。 */
				if (measured !== true) return new Map();
				/* #9：nodeGap / bandGap 进这两个系数（默认 1 / 1 ⇒ 与 #C1-c 的读数完全一致）。 */
				const force = forceLayout(nodes, edges, { width: world.width, height: world.height, padding: CANVAS_PADDING, display });
				/* #C3：局部视图把论文 / 作者 / 机构各收进一栏；切换时靠既有 tween 平滑过渡。 */
				/* 只有局部视图（邻居层级）显式传 true 才分区；默认/「显示全部」保持原力导向。 */
				if (partition !== true) return force;
				return partitionLayout(nodes, force, { width: world.width, height: world.height, padding: CANVAS_PADDING });
				/* 性能：力导向只读 display.nodeGap / display.bandGap，透明度/图标大小等变化不再触发重算。 */
			}, [measured, nodes, edges, partition, display.nodeGap, display.bandGap, world.width, world.height]);
			/* 恢复被拖动节点的世界坐标与画布平移（view.json positions / pan）。 */
			const initialPositions = React.useMemo(() => kbNormalizeGraphPositions(props.initialPositions), [props.initialPositions]);
			const initialPan = React.useMemo(() => kbNormalizeGraphPan(props.initialPan), [props.initialPan]);
			const restoredGeometryRef = React.useRef(Object.keys(initialPositions).length > 0 || initialPan !== null);
			/* 恢复 pan 的保护期：直到首次真实用户交互或中心切换前，首帧世界测量/自动居中都不得改写 pan。 */
			const restoredPanRef = React.useRef(initialPan !== null);
			const lastRestoredCenterRef = React.useRef(initialPan === null ? undefined : centerId);
			const noteViewportUserChange = () => {
				restoredPanRef.current = false;
				restoredGeometryRef.current = false;
			};
			/* 性能：延迟测量时 initialPins 要等 baseLayout 就绪后再落位（离线/无 DOM 路径仍同步落位）。 */
			const initialPinsRef = React.useRef(Array.isArray(props.initialPins) ? props.initialPins : []);
			const initialPinsSeededRef = React.useRef(false);
			const [pinned, setPinned] = React.useState(() => {
				const seeded = new Map();
				/* 修复：恢复的坐标不再按当前可见节点过滤 —— 被层级/筛选暂时隐藏的节点也保留坐标，显示时立即就位。 */
				for (const [id, point] of Object.entries(initialPositions)) {
					seeded.set(id, { x: point.x, y: point.y });
				}
				const ids = Array.isArray(props.initialPins) ? props.initialPins : [];
				for (const id of ids) {
					if (seeded.has(id)) continue;
					const base = baseLayout.get(id);
					if (base !== undefined) seeded.set(id, base);
				}
				/* 同步路径（无 DOM/离线桩）当场落位；延迟测量路径留给 measured 之后的 effect。 */
				if (measured === true) initialPinsSeededRef.current = true;
				return seeded;
			});
			const [pan, setPan] = React.useState(() => (initialPan === null ? { x: 0, y: 0 } : { x: initialPan.x, y: initialPan.y }));
			const [zoom, setZoom] = React.useState(() => (typeof props.initialZoom === "number" && props.initialZoom > 0 ? props.initialZoom : 1));
			const [dragKind, setDragKind] = React.useState(null);
			const hostRef = React.useRef(null);
			const dragRef = React.useRef(null);
			/* 首帧量一次：layoutEffect 在绘制前同步提交，世界尺寸就绪后才第一次跑力导向。 */
			const layoutEffect = typeof React.useLayoutEffect === "function" ? React.useLayoutEffect : React.useEffect;
			layoutEffect(() => {
				if (measured === true) return;
				if (typeof document === "undefined" || typeof React.useLayoutEffect !== "function") return;
				const element = hostRef.current;
				if (element === null || typeof element.getBoundingClientRect !== "function") return;
				setWorld(graphWorldSize(element.getBoundingClientRect()));
			}, []);
			React.useEffect(() => {
				if (initialPinsSeededRef.current === true || measured !== true) return;
				initialPinsSeededRef.current = true;
				setPinned((current) => {
					const next = new Map(current);
					for (const id of initialPinsRef.current) {
						if (next.has(id)) continue;
						const base = baseLayout.get(id);
						if (base !== undefined) next.set(id, base);
					}
					return next;
				});
			}, [measured, baseLayout]);
			/* C7：容器尺寸变化（窗口 / 分栏拖拽）防抖重算世界尺寸；ResizeObserver 不可用时退回 window.resize。 */
			React.useEffect(() => {
				const element = hostRef.current;
				if (element === null || typeof element.getBoundingClientRect !== "function") return undefined;
				let timer = null;
				const measure = () => {
					const rect = element.getBoundingClientRect();
					const next = graphWorldSize(rect);
					setWorld((current) => (current.width === next.width && current.height === next.height ? current : next));
				};
				measure();
				const schedule = () => {
					if (timer !== null) clearTimeout(timer);
					timer = setTimeout(() => {
						timer = null;
						measure();
					}, 120);
				};
				let observer = null;
				if (typeof ResizeObserver === "function") {
					observer = new ResizeObserver(schedule);
					observer.observe(element);
				} else if (typeof window.addEventListener === "function") {
					window.addEventListener("resize", schedule);
				}
				return () => {
					if (timer !== null) clearTimeout(timer);
					if (observer !== null) observer.disconnect();
					else if (typeof window.removeEventListener === "function") window.removeEventListener("resize", schedule);
				};
			}, []);
			/* C7：世界尺寸切换后把用户拖过的 pin 按比例搬到新坐标系，并回到「整幅可见」的平移原点。 */
			const previousWorldRef = React.useRef(measured ? world : null);
			React.useEffect(() => {
				const previous = previousWorldRef.current;
				if (previous === null) {
					/* 首次测量（替代从 fallback 世界切到真实世界）：不缩放 pin；只把恢复坐标夹进真实边界。 */
					previousWorldRef.current = world;
					const maxX0 = Math.max(GRAPH_WORLD_MARGIN, world.width - GRAPH_WORLD_MARGIN);
					const maxY0 = Math.max(GRAPH_WORLD_MARGIN, world.height - GRAPH_WORLD_MARGIN);
					if (restoredGeometryRef.current === true) {
						restoredGeometryRef.current = false;
						setPinned((current) => {
							const next = new Map();
							for (const [id, point] of current) next.set(id, { x: clamp(point.x, GRAPH_WORLD_MARGIN, maxX0), y: clamp(point.y, GRAPH_WORLD_MARGIN, maxY0) });
							return next;
						});
					}
					return;
				}
				if (previous.width === world.width && previous.height === world.height) return;
				previousWorldRef.current = world;
				const maxX = Math.max(GRAPH_WORLD_MARGIN, world.width - GRAPH_WORLD_MARGIN);
				const maxY = Math.max(GRAPH_WORLD_MARGIN, world.height - GRAPH_WORLD_MARGIN);
				if (restoredGeometryRef.current === true) {
					/* 首次从 fallback 世界量到真实世界：保留恢复的坐标（只夹进边界）与 pan，不做比例缩放。 */
					restoredGeometryRef.current = false;
					setPinned((current) => {
						const next = new Map();
						for (const [id, point] of current) next.set(id, { x: clamp(point.x, GRAPH_WORLD_MARGIN, maxX), y: clamp(point.y, GRAPH_WORLD_MARGIN, maxY) });
						return next;
					});
					return;
				}
				const scaleX = world.width / Math.max(1, previous.width);
				const scaleY = world.height / Math.max(1, previous.height);
				setPinned((current) => {
					const next = new Map();
					for (const [id, point] of current) {
						next.set(id, {
							x: clamp(point.x * scaleX, GRAPH_WORLD_MARGIN, maxX),
							y: clamp(point.y * scaleY, GRAPH_WORLD_MARGIN, maxY)
						});
					}
					return next;
				});
				setPan({ x: 0, y: 0 });
			}, [world.width, world.height]);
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
				const handler = handlersRef.current === null ? null : handlersRef.current.onOpenTierCard;
				if (typeof handler !== "function") return;
				handler(id);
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
				const current = handlersRef.current === null ? {} : handlersRef.current;
				if (typeof current.onSelect === "function") current.onSelect(id);
				if (typeof current.onCenter === "function") current.onCenter(id);
			};
			/* 双击入口（第二次点击与浏览器 dblclick 都会走到这里）：600ms 内同一节点只执行一次。 */
			const enterOneHopFor = (id) => {
				const now = Date.now();
				const last = oneHopAtRef.current;
				if (last !== null && last.id === id && now - last.at <= DOUBLE_CLICK_MS * 2) return;
				oneHopAtRef.current = { id, at: now };
				clearClickTimer();
				pendingClickRef.current = null;
				const enterHandler = handlersRef.current === null ? null : handlersRef.current.onEnterOneHop;
				if (typeof enterHandler === "function") enterHandler(id);
				else runSingleClick(id);
			};
			/* P1：SVG 节点层统一事件委托 —— 节点不再各建事件闭包，命中靠 data-node-id 冒泡。 */
			const nodeLookup = React.useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
			const handleNodePointerDown = (event) => {
				const id = nodeIdFromEvent(event);
				if (id === null) return;
				const node = nodeLookup.get(id);
				if (node === undefined) return;
				beginNodeDrag(event, node);
			};
			const handleNodeOver = (event) => {
				if (dragKind !== null) return;
				const id = nodeIdFromEvent(event);
				if (id === null) return;
				if (nodeIdFromEvent({ target: event.relatedTarget }) === id) return;
				clearHoverTimer();
				setHover({ id, ready: false });
				hoverTimerRef.current = setTimeout(() => {
					hoverTimerRef.current = null;
					setHover((current) => (current.id === id ? { id, ready: true } : current));
				}, HOVER_DWELL_MS);
			};
			const handleNodeOut = (event) => {
				if (dragKind !== null) return;
				const id = nodeIdFromEvent(event);
				if (id === null) return;
				if (nodeIdFromEvent({ target: event.relatedTarget }) === id) return;
				clearHoverTimer();
				setHover({ id: null, ready: false });
			};
			const handleNodeDoubleClick = (event) => {
				const id = nodeIdFromEvent(event);
				if (id === null) return;
				event.stopPropagation();
				clearLongPress();
				enterOneHopFor(id);
			};
			const handleNodeClick = (event) => {
				const id = nodeIdFromEvent(event);
				if (id === null) return;
				if (clickIsDrag({ press: lastPressRef.current, click: event, nodeId: id }) === true) return;
				const drag = dragRef.current;
				if (drag !== null && drag.moved === true) return;
				const pending = pendingClickRef.current;
				const intent = clickIntent({
					id,
					pendingId: pending === null ? null : pending.id,
					pendingAt: pending === null ? null : pending.at,
					now: Date.now(),
					windowMs: DOUBLE_CLICK_MS
				});
				if (intent === "double") {
					enterOneHopFor(id);
					return;
				}
				/* 点了另一个节点：上一笔待定定位立刻结算，不拖慢连续操作。 */
				if (pending !== null && pending.id !== id) {
					clearClickTimer();
					pendingClickRef.current = null;
					runSingleClick(pending.id);
				}
				clearClickTimer();
				pendingClickRef.current = { id, at: Date.now() };
				clickTimerRef.current = setTimeout(() => {
					clickTimerRef.current = null;
					pendingClickRef.current = null;
					runSingleClick(id);
				}, DOUBLE_CLICK_MS);
			};

			React.useEffect(() => {
				if (typeof props.onViewport !== "function") return undefined;
				/* P0-1：拖动（节点 / 平移）期间不把每步 setPinned/setPan 同步到父页；dragKind 变回 null 时再上报一次。 */
				if (dragKind !== null) return undefined;
				const timer = setTimeout(() => {
					props.onViewport({ zoom, pins: Array.from(pinned.keys()), positions: kbNormalizeGraphPositions(pinned), pan: { x: pan.x, y: pan.y } });
				}, VIEWPORT_REPORT_DEBOUNCE_MS);
				return () => clearTimeout(timer);
			}, [zoom, pinned, pan, props.onViewport, dragKind]);

			const positions = React.useMemo(() => {
				const merged = new Map();
				for (const node of nodes) {
					const base = baseLayout.get(node.id) ?? { x: world.width / 2, y: world.height / 2 };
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
			/* P0-3：拖动过程用目标值直接渲染（不启动/不重启 450ms 补间）；大图沿用 instant 降级。 */
			const shown = useTweenedTargets(targets, TRANSITION_MS, { instant: measured !== true || dragKind !== null || nodes.length > 300 || edges.length > 2500 });

			const viewportScale = () => {
				const element = hostRef.current;
				if (element === null || typeof element.getBoundingClientRect !== "function") return 1;
				const rect = element.getBoundingClientRect();
				return graphPointerTransform(rect, worldRef.current).scale;
			};

			const capturePointer = (event) => {
				const target = event === null || event === undefined ? null : event.currentTarget;
				if (target === null || target === undefined || typeof target.setPointerCapture !== "function") return null;
				if (event.pointerId === undefined || event.pointerId === null) return null;
				try { target.setPointerCapture(event.pointerId); } catch (error) { /* 捕捉失败时 window 监听仍兜底 */ }
				return target;
			};
			const pointerCaptureRef = React.useRef(null);
			const beginPan = (event) => {
				if (event.button !== undefined && event.button !== 0 && event.pointerType === "mouse") return;
				noteViewportUserChange();
				pointerCaptureRef.current = capturePointer(event);
				dragRef.current = { kind: "pan", startX: event.clientX, startY: event.clientY, scale: viewportScale(), panX: pan.x, panY: pan.y };
				setDragKind("pan");
			};

			const beginNodeDrag = (event, node) => {
				event.stopPropagation();
				if (event.button !== undefined && event.button !== 0 && event.pointerType === "mouse") return;
				noteViewportUserChange();
				pointerCaptureRef.current = capturePointer(event);
				const position = positions.get(node.id) ?? { x: worldRef.current.width / 2, y: worldRef.current.height / 2 };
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
				/* P1：拖动期间禁用 hover / 悬浮卡。 */
				clearHoverTimer();
				setHover({ id: null, ready: false });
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
				let frame = null;
				let pending = null;
				const cancelFrame = () => {
					if (frame === null) return;
					if (typeof requestAnimationFrame === "function" && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
					else clearTimeout(frame);
					frame = null;
				};
				const flush = () => {
					frame = null;
					if (pending === null) return;
					const sample = pending;
					pending = null;
					const drag = dragRef.current;
					if (drag === null) return;
					const deltaX = sample.clientX - drag.startX;
					const deltaY = sample.clientY - drag.startY;
					if (drag.kind === "pan") {
						setPan({ x: drag.panX + deltaX / drag.scale, y: drag.panY + deltaY / drag.scale });
						return;
					}
					const step = drag.scale * drag.zoom || 1;
					const size = worldRef.current;
					setPinned((previous) => {
						const next = new Map(previous);
						next.set(drag.id, {
							x: clamp(drag.nodeX + deltaX / step, GRAPH_WORLD_MARGIN, Math.max(GRAPH_WORLD_MARGIN, size.width - GRAPH_WORLD_MARGIN)),
							y: clamp(drag.nodeY + deltaY / step, GRAPH_WORLD_MARGIN, Math.max(GRAPH_WORLD_MARGIN, size.height - GRAPH_WORLD_MARGIN))
						});
						return next;
					});
				};
				const move = (event) => {
					const drag = dragRef.current;
					if (drag === null) return;
					if (drag.kind === "node" && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > DRAG_CANCEL_PX) drag.moved = true;
					/* P1：pointermove 每帧只取最后一个采样，避免一帧内多次整树渲染。 */
					pending = { clientX: event.clientX, clientY: event.clientY };
					if (frame !== null) return;
					if (typeof requestAnimationFrame === "function") frame = requestAnimationFrame(flush);
					else frame = setTimeout(flush, 16);
				};
				const end = (event) => {
					/* 松手前同步落最后一帧采样，避免丢掉 final position；随后只触发一次视口上报。 */
					if (pending !== null) { cancelFrame(); flush(); }
					else cancelFrame();
					const captured = pointerCaptureRef.current;
					pointerCaptureRef.current = null;
					if (captured !== null && typeof captured.releasePointerCapture === "function" && event !== null && event !== undefined && event.pointerId !== undefined && event.pointerId !== null) {
						try { captured.releasePointerCapture(event.pointerId); } catch (error) { /* 已自动释放 */ }
					}
					clearLongPress();
					dragRef.current = null;
					setDragKind(null);
				};
				window.addEventListener("pointermove", move);
				window.addEventListener("pointerup", end);
				window.addEventListener("pointercancel", end);
				return () => {
					cancelFrame();
					window.removeEventListener("pointermove", move);
					window.removeEventListener("pointerup", end);
					window.removeEventListener("pointercancel", end);
				};
			}, [dragKind]);

			React.useEffect(() => {
				const element = hostRef.current;
				if (element === null || typeof element.addEventListener !== "function") return undefined;
				let wheelFrame = null;
				let wheelDelta = 0;
				let wheelX = 0;
				let wheelY = 0;
				const flushWheel = () => {
					wheelFrame = null;
					const delta = wheelDelta;
					wheelDelta = 0;
					if (delta === 0) return;
					const factor = Math.exp(-delta * 0.0012);
					const current = viewportRef.current;
					/* #5：把指针位置换算成 viewBox 世界坐标（preserveAspectRatio=meet 含居中留白），
					 * 再按 t' = s − (k'/k)·(s − t) 反解 pan，让光标下的那一点原地不动。 */
					const rect = typeof element.getBoundingClientRect === "function" ? element.getBoundingClientRect() : null;
					const size = worldRef.current;
					let pointer = { x: size.width / 2, y: size.height / 2 };
					if (rect !== null && rect.width > 0 && rect.height > 0) {
						const view = graphPointerTransform(rect, size);
						pointer = { x: (wheelX - rect.left - view.offsetX) / view.scale, y: (wheelY - rect.top - view.offsetY) / view.scale };
					}
					noteViewportUserChange();
					const next = zoomAtPoint({ zoom: current.zoom, pan: current.pan, pointer, factor, minZoom: MIN_ZOOM, maxZoom: MAX_ZOOM });
					viewportRef.current = { zoom: next.zoom, pan: next.pan };
					setZoom(next.zoom);
					setPan(next.pan);
				};
				const onWheel = (event) => {
					event.preventDefault();
					/* P0-1：滚轮增量按 rAF 合并，一帧最多提交一次 zoom/pan。 */
					wheelDelta += event.deltaY;
					wheelX = event.clientX;
					wheelY = event.clientY;
					if (wheelFrame !== null) return;
					if (typeof requestAnimationFrame === "function") wheelFrame = requestAnimationFrame(flushWheel);
					else wheelFrame = setTimeout(flushWheel, 16);
				};
				element.addEventListener("wheel", onWheel, { passive: false });
				return () => {
					element.removeEventListener("wheel", onWheel);
					if (wheelFrame !== null) {
						if (typeof requestAnimationFrame === "function" && typeof cancelAnimationFrame === "function") cancelAnimationFrame(wheelFrame);
						else clearTimeout(wheelFrame);
					}
				};
			}, []);

			const applyFit = () => {
				noteViewportUserChange();
				const transform = fitTransform(shown.pos, { width: world.width, height: world.height, padding: CANVAS_PADDING });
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
				setPan(centerOnPoint({ zoom: scale, anchor, width: worldRef.current.width, height: worldRef.current.height }));
			};

			React.useEffect(() => {
				if (centerId === null || centerId === undefined) return;
				if (restoredPanRef.current === true) {
					/* 恢复 pan 时：同一中心（首次挂载）不自动 fit；用户换中心才解除保护并正常居中。 */
					if (lastRestoredCenterRef.current === centerId) return;
					lastRestoredCenterRef.current = centerId;
					noteViewportUserChange();
					fitNeighborhood(centerId);
					return;
				}
				lastRestoredCenterRef.current = centerId;
				fitNeighborhood(centerId);
			}, [centerId]);

			/* C7：首帧 fallback 世界的 fitNeighborhood 会被 resize 的 pan 重置丢掉；世界尺寸变化后按新坐标重新居中。
			 * 恢复的 pan 保护期（含首帧世界测量）内不 fit，防止把 saved pan 覆写成自动 fit 值。 */
			React.useEffect(() => {
				if (centerId === null || centerId === undefined) return;
				if (restoredPanRef.current === true) return;
				fitNeighborhood(centerId);
			}, [world.width, world.height]);

			const zoomBy = (factor) => {
				noteViewportUserChange();
				setZoom((current) => clamp(current * factor, MIN_ZOOM, MAX_ZOOM));
			};
			const transform = "translate(" + pan.x + " " + pan.y + ") scale(" + zoom + ")";
			/* C8（issue 2）：先算每个节点的最终 alpha，边渲染时按 min(两端) 同步压低。 */
			/* P1：每节点 alpha / 权重桶只随真实输入变化而重算一次，不再每次 render 建新 Map。 */
			const alphaSettings = React.useMemo(() => Object.assign({}, weights, { opacityOverride: display.nodeOpacity }), [weights, display.nodeOpacity]);
			const nodeWeightsById = React.useMemo(() => {
				const alphaById = new Map();
				const bucketById = new Map();
				for (const node of nodes) {
					const bucket = nodeWeightBucket(node, trackedIdsProp);
					const baseWeight = nodeAlphaModel({ bucket, settings: alphaSettings, graded });
					const isCenter = centerId !== null && node.id === centerId;
					alphaById.set(node.id, effectiveNodeAlpha({ alpha: baseWeight.alpha, center: isCenter, hideFaded }));
					bucketById.set(node.id, bucket);
				}
				return { alphaById, bucketById };
			}, [nodes, trackedIdsProp, alphaSettings, graded, centerId, hideFaded]);
			const nodeAlphaById = nodeWeightsById.alphaById;

			/* 画布级性能：600 节点 / 7000+ 边时逐条 <line> 会在每次层级切换/补间时重建几千个
			   DOM 节点。把同色、同透明度、同粗细的边合并成少量 <path>，交互与节点层保持不变；
			   小图（自检 fixture）继续走逐条 <line>，不改变既有断言与单边 tooltip。 */
			const edgeBatches = React.useMemo(() => {
				if (edges.length <= 300 || relationsMode === true) return null;
				const groups = new Map();
				for (const edge of edges) {
					const from = shown.pos.get(edge.from);
					const to = shown.pos.get(edge.to);
					if (from === undefined || to === undefined) continue;
					const level = edgeLevel(edge, view.levelThresholds);
					const rawAlpha = shown.edgeAlpha.get(edge.id) ?? edgeAlphaFor(level, display);
					const edgeAlphaShown = edgeAlphaWithNodeWeights({
						base: rawAlpha,
						fromAlpha: nodeAlphaById.get(edge.from),
						toAlpha: nodeAlphaById.get(edge.to),
						hideFaded
					});
					if (edgeAlphaShown <= 0.01) continue;
					const alpha = Math.round(edgeAlphaShown * 20) / 20;
					const width = Math.max(0.5, Math.round(((shown.edgeWidth.get(edge.id) ?? edgeWidth(edge.score) * display.edgeWidthScale) * 2)) / 2);
					const stroke = edgeScoreColor(Math.round((typeof edge.score === "number" ? edge.score : 0) * 8) / 8);
					const key = String(alpha) + "|" + String(width) + "|" + stroke;
					const path = "M" + from.x.toFixed(2) + " " + from.y.toFixed(2) + "L" + to.x.toFixed(2) + " " + to.y.toFixed(2);
					const group = groups.get(key);
					if (group === undefined) groups.set(key, { key, d: path, stroke, width, alpha, count: 1 });
					else { group.d += path; group.count += 1; }
				}
				return Array.from(groups.values());
			}, [edges, shown, relationsMode, view.levelThresholds, display.edgeOpacity, display.edgeWidthScale, nodeAlphaById, hideFaded]);

			return h("div", { className: "sgg-canvasBox", "data-pinned": String(pinned.size), "data-folded": folded === null ? "0" : "1" },
				/* C4（issue 12）：画布左上角呼吸通知；数量与节点角标、右侧信息栏共用同一份判定。 */
				newBadgeIds === null || newBadgeIds.size === 0 ? null : h("div", {
					className: "sgg-newNotice",
					"data-role": "new-badge-notice",
					title: "最近 " + String(newBadgeDays) + " 天内首次出现的论文 / 一作 / 通讯作者节点；在右侧信息栏双击 New! 可取消单个提醒"
				}, "New! " + String(newBadgeIds.size) + " 个新节点"),
				/* T11：关系边悬浮提示（HTML 浮层；SVG <title> 仍被旧负控禁止）。 */
				edgeTip === null ? null : h("div", {
					className: "sgg-edgeTooltip",
					role: "tooltip",
					"data-role": "edge-tooltip",
					style: { left: String(edgeTip.x + 12) + "px", top: String(edgeTip.y + 12) + "px" }
				}, edgeTip.text),
				h("svg", {
					ref: hostRef,
					className: "sgg-canvas",
					viewBox: graphViewBox(world),
					preserveAspectRatio: "xMidYMid meet",
					role: "img",
					"aria-label": "Scholar Graph 节点图",
					"data-dragging": dragKind === null ? "none" : dragKind,
					onPointerDown: beginPan
				},
					h("rect", { className: "sgg-canvasBg", x: 0, y: 0, width: world.width, height: world.height }),
					h("g", { transform },
						/* #C3：分区视图的三块引导区（只画底与标题，节点仍然可拖）。 */
						partition !== true ? null : partitionBands({ width: world.width, height: world.height, padding: CANVAS_PADDING }).map((band) => h("g", {
							key: "band-" + band.key,
							className: "sgg-band",
							"data-band": band.key
						},
							h("rect", { className: "sgg-bandRect", x: band.x, y: band.y, width: band.width, height: band.height, rx: 10 }),
							h("text", { className: "sgg-bandLabel", x: band.x + 10, y: band.y + 16 }, band.label)
						)),
						(edges.length > 300 && relationsMode !== true)
							? (edgeBatches || []).map((batch) => h("path", {
								key: "eb-" + batch.key,
								className: "sgg-edgeBatch",
								"data-edge-count": String(batch.count),
								d: batch.d,
								fill: "none",
								stroke: batch.stroke,
								strokeWidth: batch.width,
								strokeOpacity: batch.alpha,
								style: { stroke: batch.stroke, strokeOpacity: batch.alpha }
							}))
							: edges.map((edge) => {
							const from = shown.pos.get(edge.from);
							const to = shown.pos.get(edge.to);
							if (from === undefined || to === undefined) return null;
							const level = edgeLevel(edge, view.levelThresholds);
							const edgeAlpha = shown.edgeAlpha.get(edge.id) ?? edgeAlphaFor(level, display);
							/* C8（issue 2）：边跟随两端节点的最终 alpha（min），再交给 hideFaded 压 0。 */
							const edgeAlphaShown = edgeAlphaWithNodeWeights({
								base: edgeAlpha,
								fromAlpha: nodeAlphaById.get(edge.from),
								toAlpha: nodeAlphaById.get(edge.to),
								hideFaded
							});
							const relationStyle = relationsMode === true ? relationEdgeStyle(edge.type) : null;
							return h("line", {
								key: "e-" + edge.id,
								className: "sgg-edge",
								"data-type": edge.type,
								"data-override": edge.override ? "1" : "0",
								"data-level": level === null ? "none" : level,
								"data-relation": relationsMode === true ? "1" : "0",
								"data-alpha": String(edgeAlphaShown),
								x1: from.x,
								y1: from.y,
								x2: to.x,
								y2: to.y,
								strokeWidth: shown.edgeWidth.get(edge.id) ?? Math.round(edgeWidth(edge.score) * display.edgeWidthScale * 1000) / 1000,
								/* #9（S-I）：透明度必须走 inline style —— 样式表里的 .sgg-edge{stroke-opacity:.55}
									   与 [data-level] 规则会压过 SVG 呈现属性，这正是以前「边透明度」链路失效的原因。 */
								strokeOpacity: edgeAlphaShown,
								/* T11：关系模式按类型配色/虚线，颜色仍取主题令牌；悬浮提示走 HTML 浮层（不用 SVG title）。 */
								strokeDasharray: relationStyle !== null && relationStyle.dash !== null ? relationStyle.dash : undefined,
								"aria-label": relationsMode === true ? relationEdgeTooltip(edge) : undefined,
								onMouseEnter: relationsMode === true
									? (event) => setEdgeTip({ text: relationEdgeTooltip(edge), x: event.clientX, y: event.clientY })
									: undefined,
								onMouseLeave: relationsMode === true ? () => setEdgeTip(null) : undefined,
								/* #10：颜色与粗细同时表强度（冷→暖 / 细→粗）；等级仍由 data-level 的 opacity 表达，互不覆盖。 */
								style: {
									stroke: relationStyle === null ? edgeScoreColor(edge.score) : relationStyle.color,
									strokeOpacity: edgeAlphaShown
								}
							});
						}),
						h("g", {
							className: "sgg-nodeLayer",
							onPointerDown: handleNodePointerDown,
							onPointerOver: handleNodeOver,
							onPointerOut: handleNodeOut,
							onClick: handleNodeClick,
							onDoubleClick: handleNodeDoubleClick
						},
							nodes.map((node) => {
								const position = shown.pos.get(node.id);
								if (position === undefined) return null;
								const radius = shown.radius.get(node.id) ?? NODE_RADIUS[node.type] ?? NODE_RADIUS.unknown;
								const entry = strengths.get(node.id);
								const level = entry === undefined ? null : entry.level;
								const isCenter = centerId !== null && node.id === centerId;
								const matched = node.journalMatch !== null && node.journalMatch !== undefined && node.journalMatch.hit === true;
								const groupProps = {
									key: "n-" + node.id,
									node,
									position,
									radius,
									level,
									isCenter,
									isPinned: pinned.has(node.id),
									selected: selectedId === node.id,
									/* P1：拖动期间禁用悬浮文字/悬浮卡，避免悬停态在拖动中触发整图渲染。 */
									hovered: dragKind === null && hover.id === node.id,
									hoverReady: dragKind === null && hover.id === node.id && hover.ready === true,
									view,
									display,
									alpha: nodeAlphaById.get(node.id) ?? 1,
									bucket: nodeWeightsById.bucketById.get(node.id) ?? "other",
									matched,
									breathMode: breath.mode,
									newBadge: newBadgeIds !== null && newBadgeIds.has(node.id)
								};
								/* 离线桩没有 React.memo：直接调用，让既有 VNode 树断言仍能看到节点子树。 */
								return NODE_GROUP_MEMO === true ? h(NodeGroup, groupProps) : NodeGroupImpl(groupProps);
							})
						)
					)
				),
				h("div", { className: "sgg-zoomBar" },
					/* #C1-c：每档缩放 ×ZOOM_STEP（1.4），不再 1.25。 */
					h("button", { type: "button", className: "sgg-button", "data-role": "zoom-in", onClick: () => zoomBy(ZOOM_STEP) }, "＋"),
					h("button", { type: "button", className: "sgg-button", "data-role": "zoom-out", onClick: () => zoomBy(1 / ZOOM_STEP) }, "－"),
					h("button", { type: "button", className: "sgg-button", onClick: applyFit }, "适应"),
					h("button", { type: "button", className: "sgg-button", onClick: resetView }, "复位"),
					/* #C3：「固定」在「复位」右侧 —— 钉住当前中心与可见集合。
					   T11：关系模式不显示固定（进入时已临时解除，退出恢复原固定状态）。 */
					relationsMode === true ? null : h("button", {
						type: "button",
						className: "sgg-button",
						"data-role": "freeze",
						"data-frozen": frozen ? "1" : "0",
						"aria-pressed": frozen ? "true" : "false",
						title: frozen ? "已固定：点其他节点只改选中；再点一次解除并把中心切到选中节点" : "固定当前中心与可见集合（点其他节点不再改变中心）",
						onClick: () => {
							const handler = handlersRef.current === null ? null : handlersRef.current.onToggleFreeze;
							if (typeof handler === "function") handler();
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
							const handler = handlersRef.current === null ? null : handlersRef.current.onBack;
							if (typeof handler === "function") handler();
						}
					}, "回退")
				),
				folded === null ? null : h("div", { className: "sgg-foldNote" }, "已折叠：只画中心邻域 " + String(folded.shown) + " / " + String(folded.total) + " 个节点（上限 " + String(folded.cap) + "）。"),
				/* T11：关系模式的图例在 RelationsModeBar（按边类型 + 计数），不再显示层级图例。 */
				relationsMode === true ? null : h(GraphLegend, {
					counts: tierCountsProp,
					tiers,
					onToggle: (level) => {
						const handler = handlersRef.current === null ? null : handlersRef.current.onToggleTier;
						if (typeof handler === "function") handler(level);
					}
				})
			);
		}
		/* P1：GraphCanvas 仅在数据 props 变化时重渲染；回调 props 走 handlersRef，忽略父页每次 render 新建的函数身份。 */
		const GRAPH_CANVAS_HANDLER_KEYS = ["onSelect", "onCenter", "onEnterOneHop", "onOpenTierCard", "onToggleFreeze", "onBack", "onToggleTier"];
		function graphCanvasPropsEqual(previous, next) {
			if (previous === next) return true;
			const keys = new Set(Object.keys(previous).concat(Object.keys(next)));
			for (const key of keys) {
				if (GRAPH_CANVAS_HANDLER_KEYS.includes(key)) continue;
				if (!Object.is(previous[key], next[key])) return false;
			}
			return true;
		}
		const GraphCanvas = typeof React.memo === "function" ? React.memo(GraphCanvasImpl, graphCanvasPropsEqual) : GraphCanvasImpl;

		/* ===================================================================
		 * A：11 条交互缺陷的纯逻辑（无 DOM 依赖，可离线自检）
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
		
		/* ==== #8 画布/信息栏等高 + 拖拽调高 ==== */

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
		 * #K2：高度不再寄生（已进 view.json 的 graphHeight 真实键），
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
		 * #K2：视图高度的来源解析（真实键优先，其次老哨兵）。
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
		/* ---- 图谱视图状态持久化（view.json 新键 viewMode / positions / visibleNodeIds / pan） ---- */
		const KB_GRAPH_POSITION_LIMIT = 1200;
		const KB_GRAPH_VISIBLE_LIMIT = 2000;
		const KB_GRAPH_FORBIDDEN_KEYS = Object.freeze(["__proto__", "prototype", "constructor"]);
		function kbRoundCoord(value) {
			return Math.round(value * 100) / 100;
		}
		function kbHasControlChar(text) {
			return /[\u0000-\u001f\u007f]/.test(text);
		}
		function kbNormalizeGraphViewMode(raw) {
			return raw === "tracked" || raw === "all" || raw === "local" ? raw : null;
		}
		/** 由当前视图开关推导 viewMode：local（邻居层级）> all（显示全部）> tracked（默认追踪圈层）。 */
		function kbGraphViewModeModel(input) {
			const bag = isPlainObject(input) ? input : {};
			if (bag.hopActive === true) return "local";
			if (bag.unfoldAll === true || bag.focusCore === false) return "all";
			return "tracked";
		}
		/** 读回 viewMode → 需要恢复的 unfoldAll / focusCore；null（旧视图）返回 null 表示不改现有共享状态。 */
		function kbRestoreGraphViewMode(raw) {
			const mode = kbNormalizeGraphViewMode(raw);
			if (mode === null) return { mode: null, unfoldAll: null, focusCore: null };
			if (mode === "all") return { mode, unfoldAll: true, focusCore: false };
			if (mode === "local") return { mode, unfoldAll: false, focusCore: true };
			return { mode, unfoldAll: false, focusCore: true };
		}
		/** 读回 hop 过滤状态：viewMode=all/tracked 强制 hopActive=false（不管旧视图里遗留的 #sgv:hop 哨兵或 hop=1）；
		 *  local 强制激活（哨兵/真实 hop 优先）；旧视图 viewMode=null 时保持旧行为（哨兵或 hop===1 视为激活）。 */
		function kbRestoreTierHop(input) {
			const bag = isPlainObject(input) ? input : {};
			const mode = kbNormalizeGraphViewMode(bag.viewMode);
			const decoded = bag.decodedHop === undefined || bag.decodedHop === null ? null : asNumber(bag.decodedHop);
			const decodedValid = decoded !== null && HOP_OPTIONS.includes(decoded) ? decoded : null;
			const raw = bag.hop === undefined || bag.hop === null ? null : asNumber(bag.hop);
			if (mode === "all" || mode === "tracked") return { mode, hopActive: false, hop: DEFAULT_HOP };
			if (mode === "local") {
				const hop = decodedValid !== null ? decodedValid : (raw !== null && raw >= 1 && raw <= 5 ? Math.trunc(raw) : DEFAULT_HOP);
				return { mode, hopActive: true, hop };
			}
			if (decodedValid !== null) return { mode, hopActive: true, hop: decodedValid };
			if (raw === 1) return { mode, hopActive: true, hop: 1 };
			return { mode, hopActive: false, hop: DEFAULT_HOP };
		}
		function kbNormalizeGraphPositions(raw) {
			const out = {};
			const entries = raw instanceof Map ? Array.from(raw.entries()) : (isPlainObject(raw) ? Object.entries(raw) : []);
			let count = 0;
			for (const [id, value] of entries) {
				if (count >= KB_GRAPH_POSITION_LIMIT) break;
				if (typeof id !== "string" || id.length < 1 || id.length > 200 || kbHasControlChar(id) || KB_GRAPH_FORBIDDEN_KEYS.includes(id)) continue;
				if (!isPlainObject(value)) continue;
				if (typeof value.x !== "number" || typeof value.y !== "number" || !Number.isFinite(value.x) || !Number.isFinite(value.y)) continue;
				const x = kbRoundCoord(value.x);
				const y = kbRoundCoord(value.y);
				if (x < -10000 || x > 100000 || y < -10000 || y > 100000) continue;
				out[id] = { x, y };
				count += 1;
			}
			return out;
		}
		function kbNormalizeGraphPan(raw) {
			if (!isPlainObject(raw)) return null;
			if (typeof raw.x !== "number" || typeof raw.y !== "number" || !Number.isFinite(raw.x) || !Number.isFinite(raw.y)) return null;
			const x = kbRoundCoord(raw.x);
			const y = kbRoundCoord(raw.y);
			if (x < -100000 || x > 100000 || y < -100000 || y > 100000) return null;
			return { x, y };
		}
		function kbNormalizeVisibleNodeIds(raw) {
			const list = Array.isArray(raw) ? raw : [];
			const seen = new Set();
			const out = [];
			for (const item of list) {
				if (out.length >= KB_GRAPH_VISIBLE_LIMIT) break;
				if (typeof item !== "string" || item.length < 1 || item.length > 200 || kbHasControlChar(item)) continue;
				if (seen.has(item)) continue;
				seen.add(item);
				out.push(item);
			}
			return out;
		}
		function kbGraphViewPayload(input) {
			const bag = isPlainObject(input) ? input : {};
			const explicit = kbNormalizeGraphViewMode(bag.viewMode);
			const mode = explicit === null ? kbGraphViewModeModel({ hopActive: bag.hopActive === true, unfoldAll: bag.unfoldAll === true, focusCore: bag.focusCore !== false }) : explicit;
			return {
				viewMode: mode,
				positions: kbNormalizeGraphPositions(bag.positions),
				visibleNodeIds: kbNormalizeVisibleNodeIds(bag.visibleNodeIds),
				pan: kbNormalizeGraphPan(bag.pan)
			};
		}

		/* ==== #9 点击节点只平移不放大 ==== */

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

		/* ==== #10 中心/选中历史栈 + ESC 优先级 ==== */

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

		/* ESC 一次只做一件事：设置悬浮窗 > 明细浮窗 > 层级过滤浮窗，最后才回退中心（阶段 P 把设置窗排最前）。 */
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

		/* ===================================================================
		 * 第二轮 C4（issue 12）：New! 三处标记。
		 * 判定只看宿主 /graph 补的 firstSeen / createdAt + roles；窗口只作默认提示强度，不自动隐藏。
		 * 关闭记录存 localStorage（按 nodeId → 首次可见时间戳），同一节点换了时间戳会重新提醒。
		 * =================================================================== */

		const KB_NEW_BADGE_DAYS = Object.freeze([3, 5, 7, 14, 30]);
		const KB_NEW_BADGE_KEY = "dsh-kb.newBadgeDismissed.v1";

		function kbNewBadgeWindow(value) {
			const number = asNumber(value);
			if (number === null) return 7;
			return KB_NEW_BADGE_DAYS.reduce((best, day) => Math.abs(day - number) < Math.abs(best - number) ? day : best, KB_NEW_BADGE_DAYS[0]);
		}

		/** 节点首次可见时间：优先生宿主 firstSeen，再退 createdAt；两者都坏就返回 null（不标记）。 */
		function kbNodeNewStamp(node) {
			if (node === null || node === undefined || typeof node !== "object") return null;
			for (const key of ["firstSeen", "createdAt"]) {
				const raw = asText(node[key]);
				if (raw === null) continue;
				const time = Date.parse(raw);
				if (Number.isFinite(time)) return { iso: raw, time };
			}
			return null;
		}

		/** 只有论文、第一作者 / 共同一作 / 通讯 / 共同通讯作者进入 New! 判定。 */
		function kbNodeNewScope(node) {
			if (node === null || node === undefined || typeof node !== "object") return false;
			const type = asText(node.type) ?? "unknown";
			if (type === "paper") return true;
			if (type === "author") return authorHasRole(node);
			return false;
		}

		function kbNodeIsNew(node, options) {
			if (kbNodeNewScope(node) !== true) return false;
			const settings = isPlainObject(options) ? options : {};
			const stamp = kbNodeNewStamp(node);
			if (stamp === null) return false;
			const now = typeof settings.now === "number" ? settings.now : Date.now();
			/* 窗口天数只作为默认提示强度，超过窗口不自动消失；点击 dismiss 才消失。 */
			if (now - stamp.time < 0) return false;
			const dismissed = isPlainObject(settings.dismissed) ? settings.dismissed : {};
			return dismissed[node.id] !== stamp.iso;
		}

		function readKbNewDismissals() {
			try {
				const raw = window.localStorage.getItem(KB_NEW_BADGE_KEY);
				if (raw === null) return {};
				const parsed = JSON.parse(raw);
				if (isPlainObject(parsed) !== true) return {};
				const clean = {};
				for (const [key, value] of Object.entries(parsed)) {
					if (typeof key === "string" && typeof value === "string") clean[key] = value;
				}
				return clean;
			} catch {
				return {};
			}
		}

		function writeKbNewDismissals(map) {
			try {
				window.localStorage.setItem(KB_NEW_BADGE_KEY, JSON.stringify(isPlainObject(map) ? map : {}));
			} catch {
				/* 隐私模式下写不进去：本次会话内仍生效，刷新后重新提醒 */
			}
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

		/** #9 / 阶段 P 显示设置归一化：逐键夹进 bounds（缺省 = 宿主那套六键范围）；未知键丢弃；永不抛。 */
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

		/** 阶段 P（P6）：七键载荷归一化 —— 六项数值 + centerCardAlways（只有真 true 才算开）。 */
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

		/**
		 * C8（issue 2）：边的最终 alpha = 原边 alpha（已含 edgeOpacity）× min(两端节点最终 alpha)。
		 * - 节点 alpha 复用 nodeAlphaModel + effectiveNodeAlpha 的读数；中心节点在那里临时为 1，
		 *   所以中心节点不会因为自身档位被淡化而压低相连边；
		 * - hideFaded 仍把最终 < 1 的边压到 0（与节点语义一致）。
		 * 端点不在当前可见集合时按 1 处理，不让「缺节点」意外压暗整条边。
		 */
		function edgeAlphaWithNodeWeights(input) {
			const state = isPlainObject(input) ? input : {};
			const base = clamp(asNumber(state.base) ?? 1, 0, 1);
			const from = clamp(asNumber(state.fromAlpha) ?? 1, 0, 1);
			const to = clamp(asNumber(state.toAlpha) ?? 1, 0, 1);
			const combined = base * Math.min(from, to);
			const shown = effectiveNodeAlpha({ alpha: combined, center: false, hideFaded: state.hideFaded === true });
			return Math.round(clamp(shown, 0, 1) * 1000) / 1000;
		}

		/** #9 布局系数：nodeGap 缩放进理想边长，bandGap 缩放跨类型斥力（同类型始终 ×1）。 */
		function layoutFactors(display) {
			const settings = normalizeDisplaySettings(display);
			return { spacing: settings.nodeGap, crossType: settings.bandGap };
		}

		/**
			 * 阶段 P：显示设置的客户端镜像。权威是 view.json 的 pins 哨兵 #sgv:display（页面用 useState 持实时值），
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
			/* 阶段 P：淡化程度由 nodeOpacity（0..1）驱动；不传 opacityOverride 时仍是面板旧语义
				   （既有断言读数不变）。 */
			/* 兼容两种传法：顶层 opacityOverride（纯逻辑直接调）与包在 settings 里（画布把整袋权重传进来）。 */
			const nested = isPlainObject(settings.settings) ? settings.settings.opacityOverride : undefined;
			const override = asNumber(settings.opacityOverride ?? nested);
			/* 阶段 P（P7）：下限 0 —— 0 表示完全不可见，且同层命中判定同步失效。 */
			const opacity = override === null ? weights.opacity : clamp(override, 0, 1);
			const bucket = WEIGHT_BUCKETS.includes(settings.bucket) ? settings.bucket : "other";
			if (settings.graded !== true) return { alpha: 1, bucket, faded: false, locked: false };
			if (weights.faded[bucket] !== true) return { alpha: 1, bucket, faded: false, locked: false };
			/* C2-5：这两档恒 1（不透明）—— 不读滑杆、不读分档压暗；locked 让设置页能如实解释。 */
			if (bucket === "tracked" || bucket === "role") return { alpha: 1, bucket, faded: true, locked: true };
			return { alpha: opacity, bucket, faded: true, locked: false };
		}

		/**
		 * R14-C（P1-a）：分级闸门只认「是不是关系模式」。
		 * 旧实现是 viewActive === false，而 viewActive 含 focusCore（默认 true）⇒ 默认的追踪圈层 / 1 跳 /
		 * 邻居层级视图整图不透明，透明度滑杆与「其他作者」开关在这些视图里完全失效（#1）。
		 * 关系模式（论文关系子图）本来就没有类型分档，继续不分级。
		 */
		function graphGradingModel(input) {
			const settings = isPlainObject(input) ? input : {};
			return settings.relationsMode !== true;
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
		/** 阶段 P（P6）：显示设置编成 pins 里的保留哨兵 #sgv:display=<URL 编码 JSON>（宿主 VIEW_KEYS 封闭，不能新增键）。 */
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

		/** 阶段 P（P7）：最终 alpha —— 中心节点临时拉满（不改用户设定）；「隐藏淡化」把 < 1 的压到 0。 */
		function effectiveNodeAlpha(input) {
			const state = isPlainObject(input) ? input : {};
			const alpha = clamp(asNumber(state.alpha) ?? 1, 0, 1);
			if (state.center === true) return 1;
			if (state.hideFaded === true && alpha < 1) return 0;
			return alpha;
		}

		/** 阶段 P（P7-2）：alpha = 0 的节点不可点击（命中判定必须与视觉一致）。 */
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
		 *
		 * R14-C（P2-a）：requireEndpoints === true 时只补「两端都已在可见集合内」的边，**永不补节点**。
		 * 原因：旧实现把端点一起补回，于是双击一张 0 度论文进 1 跳视图时，会被补回 4 个与中心
		 * 毫无关系的追踪作者（#2 的主因）。合作边「常显」的优先级低于「中心邻域优先」。
		 */
		function preserveAlwaysEdges(input) {
			const settings = isPlainObject(input) ? input : {};
			const nodes = Array.isArray(settings.nodes) ? settings.nodes : [];
			const edges = Array.isArray(settings.edges) ? settings.edges : [];
			const sourceNodes = Array.isArray(settings.sourceNodes) ? settings.sourceNodes : nodes;
			const sourceEdges = Array.isArray(settings.sourceEdges) ? settings.sourceEdges : edges;
			const tracked = settings.trackedIds instanceof Set ? settings.trackedIds : null;
			/* R14-C（P2-a）：只补边、不补端点。 */
			const requireEndpoints = settings.requireEndpoints === true;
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
				if (requireEndpoints === true) {
					/* R14-C（P2-a）：端点必须已经在可见集合里，否则这条边也不补（绝不把无关节点拉回画布）。 */
					if (!(nodeIds.has(edge.from) && nodeIds.has(edge.to))) continue;
					if (edgeIds.has(id)) continue;
					edgeIds.add(id);
					extraEdges.push(edge);
					continue;
				}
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
				/* 性能：没有新增时返回原数组引用，避免下游 baseLayout 等 useMemo 被无谓击穿。 */
				nodes: extraNodes.length === 0 ? nodes : nodes.concat(extraNodes),
				edges: extraEdges.length === 0 ? edges : edges.concat(extraEdges),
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
			/* 阶段 P：节点 / 边透明度与四项尺寸已搬到「追踪节点图」面板右上角齿轮的悬浮设置窗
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
					h("p", { className: "sgg-subtitle" }, "按类型决定不透明 / 半透明（拨到右侧 = 半透明），画布上所有视图（含追踪圈层 / 邻居层级 / 连通过滤）都按下面的「透明度」滑杆淡化；已追踪与一作·通讯恒不透明。关系模式不分级。")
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

		/** 阶段 P（P2/P4/P5）：设置悬浮窗 —— 齿轮打开；× / ESC / 点背景空白三条关闭路径。 */
		/**
		 * C8（issue 3）：设置悬浮层挂到 document.body。
		 * 祖先若带 transform，position:fixed 会相对该祖先定位，top/bottom 锚定也会越界；
		 * 用 createPortal 把 backdrop 移到 body 才能保证两个悬浮窗始终相对视口。
		 * react-dom 或 document 不可用时（离线自检、SSR）原样返回，不改变既有渲染路径。
		 */
		function portalSettingsLayer(layer) {
			try {
				if (typeof document === "undefined" || document === null || document.body === null || document.body === undefined) return layer;
				if (typeof require !== "function") return layer;
				const reactDom = require("react-dom");
				const createPortal = reactDom === null || reactDom === undefined
					? null
					: (typeof reactDom.createPortal === "function" ? reactDom.createPortal : (reactDom.default !== null && reactDom.default !== undefined && typeof reactDom.default.createPortal === "function" ? reactDom.default.createPortal : null));
				if (createPortal !== null) {
					return createPortal(layer, document.body);
				}
			} catch (error) {
				/* 离线自检桩没有 react-dom：回退直接渲染。 */
			}
			return layer;
		}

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
			return portalSettingsLayer(h("div", {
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
			));
		}

		/** Settings gear button at the top-right of the graph panel. */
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

		/* ==== 阶段 C2（C2-6）：设置悬浮窗的「跟踪数量」（每人最近 N 篇） ==== */

		/** 跟踪数量归一化：整数、夹在 1..50；非数字回落默认 10（不猜用户意图）。 */
		function normalizeTrackingLimit(value) {
			const raw = asNumber(value);
			if (raw === null) return TRACKING_LIMIT_DEFAULT;
			return clamp(Math.trunc(raw), TRACKING_LIMIT_MIN, TRACKING_LIMIT_MAX);
		}

		/** 代表作数量归一化：整数、夹在 1..5；非数字回落默认 2。 */
		function normalizeRepresentativePapers(value) {
			const raw = asNumber(value);
			if (raw === null) return REPRESENTATIVE_PAPERS_DEFAULT;
			return clamp(Math.trunc(raw), REPRESENTATIVE_PAPERS_MIN, REPRESENTATIVE_PAPERS_MAX);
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
				/* 宿主实际把 limits 放在 data 下（per_author_limit / representative_papers）；兼容旧的扁平 value。 */
				const payload = isPlainObject(body.data) ? body.data : body;
				const value = normalizeTrackingLimit(firstValue(payload, ["value", "limit", "trackingLimit", "perAuthorLimit", "per_author_limit", "tracking_limit"]));
				const representativePapers = normalizeRepresentativePapers(firstValue(payload, ["representative_papers", "representativePapers"]));
				return { status: "ready", value, representativePapers, message: null };
			}
			if (status === 404 || status === 501) {
				return { status: "unavailable", value: null, representativePapers: REPRESENTATIVE_PAPERS_DEFAULT, message: DISPLAY_LIMITS_RESTART_HINT };
			}
			const info = isPlainObject(body.error) ? body.error : {};
			const reason = asText(info.message) ?? asText(body.message) ?? "HTTP " + (status === null ? "?" : status);
			return { status: "error", value: null, representativePapers: REPRESENTATIVE_PAPERS_DEFAULT, message: reason };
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

		/** 代表作数量保存判读：成功才采纳；失败保留旧值，不乐观 UI。 */
		function representativePapersSaveVerdict(input) {
			const settings = isPlainObject(input) ? input : {};
			const previous = normalizeRepresentativePapers(settings.previous);
			const verdict = displayLimitsVerdict({ httpStatus: settings.httpStatus, body: settings.body });
			if (verdict.status === "ready") return { ok: true, value: verdict.representativePapers, error: null };
			return { ok: false, value: previous, error: verdict.message };
		}

		/** 读 /display-limits（只读；404/501 ⇒ unavailable，界面据此禁用）。 */
		function useDisplayLimits() {
			const [state, setState] = React.useState({ status: "loading", value: null, representativePapers: REPRESENTATIVE_PAPERS_DEFAULT, message: null });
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

		/** 「代表作数量」控件：1..5，默认 2；紧挨跟踪数量，失败回滚旧值。 */
		function RepresentativePapersSection(props) {
			const bag = isPlainObject(props) ? props : {};
			const state = isPlainObject(bag.state) ? bag.state : { status: "loading", representativePapers: REPRESENTATIVE_PAPERS_DEFAULT };
			const ready = state.status === "ready";
			const saved = normalizeRepresentativePapers(state.representativePapers);
			const [draft, setDraft] = React.useState(String(saved));
			const [failure, setFailure] = React.useState(null);
			React.useEffect(() => { setDraft(String(saved)); }, [saved]);
			const commit = () => {
				if (!ready || typeof bag.onSave !== "function") return;
				const requested = normalizeRepresentativePapers(draft);
				Promise.resolve(bag.onSave(requested)).then((verdict) => {
					const result = isPlainObject(verdict) ? verdict : { ok: false, value: saved, error: "保存失败" };
					setDraft(String(result.value));
					setFailure(result.ok === true ? null : (result.error ?? "保存失败"));
				}, (error) => {
					setDraft(String(saved));
					setFailure(error !== null && error !== undefined && error.message ? error.message : String(error));
				});
			};
			return h("div", { className: "sgg-limitsRow", "data-role": "representative-papers", "data-status": state.status },
				h("label", { className: "sgg-switchLabel", htmlFor: "sgg-representative-papers" }, "代表作数量（引用量最高 N 篇）"),
				h("input", {
					id: "sgg-representative-papers",
					className: "sgg-numberInput",
					type: "number",
					min: REPRESENTATIVE_PAPERS_MIN,
					max: REPRESENTATIVE_PAPERS_MAX,
					step: 1,
					value: draft,
					disabled: !ready,
					"aria-label": "代表作数量（引用量最高 N 篇）",
					onChange: (event) => setDraft(event !== null && event !== undefined && event.target ? String(event.target.value) : "")
				}),
				h("button", { className: "sgg-button", type: "button", disabled: !ready, "data-role": "representative-papers-save", onClick: commit }, "保存"),
				state.status === "unavailable"
					? h("span", { className: "sgg-switchHint", "data-role": "representative-papers-unavailable" }, state.message ?? DISPLAY_LIMITS_RESTART_HINT)
					: null,
				failure === null ? null : h("div", { className: "sgg-settingsError", "data-tone": "warn", "data-role": "representative-papers-error" }, failure),
				h("div", { className: "sgg-switchHint", "data-role": "representative-papers-hint" }, REPRESENTATIVE_PAPERS_HINT)
			);
		}

		/* ==== 阶段 C2（C2-7）：未入库 / 无 PDF 节点的「公开渠道信息」 ==== */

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
					? "正在刷新被追踪节点（真实写盘：构建作者/角色/关系边；可继续操作其它面板）"
					: "手动刷新被追踪节点的最新信息（真实写盘：构建作者/角色/关系边；每 60 秒最多一次）"
			};
		}

		/** #3 结果摘要：成功给真实读数，失败给宿主的原因（不吞错、不假装成功）。 */
		function refreshSummaryText(input) {
			const state = isPlainObject(input) ? input : {};
			const error = isPlainObject(state.error) ? state.error : null;
			if (error !== null) {
				const message = asText(error.message) ?? "刷新失败";
				/* R5-T6：429 + refresh_in_flight 与普通 429 限流分开说，不能都吞成一句失败。 */
				const code = asText(error.code);
				const inFlight = code === "refresh_in_flight" || code === "refresh_busy";
				const retry = asNumber(error.retryAfterMs);
				if (inFlight) return "上一次刷新还没结束" + (retry !== null && retry > 0 ? "（约 " + Math.ceil(retry / 1000) + " 秒后再试）" : "");
				const stage = asText(error.stage);
				const head = stage === null ? "" : "[" + stage + "] ";
				return head + message + (retry !== null && retry > 0 ? "（约 " + Math.ceil(retry / 1000) + " 秒后可再试）" : "");
			}
			if (state.running === true) return "更新中…已向宿主发起刷新（单次最长 120 秒；可继续操作其它面板）";
			const result = isPlainObject(state.result) ? state.result : null;
			if (result === null) return "尚未刷新";
			const checked = asNumber(result.checked) ?? 0;
			const parts = ["已检查 " + checked + " 个节点"];
			parts.push("新提案 " + (asNumber(result.proposals) ?? 0));
			parts.push("复核 " + (asNumber(result.reviews) ?? 0));
			/* R5-T6：真实字段原样暴露，0 条也照写；不能因为 checked=0 就丢掉 proposals/dry_run。 */
			parts.push("dry_run=" + (result.dry_run === true ? "true" : "false"));
			const failed = asNumber(result.failed_sources) ?? 0;
			if (failed > 0) parts.push("失败源 " + failed);
			parts.push("用时 " + ((asNumber(result.elapsed_ms) ?? 0) / 1000).toFixed(1) + "s");
			if (result.dry_run === true) parts.push("dry-run 未写盘");
			const body = parts.join(" · ");
			const scope = isPlainObject(state.scope) ? state.scope : null;
			return scope === null ? body : refreshScopePrefix(scope) + body;
		}

		/** R5-T6：刷新失败的统一形状 —— stage / 429 in-flight / retry_after_ms 都保留。 */
		function refreshErrorModel(error) {
			const source = error !== null && error !== undefined && typeof error === "object" ? error : {};
			const status = asNumber(source.status) ?? 0;
			const rawCode = asText(source.code) ?? "refresh_failed";
			const inFlight = rawCode === "refresh_in_flight" || rawCode === "refresh_busy";
			return {
				code: inFlight ? "refresh_in_flight" : rawCode,
				status,
				stage: asText(source.stage) ?? null,
				stages: Array.isArray(source.stages) ? source.stages.filter((entry) => typeof entry === "string") : [],
				message: inFlight ? "上一次刷新还没结束" : (asText(source.message) ?? "刷新失败"),
				retryAfterMs: asNumber(source.retryAfterMs) ?? null,
				inFlight
			};
		}

		/** R5-T6：论文「开始追踪」成功后是否自动刷新 —— 只对 paper、只从关到开、只对成功结果。 */
		function trackingAutoRefreshPlan(input) {
			const data = isPlainObject(input) ? input : {};
			const node = isPlainObject(data.node) ? data.node : null;
			if (node === null || data.ok === false || data.wasEnabled === true) return { shouldRefresh: false, scope: null };
			const id = asText(node.id);
			if (id === null || node.type !== "paper") return { shouldRefresh: false, scope: null };
			const label = displayNodeLabel(node) ?? asText(node.label) ?? id;
			return {
				shouldRefresh: true,
				scope: { scope: "node", nodeId: id, nodeType: "paper", label, allCount: null, oneShot: false }
			};
		}

		/** R5-T6：把共享刷新状态映射到「当前节点」卡片（只有 scope 指向该节点才显示）。 */
		function trackingRefreshModel(input) {
			const data = isPlainObject(input) ? input : {};
			const refresh = isPlainObject(data.refresh) ? data.refresh : {};
			const nodeId = asText(data.nodeId);
			const scope = isPlainObject(refresh.scope) ? refresh.scope : null;
			const mine = nodeId !== null && scope !== null && scope.scope === "node" && scope.nodeId === nodeId;
			const result = isPlainObject(refresh.result) ? refresh.result : null;
			const error = isPlainObject(refresh.error) ? refresh.error : null;
			const proposalPath = nodeId !== null && nodeId.indexOf("paper:") === 0
				? "scholar_graph/data/proposals/" + nodeId.slice("paper:".length) + "/latest.json"
				: null;
			return {
				mine,
				running: mine && refresh.running === true,
				result: mine ? result : null,
				error: mine ? error : null,
				proposalPath,
				reviewDir: "scholar_graph/reviews/profile/"
			};
		}

		/** R5-T6 / 同一刷新函数 —— 手动默认 dryRun:false 真实写盘，调用方可显式覆盖。 */
		function useTrackingRefresh(options) {
			const bag = isPlainObject(options) ? options : {};
			const [state, setState] = React.useState({ running: false, result: null, error: null, scope: null });
			const stateRef = React.useRef(state);
			stateRef.current = state;
			const inFlightRef = React.useRef(false);
			const noticeRef = React.useRef(bag.onNotice);
			noticeRef.current = bag.onNotice;
			const run = React.useCallback(async (scope, runOptions) => {
				const activeScope = scope === undefined ? null : scope;
				const opts = isPlainObject(runOptions) ? runOptions : {};
				if (inFlightRef.current) {
					setState((prev) => ({ ...prev, running: false, error: refreshErrorModel({ code: "refresh_in_flight", message: "上一次刷新还没结束", retryAfterMs: 1000 }) }));
					return null;
				}
				inFlightRef.current = true;
				setState({ running: true, result: null, error: null, scope: activeScope });
				try {
					const body = await postJson("/refresh-tracking", refreshPayload(activeScope, opts));
					setState({ running: false, result: body, error: null, scope: activeScope });
					if (typeof noticeRef.current === "function") noticeRef.current(refreshNoticeText({ scope: activeScope, result: body }));
					return body;
				} catch (error) {
					setState({ running: false, result: null, error: refreshErrorModel(error), scope: activeScope });
					return null;
				} finally {
					inFlightRef.current = false;
				}
			}, []);
			return {
				state,
				run,
				model: refreshButtonModel(state),
				summary: refreshSummaryText(state)
			};
		}

		/* ==== 阶段 Q（Q-G8）：作用域显式化 + 只读提案摘要 ==== */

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
		function refreshPayload(scope, options) {
			const body = {};
			if (isPlainObject(scope) && scope.scope === "node") {
				const nodeId = asText(scope.nodeId);
				if (nodeId !== null) body.nodeId = nodeId;
			}
			/* 手动「立即更新」默认真实写盘；调用方仍可显式传 dryRun 覆盖。 */
			body.dryRun = isPlainObject(options) && typeof options.dryRun === "boolean" ? options.dryRun : false;
			return body;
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
			return "提案 = 外部源（ORCID / OpenAlex / Crossref）与现有记录的差异建议，只落在 data/proposals/，没有写进 records；点「采纳提案」由宿主 /apply-proposal 走人工采纳通道写 records，人工复核记录仍留 reviews/。";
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
		 * batch B：写通道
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
		const ROLE_UNJUDGED_LABEL = "未判定";
		const EDITABLE_FIELDS = Object.freeze([
			{ field: "notes", label: "笔记", kind: "text" },
			{ field: "topics", label: "主题", kind: "list" },
			{ field: "keywords", label: "关键词", kind: "list" },
			{ field: "aliases", label: "别名", kind: "list" }
		]);

		async function postJson(path, payload, options) {
			const init = {
				method: "POST",
				headers: { "content-type": "application/json", accept: "application/json" },
				cache: "no-store",
				body: JSON.stringify(payload)
			};
			if (isPlainObject(options) && options.keepalive === true) init.keepalive = true;
			if (isPlainObject(options) && options.signal !== undefined && options.signal !== null) init.signal = options.signal;
			const response = await fetch(API_PREFIX + path, init);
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
				/* R15-C3：获取全文失败时宿主给 manualUpload / path，必须透传到界面。 */
				error.manualUpload = isPlainObject(info.manualUpload) ? info.manualUpload : null;
				error.path = typeof info.path === "string" ? info.path : null;
				/* R5-T6：刷新子调用失败时宿主给 stage（authors / papers），必须透传到界面。 */
				error.stage = typeof info.stage === "string" ? info.stage : null;
				error.stages = Array.isArray(info.stages) ? info.stages.filter((entry) => typeof entry === "string") : [];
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

		/** 提案摘要最多等 8s；超时给出可重试错误，绝不永久 loading。 */
		function withTimeout(promise, ms, message) {
			const limit = asNumber(ms) ?? PROPOSALS_TIMEOUT_MS;
			let timer = null;
			const guard = new Promise((resolve, reject) => {
				timer = setTimeout(() => { reject(new Error(message === undefined ? "请求超时" : message)); }, Math.max(1, limit));
			});
			return Promise.race([Promise.resolve(promise), guard]).finally(() => {
				if (timer !== null) clearTimeout(timer);
			});
		}

		function applyProposalPayload(row) {
			const node = isPlainObject(row) ? asText(row.nodeId) : null;
			return node === null ? null : { node };
		}

		function postApplyProposal(row) {
			const payload = applyProposalPayload(row);
			if (payload === null) return Promise.reject(new Error("缺少 nodeId，无法采纳提案"));
			return postJson(APPLY_PROPOSAL_PATH, payload);
		}

		/** 采纳响应 → 面板读数：adopted 字段逐项列出，warnings 不吞。 */
		function proposalApplyResultModel(body) {
			const data = isPlainObject(body) ? body : {};
			const normalize = (value) => {
				const list = Array.isArray(value) ? value : [];
				return list.map((item) => {
					if (typeof item === "string") return item;
					if (!isPlainObject(item)) return String(item);
					return asText(item.field) ?? asText(item.name) ?? asText(item.key) ?? JSON.stringify(item);
				});
			};
			const adopted = normalize(data.adopted);
			const skipped = normalize(data.skipped);
			const unsupported = normalize(data.unsupported);
			const warnings = normalize(data.warnings);
			const ok = data.ok !== false;
			return {
				ok,
				adopted,
				skipped,
				unsupported,
				warnings,
				text: ok
					? "已采纳" + (adopted.length > 0 ? "：" + adopted.join("、") : "（没有可采纳字段）") + (warnings.length > 0 ? "；警告：" + warnings.join(" / ") : "") + "；正在重建图。"
					: "采纳失败：" + (asText(data.error && data.error.message) ?? asText(data.error && data.error.code) ?? "未知错误")
			};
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
				const role = typeof item.role === "string" && item.role !== "" ? item.role : null;
				const roleSource = typeof item.role_source === "string" && item.role_source !== "" ? item.role_source : null;
				rows.push({ author, role, roleSource });
			}
			return rows;
		}

		function shortAuthorId(author) {
			const text = String(author);
			return text.startsWith("author:") ? text.slice("author:".length) : text;
		}

		function roleLabel(role) {
			if (role === null || role === undefined || role === "") return ROLE_UNJUDGED_LABEL;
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
						"data-role-state": row.role === null ? "unjudged" : "judged",
						value: row.role === null ? "" : row.role,
						disabled: props.busy === true,
						onChange: (event) => { if (event.target.value !== "") props.onPick(row.author, event.target.value); }
					},
						h("option", { value: "" }, ROLE_UNJUDGED_LABEL),
						ROLE_OPTIONS.map((role) => h("option", { key: role, value: role }, roleLabel(role)))),
					row.roleSource === null
						? null
						: h("span", { className: "sgg-roleSource", "data-role-source": row.roleSource }, "来源：" + row.roleSource)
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

		/**
		 * R5-T6：把「这个节点刚触发的刷新」显示在追踪开关下方。
		 * 进行中不阻塞；成功给提案数 + 提案/复核路径；失败只报错，追踪状态不动。
		 */
		function TrackingRefreshFeedback(props) {
			const refresh = props.refresh;
			const model = trackingRefreshModel({ refresh: refresh && refresh.state ? refresh.state : null, nodeId: props.nodeId });
			if (model.mine !== true) return null;
			if (model.running !== true && model.result === null && model.error === null) return null;
			if (model.running === true) {
				return h("div", { className: "sgg-trackingRefresh", "data-role": "tracking-refresh", "data-state": "running" },
					"正在拉取论文信息…（不阻塞，可继续操作）"
				);
			}
			if (model.error !== null) {
				return h("div", { className: "sgg-trackingRefresh", "data-role": "tracking-refresh", "data-state": "error" },
					h("div", { className: "sgg-trackingRefreshLine" }, "自动刷新失败：" + refreshSummaryText({ error: model.error })),
					h("div", { className: "sgg-trackingRefreshMeta" }, "追踪状态已保留；可稍后点「立即更新」重试。")
				);
			}
			const proposals = asNumber(model.result && model.result.proposals);
			const count = proposals === null ? 0 : proposals;
			return h("div", { className: "sgg-trackingRefresh", "data-role": "tracking-refresh", "data-state": "done" },
				h("div", { className: "sgg-trackingRefreshLine" }, "已生成 " + count + " 条提案" + (model.result && model.result.dry_run === true ? "（dry-run，未写盘）" : "")),
				model.proposalPath === null ? null : h("div", { className: "sgg-trackingRefreshMeta" }, "提案：", h("span", { className: "sgg-mono" }, model.proposalPath)),
				h("div", { className: "sgg-trackingRefreshMeta" }, "审阅入口：", h("span", { className: "sgg-mono" }, model.reviewDir)),
				typeof props.onViewProposals === "function"
					? h("button", {
						type: "button",
						className: "sgg-button",
						"data-role": "tracking-refresh-proposals",
						onClick: () => { props.onViewProposals({ scope: "node", nodeId: props.nodeId, nodeType: "paper", label: props.nodeLabel, allCount: null, oneShot: false }); }
					}, "查看提案")
					: null
			);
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
								/* R5-T6：先按「关→开」判定，再刷新追踪表；刷新失败不回滚追踪（状态由宿主保存）。 */
								const plan = trackingAutoRefreshPlan({ node, wasEnabled: enabled, ok: true });
								/* R5-T6：先发刷新再读表 —— 「立即」不被两次 GET/父级 reload 拖后；run 自己维护状态与防并发。 */
								if (plan.shouldRefresh === true && props.refresh && typeof props.refresh.run === "function") {
									void props.refresh.run(plan.scope, { dryRun: false });
								}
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
				h(TrackingRefreshFeedback, {
					refresh: props.refresh,
					nodeId,
					nodeLabel: displayNodeLabel(node),
					onViewProposals: props.onViewProposals
				}),
				h(ToastBar, { toast: toast.toast, onClose: toast.clear })
			);
		}

		/**
		 * 视图状态（GET/POST /view）：中心 / 层级 / 缩放 / pins / 画布高 / 分隔比例。
		 * C3-1：右栏整图与主面板会同时挂载 —— 两边都写 view.json 只会互相覆盖（还会打出 CAS 409）。
		 * 所以只有一个「主实例」读写它（options.enabled !== false）；右栏 tab 传 enabled:false，
		 * 它的视图语义来自同一个 graphStore，看到的仍是同一份状态。
		 */
		/* 多实例视图状态协调器 —— 单一主写者 + 串行保存队列 + 共享恢复缓存。
		 * 左栏面板 / 顶栏实例共用同一 graphStore；只读右栏 compact 传 enabled:false 不参与写。
		 * 同一时刻只允许一个 enabled 实例持有 owner（避免互相覆盖 / CAS 冲突），所有写入串行；
		 * 切页签卸载与 pagehide/beforeunload 会立即 flush（keepalive 请求），不丢最后一次状态。 */
		const graphViewStateCache = {
			loaded: false,
			restored: null,
			promise: null,
			watchers: new Set(),
			owner: null,
			ownerWaiters: new Set(),
			timer: null,
			latest: null,
			inflight: false,
			pending: false,
			statusWatchers: new Set(),
			lastStatus: { savedAt: null, error: null }
		};
		function graphViewEmitStatus(status) {
			graphViewStateCache.lastStatus = status;
			for (const listener of Array.from(graphViewStateCache.statusWatchers)) {
				try { listener(status); } catch (error) { /* 单个订阅者异常不影响其它订阅者 */ }
			}
		}
		function graphViewFlushNow() {
			if (graphViewStateCache.timer !== null) {
				clearTimeout(graphViewStateCache.timer);
				graphViewStateCache.timer = null;
			}
			if (graphViewStateCache.latest === null) return;
			if (graphViewStateCache.inflight === true) {
				graphViewStateCache.pending = true;
				return;
			}
			const payload = Object.assign({ actor: WRITE_ACTOR }, graphViewStateCache.latest);
			graphViewStateCache.latest = null;
			graphViewStateCache.inflight = true;
			postJson("/view", payload, { keepalive: true }).then(() => {
				graphViewStateCache.restored = Object.assign({}, payload);
				graphViewEmitStatus({ savedAt: Date.now(), error: null });
			}, (error) => {
				const message = error && error.message ? error.message : String(error);
				console.warn("[scholar-graph] view save failed:", message);
				graphViewEmitStatus({ savedAt: Date.now(), error: message });
			}).finally(() => {
				graphViewStateCache.inflight = false;
				if (graphViewStateCache.pending === true) {
					graphViewStateCache.pending = false;
					graphViewFlushNow();
				}
			});
		}
		function graphViewScheduleSave(token, next) {
			if (graphViewStateCache.owner !== token) return;
			graphViewStateCache.latest = next;
			/* 乐观更新共享缓存：切页签快速重挂时新实例直接从最新状态恢复，不等 POST 回来。 */
			graphViewStateCache.restored = Object.assign({}, graphViewStateCache.restored === null ? {} : graphViewStateCache.restored, next);
			if (graphViewStateCache.timer !== null) clearTimeout(graphViewStateCache.timer);
			graphViewStateCache.timer = setTimeout(() => {
				graphViewStateCache.timer = null;
				graphViewFlushNow();
			}, VIEW_SAVE_DEBOUNCE_MS);
		}
		function graphViewFlushQueued(token) {
			if (graphViewStateCache.owner !== token) return;
			if (graphViewStateCache.timer !== null) {
				clearTimeout(graphViewStateCache.timer);
				graphViewStateCache.timer = null;
			}
			graphViewFlushNow();
		}
		function useViewState(options) {
			const opts = options === null || options === undefined ? {} : options;
			const enabled = opts.enabled !== false;
			const tokenRef = React.useRef(null);
			if (tokenRef.current === null) tokenRef.current = {};
			const token = tokenRef.current;
			const [restored, setRestored] = React.useState(() => (graphViewStateCache.loaded === true ? graphViewStateCache.restored : null));
			const [loaded, setLoaded] = React.useState(() => graphViewStateCache.loaded === true);
			/* ：保存状态要能被界面看到（旧实现失败只 console.warn，用户以为存上了）。 */
			const [status, setStatus] = React.useState(() => graphViewStateCache.lastStatus);
			React.useEffect(() => {
				if (enabled !== true) {
					/* 非主实例 / 只读右栏：不读不写 view.json（共享 store 里已有主实例恢复出来的语义值）。 */
					setLoaded(true);
					return undefined;
				}
				let alive = true;
				if (graphViewStateCache.owner === null || graphViewStateCache.owner === token) graphViewStateCache.owner = token;
				else graphViewStateCache.ownerWaiters.add(token);
				const apply = () => {
					if (!alive) return;
					setRestored(graphViewStateCache.restored);
					setLoaded(true);
				};
				if (graphViewStateCache.loaded === true) {
					apply();
				} else {
					graphViewStateCache.watchers.add(apply);
					if (graphViewStateCache.promise === null) {
						graphViewStateCache.promise = fetchView().then((payload) => {
							graphViewStateCache.restored = payload && payload.state !== undefined && payload.state !== null ? payload.state : null;
						}, (error) => {
							console.warn("[scholar-graph] view restore failed:", error && error.message ? error.message : error);
							graphViewStateCache.restored = null;
						}).finally(() => {
							graphViewStateCache.loaded = true;
							graphViewStateCache.promise = null;
							const watchers = Array.from(graphViewStateCache.watchers);
							graphViewStateCache.watchers.clear();
							for (const watcher of watchers) { try { watcher(); } catch (error) { /* ignore */ } }
						});
					}
				}
				const onStatus = (next) => { if (alive) setStatus(next); };
				graphViewStateCache.statusWatchers.add(onStatus);
				const onPageHide = () => {
					if (graphViewStateCache.owner === token) graphViewFlushQueued(token);
				};
				if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
					window.addEventListener("pagehide", onPageHide);
					window.addEventListener("beforeunload", onPageHide);
				}
				return () => {
					alive = false;
					graphViewStateCache.watchers.delete(apply);
					graphViewStateCache.statusWatchers.delete(onStatus);
					if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
						window.removeEventListener("pagehide", onPageHide);
						window.removeEventListener("beforeunload", onPageHide);
					}
					graphViewStateCache.ownerWaiters.delete(token);
					if (graphViewStateCache.owner === token) {
						graphViewFlushQueued(token);
						graphViewStateCache.owner = null;
						const nextOwner = Array.from(graphViewStateCache.ownerWaiters).find((waiter) => waiter !== token);
						if (nextOwner !== undefined) {
							graphViewStateCache.owner = nextOwner;
							graphViewStateCache.ownerWaiters.delete(nextOwner);
						}
					}
				};
			}, [enabled, token]);
			const save = React.useCallback((next) => {
				if (enabled !== true || graphViewStateCache.owner !== token) return;
				graphViewScheduleSave(token, next);
			}, [enabled, token]);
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
				h("div", { className: "sgg-detailTitle" },
					(TYPE_LABEL[node.type] ?? node.type) + " · " + node.label,
					/* C4（issue 12）：右侧信息栏右上角斜体 New!；双击取消该节点提醒（持久化到 localStorage）。 */
					props.newBadge !== true ? null : h("span", {
						className: "sgg-newBadge sgg-newBadgeInline",
						"data-role": "new-badge-inline",
						title: "单击取消该节点的 New! 提醒（写入本地设置）",
						onClick: (event) => {
							event.stopPropagation();
							if (typeof props.onDismissNewBadge === "function") props.onDismissNewBadge(node.id);
						}
					}, "New!")
				),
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
				/* 阶段 R（R2）：PDF 走右栏「文件」方式打开（服务缺席 / 无 PDF / 越界 / 文件缺失都在这里置灰）。 */
				node.type !== "paper" || paperId === null
					? null
					: h(PdfSidebarButton, {
						key: "pdf-sidebar",
						row: node,
						model: pdfOpenModel({
							kbEntries: Array.isArray(node.kbEntries) ? node.kbEntries : null,
							kbRoot: kbState.data !== null && kbState.data !== undefined && typeof kbState.data.kb_root === "string"
								? kbState.data.kb_root
								: (typeof props.kbRoot === "string" && props.kbRoot !== "" ? props.kbRoot : null),
							status: kbState.data,
							hasService: betterSidebarMounted() || kbOfficialSidebarOpenAvailable(kbAgenteroServices())
						})
					}),
				h(TrackingToggle, { key: "tracking", node, onSaved: props.onSaved, refresh: props.refresh, onViewProposals: props.onViewProposals }),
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

function RelationsModeBar(props) {
			const model = isPlainObject(props.model) ? props.model : relationModeBarModel(null);
			const legend = Array.isArray(model.legend) ? model.legend : [];
			return h("div", { className: "sgg-relationsBar", "data-role": "relations-bar" },
				h("div", { className: "sgg-relationsHead" },
					h("span", { className: "sgg-relationsTitle", "data-role": "relations-title" }, model.title),
					h("button", {
						type: "button",
						className: "sgg-button",
						"data-role": "relations-mode",
						"aria-pressed": "true",
						title: "当前已进入论文关系模式：只显示论文节点与论文—论文关系",
						onClick: props.onToggle
					}, "论文关系"),
					h("button", {
						type: "button",
						className: "sgg-button",
						"data-role": "relations-back",
						title: "退出论文关系模式，恢复进入前的选中、中心与缩放",
						onClick: props.onBack
					}, "返回全部")
				),
				legend.length === 0
					? null
					: h("div", { className: "sgg-relationsLegend", "data-role": "relations-legend" },
						legend.map((item) => h("span", { key: "rel-" + item.type, className: "sgg-relationsLegendItem" },
							h("svg", { className: "sgg-relationsSwatch", width: 24, height: 6, viewBox: "0 0 24 6", "aria-hidden": "true" },
								h("line", {
									x1: 0,
									y1: 3,
									x2: 24,
									y2: 3,
									stroke: item.color,
									strokeWidth: 2,
									strokeDasharray: item.dash === null ? undefined : item.dash,
									strokeLinecap: "round"
								})),
							h("span", null, item.label + " " + item.count)
						))),
				model.emptyText === null || model.emptyText === undefined
					? null
					: h("div", { className: "sgg-relationsEmpty", "data-role": "relations-empty" }, model.emptyText),
				model.note === null || model.note === undefined
					? null
					: h("div", { className: "sgg-relationsNote", "data-role": "relations-note" }, model.note)
			);
		}

		/* ===================== 阶段 C3（C3-2）：图内「添加节点」子页签 ===================== */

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
			const focusCore = props.focusCore === true;
			const typeChips = NODE_TYPES.map((type) => h("button", {
				key: "f-" + type,
				type: "button",
				className: "sgg-button",
				"aria-pressed": filters.types.includes(type) ? "true" : "false",
				onClick: () => toggleType(type)
			}, TYPE_LABEL[type]));
			const relationChip = typeof props.onToggleRelations === "function"
				? h("button", {
					key: "f-relations",
					type: "button",
					className: "sgg-button",
					"data-role": "relations-mode",
					"aria-pressed": "false",
					title: "只显示论文节点与论文—论文关系（主题相似/版本/支持/矛盾/引用），不叠加全量图",
					onClick: props.onToggleRelations
				}, "论文关系")
				: null;
			const viewChips = [
				(typeof props.onToggleFocus === "function"
					? h("button", {
						key: "f-focus",
						type: "button",
						className: "sgg-button",
						"data-role": "focus-core",
						"aria-pressed": focusCore ? "true" : "false",
						title: "默认只显示当前中心所在的追踪圈层（已追踪 + top-14 合作者 + 论文 + 机构，并剪掉其他不连通圈层）；关闭后显示全部节点",
						onClick: props.onToggleFocus
					}, "追踪圈层")
					: null),
				h("button", {
					key: "f-highlight",
					type: "button",
					className: "sgg-button",
					"aria-pressed": filters.highlightOnly ? "true" : "false",
					onClick: () => setFilters({ ...filters, highlightOnly: !filters.highlightOnly })
				}, "只看高亮期刊"),
				h("button", {
					key: "f-tracked",
					type: "button",
					className: "sgg-button",
					"aria-pressed": filters.trackedOnly ? "true" : "false",
					onClick: () => setFilters({ ...filters, trackedOnly: !filters.trackedOnly })
				}, "只看已追踪"),
				h("button", {
					key: "f-connected",
					type: "button",
					className: "sgg-button",
					"aria-pressed": filters.connectedOnly === true ? "true" : "false",
					disabled: centerId === null,
					title: centerId === null ? "先在图上单击一个节点设为中心" : "隐藏与中心不连通的节点（孤立岛屿）",
					onClick: () => setFilters({ ...filters, connectedOnly: filters.connectedOnly !== true })
				}, "仅显示与中心连通"),
				h("button", {
					key: "f-coauthor",
					type: "button",
					className: "sgg-button",
					"aria-pressed": coauthorBothOnly ? "true" : "false",
					title: "合作边（COAUTHORED_WITH）只在两端都已追踪时画；论文/机构关系边始终画",
					onClick: () => setFilters({ ...filters, coauthorBothOnly: !coauthorBothOnly })
				}, "合作边仅两端追踪")
			];
			const tierChip = typeof props.onOpenTiers === "function"
				? h("button", { key: "f-tiers", type: "button", className: "sgg-button", onClick: props.onOpenTiers, title: "单击「层级过滤」在此打开；也可双击节点或长按 1 秒" }, "层级过滤")
				: null;
			const hopField = typeof props.onHop === "function"
				? h("label", { key: "f-hop", className: "sgg-hopField", title: "只显示中心节点 N 跳内的节点与其之间的边（1 = 直接邻居）" },
					h("span", { className: "sgg-filterLabel" }, "邻居层级"),
					h("select", {
						className: "sgg-select sgg-hopSelect",
						"aria-label": "邻居层级（中心 N 跳内）",
						value: hopSelectValue({ hop: props.hop, hopActive: props.hopActive === true }),
						onChange: (event) => props.onHop(event.target.value)
					},
						h("option", { key: "hop-none", value: "" }, "不限（全部）"),
						HOP_OPTIONS.map((value) => h("option", { key: "hop-" + value, value: String(value) }, value === 1 ? "1 跳（直接邻居）" : value + " 跳")))
				)
				: null;
			const showAllChip = typeof props.onShowAll === "function"
				? h("button", { key: "f-show-all", type: "button", className: "sgg-button", "data-role": "show-all", "data-variant": showAll.pressed ? "primary" : "secondary", onClick: props.onShowAll, "aria-pressed": props.viewActive === true ? "true" : "false", title: showAll.hint }, showAll.label)
				: null;
			/* R14-A #3：过滤条只占一行 —— 计数从「层级组内部」挪成条的直接子元素，
			   靠 margin-left:auto 贴右，不再用 width:100% 自己撑出第二行。 */
			const filterStatusText = "过滤后计数: 显示 " + counts.nodes.shown + " / " + counts.nodes.total + " 节点 · 边 " + counts.edges.shown + " / " + counts.edges.total
				+ (edgeCounts !== null && edgeCounts.hidden.coauthor > 0 ? "（合作边隐藏 " + edgeCounts.hidden.coauthor + "）" : "");
			return h("div", { className: "sgg-toolbar sgg-filterBar" },
				h("div", { className: "sgg-filterGroup", "data-group": "type" },
					h("span", { className: "sgg-filterLabel" }, "节点"),
					h("div", { className: "sgg-filterChips" }, typeChips, relationChip)
				),
				h("div", { className: "sgg-filterGroup", "data-group": "view" },
					h("span", { className: "sgg-filterLabel" }, "视图"),
					h("div", { className: "sgg-filterChips" }, viewChips)
				),
				h("div", { className: "sgg-filterGroup sgg-filterGroupLevel", "data-group": "level" },
					h("span", { className: "sgg-filterLabel" }, "层级"),
					h("div", { className: "sgg-filterChips" }, tierChip, hopField, showAllChip)
				),
				h("span", { className: "sgg-filterStatus", "data-role": "filter-status", title: filterStatusText }, filterStatusText)
			);
		}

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

		/* C9：添加节点历史（客户端 localStorage；宿主与知识库都不写）。 */
		const ADD_HISTORY_KEY = "dsh-kb.add-node-history.v1";
		const ADD_HISTORY_LIMIT = 100;

		function addHistoryStorage() {
			try {
				if (typeof window === "undefined" || window === null) return null;
				return window.localStorage ?? null;
			} catch (error) {
				/* 隐私模式 / 禁用存储：静默当没有存储。 */
				return null;
			}
		}

		function normalizeAddHistoryEntry(raw) {
			if (!isPlainObject(raw)) return null;
			const nodeId = typeof raw.nodeId === "string" ? raw.nodeId.trim() : "";
			if (nodeId === "") return null;
			const kind = raw.kind === "paper" ? "paper" : (raw.kind === "author" ? "author" : "unknown");
			return {
				at: typeof raw.at === "string" && raw.at !== "" ? raw.at : new Date(0).toISOString(),
				kind,
				input: typeof raw.input === "string" ? raw.input : "",
				nodeId,
				recordPath: typeof raw.recordPath === "string" && raw.recordPath !== "" ? raw.recordPath : null
			};
		}

		/** 读历史：损坏 JSON / 隐私模式 / 非数组都回退空数组，不抛错、不影响主流程。 */
		function readAddNodeHistory(storage) {
			const target = storage === undefined ? addHistoryStorage() : storage;
			if (target === null || target === undefined || typeof target.getItem !== "function") return [];
			try {
				const raw = target.getItem(ADD_HISTORY_KEY);
				if (typeof raw !== "string" || raw === "") return [];
				const parsed = JSON.parse(raw);
				const list = Array.isArray(parsed)
					? parsed
					: (isPlainObject(parsed) && Array.isArray(parsed.entries) ? parsed.entries : []);
				const seen = new Set();
				const out = [];
				for (const item of list) {
					const entry = normalizeAddHistoryEntry(item);
					if (entry === null || seen.has(entry.nodeId)) continue;
					seen.add(entry.nodeId);
					out.push(entry);
					if (out.length >= ADD_HISTORY_LIMIT) break;
				}
				return out;
			} catch (error) {
				return [];
			}
		}

		function writeAddNodeHistory(entries, storage) {
			const target = storage === undefined ? addHistoryStorage() : storage;
			if (target === null || target === undefined || typeof target.setItem !== "function") return false;
			try {
				target.setItem(ADD_HISTORY_KEY, JSON.stringify((Array.isArray(entries) ? entries : []).slice(0, ADD_HISTORY_LIMIT)));
				return true;
			} catch (error) {
				return false;
			}
		}

		/**
		 * 历史只在真实 apply 成功且该行 status === "added" 时写入：
		 * 按 nodeId 去重（新记录在前、并更新 at），总数上限 100；干跑不调用这里。
		 */
		function mergeAddNodeHistory(previous, rows, at) {
			const stamp = typeof at === "string" && at !== "" ? at : new Date().toISOString();
			const seen = new Set();
			const next = [];
			const list = Array.isArray(rows) ? rows : [];
			for (const row of list) {
				if (!isPlainObject(row) || row.status !== "added") continue;
				const entry = normalizeAddHistoryEntry({
					at: stamp,
					kind: row.kind,
					input: row.input,
					nodeId: row.nodeId,
					recordPath: row.recordPath
				});
				if (entry === null || seen.has(entry.nodeId)) continue;
				seen.add(entry.nodeId);
				next.push(entry);
				if (next.length >= ADD_HISTORY_LIMIT) break;
			}
			for (const raw of Array.isArray(previous) ? previous : []) {
				const entry = normalizeAddHistoryEntry(raw);
				if (entry === null || seen.has(entry.nodeId)) continue;
				seen.add(entry.nodeId);
				next.push(entry);
				if (next.length >= ADD_HISTORY_LIMIT) break;
			}
			return next.slice(0, ADD_HISTORY_LIMIT);
		}

		function recordAddNodeHistory(rows, at, storage) {
			const target = storage === undefined ? addHistoryStorage() : storage;
			const previous = readAddNodeHistory(target);
			const list = Array.isArray(rows) ? rows : [];
			if (list.some((row) => isPlainObject(row) && row.status === "added" && typeof row.nodeId === "string" && row.nodeId !== "") === false) {
				return previous;
			}
			const next = mergeAddNodeHistory(previous, list, at);
			writeAddNodeHistory(next, target);
			return next;
		}

		function formatAddHistoryAt(value) {
			const text = typeof value === "string" ? value : "";
			if (text === "") return "时间未知";
			return text.length >= 16 && text.charAt(10) === "T" ? text.slice(0, 16).replace("T", " ") : text;
		}

		/** 点击历史记录的分支判定：图快照里有 → jump；没有 → reload；空 id → 不动。 */
		function addHistoryJumpPlan(input) {
			const state = isPlainObject(input) ? input : {};
			const id = asText(state.nodeId);
			if (id === null) return { kind: "none", id: null, notice: null };
			const nodes = Array.isArray(state.nodes) ? state.nodes : [];
			if (nodes.some((node) => node !== null && node !== undefined && node.id === id)) {
				return { kind: "jump", id, notice: "已跳转到节点 " + id };
			}
			return {
				kind: "reload",
				id,
				notice: "该节点暂不在当前图快照（可能尚未重建 graph.json），已刷新，请稍后再点"
			};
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
			/* C9：历史在挂载时从 localStorage 读，刷新页面后仍在；写失败不影响主流程。 */
			const [addHistory, setAddHistory] = React.useState(() => readAddNodeHistory());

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
					/* C9：只有真实写盘成功（applied）且行 status === "added" 才记历史；dry-run 在上方已 return。 */
					if (model.applied === true) setAddHistory(recordAddNodeHistory(model.rows));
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
							placeholder: "宿主绝对路径（例如 /path/to/file.txt）",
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

				/* C9：通过本面板成功加入的节点；点击直接跳到画布对应节点。 */
				h("section", { className: "sgg-addSection", "data-section": "history" },
					sectionTitle("添加历史（" + addHistory.length + "）"),
					addHistory.length === 0
						? h("p", { className: "sgg-subtitle", "data-role": "add-history-empty" }, "还没有通过这里加入的节点。")
						: h("div", { className: "sgg-addHistory", "data-role": "add-history-list" },
							addHistory.map((entry) => h("button", {
								type: "button",
								className: "sgg-addHistoryRow",
								key: entry.nodeId,
								"data-node-id": entry.nodeId,
								title: "跳转到画布节点：" + entry.nodeId,
								onClick: () => {
									if (typeof paneProps.onJumpToNode === "function") paneProps.onJumpToNode(entry.nodeId);
								}
							},
								h("span", { className: "sgg-addHistoryTime" }, formatAddHistoryAt(entry.at)),
								h("span", { className: "sgg-addHistorySep" }, " · "),
								h("span", null, entry.kind === "paper" ? "论文" : (entry.kind === "author" ? "作者" : "未知")),
								h("span", { className: "sgg-addHistorySep" }, " · "),
								h("span", { className: "sgg-mono sgg-addHistoryIdent" }, entry.input),
								h("span", { className: "sgg-addHistorySep" }, " · "),
								h("span", { className: "sgg-mono sgg-addHistoryNode" }, entry.nodeId))))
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
			const layoutMode = props !== null && props !== undefined && props.layoutMode === "full" ? "full" : "shell";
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
			/* R5-T6：手动刷新与「开始追踪后自动刷新」共用同一个 hook（同一套限流 / 错误 / dry_run 透传）。 */
			const refresh = useTrackingRefresh({ onNotice: setNotice });
			const refreshRun = refresh.state;
			const runRefreshTracking = refresh.run;
			/* Q-G8：只读「查看提案」—— GET /proposals，宿主只读不写盘；点条目只给「文件在 <相对路径>」，不另造查看器。 */
			const [proposalsView, setProposalsView] = React.useState({ open: false, loading: false, data: null, error: null, scope: null });
			const [proposalApply, setProposalApply] = React.useState({ busy: null, results: {} });
					/* C3-1：只有主实例（面板）读写 view.json；右栏整图实例传 enabled:false，避免两个实例互相覆盖 / CAS 409。 */
					const ownViewState = pageProps.compact !== true;
					const viewState = useViewState({ enabled: ownViewState });
			const viewStateSave = viewState.save;
			const [viewport, setViewport] = React.useState({ zoom: 1, pins: [], positions: {}, pan: { x: 0, y: 0 } });
			const [viewRestored, setViewRestored] = React.useState(false);
			const [restoredZoom, setRestoredZoom] = React.useState(1);
			const [restoredPins, setRestoredPins] = React.useState([]);
			const [restoredPositions, setRestoredPositions] = React.useState({});
			const [restoredPan, setRestoredPan] = React.useState(null);
			/* #12：画布/详情分栏比例（持久化进 view.json 的 splitRatio，键已进宿主 VIEW_KEYS）。 */
			const [splitRatio, setSplitRatio] = React.useState(SPLIT_DEFAULT);
			/* #13：顶栏「节点 / 边 / 高亮期刊」浮窗。 */
			const [info, setInfo] = React.useState({ open: false, tab: "nodes" });
			/* 阶段 P（P2/P3）：设置改为「面板右上角齿轮 → 悬浮窗」；面板内不再有「图谱 | 设置」页签。 */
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
			const saveRepresentativePapers = (value) => {
				const previous = displayLimits.state.representativePapers;
				const requested = normalizeRepresentativePapers(value);
				return postJson(DISPLAY_LIMITS_PATH, { representativePapers: requested }).then((body) => {
					const verdict = representativePapersSaveVerdict({ httpStatus: 200, body, previous });
					if (verdict.ok === true) {
						setNotice("代表作数量已保存为引用量最高的 " + verdict.value + " 篇；改后重新抓取才生效。");
						displayLimits.reload();
					}
					return verdict;
				}, (error) => {
					const status = error !== null && error !== undefined && typeof error.status === "number" ? error.status : 0;
					const message = error !== null && error !== undefined && error.message ? error.message : "保存失败";
					return representativePapersSaveVerdict({ httpStatus: status, body: { error: { message } }, previous });
				});
			};
			/* 阶段 P（D4）：一键把被淡化（alpha < 1）的节点 / 边切到 0，再点回到滑杆设定值。 */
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
			/* #C3：「固定」—— 钉住当前中心 / 可见集合 / 强度，期间点节点只改选中。 */
					/* #C3：固定态是**视图语义**（C3-1 起进共享 store：两处挂载点看到同一份固定中心与快照）。 */
					const [frozen, setFrozen] = useSharedView("frozen");
					const [frozenCenter, setFrozenCenter] = useSharedView("frozenCenter");
					const [frozenSnapshot, setFrozenSnapshot] = useSharedView("frozenSnapshot");
					/* C1-2：点过「显示全部」后本次视图不再按中心邻域折叠 —— 否则 497 > 400 时"全量"仍只画 298 个节点。 */
					const [unfoldAll, setUnfoldAll] = useSharedView("unfoldAll");
			const [focusCore, setFocusCore] = useSharedView("focusCore");
					/* C3-2：面板内容页签（图谱 | 添加节点）；共享，右栏整图实例也停在同一个页签。 */
					const [panelTab, setPanelTab] = useSharedView("panelTab");
					/* T11：论文关系专用模式（不叠加全量图）；进入时把选中/中心/缩放/固定冻结一份，退出恢复。 */
					const [relationsMode, setRelationsMode] = React.useState(false);
					const [relationsPrev, setRelationsPrev] = React.useState(null);
					const [relationsZoomSeed, setRelationsZoomSeed] = React.useState(null);
					/* C4（issue 12）：New! 窗口来自 kb-config.newBadgeDays；关闭记录存 localStorage（按节点 + 首次可见时间戳）。 */
					const [kbConfigState] = useKbQuery("kb-config", {}, []);
					/* 保存设置后 kbPublishSettings 会广播，图页无需刷新即可用新窗口重算 New!。 */
					const kbLiveSettings = useKbLiveSettings(isPlainObject(kbConfigState.data && kbConfigState.data.settings) ? kbConfigState.data.settings : KB_EMPTY_SETTINGS);
					const newBadgeDays = kbNewBadgeWindow(kbLiveSettings.newBadgeDays);
					const [newBadgeDismissed, setNewBadgeDismissed] = React.useState(() => readKbNewDismissals());

			React.useEffect(() => {
				if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
				const onResize = () => setViewportH(window.innerHeight > 0 ? window.innerHeight : GRAPH_VIEWPORT_FALLBACK);
				window.addEventListener("resize", onResize);
				return () => window.removeEventListener("resize", onResize);
			}, []);
			/* #8：画布高度 = 用户拖出来的值（恢复自视图状态）或视口 62%，统一夹进 420..视口高-160。 */
			const heightCap = layoutMode === "full" ? Math.max(GRAPH_HEIGHT_MIN, viewportH - 430) : null;
			const resolvedHeight = heightCap === null
				? resolveGraphHeight({ viewportHeight: viewportH, saved: graphHeight })
				: Math.min(resolveGraphHeight({ viewportHeight: viewportH, saved: graphHeight }), heightCap);

			const journalIndex = React.useMemo(() => buildJournalIndex(rows), [rows]);
			const nodes = React.useMemo(() => {
				const list = state.graph && Array.isArray(state.graph.nodes) ? state.graph.nodes : [];
				/* #2：入口一次换展示名，后续 tooltip/详情/搜索/图例/卡片标题全部共用这一份 label。 */
				const formatted = withDisplayLabels(list.map((raw) => formatNode(raw, journalIndex)));
				/* #15：活追踪表覆盖快照；读失败（index=null）时保留快照值，不注入假默认。 */
				return applyTrackingIndex(formatted, trackingLive.index);
			}, [state.graph, journalIndex, trackingLive.index]);
			const trackedIds = React.useMemo(() => new Set(nodes.filter((node) => nodeTracked(node)).map((node) => node.id)), [nodes]);
			const edges = React.useMemo(() => {
				const list = state.graph && Array.isArray(state.graph.edges) ? state.graph.edges : [];
				return list.map(normalizeEdge);
			}, [state.graph]);
			const relationGraph = React.useMemo(() => buildRelationGraph({ nodes, edges }), [nodes, edges]);
			const relationBarModel = React.useMemo(() => relationModeBarModel(relationGraph), [relationGraph]);
			const nodeIndex = React.useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
			/* C4（issue 12）：同一份判定供三处标记（画布通知 / 节点角标 / 右侧信息栏）使用。 */
			const newBadgeIds = React.useMemo(() => {
				const now = Date.now();
				const ids = new Set();
				for (const node of nodes) {
					if (kbNodeIsNew(node, { now, days: newBadgeDays, dismissed: newBadgeDismissed })) ids.add(node.id);
				}
				return ids;
			}, [nodes, newBadgeDays, newBadgeDismissed]);
			const dismissNewBadge = React.useCallback((id) => {
				const node = nodeIndex.get(id);
				const stamp = kbNodeNewStamp(node);
				if (stamp === null) return;
				setNewBadgeDismissed((previous) => {
					const next = Object.assign({}, previous, { [id]: stamp.iso });
					writeKbNewDismissals(next);
					return next;
				});
			}, [nodeIndex]);
			/* 节点一旦被选中就写 dismiss（同一 node+firstSeen 只记一次）；徽标点击也走这里。 */
			const selectNode = React.useCallback((id) => {
				setSelectedId(id);
				if (typeof id !== "string" || id === "") return;
				const node = nodeIndex.get(id);
				if (kbNodeIsNew(node, { days: newBadgeDays, dismissed: newBadgeDismissed })) dismissNewBadge(id);
			}, [dismissNewBadge, newBadgeDays, newBadgeDismissed, nodeIndex, setSelectedId]);
			const view = React.useMemo(() => viewConfig(state.graph), [state.graph]);

			React.useEffect(() => {
				if (viewRestored === true || viewState.loaded !== true) return;
				const restored = viewState.restored;
				if (restored === null || restored === undefined) { setViewRestored(true); return; }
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
				const restoredMode = kbRestoreGraphViewMode(restored.viewMode);
				const restoredTier = kbRestoreTierHop({ viewMode: restored.viewMode, decodedHop: decoded.hop, hop: restored.hop });
				if (levels.length > 0 || restoredTier.hopActive === true || restoredMode.mode !== null) {
					const nextTiers = {
						levels: levels.length > 0 ? levels : LEVELS.slice(),
						hop: restoredTier.hop,
						hopActive: restoredTier.hopActive,
						incidentOnly: false
					};
					setAppliedTiers(nextTiers);
					setDraftTiers(nextTiers);
				}
				if (savedHeight.height !== null) setGraphHeight(savedHeight.height);
				const restoredZoomValue = typeof restored.zoom === "number" && restored.zoom > 0 ? restored.zoom : 1;
				if (typeof restored.zoom === "number" && restored.zoom > 0) setRestoredZoom(restored.zoom);
				const restoredPinsValue = decoded.pins.filter((id) => typeof id === "string" && id.length > 0);
				setRestoredPins(restoredPinsValue);
				/* 恢复显示全部/已追踪/局部视图模式、拖动节点坐标与画布平移。 */
				if (restoredMode.unfoldAll !== null) setUnfoldAll(restoredMode.unfoldAll);
				if (restoredMode.focusCore !== null) setFocusCore(restoredMode.focusCore);
				const restoredPositionsValue = kbNormalizeGraphPositions(restored.positions);
				const restoredPanValue = kbNormalizeGraphPan(restored.pan);
				setRestoredPositions(restoredPositionsValue);
				setRestoredPan(restoredPanValue);
				setViewport({ zoom: restoredZoomValue, pins: restoredPinsValue, positions: restoredPositionsValue, pan: restoredPanValue === null ? { x: 0, y: 0 } : restoredPanValue });
				if (typeof restored.splitRatio === "number") setSplitRatio(clampSplitRatio(restored.splitRatio));
				/* #C1-b：视觉权重也从 pins 哨兵恢复（decodeViewStatePins 会把未知 #sgv: 键丢掉，所以直接读原始数组）。 */
				setWeights(weightsFromPins(restored.pins));
				/* 阶段 P（P5/P6）：七项显示设置同样从 pins 恢复；坏载荷回默认并在悬浮窗里给可见原因。 */
				const restoredDisplay = displayViewFromPins(restored.pins);
				setDisplay(restoredDisplay.settings);
				setDisplayError(restoredDisplay.error);
				setViewRestored(true);
			}, [viewState.loaded, viewState.restored, viewRestored]);

			/*
			 * T11：关系模式用独立的 relation 子图作为输入；不修改共享 filters（否则关掉面板再打开会
			 * 把「只显示论文」持久化进 view.json），因此这里用临时 RELATION_FILTERS。
			 */
			const baseNodes = relationsMode === true ? relationGraph.nodes : nodes;
			const baseEdges = relationsMode === true ? relationGraph.edges : edges;
			const filtered = React.useMemo(
				() => applyFilters({ nodes: baseNodes, edges: baseEdges, filters: relationsMode === true ? RELATION_FILTERS : filters }),
				[baseNodes, baseEdges, relationsMode, filters]
			);
			/* 极简版默认的「追踪圈层」：已追踪节点 + 每位追踪作者的 top-14 合作者 + 其论文 + 相邻机构。
			   它比「只看已追踪」（6 个节点）宽、比 600 节点全图窄，默认就能排除无关小岛；
			   「显示全部」把它关掉。 */
			const coreIds = React.useMemo(
				() => (relationsMode === true ? null : trackedCoreIds(baseNodes, baseEdges)),
				[relationsMode, baseNodes, baseEdges]
			);
			const focused = React.useMemo(() => {
				if (focusCore !== true || coreIds === null) return filtered;
				const ids = new Set(filtered.nodes.filter((node) => coreIds.has(node.id)).map((node) => node.id));
				if (ids.size === 0) return filtered;
				const nodes = filtered.nodes.filter((node) => ids.has(node.id));
				const edges = filtered.edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to));
				return {
					...filtered,
					nodes,
					edges,
					counts: { ...filtered.counts, nodes: { shown: nodes.length, total: filtered.counts.nodes.total }, edges: { shown: edges.length, total: filtered.counts.edges.total } }
				};
			}, [focusCore, coreIds, filtered]);
			const center = React.useMemo(() => resolveCenterId(focused.nodes, centerId), [focused.nodes, centerId]);
			/* #19：仅显示与中心连通的节点（无中心时 connectedSet 原样返回，按钮也置灰）。 */
			const connected = React.useMemo(
				() => (relationsMode === true
					? { ids: null, nodes: focused.nodes, edges: focused.edges, hidden: 0, centerId: center }
					: (filters.connectedOnly === true ? connectedSet(focused.nodes, focused.edges, center) : { ids: null, nodes: focused.nodes, edges: focused.edges, hidden: 0, centerId: center })),
				[relationsMode, focused, center, filters.connectedOnly]
			);
			const strengths = React.useMemo(
				() => strengthMap(connected.nodes, connected.edges, center, {
					/* #11：BFS 至少要覆盖当前「邻居层级」，否则 hop=3/5 时可见集合不会变（只改了文案）。
					   T11：关系模式不做 hop 收窄，分数只用于节点大小。 */
					hop: relationsMode === true ? null : strengthHopDepth({ hopDefault: view.hopDefault, hop: appliedTiers.hopActive === true ? appliedTiers.hop : null }),
					levelThresholds: view.levelThresholds
				}),
				[relationsMode, connected, center, view, appliedTiers.hop, appliedTiers.hopActive]
			);
			/* #9：合作边只在两端都追踪时画；incidentOnly 只在 hop=1 时由用户开启。 */
			const edgeModel = React.useMemo(
				() => edgeVisibilityModel(connected.edges, relationsMode === true
					? {
						centerId: center,
						incidentOnly: false,
						coauthorPolicy: false,
						alwaysCoauthor: false,
						trackedIds
					}
					: {
						centerId: center,
						incidentOnly: appliedTiers.incidentOnly === true && appliedTiers.hopActive === true && appliedTiers.hop === 1,
						coauthorPolicy: filters.coauthorBothOnly !== false,
						/* #C2：两端都追踪的合作边在任何层级 / hop 下都显示（与「只看入射边」冲突时以本条为准）。 */
						alwaysCoauthor: true,
						trackedIds
					}),
				[relationsMode, connected, center, appliedTiers, filters.coauthorBothOnly, trackedIds]
			);
			const tiered = React.useMemo(
				() => tierFilter({
					nodes: connected.nodes,
					edges: edgeModel.edges,
					strengths,
					/* T11：关系模式不按 Ⅰ/Ⅱ/Ⅲ 剪枝，48 篇论文与全部关系边都保留。 */
					levels: relationsMode === true ? LEVELS : appliedTiers.levels,
					/* #11：只有用户显式启用「邻居层级」才收窄可见集合（首屏保持全集）。 */
					hop: relationsMode === true ? null : (appliedTiers.hopActive === true ? appliedTiers.hop : null),
					centerId: center,
					/* Q-E1：pinned 选中节点 = 度数 0 也不剪（用户刚点过它，剪掉会显得点击失效）。 */
					selectedId: selectedId === null ? null : selectedId
				}),
				[relationsMode, connected, edgeModel, strengths, appliedTiers, center, selectedId]
			);
			/* #C2 兜底：层级 Ⅰ/Ⅱ/Ⅲ 或 hop 会把两端追踪的合作边裁掉 —— 把它与端点补回来。 */
			const preserved = React.useMemo(
				() => preserveAlwaysEdges({
					nodes: tiered.nodes,
					edges: tiered.edges,
					sourceNodes: connected.nodes,
					sourceEdges: edgeModel.edges,
					trackedIds,
					/* R14-C（P2-a）：只补两端都在可见集合里的合作边，绝不把无关追踪作者补回画布。 */
					requireEndpoints: true
				}),
				[tiered, connected, edgeModel, trackedIds]
			);
			/* 只保留与中心同一个连通分量：孤立小岛 / 无关的两节点簇不再混进默认视图。
			   R14-C（P2-b）：「显示全部」(unfoldAll) 只放开折叠上限，不再顺带放开连通裁剪 ——
			   只要用户显式用了「邻居层级」（hopActive），就仍按中心分量裁剪；否则双击进 1 跳视图后
			   中心之外的同核心节点会整片留下（#2）。关系模式本来就只有 48 篇论文。 */
			const hopScoped = appliedTiers.hopActive === true;
			const scoped = React.useMemo(
				() => (relationsMode === true || center === null || (unfoldAll === true && hopScoped !== true)
					? preserved
					: (() => {
						const byCenter = connectedSet(preserved.nodes, preserved.edges, center);
						/* 中心不在追踪核心（例如用户点了未追踪作者）时不能把画布剪空：保留核心，让用户自己切「显示全部」。 */
						return byCenter.nodes.length === 0 ? preserved : { ...preserved, nodes: byCenter.nodes, edges: byCenter.edges };
					})()),
				[relationsMode, unfoldAll, hopScoped, preserved, center]
			);
			const pruned = React.useMemo(
				() => pruneNeighborhood(scoped.nodes, scoped.edges, center, {
					/* C1-2：显式点过「显示全部」才放开折叠上限；任何收窄动作都会把 unfoldAll 复位。 */
					maxNodes: unfoldAll === true ? Math.max(MAX_FORCE_NODES, preserved.nodes.length) : MAX_FORCE_NODES,
					graph: state.graph
				}),
				[scoped, center, state.graph, unfoldAll]
			);
			/* R14-C（P2-d）：末端统一剪 0 度 —— 层级过滤、折叠上限（pruneNeighborhood）与补边逻辑都可能留下
			   度数 0 的孤儿。这里在最终 canvasNodes / canvasEdges 之前再剪一道；中心与当前选中节点仍豁免，
			   所以「双击一张 0 度论文」只会剩下它自己（并走既有空图提示），不会伪造任何边。 */
			const isolatedPruned = React.useMemo(() => {
				const result = pruneIsolatedNodes({ nodes: pruned.nodes, edges: pruned.edges, centerId: center, selectedId, enabled: true });
				/* 安全兜底：没有中心、也没选中节点、而过滤后恰好全是孤立点时，宁可原样显示 —— 画布不能凭空变空。 */
				if (result.nodes.length === 0) return { nodes: pruned.nodes, edges: pruned.edges, hidden: [], pruned: false };
				return result;
			}, [pruned, center, selectedId]);
			const tierCountsNow = React.useMemo(() => tierCounts(connected.nodes, strengths), [connected, strengths]);
			/* #C1-a：视图是否被收窄（层级 / 连通 / 邻居层级 / 追踪圈层）—— 只用于按钮文案与「显示全部」判定。 */
			const viewActive = relationsMode === true ? false : (tiered.active === true || filters.connectedOnly === true || appliedTiers.hopActive === true || focusCore === true);
			/* C1-2：按钮文案要诚实 —— 旧定义只看层级/连通/hop，于是「只看高亮期刊」「只看已追踪」「取消某类型」
			   时按钮仍自称「显示全部」，点它什么都不会变（这就是用户看到的"失效"之一）。
			   R14-C（P1-a）：分级闸门与 viewActive 解绑 —— 除关系模式外一律分级，否则默认追踪圈层里
			   透明度滑杆与「其他作者」分档永远不生效（#1 的根因）。 */
			const narrowSources = viewNarrowSources({ filters, appliedTiers, frozen, hideFaded });
			const narrowSourcesEffective = relationsMode === true ? [] : narrowSources;
			const viewNarrowed = viewActive === true || narrowSourcesEffective.length > 0;
			const graded = graphGradingModel({ relationsMode });
			/* #C3：选「邻居层级」局部查看时，论文 / 作者 / 机构各占画布一块。 */
			const partition = appliedTiers.hopActive === true;
			/* T11：关系模式不叠分区（48 篇论文共用一个画布，分区会浪费两栏）。 */
			const partitionShown = relationsMode === true ? false : partition;
			/* #C3：固定期间画布只认快照 —— 点节点不改变中心、可见集合与布局。
			   T11：关系模式临时不用快照（进入时已保存固定状态，退出恢复）。 */
			const frozenView = relationsMode === true ? null : (frozen === true && frozenSnapshot !== null ? frozenSnapshot : null);
			const canvasNodes = frozenView === null ? isolatedPruned.nodes : frozenView.nodes;
			const canvasEdges = frozenView === null ? isolatedPruned.edges : frozenView.edges;
			const canvasCenter = frozenView === null ? center : frozenView.center;
			const canvasStrengths = frozenView === null ? strengths : frozenView.strengths;
			/* 保存离开时的画布状态（viewMode / 当前位置集合 / 拖动节点坐标 / pan + 既有键）。 */
			const visibleNodeIdsForSave = React.useMemo(() => kbNormalizeVisibleNodeIds(canvasNodes.map((node) => node.id)), [canvasNodes]);
			const viewModeForSave = kbGraphViewModeModel({ hopActive: appliedTiers.hopActive === true, unfoldAll: unfoldAll === true, focusCore: focusCore !== false });
			React.useEffect(() => {
				if (viewRestored !== true) return;
				const graphFields = kbGraphViewPayload({
					viewMode: viewModeForSave,
					positions: viewport.positions,
					visibleNodeIds: visibleNodeIdsForSave,
					pan: viewport.pan
				});
				viewStateSave({
					centerId: centerId === null || centerId === undefined ? null : centerId,
					tierFilter: appliedTiers.levels.slice(),
					/* sg_edit.py 只收 0..4 的 hop；5 跳以上的真实值由 pins 哨兵携带。 */
					/* inactive 时不写 1（避免旧恢复逻辑把 hop=1 当激活），写视图契约默认值 2 且不写 #sgv:hop 哨兵。 */
					hop: appliedTiers.hopActive === true ? Math.min(appliedTiers.hop, 4) : 2,
					zoom: viewport.zoom,
					/* #K2：高度走真实键 graphHeight；pins 里只剩 hop 与视觉权重哨兵（老 #sgv:height 在这里被剥掉）。 */
					pins: encodeViewStatePins(viewport.pins, { hop: appliedTiers.hopActive === true ? appliedTiers.hop : null }).concat([encodeWeightToken(weights), encodeDisplayToken(display)]).concat(kbPanePinsForView(viewRestored === null || viewRestored === undefined ? null : viewRestored.pins)),
					graphHeight: resolvedHeight,
					/* #12：分栏比例也进 view.json（宿主 VIEW_KEYS 已含 splitRatio，0.2..0.85 由 sg_edit.py 校验）。 */
					splitRatio: clampSplitRatio(splitRatio),
					viewMode: graphFields.viewMode,
					positions: graphFields.positions,
					visibleNodeIds: graphFields.visibleNodeIds,
					pan: graphFields.pan
				});
			}, [viewRestored, viewStateSave, centerId, appliedTiers, viewport, splitRatio, resolvedHeight, weights, display, viewModeForSave, visibleNodeIdsForSave]);

			const breath = decideBreath({
				highlightCount: filtered.counts.highlightShown,
				reducedMotion
			});
			const selected = selectedId === null ? null : nodeIndex.get(selectedId) ?? null;
			const edgeRows = selected === null
				? []
				: incidentEdges(relationsMode === true ? relationGraph.edges : edges, selected.id).map((edge) => describeEdge(edge, nodeIndex, selected.id, view.levelThresholds));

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
				selectNode(back.id);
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
				selectNode(decision.selectId);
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
					selectNode(nodeId);
					setNotice("已固定：双击只改了选中节点，未切换中心与可见集合；点「已固定」解除后再双击进入 1 跳视图。");
					return;
				}
				const oneHopEntry = historyEntryModel({ from: center, to: nodeId, frozen: false });
				if (oneHopEntry.push === true) pushHistory(oneHopEntry.id);
				setCenterId(nodeId);
				selectNode(nodeId);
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
						selectNode(next);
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
					selectNode(next);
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
				setFocusCore(false);
				setTierPopupOpen(false);
				setNotice(plan.notice);
			};
			/* C1-2：任何收窄动作都撤掉"本次不折叠"的豁免（否则用户以为还在全量，其实折叠豁免一直生效）。 */
			const setFiltersNarrowing = (next) => {
				setUnfoldAll(false);
				setFilters(next);
			};
			/*
			 * T11：论文关系模式切换。进入时只保存视图语义（选中/中心/缩放/固定），
			 * 不写 view.json 的 filters；退出恢复，避免「专用模式」污染常驻视图状态。
			 */
			const toggleRelations = () => {
				if (relationsMode !== true) {
					const plan = relationModeEnterPlan({
						nodes,
						selectedId,
						centerId,
						zoom: viewport.zoom,
						frozen,
						frozenCenter,
						frozenSnapshot
					});
					setRelationsPrev(plan.saved);
					setRelationsZoomSeed(viewport.zoom);
					setRelationsMode(true);
					setSelectedId(plan.selectedId);
					setCenterId(plan.centerId);
					/* 固定状态临时关闭，否则点其他论文不会切换中心。 */
					setFrozen(false);
					setFrozenCenter(null);
					setFrozenSnapshot(null);
					setTierPopupOpen(false);
					setNotice("已进入论文关系模式：只显示论文节点与论文—论文关系（" + relationGraph.papers + " 篇 / " + relationGraph.edgeCount + " 条）；点「返回全部」恢复原视图。");
					return;
				}
				const plan = relationModeExitPlan(relationsPrev);
				setRelationsMode(false);
				setRelationsZoomSeed(plan.zoom);
				setSelectedId(plan.selectedId);
				setCenterId(plan.centerId);
				setFrozen(plan.frozen);
				setFrozenCenter(plan.frozenCenter);
				setFrozenSnapshot(plan.frozenSnapshot);
				setTierPopupOpen(false);
				setRelationsPrev(null);
				setNotice("已返回全部节点视图：恢复进入前的选中、中心与缩放。");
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
			const refreshModel = refresh.model;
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
				setProposalsView({ open: false, loading: false, data: null, error: null, scope: null });
				setProposalApply({ busy: null, results: {} });
			};
			/* 8s 超时兜底 —— fetch 卡住也一定会落到 error，不会永久「读取提案摘要中…」。 */
			const loadProposals = (scope) => {
				setProposalsView({ open: true, loading: true, data: null, error: null, scope });
				withTimeout(fetchProposals(scope, PROPOSALS_LIMIT), PROPOSALS_TIMEOUT_MS, "读取提案超时（8 秒），请重试")
					.then((data) => { setProposalsView({ open: true, loading: false, data, error: null, scope }); })
					.catch((error) => {
						const message = error && typeof error.message === "string" ? error.message : "读取提案失败";
						setProposalsView({ open: true, loading: false, data: null, error: { message }, scope });
					});
			};
			/* Q-G8：开着就收起；否则按当前作用域拉一次只读提案摘要（不写盘、不新增持久化键）。 */
			const openProposals = (scope) => {
				if (proposalsView.open === true) {
					closeProposals();
					return;
				}
				loadProposals(scope);
			};
			/* 逐行采纳 —— 只发 node，不直写 records；成功后刷新图与当前提案列表。 */
			const applyProposal = async (row) => {
				const nodeId = isPlainObject(row) ? asText(row.nodeId) : null;
				if (nodeId === null || proposalApply.busy !== null) return;
				setProposalApply((previous) => ({ busy: nodeId, results: Object.assign({}, previous.results, { [nodeId]: { ok: null, text: "采纳中…" } }) }));
				try {
					const body = await postApplyProposal(row);
					const result = proposalApplyResultModel(body);
					setProposalApply((previous) => ({ busy: null, results: Object.assign({}, previous.results, { [nodeId]: result }) }));
					setNotice(result.text);
					reload();
					loadProposals(proposalsView.scope);
				} catch (error) {
					const message = error !== null && error !== undefined && typeof error.message === "string" ? error.message : String(error);
					const result = { ok: false, adopted: [], skipped: [], unsupported: [], warnings: [], text: "采纳失败：" + message };
					setProposalApply((previous) => ({ busy: null, results: Object.assign({}, previous.results, { [nodeId]: result }) }));
					setNotice(result.text);
				}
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
				selectNode(target);
				if (known.length > 0) setCenterId(target);
				setNotice("已加入 " + String(list.length) + " 个节点（" + list.join("、") + "）：图数据已刷新"
					+ (known.length > 0
						? "，并已选中 " + target
						: "；这些节点要等 graph.json 重建后才出现在图上（已记下 id " + target + "）"));
			};
			/* C9：历史记录点击跳转 —— 已有该 id：选中 + 居中 + 切回图谱；快照没有：只刷新并如实提示，不假装成功。 */
			const jumpToNode = (nodeId) => {
				const plan = addHistoryJumpPlan({ nodes, nodeId });
				if (plan.kind === "none") return;
				setPanelTab("graph");
				if (plan.kind === "jump") {
					selectNode(plan.id);
					setCenterId(plan.id);
				} else {
					reload();
				}
				setNotice(plan.notice);
			};
			const panes = splitPanes(splitRatio);
			return h("div", { className: "sgg-root", "data-dsh-scholar-graph-view": "" },
				compact ? null : h("div", { className: "sgg-header" },
					h("div", null,
						h("div", { className: "sgg-titleRow" },
							h("h1", { className: "sgg-title" }, PANEL_LABEL)
						),
						h("p", { className: "sgg-subtitle" }, "Scholar Graph 视图：paper / author / institution 节点图、高亮期刊呼吸环与节点详情；写入一律走 CAS 路由（字段 / 正文 / 追踪 / 期刊 / 视图状态）。")
					),
					h("div", { className: "sgg-toolbar" },
						state.loadedAt === null ? null : h("span", { className: "sgg-subtitle" }, "读取于 " + state.loadedAt.replace("T", " ").slice(0, 19)),
						h(RightbarOpenAction),
						/* 阶段 P（P2）：面板右上角齿轮 —— 打开设置悬浮窗（图形复用 DSH 左下角设置图标的形制）。 */
						/* R14-A #4：顶栏那个独立「＋ 添加节点」按钮已删除（与子页签重复）；
						   唯一入口是下面「图谱 | ＋添加节点」子页签条，功能不变。 */
						h("button", {
							type: "button",
							className: "sgg-button",
							disabled: state.loading,
							onClick: () => { reload(); }
						}, state.loading ? "读取中…" : "刷新")
					)
				),
					/* 阶段 P（P3）：面板只留图谱 —— 原「图谱 | 设置」两个页签与设置页签内容已搬进齿轮悬浮窗。 */
					h("div", { className: "sgg-paneBody", "data-pane": activePane },
						/* C3-2 / R14-A #4：面板内的子页签条（图谱 | 添加节点）—— 删除顶栏重复按钮后，这里是唯一入口。 */
						h("div", { className: "sgg-paneTabs", role: "tablist" },
							h("button", {
								type: "button",
								className: "sgg-paneTab",
								role: "tab",
								"data-tab": "graph",
								"data-active": activePane === "graph" ? "1" : "0",
								"aria-selected": activePane === "graph" ? "true" : "false",
								onClick: () => { setPanelTab("graph"); }
							}, h(ScholarGraphIcon, { size: 13 }), "图谱"),
							h("button", {
								type: "button",
								className: "sgg-paneTab",
								role: "tab",
								"data-tab": "add",
								"data-active": activePane === "add" ? "1" : "0",
								"aria-selected": activePane === "add" ? "true" : "false",
								onClick: () => { setPanelTab("add"); }
							}, h("span", { className: "sgg-panePlus", "aria-hidden": "true" }, "＋"), "添加节点")
						),
						/* 两个页签只挂一个：画布在 display:none 下量不到尺寸，绝不能用 CSS 藏。 */
						activePane === "add" ? h(AddNodePane, { onAdded: onNodesAdded, onJumpToNode: jumpToNode }) : h(React.Fragment, null,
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
					}, refresh.summary),
					/* Q-G8：只读「查看提案」入口 —— 摘要 + 文件相对路径，点条目不自造查看器。 */
					h("button", {
						type: "button",
						className: "sgg-button",
						"data-role": "view-proposals",
						"aria-pressed": proposalsView.open === true ? "true" : "false",
						title: "只读：查看最近提案摘要（GET /api/scholar-graph/proposals）。" + proposalsNote(null),
						onClick: () => { openProposals(refreshScope); }
					}, proposalsView.open === true ? "收起提案" : "查看提案"),
					proposalsView.open === true ? h(ProposalsPanel, { view: proposalsView, apply: proposalApply, onApply: applyProposal, onClose: closeProposals }) : null,
					/* 阶段 P（P8）：把被淡化（alpha < 1）的节点 / 边一键切到 0；再点恢复滑杆设定值。 */
					h("button", {
						type: "button",
						className: "sgg-button",
						"data-role": "hide-faded",
						"data-on": hideFaded ? "1" : "0",
						"aria-pressed": hideFaded ? "true" : "false",
						title: hideFaded
							? "当前：低于透明度阈值的节点 / 边已切到 0（完全不可点击，命中判定与视觉一致）；点一下恢复滑块设定值"
							: "把低于透明度阈值的节点 / 边切到 0（完全不可见、不可点击）；再点一下恢复滑块设定值",
						onClick: () => { setHideFaded((previous) => previous !== true); }
					}, hideFaded ? "恢复淡化元素" : "隐藏淡化元素"),
					h("span", { className: "sgg-subtitle" }, centerNode === null
						? "当前中心：无"
						: "当前中心：" + (TYPE_LABEL[centerNode.type] ?? centerNode.type) + " · " + centerNode.label + "（单击任一节点可切换）")
					/* Q-E1 ②：剪完为 0 时保底只显示中心，并明确告诉用户下一步怎么放宽。 */,
					tiered.counts && tiered.counts.empty === true ? h("span", { className: "sgg-subtitle sgg-tierEmptyHint", "data-role": "tier-empty-hint" }, "当前筛选下没有可显示的邻居：试试放宽等级、把「邻居层级」调大或设为「不限（全部）」，或关闭过滤。") : null
				),
				relationsMode === true
					? h(RelationsModeBar, {
						model: relationBarModel,
						onToggle: toggleRelations,
						onBack: toggleRelations
					})
					: h(Filters, {
						filters,
						counts: {
							...focused.counts,
							/* R14-C（P2-d）：计数按「真正画到画布上的集合」报，末端剪枝后不再虚高。 */
							nodes: { ...focused.counts.nodes, shown: isolatedPruned.nodes.length },
							edges: { ...focused.counts.edges, shown: isolatedPruned.edges.length }
						},
						setFilters: setFiltersNarrowing,
						centerId: center,
						edgeCounts: { shown: isolatedPruned.edges.length, total: edges.length, hidden: edgeModel.hidden },
						onOpenTiers: () => { setDraftTiers(appliedTiers); setTierPopupOpen(true); },
						onShowAll: showAll,
						onToggleRelations: toggleRelations,
						focusCore,
						onToggleFocus: () => { setUnfoldAll(false); setFocusCore((value) => value !== true); setNotice(null); },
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
						refresh,
						onViewProposals: openProposals,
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
					viewStateLoaded: viewState.loaded === true && viewRestored === true,
					render: () => h("div", { className: "sgg-graphColumn" },
						h("div", { className: "sgg-graphWrap", style: { "--sgg-graph-h": resolvedHeight + "px" } },
						/* #12：左栏画布 / 右栏详情的宽度由拖拽分隔条控制（比例持久化），高度由同一行拉伸绑定。 */
						h("div", { className: "sgg-canvasPane", style: { flexGrow: panes.canvas } },
							h(GraphCanvas, {
								/* T11：切换模式时用 key 重挂画布，initialZoom 才能恢复进入前的比例。 */
								key: relationsMode === true ? "relations" : "all",
								/* #C3：固定期间换成冻结快照（点节点只改选中，图不重排）。 */
								nodes: canvasNodes,
								edges: canvasEdges,
								relationsMode,
								breath,
								selectedId,
								onSelect: selectNode,
								onCenter: pickCenter,
								/* #5：双击 = 设为中心 + 进入 1 跳视图（长按 1 秒仍是层级卡片）。
								   T11：关系模式不进入 hop 视图，双击退化为普通选中/居中。 */
								onEnterOneHop: relationsMode === true ? null : enterOneHop,
								onOpenTierCard: relationsMode === true ? null : openTierCard,
								view,
								centerId: canvasCenter,
								strengths: canvasStrengths,
									/* #C1-a：视觉权重与「是否分级」；#C3：分区布局与固定态；P：七项显示设置 + 「隐藏淡化」。 */
									weights,
									display,
									hideFaded,
								graded,
								partition: partitionShown,
								/* T11：关系模式不冻结（进入时已保存固定状态，退出恢复）；固定按钮也不显示。 */
								frozen: relationsMode === true ? false : frozen,
								onToggleFreeze: relationsMode === true ? null : toggleFreeze,
								trackedIds,
								newBadgeIds,
								newBadgeDays,
								tiers: appliedTiers,
								tierCounts: tierCountsNow,
								onToggleTier: (level) => {
									const has = appliedTiers.levels.includes(level);
									const levels = has ? appliedTiers.levels.filter((entry) => entry !== level) : appliedTiers.levels.concat(level);
									setAppliedTiers({ ...appliedTiers, levels });
								},
								folded: pruned.folded,
								/* T11：切模式时画布重挂；进入用当前 zoom，退出用进入前保存的 zoom。 */
								initialZoom: relationsZoomSeed === null ? restoredZoom : relationsZoomSeed,
								initialPins: restoredPins,
								/* 拖动节点坐标 + 画布平移随视图状态恢复。 */
								initialPositions: restoredPositions,
								initialPan: restoredPan,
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
								newBadge: selected !== null && newBadgeIds.has(selected.id),
								onDismissNewBadge: dismissNewBadge,
								onSaved: () => { reload(); setTrackingReload((count) => count + 1); },
								openResource: pageProps.openResource,
								sessionId: pageProps.sessionId,
								refresh,
								onViewProposals: openProposals
							})
						)
						),
						/* #8：竖向拖拽柄 —— 拖高画布与右侧信息栏（同一 --sgg-graph-h，两栏恒等高）。 */
						h(HeightHandle, { height: resolvedHeight, maxHeight: heightCap, viewportHeight: viewportH, onResize: setGraphHeight })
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

		/* ---- 阶段 C3-1：右栏承载整张「追踪节点图」（与主面板同一份数据源 / 视图状态） ---- */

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
			/* R15-A（审计 §1.4 D）：执行走 kbPdfOpenDispatch，三处错误文案同源；仅地址、无元数据时不强行 Agentero。 */
			const dispatched = kbPdfOpenDispatch({ action: "sidebar", absPath, label: fileTitleOfPath(absPath) }, kbAgenteroServices());
			if (dispatched.opened === true) return { ok: true, message: null, seed: { type: PDF_TAB_TYPE, path: absPath, title: fileTitleOfPath(absPath) } };
			return { ok: false, message: typeof dispatched.message === "string" && dispatched.message.length > 0 ? dispatched.message : BETTER_SIDEBAR_MISSING_HINT, seed: null };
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
					/* 外层入口是「知识库」，图标必须是左侧栏入口同一份摊开书本（KnowledgeBaseIcon）；
					 * 「追踪节点图」的图图标只留给内部图页签。 */
					icon: (size) => h(KnowledgeBaseIcon, { size }),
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
		 *     （$DSH_HOME/storages/knowledge-base/config.json），不是 localStorage。
		 *   - 知识库本体只由宿主路由读写（/api/scholar-graph/kb-*）：写动作只有
		 *     两条，都转交已经拥有 CAS+锁+审计的脚本（accept_review.py /
		 *     build_index.py），前端从不直接改 Markdown。
		 * ====================================================================== */

		const KB_ID = "kb";
		const KB_LABEL = "知识库";
		const KB_ORDER = 30;
		const KB_PACKAGE = "dsh-knowledge-base-plugin";
		const KB_ACTIONS_ID = "knowledge-base-actions";
		const KB_ACTIONS_ORDER = 50;
		const KB_ACTION_SLOTS = Object.freeze(["sidebar.panellist.actions", "sidebar.right.tab.guide.actions"]);
		const KB_VIEW_ID = "dsh-knowledge-base-plugin/view";
		const KB_VIEW_ORDER = 40;
		const KB_PREF_KEY = "dsh-kb.view.v1";
		const KB_COMPARE_DEFAULT_LINES = 400;
		/* 阶段 C1（第二轮）：三个入口位置与输入框开关。真源仍是宿主 config.json，
		   这里的 localStorage 只是首屏 bootstrap（config 到达后以宿主值为准）。 */
		const KB_ENTRY_CACHE_KEY = "dsh-kb.entries.v1";
		const KB_ENTRY_DEFAULTS = Object.freeze({ sidebar: true, topbar: true, rightbar: false });
		const KB_ENTRY_ROWS = Object.freeze([
			Object.freeze({ key: "sidebar", label: "左侧栏", hint: "左侧栏一行「知识库」" }),
			Object.freeze({ key: "topbar", label: "会话顶栏", hint: "会话顶部「知识库」页签" }),
			Object.freeze({ key: "rightbar", label: "右侧栏", hint: "右侧栏 tab「知识库」；服务缺席时不会出现" })
		]);
		const KB_REVIEW_QUEUE_PREFIX = "_meta/review_queue/";
		const KB_VERDICT_LABELS = Object.freeze({
			accept: "已接受",
			accept_with_edit: "已接受（已改）",
			reject: "已拒绝",
			pending: "待裁决",
			error: "错误"
		});
		const KB_SETTINGS_SECTIONS = Object.freeze([
			Object.freeze({ id: "general", label: "常规" }),
			Object.freeze({ id: "sources", label: "文献源" }),
			Object.freeze({ id: "display", label: "显示" }),
			Object.freeze({ id: "diagnostics", label: "体检" })
		]);

		/** 页签清单。id 同时是设置卡里的开关键，改名会让已保存的设置失效。
		   第二轮 issue 10：体检不再是页签，内容整体搬进设置面板（见 KbSettingsPanel）。 */
		const KB_TABS = Object.freeze([
			Object.freeze({ id: "overview", label: "概览" }),
			Object.freeze({ id: "inbox", label: "入库管理" }),
			Object.freeze({ id: "review", label: "审阅队列" }),
			Object.freeze({ id: "literature", label: "文献库" }),
			Object.freeze({ id: "sources", label: "文献源" }),
			Object.freeze({ id: "compare", label: "原文对照" }),
			Object.freeze({ id: "graph", label: PANEL_LABEL })
		]);
		/** 第二轮 C4：宿主 tabOrder 的旧默认（含已移除的 diagnostics）——见到它就回落到客户端顺序。 */
		const KB_LEGACY_TAB_ORDER = Object.freeze(["overview", "review", "literature", "compare", "inbox", "diagnostics", "graph"]);
		const KB_TAB_BY_ID = new Map(KB_TABS.map((tab) => [tab.id, tab]));

		/* ======================================================================
		 * R15-C1：文献源（Zotero / Mendeley / EndNote）。
		 * 客户端只与宿主 /kb-sources 通信；第三方请求、凭据存储与 redaction 全在宿主。
		 * 设置页里的 secret 只在 React state 中短暂存在，不写 settings、不写 localStorage。
		 * ====================================================================== */
		const KB_SOURCES_PATH = "/kb-sources";
		const KB_SOURCE_IMPORT_ACCEPT = ".ris,.xml";
		const KB_SOURCE_PROVIDERS = Object.freeze([
			Object.freeze({ id: "zotero", label: "Zotero", auth: "api-key", hint: "只读 API key（zotero.org/settings/keys）" }),
			Object.freeze({ id: "mendeley", label: "Mendeley", auth: "oauth", hint: "OAuth client_id / client_secret / redirect_uri" }),
			Object.freeze({ id: "endnote", label: "EndNote", auth: "file", hint: "导入 RIS 或 XML 文件（无需在线授权）" })
		]);

		/** /kb-sources 的响应可能把数据放在 data 下，也可能直接平铺；统一成 data 对象。 */
		function kbSourcesDocument(body) {
			const root = isPlainObject(body) ? body : {};
			return isPlainObject(root.data) ? root.data : root;
		}

		function kbSourceList(doc) {
			const raw = isPlainObject(doc) ? doc.sources : null;
			if (Array.isArray(raw)) return raw;
			if (isPlainObject(raw)) return Object.entries(raw).map(([id, entry]) => Object.assign({ id }, isPlainObject(entry) ? entry : {}));
			return [];
		}

		/** 来源卡片：三家固定顺序；宿主缺省时显示「未配置」，绝不猜已连接。 */
		function kbSourceCards(body) {
			const doc = kbSourcesDocument(body);
			const list = kbSourceList(doc);
			const byId = new Map();
			for (const entry of list) {
				if (!isPlainObject(entry)) continue;
				const id = asText(entry.id) ?? asText(entry.kind) ?? asText(entry.source);
				if (id !== null) byId.set(id, entry);
			}
			return KB_SOURCE_PROVIDERS.map((provider) => {
				const raw = byId.get(provider.id) ?? {};
				const fields = isPlainObject(raw.fields) ? raw.fields : {};
				const secrets = isPlainObject(raw.secrets) ? raw.secrets : {};
				const secretConfigured = Object.values(secrets).some((entry) => isPlainObject(entry) && entry.configured === true);
				const configured = raw.configured === true || raw.connected === true || secretConfigured || fields.configured === true;
				const tokenReady = provider.id === "mendeley"
					? (isPlainObject(secrets.accessToken) && secrets.accessToken.configured === true)
					: (provider.id === "zotero" ? (isPlainObject(secrets.apiKey) && secrets.apiKey.configured === true) : configured);
				const connected = raw.connected === true || raw.status === "connected" || tokenReady;
				const error = asText(raw.error) ?? asText(raw.lastError) ?? asText(raw.last_error);
				return {
					id: provider.id,
					label: provider.label,
					auth: provider.auth,
					hint: provider.hint,
					configured,
					connected,
					status: asText(raw.status) ?? (connected ? "connected" : (configured ? "configured" : "disconnected")),
					/* Mendeley 写回开关（仅显式 true 才允许推送；不猜默认）。 */
					/* Mendeley 写回开关 —— 顶层 t29 writeEnabled 优先（显式 false 覆盖），缺失时 fields.writeEnabled 兜底；Zotero/EndNote 永不启用。 */
					writeEnabled: provider.id === "mendeley" && (typeof raw.writeEnabled === "boolean" ? raw.writeEnabled === true : (typeof raw.write_enabled === "boolean" ? raw.write_enabled === true : (fields.writeEnabled === true || fields.write_enabled === true))),
					libraryName: asText(raw.libraryName) ?? asText(raw.library_name) ?? asText(fields.libraryName) ?? asText(fields.libraryId) ?? asText(fields.userId),
					lastSync: asText(raw.lastSync) ?? asText(raw.last_sync) ?? asText(raw.lastSyncAt) ?? asText(raw.last_sync_at),
					error,
					collections: Array.isArray(raw.collections) ? raw.collections : [],
					logs: Array.isArray(raw.logs) ? raw.logs : (Array.isArray(raw.recentLogs) ? raw.recentLogs : [])
				};
			});
		}

		/** 集合 / 文件夹树扁平化（缩进由 depth 表示）。
		 *  优先使用宿主返回的 tree（children 嵌套）；否则从平铺列表按
		 *  parentId / parentCollection / parent_id + children 构建，孤儿与环当根，不丢子层级。 */
		function kbSourceCollectionRows(source) {
			const src = isPlainObject(source) ? source : {};
			const treeList = Array.isArray(src.tree) ? src.tree : [];
			const flatList = Array.isArray(src.collections) ? src.collections : (Array.isArray(src.folders) ? src.folders : []);
			const pickId = (entry) => asText(entry.key) ?? asText(entry.id) ?? asText(entry.name);
			const pickName = (entry, id) => asText(entry.name) ?? asText(entry.title) ?? id;
			const pickCount = (entry) => asNumber(entry.count) ?? asNumber(entry.numItems) ?? null;
			const pickParent = (entry) => {
				if (!isPlainObject(entry)) return null;
				const raw = entry.parentId !== undefined ? entry.parentId
					: (entry.parentCollection !== undefined ? entry.parentCollection : entry.parent_id);
				if (typeof raw !== "string") return null;
				const trimmed = raw.trim();
				return trimmed.length > 0 ? trimmed : null;
			};
			if (treeList.length > 0) {
				const rows = [];
				const seen = new Set();
				const walkTree = (list, depth, parentId) => {
					for (const entry of Array.isArray(list) ? list : []) {
						if (!isPlainObject(entry)) continue;
						const id = pickId(entry);
						if (id === null || seen.has(id)) continue;
						seen.add(id);
						const children = Array.isArray(entry.children) ? entry.children : [];
						const childIds = children.map((child) => isPlainObject(child) ? pickId(child) : null).filter((value) => value !== null);
						rows.push({
							id,
							name: pickName(entry, id),
							count: pickCount(entry),
							depth,
							parentId: pickParent(entry) ?? parentId,
							childIds,
							hasChildren: children.length > 0,
							path: Array.isArray(entry.pathNames) ? entry.pathNames : (Array.isArray(entry.path) ? entry.path : null)
						});
						walkTree(children, depth + 1, id);
					}
				};
				walkTree(treeList, 0, null);
				return rows;
			}
			const nodes = new Map();
			const order = [];
			const added = new Set();
			const add = (entry, structuralParent) => {
				if (!isPlainObject(entry)) return null;
				const id = pickId(entry);
				if (id === null) return null;
				if (added.has(id)) return id;
				added.add(id);
				if (!nodes.has(id)) {
					nodes.set(id, {
						id,
						name: pickName(entry, id),
						count: pickCount(entry),
						parentRaw: pickParent(entry),
						parentStructural: structuralParent,
						path: Array.isArray(entry.pathNames) ? entry.pathNames : (Array.isArray(entry.path) ? entry.path : null)
					});
					order.push(id);
				}
				for (const child of Array.isArray(entry.children) ? entry.children : []) add(child, id);
				return id;
			};
			for (const entry of flatList) add(entry, null);
			const parentOf = new Map();
			for (const id of order) {
				const node = nodes.get(id);
				let parent = null;
				if (node.parentStructural !== null && node.parentStructural !== id && nodes.has(node.parentStructural)) parent = node.parentStructural;
				else if (node.parentRaw !== null && node.parentRaw !== id && nodes.has(node.parentRaw)) parent = node.parentRaw;
				if (parent !== null) {
					const seen = new Set([id]);
					let cursor = parent;
					while (cursor !== null) {
						if (seen.has(cursor)) { parent = null; break; }
						seen.add(cursor);
						const up = nodes.get(cursor);
						if (up === undefined) break;
						cursor = up.parentStructural !== null && nodes.has(up.parentStructural) ? up.parentStructural : null;
						if (cursor === null) {
							const raw = up.parentRaw;
							if (raw !== null && raw !== up.id && nodes.has(raw)) cursor = raw;
						}
					}
					/* 用 effective parent 再验一次环（混合 parentRaw 链）。 */
					if (parent !== null) {
						const guard = new Set([id]);
						let p = parent;
						while (p !== null) {
							if (guard.has(p)) { parent = null; break; }
							guard.add(p);
							const up = nodes.get(p);
							if (up === undefined) break;
							p = (up.parentStructural !== null && up.parentStructural !== p && nodes.has(up.parentStructural)) ? up.parentStructural
								: ((up.parentRaw !== null && up.parentRaw !== up.id && nodes.has(up.parentRaw)) ? up.parentRaw : null);
						}
					}
				}
				parentOf.set(id, parent);
			}
			const childrenByParent = new Map();
			for (const id of order) {
				const parent = parentOf.get(id);
				if (parent === null) continue;
				if (!childrenByParent.has(parent)) childrenByParent.set(parent, []);
				childrenByParent.get(parent).push(id);
			}
			const rows = [];
			const walked = new Set();
			const walk = (id, depth, parentId) => {
				if (walked.has(id)) return;
				walked.add(id);
				const node = nodes.get(id);
				const kids = childrenByParent.get(id) || [];
				rows.push({
					id,
					name: node.name,
					count: node.count,
					depth,
					parentId,
					childIds: kids.slice(),
					hasChildren: kids.length > 0,
					path: node.path
				});
				for (const kid of kids) walk(kid, depth + 1, id);
			};
			for (const id of order) {
				if (parentOf.get(id) === null) walk(id, 0, null);
			}
			for (const id of order) if (!walked.has(id)) walk(id, 0, null);
			return rows;
		}
		
		/** 集合树展开 / 收起：被收起的节点只隐藏其后代，自身保留。 */
		function kbSourceVisibleCollectionRows(rows, collapsedIds) {
			const list = Array.isArray(rows) ? rows : [];
			const collapsed = new Set(Array.isArray(collapsedIds) ? collapsedIds : (collapsedIds instanceof Set ? Array.from(collapsedIds) : []));
			if (collapsed.size === 0) return list.slice();
			const byId = new Map();
			for (const row of list) if (isPlainObject(row) && typeof row.id === "string") byId.set(row.id, row);
			return list.filter((row) => {
				if (!isPlainObject(row)) return false;
				let parent = typeof row.parentId === "string" ? row.parentId : null;
				const seen = new Set([row.id]);
				while (parent !== null && !seen.has(parent)) {
					if (collapsed.has(parent)) return false;
					const up = byId.get(parent);
					if (up === undefined) break;
					seen.add(parent);
					parent = typeof up.parentId === "string" ? up.parentId : null;
				}
				return true;
			});
		}
		
		/* 切到文献源页签的自动同步兜底（最多 6 次、每次超时 10 秒）。 */
		const KB_SOURCE_AUTO_SYNC_MAX_ATTEMPTS = 6;
		const KB_SOURCE_AUTO_SYNC_TIMEOUT_MS = 10000;
		const KB_SOURCE_AUTO_SYNC_RETRY_DELAY_MS = 1000;
		
		function kbSourceAutoSyncText(state) {
			const value = isPlainObject(state) ? state : null;
			if (value === null) return "";
			const attempt = asNumber(value.attempt) ?? 0;
			const maxAttempts = asNumber(value.maxAttempts) ?? KB_SOURCE_AUTO_SYNC_MAX_ATTEMPTS;
			const timeoutMs = asNumber(value.timeoutMs) ?? KB_SOURCE_AUTO_SYNC_TIMEOUT_MS;
			const timeoutSec = timeoutMs % 1000 === 0 ? String(timeoutMs / 1000) : String(Math.round(timeoutMs / 100) / 10);
			const error = asText(value.error) ?? "未知错误";
			if (value.phase === "attempt") return "自动同步中：第 " + String(attempt) + "/" + String(maxAttempts) + " 次尝试（单次超时 " + timeoutSec + " 秒）…";
			if (value.phase === "retry") return "自动同步第 " + String(attempt) + "/" + String(maxAttempts) + " 次失败（" + error + "），准备重试…";
			if (value.phase === "ok") return "自动同步完成（第 " + String(attempt) + " 次尝试成功）";
			if (value.phase === "failed") return "自动同步失败（已尝试 " + String(maxAttempts) + " 次，每次超时 " + timeoutSec + " 秒）：" + error;
			if (value.phase === "skipped") return "未自动同步：" + (asText(value.message) ?? "当前来源未配置或无需同步。");
			return asText(value.message) ?? "";
		}
		
		/** 顺序重试执行器：每次尝试独立 10 秒超时（AbortController 可取消），全部失败才返回 ok:false。 */
		function kbSourceAutoSync(options) {
			const opts = isPlainObject(options) ? options : {};
			const maxAttempts = Math.max(1, Math.trunc(asNumber(opts.maxAttempts) ?? KB_SOURCE_AUTO_SYNC_MAX_ATTEMPTS));
			const timeoutMs = Math.max(1, Math.trunc(asNumber(opts.timeoutMs) ?? KB_SOURCE_AUTO_SYNC_TIMEOUT_MS));
			const retryDelayMs = Math.max(0, Math.trunc(asNumber(opts.retryDelayMs) ?? KB_SOURCE_AUTO_SYNC_RETRY_DELAY_MS));
			const run = typeof opts.run === "function" ? opts.run : null;
			const onStatus = typeof opts.onStatus === "function" ? opts.onStatus : () => {};
			const isCancelled = typeof opts.isCancelled === "function" ? opts.isCancelled : () => false;
			const sleep = typeof opts.sleep === "function" ? opts.sleep : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
			return (async () => {
				if (run === null) return { ok: false, attempts: 0, error: "缺少同步执行函数" };
				let lastError = "未知错误";
				for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
					if (isCancelled()) return { ok: false, cancelled: true, attempts: attempt - 1, error: "已取消" };
					onStatus({ phase: "attempt", attempt, maxAttempts, timeoutMs });
					const controller = typeof AbortController === "function" ? new AbortController() : null;
					if (controller !== null && typeof opts.onController === "function") opts.onController(controller);
					let timer = null;
					const timeoutPromise = new Promise((resolve, reject) => {
						timer = setTimeout(() => {
							if (controller !== null && typeof controller.abort === "function") controller.abort();
							const seconds = timeoutMs % 1000 === 0 ? String(timeoutMs / 1000) : String(Math.round(timeoutMs / 100) / 10);
							reject(new Error("第 " + String(attempt) + " 次自动同步超时（" + seconds + " 秒）"));
						}, timeoutMs);
					});
					try {
						const result = await Promise.race([
							Promise.resolve().then(() => run({ attempt, maxAttempts, timeoutMs, signal: controller === null ? undefined : controller.signal })),
							timeoutPromise
						]);
						if (isCancelled()) return { ok: false, cancelled: true, attempts: attempt - 1, error: "已取消" };
						onStatus({ phase: "ok", attempt, maxAttempts, timeoutMs, result });
						return { ok: true, attempts: attempt, result };
					} catch (error) {
						lastError = error !== null && error !== undefined && typeof error.message === "string" && error.message.length > 0 ? error.message : String(error);
						if (isCancelled()) return { ok: false, cancelled: true, attempts: attempt - 1, error: "已取消" };
						if (attempt >= maxAttempts) {
							onStatus({ phase: "failed", attempt, maxAttempts, timeoutMs, error: lastError });
							return { ok: false, attempts: attempt, error: lastError };
						}
						onStatus({ phase: "retry", attempt, maxAttempts, timeoutMs, error: lastError });
						if (retryDelayMs > 0) await sleep(retryDelayMs);
					} finally {
						if (timer !== null) clearTimeout(timer);
					}
				}
				return { ok: false, attempts: maxAttempts, error: lastError };
			})();
		}

		function kbSourcePreviewRows(body) {
			const doc = kbSourcesDocument(body);
			const list = Array.isArray(doc.items) ? doc.items
				: (Array.isArray(doc.documents) ? doc.documents
					: (Array.isArray(doc.rows) ? doc.rows
						: (Array.isArray(doc.entries) ? doc.entries : [])));
			return list.filter((entry) => isPlainObject(entry)).map((entry, index) => ({
				key: asText(entry.key) ?? asText(entry.id) ?? ("row-" + index),
				title: asText(entry.title) ?? asText(entry.name) ?? "（无标题）",
				year: asText(entry.year) ?? asText(entry.date) ?? null,
				journal: asText(entry.journal) ?? asText(entry.publicationTitle) ?? asText(entry.publication) ?? asText(entry.source) ?? null,
				doi: asText(entry.doi) ?? (isPlainObject(entry.identifiers) ? asText(entry.identifiers.doi) : null),
				hasPdf: entry.hasPdf === true || entry.has_pdf === true || entry.fileAttached === true || entry.file_attached === true,
				ingested: entry.ingested === true || entry.inLibrary === true || entry.in_library === true || (isPlainObject(entry.match) && entry.match.status === "existing"),
				match: isPlainObject(entry.match) ? (asText(entry.match.status) ?? "unknown") : null,
				paperId: isPlainObject(entry.match) ? (asText(entry.match.paperId) ?? null) : (asText(entry.paperId) ?? null)
			}));
		}

		function kbSourceLogRows(source) {
			const list = isPlainObject(source) ? source.logs : [];
			return (Array.isArray(list) ? list : []).map((entry, index) => {
				if (typeof entry === "string") return { key: "log-" + index, at: null, text: entry };
				if (!isPlainObject(entry)) return { key: "log-" + index, at: null, text: String(entry) };
				return {
					key: "log-" + index,
					at: asText(entry.at) ?? asText(entry.time) ?? asText(entry.timestamp),
					text: asText(entry.message) ?? asText(entry.text) ?? asText(entry.status) ?? JSON.stringify(entry)
				};
			});
		}

		/** 连接凭据：只发往 /kb-sources/connect；空字段不覆盖宿主已有值。 */
		function kbSourcesConnectPayload(provider, form) {
			const id = asText(provider);
			const fields = isPlainObject(form) ? form : {};
			const payload = { source: id };
			const add = (key) => { const value = asText(fields[key]); if (value !== null && value.length > 0) payload[key] = value; };
			if (id === "zotero") { add("apiKey"); add("userId"); }
			else if (id === "mendeley") { add("clientId"); add("clientSecret"); add("redirectUri"); }
			else if (id === "endnote") payload.enabled = true;
			return payload;
		}

		function kbSourcesImportPayload(format, filename, content) {
			return {
				source: "endnote",
				format: format === "xml" ? "xml" : "ris",
				filename: asText(filename) ?? "endnote-import",
				text: typeof content === "string" ? content : ""
			};
		}

		/** 多选导入请求：选中条目合成一条 items；每个集合单独一条 collection（宿主一次只接一个集合）。
		 *  options.recursive === true 时给集合请求带 recursive:true（导入整棵子文件夹树）。 */
		function kbSourceImportRequests(source, itemKeys, collectionIds, includePdf, options) {
			const id = asText(source) ?? "";
			const opts = isPlainObject(options) ? options : {};
			const items = [...new Set((Array.isArray(itemKeys) ? itemKeys : []).filter((key) => typeof key === "string" && key.length > 0))];
			const collections = [...new Set((Array.isArray(collectionIds) ? collectionIds : []).filter((key) => typeof key === "string" && key.length > 0))];
			const requests = [];
			const pdf = includePdf === true;
			const inboxDir = opts.inboxDir === undefined || opts.inboxDir === null ? null : asText(opts.inboxDir);
			if (items.length > 0) requests.push({ items, pdf });
			for (const collection of collections) {
				const body = { collection, pdf };
				if (opts.recursive === true) body.recursive = true;
				requests.push(body);
			}
			return requests.map((body) => {
				const payload = Object.assign({ source: id }, body);
				if (inboxDir !== null && inboxDir.length > 0) payload.inboxDir = inboxDir;
				return payload;
			});
		}

		/** 推送到 Mendeley 的载荷：只给 DOI/标题/年份，不让客户端持有任何凭据。 */
		function kbSourcePushPayload(rows, tags) {
			const items = (Array.isArray(rows) ? rows : []).filter((row) => isPlainObject(row)).map((row) => {
				const item = {};
				const doi = asText(row.doi);
				const title = asText(row.title);
				const year = asNumber(row.year);
				const paper = asText(row.paperId);
				if (paper !== null) item.paper = paper;
				if (doi !== null) item.doi = doi;
				if (title !== null) item.title = title;
				if (year !== null) item.year = year;
				return item;
			}).filter((item) => item.paper !== undefined || item.doi !== undefined || item.title !== undefined);
			const output = { items };
			if (Array.isArray(tags) && tags.length > 0) output.tags = tags.filter((tag) => typeof tag === "string" && tag.length > 0);
			return output;
		}

		function kbSourceImportResult(body) {
			const doc = kbSourcesDocument(body);
			const batch = isPlainObject(doc.batch) ? doc.batch : null;
			const blockedModel = kbSourceDuplicateBlockedModel(doc);
			const docCounts = isPlainObject(doc.counts) ? doc.counts : {};
			const countsByKey = batch !== null && isPlainObject(batch.counts) ? batch.counts : {};
			const readCount = (key) => {
				const fromBatch = asNumber(countsByKey[key]);
				if (fromBatch !== null) return fromBatch;
				const fromDoc = asNumber(docCounts[key]);
				return fromDoc === null ? 0 : fromDoc;
			};
			const blockedRaw = asNumber(docCounts.blocked);
			const blockedCount = blockedRaw === null ? blockedModel.items.length : Math.max(0, Math.floor(blockedRaw));
			/* batch=null（全部重复/歧义拦截）时也必须给出安全 counts，渲染层不再读到 null。 */
			const counts = { new: readCount("new"), existing: readCount("existing"), ambiguous: readCount("ambiguous"), blocked: blockedCount };
			return {
				imported: asNumber(doc.imported) ?? 0,
				downloaded: asNumber(doc.downloaded) ?? 0,
				failures: Array.isArray(doc.failures) ? doc.failures.filter((entry) => isPlainObject(entry)) : [],
				batch,
				batches: batch === null ? [] : [batch],
				counts,
				errors: Array.isArray(doc.errors) ? doc.errors.filter((entry) => isPlainObject(entry)) : [],
				note: asText(doc.note) ?? null,
				inboxDir: asText(doc.inboxDir) ?? null,
				blocked: blockedModel.items,
				blockedModel
			};
		}

		/** 导入结果渲染视图：任何 counts/batches/errors 缺失都安全降级（batch:null 全拦截不崩）。 */
		function kbSourceImportResultView(data) {
			const source = isPlainObject(data) ? data : {};
			const counts = isPlainObject(source.counts) ? source.counts : {};
			const imported = asNumber(source.imported) ?? 0;
			const downloaded = asNumber(source.downloaded) ?? 0;
			const blocked = Math.max(0, Math.floor(asNumber(counts.blocked) ?? (Array.isArray(source.blocked) ? source.blocked.length : 0)));
			const ambiguous = Math.max(0, Math.floor(asNumber(counts.ambiguous) ?? 0));
			const fresh = Math.max(0, Math.floor(asNumber(counts.new) ?? 0));
			const existing = Math.max(0, Math.floor(asNumber(counts.existing) ?? 0));
			const failures = Array.isArray(source.failures) ? source.failures.filter((entry) => isPlainObject(entry)) : [];
			const batches = Array.isArray(source.batches) ? source.batches.filter((entry) => isPlainObject(entry)) : (isPlainObject(source.batch) ? [source.batch] : []);
			const errors = Array.isArray(source.errors) ? source.errors.filter((entry) => isPlainObject(entry)) : [];
			const allBlocked = imported <= 0 && batches.length === 0 && (blocked > 0 || ambiguous > 0);
			const meta = allBlocked
				? "本次未导入：拦截 " + String(blocked) + " 条 · 歧义 " + String(ambiguous) + "（未加入预览队列，未下载 PDF）"
				: "已加入预览队列 " + String(imported) + " 条 · 新 " + String(fresh) + " · 已入库 " + String(existing) + " · 歧义 " + String(ambiguous) + (blocked > 0 ? " · 拦截 " + String(blocked) : "") + (downloaded > 0 ? " · 已获取 PDF " + String(downloaded) : "");
			return { imported, downloaded, counts: { new: fresh, existing, ambiguous, blocked }, failures, batches, errors, allBlocked, meta, note: asText(source.note) ?? null, inboxDir: asText(source.inboxDir) ?? null };
		}

		function kbSourceAuditRows(body) {
			const doc = kbSourcesDocument(body);
			const entries = Array.isArray(doc.entries) ? doc.entries : [];
			return entries.filter((entry) => isPlainObject(entry)).map((entry, index) => {
				const counts = isPlainObject(entry.counts) ? entry.counts : {};
				const pieces = ["created", "updated", "skipped", "conflict", "failed", "not_found"]
					.filter((key) => asNumber(counts[key]) !== null && asNumber(counts[key]) > 0)
					.map((key) => key + " " + String(asNumber(counts[key])));
				const results = Array.isArray(entry.results) ? entry.results.length : 0;
				return {
					key: asText(entry.idempotencyKey) ?? ("audit-" + index),
					at: asText(entry.at) ?? null,
					action: asText(entry.action) ?? "unknown",
					summary: pieces.length > 0 ? pieces.join(" · ") : (results > 0 ? results + " 条结果" : "无写入"),
					error: asText(entry.error) ?? null
				};
			});
		}

		/** 获取全文成功响应：只保留界面需要的字段，避免把任意 body 塞进 DOM。 */
		function kbAcquireResultModel(body) {
			const data = kbSourcesDocument(body);
			return {
				found: data.found === true,
				reused: data.reused === true,
				source: asText(data.source) ?? "unknown",
				kind: asText(data.kind) ?? null,
				paperId: asText(data.paperId) ?? null,
				path: asText(data.path) ?? null,
				dir: asText(data.dir) ?? null,
				bytes: asNumber(data.bytes) ?? null,
				matchedBy: asText(data.matchedBy) ?? null,
				note: asText(data.note) ?? null
			};
		}

		/** 获取全文失败：保留宿主 code / manualUpload / 已落盘 path，界面不猜原因。 */
		function kbAcquireFailureModel(error) {
			const value = error !== null && error !== undefined && typeof error === "object" ? error : {};
			return {
				code: asText(value.code) ?? "acquire_failed",
				message: asText(value.message) ?? String(value),
				manualUpload: isPlainObject(value.manualUpload) ? value.manualUpload : null,
				path: asText(value.path) ?? null
			};
		}

		/** 路由映射：connect→<source>/config，disconnect→<source>/clear，test→<source>/test。 */
		function kbSourceActionPath(source, action) {
			const id = asText(source) ?? "";
			if (action === "connect") return KB_SOURCES_PATH + "/" + id + "/config";
			if (action === "disconnect") return KB_SOURCES_PATH + "/" + id + "/clear";
			if (action === "test") return KB_SOURCES_PATH + "/" + id + "/test";
			return KB_SOURCES_PATH + "/" + id + "/" + action;
		}

		/* 文献源本地↔云端对齐（compare / 全选 / 目标选择 / 重复拦截横幅）纯函数。 */
		const KB_SOURCE_INBOX_DEFAULT = "00_inbox/pdf";
		const KB_SOURCE_INBOX_PRESETS = Object.freeze(["00_inbox/pdf", "00_inbox/scholar_graph_oa"]);
		const KB_SOURCE_PUSH_LABEL = "写回 Mendeley（云端）";
		const KB_SOURCE_SYNC_LOCAL_LABEL = "同步到本地";
		const KB_SOURCE_IMPORT_LABEL = "导入到知识库";

		function kbSourceCompareModel(body) {
			const doc = kbSourcesDocument(body);
			const rawLocal = isPlainObject(doc.local) && Array.isArray(doc.local.items) ? doc.local.items : (Array.isArray(doc.local) ? doc.local : []);
			const rawCloud = isPlainObject(doc.cloud) && Array.isArray(doc.cloud.items) ? doc.cloud.items : (Array.isArray(doc.cloud) ? doc.cloud : []);
			const both = (Array.isArray(doc.both) ? doc.both : []).filter((entry) => isPlainObject(entry));
			const ambiguous = (Array.isArray(doc.ambiguous) ? doc.ambiguous : []).filter((entry) => isPlainObject(entry));
			const conflicts = (Array.isArray(doc.conflicts) ? doc.conflicts : []).filter((entry) => isPlainObject(entry));
			const rawLocalOnly = (Array.isArray(doc.localOnly) ? doc.localOnly : []).filter((entry) => isPlainObject(entry));
			const rawCloudOnly = (Array.isArray(doc.cloudOnly) ? doc.cloudOnly : []).filter((entry) => isPlainObject(entry));
			const norm = (entry, index, prefix) => {
				const row = Object.assign({}, entry);
				const key = asText(entry.key) ?? asText(entry.id) ?? asText(entry.citekey) ?? asText(entry.cloudKey) ?? asText(entry.localKey) ?? (prefix + String(index));
				const identifiers = isPlainObject(entry.identifiers) ? entry.identifiers : {};
				return Object.assign(row, {
					key,
					title: asText(entry.title) ?? asText(entry.name) ?? "（无标题）",
					doi: asText(entry.doi) ?? asText(identifiers.doi) ?? null,
					year: asText(entry.year) ?? asText(entry.date) ?? null,
					authors: Array.isArray(entry.authors) ? entry.authors : [],
					status: asText(entry.status) ?? null,
					matchedBy: asText(entry.matchedBy) ?? null
				});
			};
			const bothLocal = new Set();
			const bothCloud = new Set();
			for (const entry of both) {
				const lk = asText(entry.localKey) ?? asText(entry.key);
				const ck = asText(entry.cloudKey) ?? asText(entry.key);
				if (lk !== null) bothLocal.add(lk);
				if (ck !== null) bothCloud.add(ck);
			}
			const ambLocal = new Set();
			const ambCloud = new Set();
			for (const entry of ambiguous) {
				const lk = asText(entry.localKey) ?? asText(entry.key);
				const ck = asText(entry.cloudKey) ?? asText(entry.id);
				if (lk !== null) ambLocal.add(lk);
				if (ck !== null) ambCloud.add(ck);
			}
			const localItems = rawLocal.map((entry, index) => {
				const row = norm(entry, index, "local-");
				if (row.status === null) row.status = bothLocal.has(row.key) ? "both" : (ambLocal.has(row.key) ? "ambiguous" : "local_only");
				return row;
			});
			const cloudItems = rawCloud.map((entry, index) => {
				const row = norm(entry, index, "cloud-");
				if (row.status === null) row.status = bothCloud.has(row.key) ? "both" : (ambCloud.has(row.key) ? "ambiguous" : "cloud_only");
				return row;
			});
			const localByKey = new Map(localItems.map((row) => [row.key, row]));
			const cloudByKey = new Map(cloudItems.map((row) => [row.key, row]));
			const localOnly = (rawLocalOnly.length > 0 ? rawLocalOnly.map((entry, index) => Object.assign(norm(entry, index, "localonly-"), { status: "local_only" })) : localItems.filter((row) => row.status === "local_only")).map((row) => {
				const base = localByKey.get(row.key);
				return base === undefined ? row : Object.assign({}, base, row);
			});
			const cloudOnly = (rawCloudOnly.length > 0 ? rawCloudOnly.map((entry, index) => Object.assign(norm(entry, index, "cloudonly-"), { status: "cloud_only" })) : cloudItems.filter((row) => row.status === "cloud_only")).map((row) => {
				const base = cloudByKey.get(row.key);
				return base === undefined ? row : Object.assign({}, base, row);
			});
			return {
				source: asText(doc.source) ?? "",
				cloudApi: doc.cloudApi !== false,
				truncated: doc.truncated === true,
				note: asText(doc.note) ?? null,
				batch: asText(doc.batch) ?? null,
				localTotal: asNumber(isPlainObject(doc.local) ? doc.local.total : null) ?? localItems.length,
				cloudTotal: asNumber(isPlainObject(doc.cloud) ? doc.cloud.total : null) ?? cloudItems.length,
				localItems,
				cloudItems,
				localOnly,
				cloudOnly,
				both,
				ambiguous,
				conflicts,
				localByKey,
				cloudByKey
			};
		}

		function kbSourceLocalStatusLabel(status) {
			if (status === "both") return "本地已有";
			if (status === "cloud_only") return "云端仅存";
			if (status === "ambiguous") return "歧义";
			if (status === "local_only") return "本地仅存";
			return "—";
		}

		function kbSourceCloudFolderIds(row) {
			const out = [];
			const push = (value) => { if (typeof value === "string" && value.length > 0 && !out.includes(value)) out.push(value); };
			const entry = isPlainObject(row) ? row : {};
			const lists = [entry.folderIds, entry.collectionKeys, entry.collectionIds, entry.folders, entry.collections];
			for (const list of lists) {
				if (!Array.isArray(list)) continue;
				for (const item of list) {
					if (typeof item === "string") push(item);
					else if (isPlainObject(item)) { push(asText(item.key) ?? asText(item.id) ?? asText(item.name) ?? ""); }
				}
			}
			for (const key of ["folderId", "folder_id", "collectionKey", "collection", "parentFolder", "folderKey"]) {
				if (typeof entry[key] === "string") push(entry[key]);
			}
			return out;
		}

		function kbSourceCloudKeys(compare) {
			const list = compare !== null && isPlainObject(compare) && Array.isArray(compare.cloudItems) ? compare.cloudItems : [];
			const seen = new Set();
			const out = [];
			for (const row of list) { if (row !== null && typeof row === "object" && typeof row.key === "string" && !seen.has(row.key)) { seen.add(row.key); out.push(row.key); } }
			return out;
		}

		function kbSourceCollectionCloudKeys(compare, collectionId) {
			const all = kbSourceCloudKeys(compare);
			if (collectionId === null || collectionId === undefined || collectionId === "") return all;
			const list = compare !== null && isPlainObject(compare) && Array.isArray(compare.cloudItems) ? compare.cloudItems : [];
			const id = String(collectionId);
			return list.filter((row) => row !== null && typeof row === "object" && kbSourceCloudFolderIds(row).includes(id)).map((row) => row.key);
		}

		function kbSourcePreviewSelectAllKeys(compare, collectionId, previewRows) {
			const derived = kbSourceCollectionCloudKeys(compare, collectionId);
			const fallback = (Array.isArray(previewRows) ? previewRows : []).map((row) => asText(row && row.key) ?? "").filter((key) => key.length > 0);
			if (derived.length > 0) return { keys: derived, source: "compare", truncated: compare !== null && compare.truncated === true };
			if (compare !== null && compare !== undefined && Array.isArray(compare.cloudItems) && compare.cloudItems.length > 0) return { keys: [], source: "compare", truncated: compare.truncated === true };
			return { keys: fallback, source: "preview", truncated: false };
		}

		function kbSourceSelectionState(keys, selectedKeys) {
			const list = [...new Set((Array.isArray(keys) ? keys : []).filter((key) => typeof key === "string" && key.length > 0))];
			const selected = new Set(Array.isArray(selectedKeys) ? selectedKeys : []);
			const count = list.filter((key) => selected.has(key)).length;
			return { checked: count > 0 && count === list.length, indeterminate: count > 0 && count < list.length, count, total: list.length };
		}

		function kbSourceLocalCompareRows(compare) {
			if (compare === null || !isPlainObject(compare)) return [];
			const out = (Array.isArray(compare.localOnly) ? compare.localOnly : []).map((row) => Object.assign({}, row, { status: "local_only" }));
			const seen = new Set(out.map((row) => row.key));
			for (const entry of Array.isArray(compare.ambiguous) ? compare.ambiguous : []) {
				if (!isPlainObject(entry)) continue;
				const key = asText(entry.localKey) ?? asText(entry.key);
				if (key === null || seen.has(key)) continue;
				const base = compare.localByKey !== undefined && typeof compare.localByKey.get === "function" ? compare.localByKey.get(key) : null;
				seen.add(key);
				out.push(Object.assign({}, base === null ? { key, title: asText(entry.title) ?? key, doi: asText(entry.doi) ?? null, year: null } : base, { key, status: "ambiguous", reason: asText(entry.reason) ?? "存在多个候选，需人工确认" }));
			}
			return out;
		}

		function kbSourceLocalOnlyKeys(compare) {
			return (Array.isArray(compare && compare.localOnly) ? compare.localOnly : []).map((row) => asText(row && row.key) ?? "").filter((key) => key.length > 0);
		}

		function kbSourceValidateInboxDir(raw) {
			const input = typeof raw === "string" ? raw.trim() : "";
			if (input.length === 0) return { ok: false, value: KB_SOURCE_INBOX_DEFAULT, error: "请输入知识库内的相对路径（默认 " + KB_SOURCE_INBOX_DEFAULT + "）" };
			if (input.includes("\u0000") || input.includes("\\")) return { ok: false, value: input, error: "路径不允许包含 NUL 或反斜杠" };
			if (/^(?:[A-Za-z]:|\/)/.test(input)) return { ok: false, value: input, error: "必须是知识库内的相对路径，不能是绝对路径" };
			const segments = input.split("/").filter((part) => part.length > 0);
			if (segments.length === 0 || segments.some((part) => part === "." || part === "..")) return { ok: false, value: input, error: "路径不能包含 . 或 .. 片段" };
			return { ok: true, value: segments.join("/"), error: null };
		}

		function kbSourceSyncLocalPayload(source, keys, includePdf, inboxDir) {
			const validated = kbSourceValidateInboxDir(inboxDir);
			if (validated.ok !== true) return { ok: false, error: validated.error, payload: null };
			const items = [...new Set((Array.isArray(keys) ? keys : []).filter((key) => typeof key === "string" && key.length > 0))];
			if (items.length === 0) return { ok: false, error: "请先勾选要同步到本地的云端条目", payload: null };
			return { ok: true, error: null, payload: { source: asText(source) ?? "", items, pdf: includePdf === true, inboxDir: validated.value } };
		}

		function kbSourceCheckItem(row) {
			const entry = isPlainObject(row) ? row : {};
			const identifiers = isPlainObject(entry.identifiers) ? entry.identifiers : {};
			return {
				key: asText(entry.key) ?? asText(entry.id) ?? asText(entry.citekey) ?? undefined,
				title: asText(entry.title) ?? undefined,
				doi: asText(entry.doi) ?? asText(identifiers.doi) ?? undefined,
				year: asText(entry.year) ?? asText(entry.date) ?? undefined,
				authors: Array.isArray(entry.authors) ? entry.authors : undefined
			};
		}

		function kbSourceDuplicateBlockedModel(body) {
			const doc = kbSourcesDocument(body);
			const source = asText(doc.source) ?? null;
			const items = [];
			const seen = new Set();
			const add = (entry, kind) => {
				if (!isPlainObject(entry)) return;
				const key = asText(entry.key) ?? asText(entry.localKey) ?? asText(entry.matchedKey) ?? (source === null ? null : source + "-blocked-" + String(items.length));
				const dedupe = key === null ? "row-" + String(items.length) : key;
				if (seen.has(dedupe)) return;
				seen.add(dedupe);
				const matchedBy = asText(entry.matchedBy) ?? (kind === "ambiguous" ? "ambiguous" : null);
				items.push({
					key: dedupe,
					title: asText(entry.title) ?? asText(entry.matchedTitle) ?? "（无标题）",
					doi: asText(entry.doi) ?? asText(entry.matchedDoi) ?? null,
					matchedKey: asText(entry.matchedKey) ?? asText(entry.matchedId) ?? null,
					matchedTitle: asText(entry.matchedTitle) ?? null,
					matchedDoi: asText(entry.matchedDoi) ?? null,
					matchedBy,
					reason: asText(entry.reason) ?? null,
					kind: kind === "ambiguous" || matchedBy === "ambiguous" || asText(entry.reason) !== null ? "ambiguous" : "duplicate"
				});
			};
			for (const entry of Array.isArray(doc.blocked) ? doc.blocked : []) add(entry, "blocked");
			for (const entry of Array.isArray(doc.duplicates) ? doc.duplicates : []) add(entry, "duplicate");
			for (const entry of Array.isArray(doc.ambiguous) ? doc.ambiguous : []) add(entry, "ambiguous");
			const lines = items.map((item) => {
				const title = item.title;
				const doi = item.doi === null ? "—" : item.doi;
				if (item.kind === "ambiguous") return "歧义拦截：" + title + "（DOI: " + doi + "）· " + (item.reason ?? "存在多个候选，需人工确认");
				if (item.matchedTitle !== null || item.matchedDoi !== null || item.matchedBy !== null) {
					const target = item.matchedTitle ?? item.matchedDoi ?? "已有条目";
					return "拦截重复论文：" + title + "（DOI: " + doi + "）· 与《" + target + "》重复（matchedBy: " + (item.matchedBy ?? "unknown") + "）";
				}
				return "拦截重复论文：" + title + "（DOI: " + doi + "）";
			});
			return { count: items.length, items, lines, logLines: lines.slice(), source };
		}

		function kbSourceDuplicateMerge(models) {
			const items = [];
			const seen = new Set();
			for (const model of Array.isArray(models) ? models : []) {
				if (model === null || model === undefined || !Array.isArray(model.items)) continue;
				for (const item of model.items) {
					const key = item.key ?? (item.title + "|" + (item.doi ?? ""));
					if (seen.has(key)) continue;
					seen.add(key);
					items.push(item);
				}
			}
			const lines = items.map((item) => {
				const doi = item.doi === null ? "—" : item.doi;
				if (item.kind === "ambiguous") return "歧义拦截：" + item.title + "（DOI: " + doi + "）· " + (item.reason ?? "存在多个候选，需人工确认");
				if (item.matchedTitle !== null || item.matchedDoi !== null || item.matchedBy !== null) {
					const target = item.matchedTitle ?? item.matchedDoi ?? "已有条目";
					return "拦截重复论文：" + item.title + "（DOI: " + doi + "）· 与《" + target + "》重复（matchedBy: " + (item.matchedBy ?? "unknown") + "）";
				}
				return "拦截重复论文：" + item.title + "（DOI: " + doi + "）";
			});
			return { count: items.length, items, lines, logLines: lines.slice() };
		}

		function kbSourceFolderOptions(sourceData) {
			const doc = kbSourcesDocument(sourceData);
			const tree = Array.isArray(doc.tree) ? doc.tree : [];
			const flat = Array.isArray(doc.folders) ? doc.folders : (Array.isArray(doc.collections) ? doc.collections : []);
			return kbSourceCollectionRows({ collections: flat, tree }).map((row) => ({
				id: row.id,
				label: row.name,
				depth: row.depth,
				parentId: row.parentId,
				path: row.path
			}));
		}

		function kbSourceExportHref(paperId, format) {
			const id = asText(paperId);
			if (id === null || id.length === 0) return null;
			const normalized = format === "xml" ? "xml" : "ris";
			return API_PREFIX + "/kb-sources/endnote/export?paper=" + encodeURIComponent(id) + "&format=" + normalized;
		}

		function kbSourcePushMode(source, card) {
			const id = asText(source) ?? "";
			if (id === "zotero") return { mode: "readonly", enabled: false, label: "Zotero 只读", reason: "Zotero 只读，不支持写入云端（仅可导入预览队列或同步到本地）。" };
			if (id === "endnote") return { mode: "export", enabled: false, label: "导出 RIS/XML", reason: "EndNote 无云 API，也没有云文件夹；请按行导出 RIS/XML。" };
			const enabled = isPlainObject(card) && card.writeEnabled === true;
			return { mode: "cloud", enabled, label: KB_SOURCE_PUSH_LABEL, reason: enabled ? null : "Mendeley 写回未启用（writeEnabled=false）；请在文献源设置中显式开启后再试。" };
		}

		function kbInitialCompareState(value) {
			if (value === undefined || value === null) return { loading: false, data: null, error: null };
			if (isPlainObject(value) && Object.prototype.hasOwnProperty.call(value, "loading") && Object.prototype.hasOwnProperty.call(value, "data")) return value;
			return { loading: false, data: value, error: null };
		}

		function kbInitialDuplicateBanner(value) {
			if (value === undefined || value === null) return null;
			if (isPlainObject(value) && Array.isArray(value.items) && Array.isArray(value.lines)) return value.count > 0 ? value : null;
			const model = kbSourceDuplicateBlockedModel(value);
			return model.count > 0 ? model : null;
		}

		function kbSourceWriteEnabled(card) {
			return isPlainObject(card) && card.writeEnabled === true;
		}


		/** 跨页签跳转总线：文献库点「原文对照」时把 citekey 带过去；
		    概览点「最近裁决」的一行时带上复核队列记录路径，审阅队列据此直接选中该条。 */
		const kbNav = { tab: null, citekey: null, recordPath: null, entryPath: null, sourcePath: null, nonce: 0, listeners: new Set() };
		function kbOpenTab(tab, citekey, recordPath, extra) {
			if (KB_TAB_BY_ID.has(tab) === false) return;
			const options = isPlainObject(extra) ? extra : {};
			kbNav.tab = tab;
			kbNav.citekey = typeof citekey === "string" && citekey.length > 0 ? citekey : null;
			kbNav.recordPath = isKbReviewPath(recordPath) ? recordPath : null;
			kbNav.entryPath = typeof options.entryPath === "string" && options.entryPath.length > 0 ? options.entryPath : null;
			kbNav.sourcePath = typeof options.sourcePath === "string" && options.sourcePath.length > 0 ? options.sourcePath : null;
			kbNav.nonce += 1;
			for (const listener of [...kbNav.listeners]) {
				try {
					listener();
				} catch (error) {
					console.warn("[knowledge-base] nav listener failed:", error);
				}
			}
		}

		/** 复核队列记录路径（宿主的 kb-review-item 只接受这一个形状）。 */
		function isKbReviewPath(path) {
			return typeof path === "string" && path.startsWith(KB_REVIEW_QUEUE_PREFIX) && path.endsWith(".md");
		}

		/** 裁决原文 → 界面中文标签；未知/空值一律按「错误」而不是把 raw 值印出来。 */
		function kbVerdictLabel(verdict, pending) {
			if (pending === true) return KB_VERDICT_LABELS.pending;
			return typeof verdict === "string" && KB_VERDICT_LABELS[verdict] !== undefined ? KB_VERDICT_LABELS[verdict] : KB_VERDICT_LABELS.error;
		}

		function kbVerdictTone(verdict, pending) {
			if (pending === true) return "warn";
			if (verdict === "accept") return "ok";
			if (verdict === "accept_with_edit") return "warn";
			if (verdict === "reject") return "danger";
			return "danger";
		}


		/** 复核记录标题常自带「待裁决：」前缀；列表已另给裁决徽章，标题只保留主题。 */
		function kbReviewTitle(value) {
			const text = typeof value === "string" ? value : (value === null || value === undefined ? "" : String(value));
			return text.replace(/^\s*待裁决\s*[：:]\s*/, "");
		}

		/** 列表/概览显示论文标题，而不是 "literature_summary / literature:…" 这种内部类型串；
		 *  仍保留 kbReviewTitle(title) 作为旧宿主没有 paperTitle 时的兜底。 */
		function kbReviewDisplayTitle(row) {
			if (isPlainObject(row) === false) return "";
			const direct = typeof row.paperTitle === "string" && row.paperTitle.trim().length > 0
				? row.paperTitle.trim()
				: (typeof row.targetTitle === "string" && row.targetTitle.trim().length > 0 ? row.targetTitle.trim() : "");
			return direct.length > 0 ? direct : (kbReviewTitle(row.title) || row.path || "");
		}

		/** 全字段匹配（客户端兜底；宿主 q 已在 searchText 上过滤）。覆盖论文标题 / citekey / 记录名 / 目标 / 理由 / 路径。 */
		function kbReviewMatches(row, query) {
			const needle = String(query === null || query === undefined ? "" : query).trim().toLowerCase();
			if (needle.length === 0) return true;
			const source = isPlainObject(row) ? row : {};
			const fields = [source.searchText, source.paperTitle, source.citekey, source.title, source.targetTitle, source.target, source.targetPath, source.path, source.recordFileName, source.reason, source.status, source.verdict];
			return fields.some((value) => typeof value === "string" && value.toLowerCase().includes(needle));
		}

		/** 只有当这批行都没有 searchText 时（旧宿主）才需要客户端兜底，避免把宿主已筛好的结果二次筛空。 */
		function kbReviewUsesHostSearch(rows) {
			const list = Array.isArray(rows) ? rows : [];
			return list.length === 0 || list.some((row) => isPlainObject(row) && typeof row.searchText === "string");
		}

		/**
		 * 选中态：导航/点击留下的 preferred 若在结果里优先；否则保留仍在结果里的当前选中；
		 * 都不在时退回首行。空结果保留合法选中（右栏继续展示），避免「读取失败」路径请求。
		 */
		function kbReviewSelection(rows, preferred, selected) {
			const list = Array.isArray(rows) ? rows : [];
			if (list.length === 0) return isKbReviewPath(selected) ? selected : null;
			if (isKbReviewPath(preferred) && list.some((row) => row.path === preferred)) return preferred;
			if (isKbReviewPath(selected) && list.some((row) => row.path === selected)) return selected;
			return list[0].path;
		}

		/* ---- 审阅 / 文献库排序与置顶（纯函数，可离线断言） ----
		   数据来源：
		   - 审阅行：/kb-review-queue（row.created / row.updated / paperTitle）；
		   - 文献行：/kb-literature（row.title / row.authors / row.doi / row.citekey）；
		   - 一作 / 通讯 / 入库时间 / 跟踪关系：GET /graph（paper.kb_citekey / doi / title、
		     role_set.first_author / corresponding、kb_entries[].verified_at、tracking.enabled、AUTHORED 边）。
		   排序缺失值恒排最后；名字比较统一走 localeCompare('zh-CN', {sensitivity:'base'})（大小写不敏感 + 拼音序）。 */
		const KB_SORT_FIELDS = Object.freeze([
			{ id: "title", label: "按论文标题" },
			{ id: "firstAuthor", label: "按第一作者名字" },
			{ id: "correspondingAuthor", label: "按通讯作者名字" },
			{ id: "created", label: "按入库时间" }
		]);

		function kbSortNameKey(value) {
			const text = typeof value === "string" ? value : (value === null || value === undefined ? "" : String(value));
			return text.normalize("NFKC").replace(/\s+/g, " ").trim().toLocaleLowerCase("zh-CN");
		}

		function kbCompareSortText(left, right) {
			const a = kbSortNameKey(left);
			const b = kbSortNameKey(right);
			if (a === b) return 0;
			const cmp = a.localeCompare(b, "zh-CN", { sensitivity: "base", numeric: true });
			if (cmp !== 0) return cmp;
			return a < b ? -1 : 1;
		}

		function kbCompareSortDate(left, right) {
			const a = String(left).trim();
			const b = String(right).trim();
			if (a === b) return 0;
			const ta = Date.parse(a);
			const tb = Date.parse(b);
			if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return ta < tb ? -1 : 1;
			return a < b ? -1 : 1;
		}

		function kbGraphSortIndex(graph) {
			const data = isPlainObject(graph) ? graph : {};
			const nodeList = Array.isArray(data.nodes) ? data.nodes : [];
			const edgeList = Array.isArray(data.edges) ? data.edges : [];
			const authorNames = new Map();
			const paperNodes = [];
			const trackedIds = new Set();
			for (const node of nodeList) {
				if (!isPlainObject(node)) continue;
				if (normalizeTracking(node) === true && typeof node.id === "string") trackedIds.add(node.id);
				if (node.type === "author") authorNames.set(node.id, asText(node.label) || asText(node.name) || node.id);
				else if (node.type === "paper") paperNodes.push(node);
			}
			const index = {
				papers: [],
				byCitekey: new Map(),
				byDoi: new Map(),
				byTitle: new Map(),
				trackedPaperIds: new Set(),
				authoredByTrackedAuthor: new Set()
			};
			const addKey = (map, key, paper) => {
				const normalized = typeof key === "string" ? key.trim().toLowerCase() : "";
				if (normalized.length > 0 && !map.has(normalized)) map.set(normalized, paper);
			};
			const firstAuthorName = (ids) => {
				if (!Array.isArray(ids)) return "";
				for (const id of ids) {
					const name = authorNames.get(id);
					if (typeof name === "string" && name.trim().length > 0) return name.trim();
				}
				return "";
			};
			const edgeRoleName = (paperId, edgeTypes) => {
				for (const edge of edgeList) {
					if (!isPlainObject(edge) || !edgeTypes.includes(edge.type)) continue;
					const from = asText(edge.from) || "";
					const to = asText(edge.to) || "";
					const authorId = from === paperId ? to : (to === paperId ? from : "");
					if (authorId.startsWith("author:")) {
						const name = authorNames.get(authorId);
						if (typeof name === "string" && name.trim().length > 0) return name.trim();
					}
				}
				return "";
			};
			for (const node of paperNodes) {
				const id = asText(node.id) || "";
				const roleSet = isPlainObject(node.role_set) ? node.role_set : {};
				const firstIds = Array.isArray(roleSet.first_author) && roleSet.first_author.length > 0
					? roleSet.first_author
					: (Array.isArray(roleSet.co_first_author) ? roleSet.co_first_author : (Array.isArray(roleSet.co_first) ? roleSet.co_first : []));
				const corrIds = Array.isArray(roleSet.corresponding) && roleSet.corresponding.length > 0
					? roleSet.corresponding
					: (Array.isArray(roleSet.co_corresponding) ? roleSet.co_corresponding : []);
				let firstAuthor = firstAuthorName(firstIds);
				if (firstAuthor.length === 0) firstAuthor = edgeRoleName(id, ["FIRST_AUTHOR_OF", "CO_FIRST_AUTHOR_OF"]);
				let correspondingAuthor = firstAuthorName(corrIds);
				if (correspondingAuthor.length === 0) correspondingAuthor = edgeRoleName(id, ["CORRESPONDING_AUTHOR_OF", "CO_CORRESPONDING_AUTHOR_OF"]);
				const entryTimes = (Array.isArray(node.kb_entries) ? node.kb_entries : [])
					.map((entry) => isPlainObject(entry) ? asText(entry.verified_at) : null)
					.filter((value) => typeof value === "string" && value.length > 0)
					.sort();
				const ingestTime = entryTimes.length > 0
					? entryTimes[0]
					: (asText(node.createdAt) || asText(node.created_at) || asText(node.firstSeen) || asText(node.first_seen) || "");
				const paper = {
					id,
					citekey: asText(node.kb_citekey) || "",
					doi: asText(node.doi) || "",
					title: asText(node.title) || asText(node.label) || "",
					firstAuthor,
					correspondingAuthor,
					ingestTime
				};
				index.papers.push(paper);
				addKey(index.byCitekey, paper.citekey, paper);
				addKey(index.byDoi, paper.doi, paper);
				addKey(index.byTitle, paper.title, paper);
				if (trackedIds.has(id)) index.trackedPaperIds.add(id);
			}
			for (const edge of edgeList) {
				if (!isPlainObject(edge) || edge.type !== "AUTHORED") continue;
				const from = asText(edge.from) || "";
				const to = asText(edge.to) || "";
				const authorId = from.startsWith("author:") ? from : (to.startsWith("author:") ? to : "");
				const paperId = from.startsWith("paper:") ? from : (to.startsWith("paper:") ? to : "");
				if (authorId.length > 0 && paperId.length > 0 && trackedIds.has(authorId)) index.authoredByTrackedAuthor.add(paperId);
			}
			return index;
		}

		function kbMatchGraphPaper(index, row) {
			if (!isPlainObject(index) || !isPlainObject(row)) return null;
			const citekey = asText(row.citekey) || asText(row.kb_citekey) || "";
			if (citekey.length > 0) {
				const hit = index.byCitekey instanceof Map ? index.byCitekey.get(citekey.trim().toLowerCase()) : null;
				if (hit !== undefined && hit !== null) return hit;
			}
			const doi = asText(row.doi) || "";
			if (doi.length > 0) {
				const hit = index.byDoi instanceof Map ? index.byDoi.get(doi.trim().toLowerCase()) : null;
				if (hit !== undefined && hit !== null) return hit;
			}
			const title = asText(row.paperTitle) || asText(row.title) || "";
			if (title.length > 0) {
				const hit = index.byTitle instanceof Map ? index.byTitle.get(title.trim().toLowerCase()) : null;
				if (hit !== undefined && hit !== null) return hit;
			}
			return null;
		}

		function kbLiteraturePinned(index, row) {
			const paper = kbMatchGraphPaper(index, row);
			if (paper === null) return false;
			const trackedPaper = index.trackedPaperIds instanceof Set ? index.trackedPaperIds : new Set();
			const authored = index.authoredByTrackedAuthor instanceof Set ? index.authoredByTrackedAuthor : new Set();
			return trackedPaper.has(paper.id) || authored.has(paper.id);
		}

		function kbSortList(rows, sort, valueOf) {
			const list = Array.isArray(rows) ? rows.slice() : [];
			if (!isPlainObject(sort) || !KB_SORT_FIELDS.some((entry) => entry.id === sort.field)) return list;
			const field = sort.field;
			const dir = sort.dir === "desc" ? -1 : 1;
			const decorated = list.map((row, i) => ({ row, i, value: valueOf(row, field) }));
			decorated.sort((left, right) => {
				const av = typeof left.value === "string" ? left.value.trim() : "";
				const bv = typeof right.value === "string" ? right.value.trim() : "";
				const aMissing = av.length === 0;
				const bMissing = bv.length === 0;
				if (aMissing && bMissing) return left.i - right.i;
				if (aMissing) return 1;
				if (bMissing) return -1;
				const cmp = field === "created" ? kbCompareSortDate(av, bv) : kbCompareSortText(av, bv);
				if (cmp !== 0) return cmp * dir;
				return left.i - right.i;
			});
			return decorated.map((entry) => entry.row);
		}

		function kbSortReviewRows(rows, sort, graphIndex) {
			const index = isPlainObject(graphIndex) ? graphIndex : {};
			return kbSortList(rows, sort, (row, field) => {
				if (!isPlainObject(row)) return "";
				const paper = kbMatchGraphPaper(index, row);
				if (field === "title") return kbReviewDisplayTitle(row);
				if (field === "firstAuthor") return paper !== null ? paper.firstAuthor : "";
				if (field === "correspondingAuthor") return paper !== null ? paper.correspondingAuthor : "";
				if (field === "created") return asText(row.created) || asText(row.updated) || (paper !== null ? paper.ingestTime : "");
				return "";
			});
		}

		function kbSortLiteratureRows(rows, sort, graphIndex, options) {
			const index = isPlainObject(graphIndex) ? graphIndex : {};
			const opts = isPlainObject(options) ? options : {};
			const sorted = kbSortList(rows, sort, (row, field) => {
				if (!isPlainObject(row)) return "";
				const paper = kbMatchGraphPaper(index, row);
				if (field === "title") return asText(row.title) || asText(row.citekey) || "";
				if (field === "firstAuthor") {
					if (paper !== null && paper.firstAuthor.length > 0) return paper.firstAuthor;
					return Array.isArray(row.authors) && row.authors.length > 0 ? asText(row.authors[0]) || "" : "";
				}
				if (field === "correspondingAuthor") return paper !== null ? paper.correspondingAuthor : "";
				if (field === "created") return (paper !== null ? paper.ingestTime : "") || asText(row.created) || asText(row.added) || "";
				return "";
			});
			if (opts.pinTracked !== true) return sorted;
			const pinned = [];
			const rest = [];
			for (const row of sorted) {
				if (kbLiteraturePinned(index, row)) pinned.push(row);
				else rest.push(row);
			}
			return pinned.concat(rest);
		}

		function kbSortToggle(current, field, viaArrow) {
			if (!KB_SORT_FIELDS.some((entry) => entry.id === field)) return isPlainObject(current) ? current : null;
			const same = isPlainObject(current) && current.field === field;
			const dir = same && current.dir === "desc" ? "desc" : "asc";
			if (!same) return { field, dir: "asc" };
			if (viaArrow === true) return { field, dir: dir === "asc" ? "desc" : "asc" };
			return { field, dir };
		}

		/** 点击排序项 —— 未选中则按正序，已选中同一字段则取消排序（回默认顺序）。 */
		function kbSortSelect(current, field) {
			if (!KB_SORT_FIELDS.some((entry) => entry.id === field)) return isPlainObject(current) ? current : null;
			if (isPlainObject(current) && current.field === field) return null;
			return { field, dir: "asc" };
		}

		function kbSortArrow(sort, field) {
			if (isPlainObject(sort) && sort.field === field && sort.dir === "desc") return "▼";
			return "▲";
		}

		function kbSortFieldLabel(field) {
			const found = KB_SORT_FIELDS.find((entry) => entry.id === field);
			return found === undefined ? "排序" : found.label;
		}

		function kbSortTriggerLabel(sort) {
			if (!isPlainObject(sort) || !KB_SORT_FIELDS.some((entry) => entry.id === sort.field)) return "排序 ▾";
			return kbSortFieldLabel(sort.field) + " " + kbSortArrow(sort, sort.field);
		}

		function useKbGraphSnapshot() {
			const [graph, setGraph] = React.useState(null);
			React.useEffect(() => {
				let alive = true;
				try {
					Promise.resolve(fetchJson("/graph")).then(
						(data) => { if (alive) setGraph(data); },
						() => { if (alive) setGraph(null); }
					);
				} catch {
					/* 读不到图谱时排序 / 置顶退回空索引，不影响列表本身。 */
				}
				return () => { alive = false; };
			}, []);
			return graph;
		}

		/** 排序控件：按钮展开 4 个选项，每项右侧 ▲/▼ 点击切换升序 / 降序；再次点击当前项或菜单底部「取消排序」清空排序；点击组件外部自动关闭。 */
		function KbSortControl(props) {
			const bag = isPlainObject(props) ? props : {};
			const sort = isPlainObject(bag.value) && KB_SORT_FIELDS.some((entry) => entry.id === bag.value.field)
				? { field: bag.value.field, dir: bag.value.dir === "desc" ? "desc" : "asc" }
				: null;
			const [open, setOpen] = React.useState(false);
			const rootRef = React.useRef(null);
			const change = (next) => { if (typeof bag.onChange === "function") bag.onChange(next); };
			React.useEffect(() => {
				if (open !== true || typeof document === "undefined") return undefined;
				const onOutside = (event) => {
					const root = rootRef.current;
					const target = event === null || event === undefined ? null : event.target;
					if (root !== null && root !== undefined && target !== null && target !== undefined && typeof root.contains === "function" && root.contains(target)) return;
					setOpen(false);
				};
				const onKeyDown = (event) => {
					if (event !== null && event !== undefined && event.key === "Escape") setOpen(false);
				};
				document.addEventListener("mousedown", onOutside, true);
				document.addEventListener("click", onOutside, true);
				document.addEventListener("keydown", onKeyDown);
				return () => {
					document.removeEventListener("mousedown", onOutside, true);
					document.removeEventListener("click", onOutside, true);
					document.removeEventListener("keydown", onKeyDown);
				};
			}, [open]);
			return h("div", {
				ref: rootRef,
				className: "kb-sortControl" + (open ? " is-open" : ""),
				"data-role": typeof bag.role === "string" ? bag.role : "kb-sort-control",
				"data-sort-field": sort === null ? "" : sort.field,
				"data-sort-dir": sort === null ? "" : sort.dir
			},
				h("button", {
					type: "button",
					className: "kb-button kb-sortTrigger" + (sort === null ? "" : " is-active"),
					"data-role": "kb-sort-trigger",
					"aria-haspopup": "listbox",
					"aria-expanded": open ? "true" : "false",
					onClick: () => setOpen(open !== true)
				}, kbSortTriggerLabel(sort)),
				open ? h("div", { className: "kb-sortMenu", role: "listbox", "data-role": "kb-sort-menu" }, KB_SORT_FIELDS.map((entry) => {
					const active = sort !== null && sort.field === entry.id;
					return h("div", {
						key: entry.id,
						className: "kb-sortItem" + (active ? " is-active" : ""),
						"data-field": entry.id,
						"data-dir": active ? sort.dir : ""
					},
						h("button", {
							type: "button",
							role: "option",
							"data-role": "kb-sort-option",
							"aria-selected": active ? "true" : "false",
							className: "kb-sortLabel",
							onClick: () => {
								change(kbSortSelect(sort, entry.id));
								setOpen(false);
							}
						}, entry.label),
						h("button", {
							type: "button",
							className: "kb-sortArrow",
							"data-arrow-for": entry.id,
							"aria-label": entry.label + "：切换升序 / 降序",
							title: active && sort.dir === "desc" ? "当前倒序，点击改为正序" : "当前正序，点击改为倒序",
							onClick: (event) => {
								if (event !== null && event !== undefined && typeof event.stopPropagation === "function") event.stopPropagation();
								change(kbSortToggle(sort, entry.id, true));
							}
						}, kbSortArrow(sort, entry.id))
					);
				}).concat([h("div", { key: "__clear", className: "kb-sortItem kb-sortClear" },
					h("button", {
						type: "button",
						role: "option",
						"data-role": "kb-sort-clear",
						"aria-selected": sort === null ? "true" : "false",
						className: "kb-sortLabel",
						onClick: () => {
							change(null);
							setOpen(false);
						}
					}, "取消排序（默认顺序）")
				)])) : null
			);
		}

		function normalizeKbEntries(raw) {
			const source = isPlainObject(raw) ? raw : {};
			return {
				sidebar: source.sidebar === undefined ? KB_ENTRY_DEFAULTS.sidebar : source.sidebar === true,
				topbar: source.topbar === undefined ? KB_ENTRY_DEFAULTS.topbar : source.topbar === true,
				rightbar: source.rightbar === undefined ? KB_ENTRY_DEFAULTS.rightbar : source.rightbar === true
			};
		}

		function readKbEntryCache() {
			try {
				const raw = window.localStorage.getItem(KB_ENTRY_CACHE_KEY);
				const parsed = raw === null ? null : JSON.parse(raw);
				return isPlainObject(parsed) ? normalizeKbEntries(parsed) : null;
			} catch {
				return null;
			}
		}

		function writeKbEntryCache(entries) {
			try {
				window.localStorage.setItem(KB_ENTRY_CACHE_KEY, JSON.stringify(normalizeKbEntries(entries)));
			} catch {
				/* 隐私模式：缓存写不进去不影响功能 */
			}
		}

		/** R16-C1：独立版链接 title 必须带真实 listener 端口（不写死 3099）。 */
		function kbStandaloneTooltip(standalone) {
			const value = isPlainObject(standalone) ? standalone : {};
			const port = asNumber(value.port);
			if (port === null || port <= 0) return "在独立本地端口打开知识库；端口未知，请确认 listener 正在运行";
			return "在独立本地端口打开知识库（不受 DSH 会话界面干扰）；需将宿主机 127.0.0.1:" + String(port) + " 转发到本机";
		}

		let kbStandaloneMemo = null;
		function kbStandaloneData(payload) {
			const data = payload !== null && payload !== undefined && isPlainObject(payload) && payload.ok === true && isPlainObject(payload.data) ? payload.data : null;
			return data !== null && data.running === true ? data : null;
		}
		function kbFetchStandaloneStatus() {
			return fetch(API_PREFIX + "/kb-standalone", { headers: { accept: "application/json" } })
				.then((response) => (response.ok ? response.json() : null))
				.then((payload) => {
					const data = kbStandaloneData(payload);
					if (data !== null) kbStandaloneMemo = data;
					return data;
				})
				.catch(() => null);
		}

		const KB_EMPTY_SETTINGS = Object.freeze({});

		/** 启用的页签：只保留当前清单里存在的 id；空数组按「全部启用」处理，避免外壳无页签可显示。 */
		function kbNormalizeEnabledTabs(raw, tabOrder) {
			const all = KB_TABS.map((tab) => tab.id);
			if (Array.isArray(raw) !== true) return all;
			/* R15：旧宿主默认/旧 tabOrder 仍带已移除的 diagnostics，且没有新 sources ——
			   视作未迁移，用当前全集（sources 默认开启）。新宿主保存过设置后
			   tabOrder 不再含 diagnostics，用户明确关掉 sources 时按用户值走。 */
			const order = Array.isArray(tabOrder) ? tabOrder : [];
			if (raw.includes("diagnostics") || (raw.includes("sources") === false && order.includes("diagnostics"))) return all;
			const list = all.filter((id) => raw.includes(id));
			return list.length > 0 ? list : all;
		}

		function nextEnabledIncludes(list, id) {
			return Array.isArray(list) && list.includes(id);
		}

		/** / R14-E2：三种页面布局 ——
		 *  shell = 保留 DSH 内容高度裁切；full = 填满内容区并压缩图谱 chrome；
		 *  scroll = 整页滚动（去高度柄与框线，页签承接滚动）。
		 *  未知 / 缺省值仍回落 full（旧客户端存过的值向后兼容）。 */
		function kbPageMode(raw) {
			if (raw === "shell") return "shell";
			if (raw === "scroll") return "scroll";
			return "full";
		}

		/**
		 * 第二轮 C4（issue 9）：页签顺序。
		 * 客户端顺序是权威默认（入库管理在概览与审阅之间）；只有宿主 tabOrder 与旧默认不同、
		 * 且确实是当前页签的一份排列时才采用它——否则会把已移除的 diagnostics 混进来。
		 */
		function kbTabSequence(tabOrder) {
			const canonical = KB_TABS.map((tab) => tab.id);
			if (Array.isArray(tabOrder) !== true) return canonical;
			/* 旧默认顺序里还有 diagnostics；直接认作「未迁移」，不要过滤出一个六项旧序。 */
			if (tabOrder.includes("diagnostics")) return canonical;
			const list = tabOrder.filter((id) => canonical.includes(id));
			const sameAsLegacy = list.length === KB_LEGACY_TAB_ORDER.length && list.every((id, index) => id === KB_LEGACY_TAB_ORDER[index]);
			if (sameAsLegacy || list.length !== canonical.length) return canonical;
			return list;
		}

		/** 设置变更广播：保存后让所有已挂载的外壳（左栏 / 顶栏 / 右栏 / 插件详情卡）同步刷新。 */
		const kbSettingsBus = { latest: null, listeners: new Set() };
		function kbPublishSettings(settings) {
			if (isPlainObject(settings) === false) return;
			kbSettingsBus.latest = settings;
			for (const listener of [...kbSettingsBus.listeners]) {
				try {
					listener(settings);
				} catch (error) {
					console.warn("[knowledge-base] settings listener failed:", error);
				}
			}
		}

		function useKbLiveSettings(fallback) {
			const [live, setLive] = React.useState(kbSettingsBus.latest);
			React.useEffect(() => {
				const listener = (next) => setLive(next);
				kbSettingsBus.listeners.add(listener);
				if (kbSettingsBus.latest !== null) setLive(kbSettingsBus.latest);
				return () => {
					kbSettingsBus.listeners.delete(listener);
				};
			}, []);
			return isPlainObject(live) ? live : fallback;
		}

		/* ------------------------------ 通用分栏（C5 / 功能 1） ------------------------------ */

		/*
		 * 分栏真源：state/view.json 的 pins 里一个保留哨兵
		 *   #sgv:kbsplit=<encodeURIComponent(JSON.stringify({ tabId: {ratio, height} }))>
		 * 宿主 VIEW_KEYS 是封闭白名单，不能新增键；pins 是既有的自由 token 数组。
		 * 读 = GET /view → 解析该 token；写 = POST /view {actor, pins}，只替换这一个 token，
		 * 其余 pins（hop / weights / display / graphHeight 等）原样保留。
		 * localStorage 不参与；读失败就用默认值，不影响使用。
		 */
		const KB_PANE_TOKEN = "#sgv:kbsplit=";
		const KB_PANE_HANDLE_PX = 8;
		const KB_PANE_MIN_LEFT = 300;
		/* R14-D #7：右栏最小宽与 CSS .kb-splitColumnRight 的 min-width 成对（320 → 260），
		   否则拖到 ratio 上限时右栏会被左栏挤出边界（用户看到的「右栏也被裁」）。 */
		const KB_PANE_MIN_RIGHT = 260;
		const KB_PANE_MIN_HEIGHT = 320;
		const KB_PANE_MAX_HEIGHT = 900;
		const KB_PANE_DEFAULTS = Object.freeze({
			overview: Object.freeze({ ratio: 0.5, height: 620 }),
			inbox: Object.freeze({ ratio: 0.56, height: 620 }),
			review: Object.freeze({ ratio: 0.44, height: 640 }),
			literature: Object.freeze({ ratio: 0.54, height: 640 }),
			compare: Object.freeze({ ratio: 0.5, height: 660 })
		});

		function kbPaneDefault(tabId) {
			const preset = KB_PANE_DEFAULTS[tabId];
			return preset === undefined ? { ratio: 0.5, height: 620 } : { ratio: preset.ratio, height: preset.height };
		}

		function kbRoundPane(value) {
			return Math.round(value * 1000) / 1000;
		}

		/** 比例夹取：既守 0.1..0.9，也守左右两栏的最小像素宽；宽度不可用时只做比例夹取。 */
		function kbClampPaneRatio(value, width, minLeft, minRight) {
			const leftMin = typeof minLeft === "number" && minLeft > 0 ? minLeft : KB_PANE_MIN_LEFT;
			const rightMin = typeof minRight === "number" && minRight > 0 ? minRight : KB_PANE_MIN_RIGHT;
			let ratio = typeof value === "number" && Number.isFinite(value) ? value : 0.5;
			ratio = Math.min(0.9, Math.max(0.1, ratio));
			if (typeof width !== "number" || !Number.isFinite(width) || width <= 0) return kbRoundPane(ratio);
			const low = leftMin / width;
			const high = 1 - rightMin / width;
			/* 容器窄到两栏最小宽都放不下：CSS 会横向压缩/堆叠，这里不做无意义的取反。 */
			if (low >= high) return kbRoundPane(ratio);
			return kbRoundPane(Math.min(high, Math.max(low, ratio)));
		}

		function kbPaneRatioFromPointer(input) {
			const source = isPlainObject(input) ? input : {};
			const rect = isPlainObject(source.rect) ? source.rect : null;
			const clientX = typeof source.clientX === "number" ? source.clientX : null;
			if (rect === null || clientX === null || !(rect.width > KB_PANE_HANDLE_PX)) return null;
			const usable = rect.width - KB_PANE_HANDLE_PX;
			return kbClampPaneRatio((clientX - rect.left) / usable, rect.width, source.minLeft, source.minRight);
		}

		function kbClampPaneHeight(value) {
			if (value === null || value === undefined) return null;
			if (typeof value !== "number" || !Number.isFinite(value)) return null;
			return Math.round(Math.min(KB_PANE_MAX_HEIGHT, Math.max(KB_PANE_MIN_HEIGHT, value)));
		}

		function kbDecodePanePrefs(pins) {
			const list = Array.isArray(pins) ? pins : [];
			const result = {};
			for (const entry of list) {
				if (typeof entry !== "string" || entry.startsWith(KB_PANE_TOKEN) !== true) continue;
				try {
					const parsed = JSON.parse(decodeURIComponent(entry.slice(KB_PANE_TOKEN.length)));
					if (isPlainObject(parsed) !== true) continue;
					for (const tabId of Object.keys(KB_PANE_DEFAULTS)) {
						const row = parsed[tabId];
						if (isPlainObject(row) !== true) continue;
						const fallback = kbPaneDefault(tabId);
						result[tabId] = {
							ratio: kbClampPaneRatio(typeof row.ratio === "number" ? row.ratio : fallback.ratio),
							height: kbClampPaneHeight(row.height) === null ? fallback.height : kbClampPaneHeight(row.height)
						};
					}
				} catch {
					/* 坏 token：忽略，用默认值 */
				}
			}
			return result;
		}

		function kbEncodePanePrefs(prefs) {
			return KB_PANE_TOKEN + encodeURIComponent(JSON.stringify(prefs));
		}

		function kbReplacePaneToken(pins, prefs) {
			const list = Array.isArray(pins) ? pins.filter((entry) => typeof entry !== "string" || entry.startsWith(KB_PANE_TOKEN) !== true) : [];
			list.push(kbEncodePanePrefs(prefs));
			return list;
		}
		/**
		 * 图页保存 view.json 时，pins 是整包覆盖的；必须把 kbsplit 哨兵带上，
		 * 否则「拖过分栏 → 再动节点图显示设置」会把分栏位置冲掉。
		 * 已加载过 KB 偏好就写最新值，否则原样保留文件里已有的那一条。
		 */
		function kbPanePinsForView(pins) {
			const existing = Array.isArray(pins) ? pins.filter((entry) => typeof entry === "string" && entry.startsWith(KB_PANE_TOKEN)) : [];
			if (kbPaneStore.loaded === true && Object.keys(kbPaneStore.prefs).length > 0) return [kbEncodePanePrefs(kbPaneStore.prefs)];
			return existing.slice(0, 1);
		}

		const kbPaneStore = {
			loaded: false,
			loading: null,
			prefs: {},
			pins: null,
			listeners: new Set(),
			timer: null,
			saving: false
		};

		function kbPaneNotify() {
			for (const listener of [...kbPaneStore.listeners]) {
				try {
					listener(kbPaneStore.prefs);
				} catch (error) {
					console.warn("[knowledge-base] pane listener failed:", error);
				}
			}
		}

		function kbLoadPanePrefs() {
			if (kbPaneStore.loaded === true) return Promise.resolve(kbPaneStore.prefs);
			if (kbPaneStore.loading !== null) return kbPaneStore.loading;
			kbPaneStore.loading = fetchView()
				.then((payload) => {
					const state = payload !== null && payload !== undefined && isPlainObject(payload.state) ? payload.state : {};
					const pins = Array.isArray(state.pins) ? state.pins : [];
					kbPaneStore.pins = pins;
					kbPaneStore.prefs = kbDecodePanePrefs(pins);
					kbPaneStore.loaded = true;
					kbPaneStore.loading = null;
					kbPaneNotify();
					return kbPaneStore.prefs;
				})
				.catch((error) => {
					/* 读不到 view.json 不是功能失败：分栏继续用默认值，只是不恢复上次位置。 */
					kbPaneStore.loaded = true;
					kbPaneStore.loading = null;
					console.warn("[knowledge-base] pane prefs load failed:", error);
					kbPaneNotify();
					return kbPaneStore.prefs;
				});
			return kbPaneStore.loading;
		}

		function kbSendPanePrefs() {
			if (kbPaneStore.timer !== null) {
				window.clearTimeout(kbPaneStore.timer);
				kbPaneStore.timer = null;
			}
			/* 正在保存时不要丢最后一次拖动：排一次短延迟，等这次请求落地后再写。 */
			if (kbPaneStore.saving === true) {
				kbPaneStore.timer = window.setTimeout(() => {
					kbPaneStore.timer = null;
					kbSendPanePrefs();
				}, 250);
				return;
			}
			kbPaneStore.saving = true;
			const pins = kbReplacePaneToken(kbPaneStore.pins, kbPaneStore.prefs);
			postJson("/view", { actor: WRITE_ACTOR, pins })
				.then((payload) => {
					const state = payload !== null && payload !== undefined && isPlainObject(payload.state) ? payload.state : null;
					if (state !== null && Array.isArray(state.pins)) kbPaneStore.pins = state.pins;
					else kbPaneStore.pins = pins;
				})
				.catch((error) => {
					console.warn("[knowledge-base] pane prefs save failed:", error);
				})
				.finally(() => {
					kbPaneStore.saving = false;
					/* 保存期间又拖动过：补一次，保证最后一次位置落盘。 */
					if (kbPaneStore.timer === null && kbPaneStore.saving === false) {
						/* no-op：下一次 set 会重新排期 */
					}
				});
		}

		function kbSetPanePref(tabId, patch) {
			const fallback = kbPaneDefault(tabId);
			const current = Object.assign({}, fallback, kbPaneStore.prefs[tabId]);
			const next = {
				ratio: patch !== null && patch !== undefined && Object.prototype.hasOwnProperty.call(patch, "ratio")
					? kbClampPaneRatio(patch.ratio)
					: kbClampPaneRatio(current.ratio),
				height: patch !== null && patch !== undefined && Object.prototype.hasOwnProperty.call(patch, "height")
					? (kbClampPaneHeight(patch.height) === null ? fallback.height : kbClampPaneHeight(patch.height))
					: (kbClampPaneHeight(current.height) === null ? fallback.height : kbClampPaneHeight(current.height))
			};
			kbPaneStore.prefs = Object.assign({}, kbPaneStore.prefs, { [tabId]: next });
			kbPaneNotify();
			if (kbPaneStore.timer !== null) window.clearTimeout(kbPaneStore.timer);
			kbPaneStore.timer = window.setTimeout(() => {
				kbPaneStore.timer = null;
				kbSendPanePrefs();
			}, 400);
		}

		function useKbPanePref(tabId) {
			const fallback = kbPaneDefault(tabId);
			const [pref, setPref] = React.useState(() => Object.assign({}, fallback, kbPaneStore.prefs[tabId]));
			React.useEffect(() => {
				let alive = true;
				const listener = () => {
					if (!alive) return;
					setPref(Object.assign({}, fallback, kbPaneStore.prefs[tabId]));
				};
				kbPaneStore.listeners.add(listener);
				kbLoadPanePrefs();
				return () => {
					alive = false;
					kbPaneStore.listeners.delete(listener);
				};
			}, [tabId]);
			const update = React.useCallback((patch) => {
				kbSetPanePref(tabId, patch);
			}, [tabId]);
			return [pref, update];
		}

		function KbSplitHandle(props) {
			const ratio = kbClampPaneRatio(props.ratio);
			const onDrag = typeof props.onDrag === "function" ? props.onDrag : null;
			const onReset = typeof props.onReset === "function" ? props.onReset : null;
			const minLeft = typeof props.minLeft === "number" ? props.minLeft : KB_PANE_MIN_LEFT;
			const minRight = typeof props.minRight === "number" ? props.minRight : KB_PANE_MIN_RIGHT;
			return h("div", {
				className: "kb-splitHandle",
				role: "separator",
				"aria-orientation": "vertical",
				"aria-valuemin": 0.1,
				"aria-valuemax": 0.9,
				"aria-valuenow": ratio,
				"aria-label": "拖动调整左右两栏宽度",
				tabIndex: 0,
				title: "拖动调整左右宽度（双击复位；聚焦后可用 ←/→）",
				onDoubleClick: () => { if (onReset !== null) onReset(); },
				onKeyDown: (event) => {
					if (onDrag === null) return;
					const step = event.shiftKey ? 0.08 : 0.02;
					if (event.key === "ArrowLeft") { event.preventDefault(); onDrag(kbClampPaneRatio(ratio - step)); }
					if (event.key === "ArrowRight") { event.preventDefault(); onDrag(kbClampPaneRatio(ratio + step)); }
				},
				onPointerDown: (event) => {
					if (onDrag === null) return;
					event.preventDefault();
					event.stopPropagation();
					const box = event.currentTarget && event.currentTarget.parentElement ? event.currentTarget.parentElement : null;
					const rect = box !== null && typeof box.getBoundingClientRect === "function" ? box.getBoundingClientRect() : null;
					const first = kbPaneRatioFromPointer({ clientX: event.clientX, rect, minLeft, minRight });
					if (first !== null) onDrag(first);
					const move = (moveEvent) => {
						const next = kbPaneRatioFromPointer({ clientX: moveEvent.clientX, rect, minLeft, minRight });
						if (next !== null) onDrag(next);
					};
					const end = () => {
						window.removeEventListener("pointermove", move);
						window.removeEventListener("pointerup", end);
						window.removeEventListener("pointercancel", end);
						document.body.style.cursor = "";
						document.body.style.userSelect = "";
					};
					document.body.style.cursor = "col-resize";
					document.body.style.userSelect = "none";
					window.addEventListener("pointermove", move);
					window.addEventListener("pointerup", end);
					window.addEventListener("pointercancel", end);
				}
			}, h("span", { className: "kb-splitGrip", "aria-hidden": "true" }, "⋮"));
		}

		function KbHeightHandle(props) {
			const height = kbClampPaneHeight(props.height);
			const current = height === null ? kbPaneDefault(props.tabId).height : height;
			const onResize = typeof props.onResize === "function" ? props.onResize : null;
			const onReset = typeof props.onReset === "function" ? props.onReset : null;
			return h("div", {
				className: "kb-splitHeightHandle",
				role: "separator",
				"aria-orientation": "horizontal",
				"aria-valuemin": KB_PANE_MIN_HEIGHT,
				"aria-valuemax": KB_PANE_MAX_HEIGHT,
				"aria-valuenow": current,
				"aria-label": "拖动调整分栏高度",
				tabIndex: 0,
				title: "上下拖动调整高度（双击复位；聚焦后可用 ↑/↓）",
				onDoubleClick: () => { if (onReset !== null) onReset(); },
				onKeyDown: (event) => {
					if (onResize === null) return;
					const step = event.shiftKey ? 64 : 24;
					if (event.key === "ArrowUp") { event.preventDefault(); onResize(kbClampPaneHeight(current - step)); }
					if (event.key === "ArrowDown") { event.preventDefault(); onResize(kbClampPaneHeight(current + step)); }
				},
				onPointerDown: (event) => {
					if (onResize === null) return;
					event.preventDefault();
					event.stopPropagation();
					const startY = event.clientY;
					const startHeight = current;
					const move = (moveEvent) => {
						onResize(kbClampPaneHeight(startHeight + (moveEvent.clientY - startY)));
					};
					const end = () => {
						window.removeEventListener("pointermove", move);
						window.removeEventListener("pointerup", end);
						window.removeEventListener("pointercancel", end);
						document.body.style.cursor = "";
						document.body.style.userSelect = "";
					};
					document.body.style.cursor = "row-resize";
					document.body.style.userSelect = "none";
					window.addEventListener("pointermove", move);
					window.addEventListener("pointerup", end);
					window.addEventListener("pointercancel", end);
				}
			}, h("span", { className: "kb-splitHeightGrip", "aria-hidden": "true" }));
		}

		/**
		 * 两栏等高分栏：左侧宽度 = ratio × 可用宽（再被 min-width 夹住），右侧 flex 填满。
		 * children 约定：[左, 右]；两栏都加 kb-splitColumn 类，高度由同一个 .kb-split 容器拉伸。
		 */
		function KbSplitPane(props) {
			const bag = isPlainObject(props) ? props : {};
			const tabId = typeof bag.tabId === "string" ? bag.tabId : "overview";
			const [pref, setPref] = useKbPanePref(tabId);
			/* 不用 React.Children：离线自检的 react 桩没有这个 API；多子节点时 children 本身就是数组。 */
			const kids = Array.isArray(bag.children)
				? bag.children.flat(Infinity).filter((child) => child !== null && child !== undefined)
				: (bag.children === undefined || bag.children === null ? [] : [bag.children]);
			const left = kids.length > 0 ? kids[0] : null;
			const right = kids.length > 1 ? kids[1] : null;
			const minLeft = typeof bag.minLeft === "number" ? bag.minLeft : KB_PANE_MIN_LEFT;
			const minRight = typeof bag.minRight === "number" ? bag.minRight : KB_PANE_MIN_RIGHT;
			const ratio = kbClampPaneRatio(pref.ratio);
			const height = kbClampPaneHeight(pref.height) === null ? kbPaneDefault(tabId).height : kbClampPaneHeight(pref.height);
			const boxRef = React.useRef(null);
			const drag = (next) => {
				const box = boxRef.current;
				const width = box !== null && typeof box.getBoundingClientRect === "function" ? box.getBoundingClientRect().width : 0;
				setPref({ ratio: kbClampPaneRatio(next, width, minLeft, minRight) });
			};
			const decorate = (node, columnClass, style) => {
				if (node === null || node === undefined) return null;
				const extra = [bag.paneClassName].filter((entry) => typeof entry === "string" && entry.length > 0).join(" ");
				if (typeof node !== "object" || node.props === undefined) {
					return h("div", { className: ("kb-splitColumn " + columnClass + " " + extra).trim(), style }, node);
				}
				return Object.assign({}, node, {
					props: Object.assign({}, node.props, {
						className: [node.props.className, "kb-splitColumn", columnClass, extra].filter((entry) => typeof entry === "string" && entry.length > 0).join(" "),
						style: Object.assign({}, node.props.style, style)
					})
				});
			};
			return h("div", { className: "kb-paneFrame " + (bag.frameClassName || ""), "data-kb-split": tabId },
				h("div", {
					className: "kb-split " + (bag.className || ""),
					ref: boxRef,
					style: { height: height + "px" }
				},
					/* 两栏都写 height:100%：等高不靠内容凑，直接由同一个容器高度决定。 */
					decorate(left, "kb-splitColumnLeft", { flexBasis: (ratio * 100) + "%", height: "100%" }),
					h(KbSplitHandle, {
						ratio,
						minLeft,
						minRight,
						onDrag: drag,
						onReset: () => setPref({ ratio: kbPaneDefault(tabId).ratio })
					}),
					decorate(right, "kb-splitColumnRight", { height: "100%" })
				),
				h(KbHeightHandle, {
					tabId,
					height,
					onResize: (next) => setPref({ height: next }),
					onReset: () => setPref({ height: kbPaneDefault(tabId).height })
				})
			);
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
		/** 文献库摘要查询计划 —— 没有摘要路径时 enabled=false，useKbQuery 不会发出 path="" 的 kb-entry 请求（宿主会 400）。 */
		function kbEntryQueryPlan(summaryPath) {
			const path = typeof summaryPath === "string" ? summaryPath : "";
			return { path, enabled: path.length > 0 };
		}
		function useKbQuery(name, params, deps, options) {
			const stateRef = React.useRef(null);
			if (stateRef.current === null) stateRef.current = { loading: true, data: null, error: null, at: 0 };
			const [state, setState] = React.useState(stateRef.current);
			const serialized = name + kbQueryString(params);
			const enabled = options === null || options === undefined || options.enabled !== false;
			const aliveRef = React.useRef(true);
			React.useEffect(() => () => {
				aliveRef.current = false;
			}, []);
			const run = React.useCallback((silent) => {
				if (enabled !== true) return () => {};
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
			}, [serialized, enabled]);
			React.useEffect(() => {
				if (enabled !== true) {
					setState((previous) => Object.assign({}, previous, { loading: false, error: null }));
					return undefined;
				}
				const cleanup = run(false);
				return () => {
					cleanup();
				};
			}, [serialized, enabled]);
			return [state, React.useCallback(() => run(false), [serialized, enabled])];
		}

		/* ------------------------------ 视觉原子 ------------------------------ */

		function KbButton(props) {
			const p = props === null || props === undefined ? {} : props;
			const attrs = {};
			for (const key of Object.keys(p)) if (key.startsWith("data-") === true) attrs[key] = p[key];
			return h("button", Object.assign({
				type: "button",
				className: "kb-button" + (p.tone ? " is-" + p.tone : "") + (p.active === true ? " is-active" : ""),
				disabled: p.disabled === true,
				onClick: p.onClick,
				title: p.title
			}, attrs), p.children);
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

		/* ------------------------------ Markdown（提升 1：极简阅读器移植） ------------------------------ */
		/*
		 * 语法子集（与独立版 standalone/app.js 的 renderMarkdown 等价；故意不扩大范围）：
		 *   块级：围栏代码 / 空行 / 标题 h1-h4 / 分隔线 / 单行引用 / 无序列表 / 有序列表 / 管道表 / 段落
		 *   行内：行内代码 / 加粗 / 斜体 / 链接（safeHref 白名单）
		 * 明确不支持：嵌套列表、任务列表、图片、脚注、原始 HTML、setext 标题、下划线强调、裸 URL、多行引用、
		 *   表格里的 \| 转义、代码块语言高亮。
		 * 安全：本文件走自建 vdom（React.createElement），**不使用 innerHTML**；链接只放行 http(s):// 与 #。
		 */
		function kbSafeHref(value) {
			const raw = String(value === null || value === undefined ? "" : value).trim();
			if (/^https?:\/\//i.test(raw)) return raw;
			if (raw.startsWith("#")) return raw;
			return null;
		}

		/** 原文对照行号引用 [Lxxxx] 解析与跳转降级（render / source 共用）。 */
		function kbParseLineRefToken(token) {
			const raw = String(token === null || token === undefined ? "" : token).trim();
			const match = /^\[\s*(?:text\s*)?L(\d+)(?:\s*[-–]\s*L?(\d+))?\s*\]$/i.exec(raw);
			if (match === null) return null;
			const start = Number(match[1]);
			const end = match[2] === undefined ? start : Number(match[2]);
			if (!Number.isFinite(start) || !Number.isFinite(end) || start < 1 || end < start) return null;
			return { start, end, label: raw };
		}

		function kbExtractLineRefs(text) {
			const raw = String(text === null || text === undefined ? "" : text);
			const pattern = /\[\s*(?:text\s*)?L(\d+)(?:\s*[-–]\s*L?(\d+))?\s*\]/gi;
			const refs = [];
			let match = pattern.exec(raw);
			while (match !== null) {
				const start = Number(match[1]);
				const end = match[2] === undefined ? start : Number(match[2]);
				if (Number.isFinite(start) && Number.isFinite(end) && start >= 1 && end >= start) refs.push({ start, end, label: match[0] });
				match = pattern.exec(raw);
			}
			return refs;
		}

		/** 左侧引用 / 段落 → 右侧原文的跳转决策。映射缺失或越界时明确降级（ok:false，不改 center/highlight）。 */
		function kbCompareJumpDecision(input) {
			const bag = isPlainObject(input) ? input : {};
			const ref = isPlainObject(bag.ref) ? bag.ref : null;
			const source = isPlainObject(bag.source) ? bag.source : null;
			if (ref === null) return { ok: false, tone: "warn", message: "映射缺失：该段落没有 [Lxxxx] 行号引用，未跳转。" };
			const start = Number(ref.start);
			const endRaw = ref.end === undefined || ref.end === null ? start : Number(ref.end);
			const end = Number.isFinite(endRaw) && endRaw >= start ? endRaw : start;
			if (!Number.isFinite(start) || !Number.isInteger(start) || !Number.isInteger(end) || start < 1) {
				return { ok: false, tone: "warn", message: "映射缺失：行号引用无效，未跳转。" };
			}
			const label = typeof ref.label === "string" && ref.label.length > 0 ? ref.label : ("[L" + String(start) + (end > start ? "-L" + String(end) : "") + "]");
			if (source === null) return { ok: false, tone: "warn", message: "右侧原文尚未加载，无法定位到 " + label + "（未跳转）。" };
			const kind = typeof source.kind === "string" ? source.kind : "";
			if (kind === "pdf") return { ok: false, tone: "warn", message: "映射缺失：右侧原文是 PDF 视图，没有逐行文本，无法跳到 " + label + "。" };
			if (kind.length > 0 && kind !== "text") {
				return { ok: false, tone: "warn", message: "映射缺失：当前右侧原文不是「提取文本」（当前 " + kind + "），摘要行号按提取文本编号，未跳转；请切回「提取文本」。" };
			}
			const total = typeof source.totalLines === "number" && Number.isFinite(source.totalLines) ? source.totalLines : 0;
			if (total <= 0) return { ok: false, tone: "warn", message: "映射缺失：右侧原文没有可用的逐行文本，未跳转。" };
			if (start > total || end > total) {
				return { ok: false, tone: "warn", message: "映射缺失：条目引用 " + label + " 超出右侧原文总行数（共 " + String(total) + " 行），未跳转。" };
			}
			return { ok: true, start, end, tone: "ok", message: "已在右侧定位到原文 L" + String(start) + (end > start ? "–L" + String(end) : "") + "（第 " + String(start) + (end > start ? "–" + String(end) : "") + " 行）" };
		}

		function kbLineRefNode(ref, onJump, options) {
			const opts = isPlainObject(options) ? options : {};
			const label = typeof ref.label === "string" && ref.label.length > 0 ? ref.label : ("[L" + String(ref.start) + (ref.end > ref.start ? "-L" + String(ref.end) : "") + "]");
			const rangeText = ref.end > ref.start ? "L" + String(ref.start) + "–L" + String(ref.end) : "L" + String(ref.start);
			return h("button", {
				key: opts.key,
				type: "button",
				className: "kb-ref" + (opts.code === true ? " kb-refCode" : ""),
				title: "跳到原文 " + rangeText,
				"data-line-ref": label,
				"data-ref-start": String(ref.start),
				"data-ref-end": String(ref.end),
				onClick: (event) => {
					if (opts.stop === true && event !== null && event !== undefined && typeof event.stopPropagation === "function") event.stopPropagation();
					if (typeof onJump === "function") onJump(ref.start, ref.end);
				}
			}, label);
		}

		/** 行内渲染：返回 vdom 节点 / 纯文本混排数组（没有 innerHTML 通道）。 */
		function renderKbInline(source, prefix, options) {
			const raw = String(source === null || source === undefined ? "" : source);
			const base = typeof prefix === "string" && prefix.length > 0 ? prefix : "kb-md-i";
			const opts = isPlainObject(options) ? options : {};
			const refsOn = opts.refs === true;
			const onJump = typeof opts.onJump === "function" ? opts.onJump : null;
			const out = [];
			let text = "";
			let index = 0;
			const flush = () => {
				if (text !== "") {
					out.push(text);
					text = "";
				}
			};
			while (index < raw.length) {
				const rest = raw.slice(index);
				const code = /^`([^`]+)`/.exec(rest);
				if (code !== null) {
					flush();
					if (refsOn) {
						const codeRef = kbParseLineRefToken(code[1]);
						if (codeRef !== null) {
							out.push(kbLineRefNode(codeRef, onJump, { key: base + "-r" + out.length, code: true }));
							index += code[0].length;
							continue;
						}
					}
					out.push(h("code", { key: base + "-c" + out.length, className: "kb-mdCode" }, code[1]));
					index += code[0].length;
					continue;
				}
				const bold = /^\*\*([^*]+)\*\*/.exec(rest);
				if (bold !== null) {
					flush();
					out.push(h("strong", { key: base + "-b" + out.length }, bold[1]));
					index += bold[0].length;
					continue;
				}
				const em = /^\*([^*]+)\*/.exec(rest);
				if (em !== null) {
					flush();
					out.push(h("em", { key: base + "-e" + out.length }, em[1]));
					index += em[0].length;
					continue;
				}
				const link = /^\[([^\]]+)\]\(([^)]*)\)/.exec(rest);
				if (link !== null) {
					flush();
					const href = kbSafeHref(link[2]);
					/* safeHref 为 null ⇒ 只输出 label 文本（与独立版一致，绝不放行 javascript:/data:）。 */
					out.push(href === null
						? link[1]
						: h("a", { key: base + "-a" + out.length, className: "kb-mdLink", href, target: "_blank", rel: "noopener noreferrer" }, link[1]));
					index += link[0].length;
					continue;
				}
				if (refsOn) {
					const refMatch = /^\[\s*(?:text\s*)?L(\d+)(?:\s*[-–]\s*L?(\d+))?\s*\]/i.exec(rest);
					if (refMatch !== null) {
						const plainRef = kbParseLineRefToken(refMatch[0]);
						if (plainRef !== null) {
							flush();
							out.push(kbLineRefNode(plainRef, onJump, { key: base + "-r" + out.length, code: true }));
							index += refMatch[0].length;
							continue;
						}
					}
				}
				text += raw[index];
				index += 1;
			}
			flush();
			return out;
		}

		/** 块级渲染：返回 vdom 数组（纯函数，可单测）；limit 按行截断，防长文档一次铺满。 */
		function renderKbMarkdownBlocks(source, limit, options) {
			const opts = isPlainObject(options) ? options : {};
			const refsOn = opts.refs === true;
			const onJump = typeof opts.onJump === "function" ? opts.onJump : null;
			const text = String(source === null || source === undefined ? "" : source).replace(/\r\n/g, "\n");
			const all = text.split("\n");
			const cap = typeof limit === "number" && Number.isFinite(limit) && limit >= 0 ? Math.min(all.length, Math.floor(limit)) : all.length;
			const lines = all.slice(0, cap);
			const blocks = [];
			let paragraph = [];
			let list = null;
			let table = null;
			let code = null;
			let codeLines = [];
			const emit = (tag, props, children) => {
				blocks.push({ tag, props: Object.assign({ key: "kb-md-b" + blocks.length }, props || {}), children });
			};
			/* 点击左栏某一句 / 段落时，从该块文字里取行号引用跳右侧原文；无引用明确降级（不跳错位置）。 */
			const withRefClick = (tag, props, blockText, always) => {
				if (!refsOn || onJump === null) return props;
				const refs = kbExtractLineRefs(blockText);
				if (refs.length > 0) {
					const ref = refs[0];
					return Object.assign({}, props, {
						className: (typeof props.className === "string" && props.className.length > 0 ? props.className + " " : "") + "kb-refBlock",
						"data-ref-start": String(ref.start),
						"data-ref-end": String(ref.end),
						onClick: () => onJump(ref.start, ref.end)
					});
				}
				if (always === true && (tag === "p" || tag === "li" || tag === "blockquote")) {
					return Object.assign({}, props, { onClick: () => onJump(null) });
				}
				return props;
			};
			const emitParagraph = () => {
				if (paragraph.length === 0) return;
				const kids = [];
				paragraph.forEach((line, lineIndex) => {
					if (lineIndex > 0) kids.push(h("br", { key: "kb-md-br" + lineIndex }));
					for (const node of renderKbInline(line, "kb-md-p" + blocks.length + "-" + lineIndex, opts)) kids.push(node);
				});
				emit("p", withRefClick("p", { className: "kb-mdP" }, paragraph.join("\n"), true), kids);
				paragraph = [];
			};
			const emitList = () => {
				if (list === null) return;
				const items = list.items.map((item, itemIndex) => h("li", withRefClick("li", { key: "kb-md-li" + itemIndex }, item, true), renderKbInline(item, "kb-md-li" + blocks.length + "-" + itemIndex, opts)));
				emit(list.tag, { className: list.tag === "ul" ? "kb-mdUl" : "kb-mdOl" }, items);
				list = null;
			};
			const emitTable = () => {
				if (table === null) return;
				const head = table[0] || [];
				const body = table.slice(1).filter((row) => row.some((cell) => String(cell).trim() !== ""));
				const headCells = head.map((cell, cellIndex) => h("th", withRefClick("th", { key: "kb-md-th" + cellIndex }, String(cell).trim(), false), renderKbInline(String(cell).trim(), "kb-md-th" + blocks.length + "-" + cellIndex, opts)));
				const bodyRows = body.map((row, rowIndex) => h("tr", { key: "kb-md-tr" + rowIndex },
					row.map((cell, cellIndex) => h("td", withRefClick("td", { key: "kb-md-td" + cellIndex }, String(cell).trim(), false), renderKbInline(String(cell).trim(), "kb-md-td" + blocks.length + "-" + rowIndex + "-" + cellIndex, opts)))));
				emit("table", { className: "kb-mdTable" }, [
					h("thead", { key: "kb-md-thead" }, h("tr", { key: "kb-md-headrow" }, headCells)),
					h("tbody", { key: "kb-md-tbody" }, bodyRows)
				]);
				table = null;
			};
			const flushAll = () => {
				emitParagraph();
				emitList();
				emitTable();
			};
			const emitCode = () => {
				emit("pre", { className: "kb-mdPre" }, h("code", { key: "kb-md-code" }, codeLines.join("\n")));
				code = null;
				codeLines = [];
			};
			for (const line of lines) {
				if (code !== null) {
					if (/^\s*```/.test(line)) emitCode();
					else codeLines.push(line);
					continue;
				}
				if (/^\s*```/.test(line)) {
					flushAll();
					code = "```";
					continue;
				}
				if (/^\s*$/.test(line)) {
					flushAll();
					continue;
				}
				const heading = /^(#{1,4})\s+(.+)$/.exec(line);
				if (heading !== null) {
					flushAll();
					const level = Math.min(4, heading[1].length);
					emit("h" + level, withRefClick("h" + level, { className: "kb-mdH" + level }, heading[2], false), renderKbInline(heading[2], "kb-md-h" + blocks.length, opts));
					continue;
				}
				if (/^\s*(?:---|\*\*\*|___)\s*$/.test(line)) {
					flushAll();
					emit("hr", { className: "kb-mdHr" }, null);
					continue;
				}
				if (/^\s*>\s?/.test(line)) {
					flushAll();
					const quoteText = line.replace(/^\s*>\s?/, "");
					emit("blockquote", withRefClick("blockquote", { className: "kb-mdQuote" }, quoteText, true), renderKbInline(quoteText, "kb-md-q" + blocks.length, opts));
					continue;
				}
				if (/^\s*[-*+]\s+/.test(line)) {
					emitParagraph();
					emitTable();
					if (list === null || list.tag !== "ul") {
						emitList();
						list = { tag: "ul", items: [] };
					}
					list.items.push(line.replace(/^\s*[-*+]\s+/, ""));
					continue;
				}
				if (/^\s*\d+[.)]\s+/.test(line)) {
					emitParagraph();
					emitTable();
					if (list === null || list.tag !== "ol") {
						emitList();
						list = { tag: "ol", items: [] };
					}
					list.items.push(line.replace(/^\s*\d+[.)]\s+/, ""));
					continue;
				}
				if (/^\s*\|.*\|\s*$/.test(line)) {
					emitParagraph();
					emitList();
					const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
					/* 第二行全是 :?-{2,}:? ⇒ 分隔行，直接丢弃。 */
					if (cells.every((cell) => /^:?-{2,}:?$/.test(cell))) continue;
					if (table === null) table = [];
					table.push(cells);
					continue;
				}
				emitList();
				emitTable();
				paragraph.push(line);
			}
			if (code !== null) emitCode();
			flushAll();
			return blocks.map((block) => h(block.tag, block.props, block.children));
		}

		/** 兼容旧调用方：h(KbMarkdown, { text, limit }) —— 外层 .kb-md 与 data-kb-markdown 保持。 */
		function KbMarkdown(props) {
			const p = props === null || props === undefined ? {} : props;
			const className = "kb-md" + (typeof p.className === "string" && p.className.length > 0 ? " " + p.className : "");
			let blocks = null;
			try {
				blocks = renderKbMarkdownBlocks(p.text, p.limit, { refs: p.refs === true, onJump: p.onJump });
			} catch (error) {
				blocks = null;
			}
			if (blocks === null) {
				/* 安全网：解析器异常时回落到逐行纯文本（保留 .kb-mdTableRow 类，与旧实现同一口径）。 */
				const raw = typeof p.text === "string" ? p.text : "";
				const all = raw.split("\n");
				const cap = typeof p.limit === "number" ? Math.min(all.length, Math.max(0, Math.floor(p.limit))) : all.length;
				blocks = [h("div", { key: "kb-md-fallback", className: "kb-mdTableRow" }, all.slice(0, cap).join("\n"))];
			}
			return h("div", { className, "data-kb-markdown": "" }, blocks);
		}

		/* ------------------------------ 概览 ------------------------------ */

		/** 读取用户选中的 RIS/XML 文件；FileReader 缺失时明确失败，不静默当空文本。 */
		function kbReadTextFile(file) {
			return new Promise((resolve, reject) => {
				if (file !== null && file !== undefined && typeof file.text === "function") {
					file.text().then(resolve, reject);
					return;
				}
				if (typeof FileReader !== "function") {
					reject(new Error("浏览器不支持读取本地文件"));
					return;
				}
				const reader = new FileReader();
				reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
				reader.onerror = () => reject(new Error("读取文件失败"));
				reader.readAsText(file);
			});
		}

		/** R15-C1：「文献源」页签。只读宿主 /kb-sources，秘密只由设置页提交。 */
		function KbSourcesTab(props) {
			const bag = isPlainObject(props) ? props : {};
			/* initialState / initialPreview / initialSource 是离线自检的注入入口；运行时调用方不传。 */
			const [state, setState] = React.useState(() => (bag.initialState !== undefined && bag.initialState !== null ? bag.initialState : { loading: true, data: null, error: null }));
			const [preview, setPreview] = React.useState(() => (bag.initialPreview !== undefined && bag.initialPreview !== null ? bag.initialPreview : { loading: false, data: null, error: null }));
			const [collections, setCollections] = React.useState(() => (Array.isArray(bag.initialCollections) ? bag.initialCollections : []));
			const [activeSource, setActiveSource] = React.useState(typeof bag.initialSource === "string" ? bag.initialSource : "zotero");
			const [collection, setCollection] = React.useState(null);
			const [busy, setBusy] = React.useState(null);
			const [notice, setNotice] = React.useState(null);
			const [selectedItems, setSelectedItems] = React.useState([]);
			const [selectedCollections, setSelectedCollections] = React.useState([]);
			const [includePdf, setIncludePdf] = React.useState(false);
			const [importState, setImportState] = React.useState(() => (bag.initialImportState !== undefined && bag.initialImportState !== null ? bag.initialImportState : { loading: false, data: null, error: null }));
			const [pushState, setPushState] = React.useState({ loading: false, data: null, error: null });
			const [acquireState, setAcquireState] = React.useState({ busy: false, data: null, error: null });
			const [acquireSession, setAcquireSession] = React.useState({ busy: false, result: null });
			const [audit, setAudit] = React.useState(null);
			const [endnoteBatch, setEndnoteBatch] = React.useState(null);
			/* compare 对照、本地仅存勾选、推送/同步目标对话框、重复拦截横幅与本地拦截日志。 */
			const [compareState, setCompareState] = React.useState(() => kbInitialCompareState(bag.initialCompare));
			const [selectedLocalKeys, setSelectedLocalKeys] = React.useState([]);
			const [pushDialog, setPushDialog] = React.useState(null);
			const [syncDialog, setSyncDialog] = React.useState(null);
			const [duplicateBanner, setDuplicateBanner] = React.useState(() => kbInitialDuplicateBanner(bag.initialDuplicates));
			const [blockedLogs, setBlockedLogs] = React.useState(() => { const initial = kbInitialDuplicateBanner(bag.initialDuplicates); return initial === null ? [] : initial.logLines.slice(); });
			const [collapsedCollections, setCollapsedCollections] = React.useState(() => (Array.isArray(bag.initialCollapsed) ? bag.initialCollapsed : []));
			const [includeSubfolders, setIncludeSubfolders] = React.useState(true);
			const [autoSyncState, setAutoSyncState] = React.useState(() => (bag.initialAutoSyncState !== undefined && bag.initialAutoSyncState !== null ? bag.initialAutoSyncState : null));
			const aliveRef = React.useRef(true);
			const autoSyncSlotRef = React.useRef(null);
			const autoSyncKeyRef = React.useRef("");
			const cancelAutoSync = () => {
				const slot = autoSyncSlotRef.current;
				if (slot === null) return;
				slot.cancelled = true;
				if (slot.timer !== null && typeof clearTimeout === "function") clearTimeout(slot.timer);
				if (slot.controller !== null && typeof slot.controller.abort === "function") {
					try { slot.controller.abort(); } catch { /* ignore */ }
				}
				if (typeof slot.wake === "function") slot.wake();
				autoSyncSlotRef.current = null;
			};
			React.useEffect(() => () => { aliveRef.current = false; cancelAutoSync(); }, []);
			const load = React.useCallback((options) => {
				const opts = isPlainObject(options) ? options : {};
				const requestOpts = opts.signal !== undefined && opts.signal !== null ? { signal: opts.signal } : undefined;
				setState((prev) => ({ loading: true, data: prev.data, error: null }));
				const request = requestOpts === undefined ? fetchJson(KB_SOURCES_PATH) : fetchJson(KB_SOURCES_PATH, requestOpts);
				return request.then((data) => {
					if (aliveRef.current === false) return data;
					setState({ loading: false, data, error: null });
					return data;
				}, (error) => {
					if (aliveRef.current !== false) {
						if (opts.silent === true) setState((prev) => (prev.loading === true ? { loading: false, data: prev.data, error: prev.error } : prev));
						else setState({ loading: false, data: null, error: error && error.message ? error.message : String(error) });
					}
					if (opts.strict === true) throw error;
				});
			}, []);
			const loadPreview = React.useCallback((source, collectionId, includeSub, options) => {
				if (source === "endnote") {
					setPreview({ loading: false, data: { items: [] }, error: null });
					return Promise.resolve();
				}
				const opts = isPlainObject(options) ? options : {};
				const requestOpts = opts.signal !== undefined && opts.signal !== null ? { signal: opts.signal } : undefined;
				const base = source === "zotero" ? "/zotero/items" : "/mendeley/documents";
				const query = "?limit=50"
					+ (collectionId === null ? "" : (source === "zotero" ? "&collection=" : "&folder=") + encodeURIComponent(collectionId))
					+ (collectionId !== null && includeSub === true ? "&recursive=1" : "");
				setPreview((prev) => ({ loading: true, data: prev.data, error: null }));
				const request = requestOpts === undefined ? fetchJson(KB_SOURCES_PATH + base + query) : fetchJson(KB_SOURCES_PATH + base + query, requestOpts);
				return request.then((data) => {
					if (aliveRef.current === false) return data;
					setPreview({ loading: false, data, error: null });
					return data;
				}, (error) => {
					if (aliveRef.current !== false) {
						if (opts.silent === true) setPreview((prev) => (prev.loading === true ? { loading: false, data: prev.data, error: prev.error } : prev));
						else setPreview({ loading: false, data: null, error: error && error.message ? error.message : String(error) });
					}
					if (opts.strict === true) throw error;
				});
			}, []);
			const loadCollections = React.useCallback((source, options) => {
				if (source === "endnote") { setCollections([]); return Promise.resolve(); }
				const opts = isPlainObject(options) ? options : {};
				const requestOpts = opts.signal !== undefined && opts.signal !== null ? { signal: opts.signal } : undefined;
				const base = source === "zotero" ? "/zotero/collections" : "/mendeley/folders";
				const query = source === "mendeley" ? "?all=true&limit=100" : "?limit=100";
				const request = requestOpts === undefined ? fetchJson(KB_SOURCES_PATH + base + query) : fetchJson(KB_SOURCES_PATH + base + query, requestOpts);
				return request.then((data) => {
					if (aliveRef.current === false) return data;
					const doc = kbSourcesDocument(data);
					const tree = Array.isArray(doc.tree) ? doc.tree : [];
					const flat = Array.isArray(doc.collections) ? doc.collections : (Array.isArray(doc.folders) ? doc.folders : []);
					setCollections(kbSourceCollectionRows({ collections: flat, tree }));
					return data;
				}, (error) => {
					if (aliveRef.current !== false && opts.silent !== true) setCollections([]);
					if (opts.strict === true) throw error;
				});
			}, []);
			const loadAudit = React.useCallback(() => {
				return fetchJson(KB_SOURCES_PATH + "/sync/audit?limit=20").then((data) => {
					if (aliveRef.current !== false) setAudit(kbSourceAuditRows(data));
				}, () => { if (aliveRef.current !== false) setAudit([]); });
			}, []);
			const loadCompare = React.useCallback((source, options) => {
				const id = asText(source);
				if (id === null || id.length === 0) return Promise.resolve(null);
				const opts = isPlainObject(options) ? options : {};
				let query = "?source=" + encodeURIComponent(id);
				if (id === "endnote" && typeof endnoteBatch === "string" && endnoteBatch.length > 0) query += "&batch=" + encodeURIComponent(endnoteBatch);
				setCompareState((prev) => ({ loading: true, data: prev.data, error: null }));
				return fetchJson(KB_SOURCES_PATH + "/compare" + query).then((data) => {
					if (aliveRef.current !== false) setCompareState({ loading: false, data, error: null });
					return data;
				}, (error) => {
					if (aliveRef.current !== false && opts.silent !== true) {
						setCompareState((prev) => ({ loading: false, data: prev.data, error: error && error.message ? error.message : String(error) }));
					}
					return null;
				});
			}, [endnoteBatch]);
			React.useEffect(() => { load(); loadAudit(); }, [load, loadAudit]);
			const cards = kbSourceCards(state.data);
			const initial = cards.find((card) => card.configured === true) ?? cards[0];
			React.useEffect(() => {
				if (state.loading === true) return;
				if (activeSource === "zotero" && initial !== undefined && initial.id !== "zotero") setActiveSource(initial.id);
			}, [state.loading, initial === undefined ? "" : initial.id]);
			React.useEffect(() => {
				if (state.loading === true) return;
				if (activeSource === "endnote") { setCollections([]); return; }
				const active = cards.find((card) => card.id === activeSource);
				if (active === undefined || active.configured !== true) { setCollections([]); return; }
				loadCollections(activeSource);
			}, [state.loading, state.data, activeSource, loadCollections]);
			React.useEffect(() => {
				if (state.loading === true) return;
				if (activeSource === "endnote") return;
				const active = cards.find((card) => card.id === activeSource);
				if (active !== undefined && active.configured !== true) {
					setPreview({ loading: false, data: { items: [] }, error: null });
					return;
				}
				loadPreview(activeSource, collection, includeSubfolders);
			}, [state.loading, state.data, activeSource, collection, includeSubfolders, loadPreview]);
			React.useEffect(() => {
				setSelectedItems([]);
				setSelectedCollections([]);
				setSelectedLocalKeys([]);
				setPushDialog(null);
				setSyncDialog(null);
				setDuplicateBanner(null);
				setBlockedLogs([]);
				setCompareState({ loading: false, data: null, error: null });
				setImportState({ loading: false, data: null, error: null });
				setPushState({ loading: false, data: null, error: null });
				setAcquireState({ busy: false, data: null, error: null });
				setAcquireSession({ busy: false, result: null });
				setEndnoteBatch(null);
				setCollapsedCollections([]);
			}, [activeSource]);
			const activeCard = cards.find((card) => card.id === activeSource) ?? cards[0];
			const rows = kbSourcePreviewRows(preview.data);
			const sourceLogEntries = activeCard !== undefined && Array.isArray(activeCard.logs) && activeCard.logs.length > 0
				? activeCard.logs
				: (isPlainObject(state.data) && isPlainObject(state.data.logs) && Array.isArray(state.data.logs[activeSource]) ? state.data.logs[activeSource] : []);
			const logs = kbSourceLogRows({ logs: sourceLogEntries });
			const compare = React.useMemo(() => kbSourceCompareModel(compareState.data), [compareState.data]);
			const localCompareRows = React.useMemo(() => kbSourceLocalCompareRows(compare), [compare]);
			const localOnlyKeys = React.useMemo(() => kbSourceLocalOnlyKeys(compare), [compare]);
			const cloudKeys = React.useMemo(() => kbSourceCloudKeys(compare), [compare]);
			const previewSelect = React.useMemo(() => kbSourcePreviewSelectAllKeys(compare, collection, rows), [compare, collection, rows]);
			const globalCloudKeys = cloudKeys.length > 0 ? cloudKeys : previewSelect.keys;
			const globalSelectState = kbSourceSelectionState(globalCloudKeys, selectedItems);
			const previewSelectState = kbSourceSelectionState(previewSelect.keys, selectedItems);
			const localSelectState = kbSourceSelectionState(localOnlyKeys, selectedLocalKeys);
			const activeWriteMode = kbSourcePushMode(activeSource, activeCard);
			const activeWriteEnabled = kbSourceWriteEnabled(activeCard);
			/* 导入结果渲染视图（batch:null/全拦截安全兜底，不读 null counts）。 */
			const importResultView = importState.data === null ? null : kbSourceImportResultView(importState.data);
			const visibleCollections = kbSourceVisibleCollectionRows(collections, collapsedCollections);
			const autoSyncText = kbSourceAutoSyncText(autoSyncState);
			React.useEffect(() => {
				if (state.loading === true) return;
				if (activeSource !== "endnote") {
					const active = cards.find((card) => card.id === activeSource);
					if (active === undefined || active.configured !== true) {
						setCompareState({ loading: false, data: null, error: null });
						return;
					}
				}
				loadCompare(activeSource);
			}, [state.loading, state.data, activeSource, endnoteBatch, loadCompare]);
			const toggleCollapse = (id) => {
				setCollapsedCollections((prev) => (prev.includes(id) ? prev.filter((entry) => entry !== id) : prev.concat([id])));
			};
			/* 切换到文献源页签（组件挂载/配置就绪）时自动同步一次；最多 6 次、每次 10 秒超时。
			   同一来源只启动一次（autoSyncKeyRef），新来源先取消旧槽位，卸载清理副作用。 */
			React.useEffect(() => {
				if (state.loading === true) return;
				if (activeSource === "endnote" || activeCard === undefined || activeCard.id !== activeSource) return;
				if (activeCard.configured !== true) {
					if (autoSyncKeyRef.current !== activeSource) {
						autoSyncKeyRef.current = activeSource;
						cancelAutoSync();
						setAutoSyncState({ phase: "skipped", message: "当前来源未配置或仅本地文件，不自动同步。", maxAttempts: KB_SOURCE_AUTO_SYNC_MAX_ATTEMPTS, timeoutMs: KB_SOURCE_AUTO_SYNC_TIMEOUT_MS });
					}
					return;
				}
				if (autoSyncKeyRef.current === activeSource) return;
				autoSyncKeyRef.current = activeSource;
				cancelAutoSync();
				const slot = { cancelled: false, controller: null, timer: null, wake: null };
				autoSyncSlotRef.current = slot;
				const sourceId = activeSource;
				const isCancelled = () => slot.cancelled === true || aliveRef.current === false || autoSyncSlotRef.current !== slot;
				kbSourceAutoSync({
					maxAttempts: KB_SOURCE_AUTO_SYNC_MAX_ATTEMPTS,
					timeoutMs: KB_SOURCE_AUTO_SYNC_TIMEOUT_MS,
					retryDelayMs: KB_SOURCE_AUTO_SYNC_RETRY_DELAY_MS,
					onController: (controller) => { slot.controller = controller; },
					onStatus: (status) => { if (!isCancelled()) setAutoSyncState(Object.assign({}, status, { source: sourceId })); },
					isCancelled,
					sleep: (ms) => new Promise((resolve) => {
						if (isCancelled()) { resolve(); return; }
						const timer = setTimeout(() => { slot.timer = null; slot.wake = null; resolve(); }, ms);
						slot.timer = timer;
						slot.wake = () => {
							if (slot.timer !== null) clearTimeout(slot.timer);
							slot.timer = null;
							slot.wake = null;
							resolve();
						};
					}),
					run: ({ signal }) => Promise.all([
						load({ signal, strict: true, silent: true }),
						loadCollections(sourceId, { signal, strict: true, silent: true }),
						loadPreview(sourceId, collection, includeSubfolders, { signal, strict: true, silent: true })
					])
				}).then((outcome) => {
					if (autoSyncSlotRef.current === slot) autoSyncSlotRef.current = null;
					if (isCancelled()) return;
					if (outcome.ok === true) loadAudit();
				});
			}, [state.loading, state.data, activeSource, activeCard === undefined ? "" : activeCard.id, activeCard === undefined ? false : activeCard.configured, collection, includeSubfolders]);
			const runAction = (action, sourceId) => {
				if (busy !== null) return;
				if (action === "sync") { cancelAutoSync(); autoSyncKeyRef.current = sourceId; }
				setBusy(action + ":" + sourceId);
				setNotice(null);
				const request = action === "sync"
					? Promise.all([load(), loadCollections(sourceId), loadPreview(sourceId, collection, includeSubfolders)]).then(() => ({ ok: true, data: { message: "已刷新来源、集合与预览" } }))
					: (action === "test" && sourceId === "mendeley"
						? fetchJson(KB_SOURCES_PATH + "/mendeley/folders?limit=1")
						: postJson(kbSourceActionPath(sourceId, action), action === "disconnect" ? { source: sourceId } : { source: sourceId }));
				request.then((body) => {
					if (aliveRef.current === false) return;
					const data = kbSourcesDocument(body);
					const summary = asText(data.message) ?? asText(data.summary) ?? (action === "test" ? "连接测试通过" : action === "sync" ? "已刷新来源、集合与预览" : "已断开");
					setNotice({ tone: "ok", text: summary });
					load();
					loadCollections(sourceId);
					loadPreview(sourceId, collection, includeSubfolders);
				}, (error) => {
					if (aliveRef.current === false) return;
					setNotice({ tone: "danger", text: (action === "test" ? "连接测试失败：" : action === "sync" ? "同步失败：" : "断开失败：") + (error && error.message ? error.message : String(error)) });
				}).finally(() => { if (aliveRef.current !== false) setBusy(null); });
			};
			const toggleSelected = (setter, id) => {
				setter((prev) => prev.includes(id) ? prev.filter((entry) => entry !== id) : prev.concat([id]));
			};
			const acquireSelected = () => {
				if (busy !== null) return;
				const selectedRows = rows.filter((row) => selectedItems.includes(row.key));
				if (selectedRows.length !== 1) {
					setAcquireState({ busy: false, data: null, error: "一次只能获取一篇：请只勾选一个条目（宿主 /acquire 非批量）" });
					return;
				}
				const row = selectedRows[0];
				const identifier = row.doi !== null ? row.doi : (row.paperId !== null ? "paper:" + row.paperId : null);
				if (identifier === null) {
					setAcquireState({ busy: false, data: null, error: "该条目没有 DOI/paperId，无法自动获取；请用「入库管理 → 上传 PDF」" });
					return;
				}
				setBusy("acquire");
				setAcquireState({ busy: true, data: null, error: null });
				setAcquireSession({ busy: false, result: null });
				postJson(KB_SOURCES_PATH + "/acquire", { identifier }).then((body) => {
					if (aliveRef.current === false) return;
					const data = kbAcquireResultModel(body);
					if (data.found !== true) {
						setAcquireState({ busy: false, data: null, error: "宿主没有返回已获取的全文" });
						return;
					}
					setAcquireState({ busy: false, data, error: null });
					setNotice({ tone: "ok", text: data.reused === true ? "已复用本地 PDF" : "已获取全文；尚未入库" });
					loadAudit();
				}, (error) => {
					if (aliveRef.current === false) return;
					const failure = kbAcquireFailureModel(error);
					setAcquireState({ busy: false, data: null, error: "[" + failure.code + "] " + failure.message, manualUpload: failure.manualUpload, path: failure.path });
					setNotice({ tone: "danger", text: "获取全文失败：[" + failure.code + "]" });
				}).finally(() => { if (aliveRef.current !== false) setBusy(null); });
			};
			const startAcquireSession = () => {
				if (acquireSession.busy === true) return;
				const paperId = asText(acquireState.data && acquireState.data.paperId);
				if (paperId === null) return;
				setAcquireSession({ busy: true, result: null });
				postIngestSession(ingestSessionPayload(paperId, { status: "absent" })).then(async (body) => {
					if (aliveRef.current === false) return;
					const data = body !== null && typeof body === "object" ? body : {};
					const started = await kbStartSessionDraft(data.workspaceId, data.prompt, data.preset);
					if (aliveRef.current !== false) setAcquireSession({ busy: false, result: ingestSessionResultModel(data, started) });
				}, (error) => {
					if (aliveRef.current !== false) setAcquireSession({ busy: false, result: { tone: "warn", text: "生成入库草稿失败：" + (error && error.message ? error.message : String(error)), prompt: "", workspaceId: "", preset: "kb-curator-ptc" } });
				});
			};
			const showBlocked = (payloads) => {
				const models = [];
				for (const payload of Array.isArray(payloads) ? payloads : [payloads]) {
					if (payload === null || payload === undefined) continue;
					if (isPlainObject(payload) && Array.isArray(payload.items) && Array.isArray(payload.lines)) { if (payload.items.length > 0) models.push(payload); continue; }
					const model = kbSourceDuplicateBlockedModel(payload);
					if (model.count > 0) models.push(model);
				}
				const merged = kbSourceDuplicateMerge(models);
				if (merged.count > 0) {
					setDuplicateBanner(merged);
					setBlockedLogs((prev) => {
						const next = prev.slice();
						for (const line of merged.logLines) if (!next.includes(line)) next.unshift(line);
						return next.slice(0, 20);
					});
					return merged;
				}
				return null;
			};
			const toggleKeysSelection = (keys, checked, setter) => {
				const list = [...new Set((Array.isArray(keys) ? keys : []).filter((key) => typeof key === "string" && key.length > 0))];
				setter((prev) => {
					const current = new Set(prev);
					if (checked === true) for (const key of list) current.add(key);
					else for (const key of list) current.delete(key);
					return Array.from(current);
				});
			};
			const openPushDialog = (rowsArg) => {
				if (busy !== null) return;
				if (activeSource !== "mendeley") { setNotice({ tone: "danger", text: activeWriteMode.reason ?? "当前来源不支持写入云端" }); return; }
				if (activeWriteEnabled !== true) { setNotice({ tone: "danger", text: activeWriteMode.reason ?? "Mendeley 写回未启用（writeEnabled=false）" }); return; }
				const targetRows = (Array.isArray(rowsArg) ? rowsArg : []).filter((row) => isPlainObject(row) && row.status !== "ambiguous");
				if (targetRows.length === 0) { setPushState({ loading: false, data: null, error: "请先勾选/选择要写回 Mendeley（云端）的条目" }); return; }
				setPushDialog({ rows: targetRows, folderId: null, folders: [], loadingFolders: true, error: null });
				fetchJson(KB_SOURCES_PATH + "/mendeley/folders?all=true&limit=100").then((data) => {
					if (aliveRef.current === false) return;
					setPushDialog((prev) => prev === null ? prev : Object.assign({}, prev, { folders: kbSourceFolderOptions(data), loadingFolders: false }));
				}, (error) => {
					if (aliveRef.current === false) return;
					setPushDialog((prev) => prev === null ? prev : Object.assign({}, prev, { loadingFolders: false, error: "读取 Mendeley 文件夹失败：" + (error && error.message ? error.message : String(error)) }));
				});
			};
			const confirmPush = () => {
				if (busy !== null || pushDialog === null) return;
				const base = kbSourcePushPayload(pushDialog.rows, ["kb-sources"]);
				if (base.items.length === 0) { setPushDialog((prev) => prev === null ? prev : Object.assign({}, prev, { error: "所选条目缺少 DOI/标题/paper，无法写回 Mendeley" })); return; }
				setBusy("source-push");
				setPushState({ loading: true, data: null, error: null });
				const precheck = postJson(KB_SOURCES_PATH + "/duplicate-check", { source: "mendeley", direction: "to_cloud", items: base.items })
					.then((body) => kbSourceDuplicateBlockedModel(body), () => null);
				const payload = Object.assign({}, base, { dryRun: false });
				if (typeof pushDialog.folderId === "string" && pushDialog.folderId.length > 0) payload.folder = pushDialog.folderId;
				const pushRequest = postJson(KB_SOURCES_PATH + "/mendeley/push", payload)
					.then((body) => ({ ok: true, body }), (error) => ({ ok: false, error }));
				Promise.all([precheck, pushRequest]).then(([pre, result]) => {
					if (aliveRef.current === false) return;
					if (result.ok !== true) {
						const error = result.error || {};
						const code = error.code ? error.code : "push_failed";
						const reason = code === "write_disabled"
							? "Mendeley 写回未启用（宿主 config.writeEnabled=false，默认关闭）；请由用户在配置中显式开启后再试。"
							: (error.message ? error.message : String(error));
						setPushState({ loading: false, data: null, error: "[" + code + "] " + reason });
						setNotice({ tone: "danger", text: "写回 Mendeley（云端）失败：[" + code + "] " + reason });
						setPushDialog((prev) => prev === null ? prev : Object.assign({}, prev, { error: "[" + code + "] " + reason }));
						return;
					}
					const data = kbSourcesDocument(result.body);
					setPushState({ loading: false, data, error: null });
					setPushDialog(null);
					const merged = showBlocked([pre, kbSourceDuplicateBlockedModel(data)]);
					const counts = isPlainObject(data.counts) ? data.counts : {};
					const blockedCount = asNumber(counts.blocked) ?? (merged === null ? 0 : merged.count);
					if (merged === null) {
						setDuplicateBanner(null);
						setNotice({ tone: "ok", text: "写回 Mendeley（云端）完成：created " + String(asNumber(counts.created) ?? 0) + " · blocked 0" });
					} else {
						setNotice({ tone: "danger", text: "写回 Mendeley（云端）有 " + String(blockedCount) + " 条被拦截（重复/歧义）；未写入云端，见上方横幅与最近日志。" });
					}
					load(); loadAudit(); loadCompare(activeSource);
				}).finally(() => { if (aliveRef.current !== false) setBusy(null); });
			};
			const openSyncDialog = (keysArg) => {
				if (busy !== null) return;
				if (activeSource === "endnote") { setNotice({ tone: "danger", text: "EndNote 无云 API；云端集合只能来自已导入的 RIS/XML 阶段，请使用导入预览流程。" }); return; }
				const keys = [...new Set((Array.isArray(keysArg) ? keysArg : []).filter((key) => typeof key === "string" && key.length > 0))];
				if (keys.length === 0) { setNotice({ tone: "danger", text: "请先勾选要同步到本地的云端条目" }); return; }
				setSyncDialog({ keys, inboxDir: KB_SOURCE_INBOX_DEFAULT, error: null });
			};
			const confirmSyncLocal = () => {
				if (busy !== null || syncDialog === null) return;
				const built = kbSourceSyncLocalPayload(activeSource, syncDialog.keys, includePdf, syncDialog.inboxDir);
				if (built.ok !== true) { setSyncDialog((prev) => prev === null ? prev : Object.assign({}, prev, { error: built.error })); return; }
				setBusy("sync-local");
				setImportState({ loading: true, data: null, error: null });
				const checkItems = syncDialog.keys.map((key) => {
					const cloud = compare.cloudByKey.get(key);
					const previewRow = rows.find((row) => row.key === key);
					return kbSourceCheckItem(Object.assign({}, previewRow === undefined ? {} : previewRow, cloud === undefined ? {} : cloud));
				}).filter((item) => asText(item.title) !== undefined || asText(item.doi) !== undefined);
				const precheck = checkItems.length > 0
					? postJson(KB_SOURCES_PATH + "/duplicate-check", { source: activeSource, direction: "to_local", items: checkItems }).then((body) => kbSourceDuplicateBlockedModel(body), () => null)
					: Promise.resolve(null);
				const importRequest = postJson(KB_SOURCES_PATH + "/" + activeSource + "/import", built.payload)
					.then((body) => ({ ok: true, body }), (error) => ({ ok: false, error }));
				Promise.all([precheck, importRequest]).then(([pre, result]) => {
					if (aliveRef.current === false) return;
					if (result.ok !== true) {
						const error = result.error || {};
						const code = error.code ? error.code : "import_failed";
						const message = "[" + code + "] " + (error.message ? error.message : String(error));
						setImportState({ loading: false, data: null, error: message });
						setNotice({ tone: "danger", text: "同步到本地失败：" + message });
						setSyncDialog((prev) => prev === null ? prev : Object.assign({}, prev, { error: message }));
						return;
					}
					const parsed = kbSourceImportResult(result.body);
					setImportState({ loading: false, data: parsed, error: null });
					setSyncDialog(null);
					const merged = showBlocked([pre, parsed.blockedModel]);
					if (merged === null) {
						setDuplicateBanner(null);
						setNotice({ tone: "ok", text: "同步到本地完成：入预览队列 " + String(parsed.imported) + " 条 · PDF " + String(parsed.downloaded) + " · inbox " + String(parsed.inboxDir ?? built.payload.inboxDir) });
					} else {
						setNotice({ tone: "danger", text: "同步到本地：" + String(merged.count) + " 条被拦截（本地已有/歧义）；未下载 PDF、未入预览队列，见上方横幅与最近日志。" });
					}
					load(); loadAudit(); loadCompare(activeSource);
				}).finally(() => { if (aliveRef.current !== false) setBusy(null); });
			};
			const importSelected = () => {
				if (busy !== null) return;
				const requests = kbSourceImportRequests(activeSource, selectedItems, selectedCollections, includePdf, { recursive: includeSubfolders });
				if (requests.length === 0) {
					setImportState({ loading: false, data: null, error: "请先勾选条目或集合" });
					return;
				}
				setBusy("kb-import");
				setImportState({ loading: true, data: null, error: null });
				const precheckItems = selectedItems.map((key) => {
					const previewRow = rows.find((row) => row.key === key);
					const cloud = compare.cloudByKey.get(key);
					return kbSourceCheckItem(Object.assign({}, previewRow === undefined ? {} : previewRow, cloud === undefined ? {} : cloud));
				}).filter((item) => asText(item.title) !== undefined || asText(item.doi) !== undefined);
				const precheck = precheckItems.length > 0
					? postJson(KB_SOURCES_PATH + "/duplicate-check", { source: activeSource, direction: "to_local", items: precheckItems }).then((body) => kbSourceDuplicateBlockedModel(body), () => null)
					: Promise.resolve(null);
				const imports = Promise.all(requests.map((payload) => postJson(KB_SOURCES_PATH + "/" + activeSource + "/import", payload)
					.then((body) => ({ ok: true, body }), (error) => ({ ok: false, error }))));
				Promise.all([precheck, imports]).then(([pre, results]) => {
					if (aliveRef.current === false) return;
					const good = results.filter((entry) => entry.ok === true).map((entry) => kbSourceImportResult(entry.body));
					const bad = results.filter((entry) => entry.ok !== true).map((entry) => {
						const error = entry.error || {};
						return { code: error.code ?? "import_failed", message: error.message ?? String(error) };
					});
					const batches = good.map((entry) => entry.batch).filter((entry) => entry !== null);
					const imported = good.reduce((sum, entry) => sum + entry.imported, 0);
					const downloaded = good.reduce((sum, entry) => sum + entry.downloaded, 0);
					const failures = good.flatMap((entry) => entry.failures);
					const counts = batches.reduce((acc, batch) => {
						const source = isPlainObject(batch.counts) ? batch.counts : {};
						acc.new += asNumber(source.new) ?? 0;
						acc.existing += asNumber(source.existing) ?? 0;
						acc.ambiguous += asNumber(source.ambiguous) ?? 0;
						return acc;
					}, { new: 0, existing: 0, ambiguous: 0 });
					const merged = showBlocked([pre].concat(good.map((entry) => entry.blockedModel)));
					setImportState({ loading: false, error: null, data: { imported, downloaded, batches, failures, errors: bad, counts, blocked: merged === null ? [] : merged.items } });
					if (bad.length > 0) setNotice({ tone: "danger", text: "导入部分失败：" + bad.map((entry) => entry.code).join(" / ") });
					else if (merged !== null) setNotice({ tone: "danger", text: "导入到知识库：" + String(merged.count) + " 条被拦截（本地已有/歧义）；未加入预览队列、未下载 PDF，见上方横幅与最近日志。" });
					else { setDuplicateBanner(null); setNotice({ tone: "ok", text: "已加入预览队列 " + String(imported) + " 条；未写入知识库正文" }); }
					load(); loadAudit(); loadCompare(activeSource);
				}).finally(() => { if (aliveRef.current !== false) setBusy(null); });
			};
			const pushToMendeley = (rowsArg) => {
				if (busy !== null || activeSource !== "mendeley") return;
				const targetRows = Array.isArray(rowsArg) ? rowsArg : rows.filter((row) => selectedItems.includes(row.key));
				if (targetRows.length === 0) {
					setPushState({ loading: false, data: null, error: "请先勾选要写回 Mendeley（云端）的条目" });
					return;
				}
				openPushDialog(targetRows);
			};
			const importFile = (file) => {
				if (file === null || file === undefined) return;
				const format = /\.xml$/i.test(String(file.name || "")) ? "xml" : "ris";
				setBusy("import:endnote");
				setNotice(null);
				kbReadTextFile(file).then((content) => postJson(KB_SOURCES_PATH + "/endnote/preview", kbSourcesImportPayload(format, file.name, content)))
					.then((body) => {
						if (aliveRef.current === false) return;
						const data = kbSourcesDocument(body);
						const batch = isPlainObject(data.batch) ? data.batch : null;
						setEndnoteBatch(batch === null ? null : batch.id);
						setPreview({ loading: false, data: { items: batch !== null && Array.isArray(batch.entries) ? batch.entries : [] }, error: null });
						setImportState({ loading: false, error: null, data: { imported: batch === null ? 0 : (asNumber(batch.count) ?? 0), downloaded: 0, batches: batch === null ? [] : [batch], failures: [], errors: [], counts: batch !== null && isPlainObject(batch.counts) ? batch.counts : { new: 0, existing: 0, ambiguous: 0 } } });
						setNotice({ tone: "ok", text: "已加入 EndNote 预览队列" + (batch === null ? "" : "（batch " + batch.id.slice(0, 8) + "…）") + "；尚未写入知识库" });
						loadAudit();
						loadCompare("endnote");
					}, (error) => {
						if (aliveRef.current === false) return;
						setNotice({ tone: "danger", text: "导入失败：[" + ((error && error.code) || "import_failed") + "] " + (error && error.message ? error.message : String(error)) });
					}).finally(() => { if (aliveRef.current !== false) setBusy(null); });
			};
			if (state.loading === true && state.data === null) return h(KbLoading, null);
			if (state.error !== null) return h(KbErrorBox, { message: "文献源读取失败：" + state.error, onRetry: load });
			return h("div", { className: "kb-tab kb-sourcesTab", "data-role": "sources-tab" },
				h("div", { className: "kb-toolbar" },
					h("div", null, h("strong", null, "文献源"), h("span", { className: "kb-footNote" }, " 全部请求经宿主 /kb-sources；客户端不直连 Zotero / Mendeley。")),
					h(KbButton, { tone: "quiet", onClick: load }, "刷新状态")),
				duplicateBanner === null ? null : h("div", { className: "kb-sourceDuplicateBanner", "data-role": "source-duplicate-banner", role: "alert" },
					h("div", { className: "kb-sourceDuplicateBannerHead" },
						h("strong", null, "重复/歧义拦截（" + String(duplicateBanner.count) + " 条）"),
						h("button", { type: "button", className: "kb-button", "data-role": "source-duplicate-close", onClick: () => setDuplicateBanner(null) }, "关闭")),
					duplicateBanner.items.map((item, index) => h("div", { key: "dup-" + String(index), className: "kb-sourceDuplicateBannerLine", "data-role": "source-duplicate-line" }, duplicateBanner.lines[index] ?? item.title))),
				notice === null ? null : h("div", { className: "kb-notice is-" + (notice.tone === "danger" ? "danger" : "ok") }, notice.text),
				autoSyncText.length === 0 ? null : h("div", {
					className: "kb-notice " + (autoSyncState.phase === "failed" ? "is-danger" : (autoSyncState.phase === "ok" ? "is-ok" : "is-muted")),
					"data-role": "source-auto-sync",
					"data-phase": String(autoSyncState.phase ?? ""),
					"data-attempt": String(asNumber(autoSyncState.attempt) ?? 0),
					"data-max-attempts": String(asNumber(autoSyncState.maxAttempts) ?? KB_SOURCE_AUTO_SYNC_MAX_ATTEMPTS),
					"data-timeout-ms": String(asNumber(autoSyncState.timeoutMs) ?? KB_SOURCE_AUTO_SYNC_TIMEOUT_MS),
					role: "status"
				}, autoSyncText),
				h("div", { className: "kb-sourceGrid" }, cards.map((card) => h("button", {
					key: card.id,
					type: "button",
					className: "kb-sourceCard" + (card.id === activeSource ? " is-active" : ""),
					"data-role": "source-card",
					"data-source": card.id,
					"data-connected": card.configured === true ? "1" : "0",
					onClick: () => { setActiveSource(card.id); setCollection(null); }
				},
					h("span", { className: "kb-sourceCardHead" },
						h("strong", null, card.label),
						h("span", { className: "kb-sourceCardBadges" },
							card.id === "zotero" ? h(KbChip, { tone: "muted" }, "只读") : null,
							card.id === "mendeley" ? h(KbChip, { tone: card.writeEnabled === true ? "ok" : "muted" }, card.writeEnabled === true ? "写回开启" : "写回关闭") : null,
							h(KbChip, { tone: card.connected === true ? "ok" : (card.configured === true ? "warn" : "muted") }, card.connected === true ? "已连接" : (card.configured === true ? "已配置 / 待授权" : "未配置")))),
					h("span", { className: "kb-sourceCardMeta" }, card.libraryName ?? "未选择库"),
					h("span", { className: "kb-sourceCardMeta" }, "上次同步：" + (card.lastSync ?? "从未")),
					card.error === null ? null : h("span", { className: "kb-sourceCardError" }, card.error)
				))),
				h("div", { className: "kb-sourceLayout" },
					h("div", { className: "kb-sourceTree", "data-role": "source-collection-pane" },
						h("div", { className: "kb-sourceTreeHead" },
							h("div", { className: "kb-sectionTitle" }, "集合"),
							h("div", { className: "kb-sourceActions" },
								h("label", { className: "kb-check", title: "选中所有文件夹里的所有云端论文（独立于集合勾选；同步右侧预览复选框）" },
									h("input", {
										type: "checkbox",
										"data-role": "source-cloud-select-all",
										"data-indeterminate": globalSelectState.indeterminate ? "1" : "0",
										checked: globalSelectState.checked,
										ref: (node) => { if (node !== null && node !== undefined && typeof node === "object") node.indeterminate = globalSelectState.indeterminate === true; },
										onChange: (event) => toggleKeysSelection(globalCloudKeys, event.target.checked === true, setSelectedItems)
									}),
									h("span", null, "全选所有文件夹论文")),
								h("label", { className: "kb-check kb-sourceSubfolderChoice", title: "选择集合时递归加载其子文件夹内的条目" },
									h("input", {
										type: "checkbox",
										"data-role": "source-include-subfolders",
										checked: includeSubfolders === true,
										onChange: (event) => setIncludeSubfolders(event.target.checked === true)
									}),
									h("span", null, "含子文件夹")))),
						collections.length === 0
							? h("div", { className: "kb-empty" }, "暂无集合；连接后点「刷新状态」。")
							: h("div", { className: "kb-list kb-sourceTreeList kb-scroll", "data-role": "source-collection-tree", tabIndex: 0 }, visibleCollections.map((row) => {
								const collapsed = collapsedCollections.includes(row.id);
								return h("div", {
									key: row.id,
									className: "kb-sourceCollectionRow" + (row.hasChildren === true ? " has-children" : ""),
									"data-collection": row.id,
									"data-parent": row.parentId ?? "",
									"data-depth": String(row.depth),
									"data-collapsed": collapsed ? "1" : "0",
									style: { paddingLeft: String(row.depth * 14) + "px" }
								},
									/* 复选框左侧按 depth 绘制层级竖线（depth=0 不渲染）。 */
									row.depth > 0 ? h("span", {
										className: "kb-sourceCollectionGuides",
										"data-role": "source-collection-guides",
										"data-depth": String(row.depth),
										"aria-hidden": "true",
										style: { width: String(row.depth * 14) + "px" }
									}, Array.from({ length: row.depth }, (_, guideIndex) => h("span", { key: "guide-" + String(guideIndex), className: "kb-sourceCollectionGuide" }))) : null,
									row.hasChildren === true ? h("button", {
										type: "button",
										className: "kb-sourceCollectionToggle",
										"data-role": "source-collection-toggle",
										"data-collection": row.id,
										"aria-expanded": collapsed ? "false" : "true",
										"aria-label": (collapsed ? "展开" : "收起") + "子文件夹：" + row.name,
										title: collapsed ? "展开子文件夹" : "收起子文件夹",
										onClick: () => toggleCollapse(row.id)
									}, collapsed ? "▸" : "▾") : h("span", { className: "kb-sourceCollectionToggleSpacer", "aria-hidden": "true" }),
									h("input", {
										type: "checkbox",
										"data-role": "source-collection-select",
										"data-collection": row.id,
										checked: selectedCollections.includes(row.id),
										onChange: () => toggleSelected(setSelectedCollections, row.id)
									}),
									h("button", {
										type: "button",
										className: "kb-sourceCollection" + (collection === row.id ? " is-active" : ""),
										"data-role": "source-collection-open",
										"data-collection": row.id,
										title: Array.isArray(row.path) && row.path.length > 0 ? row.path.join(" / ") : row.name,
										onClick: () => setCollection(row.id)
									}, row.name + (row.count === null ? "" : " (" + row.count + ")")));
							}))),
					h("div", { className: "kb-sourcePreview", "data-role": "source-preview-pane" },
						h("div", { className: "kb-toolbar" },
							h("div", { className: "kb-sectionTitle", "data-role": "source-preview-title" }, "预览（" + String(rows.length) + "）"),
							h("span", { className: "kb-sourceActions" },
								h("label", { className: "kb-check", title: "选中当前文件夹内全部论文（按对照全量 key 派生，不只当前分页；跨文件夹保留已选）" },
									h("input", {
										type: "checkbox",
										"data-role": "source-preview-select-all",
										"data-indeterminate": previewSelectState.indeterminate ? "1" : "0",
										checked: previewSelectState.checked,
										ref: (node) => { if (node !== null && node !== undefined && typeof node === "object") node.indeterminate = previewSelectState.indeterminate === true; },
										onChange: (event) => toggleKeysSelection(previewSelect.keys, event.target.checked === true, setSelectedItems)
									}),
									h("span", null, "全选当前文件夹论文")),
								h("label", { className: "kb-check kb-sourcePdfChoice" },
									h("input", { type: "checkbox", "data-role": "source-include-pdf", checked: includePdf, onChange: (event) => setIncludePdf(event.target.checked) }),
									h("span", null, "同时获取 PDF")),
								activeCard.id === "zotero" ? h(KbChip, { tone: "muted" }, "只读 · 不写回") : null,
								activeCard.id !== "endnote" ? h(KbButton, {
									tone: "quiet",
									disabled: busy !== null || selectedItems.length !== 1,
									onClick: acquireSelected,
									title: "单篇：POST /kb-sources/acquire；只使用合法 OA / 机构订阅，不启用 gray/Sci-Hub/Tor"
								}, busy === "acquire" ? "获取中…" : "获取全文（插件）") : null,
								activeCard.id !== "endnote" ? h(KbButton, {
									tone: "primary",
									disabled: busy !== null || (selectedItems.length === 0 && selectedCollections.length === 0),
									onClick: importSelected,
									title: "只进入宿主预览队列（可选 PDF 落 inbox），不写知识库正文；不是写回云端"
								}, busy === "kb-import" ? "导入中…" : KB_SOURCE_IMPORT_LABEL) : null,
								activeCard.id === "mendeley" ? h(KbButton, {
									tone: "primary",
									"data-role": "source-preview-push",
									disabled: busy !== null || selectedItems.length === 0 || activeWriteEnabled !== true,
									onClick: () => pushToMendeley(null),
									title: activeWriteEnabled === true ? "写回 Mendeley 云端（不是云端→本地；云端→本地请用「同步到本地」）；只做加法，重复项由宿主拦截" : activeWriteMode.reason
								}, busy === "source-push" ? "写回中…" : KB_SOURCE_PUSH_LABEL) : null,
								activeCard.id !== "endnote" ? h(KbButton, {
									tone: "quiet",
									"data-role": "source-sync-local",
									disabled: busy !== null || selectedItems.length === 0,
									onClick: () => openSyncDialog(selectedItems),
									title: "把选中的云端条目同步到本地：选择 inboxDir 后调宿主 /import，只入预览队列/落 PDF，不写知识库正文"
								}, busy === "sync-local" ? "同步中…" : KB_SOURCE_SYNC_LOCAL_LABEL) : null,
								h(KbButton, { tone: "quiet", disabled: busy !== null, onClick: () => runAction("test", activeCard.id) }, busy === "test:" + activeCard.id ? "测试中…" : "测试连接"),
								h(KbButton, { tone: "primary", disabled: busy !== null, onClick: () => runAction("sync", activeCard.id) }, busy === "sync:" + activeCard.id ? "同步中…" : "立即同步"),
								activeCard.configured === true ? h(KbButton, { tone: "quiet", disabled: busy !== null, onClick: () => runAction("disconnect", activeCard.id) }, "断开") : null)),
						previewSelect.truncated === true ? h("div", { className: "kb-footNote", "data-role": "source-truncated-note" }, "云端条目超过宿主对照上限（约 1000 条），当前只对照前 1000 条；全选按对照结果派生。") : null,
						activeCard.id === "zotero" ? h("div", { className: "kb-footNote", "data-role": "source-readonly-note" }, "Zotero 只读：不提供写回云端，条目仅可导入预览队列或「同步到本地」（云端→本地）。") : null,
						activeCard.id === "mendeley" ? h("div", { className: "kb-footNote", "data-role": "source-write-note" }, "Mendeley 写回默认关闭（writeEnabled=false）；仅显式开启后才允许「写回 Mendeley（云端）」（本地→云端），且只做加法、重复项由宿主拦截。") : null,
						activeCard.id === "endnote" ? h("div", { className: "kb-footNote", "data-role": "source-endnote-note" }, "EndNote 无云 API；云端集合 = 已导入的 RIS/XML 阶段；云端仅存条目按当前预览阶段对照，本地条目可按行导出 RIS/XML（无云文件夹）。") : null,
						h("div", { className: "kb-footNote", "data-role": "source-action-semantics" }, "语义：\"导入到知识库\" = 只进入宿主预览队列（可选 PDF 落 inbox）；\"同步到本地\" = 选 inboxDir 后导入云端仅存条目；\"写回 Mendeley（云端）\" = 本地→云端，不是云端→本地。"),
						syncDialog === null ? null : h("div", { className: "kb-sourceDialog", "data-role": "source-sync-dialog" },
							h("div", { className: "kb-sourceQueueHead" }, "同步到本地（" + String(syncDialog.keys.length) + " 条）"),
							h("div", { className: "kb-sourceCompareMeta" }, "POST /kb-sources/" + activeSource + "/import；只进入预览队列" + (includePdf ? "，并把 PDF 写入所选 inbox 目录" : "") + "；不写知识库正文。"),
							h("div", { className: "kb-toolbar" },
								h("span", { className: "kb-footNote" }, "inboxDir（相对知识库根）"),
								KB_SOURCE_INBOX_PRESETS.map((preset) => h("button", { key: preset, type: "button", className: "kb-button", "data-role": "source-inbox-preset", "data-dir": preset, onClick: () => setSyncDialog((prev) => prev === null ? prev : Object.assign({}, prev, { inboxDir: preset, error: null })) }, preset)),
								h("input", { className: "kb-input", "data-role": "source-inbox-dir", value: syncDialog.inboxDir, placeholder: KB_SOURCE_INBOX_DEFAULT, onChange: (event) => setSyncDialog((prev) => prev === null ? prev : Object.assign({}, prev, { inboxDir: event.target.value, error: null })) }),
								h("label", { className: "kb-check" }, h("input", { type: "checkbox", "data-role": "source-sync-pdf-choice", checked: includePdf, onChange: (event) => setIncludePdf(event.target.checked === true) }), h("span", null, "同时获取 PDF"))),
							syncDialog.error === null ? null : h("div", { className: "kb-notice is-danger", "data-role": "source-sync-error" }, syncDialog.error),
							h("div", { className: "kb-toolbar" },
								h(KbButton, { tone: "primary", "data-role": "source-sync-confirm", disabled: busy !== null, onClick: confirmSyncLocal }, busy === "sync-local" ? "同步中…" : "确认同步到本地"),
								h(KbButton, { tone: "quiet", onClick: () => setSyncDialog(null) }, "取消")),
							h("div", { className: "kb-footNote" }, "前端校验：只接受知识库内相对路径，拒绝绝对路径、.. 与反斜杠；宿主再次校验真实路径与符号链接越界。")),
						preview.loading === true ? h("div", { className: "kb-empty" }, "读取预览中…") : null,
						preview.error === null ? null : h("div", { className: "kb-notice is-danger" }, "预览失败：" + preview.error),
						rows.length === 0 && preview.loading !== true ? h("div", { className: "kb-empty" }, "没有待导入条目。") : null,
						rows.length === 0 ? null : h("div", { className: "kb-sourceTableWrap" }, h("table", { className: "kb-table" },
							h("thead", null, h("tr", null,
								h("th", { key: "h-select" }, h("input", {
									type: "checkbox",
									"data-role": "source-select-all",
									"data-indeterminate": previewSelectState.indeterminate ? "1" : "0",
									checked: previewSelectState.checked,
									ref: (node) => { if (node !== null && node !== undefined && typeof node === "object") node.indeterminate = previewSelectState.indeterminate === true; },
									onChange: (event) => toggleKeysSelection(previewSelect.keys, event.target.checked === true, setSelectedItems)
								})),
								["标题", "年份", "期刊", "DOI", "PDF", "本地状态", "队列", "操作"].map((label) => h("th", { key: "h-" + label }, label)))),
							h("tbody", null, rows.map((row) => {
								const cloud = compare.cloudByKey.get(row.key);
								const rowStatus = cloud !== undefined ? cloud.status : (row.match === "existing" ? "both" : null);
								return h("tr", { key: row.key, "data-entry": row.key },
									h("td", null, h("input", {
										type: "checkbox",
										"data-role": "source-item-select",
										"data-entry": row.key,
										checked: selectedItems.includes(row.key),
										onChange: () => toggleSelected(setSelectedItems, row.key)
									})),
									h("td", null, row.title),
									h("td", null, row.year ?? "—"),
									h("td", null, row.journal ?? "—"),
									h("td", { className: "kb-mono" }, row.doi ?? "—"),
									h("td", null, row.hasPdf ? "有" : "无"),
									h("td", { "data-role": "source-row-local-status" }, rowStatus === null ? "—" : h(KbChip, { tone: rowStatus === "cloud_only" ? "warn" : (rowStatus === "ambiguous" ? "danger" : "muted") }, kbSourceLocalStatusLabel(rowStatus))),
									h("td", null, row.match === "existing" ? "已入库" : (row.match === "ambiguous" ? "歧义" : (row.match === "new" ? "新" : (row.ingested ? "已入库" : "—")))),
									h("td", null,
										rowStatus === "cloud_only" && activeCard.id !== "endnote" ? h(KbButton, { tone: "quiet", "data-role": "source-row-sync-local", disabled: busy !== null, onClick: () => openSyncDialog([row.key]), title: "选 inboxDir 后调宿主 /import：只入预览队列/落 PDF，不写知识库正文" }, KB_SOURCE_SYNC_LOCAL_LABEL) : null,
										activeCard.id === "zotero" ? h(KbChip, { tone: "muted" }, "只读") : null,
										activeCard.id === "mendeley" ? h(KbButton, { tone: "quiet", "data-role": "source-row-push", disabled: busy !== null || activeWriteEnabled !== true, onClick: () => pushToMendeley([row]), title: activeWriteEnabled === true ? "写回 Mendeley 云端（不是云端→本地；云端→本地请用「同步到本地」）" : activeWriteMode.reason }, KB_SOURCE_PUSH_LABEL) : null,
										activeCard.id === "endnote" ? "—" : null));
							})))),
						importState.loading === true ? h("div", { className: "kb-empty", "data-role": "source-import-result" }, "正在写入预览队列…") : null,
						importState.error === null ? null : h("div", { className: "kb-notice is-danger", "data-role": "source-import-result" }, "导入失败：" + importState.error),
						importResultView === null ? null : h("div", { className: "kb-sourceQueue", "data-role": "source-import-result", "data-blocked": String(importResultView.counts.blocked), "data-ambiguous": String(importResultView.counts.ambiguous), "data-all-blocked": importResultView.allBlocked === true ? "1" : "0" },
							h("div", { className: "kb-sourceQueueHead" }, importResultView.allBlocked === true ? "导入结果 · 重复/歧义拦截" : "导入队列"),
							h("div", { className: "kb-sourceQueueMeta" + (importResultView.allBlocked === true ? " kb-sourceQueueBlocked" : "") }, importResultView.meta),
							importResultView.batches.map((batch) => h("div", { key: String(batch.id ?? "batch"), className: "kb-sourceQueueBatch" }, "阶段 " + String(batch.id ?? "").slice(0, 8) + "… · " + String(asNumber(batch.count) ?? 0) + " 条" + (batch.filename === null || batch.filename === undefined ? "" : " · " + String(batch.filename)))),
							importResultView.failures.length === 0 ? null : h("div", { className: "kb-sourceQueueError" }, "PDF 获取失败：" + importResultView.failures.map((entry) => "[" + (asText(entry.code) ?? "pdf_failed") + "] " + (asText(entry.message) ?? "")).join("；")),
							importResultView.errors.length === 0 ? null : h("div", { className: "kb-sourceQueueError" }, "导入失败：" + importResultView.errors.map((entry) => "[" + String(entry.code ?? "import_failed") + "] " + String(entry.message ?? "")).join("；")),
							h("div", { className: "kb-footNote" }, importResultView.allBlocked === true ? "被拦截条目未加入预览队列、未下载 PDF；红色横幅与最近日志保留拦截详情。" : "仅入宿主预览队列，不写知识库正文；入库需走既有 /kb 流程。")),
						pushState.loading === true ? h("div", { className: "kb-empty", "data-role": "source-push-result" }, "正在推送 Mendeley…") : null,
						pushState.error === null ? null : h("div", { className: "kb-notice is-danger", "data-role": "source-push-result" }, pushState.error),
						pushState.data === null ? null : h("div", { className: "kb-sourceQueue", "data-role": "source-push-result" },
							h("div", { className: "kb-sourceQueueHead" }, "Mendeley 推送结果"),
							h("div", { className: "kb-sourceQueueMeta" }, "created " + String(asNumber(pushState.data.counts && pushState.data.counts.created) ?? 0) + " · updated " + String(asNumber(pushState.data.counts && pushState.data.counts.updated) ?? 0) + " · skipped " + String(asNumber(pushState.data.counts && pushState.data.counts.skipped) ?? 0) + " · conflict " + String(asNumber(pushState.data.counts && pushState.data.counts.conflict) ?? 0) + " · failed " + String(asNumber(pushState.data.counts && pushState.data.counts.failed) ?? 0)),
							(Array.isArray(pushState.data.results) ? pushState.data.results.slice(0, 20) : []).map((row, index) => h("div", { key: "push-" + index, className: "kb-sourceQueueBatch" }, (asText(row.action) ?? "unknown") + " · " + (asText(row.title) ?? asText(row.paper) ?? asText(row.doi) ?? "条目") + (row.code === undefined ? "" : " · [" + row.code + "]"))),
							h("div", { className: "kb-footNote" }, "只做加法：不删除 Mendeley 文档或 tags；write_enabled=false 时不会写入。")),
						acquireState.busy === true ? h("div", { className: "kb-empty", "data-role": "source-acquire-result" }, "正在获取全文…") : null,
						acquireState.error === null ? null : h("div", { className: "kb-notice is-danger", "data-role": "source-acquire-result" },
							h("div", null, acquireState.error),
							acquireState.path === undefined || acquireState.path === null ? null : h("div", { className: "kb-footNote" }, "已保留文件：" + acquireState.path),
							acquireState.manualUpload === undefined || acquireState.manualUpload === null ? null : h("div", { "data-role": "source-acquire-manual-upload" },
								h("div", { className: "kb-footNote" }, "手动上传：" + (typeof acquireState.manualUpload.ui === "string" ? acquireState.manualUpload.ui : "入库管理 → 上传 PDF")),
								typeof acquireState.manualUpload.hint === "string" ? h("div", { className: "kb-footNote" }, acquireState.manualUpload.hint) : null)),
						acquireState.data === null ? null : h("div", { className: "kb-sourceQueue", "data-role": "source-acquire-result", "data-reused": acquireState.data.reused === true ? "1" : "0" },
							h("div", { className: "kb-sourceQueueHead" }, acquireState.data.reused === true ? "复用本地 PDF" : "已获取全文"),
							h("div", { className: "kb-sourceQueueMeta" }, "source " + String(acquireState.data.source ?? "unknown") + " · kind " + String(acquireState.data.kind ?? "unknown") + (acquireState.data.bytes === undefined ? "" : " · " + String(acquireState.data.bytes) + " bytes")),
							acquireState.data.path === undefined || acquireState.data.path === null ? null : h("div", { className: "kb-sourceQueueBatch" }, "路径 " + String(acquireState.data.path)),
							acquireState.data.note === undefined || acquireState.data.note === null ? null : h("div", { className: "kb-footNote" }, String(acquireState.data.note)),
							h("div", { className: "kb-toolbar" },
								acquireState.data.paperId === undefined || acquireState.data.paperId === null ? null : h(KbButton, { tone: "quiet", disabled: acquireSession.busy === true, onClick: startAcquireSession }, acquireSession.busy === true ? "生成草稿中…" : "开始入库（会话草稿）"),
								h(KbButton, { tone: "quiet", onClick: () => { if (typeof bag.onNavigate === "function") bag.onNavigate("inbox"); else kbOpenTab("inbox"); } }, "去入库管理")),
							h("div", { className: "kb-footNote" }, "下载成功不等于入库；只走宿主 /kb-sources/acquire，不自动写知识库。")),
						acquireSession.result === null ? null : h(IngestSessionNotice, { key: "source-acquire-session", result: acquireSession.result }),
						activeCard.id === "endnote" ? h("div", { className: "kb-toolbar" },
							h("label", { className: "kb-button" }, busy === "import:endnote" ? "导入中…" : "导入 RIS / XML",
								h("input", { type: "file", accept: KB_SOURCE_IMPORT_ACCEPT, "data-role": "sources-import-input", style: { display: "none" }, onChange: (event) => { importFile(event.target.files && event.target.files[0]); } })),
							h("span", { className: "kb-footNote" }, "文件只上传到宿主解析，不在浏览器请求第三方。")) : null)),
				h("div", { className: "kb-sourceCompare", "data-role": "source-compare" },
					h("div", { className: "kb-sourceCompareHead" },
						h("div", { className: "kb-sectionTitle", "data-role": "source-compare-title" }, "本地有但 " + activeCard.label + (activeSource === "endnote" ? " 预览阶段" : " 云端") + "没有（" + String(localOnlyKeys.length) + "）"),
						h("div", { className: "kb-sourceCompareActions" },
							h("label", { className: "kb-check", title: "只选中「本地仅存」条目（不含 both / ambiguous）" },
								h("input", {
									type: "checkbox",
									"data-role": "source-local-select-all",
									"data-indeterminate": localSelectState.indeterminate ? "1" : "0",
									checked: localSelectState.checked,
									ref: (node) => { if (node !== null && node !== undefined && typeof node === "object") node.indeterminate = localSelectState.indeterminate === true; },
									onChange: (event) => toggleKeysSelection(localOnlyKeys, event.target.checked === true, setSelectedLocalKeys)
								}),
								h("span", null, "全选本地仅存")),
							activeSource === "mendeley" ? h(KbButton, {
								tone: "primary",
								"data-role": "source-local-push",
								disabled: busy !== null || selectedLocalKeys.length === 0 || activeWriteEnabled !== true,
								onClick: () => openPushDialog(localCompareRows.filter((row) => row.status === "local_only" && selectedLocalKeys.includes(row.key))),
								title: activeWriteEnabled === true ? "选择目标云端文件夹后把本地仅存条目写回 Mendeley 云端" : activeWriteMode.reason
							}, KB_SOURCE_PUSH_LABEL) : null,
							activeSource === "zotero" ? h(KbButton, {
								tone: "quiet",
								"data-role": "source-local-push",
								disabled: true,
								title: "Zotero 只读，不支持写入云端"
							}, "Zotero 只读，不支持写入云端") : null,
							activeSource === "endnote" ? h(KbButton, {
								tone: "quiet",
								"data-role": "source-local-push",
								disabled: true,
								title: "EndNote 无云 API，也没有云文件夹；请按行导出 RIS/XML"
							}, "EndNote 无云文件夹（按行导出）") : null)),
					activeSource === "endnote" ? h("div", { className: "kb-footNote", "data-role": "source-compare-endnote-note" }, "EndNote 无云 API：云端集合 = 已导入的 RIS/XML 阶段；本地有但阶段没有的条目可按行导出 RIS/XML。") : null,
					h("div", { className: "kb-footNote", "data-role": "source-compare-hint" }, "两条方向：本地仅存 → 写回 Mendeley（云端）；云端仅存 → 同步到本地（先选 inboxDir 再入预览队列）。Zotero 只读；歧义项不自动推送；两边按 DOI/标题去重，不猜。"),
					compare.truncated === true ? h("div", { className: "kb-footNote", "data-role": "source-compare-truncated" }, "云端条目超过宿主对照上限（约 1000 条），当前只对照前 1000 条。") : null,
					compareState.loading === true && compareState.data === null ? h("div", { className: "kb-empty", "data-role": "source-compare-loading" }, "读取本地↔云端对照中…") : null,
					compareState.error !== null ? h("div", { className: "kb-notice is-warn", "data-role": "source-compare-error" }, "对照读取失败：" + compareState.error) : null,
					localCompareRows.length === 0 && compareState.loading !== true ? h("div", { className: "kb-empty", "data-role": "source-compare-empty" }, activeSource === "endnote" ? "没有可对照的本地条目或 EndNote 阶段为空（先导入 RIS/XML）。" : "本地条目在云端都有对应，或云端为空。") : null,
					localCompareRows.length === 0 ? null : h("div", { className: "kb-sourceCompareList", "data-role": "source-compare-local-list" }, localCompareRows.map((row) => {
						let actionNode = null;
						if (activeSource === "mendeley") {
							actionNode = h(KbButton, { tone: "quiet", "data-role": "source-local-push-row", disabled: busy !== null || activeWriteEnabled !== true || row.status === "ambiguous", onClick: () => openPushDialog([row]), title: row.status === "ambiguous" ? "歧义条目需人工确认，不能自动推送" : (activeWriteEnabled === true ? "写回 Mendeley 云端（本地→云端；先选目标文件夹）" : activeWriteMode.reason) }, "推送");
						} else if (activeSource === "zotero") {
							actionNode = h(KbButton, { tone: "quiet", "data-role": "source-local-push-row", disabled: true, title: "Zotero 只读，不支持写入云端" }, "Zotero 只读");
						} else {
							const paperId = asText(row.paperId);
							const risHref = kbSourceExportHref(paperId, "ris");
							actionNode = risHref === null
								? h(KbButton, { tone: "quiet", "data-role": "source-local-export", disabled: true, title: "该本地条目没有 paperId，无法导出 EndNote 记录" }, "导出 RIS/XML")
								: h("span", { className: "kb-sourceCompareActions" }, ["ris", "xml"].map((fmt) => h("a", { key: "export-" + fmt, className: "kb-button", href: kbSourceExportHref(paperId, fmt), download: "endnote-" + String(paperId) + "." + fmt, "data-role": "source-local-export", "data-format": fmt, "data-paper": paperId }, fmt === "ris" ? "导出 RIS" : "导出 XML")));
						}
						return h("div", { key: "localcmp-" + row.key, className: "kb-sourceCompareRow", "data-role": "source-compare-local-row", "data-key": row.key, "data-status": row.status },
							h("input", { type: "checkbox", "data-role": "source-local-only-select", "data-key": row.key, disabled: row.status !== "local_only", checked: selectedLocalKeys.includes(row.key), onChange: () => toggleSelected(setSelectedLocalKeys, row.key) }),
							h("span", { className: "kb-sourceCompareTitle" }, row.title),
							h("span", { className: "kb-sourceCompareMeta" }, (row.year ?? "—") + " · DOI " + (row.doi ?? "—")),
							h(KbChip, { tone: row.status === "ambiguous" ? "danger" : "warn" }, row.status === "ambiguous" ? "歧义" : "本地仅存"),
							actionNode);
					})),
					pushDialog === null ? null : h("div", { className: "kb-sourceDialog", "data-role": "source-push-dialog" },
						h("div", { className: "kb-sourceQueueHead" }, "选择 Mendeley 目标文件夹（" + String(pushDialog.rows.length) + " 条）"),
						pushDialog.loadingFolders === true ? h("div", { className: "kb-empty" }, "读取 Mendeley 文件夹树…") : null,
						pushDialog.error === null ? null : h("div", { className: "kb-notice is-danger", "data-role": "source-push-dialog-error" }, pushDialog.error),
						h("div", { className: "kb-sourceCompareList", "data-role": "source-push-folders" },
							h("label", { className: "kb-sourceFolderOption" },
								h("input", { type: "radio", name: "source-push-folder", "data-role": "source-push-folder-root", checked: pushDialog.folderId === null, onChange: () => setPushDialog((prev) => prev === null ? prev : Object.assign({}, prev, { folderId: null })) }),
								h("span", null, "不指定文件夹（根目录）")),
							pushDialog.folders.map((folder) => h("label", { key: "pf-" + folder.id, className: "kb-sourceFolderOption", style: { paddingLeft: String(8 + folder.depth * 14) + "px" } },
								h("input", { type: "radio", name: "source-push-folder", "data-role": "source-push-folder", "data-folder": folder.id, checked: pushDialog.folderId === folder.id, onChange: () => setPushDialog((prev) => prev === null ? prev : Object.assign({}, prev, { folderId: folder.id })) }),
								h("span", null, folder.label)))),
						h("div", { className: "kb-toolbar" },
							h(KbButton, { tone: "primary", "data-role": "source-push-confirm", disabled: busy !== null || pushDialog.loadingFolders === true, onClick: confirmPush }, busy === "source-push" ? "写回中…" : "确认写回 Mendeley（云端）"),
							h(KbButton, { tone: "quiet", onClick: () => setPushDialog(null) }, "取消")),
						h("div", { className: "kb-footNote" }, "先调宿主 /duplicate-check 预检，再由 /mendeley/push 权威复检；重复/歧义条目不会创建或更新；不弹系统窗口，不直连 Mendeley。"))),
				h("div", { className: "kb-sourceLogs" },
					h("div", { className: "kb-sectionTitle" }, "最近日志"),
					blockedLogs.length === 0 && logs.length === 0 ? h("div", { className: "kb-empty" }, "暂无日志。") : h("div", { className: "kb-list" },
						blockedLogs.map((line, index) => h("div", { key: "blocked-log-" + String(index), className: "kb-sourceLog", "data-role": "source-blocked-log" }, line)),
						logs.slice(0, 20).map((row) => h("div", { key: row.key, className: "kb-sourceLog" }, (row.at === null ? "" : row.at + " · ") + row.text)))),
				h("div", { className: "kb-sourceAudit", "data-role": "source-audit" },
					h("div", { className: "kb-sectionTitle" }, "同步审计"),
					audit === null || audit.length === 0
						? h("div", { className: "kb-empty" }, audit === null ? "读取审计中…" : "暂无同步审计。")
						: h("div", { className: "kb-list" }, audit.slice(0, 10).map((row) => h("div", { key: row.key, className: "kb-sourceLog" }, (row.at === null ? "" : row.at + " · ") + row.action + " · " + row.summary + (row.error === null ? "" : " · " + row.error)))))
			);
		}

		/** 设置页「文献源」：秘密仅组件 state → /kb-sources/connect；不写 settings/localStorage。 */
		function KbSourcesSettingsSection(props) {
			const [state, setState] = React.useState({ loading: true, data: null, error: null });
			const [form, setForm] = React.useState({ zotero: { userId: "", apiKey: "" }, mendeley: { clientId: "", clientSecret: "", redirectUri: "" } });
			const [busy, setBusy] = React.useState(null);
			const [notice, setNotice] = React.useState(null);
			const [authUrl, setAuthUrl] = React.useState(null);
			const [authCode, setAuthCode] = React.useState("");
			const aliveRef = React.useRef(true);
			React.useEffect(() => () => { aliveRef.current = false; }, []);
			const load = React.useCallback(() => {
				setState((prev) => ({ loading: true, data: prev.data, error: null }));
				return fetchJson(KB_SOURCES_PATH).then((data) => { if (aliveRef.current !== false) setState({ loading: false, data, error: null }); }, (error) => {
					if (aliveRef.current !== false) setState({ loading: false, data: null, error: error && error.message ? error.message : String(error) });
				});
			}, []);
			React.useEffect(() => { load(); }, [load]);
			const cards = kbSourceCards(state.data);
			const cardOf = (id) => cards.find((card) => card.id === id) ?? cards[0];
			const setField = (provider, key, value) => setForm((prev) => Object.assign({}, prev, { [provider]: Object.assign({}, prev[provider], { [key]: value }) }));
			const send = (action, payload, okText) => {
				if (busy !== null) return;
				setBusy(action);
				setNotice(null);
				const sourceId = asText(payload && payload.source) ?? "";
				const request = action === "test" && sourceId === "mendeley"
					? fetchJson(KB_SOURCES_PATH + "/mendeley/folders?limit=1")
					: postJson(kbSourceActionPath(sourceId, action), payload);
				request.then((body) => {
					if (aliveRef.current === false) return;
					const data = kbSourcesDocument(body);
					setNotice({ tone: "ok", text: asText(data.message) ?? okText });
					if (action === "connect") {
						setForm((prev) => ({ zotero: { userId: prev.zotero.userId, apiKey: "" }, mendeley: { clientId: prev.mendeley.clientId, clientSecret: "", redirectUri: prev.mendeley.redirectUri } }));
					}
					load();
				}, (error) => {
					if (aliveRef.current === false) return;
					setNotice({ tone: "danger", text: "操作失败：" + (error && error.message ? error.message : String(error)) });
				}).finally(() => { if (aliveRef.current !== false) setBusy(null); });
			};
			const startMendeleyAuth = () => {
				if (busy !== null) return;
				setBusy("authorize");
				setNotice(null);
				postJson(KB_SOURCES_PATH + "/mendeley/oauth/authorize-url", {}).then((body) => {
					if (aliveRef.current === false) return;
					const data = kbSourcesDocument(body);
					const url = safeExternalUrl(asText(data.authorizeUrl));
					if (url === null) setNotice({ tone: "danger", text: "宿主没有返回授权链接" });
					else { setAuthUrl(url); setNotice({ tone: "ok", text: "已生成授权链接；授权后把 code 粘贴到下方完成连接。" }); }
				}, (error) => {
					if (aliveRef.current !== false) setNotice({ tone: "danger", text: "获取授权链接失败：" + (error && error.message ? error.message : String(error)) });
				}).finally(() => { if (aliveRef.current !== false) setBusy(null); });
			};
			const finishMendeleyAuth = () => {
				if (busy !== null || authCode.trim().length === 0) return;
				setBusy("exchange");
				setNotice(null);
				postJson(KB_SOURCES_PATH + "/mendeley/oauth/exchange", { code: authCode.trim(), redirectUri: form.mendeley.redirectUri || undefined }).then((body) => {
					if (aliveRef.current === false) return;
					const data = kbSourcesDocument(body);
					setNotice({ tone: "ok", text: asText(data.message) ?? "Mendeley 授权完成" });
					setAuthCode("");
					setAuthUrl(null);
					load();
				}, (error) => {
					if (aliveRef.current !== false) setNotice({ tone: "danger", text: "完成授权失败：" + (error && error.message ? error.message : String(error)) });
				}).finally(() => { if (aliveRef.current !== false) setBusy(null); });
			};
			const importFile = (file) => {
				if (file === null || file === undefined) return;
				const format = /\.xml$/i.test(String(file.name || "")) ? "xml" : "ris";
				setBusy("import");
				setNotice(null);
				kbReadTextFile(file).then((content) => postJson(KB_SOURCES_PATH + "/endnote/import", kbSourcesImportPayload(format, file.name, content)))
					.then((body) => { const data = kbSourcesDocument(body); if (aliveRef.current !== false) setNotice({ tone: "ok", text: asText(data.message) ?? ("已解析 " + (asNumber(data.count) ?? 0) + " 条；尚未入库") }); }, (error) => {
						if (aliveRef.current !== false) setNotice({ tone: "danger", text: "导入失败：" + (error && error.message ? error.message : String(error)) });
					}).finally(() => { if (aliveRef.current !== false) setBusy(null); });
			};
			const secretInput = (provider, key, label) => h("label", { className: "kb-settingsRow" },
				h("span", { className: "kb-settingsLabel" }, label),
				h("input", { className: "kb-input", type: "password", autoComplete: "new-password", "data-source-field": provider + "." + key, value: form[provider][key], onChange: (event) => setField(provider, key, event.target.value) }));
			const textInput = (provider, key, label, placeholder) => h("label", { className: "kb-settingsRow" },
				h("span", { className: "kb-settingsLabel" }, label),
				h("input", { className: "kb-input", type: "text", placeholder: placeholder ?? "", "data-source-field": provider + "." + key, value: form[provider][key], onChange: (event) => setField(provider, key, event.target.value) }));
			return h("div", { className: "kb-settings", "data-role": "sources-settings" },
				h("div", { className: "kb-settingsHead" },
					h("div", { className: "kb-settingsTitle" }, "文献源"),
					h("div", { className: "kb-settingsDesc" }, "凭据只提交给宿主凭据库（0600），客户端不保存 token、不直连第三方。EndNote 仅支持 RIS/XML 导入。")),
				state.error === null ? null : h("div", { className: "kb-notice is-danger" }, "来源状态读取失败：" + state.error),
				notice === null ? null : h("div", { className: "kb-notice is-" + (notice.tone === "danger" ? "danger" : "ok") }, notice.text),
				h("section", { className: "kb-section", "data-source": "zotero" },
					h("div", { className: "kb-sectionTitle" }, "Zotero（只读 API key）"),
					textInput("zotero", "userId", "User ID", "数字 ID"),
					secretInput("zotero", "apiKey", "Read-only API key"),
					h("div", { className: "kb-toolbar" },
						h(KbButton, { tone: "primary", disabled: busy !== null, onClick: () => send("connect", kbSourcesConnectPayload("zotero", form.zotero), "Zotero 已连接") }, "连接"),
						h(KbButton, { tone: "quiet", disabled: busy !== null, onClick: () => send("test", { source: "zotero" }, "Zotero 连接正常") }, "测试连接"),
						cardOf("zotero").configured === true ? h(KbButton, { tone: "quiet", disabled: busy !== null, onClick: () => send("disconnect", { source: "zotero" }, "Zotero 已断开") }, "断开") : null,
						h("span", { className: "kb-footNote" }, cardOf("zotero").configured === true ? "已配置：" + (cardOf("zotero").libraryName ?? "Zotero") : "未配置"))),
				h("section", { className: "kb-section", "data-source": "mendeley" },
					h("div", { className: "kb-sectionTitle" }, "Mendeley（OAuth）"),
					textInput("mendeley", "clientId", "client_id"),
					secretInput("mendeley", "clientSecret", "client_secret"),
					textInput("mendeley", "redirectUri", "redirect_uri", "https://127.0.0.1/… "),
					h("div", { className: "kb-toolbar" },
						h(KbButton, { tone: "primary", disabled: busy !== null, onClick: () => send("connect", kbSourcesConnectPayload("mendeley", form.mendeley), "Mendeley 已连接") }, "连接"),
						h(KbButton, { tone: "quiet", disabled: busy !== null, onClick: () => send("test", { source: "mendeley" }, "Mendeley 连接正常") }, "测试连接"),
						cardOf("mendeley").configured === true ? h(KbButton, { tone: "quiet", disabled: busy !== null, onClick: () => send("disconnect", { source: "mendeley" }, "Mendeley 已断开") }, "断开") : null,
						h("span", { className: "kb-footNote" }, cardOf("mendeley").connected === true ? "已连接" : (cardOf("mendeley").configured === true ? "已配置 / 待 OAuth 授权" : "未配置")))),
				h("section", { className: "kb-section", "data-source": "mendeley-oauth" },
					h("div", { className: "kb-sectionTitle" }, "Mendeley OAuth 授权"),
					h("div", { className: "kb-footNote" }, "先保存 client_id/client_secret/redirect_uri，再获取授权链接；把 Mendeley 返回的 code 粘贴回来完成连接。"),
					h("div", { className: "kb-toolbar" },
						h(KbButton, { tone: "quiet", disabled: busy !== null, onClick: startMendeleyAuth }, busy === "authorize" ? "生成中…" : "获取授权链接"),
						authUrl === null ? null : h("a", { className: "kb-button", href: authUrl, target: "_blank", rel: "noopener noreferrer", "data-role": "mendeley-authorize-link" }, "打开授权页")),
					h("div", { className: "kb-toolbar" },
						h("input", { className: "kb-input", type: "text", placeholder: "粘贴 OAuth code", "data-role": "mendeley-auth-code", value: authCode, onChange: (event) => setAuthCode(event.target.value) }),
						h(KbButton, { tone: "primary", disabled: busy !== null || authCode.trim().length === 0, onClick: finishMendeleyAuth }, busy === "exchange" ? "授权中…" : "完成授权"))),
				h("section", { className: "kb-section", "data-source": "endnote" },
					h("div", { className: "kb-sectionTitle" }, "EndNote（RIS / XML 文件导入）"),
					h("div", { className: "kb-footNote" }, "无需在线授权；选择文件后由宿主解析并写入预览/入库队列。"),
					h("div", { className: "kb-toolbar" },
						h("label", { className: "kb-button" }, busy === "import" ? "导入中…" : "选择 RIS / XML",
							h("input", { type: "file", accept: KB_SOURCE_IMPORT_ACCEPT, "data-role": "sources-settings-import", style: { display: "none" }, onChange: (event) => { importFile(event.target.files && event.target.files[0]); } })),
						h("span", { className: "kb-footNote" }, "支持 .ris / .xml；文件只在宿主读取。"))),
			);
		}

		function KbOverviewTab(props) {
			const [state, reload] = useKbQuery("kb-overview", {}, []);
			React.useEffect(() => {
				if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
				const onUpdated = () => { reload(); };
				window.addEventListener(KB_LIFECYCLE_UPDATED_EVENT, onUpdated);
				return () => { if (typeof window.removeEventListener === "function") window.removeEventListener(KB_LIFECYCLE_UPDATED_EVENT, onUpdated); };
			}, [reload]);
			const data = state.data;
			const go = props !== null && props !== undefined && typeof props.onNavigate === "function" ? props.onNavigate : kbOpenTab;
			if (state.error !== null) return h(KbErrorBox, { message: state.error, onRetry: reload });
			if (state.loading === true || data === null) return h(KbLoading, null);
			const counts = data.counts || {};
			const diag = data.diagnostics || { state: "idle" };
				return h("div", { className: "kb-tab kb-overview" },
					h("div", { className: "kb-overviewStats kb-statGrid" },
						h(KbStat, { label: "论文（元数据）", value: counts.papers }),
						h(KbStat, { label: "文献摘要", value: counts.summaries, hint: "缺小节 " + String(data.summaryIssueCount || 0) + " 篇" }),
						h(KbStat, { label: "深度阅读", value: counts.deepReadings }),
						h(KbStat, { label: "待裁决", value: counts.pendingReviews, tone: counts.pendingReviews > 0 ? "warn" : "ok", hint: "记录共 " + String(counts.totalReviews || 0) + " 条" }),
						h(KbStat, { label: "入箱 PDF", value: counts.inboxPdfs, hint: "未入账 " + String(counts.inboxNotIngested || 0) + " 个" }),
						h(KbStat, { label: "图谱节点", value: counts.graphNodes, hint: "边 " + String(counts.graphEdges || 0) })
					),
					h("div", { className: "kb-overviewColumns" },
						h("div", { className: "kb-overviewMain" },
							h(KbSection, { title: "待裁决队列", tools: h(KbButton, { tone: "quiet", onClick: () => go("review", null) }, "去审阅") },
								(data.pending || []).length === 0
									? h(KbEmpty, null, "所有条目都已裁决")
									: h("div", { className: "kb-list" }, data.pending.map((row) => h("button", {
										key: row.path,
										type: "button",
										className: "kb-listRow",
										"data-record": row.path,
										onClick: () => go("review", null, row.path)
									},
										h("span", { className: "kb-listTitle" }, kbReviewDisplayTitle(row)),
										h("span", { className: "kb-listMeta" }, (row.created || "") + " · " + (row.target || ""))
									)))
							),
							data.summaryIssueCount > 0 ? h(KbSection, { title: "摘要小节缺口（" + String(data.summaryIssueCount) + "）", tools: h(KbButton, { tone: "quiet", onClick: () => go("literature", null) }, "去文献库") },
								h("div", { className: "kb-list" }, data.summaryIssues.map((row) => h("div", { key: row.path, className: "kb-listRow" },
									h("span", { className: "kb-listTitle" }, row.citekey),
									h("span", { className: "kb-listMeta" }, "缺 " + row.missing.join(" / "))
								)))
							) : null,
							h(KbSection, { title: "系统状态" },
								h("div", { className: "kb-statusGrid" },
									h("span", { className: "kb-statusKey" }, "校验"),
									h("span", { className: "kb-statusValue" }, diag.state === "ready" ? String(diag.errors) + " 错 / " + String(diag.warnings) + " 警" : "未运行（体检页签）"),
									h("span", { className: "kb-statusKey" }, "图谱"),
									h("span", { className: "kb-statusValue" }, String(counts.graphNodes || 0) + " 节点 · " + String(counts.graphEdges || 0) + " 边"),
									h("span", { className: "kb-statusKey" }, "根目录"),
									h("span", { className: "kb-statusValue kb-mono" }, String((data.paths || {}).root || "")),
									h("span", { className: "kb-statusKey" }, "读取于"),
									h("span", { className: "kb-statusValue" }, String(data.generatedAt || "").replace("T", " ").slice(0, 19))
								)
							),
						h(KbSection, { title: "快捷入口" },
							h("div", { className: "kb-quickLinks" },
								h(KbButton, { onClick: () => go("review", null) }, "审阅队列"),
								h(KbButton, { onClick: () => go("literature", null) }, "文献库"),
								h(KbButton, { onClick: () => go("inbox", null) }, "入库管理"),
								h(KbButton, { onClick: () => go("compare", null) }, "原文对照")
							)
						),
						),
						h("div", { className: "kb-overviewSide" },
							h(KbSection, { title: "最近裁决", tools: h(KbButton, { tone: "quiet", onClick: () => go("review", null) }, "全部记录") },
								(data.recent || []).length === 0
									? h(KbEmpty, null, "还没有裁决记录。")
									: h("div", { className: "kb-list" }, data.recent.map((row) => h("button", {
										key: row.path,
										type: "button",
										className: "kb-listRow",
										"data-record": row.path,
										onClick: () => go("review", null, row.path)
									},
										h(KbChip, { tone: kbVerdictTone(row.verdict, row.pending) }, kbVerdictLabel(row.verdict, row.pending)),
										h("span", { className: "kb-listTitle" }, kbReviewDisplayTitle(row)),
										h("span", { className: "kb-listMeta" }, (row.updated || "") + " · " + (row.reviewedBy || "none"))
									)))
							),
							h("div", { className: "kb-footNote" },
								"校验 " + (diag.state === "ready" ? String(diag.errors) + " 错 / " + String(diag.warnings) + " 警" : "未运行")
								+ "（在体检页签运行） · 读取于 "
								+ String(data.generatedAt || "").replace("T", " ").slice(0, 19)
								+ " · 根目录 " + String((data.paths || {}).root || "")
							)
						)
					)
				);
		}

		/* ------------------------------ 审阅队列 ------------------------------ */

		function KbReviewTab(props) {
			const bag = props !== null && props !== undefined ? props : {};
			const nav = bag.nav !== null && bag.nav !== undefined ? bag.nav : kbNav;
			const navNonce = typeof bag.navNonce === "number" ? bag.navNonce : 0;
			const [filter, setFilter] = React.useState("all");
			const [query, setQuery] = React.useState("");
			const [sort, setSort] = React.useState(null);
			const [selected, setSelected] = React.useState(null);
			const preferredRef = React.useRef(null);
			const [reloadToken, setReloadToken] = React.useState(0);
			const [listState, reloadList] = useKbQuery("kb-review-queue", { status: filter, q: query }, [filter, query, reloadToken]);
			const graphSnapshot = useKbGraphSnapshot();
			const graphIndex = React.useMemo(() => kbGraphSortIndex(graphSnapshot), [graphSnapshot]);
			const rows = (listState.data && listState.data.rows) || [];
			const counts = (listState.data && listState.data.counts) || {};
			/* 宿主 q 已按 searchText（论文标题 / citekey / 记录名 / 目标 / 理由 / 路径）过滤；
			   只有旧宿主整批都没有 searchText 时才在客户端兜底，绝不二次筛空。 */
			const usesHostSearch = kbReviewUsesHostSearch(rows);
			const visibleRows = usesHostSearch || String(query).trim().length === 0
				? rows
				: rows.filter((row) => kbReviewMatches(row, query));
			/* 排序只作用于展示行（宿主返回的已筛结果），不改宿主默认顺序。 */
			const displayRows = kbSortReviewRows(visibleRows, sort, graphIndex);
			/* 概览 / 文献库跳过来时：记录路径优先直接选中，其次用 citekey 预填搜索词。
			   只在下发过一次导航后生效（navNonce > 0），避免刷新时误用总线里的旧值。 */
			React.useEffect(() => {
				if (navNonce <= 0) return;
				if (isKbReviewPath(nav.recordPath)) {
					preferredRef.current = nav.recordPath;
					setFilter("all");
					setQuery("");
					setSelected(nav.recordPath);
					return;
				}
				if (typeof nav.citekey === "string" && nav.citekey.length > 0) {
					preferredRef.current = null;
					setFilter("all");
					setQuery(nav.citekey);
					setSelected(null);
				}
			}, [navNonce]);
			React.useEffect(() => {
				const next = kbReviewSelection(displayRows, preferredRef.current, selected);
				if (next !== selected) setSelected(next);
			}, [listState.data, filter, query, sort, graphSnapshot]);
			const selectedPath = isKbReviewPath(selected) ? selected : null;
			const [itemState, reloadItem] = useKbQuery(
				"kb-review-item",
				selectedPath === null ? {} : { path: selectedPath },
				[selectedPath],
				{ enabled: selectedPath !== null }
			);
			const item = itemState.data;
			React.useEffect(() => {
				if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
				const onUpdated = () => {
					reloadList();
					if (selectedPath !== null) reloadItem();
				};
				window.addEventListener(KB_LIFECYCLE_UPDATED_EVENT, onUpdated);
				return () => { if (typeof window.removeEventListener === "function") window.removeEventListener(KB_LIFECYCLE_UPDATED_EVENT, onUpdated); };
			}, [reloadList, reloadItem, selectedPath]);
			const [verdict, setVerdict] = React.useState("accept");
			const [reason, setReason] = React.useState("");
			const [busy, setBusy] = React.useState(false);
			const [notice, setNotice] = React.useState(null);
			const submit = () => {
				if (selectedPath === null || busy === true) return;
				setBusy(true);
				setNotice(null);
				kbSend("kb-verdict", { records: [selectedPath], verdict, reason })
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
						setNotice({ tone: "ok", text: "已记录裁决：" + kbVerdictLabel(verdict, false) });
						setReloadToken((value) => value + 1);
						reloadItem();
					})
					.catch((error) => setNotice({ tone: "danger", text: error instanceof Error ? error.message : String(error) }))
					.finally(() => setBusy(false));
			};
			return h(KbSplitPane, { tabId: "review", frameClassName: "kb-tab kb-tabSplit" },
				h("div", { className: "kb-splitLeft" },
					h("div", { className: "kb-toolbar" },
						h(KbButton, { active: filter === "all", onClick: () => setFilter("all") }, "全部 " + String(String(query).trim().length > 0 && counts.matched !== undefined ? counts.matched : (counts.total === undefined ? "?" : counts.total))),
						h(KbButton, { active: filter === "pending", onClick: () => setFilter("pending") }, "待裁决 " + String(counts.pending === undefined ? "?" : counts.pending)),
						h(KbButton, { active: filter === "resolved", onClick: () => setFilter("resolved") }, "已裁决 " + String(counts.resolved === undefined ? "?" : counts.resolved))
					),
					h("div", { className: "kb-toolbar kb-reviewSearchRow" },
						h("input", {
							className: "kb-input kb-search",
							placeholder: "搜索论文标题 / citekey / 记录名 / 目标 / 理由 / 路径",
							value: query,
							onChange: (event) => setQuery(event.target.value)
						}),
						h(KbSortControl, { value: sort, onChange: setSort, role: "review-sort" })
					),
					h("div", { className: "kb-notice is-muted", "data-role": "review-lifecycle-note" }, KB_LIFECYCLE_REVIEW_HINT),
					listState.error !== null ? h(KbErrorBox, { message: listState.error }) : null,
					listState.loading === true && displayRows.length === 0 ? h(KbLoading, null) : null,
					displayRows.length === 0 ? h(KbEmpty, null, "没有符合条件的复核记录。") : null,
					h("div", { className: "kb-list kb-scroll kb-reviewResults" }, displayRows.map((row) => h("button", {
						key: row.path,
						type: "button",
						className: "kb-listRow kb-reviewRow" + (row.path === selectedPath ? " is-selected" : ""),
						"data-record": row.path,
						onClick: () => {
							preferredRef.current = row.path;
							setSelected(row.path);
						}
					},
						h("span", { className: "kb-listTitle" }, kbReviewDisplayTitle(row)),
						h("div", { className: "kb-listMetaLine" },
							h(KbChip, { tone: kbVerdictTone(row.verdict, row.pending) }, kbVerdictLabel(row.verdict, row.pending)),
							h("span", { className: "kb-listMeta" }, (row.updated || row.created || "") + " · " + (row.recordFileName || row.path.replace("_meta/review_queue/", "")))
						)
					)))
				),
				h("div", { className: "kb-splitRight kb-scroll" },
					selectedPath === null ? h(KbEmpty, null, "左侧选一条复核记录。") : null,
					selectedPath !== null && itemState.error !== null ? h(KbErrorBox, { message: itemState.error, onRetry: reloadItem }) : null,
					item === null || item === undefined ? (selectedPath === null ? null : h(KbLoading, null)) : h("div", { className: "kb-detail" },
						h("div", { className: "kb-detailHead" },
							h("h2", { className: "kb-detailTitle" }, kbReviewTitle((item.target && item.target.frontmatter ? item.target.frontmatter.title : "") || (item.record.frontmatter || {}).title) || String(selectedPath)),
							h("div", { className: "kb-metaLine" },
								h(KbChip, { tone: "muted" }, String((item.record.frontmatter || {}).type || "review_item")),
								h(KbChip, { tone: kbVerdictTone((item.record.frontmatter || {}).verdict, (item.record.frontmatter || {}).pending === true) }, "裁决：" + kbVerdictLabel((item.record.frontmatter || {}).verdict, (item.record.frontmatter || {}).pending === true)),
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
									h(KbChip, { tone: KbToneForStatus((item.target.frontmatter || {}).status) }, "生命周期：" + kbLifecycleLabel({ status: String((item.target.frontmatter || {}).status || "") })),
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

		/** citekey 的格式说明（真源 scripts/citekey.py）：一次性分配、永不变更，冲突加 a/b/c。 */
		const KB_CITEKEY_HINT = "citekey 格式：<一作姓><年>_<标题前 3 个非停用词>；一次性分配，永不变更，冲突时加 a/b/c。";

		/* -------------------- 原文对照：选择持久化与论文目录 -------------------- */

		const KB_COMPARE_SELECTION_KEY = "dsh-kb.compare-selection.v1";
		const KB_COMPARE_ENTRY_KINDS = Object.freeze(["summary", "card", "note", "deep"]);
		const KB_COMPARE_SOURCE_KINDS = Object.freeze(["text", "md", "bib", "pdf"]);
		let kbComparePrefsCache = null;
		/* navNonce 是「显式跳转」的唯一凭据：同一个 nonce 只消费一次，重进页签不拿旧的 kbNav 覆盖持久值。 */
		let kbCompareNavSeen = 0;

		function kbNormalizeComparePrefs(raw) {
			if (!isPlainObject(raw)) return null;
			const citekey = typeof raw.citekey === "string" ? raw.citekey.trim().slice(0, 200) : "";
			const entryKind = KB_COMPARE_ENTRY_KINDS.includes(raw.entryKind) ? raw.entryKind : "summary";
			const sourceKind = KB_COMPARE_SOURCE_KINDS.includes(raw.sourceKind) ? raw.sourceKind : "text";
			const entryPath = isKbMarkdownPath(raw.entryPath) ? String(raw.entryPath).slice(0, 600) : null;
			const sourcePath = typeof raw.sourcePath === "string" && raw.sourcePath.length > 0 ? raw.sourcePath.slice(0, 600) : null;
			const search = typeof raw.search === "string" ? raw.search.slice(0, 200) : "";
			if (citekey.length === 0 && entryPath === null && sourcePath === null && search.length === 0) return null;
			return { citekey, entryKind, sourceKind, entryPath, sourcePath, search };
		}

		function readKbComparePrefs() {
			if (kbComparePrefsCache !== null) return kbComparePrefsCache;
			let raw = null;
			try {
				if (typeof window !== "undefined" && window.localStorage !== undefined && window.localStorage !== null) {
					const text = window.localStorage.getItem(KB_COMPARE_SELECTION_KEY);
					raw = text === null ? null : JSON.parse(text);
				}
			} catch {
				raw = null;
			}
			const prefs = kbNormalizeComparePrefs(raw);
			kbComparePrefsCache = prefs === null
				? { citekey: "", entryKind: "summary", sourceKind: "text", entryPath: null, sourcePath: null, search: "" }
				: prefs;
			return kbComparePrefsCache;
		}

		function writeKbComparePrefs(prefs) {
			const next = kbNormalizeComparePrefs(prefs);
			if (next === null) return;
			kbComparePrefsCache = next;
			try {
				if (typeof window !== "undefined" && window.localStorage !== undefined && window.localStorage !== null) {
					window.localStorage.setItem(KB_COMPARE_SELECTION_KEY, JSON.stringify(next));
				}
			} catch {
				/* 隐私模式/配额满：持久化失败不影响当前页面。 */
			}
		}

		/* 离线测试用：清掉模块缓存后重新读取 localStorage。 */
		function kbResetComparePrefsCache() {
			kbComparePrefsCache = null;
		}

		/**
		 * 选择优先级：显式跳转（navNonce 未消费）> localStorage 持久值 > 首条有效论文。
		 * 纯函数，返回第一帧的初值；后续由组件 effect 在 rows 到达后校验回落。
		 */
		function kbCompareInitialSelection(nav, navNonce, seenNonce) {
			const saved = readKbComparePrefs();
			const bag = isPlainObject(nav) ? nav : {};
			const explicit = bag.tab === "compare" && typeof navNonce === "number" && navNonce > 0 && navNonce !== seenNonce;
			if (explicit === true) {
				const key = typeof bag.citekey === "string" ? bag.citekey.trim() : "";
				return {
					citekey: key,
					search: key,
					entryKind: "summary",
					sourceKind: "text",
					entryPath: isKbMarkdownPath(bag.entryPath) ? bag.entryPath : null,
					sourcePath: typeof bag.sourcePath === "string" && bag.sourcePath.length > 0 ? bag.sourcePath : null
				};
			}
			return {
				citekey: saved.citekey,
				search: saved.search.length > 0 ? saved.search : saved.citekey,
				entryKind: saved.entryKind,
				sourceKind: saved.sourceKind,
				entryPath: saved.entryPath,
				sourcePath: saved.sourcePath
			};
		}

		/* rows 里有这个 citekey 就用它；否则用持久值（若命中）或首条。 */
		function kbCompareResolveRow(rows, preferred) {
			if (!Array.isArray(rows) || rows.length === 0) return null;
			const key = typeof preferred === "string" ? preferred.trim() : "";
			if (key.length > 0) {
				const hit = rows.find((row) => isPlainObject(row) && row.citekey === key);
				if (hit !== undefined) return hit;
			}
			const saved = readKbComparePrefs().citekey;
			if (saved.length > 0) {
				const savedHit = rows.find((row) => isPlainObject(row) && row.citekey === saved);
				if (savedHit !== undefined) return savedHit;
			}
			return rows.find((row) => isPlainObject(row) && typeof row.citekey === "string" && row.citekey.length > 0) || null;
		}

		function kbCompareAvailability(row) {
			const safe = isPlainObject(row) ? row : {};
			return {
				text: typeof safe.text === "string" && safe.text.length > 0,
				pdf: typeof safe.pdfPath === "string" && safe.pdfPath.length > 0,
				md: Boolean(safe.summary || safe.card || safe.note || safe.deepReading),
				bib: Boolean(safe.bib)
			};
		}

		function kbCompareBookList(rows) {
			const list = Array.isArray(rows) ? rows.filter((row) => isPlainObject(row) && typeof row.citekey === "string" && row.citekey.length > 0) : [];
			return list.slice().sort((a, b) => {
				const left = typeof a.title === "string" && a.title.length > 0 ? a.title : a.citekey;
				const right = typeof b.title === "string" && b.title.length > 0 ? b.title : b.citekey;
				return left.localeCompare(right, "zh-Hans-CN");
			});
		}
		/* （S1）：needs_review 不再译作「待审阅」——它表示「AI 稿尚未被人工推进」，与复核签字轴无关。 */
		const KB_LIFECYCLE_LABELS = { needs_review: "未推进（AI 稿）", accepted: "已接受", rejected: "已拒绝", superseded: "已取代", missing: "无摘要" };
		const KB_LIFECYCLE_REVIEW_HINT = "复核签字 ≠ 生命周期推进：/kb accept all 只补复核签字，不会改 status；已完成人工复核（reviewed_by: human）且 status=needs_review 的条目可在文献详情点「审阅通过（推进为 accepted）」，或在文献库页头「一键批量审阅通过」显式推进（会备份并写审计）。";
		/* 审阅通过 / 批量推进 的文案与纯函数模型（确认文案是唯一真源）。 */
		const KB_LIFECYCLE_APPROVE_LABEL = "审阅通过（推进为 accepted）";
		const KB_LIFECYCLE_BATCH_APPROVE_LABEL = "一键批量审阅通过";
		const KB_LIFECYCLE_UNREVIEWED_HINT = "请先在审阅队列完成人工复核（reviewed_by: human）后再审阅通过";
		const KB_LIFECYCLE_CONFIRM_STATEMENT = "请确认您已审阅该条目并愿意对其内容负责；确认后生命周期 status 将由 needs_review 推进为 accepted；操作将备份并写审计；/kb accept all 只补签字不推进生命周期。";
		const KB_LIFECYCLE_BATCH_STATEMENT = "请确认您已审阅这些条目并愿意对其内容负责；确认后生命周期 status 将由 needs_review 推进为 accepted；操作将备份并写审计；/kb accept all 只补签字不推进生命周期。";
		const KB_LIFECYCLE_UPDATED_EVENT = "dsh-kb:lifecycle-updated";

		/** 生命周期轴（status）：AI 写完但还没推进的状态，不等于「没人签字」。 */
		function kbLifecycleLabel(row) {
			if (isPlainObject(row) === false) return "未知";
			const status = typeof row.status === "string" ? row.status : "";
			/* 旧宿主 statusLabel 仍写「待审阅」：客户端统一覆盖为 S1 新文案，避免误读。 */
			if (status === "needs_review") return KB_LIFECYCLE_LABELS.needs_review;
			if (status === "accepted" || status === "rejected" || status === "superseded") return KB_LIFECYCLE_LABELS[status];
			if (typeof row.statusLabel === "string" && row.statusLabel.length > 0) {
				return row.statusLabel === "待审阅" ? KB_LIFECYCLE_LABELS.needs_review : row.statusLabel;
			}
			return KB_LIFECYCLE_LABELS[status] || (status.length > 0 ? status : "未知");
		}

		/** 生命周期含义（两轴说明的文案真源）：needs_review 只说明 AI 稿未推进，不代表无人签字。 */
		function kbLifecycleMeaning(row) {
			if (isPlainObject(row) === false) return "";
			const status = typeof row.status === "string" ? row.status : "";
			if (status === "needs_review") return "生命周期 status=needs_review（未推进（AI 稿））：表示 AI 稿尚未被人工推进，不代表无人签字；复核是否签字请看复核轴（reviewed_by + 队列裁决）。";
			if (status === "accepted") return "生命周期 status=accepted（已接受）：已人工推进为已接受。";
			if (status === "rejected") return "生命周期 status=rejected（已拒绝）。";
			if (status === "superseded") return "生命周期 status=superseded（已取代）。";
			if (status === "missing") return "这篇论文没有摘要条目（missing）。";
			if (typeof row.statusMeaning === "string" && row.statusMeaning.length > 0) return row.statusMeaning;
			return kbLifecycleLabel(row);
		}

		function kbLifecycleTone(row) {
			const status = isPlainObject(row) && typeof row.status === "string" ? row.status : "";
			if (status === "accepted") return "ok";
			if (status === "rejected") return "danger";
			if (status === "needs_review") return "warn";
			return "muted";
		}

		function kbLifecycleNote(row) {
			if (isPlainObject(row) === false) return "";
			const status = typeof row.status === "string" ? row.status : "";
			const reviewed = row.reviewed === true;
			if (status === "needs_review") {
				return kbLifecycleMeaning(row) + (reviewed ? " 复核轴已签字（人已签字）。" : " 复核轴尚未签字（未签字）。");
			}
			return kbLifecycleMeaning(row);
		}

		/** 复核轴（reviewed/reviewedBy + 队列裁决）：与生命周期轴分开显示，统一带「复核：」前缀。 */
		function kbReviewAxis(row) {
			if (isPlainObject(row) === false) return { label: "未知", tone: "muted", detail: "" };
			const reviewed = row.reviewed === true;
			const by = typeof row.reviewedBy === "string" && row.reviewedBy.length > 0 ? row.reviewedBy : "";
			const verdict = typeof row.reviewVerdict === "string" ? row.reviewVerdict : "";
			const pending = row.reviewPending === true;
			const record = typeof row.reviewRecord === "string" ? row.reviewRecord : "";
			if (pending) return { label: "复核：待裁决", tone: "warn", detail: record };
			if (verdict.length > 0) return { label: "复核：" + kbVerdictLabel(verdict, false) + (by.length > 0 ? " · " + by : ""), tone: kbVerdictTone(verdict, false), detail: record };
			if (reviewed) return { label: "复核：已签字" + (by.length > 0 ? " · " + by : ""), tone: "ok", detail: record };
			return { label: "复核：未复核", tone: "warn", detail: record };
		}

		/** 表格里的复核轴只留一个短词，完整说明在右栏「复核与生命周期」里；
		 *  否则窄列里 "复核：已接受 · human" 会折成三行，把整张表撑高。 */
		function kbReviewShortLabel(row) {
			if (isPlainObject(row) === false) return "未知";
			if (row.reviewPending === true) return "复核：待裁决";
			if (typeof row.reviewVerdict === "string" && row.reviewVerdict.length > 0) return "复核：" + kbVerdictLabel(row.reviewVerdict, false);
			return row.reviewed === true ? "复核：已签字" : "复核：未复核";
		}

		function kbReviewJumpTarget(row) {
			if (isPlainObject(row) === false) return "";
			return typeof row.citekey === "string" ? row.citekey : "";
		}

		/** 生命周期 status：兼容 host row 的 status / summaryStatus / summary.status。 */
		function kbLifecycleStatusOf(row) {
			if (isPlainObject(row) === false) return "missing";
			if (typeof row.status === "string" && row.status.length > 0) return row.status;
			if (typeof row.summaryStatus === "string" && row.summaryStatus.length > 0) return row.summaryStatus;
			if (isPlainObject(row.summary) && typeof row.summary.status === "string" && row.summary.status.length > 0) return row.summary.status;
			return "missing";
		}
		/** 单条可推进判定：仅 status=needs_review 且已人工复核（reviewed_by:human / statusReviewed / reviewed）可点。 */
		function kbLifecycleEligibility(row) {
			const source = isPlainObject(row) ? row : {};
			const status = kbLifecycleStatusOf(source);
			const summaryReviewed = isPlainObject(source.summary) && source.summary.reviewed === true;
			const reviewed = source.statusReviewed === true || source.reviewed === true || summaryReviewed;
			const rawBy = typeof source.reviewedBy === "string" && source.reviewedBy.length > 0
				? source.reviewedBy
				: (isPlainObject(source.summary) && typeof source.summary.reviewedBy === "string" ? source.summary.reviewedBy : "");
			const by = rawBy.length > 0 ? rawBy : (reviewed === true ? "human" : "");
			const human = reviewed === true && (by === "" || by === "human");
			const base = { status, reviewed, reviewedBy: by.length > 0 ? by : null, human };
			if (status === "accepted") return Object.assign({ eligible: false, reason: "accepted" }, base);
			if (status !== "needs_review") return Object.assign({ eligible: false, reason: "not_needs_review" }, base);
			if (human !== true) return Object.assign({ eligible: false, reason: "unreviewed" }, base);
			return Object.assign({ eligible: true, reason: "eligible" }, base);
		}
		function kbLifecycleBatchCounts(data, rows) {
			const list = Array.isArray(rows) ? rows : [];
			let rowEligible = 0;
			let rowUnreviewed = 0;
			let rowNeeds = 0;
			let rowAccepted = 0;
			for (const row of list) {
				const info = kbLifecycleEligibility(row);
				if (info.eligible === true) rowEligible += 1;
				if (info.reason === "unreviewed") rowUnreviewed += 1;
				if (info.status === "needs_review") rowNeeds += 1;
				if (info.status === "accepted") rowAccepted += 1;
			}
			const counts = isPlainObject(data) && isPlainObject(data.lifecycleCounts) ? data.lifecycleCounts : null;
			if (counts !== null && ["eligible", "unreviewed", "needsReview", "accepted"].some((key) => typeof counts[key] === "number")) {
				const pick = (key, fallback) => typeof counts[key] === "number" && Number.isFinite(counts[key]) ? Math.max(0, Math.floor(counts[key])) : fallback;
				return { eligible: pick("eligible", rowEligible), unreviewed: pick("unreviewed", rowUnreviewed), needsReview: pick("needsReview", rowNeeds), accepted: pick("accepted", rowAccepted), source: "host" };
			}
			return { eligible: rowEligible, unreviewed: rowUnreviewed, needsReview: rowNeeds, accepted: rowAccepted, source: "rows" };
		}
		function kbLifecycleAdvanceBody(input) {
			const bag = isPlainObject(input) ? input : {};
			if (bag.kind === "batch") return { all: true };
			if (bag.kind === "single" && typeof bag.path === "string" && bag.path.length > 0) return { paths: [bag.path] };
			return null;
		}
		function kbLifecycleUnreviewedReminder(count) {
			const value = asNumber(count);
			const n = value === null ? 0 : Math.max(0, Math.floor(value));
			return n > 0 ? "还有 " + String(n) + " 条尚未人工复核，请先审阅后再逐条通过" : "";
		}
		function kbLifecycleApproveModel(row, options) {
			const source = isPlainObject(row) ? row : {};
			const bag = isPlainObject(options) ? options : {};
			const info = kbLifecycleEligibility(source);
			const summaryPath = typeof bag.path === "string" && bag.path.length > 0
				? bag.path
				: (isPlainObject(source.summary) && typeof source.summary.path === "string" && source.summary.path.length > 0 ? source.summary.path : null);
			const visible = info.status === "needs_review";
			const disabled = visible !== true || info.eligible !== true || summaryPath === null;
			let hint = "";
			if (visible === true && info.reason === "unreviewed") hint = KB_LIFECYCLE_UNREVIEWED_HINT;
			else if (visible === true && summaryPath === null) hint = "当前条目没有摘要路径，无法推进为 accepted（后端会 skipped）";
			else if (visible !== true && info.status !== "accepted" && info.status !== "missing") hint = "当前生命周期为 " + kbLifecycleLabel(source) + "；只有 status=needs_review 且 reviewed_by=human 的条目可推进为 accepted（后端会 skipped）。";
			return {
				visible,
				disabled,
				label: KB_LIFECYCLE_APPROVE_LABEL,
				title: disabled !== true ? "审阅通过：将生命周期 status 从 needs_review 推进为 accepted（会备份并写审计）" : (hint.length > 0 ? hint : "当前条目不可推进"),
				hint,
				accepted: info.status === "accepted",
				status: info.status,
				reason: info.reason,
				path: summaryPath,
				eligibility: info
			};
		}
		function kbLifecycleBatchModel(data, rows, options) {
			const bag = isPlainObject(options) ? options : {};
			const counts = kbLifecycleBatchCounts(data, rows);
			const busy = bag.busy === true;
			return Object.assign({}, counts, {
				label: KB_LIFECYCLE_BATCH_APPROVE_LABEL + "（" + String(counts.eligible) + " 条可推进）",
				disabled: busy || counts.eligible <= 0,
				hint: counts.eligible > 0 ? "将 " + String(counts.eligible) + " 条已人工复核且 status=needs_review 的条目推进为 accepted（会备份并写审计）" : "没有可推进的条目（需 status=needs_review 且 reviewed_by=human）",
				unreviewedReminder: kbLifecycleUnreviewedReminder(counts.unreviewed)
			});
		}
		function kbLifecycleConfirmModel(input) {
			const bag = isPlainObject(input) ? input : {};
			if (bag.kind === "batch") {
				const eligibleValue = asNumber(bag.eligible);
				const unreviewedValue = asNumber(bag.unreviewed);
				const eligible = eligibleValue === null ? 0 : Math.max(0, Math.floor(eligibleValue));
				const unreviewedCount = unreviewedValue === null ? 0 : Math.max(0, Math.floor(unreviewedValue));
				const reminder = kbLifecycleUnreviewedReminder(unreviewedCount);
				const lines = [
					"将推进 " + String(eligible) + " 条已人工复核的条目：生命周期 status 由 needs_review 推进为 accepted。",
					reminder.length > 0 ? reminder + "。" : "当前没有未复核条目。",
					KB_LIFECYCLE_BATCH_STATEMENT
				];
				return {
					kind: "batch",
					title: "确认一键批量审阅通过",
					body: lines.join("\n"),
					confirmLabel: "确认推进 " + String(eligible) + " 条",
					cancelLabel: "取消",
					eligible,
					unreviewed: unreviewedCount,
					unreviewedReminder: reminder
				};
			}
			const row = isPlainObject(bag.row) ? bag.row : {};
			const title = typeof bag.title === "string" && bag.title.length > 0 ? bag.title : (typeof row.title === "string" ? row.title : "");
			const path = typeof bag.path === "string" ? bag.path : "";
			const lines = [];
			if (title.length > 0) lines.push("条目：" + title);
			if (path.length > 0) lines.push("文件：" + path);
			lines.push(KB_LIFECYCLE_CONFIRM_STATEMENT);
			return { kind: "single", title: "确认审阅通过", body: lines.join("\n"), confirmLabel: "确认审阅通过", cancelLabel: "取消", eligible: 1, unreviewed: 0, unreviewedReminder: "", targetTitle: title, path };
		}
		function kbLifecycleAdvanceResultModel(data, options) {
			const bag = isPlainObject(options) ? options : {};
			const raw = isPlainObject(data) ? data : {};
			const payload = raw.counts === undefined && isPlainObject(raw.data) ? raw.data : raw;
			const counts = isPlainObject(payload.counts) ? payload.counts : {};
			const changedArr = Array.isArray(payload.changed) ? payload.changed : [];
			const skippedArr = Array.isArray(payload.skipped) ? payload.skipped : [];
			const appliedRaw = asNumber(counts.applied);
			const changedRaw = asNumber(counts.changed);
			const skippedRaw = asNumber(counts.skipped);
			const applied = appliedRaw === null ? (changedRaw === null ? changedArr.filter((entry) => isPlainObject(entry) && entry.applied !== false).length : changedRaw) : Math.max(0, Math.floor(appliedRaw));
			const changed = changedRaw === null ? applied : Math.max(0, Math.floor(changedRaw));
			const skipped = skippedRaw === null ? skippedArr.length : Math.max(0, Math.floor(skippedRaw));
			const unreviewedSkipped = skippedArr.filter((entry) => isPlainObject(entry) && entry.reason === "unreviewed").length;
			const skippedReasons = [];
			for (const entry of skippedArr) {
				if (isPlainObject(entry) === false) continue;
				const reason = typeof entry.reason === "string" && entry.reason.length > 0 ? entry.reason : "";
				if (reason.length > 0 && skippedReasons.includes(reason) === false) skippedReasons.push(reason);
			}
			const parts = [];
			if (bag.mode === "batch") parts.push("批量审阅通过完成：已推进 " + String(applied) + " 条，跳过 " + String(skipped) + " 条。");
			else parts.push((applied > 0 ? "审阅通过完成：已推进 " + String(applied) + " 条" : "审阅通过未推进：已推进 0 条") + "，跳过 " + String(skipped) + " 条。");
			if (payload.dry_run === true) parts.push("（dry-run 预览，未写盘）");
			const message = typeof payload.message === "string" && payload.message.trim().length > 0 ? payload.message.trim() : (typeof payload.note === "string" && payload.note.trim().length > 0 ? payload.note.trim() : "");
			if (message.length > 0) parts.push(message);
			if (skippedReasons.length > 0) parts.push("跳过原因：" + skippedReasons.join(" / "));
			if (unreviewedSkipped > 0) parts.push("其中 " + String(unreviewedSkipped) + " 条未人工复核，请先审阅后再逐条通过。");
			return {
				applied,
				changed,
				skipped,
				unreviewedSkipped,
				skippedReasons,
				tone: applied > 0 ? "ok" : (skipped > 0 ? "warn" : "ok"),
				text: parts.join(" ")
			};
		}
		function kbLifecycleErrorModel(error, options) {
			const bag = isPlainObject(options) ? options : {};
			const message = error instanceof Error ? error.message : (isPlainObject(error) && typeof error.message === "string" ? error.message : String(error));
			const base = "审阅通过失败：" + (message.length > 0 ? message : "未知错误");
			const unreviewed = asNumber(bag.unreviewed);
			const reminder = bag.reviewReminder === true || (unreviewed !== null && unreviewed > 0)
				? " 若条目尚未人工复核，请先在审阅队列完成人工复核（reviewed_by: human）后再审阅通过。"
				: "";
			return { tone: "danger", text: base + reminder };
		}
		/** 确认流程执行器（可注入 send/reload/onUpdated 供离线断言；不注入时走 kbSend）。 */
		async function kbLifecycleRunAdvance(input) {
			const bag = isPlainObject(input) ? input : {};
			const kind = bag.kind === "batch" ? "batch" : "single";
			const body = kbLifecycleAdvanceBody(kind === "batch" ? { kind: "batch" } : { kind: "single", path: bag.path });
			if (body === null) {
				return { ok: false, sent: false, body: null, refresh: false, notice: { tone: "danger", text: "审阅通过失败：缺少目标条目路径，未发送请求。" } };
			}
			const eligible = asNumber(bag.eligible);
			if (kind === "batch" && eligible !== null && eligible <= 0) {
				return { ok: false, sent: false, body: null, refresh: false, notice: { tone: "warn", text: "当前没有可推进的条目（需 status=needs_review 且 reviewed_by=human）。" } };
			}
			const send = typeof bag.send === "function" ? bag.send : kbSend;
			const reload = typeof bag.reload === "function" ? bag.reload : null;
			const onUpdated = typeof bag.onUpdated === "function" ? bag.onUpdated : null;
			try {
				const data = await send("kb-lifecycle-advance", body);
				const result = kbLifecycleAdvanceResultModel(data, { mode: kind });
				if (reload !== null) reload();
				if (onUpdated !== null) onUpdated(result);
				return { ok: true, sent: true, body, refresh: true, result, notice: { tone: result.tone, text: result.text } };
			} catch (error) {
				const model = kbLifecycleErrorModel(error, { unreviewed: bag.unreviewed, reviewReminder: true });
				return { ok: false, sent: true, body, refresh: false, notice: { tone: model.tone, text: model.text } };
			}
		}
		function kbLifecycleListHint(row) {
			return kbLifecycleLabel(row) + " · " + kbReviewShortLabel(row);
		}
		/** 无状态确认对话框（便于直接渲染断言取消/确认回调）。 */
		function KbLifecycleConfirmDialog(props) {
			const p = isPlainObject(props) ? props : {};
			const model = isPlainObject(p.model) ? p.model : kbLifecycleConfirmModel({ kind: "single" });
			const busy = p.busy === true;
			return h("div", { className: "kb-lifecycleBackdrop", "data-role": "lifecycle-confirm-backdrop", onClick: () => { if (busy !== true && typeof p.onCancel === "function") p.onCancel(); } },
				h("div", { className: "kb-lifecycleDialog", role: "dialog", "aria-modal": "true", "data-role": "lifecycle-confirm", "data-kind": model.kind, onClick: (event) => { event.stopPropagation(); } },
					h("div", { className: "kb-lifecycleDialogTitle" }, model.title),
					h("div", { className: "kb-lifecycleDialogBody", "data-role": "lifecycle-confirm-body" }, model.body),
					busy === true ? h("div", { className: "kb-footNote", "data-role": "lifecycle-confirm-busy" }, "正在推进并写入审计…") : null,
					h("div", { className: "kb-lifecycleDialogActions" },
						h(KbButton, { tone: "quiet", disabled: busy, "data-role": "lifecycle-confirm-cancel", onClick: () => { if (busy !== true && typeof p.onCancel === "function") p.onCancel(); } }, model.cancelLabel || "取消"),
						h(KbButton, { tone: "primary", disabled: busy, "data-role": "lifecycle-confirm-ok", onClick: () => { if (busy !== true && typeof p.onConfirm === "function") p.onConfirm(model); } }, busy === true ? "推进中…" : (model.confirmLabel || "确认")))
				)
			);
		}
		function kbDispatchLifecycleUpdated() {
			try {
				if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof Event === "function") window.dispatchEvent(new Event(KB_LIFECYCLE_UPDATED_EVENT));
			} catch { /* 无窗口/事件环境：忽略，下次挂载重新读取即可 */ }
		}
		async function copyKbText(text) {
			const value = typeof text === "string" ? text : "";
			if (value.length === 0) return false;
			try {
				if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
					await navigator.clipboard.writeText(value);
					return true;
				}
			} catch {
				/* 回退到 execCommand */
			}
			try {
				if (typeof document === "undefined" || typeof document.createElement !== "function") return false;
				const area = document.createElement("textarea");
				area.value = value;
				area.setAttribute("readonly", "");
				area.style.position = "fixed";
				area.style.opacity = "0";
				document.body.appendChild(area);
				if (typeof area.select === "function") area.select();
				const ok = typeof document.execCommand === "function" ? document.execCommand("copy") : false;
				document.body.removeChild(area);
				return ok === true;
			} catch {
				return false;
			}
		}

		/** 选中文本的定位 needle：多行选区取第一行，行数用于估算高亮范围。 */
		function kbSelectionInfo(selection) {
			const raw = typeof selection === "string" ? selection : "";
			const parts = raw.split(/\r?\n/).map((part) => part.trim()).filter((part) => part.length > 0);
			const first = parts.length > 0 ? parts[0] : raw;
			return {
				needle: first.replace(/\s+/g, " ").trim().slice(0, 200),
				lineCount: Math.max(1, parts.length)
			};
		}

		function kbFindSelection(lines, selection) {
			const list = Array.isArray(lines) ? lines : [];
			const info = kbSelectionInfo(selection);
			if (info.needle.length === 0) return null;
			for (let index = 0; index < list.length; index += 1) {
				const line = list[index];
				const text = line !== null && typeof line === "object" && typeof line.text === "string" ? line.text : "";
				if (text.replace(/\s+/g, " ").indexOf(info.needle) < 0) continue;
				const start = typeof line.n === "number" ? line.n : index + 1;
				return { start, end: start + info.lineCount - 1, needle: info.needle };
			}
			return null;
		}

		function isKbMarkdownPath(path) {
			return typeof path === "string" && path.length > 0 && /\.md$/i.test(path);
		}

		function KbLiteratureTab(props) {
			const [query, setQuery] = React.useState("");
			const [status, setStatus] = React.useState("");
			const [flag, setFlag] = React.useState("");
			const [sort, setSort] = React.useState(null);
			const [pinTracked, setPinTracked] = React.useState(false);
			const [selected, setSelected] = React.useState(null);
			const [lifecycleDialog, setLifecycleDialog] = React.useState(null);
			const [lifecycleBusy, setLifecycleBusy] = React.useState(false);
			const [lifecycleNotice, setLifecycleNotice] = React.useState(null);
			const [copiedKey, setCopiedKey] = React.useState("");
			/* R15-A：PDF 打开结果必须给可见提示（旧实现只 console.warn）。 */
			const [pdfNotice, setPdfNotice] = React.useState(null);
			const [pdfBusy, setPdfBusy] = React.useState(false);
			const [pdfPicker, setPdfPicker] = React.useState([]);
			const [pdfMeta, setPdfMeta] = React.useState({ action: null, via: null, code: null });
			const [state, reload] = useKbQuery("kb-literature", { q: query, status, flag }, [query, status, flag]);
			const graphSnapshot = useKbGraphSnapshot();
			const graphIndex = React.useMemo(() => kbGraphSortIndex(graphSnapshot), [graphSnapshot]);
			const data = state.data;
			const rows = (data && data.rows) || [];
			/* 排序 + 置顶已跟踪只作用于展示行；排序在组内生效，置顶组恒在前。 */
			const displayRows = React.useMemo(
				() => kbSortLiteratureRows(rows, sort, graphIndex, { pinTracked }),
				[state.data, sort, graphSnapshot, pinTracked]
			);
			const counts = (data && data.counts) || {};
			const current = selected === null ? null : rows.find((row) => row.citekey === selected) || null;
			const summaryPath = current !== null && current.summary !== null ? current.summary.path : null;
			const entryQuery = kbEntryQueryPlan(summaryPath);
			const [entryState] = useKbQuery("kb-entry", { path: entryQuery.path }, [summaryPath], { enabled: entryQuery.enabled });
			const entry = entryState.data;
			/* R15-A：本地 PDF 模型 + 统一打开入口（Agentero 优先，右栏兜底）。 */
			const pdfLocalModel = current === null ? null
				: (typeof current.pdfPath === "string" && current.pdfPath !== ""
					? { ok: true, absPath: current.pdfPath, title: current.citekey, type: PDF_TAB_TYPE }
					: { ok: false, message: "没有本地 PDF" });
			/* R15-A（审计定稿 API）：target → decision → dispatch 一条链，失败给可见提示。 */
			const pdfServices = kbAgenteroServices();
			const pdfCaps = kbPdfCaps(pdfServices);
			const pdfTarget = current === null ? kbPdfTargets({}) : kbPdfTargets({ source: current, pdf: pdfLocalModel });
			const pdfCanTry = kbPdfOpenModel({ target: pdfTarget, agentero: null, caps: pdfCaps }).clickable === true;
			const runOpenPdf = (row) => {
				if (row === null || row === undefined || pdfBusy === true) return;
				const local = typeof row.pdfPath === "string" && row.pdfPath !== ""
					? { ok: true, absPath: row.pdfPath, title: row.citekey, type: PDF_TAB_TYPE }
					: { ok: false, message: "没有本地 PDF" };
				const target = kbPdfTargets({ source: row, pdf: local });
				setPdfBusy(true);
				setPdfNotice(null);
				setPdfPicker([]);
				setPdfMeta({ action: null, via: null, code: null });
				Promise.resolve(kbPdfOpenFlow({ target, services: pdfServices, caps: pdfCaps })).then((out) => {
					setPdfBusy(false);
					const result = out.result === null || out.result === undefined ? {} : out.result;
					const action = out.decision === null || out.decision === undefined ? "" : out.decision.action;
					if (action === "picker") {
						const model = isPlainObject(out.agentero) ? out.agentero : null;
						setPdfPicker(model !== null && Array.isArray(model.candidates) ? model.candidates : []);
						setPdfMeta({ action: "picker", via: null, code: "ambiguous" });
						setPdfNotice({ tone: "warn", text: "Agentero 命中多个候选，请选择一篇；仍可继续使用右栏本地 PDF。" });
						return;
					}
					setPdfMeta({ action, via: result.via ?? null, code: result.code ?? (out.decision && out.decision.code) ?? null });
					if (action === "manual") {
						const value = target.doi !== null ? target.doi : (target.title !== null ? target.title : target.absPath);
						if (typeof value === "string" && value.length > 0) {
							Promise.resolve(copyKbText(value)).then((ok) => setPdfNotice({ tone: ok === true ? "ok" : "warn", text: (ok === true ? "已复制，可手动在 Agentero 中查找：" : "复制失败：") + value }), () => setPdfNotice({ tone: "warn", text: "复制失败：" + value }));
							return;
						}
					}
					setPdfNotice({
						tone: result.opened === true ? "ok" : "warn",
						text: kbPdfOpenNotice(result, result.via === "agentero" ? String(row.title || row.citekey) : String(row.citekey))
					});
				}, (error) => {
					setPdfBusy(false);
					setPdfNotice({ tone: "warn", text: "打开失败：" + (error !== null && error !== undefined && error.message ? error.message : String(error)) });
				});
			};
			const choosePdfCandidate = (row, entry) => {
				if (isPlainObject(entry) !== true || pdfBusy === true) return;
				const local = typeof row.pdfPath === "string" && row.pdfPath !== ""
					? { ok: true, absPath: row.pdfPath, title: row.citekey, type: PDF_TAB_TYPE }
					: { ok: false, message: "没有本地 PDF" };
				const target = kbPdfTargets({ source: row, pdf: local });
				setPdfPicker([]);
				const result = kbPdfOpenDispatch({ action: "agentero", openId: entry.openId, address: entry.address, absPath: target.absPath, label: target.title }, pdfServices);
				setPdfMeta({ action: "agentero", via: result.via ?? null, code: result.code ?? null });
				setPdfNotice({
					tone: result.opened === true ? "ok" : "warn",
					text: kbPdfOpenNotice(result, String(entry.title || entry.openId))
				});
			};
			/* 单条/批量审阅通过与确认对话框状态模型。 */
			const lifecycleCounts = kbLifecycleBatchCounts(data, rows);
			const lifecycleBatchModel = kbLifecycleBatchModel(data, rows, { busy: lifecycleBusy });
			const lifecycleApproveModel = current === null ? null : kbLifecycleApproveModel(current, { path: current.summary !== null ? current.summary.path : null });
			const lifecycleUnreviewedReminder = kbLifecycleUnreviewedReminder(lifecycleCounts.unreviewed);
			const openLifecycleApprove = () => {
				if (lifecycleBusy === true || lifecycleApproveModel === null || lifecycleApproveModel.visible !== true || lifecycleApproveModel.disabled === true) return;
				setLifecycleNotice(null);
				setLifecycleDialog({ kind: "single", path: lifecycleApproveModel.path, title: current !== null ? String(current.title || current.citekey) : "", citekey: current !== null ? current.citekey : "" });
			};
			const openLifecycleBatch = () => {
				if (lifecycleBusy === true || lifecycleBatchModel.disabled === true) return;
				setLifecycleNotice(null);
				setLifecycleDialog({ kind: "batch" });
			};
			const lifecycleDialogModel = lifecycleDialog === null ? null : (lifecycleDialog.kind === "batch"
				? kbLifecycleConfirmModel({ kind: "batch", eligible: lifecycleCounts.eligible, unreviewed: lifecycleCounts.unreviewed })
				: kbLifecycleConfirmModel({ kind: "single", row: current, title: lifecycleDialog.title, path: lifecycleDialog.path }));
			const confirmLifecycleDialog = () => {
				const dialog = lifecycleDialog;
				if (dialog === null || lifecycleBusy === true) return;
				const kind = dialog.kind === "batch" ? "batch" : "single";
				const path = kind === "single" && typeof dialog.path === "string" ? dialog.path : "";
				setLifecycleBusy(true);
				kbLifecycleRunAdvance({
					kind,
					path,
					eligible: kind === "batch" ? lifecycleCounts.eligible : undefined,
					unreviewed: lifecycleCounts.unreviewed,
					send: kbSend,
					reload: () => { reload(); },
					onUpdated: () => { kbDispatchLifecycleUpdated(); }
				}).then((out) => {
					if (out.notice !== null && out.notice !== undefined) setLifecycleNotice({ tone: out.notice.tone, text: out.notice.text });
					setLifecycleDialog(null);
				}).finally(() => { setLifecycleBusy(false); });
			};
			return h("div", { className: "kb-tab" },
				h("div", { className: "kb-toolbar" },
					h("input", { className: "kb-input kb-search kb-inputWide", placeholder: "搜索 citekey / 标题 / 作者 / 期刊 / DOI", value: query, onChange: (event) => setQuery(event.target.value) }),
					h(KbSortControl, { value: sort, onChange: setSort, role: "literature-sort" }),
					h(KbButton, {
						tone: "quiet",
						active: pinTracked === true,
						"data-role": "kb-pin-tracked",
						"aria-pressed": pinTracked === true ? "true" : "false",
						title: "把已跟踪论文节点、或已跟踪作者节点（AUTHORED）相关的论文置顶；再点取消",
						onClick: () => setPinTracked(pinTracked !== true)
					}, pinTracked === true ? "取消置顶已跟踪" : "置顶已跟踪"),
					h("select", { className: "kb-select", value: status, onChange: (event) => setStatus(event.target.value) },
						h("option", { value: "" }, "全部状态"),
						h("option", { value: "needs_review" }, KB_LIFECYCLE_LABELS.needs_review),
						h("option", { value: "accepted" }, KB_LIFECYCLE_LABELS.accepted),
						h("option", { value: "rejected" }, KB_LIFECYCLE_LABELS.rejected),
						h("option", { value: "missing" }, "无摘要")
					),
					h(KbButton, { tone: "quiet", active: flag === "missing_sections", onClick: () => setFlag(flag === "missing_sections" ? "" : "missing_sections") }, "缺小节 " + String(counts.summariesMissingSections === undefined ? "" : counts.summariesMissingSections)),
					h(KbButton, { tone: "quiet", active: flag === "no_summary", onClick: () => setFlag(flag === "no_summary" ? "" : "no_summary") }, "无摘要 " + String(counts.withoutSummary === undefined ? "" : counts.withoutSummary)),
					h(KbButton, { tone: "quiet", onClick: reload }, "刷新"),
					h(KbButton, {
						tone: "primary",
						"data-role": "literature-lifecycle-batch-approve",
						disabled: lifecycleBatchModel.disabled === true,
						title: lifecycleBatchModel.hint,
						onClick: openLifecycleBatch
					}, lifecycleBusy === true && lifecycleDialog !== null && lifecycleDialog.kind === "batch" ? "推进中…" : lifecycleBatchModel.label),
					lifecycleUnreviewedReminder.length > 0 ? h("span", { className: "kb-footNote", "data-role": "literature-lifecycle-unreviewed-inline" }, lifecycleUnreviewedReminder) : null
				),
				h("div", { className: "kb-notice is-muted", "data-role": "literature-lifecycle-note" }, KB_LIFECYCLE_REVIEW_HINT),
				lifecycleNotice === null ? null : h("div", {
					className: "kb-notice is-" + (lifecycleNotice.tone === "danger" ? "danger" : (lifecycleNotice.tone === "warn" ? "warn" : "ok")),
					"data-role": "literature-lifecycle-notice",
					role: "status"
				}, lifecycleNotice.text),
				/* R15-A：PDF 打开结果给用户可见提示（成功 / 失败原因都在这里，不再只 console.warn）。 */
				pdfNotice === null ? null : h("div", {
					className: "kb-notice " + (pdfNotice.tone === "ok" ? "is-ok" : "is-warn"),
					"data-role": "pdf-open-notice",
					"data-pdf-action": pdfMeta.action ?? "",
					"data-pdf-via": pdfMeta.via ?? "",
					"data-pdf-code": pdfMeta.code ?? "",
					role: "status"
				}, pdfNotice.text),
				pdfPicker.length === 0 ? null : h(KbPdfPicker, { candidates: pdfPicker, onPick: (entry) => choosePdfCandidate(current, entry) }),
				state.error !== null ? h(KbErrorBox, { message: state.error, onRetry: reload }) : null,
				lifecycleDialog === null || lifecycleDialogModel === null ? null : h(KbLifecycleConfirmDialog, {
					key: "lifecycle-confirm",
					model: lifecycleDialogModel,
					busy: lifecycleBusy,
					onCancel: () => { if (lifecycleBusy !== true) setLifecycleDialog(null); },
					onConfirm: confirmLifecycleDialog
				}),
				h(KbSplitPane, { tabId: "literature" },
					h("div", { className: "kb-splitLeft kb-scroll" },
						state.loading === true && rows.length === 0 ? h(KbLoading, null) : null,
						rows.length === 0 && state.loading === false ? h(KbEmpty, null, "没有匹配的论文。") : null,
						h("table", { className: "kb-table kb-literatureTable" },
							h("thead", null, h("tr", null,
								h("th", null, "论文"),
								h("th", null, "年"),
								h("th", null, "摘要"),
								h("th", null, "深读"),
								h("th", null, "原文")
							)),
							h("tbody", null, displayRows.map((row) => h("tr", {
								key: row.citekey,
								className: row.citekey === selected ? "is-selected" : "",
								"data-clickable": "1",
								onClick: () => setSelected(row.citekey)
							},
								h("td", null,
									h("div", { className: "kb-cellTitle" }, row.title),
									h("div", { className: "kb-cellMeta" }, row.citekey + (row.journal ? " · " + row.journal : "") + " · " + kbLifecycleListHint(row))
								),
								h("td", null, row.year === null ? "—" : String(row.year)),
								h("td", null,
									row.summary === null
										? h(KbChip, { tone: "danger" }, "缺")
										: h(KbChip, { tone: row.summary.ok ? "ok" : "warn" }, row.summary.ok ? "完整" : "缺 " + String(row.summary.missing.length)),
									h("div", { className: "kb-cellMeta" }, kbReviewShortLabel(row))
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
									h(KbChip, { tone: kbLifecycleTone(current) }, "生命周期：" + kbLifecycleLabel(current)),
									h(KbChip, { tone: kbReviewAxis(current).tone }, kbReviewAxis(current).label),
									h(KbButton, {
										tone: "quiet",
										title: "复制 citekey",
										onClick: async () => {
											const ok = await copyKbText(current.citekey);
											setCopiedKey(ok ? current.citekey : "");
										}
									}, copiedKey === current.citekey ? "已复制" : "复制 citekey")
								),
								h("div", { className: "kb-metaText" }, current.authorsLabel + (current.doi ? " · DOI " + current.doi : "")),
								h("div", { className: "kb-footNote" }, KB_CITEKEY_HINT)
							),
							h("div", { className: "kb-toolbar" },
								h(KbButton, {
									tone: "primary",
									onClick: () => kbOpenTab("compare", current.citekey, null, {
										entryPath: current.summary !== null ? current.summary.path : null,
										sourcePath: typeof current.text === "string" ? current.text : null
									})
								}, "原文对照"),
								/* R15-A：有 DOI/标题 + Agentero 服务即可点；无本地 PDF 但 Agentero 命中也能打开。 */
								h(KbButton, {
									tone: "quiet",
									"data-pdf-action": "open",
									"data-pdf-via": "",
									"data-pdf-code": "",
									disabled: pdfCanTry !== true || pdfBusy === true,
									title: current.pdfPath !== null && current.pdfPath !== undefined
										? "Agentero 优先（DOI/标题匹配），未命中回退右栏本地 PDF：" + current.pdfPath
										: (pdfCanTry === true ? "本地无 PDF：命中 Agentero 时直接在 Agentero 中打开" : "没有本地 PDF，也没有可用的 Agentero 服务"),
									onClick: () => runOpenPdf(current)
								}, pdfBusy === true ? "打开中…" : "打开 PDF"),
								h(KbButton, {
									tone: "quiet",
									disabled: current.summary === null,
									title: current.summary === null ? "这篇论文没有摘要条目，因此没有可复核记录" : "在审阅队列中按 citekey 定位对应记录",
									onClick: () => kbOpenTab("review", kbReviewJumpTarget(current))
								}, "去审阅队列")
							),
							h(KbSection, { title: "复核与生命周期（两轴）" },
								h("div", { className: "kb-metaLine" },
									h(KbChip, { tone: kbLifecycleTone(current) }, "生命周期：" + kbLifecycleLabel(current)),
									h(KbChip, { tone: kbReviewAxis(current).tone }, kbReviewAxis(current).label)
								),
								h("div", { className: "kb-toolbar", "data-role": "literature-lifecycle-actions" },
									lifecycleApproveModel !== null && lifecycleApproveModel.visible === true
										? h(KbButton, {
											tone: "primary",
											"data-role": "literature-lifecycle-approve",
											disabled: lifecycleApproveModel.disabled === true || lifecycleBusy === true,
											title: lifecycleApproveModel.title,
											onClick: openLifecycleApprove
										}, lifecycleBusy === true && lifecycleDialog !== null && lifecycleDialog.kind === "single" ? "推进中…" : lifecycleApproveModel.label)
										: null,
									lifecycleApproveModel !== null && lifecycleApproveModel.accepted === true
										? h("span", { className: "kb-metaText", "data-role": "literature-lifecycle-accepted" }, "生命周期已接受（accepted）")
										: null
								),
								lifecycleApproveModel !== null && lifecycleApproveModel.hint.length > 0
									? h("div", { className: "kb-notice is-muted", "data-role": "literature-lifecycle-approve-hint" }, lifecycleApproveModel.hint)
									: null,
								h("div", { className: "kb-metaText" }, kbLifecycleNote(current)),
								h("div", { className: "kb-footNote" },
									current.summary === null
										? "这篇论文还没有摘要条目（scripts/assemble_summary.py 未跑），因此没有复核记录可跳转。"
										: kbLifecycleMeaning(current) + " 复核轴 = reviewed_by + 队列裁决（当前 " + kbReviewAxis(current).label + "）；复核签字 ≠ 生命周期推进：/kb accept all 只补复核签字，不会改 status；已完成人工复核（reviewed_by: human）且 status=needs_review 的条目可点击「" + KB_LIFECYCLE_APPROVE_LABEL + "」推进为 accepted（操作会备份并写审计；其他状态由后端按 skipped 处理）。"
								)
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
									entry === null || entryState.loading === true ? h(KbLoading, null) : h("div", { className: "kb-preview" }, h(KbMarkdown, { text: String(entry.body || ""), limit: 500 })),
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

		/* -------------------- R5-T10：用 Agentero 打开原文 -------------------- */

		const KB_AGENTERO_ADDRESS_PREFIX = "dsh-resource://agentero-paper/";
		const KB_AGENTERO_MATCH_PATH = "/kb-agentero-match";
		const KB_AGENTERO_NOT_FOUND_TEXT = "Agentero 库中未找到（共 61 篇）；可在 Agentero 导入或先上传 PDF。";
		const KB_AGENTERO_NO_SERVICE_TEXT = "无法自动打开：未检测到 Agentero 服务或右侧栏服务；请复制地址后手动打开。";

		/** 当前论文的匹配条件：DOI 优先，缺失时才退回标题。 */
		function kbAgenteroQuery(row) {
			const source = isPlainObject(row) ? row : {};
			const doi = typeof source.doi === "string" ? source.doi.trim() : "";
			if (doi.length > 0) return { doi, title: null, basis: "doi" };
			const title = typeof source.title === "string" ? source.title.trim() : "";
			if (title.length > 0) return { doi: null, title, basis: "title" };
			return null;
		}

		/** GET /api/scholar-graph/kb-agentero-match?...（只读，不写 Agentero 库）。 */
		function kbAgenteroMatchUrl(row) {
			const query = kbAgenteroQuery(row);
			if (query === null) return null;
			const params = new URLSearchParams();
			if (query.doi !== null) params.set("doi", query.doi);
			if (query.title !== null) params.set("title", query.title);
			const suffix = params.toString();
			return suffix.length === 0 ? null : API_PREFIX + KB_AGENTERO_MATCH_PATH + "?" + suffix;
		}

		/**
		 * Agentero 只认 `papers/<id>`，裸 id 会 404。这里同时做归一化与拒绝：
		 * 服务端返回的 openId 原样保留；只给 id 时补前缀；路径穿越/空白一律拒绝。
		 */
		function kbAgenteroOpenId(value) {
			const raw = typeof value === "string" ? value.trim() : "";
			if (raw.length === 0 || raw.indexOf("..") >= 0 || raw.indexOf("\\") >= 0 || /\s/.test(raw)) return null;
			const openId = raw.indexOf("papers/") === 0 ? raw : "papers/" + raw.replace(/^\/+/, "");
			if (/^papers\/[^/?#]+$/.test(openId) === false) return null;
			return openId;
		}

		function kbAgenteroNotFoundText(scanned) {
			const count = typeof scanned === "number" && scanned > 0 ? scanned : 61;
			return "Agentero 库中未找到（共 " + String(count) + " 篇）；可在 Agentero 导入或先上传 PDF。";
		}

		function kbAgenteroAddress(body, openId) {
			const raw = isPlainObject(body) && typeof body.address === "string" ? body.address.trim() : "";
			if (raw.indexOf(KB_AGENTERO_ADDRESS_PREFIX) === 0 && raw.indexOf("..") < 0) return raw;
			if (typeof openId !== "string" || openId.length === 0) return null;
			return KB_AGENTERO_ADDRESS_PREFIX + openId;
		}

		/** 把 match 响应归一化成 UI 可判定的四态：hit / not_found / ambiguous / error。 */
		function kbAgenteroMatchModel(body) {
			const data = isPlainObject(body) && isPlainObject(body.data) ? body.data : body;
			if (isPlainObject(data) === false) return { status: "error", message: "Agentero 匹配响应不可解析" };
			const scanned = typeof data.scanned === "number" ? data.scanned : 61;
			const candidates = (Array.isArray(data.candidates) ? data.candidates : []).map((entry) => {
				const source = isPlainObject(entry) ? entry : {};
				const openId = kbAgenteroOpenId(source.openId !== undefined ? source.openId : source.id);
				return {
					id: typeof source.id === "string" ? source.id : null,
					title: typeof source.title === "string" ? source.title : null,
					doi: typeof source.doi === "string" ? source.doi : null,
					openId,
					address: openId === null ? null : kbAgenteroAddress(source, openId)
				};
			}).filter((entry) => entry.openId !== null);
			const reason = typeof data.reason === "string" ? data.reason : "";
			if (data.matched === true && candidates.length === 0) {
				const openId = kbAgenteroOpenId(data.openId !== undefined ? data.openId : data.id);
				if (openId === null) return { status: "error", message: "Agentero 命中但返回了无效 id（契约变更）" };
				const address = kbAgenteroAddress(data, openId);
				if (address === null) return { status: "error", message: "Agentero 命中但缺少可打开地址（契约变更）" };
				return {
					status: "hit",
					id: typeof data.id === "string" ? data.id : null,
					openId,
					address,
					title: typeof data.title === "string" ? data.title : null,
					doi: typeof data.doi === "string" ? data.doi : null,
					matchedBy: typeof data.matchedBy === "string" ? data.matchedBy : null,
					scanned
				};
			}
			if (candidates.length > 1 || reason === "ambiguous" || reason.indexOf("ambiguous") >= 0) {
				return { status: "ambiguous", reason, scanned, candidates };
			}
			return { status: "not_found", reason, scanned, message: kbAgenteroNotFoundText(scanned) };
		}

		/** 仅读取服务；服务缺席时返回 null，绝不在这里自造阅读器。 */
		function kbAgenteroServices() {
			let agentero = null;
			let sidebarRight = rightbarBridge;
			try {
				if (kbPluginCtx !== null && typeof kbPluginCtx.get === "function") {
					const found = kbPluginCtx.get("agentero");
					if (found !== null && found !== undefined) agentero = found;
					if (sidebarRight === null) {
						const sidebar = kbPluginCtx.get("sidebarRight");
						if (sidebar !== null && sidebar !== undefined) sidebarRight = sidebar;
					}
				}
			} catch {
				/* ctx.get 可能因服务未注册而抛错：按缺席处理，页面仍可显示地址。 */
			}
			return { agentero, sidebarRight };
		}

		function kbAgenteroOpenPlan(result, services) {
			const source = isPlainObject(result) ? result : {};
			const bag = isPlainObject(services) ? services : {};
			const openId = kbAgenteroOpenId(source.openId !== undefined ? source.openId : source.id);
			const address = openId === null ? null : kbAgenteroAddress(source, openId);
			if (openId === null || address === null) {
				return { mode: "manual", openId: null, address: null, message: "Agentero 返回的地址无效，无法自动打开；请复制 DOI 后手动查找。" };
			}
			if (bag.agentero !== null && bag.agentero !== undefined && typeof bag.agentero.open === "function") {
				return { mode: "agentero", openId, address, message: null };
			}
			if (bag.sidebarRight !== null && bag.sidebarRight !== undefined && typeof bag.sidebarRight.openResource === "function") {
				return { mode: "sidebarRight", openId, address, message: null };
			}
			return { mode: "manual", openId, address, message: KB_AGENTERO_NO_SERVICE_TEXT };
		}

		/**
		 * 真正的打开动作：agentero.open("paper", openId) 优先；服务没有 opener
		 * 返回 false 时退回右栏地址。两者都不可用只报事实，不伪造成功。
		 */
		function kbAgenteroDispatch(plan, services) {
			const target = isPlainObject(plan) ? plan : {};
			const bag = isPlainObject(services) ? services : {};
			const openId = kbAgenteroOpenId(target.openId);
			const address = typeof target.address === "string" ? target.address : null;
			let lastError = null;
			if (target.mode === "agentero" && openId !== null && bag.agentero !== null && bag.agentero !== undefined && typeof bag.agentero.open === "function") {
				try {
					const opened = bag.agentero.open("paper", openId);
					if (opened !== false) return { opened: true, via: "agentero", openId, address };
					lastError = "Agentero 没有可用的 paper opener";
				} catch (error) {
					lastError = error !== null && error !== undefined && error.message ? error.message : String(error);
				}
			}
			if (address !== null && bag.sidebarRight !== null && bag.sidebarRight !== undefined && typeof bag.sidebarRight.openResource === "function") {
				try {
					bag.sidebarRight.openResource(address);
					return { opened: true, via: "sidebarRight", openId, address };
				} catch (error) {
					lastError = error !== null && error !== undefined && error.message ? error.message : String(error);
				}
			}
			return {
				opened: false,
				via: null,
				openId,
				address,
				message: KB_AGENTERO_NO_SERVICE_TEXT + (lastError === null ? "" : "（" + lastError + "）")
			};
		}

/* -------------------- R15-A：论文 PDF 打开统一入口（Agentero 优先，右栏兜底） -------------------- */

/* -------------------- R15-A 审计定稿 API：kbPdfTargets / kbPdfOpenModel / kbPdfOpenDispatch / kbPdfOpenFlow -------------------- */

		/**
		 * 审计 §1.3.1-1：归一化输入（文献库行 / 图谱节点 / 右栏地址）→ 统一 target。
		 * pdf 参数是 pdfOpenModel() 的结果（可缺省）；pdfCode 保留它的拒绝码。
		 */
		function kbPdfTargets(input) {
			const src = isPlainObject(input) ? input : {};
			const source = isPlainObject(src.source) ? src.source : {};
			const pdf = isPlainObject(src.pdf) ? src.pdf : null;
			const links = isPlainObject(source.links) ? source.links : {};
			const text = (value) => (typeof value === "string" && value.trim().length > 0 ? value.trim() : null);
			const doi = text(source.doi) ?? text(links.doi);
			const title = text(source.title) ?? text(source.paperTitle) ?? text(source.label);
			const pdfPath = text(source.pdfPath) ?? text(source.pdf_path);
			const absPath = pdf !== null && pdf.ok === true && typeof pdf.absPath === "string" ? pdf.absPath : pdfPath;
			const citekey = text(source.citekey) ?? text(source.kbCitekey);
			const paperId = text(source.id) ?? (citekey === null ? null : citekey);
			return {
				paperId,
				doi,
				title,
				citekey,
				absPath,
				pdfCode: pdf === null ? null : (pdf.ok === true ? null : (text(pdf.code) ?? "no-entry")),
				canMatch: doi !== null || title !== null
			};
		}

		/**
		 * 审计 §1.3.1-2 / §1.3.2：纯决策。caps 只传能力布尔（不传服务对象 ⇒ 可单测）。
		 * caps = { agenteroOpen, sidebarRightOpenResource, betterSidebarOpenTab }
		 * agentero = kbAgenteroMatchModel() 的四态结果（未匹配时传 null）。
		 */
		function kbPdfOpenModel(input) {
			const src = isPlainObject(input) ? input : {};
			const text = (value) => (typeof value === "string" && value.trim().length > 0 ? value.trim() : null);
			const target = isPlainObject(src.target) ? src.target : kbPdfTargets({});
			const caps = isPlainObject(src.caps) ? src.caps : {};
			const model = isPlainObject(src.agentero) ? src.agentero : null;
			const hasLocal = typeof target.absPath === "string" && target.absPath.length > 0;
			const localHref = hasLocal ? target.absPath : null;
			const localLabel = "打开本地 PDF（右栏）";
			const agenteroOpen = caps.agenteroOpen === true;
			const sidebarOpen = caps.sidebarRightOpenResource === true;
			const bottomSidebar = caps.betterSidebarOpenTab === true;
			const copyLabel = target.doi !== null ? "复制 DOI" : (target.title !== null ? "复制标题" : "复制路径");
			const manualHint = target.doi !== null ? "Agentero 不可用或未命中：可复制 DOI 手动查找" : "Agentero 不可用：可复制标题或路径手动查找";
			const localHint = sidebarOpen === true
				? (bottomSidebar === true ? "按本地 PDF 打开（官方 sidebarRight.openResource 优先，失败回退 better-sidebar）" : "按本地 PDF 打开（官方 sidebarRight.openResource）")
				: "按本地 PDF 打开（better-sidebar 回退，未检测到官方 sidebarRight.openResource）";
			if (model === null && target.canMatch === true && agenteroOpen === true) {
				/* 预匹配（未打网络）：按钮先显示可点的「用 Agentero 打开」，点击后再 match。 */
				return { action: "agentero", pending: true, openId: null, address: null, absPath: localHref, label: "用 Agentero 打开", hint: "先在 Agentero 中按 DOI / 标题匹配，未命中自动回退右栏本地 PDF", clickable: true, code: null };
			}
			if (model !== null && model.status === "hit") {
				const openId = text(model.openId);
				const address = text(model.address);
				if (agenteroOpen === true && openId !== null) {
					return { action: "agentero", openId, address, absPath: localHref, label: "用 Agentero 打开", hint: "Agentero 优先（命中：" + (target.doi ?? target.title ?? openId) + "）", clickable: true, code: null };
				}
				if (hasLocal === true && (sidebarOpen === true || bottomSidebar === true)) {
					return { action: "sidebar", openId, address, absPath: localHref, label: localLabel, hint: (agenteroOpen === false ? "未检测到 Agentero：" : "Agentero 命中但打开服务不可用：") + localHint, clickable: true, code: agenteroOpen === false ? "agentero-missing" : "agentero-unavailable" };
				}
				return { action: "manual", openId, address, absPath: localHref, label: sidebarOpen === true ? "复制地址" : copyLabel, hint: manualHint + (address === null ? "" : "（地址：" + address + "）"), clickable: true, code: agenteroOpen === false ? "agentero-missing" : "agentero-unavailable" };
			}
			if (model !== null && model.status === "ambiguous") {
				const candidates = Array.isArray(model.candidates) ? model.candidates : [];
				return { action: "picker", openId: null, address: null, absPath: localHref, label: "选择 Agentero 条目（" + String(candidates.length) + "）", hint: "Agentero 命中多个候选，请选择一篇", clickable: candidates.length > 0, code: "ambiguous" };
			}
			if (hasLocal === true && (sidebarOpen === true || bottomSidebar === true)) {
				return { action: "sidebar", openId: null, address: null, absPath: localHref, label: localLabel, hint: model !== null && model.status === "not_found" ? "Agentero 未找到：" + localHint : (agenteroOpen === false && target.canMatch === true ? "未检测到 Agentero：" + localHint : localHint), clickable: true, code: model !== null && model.status === "not_found" ? "not-found" : (agenteroOpen === false && target.canMatch === true ? "agentero-missing" : "local-pdf") };
			}
			if (target.canMatch === true) {
				const scanned = model !== null && typeof model.scanned === "number" ? model.scanned : 61;
				return { action: "manual", openId: null, address: null, absPath: null, label: copyLabel, hint: (model !== null && model.status === "not_found" ? kbAgenteroNotFoundText(scanned) : manualHint), clickable: true, code: model !== null && model.status === "not_found" ? "not-found" : (agenteroOpen === false && target.canMatch === true ? "agentero-missing" : "manual") };
			}
			return { action: "disabled", openId: null, address: null, absPath: null, label: "无可打开的 PDF", hint: "既没有 DOI / 标题，也没有本地 PDF：无法打开（不是论文节点或缺少元数据）", clickable: false, code: "no-source" };
		}

		/** 官方 sidebarRight 的当前会话 id；无 Session（undefined/空）返回 null。 */
		function kbOfficialSidebarSessionId(service) {
			const mounted = service !== null && service !== undefined ? service.mounted : null;
			if (mounted === null || mounted === undefined || typeof mounted.getSnapshot !== "function") return null;
			try {
				const snapshot = mounted.getSnapshot();
				if (typeof snapshot === "string" && snapshot.length > 0) return snapshot;
				if (isPlainObject(snapshot)) {
					const id = snapshot.sessionId !== undefined ? snapshot.sessionId : snapshot.id;
					if (typeof id === "string" && id.length > 0) return id;
				}
				return null;
			} catch {
				return null;
			}
		}

		/** Official sidebarRight availability (service method present); session availability checked at open time. */
		function kbOfficialSidebarOpenAvailable(services) {
			const bag = isPlainObject(services) ? services : kbAgenteroServices();
			const service = bag.sidebarRight;
			return service !== null && service !== undefined && typeof service.openResource === "function";
		}

		/**
		 * 本地 PDF 打开（kbPdfOpenDispatch / 详情 / 对照 / 图谱共用）：
		 * 1) 官方 sidebarRight.openResource(sessionFileAddress(mounted.getSnapshot(), absPath))；
		 * 2) 官方不可用 / 无 Session / 抛错 ⇒ better-sidebar openTab({type:'editor',path}) 软兜底；
		 * 3) 两者皆无 ⇒ 可读错误（区分无 Session、官方失败、better-sidebar 缺席）。
		 * 服务对象可经 input.sidebarRight / input.betterSidebar 注入（单测用），缺省读运行时。
		 */
		function kbOpenLocalPdf(input) {
			const bag = isPlainObject(input) ? input : {};
			const absPath = typeof bag.absPath === "string" && bag.absPath.length > 0 ? bag.absPath : null;
			if (absPath === null) return { opened: false, via: null, engine: null, code: "no-path", message: "没有本地 PDF 路径", address: null };
			let service = bag.sidebarRight;
			if (service === undefined) service = kbAgenteroServices().sidebarRight;
			let officialError = "官方右侧栏服务不可用（缺少 sidebarRight.openResource）";
			let officialReason = "official-unavailable";
			if (service !== null && service !== undefined && typeof service.openResource === "function") {
				const sessionId = kbOfficialSidebarSessionId(service);
				if (sessionId !== null) {
					const address = sessionFileAddress(sessionId, absPath);
					try {
						service.openResource(address);
						return { opened: true, via: "sidebarRight", engine: "official", code: "official", message: null, address };
					} catch (error) {
						officialReason = "official-error";
						officialError = "官方右侧栏 openResource 打开失败：" + (error !== null && error !== undefined && error.message ? error.message : String(error));
					}
				} else {
					officialReason = "no-session";
					officialError = "官方右侧栏当前没有会话（mounted 为空）：无法用 openResource 打开本地 PDF";
				}
			}
			const fallback = openPdfInSidebar({ ok: true, absPath, title: bag.title === undefined ? null : bag.title, type: PDF_TAB_TYPE }, bag.betterSidebar);
			if (fallback.ok === true) {
				return { opened: true, via: "sidebar", engine: "better-sidebar", code: "official-fallback", message: officialError + "；已回退 better-sidebar 右栏打开", address: null, officialReason };
			}
			return { opened: false, via: null, engine: null, code: officialReason === "no-session" ? "no-session" : "sidebar-failed", message: officialError + "；" + (fallback.message ?? BETTER_SIDEBAR_MISSING_HINT), address: null, officialReason };
		}

		/** 统一成功/失败提示：区分官方右栏、better-sidebar 回退、两者皆无。 */
		function kbPdfOpenNotice(result, fallbackTitle) {
			const bag = isPlainObject(result) ? result : {};
			const suffix = typeof fallbackTitle === "string" && fallbackTitle.length > 0 ? "：" + fallbackTitle : "";
			if (bag.opened === true) {
				if (bag.via === "agentero") return "已在 Agentero 中打开" + suffix;
				if (bag.via === "sidebarRight") return "已在右侧栏打开（官方 openResource）" + suffix;
				if (bag.engine === "better-sidebar" || bag.code === "official-fallback") return "已在右栏打开（better-sidebar 回退）" + suffix;
				return "已发送到右栏" + suffix;
			}
			return "打开失败：" + (typeof bag.message === "string" && bag.message.length > 0 ? bag.message : "未知原因");
		}

		/** 这套服务能不能打开 Agentero 资源（agentero.open 或 sidebarRight.openResource 任一）。 */
		function kbAgenteroCanOpen(services) {
			const bag = isPlainObject(services) ? services : {};
			const agentero = bag.agentero !== null && bag.agentero !== undefined && typeof bag.agentero.open === "function";
			const sidebarRight = bag.sidebarRight !== null && bag.sidebarRight !== undefined && typeof bag.sidebarRight.openResource === "function";
			return agentero === true || sidebarRight === true;
		}

		/** caps 只含能力布尔（审计要求），从服务对象推导一次，避免把服务塞进纯函数。 */
		function kbPdfCaps(services) {
			const bag = isPlainObject(services) ? services : {};
			return {
				agenteroOpen: bag.agentero !== null && bag.agentero !== undefined && typeof bag.agentero.open === "function",
				sidebarRightOpenResource: bag.sidebarRight !== null && bag.sidebarRight !== undefined && typeof bag.sidebarRight.openResource === "function",
				betterSidebarOpenTab: betterSidebarMounted()
			};
		}

		/**
		 * 审计 §1.3.1-3：按 decision 逐级降级执行，永不抛；返回 {opened, via, message}。
		 * 命中且 agentero 可用 → agentero.open；失败降级右栏 Agentero 地址；再失败降级本地 PDF。
		 */
		function kbPdfOpenDispatch(decision, services) {
			const plan = isPlainObject(decision) ? decision : {};
			const bag = isPlainObject(services) ? services : {};
			const action = typeof plan.action === "string" ? plan.action : "disabled";
			const openSidebarPdf = (absPath, title) => {
				if (typeof absPath !== "string" || absPath.length === 0) return { opened: false, via: null, engine: null, code: "no-path", message: "没有本地 PDF 路径", address: null };
				return kbOpenLocalPdf({ absPath, title: title === undefined ? null : title, sidebarRight: bag.sidebarRight, betterSidebar: bag.betterSidebar });
			};
			if (action === "agentero") {
				const agenteroPlan = kbAgenteroOpenPlan({ status: "hit", openId: plan.openId, address: plan.address }, bag);
				if (agenteroPlan.mode !== "manual") {
					const opened = kbAgenteroDispatch(agenteroPlan, bag);
					if (opened.opened === true) return { opened: true, via: opened.via, code: "opened", message: null };
					const fallback = openSidebarPdf(plan.absPath, plan.label);
					return fallback.opened === true
						? { opened: true, via: fallback.via, engine: fallback.engine, code: "opener-unresponsive", message: "Agentero opener 未响应，已回退右栏本地 PDF", address: fallback.address ?? null }
						: { opened: false, via: null, engine: null, code: "opener-unresponsive", message: opened.message ?? fallback.message };
				}
				const localFallback = openSidebarPdf(plan.absPath, plan.label);
				const missing = bag.agentero === null || bag.agentero === undefined || typeof bag.agentero.open !== "function";
				return localFallback.opened === true
					? { opened: true, via: localFallback.via, engine: localFallback.engine, code: missing ? "agentero-missing" : "agentero-invalid", message: missing ? "未检测到 Agentero，已按本地 PDF 打开" : "Agentero 地址无效，已按本地 PDF 打开", address: localFallback.address ?? null }
					: { opened: false, via: null, engine: null, code: missing ? "agentero-missing" : "agentero-invalid", message: agenteroPlan.message ?? localFallback.message };
			}
			if (action === "sidebar") {
				const opened = openSidebarPdf(plan.absPath, plan.label);
				if (opened.opened === true) {
					return { opened: true, via: opened.via, engine: opened.engine, code: plan.code ?? (opened.engine === "official" ? "local-pdf" : "official-fallback"), message: opened.engine === "official" ? null : opened.message, address: opened.address ?? null };
				}
				return { opened: false, via: null, engine: null, code: "sidebar-failed", message: opened.message ?? "右栏打开失败", address: null };
			}
			if (action === "manual" || action === "picker") {
				const address = typeof plan.address === "string" ? plan.address : null;
				if (address !== null && bag.sidebarRight !== null && bag.sidebarRight !== undefined && typeof bag.sidebarRight.openResource === "function") {
					try {
						bag.sidebarRight.openResource(address);
						return { opened: true, via: "sidebarRight", message: null };
					} catch (error) {
						return { opened: false, via: null, message: error !== null && error !== undefined && error.message ? error.message : String(error) };
					}
				}
				return { opened: false, via: null, message: plan.hint ?? "需要手动复制地址" };
			}
			return { opened: false, via: null, message: plan.hint ?? "不可点击" };
		}

		/**
		 * 审计 §1.3.1-4：点击即用（只在首次点击 match，不在渲染期打网络）。
		 * 返回 { decision, result, agentero }；ambiguous 交给调用方渲染 picker。
		 */
		async function kbPdfOpenFlow(input) {
			const src = isPlainObject(input) ? input : {};
			const services = isPlainObject(src.services) ? src.services : kbAgenteroServices();
			const target = isPlainObject(src.target) ? src.target : kbPdfTargets({});
			const caps = isPlainObject(src.caps) ? src.caps : {
				agenteroOpen: kbAgenteroCanOpen(services) && services.agentero !== null && services.agentero !== undefined && typeof services.agentero.open === "function",
				sidebarRightOpenResource: services.sidebarRight !== null && services.sidebarRight !== undefined && typeof services.sidebarRight.openResource === "function",
				betterSidebarOpenTab: betterSidebarMounted()
			};
			const matchFn = typeof src.match === "function" ? src.match : ((subject) => kbAgenteroMatch(subject));
			const canMatch = caps.agenteroOpen === true || caps.sidebarRightOpenResource === true;
			if (canMatch !== true || target.canMatch !== true) {
				const decision = kbPdfOpenModel({ target, agentero: null, caps });
				return { decision, result: kbPdfOpenDispatch(decision, services), agentero: null };
			}
			let model = null;
			try {
				model = await matchFn(target);
			} catch (error) {
				model = { status: "error", message: "Agentero 匹配失败：" + (error !== null && error !== undefined && error.message ? error.message : String(error)) };
			}
			const decision = kbPdfOpenModel({ target, agentero: model, caps });
			if (decision.action === "picker") return { decision, result: { opened: false, via: null, message: decision.hint }, agentero: model };
			return { decision, result: kbPdfOpenDispatch(decision, services), agentero: model };
		}

		async function kbAgenteroMatch(row) {
			const url = kbAgenteroMatchUrl(row);
			if (url === null) return { status: "error", message: "这篇论文没有 DOI 或标题，无法在 Agentero 中匹配。" };
			let response = null;
			try {
				response = await fetch(url, { headers: { accept: "application/json" }, cache: "no-store" });
			} catch (error) {
				return { status: "error", message: "Agentero 匹配请求失败：" + (error !== null && error !== undefined && error.message ? error.message : String(error)) };
			}
			const text = await response.text();
			let body = null;
			try {
				body = text.length > 0 ? JSON.parse(text) : null;
			} catch {
				body = null;
			}
			if (response.ok !== true) {
				const detail = isPlainObject(body) && isPlainObject(body.error) ? body.error : {};
				const code = typeof detail.code === "string" ? detail.code : "http_" + String(response.status);
				const message = typeof detail.message === "string" ? detail.message : "HTTP " + String(response.status);
				return { status: "error", code, status: response.status, message };
			}
			return kbAgenteroMatchModel(body);
		}

		/** 原文对照页的反馈面板：只展示真实状态，不把“无法自动打开”说成已打开。 */
		function KbAgenteroPanel(props) {
			const p = isPlainObject(props) ? props : {};
			const state = isPlainObject(p.state) ? p.state : { phase: "idle" };
			const model = isPlainObject(state.model) ? state.model : null;
			const row = isPlainObject(p.row) ? p.row : {};
			const phase = typeof state.phase === "string" ? state.phase : "idle";
			const notify = (text) => {
				if (typeof p.onNotice === "function") p.onNotice(text);
			};
			const copy = (value, okText) => {
				if (typeof value !== "string" || value.length === 0) return;
				Promise.resolve(copyKbText(value)).then((ok) => notify(ok === true ? okText : "复制失败：请在浏览器允许剪贴板后重试。")).catch(() => notify("复制失败：请在浏览器允许剪贴板后重试。"));
			};
			if (phase === "idle") return null;
			if (phase === "matching") return h("div", { className: "kb-notice is-muted", "data-role": "agentero-status" }, "正在 Agentero 库中匹配 DOI / 标题…");
			if (phase === "opened") {
				const title = model !== null && typeof model.title === "string" ? model.title : (typeof row.title === "string" ? row.title : "");
				return h("div", { className: "kb-notice is-ok", "data-role": "agentero-status" },
					"已在 Agentero 中打开：" + title + (state.via === "sidebarRight" ? "（右侧栏）" : ""),
					model !== null && typeof model.address === "string" ? h("div", { className: "kb-footNote" }, model.address) : null
				);
			}
			if (phase === "ambiguous") {
				const candidates = model !== null && Array.isArray(model.candidates) ? model.candidates : [];
				return h("div", { className: "kb-notice is-warn", "data-role": "agentero-status" },
					h("div", null, "Agentero 库中找到多个候选，请选择要打开的一篇："),
					state.localFallback === true ? h("div", { className: "kb-footNote" }, "已在右栏打开本地 PDF；也可从下方候选改用 Agentero。") : null,
					h("div", { className: "kb-agenteroCandidates" }, candidates.map((entry) => h("button", {
						key: entry.openId,
						type: "button",
						className: "kb-button is-quiet",
						"data-role": "agentero-candidate",
						onClick: () => {
							if (typeof p.onCandidate === "function") p.onCandidate(entry);
						}
					}, entry.title || entry.openId))
				));
			}
			if (phase === "not_found") {
				const doi = typeof row.doi === "string" ? row.doi.trim() : (model !== null && typeof model.doi === "string" ? model.doi : "");
				return h("div", { className: "kb-notice is-warn", "data-role": "agentero-status" },
					h("div", null, model !== null && typeof model.message === "string" ? model.message : KB_AGENTERO_NOT_FOUND_TEXT),
					doi.length === 0 ? null : h("div", { className: "kb-agenteroActions" },
						h("code", { className: "kb-code" }, doi),
						h("button", { type: "button", className: "kb-button is-quiet", "data-role": "agentero-copy-doi", onClick: () => copy(doi, "DOI 已复制。") }, "复制 DOI")
					)
				);
			}
			if (phase === "error") {
				return h(KbErrorBox, {
					message: typeof state.message === "string" && state.message.length > 0 ? state.message : "Agentero 匹配失败",
					onRetry: typeof p.onRetry === "function" ? p.onRetry : undefined
				});
			}
			/* manual：有地址但两个打开服务都不可用（或 opener 明确返回 false）。 */
			const address = model !== null && typeof model.address === "string" ? model.address : null;
			const message = typeof state.message === "string" && state.message.length > 0 ? state.message : KB_AGENTERO_NO_SERVICE_TEXT;
			return h("div", { className: "kb-notice is-warn", "data-role": "agentero-status" },
				h("div", null, message),
				address === null ? null : h("div", { className: "kb-agenteroActions" },
					h("code", { className: "kb-code" }, address),
					h("button", { type: "button", className: "kb-button is-quiet", "data-role": "agentero-copy-address", onClick: () => copy(address, "地址已复制。") }, "复制地址")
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
				const ref = { start, end, label: match[1] };
				if (Number.isFinite(start) && Number.isFinite(end) && start >= 1 && end >= start) {
					parts.push(kbLineRefNode(ref, onJump, { key: "ref-" + match.index + "-" + start, code: true, stop: true }));
				} else {
					parts.push(match[1]);
				}
				last = match.index + match[1].length;
				match = pattern.exec(line);
			}
			if (last < line.length) parts.push(line.slice(last));
			return parts.length === 0 ? [line] : parts;
		}

		/** R16-C1：对照左栏默认渲染；只有显式 source 才回到逐行源码。 */
		function kbCompareEntryMode(raw) {
			return raw === "source" ? "source" : "render";
		}

		/**
		 * 对照左栏条目正文。render 用 KbMarkdown（与独立版 3099 同一视觉口径）；
		 * source 保留逐行行号与 [Lx] 引用按钮，供选择定位与源码核对。
		 */
		function KbCompareEntryBody(props) {
			const p = isPlainObject(props) ? props : {};
			const text = typeof p.text === "string" ? p.text : "";
			const mode = kbCompareEntryMode(p.mode);
			if (mode === "render") return h(KbMarkdown, { text, refs: true, onJump: p.onJump });
			const hasJump = typeof p.onJump === "function";
			const jump = hasJump ? p.onJump : () => {};
			return h("div", { className: "kb-lines" }, text.split("\n").map((line, index) => {
				const lineNo = index + 1;
				const isHeading = /^#{1,3}\s+/.test(line);
				const refs = kbExtractLineRefs(line);
				const lineProps = {
					key: "el-" + lineNo,
					className: "kb-line" + (isHeading ? " is-heading" : "") + (line.trim().length === 0 ? " is-blank" : "") + (refs.length > 0 ? " kb-refLine" : ""),
					"data-line-no": String(lineNo)
				};
				if (refs.length > 0) {
					lineProps["data-ref-start"] = String(refs[0].start);
					lineProps["data-ref-end"] = String(refs[0].end);
				}
				if (hasJump) {
					lineProps.onClick = () => {
						if (refs.length > 0) jump(refs[0].start, refs[0].end);
						else jump(null);
					};
				}
				return h("div", lineProps,
					h("span", { className: "kb-lineNo" }, String(lineNo)),
					h("span", { className: "kb-lineText" }, kbRefTokens(line, jump)));
			}));
		}

		function KbCompareTab(props) {
			const nav = isPlainObject(props) && isPlainObject(props.nav) ? props.nav : kbNav;
			const navNonce = isPlainObject(props) && typeof props.navNonce === "number" ? props.navNonce : 0;
			/* 首帧优先级：显式跳转（未消费的 navNonce）> 持久值。rows 到达后再校验并回落。 */
			const initial = kbCompareInitialSelection(nav, navNonce, kbCompareNavSeen);
			const [search, setSearch] = React.useState(initial.search);
			const [searchOpen, setSearchOpen] = React.useState(false);
			const [citekey, setCitekey] = React.useState(initial.citekey);
			const [entryKind, setEntryKind] = React.useState(initial.entryKind);
			const [sourceKind, setSourceKind] = React.useState(initial.sourceKind);
			const [entryPathOverride, setEntryPathOverride] = React.useState(initial.entryPath);
			const [sourcePathOverride, setSourcePathOverride] = React.useState(initial.sourcePath);
			const [catalogOpen, setCatalogOpen] = React.useState(false);
			const [entryMode, setEntryMode] = React.useState("render");
			const [center, setCenter] = React.useState(1);
			const sourceScrollRef = React.useRef(null);
			const [highlight, setHighlight] = React.useState(null);
			const [selectionNotice, setSelectionNotice] = React.useState(null);
			const [agentero, setAgentero] = React.useState({ phase: "idle", model: null, message: null, via: null });
			const [locating, setLocating] = React.useState(false);
			const [catalogState, reloadCatalog] = useKbQuery("kb-literature", {}, []);
			const rows = (catalogState.data && catalogState.data.rows) || [];
			const rowsLoaded = catalogState.data !== null && catalogState.data !== undefined;
			const rowsKey = rows.map((row) => (isPlainObject(row) && typeof row.citekey === "string" ? row.citekey : "")).join("|");
			const preferredKey = typeof citekey === "string" ? citekey.trim() : "";
			const activeRow = rowsLoaded === true ? kbCompareResolveRow(rows, preferredKey) : null;
			const active = activeRow === null ? preferredKey : activeRow.citekey;
			/* activeRow 可能是回落后备：只有当前 citekey 对得上（或本来就为空、用的是持久值）才沿用路径覆盖，避免给错论文取条目。 */
			const selectionAligned = activeRow !== null && (preferredKey.length === 0 || preferredKey === activeRow.citekey);
			const effectiveEntryPath = selectionAligned === true ? entryPathOverride : null;
			const effectiveSourcePath = selectionAligned === true ? sourcePathOverride : null;
			const catalogRows = React.useMemo(() => kbCompareBookList(rows), [rowsKey]);
			const searchQuery = search.trim();
			const [searchState] = useKbQuery("kb-literature", { q: searchQuery }, [searchQuery], { enabled: searchOpen && searchQuery.length >= 2 });
			const searchRows = ((searchState.data && searchState.data.rows) || []).slice(0, 8);

			const chooseRow = (row) => {
				if (isPlainObject(row) === false) return;
				const nextKey = typeof row.citekey === "string" ? row.citekey : "";
				setCitekey(nextKey);
				setSearch(nextKey);
				setSearchOpen(false);
				setCatalogOpen(false);
				setEntryKind("summary");
				setSourceKind("text");
				setEntryPathOverride(null);
				setSourcePathOverride(null);
				setHighlight(null);
				setSelectionNotice(null);
				setCenter(1);
			};

			/* 换论文后清掉上一轮的 Agentero 结果，避免把 A 的地址留在 B 的页面上。 */
			React.useEffect(() => {
				setAgentero({ phase: "idle", model: null, message: null, via: null });
			}, [active]);

			/* 显式跳转只在 navNonce 变化时覆盖持久值；普通重进页签不拿旧 kbNav 覆盖。 */
			React.useEffect(() => {
				if (nav.tab !== "compare") return;
				if (!(navNonce > 0) || navNonce === kbCompareNavSeen) return;
				kbCompareNavSeen = navNonce;
				const nextKey = typeof nav.citekey === "string" ? nav.citekey.trim() : "";
				setCitekey(nextKey);
				setSearch(nextKey);
				setEntryKind("summary");
				setSourceKind("text");
				setEntryPathOverride(isKbMarkdownPath(nav.entryPath) ? nav.entryPath : null);
				setSourcePathOverride(typeof nav.sourcePath === "string" && nav.sourcePath.length > 0 ? nav.sourcePath : null);
				setSearchOpen(false);
				setCatalogOpen(false);
				setHighlight(null);
				setSelectionNotice(null);
				setCenter(1);
			}, [navNonce]);

			/* rows 到达后校验：无效/为空 → 持久值（命中）→ 首条有效论文；绝不把错误当唯一内容。 */
			React.useEffect(() => {
				if (rowsLoaded !== true || rows.length === 0) return;
				const current = typeof citekey === "string" ? citekey.trim() : "";
				if (current.length > 0 && rows.some((row) => isPlainObject(row) && row.citekey === current)) return;
				const savedKey = readKbComparePrefs().citekey;
				const savedHit = savedKey.length === 0 ? undefined : rows.find((row) => isPlainObject(row) && row.citekey === savedKey);
				const next = savedHit !== undefined ? savedHit : rows.find((row) => isPlainObject(row) && typeof row.citekey === "string" && row.citekey.length > 0);
				if (next === undefined) return;
				/* 当前 citekey 非空但无效：它带来的路径覆盖不可信，清掉；空值时保留持久值路径。 */
				if (current.length > 0) {
					setEntryPathOverride(null);
					setSourcePathOverride(null);
				}
				setCitekey(next.citekey);
				setSearch((previous) => {
					const value = typeof previous === "string" ? previous.trim() : "";
					return value.length === 0 || value === current ? next.citekey : previous;
				});
				setSelectionNotice((previous) => previous !== null
					? previous
					: { tone: "muted", text: savedHit !== undefined ? "已恢复上次选择：" + next.citekey : "已切换到第一篇论文：" + next.citekey });
				setCenter(1);
			}, [rowsLoaded, rowsKey, citekey]);

			/* 持久化：只有 rows 已加载且确有有效论文时才写，避免加载期用空值冲掉上次选择。 */
			React.useEffect(() => {
				if (rowsLoaded !== true || activeRow === null) return;
				writeKbComparePrefs({
					citekey: activeRow.citekey,
					entryKind,
					sourceKind,
					entryPath: entryPathOverride,
					sourcePath: sourcePathOverride,
					search
				});
			}, [rowsLoaded, activeRow === null ? "" : activeRow.citekey, entryKind, sourceKind, entryPathOverride, sourcePathOverride, search]);

			const entryPaths = React.useMemo(() => {
				if (activeRow === null) return [];
				const list = [];
				if (activeRow.summary !== null && activeRow.summary !== undefined) list.push({ id: "summary", label: "文献摘要", path: activeRow.summary.path });
				if (activeRow.card !== null && activeRow.card !== undefined) list.push({ id: "card", label: "文献卡片", path: activeRow.card });
				if (activeRow.note !== null && activeRow.note !== undefined) list.push({ id: "note", label: "文献笔记", path: activeRow.note });
				if (activeRow.deepReading !== null && activeRow.deepReading !== undefined) list.push({ id: "deep", label: "深度阅读", path: activeRow.deepReading.path });
				return list;
			}, [rowsKey, activeRow === null ? "" : activeRow.citekey]);
			const chosenPath = effectiveEntryPath !== null
				? { id: "nav", label: "跳转带入", path: effectiveEntryPath }
				: (entryPaths.find((item) => item.id === entryKind) || entryPaths[0] || null);
			const chosenEntryPath = chosenPath === null ? "" : chosenPath.path;

			/* 持久化的 entryKind 可能在这篇论文上不存在：自动落到第一个可读条目。 */
			React.useEffect(() => {
				if (entryPaths.length === 0 || entryPathOverride !== null) return;
				if (entryPaths.some((item) => item.id === entryKind)) return;
				setEntryKind(entryPaths[0].id);
			}, [entryPaths.length, entryKind, entryPathOverride]);

			const [entryState] = useKbQuery("kb-entry", { path: chosenEntryPath }, [chosenEntryPath], { enabled: chosenEntryPath.length > 0 });
			const windowSize = KB_COMPARE_DEFAULT_LINES;
			const offset = Math.max(0, center - 1 - Math.floor(windowSize / 3));
			const sourceParams = { citekey: active, kind: sourceKind, offset, limit: windowSize };
			if (sourceKind === "text" && effectiveSourcePath !== null) sourceParams.path = effectiveSourcePath;
			const [sourceState, reloadSource] = useKbQuery("kb-source", sourceParams, [active, sourceKind, offset, windowSize, effectiveSourcePath], { enabled: active.length > 0 });
			const source = sourceState.data;
			const sourceLines = source === null ? [] : source.lines || [];
			const showCatalog = catalogOpen === true;
			const goToSourceStart = () => {
				setCenter(1);
				setHighlight(null);
				const element = sourceScrollRef.current;
				if (element !== null && element !== undefined) element.scrollTop = 0;
			};
			const readSelectedText = () => {
				if (typeof window === "undefined" || typeof window.getSelection !== "function") return "";
				const selection = window.getSelection();
				return selection !== null && typeof selection.toString === "function" ? selection.toString() : "";
			};
			const applyMatch = (match) => {
				setHighlight({ start: match.start, end: match.end });
				setCenter(match.start);
				setSelectionNotice({ tone: "ok", text: "已在右侧定位到第 " + String(match.start) + " 行" + (match.end > match.start ? "–" + String(match.end) : "") });
			};
			const locateSelection = async (announceEmpty) => {
				if (locating === true) return;
				const selection = readSelectedText();
				const info = kbSelectionInfo(selection);
				if (info.needle.length === 0) {
					if (announceEmpty === true) setSelectionNotice({ tone: "warn", text: "先在上方条目里选中一段文字，再点「定位选中文本」。" });
					return;
				}
				const local = kbFindSelection(sourceLines, selection);
				if (local !== null) {
					applyMatch(local);
					return;
				}
				if (active.length === 0) {
					setSelectionNotice({ tone: "warn", text: "右侧没有可检索的原文（还没有选择论文）。" });
					return;
				}
				setLocating(true);
				setSelectionNotice({ tone: "muted", text: "当前窗口没有匹配，正在右侧全文中查找…" });
				try {
					let cursor = 0;
					let total = source !== null && typeof source.totalLines === "number" ? source.totalLines : 0;
					const scanPath = source !== null && typeof source.path === "string" && source.path.length > 0 ? source.path : null;
					const scanKind = source !== null && typeof source.kind === "string" && source.kind.length > 0 ? source.kind : sourceKind;
					for (let page = 0; page < 40; page += 1) {
						const params = { kind: scanKind, offset: cursor, limit: 2000 };
						if (scanPath !== null) params.path = scanPath;
						else params.citekey = active;
						const pageData = await kbGet("kb-source", params);
						const lines = pageData !== null && Array.isArray(pageData.lines) ? pageData.lines : [];
						if (lines.length === 0) break;
						const match = kbFindSelection(lines, selection);
						if (match !== null) {
							applyMatch(match);
							return;
						}
						cursor += lines.length;
						if (pageData !== null && typeof pageData.totalLines === "number") total = pageData.totalLines;
						if (total > 0 && cursor >= total) break;
					}
					setSelectionNotice({ tone: "warn", text: "右侧无匹配片段：选中的文字没有在原文中找到（可能来自条目改写而非原文）。" });
				} catch (error) {
					setSelectionNotice({ tone: "danger", text: "定位失败：" + (error !== null && error !== undefined && error.message ? error.message : "未知错误") });
				} finally {
					setLocating(false);
				}
			};
			React.useEffect(() => {
				if (highlight === null) return;
				if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
				const nodes = document.querySelectorAll(".kb-comparePane .kb-line.is-hit");
				if (nodes.length > 0 && typeof nodes[0].scrollIntoView === "function") nodes[0].scrollIntoView({ block: "center" });
			}, [highlight, source]);
			/* 跳转后校验右栏真实窗口里确有目标行；没有就降级提示并取消高亮，绝不错位停在别的行。 */
			React.useEffect(() => {
				if (highlight === null || source === null || source.kind === "pdf") return;
				const expectedOffset = Math.max(0, center - 1 - Math.floor(windowSize / 3));
				if (source.offset !== expectedOffset) return;
				if (!Array.isArray(source.lines)) return;
				const hasStart = source.lines.some((line) => isPlainObject(line) && line.n === highlight.start);
				if (!hasStart) {
					setHighlight(null);
					setSelectionNotice({ tone: "warn", text: "映射缺失：右侧原文窗口中没有第 " + String(highlight.start) + " 行，已取消高亮（未跳到其他位置）。" });
				}
			}, [highlight, center, source]);
			const entryBody = entryState.data && typeof entryState.data.body === "string" ? entryState.data.body : "";
			const entryLines = entryBody.split("\n");
			const jump = (start, end) => {
				const ref = start === null || start === undefined ? null : {
					start: Number(start),
					end: end === undefined || end === null ? Number(start) : Number(end)
				};
				const decision = kbCompareJumpDecision({ ref, source });
				if (decision.ok !== true) {
					setSelectionNotice({ tone: decision.tone || "warn", text: decision.message });
					return;
				}
				setHighlight({ start: decision.start, end: decision.end });
				setCenter(Math.max(1, decision.start - 2));
				setSelectionNotice({ tone: decision.tone || "ok", text: decision.message });
			};
			/* R15-A：Agentero 打不开时回退右栏本地 PDF（有 pdfPath 且 sidebar 可用才算成功）。 */
			const openLocalPdfFallback = () => {
				if (activeRow === null) return false;
				if (kbCompareAvailability(activeRow).pdf !== true) return false;
				const dispatched = kbPdfOpenDispatch({ action: "sidebar", absPath: activeRow.pdfPath, label: activeRow.citekey }, kbAgenteroServices());
				return dispatched.opened === true;
			};
			const applyAgenteroResult = (model) => {
				const services = kbAgenteroServices();
				const plan = kbAgenteroOpenPlan(model, services);
				if (plan.mode === "manual") {
					const local = openLocalPdfFallback();
					setAgentero({ phase: "manual", model, message: local ? "Agentero 打开服务不可用：已在右栏打开本地 PDF。" : plan.message, via: null, localFallback: local });
					return;
				}
				const opened = kbAgenteroDispatch(plan, services);
				if (opened.opened === true) setAgentero({ phase: "opened", model, message: null, via: opened.via });
				else {
					const local = openLocalPdfFallback();
					setAgentero({ phase: "manual", model, message: local ? "Agentero 打开失败：已在右栏打开本地 PDF。" : opened.message, via: null, localFallback: local });
				}
			};
			const runAgentero = async () => {
				if (activeRow === null || agentero.phase === "matching") return;
				setAgentero({ phase: "matching", model: null, message: null, via: null });
				try {
					const model = await kbAgenteroMatch(activeRow);
					if (model.status === "hit") {
						applyAgenteroResult(model);
						return;
					}
					if (model.status === "ambiguous") {
						/* R15-A：命中多个候选时仍把本地 PDF 打开（用户可以从候选改用 Agentero）。 */
						const localAmbiguous = openLocalPdfFallback();
						setAgentero({ phase: "ambiguous", model, message: null, via: null, localFallback: localAmbiguous });
						return;
					}
					if (model.status === "not_found") {
						const localMiss = openLocalPdfFallback();
						setAgentero({ phase: "not_found", model, message: localMiss ? (model.message ?? "") + "（已在右栏打开本地 PDF）" : model.message, via: null, localFallback: localMiss });
						return;
					}
					const localError = openLocalPdfFallback();
					setAgentero({ phase: "error", model, message: localError ? (model.message ?? "Agentero 匹配失败") + "（已在右栏打开本地 PDF）" : model.message, via: null, localFallback: localError });
				} catch (error) {
					setAgentero({ phase: "error", model: null, message: "Agentero 匹配失败：" + (error !== null && error !== undefined && error.message ? error.message : String(error)), via: null });
				}
			};
			const openAgenteroCandidate = (candidate) => {
				applyAgenteroResult(candidate);
			};
			return h("div", { className: "kb-tab" },
				h("div", { className: "kb-toolbar" },
					h("div", { className: "kb-compareSearch" },
						h("input", {
							className: "kb-input kb-search kb-inputWide",
							placeholder: "搜索标题 / citekey / DOI / 作者 / 关键词，或直接输入 citekey",
							value: search,
							onChange: (event) => {
								setSearch(event.target.value);
								setSearchOpen(true);
							},
							onFocus: () => setSearchOpen(true),
							onKeyDown: (event) => {
								if (event.key === "Escape") {
									setSearchOpen(false);
									return;
								}
								if (event.key !== "Enter") return;
								const value = search.trim();
								if (value.length === 0) return;
								if (searchRows.length > 0) {
									chooseRow(searchRows[0]);
									return;
								}
								const exact = rows.find((row) => isPlainObject(row) && row.citekey === value);
								if (exact !== undefined) {
									chooseRow(exact);
									return;
								}
								if (/^[A-Za-z][A-Za-z0-9-]*\d{4}_/.test(value)) {
									setCitekey(value);
									setSearchOpen(false);
								}
							}
						}),
						searchOpen === true && searchQuery.length >= 2
							? h("div", { className: "kb-compareHits", role: "listbox" },
								searchState.loading === true ? h("div", { className: "kb-cellMeta" }, "检索中…") : null,
								searchState.error !== null ? h("div", { className: "kb-cellMeta" }, searchState.error) : null,
								searchRows.length === 0 && searchState.loading === false ? h("div", { className: "kb-cellMeta" }, "没有匹配的论文。") : null,
								searchRows.map((row) => h("button", {
									key: row.citekey,
									type: "button",
									className: "kb-compareHit",
									onClick: () => chooseRow(row)
								},
									h("span", { className: "kb-compareHitTitle" }, row.title),
									h("span", { className: "kb-cellMeta" }, row.citekey + (row.year === null ? "" : " · " + String(row.year)) + (row.journal ? " · " + row.journal : ""))
								))
							)
							: null
					),
					h("select", {
						className: "kb-select",
						value: entryKind,
						onChange: (event) => {
							setEntryKind(event.target.value);
							setEntryPathOverride(null);
						}
					},
						entryPaths.length === 0 && entryPathOverride === null ? h("option", { value: "summary" }, "无可读条目") : entryPaths.map((item) => h("option", { key: item.id, value: item.id }, item.label))
					),
					h("select", {
						className: "kb-select",
						value: sourceKind,
						onChange: (event) => {
							setSourceKind(event.target.value);
							setSourcePathOverride(null);
						}
					},
						h("option", { value: "text" }, "提取文本"),
						h("option", { value: "md" }, "手工文本"),
						h("option", { value: "bib" }, "BibTeX"),
						h("option", { value: "pdf" }, "PDF（右栏打开）")
					),
					h(KbButton, { tone: "quiet", disabled: locating, onClick: () => locateSelection(true) }, locating === true ? "定位中…" : "定位选中文本"),
					h(KbButton, { tone: "quiet", active: catalogOpen === true, onClick: () => setCatalogOpen((value) => value !== true), title: "显示 / 收起全部论文列表" }, "全部论文（" + String(rows.length) + "）"),
					h(KbButton, { tone: "quiet", onClick: goToSourceStart, title: "把原文窗口移到第一行" }, "回到开头"),
					h(KbButton, { tone: "quiet", onClick: () => { setCenter(1); setHighlight(null); reloadSource(); setSelectionNotice({ tone: "muted", text: "已刷新原文窗口。" }); }, title: "重新读取当前原文窗口" }, "刷新原文"),
					h("span", { className: "kb-agenteroAction", "data-role": "agentero-open" },
						h(KbButton, {
							tone: "quiet",
							title: "用当前论文的 DOI（优先）或标题匹配 Agentero，并在右侧栏打开 PDF",
							disabled: activeRow === null || agentero.phase === "matching",
							onClick: runAgentero
						}, agentero.phase === "matching" ? "正在查找 Agentero…" : "在 Agentero 中阅读")
					)
				),
				h("div", { className: "kb-metaLine" },
					activeRow === null
						? h(KbChip, { tone: "muted" }, catalogState.error !== null ? "文献库读取失败" : (catalogState.loading === true ? "正在读取文献库…" : "文献库暂无论文"))
						: h(KbChip, { tone: "muted" }, activeRow.title || activeRow.citekey),
					activeRow === null ? null : h(KbChip, { tone: kbLifecycleTone(activeRow) }, "生命周期：" + kbLifecycleLabel(activeRow)),
					activeRow === null ? null : h(KbChip, { tone: kbReviewAxis(activeRow).tone }, kbReviewAxis(activeRow).label)
				),
				h("div", { className: "kb-notice is-muted", "data-role": "compare-lifecycle-note" }, KB_LIFECYCLE_REVIEW_HINT),
				h(KbAgenteroPanel, {
					state: agentero,
					row: activeRow,
					onNotice: (text) => setSelectionNotice({ tone: "muted", text }),
					onRetry: runAgentero,
					onCandidate: openAgenteroCandidate
				}),
				selectionNotice === null ? null : h("div", { className: "kb-notice is-" + selectionNotice.tone }, selectionNotice.text),
				catalogState.error !== null ? h(KbErrorBox, { message: catalogState.error, onRetry: reloadCatalog }) : null,
				rowsLoaded === true && rows.length === 0
					? h(KbEmpty, null, "文献库还没有论文。先到「文献库」入库，或刷新后重试。")
					: h(KbSplitPane, { tabId: "compare" },
						h("div", { className: "kb-comparePane" },
							showCatalog === true
								? h("div", { className: "kb-compareCatalog", "data-compare-catalog": "1" },
									h("div", { className: "kb-compareCatalogHead" }, "全部论文（" + String(catalogRows.length) + "）"),
									h("div", { className: "kb-compareCatalogList" }, catalogRows.map((row) => {
										const availability = kbCompareAvailability(row);
										const selected = activeRow !== null && activeRow.citekey === row.citekey;
										return h("button", {
											key: row.citekey,
											type: "button",
											className: "kb-compareCatalogRow" + (selected ? " is-selected" : ""),
											"data-citekey": row.citekey,
											onClick: () => chooseRow(row)
										},
											h("span", { className: "kb-compareCatalogTitle" }, typeof row.title === "string" && row.title.length > 0 ? row.title : row.citekey),
											h("span", { className: "kb-compareCatalogMeta" }, row.citekey + (row.year === null || row.year === undefined ? "" : " · " + String(row.year)) + (row.journal ? " · " + row.journal : "")),
											h("span", { className: "kb-compareCatalogAvail" },
												["text", "md", "bib", "pdf"].map((kind) => h("span", { key: kind, className: "kb-chip" + (availability[kind] === true ? " is-ok" : "") }, kind))
											)
										);
									}))
								)
								: null,
							h("div", { className: "kb-paneHead" },
								h("span", null, "条目 · " + (chosenPath === null ? "无" : chosenPath.label)),
								chosenPath === null ? null : h("span", { className: "kb-paneMeta" }, chosenPath.path),
								h("span", { className: "kb-compareMode", "data-role": "compare-entry-mode", "data-mode": entryMode },
									h(KbButton, { tone: "quiet", active: entryMode === "render", "data-role": "compare-entry-mode-button", "data-mode": "render", onClick: () => setEntryMode("render") }, "渲染"),
									h(KbButton, { tone: "quiet", active: entryMode === "source", "data-role": "compare-entry-mode-button", "data-mode": "source", onClick: () => setEntryMode("source") }, "源码")
								)
							),
							entryState.error !== null && chosenEntryPath.length > 0 ? h(KbErrorBox, { message: entryState.error }) : null,
							entryState.loading === true && entryBody.length === 0 ? h(KbLoading, null) : null,
							activeRow === null
								? h(KbEmpty, null, rowsLoaded === true ? "从上方「全部论文」里选一篇开始对照。" : "正在读取文献库…")
								: (chosenPath === null
									? h(KbEmpty, null, "这篇论文没有可读条目（摘要 / 卡片 / 笔记 / 深读都不存在）。")
									: h("div", {
										className: "kb-compareEntry",
										"data-compare-entry-mode": entryMode,
										onMouseUp: () => {
											if (readSelectedText().trim().length > 0) locateSelection(false);
										}
									}, h(KbCompareEntryBody, { text: entryBody, mode: entryMode, onJump: jump })))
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
								: h("div", { className: "kb-lines", ref: sourceScrollRef }, sourceLines.map((line) => {
									const inRange = highlight !== null && line.n >= highlight.start && line.n <= (highlight.end === undefined ? highlight.start : highlight.end);
									return h("div", { key: "sl-" + line.n, className: "kb-line" + (inRange ? " is-hit" : ""), "data-line-no": String(line.n) },
										h("span", { className: "kb-lineNo" }, String(line.n)),
										h("span", { className: "kb-lineText" }, line.text)
									);
								}))
						)
					)
			);
		}

		/* ------------------------------ 入库管理 ------------------------------ */

		/**
		 * 入库管理顶部的上传区：浏览器只能把用户选中的文件字节 POST 给宿主，
		 * 既不能指定系统对话框的初始目录，也不能替用户打开本地资源管理器 —— 这段文案必须如实写。
		 */
		function KbInboxUploadSection(props) {
			const bag = props !== null && props !== undefined && typeof props === "object" ? props : {};
			const [queue, setQueue] = React.useState([]);
			const [dragOver, setDragOver] = React.useState(false);
			const inputRef = React.useRef(null);
			const nextIdRef = React.useRef(0);
			const update = (id, patch) => setQueue((previous) => kbUploadQueuePatch(previous, id, patch));
			const uploadFiles = async (files) => {
				const picked = [];
				try {
					for (const file of Array.from(files === null || files === undefined ? [] : files)) {
						if (file !== null && file !== undefined && typeof file.name === "string" && file.name.length > 0) picked.push(file);
					}
				} catch {
					return;
				}
				if (picked.length === 0) return;
				const entries = picked.map((file) => {
					nextIdRef.current += 1;
					return {
						id: "upload-" + String(nextIdRef.current),
						file,
						name: file.name,
						size: typeof file.size === "number" ? file.size : 0,
						status: "pending",
						result: null,
						error: null
					};
				});
				setQueue((previous) => previous.concat(entries.map((entry) => Object.assign({}, entry, { file: undefined }))));
				let uploaded = false;
				for (const entry of entries) {
					update(entry.id, { status: "uploading", error: null });
					try {
						const response = await fetch(kbUploadUrl(entry.name, KB_UPLOAD_DEFAULT_DEST), {
							method: "POST",
							headers: { "content-type": entry.file.type || "application/octet-stream", accept: "application/json" },
							cache: "no-store",
							body: entry.file
						});
						const text = await response.text();
						let body = null;
						try {
							body = text.length > 0 ? JSON.parse(text) : null;
						} catch {
							body = null;
						}
						if (!response.ok || (body !== null && typeof body === "object" && body.ok === false)) {
							update(entry.id, { status: "error", error: kbUploadFailureText(body, response.status) });
							continue;
						}
						update(entry.id, { status: "done", result: body });
						uploaded = true;
					} catch (error) {
						const message = error !== null && error !== undefined && typeof error.message === "string" && error.message.length > 0
							? error.message
							: "网络错误：上传没有完成";
						update(entry.id, { status: "error", error: message });
					}
				}
				if (uploaded === true && typeof bag.onUploaded === "function") bag.onUploaded();
			};
			const summary = kbUploadQueueSummary(queue);
			const STATUS_TEXT = { pending: "排队中", uploading: "上传中…", done: "已上传", error: "上传失败" };
			return h(KbSection, {
				title: "上传文件到知识库",
				tools: h("div", { className: "kb-toolbar" },
					h(KbButton, {
						tone: "primary",
						onClick: () => {
							const input = inputRef.current;
							if (input !== null && input !== undefined && typeof input.click === "function") input.click();
						}
					}, "选择文件上传"),
					summary.total === 0 ? null : h("span", { className: "kb-footNote" }, "共 " + String(summary.total) + " · 成功 " + String(summary.done) + " · 失败 " + String(summary.error))
				)
			},
				h("div", {
					id: "kb-upload-zone",
					className: "kb-uploadZone" + (dragOver === true ? " is-drag" : ""),
					tabIndex: 0,
					"data-upload-zone": "",
					onDragOver: (event) => {
						if (event === null || event === undefined) return;
						event.preventDefault();
						setDragOver(true);
					},
					onDragLeave: (event) => {
						if (event === null || event === undefined) return;
						event.preventDefault();
						setDragOver(false);
					},
					onDrop: (event) => {
						if (event === null || event === undefined) return;
						event.preventDefault();
						setDragOver(false);
						uploadFiles(event.dataTransfer === null || event.dataTransfer === undefined ? [] : event.dataTransfer.files);
					}
				},
					h("input", {
						ref: inputRef,
						className: "kb-uploadInput",
						type: "file",
						multiple: true,
						accept: KB_UPLOAD_ACCEPT,
						"data-role": "kb-upload-input",
						onChange: (event) => {
							if (event === null || event === undefined || event.target === null || event.target === undefined) return;
							const files = event.target.files;
							if (event.target.value !== undefined) event.target.value = "";
							uploadFiles(files);
						}
					}),
					h("div", { className: "kb-uploadTitle" }, "拖拽文件到这里，或点右上角「选择文件上传」"),
					h("div", { className: "kb-uploadHint" }, "一次可选多个文件；上传成功只代表落盘，入库仍需点对应 PDF 行的「入库」。" ),
					h("details", { className: "kb-uploadMore" },
						h("summary", null, "浏览器限制与类型纠正说明"),
						h("div", { className: "kb-uploadHint" }, "浏览器不允许网页指定本地文件对话框的初始目录，也不能打开本地文件资源管理器。请在系统文件对话框里自行定位到知识库目录；上传的文件由宿主直接写入服务器知识库 00_inbox/pdf，类型放错会被自动纠正（图片→00_inbox/SI、md/txt→00_inbox/manual_txt_and_md、bib/ris→70_references/external）。一次可选多个文件；逐个上传，单个失败不会把其它文件标成功，也不会清空结果列表。")
					)
				),
				summary.total === 0
					? h("div", { className: "kb-empty" }, "待上传队列为空：选择或拖入 PDF / 图片 / Markdown / bib / ris 文件。")
					: h("div", { className: "kb-uploadQueue", "data-upload-count": String(summary.total) },
						queue.map((item) => h("div", { key: item.id, className: "kb-uploadRow", "data-status": item.status },
							h("div", { className: "kb-uploadRowHead" },
								h(KbChip, { tone: item.status === "done" ? "ok" : (item.status === "error" ? "danger" : (item.status === "uploading" ? "warn" : "muted")) }, STATUS_TEXT[item.status] || item.status),
								h("span", { className: "kb-uploadName" }, item.name),
								h("span", { className: "kb-uploadSize" }, item.size > 0 ? String(Math.max(1, Math.round(item.size / 1024))) + " KB" : "")
							),
							item.status === "uploading" ? h("div", { className: "kb-uploadBar" }, h("span", null)) : null,
							item.result !== null && item.result !== undefined ? h("div", { className: "kb-uploadResult" }, kbUploadResultText(item.result)) : null,
							item.error !== null && item.error !== undefined ? h("div", { className: "kb-uploadError" }, "失败：" + String(item.error)) : null
						))
					),
				h("div", { className: "kb-footNote" }, "走宿主 POST /kb-upload（原始字节，不是 multipart）：文件名会被清洗，同名不覆盖，200MB 上限；上传成功只代表文件已落盘，入库仍要再点该 PDF 行的「入库」。")
			);
		}

		function KbInboxTab(props) {
			const [state, reload] = useKbQuery("kb-inbox", {}, []);
			const [configState] = useKbQuery("kb-config", {}, []);
			const root = configState.data && configState.data.paths && typeof configState.data.paths.root === "string" ? configState.data.paths.root.replace(/\/+$/, "") : "";
			const [selected, setSelected] = React.useState(null);
			const [helpOpen, setHelpOpen] = React.useState(false);
			const [copied, setCopied] = React.useState(null);
			const [ingestBusy, setIngestBusy] = React.useState(null);
			const [ingestResults, setIngestResults] = React.useState({});
			const [sessionBusy, setSessionBusy] = React.useState(null);
			const [sessionResults, setSessionResults] = React.useState({});
			const data = state.data;
			if (state.error !== null) return h(KbErrorBox, { message: state.error, onRetry: reload });
			if (state.loading === true && data === null) return h(KbLoading, null);
			const counts = data.counts || {};
			const rows = data.pdfs || [];
			const dirs = data.summary || [];
			const selectedRow = selected === null ? null : rows.find((row) => row.path === selected) || null;
			const STATUS_LABEL = { ingested: "已入库完整流程", partial: "部分阶段", progress: "仅登记", unseen: "账本未记录" };
			const STATUS_TONE = { ingested: "ok", partial: "warn", progress: "warn", unseen: "danger" };
			const absPathOf = (row) => (root.length > 0 ? root + "/" : "") + "00_inbox/pdf/" + row.name;
			const commandOf = (row) => "python3 " + (root.length > 0 ? root : "<知识库根目录>") + "/scripts/ingest_pdf.py --root " + (root.length > 0 ? root : "<知识库根目录>") + " \"" + absPathOf(row) + "\"";
			const copy = (key, text) => {
				copyKbText(text).then((ok) => {
					setCopied(ok === true ? key : "fail");
				}, () => setCopied("fail"));
			};
			const noticeText = copied === "fail" ? "复制失败：请手动选中路径复制" : (copied === null ? null : "已复制");
			/* 行内“入库”与详情里的按钮共用同一执行体：existing-pdf 只认同名文件，paperId 从文件名推。 */
			const runInboxIngest = async (row) => {
				const model = kbInboxIngestModel(row, false);
				if (model.disabled === true) return;
				setSelected(row.path);
				setIngestBusy(row.path);
				setIngestResults((previous) => Object.assign({}, previous, { [row.path]: { tone: "muted", text: "正在跑 existing-pdf：宿主最多等 300 秒…", noOa: false } }));
				try {
					const body = await postIngestPaper(model.paperId, model.mode);
					const tone = body !== null && body.closed_loop === true ? "ok" : "warn";
					setIngestResults((previous) => Object.assign({}, previous, { [row.path]: { tone, text: ingestSuccessText(body), noOa: false } }));
					reload();
				} catch (error) {
					const text = error !== null && error !== undefined && typeof error.message === "string" ? error.message : String(error);
					setIngestResults((previous) => Object.assign({}, previous, {
						[row.path]: {
							tone: "warn",
							text: "existing-pdf 失败：" + text,
							noOa: error !== null && error !== undefined && error.noOaCandidate === true,
							oa: error !== null && error !== undefined ? error.oa : null
						}
					}));
				} finally {
					setIngestBusy(null);
				}
			};
			/* B-P2 / 会话式入库。宿主只构建提示词；客户端填入可编辑草稿，不自动发送。 */
			const runInboxSession = async (row) => {
				if (sessionBusy !== null) return;
				setSelected(row.path);
				setSessionBusy(row.path);
				setSessionResults((previous) => Object.assign({}, previous, { [row.path]: { tone: "muted", text: "正在生成入库提示词草稿…" } }));
				try {
					const body = await postIngestSession(ingestSessionPayload(row.paperId ?? null, {
						citekey: row.citekey,
						pdfPath: row.path,
						paperTitle: row.paperTitle,
						status: row.status
					}));
					const data = body !== null && typeof body === "object" ? body : {};
					const started = await kbStartSessionDraft(data.workspaceId, data.prompt, data.preset);
					setSessionResults((previous) => Object.assign({}, previous, {
						[row.path]: ingestSessionResultModel(data, started)
					}));
				} catch (error) {
					const text = error !== null && error !== undefined && typeof error.message === "string" ? error.message : String(error);
					setSessionResults((previous) => Object.assign({}, previous, { [row.path]: { tone: "warn", text: "生成入库草稿失败：" + text, prompt: "", workspaceId: "", preset: "kb-curator-ptc" } }));
				} finally {
					setSessionBusy(null);
				}
			};
			const detail = selectedRow === null
				? h(KbEmpty, null, "左侧选一个 PDF 查看账本对账详情。")
				: h("div", { className: "kb-detail", "data-inbox-detail": selectedRow.path },
					h("div", { className: "kb-detailHead" },
						h("h2", { className: "kb-detailTitle" }, selectedRow.name),
						h("div", { className: "kb-metaLine" },
							h(KbChip, { tone: STATUS_TONE[selectedRow.status] || "muted" }, STATUS_LABEL[selectedRow.status] || selectedRow.status),
							selectedRow.citekey === null ? h(KbChip, { tone: "quiet" }, "无 citekey") : h(KbChip, { tone: "muted" }, selectedRow.citekey),
							h(KbChip, { tone: "quiet" }, String(Math.round((selectedRow.size || 0) / 1024)) + " KB"),
							h("span", { className: "kb-metaText" }, (selectedRow.mtime || "").replace("T", " ").slice(0, 19))
						)
					),
					h(KbSection, { title: "一键入库（existing-pdf）" },
						h("div", { className: "kb-toolbar" },
							h(KbButton, {
								tone: "primary",
								disabled: kbInboxIngestModel(selectedRow, ingestBusy === selectedRow.path).disabled,
								title: kbInboxIngestModel(selectedRow, ingestBusy === selectedRow.path).reason,
								onClick: () => { runInboxIngest(selectedRow); }
							}, kbInboxIngestModel(selectedRow, ingestBusy === selectedRow.path).label),
							h(KbButton, {
								tone: "quiet",
								disabled: sessionBusy === selectedRow.path,
								title: "新建 Knowledgement 工作区会话并填入入库提示词；不直接写库，摘要由会话里的本地模型完成",
								onClick: () => { runInboxSession(selectedRow); }
							}, sessionBusy === selectedRow.path ? "生成会话草稿中…" : "入库（会话草稿）"),
							h("span", { className: "kb-footNote" }, "直接入库走 existing-pdf；「入库（会话草稿）」只把提示词放进可编辑草稿，不自动发送，发送前请核对 PDF/论文。")
						),
						ingestResults[selectedRow.path] === undefined ? null : h("div", { className: "kb-notice is-" + (ingestResults[selectedRow.path].tone === "ok" ? "ok" : "warn"), "data-role": "inbox-ingest-result" }, ingestResults[selectedRow.path].text),
						ingestResults[selectedRow.path] !== undefined && ingestResults[selectedRow.path].noOa === true
							? h(OaFailureLinks, { key: "inbox-oa-links", model: ingestResults[selectedRow.path].oa })
							: null,
						sessionResults[selectedRow.path] === undefined ? null : h(IngestSessionNotice, { className: "kb-notice is-" + (sessionResults[selectedRow.path].tone === "ok" ? "ok" : (sessionResults[selectedRow.path].tone === "muted" ? "muted" : "warn")), result: sessionResults[selectedRow.path] }),
						ingestResults[selectedRow.path] !== undefined && ingestResults[selectedRow.path].noOa === true
							? h(KbButton, { tone: "quiet", onClick: () => { kbFocusUploadZone(); } }, "上传 PDF 到 00_inbox/pdf")
							: null,
						h("div", { className: "kb-footNote" }, "走宿主 POST /ingest-paper 的 existing-pdf：真写知识库；失败显示阶段与脚本尾行，不会把行标成成功。")
					),
					h(KbSection, { title: "账本对账" },
						h("div", { className: "kb-metaLine" },
							h("span", { className: "kb-metaText" }, "阶段：" + ((selectedRow.stages || []).join(" · ") || "—")),
							h("span", { className: "kb-metaText" }, "台账：_meta/ingest_ledger.jsonl")
						),
						h("div", { className: "kb-inboxDetail" },
							h("div", null, h("b", null, "期望台账："), h("code", { className: "kb-code" }, "_meta/ingest_ledger.jsonl")),
							h("div", null, h("b", null, "文件绝对路径："), h("code", { className: "kb-code" }, absPathOf(selectedRow))),
							selectedRow.status === "unseen"
								? h("div", null, h("b", null, "为什么未记录："), " 00_inbox/pdf 里有这个文件，但 _meta/ingest_ledger.jsonl 里既没有同名记录，也没有唯一同大小的记录。")
								: null,
							(selectedRow.notes || []).length === 0 ? null : h("div", null, h("b", null, "备注："), (selectedRow.notes || []).join("；")),
							h("div", { className: "kb-toolbar" },
								h(KbButton, { tone: "quiet", onClick: () => copy("path:" + selectedRow.path, absPathOf(selectedRow)) }, copied === "path:" + selectedRow.path ? "已复制路径" : "复制路径"),
								h(KbButton, { tone: "quiet", title: "只复制命令，不执行写库", onClick: () => copy("cmd:" + selectedRow.path, commandOf(selectedRow)) }, copied === "cmd:" + selectedRow.path ? "已复制命令" : "复制入库命令"),
								h(KbButton, { tone: "quiet", onClick: () => setHelpOpen(true) }, "打开说明页")
							),
							noticeText === null ? null : h("div", { className: "kb-notice is-muted" }, noticeText)
						)
					)
				);
			return h("div", { className: "kb-tab kb-tabSplit" },
				h(KbSplitPane, { tabId: "inbox" },
					h("div", { className: "kb-splitLeft kb-scroll" },
						h(KbInboxUploadSection, { onUploaded: reload }),
						h("div", { className: "kb-statGrid" },
							h(KbStat, { label: "入箱 PDF", value: counts.pdfs }),
							h(KbStat, { label: "流程已跑完", value: counts.ingested, tone: "ok" }),
							h(KbStat, { label: "部分阶段", value: counts.partial, tone: counts.partial > 0 ? "warn" : "muted" }),
							h(KbStat, { label: "未登记", value: counts.unseen, tone: counts.unseen > 0 ? "danger" : "muted" })
						),
						h(KbSection, { title: "00_inbox 各目录", tools: h(KbButton, { tone: "quiet", onClick: reload }, "刷新") },
							h("div", { className: "kb-chipRow" }, dirs.map((dir) => h(KbChip, { key: dir.name, tone: dir.entries > 0 ? "muted" : "quiet" }, dir.name + " " + String(dir.entries))))
						),
						/* R14-D #7：表格外包一层横向滚动容器（表 min-width 880，窄栏时滚动而不是裁按钮）。 */
						h(KbSection, { title: "PDF 与账本对账" },
							h("div", { className: "kb-inboxTableWrap" },
								h("table", { className: "kb-table kb-inboxTable" },
									h("thead", null, h("tr", null,
										h("th", null, "文件"),
										h("th", null, "状态"),
										h("th", null, "citekey"),
										h("th", null, "大小"),
										h("th", null, "动作")
									)),
									h("tbody", null, rows.map((row) => {
										const unseen = row.status === "unseen";
										return h("tr", {
											key: row.path,
											className: row.path === selected ? "is-selected" : "",
											"data-clickable": "1",
											onClick: () => setSelected(row.path)
										},
											h("td", null,
												h("div", { className: "kb-cellTitle" }, row.name),
												h("div", { className: "kb-cellMeta" }, (row.mtime || "").replace("T", " ").slice(0, 19)),
												row.paperTitle ? h("div", { className: "kb-cellMeta", title: "paper:" + String(row.paperId || "") }, "匹配：" + String(row.paperTitle) + " · paper:" + String(row.paperId || "")) : null
											),
											h("td", null, h(KbChip, { tone: STATUS_TONE[row.status] || "muted" }, STATUS_LABEL[row.status] || row.status)),
											h("td", null, row.citekey === null ? h("span", { className: "kb-cellMeta" }, "—") : row.citekey),
											h("td", null, String(Math.round((row.size || 0) / 1024)) + " KB"),
											h("td", null, h("div", { className: "kb-inboxActions" },
												h(KbButton, {
													tone: "primary",
													disabled: kbInboxIngestModel(row, ingestBusy === row.path).disabled,
													title: kbInboxIngestModel(row, ingestBusy === row.path).reason,
													onClick: (event) => { event.stopPropagation(); runInboxIngest(row); }
												}, kbInboxIngestModel(row, ingestBusy === row.path).label),
												h(KbButton, { tone: "quiet", onClick: (event) => { event.stopPropagation(); setSelected(row.path); } }, "查看详情"),
												h(KbButton, {
													tone: "quiet",
													disabled: sessionBusy === row.path,
													title: "新建 Knowledgement 工作区会话并填入入库提示词；不直接写库",
													onClick: (event) => { event.stopPropagation(); runInboxSession(row); }
												}, sessionBusy === row.path ? "创建中…" : "会话入库"),
												unseen ? h(KbButton, { tone: "quiet", title: "只复制命令，不执行写库", onClick: (event) => { event.stopPropagation(); copy("cmd:" + row.path, commandOf(row)); } }, copied === "cmd:" + row.path ? "已复制命令" : "复制入库命令") : null,
												unseen ? h(KbButton, { tone: "quiet", onClick: (event) => { event.stopPropagation(); setHelpOpen(true); } }, "打开说明页") : null
											))
										);
									}))
								)
							)
						)
					),
					h("div", { className: "kb-splitRight kb-scroll" },
						helpOpen === true
							? h(KbSection, { title: "入库说明（只读）", tools: h(KbButton, { tone: "quiet", onClick: () => setHelpOpen(false) }, "收起") },
								h("div", { className: "kb-inboxHelp" },
									h("p", null, "本页可上传文件并触发一键入库：上传只把文件字节写到服务器，入库仍走 scripts/ingest_pdf.py；摘要写完会进入复核队列。"),
									h("p", null, "浏览器不能指定系统文件对话框的初始目录，也不能打开本地文件资源管理器；请在对话框里自行定位到知识库目录。PDF 默认落到 00_inbox/pdf，类型放错会被宿主自动纠正。"),
									h("p", null, "入库按钮用 existing-pdf：同名文件优先（00_inbox/pdf/<paperId>.pdf）；没有同名时，宿主把文件名归一化后与图谱论文标题做唯一全名匹配（如 Zotero 下载的标题名 PDF），歧义时拒绝而不是猜。"),
									h("p", null, "台账真源：_meta/ingest_ledger.jsonl（按文件名或唯一大小匹配；同大小多文件时不猜测）。")
								)
							)
							: null,
						detail,
						h("div", { className: "kb-footNote" }, "「账本未记录」= 00_inbox/pdf 里有这个文件，但 _meta/ingest_ledger.jsonl 里找不到同名或同大小的记录；入库仍走 /kb ingest 或 scripts 流程。")
					)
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

		/** 一行显示设置（滑杆）；齿轮悬浮窗与插件详情卡共用。 */
		function KbDisplayRow(props) {
			const bag = isPlainObject(props) ? props : {};
			const key = typeof bag.field === "string" && DISPLAY_RANGE[bag.field] !== undefined ? bag.field : "nodeOpacity";
			const range = DISPLAY_RANGE[key];
			const raw = asNumber(bag.value);
			const value = raw === null ? DISPLAY_DEFAULTS[key] : clamp(raw, range[0], range[1]);
			return h("div", { className: "sgg-switchRow sgg-settingsRow", "data-key": key },
				h("div", { className: "sgg-switchText" },
					h("label", { className: "sgg-switchLabel", htmlFor: "kb-display-" + key }, DISPLAY_LABEL[key]),
					h("div", { className: "sgg-switchHint" }, DISPLAY_HINT[key])
				),
				h("input", {
					id: "kb-display-" + key,
					className: "sgg-slider",
					type: "range",
					min: range[0],
					max: range[1],
					step: range[2],
					value,
					"data-display-key": key,
					"aria-label": DISPLAY_LABEL[key],
					onChange: (event) => {
						if (typeof bag.onChange === "function") bag.onChange(key, event !== null && event !== undefined && event.target ? Number(event.target.value) : null);
					}
				}),
				h("span", { className: "sgg-mono sgg-settingsRowValue" }, value.toFixed(2))
			);
		}

		function kbDisplayStatusText(status) {
			const value = isPlainObject(status) ? status : {};
			if (typeof value.error === "string" && value.error.length > 0) return value.error;
			if (typeof value.savedAt === "number" && value.savedAt > 0) return "已保存到 view.json（#sgv:display / #sgv:weights）";
			return "改动即时生效，并写入 view.json 的 pins 哨兵（刷新后保持）";
		}

		/** 设置面板的显示页：复用图页同一份 #sgv:display / #sgv:weights 真源。 */
		function useKbDisplayView() {
			const [displayStored, setDisplayRaw] = useSharedView("display");
			const [weightsStored, setWeightsRaw] = useSharedView("weights");
			const display = normalizeDisplayView(displayStored);
			const weights = normalizeWeightSettings(weightsStored);
			const pinsRef = React.useRef(null);
			const [ready, setReady] = React.useState(false);
			const [status, setStatus] = React.useState({ savedAt: 0, error: null });
			React.useEffect(() => {
				let alive = true;
				fetchView().then((body) => {
					if (!alive) return;
					const view = isPlainObject(body) && isPlainObject(body.data) ? body.data : (isPlainObject(body) ? body : {});
					const state = isPlainObject(view.state) ? view.state : {};
					const pins = Array.isArray(state.pins) ? state.pins : [];
					pinsRef.current = pins;
					setDisplayRaw(displayViewFromPins(pins).settings);
					setWeightsRaw(weightsFromPins(pins));
					setReady(true);
				}, (error) => {
					if (!alive) return;
					setStatus({ savedAt: 0, error: error instanceof Error ? error.message : String(error) });
				});
				return () => {
					alive = false;
				};
			}, []);
			const persist = (tokenKey, token) => {
				if (pinsRef.current === null) {
					setStatus({ savedAt: 0, error: "无法读取 view.json，本次改动未写入" });
					return;
				}
				const previous = pinsRef.current;
				const prefix = VIEW_SENTINEL_PREFIX + tokenKey + "=";
				const pins = previous.filter((entry) => typeof entry === "string" && entry.startsWith(prefix) !== true).concat([token]);
				pinsRef.current = pins;
				postJson("/view", { actor: WRITE_ACTOR, pins }).then(
					() => setStatus({ savedAt: Date.now(), error: null }),
					(error) => {
						pinsRef.current = previous;
						setStatus({ savedAt: Date.now(), error: error instanceof Error ? error.message : String(error) });
					}
				);
			};
			const setDisplayValue = (key, value) => {
				const next = normalizeDisplayView(Object.assign({}, display, { [key]: value }));
				setDisplayRaw(next);
				persist(DISPLAY_SENTINEL_KEY, encodeDisplayToken(next));
			};
			const setWeightsValue = (next) => {
				const normalized = normalizeWeightSettings(next);
				setWeightsRaw(normalized);
				persist(WEIGHT_SENTINEL_KEY, encodeWeightToken(normalized));
			};
			return {
				display,
				weights,
				ready,
				status,
				setDisplayValue,
				setWeightsValue,
				setCenterCardAlways: (next) => setDisplayValue("centerCardAlways", next === true)
			};
		}

		/**
		 * 启动时用宿主 kb-config 校正三入口：缓存只作首屏兜底，宿主设置才是真源。
		 * 这样右侧栏即使从未打开过知识库面板也能按设置挂上；测试桩无 window.fetch 时直接跳过。
		 */
		function kbHydrateEntries() {
			if (typeof window === "undefined" || typeof window.fetch !== "function") return;
			kbGet("kb-config").then((config) => {
				const settings = isPlainObject(config) && isPlainObject(config.settings) ? config.settings : config;
				if (!isPlainObject(settings)) return;
				kbPublishSettings(settings);
				if (isPlainObject(settings.entries)) kbSyncEntries(settings.entries, true);
			}).catch(() => {
				/* 宿主不可达时保留缓存值，不打断外壳渲染。 */
			});
		}

		/**
		 * 知识库设置（第二轮）：三块 —— 常规（三入口 / 输入框 / 页签）、显示（图显示设置）、体检。
		 * 齿轮悬浮窗与「插件详情页」直出的设置卡共用这一个组件，避免两份设置漂移。
		 */
		function KbSettingsPanel(props) {
			const bag = isPlainObject(props) ? props : {};
			const settings = isPlainObject(bag.settings) ? bag.settings : KB_EMPTY_SETTINGS;
			const [section, setSection] = React.useState(typeof bag.initialSection === "string" && KB_SETTINGS_SECTIONS.some((entry) => entry.id === bag.initialSection) ? bag.initialSection : "general");
			const [entries, setEntries] = React.useState(() => normalizeKbEntries(settings.entries));
			const [composerShow, setComposerShow] = React.useState(!(isPlainObject(settings.composer) && settings.composer.show === false));
			const [pageMode, setPageMode] = React.useState(() => kbPageMode(settings.pageMode));
			const [newBadgeDays, setNewBadgeDays] = React.useState(() => kbNewBadgeWindow(settings.newBadgeDays));
			const [enabledTabs, setEnabledTabs] = React.useState(() => kbNormalizeEnabledTabs(settings.enabledTabs, settings.tabOrder));
			const [defaultTab, setDefaultTab] = React.useState(() => {
				const list = kbNormalizeEnabledTabs(settings.enabledTabs, settings.tabOrder);
				return typeof settings.defaultTab === "string" && list.includes(settings.defaultTab) ? settings.defaultTab : list[0];
			});
			const [busy, setBusy] = React.useState(false);
			const [notice, setNotice] = React.useState(null);
			const [failure, setFailure] = React.useState(null);
			React.useEffect(() => {
				setEntries(normalizeKbEntries(settings.entries));
				setComposerShow(!(isPlainObject(settings.composer) && settings.composer.show === false));
				setPageMode(kbPageMode(settings.pageMode));
				setNewBadgeDays(kbNewBadgeWindow(settings.newBadgeDays));
				const list = kbNormalizeEnabledTabs(settings.enabledTabs, settings.tabOrder);
				setEnabledTabs(list);
				setDefaultTab((previous) => typeof settings.defaultTab === "string" && list.includes(settings.defaultTab) ? settings.defaultTab : (list.includes(previous) ? previous : list[0]));
			}, [settings]);
			const displayView = useKbDisplayView();
			const limits = useDisplayLimits();
			const saveRepresentative = (value) => Promise.resolve(postJson(DISPLAY_LIMITS_PATH, { representativePapers: normalizeRepresentativePapers(value) })).then(
				(body) => {
					const verdict = representativePapersSaveVerdict({ previous: limits.state.representativePapers, httpStatus: 200, body });
					if (verdict.ok === true) limits.reload();
					return verdict;
				},
				(error) => {
					const status = error !== null && error !== undefined && typeof error.status === "number" ? error.status : 0;
					const message = error !== null && error !== undefined && error.message ? error.message : "保存失败";
					return representativePapersSaveVerdict({ previous: limits.state.representativePapers, httpStatus: status, body: { error: { message } } });
				}
			);
			const saveLimit = (value) => Promise.resolve(postJson(DISPLAY_LIMITS_PATH, { value })).then(
				(body) => {
					const verdict = trackingLimitSaveVerdict({ previous: limits.state.value, httpStatus: 200, body });
					if (verdict.ok === true) limits.reload();
					return verdict;
				},
				(error) => trackingLimitSaveVerdict({
					previous: limits.state.value,
					httpStatus: error !== null && error !== undefined && typeof error.status === "number" ? error.status : 0,
					body: null
				})
			);
			const toggleTab = (id) => {
				setEnabledTabs((previous) => {
					const list = Array.isArray(previous) ? previous : [];
					if (list.includes(id)) return list.length <= 1 ? list : list.filter((item) => item !== id);
					return KB_TABS.map((tab) => tab.id).filter((tabId) => list.includes(tabId) || tabId === id);
				});
			};
			const save = () => {
				if (busy === true) return;
				const nextEnabled = kbNormalizeEnabledTabs(enabledTabs, settings.tabOrder);
				if (nextEnabled.length === 0) {
					setFailure("至少保留一个页签");
					return;
				}
				const nextDefault = nextEnabled.includes(defaultTab) ? defaultTab : nextEnabled[0];
				const nextEntries = normalizeKbEntries(entries);
				const payload = {
					defaultTab: nextDefault,
					enabledTabs: nextEnabled,
					tabOrder: kbTabSequence(settings.tabOrder),
					entries: nextEntries,
					composer: { show: composerShow === true },
					pageMode: kbPageMode(pageMode),
					newBadgeDays: kbNewBadgeWindow(newBadgeDays)
				};
				setBusy(true);
				setNotice(null);
				setFailure(null);
				kbSend("kb-settings", payload).then((result) => {
					const merged = Object.assign({}, settings, payload);
					kbPublishSettings(merged);
					kbSyncEntries(nextEntries, true);
					setBusy(false);
					setNotice({ tone: "ok", text: "已保存到 " + String((result || {}).path || "config.json") });
					if (typeof bag.onSaved === "function") bag.onSaved(merged);
				}, (error) => {
					setBusy(false);
					setFailure(error instanceof Error ? error.message : String(error));
				});
			};
			const generalBody = h("div", { className: "kb-settings" },
				h("div", { className: "kb-settingsHead" },
					h("div", { className: "kb-settingsTitle" }, "入口位置"),
					h("div", { className: "kb-settingsDesc" }, "勾选后保存即生效；真源 $DSH_HOME/storages/knowledge-base/config.json")
				),
				/* R14-A #5：入口位置四个选项同排 —— 第四个「显示底部对话输入框」由独立一行并进同一栅格；
				   1600 宽（设置窗 720px）下四项一行，窄容器（插件详情卡）仍自动换行，不裁切。 */
				h("div", { className: "kb-checkGrid kb-checkGridEntry" },
					KB_ENTRY_ROWS.map((row) => h("label", { key: row.key, className: "kb-check", title: row.hint },
						h("input", {
							type: "checkbox",
							"data-entry": row.key,
							checked: entries[row.key] === true,
							onChange: (event) => setEntries((previous) => Object.assign({}, previous, { [row.key]: event.target.checked }))
						}),
						h("span", null, row.label)
					)),
					h("label", { key: "composer", className: "kb-check", title: "从会话顶栏进入「知识库」时，底部是否保留对话输入框" },
						h("input", {
							type: "checkbox",
							"data-setting": "composer",
							checked: composerShow === true,
							onChange: (event) => setComposerShow(event.target.checked)
						}),
						h("span", null, "显示底部对话输入框（便于边看条目边提问）")
					)
				),
				h("div", { className: "kb-settingsHead", style: { marginTop: "4px" } },
					h("div", { className: "kb-settingsTitle" }, "页面布局"),
					h("div", { className: "kb-settingsDesc" }, "「全高」填满 DSH 内容区并压缩图谱页顶部卡片；「壳内」保留原来的 max-height 与滚动行为；「整页滚动」去掉高度柄与框线，由页面整体滚动（审阅 / 文献 / 对照仍保留两栏各自滚动）。")
				),
				h("div", { className: "kb-pageModeChoices", role: "radiogroup", "aria-label": "页面布局" },
					[["full", "全高页面", "填满内容区，图表优先"], ["shell", "壳内裁切", "保留 DSH 原高度约束"], ["scroll", "整页滚动", "去高度柄与框线，页面整体滚动"]].map(([id, label, desc]) => h("button", {
						key: id,
						type: "button",
						className: "kb-pageModeChoice" + (kbPageMode(pageMode) === id ? " is-active" : ""),
						"data-setting": "pageMode",
						"data-page-mode": id,
						"aria-pressed": kbPageMode(pageMode) === id ? "true" : "false",
						onClick: () => setPageMode(id)
					},
						h("strong", null, label),
						h("span", null, desc)
					))
				),
				h("div", { className: "kb-settingsRow" },
					h("span", { className: "kb-settingsLabel" }, "默认页签"),
					h("select", {
						className: "kb-select",
						"data-setting": "defaultTab",
						value: nextEnabledIncludes(enabledTabs, defaultTab) ? defaultTab : (enabledTabs[0] || "overview"),
						onChange: (event) => setDefaultTab(event.target.value)
					}, KB_TABS.filter((tab) => enabledTabs.includes(tab.id)).map((tab) => h("option", { key: tab.id, value: tab.id }, tab.label)))
				),
				h("div", { className: "kb-settingsRow kb-settingsRowTall" },
					h("span", { className: "kb-settingsLabel" }, "启用的页签"),
					h("div", { className: "kb-checkGrid" }, KB_TABS.map((tab) => h("label", { key: tab.id, className: "kb-check" },
						h("input", {
							type: "checkbox",
							"data-tab": tab.id,
							checked: enabledTabs.includes(tab.id),
							onChange: () => toggleTab(tab.id)
						}),
						h("span", null, tab.label)
					)))
				),
				h("div", { className: "kb-toolbar" },
					h(KbButton, { tone: "primary", disabled: busy === true, onClick: save }, busy === true ? "保存中…" : "保存"),
					h(KbButton, { tone: "quiet", onClick: () => { if (typeof bag.onReload === "function") bag.onReload(); } }, "重新读取")
				),
				failure === null ? null : h("div", { className: "kb-notice is-danger" }, failure),
				notice === null ? null : h("div", { className: "kb-notice is-" + notice.tone }, notice.text),
				h("div", { className: "kb-footNote" }, "关闭某个页签只影响界面枚举，不移除数据；体检内容在「体检」分页里（不再占顶部页签）。")
			);
			const sourcesBody = h(KbSourcesSettingsSection, null);
			const displayBody = h("div", { className: "sgg-settings kb-settingsDisplay" },
				h("section", { className: "sgg-settingsBlock", "data-block": "opacity" },
					h("h3", { className: "sgg-settingsBlockTitle" }, "透明度"),
					h(SettingsPane, {
						weights: displayView.weights,
						sliders: [
							h(KbDisplayRow, { field: "nodeOpacity", value: displayView.display.nodeOpacity, onChange: displayView.setDisplayValue }),
							h(KbDisplayRow, { field: "edgeOpacity", value: displayView.display.edgeOpacity, onChange: displayView.setDisplayValue })
						],
						onChange: displayView.setWeightsValue,
						savedText: kbDisplayStatusText(displayView.status),
						error: displayView.status.error
					})
				),
				h("section", { className: "sgg-settingsBlock", "data-block": "size" },
					h("h3", { className: "sgg-settingsBlockTitle" }, "尺寸"),
					h(KbDisplayRow, { field: "iconSize", value: displayView.display.iconSize, onChange: displayView.setDisplayValue }),
					h(KbDisplayRow, { field: "edgeWidthScale", value: displayView.display.edgeWidthScale, onChange: displayView.setDisplayValue }),
					h(KbDisplayRow, { field: "nodeGap", value: displayView.display.nodeGap, onChange: displayView.setDisplayValue }),
					h(KbDisplayRow, { field: "bandGap", value: displayView.display.bandGap, onChange: displayView.setDisplayValue })
				),
				h("section", { className: "sgg-settingsBlock", "data-block": "misc" },
					h("h3", { className: "sgg-settingsBlockTitle" }, "杂项"),
					h("div", { className: "sgg-switchRow", "data-switch-row": "centerCardAlways", "data-faded": displayView.display.centerCardAlways === true ? "1" : "0" },
						h("div", { className: "sgg-switchText" },
							h("div", { className: "sgg-switchLabel" }, "中心节点始终显示悬浮信息卡片"),
							h("div", { className: "sgg-switchHint" }, "开着时不必悬停 0.5s：当前中心节点总是带那张（合并后的）只读信息卡。")
						),
						h("button", {
							type: "button",
							className: "sgg-switch",
							role: "switch",
							"data-switch": "centerCardAlways",
							"data-on": displayView.display.centerCardAlways === true ? "1" : "0",
							"aria-checked": displayView.display.centerCardAlways === true ? "true" : "false",
							"aria-label": "中心节点始终显示悬浮信息卡片",
							onClick: () => displayView.setCenterCardAlways(displayView.display.centerCardAlways !== true)
						}, h("span", { className: "sgg-switchKnob" }))
					)
				),
				h("section", { className: "sgg-settingsBlock", "data-block": "newBadge" },
					h("h3", { className: "sgg-settingsBlockTitle" }, "New! 提示（双击右侧信息栏的 New! 可取消该节点提醒）"),
					h("div", { className: "sgg-switchRow sgg-settingsRow", "data-key": "newBadgeDays" },
						h("label", { className: "sgg-switchLabel", htmlFor: "kb-newBadgeDays" }, "提示窗口（过期仍显示）"),
						h("input", {
							id: "kb-newBadgeDays",
							className: "sgg-slider",
							type: "range",
							min: 0,
							max: 4,
							step: 1,
							"data-setting": "newBadgeDays",
							value: String(Math.max(0, KB_NEW_BADGE_DAYS.indexOf(kbNewBadgeWindow(newBadgeDays)))),
							onChange: (event) => setNewBadgeDays(kbNewBadgeWindow(KB_NEW_BADGE_DAYS[Number(event.target.value)]))
						}),
						h("span", { className: "sgg-mono sgg-settingsRowValue" }, String(kbNewBadgeWindow(newBadgeDays)) + " 天")
					),
					h("div", { className: "sgg-switchHint" }, "只给论文、第一作者 / 共同一作、通讯 / 共同通讯作者打 New!；3 / 5 / 7 / 14 / 30 天只作默认提示强度，过期仍显示，点击后消失。")
				),
				h("section", { className: "sgg-settingsBlock", "data-block": "limits" },
					h("h3", { className: "sgg-settingsBlockTitle" }, "跟踪"),
					h(TrackingLimitSection, { state: limits.state, onSave: saveLimit }),
					h(RepresentativePapersSection, { state: limits.state, onSave: saveRepresentative })
				)
			);
			return h("div", { className: "kb-settingsPanel", "data-kb-settings-panel": "" },
				h("div", { className: "kb-settingsTabs" }, KB_SETTINGS_SECTIONS.map((entry) => h("button", {
					key: entry.id,
					type: "button",
					className: "kb-tabButton" + (section === entry.id ? " is-active" : ""),
					"data-settings-section": entry.id,
					onClick: () => setSection(entry.id)
				}, entry.label))),
				h("div", { className: "kb-settingsBody" },
					section === "sources" ? sourcesBody : (section === "display" ? displayBody : (section === "diagnostics" ? h(KbDiagnosticsTab, null) : generalBody))
				)
			);
		}

		/** 齿轮打开的设置悬浮窗：× / ESC / 点背景空白三条关闭路径（与图页旧悬浮窗一致）。 */
		function KbSettingsDialog(props) {
			if (props === null || props === undefined || props.open !== true) return null;
			return h(KbSettingsDialogInner, props);
		}

		function KbSettingsDialogInner(props) {
			const bag = isPlainObject(props) ? props : {};
			const close = () => {
				if (typeof bag.onClose === "function") bag.onClose();
			};
			return portalSettingsLayer(h("div", {
				className: "sgg-settingsBackdrop",
				"data-kb-settings-backdrop": "",
				onMouseDown: (event) => {
					if (event !== null && event !== undefined && event.target === event.currentTarget) close();
				}
			},
				h("div", {
					className: "sgg-settingsWindow kb-settingsWindow",
					role: "dialog",
					"aria-modal": "true",
					"aria-labelledby": "kb-settings-title",
					"data-kb-settings-window": "",
					onMouseDown: (event) => {
						if (event !== null && event !== undefined) event.stopPropagation();
					}
				},
					h("div", { className: "sgg-settingsWindowHead" },
						h("h2", { className: "sgg-settingsTitle", id: "kb-settings-title" }, "知识库设置"),
						h("button", {
							type: "button",
							className: "sgg-settingsClose",
							"data-role": "kb-settings-close",
							"aria-label": "关闭设置（ESC）",
							title: "关闭（ESC / 点背后空白）",
							onClick: close
						}, "×")
					),
					h("p", { className: "sgg-subtitle" }, "入口位置 / 页签 / 显示设置都在这里；显示设置与「追踪节点图」共用 view.json 的 pins 哨兵。"),
					h(KbSettingsPanel, {
						settings: bag.settings,
						onSaved: bag.onSaved,
						onReload: bag.onReload,
						initialSection: bag.initialSection
					})
				)
			));
		}


		function KnowledgeBaseSettingsCard() {
			const [state, reload] = useKbQuery("kb-config", {}, []);
			const config = state.data;
			const settings = config !== null && config !== undefined && isPlainObject(config.settings) ? config.settings : KB_EMPTY_SETTINGS;
			React.useEffect(() => {
				if (isPlainObject(settings)) kbPublishSettings(settings);
			}, [settings]);
			if (state.error !== null) return h(KbErrorBox, { message: state.error, onRetry: reload });
			if (config === null || config === undefined) return h(KbLoading, null);
			return h("div", { className: "kb-settings" },
				h("div", { className: "kb-settingsHead" },
					h("div", { className: "kb-settingsTitle" }, "知识库"),
					h("div", { className: "kb-settingsDesc" }, "与「知识库」面板右上角齿轮共用同一份设置（入口位置 / 显示 / 体检）；真源 $DSH_HOME/storages/knowledge-base/config.json")
				),
				h(KbSettingsPanel, { settings, onReload: reload }),
				h("div", { className: "kb-settingsRow" },
					h("span", { className: "kb-settingsLabel" }, "知识库根目录"),
					h("code", { className: "kb-code" }, String(config.kbRoot || ""))
				),
				h("div", { className: "kb-settingsRow" },
					h("span", { className: "kb-settingsLabel" }, "Python"),
					h("code", { className: "kb-code" }, String(config.python || ""))
				),
				h("div", { className: "kb-settingsRow" },
					h("span", { className: "kb-settingsLabel" }, "期刊高亮名单"),
					h("code", { className: "kb-code" }, String((config.paths || {}).journals || "") + " · " + String((config.journals || {}).trackedRows || 0) + " 行")
				),
				h("div", { className: "kb-footNote" }, "关闭某个页签只影响界面枚举，不移除数据、不删条目；「追踪节点图」页签被关闭时，图数据仍可由 /api/scholar-graph/graph 读取。")
			);
		}

		/* ------------------------------ 主面板 ------------------------------ */

		function KbShellPage() {
			const [configState, reloadConfig] = useKbQuery("kb-config", {}, []);
			const config = configState.data;
			const settings = config !== null && config !== undefined && isPlainObject(config.settings) ? config.settings : KB_EMPTY_SETTINGS;
			const liveSettings = useKbLiveSettings(settings);
			const effective = isPlainObject(liveSettings) ? liveSettings : settings;
			const enabledIds = kbNormalizeEnabledTabs(effective.enabledTabs, effective.tabOrder);
			const tabs = kbTabSequence(effective.tabOrder).map((id) => KB_TAB_BY_ID.get(id)).filter((tab) => tab !== undefined && enabledIds.includes(tab.id));
			const fallback = tabs.length > 0 ? tabs[0].id : KB_TABS[0].id;
			const saved = readKbPref();
			const initial = typeof saved.tab === "string" && KB_TAB_BY_ID.has(saved.tab) && tabs.some((tab) => tab.id === saved.tab)
				? saved.tab
				: (typeof effective.defaultTab === "string" && tabs.some((tab) => tab.id === effective.defaultTab) ? effective.defaultTab : fallback);
			const [active, setActive] = React.useState(initial);
			const [navNonce, setNavNonce] = React.useState(kbNav.nonce);
			const [settingsOpen, setSettingsOpen] = React.useState(false);
			const [settingsSection, setSettingsSection] = React.useState("general");
			/* the standalone listener is optional. We only render the link when
			   the host reports a live loopback port; no dead button, no guessed URL. */
			const [standalone, setStandalone] = React.useState(null);
			React.useEffect(() => {
				let cancelled = false;
				kbFetchStandaloneStatus().then((data) => { if (cancelled === false) setStandalone(data); });
				return () => { cancelled = true; };
			}, []);
			React.useEffect(() => {
				if (isPlainObject(config) && isPlainObject(config.settings)) kbPublishSettings(config.settings);
			}, [config]);
			React.useEffect(() => {
				kbSyncEntries(effective.entries, false);
			}, [effective]);
			React.useEffect(() => {
				const sync = () => {
					const tab = kbNav.tab === null ? null : kbNav.tab;
					if (tab !== null && KB_TAB_BY_ID.has(tab)) {
						setActive(tab);
						writeKbPref({ tab });
					}
					setNavNonce(kbNav.nonce);
				};
				kbNav.listeners.add(sync);
				sync();
				return () => {
					kbNav.listeners.delete(sync);
				};
			}, []);
			React.useEffect(() => {
				if (settingsOpen !== true) return undefined;
				const onKeyDown = (event) => {
					if (event.key !== "Escape") return;
					event.preventDefault();
					event.stopPropagation();
					setSettingsOpen(false);
				};
				window.addEventListener("keydown", onKeyDown, true);
				return () => window.removeEventListener("keydown", onKeyDown, true);
			}, [settingsOpen]);
			const currentId = tabs.some((tab) => tab.id === active) ? active : fallback;
			const pick = (id) => {
				setActive(id);
				writeKbPref({ tab: id });
			};
			const openSettings = (section) => {
				setSettingsSection(typeof section === "string" ? section : "general");
				setSettingsOpen(true);
			};
			const composerVisible = !(isPlainObject(effective.composer) && effective.composer.show === false);
			const pageMode = kbPageMode(effective.pageMode);
			const renderTab = () => {
				if (currentId === "graph") return h("div", { className: "kb-tab kb-graphHost kb-tabGraph" }, h(ScholarGraphPage, { layoutMode: pageMode }));
				const component = currentId === "overview" ? KbOverviewTab
					: currentId === "review" ? KbReviewTab
						: currentId === "literature" ? KbLiteratureTab
							: currentId === "sources" ? KbSourcesTab
								: currentId === "compare" ? KbCompareTab
									: currentId === "inbox" ? KbInboxTab
										: KbOverviewTab;
				return h(component, {
					onNavigate: (tab, citekey, recordPath) => {
						pick(tab);
						kbOpenTab(tab, citekey, recordPath);
					},
					nav: kbNav,
					navNonce
				});
			};
			return h("div", { className: "kb-root", "data-dsh-kb-view": "", "data-kb-composer": composerVisible ? "show" : "hide", "data-kb-page-mode": pageMode, "data-kb-tab": currentId },
				h("div", { className: "kb-header" },
					h("div", { className: "kb-titleRow" },
						h("h1", { className: "kb-title" }, KB_LABEL),
						h("span", { className: "kb-headerSub" }, pageMode === "scroll" ? "本地科研知识库 · 整页滚动" : (pageMode === "full" ? "本地科研知识库 · 全高布局" : "本地科研知识库 · 壳内布局")),
						h("div", { className: "kb-titleSpacer" }),
						standalone === null ? null : h("a", {
							className: "kb-standaloneLink",
							href: standalone.url,
							target: "_blank",
							rel: "noopener noreferrer",
							title: kbStandaloneTooltip(standalone),
							"data-kb-standalone": String(standalone.port)
						}, "独立版 ↗"),
						h(SettingsGearButton, {
							open: settingsOpen === true,
							onClick: () => {
								if (settingsOpen === true) setSettingsOpen(false);
								else openSettings(settingsSection);
							}
						})
					),
					h("div", { className: "kb-tabBar" }, tabs.map((tab) => h("button", {
						key: tab.id,
						type: "button",
						className: "kb-tabButton" + (tab.id === currentId ? " is-active" : ""),
						onClick: () => pick(tab.id)
					},
						tab.id === "graph" ? h(ScholarGraphIcon, { size: 14 }) : h(KbTabIcon, { id: tab.id, size: 14 }),
						h("span", null, tab.label)
					)))
				),
				h("div", { className: "kb-body" }, renderTab()),
				h(KbSettingsDialog, {
					open: settingsOpen,
					settings: effective,
					onReload: reloadConfig,
					initialSection: settingsSection,
					onClose: () => setSettingsOpen(false)
				})
			);
		}

		/** 每个子页签一枚 16×16 的描边图标：DSH 统一的 1.25 线宽 + currentColor，
		 *  不再让六个页签共用同一个方块图标。graph 仍复用原来的 ScholarGraphIcon。 */
		function KbTabIcon(props) {
			const p = props === null || props === undefined ? {} : props;
			const size = typeof p.size === "number" ? p.size : 14;
			const base = {
				width: size, height: size, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor",
				strokeWidth: 1.25, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true",
				"data-kb-tab-icon": String(p.id || "overview")
			};
			if (p.id === "inbox") return h("svg", base,
				h("path", { d: "M2.5 8.8V5.1c0-.6.5-1.1 1.1-1.1h8.8c.6 0 1.1.5 1.1 1.1v3.7" }),
				h("path", { d: "M2.5 8.8h3l1.1 1.7h2.8l1.1-1.7h3v2.6c0 .6-.5 1.1-1.1 1.1H3.6c-.6 0-1.1-.5-1.1-1.1z" }),
				h("path", { d: "M8 2.3v3.9M6.3 4.6 8 6.3l1.7-1.7" })
			);
			if (p.id === "review") return h("svg", base,
				h("rect", { x: 3.5, y: 4.2, width: 9, height: 9.5, rx: 1.3 }),
				h("path", { d: "M6.1 3.2h3.8v2.5H6.1zM5.8 9.8l1.5 1.5 3.2-3.3" })
			);
			if (p.id === "literature") return h("svg", base,
				h("path", { d: "M2.3 3.5h4.1c.8 0 1.4.6 1.4 1.4v8c0-.8-.6-1.4-1.4-1.4H2.3z" }),
				h("path", { d: "M13.7 3.5H9.6c-.8 0-1.4.6-1.4 1.4v8c0-.8.6-1.4 1.4-1.4h4.1z" }),
				h("path", { d: "M8 4.9v8" })
			);
			if (p.id === "sources") return h("svg", base,
				h("path", { d: "M2.5 4.2h4.2v4.2H2.5zM9.3 4.2h4.2v4.2H9.3zM2.5 9h4.2v3H2.5zM9.3 9h4.2v3H9.3z" }),
				h("path", { d: "M4.6 2.6v1.6M11.4 2.6v1.6" })
			);
			if (p.id === "compare") return h("svg", base,
				h("rect", { x: 2, y: 3, width: 12, height: 10, rx: 1.2 }),
				h("path", { d: "M8 3.4v9.2M4.2 6.1h2M4.2 8.3h2M9.8 6.1h2M9.8 8.3h2" })
			);
			if (p.id === "diagnostics") return h("svg", base,
				h("rect", { x: 2, y: 3, width: 12, height: 10, rx: 1.2 }),
				h("path", { d: "M3.8 8.5h2l1.1-2.4 1.8 4.8 1.1-2.4h2.4" })
			);
			return h("svg", base,
				h("rect", { x: 2, y: 2, width: 5, height: 5, rx: 1 }),
				h("rect", { x: 9, y: 2, width: 5, height: 5, rx: 1 }),
				h("rect", { x: 2, y: 9, width: 5, height: 5, rx: 1 }),
				h("path", { d: "M9.2 11.6h4.6M11.5 9.3v4.6" })
			);
		}

		/** 旧页签符号（保留给历史调用方/测试）：三个方块 = 条目分类。 */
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
				".kb-root{box-sizing:border-box;display:flex;flex-direction:column;height:100%;min-height:0;background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit;--kb-review-row-line-height:1.35}",
				".kb-header{display:flex;flex-direction:column;gap:10px;padding:18px 22px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}",
				".kb-titleRow{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:nowrap}",
				".kb-titleSpacer{flex:1 1 auto;min-width:8px}",
				".kb-titleRow .sgg-gearButton{flex:0 0 auto;margin-left:auto}",
				".kb-standaloneLink{box-sizing:border-box;flex:0 0 auto;align-self:center;margin-right:8px;display:inline-flex;align-items:center;justify-content:center;height:26px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1;text-decoration:none}",
				".kb-standaloneLink:hover{color:var(--dsw-alias-link);border-color:var(--dsw-alias-link);text-decoration:none}",
				".kb-title{margin:0;font-size:17px;font-weight:600;letter-spacing:.2px}",
				".kb-subtitle{font-size:12px;color:var(--dsw-alias-label-tertiary)}",
				".kb-root button,.kb-root select,.kb-root input[type=checkbox],.kb-root input[type=range],.kb-root label{cursor:pointer}",
				".kb-root button:disabled{cursor:default}",
				".kb-table tr[data-clickable='1']{cursor:pointer}",
				".kb-table tr[data-clickable='1']:hover td{background:var(--dsw-alias-interactive-bg-hover)}",
				".kb-tabBar{display:flex;gap:2px;flex-wrap:wrap}",
				".kb-tabButton{display:inline-flex;align-items:center;gap:6px;padding:7px 12px;border:none;border-bottom:2px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font-size:13px;cursor:pointer;border-radius:6px 6px 0 0}",
				".kb-tabButton:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}",
				".kb-tabButton.is-active{color:var(--dsw-alias-label-primary);border-bottom-color:var(--dsw-alias-brand-primary);font-weight:600}",
				".kb-body{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}",
				".kb-graphHost{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}",
				".kb-tab{flex:1;min-height:0;overflow:auto;padding:16px 22px 26px;display:flex;flex-direction:column;gap:14px}",
				".kb-statGrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}",
				".kb-stat{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;padding:10px 12px;background:var(--dsw-alias-bg-layer-2);display:flex;flex-direction:column;gap:2px}",
				".kb-statValue{font-size:19px;font-weight:600;line-height:1.2}",
				".kb-statLabel{font-size:12px;color:var(--dsw-alias-label-secondary)}",
				".kb-statHint{font-size:11px;color:var(--dsw-alias-label-tertiary)}",
				".kb-stat.is-warn .kb-statValue{color:var(--dsw-alias-state-warn-primary)}",
				".kb-stat.is-danger .kb-statValue{color:var(--dsw-alias-state-error-primary)}",
				".kb-stat.is-ok .kb-statValue{color:var(--dsw-alias-state-success-primary)}",
				".kb-section{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-2);padding:12px 14px;display:flex;flex-direction:column;gap:10px}",
				".kb-sourceGrid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}",
				".kb-sourceCard{box-sizing:border-box;display:flex;flex-direction:column;align-items:flex-start;gap:5px;text-align:left;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:10px 12px;font:inherit;cursor:pointer}",
				".kb-sourceCard:hover{background:var(--dsw-alias-interactive-bg-hover)}",
				".kb-sourceCard.is-active{border-color:var(--kb-accent);box-shadow:inset 2px 0 0 var(--kb-accent)}",
				".kb-sourceCardHead{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%}",
				".kb-sourceCardBadges{display:flex;align-items:center;gap:5px;flex-wrap:wrap}",
				".kb-sourceCollectionRow{display:flex;align-items:center;gap:7px;min-width:0}",
				".kb-sourceCollectionRow>input{flex:0 0 auto}",
				".kb-sourceCollectionRow>.kb-sourceCollection{flex:1 1 auto;min-width:0}",
				".kb-sourcePdfChoice{flex:0 0 auto;font-size:11px;white-space:nowrap}",
				".kb-sourceQueue{display:flex;flex-direction:column;gap:5px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);padding:8px 10px}",
				".kb-sourceQueueHead{font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary)}",
				".kb-sourceQueueMeta{font-size:11px;line-height:17px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}",
				".kb-sourceQueueBatch{font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}",
				".kb-sourceQueueError{font-size:11px;line-height:17px;color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}",
				".kb-sourceAudit{display:flex;flex-direction:column;gap:6px;border-top:1px solid var(--dsw-alias-border-l1);padding-top:9px;margin-top:2px}",
				".kb-sourceCardMeta{font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}",
				".kb-sourceCardError{font-size:11px;line-height:17px;color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}",
				".kb-sourceLayout{display:grid;grid-template-columns:minmax(160px,220px) minmax(0,1fr);gap:12px;align-items:start}",
				".kb-sourceTree,.kb-sourcePreview,.kb-sourceLogs{display:flex;flex-direction:column;gap:8px;min-width:0}",
				".kb-sourceCollection{border:1px solid transparent;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);text-align:left;padding:5px 8px;font:inherit;font-size:12px;cursor:pointer;overflow-wrap:anywhere}",
				".kb-sourceCollection:hover{background:var(--dsw-alias-interactive-bg-hover)}",
				".kb-sourceCollection.is-active{border-color:var(--kb-accent);background:var(--dsw-alias-interactive-bg-active);color:var(--dsw-alias-label-primary)}",
				".kb-sourceActions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-left:auto}",
				".kb-sourceTableWrap{max-height:420px;overflow:auto;border:1px solid var(--dsw-alias-border-l1);border-radius:8px}",
				".kb-sourceLog{font-size:11px;line-height:17px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}",
				".kb-sectionHead{display:flex;align-items:center;justify-content:space-between;gap:10px}",
				".kb-sectionTitle{margin:0;font-size:13px;font-weight:600}",
				".kb-sectionTools{display:flex;gap:6px}",
				".kb-toolbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}",
				".kb-button{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border-radius:7px;padding:5px 10px;font-size:12px;cursor:pointer;line-height:1.4}",
				".kb-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}",
				".kb-button:disabled{opacity:.5;cursor:not-allowed}",
				".kb-button.is-active{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-interactive-bg-active);font-weight:600}",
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
				".kb-input{box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);border-radius:7px;padding:5px 9px;font-size:12px;min-width:180px}",
				".kb-inputWide{flex:1;min-width:240px}",
				".kb-select{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border-radius:7px;padding:5px 8px;font-size:12px}",
				".kb-reviewResults{overflow-x:hidden;overflow-y:auto;min-height:0}",
				".kb-list .kb-reviewRow{box-sizing:border-box;flex:0 0 auto;max-width:100%;display:flex;flex-direction:column;align-items:stretch;gap:4px;height:auto;padding:8px 10px;text-align:left;white-space:normal;overflow:visible}",
				".kb-reviewRow .kb-listTitle{flex:0 0 auto;overflow:visible;white-space:normal;text-wrap:pretty;overflow-wrap:anywhere;word-break:break-word;line-height:var(--kb-review-row-line-height,1.35)}",
				".kb-reviewRow .kb-listMetaLine{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}",
				".kb-reviewRow .kb-listMeta{white-space:normal;overflow-wrap:anywhere;line-height:1.4}",
				".kb-splitLeft{min-width:0}",
				".kb-list{display:flex;flex-direction:column;gap:4px}",
				".kb-listRow{display:flex;align-items:center;gap:8px;width:100%;text-align:left;padding:6px 8px;border:1px solid transparent;border-radius:7px;background:transparent;color:inherit;font-size:12px;cursor:pointer}",
				".kb-listRow:hover{background:var(--dsw-alias-interactive-bg-hover)}",
				".kb-listRow.is-selected{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-interactive-bg-active)}",
				".kb-listTitle{flex:1;overflow:hidden;white-space:nowrap;text-wrap:balance}",
				".kb-listMeta{font-size:11px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}",
				".kb-tabSplit{padding:0;overflow:hidden}",
				".kb-paneFrame{flex:1;min-height:0;display:flex;flex-direction:column;padding:14px 18px 20px;gap:2px}",
				/* R14-D #6：高度完全由内联 height（JS 夹在 320..900）决定，不再被 100vh-220 压低；
				   溢出交给 shell 模式的 .kb-tabSplit{overflow:auto} 承接。 */
				".kb-split{flex:0 0 auto;min-height:0;display:flex;align-items:stretch;gap:0;padding:0}",
				".kb-splitColumn{box-sizing:border-box;min-width:0;min-height:0;display:flex;flex-direction:column;gap:8px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);padding:10px 12px;overflow:hidden}",
				".kb-splitColumnLeft{flex:0 1 auto;min-width:300px}",
				/* R14-D #7：右栏最小宽与 JS KB_PANE_MIN_RIGHT 成对（260），拖到极限时右栏先让步而不是被挤出边界。 */
				".kb-splitColumnRight{flex:1 1 0;min-width:260px;overflow:auto;overscroll-behavior:contain}",
				".kb-splitLeft{min-width:0}",
				".kb-splitHandle{flex:0 0 8px;display:flex;align-items:center;justify-content:center;cursor:col-resize;touch-action:none;background:transparent;color:var(--dsw-alias-label-tertiary)}",
				".kb-splitGrip{display:inline-flex;align-items:center;justify-content:center;width:5px;height:44px;border-radius:3px;background:var(--dsw-alias-border-l2);font-size:9px;line-height:9px}",
				".kb-splitHandle:hover .kb-splitGrip,.kb-splitHandle:focus-visible .kb-splitGrip{background:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-label-primary-foreground)}",
				".kb-splitHandle:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}",
				".kb-splitHeightHandle{flex:0 0 12px;display:flex;align-items:center;justify-content:center;cursor:row-resize;touch-action:none;background:transparent;color:var(--dsw-alias-label-tertiary)}",
				".kb-splitHeightGrip{width:44px;height:4px;border-radius:2px;background:var(--dsw-alias-border-l2)}",
				".kb-splitHeightHandle:hover .kb-splitHeightGrip,.kb-splitHeightHandle:focus-visible .kb-splitHeightGrip{background:var(--dsw-alias-state-business-primary)}",
				".kb-splitHeightHandle:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}",
				".kb-scroll{overflow:auto}",
				".kb-detail{display:flex;flex-direction:column;gap:12px}",
				".kb-detailHead{display:flex;flex-direction:column;gap:4px}",
				".kb-detailTitle{margin:0;font-size:14px;font-weight:600;line-height:1.4}",
				".kb-metaLine{display:flex;align-items:center;gap:6px;flex-wrap:wrap}",
				".kb-metaText{font-size:11px;color:var(--dsw-alias-label-tertiary)}",
				".kb-table{width:100%;border-collapse:collapse;font-size:12px}",
				".kb-table th{text-align:left;font-weight:600;color:var(--dsw-alias-label-secondary);border-bottom:1px solid var(--dsw-alias-border-l1);padding:5px 8px;position:sticky;top:0;background:var(--dsw-alias-bg-layer-3)}",
				/* 提升 2：行分隔降到 border-l1（必须保留，否则多列数字读不动）；表头去掉下边框，用底色分层。 */
				".kb-table td{border-bottom:1px solid var(--dsw-alias-border-l1);padding:5px 8px;vertical-align:top}",
				".kb-table tr.is-selected td{background:var(--dsw-alias-interactive-bg-active);box-shadow:inset 2px 0 0 var(--kb-accent)}",
				".kb-cellTitle{font-weight:500;line-height:1.35}",
				".kb-cellMeta{font-size:11px;color:var(--dsw-alias-label-tertiary)}",
				".kb-preview{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);padding:10px 12px;max-height:420px;overflow:auto}",
				/* 提升 1：Markdown 阅读器（16 条，全部走 DSH 令牌，不写死颜色）。
				   .kb-mdTableRow / .kb-mdLi / .kb-mdGap / .kb-mdRule 保留：前者是解析器异常时的降级通道。 */
				/* R15-A 提升：Markdown 视觉对齐 3099 极简版（standalone/app.css:284-303）——
				   只改外观，不动解析器；颜色全部走 DSH 令牌（label / border / bg-layer / markdown-code-block）。 */
				".kb-md{display:block;color:var(--dsw-alias-label-secondary);font-size:12.5px;line-height:1.7;overflow-wrap:anywhere}",
				".kb-mdH1,.kb-mdH2,.kb-mdH3,.kb-mdH4{margin:19px 0 7px;color:var(--dsw-alias-label-primary);font-family:Georgia,'Times New Roman','Songti SC','Noto Serif CJK SC',serif;line-height:1.3}",
				".kb-mdH1{font-size:21px}",
				".kb-mdH2{font-size:17px}",
				".kb-mdH3{font-size:14px}",
				".kb-mdH4{font-size:12.5px;color:var(--dsw-alias-label-secondary)}",
				".kb-mdH1:first-child,.kb-mdH2:first-child,.kb-mdH3:first-child,.kb-mdH4:first-child{margin-top:0}",
				".kb-mdP{margin:7px 0;white-space:pre-wrap}",
				".kb-mdUl,.kb-mdOl{margin:7px 0;padding-left:20px}",
				".kb-mdUl>li,.kb-mdOl>li{display:list-item;margin:3px 0}",
				".kb-mdQuote{margin:9px 0;padding:7px 12px;border-left:3px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-tertiary);border-radius:0 6px 6px 0;white-space:pre-wrap}",
				/* R15-A 审计校准：浅色主题下 --dsw-alias-markdown-code-block 实测为 #ffffff，纯底色不可辨 ⇒ 用 layer-3 + border-l1。 */
				".kb-mdCode{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;padding:1px 4px;border:1px solid var(--dsw-alias-border-l1);border-radius:4px;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary)}",
				".kb-mdPre{margin:9px 0;padding:11px 13px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-3);overflow:auto}",
				".kb-mdPre>code{padding:0;background:transparent;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:1.55;white-space:pre;color:var(--dsw-alias-label-primary)}",
				".kb-mdTable{width:100%;border-collapse:collapse;margin:10px 0;font-size:11.5px}",
				".kb-mdTable th,.kb-mdTable td{border:1px solid var(--dsw-alias-border-l1);padding:5px 8px;text-align:left;vertical-align:top}",
				".kb-mdTable th{background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary);font-weight:600}",
				".kb-mdTable th:first-child,.kb-mdTable td:first-child{width:112px;min-width:112px;white-space:nowrap}",
				".kb-mdHr{border:0;border-top:1px solid var(--dsw-alias-border-l2);margin:15px 0}",
				".kb-mdLink{color:var(--dsw-alias-link);text-decoration:underline;text-decoration-color:var(--dsw-alias-border-l3)}",
				".kb-mdLink:hover{text-decoration-color:var(--dsw-alias-link)}",
				/* 降级通道（解析器异常时的逐行纯文本） */
				".kb-mdTableRow{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap;font-size:11px}",
				".kb-mdLi{padding-left:12px;white-space:pre-wrap}",
				".kb-mdGap{height:6px}",
				".kb-mdRule{color:var(--dsw-alias-label-tertiary);font-size:11px}",
				".kb-compare{flex:1;min-height:0;display:grid;grid-template-columns:1fr 1fr;gap:10px;padding:var(--kb-pad-top,16px) var(--kb-pad-x,22px) var(--kb-pad-bottom,22px)}",
				".kb-comparePane{min-height:0;display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}",
				".kb-compareEntry{flex:1 1 auto;min-height:0;overflow:auto}",
				".kb-compareEntry[data-compare-entry-mode='render']{padding:4px 14px 10px}",
				".kb-compareEntry[data-compare-entry-mode='render']>.kb-md>.kb-mdH1:first-child,.kb-compareEntry[data-compare-entry-mode='render']>.kb-md>.kb-mdH2:first-child,.kb-compareEntry[data-compare-entry-mode='render']>.kb-md>.kb-mdH3:first-child,.kb-compareEntry[data-compare-entry-mode='render']>.kb-md>.kb-mdH4:first-child{margin-top:0}",
				".kb-compareMode{display:inline-flex;align-items:center;gap:4px;margin-left:auto;flex:0 0 auto}",
				".kb-compareMode .kb-button{height:22px;padding:0 8px;font-size:11px}",
				".kb-compareSearch{position:relative;flex:1 1 380px;max-width:620px;min-width:220px}",
				".kb-compareSearch .kb-inputWide{width:100%}",
				".kb-compareHits{position:absolute;z-index:30;top:calc(100% + 4px);left:0;right:0;max-height:260px;overflow:auto;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 8px 24px rgba(0,0,0,.18);padding:4px}",
				".kb-compareHit{display:flex;flex-direction:column;gap:2px;width:100%;text-align:left;border:none;background:transparent;padding:6px 8px;border-radius:6px;cursor:pointer;font:inherit;color:inherit}",
				".kb-compareHit:hover{background:var(--dsw-alias-interactive-bg-hover)}",
				".kb-compareHitTitle{font-size:12px;font-weight:600}",
				".kb-compareCatalog{flex:0 0 auto;max-height:220px;overflow:auto;display:flex;flex-direction:column;gap:4px;border-bottom:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);padding:6px 8px}",
				".kb-compareCatalogHead{font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary);padding:2px 2px 4px}",
				".kb-compareCatalogList{display:flex;flex-direction:column;gap:2px;min-width:0}",
				".kb-compareCatalogRow{box-sizing:border-box;display:flex;flex-direction:column;align-items:flex-start;gap:2px;width:100%;min-width:0;text-align:left;border:1px solid transparent;border-radius:6px;background:transparent;color:inherit;padding:5px 7px;cursor:pointer;font:inherit}",
				".kb-compareCatalogRow:hover{background:var(--dsw-alias-interactive-bg-hover)}",
				".kb-compareCatalogRow.is-selected{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-interactive-bg-active)}",
				".kb-compareCatalogTitle{font-size:12px;font-weight:600;line-height:1.35;overflow-wrap:anywhere;white-space:normal}",
				".kb-compareCatalogMeta{font-size:10px;color:var(--dsw-alias-label-tertiary);line-height:1.3;overflow-wrap:anywhere}",
				".kb-compareCatalogAvail{display:flex;gap:3px;flex-wrap:wrap}",
				".kb-compareCatalogAvail .kb-chip{font-size:10px;line-height:1.4;padding:0 5px;opacity:.38}",
				".kb-compareCatalogAvail .kb-chip.is-ok{opacity:1;border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}",
				".kb-notice.is-muted{color:var(--dsw-alias-label-secondary)}",
				".kb-paneHead{display:flex;justify-content:space-between;gap:8px;padding:7px 10px;border-bottom:1px solid var(--dsw-alias-border-l2);font-size:12px;font-weight:600}",
				".kb-paneMeta{font-size:11px;color:var(--dsw-alias-label-tertiary);font-weight:400;overflow:hidden;white-space:nowrap}",
				".kb-lines{flex:1;min-height:0;overflow:auto;padding:6px 0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;line-height:1.6}",
				".kb-line{display:flex;gap:8px;padding:0 10px}",
				".kb-line.is-heading{font-weight:600;color:var(--dsw-alias-brand-primary)}",
				".kb-line.is-blank{height:8px}",
				".kb-line.is-hit{background:var(--dsw-alias-interactive-bg-active)}",
				".kb-lineNo{flex:0 0 44px;text-align:right;color:var(--dsw-alias-label-tertiary);user-select:none}",
				".kb-lineText{white-space:pre-wrap;word-break:break-word;flex:1}",
				".kb-ref{display:inline;border:1px solid var(--dsw-alias-border-l1);border-radius:4px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-state-business-primary);cursor:pointer;padding:0 3px;font:inherit;text-decoration:none}",
				".kb-ref:hover,.kb-ref:focus-visible{color:var(--dsw-alias-link);border-color:var(--dsw-alias-link);text-decoration:underline;background:var(--dsw-alias-interactive-bg-active)}",
				".kb-ref:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}",
				".kb-refCode{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:1.5}",
				".kb-refBlock{cursor:pointer}",
				".kb-refBlock:hover{background:var(--dsw-alias-interactive-bg-hover)}",
				".kb-refLine{cursor:pointer}",
				".kb-refLine:hover{background:var(--dsw-alias-interactive-bg-hover)}",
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
				".kb-settingsPanel{display:flex;flex-direction:column;gap:10px;flex:1 1 auto;min-height:0;overflow:hidden}",
				".kb-settingsTabs{display:flex;flex:0 0 auto;gap:2px;border-bottom:1px solid var(--dsw-alias-border-l2);padding-bottom:2px}",
				".kb-settingsBody{flex:1 1 auto;min-height:0;overflow:auto;padding:2px 0 18px;scrollbar-width:thin}",
				".kb-settingsWindow{top:48px;bottom:auto;width:min(720px,92vw);height:auto;max-height:calc(100vh - 96px);overflow:auto}",
				".kb-settingsDisplay{display:flex;flex-direction:column;gap:12px}",
				".kb-agenteroAction{display:inline-flex;align-items:center}",
				".kb-agenteroActions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:4px}",
				".kb-agenteroCandidates{display:flex;flex-direction:column;gap:4px;margin-top:6px}",
				".kb-agenteroCandidates .kb-button{justify-content:flex-start;text-align:left;white-space:normal}",
				".kb-inboxActions{display:flex;gap:6px;flex-wrap:wrap}",
				".kb-uploadZone{display:flex;flex-direction:column;gap:4px;border:1.5px dashed var(--dsw-alias-border-l3);border-radius:10px;background:var(--dsw-alias-bg-layer-2);padding:10px 12px;cursor:pointer;outline:none}",
				".kb-uploadZone:hover,.kb-uploadZone.is-drag{border-color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-interactive-bg-hover)}",
				".kb-uploadZone:focus-visible{border-color:var(--dsw-alias-state-business-primary);outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}",
				".kb-uploadInput{display:none}",
				".kb-uploadTitle{font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary)}",
				".kb-uploadHint{font-size:11px;line-height:1.55;color:var(--dsw-alias-label-tertiary)}",
				".kb-uploadQueue{display:flex;flex-direction:column;gap:6px;max-height:260px;overflow:auto}",
				".kb-uploadRow{display:flex;flex-direction:column;gap:4px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);padding:6px 8px}",
				".kb-uploadRow[data-status='error']{border-color:var(--dsw-alias-state-error-primary)}",
				".kb-uploadRowHead{display:flex;align-items:center;gap:6px;min-width:0}",
				".kb-uploadName{font-size:12px;font-weight:500;overflow-wrap:anywhere;word-break:break-word;flex:1 1 auto}",
				".kb-uploadSize{flex:0 0 auto;font-size:11px;color:var(--dsw-alias-label-tertiary)}",
				".kb-uploadBar{height:3px;border-radius:2px;background:var(--dsw-alias-border-l2);overflow:hidden}",
				".kb-uploadBar span{display:block;width:35%;height:100%;border-radius:2px;background:var(--dsw-alias-state-business-primary);animation:kb-upload-slide 1.2s ease-in-out infinite}",
				".kb-uploadResult{font-size:11px;line-height:1.5;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}",
				".kb-uploadError{font-size:11px;line-height:1.5;color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}",
				"@keyframes kb-upload-slide{0%{transform:translateX(-100%)}100%{transform:translateX(320%)}}",
				".kb-inboxDetail{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-radius:8px;background:var(--dsw-alias-bg-layer-2);font-size:12px}",
				".kb-inboxDetailRow td{background:var(--dsw-alias-bg-layer-2)}",
				".kb-inboxHelp{border:1px dashed var(--dsw-alias-border-l2);border-radius:8px;padding:10px 12px;font-size:12px;line-height:1.6}",
				"[data-conversation-content]:has([data-dsh-kb-view][data-kb-composer='hide']) [data-composer-seat]{display:none!important}",
				".kb-code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:2px 6px;overflow-wrap:anywhere}",
				".kb-checkGrid{display:flex;gap:10px;flex-wrap:wrap;align-items:center}",
				".kb-check{display:inline-flex;align-items:center;gap:5px;font-size:12px}",
				/* R14-A #5：入口位置四选项 —— 设置窗（720px）内强制一行，窄容器仍允许换行；标签不折行。 */
				".kb-checkGridEntry .kb-check{flex:0 0 auto;white-space:nowrap}",
				".kb-settingsWindow .kb-checkGridEntry{flex-wrap:nowrap}",
				"@media (max-width:900px){.kb-paneFrame{padding:10px 12px 14px}.kb-split{flex-direction:column;height:auto!important;max-height:none;gap:10px}.kb-splitColumnLeft,.kb-splitColumnRight{flex:1 1 auto!important;width:100%;min-width:0;min-height:280px;max-height:none;overflow:auto}.kb-splitHandle,.kb-splitHeightHandle{display:none}}",
				".kb-root{--kb-panel:var(--dsw-alias-bg-layer-1);--kb-panel-2:var(--dsw-alias-bg-layer-2);--kb-line:var(--dsw-alias-border-l2);--kb-line-soft:var(--dsw-alias-border-l1);--kb-ink:var(--dsw-alias-label-primary);--kb-muted:var(--dsw-alias-label-secondary);--kb-faint:var(--dsw-alias-label-tertiary);--kb-accent:var(--dsw-alias-brand-primary);--kb-radius:12px;/* R14-D #8：统一基准线（所有页签共用同一组左右/上下内边距） */--kb-pad-x:22px;--kb-pad-top:16px;--kb-pad-bottom:22px;--kb-pane-inset:22px}",
				/* 提升 2：页面级底色 = bg-base；卡片/分栏用 layer-2 / layer-1 分层代替边框。 */
				".kb-root .kb-header{padding:14px 22px 0;gap:9px;background:var(--dsw-alias-bg-base)}",
				".kb-root .kb-titleRow{align-items:baseline;gap:10px}",
				".kb-root .kb-title{font-size:19px;font-weight:660;letter-spacing:-.01em;line-height:1.25}",
				".kb-headerSub{flex:0 1 auto;min-width:0;color:var(--kb-faint);font-size:10.5px;letter-spacing:.02em;white-space:nowrap;overflow:hidden;text-overflow:clip}",
				".kb-root .kb-tabBar{gap:2px;margin:0 -4px;overflow-x:auto;scrollbar-width:none}",
				".kb-root .kb-tabBar::-webkit-scrollbar{display:none}",
				".kb-root .kb-tabButton{height:35px;padding:0 11px;gap:7px;border:0;border-bottom:2px solid transparent;border-radius:7px 7px 0 0;font-size:12.5px;color:var(--kb-muted)}",
				".kb-root .kb-tabButton svg{opacity:.72;flex:0 0 auto}",
				".kb-root .kb-tabButton:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--kb-ink)}",
				".kb-root .kb-tabButton.is-active{background:var(--dsw-alias-interactive-bg-active);color:var(--kb-ink);border-bottom-color:var(--kb-accent);font-weight:600}",
				".kb-root .kb-tabButton.is-active svg{opacity:1;color:var(--kb-accent)}",
				".kb-root .kb-body{background:var(--dsw-alias-bg-base,var(--dsw-alias-bg-layer-1))}",
				".kb-root .kb-tab{padding:var(--kb-pad-top) var(--kb-pad-x) var(--kb-pad-bottom);gap:15px}",
				".kb-root .kb-paneFrame{padding:var(--kb-pad-top) var(--kb-pane-inset) var(--kb-pad-bottom);gap:12px}",
				".kb-root .kb-statGrid{grid-template-columns:repeat(auto-fit,minmax(152px,1fr));gap:11px}",
				".kb-root .kb-stat{padding:14px 15px 13px;border-radius:var(--kb-radius);border-color:var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);gap:3px;min-height:92px;justify-content:center}",
				/* 深色主题下 hover 用 interactive-bg-hover（layer-3 对比度偏低）。 */
				".kb-root .kb-stat:hover{background:var(--dsw-alias-interactive-bg-hover)}",
				".kb-root .kb-statValue{font-size:25px;font-weight:650;line-height:1.08;letter-spacing:-.02em}",
				".kb-root .kb-statLabel{font-size:11.5px;color:var(--kb-muted)}",
				".kb-root .kb-statHint{font-size:10.5px;color:var(--kb-faint)}",
				/* 提升 2 + R14-E3 V1：浅色主题下 bg-base / layer-1 / layer-2 同为 #fff，纯填充无法分层 ——
				   卡片保留 1px 低框线（border-l1，不是 l2 的强框），底色仍用 layer-2（深色主题下生效）。 */
				".kb-root .kb-section{padding:14px 16px 15px;border-radius:var(--kb-radius);border-color:var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);gap:11px}",
				".kb-root .kb-sectionHead{gap:12px;min-height:28px}",
				".kb-root .kb-sectionTitle{font-size:14px;font-weight:620;letter-spacing:.005em}",
				".kb-root .kb-sectionTools{gap:5px}",
				".kb-root .kb-toolbar{gap:6px;row-gap:6px}",
				/* R14-D #8：页签级工具条（文献库搜索行等）与分栏框线同一条左基准线（22px）。 */
				".kb-tab>.kb-toolbar{margin-left:var(--kb-pane-inset);margin-right:var(--kb-pane-inset)}",
				".kb-root .kb-button{height:28px;padding:3px 10px;border-radius:7px;font-size:11.5px;background:var(--kb-panel-2);border-color:var(--kb-line);transition:background .12s,border-color .12s,color .12s}",
				".kb-root .kb-button.is-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);border-color:transparent}",
				".kb-root .kb-button.is-quiet{background:transparent;border-color:transparent;color:var(--kb-muted)}",
				".kb-root .kb-button.is-quiet:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--kb-ink)}",
				".kb-root .kb-button.is-active{background:var(--dsw-alias-interactive-bg-active)!important;border-color:var(--dsw-alias-state-business-primary)!important;color:var(--dsw-alias-state-business-primary)!important;font-weight:600}",
				".kb-root .kb-input,.kb-root .kb-select{height:30px;padding:3px 9px;border-radius:7px;font-size:12px}",
				".kb-root .kb-listRow{padding:7px 9px;border-radius:8px;gap:7px;align-items:flex-start}",
				".kb-root .kb-listTitle{font-weight:500;line-height:1.42}",
				".kb-root .kb-listMeta{font-size:10.5px;line-height:1.35}",
				".kb-root .kb-split{gap:12px;padding:0}",
				/* 提升 2：分栏也用底色分层（左 layer-2 / 右 layer-1），不再画两条同层外框。 */
				".kb-root .kb-splitColumn{padding:12px 14px;border-radius:var(--kb-radius);border-color:var(--dsw-alias-border-l1)}",
				".kb-root .kb-splitColumnLeft{background:var(--dsw-alias-bg-layer-2)}",
				".kb-root .kb-splitColumnRight{background:var(--dsw-alias-bg-layer-1)}",
				".kb-root .kb-splitColumnRight{overflow:auto}",
				".kb-root .kb-detailTitle{font-size:17px;line-height:1.3;letter-spacing:-.005em}",
				".kb-root .kb-table{font-size:12px}",
				/* R14-E3.1：本规则特异度 0,2,1 高于 base 的 .kb-table th（0,1,1），此前用 --kb-panel-2（= layer-2）
				   把 E3 的 layer-3 覆盖掉了 —— 浅色下表头只剩 l1 底线可分。改回 layer-3，下边框继续由 base 规则提供。 */
				".kb-root .kb-table th{padding:7px 9px;background:var(--dsw-alias-bg-layer-3);font-size:10.5px;letter-spacing:.04em;text-transform:uppercase;color:var(--kb-faint)}",
				".kb-root .kb-table td{padding:8px 9px;border-bottom-color:var(--kb-line-soft);line-height:1.4}",
				".kb-root .kb-cellTitle{font-weight:500}",
				".kb-root .kb-cellMeta{font-size:10.5px;color:var(--kb-faint)}",
				".kb-root .kb-chip{font-size:10.5px;padding:1px 7px}",
				".kb-root .kb-preview{border-radius:10px;background:var(--kb-panel-2);max-height:none}",
				".kb-root .kb-detail{max-width:1040px}",
				".kb-root .kb-settingsBlock{border-color:var(--kb-line)}",
				".kb-pageModeChoices{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:2px 0 10px}",
				"@media (max-width:640px){.kb-pageModeChoices{grid-template-columns:1fr}}",
				".kb-pageModeChoice{display:flex;flex-direction:column;align-items:flex-start;gap:2px;padding:9px 11px;border:1px solid var(--kb-line);border-radius:9px;background:var(--kb-panel-2);color:var(--kb-muted);text-align:left;cursor:pointer}",
				".kb-pageModeChoice strong{font-size:12px;font-weight:600;color:var(--kb-ink)}",
				".kb-pageModeChoice span{font-size:10.5px;color:var(--kb-faint);line-height:1.35}",
				".kb-pageModeChoice:hover{border-color:var(--kb-accent);background:var(--dsw-alias-interactive-bg-hover)}",
				".kb-pageModeChoice.is-active{border-color:var(--kb-accent);background:var(--dsw-alias-interactive-bg-active);box-shadow:inset 0 0 0 1px var(--kb-accent)}",
				".kb-pageModeChoice.is-active strong{color:var(--kb-accent)}",
				/* R14-D #6：full 模式内联 height 不生效（flex 撑满），高度柄改为只显示常显提示；
				   给 tabSplit 留 16px 底边，提示不会掉出可视区（overflow:hidden 会把越界内容裁掉）。 */
				".kb-root[data-kb-page-mode='full'] .kb-tabSplit{overflow:hidden;padding-bottom:16px}",
				".kb-root[data-kb-page-mode='full'] .kb-split{flex:1 1 auto;max-height:none;min-height:0;height:auto}",
				".kb-root[data-kb-page-mode='full'] .kb-paneFrame{min-height:0;flex:1;height:100%}",
				".kb-root[data-kb-page-mode='full'] .kb-splitColumn{min-height:0}",
				".kb-root[data-kb-page-mode='full'] .kb-graphHost .sgg-root{padding:var(--kb-pad-top) var(--kb-pad-x) 16px;gap:10px}",
				".kb-root[data-kb-page-mode='full'] .kb-graphHost .sgg-header .sgg-subtitle{display:none}",
				".kb-root[data-kb-page-mode='full'] .kb-graphHost .sgg-stats{display:none}",
				".kb-root[data-kb-page-mode='full'] .kb-graphHost .sgg-path{display:none}",
				/* R14-D #6：shell 模式不再有第二道 max-height 天花板（原来与 JS 的 320..900 冲突，
				   拖到 100vh-220 就停）；放开后由 .kb-tabSplit{overflow:auto} 承接超出的分栏。 */
				".kb-root[data-kb-page-mode='shell'] .kb-split{max-height:none}",
				".kb-root[data-kb-page-mode='shell'] .kb-tabSplit{overflow:auto}",
				/* full 模式：柄不可拖（高度由 flex 决定），在柄正下方常显一句提示。
				   作用域锁在 .kb-splitHeightHandle 上 —— 图谱页签走 .kb-graphHost，根本不渲染这个柄。 */
				".kb-root[data-kb-page-mode='full'] .kb-splitHeightHandle{position:relative;cursor:default}",
				".kb-root[data-kb-page-mode='full'] .kb-splitHeightGrip{opacity:.35}",
				".kb-root[data-kb-page-mode='full'] .kb-splitHeightHandle::after{content:'全高布局：高度由页面撑满（设置 › 页面布局 › 切到「壳内」可拖动）';position:absolute;top:calc(100% + 1px);left:50%;transform:translateX(-50%);font-size:10.5px;line-height:1.3;color:var(--dsw-alias-label-tertiary);white-space:nowrap;pointer-events:none}",
				/* R14-E2 提升 3：第三种布局「整页滚动」—— 页签承接滚动，高度柄隐藏，宽度柄保留；
				   审阅 / 文献 / 对照仍两栏各自滚动；概览 / 入库整页滚到底；图谱是例外（紧凑 chrome + 确定画布高）。 */
				".kb-root[data-kb-page-mode='scroll'] .kb-tab,.kb-root[data-kb-page-mode='scroll'] .kb-tabSplit{overflow:auto;height:auto;max-height:none}",
				".kb-root[data-kb-page-mode='scroll'] .kb-split{height:auto!important;max-height:none;flex:0 0 auto;align-items:stretch}",
				/* 只隐藏高度柄；宽度柄（.kb-splitHandle）保留 —— 横向信息密度与整页滚动正交。 */
				".kb-root[data-kb-page-mode='scroll'] .kb-splitHeightHandle{display:none}",
				/* 两栏各自独立滚动：上限按视口算，不依赖内联高度。 */
				".kb-root[data-kb-page-mode='scroll'][data-kb-tab='review'] .kb-splitColumn,.kb-root[data-kb-page-mode='scroll'][data-kb-tab='literature'] .kb-splitColumn,.kb-root[data-kb-page-mode='scroll'][data-kb-tab='compare'] .kb-splitColumn{max-height:calc(100vh - 260px);overflow:auto}",
				/* 概览 / 入库：不限制高度，整页滚到底。 */
				".kb-root[data-kb-page-mode='scroll'][data-kb-tab='overview'] .kb-splitColumn,.kb-root[data-kb-page-mode='scroll'][data-kb-tab='inbox'] .kb-splitColumn{max-height:none;overflow:visible}",
				".kb-root[data-kb-page-mode='scroll'] .kb-overview{max-height:none;overflow:visible}",
				/* 图谱例外：沿用 full 的紧凑 chrome；画布高度仍由 resolvedHeight（layoutMode≠full）给出，不会无限高。 */
				".kb-root[data-kb-page-mode='scroll'] .kb-graphHost .sgg-root{padding:var(--kb-pad-top) var(--kb-pad-x) 16px;gap:10px}",
				".kb-root[data-kb-page-mode='scroll'] .kb-graphHost .sgg-header .sgg-subtitle{display:none}",
				".kb-root[data-kb-page-mode='scroll'] .kb-graphHost .sgg-stats{display:none}",
				".kb-root[data-kb-page-mode='scroll'] .kb-graphHost .sgg-path{display:none}",
				/* R14-D #7：窄屏单栏断点从 900 提到 1320 —— 「左侧栏 → 知识库」面板形态下内容宽只有 ~1232，
				   900 断点永不触发，两栏会把入库动作列挤到裁字。单栏后表格拿到整宽，仍由 wrap 承接横向滚动。 */
				"@media (max-width:1320px){.kb-root .kb-split{flex-direction:column;height:auto!important;max-height:none;gap:10px}.kb-root .kb-splitColumnLeft,.kb-root .kb-splitColumnRight{flex:1 1 auto!important;width:100%;min-width:0;height:auto!important}.kb-root .kb-splitHandle{display:none}.kb-root .kb-splitHeightHandle{display:none}}",
				".kb-root .kb-overview{padding:var(--kb-pad-top) var(--kb-pad-x) var(--kb-pad-bottom);gap:15px;overflow:auto}",
				".kb-root .kb-overviewStats{grid-template-columns:repeat(6,minmax(0,1fr))}",
				".kb-overviewColumns{display:grid;grid-template-columns:minmax(0,1.45fr) minmax(0,1fr);gap:15px;align-items:start;flex:1;min-height:0}",
				".kb-overviewMain,.kb-overviewSide{display:flex;flex-direction:column;gap:15px;min-width:0;min-height:0}",
				".kb-overviewMain .kb-section{flex:0 0 auto}",
				".kb-overviewSide .kb-section{flex:0 0 auto;min-height:0;max-height:calc(100vh - 360px)}",
				".kb-overviewSide .kb-section>.kb-list{overflow:auto;min-height:0}",
				".kb-overviewSide .kb-footNote{flex:0 0 auto}",
				".kb-statusGrid{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:6px 12px;font-size:11.5px;line-height:1.45}",
				".kb-statusKey{color:var(--kb-muted)}",
				".kb-statusValue{color:var(--kb-ink);overflow-wrap:anywhere}",
				".kb-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px}",
				".kb-quickLinks{display:flex;gap:6px;flex-wrap:wrap}",
				"@media (max-width:1100px){.kb-root .kb-overviewStats{grid-template-columns:repeat(3,minmax(0,1fr))}.kb-overviewColumns{grid-template-columns:1fr}}",
				".kb-uploadMore{font-size:11px;color:var(--kb-faint)}",
				".kb-uploadMore>summary{cursor:pointer;list-style:none;color:var(--kb-muted);font-size:11px;padding:2px 0}",
				".kb-uploadMore>summary::-webkit-details-marker{display:none}",
				".kb-uploadMore>summary::before{content:'?';display:inline-flex;align-items:center;justify-content:center;width:13px;height:13px;margin-right:5px;border:1px solid var(--kb-line);border-radius:50%;font-size:9px;line-height:1}",
				".kb-uploadMore .kb-uploadHint{padding-top:4px}",
				".kb-root .kb-table td>.kb-cellMeta{max-width:100%;overflow:hidden;white-space:nowrap}",
				".kb-literatureTable{table-layout:fixed;width:100%}",
				".kb-literatureTable th:nth-child(1),.kb-literatureTable td:nth-child(1){width:55%}",
				".kb-literatureTable th:nth-child(2),.kb-literatureTable td:nth-child(2){width:8%}",
				".kb-literatureTable th:nth-child(3),.kb-literatureTable td:nth-child(3){width:13%}",
				".kb-literatureTable th:nth-child(4),.kb-literatureTable td:nth-child(4){width:12%}",
				".kb-literatureTable th:nth-child(5),.kb-literatureTable td:nth-child(5){width:12%}",
				".kb-literatureTable td>.kb-cellMeta{max-width:100%;overflow:hidden;white-space:nowrap}",
				".kb-split:has(.kb-literatureTable):has(> .kb-splitColumnRight > .kb-empty) > .kb-splitColumnRight,.kb-split:has(.kb-literatureTable):has(> .kb-splitColumnRight > .kb-empty) > .kb-splitHandle{display:none}",
				".kb-split:has(.kb-literatureTable):has(> .kb-splitColumnRight > .kb-empty) > .kb-splitColumnLeft{flex:1 1 100%!important;max-width:100%}",
				".kb-split:has(.kb-inboxTable):has(> .kb-splitColumnRight > .kb-empty) > .kb-splitColumnRight,.kb-split:has(.kb-inboxTable):has(> .kb-splitColumnRight > .kb-empty) > .kb-splitHandle{display:none}",
				".kb-split:has(.kb-inboxTable):has(> .kb-splitColumnRight > .kb-empty) > .kb-splitColumnLeft{flex:1 1 100%!important;max-width:100%}",
				/* R14-D #7：入库表改为「auto 布局 + 关键列下界」，动作列 340px 定宽，表格 min-width 880
				   （340 动作 + 200 文件 + 80 状态 + 120 citekey + 56 大小 + 5×18 padding ≈ 886）；
				   宽度不够时由 .kb-inboxTableWrap 出横向滚动条，而不是把按钮裁掉。 */
				".kb-inboxTable{table-layout:auto;width:100%;min-width:880px}",
				".kb-inboxTable th:nth-child(1),.kb-inboxTable td:nth-child(1){width:auto;min-width:200px;max-width:420px}",
				".kb-inboxTable th:nth-child(2),.kb-inboxTable td:nth-child(2){width:80px;white-space:nowrap}",
				".kb-inboxTable th:nth-child(3),.kb-inboxTable td:nth-child(3){width:120px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;overflow-wrap:anywhere}",
				".kb-inboxTable th:nth-child(4),.kb-inboxTable td:nth-child(4){width:56px;white-space:nowrap;text-align:right}",
				".kb-inboxTable th:nth-child(5),.kb-inboxTable td:nth-child(5){width:340px;min-width:340px;overflow:visible}",
				".kb-inboxTable td{overflow:hidden}",
				/* 动作列按钮可换行（旧实现同一选择器写了两遍，后一条 nowrap 把 wrap 覆盖掉 ⇒ 5 按钮裁 128px）。 */
				".kb-inboxActions{display:flex;gap:4px;row-gap:4px;flex-wrap:wrap;align-items:center}",
				".kb-inboxActions .kb-button{height:24px;padding:2px 7px;font-size:10.5px;white-space:nowrap}",
				".kb-inboxTableWrap{overflow-x:auto;overflow-y:visible;min-width:0;max-width:100%}",
				/* R14-A #3：过滤条是一行 —— 不换行、组间等距（节点→视图 = 视图→层级），
				   计数靠 margin-left:auto 贴右；极窄时才允许横向滚动，不撑出第二行。 */
				".sgg-filterBar{align-items:center;flex-wrap:nowrap;gap:12px;padding:8px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);overflow-x:auto;overflow-y:hidden;scrollbar-width:thin}",
				".sgg-filterGroup{display:flex;align-items:center;gap:7px;min-width:0;flex-wrap:nowrap;flex:0 0 auto}",
				".sgg-filterGroupLevel{justify-content:flex-end}",
				".sgg-filterLabel{font-size:10px;line-height:1;letter-spacing:.1em;text-transform:uppercase;color:var(--dsw-alias-label-tertiary);white-space:nowrap;padding:2px 0}",
				".sgg-filterChips{display:flex;align-items:center;gap:4px;flex-wrap:nowrap;min-width:0}",
				".sgg-filterStatus{margin-left:auto;flex:0 1 auto;min-width:0;overflow:hidden;font-size:10.5px;line-height:1.3;color:var(--dsw-alias-label-tertiary);text-align:right;white-space:nowrap}",
				".sgg-filterBar .sgg-button{height:26px;padding:2px 8px;font-size:10.5px;border-radius:7px}",
				".sgg-filterBar .sgg-button[aria-pressed='true']{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-interactive-bg-active);color:var(--dsw-alias-brand-primary)}",
				".sgg-filterBar .sgg-hopField{display:inline-flex;align-items:center;gap:5px}",
				".sgg-filterBar .sgg-hopSelect{height:26px;font-size:11px;padding:1px 6px}",
				".sgg-graphTools{padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}",
				".sgg-graphTools .sgg-subtitle{font-size:10.5px}",
				".sgg-paneTabs{gap:2px;padding:3px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-layer-2);align-self:flex-start}",
				".sgg-paneTab{display:inline-flex;align-items:center;gap:4px;border:0;border-radius:6px;padding:4px 10px;font-size:11.5px;color:var(--dsw-alias-label-secondary)}",
				".sgg-paneTab[data-active='1']{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-alias-shadow-sm)}",
				".kb-settingsWindow{display:flex;flex-direction:column;top:48px!important;bottom:auto!important;height:auto!important;max-height:calc(100vh - 96px)!important;overflow:hidden!important;box-sizing:border-box}",
				".kb-settingsWindow .kb-settingsPanel{flex:1 1 auto;min-height:0;overflow:hidden}",
				".kb-settingsWindow .kb-settingsBody{flex:1 1 auto;min-height:0;overflow:auto}",
				".sgg-header{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:2px 0}",
				".sgg-header>div:first-child{min-width:0;flex:1 1 auto}",
				".sgg-header .sgg-toolbar{margin-left:auto;justify-content:flex-end;align-items:center}",
				".sgg-header .sgg-subtitle{margin:4px 0 0;font-size:11px;line-height:1.45;color:var(--dsw-alias-label-tertiary)}",
				".sgg-paneBody{gap:10px;min-height:0}",
				".sgg-canvasBox{height:var(--sgg-graph-h,62vh);max-height:var(--sgg-graph-h,62vh)}",
				".sgg-stat{padding:10px 12px}",
				".sgg-statValue{font-size:22px;line-height:26px}",
				".sgg-path{font-size:11px;line-height:16px}",
				".sgg-notice{padding:8px 10px;font-size:11px;line-height:1.5}",
				/* R17-C1：7 页签统一内距 —— tab 外层 22/16/22；split 内部双层 padding 归零；
				   toolbar 不再在 22px 上二次缩进。所有页签首个内容块 = tab.x+22 / tab.y+16。 */
				".kb-root .kb-tab{padding:16px 22px 22px;gap:15px}",
				".kb-root .kb-tabSplit{padding:16px 22px 22px;overflow:hidden}",
				".kb-root .kb-tabGraph{padding:16px 22px 22px;overflow:hidden;gap:10px}",
				".kb-root .kb-tabGraph .sgg-root{padding:0;gap:10px}",
				".kb-root .kb-tab .kb-paneFrame{padding:0;gap:12px}",
				".kb-root .kb-tab .kb-split{padding:0}",
				".kb-root .kb-tab .kb-splitColumn{padding:0;border:0;border-radius:var(--kb-radius);box-shadow:inset 0 0 0 1px var(--dsw-alias-border-l1)}",
				".kb-root .kb-tab>.kb-toolbar{margin-left:0;margin-right:0}",
				/* 美学：统一 section 标题层级 / toolbar 行高 / 表格首列 / 滚动条槽位；只用 DSH token。 */
				".kb-root .kb-toolbar{min-height:28px;row-gap:8px}",
				".kb-root .kb-sectionHead{min-height:28px;align-items:center}",
				".kb-root .kb-sectionTitle{line-height:1.35}",
				".kb-root .kb-table th:first-child,.kb-root .kb-table td:first-child{padding-left:10px}",
				".kb-root .kb-tab,.kb-root .kb-tabSplit{scrollbar-gutter:stable}",
				".kb-root .kb-tab::-webkit-scrollbar,.kb-root .kb-tabSplit::-webkit-scrollbar{width:10px;height:10px}",
				".kb-root .kb-tab::-webkit-scrollbar-thumb,.kb-root .kb-tabSplit::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l2);border-radius:999px}",
				/* 复选框 26px 行高与同排 28px 按钮垂直居中；input 14×14、margin 0。 */
				".kb-sourcePdfChoice{display:inline-flex;align-items:center;height:26px;line-height:26px;gap:6px;flex:0 0 auto;font-size:11px;white-space:nowrap}",
				".kb-sourcePdfChoice input[type=checkbox]{width:14px;height:14px;flex:0 0 14px;margin:0;padding:0;accent-color:var(--dsw-alias-brand-primary)}",
				".kb-sourcePdfChoice span{line-height:1}",
				/* 集合树 / 预览栏各自独立滚动容器 + 子文件夹展开控件（保持页签 16/22/22 统一内距，不加外层 margin/padding）。 */
				".kb-sourceTreeHead{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:28px}",
					/* 集合标题不缩不竖排；actions 整组可换行且保持右对齐。 */
					".kb-sourceTreeHead{flex-wrap:wrap;row-gap:4px}",
					".kb-sourceTreeHead>.kb-sectionTitle{flex:0 0 auto;white-space:nowrap}",
					".kb-sourceTreeHead>.kb-sourceActions{flex:1 1 auto;justify-content:flex-end;min-width:0}",
				".kb-sourceCompare{display:flex;flex-direction:column;gap:8px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:10px 12px;background:var(--dsw-alias-bg-layer-1)}",
				".kb-sourceCompareHead{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}",
				".kb-sourceCompareActions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-left:auto}",
				".kb-sourceCompareList{display:flex;flex-direction:column;gap:2px;max-height:240px;overflow:auto;overscroll-behavior:contain}",
				".kb-sourceCompareRow{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:4px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}",
				".kb-sourceCompareTitle{flex:1 1 220px;min-width:0;overflow-wrap:anywhere}",
				".kb-sourceCompareMeta{font-size:11px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}",
				".kb-sourceDialog{display:flex;flex-direction:column;gap:8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:10px;background:var(--dsw-alias-bg-layer-2)}",
				".kb-sourceFolderOption{display:flex;align-items:center;gap:6px;padding:2px 0;font-size:12px}",
				".kb-sourceDuplicateBanner{position:sticky;top:0;z-index:4;display:flex;flex-direction:column;gap:4px;padding:8px 10px;border-radius:7px;border:1px solid var(--dsw-alias-state-error-primary);background:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-label-primary-foreground)}",
				".kb-sourceDuplicateBannerHead{display:flex;align-items:center;justify-content:space-between;gap:8px;font-weight:600}",
				".kb-sourceDuplicateBannerLine{font-size:11.5px;line-height:17px;overflow-wrap:anywhere}",
				".kb-sourceSubfolderChoice{display:inline-flex;align-items:center;gap:5px;flex:0 0 auto;font-size:11px;white-space:nowrap}",
				".kb-sourceSubfolderChoice input[type=checkbox]{width:14px;height:14px;flex:0 0 14px;margin:0;padding:0;accent-color:var(--dsw-alias-brand-primary)}",
				".kb-sourceTreeList{max-height:420px;overflow:auto;overscroll-behavior:contain;min-height:0;padding-right:2px;scrollbar-width:thin}",
				".kb-sourcePreview .kb-sourceTableWrap{max-height:420px;overflow:auto;overscroll-behavior:contain;min-height:0}",
					/* 展开/收起三角点击区放大到 24×24、字号 14px；层级竖线紧贴行左侧按 depth 绘制。 */
				".kb-sourceCollectionToggle{flex:0 0 24px;width:24px;height:24px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:14px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}",
				".kb-sourceCollectionToggle:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}",
				".kb-sourceCollectionToggleSpacer{flex:0 0 24px;width:24px;height:24px;display:inline-block}",
				".kb-sourceCollectionGuides{position:absolute;left:0;top:0;bottom:0;display:flex;align-items:stretch;pointer-events:none}",
				".kb-sourceCollectionGuide{flex:0 0 1px;width:1px;margin:0 6px 0 7px;background:var(--dsw-alias-border-l2);border-radius:1px}",
				".kb-sourceCollectionRow{position:relative}",
				".kb-sourceCollectionRow.has-children>.kb-sourceCollection{font-weight:500}",
				".kb-lifecycleBackdrop{position:fixed;inset:0;z-index:80;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(0,0,0,.28)}",
				".kb-lifecycleDialog{width:min(540px,calc(100vw - 48px));max-height:calc(100vh - 48px);overflow:auto;display:flex;flex-direction:column;gap:12px;padding:18px;border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 18px 48px rgba(0,0,0,.24)}",
				".kb-lifecycleDialogTitle{font-size:15px;font-weight:600;color:var(--dsw-alias-label-primary)}",
				".kb-lifecycleDialogBody{font-size:12.5px;line-height:1.7;color:var(--dsw-alias-label-secondary);white-space:pre-line}",
				".kb-lifecycleDialogActions{display:flex;justify-content:flex-end;gap:8px}",
				/* 审阅 / 文献库排序控件 + 置顶按钮；搜索框底色统一走 DSH 令牌。 */
				".kb-root .kb-input,.kb-root .kb-search{background:var(--dsw-alias-interactive-bg-hover)}",
				".kb-root .kb-search:focus{border-color:var(--dsw-alias-border-l3)}",
				".kb-sortControl{position:relative;flex:0 0 auto;display:inline-flex}",
				".kb-root .kb-sortTrigger{white-space:nowrap}",
				".kb-root .kb-sortTrigger.kb-button.is-active{background:var(--dsw-alias-interactive-bg-active)!important;border-color:var(--dsw-alias-state-business-primary)!important;color:var(--dsw-alias-state-business-primary)!important;font-weight:600}",
				".kb-sortMenu{position:absolute;top:calc(100% + 4px);right:0;z-index:40;display:flex;flex-direction:column;gap:2px;min-width:190px;padding:4px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);box-shadow:var(--dsw-alias-shadow-sm)}",
				".kb-sortItem{display:flex;align-items:center;justify-content:space-between;gap:6px;border-radius:6px}",
				".kb-sortItem:hover,.kb-sortItem.is-active{background:var(--dsw-alias-interactive-bg-hover)}",
				".kb-sortItem.is-active .kb-sortLabel{color:var(--dsw-alias-label-primary);font-weight:600}",
				".kb-sortLabel{flex:1 1 auto;min-width:0;border:0;background:transparent;color:var(--dsw-alias-label-secondary);text-align:left;padding:5px 8px;border-radius:6px;font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}",
				".kb-sortArrow{flex:0 0 24px;width:24px;height:24px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1;cursor:pointer}",
				".kb-sortArrow:hover{background:var(--dsw-alias-interactive-bg-active);color:var(--dsw-alias-label-primary)}",
				".kb-sortItem.is-active .kb-sortArrow{color:var(--dsw-alias-state-business-primary)}",
				".kb-sortClear{border-top:1px solid var(--dsw-alias-border-l2);margin-top:2px;padding-top:2px}",
				/* 审阅队列左右框恢复内边距（R17 归零导致文本贴框 / 圆角被裁）。 */
				".kb-root[data-kb-tab='review'] .kb-tab .kb-splitColumn{padding:12px 14px}",
				/* 审阅搜索行：排序控件右边缘与左大框右侧对齐，留出与滚动条同宽（10px）的空隙。 */
				".kb-root .kb-reviewSearchRow{align-items:center;flex-wrap:nowrap;margin-right:calc(var(--kb-scrollbar-w,10px) - var(--kb-review-col-pad,14px))}",
				".kb-reviewSearchRow .kb-input{flex:1 1 auto;min-width:0}",
				".kb-reviewSearchRow .kb-sortControl{flex:0 0 auto}",
				/* R20-C1：actions 槽位（左栏/右栏 More 菜单）的行样式。 */
				".kb-slotActions{display:flex;flex-direction:column;gap:2px;min-width:210px;padding:2px}",
				".kb-slotActionRow{display:flex;align-items:center;gap:8px;box-sizing:border-box;width:100%;min-height:32px;padding:6px 10px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:18px;text-align:left;text-decoration:none;cursor:pointer}",
				".kb-slotActionRow:hover{background:var(--dsw-alias-interactive-bg-hover);text-decoration:none}",
				".kb-slotActionRow:disabled{opacity:.5;cursor:not-allowed}"
			].join("\n");
		}

		/* ------------------------------ 三个入口的运行时开关 ------------------------------ */
		/* 通用项 4：左栏 / 顶栏 / 右栏入口由设置里的 entries 控制，保存后即时生效（不刷新页面）。
		   实现方式：每个入口的注册都包在 ctx.effect 里，关闭时调用返回的 disposer 注销。 */
		let kbPluginCtx = null;
		let kbRightbarApi = null;
		const kbEntryRuntime = {
			entries: normalizeKbEntries(KB_ENTRY_DEFAULTS),
			active: { sidebar: false, topbar: false, rightbar: false },
			disposers: { sidebar: [], topbar: [], rightbar: [] }
		};

		function kbDisposeList(list) {
			while (list.length > 0) {
				const dispose = list.pop();
				try {
					if (typeof dispose === "function") dispose();
					else if (dispose !== null && dispose !== undefined && typeof dispose.dispose === "function") dispose.dispose();
				} catch (error) {
					console.warn("[knowledge-base] entry dispose failed:", error);
				}
			}
		}

		function kbTrackDisposer(kind, dispose) {
			if (dispose !== null && dispose !== undefined) kbEntryRuntime.disposers[kind].push(dispose);
		}

		function kbToggleEntry(kind, enabled, mount) {
			const want = enabled === true;
			if (kbEntryRuntime.active[kind] === want) return;
			kbEntryRuntime.active[kind] = want;
			kbDisposeList(kbEntryRuntime.disposers[kind]);
			if (want) mount();
		}

		/** actions 槽位的行模型（左栏 More 菜单 / 右栏 guide More 菜单共用）。 */
		function kbSlotActionRows(input) {
			const bag = isPlainObject(input) ? input : {};
			const region = bag.region === "rightbar" ? "rightbar" : "sidebar";
			const entries = Array.isArray(bag.entries) ? bag.entries : [];
			const standalone = isPlainObject(bag.standalone) ? bag.standalone : null;
			const running = standalone !== null && standalone.running === true && typeof standalone.url === "string" && standalone.url.length > 0;
			const rows = [];
			if (region === "sidebar") {
				const found = entries.find((entry) => isPlainObject(entry) && entry.id === KB_ID);
				rows.push({ key: "kb", kind: "kb", label: "知识库：打开知识库", disabled: found === undefined, openId: found === undefined ? null : KB_ID, href: null, title: found === undefined ? "左侧栏「知识库」入口未启用（可在知识库设置里开启）" : "打开知识库面板" });
			} else {
				const found = entries.find((entry) => isPlainObject(entry) && typeof entry.id === "string" && (entry.id === RIGHTBAR_ID || entry.id === RIGHTBAR_KIND || entry.id === RIGHTBAR_KIND + ":" + RIGHTBAR_ID || entry.id.endsWith(":" + RIGHTBAR_ID)));
				rows.push({ key: "kb", kind: "kb", label: "知识库：打开知识库", disabled: false, openId: found === undefined ? null : found.id, fallback: found === undefined, href: null, title: "在右侧栏打开知识库" });
			}
			rows.push({ key: "standalone", kind: "standalone", label: "知识库：打开独立版 ↗", disabled: running !== true, openId: null, href: running === true ? standalone.url : null, title: running === true ? kbStandaloneTooltip(standalone) : "独立版监听未运行或尚未就绪" });
			return rows;
		}

		function kbSlotActionsComponent(region) {
			return function KbSlotActions(props) {
				const p = isPlainObject(props) ? props : {};
				const [fetched, setFetched] = React.useState(() => (isPlainObject(p.standaloneStatus) ? undefined : kbStandaloneMemo));
				React.useEffect(() => {
					if (isPlainObject(p.standaloneStatus)) return undefined;
					let cancelled = false;
					kbFetchStandaloneStatus().then((data) => { if (cancelled === false) setFetched(data); });
					return () => { cancelled = true; };
				}, [p.standaloneStatus]);
				const standalone = isPlainObject(p.standaloneStatus) ? p.standaloneStatus : fetched;
				const rows = kbSlotActionRows({ region, entries: p.entries, standalone });
				const dismiss = () => { if (typeof p.onDismiss === "function") p.onDismiss(); };
				const openKb = (row) => {
					dismiss();
					if (region === "sidebar") {
						if (typeof p.onOpen === "function") p.onOpen(row.openId === null ? KB_ID : row.openId);
						return;
					}
					if (row.openId !== null && typeof p.onOpen === "function") {
						p.onOpen(row.openId);
						return;
					}
					const result = openRightbarTab();
					if (result.ok !== true) console.warn("[knowledge-base] rightbar actions open failed:", result.message);
				};
				return h("div", { className: "kb-slotActions", "data-role": "kb-slot-actions", "data-region": region }, rows.map((row) => {
					if (row.kind === "standalone" && row.href !== null) {
						return h("a", { key: row.key, className: "kb-slotActionRow", "data-role": "kb-action-standalone", href: row.href, target: "_blank", rel: "noopener noreferrer", title: row.title, onClick: () => { dismiss(); } }, row.label);
					}
					return h("button", { key: row.key, type: "button", className: "kb-slotActionRow", "data-role": row.kind === "kb" ? "kb-action-open" : "kb-action-standalone", disabled: row.disabled === true, title: row.title, onClick: () => {
						if (row.disabled === true) return;
						if (row.kind === "kb") openKb(row);
						else dismiss();
					} }, row.label);
				}));
			};
		}
		const KbPanellistActions = kbSlotActionsComponent("sidebar");
		const KbRightGuideActions = kbSlotActionsComponent("rightbar");

		function kbMountSidebar() {
			const ctx = kbPluginCtx;
			if (ctx === null) return;
			const slots = ctx.slots;
			kbTrackDisposer("sidebar", ctx.effect(
				() => slots.inject("sidebar.panellist", () => slots.register({
					name: "sidebar.panellist",
					id: KB_ID,
					order: KB_ORDER,
					label: () => KB_LABEL
				}, KnowledgeBaseIcon)),
				"knowledge-base: sidebar row"
			));
		}

		function kbMountTopbar() {
			const ctx = kbPluginCtx;
			if (ctx === null) return;
			const slots = ctx.slots;
			kbTrackDisposer("topbar", ctx.effect(
				() => slots.inject("conversation.view", () => slots.register({
					name: "conversation.view",
					id: KB_VIEW_ID,
					order: KB_VIEW_ORDER,
					label: () => KB_LABEL
				}, KbShellPage)),
				"knowledge-base: top tab"
			));
		}

		function kbMountRightbar() {
			if (kbRightbarApi === null) return;
			const native = kbRightbarApi.native;
			const slots = kbRightbarApi.slots;
			kbTrackDisposer("rightbar", native.effect(() => native.sidebarRightTabs.register({
				id: RIGHTBAR_ID,
				kind: RIGHTBAR_KIND,
				title: () => RIGHTBAR_TITLE
			}), "knowledge-base: rightbar tab type"));
			rightbarBridge = native.sidebarRight;
			kbTrackDisposer("rightbar", native.effect(() => () => {
				if (rightbarBridge === native.sidebarRight) rightbarBridge = null;
			}, "knowledge-base: rightbar bridge"));
			kbTrackDisposer("rightbar", native.effect(() => slots.inject("sidebar.right.pane.tab", () => slots.register({
				name: "sidebar.right.pane.tab",
				key: RIGHTBAR_ID
			}, KbShellPage)), "knowledge-base: rightbar pane body"));
		}

		function kbSyncRightbar(enabled) {
			const want = enabled === true;
			if (kbEntryRuntime.active.rightbar === want) return;
			kbEntryRuntime.active.rightbar = want;
			kbDisposeList(kbEntryRuntime.disposers.rightbar);
			if (want === false) {
				rightbarBridge = null;
				return;
			}
			kbMountRightbar();
		}

		/** 应用 entries：写缓存（可选），并即时注册/注销左栏、顶栏、右栏入口。 */
		function kbSyncEntries(entries, persist) {
			const next = normalizeKbEntries(entries);
			kbEntryRuntime.entries = next;
			if (persist === true) writeKbEntryCache(next);
			if (kbPluginCtx !== null) {
				kbToggleEntry("sidebar", next.sidebar, kbMountSidebar);
				kbToggleEntry("topbar", next.topbar, kbMountTopbar);
			}
			kbSyncRightbar(next.rightbar);
		}

		function apply(ctx) {
			ensureStyle();
			ensureKbStyle();
			kbPluginCtx = ctx;
			const slots = ctx.slots;
			/* 同一模块被重新 apply（换 ctx / 热重载）时，先撤销上一轮注册的入口，避免遗留半截句柄。 */
			kbDisposeList(kbEntryRuntime.disposers.sidebar);
			kbDisposeList(kbEntryRuntime.disposers.topbar);
			kbDisposeList(kbEntryRuntime.disposers.rightbar);
			kbEntryRuntime.active = { sidebar: false, topbar: false, rightbar: false };
			rightbarBridge = null;
			const cached = readKbEntryCache();
			kbEntryRuntime.entries = normalizeKbEntries(cached === null ? KB_ENTRY_DEFAULTS : cached);
			/* 左侧栏一行：知识库主面板（可关） */
			kbToggleEntry("sidebar", kbEntryRuntime.entries.sidebar, kbMountSidebar);
			/* 主面板：与左侧栏同一个 id；入口关掉时仍注册，顶栏/右栏还能打开它。 */
			ctx.effect(
				() => slots.inject("main", () => slots.register({
					name: "main",
					key: KB_ID
				}, KbShellPage)),
				"knowledge-base: main page"
			);
			/* 顶部页签栏：conversation.view = 对话|轨迹|上下文|人民币压缩|编队 那一排（可关） */
			kbToggleEntry("topbar", kbEntryRuntime.entries.topbar, kbMountTopbar);
			/* 插件设置页：左侧栏「插件」→ 本插件 bundle 页里的设置卡（常驻） */
			ctx.effect(
				() => slots.inject("plugins.bundle.config", () => slots.register({
					name: "plugins.bundle.config",
					key: KB_PACKAGE
				}, KnowledgeBaseSettingsCard)),
				"knowledge-base: plugin settings card"
			);
			/* R20-C1：两个 More 菜单动作槽位（soft：槽位缺席时 slots.inject 不执行，静默不注册）。 */
			ctx.effect(
				() => slots.inject("sidebar.panellist.actions", () => slots.register({
					name: "sidebar.panellist.actions",
					id: KB_ACTIONS_ID,
					order: KB_ACTIONS_ORDER
				}, KbPanellistActions)),
				"knowledge-base: sidebar actions"
			);
			ctx.effect(
				() => slots.inject("sidebar.right.tab.guide.actions", () => slots.register({
					name: "sidebar.right.tab.guide.actions",
					id: KB_ACTIONS_ID,
					order: KB_ACTIONS_ORDER
				}, KbRightGuideActions)),
				"knowledge-base: right guide actions"
			);
			applyRightbar(ctx);
			/* 阶段 R（R1）：原生右栏详情 tab；服务缺席时静默返回，不改动其它接线。 */
			applyDetailTab(ctx);
			kbHydrateEntries();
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
				kbRightbarApi = { native, slots };
				if (kbEntryRuntime.entries.rightbar === true) {
					kbEntryRuntime.active.rightbar = true;
					kbMountRightbar();
				}
			});
		}

		/* 第二轮（C1）：设置入口收敛为「知识库」标题右侧齿轮 → KbSettingsDialog，
			   以及插件详情页直出的 KnowledgeBaseSettingsCard，两者共用 KbSettingsPanel。
			   显示设置的真源仍是 view.json 的 #sgv:display / #sgv:weights 哨兵。
			   宿主 Config 里那六项保留并标 deprecated（少一次重启风险），客户端不再读它。 */

		const inject = ["slots", "uiWorkspace"];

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
			KbCompareEntryBody,
			kbCompareEntryMode,
			kbStandaloneTooltip,
			KbInboxTab,
			KbInboxUploadSection,
			KbDiagnosticsTab,
			KbSourcesTab,
			KbSourcesSettingsSection,
			KB_SOURCES_PATH,
			KB_SOURCE_PROVIDERS,
			KB_SOURCE_IMPORT_ACCEPT,
			kbSourceCards,
			kbSourceCollectionRows,
			kbSourceVisibleCollectionRows,
			kbSourceAutoSyncText,
			kbSourceAutoSync,
			KB_SOURCE_AUTO_SYNC_MAX_ATTEMPTS,
			KB_SOURCE_AUTO_SYNC_TIMEOUT_MS,
			KB_SOURCE_AUTO_SYNC_RETRY_DELAY_MS,
			kbSourcePreviewRows,
			kbSourceLogRows,
			kbSourcesConnectPayload,
			kbSourcesImportPayload,
			kbSourceActionPath,
			kbSourceImportRequests,
			kbSourcePushPayload,
			/* 本地↔云端对齐纯函数。 */
			kbSourceCompareModel,
			kbSourceLocalStatusLabel,
			kbSourceCloudFolderIds,
			kbSourceCloudKeys,
			kbSourceCollectionCloudKeys,
			kbSourcePreviewSelectAllKeys,
			kbSourceSelectionState,
			kbSourceLocalCompareRows,
			kbSourceLocalOnlyKeys,
			kbSourceValidateInboxDir,
			kbSourceSyncLocalPayload,
			kbSourceCheckItem,
			kbSourceDuplicateBlockedModel,
			kbSourceDuplicateMerge,
			kbSourceFolderOptions,
			kbSourceExportHref,
			kbSourcePushMode,
			KB_SOURCE_INBOX_DEFAULT,
			KB_SOURCE_INBOX_PRESETS,
			KB_SOURCE_PUSH_LABEL,
			KB_SOURCE_SYNC_LOCAL_LABEL,
			kbAcquireResultModel,
			kbAcquireFailureModel,
			kbSourceImportResult,
			kbSourceImportResultView,
			kbSourceAuditRows,
			/* 提升 1：Markdown 纯函数（自检直接跑这三个，避免把组件渲染塞进单测）。 */
			KbMarkdown,
			KbCompareEntryBody,
			kbCompareEntryMode,
			kbStandaloneTooltip,
			renderKbMarkdownBlocks,
			renderKbInline,
			kbSafeHref,
			KbSettingsPanel,
			KbSettingsDialog,
			KbDisplayRow,
			KnowledgeBaseIcon,
			ScholarGraphIcon,
			KnowledgeBaseSettingsCard,
			kbRefTokens,
			kbVerdictLabel,
			kbVerdictTone,
			kbReviewTitle,
			kbReviewDisplayTitle,
			kbReviewShortLabel,
			isKbReviewPath,
			kbReviewMatches,
			kbReviewUsesHostSearch,
			kbReviewSelection,
			KB_LIFECYCLE_LABELS,
			KB_LIFECYCLE_REVIEW_HINT,
			kbLifecycleLabel,
			/* 审阅通过 / 批量推进纯函数与确认对话框。 */
			KB_LIFECYCLE_APPROVE_LABEL,
			KB_LIFECYCLE_BATCH_APPROVE_LABEL,
			KB_LIFECYCLE_UNREVIEWED_HINT,
			KB_LIFECYCLE_CONFIRM_STATEMENT,
			KB_LIFECYCLE_UPDATED_EVENT,
			kbLifecycleStatusOf,
			kbLifecycleEligibility,
			kbLifecycleBatchCounts,
			kbLifecycleAdvanceBody,
			kbLifecycleUnreviewedReminder,
			kbLifecycleApproveModel,
			kbLifecycleBatchModel,
			kbLifecycleConfirmModel,
			kbLifecycleAdvanceResultModel,
			kbLifecycleErrorModel,
			kbLifecycleRunAdvance,
			kbLifecycleListHint,
			KbLifecycleConfirmDialog,
			kbLifecycleTone,
			kbLifecycleNote,
			kbLifecycleMeaning,
			kbReviewAxis,
			kbSelectionInfo,
			kbFindSelection,
			KB_CITEKEY_HINT,
			/* R3-C6：原文对照的选择持久化与论文目录（纯函数 + localStorage 键）。 */
			KB_COMPARE_SELECTION_KEY,
			kbCompareInitialSelection,
			kbCompareResolveRow,
			kbCompareAvailability,
			kbCompareBookList,
			readKbComparePrefs,
			writeKbComparePrefs,
			kbResetComparePrefsCache,
			normalizeKbEntries,
			kbNormalizeEnabledTabs,
			kbSyncEntries,
			kbTabSequence,
			KB_LEGACY_TAB_ORDER,
			/* C5（功能 1）：通用两栏分栏 —— 纯逻辑 + 组件 + 持久化 token 编解码，全部可离线断言。 */
			KbSplitPane,
			KbSplitHandle,
			KbHeightHandle,
			kbPaneDefault,
			kbClampPaneRatio,
			kbPaneRatioFromPointer,
			kbClampPaneHeight,
			kbDecodePanePrefs,
			kbEncodePanePrefs,
			kbReplacePaneToken,
			kbPanePinsForView,
			KB_PANE_TOKEN,
			KB_PANE_DEFAULTS,
			KB_PANE_MIN_LEFT,
			KB_PANE_MIN_RIGHT,
			KB_NEW_BADGE_DAYS,
			kbNewBadgeWindow,
			kbNodeNewStamp,
			kbNodeNewScope,
			kbNodeIsNew,
			readKbNewDismissals,
			writeKbNewDismissals
		});

		exports.apply = apply;
		exports.inject = inject;
		/**
		 * Test-only face: test/render_selfcheck.mjs loads this file with a stub module
		 * loader and asserts the pure model directly, so the shipped file is what is
		 * tested (no copy can drift). The runtime never reads this key.
		 */
		exports.__internals = Object.freeze({
			KbCompareEntryBody,
			kbCompareEntryMode,
			kbStandaloneTooltip,
			/* 排序 / 置顶已跟踪 / 排序控件纯函数与组件 */
			KB_SORT_FIELDS,
			/* 图谱视图持久化纯函数（viewMode / positions / visibleNodeIds / pan） */
			kbNormalizeGraphViewMode,
			kbGraphViewModeModel,
			kbRestoreGraphViewMode,
			kbRestoreTierHop,
			/* 文献源对齐纯函数（__internals 也可直接测试）。 */
			kbSourceCompareModel,
			kbSourceLocalStatusLabel,
			kbSourceCloudKeys,
			kbSourceCollectionCloudKeys,
			kbSourcePreviewSelectAllKeys,
			kbSourceSelectionState,
			kbSourceLocalCompareRows,
			kbSourceLocalOnlyKeys,
			kbSourceValidateInboxDir,
			kbSourceSyncLocalPayload,
			kbSourceDuplicateBlockedModel,
			kbSourceDuplicateMerge,
			kbSourceFolderOptions,
			kbSourceExportHref,
			kbSourcePushMode,
			kbSourceImportResultView,
			/* 审阅通过 / 批量推进纯函数。 */
			kbLifecycleEligibility,
			kbLifecycleBatchCounts,
			kbLifecycleAdvanceBody,
			kbLifecycleUnreviewedReminder,
			kbLifecycleApproveModel,
			kbLifecycleBatchModel,
			kbLifecycleConfirmModel,
			kbLifecycleAdvanceResultModel,
			kbLifecycleErrorModel,
			kbLifecycleRunAdvance,
			KB_SOURCE_INBOX_DEFAULT,
			KB_SOURCE_PUSH_LABEL,
			KB_SOURCE_SYNC_LOCAL_LABEL,
			kbNormalizeGraphPositions,
			kbNormalizeGraphPan,
			kbNormalizeVisibleNodeIds,
			kbGraphViewPayload,
			kbEntryQueryPlan,
			KB_GRAPH_POSITION_LIMIT,
			KB_GRAPH_VISIBLE_LIMIT,
			/* 行号引用解析 / 对照跳转降级 / 源视图引用按钮 */
			kbParseLineRefToken,
			kbExtractLineRefs,
			kbCompareJumpDecision,
			kbRefTokens,
			kbSortNameKey,
			kbCompareSortText,
			kbGraphSortIndex,
			kbMatchGraphPaper,
			kbLiteraturePinned,
			kbSortReviewRows,
			kbSortLiteratureRows,
			kbSortToggle,
			kbSortSelect,
			kbSortArrow,
			kbSortTriggerLabel,
			KbSortControl,
			/* A：11 条交互缺陷对应的纯逻辑（每个都有自检断言 + 负控） */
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
			PAPER_ID_SOURCE,
			sessionFileAddress,
			absoluteFileAddress,
			fileAddressFor,
			parseFileAddress,
			resolveWorkspacePath,
			isAbsoluteWorkspacePath,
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
			trackedCoreIds,
			RELATION_EDGE_TYPES,
			RELATION_EDGE_LABELS,
			RELATION_MODE_NOTE,
			RELATION_MODE_EMPTY,
			RELATION_FILTERS,
			isRelationEdgeType,
			relationEdgeLabel,
			relationEdgeStyle,
			relationEdgeTooltip,
			buildRelationGraph,
			relationModeBarModel,
			relationModeEnterPlan,
			relationModeExitPlan,
			computeLayout,
			fitTransform,
			graphWorldSize,
			graphViewBox,
			fitPositionsToBox,
			graphPointerTransform,
			GRAPH_WORLD_MARGIN,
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
			KbAcquireSection,
			kbAcquireResultModel,
			kbAcquireFailureModel,
			/* ：入库三按钮（POST /ingest-paper）与高度真实键。 */
			INGEST_MODES,
			ingestLabel,
			ingestButtons,
			ingestPayload,
			ingestSuccessText,
			ingestFailureText,
			kbStartSessionDraft,
			ingestSessionResultModel,
			IngestSessionNotice,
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
			/* 阶段 Q（Q-E1）：过滤后可见性剪枝 —— 度数 0 且非中心、非 pinned 的节点保持隐藏（不删数据） */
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
			/* B：7 条目视缺陷对应的纯逻辑（每个都有自检断言 + 负控） */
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
			/* R14-C（P1-a）：分级闸门（纯函数）—— 自检据它断言「focusCore 不再关闭分级」 */
			graphGradingModel,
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
			/* R14-E2：三值页面布局归一化（shell / full / scroll） */
			kbPageMode,
			resolveGraphHeight,
			heightFromDrag,
			encodeViewStatePins,
			decodeViewStatePins,
			centerOnPoint,
			historyPush,
			historyPop,
			/* 阶段 Q（Q-E2）：栈里只放「真正的上一个中心」；回退跳过与当前中心同 id 的项 */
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
			/* （阶段 A）：#2 空格=Enter / #5 双击=1 跳 / #11 邻居层级下拉 的纯逻辑（每个都有自检断言 + 负控） */
			SEARCH_SPACE_KEY,
			spaceKeyAction,
			/* 阶段 C1：搜索高亮语义（EXPLICIT_SEARCH_HIGHLIGHT）与「显示全部」的全量定义（FULL_VIEW_PLAN） */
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
			/* （阶段 A）#3：工具条「立即更新」的按钮态与结果摘要 */
			refreshButtonModel,
			refreshSummaryText,
			/* 阶段 Q（Q-G8）：作用域显式化 + 只读提案摘要（GET /proposals）的纯逻辑 */
			refreshScopeModel,
			refreshScopeText,
			refreshScopePrefix,
			refreshPayload,
			refreshNoticeText,
			/* R5-T6：自动刷新判定 / 错误形状 / 节点级反馈模型 */
			trackingAutoRefreshPlan,
			trackingRefreshModel,
			refreshErrorModel,
			/* R5-T7：上传入库 URL / 结果文本 / 队列模型 / PDF 行 existing-pdf 判定 */
			KB_UPLOAD_DEFAULT_DEST,
			KB_UPLOAD_ACCEPT,
			KB_NO_OA_CANDIDATE_TEXT,
			kbUploadUrl,
			kbUploadResultText,
			kbUploadFailureText,
			kbUploadQueuePatch,
			kbUploadQueueSummary,
			kbInboxPaperId,
			kbInboxIngestModel,
			isNoOaCandidateFailure,
			kbFocusUploadZone,
			/* R5-T10：Agentero 匹配 / 地址归一化 / 打开计划与四态模型 */
			KB_AGENTERO_ADDRESS_PREFIX,
			KB_AGENTERO_MATCH_PATH,
			KB_AGENTERO_NOT_FOUND_TEXT,
			kbAgenteroQuery,
			kbAgenteroMatchUrl,
			kbAgenteroOpenId,
			kbAgenteroNotFoundText,
			kbAgenteroAddress,
			kbAgenteroMatchModel,
			kbAgenteroOpenPlan,
			kbAgenteroDispatch,
			/* R15-A（审计定稿）：PDF 打开统一入口 —— 3 个纯函数 + 执行器 + 流程包装，自检直接跑不触网。 */
			KbPdfPicker,
			kbPdfTargets,
			kbPdfOpenModel,
			kbPdfOpenDispatch,
			kbPdfOpenFlow,
			kbPdfCaps,
			kbAgenteroCanOpen,
			kbOpenLocalPdf,
			kbPdfOpenNotice,
			kbOfficialSidebarSessionId,
			kbOfficialSidebarOpenAvailable,
			/* R20-C1：actions 槽位 rows 模型 / 组件 / id 常量 */
			KB_ACTION_SLOTS,
			KB_ACTIONS_ID,
			KB_ACTIONS_ORDER,
			kbSlotActionRows,
			KbPanellistActions,
			KbRightGuideActions,
			kbStandaloneData,
			kbFetchStandaloneStatus,
			proposalsQuery,
			proposalsRows,
			proposalsNote,
			PROPOSALS_LIMIT,
			PROPOSALS_LIMIT_MAX,
			PROPOSALS_TIMEOUT_MS,
			withTimeout,
			applyProposalPayload,
			proposalApplyResultModel,
			oaFailureModel,
			safeExternalUrl,
			OaFailureLinks,
			PROPOSALS_DIFF_MAX,
			VIEWS: Object.freeze({				Filters,
				IngestSessionNotice,
				OaFailureLinks,
				RelationsModeBar,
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
				TrackingRefreshFeedback,
				ConflictDialog,
				ToastBar,
				ServiceStatusSection,
				ModelRoutesSection,
				/* B 新增组件 */
				SplitHandle,
				HeightHandle,
				StatEntry,
				ShapeGlyph,
				JournalManager,
				GraphInfoPopover,
				InfoTable,
				RecordBodyEditor,
				/* 新增组件 */
				SettingsPane,
				/* 阶段 C2 新增组件：跟踪数量控件 + 公开渠道信息段 */
				TrackingLimitSection,
				RepresentativePapersSection,
				PublicChannelSection,
				/* 新增组件 */
				AuthorProfileBlocks,
				AuthorProfileSection,
				/* 阶段 R 新增组件：原生右栏详情 tab + PDF 右栏打开按钮 */
				ScholarGraphDetailPane,
				PdfSidebarButton,
				/* 阶段 C3 新增组件：手动添加作者 / 论文（单条 / 批量 / 文件导入 → 查重 → 加入图谱） */
				AddNodePane,
				/* R5-T7：入库管理上传区（选择/拖拽/逐文件结果） */
				KbInboxUploadSection,
				/* R5-T10：原文对照的 Agentero 匹配结果面板 */
				KbAgenteroPanel,
				KbCompareTab,
				/* C3-1：右栏 tab 的图标就是左侧栏入口那一份（测试要能按引用断言「同一份 SVG 源」） */
				ScholarGraphIcon,
				/* R8：外层入口「知识库」用摊开书本；图页签仍用 ScholarGraphIcon */
				KnowledgeBaseIcon
			}),
			WRITE_ACTOR,
			WRITE_BUCKETS: ROLE_BUCKET_KEYS,
			WRITE_ROLE_OPTIONS: ROLE_OPTIONS,
			roleRowsFromFm,
			roleLabel,
			ROLE_UNJUDGED_LABEL,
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
			/* #9 / 阶段 P：显示设置（view.json 的 #sgv:display 哨兵 → 画布）与设置悬浮窗 */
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
			edgeAlphaWithNodeWeights,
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
			/* 阶段 C2：单卡合并 / 跟踪数量 / 公开渠道信息（每个都有自检断言 + 负控） */
			nodeOverlayModel,
			TRACKING_LIMIT_MIN,
			TRACKING_LIMIT_MAX,
			TRACKING_LIMIT_DEFAULT,
			TRACKING_LIMIT_HINT,
			REPRESENTATIVE_PAPERS_MIN,
			REPRESENTATIVE_PAPERS_MAX,
			REPRESENTATIVE_PAPERS_DEFAULT,
			REPRESENTATIVE_PAPERS_HINT,
			DISPLAY_LIMITS_PATH,
			DISPLAY_LIMITS_RESTART_HINT,
			normalizeTrackingLimit,
			normalizeRepresentativePapers,
			displayLimitsVerdict,
			trackingLimitSaveVerdict,
			representativePapersSaveVerdict,
			useDisplayLimits,
			TrackingLimitSection,
			RepresentativePapersSection,
			publicChannelModel,
			PublicChannelSection,
			SettingsGearButton,
			SettingsDialog,
			/* 阶段 R：better-sidebar 原生右栏详情 tab + PDF 走右栏「文件」打开（自检直接调用） */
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
			ADD_HISTORY_KEY,
			ADD_HISTORY_LIMIT,
			normalizeAddHistoryEntry,
			readAddNodeHistory,
			writeAddNodeHistory,
			mergeAddNodeHistory,
			recordAddNodeHistory,
			formatAddHistoryAt,
			addHistoryJumpPlan,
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
