// Small progressive enhancements: theme toggle, e-mail assembly, project filters, lazy autoplay.
(function () {
  var root = document.documentElement;
  var darkQuery = matchMedia("(prefers-color-scheme: dark)");

  function isDark() {
    return root.dataset.theme === "dark" || (root.dataset.theme !== "light" && darkQuery.matches);
  }

  var themeBtn = document.querySelector("[data-theme-toggle]");
  function syncThemeButton() { if (themeBtn) themeBtn.setAttribute("aria-pressed", isDark() ? "true" : "false"); }
  if (themeBtn) {
    syncThemeButton();
    themeBtn.addEventListener("click", function () {
      root.dataset.theme = isDark() ? "light" : "dark";
      try { localStorage.setItem("theme", root.dataset.theme); } catch (e) {}
      syncThemeButton();
    });
    if (darkQuery.addEventListener) darkQuery.addEventListener("change", syncThemeButton);
  }

  // The address is assembled at runtime so it never appears in the HTML source.
  document.querySelectorAll("[data-mail]").forEach(function (a) {
    a.href = "mailto:" + a.dataset.u + "@" + a.dataset.d;
  });

  var chips = document.querySelectorAll("[data-filter]");
  function applyFilter(f) {
    var found = false;
    chips.forEach(function (x) {
      var on = x.dataset.filter === f;
      found = found || on;
      x.classList.toggle("on", on);
      x.setAttribute("aria-pressed", on ? "true" : "false");
    });
    if (!found) return applyFilter("all");
    document.querySelectorAll("[data-group-block]").forEach(function (b) {
      b.hidden = !(f === "all" || b.dataset.groupBlock === f);
    });
  }
  chips.forEach(function (c) {
    c.addEventListener("click", function () {
      var f = c.dataset.filter;
      applyFilter(f);
      try { history.replaceState(null, "", f === "all" ? location.pathname : "#" + f); } catch (e) {}
    });
  });
  if (chips.length && location.hash) applyFilter(location.hash.slice(1));

  // Videos load nothing until they scroll into view, play while visible, pause when not.
  var reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  var vids = document.querySelectorAll("video[data-autoplay]");
  if (!reduce && "IntersectionObserver" in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        var v = e.target;
        if (e.isIntersecting) { if (v.preload !== "auto") v.preload = "auto"; var p = v.play(); if (p) p.catch(function () {}); }
        else if (!v.paused) v.pause();
      });
    }, { threshold: 0.35 });
    vids.forEach(function (v) { io.observe(v); });
  }
})();
