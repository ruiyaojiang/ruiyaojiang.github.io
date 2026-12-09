from portfolio.charts import bar_compare, before_after, line_growth


def test_bar_compare_svg_written(tmp_path):
    p = bar_compare(["spatial", "goal"], {"ours": [79.4, 81.2], "paper": [81.6, 78.4]},
                    tmp_path / "b.svg", ylabel="success %")
    s = p.read_text()
    assert "<svg" in s and "spatial" in s and "79.4" in s


def test_before_after_labels_values(tmp_path):
    p = before_after(["warm re-ingest"], [509], [73], tmp_path / "ba.svg", unit="s",
                     before_label="before", after_label="after")
    s = p.read_text()
    assert "509" in s and "73" in s and "before" in s


def test_line_growth_last_point_labeled(tmp_path):
    p = line_growth(["08-26", "09-03", "09-10"], [913, 1185, 1315], tmp_path / "l.svg", ylabel="tests")
    assert "1315" in p.read_text()


def test_chinese_text_kept_as_text(tmp_path):
    p = bar_compare(["\u7a7a\u95f4"], {"\u6211\u4eec": [1.0]}, tmp_path / "z.svg", ylabel="\u6210\u529f\u7387")
    assert "\u6210\u529f\u7387" in p.read_text()


def test_delta_text_modes():
    from portfolio.charts import delta_text
    assert delta_text(0.166, 0.144) == "−13%"
    assert delta_text(57, 98, "pp") == "+41 pp"
    assert delta_text(16.4, 1.18, "x") == "14×"
    assert delta_text(4.4, 1.6, "x") == "2.8×"


def test_before_after_delta_column(tmp_path):
    p = before_after(["rack"], [16.4], [1.18], tmp_path / "d.svg", delta="x")
    s = p.read_text()
    assert "14×" in s and "16.4" in s and "1.18" in s


def test_paired_dots_labels_ours_only(tmp_path):
    from portfolio.charts import paired_dots
    p = paired_dots(["spatial", "goal"], [("DP (ours)", "DP (paper)", [79.4, 81.2], [81.6, 78.4])],
                    tmp_path / "p.svg", ylim=(50, 100))
    s = p.read_text()
    assert "79.4" in s and "81.2" in s and "DP (paper)" in s
    assert "81.6" not in s  # the reference is read off the axis, not labelled


def test_hbars_narrow_range_draws_dots_not_bars(tmp_path):
    from portfolio.charts import hbars
    dots = hbars(["a", "b"], [79.4, 84.2], tmp_path / "h.svg", unit="%", xlim=(76, 86),
                 annotations=["x1", "y2"], ann_title="note").read_text()
    bars = hbars(["a", "b"], [79.4, 84.2], tmp_path / "z.svg", unit="%").read_text()
    assert "84.2%" in dots and "note" in dots and "y2" in dots
    # matplotlib writes each bar as a patch group; the dot plot has none beyond the axes frame
    assert bars.count('id="patch_') - dots.count('id="patch_') == 2
