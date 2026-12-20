// The club site's look, editable by organizers (/events/#look, events/site-look.js): its colours (the variables at
// the top of assets/club.css), fonts and page background. Saved in Firestore site/theme with only what differs from
// the club's own look, so an empty theme is the Canva look (blue stays the main colour). Every club page applies it
// (assets/theme.js before the page draws, from this device's copy; assets/site-theme.js with the saved one).
// Pure functions, tested in tests/theme.test.js.
import { mix, isHex } from '../events/events-logic.js?v=9';

// [variable, label, what it colours, the club's own value]
export const COLOURS = [
  ['blue', 'Main colour', 'The page background', '#2747bf'],
  ['orange', 'Main buttons', 'Save, Create event and other main buttons', '#fe5614'],
  ['peach', 'Labels', 'Small headings, labels and links', '#ffc495'],
  ['text', 'Text', 'Headings and text', '#ffffff'],
  ['muted', 'Quiet text', 'Notes, hints and the header links', '#dfe5ff'],
  ['maroon', 'Tags', 'Tags like DRAFT and dates', '#640b11'],
  ['pink', 'Tag text', 'The words on tags', '#ffeced'],
  ['launch', 'Light buttons', 'Launch event player and the check-in desk', '#ffc696'],
  ['blue-card', 'Cards', 'Cards and panels (follows the main colour unless set)', '#2f50c9'],
  ['blue-deep', 'Deep shade', 'Menus, messages and text boxes (follows the main colour unless set)', '#1d2f86'],
  ['orange-2', 'Main buttons, hovered', 'Follows the main buttons unless set', '#ff6309'],
  ['cream', 'Highlight', 'Footer links and buttons when hovered', '#fff1e4'],
];
export const MAIN_COLOURS = 8; // the first 8 show up front; the rest are under "More colours"
export const DEFAULT = Object.fromEntries(COLOURS.map(([k, , , v]) => [k, v]));
export const BG_KINDS = [['colour', 'Plain (the main colour)'], ['gradient', 'Gradient'], ['image', 'Picture']];
export const DIM_MAX = 80; // how dark a picture can be made, %
export const FONT_STACK = 'ui-rounded, "SF Pro Rounded", system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
const FONT_NAME = /^[A-Za-z0-9][A-Za-z0-9 ]{0,59}$/;
const IMAGE_URL = /^https:\/\/firebasestorage\.googleapis\.com\/[^\s"'()\\<>]+$/;
// Every CSS variable a theme can set (so taking a theme away clears them all)
export const THEME_VARS = [...COLOURS.map(([k]) => `--${k}`), '--card-bg', '--field', '--field-focus', '--page-color', '--page-bg', '--font', '--font-head'];

const hex = (v) => (isHex(v) ? String(v).toLowerCase() : '');
const cleanFont = (v) => { const f = String(v ?? '').replace(/\s+/g, ' ').trim(); return FONT_NAME.test(f) && f !== 'Poppins' ? f : ''; };

// What's saved: colours that differ from the club's, fonts other than Poppins, a background other than plain. null
// when it's all the club's own look.
export function cleanTheme(t = {}) {
  const colours = {};
  for (const [k] of COLOURS) { const v = hex(t?.colours?.[k]); if (v && v !== DEFAULT[k]) colours[k] = v; }
  const fonts = {};
  for (const k of ['head', 'body']) { const f = cleanFont(t?.fonts?.[k]); if (f) fonts[k] = f; }
  let bg = null;
  const b = t?.bg || {};
  if (b.kind === 'gradient') {
    const angle = Math.round(Number(b.angle));
    bg = { kind: 'gradient', to: hex(b.to) || '#0f1d5c', angle: Number.isFinite(angle) ? ((angle % 360) + 360) % 360 : 180 };
  } else if (b.kind === 'image' && IMAGE_URL.test(String(b.image || ''))) {
    const dim = Math.round(Number(b.dim));
    bg = { kind: 'image', image: b.image, dim: Number.isFinite(dim) ? Math.min(DIM_MAX, Math.max(0, dim)) : 40 };
  }
  const out = {};
  if (Object.keys(colours).length) out.colours = colours;
  if (Object.keys(fonts).length) out.fonts = fonts;
  if (bg) out.bg = bg;
  return Object.keys(out).length ? out : null;
}
// A theme's colours with the club's filling the gaps, and the shades that follow another colour unless set
export function themeColours(t = {}) {
  const set = cleanTheme(t)?.colours || {}, c = { ...DEFAULT, ...set };
  if (set.blue && !set['blue-card']) c['blue-card'] = mix(c.blue, '#ffffff', 0.05);
  if (set.blue && !set['blue-deep']) c['blue-deep'] = mix(c.blue, '#000000', 0.3);
  if (set.orange && !set['orange-2']) c['orange-2'] = mix(c.orange, '#ffffff', 0.08);
  return c;
}
const rgba = (h, a) => { const n = parseInt(h.slice(1), 16); return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`; };
// The CSS variables to set on the page (only what differs from club.css), as { '--blue': '#…', … }
export function themeVars(t) {
  const th = cleanTheme(t);
  if (!th) return {};
  const c = themeColours(th), vars = {};
  for (const [k] of COLOURS) if (c[k] !== DEFAULT[k]) vars[`--${k}`] = c[k];
  if (c['blue-card'] !== DEFAULT['blue-card']) vars['--card-bg'] = `linear-gradient(180deg, ${mix(c['blue-card'], '#ffffff', 0.03)}, ${mix(c['blue-card'], '#000000', 0.02)})`;
  if (c['blue-deep'] !== DEFAULT['blue-deep']) {
    const deep = mix(c['blue-deep'], '#000000', 0.4);
    Object.assign(vars, { '--field': rgba(deep, 0.55), '--field-focus': rgba(deep, 0.75) });
  }
  if (c.blue !== DEFAULT.blue) vars['--page-color'] = c.blue;
  const bg = th.bg;
  if (bg?.kind === 'gradient') vars['--page-bg'] = `linear-gradient(${bg.angle}deg, ${c.blue}, ${bg.to}) fixed`;
  if (bg?.kind === 'image') {
    const shade = `rgba(0, 0, 0, ${bg.dim / 100})`;
    vars['--page-bg'] = `linear-gradient(${shade}, ${shade}) fixed, url("${bg.image}") center / cover no-repeat fixed, ${c.blue}`;
  }
  if (th.fonts?.body) vars['--font'] = `"${th.fonts.body}", ${FONT_STACK}`;
  if (th.fonts?.head) vars['--font-head'] = `"${th.fonts.head}", ${FONT_STACK}`;
  return vars;
}
// The Google Fonts stylesheets a theme needs (the older API, which skips weights a font doesn't have)
export const fontCss = (family) => `https://fonts.googleapis.com/css?family=${encodeURIComponent(family).replace(/%20/g, '+')}:400,500,600,700,800&display=swap`;
export const fontLinks = (t) => [...new Set(Object.values(cleanTheme(t)?.fonts || {}))].map(fontCss);
// The browser bar's colour on phones
export const barColour = (t) => themeColours(t).blue;
