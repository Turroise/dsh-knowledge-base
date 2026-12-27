/**
 * test_kb_session.mjs — T2: /kb-ingest-session returns a prompt DRAFT only.
 *
 * The host must not create a session and must not send anything: it validates
 * the workspace by path, builds the prompt, and hands it back so the WebUI can
 * put it in an input box. Everything here drives the real handler; no Host RPC
 * is performed and no model is called.
 *
 * Run: node test/test_kb_session.mjs
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SOURCE = readFileSync(join(HERE, "..", "lib", "index.js"), "utf8");

/* T2: a STABLE fixture — a temp KB root with one fake PDF. The test must
   not depend on any real user file (the old title-named Example PDF was moved). */
const KB = join(tmpdir(), "kb_t38_session_fixture");
rmSync(KB, { recursive: true, force: true });
mkdirSync(join(KB, "00_inbox", "pdf"), { recursive: true });
mkdirSync(join(KB, "scholar_graph", "data"), { recursive: true });
writeFileSync(join(KB, "00_inbox", "pdf", "10.9999-fixture.3.pdf"), "%PDF-1.4\n% fixture\n%%EOF\n", "utf8");
writeFileSync(join(KB, "scholar_graph", "data", "graph.json"), JSON.stringify({ nodes: [], edges: [] }) + "\n", "utf8");
process.env.SG_KB_ROOT = KB;

const { __sessionInternals: s } = await import("../lib/index.js");
const PRESET = "kb-curator-ptc";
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

console.log("\n== prompt draft ==");
const prompt = s.buildIngestSessionPrompt({
  paperId: "10.9999-fixture.3",
  citekey: "demo2024_fixture",
  paperTitle: "Example study of synthetic data",
  pdfPath: "00_inbox/pdf/fixture.pdf",
  status: "partial",
  gaps: [{ code: "summary-missing", message: "摘要（11 段）尚未产出" }]
});
check("mentions paper id / citekey / pdf / partial status",
  prompt.includes("10.9999-fixture.3") && prompt.includes("demo2024_fixture")
    && prompt.includes("fixture.pdf") && prompt.includes("partial"));
check("mentions the existing pipeline (verify_extract / assemble_summary / build_index)",
  prompt.includes("verify_extract.py") && prompt.includes("assemble_summary.py") && prompt.includes("build_index.py"));
check("routes full text to the local model only",
  prompt.includes("本地小模型") && prompt.includes("不得把 PDF 全文"));
check("hard review rule: never accept/reject on the user's behalf",
  prompt.includes("不得替我做复核裁决") && prompt.includes("不要 accept/reject"));

console.log("\n== input resolution ==");
const resolved = await s.resolveIngestSessionInput({ paperId: "10.9999-fixture.3" });
check("paperId resolves to the fixture PDF (filename match, no user file)",
  resolved.ok === true && resolved.pdfPath === "00_inbox/pdf/10.9999-fixture.3.pdf", JSON.stringify(resolved));
const bad = await s.resolveIngestSessionInput({ paperId: "../etc/passwd" });
check("path-like paperId is refused", bad.ok === false && bad.reason === "bad_paper_id", JSON.stringify(bad));
const missing = await s.resolveIngestSessionInput({});
check("no paperId and no pdfPath is refused", missing.ok === false && missing.reason === "missing_paper", JSON.stringify(missing));

console.log("\n== draft response (no session RPC) ==");
const rpcCalls = [];
const ctx = {
  /* Any session RPC here is a regression: the fake throws the moment it is used. */
  typertGateway: {
    async invoke(request) {
      rpcCalls.push(request);
      throw new Error("/kb-ingest-session must not call " + request.namespace + "." + request.method);
    }
  },
  workspaceRegistry: { list: () => [{ id: "ws-kb", path: KB }] }
};
const created = await s.handleKbIngestSession({
  paperId: "10.9999-fixture.3",
  citekey: "demo2024_fixture",
  status: "partial"
}, ctx);
const createdBody = created !== undefined && created.body !== undefined ? created.body : {};
check("returns 200 with the draft prompt", created.status === 200 && createdBody.ok === true, JSON.stringify(created).slice(0, 300));
check("body carries prompt / workspaceId / preset / paperId / pdf",
  typeof createdBody.prompt === "string" && createdBody.prompt.includes("assemble_summary.py")
    && createdBody.workspaceId === "ws-kb" && createdBody.preset === PRESET
    && createdBody.paperId === "10.9999-fixture.3"
    && createdBody.pdf === "00_inbox/pdf/10.9999-fixture.3.pdf",
  JSON.stringify(createdBody).slice(0, 400));
check("dry_run:true + draft:true, and NO sessionId (nothing was created)",
  createdBody.dry_run === true && createdBody.draft === true && !("sessionId" in createdBody));
