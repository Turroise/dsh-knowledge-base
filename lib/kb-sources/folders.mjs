/**
 * · Nested collection/folder helpers shared by Zotero and Mendeley.
 *
 * Both connectors already expose flat lists; this module adds a non-breaking
 * hierarchy projection (parent ids, depth, path, childIds) plus a `tree`
 * array for clients that render nested folders. Existing fields are kept
 * untouched: only additive keys are written.
 */

/** '' / null / false / whitespace mean no parent; otherwise a trimmed id. */
export function normalizeParentId(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function truthyFlag(value) {
  if (value === true || value === 1) return true;
  if (typeof value !== "string") return false;
  const lowered = value.trim().toLowerCase();
  return lowered === "1" || lowered === "true" || lowered === "yes" || lowered === "on";
}

function idOf(row, idKey) {
  const value = row !== null && typeof row === "object" ? row[idKey] : undefined;
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Enrich flat rows with depth/path/childIds and build a tree.
 *   idKey     default "id"
 *   parentKey default "parentId"
 *   nameKey   default "name"
 * Missing parents and cycles are treated as roots (the raw parent field is
 * never rewritten), so orphan rows stay visible instead of vanishing.
 */
export function buildHierarchy(rows, options) {
  const opts = options !== null && typeof options === "object" ? options : {};
  const idKey = typeof opts.idKey === "string" ? opts.idKey : "id";
  const parentKey = typeof opts.parentKey === "string" ? opts.parentKey : "parentId";
  const list = Array.isArray(rows) ? rows.filter((row) => row !== null && typeof row === "object" && idOf(row, idKey) !== null) : [];
  const byId = new Map();
  for (const row of list) {
    const id = idOf(row, idKey);
    if (byId.has(id) === false) byId.set(id, row);
  }
  /* Effective parent: only an existing, non-self parent that does not create a cycle. */
  const effective = new Map();
  for (const row of byId.values()) {
    const id = idOf(row, idKey);
    const raw = normalizeParentId(row[parentKey]);
    if (raw === null || raw === id || byId.has(raw) === false) {
      effective.set(id, null);
      continue;
    }
    /* Walk up to detect cycles (a -> b -> a). */
    let cursor = raw;
    const seen = new Set([id]);
    let cyclic = false;
    while (cursor !== null) {
      if (seen.has(cursor)) { cyclic = true; break; }
      seen.add(cursor);
      const parentRow = byId.get(cursor);
      cursor = parentRow === undefined ? null : normalizeParentId(parentRow[parentKey]);
      if (cursor !== null && byId.has(cursor) === false) cursor = null;
    }
    effective.set(id, cyclic ? null : raw);
  }
  const childrenByParent = new Map();
  for (const id of byId.keys()) {
    const parent = effective.get(id);
    if (parent === null) continue;
    if (childrenByParent.has(parent) === false) childrenByParent.set(parent, []);
    childrenByParent.get(parent).push(id);
  }
  const enriched = [];
  const tree = [];
  const built = new Map();
  function buildNode(id, depth, path, pathNames, stack) {
    const row = byId.get(id);
    const name = typeof row.name === "string" ? row.name : (typeof row.title === "string" ? row.title : id);
    const nextPath = [...path, id];
    const nextNames = [...pathNames, name];
    const kids = (childrenByParent.get(id) || []).filter((childId) => stack.has(childId) === false);
    const childIds = [...kids];
    const node = {
      ...row,
      depth,
      path: nextPath,
      pathNames: nextNames,
      childIds,
      children: []
    };
    built.set(id, node);
    const nextStack = new Set(stack);
    nextStack.add(id);
    for (const childId of kids) node.children.push(buildNode(childId, depth + 1, nextPath, nextNames, nextStack));
    return node;
  }
  const roots = [];
  for (const id of byId.keys()) if (effective.get(id) === null) roots.push(id);
  for (const rootId of roots) tree.push(buildNode(rootId, 0, [], [], new Set()));
  /* Preserve original order in the flat list; tree nodes carry children, flat rows do not. */
  for (const row of list) {
    const id = idOf(row, idKey);
    const node = built.get(id);
    if (node === undefined) continue;
    const flat = { ...row, depth: node.depth, path: node.path, pathNames: node.pathNames, childIds: node.childIds };
    enriched.push(flat);
  }
  return { rows: enriched, tree };
}

/** Descendant ids of `rootId` (inclusive), breadth-first, cycle-safe. */
export function descendantIds(rows, rootId, options) {
  const opts = options !== null && typeof options === "object" ? options : {};
  const idKey = typeof opts.idKey === "string" ? opts.idKey : "id";
  const parentKey = typeof opts.parentKey === "string" ? opts.parentKey : "parentId";
  const list = Array.isArray(rows) ? rows : [];
  const childrenByParent = new Map();
  const known = new Set();
  for (const row of list) {
    const id = idOf(row, idKey);
    if (id === null) continue;
    known.add(id);
  }
  for (const row of list) {
    const id = idOf(row, idKey);
    const parent = normalizeParentId(row[parentKey]);
    if (id === null || parent === null || parent === id || known.has(parent) === false) continue;
    if (childrenByParent.has(parent) === false) childrenByParent.set(parent, []);
    childrenByParent.get(parent).push(id);
  }
  if (typeof rootId !== "string" || rootId.length === 0) return [];
  const order = [];
  const seen = new Set();
  const queue = [rootId];
  while (queue.length > 0) {
    const current = queue.shift();
    if (seen.has(current)) continue;
    seen.add(current);
    order.push(current);
    for (const child of childrenByParent.get(current) || []) if (seen.has(child) === false) queue.push(child);
  }
  return order;
}

/** Ancestor path [root, ..., id] for one row (or null when id is unknown). */
export function ancestorPath(rows, id, options) {
  const opts = options !== null && typeof options === "object" ? options : {};
  const idKey = typeof opts.idKey === "string" ? opts.idKey : "id";
  const parentKey = typeof opts.parentKey === "string" ? opts.parentKey : "parentId";
  if (typeof id !== "string" || id.length === 0) return null;
  const byId = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const rowId = idOf(row, idKey);
    if (rowId !== null && byId.has(rowId) === false) byId.set(rowId, row);
  }
  if (byId.has(id) === false) return null;
  const path = [];
  const seen = new Set();
  let cursor = id;
  while (cursor !== null) {
    if (seen.has(cursor) || byId.has(cursor) === false) break;
    seen.add(cursor);
    path.unshift(cursor);
    const row = byId.get(cursor);
    const parent = normalizeParentId(row[parentKey]);
    cursor = parent !== null && parent !== cursor ? parent : null;
  }
  return path;
}
