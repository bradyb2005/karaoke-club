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
    testing: !e.published && !!e.testing, // test mode: a draft anyone with the link can use (check in, request songs), any day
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

// ---- Members: club accounts (Firestore members/{uid}), made when someone first checks in ----
export const TERMS_VERSION = '2026-12-17'; // the date on /terms/: bump it when the terms change, and members accept again
export const MEMBER_PHOTO_MAX = 300000;
export const digits = (s) => String(s || '').replace(/\D/g, '');
// A phone number: 10 digits (North American) or 11 starting with 1, or an international number with + and 8-15 digits
export function cleanPhone(s) {
  const raw = String(s || '').trim(), d = digits(raw);
  if (raw.startsWith('+') && !raw.startsWith('+1')) return d.length >= 8 && d.length <= 15 ? `+${d}` : '';
  const n = d.length === 11 && d[0] === '1' ? d.slice(1) : d;
  return n.length === 10 ? `(${n.slice(0, 3)}) ${n.slice(3, 6)}-${n.slice(6)}` : '';
}
export const cleanInstagram = (s) => String(s || '').trim().replace(/^@+/, '').replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/[/?#].*$/, '').toLowerCase().slice(0, 30);
const IG = /^(?!.*\.\.)(?!\.)(?!.*\.$)[a-z0-9._]{1,30}$/;
const validMemberPhoto = (p) => !p || (typeof p === 'string' && p.length <= MEMBER_PHOTO_MAX && (/^data:image\/(jpeg|png|webp);base64,/.test(p) || /^https:\/\/lh\d\.googleusercontent\.com\//.test(p)));
// What gets saved for a member, and what's wrong: { data, errors }
export function cleanMember(m = {}) {
  const errors = [];
  const d = {
    first: str(m.first, 40), last: str(m.last, 40), email: str(m.email, 120).toLowerCase(), phone: cleanPhone(m.phone),
    instagram: cleanInstagram(m.instagram), photo: validMemberPhoto(m.photo) ? (m.photo || '') : '', promo: !!m.promo,
    terms: m.terms ? TERMS_VERSION : '',
  };
  d.nameKey = nameKey(`${d.first} ${d.last}`);
  if (!d.first) errors.push('Add your first name.');
  if (!d.last) errors.push('Add your last name.');
  if (!validEmail(d.email)) errors.push('Your email is missing.');
  if (!d.phone) errors.push('Add your phone number (10 digits).');
  if (d.instagram && !IG.test(d.instagram)) errors.push("That Instagram username doesn't look right.");
  if (m.photo && !d.photo) errors.push("That photo couldn't be used. Try another.");
  if (!d.terms) errors.push('Accept the terms of service to continue.');
  return { data: d, errors };
}
// Someone an organizer adds before they've signed in (invitedMembers/{email}): their details, and what's wrong
export function cleanInvite(m = {}) {
  const { data: d } = cleanMember({ ...m, terms: true });
  const data = { first: d.first, last: d.last, email: d.email, phone: d.phone, instagram: d.instagram, photo: d.photo, nameKey: d.nameKey };
  const errors = [];
  if (!data.first) errors.push('Add their first name.');
  if (!data.last) errors.push('Add their last name.');
  if (!validEmail(data.email)) errors.push('Add the Google email they sign in with.');
  if (!data.phone) errors.push('Add their phone number (10 digits).');
  if (data.instagram && !IG.test(data.instagram)) errors.push("That Instagram username doesn't look right.");
  if (m.photo && !data.photo) errors.push("That photo couldn't be used. Try another.");
  return { data, errors };
}
// All members' order. by: 'active' (last active), 'name' or 'created' (account created; for someone added who hasn't
// signed in yet, when they were added); dir: 'asc' or 'desc'. Rows give { first, last, activeMs, createdMs }.
// Anyone with no date sorts last either way; ties go by name.
export function sortMembers(rows, by = 'active', dir = 'desc') {
  const name = (m) => `${m.first || ''} ${m.last || ''}`.trim().toLowerCase();
  const byName = (a, b) => name(a).localeCompare(name(b));
  const sign = dir === 'asc' ? 1 : -1;
  if (by === 'name') return [...rows].sort((a, b) => sign * byName(a, b));
  const key = by === 'created' ? 'createdMs' : 'activeMs';
  return [...rows].sort((a, b) => {
    const x = a[key] || 0, y = b[key] || 0;
    if (!x !== !y) return x ? -1 : 1;
    return (x === y ? 0 : sign * (x - y)) || byName(a, b);
  });
}
// ---- Deleting a profile (the owner, on a member's page) ----
// In song queues a deleted person becomes "Deleted user" under a stand-in id (deleted-…), so the queue's order and
// the other singers stay as they were and nothing points at their account any more.
export const DELETED_NAME = 'Deleted user';
export const isDeletedId = (id) => String(id || '').startsWith('deleted-');
export function scrubRequest(r, uid, stand) {
  const performers = (r.performers || []).map((p) => (p === uid ? stand : p));
  const names = (r.names || []).map((n, i) => ((r.performers || [])[i] === uid ? DELETED_NAME : n));
  return { performers, names, by: r.by === uid ? stand : r.by };
}
// Google gives a 96 px profile photo ("…=s96-c"): ask for a bigger one, so it's sharp on the check-in desk
export function bigPhoto(url, size = 512) {
  if (!/^https:\/\/lh\d\.googleusercontent\.com\//.test(url || '')) return url || '';
  return /=s\d+(-c)?$/.test(url) ? url.replace(/=s\d+(-c)?$/, `=s${size}-c`) : `${url}=s${size}-c`;
}
// A member is ready to check in once they've given a phone number and accepted the current terms
export const memberComplete = (m) => !!(m && m.first && m.last && m.phone && m.terms === TERMS_VERSION);
// Google's name split into first and last ("Mary Jo Smith" → Mary Jo / Smith)
export function splitName(full) {
  const w = String(full || '').trim().split(/\s+/).filter(Boolean);
  return w.length < 2 ? { first: w[0] || '', last: '' } : { first: w.slice(0, -1).join(' '), last: w[w.length - 1] };
}
export const nameKey = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]+/g, '').replace(/\s+/g, ' ').trim();
// What the check-in screen shows: "Alex B."
export const shortName = (m) => `${m.first || ''}${m.last ? ` ${m.last[0].toUpperCase()}.` : ''}`.trim();
// Check-in search: members whose first name, last name or full name starts with what was typed (at least 2 letters)
export function findMembers(list, typed, max = 12) {
  const q = nameKey(typed);
  if (q.length < 2) return [];
  const score = (m) => {
    const full = m.nameKey || nameKey(`${m.first} ${m.last}`), words = full.split(' ');
    if (full.startsWith(q)) return 0;
    if (words.some((w) => w.startsWith(q))) return 1;
    return full.includes(q) ? 2 : -1;
  };
  return list.map((m) => [score(m), m]).filter(([s]) => s >= 0)
    .sort((a, b) => a[0] - b[0] || String(a[1].first).localeCompare(String(b[1].first)) || String(a[1].last).localeCompare(String(b[1].last)))
    .slice(0, max).map(([, m]) => m);
}

// ---- One-time check-in codes (checkinTokens/{code}): the QR code a new guest scans at the door ----
export const TOKEN_MINUTES = 15;
export function newToken(rand = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  // Keep only bytes below the largest multiple of abc.length, so every letter is equally likely
  const cap = 256 - (256 % abc.length);
  let out = '';
  while (out.length < 22) for (const b of rand(22)) if (b < cap && out.length < 22) out += abc[b % abc.length];
  return out;
}
export const joinUrl = (token, origin = 'https://karaokeclubsuo.ca') => `${origin}/events/?join=${encodeURIComponent(token)}`;
// Why a code can't be used, or '' when it can
export function tokenProblem(t, uid, now = Date.now()) {
  if (!t) return "This code doesn't exist. Ask the check-in desk for a new one.";
  if (t.usedBy && t.usedBy !== uid) return 'This code has already been used. Ask the check-in desk for a new one.';
  const exp = t.expiresAt?.toMillis ? t.expiresAt.toMillis() : Number(t.expiresAt || 0);
  if (!t.usedBy && exp && now > exp) return 'This code has expired. Ask the check-in desk for a new one.';
  return '';
}

// ---- Past records from The Voice UBCO (pastRecords/{email} { records: { key: {...} } }), shown on a member's profile ----
// One record per person for a Voice show: singers with their song and place, everyone else as audience
export function voiceRecords({ event, date, singers = [], results = {}, audience = [] }) {
  const out = {};
  for (const s of singers) {
    const email = String(s.email || '').trim().toLowerCase();
    if (!validEmail(email)) continue;
    const r = results[s.captain || s.pid] || {};
    out[email] = { event, date, role: 'singer', song: str(s.song, 200), artist: str(s.artist, 200), ...(r.place ? { place: Number(r.place) } : {}) };
  }
  for (const a of audience) {
    const email = String(a.email || '').trim().toLowerCase();
    if (validEmail(email) && !out[email]) out[email] = { event, date, role: 'audience' };
  }
  return out;
}
export const ordinal = (n) => `${n}${['th', 'st', 'nd', 'rd'][(n % 100 > 10 && n % 100 < 14) || n % 10 > 3 ? 0 : n % 10]}`;
