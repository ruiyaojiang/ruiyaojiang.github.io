"""ffmpeg helpers that turn raw clips into small web assets and PDF filmstrips."""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

FF = ["ffmpeg", "-y", "-loglevel", "error"]


def _run(args):
    subprocess.run(args, check=True)


def duration(src) -> float:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "json",
                          str(src)], capture_output=True, text=True, check=True)
    return float(json.loads(out.stdout)["format"]["duration"])


def _vf(crop, max_w, extra=None):
    f = []
    if crop:
        f.append(f"crop={crop}")
    if extra:
        f.append(extra)
    f.append(f"scale='min({max_w},iw)':-2")
    return ",".join(f)


def to_web_mp4(src, dst, max_w=960, crf=28, trim=None, crop=None, fps=None, extra=None,
               speed=None) -> Path:
    dst = Path(dst)
    dst.parent.mkdir(parents=True, exist_ok=True)
    args = list(FF)
    if trim:
        args += ["-ss", str(trim[0]), "-to", str(trim[1])]
    args += ["-i", str(src), "-an"]
    vf = _vf(crop, max_w, extra)
    if speed:
        vf = f"setpts=PTS/{speed}," + vf
    if fps:
        vf += f",fps={fps}"
    args += ["-vf", vf, "-c:v", "libx264", "-preset", "slow", "-crf", str(crf), "-pix_fmt", "yuv420p",
             "-movflags", "+faststart", str(dst)]
    _run(args)
    if dst.stat().st_size > 2_000_000 and crf < 40:
        return to_web_mp4(src, dst, max_w=max_w, crf=crf + 4, trim=trim, crop=crop, fps=fps,
                          extra=extra, speed=speed)
    return dst


def to_gif(src, dst, fps=12, width=800, colors=128) -> Path:
    """Looping GIF for the website (covers and in-project animations are GIFs, not videos).
    Two-pass palette, bayer dither and rectangle diffs keep a typical clip at about 2-3 MB."""
    dst = Path(dst)
    dst.parent.mkdir(parents=True, exist_ok=True)
    vf = (f"fps={fps},scale={width}:-1:flags=lanczos,split[a][b];"
          f"[a]palettegen=max_colors={colors}:stats_mode=diff[p];"
          "[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle")
    _run(FF + ["-i", str(src), "-vf", vf, "-loop", "0", str(dst)])
    return dst


def poster(src, dst, t: float = 0.0, max_w=960, crop=None) -> Path:
    dst = Path(dst)
    dst.parent.mkdir(parents=True, exist_ok=True)
    _run(FF + ["-ss", str(t), "-i", str(src), "-frames:v", "1", "-vf", _vf(crop, max_w), "-q:v", "3",
               str(dst)])
    return dst


def frame_times(src) -> list[float]:
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                          "frame=pts_time", "-of", "csv=p=0", str(src)], capture_output=True, text=True,
                         check=True)
    return sorted(float(x.strip().strip(",")) for x in out.stdout.split() if x.strip(", "))


def _snap(t, times):
    """Latest frame start <= t, so a seek never lands after the final frame."""
    best = times[0]
    for ft in times:
        if ft <= t + 1e-6:
            best = ft
    return best


def filmstrip(src, dst_dir, n=5, crop=None, times=None, width=640, prefix="f") -> list[Path]:
    dst_dir = Path(dst_dir)
    dst_dir.mkdir(parents=True, exist_ok=True)
    if times is None:
        d = duration(src)
        times = [d * (i + 0.5) / n for i in range(n)]
    starts = frame_times(src)
    out = []
    for i, t in enumerate(times):
        t = _snap(t, starts)
        p = dst_dir / f"{prefix}{i + 1}.jpg"
        vf = (f"crop={crop}," if crop else "") + f"scale={width}:-2"
        _run(FF + ["-ss", f"{t:.3f}", "-i", str(src), "-frames:v", "1", "-vf", vf, "-q:v", "3", str(p)])
        out.append(p)
    return out


def gif_to_mp4(src, dst, max_w=960, extra=None) -> Path:
    return to_web_mp4(src, dst, max_w=max_w, crf=26, extra=extra)


