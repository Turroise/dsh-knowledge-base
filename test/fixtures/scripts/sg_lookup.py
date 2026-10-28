"""Offline fixture mirroring the sg_lookup.classify contract used by the host tests."""
import re

DOI_RE = re.compile(r'^10\.\d{4,9}/\S+$')
DOI_PREFIX_RE = re.compile(r'^(?:https?://(?:dx\.)?doi\.org/|doi:\s*)', re.I)
ORCID_RE = re.compile(r'^(?:https?://orcid\.org/)?(\d{4}-\d{4}-\d{4}-\d{3}[\dXx])$')
SCHOLAR_HOSTS = ('scholar.google.', 'google.com/citations', 'scholar.googleusercontent.')


class LookupError(Exception):
    def __init__(self, code, message='', status=400, extra=None):
        super().__init__(message)
        self.code = code
        self.status = status
        self.extra = extra or []


def doi_of(text):
    bare = DOI_PREFIX_RE.sub('', text).strip().rstrip('.')
    return bare if DOI_RE.match(bare) else None


def classify(raw, kind='auto'):
    text = str(raw or '').strip()
    if not text:
        raise LookupError('empty_input', 'input is required')
    if len(text) > 400:
        raise LookupError('input_too_long', 'input exceeds 400 chars')
    orcid_match = ORCID_RE.match(text)
    orcid = orcid_match.group(1).upper() if orcid_match else None
    doi = doi_of(text)
    if kind == 'author':
        return 'author', (orcid or text), ('orcid' if orcid else 'name')
    if kind == 'paper':
        if not doi:
            raise LookupError('bad_doi', 'paper input must contain a DOI')
        return 'paper', doi, 'doi'
    if orcid:
        return 'author', orcid, 'orcid'
    if doi:
        return 'paper', doi, 'doi'
    lowered = text.casefold()
    if any(host in lowered for host in SCHOLAR_HOSTS):
        raise LookupError('unsupported_source', 'Google Scholar has no public API', 200)
    if '://' in text:
        raise LookupError('unsupported_source', 'URL contains no DOI/ORCID', 200)
    return 'author', text, 'name'
