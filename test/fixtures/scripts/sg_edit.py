#!/usr/bin/env python3
"""Offline fixture implementing the sg_edit.py `view` / `read --view` contract."""
import argparse
import hashlib
import json
import math
import os
import sys
from datetime import datetime, timezone

VIEW_KEYS = ("centerId", "tierFilter", "hop", "zoom", "pins", "splitRatio", "graphHeight",
             "viewMode", "positions", "visibleNodeIds", "pan")
VIEW_MODES = ("tracked", "all", "local")
VIEW_READ_DEFAULTS = {"viewMode": None, "positions": {}, "visibleNodeIds": [], "pan": None}


class WriteError(Exception):
    def __init__(self, code, status, message):
        super().__init__(message)
        self.code = code
        self.status = status
        self.message = message

    def payload(self):
        return {"ok": False, "error": {"code": self.code, "status": self.status, "message": self.message}}


def cc(value, lo, hi, what):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(float(value)) or not lo <= float(value) <= hi:
        raise WriteError("bad_value", 422, what + " out of range")
    return round(float(value), 2)


def normalize_view(payload):
    if not isinstance(payload, dict):
        raise WriteError("bad_value", 422, "view must be an object")
    view = {}
    center = payload.get("centerId")
    if center is not None and not isinstance(center, str):
        raise WriteError("bad_value", 422, "centerId must be a string or null")
    view["centerId"] = center or None
    tiers = payload.get("tierFilter")
    if tiers is None:
        view["tierFilter"] = []
    elif isinstance(tiers, list) and all(isinstance(x, str) for x in tiers):
        view["tierFilter"] = list(dict.fromkeys(tiers))
    else:
        raise WriteError("bad_value", 422, "tierFilter must be a string list")
    hop = payload.get("hop")
    if hop is None:
        view["hop"] = 2
    elif isinstance(hop, int) and not isinstance(hop, bool) and 0 <= hop <= 4:
        view["hop"] = hop
    else:
        raise WriteError("bad_value", 422, "hop must be an integer 0..4")
    zoom = payload.get("zoom")
    if zoom is None:
        view["zoom"] = 1.0
    elif isinstance(zoom, (int, float)) and not isinstance(zoom, bool) and 0.05 <= float(zoom) <= 20:
        view["zoom"] = round(float(zoom), 3)
    else:
        raise WriteError("bad_value", 422, "zoom out of range")
    pins = payload.get("pins")
    if pins is None:
        view["pins"] = []
    elif isinstance(pins, list) and all(isinstance(x, str) for x in pins):
        view["pins"] = list(dict.fromkeys(pins))[:200]
    else:
        raise WriteError("bad_value", 422, "pins must be a string list")
    split = payload.get("splitRatio")
    if split is None:
        view["splitRatio"] = None
    elif isinstance(split, (int, float)) and not isinstance(split, bool) and 0.2 <= float(split) <= 0.85:
        view["splitRatio"] = round(float(split), 4)
    else:
        raise WriteError("bad_value", 422, "splitRatio out of range")
    height = payload.get("graphHeight")
    if height is None:
        view["graphHeight"] = None
    elif isinstance(height, int) and not isinstance(height, bool) and 200 <= height <= 4000:
        view["graphHeight"] = height
    else:
        raise WriteError("bad_value", 422, "graphHeight out of range")
    mode = payload.get("viewMode")
    if mode is None:
        view["viewMode"] = None
    elif isinstance(mode, str) and mode in VIEW_MODES:
        view["viewMode"] = mode
    else:
        raise WriteError("bad_value", 422, "viewMode must be tracked|all|local or null")
    positions = payload.get("positions")
    if positions is None:
        view["positions"] = {}
    elif isinstance(positions, dict) and len(positions) <= 1200:
        clean = {}
        for node_id, point in positions.items():
            if not isinstance(node_id, str) or not 1 <= len(node_id) <= 200 or len(node_id.split()):
                if not isinstance(node_id, str) or not 1 <= len(node_id) <= 200:
                    raise WriteError("bad_value", 422, "bad node id")
            if not isinstance(point, dict) or "x" not in point or "y" not in point:
                raise WriteError("bad_value", 422, "bad position")
            clean[node_id] = {"x": cc(point.get("x"), -10000.0, 100000.0, "x"),
                              "y": cc(point.get("y"), -10000.0, 100000.0, "y")}
        view["positions"] = clean
    else:
        raise WriteError("bad_value", 422, "bad positions")
    visible = payload.get("visibleNodeIds")
    if visible is None:
        view["visibleNodeIds"] = []
    elif isinstance(visible, list) and len(visible) <= 2000:
        clean_visible = []
        seen = set()
        for item in visible:
            if not isinstance(item, str) or not 1 <= len(item) <= 200:
                raise WriteError("bad_value", 422, "bad visible id")
            if item not in seen:
                seen.add(item)
                clean_visible.append(item)
        view["visibleNodeIds"] = clean_visible
    else:
        raise WriteError("bad_value", 422, "bad visibleNodeIds")
    pan = payload.get("pan")
    if pan is None:
        view["pan"] = None
    elif isinstance(pan, dict) and "x" in pan and "y" in pan:
        view["pan"] = {"x": cc(pan.get("x"), -100000.0, 100000.0, "pan.x"),
                       "y": cc(pan.get("y"), -100000.0, 100000.0, "pan.y")}
    else:
        raise WriteError("bad_value", 422, "bad pan")
    return {key: view.get(key) for key in VIEW_KEYS}


