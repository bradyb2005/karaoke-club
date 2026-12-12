// "Move and scale" for a round photo, the same as The Voice's (the-voice/voice.js cropImage): drag to move, zoom with
// the slider, scroll wheel or a pinch, then save the framed square. Resolves to a JPEG data URL (at most `maxLen`
// characters), or null if cancelled. Rejects if the image can't be opened.
export function cropImage(file, { title = 'Photo', size = 480, maxLen = 300000 } = {}) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('unreadable')); };
    img.onload = () => {
      const iw = img.naturalWidth, ih = img.naturalHeight;
      const wrap = document.createElement('div');
      wrap.className = 'crop-modal';
      wrap.innerHTML = `<div class="crop-box" role="dialog" aria-modal="true" aria-label="Move and scale">
        <h3>Move and scale <span class="crop-sub"></span></h3>
        <div class="crop-frame"><img alt="" draggable="false"><span class="crop-guide"></span></div>
        <label class="crop-zoom"><span aria-hidden="true">−</span><input type="range" min="0" max="1000" value="0" aria-label="Zoom"><span aria-hidden="true">+</span></label>
        <p class="crop-hint">Drag to move. Zoom with the slider, the scroll wheel or two fingers.</p>
        <div class="crop-actions"><button class="btn sm" type="button" data-crop="cancel">Cancel</button><button class="btn sm primary" type="button" data-crop="save">Save</button></div>
      </div>`;
      wrap.querySelector('.crop-sub').textContent = title;
      document.body.append(wrap);
      const frame = wrap.querySelector('.crop-frame'), pic = frame.querySelector('img'), range = wrap.querySelector('input[type=range]');
      pic.src = url;
      pic.style.width = `${iw}px`; pic.style.height = `${ih}px`;
      let W = 0, H = 0, sMin = 1, sMax = 1, s = 1, x = 0, y = 0;
      const clamp = () => {
        const w = iw * s, h = ih * s;
        x = Math.min(Math.max(x, Math.min(0, W - w)), Math.max(0, W - w));
        y = Math.min(Math.max(y, Math.min(0, H - h)), Math.max(0, H - h));
      };
      const draw = () => { clamp(); pic.style.transform = `translate(${x}px, ${y}px) scale(${s})`; range.value = Math.round(Math.log(s / sMin) / Math.log(sMax / sMin) * 1000) || 0; };
      // zoom to a new scale, keeping the point (cx, cy) in the frame still
      const zoomTo = (ns, cx = W / 2, cy = H / 2) => { ns = Math.min(sMax, Math.max(sMin, ns)); x = cx - (cx - x) * (ns / s); y = cy - (cy - y) * (ns / s); s = ns; draw(); };
      const layout = () => {
        const old = W;
        W = frame.clientWidth; H = frame.clientHeight;
        const cover = Math.max(W / iw, H / ih);
        sMin = cover;
        sMax = Math.max(cover * 5, sMin * 1.01);
        if (!old) { s = cover; x = (W - iw * s) / 2; y = (H - ih * s) / 2; } else { const k = W / old; s *= k; x *= k; y *= k; }
        draw();
      };
      layout();
      addEventListener('resize', layout);
      range.addEventListener('input', () => zoomTo(sMin * (sMax / sMin) ** (range.value / 1000)));
      frame.addEventListener('wheel', (e) => { e.preventDefault(); const r = frame.getBoundingClientRect(); zoomTo(s * Math.exp(-e.deltaY / 400), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
      const pts = new Map();
      let last = null;
      frame.addEventListener('pointerdown', (e) => { frame.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); last = null; });
      frame.addEventListener('pointermove', (e) => {
        if (!pts.has(e.pointerId)) return;
        pts.set(e.pointerId, [e.clientX, e.clientY]);
        const r = frame.getBoundingClientRect(), p = [...pts.values()];
        const cx = p.reduce((a, q) => a + q[0], 0) / p.length - r.left, cy = p.reduce((a, q) => a + q[1], 0) / p.length - r.top;
        const dist = p.length > 1 ? Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]) : 0;
        if (last && last.n === p.length) {
          x += cx - last.cx; y += cy - last.cy;
          if (dist && last.dist) zoomTo(s * dist / last.dist, cx, cy); else draw();
        }
        last = { cx, cy, dist, n: p.length };
      });
      const up = (e) => { pts.delete(e.pointerId); last = null; };
      frame.addEventListener('pointerup', up);
      frame.addEventListener('pointercancel', up);
      const done = (result) => { removeEventListener('resize', layout); removeEventListener('keydown', keys); wrap.remove(); URL.revokeObjectURL(url); resolve(result); };
      const save = () => {
        const c = document.createElement('canvas');
        c.width = c.height = size;
        const ctx = c.getContext('2d'), k = size / W;
        ctx.imageSmoothingQuality = 'high';
        ctx.fillStyle = '#2f50c9';
        ctx.fillRect(0, 0, size, size);
        ctx.drawImage(img, x * k, y * k, iw * s * k, ih * s * k);
        let q = 0.88, data = c.toDataURL('image/jpeg', q);
        while (data.length > maxLen && q > 0.4) { q -= 0.1; data = c.toDataURL('image/jpeg', q); }
        done(data);
      };
      const keys = (e) => { if (e.key === 'Escape') done(null); else if (e.key === 'Enter') save(); };
      addEventListener('keydown', keys);
      // A drag that ends outside the box mustn't count as a click on the backdrop
      let downOnBackdrop = false;
      wrap.addEventListener('pointerdown', (e) => { downOnBackdrop = e.target === wrap; });
      wrap.addEventListener('click', (e) => {
        const b = e.target.closest('[data-crop]');
        if (b) b.dataset.crop === 'save' ? save() : done(null);
        else if (e.target === wrap && downOnBackdrop) done(null);
      });
      wrap.querySelector('[data-crop=save]').focus();
    };
    img.src = url;
  });
}
