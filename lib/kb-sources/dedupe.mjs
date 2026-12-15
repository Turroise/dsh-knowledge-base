/**
 * · 文献源确定性去重（纯函数，零 LLM、不读网络、不写盘）。
 *
 * 规则冻结（设计说明）：
 *  - DOI：去 doi.org / doi: 前缀并小写，仅接受 10.xxxx/ 前缀；无效 DOI 当缺失；
 *    双方 DOI 都有效且不等 → distinct，不再做标题匹配。
 *  - 标题：NFKC、去软连字符/零宽字符、折叠标点与空白；仅精确归一全等（不做子串/模糊）；
 *    长度 ≥30 字符时标题全等即可匹配（若双方年份/首作者都有且冲突 → ambiguous 不猜）；
 *    长度 <30 时必须首作者 + 年份都匹配才匹配。
 *  - 首作者：取姓氏（"Last, First" 取逗号前，"First Last" 取最后一段）归一化。
 *  - 多个候选 / 重复 DOI / 命名冲突 → ambiguous，绝不挑一个猜。
 */

export const MIN_TITLE_MATCH_CHARS = 30;

const YEAR_RE = /(?:^|\D)(1[5-9]\d{2}|20\d{2})(?:\D|$)/;

/** Normalize a DOI or return null when it is not a valid 10.xxxx/... DOI. */
export function normalizeDoi(value) {
  if (typeof value !== "string") return null;
  let text = value.trim();
  if (text.length === 0) return null;
  text = text.replace(/^doi:\s*/i, "").trim();
  text = text.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "").trim();
  text = text.replace(/^doi\.org\//i, "").trim();
  text = text.replace(/[\s.,;:)\]}'"]+$/, "").trim();
  const lower = text.toLowerCase();
  return /^10\.\d{4,9}\/\S+$/.test(lower) ? lower : null;
}

/** NFKC + strip soft hyphens/zero-width + lowercase + collapse punctuation/space. */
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

function authorString(value) {
  if (typeof value === "string") return value;
  if (value === null || typeof value !== "object") return "";
  const last = typeof value.lastName === "string" ? value.lastName
    : (typeof value.last_name === "string" ? value.last_name
      : (typeof value.family === "string" ? value.family : (typeof value.name === "string" ? value.name : "")));
  const first = typeof value.firstName === "string" ? value.firstName
    : (typeof value.first_name === "string" ? value.first_name
      : (typeof value.given === "string" ? value.given : ""));
  if (last.length > 0 && first.length > 0) return last + ", " + first;
  return last || first;
}

function normalizeAuthors(value) {
  let list = [];
  if (Array.isArray(value)) list = value;
  else if (typeof value === "string" && value.trim().length > 0) list = [value];
  else if (value !== null && typeof value === "object") list = [value];
  return list.map(authorString).map((name) => name.trim()).filter((name) => name.length > 0);
}

/** Last-name-ish key of the first author ("Last, First" -> last; "First Last" -> last). */
export function normalizeFirstAuthor(value) {
  let raw = "";
  if (Array.isArray(value)) {
    const names = normalizeAuthors(value);
    raw = names.length > 0 ? names[0] : "";
  } else if (value !== null && typeof value === "object") {
    raw = authorString(value);
  } else if (typeof value === "string") {
    raw = value;
  }
  const text = raw.trim();
  if (text.length === 0) return "";
  const comma = text.indexOf(",");
  if (comma >= 0) return normalizeTitle(text.slice(0, comma));
  const parts = text.split(/\s+/).filter((part) => part.length > 0);
  return normalizeTitle(parts.length === 0 ? "" : parts[parts.length - 1]);
}

/** 4-digit year 1500-2099 else null. */
export function normalizeYear(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    const year = Math.trunc(value);
    return year >= 1500 && year <= 2099 ? year : null;
  }
  if (typeof value !== "string") return null;
  const match = YEAR_RE.exec(value.trim());
  return match === null ? null : Number(match[1]);
}

