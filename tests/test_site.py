import re
from pathlib import Path

import pytest

from portfolio.content import load_site
from portfolio.site import render_site

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    out = tmp_path_factory.mktemp("site")
    site = load_site(ROOT / "content")
    render_site(site, ROOT, out)
    return site, out


def test_every_project_page_exists_both_langs(built):
    site, out = built
    for p in site.projects:
        assert (out / "projects" / p.slug / "index.html").exists()
        assert (out / "zh" / "projects" / p.slug / "index.html").exists()
    for page in ("index.html", "projects/index.html", "research/index.html", "about/index.html"):
        assert (out / page).exists() and (out / "zh" / page).exists()


def test_no_private_assets_in_site(built):
    _, out = built
    for f in out.rglob("*"):
        assert "private" not in f.relative_to(out).parts
        if f.suffix == ".html":
            body = f.read_text(encoding="utf8")
            assert "private/frames" not in body and "real1.jpg" not in body


def test_internal_links_resolve(built):
    _, out = built
    missing = set()
    for f in out.rglob("*.html"):
        for href in re.findall(r'(?:href|src|poster)="(/[^"#?]*)', f.read_text(encoding="utf8")):
            target = out / href.lstrip("/")
            if href.endswith("/"):
                target = target / "index.html"
            if not target.exists():
                missing.add(href)
    assert not missing, sorted(missing)[:20]


def test_media_anchors_match_pdf_play_links(built):
    site, out = built
    p = next(p for p in site.projects if p.slug == "monocular-manipulation")
    html = (out / "zh" / "projects" / p.slug / "index.html").read_text(encoding="utf8")
    for i, m in enumerate(p.media):
        if m.web and m.kind in ("video", "gif"):
            assert f'id="m-{i}"' in html


def test_no_page_uses_video(built):
    """Covers and in-project animations are GIFs: no rendered page may contain a <video> element."""
    _, out = built
    hits = [str(f.relative_to(out)) for f in out.rglob("*.html") if "<video" in f.read_text(encoding="utf8")]
    assert not hits, hits


def test_animations_always_play_regardless_of_motion_settings(built):
    _, out = built
    html = (out / "index.html").read_text(encoding="utf8")
    hero = re.search(r'<a [^>]*class="hero-frame"[^>]*>(.*?)</a>', html, re.S).group(1)
    assert ".gif" in hero and 'loading="lazy"' not in hero
    for f in out.rglob("*.html"):
        assert "prefers-reduced-motion" not in f.read_text(encoding="utf8"), f
    assert "prefers-reduced-motion" not in (ROOT / "static" / "site.css").read_text(encoding="utf8")
    assert "prefers-reduced-motion" not in (ROOT / "static" / "site.js").read_text(encoding="utf8")


def test_email_not_in_plain_html(built):
    _, out = built
    html = (out / "index.html").read_text(encoding="utf8")
    assert "ruiyao.jiang@tum.de" not in html


def _pages(out):
    return [f for f in out.rglob("*.html") if f.name != "404.html"]


def _url_of(out, f, base):
    rel = f.relative_to(out).as_posix()
    return base + "/" + rel[: -len("index.html")]


def test_sitemap_lists_every_page(built):
    site, out = built
    base = site.profile["site_url"].rstrip("/")
    sitemap = (out / "sitemap.xml").read_text(encoding="utf8")
    locs = set(re.findall(r"<loc>([^<]+)</loc>", sitemap))
    pages = {_url_of(out, f, base) for f in _pages(out)}
    assert locs == pages
    assert all(u.startswith(base + "/") for u in locs)
    assert sitemap.count('hreflang="zh-CN"') == len(locs)


def test_robots_404_and_favicon(built):
    site, out = built
    base = site.profile["site_url"].rstrip("/")
    assert f"Sitemap: {base}/sitemap.xml" in (out / "robots.txt").read_text(encoding="utf8")
    nf = (out / "404.html").read_text(encoding="utf8")
    assert 'name="robots" content="noindex"' in nf and 'rel="canonical"' not in nf
    assert (out / "static" / "favicon.svg").exists() and (out / "static" / "apple-touch-icon.png").exists()


def test_every_page_has_canonical_hreflang_and_social_tags(built):
    site, out = built
    base = site.profile["site_url"].rstrip("/")
    for f in _pages(out):
        html = f.read_text(encoding="utf8")
        url = _url_of(out, f, base)
        assert f'<link rel="canonical" href="{url}">' in html, f
        assert f'<meta property="og:url" content="{url}">' in html, f
        en = url.replace(base + "/zh/", base + "/")
        zh = en.replace(base + "/", base + "/zh/", 1)
        assert f'hreflang="en" href="{en}"' in html and f'hreflang="zh-CN" href="{zh}"' in html, f
        assert 'hreflang="x-default"' in html
        for tag in ("og:title", "og:description", "og:image", "twitter:card", "twitter:title"):
            assert f'"{tag}"' in html, (f, tag)
        img = re.search(r'property="og:image" content="([^"]+)"', html).group(1)
        assert img.startswith(base + "/") and (out / img[len(base) + 1:]).exists(), img
        desc = re.search(r'name="description" content="([^"]*)"', html).group(1)
        import html as _html
        assert 20 <= len(_html.unescape(desc)) <= 201, (f, desc)


