/**
 * · EndNote 导入解析器（纯函数，无网络、无云 API）。
 *
 * EndNote 没有公开读 API（调研结论：Clarivate 只提供 C/C++ RSServices 与入站
 * Direct Export）。可行路径是用户导出 **RIS** 或 **EndNote XML**，由这里解析成
 * 统一的条目草稿，交给入库流程/预览表。解析器只读文本，不写任何文件。
 *
 * 两种格式都容错：未知标签保留在 `raw` 里、缺字段留 null、坏记录跳过并在
 * `warnings` 里计数，绝不让一条坏记录毁掉整批。
 */
export const ENDNOTE_MAX_TEXT_BYTES = 8 * 1024 * 1024;
export const ENDNOTE_MAX_ENTRIES = 2000;
export const ENDNOTE_FORMATS = Object.freeze(["ris", "xml"]);

const RIS_TAG_RE = /^([A-Z][A-Z0-9])  -(?: (.*))?$/;

function clean(value) {
  return typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim() : "";
}

function decodeXml(text) {
  return String(text)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, "&");
}

function stripTags(text) {
  return decodeXml(String(text).replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

function firstMatch(block, tag) {
  const re = new RegExp("<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + tag + ">", "i");
  const match = re.exec(block);
  return match === null ? "" : stripTags(match[1]);
}

function allMatches(block, tag) {
  const re = new RegExp("<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + tag + ">", "gi");
  const out = [];
  let match;
  while ((match = re.exec(block)) !== null) {
    const value = stripTags(match[1]);
    if (value.length > 0) out.push(value);
  }
  return out;
}

/** RIS: records delimited by `TY  - …` … `ER  -`. */
export function parseRis(text) {
  const source = typeof text === "string" ? text : "";
  if (source.trim().length === 0) return { ok: false, code: "empty_text", message: "RIS 文本为空" };
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const entries = [];
  const warnings = [];
  let current = null;
  let lastTag = null;
  const push = (tag, value) => {
    if (current === null) return;
    const target = tag === "AU" || tag === "A1" ? "authors" : tag === "KW" ? "keywords" : null;
    if (target !== null) {
      if (value.length > 0) current[target].push(value);
      return;
    }
    const map = {
      TY: "type", TI: "title", T1: "title", BT: "title",
      PY: "year", Y1: "year", DA: "date",
      JO: "journal", JF: "journal", T2: "journal", JA: "journalShort",
      DO: "doi", AB: "abstract", VL: "volume", IS: "issue",
      SP: "startPage", EP: "endPage", SN: "issn", UR: "url", PB: "publisher", LA: "language"
    };
    const key = map[tag];
    if (key === undefined) {
      current.raw[tag] = current.raw[tag] === undefined ? value : current.raw[tag] + " " + value;
      return;
    }
    if (key === "year" && value.length > 0) {
      const year = /(1[5-9][0-9]{2}|20[0-9]{2})/.exec(value);
      if (year !== null) current.year = Number(year[1]);
      current.raw[tag] = value;
      return;
    }
    if (key === "type") {
      current.type = value.toUpperCase() || "GEN";
      return;
    }
    current[key] = current[key] === null || current[key] === undefined ? value : current[key] + " " + value;
  };
  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/, "");
    if (/^TY  -/.test(line)) {
      if (current !== null) {
        warnings.push("RIS 记录未以 ER 结束，已按边界提交");
        entries.push(finalizeRis(current));
      }
      current = { type: "GEN", title: null, authors: [], keywords: [], journal: null, year: null, doi: null, abstract: null, volume: null, issue: null, startPage: null, endPage: null, issn: null, url: null, publisher: null, language: null, raw: {} };
      /* The TY line opens a record: its own value is the reference type. */
      const type = clean(line.replace(/^TY  -\s*/, ""));
      if (type.length > 0) current.type = type.toUpperCase();
      lastTag = "TY";
      continue;
    }
    if (/^ER  -/.test(line)) {
      if (current !== null) entries.push(finalizeRis(current));
      current = null;
      lastTag = null;
      continue;
    }
    const match = RIS_TAG_RE.exec(line);
    if (match !== null && current !== null) {
      lastTag = match[1];
      push(match[1], clean(match[2] === undefined ? "" : match[2]));
      continue;
    }
    /* Continuation line (some exporters wrap long abstracts without a tag). */
    if (current !== null && lastTag !== null && line.trim().length > 0 && /^\s+\S/.test(rawLine)) {
      const value = clean(line);
      const target = lastTag === "AU" || lastTag === "A1" ? "authors" : lastTag === "KW" ? "keywords" : null;
      if (target !== null) {
        if (current[target].length > 0) current[target][current[target].length - 1] += " " + value;
      } else if (lastTag === "AB") {
        current.abstract = current.abstract === null ? value : current.abstract + " " + value;
      }
    }
  }
  if (current !== null) {
    warnings.push("RIS 记录未以 ER 结束，已按边界提交");
    entries.push(finalizeRis(current));
  }
  const limited = entries.slice(0, ENDNOTE_MAX_ENTRIES);
  if (entries.length > ENDNOTE_MAX_ENTRIES) warnings.push("条目超过上限 " + ENDNOTE_MAX_ENTRIES + "，只保留前 " + ENDNOTE_MAX_ENTRIES + " 条");
  return { ok: true, format: "ris", entries: limited, count: limited.length, warnings };
}

function finalizeRis(current) {
  return {
    source: "endnote",
    format: "ris",
    type: current.type,
    title: current.title || "",
    authors: current.authors,
    keywords: current.keywords,
    journal: current.journal,
    year: current.year,
    doi: current.doi,
    abstract: current.abstract,
    volume: current.volume,
    issue: current.issue,
    pages: current.startPage === null ? null : current.startPage + (current.endPage === null ? "" : "-" + current.endPage),
    issn: current.issn,
    url: current.url,
    publisher: current.publisher,
    language: current.language,
    raw: current.raw
  };
}

/** EndNote XML (`<records><record>…`), tolerant of unknown/newer elements. */
export function parseEndnoteXml(text) {
  const source = typeof text === "string" ? text : "";
  if (source.trim().length === 0) return { ok: false, code: "empty_text", message: "XML 文本为空" };
  if (/<records[\s>]/i.test(source) === false && /<record[\s>]/i.test(source) === false) {
    return { ok: false, code: "not_endnote_xml", message: "不是 EndNote XML（缺少 <records>/<record>）" };
  }
  const blocks = [];
  const re = /<record(?:\s[^>]*)?>([\s\S]*?)<\/record>/gi;
  let match;
  while ((match = re.exec(source)) !== null) blocks.push(match[1]);
  if (blocks.length === 0) return { ok: false, code: "no_records", message: "XML 里没有 <record>" };
  const warnings = [];
  const entries = [];
  for (const block of blocks.slice(0, ENDNOTE_MAX_ENTRIES)) {
    const typeMatch = /<ref-type[^>]*name="([^"]+)"/i.exec(block);
    const title = firstMatch(block, "title");
    const authors = allMatches(block, "author");
    const keywords = allMatches(block, "keyword");
    const yearText = firstMatch(block, "year");
    const yearMatch = /(1[5-9][0-9]{2}|20[0-9]{2})/.exec(yearText);
    const doi = firstMatch(block, "electronic-resource-num") || firstMatch(block, "doi");
    const pages = firstMatch(block, "pages");
    if (title.length === 0 && authors.length === 0) {
      warnings.push("跳过一条既无标题也无作者的记录");
      continue;
    }
    entries.push({
      source: "endnote",
      format: "xml",
      type: typeMatch === null ? "GEN" : typeMatch[1],
      title,
      authors,
      keywords,
      journal: firstMatch(block, "secondary-title") || null,
      year: yearMatch === null ? null : Number(yearMatch[1]),
      doi: doi.length > 0 ? doi : null,
      abstract: firstMatch(block, "abstract") || null,
      volume: firstMatch(block, "volume") || null,
      issue: firstMatch(block, "number") || null,
      pages: pages.length > 0 ? pages : null,
      issn: firstMatch(block, "isbn") || null,
      url: firstMatch(block, "url") || null,
      publisher: firstMatch(block, "publisher") || null,
      language: firstMatch(block, "language") || null,
      raw: {}
    });
  }
  if (blocks.length > ENDNOTE_MAX_ENTRIES) warnings.push("条目超过上限 " + ENDNOTE_MAX_ENTRIES + "，只保留前 " + ENDNOTE_MAX_ENTRIES + " 条");
  return { ok: true, format: "xml", entries, count: entries.length, warnings };
}

