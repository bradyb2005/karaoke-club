// The event player's logic that doesn't need a browser (tested in tests/events.test.js).
// Events live in Firestore clubEvents/{id}; club admins in site/admins { members: { teamId: { email, host } }, hosts: [emails] }.

// ---- The show's slides an event can use (the same ones The Voice UBCO has) ----
export const SLIDE_GROUPS = [
  ['preshow', 'Pre-show', [['welcome', 'Welcome'], ['sponsors', 'Brought to you by'], ['singers', 'The singers'], ['prizes', 'Prize pool'],
    ['judges', 'Featuring judges'], ['thanks', 'Special thanks'], ['scan', 'Voting instructions']]],
  ['intro', 'Show intro', [['intro', 'Welcome'], ['singers', 'Singers'], ['prizes', 'Prize pool'], ['judges', 'Judges'], ['scan', 'Voting instructions']]],
  ['finale', 'Results finale', [['soon', 'Results coming shortly'], ['st', 'Special thanks'], ['top10', 'Top 10'], ['top5', 'Top 5'],
    ['p3', '3rd place'], ['p2', '2nd place'], ['p1', '1st place'], ['thanks', 'Thank you for attending']]],
];
const allSlides = () => Object.fromEntries(SLIDE_GROUPS.map(([g, , list]) => [g, list.map(([id]) => id)]));

// The Karaoke Club's colours (index.html): what a new event starts with
export const BRAND = { primary: '#fe5614', secondary: '#ffc495', accent: '#5e0b12', background: '#2747bf', text: '#fff7ef' };
export const PALETTE_KEYS = [['primary', 'Primary'], ['secondary', 'Secondary'], ['accent', 'Accent'], ['background', 'Background'], ['text', 'Text']];

// Fonts that suit the club (Google Fonts), shown first in the font picker
export const CURATED_FONTS = ['Fredoka', 'Baloo 2', 'Nunito', 'Poppins', 'Montserrat', 'Rubik', 'Bebas Neue', 'Anton', 'Bungee',
  'Righteous', 'Lilita One', 'Luckiest Guy', 'Chewy', 'Shrikhand', 'Monoton', 'Pacifico', 'Lobster', 'Permanent Marker',
  'Abril Fatface', 'Playfair Display'];
export const FONT_FILE = /\.(ttf|otf|woff2?)$/i;
// The CSS for a Google font (text: only the letters a preview needs)
export const googleFontCss = (family, text) => `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, '+')}${text ? `&text=${encodeURIComponent(text)}` : ''}&display=swap`;

export const LIMITS = { name: 80, short: 160, description: 4000, location: 120, mapAddress: 200, rubric: 300, logo: 400000, family: 60 };

export function blankEvent() {
  return {
    name: '', short: '', description: '', location: 'The Well', mapAddress: '', date: '', doors: '', show: '', end: '', rubric: '', logo: '',
    fontHeading: null, fontBody: null, palette: { ...BRAND }, format: 'regular', slides: allSlides(),
    prizes: { performance: false, bestDressed: false }, published: false,
  };
}

const str = (v, max) => String(v ?? '').trim().slice(0, max);
const HEX = /^#[0-9a-f]{6}$/;
export const isHex = (s) => HEX.test(String(s || '').toLowerCase());
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00`));
const isTime = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const cleanFont = (f) => (f && f.family ? { family: str(f.family, LIMITS.family), url: /^https:\/\//.test(f.url || '') ? str(f.url, 500) : '' } : null);

// What gets saved for an event, and what's wrong with it: { data, errors: [text] }
export function cleanEvent(e = {}) {
  const errors = [];
  const d = {
    name: str(e.name, LIMITS.name), short: str(e.short, LIMITS.short), description: String(e.description ?? '').trim().slice(0, LIMITS.description),
    location: str(e.location, LIMITS.location), mapAddress: str(e.mapAddress, LIMITS.mapAddress), date: str(e.date, 10), doors: str(e.doors, 5), show: str(e.show, 5), end: str(e.end, 5),
    rubric: str(e.rubric, LIMITS.rubric), logo: typeof e.logo === 'string' && /^data:image\/(png|jpeg|webp);base64,/.test(e.logo) ? e.logo : '',
    fontHeading: cleanFont(e.fontHeading), fontBody: cleanFont(e.fontBody),
    palette: Object.fromEntries(PALETTE_KEYS.map(([k]) => [k, isHex(e.palette?.[k]) ? e.palette[k].toLowerCase() : BRAND[k]])),
    format: e.format === 'voice' ? 'voice' : 'regular',
    slides: Object.fromEntries(SLIDE_GROUPS.map(([g, , list]) => [g, list.map(([id]) => id).filter((id) => (e.slides?.[g] || []).includes(id))])),
    prizes: { performance: !!e.prizes?.performance, bestDressed: !!e.prizes?.bestDressed },
    published: !!e.published,
  };
  if (!d.name) errors.push('Give the event a name.');
  if (!isDate(d.date)) errors.push('Pick the date.');
  if (!isTime(d.show)) errors.push('Add the show time.');
  for (const [k, label] of [['doors', 'Doors time'], ['end', 'End time']]) if (d[k] && !isTime(d[k])) errors.push(`${label} isn't a time.`);
  if (d.rubric && !/^https:\/\/\S+$/.test(d.rubric)) errors.push('The Rubric link should start with https://');
  if (e.logo && !d.logo) errors.push("The logo isn't an image.");
  if (d.logo.length > LIMITS.logo) errors.push('The logo is too big. Try a smaller image.');
  return { data: d, errors };
}

