[简体中文](README.md) | [English](README.en.md)

# dsh-knowledge-base-plugin (Knowledge Base plugin)

Local research knowledge-base browsing, review, literature management and a tracked-node graph UI for DeepSeek Harness (DSH 0.3.0-rc.2+). It ships as a DSH plugin bundle: host routes (`/api/scholar-graph`), a browser client, an independent loopback-only web app, and an optional portable JSON backend.

> **Current release: v0.2.3** (2026-12-15). Release notes live in [GitHub Releases](https://github.com/Turroise/dsh-knowledge-base/releases); [CHANGELOG.md](CHANGELOG.md) in this repository is the public archive.

## At a Glance

| Item | Value |
| --- | --- |
| DSH baseline | **0.3.0-rc.2+** (`engines.dsh: >=0.3.0-rc.2 <0.4.0-0`, accepts 0.3.0-rc.2 and 0.3.x); no official package is replaced or patched |
| Intrusion level | Installed as a regular DSH plugin bundle into one profile: adds host routes (`auth: "required"`), client UI, an independent loopback app and a portable backend; does not modify the global DSH install |
| Isolated trial | `DSH_HOME=/tmp/dsh-kb-trial dsh web --dump-config >/dev/null && DSH_HOME=/tmp/dsh-kb-trial dsh plugin --profile web add dsh-knowledge-base-plugin` (does not touch the real `~/.dsh`) |
| Reversibility | Uninstall: `dsh plugin --profile web remove dsh-knowledge-base-plugin`; or disable it on the Plugins page. Your knowledge base and `$DSH_HOME/storages/knowledge-base/` are kept; refresh the browser page to see the entry disappear |

## Before / After

| Dimension | Before (native DSH) | After (this plugin) |
| --- | --- | --- |
| Knowledge-base entry | Browse the knowledge-base directory and run scripts from a terminal/editor | One entry from the sidebar, top tab, plugin settings and the standalone app, split across 7 tabs |
| Review flow | Open the review queue and source by hand, then run scripts to decide | Review queue + source comparison + three-way verdict; verdicts are written through the existing script (CAS + lock + audit) |
| Literature & sources | Manually organize PDFs and reference folders | Literature library, inbox management, Zotero (read-only) / Mendeley (optional write) / EndNote (RIS/XML files) connectors |
| Research graph | No built-in visualization | Tracked-node graph: author–paper–institution relations, tier filters, journal highlighting, paper relation mode; hand-written React/SVG (DSH) and Canvas (standalone) |
| OFF / uninstall | Knowledge-base files and scripts stay as they are | Removing the bundle restores native DSH; knowledge-base content, settings and credential files remain and are not deleted automatically |

## Capabilities & Boundaries

**Capabilities**

7 tabs (the default tab, order and enabled set are configurable in Settings):

| Tab | What it does | Data source |
| --- | --- | --- |
| Overview `overview` | Scale, review backlog, validate/doctor summaries, rebuild-index entry | `kb-overview`, `kb-validate`, `kb-doctor` |
| Inbox `inbox` | Ingest ledger, pending candidates, drag/drop multi-file upload, local PDF-to-title matching | `kb-inbox`, `kb-upload`, `kb-ingest-session` |
| Review `review` | Review queue (all / pending / decided), entry body, three-way verdict with rationale | `kb-review-queue`, `kb-review-item`, `kb-verdict` |
| Literature `literature` | Papers, summary/card/note sections, dual review & lifecycle axes, sorting and pinning | `kb-literature`, `kb-entry` |
| Sources `sources` | Zotero / Mendeley / EndNote browse and preview, local↔cloud alignment, duplicate blocking | `/kb-sources/*` |
| Compare `compare` | Entry on the left (summary/card/deep-read/note), source on the right (text/pdf/SI) with line jumps | `kb-entry`, `kb-source` |
| Tracked graph `graph` | Author–paper–institution graph, tier filters, journal highlight, paper relations, add nodes, ingest draft | `/graph` and other read routes plus explicit write routes |

- **Conservative writes**: Knowledge-base tabs only write through review verdicts (`POST kb-verdict` → `scripts/accept_review.py`), explicit lifecycle advancement (`POST kb-lifecycle-advance` → `scripts/advance_lifecycle.py`), settings persistence (`POST kb-settings` → atomic `config.json` write) and index rebuild (`POST kb-rebuild-index` → `scripts/build_index.py`). Graph-side tracking, view state, add-node, upload and proposal adoption also land in host scripts or `00_inbox/` only on explicit clicks; everything else is read-only.
- **Literature source connectors**: Zotero is read-only (Web API key); Mendeley write-back is gated by `writeEnabled` (explicitly enabled, additive only, no delete); EndNote supports RIS/XML file import/export only. Imports go to the preview queue and optional `00_inbox/pdf`; formal ingestion still goes through `/kb`. Credentials live only in the host `sources.json` (0600), never returned to the client or written to logs.
- **Standalone local app**: On host startup, serves an independent SPA at `127.0.0.1:3099` (falls back within `3099–3108` when busy) using the same `/api/scholar-graph` handler and no second data model; disable with `KB_STANDALONE=0`.
- **Portable backend**: `lib/server.mjs` (exports `startPortableKbServer` and ships a CLI) lets other harnesses use the same JSON routes; binds `127.0.0.1` by default, supports a CORS allowlist and an optional Bearer token; `/kb-ingest-session`, which depends on DSH sessions, explicitly returns `503 ingest_session_unavailable` in portable mode.

**Boundaries and scope**

- Focused on reducing the cost of browsing, reviewing and organizing a local knowledge base; **does not claim** improvements in research output, completion rate or cost savings.
- The plugin does not bundle your knowledge-base content, scripts (`scripts/*.py`, `scholar_graph/scripts/*.py`) or model keys. The directory pointed to by `KB_ROOT` must provide the expected layout and scripts; otherwise the related actions return readable errors.
- The plugin itself does not call paid models; PDF body text never enters a model context initiated by this plugin. Whether and how text is extracted or read is decided by your existing knowledge-base workflow and DSH session.
- Does not change the knowledge-base Markdown contract or script semantics; every write goes through existing scripts or explicit atomic writes with audit semantics.
- Unverified items are listed under "Known Limits & Unverified" below; offline checks are not real-machine acceptance.

## Quick Start

Requirements: **DSH 0.3.0-rc.2+** (`>=0.3.0-rc.2 <0.4.0-0`), **Node.js ≥ 24.22.3**; optional **Python 3** (`python3` or `KB_PYTHON`/`SG_PYTHON`, for knowledge-base validate/verdict/rebuild, the portable backend and doctor); optional Agentero (paper/PDF reading) and scansci-pdf (OA acquisition).

### 1. Try it in isolation first

```bash
export DSH_HOME=/tmp/dsh-kb-trial
dsh web --dump-config >/dev/null        # initialize the shipped web profile in the temporary DSH_HOME
dsh plugin --profile web add dsh-knowledge-base-plugin
dsh web
```

Expected: the installed bundle appears in the temporary home; your real `~/.dsh` and knowledge-base directory are untouched. Delete `/tmp/dsh-kb-trial` to clean up.

### 2. Real installation

> [!IMPORTANT]
> Installation writes to the selected DSH profile (`package.json`, `pnpm-lock.yaml`, `node_modules/`) and makes the host load this bundle's patch layer, which may trigger hot reload. Back up `$DSH_HOME/profiles/<profile>/` first and confirm no task/turn is running before installing; restarting `dsh web` is done by you. The installer does not rewrite the global DSH installation.

```bash
# Let the plugin find your knowledge base (or put this in $DSH_HOME/.env)
export KB_ROOT=/path/to/knowledge-base
dsh plugin --profile web add dsh-knowledge-base-plugin
dsh web
```

Expected: after restarting/refreshing DSH, "知识库" appears in the sidebar and top tab bar, and `dsh-knowledge-base-plugin` is visible and enabled on the Plugins page. The browser half loads when a page starts, so client changes need a page refresh; host route changes need a `dsh web` restart or re-enabling the bundle. See "How it works & compatibility matrix" for environment variables, state paths and directory layout.

### 3. Daily use and defaults

1. Open the panel from the sidebar "知识库" or the top tab; check validate/doctor status on Overview and handle pending items in Review.
2. Use Literature and Compare together for review; upload new PDFs in Inbox and start a draft session on demand (`POST kb-ingest-session` only creates a draft and never sends it automatically).
3. Configure Zotero/Mendeley/EndNote in Sources; explicitly enable `writeEnabled` in Settings before writing back to Mendeley.
4. Open Settings from the gear button: entries, tabs, display, page layout and doctor; settings are stored in `$DSH_HOME/storages/knowledge-base/config.json`.

| Component / entry | Default | Scope | OFF / exception behavior |
| --- | --- | --- | --- |
| Sidebar "Knowledge Base" | On | Current DSH page | Set `entries.sidebar=false` to hide |
| Top tab "Knowledge Base" | On | Conversation top tab bar | Set `entries.topbar=false` to hide |
| Right sidebar "Knowledge Base" | Off | Session right sidebar | Set `entries.rightbar=true` to enable; silently absent when the right-sidebar service is missing |
| Standalone local app | On (`127.0.0.1:3099`) | Local loopback | `KB_STANDALONE=0` disables it; `KB_STANDALONE_PORT` changes the start port; falls back up to 10 ports when busy |
| Default & enabled tabs | `overview`; all 7 on | Knowledge-base panel | Settings `defaultTab` / `enabledTabs`; disabling only affects UI enumeration, never deletes data |
| Page layout | `full` | Knowledge-base panel | Can switch to `shell` (keeps `max-height` clipping); stored in `config.json` |
| New! badge | 7 days | Graph view | Setting `newBadgeDays` (3/5/7/14/30 days) |

## Rollback / Uninstall

> [!WARNING]
> Uninstalling does not delete your knowledge-base directory, `$DSH_HOME/storages/knowledge-base/` (settings and source credentials) or graph state/audit files. To remove those too, back them up and delete them manually. Do not "uninstall" by deleting the source directory.

```bash
# Uninstall (removes dependency and bundle layer)
dsh plugin --profile web remove dsh-knowledge-base-plugin
# Disable only (keep the installation): disable the bundle on the DSH Plugins page
```

Verify: after refreshing the DSH page, the "知识库" entries in the sidebar/top bar are gone; `127.0.0.1:3099` is no longer listening; knowledge-base files are unchanged. To restore an older version, reinstall that version and restart/refresh.

## <details><summary>How it works & compatibility matrix</summary>

### Architecture

- `cordis.patch.yml`: the DSH bundle manifest's patch layer, inserting the `ui-knowledge-base` plugin row.
- `lib/index.js`: host plugin (`inject: ["webServer", "workspaceRegistry"]`) registering `/api/scholar-graph/*` (`auth: "required"`), graph/tracking/upload/session-draft routes, and mounting the standalone app and portable backend.
- `lib/kb-api.mjs`: read/limited-write routes for the knowledge-base tabs (overview, review, literature, inbox, validate, doctor, config, etc.).
- `lib/kb-sources/*`: Zotero / Mendeley / EndNote connectors, deterministic dedupe (`dedupe.mjs`), local↔cloud comparison and preview queue.
- `lib/client.js`: single-file browser client (DSH `dsh.client` exposing `./client`), registering the sidebar, top tab, main panel, plugin settings card and optional right-sidebar tab, and containing the 7 tabs.
- `lib/standalone-server.mjs` + `standalone/`: independent loopback SPA (overview/review/literature/compare/inbox/doctor/tracked graph) reusing the same API handler.
- `lib/server.mjs`: portable backend exporting `startPortableKbServer` etc., runnable as a standalone CLI and not loading DSH session contracts.

**Environment variables and state directories**

| Variable | Purpose |
| --- | --- |
| `KB_ROOT` / `SG_KB_ROOT` | Knowledge-base root directory (e.g. `/path/to/knowledge-base`, absolute path); `KB_ROOT` wins, defaults to `~/knowledge-base` |
| `KB_STATE_DIR` | State-directory override (default `$DSH_HOME/storages/knowledge-base`); where `config.json` lives |
| `KB_SOURCES_DIR` | Source-credential directory override (default same as `KB_STATE_DIR`); where `sources.json` lives |
| `KB_PYTHON` / `SG_PYTHON` | Python 3 interpreter (`KB_PYTHON` wins; defaults to `python3`) for knowledge-base scripts and the portable backend |
| `SG_LOCAL_ROOTS` | Colon-separated absolute roots the host may open local files from |
| `SG_AGENTERO_VAULT` | Optional Agentero vault root for "open in Agentero" matching |
| `KB_SCANSCI_BIN` | Optional `scansci-pdf` executable path for OA acquisition |
| `KB_STANDALONE` | Set to `0` to disable the standalone local app |
| `KB_STANDALONE_PORT` | Start port of the standalone local app (default `3099`) |

No state is written into the repository: settings live in `$DSH_HOME/storages/knowledge-base/config.json`; source credentials in `$DSH_HOME/storages/knowledge-base/sources.json` (mode 0600, host-only); graph view and tracking state in the knowledge base's `scholar_graph/state/` (e.g. `view.json`, `tracking.json`). `$DSH_HOME` defaults to `~/.dsh`.

**Knowledge-base directory conventions (generic layout)**

```text
/path/to/knowledge-base/
├── config/            # schema.yaml, controlled vocabularies, journals_highlight.md
├── _templates/        # entry templates
├── _meta/             # review_queue/, ingest_ledger.jsonl, lifecycle audits
├── 00_inbox/          # pending PDF / SI / text / web pages; uploads land here
├── 10_literature/     # summaries / cards / notes / pdf / text / bib / meta
├── 20_concepts/  30_methods/  40_workflows/  50_discussions/  60_user/  70_references/  80_archive/
├── scripts/           # validate, verdict, ingest, lifecycle and other KB scripts
└── scholar_graph/     # records/, data/graph.json, state/view.json, scripts/
```

The plugin only reads files in this directory and invokes its scripts; absolute paths outside it are refused by default (`SG_LOCAL_ROOTS` only allows explicitly listed local file roots).

**Write operations and security boundaries**

- Built-in DSH routes: `webServer.register` explicitly declares `auth: "required"`, so requests need the DSH login same-origin Cookie; requests without it return 401. Never change any knowledge-base route to `anonymous`.
- Standalone app: binds `127.0.0.1` only and has **no token and no authentication**, equivalent to same-user local access; do not SSH reverse-proxy or expose it publicly.
- Portable backend: listens on `127.0.0.1` by default; non-loopback requires explicitly passing `host` plus `allowNonLoopback: true` (CLI `--allow-non-loopback`). Browser `Origin` is limited to same-origin or the `corsOrigins`/`--cors-origin` allowlist, otherwise 403; with `apiToken`/`--token-file` set, every route except `/healthz` and `OPTIONS` preflight requires `Authorization: Bearer <token>` or `X-KB-Token`.
- Uploads: only the basename is kept, files go to `00_inbox/pdf|SI|manual_txt_and_md|...` by extension, streamed writes are capped at 200 MB, duplicate names get `-2..-999`; uploaded content is never executed.
- Credentials: Mendeley OAuth token/refresh and Zotero keys live only in the host `sources.json` (0600); API responses are redacted; the client never talks to third parties directly and never holds credentials.
- Knowledge-base writes go through existing scripts or explicit atomic writes with backup/audit semantics (see "Capabilities & Boundaries").

### Compatibility matrix

| Item | Support / verification status |
| --- | --- |
| DSH | **0.3.0-rc.2+** (`>=0.3.0-rc.2 <0.4.0-0`, accepts 0.3.0-rc.2 and 0.3.x); no official package replaced/patched; 0.4.x and earlier do not satisfy `engines.dsh` |
| Runtime | Node.js ≥ 24.22.3; optional Python 3 (knowledge-base scripts/portable backend) |
| Optional integrations | Agentero (`SG_AGENTERO_VAULT`), scansci-pdf (`KB_SCANSCI_BIN`), better-sidebar / official right-sidebar services (degrade silently when missing) |
| Install modes | `dsh plugin --profile <name> add dsh-knowledge-base-plugin`; isolated trial via a temporary `DSH_HOME` |
| Unsupported / unverified | DSH 0.3.x / 0.5.x; public/reverse-proxy exposure of the standalone app; real Mendeley write-back only after you explicitly enable `writeEnabled` and confirm |

### Build & release (optional)

No build step: `lib/`, `standalone/` and `cordis.patch.yml` ship as-is. Release flow: bump the `package.json` version and commit → tag `vX.Y.Z` → create and publish a GitHub Release; `.github/workflows/publish-npm.yml` verifies the tag matches `package.json`, then publishes through npm Trusted Publishing (OIDC) (pre-release versions use `--tag next`; an already-published version is skipped; no `NPM_TOKEN`). One-time setup: bind a Trusted Publisher in the npm package settings (owner `Turroise`, repo `dsh-knowledge-base`, workflow filename `publish-npm.yml`, environment blank).

**Offline tests**

```bash
cd dsh-knowledge-base
node --check lib/client.js && node --check lib/index.js && node --check lib/kb-api.mjs && node --check lib/server.mjs
node test/render_selfcheck.mjs
node test/kb_shell_selfcheck.mjs
node test/test_host_r2_contracts.mjs
node test/test_b4_host_routes.mjs
node test/test_standalone_server.mjs
node test/test_standalone_ui.mjs
node test/test_portable_backend.mjs
node test/test_kb_sources_dedupe.mjs
node test/test_kb_sync.mjs
```

Tests use in-repo `test/fixtures/`, `test/golden/`, or temporary directories under `/tmp` and port 0; they **do not use the network, do not read your real knowledge base, and do not write `$DSH_HOME`**. `test/test_client_address_mirror.mjs` additionally requires a local DSH install to compare against `@deepseek-ai/dsh-util-workspace-path`. The remaining `test/test_*.mjs` files run offline the same way.

</details>

## Known Limits & Unverified

### Known limits

- The standalone app listens on loopback only and has no authentication; do not open it on a shared host or reverse-proxy it.
- Literature source limits: Zotero is read-only; Mendeley write-back requires `writeEnabled=true` and is additive only (no delete, no PDF upload), with default callback `http://127.0.0.1:3099/oauth/mendeley/callback`; EndNote has no cloud API (RIS/XML files only); cloud comparison is capped at about 1000 items and marks `truncated`.
- OA auto-acquisition depends on publisher openness and site policies; on failure the UI points to manual PDF upload or `scansci-pdf`. This plugin does not bypass access controls.
- `/kb-ingest-session` only creates a draft session and prompt; it never sends or runs ingestion for you. Without a host `workspaceRegistry` it returns a readable error.
- Knowledge-base scripts are not bundled; missing `scripts/` or `scholar_graph/scripts/` makes the related routes return readable errors.
- The standalone app and the DSH built-in tabs are implemented separately; large-graph rendering performance depends on node/edge scale.

### Unverified items (offline / shadow / core coverage only; not product failures)

- Public npm install and first start on DSH 0.3.x: covered by offline/contract tests; installing from the npm registry and accepting on a real DSH was not executed before this release (NOT_RUN).
- Browser visuals and drag interactions: covered by static/stub assertions (`render_selfcheck`, `kb_shell_selfcheck`, `test_standalone_ui`); this repository's CI does not perform pixel-level real-browser acceptance (NOT_RUN).
- Real Zotero / Mendeley / EndNote credential integration: covered by offline stubs and fixtures; requires your own credentials to verify (NOT_RUN).
- Real Agentero / scansci-pdf integration: degrades automatically when the service is absent; end-to-end integration is not part of the offline tests (NOT_RUN).

### Permissions & security boundaries

- Install/uninstall writes to the selected DSH profile; restarting `dsh web` and editing `$DSH_HOME` configuration are up to you.
- The public repository contains no local paths, credentials, session IDs or real knowledge-base data; tests and examples use synthetic data.
- Sensitive-content scanning is run on the staged tree before release; history is not rewritten without explicit maintainer authorization.

## License & acknowledgments

- This project is licensed under the [MIT License](LICENSE).
- It includes small portions adapted from DeepSeek Harness official MIT packages (the settings gear icon artwork from `@deepseek-ai/dsh-client-ui-primitives`, and a mirror of `@deepseek-ai/dsh-util-workspace-path` address helpers); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for copyright and permission notices.
- Thanks to the open-source projects and plugins consulted during research and interaction design — see [ACKNOWLEDGMENTS.md](ACKNOWLEDGMENTS.md) (ideas/API references only; no code copied).
- Contribution rules (MIT, DCO sign-off, third-party code registration) are in [CONTRIBUTING.md](CONTRIBUTING.md).
- The node-graph view is implemented from scratch with React + SVG + a custom force layout (Canvas in the standalone app); it does **not** depend on or bundle Sigma.js, Cytoscape.js, ECharts or React Flow.
