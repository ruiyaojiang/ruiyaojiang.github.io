"""Turn raw project media into web clips, posters and PDF filmstrips.

Raw sources stay where they are (workspace checkouts, ~/videos, ~/.cache). Outputs:
  assets/media/<slug>/...   public, committed
  private/frames/<slug>/... real-robot keyframes, gitignored, private PDF only
Run: .venv/bin/python scripts/make_media.py [slug ...]
"""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import h5py
import yaml
import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from portfolio.media import filmstrip, gif_to_mp4, montage, poster, storyboard, to_gif, to_web_mp4  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
HOME = Path.home()
WS = HOME / "workspace"
OUT = ROOT / "assets" / "media"
PRIV = ROOT / "private" / "frames"
P1 = WS / "dilab-ws26/project1/meetings"
SIM = WS / "msr/msr-sim/generated"
MAS = HOME / ".cache/portfolio_raw/mas/artifacts"
H5 = HOME / ".cache/rf4d-flowtest/frames"
JOSEKI = HOME / ".cache/portfolio_raw/ai-weiqi-new-mind"  # public repo, cloned outside the workspace
CHROME = Path("/mnt/c/Program Files/Google/Chrome/Application/chrome.exe")


def clip(src, slug, name, frames=5, gif=None, **kw):
    d = OUT / slug
    to_web_mp4(src, d / f"{name}.mp4", **kw)
    poster(d / f"{name}.mp4", d / f"{name}.jpg", t=0.6 * _dur(d / f"{name}.mp4"))
    filmstrip(d / f"{name}.mp4", d / f"{name}_fs", n=frames)
    if gif is not None:
        gifify(d / f"{name}.mp4", **gif)


def gifify(mp4, **kw):
    """The site shows GIFs only: encode the intermediate mp4 to a GIF beside it, then drop the mp4."""
    to_gif(mp4, Path(mp4).with_suffix(".gif"), **kw)
    Path(mp4).unlink()


def _dur(p):
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of",
                          "csv=p=0", str(p)], capture_output=True, text=True, check=True)
    return float(out.stdout.strip())


def still(src, slug, name, max_w=1400, crop=None):
    d = OUT / slug
    d.mkdir(parents=True, exist_ok=True)
    im = Image.open(src).convert("RGB")
    if crop:
        im = im.crop(crop)
    if im.width > max_w:
        im = im.resize((max_w, round(im.height * max_w / im.width)), Image.LANCZOS)
    im.save(d / f"{name}.jpg", quality=88)


