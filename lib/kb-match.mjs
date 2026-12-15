/**
 * PDF → graph paper matching.
 *
 * Why this exists: Zotero and browser downloads name a PDF after the paper title
 * ("Example et al. - 2026 - Example study single-cell atlas ... .pdf"), not after the
 * graph's paper id. The inbox ingest button and the graph's "入库（本地 PDF）"
 * button used to require <paperId>.pdf and therefore stayed grey for every real
 * download. This module does one deterministic, conservative mapping:
 *
 *   normalize the PDF filename stem, normalize each graph paper label, and accept
 *   only an exact label match or a full-label containment that is unique.
 *
 * No fuzzy scoring, no prefix/author/year heuristics: an ambiguous name returns
 * {ok:false,reason:"ambiguous"} and the caller must refuse rather than guess.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const MIN_TITLE_MATCH_CHARS = 30;

/** NFKC + strip soft hyphens/zero-width + lowercase + collapse to single spaces. */
export function normalizeTitle(value) {
  if (typeof value !== "string" || value.length === 0) return "";
  return value
    .normalize("NFKC")
    .replace(/[\u00AD\u200B-\u200D\uFEFF]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Filename (with or without .pdf) -> normalized title-ish stem. */
export function normalizePdfStem(fileName) {
  return normalizeTitle(String(fileName).replace(/\.pdf$/i, ""));
}

/** Read graph.json and return [{paperId,label,norm}] for paper nodes with usable labels. */
export async function loadPaperIndex(kbRoot) {
  const raw = await readFile(join(kbRoot, "scholar_graph/data/graph.json"), "utf8");
  const graph = JSON.parse(raw);
  const out = [];
  for (const node of Array.isArray(graph.nodes) ? graph.nodes : []) {
    const id = typeof node.id === "string" ? node.id : "";
    if (id.startsWith("paper:") === false) continue;
    const paperId = id.slice("paper:".length);
    if (paperId.length === 0) continue;
    const label = typeof node.label === "string" ? node.label : "";
    const norm = normalizeTitle(label);
    if (norm.length < MIN_TITLE_MATCH_CHARS) continue;
    out.push({ paperId, label, norm });
  }
  return out;
}

/**
 * Map one PDF filename to a paper. Exact normalized equality wins; otherwise a
 * unique full-label containment. Returns {ok:true,paperId,label,kind} or
 * {ok:false,reason:"not_found"|"ambiguous"|"empty",candidates?}.
 */
export function matchPdfName(fileName, papers) {
  const stem = normalizePdfStem(fileName);
  if (stem.length === 0) return { ok: false, reason: "empty" };
  const exact = papers.filter((paper) => paper.norm === stem);
  if (exact.length === 1) return { ok: true, paperId: exact[0].paperId, label: exact[0].label, kind: "exact" };
  if (exact.length > 1) {
    return { ok: false, reason: "ambiguous", candidates: exact.map((paper) => ({ paperId: paper.paperId, label: paper.label })) };
  }
  const contained = papers.filter((paper) => stem.includes(paper.norm));
  if (contained.length === 1) return { ok: true, paperId: contained[0].paperId, label: contained[0].label, kind: "title" };
  if (contained.length > 1) {
    return { ok: false, reason: "ambiguous", candidates: contained.map((paper) => ({ paperId: paper.paperId, label: paper.label })) };
  }
  return { ok: false, reason: "not_found" };
}
