// The big screen's look per event (phase 4 piece 3): its heading texts, text sizes and layout, set in the event form's
// "Big screen look" panel and used by night.js showScreen. Saved as the event's screen { text, size, layout }, with
// only what differs from the defaults; blank means today's wording and sizes. Pure functions, tests/screen-look.test.js.

// [key, what it's for, the wording when it's left blank]
export const TEXTS = [
  ['now', 'Heading over a singer ({n} is their number)', 'Performance #{n}:'],
  ['next', 'Between songs: who\'s next', 'Next up:'],
  ['vote', 'While the audience votes', 'Vote now on your phone'],
  ['dressed', 'Best dressed voting', 'Vote for best dressed!'],
  ['start', 'Between songs, before anyone has requested', 'Request a song to get the night started!'],
  ['scan', 'Pre-show: scan to request', 'Scan to request & vote'],
  ['prizes', 'Pre-show: the prizes', 'Prize pool:'],
  ['soon', 'Winner reveal: first slide', 'Results coming shortly'],
  ['thanks', 'Winner reveal: last slide', 'Thank you for coming!'],
];
// [key, what it sizes]; each is a percent of today's size
export const SIZES = [
  ['head', 'Headings'],
  ['name', "Singer's name"],
  ['info', 'Song, artist and other text'],
  ['next', 'Up next bar'],
  ['winner', "Winner's name"],
];
export const SIZE_MIN = 50, SIZE_MAX = 200;
// [key, label, [[value, label]…]]; the first value is today's look
export const LAYOUTS = [
  ['photo', "Singer's photo", [['left', 'On the left'], ['right', 'On the right'], ['none', 'Hidden']]],
  ['head', 'Headings', [['center', 'Centred'], ['left', 'Left']]],
  ['logo', 'Corner logo (the QR code takes the other corner)', [['left', 'Top left'], ['right', 'Top right'], ['none', 'Hidden']]],
  ['upnext', 'Next up between songs', [['show', 'Shown'], ['hide', 'Hidden']]],
  ['decor', 'Decorations around the edges', [['none', 'None'], ['winter', 'Winter: snowflakes and music notes']]],
];
export const TEXT_MAX = 80;

// What the form has -> what's saved: texts trimmed (blank or today's wording left out), sizes whole percents within
// limits (100 left out), layouts only a known choice other than the first. null when everything is as it is today.
export function cleanScreen(s = {}) {
  const text = {}, size = {}, layout = {};
  for (const [k, , def] of TEXTS) {
    const t = String(s?.text?.[k] ?? '').replace(/\s+/g, ' ').trim().slice(0, TEXT_MAX);
    if (t && t !== def) text[k] = t;
  }
  for (const [k] of SIZES) {
    const raw = s?.size?.[k];
    if (raw === '' || raw == null) continue;
    const n = Math.round(Number(raw));
    if (Number.isFinite(n) && n !== 100) size[k] = Math.min(SIZE_MAX, Math.max(SIZE_MIN, n));
  }
  for (const [k, , opts] of LAYOUTS) {
    const v = s?.layout?.[k];
    if (opts.some(([o]) => o === v) && v !== opts[0][0]) layout[k] = v;
  }
  const out = {};
  if (Object.keys(text).length) out.text = text;
  if (Object.keys(size).length) out.size = size;
  if (Object.keys(layout).length) out.layout = layout;
  return Object.keys(out).length ? out : null;
}
// What's wrong with a size typed in the form (shown before saving)
export function screenProblems(s = {}) {
  const out = [];
  for (const [k, label] of SIZES) {
    const raw = s?.size?.[k];
    if (raw === '' || raw == null) continue;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < SIZE_MIN || n > SIZE_MAX) out.push(`Big screen look: ${label} should be ${SIZE_MIN} to ${SIZE_MAX}%.`);
  }
  return out;
}

// The words for a spot on the screen (the event's, else today's)
export function screenText(ev, key) {
  const def = TEXTS.find(([k]) => k === key)?.[2] ?? '';
  const t = ev?.screen?.text?.[key];
  return typeof t === 'string' && t.trim() ? t.trim().slice(0, TEXT_MAX) : def;
}
// A size as a multiplier (1 = today's)
export function screenScale(ev, key) {
  const n = Number(ev?.screen?.size?.[key]);
  return Number.isFinite(n) && n > 0 ? Math.min(SIZE_MAX, Math.max(SIZE_MIN, n)) / 100 : 1;
}
export function screenLayout(ev, key) {
  const opts = LAYOUTS.find(([k]) => k === key)?.[2] || [['']];
  const v = ev?.screen?.layout?.[key];
  return opts.some(([o]) => o === v) ? v : opts[0][0];
}
// The CSS variables the screen's styles multiply by (events.css .scr-*, .rev-*)
export const screenVars = (ev) => Object.fromEntries(SIZES.map(([k]) => [`--scr-${k}`, String(screenScale(ev, k))]));
// Classes on the screen for the layout: lay-photo-right, lay-head-center… (today's look adds none)
export const screenClasses = (ev) => LAYOUTS.map(([k, , opts]) => screenLayout(ev, k)).map((v, i) => (v === LAYOUTS[i][2][0][0] ? '' : `lay-${LAYOUTS[i][0]}-${v}`)).filter(Boolean).join(' ');

// ---- The welcome slide's countdown (like The Voice's "Starts in: 102d 8h 37m")
// When the doors open and the show starts, in ms; the event's date and times are local. A doors time not before the
// show is left out (0), and so is anything missing.
export function showTimes(ev) {
  const at = (t) => (ev?.date && /^\d{4}-\d\d-\d\d$/.test(ev.date) && /^\d\d:\d\d$/.test(t || '') ? new Date(`${ev.date}T${t}`).getTime() : 0);
  const show = at(ev?.show), doors = at(ev?.doors);
  return { show, doors: doors && (!show || doors < show) ? doors : 0 };
}
// What the countdown says now: "Doors open in" (to the doors), then "Starts in" (to the show), then "Starting shortly!"
// (to: 0) once the show's time has come. null when the event has no show time.
export function countdown(ev, now) {
  const { show, doors } = showTimes(ev);
  if (!show) return null;
  if (doors && now < doors) return { label: 'Doors open in', to: doors };
  if (now < show) return { label: 'Starts in', to: show };
  return { label: 'Starting shortly!', to: 0 };
}
// "102d 8h 37m", "2h 05m 09s" or "4:09"
export function untilText(to, now) {
  const s = Math.floor(Math.max(0, to - now) / 1000);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const two = (n) => String(n).padStart(2, '0');
  return d ? `${d}d ${h}h ${two(m)}m` : h ? `${h}h ${two(m)}m ${two(sec)}s` : `${m}:${two(sec)}`;
}
