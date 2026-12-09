import re
from pathlib import Path

import pytest

from portfolio.content import load_site
from portfolio.render import render_print

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture(scope="module")
def site():
    return load_site(ROOT / "content")


@pytest.mark.parametrize("lang", ["zh", "en"])
def test_all_internal_anchors_exist(site, tmp_path, lang):
    html = render_print(site, ROOT, lang, tmp_path / f"p_{lang}.html").read_text(encoding="utf8")
    ids = set(re.findall(r'id="([^"]+)"', html))
    targets = set(re.findall(r'href="#([^"]+)"', html))
    assert targets, "no internal links"
    assert targets <= ids, targets - ids


def test_every_project_has_toc_entry_and_back_link(site, tmp_path):
    html = render_print(site, ROOT, "zh", tmp_path / "p.html").read_text(encoding="utf8")
    for p in site.projects:
        assert f'href="#p-{p.slug}"' in html
    assert html.count('href="#toc"') >= len(site.projects)


def test_public_variant_excludes_private_media(site, tmp_path):
    html = render_print(site, ROOT, "en", tmp_path / "p.html", private=False).read_text(encoding="utf8")
    assert "private/frames" not in html
    priv = render_print(site, ROOT, "en", tmp_path / "q.html", private=True).read_text(encoding="utf8")
    assert "private/frames" in priv


def test_play_links_point_to_site_pages(site, tmp_path):
    html = render_print(site, ROOT, "zh", tmp_path / "p.html").read_text(encoding="utf8")
    assert "https://ruiyaojiang.github.io/zh/projects/monocular-manipulation/" in html
    en = render_print(site, ROOT, "en", tmp_path / "e.html").read_text(encoding="utf8")
    assert "https://ruiyaojiang.github.io/projects/monocular-manipulation/" in en


@pytest.mark.parametrize("lang", ["zh"])
def test_pdf_has_internal_links_and_outline(site, tmp_path, lang):
    from portfolio.pdf import check_pdf, print_pdf
    html = render_print(site, ROOT, lang, ROOT / "print" / f"test_{lang}.html")
    pdf = print_pdf(html, tmp_path / f"t_{lang}.pdf", root=ROOT)
    rep = check_pdf(pdf)
    n = len(site.projects)
    assert rep.n_internal_links >= 2 * n
    assert rep.outline_len >= n
    assert 16 <= rep.pages <= 30


def test_play_anchor_uses_original_media_index(site, tmp_path):
    """A web:false item ahead of a video must not shift the video's #m-<i> anchor (reviewer M2):
    the website numbers media by their position in p.media, so the PDF must too."""
    import copy

    from portfolio.content import Media
    s = copy.deepcopy(site)
    p = next(p for p in s.projects if any(m.kind in ("video", "gif") and m.web for m in p.media))
    first_video = next(i for i, m in enumerate(p.media) if m.kind in ("video", "gif") and m.web)
    p.media.insert(0, Media(kind="image", src="private/frames/test/hidden.jpg", web=False,
                            caption={"zh": "x", "en": "x"}, frames=["private/frames/test/f1.jpg"]))
    want = first_video + 1
    for private in (False, True):
        html = render_print(s, ROOT, "en", tmp_path / f"m_{private}.html", private=private).read_text(encoding="utf8")
        assert f'{p.slug}/#m-{want}"' in html
        assert f'id="m-{p.slug}-{want}"' in html
        assert f'{p.slug}/#m-{first_video}"' not in html
        assert ("private/frames/test" in html) == private


def test_contents_page_numbers_and_fit_levels(site, tmp_path):
    pages = {"glance": 2, "toc": 3} | {f"p-{p.slug}": 10 + i for i, p in enumerate(site.projects)}
    slug = site.projects[0].slug
    html = render_print(site, ROOT, "en", tmp_path / "t.html", pages=pages, fit={slug: 2}).read_text(encoding="utf8")
    assert '<span class="toc-pg">10</span>' in html
    assert f'fit2" id="p-{slug}"' in html
    plain = render_print(site, ROOT, "en", tmp_path / "u.html").read_text(encoding="utf8")
    assert '<span class="toc-pg"></span>' in plain
