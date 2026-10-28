# Acknowledgments / 致谢

Thank you to the following projects and communities.

## Platform

- **DeepSeek Harness (DSH)** — https://github.com/deepseek-ai/deepseek-harness (MIT, Copyright (c) 2026 DeepSeek).
  This plugin is built for DSH and reuses two small MIT-licensed pieces (settings gear icon artwork and the `dsh-resource://file/` address helpers); see `THIRD_PARTY_NOTICES.md`.

## Research references (ideas only — no code copied)

The graph renderer in this project is original, hand-written code (React/SVG in the DSH client, Canvas in the standalone app). During early technical evaluation we read public documentation of the following projects; none of their source code is included or depended on:

- Sigma.js — https://github.com/jacomyal/sigma.js (MIT)
- Cytoscape.js — https://github.com/cytoscape/cytoscape.js (MIT)
- Apache ECharts — https://github.com/apache/echarts (Apache-2.0)
- React Flow (xyflow) — https://github.com/xyflow/xyflow (MIT)
- citation-graph — https://github.com/amirzenoozi/citation-graph (no license file / all rights reserved; read-only research)
- pubScan — https://github.com/grexor/pubscan (AGPL-3.0; read-only research)
- brain-nexus — https://github.com/loisekk/brain-nexus (no license file; read-only research)

## DSH plugin ecosystem references (UI/API patterns only — no code copied)

- dsh-mnemon — https://github.com/omdsh-dev/dsh-mnemon (MIT): UI token/color and settings-panel patterns.
- DSH-better-sidebar — https://github.com/omdsh-dev/DSH-better-sidebar (MIT): documented sidebar tab service.
- dsh-agent-teams — https://github.com/NanmiCoder/dsh-agent-teams (MIT): right-sidebar registration invocation example.
- dsh-later — https://github.com/dsh-plugin-collection/dsh-later (MIT): settings-page shape reference.
- task-board (`@linxin666/dsh-client-ui-task-board`) — https://github.com/zhu1090093659/dsh-web (Apache-2.0): slot registration contract example; no code copied.

## Academic data sources

We also thank the maintainers of the open scholarly data services used by the knowledge base workflows (OpenAlex, Crossref, ORCID, ROR, Europe PMC, PubMed), whose APIs are consumed at runtime; no third-party code from these services is bundled.
