import pytest

from portfolio.content import ContentError, load_site
from tests.conftest import project_dict, write_project


def test_missing_lang_field_fails(content_dir):
    d = project_dict("beta")
    del d["en"]["problem"]
    write_project(content_dir, d)
    with pytest.raises(ContentError) as e:
        load_site(content_dir)
    assert "beta" in str(e.value) and "en.problem" in str(e.value)


def test_projects_sorted_by_order(content_dir):
    write_project(content_dir, project_dict("late", order=30))
    write_project(content_dir, project_dict("early", order=5))
    site = load_site(content_dir)
    assert [p.slug for p in site.projects] == ["early", "late"]


def test_unknown_group_fails(content_dir):
    write_project(content_dir, project_dict("gamma", group="misc"))
    with pytest.raises(ContentError, match="gamma"):
        load_site(content_dir)


def test_media_fields_parsed(content_dir):
    d = project_dict("delta")
    d["media"] = [{"kind": "video", "src": "assets/x.mp4", "web": True,
                   "caption": {"zh": "c", "en": "c"}, "frames": ["assets/f1.jpg"]}]
    write_project(content_dir, d)
    m = load_site(content_dir).projects[0].media[0]
    assert (m.kind, m.src, m.web, m.frames) == ("video", "assets/x.mp4", True, ["assets/f1.jpg"])


def test_diagram_nodes_need_both_langs(content_dir):
    d = project_dict("eps")
    d["diagram"] = [{"nodes": [{"t": {"zh": "a", "en": "a"}}, {"t": {"zh": "b"}}]}]
    write_project(content_dir, d)
    with pytest.raises(ContentError, match="eps"):
        load_site(content_dir)


def test_diagram_parsed(content_dir):
    d = project_dict("zeta")
    d["diagram"] = [{"nodes": [{"t": {"zh": "a", "en": "a"}, "hot": True}],
                     "down": {"zh": "x", "en": "x"}}]
    write_project(content_dir, d)
    row = load_site(content_dir).projects[0].diagram[0]
    assert row["nodes"][0]["hot"] is True and row["down"]["en"] == "x"