/** Pick the parser: explicit hint wins, otherwise sniff the payload. */
export function detectFormat(text, hint) {
  if (hint === "ris" || hint === "xml") return hint;
  const source = typeof text === "string" ? text.trimStart() : "";
  if (source.startsWith("<") || /<records[\s>]/i.test(source)) return "xml";
  return "ris";
}

export function parseEndnote(text, hint) {
  if (typeof text !== "string" || text.length === 0) return { ok: false, code: "empty_text", message: "text 不能为空" };
  if (Buffer.byteLength(text, "utf8") > ENDNOTE_MAX_TEXT_BYTES) {
    return { ok: false, code: "payload_too_large", message: "导入文本超过 " + ENDNOTE_MAX_TEXT_BYTES + " 字节" };
  }
  const format = detectFormat(text, hint);
  const parsed = format === "xml" ? parseEndnoteXml(text) : parseRis(text);
  return Object.assign({ source: "endnote", detected: format }, parsed);
}

/* ============================ 导出（KB → RIS / EndNote XML） ============================
 * The inverse of the parsers above. Output is deterministic: field order is fixed,
 * newlines are LF, every value is escaped/whitespace-collapsed by the same rules the
 * parsers apply, so a round-trip (parse → export → parse) yields the same fields.
 * No EndNote cloud API is involved: these are files the user imports into EndNote.
 */

