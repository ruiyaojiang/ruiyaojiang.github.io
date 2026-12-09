"""Redaction and asset checks run before every build."""
from __future__ import annotations

import re
from pathlib import Path

from portfolio.content import Site

IPV4 = re.compile(r"(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1\d\d|\d{1,2})\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|\d{1,2})(?![\d.])")
PHONE = re.compile(r"(?<!\d)(?:\+|00)\d{2}[\d \-]{8,}\d")


def lint_text(text: str, terms: list[str]) -> list[str]:
    hits = []
    for m in IPV4.finditer(text):
        hits.append(f"ipv4 {m.group()}")
    for m in PHONE.finditer(text):
        hits.append(f"phone {m.group()}")
    low = text.lower()
    for t in terms:
        if t and t.lower() in low:
            hits.append(f"term {t!r}")
    return hits


def load_terms(path: Path) -> list[str]:
    if not path.exists():
        return []
    return [l.strip() for l in path.read_text(encoding="utf8").splitlines()
            if l.strip() and not l.startswith("#")]


def _project_strings(p):
    yield from (p.role.values())
    for lang in p.text.values():
        yield from lang.values()
    for m in p.metrics:
        yield m.value
        yield from m.label.values()
    for m in p.media:
        yield from m.caption.values()


def _paths(m):
    """Every file a media item points to, both languages when the path is per-language."""
    out = []
    for v in (m.src, m.poster, m.frames):
        vals = v.values() if isinstance(v, dict) else [v]
        for x in vals:
            out += list(x) if isinstance(x, list) else [x]
    return out


def lint_site(site: Site, root: Path, out_dir: Path | None, terms: list[str]) -> list[str]:
    root = Path(root)
    hits = []
    for p in site.projects:
        for s in _project_strings(p):
            hits += [f"{p.slug}: {h}" for h in lint_text(str(s), terms)]
        for m in p.media:
            if m.web and any(str(f).startswith("private/") for f in _paths(m) if f):
                hits.append(f"{p.slug}: web media points into private/: {m.src}")
            if not m.web:
                continue  # private media only exists on the author's machine
            for f in _paths(m):
                if f and not (root / f).exists():
                    hits.append(f"{p.slug}: missing media {f}")
    private = {Path(f).name for p in site.projects for m in p.media if not m.web
               for f in _paths(m) if f}
    if out_dir is not None:
        for f in Path(out_dir).rglob("*"):
            if f.is_file() and f.name in private:
                hits.append(f"private asset copied into site: {f}")
            if f.suffix in (".html", ".js", ".css"):
                body = f.read_text(encoding="utf8", errors="ignore")
                for name in private:
                    if name in body:
                        hits.append(f"private asset {name} referenced in {f}")
                hits += [f"{f.name}: {h}" for h in lint_text(body, terms)]
    return hits


def _strings(node):
    if isinstance(node, str):
        yield node
    elif isinstance(node, dict):
        for v in node.values():
            yield from _strings(v)
    elif isinstance(node, list):
        for v in node:
            yield from _strings(v)


def lint_content_files(content_dir: Path, terms: list[str]) -> list[str]:
    """Every string in every content YAML file (projects, profile, ui), whatever field it sits in."""
    import yaml
    hits = []
    for f in sorted(Path(content_dir).rglob("*.yaml")):
        data = yaml.safe_load(f.read_text(encoding="utf8"))
        for s in _strings(data):
            hits += [f"{f.stem}: {h}" for h in lint_text(s, terms)]
    return hits
