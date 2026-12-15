#!/usr/bin/env python
"""kb_lib.py — shared, zero-dependency helpers for the research knowledge base.

Design rules
------------
* **Zero third-party dependencies.**  Frontmatter is parsed by a deliberately
  small YAML-subset reader written here.  PyYAML is not available in every
  interpreter this repo runs under, and a config that cannot be read is a
  config that cannot be enforced.
* **Path resolution never silently falls back.**  `resolve_kb_root()` returns
  the first existing candidate or raises.  Writing an index into the wrong
  directory is worse than failing loudly.
* **Nothing here invents data.**  Parsers report what they found; missing
  values stay missing.
"""
from __future__ import annotations

import collections
import json
import os
import re
import unicodedata

# --------------------------------------------------------------------------
# paths
# --------------------------------------------------------------------------

KB_DIR_MARKERS = ("config", "_templates")

CANDIDATE_ROOTS = (
    os.environ.get("KB_ROOT"),
    os.environ.get("SG_KB_ROOT"),
)


class KBError(RuntimeError):
    pass


class YAMLSubsetError(KBError):
    """A construct this parser cannot honour — raised instead of guessed.

    The subset reader exists because PyYAML is not installed in every
    interpreter this repo runs under. Silent misparsing is the dangerous part:
    it makes `validate_kb.py` certify a file that no real YAML loader can read.
    Measured 2026-11-24 on 10 literature cards whose human warning block sat
    between a stray `---` rule and the real frontmatter: the block started with
    `>`, the subset reader dropped those lines without a word, and PyYAML failed
    on the same bytes with `while scanning a block scalar`.
    """


# Constructs the subset reader cannot honour, matched on the stripped line.
_BLOCK_SCALAR_RE = re.compile(r"^(?:[>|][+-]?\s*$|[^#:][^:]*:\s*[>|][+-]?\s*$)")


def scan_yaml_constructs(text: str, origin: str = "") -> list[dict]:
    """Return unsupported-construct findings for `text`, each with a line number.

    A returned finding means: this parser would have to GUESS. Callers that
    care about being right (validate_kb.py) report them; callers that only want
    a best-effort value raise through `parse_yaml_text`.
    """
    findings: list[dict] = []
    # A flow collection may wrap: `_parse_block` collects the continuation lines,
    # so they are legitimate and must not be judged line-by-line here.
    flow_depth = 0
    for lineno, raw in enumerate(text.splitlines(), 1):
        if not raw.strip() or raw.strip().startswith("#"):
            continue
        if flow_depth > 0:
            flow_depth += _flow_balance(raw)
            continue
        indent = raw[: len(raw) - len(raw.lstrip(" \t"))]
        if "\t" in indent:
            findings.append({"line": lineno, "kind": "tab-indent",
                             "detail": "tab in indentation: expanding it silently changes nesting"})
        stripped = raw.strip()
        if _BLOCK_SCALAR_RE.match(stripped):
            findings.append({"line": lineno, "kind": "block-scalar",
                             "detail": f"block scalar indicator in {stripped[:50]!r}: "
                                       "`>` / `|` blocks are outside this parser's subset"})
        if ":" not in stripped and not stripped.startswith("- "):
            findings.append({"line": lineno, "kind": "no-colon",
                             "detail": f"line is neither `key: value`, a `- ` item nor a "
                                       f"comment: {stripped[:60]!r}"})
        flow_depth += _flow_balance(stripped)
    for lineno, kind, detail in _duplicate_keys(text):
        findings.append({"line": lineno, "kind": kind, "detail": detail})
    if origin:
        for f in findings:
            f["origin"] = origin
    return findings