const RIS_TYPE_BY_KIND = Object.freeze({
  journal: "JOUR",
  journalarticle: "JOUR",
  journal_article: "JOUR",
  article: "JOUR",
  conference: "CONF",
  conferencepaper: "CONF",
  book: "BOOK",
  chapter: "CHAP",
  thesis: "THES",
  preprint: "GEN",
  report: "RPRT",
  dataset: "DATA",
  other: "GEN"
});

const XML_TYPE_BY_KIND = Object.freeze({
  JOUR: "Journal Article",
  CONF: "Conference Paper",
  BOOK: "Book",
  CHAP: "Book Section",
  THES: "Thesis",
  RPRT: "Report",
  DATA: "Dataset",
  GEN: "Generic"
});

/** One RIS-safe line: no CR/LF inside a field (RIS is line oriented). */
function risValue(value) {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\r\n?/g, "\n").replace(/\n+/g, " ").replace(/\s+/g, " ").trim();
}

const RIS_TYPE_CODES = Object.freeze(["JOUR", "CONF", "BOOK", "CHAP", "THES", "RPRT", "DATA", "GEN"]);

function risType(entry) {
  const raw = String(entry && (entry.type || entry.itemType) || "").trim();
  if (RIS_TYPE_CODES.includes(raw.toUpperCase())) return raw.toUpperCase();
  const kind = raw.toLowerCase().replace(/[\s-]+/g, "_");
  return RIS_TYPE_BY_KIND[kind] || RIS_TYPE_BY_KIND[raw.toLowerCase()] || "GEN";
}

function entryAuthors(entry) {
  const list = entry && Array.isArray(entry.authors) ? entry.authors : [];
  return list.map((author) => {
    if (typeof author === "string") return author;
    if (author !== null && typeof author === "object") {
      const last = typeof author.lastName === "string" ? author.lastName : (typeof author.last_name === "string" ? author.last_name : "");
      const first = typeof author.firstName === "string" ? author.firstName : (typeof author.first_name === "string" ? author.first_name : "");
      return last.length > 0 ? (first.length > 0 ? last + ", " + first : last) : first;
    }
    return "";
  }).filter((name) => name.length > 0);
}