def sha_of(raw):
    return hashlib.sha256(raw).hexdigest()


def edit_view(root, body, actor, request_id=None):
    if not isinstance(actor, str) or not actor.strip():
        raise WriteError("actor_required", 422, "actor is required")
    view = normalize_view(body)
    path = os.path.join(root, "state", "view.json")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    previous = None
    current_sha = "absent"
    if os.path.isfile(path):
        raw = open(path, "rb").read()
        current_sha = sha_of(raw)
        try:
            previous = json.loads(raw.decode("utf-8"))
        except Exception:
            previous = None
    revision = 0
    if isinstance(previous, dict):
        try:
            revision = int(previous.get("revision") or 0)
        except Exception:
            revision = 0
        if all(previous.get(k) == view[k] for k in VIEW_KEYS):
            return {"ok": True, "unchanged": True, "revision": revision, "newSha256": current_sha, "view": view, "audit": None}
    doc = {"version": "v1", "revision": revision + 1,
           "updated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "updated_by": actor}
    doc.update(view)
    text = json.dumps(doc, ensure_ascii=False, indent=2) + "\n"
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        fh.write(text)
    os.replace(tmp, path)
    new_sha = sha_of(text.encode("utf-8"))
    return {"ok": True, "unchanged": False, "revision": revision + 1, "oldSha256": current_sha,
            "newSha256": new_sha, "view": view, "audit": "data/logs/edits.jsonl"}


def read_view(root):
    path = os.path.join(root, "state", "view.json")
    if not os.path.isfile(path):
        return {"ok": True, "sha256": "absent", "revision": 0, "state": None}
    raw = open(path, "rb").read()
    try:
        doc = json.loads(raw.decode("utf-8"))
    except Exception as exc:
        raise WriteError("bad_view_state", 422, "state/view.json is not valid JSON: %s" % exc)
    if not isinstance(doc, dict):
        raise WriteError("bad_view_state", 422, "state/view.json top level must be an object")
    state = {}
    for key in VIEW_KEYS:
        value = doc.get(key)
        if value is None and key in VIEW_READ_DEFAULTS:
            default = VIEW_READ_DEFAULTS[key]
            value = json.loads(json.dumps(default)) if isinstance(default, (dict, list)) else default
        state[key] = value
    return {"ok": True, "sha256": sha_of(raw), "revision": doc.get("revision"),
            "updated_at": doc.get("updated_at"), "updated_by": doc.get("updated_by"), "state": state}


def emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main(argv=None):
    ap = argparse.ArgumentParser(prog="sg_edit.py")
    ap.add_argument("--sg-root", default=None)
    ap.add_argument("--json", action="store_true")
    sub = ap.add_subparsers(dest="cmd")
    vw = sub.add_parser("view")
    vw.add_argument("--json", action="store_true")
    vw.add_argument("--sg-root", default=None)
    vw.add_argument("--body-json", required=True)
    vw.add_argument("--actor", default=None)
    vw.add_argument("--request-id", default=None)
    rd = sub.add_parser("read")
    rd.add_argument("--json", action="store_true")
    rd.add_argument("--sg-root", default=None)
    rd.add_argument("--view", action="store_true")
    rd.add_argument("--tracking", action="store_true")
    rd.add_argument("--body", action="store_true")
    rd.add_argument("--path", default=None)
    args = ap.parse_args(argv)
    root = os.path.abspath(os.environ.get("SG_ROOT") or args.sg_root or ".")
    try:
        if args.cmd == "read" and args.view:
            emit(read_view(root))
            return 0
        if args.cmd == "view":
            try:
                body = json.loads(args.body_json)
            except json.JSONDecodeError as exc:
                raise WriteError("bad_value", 422, "--body-json is not valid JSON: %s" % exc)
            emit(edit_view(root, body, args.actor, args.request_id))
            return 0
        emit({"ok": False, "error": {"code": "unsupported", "status": 400, "message": "unsupported fixture command"}})
        return 2
    except WriteError as exc:
        emit(exc.payload())
        return 3


if __name__ == "__main__":
    sys.exit(main())
