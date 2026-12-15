/**
 * Lightweight standalone graph.
 *
 * The DSH graph tab is a full reactive component; this module is the independent
 * canvas counterpart: one canvas, one side panel, no layout that overflows the
 * viewport. It deliberately starts from the *tracked* subgraph so the first
 * screen is readable at 600 nodes / 7,591 edges, and keeps "show all" one click
 * away for orientation.
 */

const TYPE_COLOR = {
  paper: "#315f8f",
  author: "#2f7a5e",
  institution: "#7b7f75"
};
const EDGE_COLOR = {
  AUTHORED: "#7d9c8c",
  CORRESPONDING_AUTHOR_OF: "#b8892e",
  CO_CORRESPONDING_AUTHOR_OF: "#b8892e",
  FIRST_AUTHOR_OF: "#b8892e",
  CO_FIRST_AUTHOR_OF: "#b8892e",
  COAUTHORED_WITH: "#c9c4b5",
  AFFILIATED_WITH: "#9b8fb0",
  SHARES_TOPIC_WITH: "#d7b27a",
  VERSION_OF: "#8c6d9e"
};
const ROLE_TYPES = new Set(["CORRESPONDING_AUTHOR_OF", "CO_CORRESPONDING_AUTHOR_OF", "FIRST_AUTHOR_OF", "CO_FIRST_AUTHOR_OF"]);

