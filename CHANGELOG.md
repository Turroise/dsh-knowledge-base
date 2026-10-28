# Changelog

## 0.1.0 — 2026-10-28

### Added

- First release of the knowledge-base plugin, evolved in place from the earlier node-graph plugin:
  - 7 tabs: overview, review, literature, compare, inbox, diagnostics and tracked graph.
  - Host endpoints for the knowledge-base tabs with **three write actions only**: review verdict, settings write and index rebuild.
  - Entries: sidebar row, top conversation view, plugin settings card; the node graph became the "tracked graph" tab.

### Changed

- Package identity moved to the knowledge-base plugin; the tracked graph kept its existing backend route prefix (`/api/scholar-graph`) to avoid duplicating the data model.
