// The rule for event pages and the big screen: text over the background has a soft shadow behind it (events/events.css)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../events/events.css', import.meta.url), 'utf8');

test('all big screen text gets the readable shadow, and headings with their own shadow keep it too', () => {
  assert.match(css, /\.scr-stage \{[^}]*text-shadow: var\(--ev-legible\)/);
  const own = [...css.matchAll(/text-shadow: ([^;}]+)/g)].map((m) => m[1].trim()).filter((v) => v !== 'none');
  assert.ok(own.length > 5);
  for (const v of own) assert.ok(v.includes('var(--ev-legible)'), `this text-shadow would replace the readable one: ${v}`);
});