// ---- Where: Google Maps (no key needed). The map address if there is one, else the location at UBC Okanagan
export function mapQuery(e) {
  if (e.mapAddress?.trim()) return e.mapAddress.trim();
  return e.location?.trim() ? `${e.location.trim()}, UBC Okanagan, Kelowna, BC` : '';
}
export function mapLinks(e) {
  const q = mapQuery(e);
  if (!q) return null;
  return { link: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`, embed: `https://www.google.com/maps?q=${encodeURIComponent(q)}&output=embed` };
}

// ---- When ----
export function fmtTime(t) {
  if (!isTime(t || '')) return '';
  const [h, m] = t.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
export function fmtDate(d, { year = true } = {}) {
  if (!isDate(d || '')) return '';
  return new Date(`${d}T12:00:00`).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}) });
}
// "Sat, Jan 16, 2027 · Doors 7:00 PM · Show 7:30 PM"
export function eventWhen(e) {
  return [fmtDate(e.date), e.doors && `Doors ${fmtTime(e.doors)}`, e.show && `Show ${fmtTime(e.show)}`].filter(Boolean).join(' · ');
}
// Today as YYYY-MM-DD in the viewer's time zone
export const todayStr = (now = new Date()) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
const sortKey = (e) => `${e.date || '9999-99-99'} ${e.show || e.doors || '99:99'}`;
// Upcoming (today on, soonest first) and past (most recent first)
export function splitEvents(list, today = todayStr()) {
  const up = list.filter((e) => (e.date || '9999') >= today).sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  const past = list.filter((e) => (e.date || '9999') < today).sort((a, b) => sortKey(b).localeCompare(sortKey(a)));
  return { upcoming: up, past };
}

// ---- Colours ----
const toHex = (r, g, b) => `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
const fromHex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
export function mix(a, b, t) { const x = fromHex(a), y = fromHex(b); return toHex(...x.map((v, i) => v + (y[i] - v) * t)); }
const lum = (h) => { const c = fromHex(h).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
export const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
// Readable text on a colour: cream on dark, dark blue on light
export const textOn = (bg) => (contrast(bg, '#fff7ef') >= contrast(bg, '#14204f') ? '#fff7ef' : '#14204f');
function hsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  const s = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
  return { s, l };
}
const dist = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
// A palette from a logo's pixels (RGBA bytes, e.g. from a canvas): its most common strong colours
export function paletteFromPixels(px) {
  const bins = new Map();
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 200) continue; // see-through
    const key = (px[i] >> 4) << 8 | (px[i + 1] >> 4) << 4 | (px[i + 2] >> 4);
    const b = bins.get(key) || { n: 0, r: 0, g: 0, b: 0 };
    b.n++; b.r += px[i]; b.g += px[i + 1]; b.b += px[i + 2];
    bins.set(key, b);
  }
  const all = [...bins.values()].map((b) => ({ n: b.n, c: [b.r / b.n, b.g / b.n, b.b / b.n] })).sort((a, b) => b.n - a.n);
  const strong = all.filter((x) => { const { s, l } = hsl(x.c); return s > 0.3 && l > 0.15 && l < 0.88; });
  const picked = [];
  for (const x of strong) if (picked.every((p) => dist(p.c, x.c) > 90)) { picked.push(x); if (picked.length === 3) break; }
  if (!picked.length) return { ...BRAND };
  const [primary, secondary, accent] = [0, 1, 2].map((i) => (picked[i] ? toHex(...picked[i].c) : null));
  const darkest = all.find((x) => hsl(x.c).l < 0.3 && x.n > all[0].n * 0.15);
  const background = darkest ? toHex(...darkest.c) : mix(primary, '#0b1030', 0.78);
  return {
    primary, secondary: secondary || mix(primary, '#ffffff', 0.55), accent: accent || mix(primary, '#000000', 0.45),
    background, text: textOn(background),
  };
}

// ---- Club admins (Our Team members with Host ticked) ----
export const validEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || '').trim());
// The emails that get host access: members with Host ticked and an email, lower case, no repeats
export function adminHosts(members = {}) {
  return [...new Set(Object.values(members).filter((m) => m?.host && validEmail(m.email)).map((m) => m.email.trim().toLowerCase()))].sort();
}