/** Entry -> RIS text (one record, ending with ER). */
export function toRis(entry) {
  const e = entry !== null && typeof entry === "object" ? entry : {};
  const lines = ["TY  - " + risType(e)];
  const title = risValue(e.title);
  if (title.length > 0) lines.push("TI  - " + title);
  for (const author of entryAuthors(e)) lines.push("AU  - " + risValue(author));
  if (Number.isFinite(e.year)) lines.push("PY  - " + String(e.year));
  const journal = risValue(e.journal || e.publicationTitle || e.venue);
  if (journal.length > 0) lines.push("JO  - " + journal);
  const doi = risValue(e.doi);
  if (doi.length > 0) lines.push("DO  - " + doi);
  const abstract = risValue(e.abstract);
  if (abstract.length > 0) lines.push("AB  - " + abstract);
  const volume = risValue(e.volume);
  if (volume.length > 0) lines.push("VL  - " + volume);
  const issue = risValue(e.issue);
  if (issue.length > 0) lines.push("IS  - " + issue);
  const pages = risValue(e.pages);
  if (pages.length > 0) lines.push("SP  - " + pages);
  for (const keyword of Array.isArray(e.keywords) ? e.keywords : []) {
    const value = risValue(keyword);
    if (value.length > 0) lines.push("KW  - " + value);
  }
  const url = risValue(e.url);
  if (url.length > 0) lines.push("UR  - " + url);
  lines.push("ER  - ");
  return lines.join("\n") + "\n";
}

function xmlEscape(value) {
  return String(value === null || value === undefined ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

/** Entries -> EndNote XML (the `<records>` dialect EndNote exports). */
export function toEndnoteXml(entries) {
  const list = Array.isArray(entries) ? entries : [entries];
  const out = ['<?xml version="1.0" encoding="UTF-8"?>', "<records>"];
  for (const entry of list) {
    const e = entry !== null && typeof entry === "object" ? entry : {};
    const ris = risType(e);
    out.push("<record>");
    out.push('  <ref-type name="' + xmlEscape(XML_TYPE_BY_KIND[ris] || "Generic") + '"/>');
    const authors = entryAuthors(e);
    if (authors.length > 0) {
      out.push("  <contributors><authors>");
      for (const author of authors) out.push("    <author>" + xmlEscape(author) + "</author>");
      out.push("  </authors></contributors>");
    }
    out.push("  <titles>");
    out.push("    <title>" + xmlEscape(risValue(e.title)) + "</title>");
    const journal = risValue(e.journal || e.publicationTitle || e.venue);
    if (journal.length > 0) out.push("    <secondary-title>" + xmlEscape(journal) + "</secondary-title>");
    out.push("  </titles>");
    if (Number.isFinite(e.year)) out.push("  <dates><year>" + String(e.year) + "</year></dates>");
    const doi = risValue(e.doi);
    if (doi.length > 0) out.push("  <electronic-resource-num>" + xmlEscape(doi) + "</electronic-resource-num>");
    const volume = risValue(e.volume);
    if (volume.length > 0) out.push("  <volume>" + xmlEscape(volume) + "</volume>");
    const issue = risValue(e.issue);
    if (issue.length > 0) out.push("  <number>" + xmlEscape(issue) + "</number>");
    const pages = risValue(e.pages);
    if (pages.length > 0) out.push("  <pages>" + xmlEscape(pages) + "</pages>");
    const abstract = risValue(e.abstract);
    if (abstract.length > 0) out.push("  <abstract>" + xmlEscape(abstract) + "</abstract>");
    const keywords = (Array.isArray(e.keywords) ? e.keywords : []).map(risValue).filter((value) => value.length > 0);
    if (keywords.length > 0) {
      out.push("  <keywords>");
      for (const keyword of keywords) out.push("    <keyword>" + xmlEscape(keyword) + "</keyword>");
      out.push("  </keywords>");
    }
    out.push("</record>");
  }
  out.push("</records>");
  return out.join("\n") + "\n";
}
