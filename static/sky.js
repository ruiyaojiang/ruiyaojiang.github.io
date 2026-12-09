// Background sky: a faint, unevenly scattered field of stars on a fixed canvas behind the page.
// A few soft drifts and clusters over a sparse scatter, like a dim Milky Way.
// The pointer is followed lazily by an invisible "ghost"; stars near its recent path drift
// gently apart, brighten a little, then settle back over several seconds. No shapes are drawn.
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
  var driftX = 0, driftY = 0;       // very slow common drift (px)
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
      starAlpha: dark ? 0.72 : 0.42,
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
        // response to the pointer: displacement, velocity, glow and a per-star temperament
        ox: 0, oy: 0, ux: 0, uy: 0, e: 0,
        sens: rand(0.35, 1.25), cr: 1, sr: 0,
        ks: rand(0.45, 1.0), wf: rand(0.25, 0.7), wp: Math.random() * TAU
      });
    }
    // each star is pushed slightly off the outward direction, by its own fixed angle
    stars.forEach(function (s) { var rot = rand(-0.7, 0.7); s.cr = Math.cos(rot); s.sr = Math.sin(rot); });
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

  // ---- the lazy pointer ----------------------------------------------------
  // The ghost follows the real pointer on a soft, slightly underdamped spring, with a slow
  // wander, so it lags behind and never traces the path exactly. As it moves it leaves a
  // short trail of influence points, each with its own random reach and strength.
  var ptr = { x: 0, y: 0, on: false };
  var ghost = { x: 0, y: 0, vx: 0, vy: 0, on: false, travelled: 0, gap: 40 };
  var trail = [], MAX_TRAIL = 14;

  function addPoint(x, y, vx, vy, strength) {
    var sp = Math.hypot(vx, vy) || 1;
    trail.push({
      x: x + rand(-10, 10), y: y + rand(-10, 10),
      mx: vx / sp, my: vy / sp,
      vx: vx * 0.25, vy: vy * 0.25,
      r: rand(55, 120), s: strength * rand(0.5, 1),
      age: 0, life: rand(0.7, 1.4)
    });
    if (trail.length > MAX_TRAIL) trail.shift();
  }
  function onMove(e) {
    if (e.pointerType && e.pointerType !== "mouse" && e.pointerType !== "pen") return;
    ptr.x = e.clientX; ptr.y = e.clientY;
    if (!ptr.on) { ptr.on = true; ghost.x = ptr.x; ghost.y = ptr.y; ghost.on = true; }
    wake();
  }
  function onDown(e) {
    if (e.pointerType !== "touch") return;
    // A tap only lets a little patch of sky bloom gently; touch has no ghost to follow.
    addPoint(e.clientX, e.clientY, rand(-1, 1), rand(-1, 1), 0.45);
    wake();
  }
  function stepGhost(dt, t) {
    if (!ghost.on) return;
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
      addPoint(ghost.x, ghost.y, ghost.vx, ghost.vy, Math.min(1, 0.3 + sp / 700));
      ghost.travelled = 0; ghost.gap = rand(22, 60);
    }
    return sp;
  }

  // ---- simulation and drawing ----------------------------------------------
  var MAXOFF = 16;
  function step(dt, t) {
    var gs = stepGhost(dt, t) || 0;
    var i, k, s, n = stars.length;
    // age and drift the trail
    var alive = [];
    for (k = 0; k < trail.length; k++) {
      var q = trail[k];
      q.age += dt; q.x += q.vx * dt; q.y += q.vy * dt; q.vx *= 1 - 2 * dt; q.vy *= 1 - 2 * dt;
      q.env = q.s * (1 - Math.exp(-q.age * 5)) * Math.exp(-q.age / q.life);
      if (q.env > 0.01 || q.age < 0.2) alive.push(q);
    }
    trail = alive;
    var sy = (window.scrollY || 0) - scrollY0;
    active = 0;
    for (i = 0; i < n; i++) {
      s = stars[i];
      var px = wrap(s.x + driftX, W), py = wrap(s.y + driftY - sy * DEPTH, H);
      s.px = px; s.py = py;
      for (k = 0; k < trail.length; k++) {
        q = trail[k];
        var ex = px - q.x, ey = py - q.y, rr = q.r;
        if (ex > rr || ex < -rr || ey > rr || ey < -rr) continue;
        var d2 = ex * ex + ey * ey;
        if (d2 > rr * rr) continue;
        var d = Math.sqrt(d2) + 1e-3, f = 1 - d2 / (rr * rr);
        var w = q.env * f * f * s.sens;
        // outward, a little along the motion, turned by the star's own temperament
        var ax = 0.75 * ex / d + 0.45 * q.mx, ay = 0.75 * ey / d + 0.45 * q.my;
        s.ux += (ax * s.cr - ay * s.sr) * w * 34 * dt;
        s.uy += (ax * s.sr + ay * s.cr) * w * 34 * dt;
        s.e += w * 1.4 * dt;
      }
      if (s.e > 0.002 || s.ox * s.ox + s.oy * s.oy > 0.01 || s.ux * s.ux + s.uy * s.uy > 0.01) {
        active++;
        // slow, damped return with a faint wander while the star is still unsettled
        var m = Math.min(1, s.e * 2 + Math.hypot(s.ox, s.oy) / 8);
        var nx = Math.sin(t * s.wf + s.wp) * 2.2 * m, ny = Math.cos(t * s.wf * 1.3 + s.wp) * 2.2 * m;
        var kk = s.ks, cc = 1.7 * Math.sqrt(kk);
        s.ux += (-kk * s.ox - cc * s.ux + nx) * dt;
        s.uy += (-kk * s.oy - cc * s.uy + ny) * dt;
        s.ox += s.ux * dt; s.oy += s.uy * dt;
        var o = Math.hypot(s.ox, s.oy);
        if (o > MAXOFF) { s.ox *= MAXOFF / o; s.oy *= MAXOFF / o; s.ux *= 0.8; s.uy *= 0.8; }
        s.e *= Math.exp(-dt / 1.8);
        if (s.e > 1) s.e = 1;
      } else { s.ox = s.oy = s.ux = s.uy = s.e = 0; }
    }
    return gs;
  }

  function draw(now, dt) {
    if (!colors) readColors();
    var t = now / 1000;
    if (dt > 0) { driftX += 0.35 * dt; driftY -= 0.12 * dt; }
    var gs = 0;
    if (dt > 0) gs = step(dt, t);
    else {
      var sy0 = (reduce ? 0 : (window.scrollY || 0) - scrollY0);
      for (var j = 0; j < stars.length; j++) {
        stars[j].px = wrap(stars[j].x + driftX, W); stars[j].py = wrap(stars[j].y + driftY - sy0 * DEPTH, H);
      }
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // haze, wrapped with the same drift as the stars
    if (haze) {
      var hx = wrap(driftX, W), hy = wrap(driftY - (reduce ? 0 : (window.scrollY || 0) - scrollY0) * DEPTH, H);
      ctx.globalAlpha = hazeGain;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(haze, hx - W, hy - H, W, H); ctx.drawImage(haze, hx, hy - H, W, H);
      ctx.drawImage(haze, hx - W, hy, W, H); ctx.drawImage(haze, hx, hy, W, H);
    }

    var base = colors.starAlpha, curG = -1, n = stars.length, s, i;
    var halos = null;
    for (i = 0; i < n; i++) {
      s = stars[i];
      var tw = reduce ? 1 : 1 - s.td * (0.5 + 0.5 * Math.sin(t * s.tw * TAU + s.ph)) * (0.6 + 0.4 * Math.sin(t * s.tw2 * TAU + s.ph2));
      var e = s.e;
      var a = base * s.a * tw * (1 + e * 1.3);
      if (a > 0.92) a = 0.92;
      var x = s.px + s.ox, y = s.py + s.oy;
      if (s.halo || e > 0.12) (halos || (halos = [])).push(i);
      if (a < 0.01) continue;
      if (s.g !== curG) { curG = s.g; ctx.fillStyle = colors.fill[curG]; }
      ctx.globalAlpha = a;
      var rad = s.r * (1 + e * 0.4);
      if (rad < 0.8) ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
      else { ctx.beginPath(); ctx.arc(x, y, rad, 0, TAU); ctx.fill(); }
    }
    // soft halos: the few bright stars, and any star blooming under the pointer
    if (halos) {
      for (var h = 0; h < halos.length; h++) {
        s = stars[halos[h]];
        var tw2 = reduce ? 1 : 1 - s.td * (0.5 + 0.5 * Math.sin(t * s.tw * TAU + s.ph));
        var ha = colors.haloAlpha * (s.halo ? s.a : 0) * tw2 + colors.haloAlpha * 0.9 * Math.min(1, s.e) * s.a;
        if (ha < 0.004) continue;
        var R = (s.halo ? 5 : 3.5) * s.r * (1.6 + s.e * 1.6);
        ctx.globalAlpha = Math.min(0.5, ha);
        ctx.drawImage(sprites[s.g], s.px + s.ox - R, s.py + s.oy - R, R * 2, R * 2);
      }
    }
    ctx.globalAlpha = 1;
    return gs;
  }

  // ---- scheduling ----------------------------------------------------------
  // Up to 60 fps while the sky is responding, ~25 fps for the idle twinkle, nothing when hidden.
  var busy = false;
  function frame(now) {
    rafId = 0;
    if (!running) return;
    var minGap = busy ? 15 : 39;
    if (now - lastDraw >= minGap) {
      var dt = lastDraw ? Math.min(0.1, (now - lastDraw) / 1000) : 0;
      lastDraw = now;
      var gs = draw(now, dt);
      var lag = ghost.on ? Math.hypot(ptr.x - ghost.x, ptr.y - ghost.y) : 0;
      busy = active > 0 || trail.length > 0 || gs > 3 || lag > 30;
    }
    rafId = requestAnimationFrame(frame);
  }
  function wake() {
    if (reduce || document.hidden) return;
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
    readColors();
    resize();
    window.addEventListener("resize", resize, { passive: true });
    new MutationObserver(retheme).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    if (darkQuery.addEventListener) darkQuery.addEventListener("change", retheme);
    if (motionQuery.addEventListener) motionQuery.addEventListener("change", function (e) {
      reduce = e.matches; trail = [];
      stars.forEach(function (s) { s.ox = s.oy = s.ux = s.uy = s.e = 0; });
      if (reduce) { sleep(); draw(performance.now(), 0); } else wake();
    });
    window.addEventListener("pointermove", function (e) { if (!reduce) onMove(e); }, { passive: true });
    window.addEventListener("pointerdown", function (e) { if (!reduce) onDown(e); }, { passive: true });
    document.addEventListener("visibilitychange", function () { if (document.hidden) sleep(); else wake(); });
    canvas.classList.add("on");
    wake();
  }
  start();
})();