def _duplicate_keys(text: str) -> list[tuple[int, str, str]]:
    """Same key twice at the same indent inside one mapping (YAML 1.2 forbids it)."""
    out: list[tuple[int, str, str]] = []
    stack: list[tuple[int, set]] = []
    flow_depth = 0
    for lineno, raw in enumerate(text.splitlines(), 1):
        if not raw.strip() or raw.strip().startswith("#"):
            continue
        if flow_depth > 0:
            flow_depth += _flow_balance(raw)
            continue
        stripped = raw.strip()
        indent = len(raw) - len(raw.lstrip(" "))
        while stack and indent < stack[-1][0]:
            stack.pop()
        if stripped.startswith("- "):
            continue
        if ":" not in stripped:
            continue
        flow_depth += _flow_balance(stripped)
        key = stripped.split(":", 1)[0].strip().strip("\"'")
        if stack and indent == stack[-1][0]:
            seen = stack[-1][1]
            if key in seen:
                out.append((lineno, "duplicate-key",
                            f"duplicate key {key!r} at indent {indent} (one value would be silently lost)"))
            seen.add(key)
        elif not stack or indent > stack[-1][0]:
            stack.append((indent, {key}))
        else:
            stack[-1][1].add(key)
    return out

def resolve_kb_root(explicit: str | None = None) -> str:
    """Return the absolute KB root, or raise KBError listing what was tried.

    An EXPLICIT root is honoured or refused — it is never silently replaced by a
    different one.  Falling back to the built-in candidate while the caller asked
    for somewhere else is exactly how a validator ends up certifying the wrong
    tree: `--root /tmp/scratch` would quietly validate the production KB and
    report PASS.  So the explicit path is checked first and, if it is not a KB,
    the error names it instead of validating something else.
    """
    tried: list[str] = []

    if explicit:
        cand = os.path.abspath(os.path.expanduser(explicit))
        tried.append(cand)
        if not os.path.isdir(cand):
            raise KBError(f"--root is not a directory: {cand}")
        missing = [m for m in KB_DIR_MARKERS if not os.path.isdir(os.path.join(cand, m))]
        if missing:
            raise KBError(
                f"--root {cand} is not a knowledge base: missing {', '.join(missing)}/ "
                "(refusing to fall back to a different root)")
        return cand

    for cand in CANDIDATE_ROOTS:
        if not cand:
            continue
        cand = os.path.abspath(os.path.expanduser(cand))
        tried.append(cand)
        if all(os.path.isdir(os.path.join(cand, m)) for m in KB_DIR_MARKERS):
            return cand
    raise KBError(
        "cannot locate the knowledge base root; tried:\n  "
        + "\n  ".join(tried)
        + "\npass --root, set KB_ROOT, or create config/ + _templates/"
    )


def load_kb_config(root: str) -> dict:
    return parse_yaml_file(os.path.join(root, "config", "kb.yaml"))


# --------------------------------------------------------------------------
# YAML subset parser (block maps, block seqs, inline flow seq/map, scalars)
# --------------------------------------------------------------------------


def _strip_inline_comment(s: str) -> str:
    out, quote, i = [], None, 0
    while i < len(s):
        c = s[i]
        if quote:
            out.append(c)
            if c == quote:
                quote = None
        elif c in "\"'":
            quote = c
            out.append(c)
        elif c == "#" and (i == 0 or s[i - 1] in " \t"):
            break
        else:
            out.append(c)
        i += 1
    return "".join(out).rstrip()


def _scalar(tok: str):
    tok = tok.strip()
    if tok == "" or tok in ("~", "null", "Null", "NULL"):
        return None
    if tok in ("true", "True", "TRUE", "yes", "on"):
        return True
    if tok in ("false", "False", "FALSE", "no", "off"):
        return False
    if len(tok) >= 2 and tok[0] == tok[-1] and tok[0] in "\"'":
        body = tok[1:-1]
        if tok[0] == '"':
            body = body.replace('\\"', '"').replace("\\n", "\n")
        return body
    if re.fullmatch(r"-?\d+", tok):
        return int(tok)
    if re.fullmatch(r"-?\d+\.\d+", tok):
        return float(tok)
    return tok