def test_project_pages_have_their_own_title_description_and_image(built):
    site, out = built
    from portfolio.content import localize
    for p in (p for p in localize(site, "en").projects if not p.private):
        html = (out / "projects" / p.slug / "index.html").read_text(encoding="utf8")
        assert f'<meta property="og:title" content="{p.text["en"]["title"]}' in html.replace("&#34;", '"')
        web = [m for m in p.media if m.web]
        if web:
            still = web[0].poster if web[0].kind in ("video", "gif") else web[0].src
            assert still in re.search(r'property="og:image" content="([^"]+)"', html).group(1)


def test_home_has_person_json_ld(built):
    import json
    site, out = built
    for page in ("index.html", "zh/index.html"):
        html = (out / page).read_text(encoding="utf8")
        block = re.search(r'<script type="application/ld\+json">(.*?)</script>', html, re.S).group(1)
        data = json.loads(block)
        assert data["@type"] == "Person" and data["name"]
        assert site.profile["links"]["github"] in data["sameAs"]
        assert "@" not in json.dumps(data).replace('"@context"', "").replace('"@type"', "")


def test_media_has_dimensions_and_videos_are_quiet(built):
    _, out = built
    for f in (out / "projects").rglob("index.html"):
        html = f.read_text(encoding="utf8")
        for tag in re.findall(r"<(?:video|img)\b[^>]*>", html):
            assert re.search(r'\bwidth="\d+" height="\d+"', tag), (f, tag)
            if tag.startswith("<video"):
                assert all(a in tag for a in (" muted", " loop", " playsinline", 'preload="none"')), tag
        for fig in re.findall(r'<figure class="media[^"]*" id="m-\d+">\s*<video[^>]*>', html):
            assert " controls" in fig


def test_filter_chips_and_theme_toggle_are_buttons(built):
    _, out = built
    html = (out / "projects" / "index.html").read_text(encoding="utf8")
    chips = re.findall(r"<button[^>]*data-filter[^>]*>", html)
    assert chips and all('type="button"' in c and "aria-pressed=" in c for c in chips)
    assert re.search(r'<button class="theme" type="button" aria-label="[^"]+" aria-pressed=', html)


def test_image_size_reader():
    from portfolio.site import image_size
    assert image_size(ROOT / "static" / "apple-touch-icon.png") == (180, 180)
    jpgs = sorted((ROOT / "assets" / "media").rglob("*.jpg"))[:5]
    try:
        from PIL import Image
    except ImportError:
        pytest.skip("Pillow not installed")
    for j in jpgs:
        with Image.open(j) as im:
            assert image_size(j) == im.size, j


def test_background_sky_on_every_site_page_only(built):
    _, out = built
    for f in out.rglob("*.html"):
        body = f.read_text(encoding="utf8")
        assert body.count('<canvas class="sky"') == 1, f
        assert body.count('aria-hidden="true"></canvas>') == 1, f
        assert body.count('<script src="/static/sky.js" defer></script>') == 1, f
    assert 'data-sky="home"' in (out / "index.html").read_text(encoding="utf8")
    assert (out / "static" / "sky.js").exists()
    for tpl in (ROOT / "templates" / "print").rglob("*.html"):
        assert "sky" not in tpl.read_text(encoding="utf8"), tpl
    css = (ROOT / "static" / "site.css").read_text(encoding="utf8")
    assert re.search(r"@media print \{[^}]*\.sky", css)
    js = (ROOT / "static" / "sky.js").read_text(encoding="utf8")
    # always-on flow, pointer ripples and click ripples, listened for on the whole window
    assert 'window.addEventListener("pointermove"' in js and 'window.addEventListener("pointerdown"' in js
    assert "prepFlow" in js and "addWave" in js
    # the sky is intentionally always at full strength (site owner's request): it must not
    # branch on prefers-reduced-motion at all, and the global reduced-motion CSS must spare it
    code = "\n".join(l for l in js.splitlines() if not l.lstrip().startswith("//"))
    assert "prefers-reduced-motion" not in code and "reduce" not in code
    assert "__sky" not in js  # no debug hooks shipped
    # dark theme: the star field, 15% denser than the original; light theme: drifting smoke
    assert "STARS_GAIN = 1.15" in js and "* STARS_GAIN" in js
    assert "function drawSmoke" in js and "function stepSmoke" in js and "function makeSmoke" in js
    assert "if (!colors.dark) return drawSmoke(now, dt);" in js
    # the smoke rides the same flow and the same ripples as the stars
    assert re.search(r"function stepSmoke[\s\S]*prepFlow\(t, SMOKE_FLOW\)[\s\S]*waves", js)
    # a theme switch at runtime re-reads the colours, resizes the canvas and restarts the smoke
    retheme = re.search(r"function retheme\(\) \{([\s\S]*?)\n  \}", js).group(1)
    assert "readColors()" in retheme and "sizeCanvas()" in retheme and "makeSmoke()" in retheme
    assert 'new MutationObserver(retheme).observe(root, { attributes: true, attributeFilter: ["data-theme"] })' in js
