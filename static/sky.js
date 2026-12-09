// Background sky: a sparse, faint field of stars on a fixed canvas behind the page.
// Pointer movement sends soft, irregular ripples across it that fade out slowly.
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
    home:    { density: 1.0,  accent: 0.20, warm: 0.05 },
    project: { density: 0.78, accent: 0.14, warm: 0.03 },
    page:    { density: 0.88, accent: 0.16, warm: 0.04 }
  }[canvas.dataset.sky] || { density: 0.88, accent: 0.16, warm: 0.04 };

  var TAU = Math.PI * 2;
  var W = 0, H = 0, dpr = 1;
  var stars = [];
  var ripples = [];
  var MAX_RIPPLES = 22;
  var colors = null;
  var running = false, rafId = 0, lastDraw = 0;
  var scrollY0 = window.scrollY || 0;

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
  function rgb(c) { return "rgb(" + Math.round(c[0]) + "," + Math.round(c[1]) + "," + Math.round(c[2]) + ")"; }
  function isDark() {
    return root.dataset.theme === "dark" || (root.dataset.theme !== "light" && darkQuery.matches);
  }
  function readColors() {
    var cs = getComputedStyle(root);
    var dark = isDark();
    var ink = parseColor(cs.getPropertyValue(dark ? "--ink" : "--ink2")) || (dark ? [231, 233, 238] : [70, 75, 85]);
    var accent = parseColor(cs.getPropertyValue("--accent")) || (dark ? [138, 171, 255] : [39, 83, 201]);
    var warm = parseColor(cs.getPropertyValue("--warm")) || (dark ? [240, 161, 115] : [164, 71, 26]);
    colors = {
      dark: dark,
      fill: [rgb(ink), rgb(accent), rgb(warm)],
      accent: rgb(accent),
      // Light theme: ink dots on paper read stronger than pale dots on night, so scale down.
      starAlpha: dark ? 0.5 : 0.30,
      ringAlpha: dark ? 0.15 : 0.075
    };
  }

  // ---- stars ---------------------------------------------------------------
  function makeStars() {
    var area = W * H;
    var n = Math.round(Math.min(300, Math.max(70, area / 5200)) * PAGE.density);
    stars = [];
    for (var i = 0; i < n; i++) {
      var u = Math.random();
      var group = u < PAGE.warm ? 2 : (u < PAGE.warm + PAGE.accent ? 1 : 0);
      var big = Math.random() < 0.07;
      var x0 = Math.random() * W, y0 = Math.random() * H;
      stars.push({
        x: x0, y: y0, sx: x0, sy: y0,
        r: big ? 0.9 + Math.random() * 0.5 : 0.35 + Math.random() * 0.5,
        a: big ? 0.55 + Math.random() * 0.35 : 0.18 + Math.random() * 0.5,
        g: group,
        tw: 0.15 + Math.random() * 0.5,          // twinkle frequency (Hz)
        tw2: 0.03 + Math.random() * 0.09,         // slow second component
        ph: Math.random() * TAU,
        vx: (Math.random() - 0.5) * 1.6,          // drift, px per second
        vy: (Math.random() - 0.5) * 1.0 - 0.4,
        depth: 0.02 + Math.random() * 0.06       // scroll parallax
      });
    }
    // Group by colour so fillStyle changes at most three times per frame.
    stars.sort(function (p, q) { return p.g - q.g; });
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
    else stars.forEach(function (s) { s.x = s.sx = s.x / oldW * W; s.y = s.sy = s.y / oldH * H; });
    draw(performance.now(), 0);
  }

  // ---- ripples -------------------------------------------------------------
  // A ripple's front decelerates like a wave in water; its outline is bent by a few
  // slowly rotating harmonics, and every parameter is randomised, so no two match.
  function addRipple(x, y, strength) {
    var ts = 1.8 + Math.random() * 1.6;
    ripples.push({
      x: x + (Math.random() - 0.5) * 14,
      y: y + (Math.random() - 0.5) * 14,
      t0: performance.now(),
      v0: 70 + Math.random() * 90,                 // initial speed px/s
      ts: ts,                                       // deceleration time constant
      w: 16 + Math.random() * 22,                   // band half-width
      amp: strength * (0.55 + Math.random() * 0.45),
      life: 1.6 + Math.random() * 1.4,              // exponential decay constant (s)
      h: [
        [2 + (Math.random() * 2 | 0), 0.03 + Math.random() * 0.04, Math.random() * TAU, (Math.random() - 0.5) * 0.8],
        [5 + (Math.random() * 3 | 0), 0.01 + Math.random() * 0.02, Math.random() * TAU, (Math.random() - 0.5) * 1.4]
      ]
    });
    if (ripples.length > MAX_RIPPLES) ripples.shift();
    wake();
  }
  function bend(r, th, age) {
    var h0 = r.h[0], h1 = r.h[1];
    return 1 + h0[1] * Math.sin(h0[0] * th + h0[2] + h0[3] * age) + h1[1] * Math.sin(h1[0] * th + h1[2] + h1[3] * age);
  }

  // Pointer: emit by travelled distance with a random spacing and a time floor.
  var lastX = null, lastY = null, travelled = 0, nextGap = 90, lastEmit = 0;
  function onMove(e) {
    if (e.pointerType && e.pointerType !== "mouse" && e.pointerType !== "pen") return;
    var x = e.clientX, y = e.clientY;
    if (lastX !== null) travelled += Math.hypot(x - lastX, y - lastY);
    lastX = x; lastY = y;
    var now = performance.now();
    if (travelled >= nextGap && now - lastEmit > 70) {
      var speed = travelled / Math.max(16, now - lastEmit);   // px per ms
      addRipple(x, y, Math.min(1, 0.45 + speed * 0.25));
      travelled = 0; lastEmit = now;
      nextGap = 70 + Math.random() * 120;
    }
  }
  function onDown(e) {
    if (e.pointerType === "touch") addRipple(e.clientX, e.clientY, 0.5);
  }

  // ---- drawing -------------------------------------------------------------
  var boost = new Float32Array(400), dx = new Float32Array(400), dy = new Float32Array(400);

  function draw(now, dt) {
    if (!colors) readColors();
    var t = now / 1000;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    var sy = reduce ? scrollY0 : (window.scrollY || 0);
    var n = stars.length, i, s;
    if (boost.length < n) { boost = new Float32Array(n); dx = new Float32Array(n); dy = new Float32Array(n); }
    for (i = 0; i < n; i++) { boost[i] = 0; dx[i] = 0; dy[i] = 0; }

    // Ripples: faint wavering rings, and a field that brightens and nudges stars.
    var alive = [];
    for (var k = 0; k < ripples.length; k++) {
      var r = ripples[k];
      var age = (now - r.t0) / 1000;
      var env = r.amp * Math.exp(-age / r.life) * Math.min(1, age * 5);
      if (env < 0.008 && age > 0.3) continue;
      alive.push(r);
      var front = r.v0 * r.ts * (1 - Math.exp(-age / r.ts));
      var wBand = r.w * (1 + age * 0.35);           // the band spreads as it travels

      // Ring: a noisy closed path, stroked twice (wide and faint, then thin) for softness.
      if (front > 2) {
        ctx.beginPath();
        var seg = 48;
        for (var j = 0; j <= seg; j++) {
          var th = j / seg * TAU;
          var rr = front * bend(r, th, age);
          var px = r.x + Math.cos(th) * rr, py = r.y + Math.sin(th) * rr;
          if (j) ctx.lineTo(px, py); else ctx.moveTo(px, py);
        }
        ctx.strokeStyle = colors.accent;
        ctx.globalAlpha = colors.ringAlpha * env * 0.4;
        ctx.lineWidth = wBand * 1.1;
        ctx.stroke();
        ctx.globalAlpha = colors.ringAlpha * env * 0.4;
        ctx.lineWidth = 1 + wBand * 0.12;
        ctx.stroke();
      }

      var reach = front * 1.15 + 3 * wBand;
      var inner = Math.max(0, front * 0.85 - 3 * wBand);
      for (i = 0; i < n; i++) {
        s = stars[i];
        var ox = s.sx - r.x, oy = s.sy - r.y;
        if (ox > reach || ox < -reach || oy > reach || oy < -reach) continue;
        var d = Math.sqrt(ox * ox + oy * oy);
        if (d > reach || d < inner * 0.5) {
          // Inside the ring, only the lingering wake remains.
          if (d < front) boost[i] += env * 0.25 * Math.exp((d - front) / (front * 0.5 + 1));
          continue;
        }
        var q = (d - front * bend(r, Math.atan2(oy, ox), age)) / wBand;
        var bump = Math.exp(-q * q);
        var wake2 = q < 0 ? 0.25 * Math.exp(q * 0.25) : 0;
        boost[i] += env * (bump + wake2);
        if (d > 0.5) {
          var push = env * 4.5 * -q * bump / d;     // derivative of the bump: out then back
          dx[i] += ox * push; dy[i] += oy * push;
        }
      }
    }
    ripples = alive;

    // Stars.
    var base = colors.starAlpha, curG = -1;
    for (i = 0; i < n; i++) {
      s = stars[i];
      if (dt > 0) {
        s.x += s.vx * dt; s.y += s.vy * dt;
        if (s.x < -4) s.x += W + 8; else if (s.x > W + 4) s.x -= W + 8;
        if (s.y < -4) s.y += H + 8; else if (s.y > H + 4) s.y -= H + 8;
      }
      var y = s.y - (sy - scrollY0) * s.depth;
      y = ((y + 4) % (H + 8) + (H + 8)) % (H + 8) - 4;
      s.sx = s.x; s.sy = y;                          // screen position, used next frame by ripples
      var tw = reduce ? 1 : 0.72 + 0.18 * Math.sin(t * s.tw * TAU + s.ph) + 0.10 * Math.sin(t * s.tw2 * TAU + s.ph * 1.7);
      var b = boost[i] > 1.6 ? 1.6 : boost[i];
      var a = base * s.a * tw * (1 + b * 1.6);
      if (a > 0.9) a = 0.9;
      if (a < 0.01) continue;
      if (s.g !== curG) { curG = s.g; ctx.fillStyle = colors.fill[curG]; }
      ctx.globalAlpha = a;
      var rad = s.r * (1 + b * 0.45);
      var x = s.x + dx[i], yy = y + dy[i];
      if (rad < 0.75) ctx.fillRect(x - rad, yy - rad, rad * 2, rad * 2);
      else { ctx.beginPath(); ctx.arc(x, yy, rad, 0, TAU); ctx.fill(); }
    }
    ctx.globalAlpha = 1;
  }

  // ---- scheduling ----------------------------------------------------------
  // ~60 fps while ripples are alive, ~24 fps for the idle twinkle, nothing when hidden.
  function frame(now) {
    rafId = 0;
    if (!running) return;
    var minGap = ripples.length ? 15 : 41;
    if (now - lastDraw >= minGap) {
      var dt = lastDraw ? Math.min(0.1, (now - lastDraw) / 1000) : 0;
      lastDraw = now;
      draw(now, dt);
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
      reduce = e.matches; ripples = [];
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
