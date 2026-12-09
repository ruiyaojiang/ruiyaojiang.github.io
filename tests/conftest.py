import shutil
from pathlib import Path

import pytest
import yaml

FIX = Path(__file__).parent / "fixtures" / "content"


def project_dict(slug="alpha", order=10, group="research"):
    text = {k: f"{k} text" for k in ("title", "tagline", "problem", "approach", "results", "contribution")}
    return {
        "slug": slug, "order": order, "group": group, "period": "2026", "private": False,
        "role": {"zh": "role", "en": "role"}, "stack": ["Python"],
        "metrics": [{"value": "1", "label": {"zh": "m", "en": "m"}}],
        "media": [],
        "zh": dict(text), "en": dict(text),
    }


@pytest.fixture
def content_dir(tmp_path):
    d = tmp_path / "content"
    shutil.copytree(FIX, d)
    return d


def write_project(content_dir, data):
    p = content_dir / "projects" / f"{data['slug']}.yaml"
    p.write_text(yaml.safe_dump(data, allow_unicode=True), encoding="utf8")
    return p
