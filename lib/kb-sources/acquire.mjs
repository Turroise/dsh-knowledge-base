/**
 * 「获取全文」编排（只走合法来源）。
 *
 * 顺序固定，任何一步成功就停：
 *   1. 本地 `00_inbox/pdf` / `00_inbox/scholar_graph_oa` 里已有该论文（paperId 精确，
 *      或标题名 PDF 经 kb-match 唯一匹配）→ 直接复用，不联网；
 *   2. 调 `scansci-pdf` CLI 的 `get` 子命令，**只给 `--strategy legal_only`**，
 *      并显式注入 `SCANSCI_SCIHUB_ENABLED=false` 等环境变量（gray / Sci-Hub / Tor
 *      全部默认关闭；本模块不提供任何开启开关，也不接受 strategy/批量参数）；
 *   3. 只接受写到 `00_inbox/scholar_graph_oa` 的新文件，校验 `%PDF-` magic 与大小；
 *   4. 失败给标准错误码 + `manualUpload` 入口（既有 `/kb-upload`），绝不偷偷换源。
 *
 * 一次只处理一个标识符（DOI / arXiv / paperId / 出版商 URL）；批量请求直接 400。
 */
import { existsSync } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import { delimiter, join } from "node:path";
import { loadPaperIndex, matchPdfName } from "../kb-match.mjs";
import { normalizePaperId } from "./preview.mjs";
import { PDF_MAX_BYTES, validatePdfBuffer } from "./sync.mjs";

