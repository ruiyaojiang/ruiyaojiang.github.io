"""Render every metric chart in Chinese and English (assets/charts/<name>_<lang>.svg).

Every number here is copied from the project's own records; the private SOURCES note
maps each one to its file.
"""
from __future__ import annotations

import sys

from pathlib import Path

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from portfolio.charts import bar_compare, before_after, line_growth  # noqa: E402

OUT = Path(__file__).resolve().parents[1] / "assets" / "charts"
T = yaml.safe_load((Path(__file__).resolve().parents[1] / "content" / "ui.yaml").read_text(encoding="utf8"))["charts"]


def build(lang):
    t = T[lang]
    o = lambda n: OUT / f"{n}_{lang}.svg"  # noqa: E731
    bar_compare([t["seq"], t["w4"], t["w8"]], {t["secs"]: [57, 44, 85]}, o("rag_concurrency"),
                ylabel=t["secs"], size=(3.4, 2.0), highlight=[1])
    line_growth(["08-26", "09-03", "09-09", "09-10", t["final"]], [913, 1185, 1293, 1315, 1327],
                o("msrsim_tests"), ylabel=t["tests"])
    before_after([f"{t['rack']} (mm)", f"{t['grasp']} (mm)"], [16.4, 4.4], [1.18, 1.6], o("msrsim_accuracy"),
                 before_label=t["v1"], after_label=t["final"], delta="x")

if __name__ == "__main__":
    for lang in ("zh", "en"):
        build(lang)
    print(len(list(OUT.glob("*.svg"))), "charts")
