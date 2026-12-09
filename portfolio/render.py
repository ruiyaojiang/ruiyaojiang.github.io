"""Shared Jinja environment and the print (PDF) renderer."""
from __future__ import annotations

from datetime import date

import re
from pathlib import Path

import markdown
import yaml
from jinja2 import Environment, FileSystemLoader, select_autoescape
from markupsafe import Markup

from portfolio.content import Site

ROOT = Path(__file__).resolve().parents[1]

UI = yaml.safe_load((ROOT / "content" / "ui.yaml").read_text(encoding="utf8"))["print"]

GROUP_ORDER = ["research", "robotics", "agents", "earlier"]

# Print-only labels that are layout vocabulary rather than content.
_UI_ALL = yaml.safe_load((ROOT / "content" / "ui.yaml").read_text(encoding="utf8"))
PRINT_EXTRA = _UI_ALL["print_extra"]
_SEP = _UI_ALL["title_split"]["separators"]      # full-width punctuation, kept out of source
_TRAIL = _UI_ALL["title_split"]["trailing"]

# Print geometry in mm. Must match the @page margins in static/print.css.
PAGE_W = 210.0
SIDE_MARGIN = 14.0
CONTENT_W = PAGE_W - 2 * SIDE_MARGIN
GAP = 4.0              # gap between figures in a row
STRIP_GAP = 1.4        # gap between keyframes in a strip
SIDE_CAPTION = 44.0    # a figure narrower than CONTENT_W - this gets its caption beside it
HERO_MAX_H = 86.0      # tallest the opening figure of a project may be
WIDE_MAX_H = 68.0      # tallest any later full-row figure may be
ROW_MIN_H = 46.0       # narrow figures share a row while the row stays at least this tall
ROW_MAX_H = 64.0       # tallest a row of narrow figures may be
PT = 25.4 / 72         # mm per pt
CHART_SCALE = 0.86     # charts print at 86 % of their natural size: chart text ~7.5 pt, next to 8.9 pt body
CHART_MIN_SCALE = 0.72 # never shrink a chart below this to make it fit beside the results
# Copyfitting: a project whose last page would hold only a few lines is printed again at a tighter
# level (see portfolio/pdf.py). The level scales figure heights and charts; CSS tightens the type.
FIT_SCALE = {0: 1.0, 1: 0.88, 2: 0.76}


def page_url(site: Site, lang: str, slug: str | None = None) -> str:
    base = site.profile["site_url"].rstrip("/")
    prefix = "/zh" if lang == "zh" else ""
    return f"{base}{prefix}/projects/{slug}/" if slug else f"{base}{prefix}/"


_DATE_TOKEN = re.compile(r"\b((?:19|20)\d\d)(?:[-.](\d\d))?(?:[-.](\d\d))?\b")
_DATE_ONLY = re.compile(r"^\s*(?:19|20)\d\d(?:[-.]\d\d){0,2}(?:\s*[–-]\s*(?:(?:19|20)\d\d(?:[-.]\d\d){0,2})?)?\s*$")


def format_date(value, lang: str) -> str:
    """Format a stored date or date range for one language. Content stores year-first
    (2026, 2026.11, 2026.11.09, "2025.10 – 2027.09"). Chinese keeps that form; English follows
    German convention, year last (2026, 11.2026, 09.11.2026, "10.2025 – 09.2027"). Anything that
    is not a date (e.g. "TUM") passes through unchanged."""
    s = "" if value is None else str(value)
    if not _DATE_ONLY.match(s):
        return s

    def one(m):
        y, mo, d = m.groups()
        parts = [y] + [x for x in (mo, d) if x]
        return ".".join(parts) if lang == "zh" else ".".join(reversed(parts))

    s = _DATE_TOKEN.sub(one, s.strip())
    s = re.sub(r"\s*[–-]\s*", " – ", s)                # en dash with spaces between ends
    return s.rstrip()


