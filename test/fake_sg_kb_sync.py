#!/usr/bin/env python3
"""Fixture sg_kb_sync.py (#SN2): logs argv to .fake/argv.jsonl and answers like the real CLI.

Env knobs: SG_FAKE_SYNC_RC (exit code), SG_FAKE_SYNC_CONFLICTS (conflict rows),
SG_FAKE_SYNC_WRITTEN (written count override).
"""
import json, os, sys

here = os.path.dirname(os.path.abspath(__file__))
root = os.path.dirname(os.path.dirname(here))
argv = sys.argv[1:]
with open(os.path.join(root, ".fake", "argv.jsonl"), "a") as fh:
    fh.write(json.dumps(argv) + "\n")


def flag(name, default=None):
    if name in argv:
        idx = argv.index(name)
        if idx + 1 < len(argv):
            return argv[idx + 1]
    return default


dry = "--dry-run" in argv
applied = "--apply" in argv
paper = flag("--paper")
rc = int(os.environ.get("SG_FAKE_SYNC_RC", "0"))
conflicts = int(os.environ.get("SG_FAKE_SYNC_CONFLICTS", "0"))
written = 0 if dry else int(os.environ.get("SG_FAKE_SYNC_WRITTEN", "1"))

payload = {
    "ok": rc == 0,
    "dry_run": not applied,
    "counts": {"papers": 1, "matched": 1, "would_write": written, "written": written,
               "unchanged": 0, "conflicts": conflicts, "unmatched": 0, "failed": 1 if rc not in (0, 1) else 0},
    "written": [paper] if written else [],
    "failures": [],
    "rows": [{"paper": paper, "status": "written" if written else ("conflict" if conflicts else "unchanged")}],
}
print(json.dumps(payload))
if rc != 0:
    sys.stderr.write("fake kb_sync rc=" + str(rc) + "\n")
sys.exit(rc)
