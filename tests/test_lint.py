from portfolio.content import load_site
from portfolio.lint import lint_site, lint_text
from tests.conftest import project_dict, write_project


def test_ipv4_flagged():
    assert lint_text("robot at 192.0.2.10 ready", [])


def test_version_numbers_not_flagged_as_ip():
    assert lint_text("libfranka 0.20.4 and ROS 2", []) == []


def test_phone_flagged():
    assert lint_text("call 0049 151 2345 6789", [])


def test_term_case_insensitive():
    assert lint_text("Built for ACME Corp", ["acme"])


def test_missing_media_flagged(content_dir, tmp_path):
    d = project_dict("m1")
    d["media"] = [{"kind": "image", "src": "assets/nope.png", "caption": {"zh": "c", "en": "c"}}]
    write_project(content_dir, d)
    hits = lint_site(load_site(content_dir), root=tmp_path, out_dir=None, terms=[])
    assert any("assets/nope.png" in h for h in hits)


def test_private_media_in_site_flagged(content_dir, tmp_path):
    (tmp_path / "assets").mkdir()
    (tmp_path / "assets" / "real.jpg").write_bytes(b"x")
    d = project_dict("m2")
    d["media"] = [{"kind": "image", "src": "assets/real.jpg", "web": False,
                   "caption": {"zh": "c", "en": "c"}}]
    write_project(content_dir, d)
    site_dir = tmp_path / "site"
    site_dir.mkdir()
    (site_dir / "index.html").write_text('<img src="/assets/real.jpg">')
    hits = lint_site(load_site(content_dir), root=tmp_path, out_dir=site_dir, terms=[])
    assert any("real.jpg" in h and "private" in h for h in hits)


def test_term_in_project_text_flagged(content_dir, tmp_path):
    d = project_dict("m3")
    d["zh"]["problem"] = "client SecretCo data"
    write_project(content_dir, d)
    hits = lint_site(load_site(content_dir), root=tmp_path, out_dir=None, terms=["secretco"])
    assert any("m3" in h for h in hits)


def test_missing_private_media_not_flagged_for_public_build(content_dir, tmp_path):
    d = project_dict("m4")
    d["media"] = [{"kind": "image", "src": "private/frames/x.jpg", "web": False,
                   "caption": {"zh": "c", "en": "c"}}]
    write_project(content_dir, d)
    hits = lint_site(load_site(content_dir), root=tmp_path, out_dir=None, terms=[])
    assert hits == []


def test_tracked_files_pass_redaction_lint():
    """Everything that would be pushed to the public repo is checked, not only rendered pages."""
    import subprocess
    from pathlib import Path

    from portfolio.lint import load_terms

    root = Path(__file__).resolve().parents[1]
    terms = load_terms(root / "lint_terms.txt")
    files = subprocess.run(["git", "ls-files"], cwd=root, capture_output=True, text=True, check=True).stdout.split()
    hits = []
    for f in files:
        p = root / f
        if f.startswith("tests/"):
            continue  # test fixtures hold fake IPs and phone numbers on purpose
        if p.suffix in (".py", ".md", ".yaml", ".yml", ".html", ".css", ".js", ".txt", ".svg"):
            for h in lint_text(p.read_text(encoding="utf8", errors="ignore"), terms):
                hits.append(f"{f}: {h}")
    assert not hits, hits[:30]


def test_templates_not_gitignored():
    import subprocess
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    r = subprocess.run(["git", "check-ignore", "templates/site/base.html", "templates/print/portfolio.html"],
                       cwd=root, capture_output=True, text=True)
    assert r.stdout.strip() == ""


def test_web_media_under_private_flagged(content_dir, tmp_path):
    (tmp_path / "private").mkdir()
    (tmp_path / "private" / "x.jpg").write_bytes(b"x")
    d = project_dict("m5")
    d["media"] = [{"kind": "image", "src": "private/x.jpg", "web": True, "caption": {"zh": "c", "en": "c"}}]
    write_project(content_dir, d)
    hits = lint_site(load_site(content_dir), root=tmp_path, out_dir=None, terms=[])
    assert any("private" in h for h in hits)


def test_term_in_diagram_or_profile_flagged(content_dir, tmp_path):
    from portfolio.lint import lint_content_files
    d = project_dict("m6")
    d["diagram"] = [{"nodes": [{"t": {"zh": "SecretCo", "en": "x"}}]}]
    write_project(content_dir, d)
    hits = lint_content_files(content_dir, terms=["secretco"])
    assert any("m6" in h for h in hits)
