// Back to top: a round ↑ button at the bottom right of every page, shown once you start scrolling. It takes the colour
// of the part of the page behind it: the nearest --page-color (club blue on the club's pages, The Voice's red in The
// Voice's part of the privacy policy and on The Voice's page, an event's own colour on a themed event page).
// Plain script with its own styles, so any page can load it: <script src="/assets/totop.js?v=1" defer></script>
(function () {
  if (document.getElementById('toTop')) return;
  var css = document.createElement('style');
  css.textContent = '#toTop{position:fixed;right:calc(20px + env(safe-area-inset-right));bottom:calc(20px + env(safe-area-inset-bottom));z-index:60;' +
    'width:50px;height:50px;border-radius:50%;padding:0;cursor:pointer;display:grid;place-items:center;' +
    'background:var(--to-top-bg,#2747bf);color:var(--to-top-fg,#fff);border:2px solid color-mix(in srgb,var(--to-top-fg,#fff) 55%,transparent);' +
    'box-shadow:0 8px 24px rgba(0,0,0,.35);opacity:0;transform:translateY(12px) scale(.9);pointer-events:none;' +
    'transition:opacity .2s,transform .2s,background-color .35s,color .35s,border-color .35s}' +
    '#toTop.on{opacity:1;transform:none;pointer-events:auto}#toTop:hover{transform:translateY(-2px)}' +
    '#toTop:focus-visible{outline:3px solid #ffc495;outline-offset:3px}' +
    '#toTop svg{width:24px;height:24px;fill:none;stroke:currentColor;stroke-width:2.6;stroke-linecap:round;stroke-linejoin:round}' +
    '@media (max-width:680px){#toTop{width:44px;height:44px;right:calc(14px + env(safe-area-inset-right));bottom:calc(14px + env(safe-area-inset-bottom))}}' +
    '@media (prefers-reduced-motion:reduce){#toTop{transition:opacity .2s}#toTop,#toTop:hover{transform:none}}' +
    'body.screen-mode #toTop,body.desk-mode #toTop{display:none}';
  document.head.appendChild(css);
  var btn = document.createElement('button');
  btn.id = 'toTop';
  btn.type = 'button';
  btn.setAttribute('aria-label', 'Back to top');
  btn.title = 'Back to top';
  btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>';
  document.body.appendChild(btn);

  var fallback = /\/the-voice\//.test(location.pathname) ? '#b0001f' : '#2747bf';
  // Light colours get a dark arrow
  function light(c) {
    var m = String(c).match(/[\d.]+/g);
    if (!m || m.length < 3) return false;
    return (0.299 * m[0] + 0.587 * m[1] + 0.114 * m[2]) > 170;
  }
  function paint() {
    var r = btn.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    var under = document.elementsFromPoint(x, y).filter(function (el) { return el !== btn && !btn.contains(el); })[0] || document.body;
    var c = getComputedStyle(under).getPropertyValue('--page-color').trim() || fallback;
    btn.style.setProperty('--to-top-bg', c);
    var resolved = getComputedStyle(btn).backgroundColor;
    btn.style.setProperty('--to-top-fg', light(resolved) ? '#1d2f86' : '#fff');
  }
  var queued = false;
  function update() {
    queued = false;
    btn.classList.toggle('on', window.scrollY > 80);
    if (window.scrollY > 80) paint();
  }
  window.addEventListener('scroll', function () { if (!queued) { queued = true; requestAnimationFrame(update); } }, { passive: true });
  window.addEventListener('resize', update);
  btn.addEventListener('click', function () {
    var smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'auto' });
  });
  update();
})();
