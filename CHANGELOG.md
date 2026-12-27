# Changelog

All notable changes to `dsh-knowledge-base-plugin` are documented in this file. The format follows semantic versioning; release notes are published on [GitHub Releases](https://github.com/Turroise/dsh-knowledge-base/releases).

> Historical note: 0.1.x releases started as an evolution of an earlier node-graph plugin and were later published under the current package name. Entries below describe the public feature set only; internal development round names and environment-specific measurements are intentionally omitted.

## 0.2.4 — 2026-12-27

### Added

- Public repository documentation (bilingual README, CHANGELOG), `LICENSE` (MIT), `THIRD_PARTY_NOTICES.md`, `ACKNOWLEDGMENTS.md`, `CONTRIBUTING.md`, `.gitignore` and a GitHub Release → npm Trusted Publishing workflow.

### Compatibility

- **DSH 0.4.0-rc.1 support**: top-level `engines.dsh` is now `^0.4.0-rc.1` (accepts 0.4.0-rc.1, 0.4.0 and 0.4.x; excludes 0.5.x), while `engines.node` stays `>=24.22.3`.
- Audited against DSH 0.4 removed APIs (`/client/directories`, `timer`, boolean `ctx.on` prepend, `newFilePreview`, `agentLoop`, `agentCarrier`): none are used. Client slots and `uiWorkspace.startSession` remain compatible.

### Fixed

- **`/kb-ingest-session` on DSH 0.4 workspace storage v3**: `Workspace.path` was removed upstream. The host now resolves the knowledge-base workspace with `workspaceRegistry.resolveByPath(KB_ROOT)` first, falls back to `list()` + `workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)`, keeps compatibility with the older `item.path`, and still returns `404 workspace_not_found` when nothing matches. The route remains draft-only (returns workspace/preset/prompt; never auto-sends or writes the knowledge base).

### Changed

- Package metadata and distribution moved to the public unscoped npm name `dsh-knowledge-base-plugin` with MIT license metadata (the package is still installed as a DSH profile bundle).

### Tests

- Offline session-route tests cover the DSH 0.4 workspace shapes (no `.path` + `defaultEnvironmentId` + `environments.mainDirectory`), `resolveByPath`, fallback and non-KB directory 404.

## 0.2.3 — 2026-12-15

### Added

- **Literature source local↔cloud alignment**: deterministic dedupe module (`lib/kb-sources/dedupe.mjs`, no LLM) with DOI normalization, title normalization, first-author/year matching and ambiguity handling; new `GET /kb-sources/compare` and `POST /kb-sources/duplicate-check`; `mendeley/push` and `zotero|mendeley/import` re-check duplicates before writing/downloading and record `duplicate_block` in the sync audit.
- **Sources UI**: "local only" queue with one-click push, per-row statuses (local present / cloud only / ambiguous), target folder tree for Mendeley writes, select-all controls, import path selection (default `00_inbox/pdf`) and a blocking duplicate banner.
- **Lifecycle workflow**: `needs_review` is displayed as "not advanced (AI draft)", separated from the human review signature. Human-reviewed entries can be explicitly advanced to `accepted` from the literature detail or via batch approve; `/kb lifecycle` shows counts and `/kb lifecycle accept [all|<path>] [--dry-run]` advances them. Every advance is backed up and audited; unreviewed entries are never advanced. `/kb accept all` still only signs and reminds about lifecycle.
- **DSH 0.3 adaptations**: local PDF opening prefers the official right-sidebar `openResource` with better-sidebar fallback; sidebar action rows (open knowledge base / open standalone); top-level `engines.dsh`.

### Fixed

- Opening the literature tab no longer sends `kb-entry?path=` with an empty path and gets a 400.
- Mendeley source status now exposes the non-secret top-level `writeEnabled` flag so the real write switch is readable.
- Importing when all cloud entries are blocked no longer crashes on missing result counts; the UI shows the blocked/ambiguous summary.

### Boundaries

- Zotero remains read-only; Mendeley writes are additive only and gated by `writeEnabled=true`, with no delete or PDF upload; EndNote is RIS/XML file import/export only; cloud comparison is capped at about 1000 items with a `truncated` flag.
- No real cloud libraries were written during tests; real Mendeley write-back requires the user to enable it explicitly.

## 0.2.2 — 2026-12-15

### Added

- **Portable backend** `lib/server.mjs`: exports `createPortableKbBackend`, `createPortableKbHandler` and `startPortableKbServer` plus a CLI for other harnesses; supports config injection, `/healthz`, CORS/Origin allowlist and an optional Bearer token. `/kb-ingest-session` explicitly returns `503 ingest_session_unavailable` because it depends on DSH sessions. Host routes declare `auth: "required"`.
- **Nested literature sources**: recursive Zotero collections and Mendeley folders (parent ids, depth, path, tree), recursive item/document queries, preview context, subfolder import, and independent tree/preview scrolling with auto-sync retries.
- **Source text line jumps**: `[Lxxxx]` tokens in both rendered and source views jump to and highlight the matching line/sentence/paragraph; missing mappings degrade explicitly.
- **Sorting**: review queue and literature library share a sort control (title, first author, corresponding author, ingest time, ascending/descending); the literature library pins tracked papers and highlights the toggle.
- **Graph view state persistence**: `scholar_graph/state/view.json` whitelist extended with `viewMode`, `positions`, `visibleNodeIds` and `pan`; full-view mode, node positions, pan/zoom, hop and height survive tab switches, refreshes and host restarts.

### Fixed

- Sorting can be cancelled by clicking the active sort item again or "clear sort"; the menu closes on outside click/Escape without closing on inside clicks.
- Source tree expand/collapse triangles enlarged to 24×24 at 14px; hierarchy guide lines are drawn left of checkboxes for depth ≥ 1.
- Graph drag/height edge cases: view-mode switching clears hop state, inactive state no longer writes hop, positions are seeded fully, and pan/zoom have first-frame protection.
- Review queue padding and unified search input backgrounds across DSH (theme token) and standalone app.

## 0.2.1 — 2026-11-12

### Added

- **Built-in UI refresh**: the DSH UI now follows DSH theme tokens only; `pageMode` setting with `full` (default, fills the DSH content area) and `shell` (keeps the previous max-height clipping).
- Six tab icons redrawn at 16×16 with 1.25px strokes; overview dashboard with stat cards and recent verdicts; wider literature/inbox tables; list titles prefer the paper title.
- Compare selection persistence across reloads; graph page hides top stats/path in full-height mode so the canvas uses the remaining height.

### Fixed

- Full-height split layout fills the remaining height instead of a fixed max-height; tab active styling uses the DSH interactive token; settings gear, standalone link and title share one row.

## 0.2.0 — 2026-11-12

### Added

- **Standalone local app**: loopback-only HTTP listener on `127.0.0.1` (default port 3099, falls back across 3099–3108) serving `standalone/` and reusing the same `/api/scholar-graph` handler; CSP and `no-store` headers; path-traversal rejection; closes on plugin dispose. `KB_STANDALONE=0` disables it, `KB_STANDALONE_PORT` changes the start port.
- Standalone pages: overview, review queue, literature library, source comparison, inbox, doctor and tracked graph (Canvas force layout, tracked subgraph by default); full-width tables with drawers.
- The DSH title row shows a "standalone" link only when the host reports the listener running; `GET /kb-standalone` returns status/port/URL.

### Fixed

- Overview card orphan row removed (validate status moved into the footer); settings overlay no longer leaves a tall empty box; standalone graph payload parsing, literature review column, search placeholder, inbox column overlap, Markdown table first-column wrapping and graph label collisions fixed.

## 0.1.2 — 2026-11-10

### Added

- **Title cleanup and title-based PDF matching**: paper titles are cleaned of residual HTML/line breaks at ingest; inbox and graph ingest match a PDF by exact same-name first, then by a unique normalized paper-title match; ambiguity returns `409 ambiguous_pdf`.
- **WebUI upload**: raw-body `POST /kb-upload` writes uploaded files into `00_inbox` by extension (PDF, SI images, Markdown/text, BibTeX/RIS), with basename sanitization, a 200 MB stream cap, atomic write and `-2..-999` duplicate-name suffixing; the response includes `correctedFrom`.
- **Session-based ingest draft**: `POST /kb-ingest-session` validates the knowledge-base workspace and preset, returns a draft prompt/workspace/preset and lets the client open an editable session draft without sending it automatically.
- **Paper refresh with author building**: paper refresh now resolves authors and detects author roles (first/co-first/middle/last/corresponding/co-corresponding) from OpenAlex, with Crossref fallback and publisher-footer unique mapping; human-assigned roles are never overwritten.
- **Tracking sync**: enabling tracking writes both state and record, expands recent and representative papers (representative count 1–5, default 2), and can adopt identity/metadata proposals into records; author profiles add affiliation history and frequent collaborators.
- **Paper relation mode** in the graph: dedicated canvas mode for paper–paper whitelist relations (`SHARES_TOPIC_WITH`, `VERSION_OF`); supports/contradicts are never fabricated.
- **Agentero match**: `GET /kb-agentero-match` matches DOI/title to an Agentero paper id; compare view opens the official right sidebar first and falls back to better-sidebar with an explicit message when neither is available.
- **OA failure guidance**: failed OA acquisition returns external landing links and a manual-upload hint; the UI rewrites the message and focuses the upload area.

### Fixed

- Residual HTML/newlines in paper titles.
- Paper-level "refresh" always failing; refresh scopes are split into author and paper paths.
- Tracking did not refresh after enabling it; manual refresh now defaults to real writes (`dryRun:false`), handles `429 refresh_in_flight`, and keeps errors readable.
- Right-sidebar entry title/icon, missing `uiWorkspace` inject, node search by id, and authors missing after paper refresh.

## 0.1.1 — 2026-11-09

### Added

- **Shell & entries**: settings gear in the title row plus an inline settings card in the plugin detail page; toggles for sidebar/topbar/rightbar entries, composer visibility and new-badge day tiers (3/5/7/14/30, default 7); diagnostics moved from a tab into the settings page (six tabs at that time).
- **Overview & review**: recent verdicts with Chinese badges; review queue two-line rows, all/pending/decided sub-tabs, full-field search (title, citekey, file name, reason, path) and cross-tab selection.
- **Literature & compare**: dual-axis display of lifecycle `status` and human review signature; citekey format help and copy; compare view full catalog, search, persisted selection and missing-match message.
- **Inbox**: in-app explanation for ledger-missing rows with expected ledger path and copy action.
- **Graph**: add nodes from DOI/ORCID/Scholar profile/URL forms (offline DOI parsing, citation-meta fallback, explicit `supported: false`), node metadata (`firstSeen`, `createdAt`, `roles`), graph sync after add, tier I color from the theme token ("theme accent"), fade-to-zero mode, `New!` badges, split panes with persisted size per tab.
- **Split panes** for overview/inbox/review/literature/compare with drag-resize and stacked layout under 900px.

### Fixed

- Review row overlap; edge transparency follows the minimum node alpha; settings overlay overflow (portal + internal scrolling); add-node history (latest first, deduplicated, cap 100); settings gear right alignment; review queue default sub-tab; compare selection restore; graph canvas world size and viewBox following the container; layout fit to 64px padding.

## 0.1.0 — 2026-10-28

### Added

- First release of the knowledge-base plugin, evolved in place from the earlier node-graph plugin:
  - 7 tabs: overview, review, literature, compare, inbox, diagnostics and tracked graph.
  - Host endpoints for the knowledge-base tabs with **three write actions only**: review verdict, settings write and index rebuild.
  - Entries: sidebar row, top conversation view, plugin settings card; the node graph became the "tracked graph" tab.

### Changed

- Package identity moved to the knowledge-base plugin; the tracked graph kept its existing backend route prefix (`/api/scholar-graph`) to avoid duplicating the data model.
