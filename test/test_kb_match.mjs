/**
 * test_kb_match.mjs — deterministic PDF-filename → graph-paper matching.
 *
 * Run: node test/test_kb_match.mjs
 *
 * A temporary synthetic knowledge-base fixture is used; nothing outside the
 * fixture tree is read or written.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadPaperIndex, matchPdfName, normalizePdfStem, normalizeTitle } from "../lib/kb-match.mjs";

const KB = mkdtempSync(join(tmpdir(), "kb_match_fixture-"));
const LABEL = "Example study of synthetic data and follow-up observations";
const PDF_NAME = "Example et al. - 2026 - Example study of synthetic data and follow-up observations.pdf";
mkdirSync(join(KB, "scholar_graph", "data"), { recursive: true });
mkdirSync(join(KB, "00_inbox", "pdf"), { recursive: true });
mkdirSync(join(KB, "00_inbox", "scholar_graph_oa"), { recursive: true });
writeFileSync(join(KB, "scholar_graph", "data", "graph.json"), JSON.stringify({
  nodes: [
    { id: "paper:10.9999-fixture.3", type: "paper", label: LABEL },
    { id: "paper:10.9999-fixture.4", type: "paper", label: "Another synthetic fixture paper about widgets" },
    { id: "paper:10.9999-fixture.5", type: "paper", label: "Short fixture" },
    { id: "author:ada-example", type: "author", label: "Ada Example" }
  ],
  edges: []
}), "utf8");
writeFileSync(join(KB, "00_inbox", "pdf", PDF_NAME), "%PDF-1.4\n% fixture\n%%EOF\n", "utf8");
process.env.SG_KB_ROOT = KB;
process.env.KB_SOURCES_DIR = join(KB, "storages");

let pass = 0;
let fail = 0;
const failures = [];

function check(name, ok, detail = "") {
  if (ok) {
    pass += 1;
    console.log("  PASS  " + name);
  } else {
    fail += 1;
    failures.push(name + (detail ? " — " + detail : ""));
    console.log("  FAIL  " + name + (detail ? " — " + detail : ""));
  }
}

console.log("\n== normalize ==");
check("soft hyphen and zero-width are removed, punctuation collapses to single spaces",
  normalizeTitle("Example\u00AD-study single-\u200Bcell, example!") === "example study single cell example",
  normalizeTitle("Example\u00AD-study single-\u200Bcell, example!"));
check("PDF suffix is stripped before normalization",
  normalizePdfStem("A Title.PDF") === "a title",
  normalizePdfStem("A Title.PDF"));

console.log("\n== fixture graph ==");
const papers = await loadPaperIndex(KB);
check("graph paper index loads", papers.length >= 2, "papers=" + papers.length);
const titleName = PDF_NAME;
const titleMatch = matchPdfName(titleName, papers);
check("title-named PDF maps to its paper id",
  titleMatch.ok === true && titleMatch.paperId === "10.9999-fixture.3" && titleMatch.kind === "title",
  JSON.stringify(titleMatch));
const exactName = LABEL + ".pdf";
const exact = matchPdfName(exactName, papers);
check("title-only PDF is an exact normalized match",
  exact.ok === true && exact.paperId === "10.9999-fixture.3" && exact.kind === "exact",
  JSON.stringify(exact));

console.log("\n== host resolver (read-only) ==");
const host = await import(pathToFileURL(join(process.cwd(), "lib", "index.js")).href);
const resolved = await host.__b4Internals.resolveExistingPdf("10.9999-fixture.3");
check("host resolveExistingPdf falls back to the title-named PDF",
  resolved.ok === true && resolved.matched_by === "title"
    && resolved.pdf.rel.endsWith(PDF_NAME),
  JSON.stringify({ ok: resolved.ok, matched_by: resolved.matched_by, rel: resolved.pdf && resolved.pdf.rel }));
const missing = await host.__b4Internals.resolveExistingPdf("no-such-paper-id");
check("host resolver refuses an unknown paper instead of guessing",
  missing.ok === false && missing.reason === "no_existing_pdf", JSON.stringify(missing));

console.log("\n== negatives ==");
const notFound = matchPdfName("Some unrelated manuscript 2024.pdf", papers);
check("unrelated name is not guessed", notFound.ok === false && notFound.reason === "not_found", JSON.stringify(notFound));
const synthetic = [
  { paperId: "alpha", label: "A very long shared title about single cell atlas methods", norm: normalizeTitle("A very long shared title about single cell atlas methods") },
  { paperId: "beta", label: "A very long shared title about single cell atlas methods and more", norm: normalizeTitle("A very long shared title about single cell atlas methods and more") }
];
const ambiguous = matchPdfName("prefix A very long shared title about single cell atlas methods and more suffix.pdf", synthetic);
check("a name containing two paper titles is ambiguous, not a winner",
  ambiguous.ok === false && ambiguous.reason === "ambiguous" && ambiguous.candidates.length === 2,
  JSON.stringify(ambiguous));

console.log("\n" + (fail === 0 ? "ALL GREEN" : "FAILURES") + ": " + pass + "/" + (pass + fail));
rmSync(KB, { recursive: true, force: true });
if (fail > 0) {
  for (const failure of failures) console.log("  - " + failure);
  process.exit(1);
}