def _split_flow(body: str) -> list[str]:
    """Split an inline flow collection body on top-level commas."""
    parts, buf, quote, depth = [], [], None, 0
    for c in body:
        if quote:
            buf.append(c)
            if c == quote:
                quote = None
            continue
        if c in "\"'":
            quote = c
            buf.append(c)
        elif c in "[{":
            depth += 1
            buf.append(c)
        elif c in "]}":
            depth -= 1
            buf.append(c)
        elif c == "," and depth == 0:
            parts.append("".join(buf))
            buf = []
        else:
            buf.append(c)
    if buf:
        parts.append("".join(buf))
    return [p.strip() for p in parts if p.strip() != ""]


def _flow_value(tok: str):
    tok = tok.strip()
    if tok.startswith("[") and tok.endswith("]"):
        inner = tok[1:-1].strip()
        return [] if not inner else [_flow_value(p) for p in _split_flow(inner)]
    if tok.startswith("{") and tok.endswith("}"):
        inner = tok[1:-1].strip()
        out: dict = {}
        for p in _split_flow(inner):
            if ":" not in p:
                continue
            k, v = p.split(":", 1)
            out[k.strip().strip("\"'")] = _flow_value(v.strip())
        return out
    # A bare token is ALWAYS a scalar. An unquoted YAML scalar may legally
    # contain ':' as long as it is not followed by a space — which is exactly
    # what an id like `literature:foo_bar` looks like. Folding that into a
    # mapping would silently turn every id/link target into a dict and disable
    # every id-level check downstream.
    return _scalar(tok)


def _flow_balance(text: str) -> int:
    """Bracket balance of a fragment, ignoring brackets inside quotes."""
    depth, quote = 0, None
    for c in text:
        if quote:
            if c == quote:
                quote = None
            continue
        if c in "\"'":
            quote = c
        elif c in "[{":
            depth += 1
        elif c in "]}":
            depth -= 1
    return depth


def _parse_block(lines: list[tuple[int, str]], pos: int, indent: int):
    """Parse a block map or seq starting at lines[pos] with the given indent."""
    if pos >= len(lines):
        return None, pos
    _, first = lines[pos]
    if first.lstrip().startswith("- "):
        items = []
        while pos < len(lines):
            ind, raw = lines[pos]
            if ind < indent or not raw.lstrip().startswith("- "):
                break
            if ind > indent:
                break
            item_txt = raw.lstrip()[2:].strip()
            pos += 1
            if item_txt == "":
                sub, pos = _parse_block(lines, pos, indent + 2)
                items.append(sub)
            elif ":" in item_txt and not item_txt.startswith(("[", "{", "\"", "'")):
                # inline map inside a seq item
                m: dict = {}
                k, v = item_txt.split(":", 1)
                m[k.strip().strip("\"'")] = _flow_value(v.strip())
                # continuation keys at deeper indent
                while pos < len(lines) and lines[pos][0] > indent:
                    ind2, raw2 = lines[pos]
                    if raw2.lstrip().startswith("- "):
                        break
                    k2, _, v2 = raw2.strip().partition(":")
                    m[k2.strip().strip("\"'")] = _flow_value(v2.strip())
                    pos += 1
                items.append(m)
            else:
                items.append(_flow_value(item_txt))
        return items, pos

    result: dict = {}
    while pos < len(lines):
        ind, raw = lines[pos]
        if ind < indent:
            break
        if ind > indent:
            break
        text = raw.strip()
        if not text or text.startswith("#"):
            pos += 1
            continue
        if ":" not in text:
            pos += 1
            continue
        key, _, rest = text.partition(":")
        key = key.strip().strip("\"'")
        rest = rest.strip()
        pos += 1
        if rest == "":
            # A key with no inline value owns the block that follows, but that
            # block's indent is whatever the author wrote (usually indent + 2).
            # Passing a guessed indent makes the recursive call break out on its
            # very first line and hand back an empty container, so read the real
            # indent off the next line; if the next line is not deeper, the key
            # is simply empty.
            if pos < len(lines) and lines[pos][0] > indent:
                child_indent = lines[pos][0]
                sub, pos = _parse_block(lines, pos, child_indent)
                result[key] = sub
            else:
                result[key] = None
        else:
            # A flow collection may wrap across lines (`[...` continued on the
            # next line). Consume continuation lines until the brackets balance;
            # otherwise the collected string is left holding a stray quote and
            # the rest of the document silently parses into nothing.
            if rest[:1] in "[{" and _flow_balance(rest) > 0:
                buf = rest
                while pos < len(lines) and _flow_balance(buf) > 0:
                    buf += " " + lines[pos][1].strip()
                    pos += 1
                result[key] = _flow_value(buf)
            else:
                result[key] = _flow_value(rest)
    return result, pos


