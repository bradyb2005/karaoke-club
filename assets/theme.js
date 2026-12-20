// The club site's look as this device last saw it (assets/site-theme.js keeps the copy), put on the page before it
// draws so it doesn't flash the club's default colours first. Load it right after club.css, without defer.
(function () {
  try {
    var t = JSON.parse(localStorage.getItem('clubTheme') || 'null');
    if (!t || !t.vars) return;
    var root = document.documentElement.style;
    for (var k in t.vars) if (/^--[a-z0-9-]+$/.test(k)) root.setProperty(k, String(t.vars[k]));
    (t.fonts || []).forEach(function (href) {
      if (!/^https:\/\/fonts\.googleapis\.com\//.test(href)) return;
      var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; l.setAttribute('data-theme-font', '1');
      document.head.appendChild(l);
    });
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta && /^#[0-9a-f]{6}$/i.test(t.bar || '')) meta.content = t.bar;
  } catch (e) {}
})();