export const ACQUIRE_DIRS = Object.freeze(["00_inbox/scholar_graph_oa", "00_inbox/pdf"]);
export const ACQUIRE_TARGET_DIR = "00_inbox/scholar_graph_oa";
export const ACQUIRE_TIMEOUT_MS = 180_000;
export const ACQUIRE_STRATEGY = "legal_only";
const DOI_RE = /^10\.[0-9]{4,9}\/[^\s]{2,200}$/i;
const ARXIV_RE = /^(?:arxiv:)?(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(v\d+)?$/i;
const PAPER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function err(status, code, message, extra) {
  const error = { code, message };
  if (extra !== null && typeof extra === "object") Object.assign(error, extra);
  return { status, body: { ok: false, error } };
}

const MANUAL_UPLOAD = Object.freeze({
  route: "POST /api/scholar-graph/kb-upload?filename=<name>.pdf",
  ui: "入库管理 → 上传 PDF（会落到 00_inbox/pdf，随后可用标题/DOI 关联）",
  hint: "自动获取只使用合法 OA / 机构订阅渠道；失败的论文请手动上传 PDF。"
});

/**
 * DOI / arXiv / paperId / doi.org|arxiv.org URL → a single canonical request.
 * Anything else (or an array = batch) is refused before any process starts.
 */
export function normalizeIdentifier(input) {
  const body = input !== null && typeof input === "object" ? input : {};
  if (Array.isArray(body.identifiers) || Array.isArray(body.items)) {
    return { ok: false, code: "batch_not_supported", message: "一次只能获取一篇：这是单篇编排，不做批量抓取" };
  }
  const values = [body.identifier, body.doi, body.arxiv, body.paper, body.url].filter((value) => typeof value === "string" && value.trim().length > 0);
  if (values.length === 0) return { ok: false, code: "identifier_required", message: "需要 identifier（DOI / arXiv ID / paperId / 出版商 URL）之一" };
  let raw = values[0].trim();
  if (raw.startsWith("paper:")) {
    const id = raw.slice(6);
    if (PAPER_RE.test(id) === false) return { ok: false, code: "invalid_identifier", message: "paperId 不合法：" + raw.slice(0, 80) };
    return { ok: true, kind: "paper", value: id, paperId: id, display: raw };
  }
  const doiUrl = /^https?:\/\/(?:dx\.)?doi\.org\/(10\..+)$/i.exec(raw);
  if (doiUrl !== null) raw = decodeURIComponent(doiUrl[1]);
  if (DOI_RE.test(raw)) {
    return { ok: true, kind: "doi", value: raw, paperId: normalizePaperId(raw), display: raw };
  }
  const arxivUrl = /^https?:\/\/arxiv\.org\/(?:abs|pdf)\/([^?#]+?)(?:\.pdf)?$/i.exec(raw);
  if (arxivUrl !== null) raw = arxivUrl[1];
  const arxiv = ARXIV_RE.exec(raw);
  if (arxiv !== null) {
    return { ok: true, kind: "arxiv", value: arxiv[1] + (arxiv[2] || ""), paperId: null, display: raw };
  }
  /* Publisher landing page: only its DOI is used; the URL itself never becomes a path. */
  const anyUrl = /^https?:\/\/[^\s]+$/i.exec(raw);
  if (anyUrl !== null) {
    const doiMatch = /(10\.[0-9]{4,9}\/[^\s?#&]+)/.exec(raw);
    if (doiMatch !== null) {
      const doi = doiMatch[1].replace(/[.,;]+$/, "");
      return { ok: true, kind: "doi", value: doi, paperId: normalizePaperId(doi), display: raw };
    }
    return { ok: false, code: "identifier_unsupported", message: "URL 里没有可识别的 DOI；请直接给 DOI 或 arXiv ID" };
  }
  return { ok: false, code: "invalid_identifier", message: "无法识别的标识符（支持 DOI / arXiv ID / paper:xxx / doi.org URL）" };
}

async function listPdfs(dirAbs) {
  let names = [];
  try {
    names = await readdir(dirAbs);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (/\.pdf$/i.test(name) === false) continue;
    try {
      const info = await stat(join(dirAbs, name));
      out.push({ name, size: info.size, mtimeMs: info.mtimeMs });
    } catch {
      /* vanished between readdir and stat */
    }
  }
  return out;
}

/** Local hit: exact paperId file, normalized paperId file, or a unique title-named PDF. */
export async function findLocalPdf({ kbRoot, request }) {
  const root = typeof kbRoot === "string" && kbRoot.startsWith("/") ? kbRoot : null;
  if (root === null) return { ok: false, code: "kb_root_missing", message: "宿主没有知识库根" };
  let papers = [];
  try {
    papers = await loadPaperIndex(root);
  } catch {
    papers = [];
  }
  const target = request.paperId === null || request.paperId === undefined ? "" : normalizePaperId(request.paperId);
  for (const dir of ACQUIRE_DIRS) {
    const dirAbs = join(root, dir);
    const files = await listPdfs(dirAbs);
    if (files.length === 0) continue;
    if (target.length > 0) {
      const exact = files.find((file) => normalizePaperId(file.name.slice(0, -4)) === target);
      if (exact !== undefined) return { ok: true, path: dir + "/" + exact.name, dir, filename: exact.name, bytes: exact.size, matchedBy: "paperId" };
    }
    for (const file of files) {
      const match = matchPdfName(file.name, papers);
      if (match.ok === true && (target.length === 0 || normalizePaperId(match.paperId) === target)) {
        return { ok: true, path: dir + "/" + file.name, dir, filename: file.name, bytes: file.size, matchedBy: "title", paperId: match.paperId };
      }
    }
  }
  return { ok: false, code: "not_local", message: "本地 inbox 里没有这篇论文的 PDF" };
}

function resolveExecutable(name) {
  if (typeof name !== "string" || name.length === 0) return null;
  if (name.includes("/")) return existsSync(name) ? name : null;
  for (const dir of (process.env.PATH || "").split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function defaultRunner({ bin, identifier, outDir, timeoutMs }) {
  return new Promise((resolve) => {
    const args = ["get", identifier, "--output", outDir, "--strategy", ACQUIRE_STRATEGY, "--no-bibtex"];
    let child;
    try {
      child = spawn(bin, args, {
        cwd: outDir,
        env: {
          ...process.env,
          /* Belt and braces: the call already pins legal_only, and no switch in this
             module can turn these back on. */
          SCANSCI_SCIHUB_ENABLED: "false",
          SCANSCI_GREY_ENABLED: "false",
          SCANSCI_USE_TOR: "false"
        }
      });
    } catch (error) {
      resolve({ rc: null, stdout: "", stderr: String(error && error.message ? error.message : error), spawnError: true });
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* already gone */
      }
      finish({ rc: null, stdout, stderr, timedOut: true });
    }, timeoutMs);
    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    child.on("error", (error) => finish({ rc: null, stdout, stderr: stderr + String(error && error.message ? error.message : error), spawnError: true }));
    child.on("close", (code) => finish({ rc: code, stdout, stderr }));
  });
}

function classifyFailure(run) {
  if (run.timedOut === true) return [504, "acquire_timeout", "scansci-pdf 超时（" + Math.round(ACQUIRE_TIMEOUT_MS / 1000) + "s），可稍后重试或手动上传"];
  const text = String((run.stdout || "") + "\n" + (run.stderr || "")).toLowerCase();
  if (/rate.?limit|429|too many requests/.test(text)) return [429, "rate_limited", "上游限流（429）；请稍后重试或手动上传"];
  if (/no (?:open.?access|oa|result)|not found|no pdf|没有找到|未找到/.test(text)) return [404, "oa_not_found", "没有找到合法 OA 全文（未使用 grey/Sci-Hub/Tor）"];
  if (/not entitled|subscription|403|paywall/.test(text)) return [403, "not_entitled", "出版商未授权（机构订阅未覆盖），请手动上传"];
  return [502, "acquire_failed", "scansci-pdf 返回失败（rc=" + String(run.rc) + "）"];
}

export function createAcquirer(opts) {
  const options = opts !== null && typeof opts === "object" ? opts : {};
  const kbRoot = typeof options.kbRoot === "string" ? options.kbRoot : "";
  const scansciBinRaw = typeof options.scansciBin === "string" ? options.scansciBin : (process.env.KB_SCANSCI_BIN || "scansci-pdf");
  const scansciBin = resolveExecutable(scansciBinRaw) || "";
  const runner = typeof options.runner === "function" ? options.runner : null;
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : ACQUIRE_TIMEOUT_MS;

  async function acquire(body) {
    const request = normalizeIdentifier(body);
    if (request.ok !== true) return err(400, request.code, request.message);
    const local = await findLocalPdf({ kbRoot, request });
    if (local.ok === true) {
      return {
        status: 200,
        body: {
          ok: true,
          data: {
            found: true,
            reused: true,
            source: "local",
            identifier: request.display,
            kind: request.kind,
            paperId: local.paperId || request.paperId || null,
            path: local.path,
            dir: local.dir,
            bytes: local.bytes,
            matchedBy: local.matchedBy,
            note: "已有本地 PDF，未联网。"
          }
        }
      };
    }
    if (local.code === "kb_root_missing") return err(409, "kb_root_missing", local.message, { manualUpload: MANUAL_UPLOAD });
    const targetDir = join(kbRoot, ACQUIRE_TARGET_DIR);
    if (runner === null) {
      try {
        await realpath(kbRoot);
      } catch {
        return err(409, "kb_root_missing", "知识库根不可访问", { manualUpload: MANUAL_UPLOAD });
      }
    }
    const before = await listPdfs(targetDir);
    const beforeNames = new Set(before.map((file) => file.name));
    const started = Date.now();
    const run = runner !== null
      ? await runner({ identifier: request.value, outDir: targetDir, strategy: ACQUIRE_STRATEGY, env: { SCANSCI_SCIHUB_ENABLED: "false" } })
      : (scansciBin.length > 0
        ? await defaultRunner({ bin: scansciBin, identifier: request.value, outDir: targetDir, timeoutMs })
        : { rc: null, stdout: "", stderr: "scansci-pdf not found", spawnError: true, missing: true });
    if (run && run.missing === true) {
      return err(409, "acquire_unavailable", "宿主上没有 scansci-pdf（KB_SCANSCI_BIN 未设置或不在 PATH）", { manualUpload: MANUAL_UPLOAD });
    }
    if (run.rc !== 0) {
      const [status, code, message] = classifyFailure(run);
      return err(status, code, message, { manualUpload: MANUAL_UPLOAD, rc: run.rc, timedOut: run.timedOut === true });
    }
    const after = await listPdfs(targetDir);
    const candidates = after.filter((file) => beforeNames.has(file.name) === false || file.mtimeMs >= started - 1000);
    if (candidates.length === 0) {
      return err(502, "acquire_no_file", "scansci-pdf 返回成功但没有新 PDF 落盘", { manualUpload: MANUAL_UPLOAD });
    }
    candidates.sort((left, right) => right.mtimeMs - left.mtimeMs);
    const chosen = candidates[0];
    const abs = join(targetDir, chosen.name);
    /* Path must stay inside the target directory (a symlink could point elsewhere). */
    let realDir;
    let realFile;
    try {
      realDir = await realpath(targetDir);
      realFile = await realpath(abs);
    } catch {
      return err(500, "acquire_read_failed", "无法读取下载结果", { manualUpload: MANUAL_UPLOAD });
    }
    if (realFile.startsWith(realDir + "/") === false) {
      return err(422, "pdf_path_invalid", "下载结果不在 00_inbox/scholar_graph_oa 内", { manualUpload: MANUAL_UPLOAD });
    }
    let buffer;
    try {
      buffer = await readFile(realFile);
    } catch {
      return err(500, "acquire_read_failed", "无法读取下载结果", { manualUpload: MANUAL_UPLOAD });
    }
    const invalid = validatePdfBuffer(buffer);
    if (invalid !== null) {
      return err(invalid[0], invalid[1], invalid[2] + "（文件保留在 " + ACQUIRE_TARGET_DIR + "/" + chosen.name + " 供检查）", {
        manualUpload: MANUAL_UPLOAD,
        path: ACQUIRE_TARGET_DIR + "/" + chosen.name
      });
    }
    return {
      status: 200,
      body: {
        ok: true,
        data: {
          found: true,
          reused: false,
          source: "scansci",
          strategy: ACQUIRE_STRATEGY,
          identifier: request.display,
          kind: request.kind,
          paperId: request.paperId || null,
          path: ACQUIRE_TARGET_DIR + "/" + chosen.name,
          dir: ACQUIRE_TARGET_DIR,
          bytes: buffer.length,
          durationMs: Date.now() - started,
          note: "只使用合法 OA / 机构订阅渠道下载；未使用 grey / Sci-Hub / Tor。"
        }
      }
    };
  }

  return { acquire, findLocalPdf, normalizeIdentifier };
}
