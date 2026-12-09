"""One quiet chart style for every metric figure (SVG, text kept as text).

Palette and mark specs follow the dataviz reference instance: categorical slots in fixed
order (blue, orange, aqua), 2px lines, thin bars, hairline grid, text in ink tokens (never in
the series colour), selective direct labels, one axis.

Sizes are the natural print size. The PDF prints charts at ~86 % of it and puts two side by
side when each is at most ~119 mm wide, so the default figure width (3.3 in, ~100 mm after the
tight bounding box with its labels) is chosen for that; 9 pt text prints at ~7.7 pt. Bars always start at zero:
a chart whose story lives in a narrow value range (70-88 %) uses dots, not truncated bars.
"""
from __future__ import annotations

import warnings
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

# svg.fonttype "none" keeps text as text and the reader's fonts draw it; matplotlib's own
# layout font simply lacks CJK glyphs, which is harmless here.
warnings.filterwarnings("ignore", message=r"Glyph \d+ .* missing from font")

SERIES = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100"]
SERIES_SOFT = ["#9ec5f4", "#f6b79a", "#9fdcc4", "#f7d58a"]
INK = "#16181d"
INK2 = "#52514e"
MUTED = "#8a8985"
GRID = "#e4e3de"
SURFACE = "white"
FONTS = ["Inter", "Noto Sans SC", "Microsoft YaHei", "DejaVu Sans"]
HALF_W = 3.3     # inches: pairs two-up in the PDF
LABEL = 8        # direct labels and annotations, pt (natural size)
MINUS = "−"


def apply_style():
    plt.rcParams.update({
        "svg.fonttype": "none", "font.family": "sans-serif", "font.sans-serif": FONTS,
        "font.size": 9, "axes.edgecolor": GRID, "axes.labelcolor": INK2, "axes.linewidth": 1,
        "axes.labelsize": 8.5, "xtick.labelsize": 8.5, "ytick.labelsize": 8.5,
        "xtick.color": INK2, "ytick.color": INK2, "xtick.major.size": 0, "ytick.major.size": 0,
        "xtick.major.pad": 4, "ytick.major.pad": 4,
        "axes.spines.top": False, "axes.spines.right": False, "axes.spines.left": False,
        "axes.grid": True, "axes.grid.axis": "y", "grid.color": GRID, "grid.linewidth": 1,
        "axes.axisbelow": True, "figure.facecolor": "none", "axes.facecolor": "none",
        "legend.frameon": False, "legend.fontsize": 8, "legend.handletextpad": 0.4,
        "legend.columnspacing": 1.2, "text.color": INK,
    })


def _save(fig, path) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(path, format="svg", bbox_inches="tight", pad_inches=0.04, metadata={"Date": None})
    plt.close(fig)
    return path


def _fmt(v, digits=None):
    if digits is not None:
        s = f"{v:.{digits}f}"
    else:
        s = f"{v:g}" if abs(v) < 10000 else f"{v/1000:.1f}K"
    return s.replace("-", MINUS)


def delta_text(before, after, mode="pct") -> str:
    """Change from `before` to `after`: 'pct' relative (-13%), 'pp' absolute points (+41 pp),
    'x' ratio (14x lower / 2.8x higher). Typographic minus, never a hyphen."""
    if mode == "pp":
        d = after - before
        return f"{'+' if d >= 0 else MINUS}{abs(d):g} pp"
    if mode == "x":
        hi, lo = max(before, after), min(before, after)
        r = hi / lo if lo else float("inf")
        return f"{r:.0f}×" if r >= 10 else f"{r:.1f}×"
    d = (after - before) / before * 100 if before else 0.0
    return f"{'+' if d >= 0 else MINUS}{abs(d):.0f}%"


def _legend_top(ax, ncol, fig_h):
    ax.legend(ncol=ncol, loc="lower left", bbox_to_anchor=(0, 1.0 + 0.04 / fig_h), borderaxespad=0)


def bar_compare(categories, series: dict, path, ylabel="", ylim=None, soft=(), size=(HALF_W, 2.2),
                note=None, label_series=None, highlight=None) -> Path:
    """Grouped columns from a zero baseline. `soft` names series drawn in the light step of the
    previous colour (e.g. a reference next to our number). Values are printed on caps of the
    series named in `label_series` (default: all). For one series, `highlight` (category
    indices) keeps those columns in the accent and draws the rest in the light step."""
    apply_style()
    fig, ax = plt.subplots(figsize=size)
    names = list(series)
    n = len(names)
    w = min(0.8 / n, 0.42 if n == 1 else 0.22)
    slot = -1
    for i, name in enumerate(names):
        if name in soft:
            color = SERIES_SOFT[max(slot, 0)]
        else:
            slot += 1
            color = SERIES[slot]
        xs = [c + (i - (n - 1) / 2) * w * 1.1 for c in range(len(categories))]
        colors = color
        if n == 1 and highlight is not None:
            colors = [SERIES[0] if c in highlight else SERIES_SOFT[0] for c in range(len(categories))]
        ax.bar(xs, series[name], width=w, color=colors, linewidth=0, label=name)
        if label_series is None or name in label_series:
            for c, (x, v) in enumerate(zip(xs, series[name])):
                strong = highlight is None or c in highlight
                ax.text(x, v, _fmt(v), ha="center", va="bottom", fontsize=LABEL,
                        color=INK if strong else INK2)
    ax.set_xticks(range(len(categories)), categories)
    ax.set_ylabel(ylabel)
    ax.set_ylim(*(ylim or (0, max(max(v) for v in series.values()) * 1.15)))
    if n > 1:
        _legend_top(ax, min(n, 4), size[1])
    if note:
        fig.text(0.0, -0.04, note, fontsize=7.5, color=MUTED, ha="left", va="top")
    return _save(fig, path)


