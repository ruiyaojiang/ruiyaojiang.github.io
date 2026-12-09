"""Render the static bilingual website into site/."""
from __future__ import annotations

import json
import shutil
import struct
from functools import lru_cache
from pathlib import Path
from xml.sax.saxutils import escape as xml_escape

import yaml
from markupsafe import Markup

from portfolio.content import Site, localize
from portfolio.render import GROUP_ORDER, make_env

SITE_UI = yaml.safe_load((Path(__file__).resolve().parents[1] / "content" / "ui.yaml").read_text(encoding="utf8"))["site"]

LANG_TAGS = {"en": "en", "zh": "zh-CN"}
OG_LOCALES = {"en": "en_US", "zh": "zh_CN"}
HERO_MEDIA = "assets/media/monocular-manipulation/tracks_spatial.gif"


def _copy_public_assets(root: Path, out: Path):
    for d in ("media", "charts", "fonts", "pdf"):
        src = root / "assets" / d
        if src.exists():
            shutil.copytree(src, out / "assets" / d, dirs_exist_ok=True)
    shutil.copytree(root / "static", out / "static", dirs_exist_ok=True)


def _write(path: Path, html: str):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(html, encoding="utf8")


def image_size(path: Path) -> tuple[int, int] | None:
    """Pixel size of a JPEG or PNG, read from the header (no imaging library needed)."""
    try:
        data = Path(path).read_bytes()
    except OSError:
        return None
    if data[:8] == b"\x89PNG\r\n\x1a\n" and len(data) >= 24:
        return struct.unpack(">II", data[16:24])
    if data[:2] != b"\xff\xd8":
        return None
    i = 2
    while i + 9 < len(data):
        if data[i] != 0xFF:
            i += 1
            continue
        marker = data[i + 1]
        if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7 or marker == 0xFF:
            i += 1 if marker == 0xFF else 2
            continue
        seg_len = struct.unpack(">H", data[i + 2:i + 4])[0]
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            h, w = struct.unpack(">HH", data[i + 5:i + 9])
            return w, h
        i += 2 + seg_len
    return None


def _project_image(p) -> str | None:
    """The still that represents a project when it is shared: first public poster or image."""
    for m in p.media:
        if not m.web:
            continue
        if m.kind in ("video", "gif") and m.poster:
            return m.poster
        if m.kind == "image" and m.src.lower().endswith((".jpg", ".jpeg", ".png")):
            return m.src
    return None


def _hero(projects):
    """The home-page animation and its project (falls back to the first public animation with a poster)."""
    anims = [(p, m) for p in projects for m in p.media if m.web and m.kind in ("gif", "video") and m.poster]
    for p, m in anims:
        if m.src == HERO_MEDIA:
            return p, m
    return anims[0] if anims else (None, None)


def _json_ld(data: dict) -> Markup:
    s = json.dumps(data, ensure_ascii=False, indent=1)
    return Markup(s.replace("</", "<\\/"))


def _person_schema(profile: dict, lang: str, base: str) -> dict:
    t = lambda v: (v.get(lang) or v.get("en")) if isinstance(v, dict) else v  # noqa: E731
    links = profile.get("links", {})
    schools = [{"@type": "CollegeOrUniversity", "name": t(e["school"])} for e in profile.get("education", [])]
    return {
        "@context": "https://schema.org",
        "@type": "Person",
        "name": t(profile["name"]),
        "url": base + ("/zh/" if lang == "zh" else "/"),
        "description": t(profile.get("headline", "")),
        "affiliation": schools[0] if schools else None,
        "alumniOf": schools[1:],
        "knowsAbout": [t(i) for i in profile.get("interests", [])],
        "sameAs": [u for u in (links.get("github"), links.get("linkedin")) if u],
    }


def page_list(projects) -> list[str]:
    """Every public page path (without language prefix), for the sitemap."""
    return ["", "projects/", "research/", "about/"] + [f"projects/{p.slug}/" for p in projects]