def make_env(root: Path, lang: str) -> Environment:
    env = Environment(loader=FileSystemLoader(str(root / "templates")),
                      autoescape=select_autoescape(["html"]), trim_blocks=True, lstrip_blocks=True)

    def t(value):
        if isinstance(value, dict):
            return value.get(lang) or value.get("en") or ""
        return value or ""

    def md(text):
        return Markup(markdown.markdown(t(text) if isinstance(text, dict) else (text or ""),
                                        extensions=["sane_lists"]))

    def svg(name):
        p = root / "assets" / "charts" / f"{name}_{lang}.svg"
        s = p.read_text(encoding="utf8")
        s = s[s.index("<svg"):]
        s = re.sub(r'(<svg[^>]*?)\s(width|height)="[^"]*"', r"\1", s, count=2)
        return Markup(s)

    env.filters["t"] = t
    env.filters["md"] = md
    env.filters["dt"] = lambda v: format_date(v, lang)
    today = date.today()
    env.globals.update(svg=svg, ui=UI[lang], lang=lang, group_order=GROUP_ORDER,
                       build_year=today.year, build_month=today.strftime("%Y.%m"))
    return env


def visible_media(project, private: bool):
    """(original index, media) pairs shown in this variant. The index is the item's position in
    project.media, which is what the website uses for its #m-<i> anchors."""
    return [(i, m) for i, m in enumerate(project.media) if m.web or private]


# ---------------------------------------------------------------- print layout helpers

def _aspect(root: Path, rel: str | None, default: float = 16 / 9) -> float:
    if not rel:
        return default
    try:
        from PIL import Image
        with Image.open(Path(root) / rel) as im:
            w, h = im.size
        return w / h if h else default
    except Exception:
        return default


def _strip(root, frames, width):
    """Keyframe strip of the given width: frame aspect and resulting height (mm)."""
    n = len(frames)
    ar = _aspect(root, frames[0])
    fw = (width - STRIP_GAP * (n - 1)) / n
    return {"frames": frames, "n": n, "h": round(fw / ar, 2)}


def _figure(root, idx, m):
    """Describe how one media item prints: which picture, whether a keyframe strip follows."""
    video = m.kind in ("video", "gif")
    if video:
        pic = m.poster or (m.frames[0] if m.frames else None)
        strip = bool(m.frames) and m.wide
    elif m.frames:                       # an image item that is a sequence of keyframes
        pic, strip = None, True
    else:
        pic, strip = m.src, False
    return {"m": m, "idx": idx, "pic": pic, "ar": _aspect(root, pic) if pic else None,
            "strip": strip, "video": video}


def _full_row(root, f, k=1.0, max_h=WIDE_MAX_H):
    """A figure that owns a whole row: picture as large as allowed, caption below or beside."""
    w = CONTENT_W
    max_h *= k
    if f["pic"]:
        h = w / f["ar"]
        if h > max_h and CONTENT_W - max_h * f["ar"] >= SIDE_CAPTION * k:
            w = max_h * f["ar"]
            h = max_h
        f["h"] = round(h, 2)
    f["w"] = round(w, 2)
    f["side"] = w <= CONTENT_W - SIDE_CAPTION * k
    if f["strip"]:
        f["s"] = _strip(root, f["m"].frames, w)
    return [f]


def _pack(figs, k=1.0):
    """Pack narrow figures into rows of equal picture height (a justified gallery)."""
    rows, cur = [], []

    def height(row):
        return (CONTENT_W - GAP * (len(row) - 1)) / sum(f["ar"] for f in row)

    for f in figs:
        if cur and (len(cur) >= 3 or height(cur + [f]) < ROW_MIN_H * k):
            rows.append(cur)
            cur = []
        cur.append(f)
    if cur:
        rows.append(cur)
    out = []
    for row in rows:
        h = min(height(row), ROW_MAX_H * k)
        for f in row:
            f["h"] = round(h, 2)
            f["w"] = round(h * f["ar"], 2)
            f["side"] = len(row) == 1 and f["w"] <= CONTENT_W - SIDE_CAPTION * k
        out.append(row)
    return out


def print_media(root: Path, project, private: bool, level: int = 0) -> dict:
    """Hero figure and gallery rows for one project, in print geometry (mm)."""
    k = FIT_SCALE[level]
    figs = [_figure(root, i, m) for i, m in visible_media(project, private)]
    hero = None
    if figs and figs[0]["m"].wide:
        hero = _full_row(root, figs.pop(0), k, HERO_MAX_H)[0]
    full = [f for f in figs if f["m"].wide or not f["pic"]]
    narrow = [f for f in figs if not any(f is g for g in full)]
    rows = [_full_row(root, f, k) for f in full] + _pack(narrow, k)
    return {"hero": hero, "rows": rows}


