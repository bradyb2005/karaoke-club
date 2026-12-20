// Puts the club site's look (site/theme, assets/theme-logic.js) on the page, and keeps this device's copy of it so the
// next page shows it before it draws (assets/theme.js). header.js calls refreshTheme() on every club page; the editor
// (events/site-look.js) calls applyTheme() as organizers change things, without saving the copy.
import { fb } from './fb.js?v=2';
import { themeVars, fontLinks, barColour, THEME_VARS } from './theme-logic.js?v=1';

export const CACHE_KEY = 'clubTheme';
export function applyTheme(t, { keep = true } = {}) {
  const vars = themeVars(t), fonts = fontLinks(t), root = document.documentElement.style;
  THEME_VARS.forEach((k) => root.removeProperty(k));
  Object.entries(vars).forEach(([k, v]) => root.setProperty(k, v));
  for (const href of fonts) {
    if ([...document.querySelectorAll('link[data-theme-font]')].some((l) => l.href === href)) continue;
    const l = Object.assign(document.createElement('link'), { rel: 'stylesheet', href });
    l.dataset.themeFont = '1';
    document.head.append(l);
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta && !document.body?.classList.contains('themed')) meta.content = barColour(t);
  if (!keep) return;
  try {
    if (Object.keys(vars).length) localStorage.setItem(CACHE_KEY, JSON.stringify({ vars, fonts, bar: barColour(t) }));
    else localStorage.removeItem(CACHE_KEY);
  } catch {}
}
let saved;
// The saved look, read once per page
export const loadTheme = () => (saved ||= fb().then(({ fs, db }) => fs.getDoc(fs.doc(db, 'site', 'theme'))).then((d) => (d.exists() ? d.data() : null)));
export const refreshTheme = () => loadTheme().then((t) => applyTheme(t)).catch(() => {});
export const themeSaved = (t) => { saved = Promise.resolve(t); applyTheme(t); };