check("no gateway RPC at all (no agentPresets, no session.create/prompt)", rpcCalls.length === 0, JSON.stringify(rpcCalls));

console.log("\n== DSH 0.4 workspace shapes () ==");
const ctx04env = {
  workspaceRegistry: {
    environments: { mainDirectory: (id) => (id === "env-kb" ? KB : "/tmp/elsewhere") },
    list: () => [
      { id: "ws-other-04", defaultEnvironmentId: "env-other" },
      { id: "ws-kb-04", defaultEnvironmentId: "env-kb" }
    ]
  }
};
const created04 = await s.handleKbIngestSession({ paperId: "10.9999-fixture.3" }, ctx04env);
check("0.4 Workspace without .path resolves via environments.mainDirectory(defaultEnvironmentId)",
  created04.status === 200 && created04.body && created04.body.workspaceId === "ws-kb-04",
  JSON.stringify(created04).slice(0, 300));
const ctx04resolve = {
  workspaceRegistry: {
    resolveByPath: async (p) => (p === KB ? { id: "ws-kb-resolved", defaultEnvironmentId: "env-kb" } : undefined),
    list: () => []
  }
};
const created04r = await s.handleKbIngestSession({ paperId: "10.9999-fixture.3" }, ctx04resolve);
check("0.4 resolveByPath(KB_ROOT) resolves the workspace",
  created04r.status === 200 && created04r.body && created04r.body.workspaceId === "ws-kb-resolved",
  JSON.stringify(created04r).slice(0, 300));
const ctx04wrong = {
  workspaceRegistry: {
    environments: { mainDirectory: () => "/tmp/elsewhere" },
    list: () => [{ id: "ws-wrong", defaultEnvironmentId: "env-other" }]
  }
};
const created04w = await s.handleKbIngestSession({ paperId: "10.9999-fixture.3" }, ctx04wrong);
check("0.4 non-KB mainDirectory => 404 workspace_not_found",
  created04w.status === 404 && created04w.body.error.code === "workspace_not_found",
  JSON.stringify(created04w).slice(0, 300));
const ctxFallback = {
  workspaceRegistry: {
    resolveByPath: async () => { throw new Error("realpath failed"); },
    environments: { mainDirectory: (id) => (id === "env-kb" ? KB + "/" : "/elsewhere") },
    list: () => [{ id: "ws-kb-fallback", defaultEnvironmentId: "env-kb" }]
  }
};
const createdFb = await s.handleKbIngestSession({ paperId: "10.9999-fixture.3" }, ctxFallback);
check("resolveByPath failure falls back to list + mainDirectory (trailing slash normalized)",
  createdFb.status === 200 && createdFb.body && createdFb.body.workspaceId === "ws-kb-fallback",
  JSON.stringify(createdFb).slice(0, 300));

console.log("\n== host context guards ==");
const noHost = await s.handleKbIngestSession({ paperId: "10.9999-fixture.3" });
check("no Host context => 503 workspace_unavailable, not a fake success",
  noHost.status === 503 && noHost.body.error.code === "workspace_unavailable", JSON.stringify(noHost));
const noWorkspace = await s.handleKbIngestSession({ paperId: "10.9999-fixture.3" }, {
  workspaceRegistry: { list: () => [{ id: "ws-other", path: "/tmp/elsewhere" }] }
});
check("workspace missing => 404 workspace_not_found",
  noWorkspace.status === 404 && noWorkspace.body.error.code === "workspace_not_found", JSON.stringify(noWorkspace));
const badPaper = await s.handleKbIngestSession({ paperId: "../etc/passwd" }, ctx);
check("invalid paperId => 400 bad_paper_id", badPaper.status === 400 && badPaper.body.error.code === "bad_paper_id");
const noPaper = await s.handleKbIngestSession({}, ctx);
check("missing paper => 400 missing_paper", noPaper.status === 400 && noPaper.body.error.code === "missing_paper");
const noPdf = await s.handleKbIngestSession({ paperId: "10.9999-not-in-graph" }, ctx);
check("unknown paper with no local PDF => 404 no_existing_pdf",
  noPdf.status === 404 && noPdf.body.error.code === "no_existing_pdf", JSON.stringify(noPdf));

console.log("\n== structural guards (source) ==");
check("module no longer requests the typertGateway inject",
  /export const inject = \["webServer", "workspaceRegistry"\];/.test(SOURCE));
check("module contains no session.create / session.prompt call",
  !/method:\s*"create"/.test(SOURCE) && !/method:\s*"prompt"/.test(SOURCE));
check("handler returns the full prompt (not only a preview)",
  !/prompt_preview/.test(SOURCE));

console.log("\n" + (fail === 0 ? "ALL GREEN" : "FAILURES") + ": " + pass + "/" + (pass + fail));
if (fail > 0) {
  for (const failure of failures) console.log("  - " + failure);
  process.exit(1);
}