function rawDoiOf(item) {
  if (item === null || typeof item !== "object") return null;
  if (typeof item.doi === "string") return item.doi;
  if (typeof item.DOI === "string") return item.DOI;
  if (item.identifiers !== null && typeof item.identifiers === "object" && typeof item.identifiers.doi === "string") return item.identifiers.doi;
  return null;
}

function deriveKey(item, doi, normTitle) {
  if (typeof item.key === "string" && item.key.length > 0) return item.key;
  if (typeof item.id === "string" && item.id.length > 0) return item.id;
  if (typeof item.citekey === "string" && item.citekey.length > 0) return item.citekey;
  if (doi) return "doi:" + doi;
  if (normTitle) return "title:" + normTitle.slice(0, 64);
  return null;
}

/** Normalize one document row; preserves all original fields and adds canonical ones. */
export function normalizePaper(input, fallbackKey) {
  const item = input !== null && typeof input === "object" && !Array.isArray(input) ? input : {};
  const title = typeof item.title === "string" ? item.title.trim() : "";
  const rawDoi = rawDoiOf(item);
  const doi = normalizeDoi(rawDoi);
  const normTitle = normalizeTitle(title);
  const year = normalizeYear(item.year !== undefined && item.year !== null ? item.year : (item.date !== undefined ? item.date : item.published));
  const authors = normalizeAuthors(item.authors !== undefined ? item.authors : item.creators);
  const firstAuthor = normalizeFirstAuthor(item.firstAuthor !== undefined ? item.firstAuthor : (item.first_author !== undefined ? item.first_author : authors));
  const key = deriveKey(item, doi, normTitle) || (typeof fallbackKey === "string" ? fallbackKey : null);
  return { ...item, key, title, doi, rawDoi: typeof rawDoi === "string" ? rawDoi : null, normTitle, year, authors, firstAuthor };
}

function normalizeList(items, prefix) {
  const raw = Array.isArray(items) ? items : [];
  const used = new Set();
  return raw.map((entry, index) => {
    const normalized = normalizePaper(entry, prefix + ":" + index);
    let key = normalized.key || (prefix + ":" + index);
    if (used.has(key)) key = key + "#" + index;
    used.add(key);
    return { ...normalized, key };
  });
}

/**
 * Compare one local/candidate pair.
 * @returns {{match:"same"|"distinct"|"ambiguous", by:"doi"|"title"|"title+author+year"|null, reason?:string}}
 */
export function matchPair(left, right) {
  const a = normalizePaper(left);
  const b = normalizePaper(right);
  if (a.doi !== null && b.doi !== null) {
    if (a.doi === b.doi) return { match: "same", by: "doi" };
    return { match: "distinct", by: null, reason: "doi_conflict" };
  }
  if (a.normTitle.length === 0 || b.normTitle.length === 0 || a.normTitle !== b.normTitle) {
    return { match: "distinct", by: null };
  }
  if (a.year !== null && b.year !== null && a.year !== b.year) return { match: "ambiguous", by: null, reason: "year_conflict" };
  if (a.firstAuthor.length > 0 && b.firstAuthor.length > 0 && a.firstAuthor !== b.firstAuthor) {
    return { match: "ambiguous", by: null, reason: "author_conflict" };
  }
  if (a.normTitle.length >= MIN_TITLE_MATCH_CHARS) return { match: "same", by: "title" };
  if (a.year !== null && b.year !== null && a.firstAuthor.length > 0 && b.firstAuthor.length > 0) {
    return { match: "same", by: "title+author+year" };
  }
  return { match: "distinct", by: null, reason: "title_too_short" };
}