def paired_dots(categories, pairs, path, ylabel="", ylim=None, size=(7.0, 2.6), note=None) -> Path:
    """Ours vs a reference, per category and method, on a value axis that need not start at
    zero. `pairs` is a list of (ours label, reference label, ours values, reference values),
    one per method. Each method takes the next categorical slot: a solid dot for ours, the light
    step of the same hue for the reference, joined by a hairline. Only our values are labelled;
    the axis carries the reference values."""
    apply_style()
    fig, ax = plt.subplots(figsize=size)
    n = len(pairs)
    off = 0.32 / max(n, 1)
    handles, names = [], []
    for i, (ours_label, ref_label, ours, ref) in enumerate(pairs):
        xs = [c + (i - (n - 1) / 2) * off * 2 for c in range(len(categories))]
        for x, a, b in zip(xs, ours, ref):
            ax.plot([x, x], [a, b], color=SERIES_SOFT[i], linewidth=2, solid_capstyle="round", zorder=1)
        hr = ax.scatter(xs, ref, s=46, color=SERIES_SOFT[i], edgecolor=SURFACE, linewidth=1.5, zorder=2)
        ho = ax.scatter(xs, ours, s=46, color=SERIES[i], edgecolor=SURFACE, linewidth=1.5, zorder=3)
        handles += [ho, hr]
        names += [ours_label, ref_label]
        for x, a, b in zip(xs, ours, ref):
            above = a >= b
            ax.annotate(_fmt(a), (x, a), xytext=(0, 6 if above else -6), textcoords="offset points",
                        ha="center", va="bottom" if above else "top", fontsize=LABEL, color=INK)
    ax.set_xticks(range(len(categories)), categories)
    ax.set_xlim(-0.6, len(categories) - 0.4)
    ax.set_ylabel(ylabel)
    if ylim:
        ax.set_ylim(*ylim)
    ax.legend(handles, names, ncol=2 * n, loc="lower left", bbox_to_anchor=(0, 1.0 + 0.04 / size[1]),
              borderaxespad=0)
    if note:
        fig.text(0.0, -0.04, note, fontsize=7.5, color=MUTED, ha="left", va="top")
    return _save(fig, path)


def before_after(labels, before, after, path, unit="", before_label="before", after_label="after",
                 size=(HALF_W, None), lower_is_better=True, digits=None, delta=None) -> Path:
    """Dumbbell rows: grey dot = before, blue dot = after, value labels above both ends.
    `delta` ('pct', 'pp' or 'x') prints the change in a column at the right edge."""
    apply_style()
    h = size[1] or 0.62 + 0.46 * len(labels)
    fig, ax = plt.subplots(figsize=(size[0], h))
    ax.grid(axis="x")
    ax.grid(axis="y", visible=False)
    lo, hi = min(before + after), max(before + after)
    span = (hi - lo) or 1
    close = [abs(a - b) / span < 0.25 for b, a in zip(before, after)]
    for i, (b, a) in enumerate(zip(before, after)):
        y = len(labels) - 1 - i
        ax.plot([b, a], [y, y], color=GRID, linewidth=2.5, solid_capstyle="round", zorder=1)
        ax.scatter([b], [y], s=60, color=MUTED, edgecolor=SURFACE, linewidth=1.5, zorder=2)
        ax.scatter([a], [y], s=60, color=SERIES[0], edgecolor=SURFACE, linewidth=1.5, zorder=3)
        for v, ink in ((b, INK2), (a, INK)):
            txt = f"{_fmt(v, digits)}{unit}"
            if close[i]:  # dots too close to centre both labels above: push them apart
                left = v == min(a, b)
                ax.annotate(txt, (v, y), xytext=(3 if left else -3, 6), textcoords="offset points",
                            ha="right" if left else "left", va="bottom", fontsize=LABEL, color=ink)
            else:
                ax.annotate(txt, (v, y), xytext=(0, 6), textcoords="offset points",
                            ha="center", va="bottom", fontsize=LABEL, color=ink)
        if delta:
            ax.annotate(delta_text(b, a, delta), (1.0, y), xycoords=("axes fraction", "data"),
                        xytext=(8, 0), textcoords="offset points", ha="left", va="center",
                        fontsize=LABEL, color=INK, fontweight="bold")
    ax.set_yticks(range(len(labels)), list(reversed(labels)))
    ax.set_ylim(-0.55, len(labels) - 0.25)
    pad = span * 0.12
    ax.set_xlim(max(0, lo - pad) if lo >= 0 else lo - pad, hi + pad)
    ax.scatter([], [], s=40, color=MUTED, label=before_label)
    ax.scatter([], [], s=40, color=SERIES[0], label=after_label)
    _legend_top(ax, 2, h)
    return _save(fig, path)


