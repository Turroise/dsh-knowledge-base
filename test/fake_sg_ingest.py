#!/usr/bin/env python3
"""Fixture sg_ingest.py: logs argv to .fake/argv.jsonl and simulates the real CLI."""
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


sub = argv[0] if argv else ""

if sub == "run":
    paper = flag("--paper", "P?")
    if "--dry-run" in argv:
        print("PLAN: ingest_pdf.py for " + str(paper) + " from " + str(flag("--pdf")))
        sys.exit(9 if "--yes" in argv else 0)
    rc = int(os.environ.get("SG_FAKE_RUN_RC", "0"))
    if rc != 0:
        sys.stderr.write("fake run failed rc=" + str(rc) + "\n")
        sys.exit(rc)
    with open(os.path.join(root, ".fake", "link.json"), "w") as fh:
        json.dump({"status": "ingested", "citekey": "fixture:2026:" + str(paper)}, fh)
    print(json.dumps({"ok": True, "paper_id": paper, "citekey": "fixture:2026:" + str(paper)}))
    sys.exit(0)

if sub == "queue":
    rc = int(os.environ.get("SG_FAKE_QUEUE_RC", "0"))
    if rc != 0:
        sys.stderr.write("queue lock held\n")
        sys.exit(rc)
    print(json.dumps({"ok": True, "queued": True, "paper_id": flag("--paper")}))
    sys.exit(0)

if sub == "oa-candidates":
    default = {"ok": True, "candidates": [
        {"url": "https://example.invalid/good.pdf", "license": "cc-by-4.0", "source": "fixture", "verified": True},
        {"url": "http://example.invalid/plain.pdf", "license": "cc-by-4.0", "source": "fixture"},
        {"url": "https://example.invalid/nolicense.pdf", "license": "", "source": "fixture"}]}
    print(os.environ.get("SG_FAKE_OA", json.dumps(default)))
    sys.exit(0)

if sub == "fetch":
    paper = flag("--paper", "P?")
    if os.environ.get("SG_FAKE_FETCH_OUTSIDE") == "1":
        print(json.dumps({"ok": True, "saved_to": "../evil.pdf"}))
        sys.exit(0)
    if os.environ.get("SG_FAKE_FETCH_RC"):
        sys.stderr.write("host not allowlisted\n")
        sys.exit(int(os.environ["SG_FAKE_FETCH_RC"]))
    target = os.path.join(root, "00_inbox", "pdf", str(paper) + ".pdf")
    with open(target, "wb") as fh:
        fh.write(b"%PDF-1.4 downloaded\n")
    print(json.dumps({"ok": True, "saved_to": "00_inbox/pdf/" + str(paper) + ".pdf",
                      "bytes": 20, "license": flag("--license"), "url": flag("--url")}))
    sys.exit(0)

sys.stderr.write("unknown subcommand " + sub + "\n")
sys.exit(2)