def parse_yaml_text(text: str, strict: bool = True, origin: str = ""):
    """Parse the YAML subset used by this KB. Returns dict/list/None.

    With `strict` (the default) an unsupported construct raises
    `YAMLSubsetError` naming the line, instead of being dropped on the floor.
    Callers that must keep working on legacy input can pass strict=False, but
    then they are explicitly accepting a best-effort value.
    """
    findings = scan_yaml_constructs(text, origin)
    if strict and findings:
        head = findings[0]
        where = f"{head.get('origin') + ': ' if head.get('origin') else ''}line {head['line']}"
        more = f" (+{len(findings) - 1} more)" if len(findings) > 1 else ""
        raise YAMLSubsetError(f"unsupported YAML construct at {where}: {head['detail']}{more}")
    lines: list[tuple[int, str]] = []
    for raw in text.replace("\t", "  ").splitlines():
        if not raw.strip() or raw.strip().startswith("#"):
            continue
        indent = len(raw) - len(raw.lstrip(" "))
        lines.append((indent, _strip_inline_comment(raw)))
    if not lines:
        return {}
    value, _ = _parse_block(lines, 0, lines[0][0])
    return value


def parse_yaml_file(path: str, strict: bool = True):
    with open(path, "r", encoding="utf-8") as fh:
        return parse_yaml_text(fh.read(), strict=strict, origin=path)


FRONTMATTER_RE = re.compile(r"^---\s*\n(.*?)\n---\s*(?:\n|$)", re.S)


def frontmatter_text(text: str):
    """Return the raw frontmatter block (delimiters excluded), or None.

    Exposed so a validator can re-check the SAME bytes this module parses:
    `split_frontmatter` deliberately swallows parse errors for callers that
    only need the body, which is exactly how a misparse stays invisible.
    """
    m = FRONTMATTER_RE.match(text)
    return m.group(1) if m else None

def split_frontmatter(text: str):
    """Return (frontmatter_dict_or_None, body, body_start_line).

    body_start_line is 1-based and counts the frontmatter block, so line ranges
    reported downstream map back onto the real file.
    """
    if not text.startswith("---"):
        return None, text, 1
    m = FRONTMATTER_RE.match(text)
    if not m:
        return None, text, 1
    try:
        fm = parse_yaml_text(m.group(1))
    except Exception:
        fm = None
    body_start = text[: m.end()].count("\n") + 1
    return fm, text[m.end():], body_start


def read_doc(path: str):
    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        text = fh.read()
    fm, body, start = split_frontmatter(text)
    return fm, body, start, text


# --------------------------------------------------------------------------
# text helpers
# --------------------------------------------------------------------------

CJK_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]")
WORD_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_\-\.]*")
HEADING_RE = re.compile(r"^(#{1,6})\s+(.*?)\s*$", re.M)

# --------------------------------------------------------------------------
# broken-ligature artifacts in PDF text layers
# --------------------------------------------------------------------------
# Some publisher fonts carry a wrong ToUnicode map for the ff/fl/fi/ffi
# ligatures, so the extracted text contains an impossible capital inside a word:
#     diVerentiation  signiWcantly  eYcient  Xow  aVect  buVered
# This is a property of the PDF, not of one extractor: measured on
# 10_literature/pdf/liu2008_*.pdf, pypdf produced 70 such tokens and PyMuPDF 114
# (a different wrong glyph, same defect).
#
# The pattern below cannot occur in genuine English prose — a capital V/X/Y/W
# flanked by lowercase letters on BOTH sides. Evidence from all 25 text dumps in
# this KB: 69 distinct matching tokens, every one an ff/fl/fi/ffi ligature
# (`carboxyXuorescein` -> carboxyfluorescein, `RyVel` -> Ryffel, `diVerentially`
# -> differentially).
#
# ⚠ It is NOT safe to REWRITE source text with this: 8 of the 69 are legitimate
# proper nouns where the capital is real (McWhorter, McVey, TriVax, DeVictoria,
# terWengel). Use it ONLY to compare a quotation against a source, never to
# modify `10_literature/text/*.txt` (immutable) and never as a bulk "fix".
LIGATURE_ARTIFACT_MAP = {"V": "ff", "X": "fl", "Y": "ffi", "W": "fi"}
LIGATURE_ARTIFACT_RE = re.compile(r"(?<=[a-z])([VXYW])(?=[a-z])")


