// The winner's celebration on the big screen (event player, phase 3c piece 3): The Voice UBCO's trophies and confetti,
// copied from the-voice/voice.js so the two pages stay separate. Only DOM drawing here: the reveal's rules are in vote-logic.js.
// The celebration song is The Voice's: /the-voice/sounds/Celebration.mp3.
export const CELEBRATION = '/the-voice/sounds/Celebration.mp3';

// Gold, silver and bronze cups (3rd, 2nd, 1st place slides)
const TROPHY = { 1: ['#fff7cf', '#f7c948', '#b07a12', '#5e3d05'], 2: ['#ffffff', '#d9dde2', '#8f969e', '#4a4f56'], 3: ['#ffe1c7', '#d98d55', '#8a4b22', '#4a2410'] };
export function trophySvg(n) {
  const [hi, mid, lo, dk] = TROPHY[n];
  return `<svg class="fin-trophy" viewBox="0 0 200 250" aria-hidden="true"><defs>
    <linearGradient id="tg${n}" x1="0" x2="1"><stop offset="0" stop-color="${lo}"/><stop offset=".28" stop-color="${hi}"/><stop offset=".5" stop-color="${mid}"/><stop offset=".72" stop-color="${hi}"/><stop offset="1" stop-color="${dk}"/></linearGradient>
    <linearGradient id="tb${n}" x1="0" x2="1"><stop offset="0" stop-color="#1c1312"/><stop offset=".5" stop-color="#4a3530"/><stop offset="1" stop-color="#140d0c"/></linearGradient></defs>
    <path d="M50 40 C8 38 10 112 64 120" fill="none" stroke="url(#tg${n})" stroke-width="11" stroke-linecap="round"/>
    <path d="M150 40 C192 38 190 112 136 120" fill="none" stroke="url(#tg${n})" stroke-width="11" stroke-linecap="round"/>
    <path d="M42 22 H158 V58 C158 112 128 140 100 142 C72 140 42 112 42 58 Z" fill="url(#tg${n})"/>
    <ellipse cx="100" cy="23" rx="58" ry="6" fill="${dk}" opacity=".55"/>
    <path d="M91 140 H109 L113 176 H87 Z" fill="url(#tg${n})"/>
    <rect x="64" y="174" width="72" height="12" rx="3" fill="url(#tg${n})"/>
    <rect x="52" y="186" width="96" height="52" rx="4" fill="url(#tb${n})"/>
    <rect x="76" y="200" width="48" height="22" rx="2" fill="url(#tg${n})"/></svg>`;
}