function hashString(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function seeded(value, salt = 0) {
  const n = hashString(value + ":" + salt);
  return (n % 10000) / 10000;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function nodeRadius(node) {
  const degree = Number(node.degree) || 0;
  const base = 3.2 + Math.sqrt(degree) * 0.42;
  return Math.min(node.type === "paper" ? 10 : 9, base + (node.tracking?.enabled ? 1.2 : 0));
}

function edgeScore(edge) {
  const score = Number(edge.score);
  return Number.isFinite(score) ? score : 0;
}

function isRoleEdge(edge) {
  return ROLE_TYPES.has(edge.type);
}

function truncate(value, max) {
  const raw = String(value ?? "");
  return raw.length > max ? `${raw.slice(0, max - 1)}…` : raw;
}

export function initGraphTab({ canvas, side, badge, hint, data, onOpenNode }) {
  const ctx = canvas.getContext("2d");
  const nodes = Array.isArray(data.nodes) ? data.nodes : [];
  const edges = Array.isArray(data.edges) ? data.edges : [];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const adjacency = new Map();
  for (const edge of edges) {
    if (!adjacency.has(edge.from)) adjacency.set(edge.from, []);
    if (!adjacency.has(edge.to)) adjacency.set(edge.to, []);
    adjacency.get(edge.from).push(edge);
    adjacency.get(edge.to).push(edge);
  }

  const view = {
    width: 640,
    height: 500,
    dpr: window.devicePixelRatio || 1,
    scale: 1,
    tx: 0,
    ty: 0
  };
  const state = {
    mode: "tracked",
    visible: new Set(),
    visibleNodes: [],
    visibleEdges: [],
    selectedId: null,
    hoverId: null,
    dragging: false,
    dragMoved: 0,
    dragStart: null,
    raf: 0,
    alive: true,
    iterations: 0
  };
  const positions = new Map();

  function seedPositions(list) {
    for (const node of list) {
      if (positions.has(node.id) && state.mode === "all") continue;
      const band = node.type === "paper" ? -320 : node.type === "institution" ? 300 : 0;
      const spread = node.type === "paper" ? 180 : node.type === "institution" ? 150 : 210;
      positions.set(node.id, {
        x: band + (seeded(node.id, 1) - 0.5) * spread + (node.tracking?.enabled ? 40 : 0),
        y: (seeded(node.id, 2) - 0.5) * spread * 1.6,
        vx: 0,
        vy: 0
      });
    }
  }

  function trackedCore() {
    const trackedAuthors = nodes.filter((node) => node.type === "author" && node.tracking?.enabled === true);
    const trackedIds = new Set(nodes.filter((node) => node.tracking?.enabled === true).map((node) => node.id));
    const visited = new Set(trackedIds);
    const topCoauthors = new Set();
    const paperIds = new Set();
    for (const author of trackedAuthors) {
      const links = adjacency.get(author.id) || [];
      const coauthors = links
        .filter((edge) => edge.type === "COAUTHORED_WITH")
        .map((edge) => ({ id: edge.from === author.id ? edge.to : edge.from, score: edgeScore(edge) }))
        .filter((entry) => byId.has(entry.id))
        .sort((a, b) => b.score - a.score)
        .slice(0, 14);
      for (const entry of coauthors) topCoauthors.add(entry.id);
      for (const edge of links) {
        if (edge.type === "AUTHORED" || isRoleEdge(edge)) {
          const other = edge.from === author.id ? edge.to : edge.from;
          const node = byId.get(other);
          if (node?.type === "paper") paperIds.add(other);
        }
      }
    }
    for (const id of trackedIds) visited.add(id);
    for (const id of topCoauthors) visited.add(id);
    for (const id of paperIds) visited.add(id);
    // Institutions attached to tracked authors or their papers.
    for (const node of nodes) {
      if (node.type !== "institution") continue;
      const links = adjacency.get(node.id) || [];
      if (links.some((edge) => visited.has(edge.from) || visited.has(edge.to))) visited.add(node.id);
    }
    // Keep only nodes that are tracked, top coauthors, papers, or institutions.
    const keep = new Set([...trackedIds, ...topCoauthors, ...paperIds]);
    for (const node of nodes) if (node.type === "institution" && visited.has(node.id)) keep.add(node.id);
    return keep;
  }

  function buildVisible(mode) {
    const keep = mode === "all" ? new Set(nodes.map((node) => node.id)) : trackedCore();
    const list = nodes.filter((node) => keep.has(node.id));
    const edgeList = edges.filter((edge) => keep.has(edge.from) && keep.has(edge.to) && (
      mode === "all" || edge.type !== "COAUTHORED_WITH" || edgeScore(edge) >= 0.58 || (byId.get(edge.from)?.tracking?.enabled === true && byId.get(edge.to)?.tracking?.enabled === true)
    ));
    state.visible = keep;
    state.visibleNodes = list;
    state.visibleEdges = edgeList;
    seedPositions(list);
    updateBadge();
    return { list, edgeList };
  }

  function updateBadge() {
    if (!badge) return;
    const label = state.mode === "tracked" ? "已追踪视图" : "全部节点";
    badge.textContent = `${label} · ${state.visibleNodes.length} nodes · ${state.visibleEdges.length} edges`;
  }

  function ensureSize() {
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(120, rect.width);
    const height = Math.max(120, rect.height);
    const dpr = window.devicePixelRatio || 1;
    if (view.width === width && view.height === height && view.dpr === dpr) return false;
    view.width = width;
    view.height = height;
    view.dpr = dpr;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    return true;
  }

  function fit() {
    if (state.visibleNodes.length === 0) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const labelCandidates = [];
    for (const node of state.visibleNodes) {
      const pos = positions.get(node.id);
      if (!pos) continue;
      minX = Math.min(minX, pos.x);
      maxX = Math.max(maxX, pos.x);
      minY = Math.min(minY, pos.y);
      maxY = Math.max(maxY, pos.y);
    }
    if (!Number.isFinite(minX)) return;
    const padding = 46;
    const bw = Math.max(40, maxX - minX);
    const bh = Math.max(40, maxY - minY);
    const scale = clamp(Math.min((view.width - padding * 2) / bw, (view.height - padding * 2) / bh), 0.12, 2.6);
    view.scale = scale;
    view.tx = view.width / 2 - ((minX + maxX) / 2) * scale;
    view.ty = view.height / 2 - ((minY + maxY) / 2) * scale;
    draw();
  }

  function zoomBy(factor) {
    const cx = view.width / 2;
    const cy = view.height / 2;
    const next = clamp(view.scale * factor, 0.08, 6);
    const wx = (cx - view.tx) / view.scale;
    const wy = (cy - view.ty) / view.scale;
    view.scale = next;
    view.tx = cx - wx * next;
    view.ty = cy - wy * next;
    draw();
  }

  function focus(node) {
    if (!node) return;
    const pos = positions.get(node.id);
    if (!pos) return;
    view.tx = view.width / 2 - pos.x * view.scale;
    view.ty = view.height / 2 - pos.y * view.scale;
    draw();
  }

  function toWorld(sx, sy) {
    return { x: (sx - view.tx) / view.scale, y: (sy - view.ty) / view.scale };
  }

  function hitTest(sx, sy) {
    const point = toWorld(sx, sy);
    let best = null;
    let bestDistance = Infinity;
    const labelCandidates = [];
    for (const node of state.visibleNodes) {
      const pos = positions.get(node.id);
      if (!pos) continue;
      const r = nodeRadius(node) + 5;
      const dx = point.x - pos.x;
      const dy = point.y - pos.y;
      const distance = Math.hypot(dx, dy);
      if (distance <= r && distance < bestDistance) {
        best = node;
        bestDistance = distance;
      }
    }
    return best;
  }

  function draw() {
    if (!state.alive) return;
    ensureSize();
    const dpr = view.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, view.width, view.height);

    // Soft paper texture: a few deterministic dots, cheap and print-like.
    ctx.save();
    ctx.fillStyle = "rgba(80, 74, 60, .055)";
    for (let index = 0; index < 80; index += 1) {
      const x = (index * 149) % view.width;
      const y = (index * 83) % view.height;
      ctx.fillRect(x, y, 0.8, 0.8);
    }
    ctx.restore();

    ctx.save();
    ctx.translate(view.tx, view.ty);
    ctx.scale(view.scale, view.scale);

    for (const edge of state.visibleEdges) {
      const a = positions.get(edge.from);
      const b = positions.get(edge.to);
      if (!a || !b) continue;
      if (!state.visible.has(edge.from) || !state.visible.has(edge.to)) continue;
      const selected = state.selectedId !== null && (edge.from === state.selectedId || edge.to === state.selectedId);
      const role = isRoleEdge(edge);
      ctx.strokeStyle = EDGE_COLOR[edge.type] || "#c9c4b5";
      ctx.globalAlpha = selected ? 0.85 : role ? 0.46 : clamp(0.1 + edgeScore(edge) * 0.18, 0.1, 0.38);
      ctx.lineWidth = (selected ? 1.8 : role ? 1.0 : 0.7) / Math.max(0.5, view.scale);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    const labelCandidates = [];
    for (const node of state.visibleNodes) {
      const pos = positions.get(node.id);
      if (!pos) continue;
      const radius = nodeRadius(node);
      const color = TYPE_COLOR[node.type] || "#6f776f";
      const selected = node.id === state.selectedId;
      const hovered = node.id === state.hoverId;
      ctx.fillStyle = color;
      ctx.strokeStyle = selected ? "#b8892e" : node.tracking?.enabled ? "#8a6324" : "rgba(255,255,255,.92)";
      ctx.lineWidth = (selected ? 2.2 : node.tracking?.enabled ? 1.5 : 0.9) / Math.max(0.5, view.scale);
      ctx.beginPath();
      if (node.type === "author") {
        ctx.arc(pos.x, pos.y, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else if (node.type === "institution") {
        const half = radius * 0.9;
        ctx.rect(pos.x - half, pos.y - half, half * 2, half * 2);
        ctx.fill();
        ctx.stroke();
      } else {
        const width = radius * 1.45;
        const height = radius * 1.75;
        ctx.rect(pos.x - width / 2, pos.y - height / 2, width, height);
        ctx.fillStyle = "rgba(251,250,246,.95)";
        ctx.fill();
        ctx.strokeStyle = selected ? "#b8892e" : color;
        ctx.lineWidth = (selected ? 2 : 1.2) / Math.max(0.5, view.scale);
        ctx.stroke();
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.55;
        ctx.beginPath();
        ctx.moveTo(pos.x - width * 0.28, pos.y - height * 0.12);
        ctx.lineTo(pos.x + width * 0.28, pos.y - height * 0.12);
        ctx.moveTo(pos.x - width * 0.28, pos.y + height * 0.12);
        ctx.lineTo(pos.x + width * 0.28, pos.y + height * 0.12);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      if (node.tracking?.enabled) {
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, radius + 2.5, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(184,137,46,.55)";
        ctx.lineWidth = 1 / Math.max(0.5, view.scale);
        ctx.stroke();
      }
      if (hovered && !selected) {
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, radius + 4, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(31,94,78,.55)";
        ctx.lineWidth = 1 / Math.max(0.5, view.scale);
        ctx.stroke();
      }
      const showLabel = selected || node.tracking?.enabled || (view.scale > 0.75 && Number(node.degree) >= 30);
      if (showLabel) labelCandidates.push({ node, pos, radius });
    }
    ctx.restore();
    drawScreenLabels(labelCandidates);
  }

  function drawScreenLabels(candidates) {
    candidates.sort((a, b) => {
      const rank = (entry) => (entry.node.id === state.selectedId ? 1000 : 0) + (entry.node.tracking?.enabled ? 300 : 0) + Number(entry.node.degree || 0);
      return rank(b) - rank(a);
    });
    const occupied = [];
    ctx.save();
    ctx.font = '500 10.5px "Noto Sans SC", Inter, sans-serif';
    for (const { node, pos, radius } of candidates.slice(0, 70)) {
      const sx = pos.x * view.scale + view.tx;
      const sy = pos.y * view.scale + view.ty;
      if (sx < -80 || sy < -20 || sx > view.width + 20 || sy > view.height + 20) continue;
      const label = truncate(node.label || node.id, 32);
      const weight = node.tracking?.enabled || node.id === state.selectedId ? 600 : 500;
      ctx.font = `${weight} 10.5px "Noto Sans SC", Inter, sans-serif`;
      const width = ctx.measureText(label).width;
      const box = { x: sx + radius * view.scale + 5, y: sy - 8, w: width + 8, h: 15 };
      if (box.x + box.w > view.width - 4) box.x = sx - radius * view.scale - 5 - width - 8;
      const hit = occupied.some((other) => !(box.x + box.w < other.x || box.x > other.x + other.w || box.y + box.h < other.y || box.y > other.y + other.h));
      if (hit) continue;
      occupied.push(box);
      ctx.fillStyle = "rgba(251,250,246,.88)";
      if (typeof ctx.roundRect === "function") {
        ctx.beginPath();
        ctx.roundRect(box.x - 3, box.y, box.w, box.h, 3);
        ctx.fill();
      } else {
        ctx.fillRect(box.x - 3, box.y, box.w, box.h);
      }
      ctx.fillStyle = node.tracking?.enabled || node.id === state.selectedId ? "#5a421b" : "#36423c";
      ctx.fillText(label, box.x + 1, box.y + 10.5);
    }
    ctx.restore();
  }

  /* ---- force layout: deterministic, bounded, and only on the visible set ---- */
  function tick() {
    const list = state.visibleNodes;
    const n = list.length;
    if (n === 0) return;
    const alpha = Math.max(0.02, 1 - state.iterations / 150);
    const edgesForLayout = state.visibleEdges.length > 2600
      ? state.visibleEdges.slice().sort((a, b) => edgeScore(b) - edgeScore(a)).slice(0, 2600)
      : state.visibleEdges;

    for (let i = 0; i < n; i += 1) {
      const a = positions.get(list[i].id);
      if (!a) continue;
      for (let j = i + 1; j < n; j += 1) {
        const b = positions.get(list[j].id);
        if (!b) continue;
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 0.01) { dx = 0.1; dy = 0.1; d2 = 0.02; }
        if (d2 > 90000) continue;
        const force = Math.min(18, 900 / d2) * alpha;
        const d = Math.sqrt(d2);
        const fx = (dx / d) * force;
        const fy = (dy / d) * force;
        a.vx += fx; a.vy += fy;
        b.vx -= fx; b.vy -= fy;
      }
    }

    for (const edge of edgesForLayout) {
      const a = positions.get(edge.from);
      const b = positions.get(edge.to);
      if (!a || !b) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.max(0.01, Math.hypot(dx, dy));
      const ideal = edge.type === "COAUTHORED_WITH" ? 72 : isRoleEdge(edge) ? 58 : 88;
      const strength = 0.0018 + edgeScore(edge) * 0.0016;
      const force = (d - ideal) * strength * alpha;
      const fx = (dx / d) * force;
      const fy = (dy / d) * force;
      a.vx += fx; a.vy += fy;
      b.vx -= fx; b.vy -= fy;
    }

    for (const node of list) {
      const pos = positions.get(node.id);
      if (!pos) continue;
      const band = node.type === "paper" ? -120 : node.type === "institution" ? 150 : 10;
      pos.vx += (band - pos.x) * 0.0009 * alpha;
      pos.vy += (0 - pos.y) * 0.00035 * alpha;
      pos.vx = clamp(pos.vx * 0.82, -24, 24);
      pos.vy = clamp(pos.vy * 0.82, -24, 24);
      pos.x += pos.vx;
      pos.y += pos.vy;
    }
    state.iterations += 1;
  }

  function frame() {
    if (!state.alive) return;
    tick();
    tick();
    tick();
    draw();
    if (state.iterations < 150) {
      state.raf = requestAnimationFrame(frame);
    } else {
      state.raf = 0;
      fit();
    }
  }

  function restartLayout() {
    cancelAnimationFrame(state.raf);
    state.raf = 0;
    state.iterations = 0;
    state.selectedId = null;
    const { list } = buildVisible(state.mode);
    if (positions.size === 0) seedPositions(list);
    fit();
    frame();
  }

  /* ---- pointer interactions ---- */
  function pointFromEvent(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);
    const point = pointFromEvent(event);
    state.dragging = true;
    state.dragMoved = 0;
    state.dragStart = { ...point, tx: view.tx, ty: view.ty };
    canvas.classList.add("is-dragging");
  });

  canvas.addEventListener("pointermove", (event) => {
    const point = pointFromEvent(event);
    if (state.dragging && state.dragStart) {
      const dx = point.x - state.dragStart.x;
      const dy = point.y - state.dragStart.y;
      state.dragMoved = Math.max(state.dragMoved, Math.hypot(dx, dy));
      view.tx = state.dragStart.tx + dx;
      view.ty = state.dragStart.ty + dy;
      draw();
      return;
    }
    const hit = hitTest(point.x, point.y);
    const id = hit ? hit.id : null;
    if (id !== state.hoverId) {
      state.hoverId = id;
      canvas.style.cursor = hit ? "pointer" : "grab";
      draw();
    }
  });

  canvas.addEventListener("pointerup", (event) => {
    if (!state.dragging) return;
    const point = pointFromEvent(event);
    state.dragging = false;
    state.dragStart = null;
    canvas.classList.remove("is-dragging");
    if (state.dragMoved < 4) {
      const hit = hitTest(point.x, point.y);
      if (hit) select(hit);
    }
  });

  canvas.addEventListener("pointercancel", () => {
    state.dragging = false;
    state.dragStart = null;
    canvas.classList.remove("is-dragging");
  });

  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    const point = pointFromEvent(event);
    const before = toWorld(point.x, point.y);
    const factor = Math.exp(-event.deltaY * 0.0013);
    view.scale = clamp(view.scale * factor, 0.08, 6);
    view.tx = point.x - before.x * view.scale;
    view.ty = point.y - before.y * view.scale;
    draw();
  }, { passive: false });

  canvas.addEventListener("mouseleave", () => {
    if (state.hoverId !== null) { state.hoverId = null; draw(); }
  });

  function select(node) {
    state.selectedId = node.id;
    focus(node);
    if (typeof onOpenNode === "function") onOpenNode(node);
  }

  function search(query) {
    const q = String(query || "").trim().toLowerCase();
    if (!q) { if (badge) updateBadge(); return; }
    const hit = state.visibleNodes.find((node) =>
      String(node.label || "").toLowerCase().includes(q) ||
      String(node.id || "").toLowerCase().includes(q) ||
      String(node.doi || "").toLowerCase().includes(q) ||
      String(node.title || "").toLowerCase().includes(q)
    ) || nodes.find((node) => String(node.label || node.id).toLowerCase().includes(q));
    if (hit === null) {
      if (badge) badge.textContent = `没有匹配 “${truncate(query, 30)}”`;
      return;
    }
    if (!state.visible.has(hit.id)) {
      state.mode = "all";
      buildVisible("all");
      restartLayout();
    }
    select(hit);
    if (badge) badge.textContent = `已定位 · ${truncate(hit.label || hit.id, 44)}`;
  }

  function setMode(mode) {
    if (mode !== "all" && mode !== "tracked") return;
    if (state.mode === mode) return;
    state.mode = mode;
    closeModeButtons(mode);
    restartLayout();
    fit();
    if (badge) updateBadge();
  }

  function closeModeButtons(mode) {
    const all = document.getElementById("graphAllButton");
    const tracked = document.getElementById("graphTrackedButton");
    if (all) all.classList.toggle("primary", mode === "all");
    if (tracked) tracked.classList.toggle("primary", mode === "tracked");
  }

  const observer = new ResizeObserver(() => {
    if (!state.alive) return;
    if (ensureSize()) draw();
  });
  observer.observe(canvas);

  // First screen: draw a fitted tracked view, then improve it with the force pass.
  buildVisible("tracked");
  closeModeButtons("tracked");
  ensureSize();
  fit();
  restartLayout();
  return { search, setMode, fit, zoomBy, select, dispose() { state.alive = false; cancelAnimationFrame(state.raf); observer.disconnect(); } };
}
