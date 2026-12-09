import re
from pathlib import Path

import pytest

from portfolio.content import load_site
from portfolio.render import format_date
from portfolio.site import render_site

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize("value, en, zh", [
    ("2026", "2026", "2026"),
    ("2026.11", "11.2026", "2026.11"),
    ("2026-11", "11.2026", "2026.11"),
    ("2026.11.09", "09.11.2026", "2026.11.09"),
    ("2025.10 – 2027.09", "10.2025 – 09.2027", "2025.10 – 2027.09"),
    ("2022 – 2025", "2022 – 2025", "2022 – 2025"),
    ("2026.03 –", "03.2026 –", "2026.03 –"),
    ("TUM", "TUM", "TUM"),
    ("", "", ""),
])
def test_format_date(value, en, zh):
    assert format_date(value, "en") == en
    assert format_date(value, "zh") == zh


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    out = tmp_path_factory.mktemp("site")
    render_site(load_site(ROOT / "content"), ROOT, out)
    return out


def _visible(html: str) -> str:
    html = re.sub(r"(?is)<(script|style)\b.*?</\1>", " ", html)
    return re.sub(r"<[^>]+>", " ", html)          # drops tags with their attributes (datetime=...)


def test_dates_uniform_per_language(built):
    bad = []
    for f in built.rglob("*.html"):
        zh = "zh" in f.relative_to(built).parts
        text = _visible(f.read_text(encoding="utf8"))
        pats = [r"\b20\d\d-\d\d\b"] + ([r"\b\d\d\.20\d\d\b"] if zh else [r"\b(19|20)\d\d\.\d\d\b"])
        for pat in pats:
            for m in re.finditer(pat, text):
                bad.append((str(f.relative_to(built)), m.group(0)))
    assert not bad, bad[:20]