def line_growth(xs, ys, path, ylabel="", size=(HALF_W, 2.1), note=None) -> Path:
    apply_style()
    fig, ax = plt.subplots(figsize=size)
    base = min(ys) * 0.9
    ax.plot(range(len(xs)), ys, color=SERIES[0], linewidth=2, solid_capstyle="round",
            solid_joinstyle="round")
    ax.fill_between(range(len(xs)), ys, base, color=SERIES[0], alpha=0.10, linewidth=0)
    ax.scatter(range(len(xs)), ys, s=36, color=SERIES[0], edgecolor=SURFACE, linewidth=1.5, zorder=3)
    ax.annotate(_fmt(ys[-1]), (len(xs) - 1, ys[-1]), xytext=(0, 7), textcoords="offset points",
                ha="center", va="bottom", fontsize=LABEL + 0.5, color=INK, fontweight="bold")
    ax.annotate(_fmt(ys[0]), (0, ys[0]), xytext=(7, -2), textcoords="offset points",
                ha="left", va="top", fontsize=LABEL, color=INK2)
    ax.set_xticks(range(len(xs)), xs)
    ax.set_xlim(-0.35, len(xs) - 0.65)
    ax.set_ylim(base, max(ys) * 1.07)
    ax.set_ylabel(ylabel)
    if note:
        fig.text(0.0, -0.04, note, fontsize=7.5, color=MUTED, ha="left", va="top")
    return _save(fig, path)


def hbars(labels, values, path, unit="", highlight=None, xlabel="", size=(HALF_W, None), xlim=None,
          annotations=None, ann_title=None) -> Path:
    """One series, one row per label; `highlight` indices in the accent, others in the light step.

    From a zero baseline these are bars. When `xlim` starts above zero (the story lives in a
    narrow range) the rows become a dot plot on a hairline track, so no bar is truncated.
    `annotations` go in their own right-hand column (headed `ann_title`), not after each value."""
    apply_style()
    h = size[1] or 0.55 + 0.32 * len(labels) + (0.15 if ann_title else 0)
    fig, ax = plt.subplots(figsize=(size[0], h))
    ax.grid(axis="x")
    ax.grid(axis="y", visible=False)
    ys = list(range(len(labels)))[::-1]
    dots = bool(xlim and xlim[0] > 0)
    ann_pad = 30 if dots else 14  # clear of the value label that follows the last dot
    for i, (y, v) in enumerate(zip(ys, values)):
        strong = highlight is None or i in highlight
        color = SERIES[0] if strong else SERIES_SOFT[0]
        if dots:
            ax.plot([xlim[0], v], [y, y], color=GRID, linewidth=1.5, solid_capstyle="round", zorder=1)
            ax.scatter([v], [y], s=58, color=color, edgecolor=SURFACE, linewidth=1.5, zorder=3)
            ax.annotate(f"{_fmt(v)}{unit}", (v, y), xytext=(7, 0), textcoords="offset points",
                        va="center", ha="left", fontsize=LABEL, color=INK if strong else INK2)
        else:
            ax.barh(y, v, height=0.5, color=color, linewidth=0)
            ax.annotate(f"{_fmt(v)}{unit}", (v, y), xytext=(4, 0), textcoords="offset points",
                        va="center", ha="left", fontsize=LABEL, color=INK if strong else INK2)
        if annotations and annotations[i]:
            ax.annotate(annotations[i], (1.0, y), xycoords=("axes fraction", "data"), xytext=(ann_pad, 0),
                        textcoords="offset points", ha="left", va="center", fontsize=LABEL,
                        color=INK if strong else INK2)
    if ann_title:
        ax.annotate(ann_title, (1.0, max(ys) + 0.75), xycoords=("axes fraction", "data"),
                    xytext=(ann_pad, 0), textcoords="offset points", ha="left", va="center",
                    fontsize=7.5, color=MUTED)
    ax.set_yticks(ys, labels)
    ax.set_ylim(-0.6, len(labels) - 0.4 + (0.35 if ann_title else 0))
    ax.set_xlabel(xlabel)
    if xlim:
        ax.set_xlim(*xlim)
    return _save(fig, path)
