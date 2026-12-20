// The club site's look, editable by organizers (assets/theme-logic.js), and every club page putting it on
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as T from '../assets/theme-logic.js';

const repo = new URL('../', import.meta.url);
const read = (f) => readFileSync(new URL(f, repo), 'utf8');

test('the defaults are the club\'s own look, as in club.css', () => {
  const css = read('assets/club.css');
  for (const [k, , , v] of T.COLOURS) assert.match(css, new RegExp(`--${k}: ${v};`), `--${k} is ${v} in club.css`);
  assert.equal(T.DEFAULT.blue, '#2747bf', 'blue stays the main colour');
  assert.equal(T.cleanTheme({}), null);
  assert.equal(T.cleanTheme({ colours: { blue: '#2747BF', orange: 'red' }, fonts: { head: 'Poppins' }, bg: { kind: 'colour' } }), null, 'the club\'s values save nothing');
  assert.deepEqual(T.themeVars(null), {});
  assert.deepEqual(T.fontLinks({}), []);
  assert.equal(T.barColour({}), '#2747bf');
});

test('changed colours, and the shades that follow them', () => {
  const t = { colours: { blue: '#000000', orange: '#00ff00' } };
  assert.deepEqual(T.cleanTheme(t), { colours: { blue: '#000000', orange: '#00ff00' } });
  const c = T.themeColours(t);
  assert.equal(c['blue-deep'], '#000000');
  assert.equal(c['blue-card'], '#0d0d0d', 'cards follow the main colour');
  assert.notEqual(c['orange-2'], T.DEFAULT['orange-2']);
  const v = T.themeVars(t);
  assert.equal(v['--blue'], '#000000');
  assert.equal(v['--page-color'], '#000000');
  assert.match(v['--card-bg'], /^linear-gradient\(180deg, #[0-9a-f]{6}, #[0-9a-f]{6}\)$/);
  assert.match(v['--field'], /^rgba\(0, 0, 0, 0.55\)$/);
  assert.equal(v['--peach'], undefined, 'only what changed');
  const set = T.themeColours({ colours: { blue: '#000000', 'blue-card': '#123456' } });
  assert.equal(set['blue-card'], '#123456', 'a shade set by hand stays');
  assert.equal(T.barColour(t), '#000000');
});

test('fonts: Google font names only; links ask for the weights the site uses', () => {
  assert.deepEqual(T.cleanTheme({ fonts: { head: '  Bebas   Neue ', body: 'x"; } body { color: red' } }), { fonts: { head: 'Bebas Neue' } });
  const v = T.themeVars({ fonts: { head: 'Bebas Neue', body: 'Nunito' } });
  assert.match(v['--font-head'], /^"Bebas Neue", ui-rounded/);
  assert.match(v['--font'], /^"Nunito", /);
  assert.deepEqual(T.fontLinks({ fonts: { head: 'Nunito', body: 'Nunito' } }), ['https://fonts.googleapis.com/css?family=Nunito:400,500,600,700,800&display=swap']);
});

test('backgrounds: a gradient from the main colour, or a darkened picture from the club\'s Storage', () => {
  const g = T.cleanTheme({ bg: { kind: 'gradient', to: '#FF0000', angle: '-90' } });
  assert.deepEqual(g.bg, { kind: 'gradient', to: '#ff0000', angle: 270 });
  assert.equal(T.themeVars(g)['--page-bg'], 'linear-gradient(270deg, #2747bf, #ff0000) fixed');
  const url = 'https://firebasestorage.googleapis.com/v0/b/x/o/site%2Fbackground%2Fa.jpg?alt=media&token=1';
  const i = T.cleanTheme({ bg: { kind: 'image', image: url, dim: 300 } });
  assert.equal(i.bg.dim, T.DIM_MAX);
  assert.equal(T.themeVars(i)['--page-bg'], `linear-gradient(rgba(0, 0, 0, 0.8), rgba(0, 0, 0, 0.8)) fixed, url("${url}") center / cover no-repeat fixed, #2747bf`);
  for (const bad of ['https://evil.example/a.jpg', `${url}") , url("x`, 'javascript:alert(1)']) assert.equal(T.cleanTheme({ bg: { kind: 'image', image: bad } }), null, bad);
});

test('every club page puts the look on: theme.js right after club.css, header.js refreshes it, club.css uses the variables', () => {
  for (const p of ['index.html', 'contact/index.html', 'events/index.html', 'privacy/index.html', 'profile/index.html', 'terms/index.html']) {
    assert.match(read(p), /<link rel="stylesheet" href="\/assets\/club\.css\?v=\d+">\n<script src="\/assets\/theme\.js\?v=\d+"><\/script>/, p);
  }
  assert.ok(!read('the-voice/index.html').includes('theme.js'), 'The Voice keeps its own look');
  assert.match(read('assets/header.js'), /import \{ refreshTheme \} from '\.\/site-theme\.js\?v=\d+';\n\nrefreshTheme\(\);/);
  const css = read('assets/club.css');
  assert.match(css, /background: var\(--page-bg, var\(--blue\)\)/);
  assert.match(css, /h1, h2, h3 \{ font-family: var\(--font-head, var\(--font\)\)/);
  assert.match(css, /background: var\(--card-bg\)/);
  assert.match(css, /background: var\(--field\)/);
  for (const f of ['assets/club.css', 'events/events.css', 'index.html']) assert.ok(!read(f).includes('#3356d2, #2d4dc6);') || f === 'assets/club.css', `${f} uses --card-bg`);
  // theme.js only sets CSS variables and Google Fonts links from this device's copy
  const js = read('assets/theme.js');
  assert.match(js, /\/\^--\[a-z0-9-\]\+\$\/\.test\(k\)/);
  assert.match(js, /fonts\\\.googleapis\\\.com/);
  for (const k of Object.keys(T.themeVars({ colours: { blue: '#000000', orange: '#00ff00' }, fonts: { head: 'A', body: 'B' }, bg: { kind: 'gradient' } })))
    assert.ok(T.THEME_VARS.includes(k), `${k} is cleared when the look goes back`);
});

test('Firestore and Storage rules: everyone reads the look; organizers change it', () => {
  const rules = read('misc/firestore.rules'), b = rules.slice(rules.indexOf('match /site/theme'), rules.indexOf('\n    }', rules.indexOf('match /site/theme')));
  assert.match(b, /allow read: if true;/);
  assert.match(b, /allow delete: if isClubOrganizer\(\);/);
  assert.match(b, /allow create, update: if isClubOrganizer\(\)\n\s+&& request\.resource\.data\.keys\(\)\.hasOnly\(\['colours', 'fonts', 'bg', 'updatedAt', 'updatedBy'\]\)/);
  const st = read('misc/storage.rules'), s = st.slice(st.indexOf('match /site/background/{file}'), st.indexOf('\n    }', st.indexOf('match /site/background/{file}')));
  assert.match(s, /allow create, update: if isClubOrganizer\(\) && request\.resource\.size < 5 \* 1024 \* 1024 && request\.resource\.contentType\.matches\('image\/\.\*'\);/);
});
