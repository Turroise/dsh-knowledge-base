#!/usr/bin/env python3
"""Fixture sg_kb_link.py: prints one kb-link JSON document from .fake/link.json."""
import json, os, sys

here = os.path.dirname(os.path.abspath(__file__))
root = os.path.dirname(os.path.dirname(here))
with open(os.path.join(root, ".fake", "argv.jsonl"), "a") as fh:
    fh.write(json.dumps(sys.argv[1:]) + "\n")
with open(os.path.join(root, ".fake", "link.json")) as fh:
    doc = json.load(fh)
status = doc.get("status") or "absent"
field = "--all"
value = None
if len(sys.argv) > 2 and sys.argv[2] in ("--paper", "--all"):
    field = sys.argv[2]
    if field == "--paper" and len(sys.argv) > 3:
        value = sys.argv[3]
if field == "--all":
    out = {"schema_version": "sg-kb-link/1",
           "counts": {"ingested": 1 if status == "ingested" else 0, "absent": 0},
           "papers": []}
else:
    out = {"schema_version": "sg-kb-link/1", "paper_id": value, "status": status,
           "citekey": doc.get("citekey"), "record": "records/papers/" + str(value) + ".md",
           "gaps": [] if status == "ingested" else [{"code": "no_record", "cause": "fixture", "message": "fixture"}],
           "next_actions": []}
print(json.dumps(out))
sys.exit(0 if status == "ingested" else 1)
