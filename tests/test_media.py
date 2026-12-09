import json
import subprocess

import pytest
from PIL import Image

from portfolio.media import filmstrip, gif_to_mp4, poster, to_gif, to_web_mp4


@pytest.fixture(scope="module")
def clip(tmp_path_factory):
    p = tmp_path_factory.mktemp("m") / "src.mp4"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=1600x900:rate=30",
                    "-t", "2", "-pix_fmt", "yuv420p", str(p)], check=True)
    return p


def _width(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                          "stream=width,height", "-of", "json", str(path)], capture_output=True, text=True)
    return json.loads(out.stdout)["streams"][0]["width"]


def test_web_mp4_size_and_width(clip, tmp_path):
    out = to_web_mp4(clip, tmp_path / "w.mp4")
    assert out.stat().st_size <= 2_000_000 and _width(out) <= 960


def test_web_mp4_crop(clip, tmp_path):
    out = to_web_mp4(clip, tmp_path / "c.mp4", crop="800:600:0:0")
    assert _width(out) == 800


def test_filmstrip_count(clip, tmp_path):
    frames = filmstrip(clip, tmp_path / "fs", n=5)
    assert len(frames) == 5 and all(Image.open(f).width == 640 for f in frames)


def test_poster(clip, tmp_path):
    assert Image.open(poster(clip, tmp_path / "p.jpg", t=1.0)).width <= 960


def test_gif_to_mp4(tmp_path):
    g = tmp_path / "a.gif"
    frames = [Image.new("RGB", (200, 100), (i * 40, 0, 0)) for i in range(5)]
    frames[0].save(g, save_all=True, append_images=frames[1:], duration=100, loop=0)
    assert _width(gif_to_mp4(g, tmp_path / "a.mp4")) == 200


def test_filmstrip_from_gif_derived_clip(tmp_path):
    g = tmp_path / "v.gif"
    frames = [Image.new("RGB", (960, 600), (i * 20, 90, 200 - i * 20)) for i in range(10)]
    frames[0].save(g, save_all=True, append_images=frames[1:], duration=[100] * 9 + [4000], loop=0)
    mp4 = gif_to_mp4(g, tmp_path / "v.mp4")
    assert len(filmstrip(mp4, tmp_path / "fs", n=4)) == 4


def test_filmstrip_vfr_clip_with_long_last_frame(tmp_path):
    g = tmp_path / "h.gif"
    frames = [Image.new("RGB", (640, 400), (i * 25, 60, 120)) for i in range(10)]
    frames[0].save(g, save_all=True, append_images=frames[1:], duration=[100] * 9 + [4000], loop=0)
    vfr = tmp_path / "vfr.mp4"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(g), "-fps_mode", "vfr", "-pix_fmt", "yuv420p",
                    str(vfr)], check=True)
    assert len(filmstrip(vfr, tmp_path / "fs2", n=4)) == 4


def _probe(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                          "stream=width,height,codec_name:format=duration", "-of", "json", str(path)],
                         capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


def test_montage_grid_size_duration_and_faststart(clip, tmp_path):
    from portfolio.media import montage
    srcs = [clip] * 3
    out = montage(srcs, tmp_path / "wall.mp4", cols=2, cell=(160, 120), gap=4, seconds=1.5,
                  crop="800:600:0:0", starts=[0, 0.2, 0.4])
    info = _probe(out)
    s = info["streams"][0]
    assert (s["codec_name"], s["width"], s["height"]) == ("h264", 2 * 160 + 4, 2 * 120 + 4)
    assert abs(float(info["format"]["duration"]) - 1.5) < 0.15
    data = out.read_bytes()
    assert data.index(b"moov") < data.index(b"mdat")  # faststart
    assert out.stat().st_size <= 2_000_000
    assert not (tmp_path / "wall_raw.mp4").exists()


def test_montage_pads_short_clip(clip, tmp_path):
    from portfolio.media import montage
    out = montage([clip, clip], tmp_path / "pad.mp4", cols=2, cell=(160, 120), seconds=3.0)
    assert abs(float(_probe(out)["format"]["duration"]) - 3.0) < 0.15


def test_storyboard_layout_and_crop(tmp_path):
    from portfolio.media import storyboard
    srcs = []
    for i in range(3):
        p = tmp_path / f"s{i}.png"
        Image.new("RGB", (400, 300), (200, 40 * i, 90)).save(p)
        srcs.append(p)
    out = storyboard([[(p, (0, 0, 200, 150)) for p in srcs], [(p, None) for p in srcs]],
                     tmp_path / "sb.jpg", cell=(120, 90), gap=6)
    im = Image.open(out)
    assert im.size == (3 * 120 + 2 * 6, 2 * 90 + 6)
    assert im.getpixel((120 + 3, 50))[0] < 40  # the gutter keeps the background colour


def test_to_gif_loops_at_width(clip, tmp_path):
    out = to_gif(clip, tmp_path / "a.gif", fps=10, width=640)
    im = Image.open(out)
    assert im.format == "GIF" and im.width == 640 and im.n_frames >= 15 and im.info.get("loop") == 0
