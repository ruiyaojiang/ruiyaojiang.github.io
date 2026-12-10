// Background sky on a fixed canvas behind the page, in two moods that follow the theme.
// Dark theme: a faint, unevenly scattered field of stars, a few soft drifts and clusters over a
// sparse scatter, like a dim Milky Way.
// Light theme: thin, drifting wisps of pale smoke, like incense curling in still air.
// Both always float on the same slow, water-like flow (eddies, no overall direction). The pointer
// is followed lazily by an invisible "ghost" whose path sends soft ripples through the stars or
// stirs the smoke; a click on the background sends a stronger one. No shapes are drawn.
// The effect is intentionally always on, at full strength, for every visitor: at the site owner's
// request it does not look at prefers-reduced-motion (there is no reduced mode).
// Plain Canvas 2D, no dependencies. Colours come from the theme's CSS variables.
(function () {
  var canvas = document.querySelector("canvas.sky");
  if (!canvas || !canvas.getContext) return;
  var ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) return;

  var root = document.documentElement;
  var darkQuery = matchMedia("(prefers-color-scheme: dark)");

  // Per-page character: same feel everywhere, slightly different density and tint.
  var PAGE = {
    home:    { density: 1.0,  accent: 0.16, warm: 0.05 },
    project: { density: 0.78, accent: 0.12, warm: 0.03 },
    page:    { density: 0.88, accent: 0.14, warm: 0.04 }
  }[canvas.dataset.sky] || { density: 0.88, accent: 0.14, warm: 0.04 };

  var TAU = Math.PI * 2;
  var W = 0, H = 0, dpr = 1;
  var stars = [];
  var colors = null;
  var haze = null, hazeScale = 4, hazeGain = 0;
  var sprites = [];
  var running = false, rafId = 0, lastDraw = 0;
  var scrollY0 = window.scrollY || 0;
  var DEPTH = 0.04;                 // scroll parallax of the whole sky
  var active = 0;                   // stars (or smoke puffs) currently displaced or glowing
  var STARS_GAIN = 1.15;            // dark theme: star count relative to the original field

  function rand(a, b) { return a + Math.random() * (b - a); }
  function gauss() {
    var u = 1 - Math.random(), v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
  }
  function wrap(v, m) { return ((v % m) + m) % m; }

  // ---- colours -------------------------------------------------------------
  function parseColor(s) {
    s = (s || "").trim();
    var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
    if (m) {
      var h = m[1];
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      var n = parseInt(h, 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
    m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(s);
    if (m) return [+m[1], +m[2], +m[3]];
    return null;
  }
  function rgba(c, a) { return "rgba(" + Math.round(c[0]) + "," + Math.round(c[1]) + "," + Math.round(c[2]) + "," + a + ")"; }
  function isDark() {
    return root.dataset.theme === "dark" || (root.dataset.theme !== "light" && darkQuery.matches);
  }
  function readColors() {
    var cs = getComputedStyle(root);
    var dark = isDark();
    var ink = parseColor(cs.getPropertyValue(dark ? "--ink" : "--ink2")) || (dark ? [231, 233, 238] : [70, 75, 85]);
    var accent = parseColor(cs.getPropertyValue("--accent")) || (dark ? [138, 171, 255] : [39, 83, 201]);
    var warm = parseColor(cs.getPropertyValue("--warm")) || (dark ? [240, 161, 115] : [164, 71, 26]);
    var rgb = [ink, accent, warm];
    colors = {
      dark: dark,
      rgb: rgb,
      fill: rgb.map(function (c) { return rgba(c, 1); }),
      // Light theme: ink dots on paper read stronger than pale dots on night, so scale down.
      starAlpha: dark ? 0.72 : 0.5,
      haloAlpha: dark ? 0.16 : 0.07,
      hazeAlpha: dark ? 0.04 : 0.012     // peak opacity of the haze
    };
    sprites = rgb.map(makeSprite);
    if (!dark) buildPuffSprites(ink, accent);
    if (W) buildHaze();
  }
  // Soft round halo, precomputed once per colour so stars never need their own gradient.
  function makeSprite(c) {
    var s = document.createElement("canvas");
    s.width = s.height = 32;
    var g = s.getContext("2d");
    var gr = g.createRadialGradient(16, 16, 0, 16, 16, 16);
    gr.addColorStop(0, rgba(c, 1));
    gr.addColorStop(0.18, rgba(c, 0.45));
    gr.addColorStop(0.5, rgba(c, 0.10));
    gr.addColorStop(1, rgba(c, 0));
    g.fillStyle = gr;
    g.fillRect(0, 0, 32, 32);
    return s;
  }

  // ---- sky layout ----------------------------------------------------------
  // Smooth 1-D and 2-D pseudo-noise from a few random sines: cheap and good enough here.
  function sines(k) {
    var a = [];
    for (var i = 0; i < k; i++) a.push([rand(0.6, 2.6) * (i + 1), Math.random() * TAU, rand(0.5, 1) / (i + 1)]);
    return a;
  }
  function noise1(h, t) {
    var v = 0, n = 0;
    for (var i = 0; i < h.length; i++) { v += h[i][2] * Math.sin(h[i][0] * t + h[i][1]); n += h[i][2]; }
    return 0.5 + 0.5 * v / n;
  }

  var layout = null;
  function makeLayout() {
    var m = Math.min(W, H), diag = Math.hypot(W, H);
    // One long, gently bent drift crossing the view diagonally (a faint Milky Way).
    var ang = (Math.random() < 0.5 ? -1 : 1) * rand(0.35, 0.75) + (Math.random() < 0.5 ? 0 : Math.PI);
    var band = {
      cx: W * rand(0.35, 0.65), cy: H * rand(0.35, 0.65),
      dx: Math.cos(ang), dy: Math.sin(ang),
      len: diag * 1.15,
      bendAmp: m * rand(0.06, 0.14), bendK: rand(0.8, 1.6), bendPh: Math.random() * TAU,
      width: m * rand(0.07, 0.10),
      wN: sines(3), dN: sines(4)
    };
    // A handful of smaller, elongated clusters with random orientation.
    var clusters = [], nc = 3 + (Math.random() * 3 | 0);
    for (var i = 0; i < nc; i++) {
      var th = Math.random() * Math.PI;
      clusters.push({
        x: W * rand(0.05, 0.95), y: H * rand(0.05, 0.95),
        c: Math.cos(th), s: Math.sin(th),
        a: m * rand(0.05, 0.13), b: m * rand(0.02, 0.06),
        w: rand(0.6, 1.4)
      });
    }
    // Patchiness of the background scatter.
    var patch = [sines(3), sines(3), rand(1.5, 3) / W, rand(1.5, 3) / H];
    layout = { band: band, clusters: clusters, patch: patch };
  }
  function bandPoint(t) {
    var b = layout.band, u = t / b.len;
    var off = b.bendAmp * Math.sin(u * TAU * 0.5 * b.bendK + b.bendPh);
    return [b.cx + b.dx * t - b.dy * off, b.cy + b.dy * t + b.dx * off];
  }
  function bandWidth(t) {
    var b = layout.band;
    return b.width * (0.45 + 1.1 * noise1(b.wN, t / b.len * 6));
  }
  function samplePos(kind) {
    var tries = 0;
    for (;;) {
      var x, y;
      if (kind === 1) {
        var b = layout.band;
        // Density along the drift varies: some stretches rich, others thin.
        var t, dd;
        do { t = rand(-0.5, 0.5) * b.len; dd = 0.1 + 0.9 * Math.pow(noise1(b.dN, t / b.len * 7), 1.7); } while (Math.random() > dd && ++tries < 30);
        var p = bandPoint(t), wd = bandWidth(t);
        var off = gauss() * wd * (Math.random() < 0.15 ? 2.2 : 1);
        x = p[0] - b.dy * off; y = p[1] + b.dx * off;
      } else if (kind === 2) {
        var cl = layout.clusters, tot = 0, k;
        for (k = 0; k < cl.length; k++) tot += cl[k].w;
        var r = Math.random() * tot;
        for (k = 0; k < cl.length - 1 && r > cl[k].w; k++) r -= cl[k].w;
        var c = cl[k], ga = gauss() * c.a, gb = gauss() * c.b;
        x = c.x + ga * c.c - gb * c.s; y = c.y + ga * c.s + gb * c.c;
      } else {
        x = Math.random() * W; y = Math.random() * H;
        var pa = layout.patch;
        var f = noise1(pa[0], x * pa[2] * 3) * noise1(pa[1], y * pa[3] * 3);
        if (Math.random() > 0.15 + 1.4 * f && ++tries < 30) continue;
      }
      if (x >= 0 && x < W && y >= 0 && y < H) return [x, y];
      if (++tries > 40) return [Math.random() * W, Math.random() * H];
    }
  }

  function makeStars() {
    makeLayout();
    // STARS_GAIN: 15% more stars than the original field, same character (dark theme only).
    var n = Math.round(Math.min(560, Math.max(160, W * H / 2300)) * PAGE.density * STARS_GAIN);
    stars = [];
    for (var i = 0; i < n; i++) {
      var u = Math.random();
      var kind = u < 0.36 ? 0 : (u < 0.76 ? 1 : 2);
      var p = samplePos(kind);
      var v = Math.random();
      var group = v < PAGE.warm ? 2 : (v < PAGE.warm + PAGE.accent ? 1 : 0);
      var bright = Math.random() < (kind === 1 ? 0.02 : 0.045);
      var z = Math.pow(Math.random(), 2.4);           // most stars are tiny and faint
      var r = bright ? rand(0.8, 1.2) : 0.42 + 0.5 * z;
      var a = bright ? rand(0.65, 0.95) : 0.2 + 0.6 * Math.pow(Math.random(), 1.3) * (0.6 + z);
      if (kind === 1) { r *= 0.92; a *= 0.9; }         // the drift reads as fine dust
      var deep = Math.random() < 0.12;
      stars.push({
        x: p[0], y: p[1], r: r, a: Math.min(0.95, a), g: group, halo: bright,
        tw: rand(0.04, 0.28), tw2: rand(0.01, 0.06), td: deep ? rand(0.35, 0.55) : rand(0.08, 0.25),
        ph: Math.random() * TAU, ph2: Math.random() * TAU,
        // drift with the flow (offset from home) and its own speed in it
        fx: 0, fy: 0, sp: rand(0.75, 1.25),
        // response to ripples: displacement, velocity, glow and a per-star temperament
        ox: 0, oy: 0, ux: 0, uy: 0, e: 0,
        sens: rand(0.4, 1.3), sr: rand(-0.6, 0.6), jit: gauss() * 9,
        ks: rand(0.5, 1.1), spark: Math.random() < 0.12 ? 1 : 0
      });
    }
    // Group by colour so fillStyle changes at most three times per frame.
    stars.sort(function (p, q) { return p.g - q.g; });
    buildHaze();
  }

  // Barely visible haze along the richest parts of the drift, rendered once at low resolution.
  function buildHaze() {
    if (!layout || !colors) return;
    var hw = Math.ceil(W / hazeScale), hh = Math.ceil(H / hazeScale);
    haze = haze || document.createElement("canvas");
    haze.width = hw; haze.height = hh;
    var g = haze.getContext("2d");
    g.clearRect(0, 0, hw, hh);
    var b = layout.band, c = colors.rgb[0];
    for (var i = 0; i < 140; i++) {
      var t = rand(-0.5, 0.5) * b.len;
      var dd = Math.pow(noise1(b.dN, t / b.len * 7), 2.2);
      var p = bandPoint(t), wd = bandWidth(t);
      var off = gauss() * wd * 0.5;
      var x = (p[0] - b.dy * off) / hazeScale, y = (p[1] + b.dx * off) / hazeScale;
      var rr = wd * rand(0.8, 1.6) / hazeScale;
      // elongated along the drift
      g.setTransform(b.dx * 2.2, b.dy * 2.2, -b.dy, b.dx, x, y);
      var gr = g.createRadialGradient(0, 0, 0, 0, 0, rr);
      gr.addColorStop(0, rgba(c, 0.2 * dd));
      gr.addColorStop(1, rgba(c, 0));
      g.fillStyle = gr;
      g.fillRect(-rr, -rr, rr * 2, rr * 2);
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    // normalise so the densest spot sits at exactly hazeAlpha, whatever the random layout
    var px = g.getImageData(0, 0, hw, hh).data, peak = 1;
    for (var j = 3; j < px.length; j += 4) if (px[j] > peak) peak = px[j];
    hazeGain = Math.min(1, colors.hazeAlpha * 255 / peak);
  }


  // ---- the water: a slowly changing, divergence-free flow field --------------
  // The stars float on a stream function made of a few long, low-frequency waves with random
  // directions, phases and speeds. Its curl gives a velocity field without sources or sinks:
  // neighbouring stars move together like eddies in water, distant regions move differently,
  // and because every wave has zero mean there is no overall direction. Each wave's direction
  // slowly rotates and its strength breathes, so the eddies keep changing shape.
  var flow = [];
  var FLOW_SPEED = 8;                 // rms speed of the field, px/s (stars travel ~3-5 px/s)
  var TETHER = 0.012;               // very weak pull back to the star's home (keeps the drift shape)
  var flowMx = 0, flowMy = 0;       // mean velocity over the visible stars (subtracted)
  function makeFlow() {
    flow = [];
    var K = 5, U = FLOW_SPEED * Math.sqrt(2 / K);
    for (var i = 0; i < K; i++) {
      var lam = rand(380, 1100);
      flow.push({
        th: Math.random() * TAU, rot: rand(0.006, 0.02) * (Math.random() < 0.5 ? -1 : 1),
        k: TAU / lam, w: rand(0.05, 0.14) * (Math.random() < 0.5 ? -1 : 1), ph: Math.random() * TAU,
        u: U * rand(0.7, 1.3), bf: rand(0.03, 0.08), bp: Math.random() * TAU,
        kx: 0, ky: 0, ux: 0, uy: 0, wt: 0
      });
    }
  }
  // Per-frame mode constants, so the per-star cost is one cosine per mode.
  function prepFlow(t, scale) {
    for (var i = 0; i < flow.length; i++) {
      var f = flow[i], a = f.th + f.rot * t, c = Math.cos(a), s = Math.sin(a);
      var amp = f.u * scale * (0.65 + 0.35 * Math.sin(t * f.bf + f.bp));
      f.kx = c * f.k; f.ky = s * f.k;
      f.ux = s * amp; f.uy = -c * amp;        // curl of sin(k.x): velocity is perpendicular to k
      f.wt = f.w * t + f.ph;
    }
  }

  // Stars need every device pixel; the smoke is all soft edges, so in the light theme the canvas
  // holds it at a third of the CSS resolution and the browser scales it up smoothly (cheap).
  function sizeCanvas() {
    var lo = colors && !colors.dark;
    var cw = lo ? Math.ceil(W * SS) : Math.round(W * dpr), ch = lo ? Math.ceil(H * SS) : Math.round(H * dpr);
    if (canvas.width !== cw) canvas.width = cw;
    if (canvas.height !== ch) canvas.height = ch;
  }

  function resize() {
    var w = window.innerWidth, h = window.innerHeight;
    var d = Math.min(2, window.devicePixelRatio || 1);
    if (w === W && h === H && d === dpr && stars.length) return;
    var oldW = W, oldH = H;
    W = w; H = h; dpr = d;
    sizeCanvas();
    if (!stars.length || !oldW || Math.abs(W * H - oldW * oldH) > 0.3 * oldW * oldH) makeStars();
    else {
      stars.forEach(function (s) { s.x = s.x / oldW * W; s.y = s.y / oldH * H; });
      var b = layout.band; b.cx = b.cx / oldW * W; b.cy = b.cy / oldH * H;
      buildHaze();
    }
    if (!colors.dark) sizeSmoke(oldW, oldH);
    draw(performance.now(), 0);
  }

  // ---- the lazy pointer and its ripples ------------------------------------
  // The ghost follows the real pointer on a soft, slightly underdamped spring with a slow wander,
  // so it lags behind and never traces the path exactly. Every few dozen pixels of travel it drops
  // a disturbance that spreads outward as a ring-shaped push through the stars (a ripple in water):
  // stars further away are reached later and more weakly. Nothing is drawn but the stars.
  var ptr = { x: 0, y: 0, on: false };
  var ghost = { x: 0, y: 0, vx: 0, vy: 0, on: false, travelled: 0, gap: 40 };
  var waves = [], MAX_WAVES = 26;

  // kind 0: pointer trail, kind 1: click (stronger, wider, with a shimmer)
  function addWave(x, y, mx, my, strength, kind) {
    var click = kind === 1, na = rand(0, TAU);
    waves.push({
      x: x, y: y, mx: mx, my: my, kind: kind,
      s: strength * (click ? 1 : rand(0.6, 1.1)),
      c: click ? rand(230, 270) : rand(110, 160),          // wave speed, px/s
      w: click ? 42 : rand(22, 34),                         // width of the front
      rmax: click ? rand(420, 520) : rand(150, 230),
      swirl: rand(-0.5, 0.5),
      na: click ? rand(10, 22) : rand(6, 14), ca: Math.cos(na), sa: Math.sin(na),   // irregular front
      age: 0, r: 0
    });
    if (waves.length > MAX_WAVES) waves.shift();
  }
  function onMove(e) {
    if (e.pointerType && e.pointerType !== "mouse" && e.pointerType !== "pen") return;
    ptr.x = e.clientX; ptr.y = e.clientY;
    if (!ptr.on) { ptr.on = true; ghost.x = ptr.x; ghost.y = ptr.y; ghost.on = true; }
    wake();
  }
  var INTERACTIVE = "a,button,input,select,textarea,label,summary,video,iframe,[role=button],[contenteditable]";
  function onDown(e) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    var el = e.target;
    if (el && el.closest && el.closest(INTERACTIVE)) return;
    // A click on the background sends one stronger ripple; a tap a slightly softer one.
    addWave(e.clientX, e.clientY, 0, 0, e.pointerType === "touch" ? 0.7 : 1, 1);
    wake();
  }
  function stepGhost(dt, t) {
    if (!ghost.on) return 0;
    var wx = 14 * Math.sin(t * 0.37 + 1.3) + 8 * Math.sin(t * 0.91);
    var wy = 12 * Math.sin(t * 0.29 + 4.1) + 7 * Math.sin(t * 0.83 + 2);
    var k = 5.0, c = 3.4;                           // low stiffness, a little under critical damping
    ghost.vx += (k * (ptr.x + wx - ghost.x) - c * ghost.vx) * dt;
    ghost.vy += (k * (ptr.y + wy - ghost.y) - c * ghost.vy) * dt;
    var mx = ghost.vx * dt, my = ghost.vy * dt;
    ghost.x += mx; ghost.y += my;
    var sp = Math.hypot(ghost.vx, ghost.vy);
    ghost.travelled += Math.hypot(mx, my);
    if (sp > 25 && ghost.travelled > ghost.gap) {
      addWave(ghost.x + rand(-10, 10), ghost.y + rand(-10, 10), ghost.vx / sp, ghost.vy / sp,
              Math.min(1, 0.35 + sp / 600), 0);
      ghost.travelled = 0; ghost.gap = rand(30, 70);
    }
    return sp;
  }

  // ---- simulation and drawing ----------------------------------------------
  var MAXOFF = 46;                   // furthest a ripple may push a star from its place
  var DAMP = 1.25;                   // spring damping (relative to critical): soft swing back
  var MARGIN = 24;                   // stars leave the view this far before wrapping round
  function wrapM(v, m) { return ((v + MARGIN) % (m + 2 * MARGIN) + m + 2 * MARGIN) % (m + 2 * MARGIN) - MARGIN; }

  function step(dt, t) {
    var gs = stepGhost(dt, t);
    var i, k, s, q, n = stars.length, nf = flow.length;
    prepFlow(t, 1);
    // advance the waves
    var alive = [];
    for (k = 0; k < waves.length; k++) {
      q = waves[k];
      q.age += dt;
      q.r = q.c * q.age;
      var fall = 1 - q.r / q.rmax;
      q.env = fall > 0 ? q.s * fall * Math.sqrt(fall) * (1 - Math.exp(-q.age * 12)) : 0;
      if (fall > 0) alive.push(q);
    }
    waves = alive;
    var sy = (window.scrollY || 0) - scrollY0;
    var par = sy * DEPTH;
    var mvx = 0, mvy = 0;
    active = 0;
    for (i = 0; i < n; i++) {
      s = stars[i];
      // 1. drift with the water
      var hx = s.x + s.fx, hy = s.y + s.fy, vx = 0, vy = 0;
      var wx = wrapM(hx, W), wy = wrapM(hy, H);     // sample where the star is seen, so neighbours agree
      for (k = 0; k < nf; k++) {
        var f = flow[k], cs = Math.cos(f.kx * wx + f.ky * wy + f.wt);
        vx += f.ux * cs; vy += f.uy * cs;
      }
      mvx += vx; mvy += vy;
      s.fx += ((vx - flowMx) * s.sp - TETHER * s.fx) * dt;
      s.fy += ((vy - flowMy) * s.sp - TETHER * s.fy) * dt;
      var px = wx, py = wrapM(hy - par, H);
      s.px = px; s.py = py;
      // 2. ripples
      for (k = 0; k < waves.length; k++) {
        q = waves[k];
        if (q.env < 0.004) continue;
        var ex = px + s.ox - q.x, ey = py + s.oy - q.y;
        var reach = q.r + q.w * 2.5;
        if (ex > reach || ex < -reach || ey > reach || ey < -reach) continue;
        var d2 = ex * ex + ey * ey;
        if (d2 > reach * reach) continue;
        var d = Math.sqrt(d2) + 1e-3;
        // the front: a soft ring at radius r, made uneven by the star's own jitter and a
        // two-lobed wobble of the wave, so it never reads as a perfect circle
        var dc = (ex * q.ca + ey * q.sa) / d;
        var u = (d - q.r - s.jit - q.na * (2 * dc * dc - 1)) / q.w;
        if (u > 3 || u < -3) continue;
        var g = Math.exp(-u * u);
        if (q.kind === 0 && d < 12) g *= d / 12;  // no kick exactly at the source
        var amp = q.env * g * s.sens;
        // outward, turned by the star's temperament and the wave's swirl; trail waves also carry
        // a little of the pointer's direction, like a wake
        var ox = ex / d, oy = ey / d;
        var sw = s.sr + q.swirl;
        var ax = ox - oy * sw, ay = oy + ox * sw;
        if (q.kind === 0) { ax += 0.35 * q.mx; ay += 0.35 * q.my; }
        var kick = q.kind === 1 ? 210 : 120;
        s.ux += ax * amp * kick * dt;
        s.uy += ay * amp * kick * dt;
        s.e += amp * (q.kind === 1 ? 2.6 + 3 * s.spark : 1.6) * dt;
      }
      // 3. settle back into the flow: an underdamped spring, so stars swing back softly
      if (s.e > 0.002 || s.ox * s.ox + s.oy * s.oy > 0.01 || s.ux * s.ux + s.uy * s.uy > 0.01) {
        active++;
        var kk = s.ks, cc = DAMP * Math.sqrt(kk);
        s.ux += (-kk * s.ox - cc * s.ux) * dt;
        s.uy += (-kk * s.oy - cc * s.uy) * dt;
        s.ox += s.ux * dt; s.oy += s.uy * dt;
        var o = Math.hypot(s.ox, s.oy);
        if (o > MAXOFF) { s.ox *= MAXOFF / o; s.oy *= MAXOFF / o; s.ux *= 0.7; s.uy *= 0.7; }
        s.e *= Math.exp(-dt / 1.4);
        if (s.e > 1.2) s.e = 1.2;
      } else { s.ox = s.oy = s.ux = s.uy = s.e = 0; }
    }
    // the visible part of the field may lean one way; remove that (next frame) so the sky as a
    // whole never drifts in one direction, only swirls
    if (n) { flowMx = mvx / n; flowMy = mvy / n; }
    return gs;
  }

  function place() {
    var par = ((window.scrollY || 0) - scrollY0) * DEPTH;
    for (var j = 0; j < stars.length; j++) {
      var s = stars[j];
      s.px = wrapM(s.x + s.fx, W); s.py = wrapM(s.y + s.fy - par, H);
    }
  }

  function draw(now, dt) {
    if (!colors) readColors();
    if (!colors.dark) return drawSmoke(now, dt);
    var t = now / 1000;
    var gs = 0;
    if (dt > 0) gs = step(dt, t); else place();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // haze: fixed to the layout, follows only the scroll parallax
    if (haze) {
      var hy = wrap(-((window.scrollY || 0) - scrollY0) * DEPTH, H);
      ctx.globalAlpha = hazeGain;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(haze, 0, hy - H, W, H); ctx.drawImage(haze, 0, hy, W, H);
    }

    var base = colors.starAlpha, curG = -1, n = stars.length, s, i;
    var halos = null;
    for (i = 0; i < n; i++) {
      s = stars[i];
      var tw = 1 - s.td * (0.5 + 0.5 * Math.sin(t * s.tw * TAU + s.ph)) * (0.6 + 0.4 * Math.sin(t * s.tw2 * TAU + s.ph2));
      var e = s.e > 1 ? 1 : s.e;
      var a = base * s.a * tw * (1 + e * 1.6);
      if (a > 0.95) a = 0.95;
      var x = s.px + s.ox, y = s.py + s.oy;
      if (s.halo || e > 0.1) (halos || (halos = [])).push(i);
      if (a < 0.01) continue;
      if (s.g !== curG) { curG = s.g; ctx.fillStyle = colors.fill[curG]; }
      ctx.globalAlpha = a;
      var rad = s.r * (1 + e * 0.5);
      if (rad < 0.8) ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
      else { ctx.beginPath(); ctx.arc(x, y, rad, 0, TAU); ctx.fill(); }
    }
    // soft halos: the few bright stars, and any star lit by a passing ripple
    if (halos) {
      for (var h = 0; h < halos.length; h++) {
        s = stars[halos[h]];
        var e2 = s.e > 1 ? 1 : s.e;
        var tw2 = 1 - s.td * (0.5 + 0.5 * Math.sin(t * s.tw * TAU + s.ph));
        var ha = colors.haloAlpha * (s.halo ? s.a : 0) * tw2 + colors.haloAlpha * 1.1 * e2 * s.a;
        if (ha < 0.004) continue;
        var R = (s.halo ? 5 : 3.5) * s.r * (1.6 + e2 * 1.8);
        ctx.globalAlpha = Math.min(0.5, ha);
        ctx.drawImage(sprites[s.g], s.px + s.ox - R, s.py + s.oy - R, R * 2, R * 2);
      }
    }
    ctx.globalAlpha = 1;
    return gs;
  }

  // ---- light theme: smoke ----------------------------------------------------
  // On paper, dots read as specks, so the light theme shows the same water as smoke instead:
  // a few unseen sources glide slowly about and breathe out soft puffs, leaving long ribbons.
  // Each puff rides the same flow plus a finer field of short, slowly turning waves; it carries
  // a little line element that the velocity gradient stretches and turns, so puffs are drawn out
  // into threads along the ribbon, and the ribbons sway, fold and curl. Puffs grow and fade as
  // they age, so the smoke is dense near a fresh trail and thin elsewhere. They are irregular
  // blurred sprites drawn faintly on a canvas at a third of the CSS resolution, which the
  // browser scales up smoothly, so every edge stays soft. Pointer ripples push and swirl the
  // puffs and thin them for a while; the lazy ghost drags a wake through the smoke and draws out
  // a few faint wisps of its own; a click lets a soft breath loose; everything eases back.
  var SMOKE = {
    // amount raised by ~30% (more puffs and sources, slightly denser) at the site owner's request
    home:    { n: 676, em: 8, gain: 0.92 },
    project: { n: 494, em: 5, gain: 0.8 },
    page:    { n: 598, em: 7, gain: 0.86 }
  }[canvas.dataset.sky] || { n: 598, em: 7, gain: 0.86 };
  var SS = 1 / 3;                   // smoke canvas resolution (canvas px per CSS px)
  var puffs = [], emitters = [], curl = [], puffSprites = [], puffGain = [];
  var smokeCap = 0, smokePar = 0;
  var smokeMx = 0, smokeMy = 0;     // mean drift of the puffs (subtracted, like the stars)
  // Strength knobs (site owner's request): smoke motion +20%, pointer response +25%, click +35%.
  var SMOKE_MOTION = 1.2, SMOKE_MOVE = 1.25, SMOKE_CLICK = 1.35;
  var SMOKE_FLOW = 1.35 * SMOKE_MOTION; // the smoke rides the water a little faster than the stars
  var SMOKE_OFF = 90 * SMOKE_CLICK; // furthest a ripple may push a puff from its path
  var LMAX = 4.5;                   // most a puff is drawn out into a thread

  // A second, finer field: shorter waves that turn faster, giving the curls inside the eddies.
  function makeCurl() {
    curl = [];
    var K = 4, U = 8 * SMOKE_MOTION * Math.sqrt(2 / K);
    for (var i = 0; i < K; i++) {
      var lam = rand(150, 340);
      curl.push({
        th: Math.random() * TAU, rot: rand(0.03, 0.07) * (Math.random() < 0.5 ? -1 : 1),
        k: TAU / lam, w: rand(0.06, 0.14) * (Math.random() < 0.5 ? -1 : 1), ph: Math.random() * TAU,
        u: U * rand(0.7, 1.3), bf: rand(0.05, 0.12), bp: Math.random() * TAU,
        kx: 0, ky: 0, ux: 0, uy: 0, wt: 0
      });
    }
  }
  function prepCurl(t) {
    for (var i = 0; i < curl.length; i++) {
      var f = curl[i], a = f.th + f.rot * t, c = Math.cos(a), s = Math.sin(a);
      var amp = f.u * (0.55 + 0.45 * Math.sin(t * f.bf + f.bp));
      f.kx = c * f.k; f.ky = s * f.k;
      f.ux = s * amp; f.uy = -c * amp;
      f.wt = f.w * t + f.ph;
    }
  }

  // Irregular soft puffs: a few overlapping blurred blobs, so no puff is a clean disc.
  function buildPuffSprites(ink, accent) {
    var tint = [0, 1, 2].map(function (i) { return ink[i] * 0.72 + accent[i] * 0.28; });
    var grey = ink;
    puffSprites = []; puffGain = [];
    for (var v = 0; v < 6; v++) {
      var c = v === 5 ? grey : tint, S = 32, sp = document.createElement("canvas");
      sp.width = sp.height = S;
      var g = sp.getContext("2d"), nb = 4 + (Math.random() * 4 | 0);
      for (var b = 0; b < nb; b++) {
        var bx = S / 2 + gauss() * 2.5, by = S / 2 + gauss() * 2, br = rand(4.5, 9.5);
        var gr = g.createRadialGradient(bx, by, 0, bx, by, br);
        gr.addColorStop(0, rgba(c, 0.5));
        gr.addColorStop(0.45, rgba(c, 0.22));
        gr.addColorStop(1, rgba(c, 0));
        g.fillStyle = gr;
        g.fillRect(0, 0, S, S);
      }
      var px = g.getImageData(0, 0, S, S).data, peak = 1;
      for (var j = 3; j < px.length; j += 4) if (px[j] > peak) peak = px[j];
      puffSprites.push(sp); puffGain.push(255 / peak);   // per-puff alpha is then the peak alpha
    }
  }

  // The sources: each glides slowly along a smooth, wandering path around its own anchor (the
  // anchors spread well apart and drift too), breathing out puffs as it goes, so every source
  // leaves a long ribbon that the water then sways, stretches and curls.
  function makeEmitters() {
    emitters = [];
    var pts = [];
    for (var i = 0; i < SMOKE.em; i++) {
      var best = null, bd = -1;
      for (var c = 0; c < 12; c++) {                // best of a few candidates: spread out, not a grid
        var cx = rand(0.12, 0.88), cy = rand(0.15, 0.85), md = 9;
        for (var j = 0; j < pts.length; j++) md = Math.min(md, Math.hypot(cx - pts[j][0], (cy - pts[j][1]) * H / W));
        if (md > bd) { bd = md; best = [cx, cy]; }
      }
      pts.push(best);
      var h0 = Math.random() * TAU;
      emitters.push({
        fx: best[0], fy: best[1], x: W * best[0], y: H * best[1], ax: 0, ay: 0,
        wa: rand(0.08, 0.14), wf: rand(0.012, 0.025), wp: Math.random() * TAU, wq: Math.random() * TAU,
        h: h0, tn: sines(3), tf: rand(0.05, 0.1),
        sp: rand(18, 30) * SMOKE_MOTION, js: rand(3, 7), br: sines(3), bt: rand(0.03, 0.07), w: rand(0.7, 1.3), acc: 0,
        hx: Math.cos(h0), hy: Math.sin(h0)
      });
    }
  }
  function spawnPuff(e) {
    // mostly fine threads; now and then a broad, very faint veil that fills the space between
    var veil = Math.random() < 0.26, js = e.js * rand(0.75, 1.2);
    puffs.push({
      x: e.x + gauss() * (veil ? 12 : 4), y: e.y + gauss() * (veil ? 12 : 4),
      jx: -e.hx * js, jy: -e.hy * js, jt: rand(2, 4),   // a little left behind, like a wake
      age: 0, life: veil ? rand(22, 36) : rand(20, 34),
      r0: veil ? rand(20, 34) : rand(9, 15), r1: veil ? rand(110, 190) : rand(30, 64),
      a: veil ? rand(0.014, 0.026) : rand(0.026, 0.048), s: Math.random() < 0.15 ? 5 : (Math.random() * 5 | 0),
      sp: rand(0.8, 1.2), el: veil ? rand(0.5, 0.8) : rand(1.0, 1.7), boost: 0,
      lx: e.hx, ly: e.hy,                          // a short line element along the ribbon
      ox: 0, oy: 0, ux: 0, uy: 0, e: 0,
      sens: rand(0.5, 1.2), sr: rand(-0.7, 0.7), jit: gauss() * 9, ks: rand(0.5, 1.1)
    });
  }
  // A lone wisp let loose by the pointer: thin, short-lived, carried off by its own small jet.
  var ghostAcc = 0;
  function strayPuff(x, y, dx, dy, js, a, z) {
    var sw = rand(-0.6, 0.6), jx = (dx - dy * sw) * js, jy = (dy + dx * sw) * js;
    puffs.push({
      x: x + gauss() * 5, y: y + gauss() * 5, jx: jx, jy: jy, jt: rand(1.5, 3),
      age: 0, life: rand(8, 15), r0: rand(9, 14) * z, r1: rand(30, 56) * z,
      a: rand(0.026, 0.044) * a, s: Math.random() * 5 | 0,
      sp: rand(0.8, 1.2), el: rand(1.0, 1.6) / Math.sqrt(z), boost: 0, lx: dx, ly: dy,
      ox: 0, oy: 0, ux: 0, uy: 0, e: 0,
      sens: rand(0.5, 1.2), sr: rand(-0.7, 0.7), jit: gauss() * 9, ks: rand(0.5, 1.1)
    });
  }
  function sizeSmoke(oldW, oldH) {
    smokeCap = Math.round(SMOKE.n * Math.min(1.25, Math.max(0.45, W * H / (1440 * 900))));
    if (oldW && oldH && (oldW !== W || oldH !== H)) {
      var fx = W / oldW, fy = H / oldH;
      puffs.forEach(function (p) { p.x *= fx; p.y *= fy; });
    }
  }
  function makeSmoke() {
    if (!W) return;
    sizeSmoke(0, 0);
    makeEmitters();
    puffs = []; smokeMx = smokeMy = 0;
    smokePar = ((window.scrollY || 0) - scrollY0) * DEPTH;
    // let the smoke develop for a while before it is first seen
    var now = performance.now() / 1000;
    for (var k = 0; k < 110; k++) stepSmoke(0.2, now - 22 + k * 0.2, true);
  }

  function stepSmoke(dt, t, quiet) {
    var gs = quiet ? 0 : stepGhost(dt, t);
    var i, k, p, q, nf = flow.length, nc = curl.length;
    prepFlow(t, SMOKE_FLOW);
    prepCurl(t);
    // the ripples travel exactly as they do through the stars
    var alive = [];
    for (k = 0; k < waves.length; k++) {
      q = waves[k];
      q.age += dt;
      q.r = q.c * q.age;
      var fall = 1 - q.r / q.rmax;
      q.env = fall > 0 ? q.s * fall * Math.sqrt(fall) * (1 - Math.exp(-q.age * 12)) : 0;
      if (fall > 0) alive.push(q);
    }
    waves = alive;
    // scroll parallax: the smoke shifts with the page a little, like the stars
    var par = ((window.scrollY || 0) - scrollY0) * DEPTH, dpar = par - smokePar;
    smokePar = par;

    // the unseen sources glide on smooth curves: the heading turns at a gently varying rate, and
    // eases back towards the source's (drifting) anchor when it strays too far
    var base = smokeCap / 20 / Math.max(1, emitters.length), ne = emitters.length, k0 = Math.random() * ne | 0;
    // (visited from a random one each frame, so when the budget is full no source is starved)
    for (var ki = 0; ki < ne; ki++) {
      k = (ki + k0) % ne;
      var e = emitters[k];
      e.ax = W * (e.fx + e.wa * Math.sin(t * e.wf + e.wp));
      e.ay = H * (e.fy + e.wa * Math.sin(t * e.wf * 0.8 + e.wq));
      var turn = 0.34 * SMOKE_MOTION * (noise1(e.tn, t * e.tf) - 0.5);
      var ddx = e.ax - e.x, ddy = e.ay - e.y, far = Math.hypot(ddx, ddy) / (0.12 * Math.hypot(W, H));
      if (far > 1) {
        var dh = Math.atan2(ddy, ddx) - e.h;
        dh = Math.atan2(Math.sin(dh), Math.cos(dh));
        turn += dh * Math.min(0.35, 0.12 * (far - 1) + 0.08);
      }
      e.h += turn * dt;
      e.hx = Math.cos(e.h); e.hy = Math.sin(e.h);
      e.x += e.sp * e.hx * dt; e.y += e.sp * e.hy * dt;
      // breathing: puffs come in uneven bursts with quiet gaps, so the smoke is never uniform
      var b = noise1(e.br, t * e.bt);
      e.acc += base * e.w * (0.3 + 1.6 * b * b) * dt;
      while (e.acc >= 1) { e.acc -= 1; if (puffs.length < smokeCap) spawnPuff(e); }
    }

    // the moving air behind the ghost draws out a few faint wisps of its own, so the pointer is
    // answered even where no smoke was; a click lets a soft, curling breath loose
    if (ghost.on && gs > 40 && puffs.length < smokeCap * 1.2) {
      ghostAcc += Math.min(gs, 700) / 20 * SMOKE_MOVE * dt;
      while (ghostAcc >= 1) { ghostAcc -= 1; strayPuff(ghost.x, ghost.y, ghost.vx / gs, ghost.vy / gs, Math.min(36, gs * rand(0.03, 0.08)), 0.8, 1); }
    }
    for (k = 0; k < waves.length; k++) {
      q = waves[k];
      if (q.kind === 1 && !q.puffed) {
        q.puffed = true;
        var nb = Math.round(12 * SMOKE_CLICK);
        for (i = 0; i < nb; i++) {
          var ang = TAU * (i + rand(-0.3, 0.3)) / nb;
          strayPuff(q.x + gauss() * 8, q.y + gauss() * 8, Math.cos(ang), Math.sin(ang), rand(10, 26) * q.s * SMOKE_CLICK, 0.8, 2.2);
        }
      }
    }
    var gx = ghost.x, gy = ghost.y, gvx = ghost.vx, gvy = ghost.vy, stir = ghost.on && gs > 20;
    var mvx = 0, mvy = 0, n = 0;
    active = 0;
    for (i = puffs.length - 1; i >= 0; i--) {
      p = puffs[i];
      p.age += dt;
      var R = p.r1 * 1.6;
      if (p.age >= p.life || p.x < -R || p.x > W + R || p.y < -R || p.y > H + R) {
        puffs[i] = puffs[puffs.length - 1]; puffs.pop();
        continue;
      }
      // 1. drift: the water plus its finer curls, without the mean
      // (with the velocity gradient, which stretches and turns the puff like a bit of real smoke)
      var vx = 0, vy = 0, cx = 0, cy = 0, gxx = 0, gxy = 0, gyx = 0, gyy = 0, ph, sn;
      for (k = 0; k < nf; k++) {
        var f = flow[k]; ph = f.kx * p.x + f.ky * p.y + f.wt;
        var cs = Math.cos(ph); sn = -Math.sin(ph) * p.sp;
        vx += f.ux * cs; vy += f.uy * cs;
        gxx += f.ux * f.kx * sn; gxy += f.ux * f.ky * sn; gyx += f.uy * f.kx * sn; gyy += f.uy * f.ky * sn;
      }
      for (k = 0; k < nc; k++) {
        var c = curl[k]; ph = c.kx * p.x + c.ky * p.y + c.wt;
        var cc = Math.cos(ph); sn = -Math.sin(ph) * p.sp;
        cx += c.ux * cc; cy += c.uy * cc;
        gxx += c.ux * c.kx * sn; gxy += c.ux * c.ky * sn; gyx += c.uy * c.kx * sn; gyy += c.uy * c.ky * sn;
      }
      var lx = p.lx, ly = p.ly;
      p.lx += (gxx * lx + gxy * ly) * dt; p.ly += (gyx * lx + gyy * ly) * dt;
      var ll = Math.hypot(p.lx, p.ly);
      if (ll > LMAX) { p.lx *= LMAX / ll; p.ly *= LMAX / ll; }
      mvx += vx; mvy += vy; n++;
      vx = (vx - smokeMx + cx) * p.sp; vy = (vy - smokeMy + cy) * p.sp;
      var jf = Math.exp(-p.age / p.jt);
      p.x += (vx + 0.25 * p.ux + p.jx * jf) * dt;
      p.y += (vy + 0.25 * p.uy + p.jy * jf) * dt - dpar;
      var px = p.x + p.ox, py = p.y + p.oy;
      // 2. the ghost drags a soft wake through the smoke and sets it turning on either side
      if (stir) {
        var sx = px - gx, sy = py - gy, s2 = sx * sx + sy * sy;
        if (s2 < 22500) {
          var gf = Math.exp(-s2 / 7200), sd = Math.sqrt(s2) + 1;
          var side = (gvx * sy - gvy * sx) > 0 ? 1 : -1;
          p.ux += (gvx * 0.55 - sy / sd * side * gs * 0.35) * gf * p.sens * SMOKE_MOVE * dt;
          p.uy += (gvy * 0.55 + sx / sd * side * gs * 0.35) * gf * p.sens * SMOKE_MOVE * dt;
          p.e += gf * Math.min(1, gs / 500) * 0.9 * SMOKE_MOVE * dt;
        }
      }
      // 3. ripples: a push outwards, turned into a swirl, and a thinning of the smoke
      for (k = 0; k < waves.length; k++) {
        q = waves[k];
        if (q.env < 0.004) continue;
        var ex = px - q.x, ey = py - q.y, reach = q.r + q.w * 2.5;
        if (ex > reach || ex < -reach || ey > reach || ey < -reach) continue;
        var d2 = ex * ex + ey * ey;
        if (d2 > reach * reach) continue;
        var d = Math.sqrt(d2) + 1e-3;
        var dc = (ex * q.ca + ey * q.sa) / d;
        var u = (d - q.r - p.jit - q.na * (2 * dc * dc - 1)) / (q.w * 1.4);
        if (u > 3 || u < -3) continue;
        var g = Math.exp(-u * u);
        if (q.kind === 0 && d < 12) g *= d / 12;
        var amp = q.env * g * p.sens;
        var ox = ex / d, oy = ey / d, sw = p.sr + q.swirl * 2.2;
        var ax = ox - oy * sw, ay = oy + ox * sw;
        if (q.kind === 0) { ax += 0.5 * q.mx; ay += 0.5 * q.my; }
        var kick = q.kind === 1 ? 300 * SMOKE_CLICK : 140 * SMOKE_MOVE;
        p.ux += ax * amp * kick * dt;
        p.uy += ay * amp * kick * dt;
        p.e += amp * (q.kind === 1 ? 2.2 * SMOKE_CLICK : 1.1 * SMOKE_MOVE) * dt;
      }
      // 4. ease back: a soft, nearly critically damped spring; what was stirred has spread a little
      if (p.e > 0.002 || p.ox * p.ox + p.oy * p.oy > 0.01 || p.ux * p.ux + p.uy * p.uy > 0.01) {
        active++;
        var kk = 0.45 * p.ks, dmp = 1.7 * Math.sqrt(kk);
        p.ux += (-kk * p.ox - dmp * p.ux) * dt;
        p.uy += (-kk * p.oy - dmp * p.uy) * dt;
        p.ox += p.ux * dt; p.oy += p.uy * dt;
        var o = Math.hypot(p.ox, p.oy);
        if (o > SMOKE_OFF) { p.ox *= SMOKE_OFF / o; p.oy *= SMOKE_OFF / o; p.ux *= 0.7; p.uy *= 0.7; }
        p.boost += p.e * 0.08 * dt;
        p.e *= Math.exp(-dt / 1.8);
        if (p.e > 1.2) p.e = 1.2;
      } else { p.ox = p.oy = p.ux = p.uy = p.e = 0; }
    }
    if (n) { smokeMx = mvx / n; smokeMy = mvy / n; }
    return gs;
  }

  function drawSmoke(now, dt) {
    var gs = dt > 0 ? stepSmoke(dt, now / 1000) : 0;
    var g = ctx;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.clearRect(0, 0, canvas.width, canvas.height);
    for (var i = 0; i < puffs.length; i++) {
      var p = puffs[i], f = p.age / p.life;
      var rise = f < 0.12 ? f / 0.12 : 1, fade = f > 0.45 ? 1 - (f - 0.45) / 0.55 : 1;
      var prof = rise * rise * (3 - 2 * rise) * fade * fade * (3 - 2 * fade);
      var e = p.e > 1 ? 1 : p.e;
      var a = p.a * SMOKE.gain * prof * (1 - 0.7 * e) / (1 + 2.5 * p.boost);
      if (a < 0.002) continue;
      var r = (p.r0 + (p.r1 - p.r0) * Math.pow(f, 0.6)) * (1 + 0.35 * e + p.boost) * SS;
      // drawn out along its line element and thinner across it (smoke keeps its area)
      var ll = Math.hypot(p.lx, p.ly) || 1, dx = p.lx / ll, dy = p.ly / ll;
      var el = ll * p.el, th = Math.max(0.3, 1 / Math.sqrt(el));
      if (el < 1) el = 1;
      g.globalAlpha = Math.min(1, a * puffGain[p.s]);
      g.setTransform(dx * el, dy * el, -dy * th, dx * th, (p.x + p.ox) * SS, (p.y + p.oy) * SS);
      g.drawImage(puffSprites[p.s], -r, -r, r * 2, r * 2);
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    return gs;
  }

  // ---- scheduling ----------------------------------------------------------
  // The stars always drift, so the sky always animates while the tab is visible: ~30 fps for the
  // calm flow, up to 60 fps while ripples travel, nothing while the tab is hidden.
  var busy = false;
  function frame(now) {
    rafId = 0;
    if (!running) return;
    var minGap = busy ? 14 : 30;
    if (now - lastDraw >= minGap) {
      var dt = lastDraw ? Math.min(0.1, (now - lastDraw) / 1000) : 0;
      lastDraw = now;
      var gs = draw(now, dt);
      var lag = ghost.on ? Math.hypot(ptr.x - ghost.x, ptr.y - ghost.y) : 0;
      busy = (waves.length > 0 || active > 0 || gs > 3 || lag > 30);
    }
    rafId = requestAnimationFrame(frame);
  }
  function wake() {
    if (document.hidden) return;
    running = true;
    if (!rafId) rafId = requestAnimationFrame(frame);
  }
  function sleep() {
    running = false;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0; lastDraw = 0;
  }

  // Theme switch: re-read the colours; entering the light theme starts a fresh smoke field
  // (already drifting, so it never appears as a blank page), entering the dark one the stars.
  function retheme() {
    var was = colors ? colors.dark : null;
    readColors();
    sizeCanvas();
    if (!colors.dark && (was !== false || !puffs.length)) makeSmoke();
    lastDraw = 0;
    draw(performance.now(), 0);
    wake();
  }

  function start() {
    makeFlow();
    makeCurl();
    readColors();
    resize();
    if (!colors.dark) { makeSmoke(); draw(performance.now(), 0); }
    window.addEventListener("resize", resize, { passive: true });
    new MutationObserver(retheme).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    if (darkQuery.addEventListener) darkQuery.addEventListener("change", retheme);
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerdown", onDown, { passive: true });
    document.addEventListener("visibilitychange", function () { if (document.hidden) sleep(); else wake(); });
    canvas.classList.add("on");
    wake();
  }
  start();
})();
