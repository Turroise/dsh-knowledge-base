# dsh-knowledge-base-plugin

本地科研知识库在 DeepSeek Harness（DSH）Web GUI 上的入口插件。它以 DSH 插件 bundle 形式交付：宿主路由（历史前缀 `/api/scholar-graph`）、浏览器客户端与知识库管理页签；原有的追踪节点图保留为其中一个页签。

> 当前发布版本：**v0.1.0**（2026-10-28）。各版本说明见 [GitHub Releases](https://github.com/Turroise/dsh-knowledge-base/releases)；仓库内 [CHANGELOG.md](CHANGELOG.md) 为公开归档。

## 速览

| 项目 | 值 |
| --- | --- |
| DSH 基线 | **>=0.2.1-rc.2**（`dsh.engines.dsh`） |
| Node.js | >=22 |
| Python | 可选，`python3` 或 `KB_PYTHON` / `SG_PYTHON`（校验、裁决、重建索引与体检需要） |
| 侵入级别 | 以普通 DSH 插件 bundle 安装到单个 profile；不修改全局 DSH 安装 |

## 入口与页签

三个入口：

- 左侧栏「知识库」行（`sidebar.panellist`，主面板 key `kb`）；
- 顶部对话页签「知识库」（`conversation.view`）；
- 左侧栏「插件」→ 本插件 bundle 设置卡（`plugins.bundle.config`，key = 包名）。

右侧栏为可选入口：保留原 scholar-graph 的右栏 tab 与 better-sidebar 详情 tab；宿主没有对应服务时静默缺席，不影响左栏与顶部入口。

7 个页签（顺序、默认页签与启用开关由设置写盘到 `$KB_STATE_DIR/config.json` 或 `$DSH_HOME/storages/knowledge-base/config.json`，不是 localStorage）：

| 页签 | 能做什么 | 数据来源 |
| --- | --- | --- |
| 概览 overview | 规模、复核欠账、校验/体检摘要、重跑校验、重建索引 | `kb-overview`、`kb-validate`、`kb-doctor` |
| 审阅 review | 复核队列（未决/已处置/格式异常）、条目全文、三选裁决与推理备注 | `kb-review-queue`、`kb-review-item`、`POST kb-verdict` |
| 论文 literature | 分节完整性、深读覆盖、复核状态、入口对照 | `kb-literature`、`kb-entry` |
| 原文对照 compare | 左栏条目（summary / 卡 / 深读 / 笔记），右栏原始材料（text / pdf / si），按偏移分页与行号 | `kb-entry`、`kb-source` |
| 入库 inbox | `00_inbox/pdf`、入库台账状态、未入库候选 | `kb-inbox` |
| 诊断 diagnostics | 权威校验器报告、知识库体检报告、论文正文完整性、索引重建 | `kb-validate`、`kb-doctor` |
| 追踪节点图 graph | 作者—论文—机构关系图、分级过滤、期刊高亮、设置齿轮与右栏 | `/api/scholar-graph/graph` 等只读路由 |

## 写动作与路由

**写动作只有三个**，都走知识库既有脚本或原子写，不在 Node 里另写一套：

1. 复核裁决 → `scripts/accept_review.py`（CAS + 锁 + 审计）；
2. 设置写盘 → 状态目录下的 `config.json`（原子写）；
3. 重建索引 → `scripts/build_index.py`。

其余全部只读。`kb-source` 的参数只接受白名单前缀 + citekey 正则，不参与路径拼接。

HTTP 路由前缀为 `/api/scholar-graph`（历史名，保留它以免节点图页签另开一套 URL）：

- 只读：`kb-overview` `kb-review-queue` `kb-review-item` `kb-literature` `kb-entry` `kb-source` `kb-inbox` `kb-validate` `kb-doctor` `kb-config`，以及原 graph 路由 `summary` `fields` `authors` `graph` `journals` 等。
- 写：`POST kb-verdict`（`{records[], verdict: accept|accept_with_edit|reject, reason}`）、`POST kb-settings`（`{defaultTab, enabledTabs}`）、`POST kb-rebuild-index`。

参数校验失败一律 400 + `{ok:false,error:{code,message}}`；所有响应带 `cache-control: no-store`。

## 安装、更新与卸载

前置：DSH >=0.2.1-rc.2、Node.js >=22；知识库目录需具备对应的目录与脚本（本包不携带知识库内容与脚本）。

```bash
# 使插件找到你的知识库（默认 ~/knowledge-base）
export KB_ROOT=/path/to/knowledge-base
dsh plugin --profile web add dsh-knowledge-base-plugin
dsh web
```

也可在 DSH GUI 的插件管理中安装本仓库目录或包，然后重新启用 bundle。

- 卸载：`dsh plugin --profile web remove dsh-knowledge-base-plugin`（或先在插件页禁用）。
- **装/改完必须刷新页面**：浏览器半边在页面启动时扫描进模块图；宿主路由改动通过重新启用 bundle 热生效，或重启 `dsh web`。
- 不会删除知识库目录、状态目录或站点数据。

## 环境变量与路径

所有个人路径都从环境变量或用户主目录解析，不写死：

| 变量 | 用途 | 默认 |
| --- | --- | --- |
| `KB_ROOT` / `SG_KB_ROOT` | 知识库根目录 | `~/knowledge-base` |
| `KB_STATE_DIR` | 插件状态目录（`config.json` 等） | `$DSH_HOME/storages/knowledge-base` |
| `DSH_HOME` | DSH 主目录 | `~/.dsh` |
| `KB_PYTHON` / `SG_PYTHON` | Python 解释器 | `python3` |
| `SG_LOCAL_ROOTS` | `/local-file` 允许读取的 `:` 分隔根目录 | 知识库根 + `~/Documents`、`~/Downloads`、`~/Desktop` |

## 离线自检

```bash
node --check lib/client.js && node --check lib/index.js && node --check lib/kb-api.mjs && node --check lib/kb-env.mjs
node test/kb_shell_selfcheck.mjs
node test/render_selfcheck.mjs
node test/sidebar_stub_check.mjs
node test/test_b4_host_routes.mjs
node test/test_ingest_route.mjs
node test/negctl_si_settings.mjs
node test/negctl_sn_sync.mjs
```

自检直接加载发货文件 `lib/client.js`（桩 `window.__ModuleLoader__` + 桩 `react`），使用仓库内 `test/fixtures/`、`test/golden/` 或 `/tmp` 临时目录，不联网、不读取真实知识库、不写 `$DSH_HOME`；Python 用例使用 `KB_PYTHON` / `SG_PYTHON` 或 `python3`。全部测试数据均为合成 fixture。

## 已知限制

1. 刷新页面后才看得到新入口。
2. 审阅裁决的「人类签字」语义不变：GUI 里的裁决以 `reviewed_by: human` 落盘，必须由用户本人在界面点击，不由模型代签。
3. `kb-source` 的 PDF 分支只给元数据与「用右栏文件视图打开」按钮；PDF 正文不进入模型上下文。
4. 该版本仅包含知识库管理页签与追踪节点图；独立本地版、文献源连接器与论文—论文关系模式在后续版本加入。

## 许可证与致谢

- 本项目以 [MIT License](LICENSE) 发布。
- 本项目包含少量来自 DeepSeek Harness 官方 MIT 包（`@deepseek-ai/dsh-client-ui-primitives` 的设置齿轮图标 SVG）的代码；版权与许可声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- 参考过的开源项目与插件见 [ACKNOWLEDGMENTS.md](ACKNOWLEDGMENTS.md)（仅参考思路/API，未复制代码）。
- 贡献规则（MIT、DCO 签署、第三方代码登记）见 [CONTRIBUTING.md](CONTRIBUTING.md)。
- 节点图渲染为本项目自写的 React + SVG + 力导向布局，不依赖也不捆绑第三方节点图库。
