# Contributing / 贡献指南

感谢你对本项目的兴趣！欢迎通过 GitHub Issues 报告问题和提出功能建议，也欢迎提交 Pull Request。

## 基本规则

- 本项目以 **MIT License** 发布（见 [LICENSE](LICENSE)）；提交 Pull Request 即表示你同意你的贡献在 MIT 许可下发布（inbound = outbound）。
- 请在每次 commit 时使用 `git commit -s` 做 **DCO 签署**（Developer Certificate of Origin）：`Signed-off-by: 你的名字 <you@example.com>`。不需要单独签署 CLA。
- 不需要事先开 Issue 的改动：明显拼写错误、文档小修；功能/行为改动请先开 Issue 讨论，避免大改白做。
- 面向用户的行为变更请同步更新 `README.md` 与 `README.en.md`，并在 `CHANGELOG.md` 记录公开可读的变更说明。

## 第三方代码与素材

- 请不要把未声明许可证（没有 LICENSE）的代码/图片/SVG 复制进项目。
- 如果确实要引入可兼容的第三方代码（如 MIT/BSD/Apache-2.0），请：
  1. 在新文件顶部保留原版权声明与许可证说明；
  2. 在 `THIRD_PARTY_NOTICES.md` 增加条目（项目名、URL、版本、SPDX 许可证、使用的文件与修改说明），并附上许可证全文；
  3. 不要删除已有版权/出处注释。
- 仅参考思路/API/交互模式不需要登记，但请不要复制其具体代码、文案、图标或图片。

## 本地检查

提交前请在仓库根目录（`dsh-knowledge-base-plugin` 源码根）运行：

```bash
node --check lib/client.js && node --check lib/index.js && node --check lib/kb-api.mjs && node --check lib/server.mjs
node test/render_selfcheck.mjs
node test/kb_shell_selfcheck.mjs
node test/test_host_r2_contracts.mjs
node test/test_b4_host_routes.mjs
node test/test_standalone_server.mjs
node test/test_standalone_ui.mjs
node test/test_portable_backend.mjs
node test/test_kb_sources_dedupe.mjs
```

这些测试为离线测试：使用仓库内 `test/fixtures/`、`test/golden/` 或 `/tmp` 临时目录与端口 0，不联网、不读取真实知识库、不写 `$DSH_HOME`；地址镜像测试使用仓库内 golden 夹具，不依赖本机 DSH 安装。 `test/test_graph_toolbar_measure.mjs` 使用真实 Chromium 量测布局，请用 `CHROME_PATH` 指向 Chrome/Chromium 可执行文件（未找到时该测试打印 SKIP 并以 0 退出）。

## 安全与脱敏

- 不要在 Issue/PR/代码/日志中提交 token、密码、Cookie、个人邮箱、会话 ID 或本机绝对路径。
- 发现安全漏洞请通过 GitHub Security Advisories 私下报告，不要公开贴出利用细节。
- 贡献的测试与示例请使用假数据；不得上传用户真实论文/知识库数据。

## 行为准则

请保持友善、专业；对事不对人。

---

## English (short)

- License: **MIT** (see [LICENSE](LICENSE)). By submitting a Pull Request you agree that your contribution is licensed under MIT (inbound = outbound).
- Sign off every commit with `git commit -s` (Developer Certificate of Origin: `Signed-off-by: Your Name <you@example.com>`). No separate CLA is required.
- Open an issue first for behavior or feature changes; typo and small documentation fixes can go straight to a PR.
- Do not copy code/assets without a license. For compatible third-party code (MIT/BSD/Apache-2.0): keep the original copyright and license header, add an entry to [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) with full license text, and do not remove existing attribution comments. Ideas/API patterns alone need no entry (a mention in [ACKNOWLEDGMENTS.md](ACKNOWLEDGMENTS.md) is welcome).
- Run the offline checks listed above before opening a PR. Use synthetic fixtures only; never include real research data, credentials, session IDs, or local absolute paths.
- Report security issues privately via GitHub Security Advisories. Be kind and professional.