def normalize_ligature_artifacts(text: str) -> str:
    """Map broken ff/fl/fi/ffi ligatures back. For QUOTE COMPARISON only.

    Only the WORD-INTERNAL case is handled, because only that case is provably
    safe. A rule for word-INITIAL artifacts (`Xow` -> flow) was written and then
    **rejected after measurement**: it fired on 65 line-initial tokens KB-wide,
    and the sample is dominated by legitimate names (Wang, Walker, Van, Walsh,
    Yang, Villa, Vaccari) that merely happen to start a line. Telling those apart
    needs a dictionary, and guessing wrong rewrites a person's name.

    Word-initial artifacts therefore stay in the text and must be quoted verbatim;
    `find_word_initial_artifacts()` reports them so a failing quotation can be
    diagnosed instead of silently "corrected".
    """
    return LIGATURE_ARTIFACT_RE.sub(
        lambda m: LIGATURE_ARTIFACT_MAP[m.group(1)], str(text or ""))


# A second, unrelated defect in the same family of PDFs: the font's glyph names
# leak into the text, and a few symbols are mapped to the wrong ASCII character.
# Both were confirmed by reading the surrounding words, not by guessing from the
# code number:
#     CD8 /afii9825        -> CD8α
#     TGF- /afii9826       -> TGF-β
#     TGF- /afii98261      -> TGF-β1     (the "1" is absorbed INTO the glyph name)
#     25 /afii9839l        -> 25 µl
#     (/afii9843£ length   -> (π × length
#     interferon- /afii9828 -> interferon-γ
#     2¡/afii9797Ct        -> 2^-ΔCt
#     3.35 § 0.98          -> 3.35 ± 0.98
#     7.5 £ 107            -> 7.5 × 10^7
GLYPH_NAME_MAP = {"/afii9825": "α", "/afii9826": "β", "/afii9828": "γ",
                  "/afii9837": "ε", "/afii9839": "µ", "/afii9843": "π",
                  "/afii9797": "Δ"}
_GLYPH_RE = re.compile(r"/afii(\d{4})(\d*)")
SYMBOL_ARTIFACT_MAP = {"£": "×", "§": "±", "¡": "-"}
_SYMBOL_RE = re.compile("|".join(map(re.escape, SYMBOL_ARTIFACT_MAP)))


def normalize_pdf_artifacts(text: str) -> str:
    """Everything above, for QUOTE COMPARISON only. Never applied to stored text."""
    t = str(text or "")
    t = _GLYPH_RE.sub(
        lambda m: GLYPH_NAME_MAP.get("/afii" + m.group(1), m.group(0)) + m.group(2), t)
    t = _SYMBOL_RE.sub(lambda m: SYMBOL_ARTIFACT_MAP[m.group(0)], t)
    return normalize_ligature_artifacts(t)


def find_symbol_artifacts(text: str) -> dict:
    """Counts for the Extraction Notes, so a reader knows what was decoded."""
    t = str(text or "")
    glyphs = collections.Counter("/afii" + m.group(1) for m in _GLYPH_RE.finditer(t))
    syms = collections.Counter(m.group(0) for m in _SYMBOL_RE.finditer(t))
    return {"glyph_names": dict(glyphs), "symbols": dict(syms),
            "total": sum(glyphs.values()) + sum(syms.values())}


