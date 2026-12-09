"""Print the portfolio HTML to PDF with headless Windows Chrome and check the result.

Chrome cannot resolve target-counter(), so the contents page gets its page numbers from a
two-pass build: print once, read where every section landed from the PDF's named destinations,
render again with those numbers and print again. The outline (bookmarks) is then rewritten as a
clean group -> project tree instead of Chrome's heading dump."""
from __future__ import annotations

import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path

import pymupdf

from portfolio.render import GROUP_ORDER, UI, render_print

CHROME = Path("/mnt/c/Program Files/Google/Chrome/Application/chrome.exe")


def _win_home() -> str:
    """The Windows user profile (e.g. C:\\Users\\name), asked from Windows itself."""
    out = subprocess.run(["cmd.exe", "/c", "echo %USERPROFILE%"], capture_output=True, text=True, cwd="/mnt/c")
    return out.stdout.strip()


WIN_STAGE_W = _win_home() + r"\wr_tmp\pf_build"
WIN_STAGE = Path(subprocess.run(["wslpath", WIN_STAGE_W], capture_output=True, text=True).stdout.strip())


@dataclass
class PdfReport:
    pages: int
    n_links: int
    n_internal_links: int
    outline_len: int


# Videos never reach the PDF (it prints posters and keyframes), so they are not staged.
_SKIP = shutil.ignore_patterns("*.mp4", "*.webm", "*.mov", "*.mkv")


def _copy_present(src, dst):
    """copy2 that tolerates a file vanishing mid-copy (media scripts may be rewriting assets)."""
    try:
        return shutil.copy2(src, dst)
    except FileNotFoundError:
        return dst


def _stage(root: Path, html: Path, private: bool) -> str:
    WIN_STAGE.mkdir(parents=True, exist_ok=True)
    for d in ("assets", "static") + (("private",) if private else ()):
        shutil.copytree(root / d, WIN_STAGE / d, dirs_exist_ok=True, ignore=_SKIP, copy_function=_copy_present)
    if not private and (WIN_STAGE / "private").exists():
        shutil.rmtree(WIN_STAGE / "private")
    shutil.copy(html, WIN_STAGE / html.name)
    return WIN_STAGE_W + "\\" + html.name


def print_pdf(html: Path, pdf: Path, root: Path, private: bool = False) -> Path:
    win_html = _stage(Path(root), Path(html), private)
    out_name = Path(pdf).name
    subprocess.run([str(CHROME), "--headless", "--disable-gpu", "--no-pdf-header-footer",
                    "--generate-pdf-document-outline", "--virtual-time-budget=8000",
                    f"--print-to-pdf={WIN_STAGE_W}\\{out_name}", win_html],
                   check=True, capture_output=True, timeout=300)
    pdf = Path(pdf)
    pdf.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy(WIN_STAGE / out_name, pdf)
    return pdf


def section_pages(pdf: Path) -> dict[str, int]:
    """1-based page of every linked anchor (glance, toc, p-<slug>, ...), from named destinations."""
    with pymupdf.open(pdf) as doc:
        return {name: d["page"] + 1 for name, d in doc.resolve_names().items() if d.get("page", -1) >= 0}


def write_outline(pdf: Path, site, lang: str, pages: dict[str, int]) -> None:
    """Replace Chrome's heading-based outline with: glance, contents, then group -> projects."""
    ui = UI[lang]
    toc = []
    if "glance" in pages:
        toc.append([1, ui["glance"], pages["glance"]])
    if "toc" in pages:
        toc.append([1, ui["contents"], pages["toc"]])
    numbered = {p.slug: i + 1 for i, p in enumerate(site.projects)}
    for g in GROUP_ORDER:
        items = [p for p in site.projects if p.group == g and f"p-{p.slug}" in pages]
        if not items:
            continue
        toc.append([1, ui["groups"][g], pages[f"p-{items[0].slug}"]])
        for p in items:
            toc.append([2, f"{numbered[p.slug]:02d}  {p.text[lang]['title']}", pages[f"p-{p.slug}"]])
    tmp = Path(pdf).with_suffix(".outline.pdf")
    with pymupdf.open(pdf) as doc:
        doc.set_toc(toc)
        name = site.profile["name"]
        name = name.get(lang) or name.get("en") if isinstance(name, dict) else name
        doc.set_metadata({**doc.metadata, "title": f"{name} · {ui['portfolio']}", "author": name})
        doc.save(tmp, deflate=True)
    tmp.replace(pdf)


