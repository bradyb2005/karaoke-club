// The event player: saving an event, dates and the events list, colours from a logo, club admins, and the rules
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as L from '../events/events-logic.js';

const RULES = readFileSync(new URL('../misc/firestore.rules', import.meta.url), 'utf8');
const STORAGE = readFileSync(new URL('../misc/storage.rules', import.meta.url), 'utf8');

test('a new event starts with the club colours and every slide ticked', () => {
  const e = L.blankEvent();
  assert.deepEqual(e.palette, L.BRAND);
  assert.equal(e.slides.preshow.length, 7);
  assert.equal(e.slides.intro.length, 5);
  assert.equal(e.slides.finale.length, 8);
  assert.equal(e.published, false);
});

test('cleanEvent says what is missing and keeps only known values', () => {
  assert.deepEqual(L.cleanEvent({}).errors, ['Give the event a name.', 'Pick the date.', 'Add the show time.']);
  const { data, errors } = L.cleanEvent({ ...L.blankEvent(), name: '  Y2K Night ', date: '2027-01-16', show: '19:30', doors: '19:00',
    palette: { primary: '#ABCDEF', text: 'red' }, slides: { preshow: ['scan', 'nope', 'welcome'] }, format: 'weird', extra: 1 });
  assert.deepEqual(errors, []);
  assert.equal(data.name, 'Y2K Night');
  assert.equal(data.palette.primary, '#abcdef');
  assert.equal(data.palette.text, L.BRAND.text);
  assert.deepEqual(data.slides.preshow, ['welcome', 'scan']); // in show order
  assert.deepEqual(data.slides.intro, []);
  assert.equal(data.format, 'regular');
  assert.ok(!('extra' in data));
  assert.match(L.cleanEvent({ name: 'x', date: '2027-01-16', show: '19:30', rubric: 'http://x' }).errors[0], /https/);
  assert.match(L.cleanEvent({ name: 'x', date: '2027-01-16', show: '25:00' }).errors[0], /show time/);
  assert.match(L.cleanEvent({ name: 'x', date: '2027-01-16', show: '19:00', logo: 'https://a/b.png' }).errors[0], /logo/);
});

test('the rules allow every field an event saves', () => {
  const block = RULES.slice(RULES.indexOf('function okClubEvent'), RULES.indexOf('function isVoiceAudience'));
  const allowed = [...block.matchAll(/'(\w+)'/g)].map((m) => m[1]);
  const saved = [...Object.keys(L.cleanEvent(L.blankEvent()).data), 'createdAt', 'createdBy', 'updatedAt', 'updatedBy'];
  assert.deepEqual(saved.filter((k) => !allowed.includes(k)), []);
  assert.match(block, new RegExp(`'logo', ''\\)\\.size\\(\\) <= ${L.LIMITS.logo}`));
  const ev = RULES.slice(RULES.indexOf('match /clubEvents/{id}'));
  assert.match(ev, /allow read: if resource\.data\.get\('published', false\) == true \|\| isClubOrganizer\(\);/);
  assert.match(ev, /allow delete: if isOwner\(\);/);
  const admins = RULES.slice(RULES.indexOf('match /site/admins'), RULES.indexOf('match /clubEvents/{id}'));
  assert.match(admins, /allow read: if isOwner\(\) \|\| isClubAdmin\(\);/);
  assert.match(admins, /allow write: if isOwner\(\)/);
  assert.match(STORAGE, /match \/clubEvents\/\{eid\}\/fonts\/\{file\}/);
});

test('times, dates and the events list order', () => {
  assert.equal(L.fmtTime('19:05'), '7:05 PM');
  assert.equal(L.fmtTime('00:30'), '12:30 AM');
  assert.equal(L.fmtTime('12:00'), '12:00 PM');
  assert.equal(L.fmtTime('nope'), '');
  assert.match(L.eventWhen({ date: '2027-01-16', doors: '19:00', show: '19:30' }), /^Sat, Jan\.? 16, 2027 · Doors 7:00 PM · Show 7:30 PM$/);
  assert.equal(L.todayStr(new Date(2027, 0, 5)), '2027-01-05');
  const list = [{ id: 'a', date: '2027-03-01', show: '20:00' }, { id: 'b', date: '2027-01-10' }, { id: 'c', date: '2027-03-01', show: '18:00' },
    { id: 'd', date: '2026-11-01' }, { id: 'e', date: '2026-12-01' }];
  const { upcoming, past } = L.splitEvents(list, '2027-01-10');
  assert.deepEqual(upcoming.map((e) => e.id), ['b', 'c', 'a']); // today counts as upcoming
  assert.deepEqual(past.map((e) => e.id), ['e', 'd']);
});

test('colours from a logo: its strong colours, a dark background and readable text', () => {
  const px = [];
  const add = (rgb, n, a = 255) => { for (let i = 0; i < n; i++) px.push(...rgb, a); };
  add([20, 20, 30], 400); // dark outline
  add([230, 40, 40], 300); // red
  add([40, 90, 230], 200); // blue
  add([235, 40, 45], 50); // another red: not picked twice
  add([255, 255, 255], 500); // white
  add([0, 200, 0], 900, 0); // see-through: ignored
  const p = L.paletteFromPixels(new Uint8ClampedArray(px));
  assert.ok(parseInt(p.primary.slice(1, 3), 16) > 200);
  assert.ok(parseInt(p.secondary.slice(5, 7), 16) > 200, 'blue second');
  assert.equal(p.background, '#14141e');
  assert.equal(p.text, '#fff7ef');
  assert.deepEqual(L.paletteFromPixels(new Uint8ClampedArray([255, 255, 255, 255])), L.BRAND); // nothing colourful
  assert.equal(L.textOn('#ffc495'), '#14204f');
  assert.equal(L.textOn('#2747bf'), '#fff7ef');
});

test('club admins: ticked members with an email, lower case, once each', () => {
  assert.deepEqual(L.adminHosts({ a: { email: 'X@Y.com', host: true }, b: { email: 'x@y.com ', host: true }, c: { email: 'z@y.com', host: false },
    d: { email: 'bad', host: true }, e: { email: '', host: true } }), ['x@y.com']);
  assert.ok(L.validEmail('a@b.ca'));
  assert.ok(!L.validEmail('a@b'));
});

test('font links and font files', () => {
  assert.equal(L.googleFontCss('Baloo 2', 'Baloo 2'), 'https://fonts.googleapis.com/css2?family=Baloo+2&text=Baloo%202&display=swap');
  assert.ok(L.FONT_FILE.test('Brand.WOFF2'));
  assert.ok(!L.FONT_FILE.test('brand.zip'));
});

test('Google Maps: the map address, else the location at UBC Okanagan', () => {
  assert.equal(L.mapLinks({ location: '' }), null);
  assert.equal(L.mapQuery({ location: 'The Well' }), 'The Well, UBC Okanagan, Kelowna, BC');
  assert.equal(L.mapQuery({ location: 'The Well', mapAddress: ' 3272 University Way ' }), '3272 University Way');
  const m = L.mapLinks({ location: 'The Well' });
  assert.equal(m.link, 'https://www.google.com/maps/search/?api=1&query=The%20Well%2C%20UBC%20Okanagan%2C%20Kelowna%2C%20BC');
  assert.match(m.embed, /^https:\/\/www\.google\.com\/maps\?q=.+&output=embed$/);
});