# A THIRD form of the same ligature defect: the word was split at a line edge, so
# the artifact letter starts a line and is preceded by a SPACE rather than by a
# lowercase letter ("...was signi Wcantly reduced"). The word-internal rule cannot
# see it, and a general word-initial rule was rejected for firing on real names.
# This narrower pattern — a lowercase letter, a space, then one capital V/X/Y/W
# followed by lowercase letters — is used ONLY by the repair path, which locates
# the source span and then stores the source's exact characters. A false positive
# there cannot invent text; it can only fail to match.
SPLIT_LIGATURE_RE = re.compile(r"(?<=[a-z]) ([VXYW])(?=[a-z])")


def normalize_split_ligatures(text: str) -> str:
    """`signi Wcantly` -> `significantly`. Repair/locate only, never stored."""
    return SPLIT_LIGATURE_RE.sub(lambda m: LIGATURE_ARTIFACT_MAP[m.group(1)], str(text or ""))


def normalize_for_repair(text: str) -> str:
    """Everything above plus the line-split form: used to LOCATE a source span."""
    return normalize_split_ligatures(normalize_pdf_artifacts(text))


def find_word_initial_artifacts(text: str, limit: int = 40) -> list[dict]:
    """List word-initial V/X/Y/W tokens with context, for human diagnosis.

    These are reported, never rewritten. A token is a *candidate* only — the
    list deliberately mixes real artifacts (`Xuorescence`, `Wndings`) with real
    names (`Wang`, `Xema`), and only a reader can tell them apart.
    """
    out: list[dict] = []
    for m in re.finditer(r"(?<![A-Za-z])([VXYW])(?=[a-z]{2,})", str(text or "")):
        a, b = m.start(), m.end()
        while b < len(text) and text[b].isalpha():
            b += 1
        out.append({"token": text[a:b], "guessed": LIGATURE_ARTIFACT_MAP[m.group(1)] + text[a + 1:b]})
        if len(out) >= limit:
            break
    return out



def slugify(text: str, maxlen: int = 48) -> str:
    """ASCII slug. CJK characters are dropped rather than transliterated."""
    text = unicodedata.normalize("NFKD", text)
    text = "".join(c for c in text if not unicodedata.combining(c))
    text = text.lower()
    # underscores only: a citekey is typed by hand and pasted into reports for
    # years, so it must not carry hyphens that look like word breaks
    text = re.sub(r"[^a-z0-9]+", "_", text)
    text = re.sub(r"_+", "_", text).strip("_")
    return text[:maxlen].strip("_")


def tokenize(text: str) -> list[str]:
    """Lowercase word tokens plus CJK bigrams (no CJK tokenization without a model)."""
    toks = [t.lower() for t in WORD_RE.findall(text)]
    cjk = CJK_RE.findall(text)
    if cjk:
        runs = re.findall(r"[\u3400-\u4dbf\u4e00-\u9fff]+", text)
        for run in runs:
            for i in range(len(run) - 1):
                toks.append(run[i:i + 2])
            if len(run) == 1:
                toks.append(run)
    return toks


HEADING_KEY_MAP = {
    "一句话": "一句话", "one_liner": "一句话",
    "怎么做的": "怎么做的", "how": "怎么做的",
    "结论": "结论", "findings": "结论",
    "别信的地方": "别信的地方", "caveats": "别信的地方",
}


def headings_in(body: str) -> list[str]:
    return [m.group(2).strip() for m in HEADING_RE.finditer(body)]


def norm_heading(h: str) -> str:
    """Normalize a heading for comparison: strip numbering, case, spacing."""
    h = re.sub(r"^\d+(\.\d+)*[\.\)]?\s*", "", h.strip())
    return re.sub(r"\s+", " ", h).strip().lower()


# --------------------------------------------------------------------------
# vocabularies
# --------------------------------------------------------------------------