def _svg_size(root: Path, name: str, lang: str) -> tuple[float, float]:
    """Natural size of a chart in mm, from its width/height (pt) or viewBox."""
    p = Path(root) / "assets" / "charts" / f"{name}_{lang}.svg"
    try:
        head = p.read_text(encoding="utf8")
        tag = head[head.index("<svg"):head.index(">", head.index("<svg"))]
    except (OSError, ValueError):
        return 140.0, 50.0
    vb = re.search(r'viewBox="([\d.\s-]+)"', tag)
    if vb:
        _, _, w, h = (float(x) for x in vb.group(1).split())
    else:
        w = float(re.search(r'width="([\d.]+)', tag).group(1))
        h = float(re.search(r'height="([\d.]+)', tag).group(1))
    return w * PT, h * PT


def print_charts(root: Path, project, lang: str, level: int = 0) -> dict:
    """Chart placement. A single narrow chart sits beside the results; others get their own rows
    at ~86 % of natural size (fonts as designed), two per row when both fit at >= 72 %."""
    scale = CHART_SCALE * (1 + FIT_SCALE[level]) / 2     # charts shrink at half the figure rate
    charts = [dict(c, nat=_svg_size(root, c["name"], lang)) for c in project.charts]
    half = 86.0                        # widest chart that leaves the results text ~80 mm beside it
    if len(charts) == 1 and charts[0]["nat"][0] * CHART_MIN_SCALE <= half:
        c = charts[0]
        c["w"] = round(min(c["nat"][0] * scale, half), 2)
        return {"beside": c, "rows": []}
    rows, i = [], 0
    while i < len(charts):
        a = charts[i]
        b = charts[i + 1] if i + 1 < len(charts) else None
        if b and max(a["nat"][0], b["nat"][0]) * CHART_MIN_SCALE <= half:
            for c in (a, b):
                c["w"], c["side"] = round(min(c["nat"][0] * scale, half), 2), False
            rows.append([a, b])
            i += 2
            continue
        a["w"] = round(min(a["nat"][0] * scale, CONTENT_W), 2)
        a["side"] = a["w"] <= CONTENT_W - SIDE_CAPTION
        rows.append([a])
        i += 1
    return {"beside": None, "rows": rows}


def css_str(value) -> Markup:
    """A quoted CSS string literal, safe inside a <style> element."""
    s = str(value).replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ").replace("<", "\\3C ")
    return Markup(f'"{s}"')


def short_title(title: str, lang: str) -> str:
    """Running-footer label: the title up to its first colon, comma or bracket, cut at a word."""
    head = re.split(r"\s*[:,(" + _SEP + "]", title, maxsplit=1)[0].strip() or title
    limit = 28 if lang == "zh" else 52
    if len(head) <= limit:
        return head
    cut = head[:limit]
    if lang != "zh" and " " in cut:
        cut = cut.rsplit(" ", 1)[0]
    return cut.rstrip(" ,-" + _TRAIL) + "…"


def render_print(site: Site, root: Path, lang: str, out: Path, private: bool = False,
                 pages: dict | None = None, fit: dict | None = None) -> Path:
    """Render the print HTML. `pages` maps anchor ids (glance, toc, p-<slug>) to printed page
    numbers and `fit` maps project slugs to a copyfitting level (0-2); the PDF builder fills both
    from earlier passes (see portfolio/pdf.py)."""
    fit = fit or {}
    root = Path(root)
    env = make_env(root, lang)
    env.filters["css_str"] = css_str
    projects = [p for p in site.projects]
    numbered = {p.slug: i + 1 for i, p in enumerate(projects)}
    html = env.get_template("print/portfolio.html").render(
        site=site, profile=site.profile, projects=projects, numbered=numbered, private=private,
        media_for=lambda p: print_media(root, p, private, fit.get(p.slug, 0)),
        charts_for=lambda p: print_charts(root, p, lang, fit.get(p.slug, 0)), fit=fit,
        short_title=lambda p: short_title(p.text[lang]["title"], lang),
        page_url=lambda slug=None: page_url(site, lang, slug), pages=pages or {},
        x=PRINT_EXTRA[lang], asset_root="",
    )
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html, encoding="utf8")
    return out
