// Background sky: a faint, unevenly scattered field of stars on a fixed canvas behind the page.
// A few soft drifts and clusters over a sparse scatter, like a dim Milky Way.
// The stars always float on a slow, water-like flow (eddies, no overall direction). The pointer
// is followed lazily by an invisible "ghost" whose path sends soft ripples through the stars;
// a click on the background sends a stronger one. No shapes are drawn, only the stars move.
// Plain Canvas 2D, no dependencies. Colours come from the theme's CSS variables.
(function () {
  var canvas = document.querySelector("canvas.sky");
  if (!canvas || !canvas.getContext) return;
  var ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) return;

  var root = document.documentElement;
  var darkQuery = matchMedia("(prefers-color-scheme: dark)");
  var motionQuery = matchMedia("(prefers-reduced-motion: reduce)");
  var reduce = motionQuery.matches;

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
  var active = 0;                   // stars currently displaced or glowing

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
    var n = Math.round(Math.min(560, Math.max(160, W * H / 2300)) * PAGE.density);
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

  function resize() {
    var w = window.innerWidth, h = window.innerHeight;
    var d = Math.min(2, window.devicePixelRatio || 1);
    if (w === W && h === H && d === dpr && stars.length) return;
    var oldW = W, oldH = H;
    W = w; H = h; dpr = d;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    if (!stars.length || !oldW || Math.abs(W * H - oldW * oldH) > 0.3 * oldW * oldH) makeStars();
    else {
      stars.forEach(function (s) { s.x = s.x / oldW * W; s.y = s.y / oldH * H; });
      var b = layout.band; b.cx = b.cx / oldW * W; b.cy = b.cy / oldH * H;
      buildHaze();
    }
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
  // Reduced motion: the sky does not freeze (a completely dead background was felt as broken),
  // but everything becomes much slower and softer: the flow runs at a small fraction of its speed
  // (~1 px/s), the pointer and clicks only make a small, slow, heavily damped swell instead of
  // travelling waves, there is no shimmer, and the twinkle is shallower.
  function M() {
    return reduce
      ? { flow: 0.15, push: 0.35, bright: 0.35, maxoff: 9, damp: 2.4, spark: 0 }
      : { flow: 1, push: 1, bright: 1, maxoff: 46, damp: 1.25, spark: 1 };
  }
  var MARGIN = 24;                   // stars leave the view this far before wrapping round
  function wrapM(v, m) { return ((v + MARGIN) % (m + 2 * MARGIN) + m + 2 * MARGIN) % (m + 2 * MARGIN) - MARGIN; }

  function step(dt, t) {
    var mode = M();
    var gs = stepGhost(dt, t);
    var i, k, s, q, n = stars.length, nf = flow.length;
    prepFlow(t, mode.flow);
    // advance the waves
    var alive = [];
    for (k = 0; k < waves.length; k++) {
      q = waves[k];
      q.age += dt;
      if (reduce) {
        // a slow local swell: grows, then fades where it is
        q.r = q.kind === 1 ? 200 : 120;
        q.env = q.s * (1 - Math.exp(-q.age * 2)) * Math.exp(-q.age / (q.kind === 1 ? 1.6 : 1.1));
        if (q.env > 0.01 || q.age < 0.4) alive.push(q);
      } else {
        q.r = q.c * q.age;
        var fall = 1 - q.r / q.rmax;
        q.env = fall > 0 ? q.s * fall * Math.sqrt(fall) * (1 - Math.exp(-q.age * 12)) : 0;
        if (fall > 0) alive.push(q);
      }
    }
    waves = alive;
    var sy = (window.scrollY || 0) - scrollY0;
    var par = reduce ? 0 : sy * DEPTH;
    var maxoff = mode.maxoff, push = mode.push, bright = mode.bright;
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
        var reach = reduce ? q.r : q.r + q.w * 2.5;
        if (ex > reach || ex < -reach || ey > reach || ey < -reach) continue;
        var d2 = ex * ex + ey * ey;
        if (d2 > reach * reach) continue;
        var d = Math.sqrt(d2) + 1e-3, g;
        if (reduce) {
          g = 1 - d2 / (q.r * q.r); g *= g;
          if (g <= 0) continue;
        } else {
          // the front: a soft ring at radius r, made uneven by the star's own jitter and a
          // two-lobed wobble of the wave, so it never reads as a perfect circle
          var dc = (ex * q.ca + ey * q.sa) / d;
          var u = (d - q.r - s.jit - q.na * (2 * dc * dc - 1)) / q.w;
          if (u > 3 || u < -3) continue;
          g = Math.exp(-u * u);
          if (q.kind === 0 && d < 12) g *= d / 12;  // no kick exactly at the source
        }
        var amp = q.env * g * s.sens;
        // outward, turned by the star's temperament and the wave's swirl; trail waves also carry
        // a little of the pointer's direction, like a wake
        var ox = ex / d, oy = ey / d;
        var sw = s.sr + q.swirl;
        var ax = ox - oy * sw, ay = oy + ox * sw;
        if (q.kind === 0) { ax += 0.35 * q.mx; ay += 0.35 * q.my; }
        var kick = (q.kind === 1 ? 210 : 120) * push;
        s.ux += ax * amp * kick * dt;
        s.uy += ay * amp * kick * dt;
        s.e += amp * (q.kind === 1 ? 2.6 + 3 * s.spark * mode.spark : 1.6) * bright * dt;
      }
      // 3. settle back into the flow: an underdamped spring, so stars swing back softly
      if (s.e > 0.002 || s.ox * s.ox + s.oy * s.oy > 0.01 || s.ux * s.ux + s.uy * s.uy > 0.01) {
        active++;
        var kk = s.ks, cc = mode.damp * Math.sqrt(kk);
        s.ux += (-kk * s.ox - cc * s.ux) * dt;
        s.uy += (-kk * s.oy - cc * s.uy) * dt;
        s.ox += s.ux * dt; s.oy += s.uy * dt;
        var o = Math.hypot(s.ox, s.oy);
        if (o > maxoff) { s.ox *= maxoff / o; s.oy *= maxoff / o; s.ux *= 0.7; s.uy *= 0.7; }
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
    var par = reduce ? 0 : ((window.scrollY || 0) - scrollY0) * DEPTH;
    for (var j = 0; j < stars.length; j++) {
      var s = stars[j];
      s.px = wrapM(s.x + s.fx, W); s.py = wrapM(s.y + s.fy - par, H);
    }
  }

  function draw(now, dt) {
    if (!colors) readColors();
    var t = now / 1000;
    var gs = 0;
    if (dt > 0) gs = step(dt, t); else place();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // haze: fixed to the layout, follows only the scroll parallax
    if (haze) {
      var hy = wrap(-(reduce ? 0 : (window.scrollY || 0) - scrollY0) * DEPTH, H);
      ctx.globalAlpha = hazeGain;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(haze, 0, hy - H, W, H); ctx.drawImage(haze, 0, hy, W, H);
    }

    var base = colors.starAlpha, curG = -1, n = stars.length, s, i;
    var twd = reduce ? 0.5 : 1;
    var halos = null;
    for (i = 0; i < n; i++) {
      s = stars[i];
      var tw = 1 - twd * s.td * (0.5 + 0.5 * Math.sin(t * s.tw * TAU + s.ph)) * (0.6 + 0.4 * Math.sin(t * s.tw2 * TAU + s.ph2));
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
        var tw2 = 1 - twd * s.td * (0.5 + 0.5 * Math.sin(t * s.tw * TAU + s.ph));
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
      busy = !reduce && (waves.length > 0 || active > 0 || gs > 3 || lag > 30);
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

  function retheme() { readColors(); draw(performance.now(), 0); }

  function start() {
    makeFlow();
    readColors();
    resize();
    window.addEventListener("resize", resize, { passive: true });
    new MutationObserver(retheme).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    if (darkQuery.addEventListener) darkQuery.addEventListener("change", retheme);
    if (motionQuery.addEventListener) motionQuery.addEventListener("change", function (e) {
      reduce = e.matches; waves = [];
      stars.forEach(function (s) { s.ox = s.oy = s.ux = s.uy = s.e = 0; });
    });
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerdown", onDown, { passive: true });
    document.addEventListener("visibilitychange", function () { if (document.hidden) sleep(); else wake(); });
    canvas.classList.add("on");
    wake();
  }
  start();
})();