def load_tag_vocab(root: str) -> tuple[set[str], set[str], set[str]]:
    """Return (allowed_tags, projects, deprecated_tags)."""
    cfg = parse_yaml_file(os.path.join(root, "config", "tags.yaml")) or {}
    allowed: set[str] = set()
    for key, val in cfg.items():
        if key in ("schema_version", "projects", "deprecated"):
            continue
        if isinstance(val, list):
            allowed.update(str(v) for v in val)
    projects = set(str(v) for v in (cfg.get("projects") or []))
    deprecated = set(str(v) for v in (cfg.get("deprecated") or []))
    return allowed, projects, deprecated


def load_schema(root: str) -> dict:
    schema = parse_yaml_file(os.path.join(root, "config", "schema.yaml"))
    if not isinstance(schema, dict) or "types" not in schema:
        raise KBError("config/schema.yaml missing or unreadable")
    return schema


def _with_host(hostport: str) -> str:
    """`8082` -> `127.0.0.1:8082`; `host:port` and `host` pass through."""
    hp = hostport.strip().strip("/")
    if hp.isdigit():
        return "127.0.0.1:" + hp
    if ":" not in hp:
        return hp + ":8080"
    return hp


def local_endpoint(cfg: dict | None = None) -> str:
    """The local model endpoint, with an environment override.

    `config/kb.yaml` holds ONE endpoint (`local_model.endpoint`, default GPU0 :8081),
    so every batch script used to be pinned to a single GPU. That made the second
    card (GPU1 :8082, the elastic worker) unreachable from the KB pipeline — a gap
    the workspace notes had flagged as "not implemented".

    `KB_LOCAL_ENDPOINT` now overrides the config, so two independent batches can run
    in parallel, one per card, without touching the shared config file:

        KB_LOCAL_ENDPOINT=http://127.0.0.1:8082/v1 python scripts/deep_read_dispatch.py <key>

    A partial value (`:8082`, `127.0.0.1:8082`) is accepted and given the scheme and
    `/v1` suffix, because that is how a human types an endpoint under time pressure.
    """
    env = (os.environ.get("KB_LOCAL_ENDPOINT") or "").strip()
    if env:
        if env.startswith("http://") or env.startswith("https://"):
            return env.rstrip("/")
        if env.endswith("/v1"):
            return "http://" + _with_host(env.rstrip("/"))
        return "http://" + _with_host(env.rstrip("/")) + "/v1"
    lm = (cfg or {}).get("local_model") or {}
    return (lm.get("endpoint") or "http://127.0.0.1:8081/v1").rstrip("/")


def load_citekeys(root: str) -> dict:
    path = os.path.join(root, "config", "citekeys.lock.json")
    if not os.path.isfile(path):
        return {"assigned": {}}
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def save_citekeys(root: str, data: dict) -> None:
    path = os.path.join(root, "config", "citekeys.lock.json")
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2, sort_keys=True)
        fh.write("\n")
    os.replace(tmp, path)


# --------------------------------------------------------------------------
# filesystem helpers
# --------------------------------------------------------------------------


DEFAULT_EXCLUDE_DIRS = ("conda_envs", "conda_pkgs", ".venv", "venv", "node_modules",
                        "site-packages", "dist-packages", ".git", ".cache", ".pkgs",
                        "__pycache__", ".dsh-project-memory", ".memsearch")


def load_scan_excludes(root: str) -> tuple[str, ...]:
    """Directory names to prune while walking. Read from config/kb.yaml."""
    try:
        cfg = load_kb_config(root)
        names = ((cfg.get("scan") or {}).get("exclude_dirs") or [])
        if names:
            return tuple(str(n) for n in names)
    except Exception:
        pass
    return DEFAULT_EXCLUDE_DIRS


def iter_files(root: str, suffixes: tuple[str, ...] = (".md",),
               exclude_dirs: tuple[str, ...] | None = None) -> list[str]:
    """All matching files under root, sorted.

    Prunes hidden directories and the shared dependency-manager exclusion list:
    a workspace root typically holds conda envs and virtualenvs, and treating
    their bundled icon PDFs as candidate literature makes any inventory useless.
    """
    excl = set(exclude_dirs if exclude_dirs is not None else DEFAULT_EXCLUDE_DIRS)
    out: list[str] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if not d.startswith(".") and d not in excl]
        for fn in filenames:
            if fn.startswith("."):
                continue
            if suffixes and not fn.endswith(suffixes):
                continue
            out.append(os.path.join(dirpath, fn))
    return sorted(out)