function pushMap(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

/** Build DOI + normalized-title indexes; duplicate values are kept as arrays. */
export function buildIndex(items) {
  const list = normalizeList(items, "item");
  const byDoi = new Map();
  const byTitle = new Map();
  for (const item of list) {
    if (item.doi !== null) pushMap(byDoi, item.doi, item);
    if (item.normTitle.length > 0) pushMap(byTitle, item.normTitle, item);
  }
  const duplicateDois = [...byDoi.entries()].filter(([, rows]) => rows.length > 1).map(([key]) => key).sort();
  const duplicateTitles = [...byTitle.entries()].filter(([, rows]) => rows.length > 1).map(([key]) => key).sort();
  return { items: list, byDoi, byTitle, duplicateDois, duplicateTitles };
}

function uniqueByKey(rows) {
  const seen = new Set();
  const out = [];
  for (const row of rows) {
    if (!row || seen.has(row.key)) continue;
    seen.add(row.key);
    out.push(row);
  }
  return out;
}

function candidateSummary(item) {
  return { key: item.key, title: item.title, doi: item.doi, year: item.year };
}

/**
 * Classify one candidate against an index. Never guesses:
 * matched (unique + matchedBy/matchedKey/matchedItem) | ambiguous (candidates/reason) | none.
 */
export function classify(candidate, index) {
  const item = normalizePaper(candidate, "candidate");
  const idx = index !== null && typeof index === "object" && index.byDoi instanceof Map && index.byTitle instanceof Map
    ? index
    : buildIndex(index);
  if (item.doi !== null) {
    const doiHits = uniqueByKey(idx.byDoi.get(item.doi) || []);
    if (doiHits.length === 1) {
      return { status: "matched", matchedBy: "doi", matchedKey: doiHits[0].key, matchedItem: doiHits[0], candidate: item };
    }
    if (doiHits.length > 1) {
      return { status: "ambiguous", reason: "duplicate_doi", candidates: doiHits, candidate: item };
    }
    if (item.normTitle.length === 0) return { status: "none", candidate: item };
    const titleHits = uniqueByKey(idx.byTitle.get(item.normTitle) || []);
    const evaluated = titleHits.map((target) => ({ target, pair: matchPair(item, target) }));
    const same = evaluated.filter((entry) => entry.pair.match === "same");
    if (same.length === 1) {
      return { status: "matched", matchedBy: same[0].pair.by, matchedKey: same[0].target.key, matchedItem: same[0].target, candidate: item };
    }
    if (same.length > 1) {
      return { status: "ambiguous", reason: "multiple_matches", candidates: same.map((entry) => entry.target), candidate: item };
    }
    const amb = evaluated.filter((entry) => entry.pair.match === "ambiguous");
    if (amb.length > 0) {
      return { status: "ambiguous", reason: amb[0].pair.reason || "title_conflict", candidates: amb.map((entry) => entry.target), candidate: item };
    }
    return { status: "none", candidate: item };
  }
  if (item.normTitle.length === 0) return { status: "none", candidate: item };
  const titleHits = uniqueByKey(idx.byTitle.get(item.normTitle) || []);
  const evaluated = titleHits.map((target) => ({ target, pair: matchPair(item, target) }));
  const same = evaluated.filter((entry) => entry.pair.match === "same");
  if (same.length === 1) {
    return { status: "matched", matchedBy: same[0].pair.by, matchedKey: same[0].target.key, matchedItem: same[0].target, candidate: item };
  }
  if (same.length > 1) {
    return { status: "ambiguous", reason: "multiple_matches", candidates: same.map((entry) => entry.target), candidate: item };
  }
  const amb = evaluated.filter((entry) => entry.pair.match === "ambiguous");
  if (amb.length > 0) {
    return { status: "ambiguous", reason: amb[0].pair.reason || "title_conflict", candidates: amb.map((entry) => entry.target), candidate: item };
  }
  return { status: "none", candidate: item };
}

function cmpKey(a, b) {
  return String(a || "").localeCompare(String(b || ""));
}

/**
 * Compare the local KB library and a cloud/source library.
 * Returns {localTotal, cloudTotal, local, cloud, both, localOnly, cloudOnly, ambiguous, conflicts};
 * every item in local/cloud carries status local_only|cloud_only|both|ambiguous.
 */
export function compareLibraries(localItems, cloudItems) {
  const localList = normalizeList(localItems, "local");
  const cloudList = normalizeList(cloudItems, "cloud");
  const localIndex = buildIndex(localList);
  const cloudIndex = buildIndex(cloudList);
  const localResults = new Map();
  const cloudResults = new Map();
  for (const item of localList) localResults.set(item.key, classify(item, cloudIndex));
  for (const item of cloudList) cloudResults.set(item.key, classify(item, localIndex));
  const localStatus = new Map();
  const cloudStatus = new Map();
  const both = [];
  const bothSeen = new Set();
  const ambiguous = [];
  const ambiguousSeen = new Set();
  const cloudByKey = new Map(cloudList.map((item) => [item.key, item]));
  const localByKey = new Map(localList.map((item) => [item.key, item]));
  const markAmbiguous = (entry) => {
    const id = JSON.stringify([entry.side || "", entry.localKey || "", entry.cloudKey || "", entry.reason || ""]);
    if (ambiguousSeen.has(id)) return;
    ambiguousSeen.add(id);
    ambiguous.push(entry);
  };
  for (const local of localList) {
    const result = localResults.get(local.key);
    if (result.status === "matched") {
      const cloud = cloudByKey.get(result.matchedKey);
      const back = cloudResults.get(result.matchedKey);
      const mutual = cloud !== undefined && back !== undefined && back.status === "matched" && back.matchedKey === local.key;
      if (mutual) {
        const pairId = local.key + "\u0000" + cloud.key;
        if (!bothSeen.has(pairId)) {
          bothSeen.add(pairId);
          const matchedBy = result.matchedBy === "doi" || back.matchedBy === "doi" ? "doi" : result.matchedBy;
          both.push({
            localKey: local.key,
            cloudKey: cloud.key,
            matchedBy,
            title: local.title || cloud.title,
            doi: local.doi || cloud.doi
          });
          localStatus.set(local.key, { status: "both", matchedBy, matchedKey: cloud.key });
          cloudStatus.set(cloud.key, { status: "both", matchedBy: back.matchedBy, matchedKey: local.key });
        }
      } else {
        markAmbiguous({
          side: "local",
          localKey: local.key,
          cloudKey: result.matchedKey,
          reason: back !== undefined && back.status === "ambiguous" ? back.reason : "asymmetric_match",
          candidates: (back && Array.isArray(back.candidates) ? back.candidates : (cloud ? [cloud] : [])).map(candidateSummary)
        });
        localStatus.set(local.key, { status: "ambiguous", reason: "asymmetric_match", matchedKey: result.matchedKey });
        if (cloud !== undefined) cloudStatus.set(cloud.key, { status: "ambiguous", reason: "asymmetric_match", matchedKey: local.key });
      }
    } else if (result.status === "ambiguous") {
      markAmbiguous({
        side: "local",
        localKey: local.key,
        reason: result.reason || "ambiguous",
        candidates: (result.candidates || []).map(candidateSummary)
      });
      localStatus.set(local.key, { status: "ambiguous", reason: result.reason || "ambiguous" });
    }
  }
  for (const cloud of cloudList) {
    const result = cloudResults.get(cloud.key);
    if (result.status === "matched") {
      const local = localByKey.get(result.matchedKey);
      const back = localResults.get(result.matchedKey);
      const mutual = local !== undefined && back !== undefined && back.status === "matched" && back.matchedKey === cloud.key;
      if (mutual) {
        const pairId = local.key + "\u0000" + cloud.key;
        if (!bothSeen.has(pairId)) {
          bothSeen.add(pairId);
          const matchedBy = result.matchedBy === "doi" || back.matchedBy === "doi" ? "doi" : result.matchedBy;
          both.push({
            localKey: local.key,
            cloudKey: cloud.key,
            matchedBy,
            title: local.title || cloud.title,
            doi: local.doi || cloud.doi
          });
          localStatus.set(local.key, { status: "both", matchedBy: back.matchedBy, matchedKey: cloud.key });
          cloudStatus.set(cloud.key, { status: "both", matchedBy: result.matchedBy, matchedKey: local.key });
        }
      } else {
        markAmbiguous({
          side: "cloud",
          localKey: result.matchedKey,
          cloudKey: cloud.key,
          reason: back !== undefined && back.status === "ambiguous" ? back.reason : "asymmetric_match",
          candidates: (back && Array.isArray(back.candidates) ? back.candidates : (local ? [local] : [])).map(candidateSummary)
        });
        cloudStatus.set(cloud.key, { status: "ambiguous", reason: "asymmetric_match", matchedKey: result.matchedKey });
        if (local !== undefined) localStatus.set(local.key, { status: "ambiguous", reason: "asymmetric_match", matchedKey: cloud.key });
      }
    } else if (result.status === "ambiguous") {
      markAmbiguous({
        side: "cloud",
        cloudKey: cloud.key,
        reason: result.reason || "ambiguous",
        candidates: (result.candidates || []).map(candidateSummary)
      });
      cloudStatus.set(cloud.key, { status: "ambiguous", reason: result.reason || "ambiguous" });
    }
  }
  const withStatus = (item, map, fallback) => {
    const state = map.get(item.key) || { status: fallback };
    return { ...item, ...state, status: state.status };
  };
  const local = localList.map((item) => withStatus(item, localStatus, "local_only"));
  const cloud = cloudList.map((item) => withStatus(item, cloudStatus, "cloud_only"));
  const localOnly = local.filter((item) => item.status === "local_only");
  const cloudOnly = cloud.filter((item) => item.status === "cloud_only");
  const conflicts = [];
  for (const item of localList) {
    if (item.doi === null || item.normTitle.length === 0) continue;
    for (const other of cloudIndex.byTitle.get(item.normTitle) || []) {
      if (other.doi !== null && other.doi !== item.doi) {
        conflicts.push({
          localKey: item.key,
          cloudKey: other.key,
          localDoi: item.doi,
          cloudDoi: other.doi,
          title: item.title || other.title,
          reason: "doi_differs_title_same"
        });
      }
    }
  }
  both.sort((a, b) => cmpKey(a.localKey, b.localKey) || cmpKey(a.cloudKey, b.cloudKey));
  localOnly.sort((a, b) => cmpKey(a.key, b.key));
  cloudOnly.sort((a, b) => cmpKey(a.key, b.key));
  ambiguous.sort((a, b) => cmpKey(a.localKey || a.cloudKey, b.localKey || b.cloudKey) || cmpKey(a.cloudKey, b.cloudKey) || cmpKey(a.reason, b.reason));
  conflicts.sort((a, b) => cmpKey(a.localKey, b.localKey) || cmpKey(a.cloudKey, b.cloudKey));
  return {
    localTotal: local.length,
    cloudTotal: cloud.length,
    local,
    cloud,
    both,
    localOnly,
    cloudOnly,
    ambiguous,
    conflicts
  };
}

/**
 * Find selected items that already exist in targetItems (authoritative preflight).
 * Returns {duplicates:[{key,title,doi,matchedKey,matchedBy,matchedTitle,matchedDoi}], ambiguous:[...]}.
 */
export function findDuplicates(selectedItems, targetItems) {
  const selected = normalizeList(selectedItems, "selected");
  const targetIndex = buildIndex(targetItems);
  const duplicates = [];
  const ambiguous = [];
  for (const item of selected) {
    const result = classify(item, targetIndex);
    if (result.status === "matched") {
      const target = result.matchedItem;
      duplicates.push({
        key: item.key,
        title: item.title,
        doi: item.doi,
        matchedKey: target.key,
        matchedBy: result.matchedBy,
        matchedTitle: target.title,
        matchedDoi: target.doi
      });
    } else if (result.status === "ambiguous") {
      ambiguous.push({
        key: item.key,
        title: item.title,
        doi: item.doi,
        reason: result.reason || "ambiguous",
        candidates: (result.candidates || []).map(candidateSummary)
      });
    }
  }
  duplicates.sort((a, b) => cmpKey(a.key, b.key));
  ambiguous.sort((a, b) => cmpKey(a.key, b.key));
  return { duplicates, ambiguous };
}