def grid(srcs, dst, cols, cell=(400, 300)):
    ims = [Image.open(s).convert("RGB").resize(cell, Image.LANCZOS) for s in srcs]
    rows = (len(ims) + cols - 1) // cols
    g = Image.new("RGB", (cols * cell[0], rows * cell[1]), "white")
    for i, im in enumerate(ims):
        g.paste(im, ((i % cols) * cell[0], (i // cols) * cell[1]))
    Path(dst).parent.mkdir(parents=True, exist_ok=True)
    g.save(dst, quality=88)


# ---------------------------------------------------------------- LIBERO track render
def libero_tracks(h5file, demo, dst_mp4, trail=10, scale=3):
    """RGB view with 100 tracked 2D points drawn as fading comet trails, next to the
    metric depth map. Data: RoboFlow4D preprocessing of public LIBERO demos."""
    import matplotlib.cm as cm
    with h5py.File(h5file) as h:
        d = h["data"][demo]
        rgb = np.clip(d["frames_rgb"][:], 0, 255).astype(np.uint8).transpose(0, 2, 3, 1)
        P = d["point_traj"][:]
        K = d["intrinsics"][:]
        uvw = np.einsum("tij,tkj->tki", K, P)
        tr = uvw[..., :2] / uvw[..., 2:3]
        vis = d["vis"][:, :, 0]
        dep = d["depths"][:]
    T = rgb.shape[0]
    tmp = dst_mp4.parent / "_frames"
    tmp.mkdir(parents=True, exist_ok=True)
    colors = (cm.turbo(np.linspace(0.05, 0.95, tr.shape[1]))[:, :3] * 255).astype(int)
    lo, hi = np.percentile(dep[dep > 0], [2, 98])
    ss = 3 * scale  # draw the overlay supersampled, then downsample: smooth anti-aliased trails
    for t in range(T):
        im = Image.fromarray(rgb[t]).resize((256 * scale, 256 * scale), Image.LANCZOS)
        ov = Image.new("RGBA", (256 * ss, 256 * ss), (0, 0, 0, 0))
        dr = ImageDraw.Draw(ov)
        for k in range(tr.shape[1]):
            pts = [tuple(tr[s, k] * ss) for s in range(max(0, t - trail), t + 1)]
            for j in range(1, len(pts)):
                a = int(255 * j / len(pts))
                dr.line([pts[j - 1], pts[j]], fill=(*colors[k], a), width=3 * ss // scale)
            if vis[t, k] > 0.5:
                x, y = pts[-1]
                r = 4 * ss // scale
                dr.ellipse([x - r, y - r, x + r, y + r], fill=(*colors[k], 255),
                           outline=(255, 255, 255, 200), width=ss // scale)
        ov = ov.resize(im.size, Image.LANCZOS)
        im = Image.alpha_composite(im.convert("RGBA"), ov).convert("RGB")
        dn = np.clip((dep[t] - lo) / (hi - lo), 0, 1)
        dimg = Image.fromarray((cm.magma(1 - dn)[:, :, :3] * 255).astype(np.uint8)).resize(im.size, Image.LANCZOS)
        canvas = Image.new("RGB", (im.width * 2 + 12, im.height), (15, 17, 21))
        canvas.paste(im, (0, 0))
        canvas.paste(dimg, (im.width + 12, 0))
        canvas.save(tmp / f"{t:04d}.png")
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", "15", "-i", str(tmp / "%04d.png"),
                    "-c:v", "libx264", "-crf", "24", "-pix_fmt", "yuv420p", "-vf", "scale=960:-2",
                    "-movflags", "+faststart", str(dst_mp4)], check=True)
    for f in tmp.iterdir():
        f.unlink()
    tmp.rmdir()


# ---------------------------------------------------------------- recipes
def monocular():
    s = "monocular-manipulation"
    with h5py.File(H5 / "spatial_copy.hdf5") as h:
        demo_s = sorted(h["data"].keys())[3]
    libero_tracks(H5 / "spatial_copy.hdf5", demo_s, OUT / s / "tracks_spatial.mp4")
    # second suite: libero_object (pick up the alphabet soup, place it in the basket);
    # point_traj + intrinsics project onto the gripper here as well (checked frame by frame)
    with h5py.File(H5 / "libero_object.hdf5") as h:
        demo_o = sorted(h["data"].keys())[0]
    libero_tracks(H5 / "libero_object.hdf5", demo_o, OUT / s / "tracks_object.mp4")
    for n in ("tracks_spatial", "tracks_object"):
        p = OUT / s / f"{n}.mp4"
        poster(p, OUT / s / f"{n}.jpg", t=0.55 * _dur(p))
        filmstrip(p, OUT / s / f"{n}_fs", n=5)
        gifify(p)


def msr_sim():
    s = "msr-sim"
    clip(SIM / "videos/pick_C5_displaced.mp4", s, "pick", frames=6, gif=dict(fps=8, colors=64))
    still(SIM / "images/hero.png", s, "hero", crop=(240, 60, 1180, 700))
    still(SIM / "images/rack.png", s, "rack")
    still(SIM / "images/wrist_view.png", s, "wrist")
    grid(sorted(SIM.glob("gallery/*/overview.png")), OUT / s / "gallery.jpg", cols=6, cell=(320, 240))
    vf = sorted((SIM / "vidframes3").glob("f*.png"))
    for f in vf:
        still(f, s + "/story", f.stem, max_w=900)
    scenes_loop()
    pick_storyboard()


# Scenes for the gallery loop: (scene, start second). The 17 s tours end with a reach into the
# scene, so those start at 9 s; the 8 s tours are used whole.
LOOP_SCENES = [("scene_default", 9), ("task_grasp_sizes", 9), ("lab_centrifuge_rotor", 0),
               ("task_block_stack", 0), ("task_obstacle_wall", 0), ("scene_prop_tray", 9)]


def scenes_loop():
    """3x2 wall of synchronised gallery tours. Only the third-person half of each tour is used
    (left 640 px), below the 35 px title bar that names the scene."""
    s = "msr-sim"
    dst = OUT / s / "scenes.mp4"
    montage([SIM / f"gallery/{n}/tour.mp4" for n, _ in LOOP_SCENES], dst, cols=3,
            crop="540:405:40:35", starts=[t for _, t in LOOP_SCENES], seconds=8)
    poster(dst, OUT / s / "scenes.jpg", t=5.0)
    filmstrip(dst, OUT / s / "scenes_fs", n=4)
    gifify(dst)


STORY = ["f010_home", "f140_located", "f200_transit", "f275_approach", "f330_lift"]


def pick_storyboard():
    """Five moments of the pick: third-person view on top, wrist camera below. The source frames
    carry a text header and a telemetry block; only the two 600x450 camera panels are kept."""
    vf = SIM / "vidframes3"
    third = [(vf / f"{n}.png", (20, 52, 620, 502)) for n in STORY]
    wrist = [(vf / f"{n}.png", (660, 52, 1260, 502)) for n in STORY]
    storyboard([third, wrist], OUT / "msr-sim" / "storyboard.jpg")


def aruco():
    s = "aruco-grasp"
    still(SIM / "videos/_v3_detected.png", s, "sim_detected")
    still(SIM / "videos/_v4_grasp.png", s, "sim_grasp")
    still(HOME / "aruco_print_sheets/aruco_sheet_DICT_4X4_50_25mm_page1.png", s, "sheet", max_w=700)
    # real footage: keyframes only, private
    real = sorted((HOME / "videos").glob("202607141412_*.mp4"))[0]
    filmstrip(real, PRIV / s, times=[4, 11, 19, 24, 28], crop="720:900:0:170", width=420, prefix="real")


def fr3():
    s = "fr3-safety"
    still(HOME / "msr_screenshots/panda_primitives_before.png", s, "meshes_before", max_w=700)
    still(HOME / "msr_screenshots/panda_with_franka_meshes.png", s, "meshes_after", max_w=700)


def cua():
    s = "computer-use-agent"
    clip(MAS / "llm_demo/llm-vs-rules.mp4", s, "llm_vs_rules", frames=5, max_w=1100, speed=2.0,
         gif=dict(fps=5, colors=48))  # a 55 s UI recording: low fps keeps text sharp under 3 MB
    still(MAS / "llm_demo/summary.png", s, "summary")
    still(MAS / "llm_demo/scene3-device-over-wot.png", s, "wot")
    still(MAS / "friday_generalized_recovery/contact_sheet.png", s, "recovery_sheet")


def knowledge_retrieval():
    """Neutral re-creation with placeholder content (the original app and data are confidential).
    Frames are rendered by a local mock page with puppeteer; this step only encodes them."""
    s = "knowledge-retrieval"
    for n, t in (("knowledge_extraction", 0.85), ("evidence_retrieval", 0.8)):
        src = HOME / ".cache/portfolio_raw/knowledge-retrieval" / n
        dst = OUT / s / f"{n}.gif"
        dst.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", "12", "-i", str(src / "%04d.png"),
                        "-vf", "fps=12,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:"
                        "stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle",
                        "-loop", "0", str(dst)], check=True)
        poster(dst, OUT / s / f"{n}.jpg", t=t * _dur(dst))
        filmstrip(dst, OUT / s / f"{n}_fs", n=4)


# Picks a position in the one joseki that already has the corrected local AI evaluation, then hides
# everything that names the teacher or quotes the lessons: the source list, the video titles and the
# transcript cards. Kept: board, AI candidates, the variation list, the key-point and AI cards.
JOSEKI_INJECT = r"""
<style>aside,#vd,#bk,#ver,#prog,#cm .card:not(.kp):not(.ai):not(.ctx){display:none!important}
body{grid-template-columns:minmax(320px,1fr) 360px!important}</style>
<script>
(function(){
 open_(LIB.filter(c=>c.sgf.includes('AN['))[0]);
 const inView=s=>{const q=pt(s.split(':')[0]);return q&&q[0]>=view.x0&&q[0]<=view.x1&&q[1]>=view.y0+1&&q[1]<=view.y1};
 const q=[[tree,0]]; let best=null, bs=-1;
 while(q.length){const [n,d]=q.shift(); const an=(n.p.AN||[''])[0].split(';').filter(Boolean);
  const kp=/\u8981\u70b9/.test((n.p.C||[''])[0]);
  const P=an.map(s=>pt(s.split(':')[0])).filter(Boolean);
  const clash=P.some(a=>P.some(b=>a!==b&&a[0]===b[0]&&Math.abs(a[1]-b[1])===1));
  if(!clash&&an.length>=3&&an.every(inView)&&n.c.length>=2&&d>=7&&d<=16){
   const sc=an.length*2+n.c.length+d*0.5+(kp?6:0); if(sc>bs){bs=sc;best=n}}
  n.c.forEach(c=>q.push([c,d+1]));}
 viewMode=1; if(best) go(best);
})();
</script>
"""


def _win_tmp():
    """A folder under the Windows user profile: headless Windows Chrome can only read files there."""
    for home in sorted(Path("/mnt/c/Users").glob("*/wr_tmp")):
        return home
    raise SystemExit("no /mnt/c/Users/<user>/wr_tmp folder for headless Chrome")


def go_joseki():
    s = "go-joseki"
    if not JOSEKI.exists():
        subprocess.run(["git", "clone", "-q", "--depth", "1",
                        "https://github.com/Xtraordinaire9911/ai-weiqi-new-mind.git", str(JOSEKI)], check=True)
    wd = _win_tmp() / "joseki"
    (wd / "data").mkdir(parents=True, exist_ok=True)
    (wd / "data" / "library.js").write_bytes((JOSEKI / "data/library.js").read_bytes())
    html = (JOSEKI / "index.html").read_text(encoding="utf8")
    (wd / "shot.html").write_text(html.replace("</body></html>", JOSEKI_INJECT + "</body></html>"),
                                  encoding="utf8")
    win = "C:\\Users\\" + wd.parent.parent.name + "\\wr_tmp\\joseki\\"
    subprocess.run([str(CHROME), "--headless", "--disable-gpu", "--hide-scrollbars",
                    "--blink-settings=preferredColorScheme=1", "--force-device-scale-factor=2",
                    "--window-size=1100,820", f"--screenshot={win}shot.png", f"{win}shot.html"],
                   check=True, capture_output=True)
    # drop the empty lower part of the right column (below the AI card) and the bottom margin
    still(wd / "shot.png", s, "viewer", max_w=1400, crop=(0, 0, 2200, 1630))


def cover():
    """Crops for the PDF cover mosaic and the website hero."""
    d = OUT / "cover"
    d.mkdir(parents=True, exist_ok=True)
    t = Image.open(OUT / "monocular-manipulation/tracks_spatial_fs/f3.jpg")
    t.crop((0, 0, t.width // 2 - 3, t.height)).save(d / "tracks.jpg", quality=90)
    h = Image.open(SIM / "images/hero.png").convert("RGB")
    h.crop((330, 70, 900, 760)).save(d / "sim.jpg", quality=90)
    g = Image.open(OUT / "msr-sim/gallery.jpg")
    g.crop((0, 0, 960, 480)).save(d / "gallery.jpg", quality=90)
    f = Image.open(OUT / "msr-sim/story/f330_lift.jpg")
    f.crop((0, int(f.height * 0.06), f.width // 2, int(f.height * 0.62))).save(d / "lift.jpg", quality=90)


RECIPES = {"cover": cover, "monocular-manipulation": monocular, "msr-sim": msr_sim, "aruco-grasp": aruco,
           "fr3-safety": fr3, "computer-use-agent": cua, "knowledge-retrieval": knowledge_retrieval,
           "go-joseki": go_joseki}

if __name__ == "__main__":
    for name in sys.argv[1:] or RECIPES:
        print("media:", name, flush=True)
        RECIPES[name]()