def rel(root: str, path: str) -> str:
    return os.path.relpath(path, root).replace(os.sep, "/")


def glob_match_any(relpath: str, patterns: list[str]) -> bool:
    """Minimal glob supporting **, * and ? — enough for the schema's path globs.

    `**/` matches ZERO or more directories, so `_templates/**/*.md` must match
    `_templates/concept.md` as well as `_templates/sub/x.md`. Translating `**/`
    into a mandatory `.+` instead is the classic way to make a skip rule fire
    for every file except the ones at the top level.
    """
    import fnmatch

    for pat in patterns or []:
        p = pat.replace("**/", "\x00").replace("/**", "\x01").replace("**", "\x01")
        rx = ""
        for ch in p:
            if ch == "*":
                rx += "[^/]*"
            elif ch == "?":
                rx += "[^/]"
            elif ch == "\x00":      # `**/` -> any number of leading directories
                rx += "(?:.*/)?"
            elif ch == "\x01":      # `/**` or bare `**` -> anything below
                rx += ".*"
            else:
                rx += re.escape(ch)
        if re.fullmatch(rx, relpath):
            return True
    return False


DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
ISO_DATETIME_RE = re.compile(r"^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}")


def is_plain_date(value) -> bool:
    """True only for a complete ISO date. Datetimes and partial dates FAIL."""
    if isinstance(value, str):
        return bool(DATE_RE.match(value.strip()))
    return False


def to_iso_date(value):
    """Coerce a *value from a trusted source* into YYYY-MM-DD; else return None.

    Deliberately strict: a bare year, a month, or a datetime is NOT accepted as
    a date, because downstream sorting silently breaks on those.
    """
    if value is None:
        return None
    if isinstance(value, str):
        s = value.strip()
        if DATE_RE.match(s):
            return s
        m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", s)
        if m:
            return m.group(0)
        m = re.match(r"^(\d{4})/(\d{1,2})/(\d{1,2})", s)
        if m:
            y, mo, d = m.groups()
            return f"{int(y):04d}-{int(mo):02d}-{int(d):02d}"
        return None
    return None


# --------------------------------------------------------------------------
# author parsing
# --------------------------------------------------------------------------

# Name-bearing tokens that are NEVER a surname.
_INITIALS_RE = re.compile(r"^(?:[A-Z]\.?){1,4}$")
_PARTICLES = {"van", "von", "de", "del", "della", "der", "den", "di", "da", "dos",
              "du", "la", "le", "ten", "ter", "bin", "ibn", "al", "el", "st"}


def surname_of(author: str) -> str:
    """Extract a surname from ANY of the author spellings this project meets.

    Measured, 2026-09-17 — three different shapes arrive from three sources:

        "Polz, Martin F."            Crossref message.author -> family, given
        "Martin F. Polz"             a PDF byline
        "C Duvallet"                 Crossref reference[].author  <-- initials FIRST
        "PT van Leeuwen"             same, with a tussenvoegsel

    "Take the last token" works for the first two and silently returns `C` for
    the third, which is how a citekey became `c2017_duvallet_...`. So: drop
    leading initials, then take the last token, and never let a single-letter
    result stand.
    """
    a = (author or "").strip()
    if not a:
        return "anon"
    if "," in a:                      # "Family, Given"
        fam = a.split(",")[0].strip()
        return fam or "anon"
    toks = [t for t in re.split(r"\s+", a) if t]
    while toks and _INITIALS_RE.match(toks[0]):
        toks.pop(0)
    if not toks:
        return "anon"
    # keep a tussenvoegsel with its surname: "van Leeuwen" -> vanleeuwen
    i = len(toks) - 1
    while i - 1 >= 0 and toks[i - 1].lower().rstrip(".") in _PARTICLES:
        i -= 1
    fam = "".join(toks[i:])
    return fam or "anon"