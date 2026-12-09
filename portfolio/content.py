"""Load and validate the bilingual portfolio content."""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

import yaml

LANGS = ("zh", "en")
GROUPS = ("research", "robotics", "agents", "earlier")
REQUIRED_TEXT = ("title", "tagline", "problem", "approach", "results", "contribution")
OPTIONAL_TEXT = ("challenges", "note")
MEDIA_KINDS = ("video", "gif", "image", "svg", "chart")


class ContentError(Exception):
    pass


@dataclass
class Metric:
    value: str
    label: dict


@dataclass
class Media:
    kind: str
    src: str
    web: bool = True
    caption: dict = field(default_factory=dict)
    frames: list = field(default_factory=list)
    poster: str | None = None
    wide: bool = False


@dataclass
class Project:
    slug: str
    order: int
    group: str
    period: str
    role: dict
    stack: list
    metrics: list
    media: list
    text: dict
    private: bool = False
    links: list = field(default_factory=list)
    diagram: list = field(default_factory=list)
    charts: list = field(default_factory=list)
    status: dict | None = None
    card: list = field(default_factory=list)  # optional plain lines shown under the card instead of metrics


@dataclass
class Site:
    profile: dict
    projects: list


def _bilingual(slug, name, value):
    if not isinstance(value, dict) or any(not value.get(l) for l in LANGS):
        raise ContentError(f"{slug}: field '{name}' needs non-empty zh and en")
    return value


def _project(path: Path) -> Project:
    d = yaml.safe_load(path.read_text(encoding="utf8"))
    slug = d.get("slug") or path.stem
    if d.get("group") not in GROUPS:
        raise ContentError(f"{slug}: unknown group {d.get('group')!r}")
    text = {}
    for lang in LANGS:
        block = d.get(lang) or {}
        for key in REQUIRED_TEXT:
            if not str(block.get(key, "")).strip():
                raise ContentError(f"{slug}: missing {lang}.{key}")
        text[lang] = {k: block[k] for k in REQUIRED_TEXT + OPTIONAL_TEXT if block.get(k)}
    metrics = [Metric(str(m["value"]), _bilingual(slug, "metric.label", m["label"]))
               for m in d.get("metrics", [])]
    media = []
    for m in d.get("media", []):
        if m.get("kind") not in MEDIA_KINDS:
            raise ContentError(f"{slug}: unknown media kind {m.get('kind')!r}")
        media.append(Media(kind=m["kind"], src=m["src"], web=bool(m.get("web", True)),
                           caption=_bilingual(slug, "media.caption", m.get("caption")),
                           frames=m.get("frames", []) if isinstance(m.get("frames"), dict) else list(m.get("frames", [])), poster=m.get("poster"),
                           wide=bool(m.get("wide", False))))
    diagram = []
    for row in d.get("diagram", []):
        nodes = []
        for n in row.get("nodes", []):
            nodes.append({"t": _bilingual(slug, "diagram.t", n.get("t")),
                          "s": _bilingual(slug, "diagram.s", n["s"]) if n.get("s") else None,
                          "hot": bool(n.get("hot", False))})
        diagram.append({"nodes": nodes,
                        "down": _bilingual(slug, "diagram.down", row["down"]) if row.get("down") else None,
                        "label": _bilingual(slug, "diagram.label", row["label"]) if row.get("label") else None})
    charts = [{"name": c["name"], "wide": bool(c.get("wide", False)),
               "caption": _bilingual(slug, "chart.caption", c.get("caption"))}
              for c in d.get("charts", [])]
    return Project(slug=slug, order=int(d.get("order", 999)), group=d["group"],
                   period=str(d.get("period", "")), role=_bilingual(slug, "role", d.get("role")),
                   stack=list(d.get("stack", [])), metrics=metrics, media=media, text=text,
                   private=bool(d.get("private", False)), links=list(d.get("links", [])),
                   diagram=diagram, charts=charts,
                   status=_bilingual(slug, "status", d["status"]) if d.get("status") else None,
                   card=[_bilingual(slug, "card", c) for c in d.get("card", [])])


def localize(site: "Site", lang: str) -> "Site":
    """Copy of the site where per-language media paths ({zh: ..., en: ...}) are resolved for `lang`."""
    import copy
    pick = lambda v: v.get(lang) if isinstance(v, dict) else v  # noqa: E731
    out = copy.deepcopy(site)
    for p in out.projects:
        for m in p.media:
            m.src, m.poster, m.frames = pick(m.src), pick(m.poster), list(pick(m.frames) or [])
    return out


def load_site(content_dir: Path) -> Site:
    content_dir = Path(content_dir)
    profile = yaml.safe_load((content_dir / "profile.yaml").read_text(encoding="utf8"))
    projects = [_project(p) for p in sorted((content_dir / "projects").glob("*.yaml"))]
    projects.sort(key=lambda p: (p.order, p.slug))
    return Site(profile=profile, projects=projects)