def check_pdf(pdf: Path) -> PdfReport:
    doc = pymupdf.open(pdf)
    links = [lk for page in doc for lk in page.get_links()]
    internal = [lk for lk in links if lk.get("kind") in (pymupdf.LINK_GOTO, pymupdf.LINK_NAMED)]
    return PdfReport(pages=doc.page_count, n_links=len(links), n_internal_links=len(internal),
                     outline_len=len(doc.get_toc()))


TOP_MM, BOTTOM_MM = 13.0, 15.0   # @page margins in static/print.css
TAIL = 0.3                       # a last page filled less than this (share of the type area) is a tail


def project_spans(pdf: Path) -> dict[str, tuple[int, float]]:
    """slug -> (pages the project takes, how full its last page is, 0..1 of the type area)."""
    with pymupdf.open(pdf) as doc:
        starts = sorted((d["page"], n[2:]) for n, d in doc.resolve_names().items()
                        if n.startswith("p-") and d.get("page", -1) >= 0)
        h = doc[0].rect.height
        top, bottom = TOP_MM * 72 / 25.4, h - BOTTOM_MM * 72 / 25.4
        out = {}
        for (first, slug), (nxt, _) in zip(starts, starts[1:] + [(doc.page_count, "")]):
            page = doc[nxt - 1]
            ys = [b[3] for b in page.get_text("blocks") if b[3] < bottom + 1]
            ys += [i["bbox"][3] for i in page.get_image_info() if i["bbox"][3] < bottom + 1]
            ys += [d["rect"].y1 for d in page.get_drawings() if d["rect"].y1 < bottom + 1]
            fill = (max(ys) - top) / (bottom - top) if ys else 0.0
            out[slug] = (nxt - first, round(fill, 3))
        return out


def build_pdf(site, root: Path, lang: str, private: bool = False) -> Path:
    """Print one language in passes:
    1. copyfitting: a project whose last page is only a short tail is printed again at fit level
       1, then 2 (tighter type, smaller figures); a level is kept only if it saves the page;
    2. page numbers: print until the contents page carries the page every section starts on."""
    root = Path(root)
    from portfolio.content import localize
    site = localize(site, lang)
    suffix = "_private" if private else ""
    html_path = root / "print" / f"portfolio_{lang}{suffix}.html"
    dest = (root / "private" / "pdf" if private else root / "assets" / "pdf") / f"Ruiyao_Jiang_Portfolio_{lang.upper()}{suffix}.pdf"

    def run(fit, pages):
        html = render_print(site, root, lang, html_path, private=private, pages=pages, fit=fit)
        return print_pdf(html, dest, root=root, private=private)

    fit: dict[str, int] = {}
    base = project_spans(run(fit, {}))
    tails = {s for s, (n, f) in base.items() if n >= 2 and f < TAIL}
    for level in (1, 2):
        if not tails:
            break
        trial = project_spans(run({**fit, **{s: level for s in tails}}, {}))
        saved = {s for s in tails if trial.get(s, base[s])[0] < base[s][0]}
        fit.update({s: level for s in saved})
        tails -= saved

    pages: dict[str, int] = {}
    for _ in range(3):
        pdf = run(fit, pages)
        found = section_pages(pdf)
        if found == pages:
            break
        pages = found
    else:
        raise RuntimeError(f"{dest.name}: contents page numbers did not settle")
    write_outline(pdf, site, lang, pages)
    if fit:
        print(f"  {dest.name}: copyfitted " + ", ".join(f"{s} (level {l})" for s, l in sorted(fit.items())))
    return pdf


def build_pdfs(site, root: Path, langs, private: bool = False) -> list[Path]:
    out = []
    for lang in langs:
        pdf = build_pdf(site, root, lang, private=private)
        rep = check_pdf(pdf)
        print(f"{pdf.name}: {rep.pages} pages, {rep.n_internal_links} internal links, outline {rep.outline_len}")
        out.append(pdf)
    return out
