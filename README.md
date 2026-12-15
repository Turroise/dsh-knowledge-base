[简体中文](README.md) | [English](README.en.md)

# dsh-knowledge-base-plugin（知识库插件）

为 DeepSeek Harness（DSH 0.3.0-rc.2+）提供本地科研知识库的浏览、复核、文献管理与追踪节点图界面。它以 DSH 插件 bundle 形式交付：宿主路由（`/api/scholar-graph`）、浏览器客户端、独立的 loopback 本地版，以及可选的可移植 JSON 后端。

> **当前发布版本：v0.2.3**（2026-12-15）。各版本说明见 [GitHub Releases](https://github.com/Turroise/dsh-knowledge-base/releases)；仓库内 [CHANGELOG.md](CHANGELOG.md) 为公开归档。

## 速览

| 项目 | 值 |
| --- | --- |
| DSH 基线 | **0.3.0-rc.2+**（`engines.dsh: >=0.3.0-rc.2 <0.4.0-0`，接受 0.3.0-rc.2 及 0.3.x）；不替换、不补丁任何官方包 |
| 侵入级别 | 以普通 DSH 插件 bundle 安装到单个 profile：新增宿主路由（`auth: "required"`）、客户端 UI、独立 loopback 本地版与可移植后端；不修改全局 DSH 安装 |
| 隔离试用 | `DSH_HOME=/tmp/dsh-kb-trial dsh web --dump-config >/dev/null && DSH_HOME=/tmp/dsh-kb-trial dsh plugin --profile web add dsh-knowledge-base-plugin`（不触碰真实 `~/.dsh`） |
| 可逆性 | 卸载：`dsh plugin --profile web remove dsh-knowledge-base-plugin`；或先在「插件」页禁用。不会删除知识库目录与 `$DSH_HOME/storages/knowledge-base/`；刷新浏览器页面即可见入口消失 |

## Before / After

| 维度 | Before（原生 DSH） | After（本插件） |
| --- | --- | --- |
| 知识库入口 | 在终端/编辑器里翻阅知识库目录与脚本 | 左侧栏、顶部页签、插件设置与独立本地版统一进入，7 个页签分工 |
| 复核流程 | 手工打开复核队列与原文，运行脚本裁决 | 审阅队列 + 原文对照 + 三选裁决；裁决经既有脚本（CAS + 锁 + 审计）落盘 |
| 文献与来源 | 手工整理 PDF 与参考文献目录 | 文献库、入库管理、Zotero（只读）/ Mendeley（可选写）/ EndNote（RIS/XML 文件）连接器 |
| 研究图谱 | 无内置可视化 | 追踪节点图：作者—论文—机构关系、分级过滤、期刊高亮、论文关系模式；自写 React/SVG（DSH 内）与 Canvas（独立版） |
| 关闭 / 卸载后 | 知识库文件与脚本保持原样 | 移除 bundle 后恢复原生 DSH；知识库内容、设置与凭据文件保留，不自动删除 |

## 核心能力与边界

**能力**

7 个页签（可在设置中调整默认页签、顺序与启用开关）：

| 页签 | 能做什么 | 数据来源 |
| --- | --- | --- |
| 概览 `overview` | 规模、复核欠账、校验/体检摘要、重建索引入口 | `kb-overview`、`kb-validate`、`kb-doctor` |
| 入库管理 `inbox` | 入库台账、未入库候选、拖拽/多选上传、本地 PDF 与标题匹配 | `kb-inbox`、`kb-upload`、`kb-ingest-session` |
| 审阅队列 `review` | 复核队列（全部/待裁决/已裁决）、条目全文、三选裁决与推理备注 | `kb-review-queue`、`kb-review-item`、`kb-verdict` |
| 文献库 `literature` | 论文、摘要/卡片/笔记分节、复核与生命周期双轴、排序与置顶 | `kb-literature`、`kb-entry` |
| 文献源 `sources` | Zotero / Mendeley / EndNote 浏览、预览、本地↔云端对齐与去重拦截 | `/kb-sources/*` |
| 原文对照 `compare` | 左栏条目（summary/卡片/深读/笔记），右栏原文（text/pdf/SI）与行号跳转 | `kb-entry`、`kb-source` |
| 追踪节点图 `graph` | 作者—论文—机构图、分级过滤、期刊高亮、论文关系、添加节点、入库草稿 | `/graph` 等只读路由与显式写路由 |

- **写操作保守**：知识库页的写动作只有复核裁决（`POST kb-verdict` → `scripts/accept_review.py`）、生命周期显式推进（`POST kb-lifecycle-advance` → `scripts/advance_lifecycle.py`）、设置写盘（`POST kb-settings` → `config.json` 原子写）与重建索引（`POST kb-rebuild-index` → `scripts/build_index.py`）。节点图侧的追踪、视图状态、添加节点、上传与采纳提案也只在显式点击时落到宿主脚本或 `00_inbox/`；其余为只读。
- **文献源连接器**：Zotero 只读（Web API key）；Mendeley 写回由 `writeEnabled` 门控（显式开启后才允许写，且只做加法、不做删除）；EndNote 仅 RIS/XML 文件导入导出。导入只进入预览队列与可选 `00_inbox/pdf`，正式入库仍走 `/kb` 流程。凭据仅存宿主 `sources.json`（0600），不返回客户端、不进日志。
- **独立本地版**：宿主启动时在 `127.0.0.1:3099`（被占用时回退到 `3099–3108`）提供独立 SPA，复用同一 `/api/scholar-graph` handler，无第二套数据模型；`KB_STANDALONE=0` 关闭。
- **可移植后端**：`lib/server.mjs`（导出 `startPortableKbServer`，带 CLI）可供其他 harness 通过同一 JSON 路由接入；默认监听 `127.0.0.1`，支持 CORS 白名单与可选 Bearer token；依赖 DSH 会话的 `/kb-ingest-session` 在可移植模式下明确返回 `503 ingest_session_unavailable`。

**边界与范围声明**

- 聚焦于降低本地知识库的浏览、复核与整理成本；**不声明**提升科研产出、完成率或节省费用。
- 本插件不携带知识库内容、知识库脚本（`scripts/*.py`、`scholar_graph/scripts/*.py`）或模型密钥；`KB_ROOT` 指向的知识库需具备对应目录与脚本，否则相关操作返回可读错误。
- 插件本身不调用付费模型；PDF 正文不进入插件发起的模型上下文。是否以及如何抽取/阅读由你现有的知识库流程与 DSH 会话决定。
- 不改变知识库 Markdown 契约与脚本语义；所有写入走既有脚本或显式原子写，并保留审计。
- 未真机项见下方「已知限制与未真机项」；离线测试不等同于真机验收。

## 快速开始

前置：**DSH 0.3.0-rc.2+**（`>=0.3.0-rc.2 <0.4.0-0`）、**Node.js ≥ 24.22.3**；可选 **Python 3**（`python3` 或 `KB_PYTHON`/`SG_PYTHON`，用于知识库校验/裁决/重建索引、可移植后端与体检）；可选 Agentero（阅读论文/PDF）与 scansci-pdf（OA 获取）。

### 1. 先在隔离环境试用

```bash
export DSH_HOME=/tmp/dsh-kb-trial
dsh web --dump-config >/dev/null        # 在临时 DSH_HOME 初始化随附 web profile
dsh plugin --profile web add dsh-knowledge-base-plugin
dsh web
```

预期：临时主目录中出现已安装的 bundle；真实 `~/.dsh` 与你的知识库目录不被触碰。清理时删除 `/tmp/dsh-kb-trial` 即可。

### 2. 真实安装

> [!IMPORTANT]
> 安装会写入所选 DSH profile（`package.json`、`pnpm-lock.yaml`、`node_modules/`）并让宿主加载本 bundle 的 patch 层，可能触发热重载。请先备份 `$DSH_HOME/profiles/<profile>/`，确认没有正在运行的任务/回合后再安装；`dsh web` 的重启由你自行执行。安装器不会改写全局 DSH 安装。

```bash
# 使插件找到你的知识库（也可写在 $DSH_HOME/.env）
export KB_ROOT=/path/to/knowledge-base
dsh plugin --profile web add dsh-knowledge-base-plugin
dsh web
```

预期：重启/刷新 DSH 页面后，左侧栏与顶部出现「知识库」；「插件」页可见 `dsh-knowledge-base-plugin` 且已启用。浏览器半边在页面启动时加载，客户端改动后需刷新页面；宿主路由改动需重启 `dsh web` 或重新启用 bundle 才生效。环境变量、状态目录与目录约定见「工作原理与兼容矩阵」。

### 3. 日常使用与默认值

1. 左侧栏「知识库」或顶部页签打开面板；在「概览」确认校验/体检状态，在「审阅队列」处理待裁决条目。
2. 「文献库」与「原文对照」配合复核；「入库管理」上传新 PDF，按需发起草稿会话（`POST kb-ingest-session` 只建草稿，不自动发送）。
3. 「文献源」配置 Zotero/Mendeley/EndNote；写回 Mendeley 前在设置中显式开启 `writeEnabled`。
4. 右上角齿轮打开设置：入口位置、页签、显示、页面布局与体检；设置写入 `$DSH_HOME/storages/knowledge-base/config.json`。

| 组件 / 入口 | 默认 | 作用域 | 关闭 / 例外效果 |
| --- | --- | --- | --- |
| 左侧栏「知识库」 | 开启 | 当前 DSH 页面 | 设置 `entries.sidebar=false` 后隐藏 |
| 顶部页签「知识库」 | 开启 | 对话顶部页签 | 设置 `entries.topbar=false` 后隐藏 |
| 右侧栏「知识库」 | 关闭 | 会话右侧栏 | 设置 `entries.rightbar=true` 开启；右栏服务缺失时静默缺席 |
| 独立本地版 | 开启（`127.0.0.1:3099`） | 本机 loopback | `KB_STANDALONE=0` 关闭；`KB_STANDALONE_PORT` 改起始端口；端口占用时最多回退 10 个 |
| 默认页签与启用页签 | `overview`；7 个全开 | 知识库面板 | 设置 `defaultTab` / `enabledTabs`；禁用只影响界面枚举，不删数据 |
| 页面布局 | `full`（全高） | 知识库面板 | 可切 `shell`（保留 `max-height` 裁切）；设置存 `config.json` |
| 新标记 New! | 7 天 | 节点图 | 设置 `newBadgeDays`（3/5/7/14/30 天） |

## 回滚 / 卸载

> [!WARNING]
> 卸载不会删除你的知识库目录、`$DSH_HOME/storages/knowledge-base/`（设置与文献源凭据）或图谱状态/审计文件。如需彻底移除，请在确认备份后手动删除这些位置。不要用删除源码目录的方式卸载。

```bash
# 卸载（移除依赖与 bundle 层）
dsh plugin --profile web remove dsh-knowledge-base-plugin
# 仅禁用（保留安装）：在 DSH「插件」页停用该 bundle
```

验证：刷新 DSH 页面后左侧栏/顶部「知识库」入口消失；`127.0.0.1:3099` 不再监听；知识库文件未变。若需恢复旧版本，重新安装对应版本并重启/刷新。

## <details><summary>工作原理与兼容矩阵</summary>

### 架构

- `cordis.patch.yml`：DSH bundle manifest 的 patch 层，插入 `ui-knowledge-base` 插件行。
- `lib/index.js`：宿主插件（`inject: ["webServer", "workspaceRegistry"]`），注册 `/api/scholar-graph/*`（`auth: "required"`）、节点图/追踪/上传/草稿会话路由，并挂载独立本地版与可移植后端。
- `lib/kb-api.mjs`：知识库页签的只读/写路由（概览、审阅、文献、入库、校验、体检、配置等）。
- `lib/kb-sources/*`：Zotero / Mendeley / EndNote 连接器、确定性去重（`dedupe.mjs`）、本地↔云端对照与预览队列。
- `lib/client.js`：单文件浏览器客户端（DSH `dsh.client` 暴露 `./client`），注册左侧栏、顶部页签、主面板、插件设置卡与可选右栏 tab，内含 7 个页签。
- `lib/standalone-server.mjs` + `standalone/`：独立 loopback SPA（概览/审阅/文献/对照/入库/体检/追踪图），复用同一个 API handler。
- `lib/server.mjs`：可移植后端，导出 `startPortableKbServer` 等，可独立 CLI 运行，不加载 DSH 会话契约。

**环境变量与状态目录**

| 变量 | 作用 |
| --- | --- |
| `KB_ROOT` / `SG_KB_ROOT` | 知识库根目录（如 `/path/to/knowledge-base`，绝对路径）；`KB_ROOT` 优先，未设置时默认 `~/knowledge-base` |
| `KB_STATE_DIR` | 状态目录覆盖（默认 `$DSH_HOME/storages/knowledge-base`）；`config.json` 所在处 |
| `KB_SOURCES_DIR` | 文献源凭据目录覆盖（默认同 `KB_STATE_DIR`）；`sources.json` 所在处 |
| `KB_PYTHON` / `SG_PYTHON` | Python 3 解释器（`KB_PYTHON` 优先，未设置时默认 `python3`），用于知识库脚本与可移植后端 |
| `SG_LOCAL_ROOTS` | 允许宿主打开的本地根目录列表（冒号分隔，绝对路径） |
| `SG_AGENTERO_VAULT` | 可选：Agentero vault 根目录，用于「在 Agentero 中打开」匹配 |
| `KB_SCANSCI_BIN` | 可选：`scansci-pdf` 可执行文件路径，用于 OA 获取 |
| `KB_STANDALONE` | 设为 `0` 关闭独立本地版 |
| `KB_STANDALONE_PORT` | 独立本地版起始端口（默认 `3099`） |

状态不写入仓库：设置 `$DSH_HOME/storages/knowledge-base/config.json`；文献源凭据 `$DSH_HOME/storages/knowledge-base/sources.json`（权限 0600，仅宿主读取）；图谱视图与追踪状态保存在知识库的 `scholar_graph/state/`（如 `view.json`、`tracking.json`）。`$DSH_HOME` 默认为 `~/.dsh`。

**知识库目录约定（通用结构）**

```text
/path/to/knowledge-base/
├── config/            # schema.yaml、受控词表、journals_highlight.md
├── _templates/        # 条目模板
├── _meta/             # review_queue/、ingest_ledger.jsonl、生命周期审计
├── 00_inbox/          # 待处理 PDF / SI / 文本 / 网页；上传默认落这里
├── 10_literature/     # summaries / cards / notes / pdf / text / bib / meta
├── 20_concepts/  30_methods/  40_workflows/  50_discussions/  60_user/  70_references/  80_archive/
├── scripts/           # 校验、裁决、入库、生命周期等知识库脚本
└── scholar_graph/     # records/、data/graph.json、state/view.json、scripts/
```

插件只读该目录中的文件并调用其脚本；目录外的绝对路径默认拒绝（`SG_LOCAL_ROOTS` 仅用于显式允许的本地文件打开）。

**写操作与安全边界**

- DSH 内置路由：`webServer.register` 显式声明 `auth: "required"`，访问需要 DSH 登录后的同源 Cookie；无 Cookie 的请求返回 401。请勿把任何知识库路由改为 `anonymous`。
- 独立本地版：只绑定 `127.0.0.1`，**无 token、无认证**，等同本机同用户可访问；不要做 SSH 反向代理或公网暴露。
- 可移植后端：默认监听 `127.0.0.1`；非 loopback 需同时显式传 `host` 与 `allowNonLoopback: true`（CLI `--allow-non-loopback`）。浏览器 `Origin` 仅允许同源或 `corsOrigins`/`--cors-origin` 白名单，其余 403；设置 `apiToken`/`--token-file` 后除 `/healthz` 与 `OPTIONS` 外需 `Authorization: Bearer <token>` 或 `X-KB-Token`。
- 上传：只取文件名 basename，按扩展名归入 `00_inbox/pdf|SI|manual_txt_and_md|...`，流式写入上限 200MB，同名自动 `-2..-999`；不执行上传内容。
- 凭据：Mendeley OAuth token/refresh、Zotero key 仅存宿主 `sources.json`（0600），接口返回脱敏结果；客户端不直连第三方，不持有凭据。
- 知识库写入均走既有脚本或显式原子写，并保留备份/审计语义（见「核心能力与边界」）。

### 兼容矩阵

| 项目 | 支持 / 验证状态 |
| --- | --- |
| DSH | **0.3.0-rc.2+**（`>=0.3.0-rc.2 <0.4.0-0`，接受 0.3.0-rc.2 及 0.3.x）；未替换/补丁官方包；0.4.x 及更早版本不满足 `engines.dsh` |
| 运行时 | Node.js ≥ 24.22.3；Python 3 可选（知识库脚本/可移植后端） |
| 可选集成 | Agentero（`SG_AGENTERO_VAULT`）、scansci-pdf（`KB_SCANSCI_BIN`）、better-sidebar / 官方右栏服务（缺失时静默降级） |
| 安装模式 | `dsh plugin --profile <name> add dsh-knowledge-base-plugin`；隔离试用使用临时 `DSH_HOME` |
| 不支持 / 未验证 | DSH ≥0.4.0 与 <0.3.0-rc.2；独立版本地版的公网/反向代理暴露；真实 Mendeley 写回仅在你显式开启 `writeEnabled` 并确认后执行 |

### 构建与发布（可选）

无需构建步骤：`lib/`、`standalone/`、`cordis.patch.yml` 直接随包发布。发布流程：更新 `package.json` 版本并提交 → 打 tag `vX.Y.Z` → 在 GitHub 创建并发布 Release；`.github/workflows/publish-npm.yml` 会校验 tag 与 `package.json` 版本一致，通过 npm Trusted Publishing（OIDC）发布（预发布版本带 `--tag next`，已存在版本自动跳过；不使用 `NPM_TOKEN`）。首次需在 npm 包设置中绑定 Trusted Publisher（owner `Turroise`、repo `dsh-knowledge-base`、workflow 文件名 `publish-npm.yml`、environment 留空）。

**离线测试**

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

测试使用仓库内 `test/fixtures/`、`test/golden/` 或 `/tmp` 临时目录与端口 0，**不联网、不读取你的真实知识库、不写 `$DSH_HOME`**；`test/test_client_address_mirror.mjs` 需要本机安装 DSH 才能在 `@deepseek-ai/dsh-util-workspace-path` 上对拍。其余 `test/test_*.mjs` 同法离线运行。

</details>

## 已知限制与未真机项

### 已知限制

- 独立本地版只监听 loopback 且无认证；不要在共享主机上开放或反向代理。
- 文献源能力受限：Zotero 只读；Mendeley 写回仅在 `writeEnabled=true` 时允许且只做加法（无删除、无 PDF 上传），默认回调 `http://127.0.0.1:3099/oauth/mendeley/callback`；EndNote 无云 API，仅 RIS/XML 文件；云端对照分页上限约 1000 条并标记 `truncated`。
- OA 自动获取依赖出版商开放与站点策略，失败时界面提示手动上传 PDF 或使用 `scansci-pdf`；本插件不绕过访问控制。
- `/kb-ingest-session` 只创建草稿会话与提示词，不自动发送、不代为执行入库；宿主没有 `workspaceRegistry` 时返回可读错误。
- 知识库脚本不在本包内；缺少 `scripts/` 或 `scholar_graph/scripts/` 时相关路由返回可读错误。
- 独立版与 DSH 内置版按各自页面独立实现；大图渲染性能受节点/边规模影响。

### 未真机项（仅离线 / shadow / core 覆盖，不是产品失败）

- DSH 0.3.x 公开 npm 包安装与首启：离线/契约测试覆盖；从 npm registry 安装并在真机 DSH 上验收在本版本发布前尚未执行（NOT_RUN）。
- 浏览器可视化与拖拽：`render_selfcheck`、`kb_shell_selfcheck`、`test_standalone_ui` 等静态/桩断言覆盖；本仓库 CI 不做像素级真实浏览器验收（NOT_RUN）。
- 真实 Zotero / Mendeley / EndNote 凭据联调：离线桩与 fixture 覆盖；需要你提供凭据验证（NOT_RUN）。
- 真实 Agentero / scansci-pdf 集成：对应服务未安装时自动降级；端到端联调不在离线测试内（NOT_RUN）。

### 权限与安全边界

- 安装/卸载写入所选 DSH profile；重启 `dsh web` 与修改 `$DSH_HOME` 配置需你自行执行。
- 公共仓库不包含本机路径、凭据、会话 ID 或真实知识库数据；测试与示例均使用合成数据。
- 发布前对暂存树做敏感内容扫描；历史不改写，除非维护者明确授权。

## 许可证与致谢

- 本项目以 [MIT License](LICENSE) 发布。
- 本项目包含少量来自 DeepSeek Harness 官方 MIT 包（`@deepseek-ai/dsh-client-ui-primitives` 的设置齿轮图标 SVG；`@deepseek-ai/dsh-util-workspace-path` 的 `dsh-resource://file/` 地址工具镜像）的代码；版权与许可声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- 感谢调研与交互参考过的开源项目与插件，详见 [ACKNOWLEDGMENTS.md](ACKNOWLEDGMENTS.md)（仅参考思路/API，未复制代码）。
- 贡献规则（MIT、DCO 签署、第三方代码登记）见 [CONTRIBUTING.md](CONTRIBUTING.md)。
- 节点图渲染为本项目自写的 React + SVG + 力导向布局（独立版为 Canvas），**不依赖也不捆绑** Sigma.js、Cytoscape.js、ECharts、React Flow 等第三方节点图库。