export function startConfetti(root = document) {
  // The slide holds a marker; the canvas itself sits on <body> so the slide's shake and scene change can't shrink or box it in
  const mark = root.querySelector('.confetti-mark');
  if (!mark || mark._running) return;
  // 1st: non-stop for as long as the slide is up. 2nd: one big burst. 3rd: a smaller one.
  const level = Number(mark.dataset.level) || 1, once = level > 1;
  mark._running = true;
  const c = document.createElement('canvas');
  c.className = 'confetti'; c.setAttribute('aria-hidden', 'true');
  document.body.append(c);
  const ctx = c.getContext('2d');
  const colors = ['#ff2d55', '#ffd60a', '#30d158', '#0a84ff', '#bf5af2', '#ff9f0a', '#64d2ff', '#ffffff', '#f7c948', '#ff375f'];
  const pick = () => colors[Math.floor(Math.random() * colors.length)];
  const R = Math.random;
  let W = 0, H = 0;
  // Drawn at 1 pixel per screen point: confetti doesn't need retina sharpness, and it's 4× less work
  const size = () => { W = c.width = innerWidth; H = c.height = innerHeight; };
  size();
  const P = [];
  const MAX = 1100;
  const piece = (x, y, vx, vy) => P.length < MAX && P.push({ k: 'c', x, y, vx, vy, spin: R() * 6.28, vs: (R() - 0.5) * 16, sway: R() * 6.28,
    w: 7 + R() * 9, h: R() < 0.2 ? 30 + R() * 26 : 11 + R() * 10, color: pick(), age: 0, life: 9 });
  const cannon = (side, n = 140) => {
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (side ? -1 : 1) * (0.12 + R() * 0.55), sp = H * (1.25 + R() * 1.05);
      piece(side ? W * 1.01 : -W * 0.01, H * 1.02, Math.cos(a) * sp, Math.sin(a) * sp);
    }
  };
  const firework = () => {
    const x = W * (0.12 + R() * 0.76), y = H * (0.1 + R() * 0.38), col = pick(), n = 60 + Math.floor(R() * 30);
    for (let i = 0; i < n && P.length < MAX; i++) {
      const a = (i / n) * 6.283 + R() * 0.08, sp = H * (0.28 + R() * 0.42);
      P.push({ k: 's', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, color: R() < 0.2 ? '#ffffff' : col, age: 0, life: 1.1 + R() * 0.7 });
    }
    P.push({ k: 'r', x, y, color: col, age: 0, life: 0.55 });
  };
  const streamer = () => P.length < MAX && P.push({ k: 't', x: W * R(), y: -H * 0.08, vx: 0, vy: H * (0.22 + R() * 0.22), color: pick(), wob: R() * 6.28,
    len: H * (0.1 + R() * 0.1), age: 0, life: 9 });
  const rain = (n) => { for (let i = 0; i < n; i++) piece(W * R(), -H * (0.02 + R() * 0.5), (R() - 0.5) * H * 0.1, H * (0.05 + R() * 0.15)); };
  // The opening blast
  const blast = level === 1 ? 200 : level === 2 ? 130 : 70;
  cannon(0, blast); cannon(1, blast); if (level === 1) rain(160);
  for (let i = 0; i < (level === 1 ? 4 : level === 2 ? 2 : 0); i++) setTimeout(() => c.isConnected && firework(), 150 + i * 220);
  for (let i = 0; i < (level === 1 ? 10 : level === 2 ? 6 : 3); i++) streamer();
  let last = performance.now(), tCannon = 1.2, tFire = 0.9, tStream = 0.5, side = 0;
  const frame = (now) => {
    // 1st place's runs while its slide is up; a 2nd/3rd burst plays out to the end even if the slide redraws
    if (!mark.isConnected || (once && !P.length)) { c.remove(); return; } // gone when the slide changes, so 2nd's burst doesn't fall on 1st's "?"
    if (innerWidth !== W || innerHeight !== H) size();
    const dt = Math.min(50, now - last) / 1000; last = now;
    // Keep it going (1st place only)
    if (!once && (tCannon -= dt) <= 0) { cannon(side ^= 1, 90); tCannon = 1.1 + R() * 0.6; }
    if (!once && (tFire -= dt) <= 0) { firework(); if (R() < 0.3) firework(); tFire = 0.55 + R() * 0.5; }
    if (!once && (tStream -= dt) <= 0) { streamer(); tStream = 0.35; }
    if (!once && P.length < 500) rain(10);
    ctx.clearRect(0, 0, W, H);
    const s = H / 900, g = H * 1.15;
    for (let i = P.length - 1; i >= 0; i--) {
      const p = P[i];
      p.age += dt;
      if (p.k === 'c') {
        p.vy += g * dt; const drag = Math.pow(0.12, dt); p.vx *= drag; p.vy = Math.min(p.vy * drag + g * 0.02 * dt, H * 0.32);
        p.sway += dt * 3; p.spin += p.vs * dt;
        p.x += (p.vx + Math.sin(p.sway) * H * 0.04) * dt; p.y += p.vy * dt;
        if (p.y > H * 1.08 || p.age > 14) { P.splice(i, 1); continue; }
        const co = Math.cos(p.spin), si = Math.sin(p.spin), fl = Math.cos(p.spin * 1.3);
        ctx.setTransform(co * fl, si * fl, -si, co, p.x, p.y);
        ctx.fillStyle = p.color; ctx.fillRect(-p.w * s / 2, -p.h * s / 2, p.w * s, p.h * s);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
      } else if (p.k === 't') {
        p.wob += dt * 4; p.y += p.vy * dt; p.x += Math.sin(p.wob) * H * 0.03 * dt;
        if (p.y - p.len > H) { P.splice(i, 1); continue; }
        ctx.strokeStyle = p.color; ctx.lineWidth = 5 * s; ctx.lineCap = 'round'; ctx.beginPath();
        for (let q = 0; q <= 12; q++) { const yy = p.y - (q / 12) * p.len; const xx = p.x + Math.sin(p.wob + q * 0.9) * 14 * s; q ? ctx.lineTo(xx, yy) : ctx.moveTo(xx, yy); }
        ctx.stroke();
      } else {
        if (p.age > p.life) { P.splice(i, 1); continue; }
        const f = 1 - p.age / p.life;
        ctx.globalCompositeOperation = 'lighter';
        if (p.k === 's') {
          const drag = Math.pow(0.25, dt); p.vx *= drag; p.vy = p.vy * drag + H * 0.45 * dt;
          p.x += p.vx * dt; p.y += p.vy * dt;
          ctx.globalAlpha = f; ctx.fillStyle = p.color; ctx.beginPath(); ctx.arc(p.x, p.y, (2 + 2.5 * f) * s, 0, 6.283); ctx.fill();
        } else { // the flash ring of a firework
          ctx.globalAlpha = f * 0.8; ctx.strokeStyle = p.color; ctx.lineWidth = 6 * s * f;
          ctx.beginPath(); ctx.arc(p.x, p.y, H * 0.2 * (1 - f * f), 0, 6.283); ctx.stroke();
        }
        ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      }
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