def _sitemap(base: str, paths: list[str]) -> str:
    rows = []
    for path in paths:
        alts = "".join(
            f'\n    <xhtml:link rel="alternate" hreflang="{tag}" href="{xml_escape(base + pre + "/" + path)}"/>'
            for tag, pre in (("en", ""), ("zh-CN", "/zh"), ("x-default", "")))
        for pre in ("", "/zh"):
            rows.append(f"  <url>\n    <loc>{xml_escape(base + pre + '/' + path)}</loc>{alts}\n  </url>")
    return ('<?xml version="1.0" encoding="UTF-8"?>\n'
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" '
            'xmlns:xhtml="http://www.w3.org/1999/xhtml">\n' + "\n".join(rows) + "\n</urlset>\n")


def render_site(site: Site, root: Path, out: Path):
    root, out = Path(root), Path(out)
    out.mkdir(parents=True, exist_ok=True)
    _copy_public_assets(root, out)
    base_url = str(site.profile["site_url"]).rstrip("/")
    all_site = site

    @lru_cache(maxsize=None)
    def dims(src):
        """(width, height) of a public still, or None; used for width/height attributes and og:image."""
        return image_size(root / src) if src else None

    def media_dims(m):
        return dims(m.poster if m.kind in ("video", "gif") and m.poster else m.src)

    for lang in ("en", "zh"):
        site = localize(all_site, lang)
        projects = [p for p in site.projects if not p.private]
        by_slug = {p.slug: p for p in projects}
        featured = [by_slug[s] for s in site.profile.get("featured", []) if s in by_slug]
        hero_p, hero_m = _hero(projects)
        env = make_env(root, lang)
        prefix = "/zh" if lang == "zh" else ""
        other = "" if lang == "zh" else "/zh"
        ctx = dict(profile=site.profile, projects=projects, featured=featured, sui=SITE_UI[lang], prefix=prefix,
                   other_prefix=other, groups=GROUP_ORDER, site_url=base_url,
                   lang_tag=LANG_TAGS[lang], other_lang_tag=LANG_TAGS["zh" if lang == "en" else "en"],
                   og_locale=OG_LOCALES[lang], og_locale_alt=OG_LOCALES["zh" if lang == "en" else "en"],
                   hero_p=hero_p, hero_m=hero_m, default_image=hero_m.poster if hero_m else None,
                   web_media=lambda p: [(i, m) for i, m in enumerate(p.media) if m.web],
                   project_image=_project_image)
        env.globals.update(dims=dims, media_dims=media_dims)
        base = out / prefix.lstrip("/")
        pages = {"index.html": ("site/home.html", ""), "projects/index.html": ("site/projects.html", "projects/"),
                 "research/index.html": ("site/research.html", "research/"),
                 "about/index.html": ("site/about.html", "about/")}
        for dest, (tpl, path) in pages.items():
            extra = {"person_ld": _json_ld(_person_schema(site.profile, lang, base_url))} if path == "" else {}
            _write(base / dest, env.get_template(tpl).render(**ctx, **extra, path=path))
        for i, p in enumerate(projects):
            prev_p = projects[i - 1] if i > 0 else None
            next_p = projects[i + 1] if i + 1 < len(projects) else None
            _write(base / "projects" / p.slug / "index.html",
                   env.get_template("site/project.html").render(**ctx, p=p, prev_p=prev_p, next_p=next_p,
                                                                path=f"projects/{p.slug}/"))
        if lang == "en":
            _write(out / "404.html", env.get_template("site/404.html").render(**ctx, path=None))
    _write(out / "sitemap.xml", _sitemap(base_url, page_list(projects)))
    _write(out / "robots.txt", f"User-agent: *\nAllow: /\n\nSitemap: {base_url}/sitemap.xml\n")
    (out / ".nojekyll").write_text("")