def montage(srcs, dst, cols, cell=(316, 238), crop=None, starts=None, seconds=8.0, gap=4,
            bg="0x0f1115", fps=25, fade=0.4, crf=22) -> Path:
    """Tile several clips into one synchronised grid clip (web MP4).

    Every input is cut to `seconds` from its own start time (`starts[i]`), cropped with the
    same `crop` (ffmpeg w:h:x:y), scaled to `cell`, and placed with a `gap` px gutter in `bg`.
    A short fade in/out to `bg` makes the loop seam calm instead of a jump cut."""
    dst = Path(dst)
    dst.parent.mkdir(parents=True, exist_ok=True)
    n = len(srcs)
    rows = (n + cols - 1) // cols
    starts = starts or [0.0] * n
    cw, ch = cell
    args = list(FF)
    for s, t0 in zip(srcs, starts):
        args += ["-ss", f"{t0:.3f}", "-t", f"{seconds:.3f}", "-i", str(s)]
    chains, labels, layout = [], [], []
    for i in range(n):
        f = (f"crop={crop}," if crop else "") + (
            f"scale={cw}:{ch},setsar=1,fps={fps},"
            f"tpad=stop_mode=clone:stop_duration={seconds},trim=duration={seconds},setpts=PTS-STARTPTS")
        chains.append(f"[{i}:v]{f}[v{i}]")
        labels.append(f"[v{i}]")
        layout.append(f"{(i % cols) * (cw + gap)}_{(i // cols) * (ch + gap)}")
    out_w, out_h = cols * cw + (cols - 1) * gap, rows * ch + (rows - 1) * gap
    color = bg.replace("0x", "#")
    tail = (f"{''.join(labels)}xstack=inputs={n}:layout={'|'.join(layout)}:fill={color},"
            f"crop={out_w}:{out_h}:0:0,format=yuv420p")
    if fade:
        tail += (f",fade=t=in:st=0:d={fade}:color={color},"
                 f"fade=t=out:st={seconds - fade:.3f}:d={fade}:color={color}")
    tmp = dst.with_name(dst.stem + "_raw.mp4")
    _run(args + ["-filter_complex", ";".join(chains) + ";" + tail + "[out]", "-map", "[out]", "-an",
                 "-c:v", "libx264", "-crf", "14", "-preset", "fast", str(tmp)])
    try:
        return to_web_mp4(tmp, dst, max_w=max(out_w, 2), crf=crf)
    finally:
        tmp.unlink(missing_ok=True)


def storyboard(rows, dst, cell=(312, 234), gap=6, bg=(15, 17, 21), numbers=True, quality=90) -> Path:
    """Compose a grid still from rows of (image path, crop box or None) pairs.

    Rows usually show the same moments from different cameras, so each column is one step;
    `numbers` stamps a small step badge (1, 2, ...) on the top row only."""
    from PIL import Image, ImageDraw, ImageFont

    dst = Path(dst)
    dst.parent.mkdir(parents=True, exist_ok=True)
    cols = max(len(r) for r in rows)
    cw, ch = cell
    W, H = cols * cw + (cols - 1) * gap, len(rows) * ch + (len(rows) - 1) * gap
    canvas = Image.new("RGB", (W, H), bg)
    for r, row in enumerate(rows):
        for c, (src, box) in enumerate(row):
            im = Image.open(src).convert("RGB")
            if box:
                im = im.crop(box)
            canvas.paste(im.resize(cell, Image.LANCZOS), (c * (cw + gap), r * (ch + gap)))
    if numbers:
        dr = ImageDraw.Draw(canvas, "RGBA")
        size = max(12, ch // 11)
        try:
            font = ImageFont.truetype("DejaVuSans-Bold.ttf", size)
        except OSError:
            font = ImageFont.load_default(size=size)
        rad = int(size * 0.95)
        for c in range(len(rows[0])):
            x, y = c * (cw + gap) + rad + 8, rad + 8
            dr.ellipse([x - rad, y - rad, x + rad, y + rad], fill=(15, 17, 21, 200))
            dr.text((x, y), str(c + 1), fill=(255, 255, 255, 255), font=font, anchor="mm")
    canvas.save(dst, quality=quality)
    return dst
