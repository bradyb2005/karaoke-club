// Every file the pages load exists, and the cache-busting versions are set. Run all tests with:  node --test 'tests/*.test.js'
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const repo = new URL('../', import.meta.url);

test('the-voice: scripts, styles and imports exist', () => {
  const dir = new URL('the-voice/', repo);
  const html = readFileSync(new URL('index.html', dir), 'utf8');
  const js = readFileSync(new URL('voice.js', dir), 'utf8');
  const versioned = [...html.matchAll(/(?:src|href)="([^"#:]+\.(?:js|css))\?v=\d+"/g)].map((m) => m[1]);
  const allAssets = [...html.matchAll(/(?:src|href)="([^"#:?]+\.(?:js|css))(?:\?[^"]*)?"/g)].map((m) => m[1]);
  const imports = [...js.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1].replace(/\?.*$/, ''));
  assert.ok(versioned.includes('voice.js'), "voice.js isn't loaded with a ?v= version");
  // A path starting with / is from the site root (this repo's folder)
  for (const r of [...allAssets, ...imports]) assert.ok(existsSync(r.startsWith('/') ? new URL(r.slice(1), repo) : new URL(r, dir)), `the-voice/${r} is missing`);
});

for (const page of ['index.html', 'privacy/index.html', 'terms/index.html', 'contact/index.html']) {
  test(`${page}: local scripts, styles and images exist`, () => {
    const html = readFileSync(new URL(page, repo), 'utf8');
    const base = new URL(page, repo);
    for (const m of html.matchAll(/(?:src|href)="([^"#:?'+ ]+\.(?:js|css|png|webp|svg|jpg))(?:\?[^"]*)?"/g)) {
      // A path starting with / is from the site root, which is this repo's folder (karaokeclubsuo.ca serves it as-is)
      const file = m[1].startsWith('/') ? new URL(m[1].slice(1), repo) : new URL(m[1], base);
      assert.ok(existsSync(file), `${page} references missing ${m[1]}`);
    }
  });
}

test("the home page's background bokeh dots and header logo all exist", () => {
  const html = readFileSync(new URL('index.html', repo), 'utf8');
  const list = [...html.matchAll(/\['(bokeh-[^']+)'/g)].map((m) => m[1]);
  assert.ok(list.length >= 2);
  assert.ok(existsSync(new URL('img/kc-line.png', repo)), 'img/kc-line.png is missing');
  for (const n of list) assert.ok(existsSync(new URL(`img/${n}.png`, repo)), `img/${n}.png is missing`);
});

test('every club page has the exact same header, and The Voice keeps its own', () => {
  const header = (page) => {
    const html = readFileSync(new URL(page, repo), 'utf8');
    const m = html.match(/<header class="site-head">[\s\S]*?<\/header>\n<script type="module" src="\/assets\/header\.js\?v=\d+"><\/script>/);
    assert.ok(m, `${page} has no club header`);
    return m[0];
  };
  const pages = ['index.html', 'events/index.html', 'profile/index.html', 'privacy/index.html', 'terms/index.html', 'contact/index.html'];
  const home = header(pages[0]);
  for (const p of pages.slice(1)) assert.equal(header(p), home, `${p}'s header differs from the home page's`);
  for (const id of ['meSlot', 'navLinks', 'navBurger']) assert.ok(home.includes(`id="${id}"`), `the header is missing #${id}`);
  assert.ok(!readFileSync(new URL('the-voice/index.html', repo), 'utf8').includes('site-head'));
});

test('the shared stylesheets have balanced braces (a stray rule breaks everything after it)', () => {
  for (const f of ['assets/club.css', 'assets/layout.css', 'assets/dots.css', 'events/events.css']) {
    const css = readFileSync(new URL(f, repo), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    let depth = 0;
    for (const ch of css) {
      if (ch === '{') depth++;
      if (ch === '}') depth--;
      assert.ok(depth >= 0, `${f} closes a brace it never opened`);
    }
    assert.equal(depth, 0, `${f} leaves a brace open`);
    // A declaration sitting outside any rule (like "  .x { }" lines after a block closed early) shows as top-level "prop: value;"
    let top = '', d = 0;
    for (const ch of css) { if (ch === '{') d++; else if (ch === '}') d--; else if (d === 0) top += ch; }
    assert.ok(!/^\s*[a-z-]+\s*:[^;{}]*;/m.test(top.replace(/@[^;{]+;/g, '')), `${f} has a declaration outside any rule`);
  }
});
