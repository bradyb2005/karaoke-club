// The big screen's look per event (events/screen-logic.js): heading texts, text sizes and layout
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as S from '../events/screen-logic.js';

test('blank means today\'s wording, sizes and layout', () => {
  assert.equal(S.screenText({}, 'now'), 'Performance #{n}:');
  assert.equal(S.screenText({ screen: { text: { now: '   ' } } }, 'now'), 'Performance #{n}:');
  assert.equal(S.screenText({}, 'thanks'), 'Thank you for coming!');
  for (const k of ['now', 'next', 'vote', 'dressed', 'soon', 'thanks']) assert.ok(S.TEXTS.some(([x]) => x === k), `${k} is editable`);
  assert.equal(S.screenScale({}, 'head'), 1);
  assert.equal(S.screenLayout({}, 'photo'), 'left');
  assert.equal(S.screenClasses({}), '');
  assert.deepEqual(S.screenVars({}), { '--scr-head': '1', '--scr-name': '1', '--scr-info': '1', '--scr-next': '1', '--scr-winner': '1' });
  assert.equal(S.cleanScreen({ text: { now: 'Performance #{n}:' }, size: { head: '100', name: '' }, layout: { photo: 'left' } }), null, 'nothing changed: nothing saved');
});

test('an event\'s own look: words trimmed, sizes kept within 50-200%, only known layouts', () => {
  const s = S.cleanScreen({ text: { now: '  On   stage ', vote: 'x'.repeat(200), bogus: 'no' }, size: { head: '150', name: '20', info: 'abc', winner: 999.4 },
    layout: { photo: 'right', head: 'left', logo: 'nope', upnext: 'hide' } });
  assert.deepEqual(s.text, { now: 'On stage', vote: 'x'.repeat(S.TEXT_MAX) });
  assert.deepEqual(s.size, { head: 150, name: 50, winner: 200 });
  assert.deepEqual(s.layout, { photo: 'right', head: 'left', upnext: 'hide' });
  const ev = { screen: s };
  assert.equal(S.screenText(ev, 'now'), 'On stage');
  assert.equal(S.screenScale(ev, 'head'), 1.5);
  assert.equal(S.screenVars(ev)['--scr-name'], '0.5');
  assert.equal(S.screenClasses(ev), 'lay-photo-right lay-head-left lay-upnext-hide');
  assert.equal(S.screenScale({ screen: { size: { head: 1000 } } }, 'head'), 2, 'a saved size out of range is kept in range');
  assert.equal(S.screenLayout({ screen: { layout: { logo: '<b>' } } }, 'logo'), 'left');
});

test('sizes out of range are flagged before saving', () => {
  assert.deepEqual(S.screenProblems({ size: { head: '150', name: '' } }), []);
  const p = S.screenProblems({ size: { head: '20', info: 'big' } });
  assert.equal(p.length, 2);
  assert.match(p[0], /Headings should be 50 to 200%/);
});

test('the screen and its styles use the look: every text and size has a place', () => {
  const night = readFileSync(new URL('../events/night.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../events/events.css', import.meta.url), 'utf8');
  for (const [k] of S.TEXTS) assert.ok(night.includes(`T('${k}')`) || (k === 'soon' || k === 'thanks'), `${k} is used on the screen`);
  assert.match(night, /<h1 class="rev-big">\$\{T\(step\)\}<\/h1>/, 'the reveal\'s first and last slides');
  for (const [k] of S.SIZES) if (k !== 'name') assert.match(css, new RegExp(`var\\(--scr-${k}, 1\\)`), `--scr-${k} is used`);
  assert.match(night, /S\.screenScale\(ev, 'name'\)/);
  for (const [k, , opts] of S.LAYOUTS) for (const [v] of opts.slice(1)) assert.ok(css.includes(`.lay-${k}-${v}`), `.lay-${k}-${v} has a style`);
  const rules = readFileSync(new URL('../misc/firestore.rules', import.meta.url), 'utf8');
  assert.match(rules, /'feedbackOpen', 'screen',/);
  assert.match(rules, /d\.get\('screen', \{\}\) is map/);
});

test('welcome countdown: doors, then the show, then starting shortly', () => {
  const ev = { date: '2027-01-14', doors: '17:30', show: '18:00' };
  const doors = new Date('2027-01-14T17:30').getTime(), show = new Date('2027-01-14T18:00').getTime();
  assert.deepEqual(S.showTimes(ev), { show, doors });
  assert.deepEqual(S.countdown(ev, doors - 1000), { label: 'Doors open in', to: doors });
  assert.deepEqual(S.countdown(ev, doors), { label: 'Starts in', to: show });
  assert.deepEqual(S.countdown(ev, show), { label: 'Starting shortly!', to: 0 });
  assert.deepEqual(S.countdown({ ...ev, doors: '' }, doors - 1000), { label: 'Starts in', to: show });
  assert.deepEqual(S.countdown({ ...ev, doors: '19:00' }, doors - 1000), { label: 'Starts in', to: show }); // doors after the show
  assert.equal(S.countdown({ date: '2027-01-14' }, 0), null);
  assert.equal(S.countdown({}, 0), null);
});

test('welcome countdown text', () => {
  const day = 86400000;
  assert.equal(S.untilText(102 * day + 8 * 3600000 + 37 * 60000 + 5000, 0), '102d 8h 37m');
  assert.equal(S.untilText(2 * 3600000 + 5 * 60000 + 9000, 0), '2h 05m 09s');
  assert.equal(S.untilText(249000, 0), '4:09');
  assert.equal(S.untilText(0, 5000), '0:00');
});
