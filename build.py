"""Build the portfolio.

  python build.py --check          validate content and run the redaction lint
  python build.py --pdf zh|en|all  print HTML -> PDF (public variant; add --private for real footage)
  python build.py --site           render the website into site/
  python build.py --all            everything
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

from portfolio.content import load_site
from portfolio.lint import lint_content_files, lint_site, lint_text, load_terms

ROOT = Path(__file__).resolve().parent


def check(out_dir=None) -> int:
    site = load_site(ROOT / "content")
    terms = load_terms(ROOT / "lint_terms.txt")
    hits = lint_site(site, root=ROOT, out_dir=out_dir, terms=terms)
    hits += lint_content_files(ROOT / "content", terms)
    for h in hits:
        print("LINT:", h)
    print(f"{len(site.projects)} projects, {len(hits)} lint hits")
    return 1 if hits else 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--pdf", choices=["zh", "en", "all"])
    ap.add_argument("--private", action="store_true")
    ap.add_argument("--site", action="store_true")
    ap.add_argument("--all", action="store_true")
    a = ap.parse_args(argv)
    if check():
        return 1
    if a.pdf or a.all:
        from portfolio.pdf import build_pdfs
        build_pdfs(load_site(ROOT / "content"), ROOT, langs=["zh", "en"] if (a.all or a.pdf == "all") else [a.pdf],
                   private=a.private)
        terms = load_terms(ROOT / "lint_terms.txt")
        bad = [f"{h.name}: {x}" for h in (ROOT / "print").glob("*.html")
               for x in lint_text(h.read_text(encoding="utf8"), terms)]
        for b in bad:
            print("LINT (print):", b)
        if bad:
            return 1
    if a.site or a.all:
        from portfolio.site import render_site
        render_site(load_site(ROOT / "content"), ROOT, ROOT / "site")
        return check(out_dir=ROOT / "site")
    return 0


if __name__ == "__main__":
    sys.exit(main())
