#!/usr/bin/env python3
"""advance_lifecycle.py — 人工复核后的生命周期推进（needs_review → accepted）。

规则：
  * 只处理当前 frontmatter `status: needs_review` 且 `reviewed_by: human` 的条目；
    未人工复核的一律 skipped，绝不自动升级（accept_review.py 只补复核签字，不推进生命周期）。
  * 只允许目标类型在 config/schema.yaml 中声明 accepted（top-level 或 extra.status_values）；
    不支持的类型的条目列 skipped(type_not_allowed)。
  * 只改 frontmatter 的 status 字段为 accepted；保留引号风格、其余字节与 LF/CRLF 换行。
  * 默认 dry-run（不写盘）；只有 --apply 才写：每个改动前备份到
    _meta/backups/lifecycle-<ts>/<kb-relative-path>，并追加 _meta/lifecycle_audit.jsonl。
  * 原子写（同目录临时文件 + os.replace），保留文件权限位。
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import shutil
import stat
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)
from kb_lib import KBError, parse_yaml_file, resolve_kb_root  # noqa: E402

DEFAULT_ALLOWED_TYPES = {"literature_summary", "literature_card", "discussion_summary"}
SKIP_DIRS = {".git", "node_modules", "scholar_graph", "_meta", "_templates", "00_inbox", "scripts", "__pycache__"}
SKIP_FILES = {"README.md", "INDEX.md", "AGENTS.md", "DESIGN.md", "CHANGELOG.md", "RETENTION.md", "PROVENANCE.md", "CONFLICTS.md"}
CONTENT_PREFIXES = ("10_literature/", "20_concepts/", "30_methods/", "40_workflows/", "50_discussions/", "60_user/", "70_references/")
FRONT_RE = re.compile(r"^(?:\ufeff)?---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|$)", re.S)
STATUS_LINE_RE = re.compile(r"^(status:)([ \t]*)(.*?)([ \t]*)(\r?\n?)$")


def iso_now() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def compact_ts() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def unquote(raw: str) -> str:
    value = raw.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in ("\"", "'"):
        value = value[1:-1]
    return value.replace('\\"', '"')


def field_from_block(block: str, name: str):
    m = re.search(r"(?m)^" + re.escape(name) + r":[ \t]*(.*?)[ \t]*\r?$", block)
    if not m:
        return None
    value = unquote(m.group(1))
    return value if value != "" else ""


def frontmatter_span(text: str):
    m = FRONT_RE.match(text)
    if not m:
        return None
    return m.span(1)


def read_entry(path: str):
    """Read keeping newlines; returns (text, error_or_none)."""
    try:
        with open(path, "r", encoding="utf-8", newline="") as fh:
            return fh.read(), None
    except UnicodeDecodeError:
        return None, "invalid_utf8"
    except OSError as exc:
        return None, "unreadable: " + str(exc)


def probe_entry(root: str, rel_path: str, allowed_types: set[str]):
    """Return eligibility metadata for one KB-relative markdown file."""
    abs_path = os.path.join(root, rel_path)
    text, error = read_entry(abs_path)
    row = {"path": rel_path, "id": None, "type": None, "status": None,
           "reviewed_by": None, "eligible": False, "reason": None}
    if error is not None:
        row["reason"] = error
        return row, None
    if text is None or not text.startswith(("---", "\ufeff---")):
        row["reason"] = "no_frontmatter"
        return row, text
    span = frontmatter_span(text)
    if span is None:
        row["reason"] = "frontmatter_unparseable"
        return row, text
    block = text[span[0]:span[1]]
    row["id"] = field_from_block(block, "id")
    row["type"] = field_from_block(block, "type")
    row["status"] = field_from_block(block, "status")
    row["reviewed_by"] = field_from_block(block, "reviewed_by")
    if not row["type"]:
        row["reason"] = "missing_type"
    elif row["status"] is None or row["status"] == "":
        row["reason"] = "missing_status"
    elif row["status"] != "needs_review":
        row["reason"] = "not_needs_review"
    elif row["type"] not in allowed_types:
        row["reason"] = "type_not_allowed"
    elif row["reviewed_by"] != "human":
        row["reason"] = "unreviewed"
    else:
        row["eligible"] = True
    return row, text


def load_allowed_types(root: str) -> list[str]:
    schema_path = os.path.join(root, "config", "schema.yaml")
    types = {}
    try:
        parsed = parse_yaml_file(schema_path)
        if isinstance(parsed, dict) and isinstance(parsed.get("types"), dict):
            types = parsed["types"]
    except Exception:
        types = {}
    found_any = False
    allowed = set()
    for name, spec in types.items():
        if not isinstance(spec, dict):
            continue
        values = spec.get("status_values")
        extra = spec.get("extra")
        if not isinstance(values, list) and isinstance(extra, dict):
            values = extra.get("status_values")
        if isinstance(values, list):
            found_any = True
            if "accepted" in values:
                allowed.add(name)
    if not found_any:
        allowed = set((DEFAULT_ALLOWED_TYPES & set(types)) if types else DEFAULT_ALLOWED_TYPES)
    return sorted(allowed)


def iter_content_md(root: str):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS and not d.startswith("."))
        for name in sorted(filenames):
            if not name.endswith(".md") or name in SKIP_FILES:
                continue
            full = os.path.join(dirpath, name)
            if os.path.islink(full):
                continue
            rel_path = os.path.relpath(full, root).replace(os.sep, "/")
            yield rel_path


def scan_entries(root: str, allowed_types: set[str]):
    rows = []
    for rel_path in iter_content_md(root):
        row, _ = probe_entry(root, rel_path, allowed_types)
        if row["reason"] in ("no_frontmatter", "missing_type"):
            # Non-entry markdown (docs, reading lists) is not a lifecycle candidate.
            continue
        rows.append(row)
    return rows


def compute_counts(rows, allowed_types: set[str]):
    counts = {"needsReview": 0, "eligible": 0, "unreviewed": 0, "unsupported": 0, "accepted": 0}
    by_type = {}
    for row in rows:
        if row.get("status") == "needs_review":
            counts["needsReview"] += 1
            key = row.get("type") or "unknown"
            by_type.setdefault(key, {"needsReview": 0, "eligible": 0, "unreviewed": 0, "accepted": 0})
            by_type[key]["needsReview"] += 1
            if row.get("type") in allowed_types and row.get("reviewed_by") == "human":
                counts["eligible"] += 1
                by_type[key]["eligible"] += 1
            elif row.get("reviewed_by") != "human":
                counts["unreviewed"] += 1
                by_type[key]["unreviewed"] += 1
            else:
                counts["unsupported"] += 1
        elif row.get("status") == "accepted" and row.get("type") in allowed_types:
            counts["accepted"] += 1
            key = row.get("type") or "unknown"
            by_type.setdefault(key, {"needsReview": 0, "eligible": 0, "unreviewed": 0, "accepted": 0})
            by_type[key]["accepted"] += 1
    counts["byType"] = by_type
    return counts


def replace_status_in_text(text: str, new_status: str):
    span = frontmatter_span(text)
    if span is None:
        return None
    block = text[span[0]:span[1]]
    lines = block.splitlines(keepends=True)
    replaced = False
    out = []
    for line in lines:
        if not replaced:
            m = STATUS_LINE_RE.match(line)
            if m:
                prefix, gap, raw_value, trail, eol = m.groups()
                token = raw_value.strip()
                if len(token) >= 2 and token[0] == token[-1] and token[0] == '"':
                    formatted = '"' + new_status + '"'
                elif len(token) >= 2 and token[0] == token[-1] and token[0] == "'":
                    formatted = "'" + new_status + "'"
                else:
                    formatted = new_status
                out.append(prefix + gap + formatted + trail + eol)
                replaced = True
                continue
        out.append(line)
    if not replaced:
        return None
    new_block = "".join(out)
    return text[:span[0]] + new_block + text[span[1]:]


def validate_target_path(root: str, raw: str):
    """Validate a KB-relative path; returns (rel_path, error)."""
    if not isinstance(raw, str) or raw.strip() == "":
        return None, "empty target"
    value = raw.strip()
    if "\x00" in value or "\\" in value or value.startswith("/"):
        return None, "target must be a KB-relative path without NUL/backslash/absolute prefix: " + value
    parts = value.split("/")
    if any(part in ("", ".", "..") for part in parts):
        return None, "target path escapes KB or is not normalized: " + value
    if not value.endswith(".md"):
        return None, "target must be a .md file: " + value
    real_root = os.path.realpath(root)
    real_target = os.path.realpath(os.path.join(real_root, value))
    try:
        common = os.path.commonpath([real_root, real_target])
    except ValueError:
        return None, "target escapes KB root: " + value
    if common != real_root:
        return None, "target escapes KB root: " + value
    if not os.path.isfile(real_target):
        return None, "target not found: " + value
    rel_path = os.path.relpath(real_target, real_root).replace(os.sep, "/")
    if not rel_path.startswith(CONTENT_PREFIXES):
        return None, "target resolves outside allowed content directories: " + value
    return rel_path, None


def resolve_targets(root: str, args, scan_rows, allowed_types):
    """Return (rel_paths, errors). Each target is path or id `<type>:<slug>`."""
    paths = []
    errors = []
    if args.all:
        for row in scan_rows:
            if row.get("status") == "needs_review":
                paths.append(row["path"])
    by_id = {}
    for row in scan_rows:
        if row.get("id"):
            by_id.setdefault(row["id"], []).append(row["path"])
    for raw in args.targets or []:
        value = raw.strip()
        if not value:
            continue
        if ":" in value and not value.endswith(".md"):
            hits = by_id.get(value, [])
            if not hits:
                errors.append({"target": value, "reason": "target_not_found", "message": "没有找到 id 为 " + value + " 的条目"})
            else:
                paths.extend(hits)
            continue
        rel_path, error = validate_target_path(root, value)
        if error is not None:
            errors.append({"target": value, "reason": "invalid_path", "message": error})
        else:
            paths.append(rel_path)
    seen = set()
    unique = []
    for path in paths:
        if path not in seen:
            seen.add(path)
            unique.append(path)
    return unique, errors


def atomic_write(path: str, text: str, mode: int):
    tmp = path + ".tmp." + str(os.getpid())
    with open(tmp, "w", encoding="utf-8", newline="") as fh:
        fh.write(text)
        fh.flush()
        os.fsync(fh.fileno())
    os.chmod(tmp, mode)
    os.replace(tmp, path)


def backup_file(root: str, backup_dir_rel: str, rel_path: str, text: str):
    backup_root = os.path.join(root, backup_dir_rel)
    target = os.path.join(backup_root, rel_path)
    os.makedirs(os.path.dirname(target), exist_ok=True)
    with open(target, "w", encoding="utf-8", newline="") as fh:
        fh.write(text)
    return os.path.relpath(target, root).replace(os.sep, "/")


def append_audit(root: str, entry: dict):
    meta_dir = os.path.join(root, "_meta")
    os.makedirs(meta_dir, exist_ok=True)
    audit_path = os.path.join(meta_dir, "lifecycle_audit.jsonl")
    with open(audit_path, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
    try:
        os.chmod(audit_path, 0o600)
    except OSError:
        pass
    return "_meta/lifecycle_audit.jsonl"


def output(args, payload, human_lines):
    if args.json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        print("\n".join(human_lines))


def main() -> int:
    ap = argparse.ArgumentParser(description="Advance reviewed needs_review entries to accepted (dry-run default).")
    ap.add_argument("targets", nargs="*", help="KB-relative .md paths or ids like literature:<citekey>")
    ap.add_argument("--root", default=None, help="knowledge base root")
    ap.add_argument("--all", action="store_true", help="all entries whose current status is needs_review")
    ap.add_argument("--list", action="store_true", help="show lifecycle counts and needs_review entries")
    ap.add_argument("--apply", action="store_true", help="write changes (default is dry-run)")
    ap.add_argument("--dry-run", action="store_true", help="explicit dry-run (default)")
    ap.add_argument("--json", action="store_true", help="machine-readable JSON")
    ap.add_argument("--reason", default="", help="audit reason")
    args = ap.parse_args()

    if args.apply and args.dry_run:
        args.apply = False
    try:
        root = resolve_kb_root(args.root)
    except KBError as exc:
        payload = {"ok": False, "error": str(exc)}
        if args.json:
            print(json.dumps(payload, ensure_ascii=False))
        else:
            print("FATAL: " + str(exc), file=sys.stderr)
        return 2

    allowed_types = load_allowed_types(root)
    allowed_set = set(allowed_types)
    generated_at = iso_now()

    if args.list:
        rows = scan_entries(root, allowed_set)
        counts = compute_counts(rows, allowed_set)
        needs_rows = []
        for row in rows:
            if row.get("status") == "needs_review":
                item = dict(row)
                item["eligible"] = bool(row.get("eligible"))
                needs_rows.append(item)
        needs_rows.sort(key=lambda r: (not r.get("eligible", False), r.get("type") or "", r.get("path") or ""))
        payload = {
            "ok": True, "command": "advance_lifecycle", "mode": "list", "dry_run": True,
            "root": root, "generated_at": generated_at, "allowedTypes": allowed_types,
            "counts": counts, "items": needs_rows
        }
        human = [
            "生命周期概览（needs_review = 未推进（AI 稿））",
            "  needs_review 总数: %d" % counts["needsReview"],
            "  已人工复核可推进: %d" % counts["eligible"],
            "  未人工复核: %d" % counts["unreviewed"],
            "  类型不支持 accepted: %d" % counts["unsupported"],
            "  已 accepted: %d" % counts["accepted"],
            "允许 accepted 的类型: " + (", ".join(allowed_types) or "(无)"),
            "用法: /kb lifecycle accept all | /kb lifecycle accept <KB 相对路径或 id...> [--dry-run]",
        ]
        if needs_rows:
            human.append("needs_review 条目（%d 条，前 40 条）：" % len(needs_rows))
            for row in needs_rows[:40]:
                flag = "可推进" if row.get("eligible") else ("跳过: " + str(row.get("reason") or ""))
                human.append("  - [%s] %s (%s) reviewed_by=%s => %s" % (row.get("type") or "?", row.get("path"), row.get("id") or "-", row.get("reviewed_by") or "none", flag))
            if len(needs_rows) > 40:
                human.append("  … 其余 %d 条（--json 可看全量）" % (len(needs_rows) - 40))
        output(args, payload, human)
        return 0

    scan_rows = scan_entries(root, allowed_set)
    targets, errors = resolve_targets(root, args, scan_rows, allowed_set)
    if not args.all and not (args.targets or []):
        errors.append({"target": "", "reason": "no_targets", "message": "需要 targets 或 --all（或先用 --list 查看状态）"})
    if errors:
        payload = {"ok": False, "command": "advance_lifecycle", "dry_run": not args.apply,
                   "generated_at": generated_at, "allowedTypes": allowed_types, "errors": errors}
        if args.json:
            print(json.dumps(payload, ensure_ascii=False, indent=2))
        else:
            for err in errors:
                print("ERROR [%s] %s: %s" % (err.get("reason"), err.get("target"), err.get("message")), file=sys.stderr)
        return 2

    dry_run = not args.apply
    changed = []
    skipped = []
    pending_writes = []
    for rel_path in targets:
        row, text = probe_entry(root, rel_path, allowed_set)
        if not row.get("eligible"):
            skipped.append({"path": rel_path, "id": row.get("id"), "type": row.get("type"),
                            "status": row.get("status"), "reviewed_by": row.get("reviewed_by"),
                            "reason": row.get("reason") or "not_eligible"})
            continue
        new_text = replace_status_in_text(text, "accepted")
        if new_text is None:
            skipped.append({"path": rel_path, "id": row.get("id"), "type": row.get("type"),
                            "status": row.get("status"), "reviewed_by": row.get("reviewed_by"),
                            "reason": "status_line_not_found"})
            continue
        pending_writes.append((rel_path, row, text, new_text))

    backup_dir_rel = None
    audit_path = "_meta/lifecycle_audit.jsonl"
    if not dry_run and pending_writes:
        ts = compact_ts()
        candidate = "_meta/backups/lifecycle-" + ts
        suffix = 1
        while os.path.exists(os.path.join(root, candidate)):
            suffix += 1
            candidate = "_meta/backups/lifecycle-" + ts + "-" + str(suffix)
        backup_dir_rel = candidate

    for rel_path, row, old_text, new_text in pending_writes:
        entry = {
            "path": rel_path, "id": row.get("id"), "type": row.get("type"),
            "old_status": "needs_review", "new_status": "accepted",
            "reviewed_by": row.get("reviewed_by"), "applied": not dry_run,
            "backup": None, "reason": args.reason,
        }
        if dry_run:
            changed.append(entry)
            continue
        abs_path = os.path.join(root, rel_path)
        mode = stat.S_IMODE(os.stat(abs_path).st_mode)
        backup_rel = backup_file(root, backup_dir_rel, rel_path, old_text)
        atomic_write(abs_path, new_text, mode)
        append_audit(root, {
            "path": rel_path, "old": "needs_review", "new": "accepted",
            "reviewed_by": row.get("reviewed_by"), "timestamp": generated_at,
            "reason": args.reason, "backup": backup_rel,
        })
        entry["backup"] = backup_rel
        changed.append(entry)

    counts = {"requested": len(targets), "changed": len(changed),
              "applied": 0 if dry_run else len(changed), "skipped": len(skipped)}
    payload = {
        "ok": True, "command": "advance_lifecycle", "mode": "advance",
        "dry_run": dry_run, "generated_at": generated_at, "root": root,
        "allowedTypes": allowed_types, "reason": args.reason,
        "counts": counts, "changed": changed, "skipped": skipped,
        "backupDir": backup_dir_rel, "audit": audit_path if (not dry_run and changed) else None,
        "lifecycle": compute_counts(scan_rows, allowed_set) if not changed else compute_counts(scan_entries(root, allowed_set), allowed_set),
    }
    human = [
        ("advance_lifecycle（dry-run，未写盘）" if dry_run else "advance_lifecycle（已应用）"),
        "  目标 %d 条：%s %d 条，跳过 %d 条" % (len(targets), "将推进" if dry_run else "已推进", len(changed), len(skipped)),
    ]
    if changed:
        human.append(("将推进：" if dry_run else "已推进："))
        for entry in changed:
            human.append("  ✓ %s  needs_review -> accepted" % entry["path"])
    if skipped:
        human.append("跳过：")
        for entry in skipped:
            human.append("  - %s  [%s] %s" % (entry["path"], entry.get("reason"), entry.get("status") or "-"))
    if skipped and any(e.get("reason") == "unreviewed" for e in skipped):
        human.append("提示：未人工复核的条目不会自动升级；请先在审阅队列执行 /kb accept <记录> 审阅，再 /kb lifecycle accept。")
    if backup_dir_rel:
        human.append("备份目录：" + backup_dir_rel + "；审计：" + audit_path)
    output(args, payload, human)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
