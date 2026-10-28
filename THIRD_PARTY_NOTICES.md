# Third-Party Notices / 第三方声明

本文档列出本项目直接纳入的第三方源代码及其许可声明。本项目自身以 [MIT License](LICENSE) 发布；以下第三方代码保留原作者版权与许可。

This document lists third-party source code incorporated into this project. This project itself is released under the [MIT License](LICENSE); the incorporated code below remains under its original copyright and license.

## DeepSeek Harness (`@deepseek-ai/dsh`) packages

- Source repository: https://github.com/deepseek-ai/deepseek-harness
- License: MIT — Copyright (c) 2026 DeepSeek

### 1. `@deepseek-ai/dsh-client-ui-primitives` — `settings-outline` icon artwork

- Upstream file: `packages/client/ui-primitives/src/client/icons/artwork.ts`, entry `settings-outline`
- Used in: `lib/client.js`, `GearGlyph` (settings gear button icon)
- What was used: the two `<path d="...">` geometry strings of the gear glyph.
- Modifications: the two path strings are copied verbatim; the SVG wrapper uses `viewBox="0 0 16 16"` (upstream: `.5 .5 15 15`), sets `strokeWidth` to `1.3` on the `<svg>` element, omits `vector-effect="non-scaling-stroke"`, and writes `strokeMiterlimit` as a JSX prop. No other geometric changes. The source comment in `lib/client.js` records the origin and license.

### 2. `@deepseek-ai/dsh-util-workspace-path` — `dsh-resource://file/` address helpers

- Upstream file: `packages/util/workspace-path/src/file-address.ts` (compiled: `lib/index.js`)
- Used in: `lib/client.js` (address helper mirror: `sessionFileAddress`, `absoluteFileAddress`, `fileAddressFor`, `resolveWorkspacePath`, `parseFileAddress` and related helpers)
- Modifications: adapted to a single-file browser bundle with renamed local helpers; the optional `hostId` query parameter was omitted. Parity with the official package is covered by `test/test_client_address_mirror.mjs`.

### 3. `@deepseek-ai/dsh-client-ui-commands` / `@deepseek-ai/dsh-commands` (reference only)

Consulted as a behavioral reference for command-vs-message handling. No source file from these packages is copied or included in this repository.

## MIT License text (applies to the DeepSeek code listed above)

```text
MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Not incorporated

No source code from Sigma.js, Cytoscape.js, Apache ECharts, React Flow (xyflow),
amirzenoozi/citation-graph, grexor/pubscan or loisekk/brain-nexus is included
in this repository. The graph view is implemented from scratch: React + SVG + a
custom force layout in the DSH client, and Canvas in the standalone app.

任何未声明许可证或许可证不兼容的第三方节点图库（包括 Sigma.js、Cytoscape.js、
Apache ECharts、React Flow）都没有被复制或打包进本仓库；节点图为本项目独立实现。
