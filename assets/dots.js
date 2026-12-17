// The home page's bokeh dots (index.html has the same script), for the club's other pages. Adds the .doodles box itself.
// Needs assets/dots.css.
// Bokeh dots down both edges: long and short strips in a set pattern (the same every visit), end to end so each edge
// is one continuous trail (they all bob together so no gaps open up)
(function () {
  var box = document.querySelector('.doodles');
  if (!box) { box = document.createElement('div'); box.className = 'doodles'; box.setAttribute('aria-hidden', 'true'); document.body.prepend(box); }
  var LONG = ['bokeh-long', 1014 / 180], SMALL = ['bokeh-small', 382 / 180]; // name, height ÷ width
  // piece, flip across, flip down: repeats down the page; the right edge starts partway through so the two sides differ
  var PATTERN = [[LONG, 1, 1], [SMALL, -1, 1], [SMALL, 1, -1], [LONG, -1, -1], [SMALL, 1, 1], [LONG, 1, -1], [SMALL, -1, -1]];
  // The strips' width, as the CSS sets it (phones are narrower, big screens wider)
  function size() { return matchMedia('(max-width: 680px)').matches ? 34 : matchMedia('(min-width: 1440px)').matches ? 84 : 64; }
  function draw() {
    box.style.height = '0px';
    var h = document.documentElement.scrollHeight;
    box.style.height = h + 'px';
    var w = size(), html = '';
    ['l', 'r'].forEach(function (side, si) {
      var y = si ? -Math.round(w * 1.2) : 0, x = si ? 12 : 4, i = si ? 3 : 0;
      while (y < h) { // all the way to the bottom, whatever the strips' size
        var p = PATTERN[i++ % PATTERN.length];
        html += '<img class="doodle ' + side + '" src="/img/' + p[0][0] + '.png" alt="" style="top:' + y +
          'px; --x:' + x + 'px; --fx:' + p[1] + '; --fy:' + p[2] + '">';
        y += Math.round(w * p[0][1]) - Math.round(w * 6 / 64); // a slight overlap hides the seam
      }
    });
    box.innerHTML = html;
  }
  draw();
  var t;
  window.addEventListener('resize', function () { clearTimeout(t); t = setTimeout(draw, 150); });
  window.addEventListener('load', draw);
  // The page grows after loading (Our Team fills in from the database): carry the dots on to the new bottom
  if ('ResizeObserver' in window) {
    var lastH = 0;
    new ResizeObserver(function () {
      var h = document.body.offsetHeight;
      if (Math.abs(h - lastH) < 2) return;
      lastH = h;
      clearTimeout(t); t = setTimeout(draw, 100);
    }).observe(document.body);
  }
})();
