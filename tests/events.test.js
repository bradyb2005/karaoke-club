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
  assert.match(ev, /allow read: if resource\.data\.get\('published', false\) == true \|\| resource\.data\.get\('testing', false\) == true \|\| isClubOrganizer\(\);/);
  assert.match(ev, /allow delete: if isClubOrganizer\(\);/); // admins delete events too
  const admins = RULES.slice(RULES.indexOf('match /site/admins'), RULES.indexOf('// ---- Ownership'));
  assert.match(admins, /allow read: if isOwner\(\) \|\| isClubAdmin\(\);/);
  assert.match(admins, /allow create, update: if isOwner\(\)/);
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

// ---- Phase 2: club accounts and check-in
test('member profiles: required fields, phone and Instagram cleaned up, terms accepted', () => {
  const ok = { first: ' Alex ', last: 'Bao', email: 'Alex@Gmail.com', phone: '250.555.1234', instagram: '@Alex.B', terms: true };
  const { data, errors } = L.cleanMember(ok);
  assert.deepEqual(errors, []);
  assert.equal(data.first, 'Alex');
  assert.equal(data.email, 'alex@gmail.com');
  assert.equal(data.phone, '(250) 555-1234');
  assert.equal(data.instagram, 'alex.b');
  assert.equal(data.terms, L.TERMS_VERSION);
  assert.equal(data.nameKey, 'alex bao');
  assert.equal(data.promo, false);
  assert.ok(L.memberComplete(data));
  assert.deepEqual(L.cleanMember({ ...ok, phone: '555-1234', terms: false }).errors, ['Add your phone number (10 digits).', 'Accept the terms of service to continue.']);
  assert.match(L.cleanMember({ ...ok, instagram: 'bad..name' }).errors[0], /Instagram/);
  assert.equal(L.cleanMember({ ...ok, photo: 'https://lh3.googleusercontent.com/a/x' }).data.photo, 'https://lh3.googleusercontent.com/a/x');
  assert.match(L.cleanMember({ ...ok, photo: 'https://evil.example/x.png' }).errors[0], /photo/);
  assert.ok(!L.memberComplete({ ...data, terms: '2000-01-01' }), 'old terms: accept again');
  assert.equal(L.cleanInstagram('https://www.instagram.com/karaokeclub_suo/?hl=en'), 'karaokeclub_suo');
  assert.equal(L.cleanPhone('+1 250 555 1234'), '(250) 555-1234');
  assert.equal(L.cleanPhone('+44 20 7946 0958'), '+442079460958');
  assert.equal(L.cleanPhone('12'), '');
});

test('the rules allow every field a profile saves, and the desk\'s codes', () => {
  const block = RULES.slice(RULES.indexOf('function okMember'), RULES.indexOf('function claimedCode'));
  const allowed = [...block.matchAll(/'(\w+)'/g)].map((m) => m[1]);
  const saved = [...Object.keys(L.cleanMember({}).data), 'createdAt', 'updatedAt'];
  assert.deepEqual(saved.filter((k) => !allowed.includes(k)), []);
  const members = RULES.slice(RULES.indexOf('match /members/{uid}'), RULES.indexOf('match /clubEvents/{eid}/checkins'));
  assert.match(members, /allow create: if isSelf\(uid\) && okMember\(request\.resource\.data\) && request\.resource\.data\.email == request\.auth\.token\.email\.lower\(\);/);
  assert.match(members, /allow read: if isSelf\(uid\) \|\| isClubOrganizer\(\);/);
  const codes = RULES.slice(RULES.indexOf('match /checkinTokens/{code}'), RULES.indexOf('match /pastRecords'));
  for (const k of ['eid', 'eventName', 'createdAt', 'createdBy', 'expiresAt', 'usedBy']) assert.ok(codes.includes(`'${k}'`), k);
  assert.match(codes, /resource\.data\.usedBy == null && request\.time < resource\.data\.expiresAt/);
  const desk = readFileSync(new URL('../events/accounts.js', import.meta.url), 'utf8');
  assert.match(desk, /eid: desk\.id, eventName: desk\.ev\.name \|\| '', createdAt: fs\.serverTimestamp\(\), createdBy: c\.user\(\)\.email,\s+expiresAt: [^,]+\), usedBy: null,/);
});

test('check-in search: names starting with what was typed, best matches first', () => {
  const ms = [{ first: 'Alex', last: 'Bao' }, { first: 'Sam', last: 'Alexander' }, { first: 'Zoë', last: 'Ng' }, { first: 'Kalex', last: 'Q' }]
    .map((m) => ({ ...m, nameKey: L.nameKey(`${m.first} ${m.last}`) }));
  assert.deepEqual(L.findMembers(ms, 'alex').map((m) => m.first), ['Alex', 'Sam', 'Kalex']);
  assert.deepEqual(L.findMembers(ms, 'zoe').map((m) => m.first), ['Zoë']);
  assert.deepEqual(L.findMembers(ms, 'alex b').map((m) => m.first), ['Alex']);
  assert.deepEqual(L.findMembers(ms, 'a'), [], 'at least 2 letters');
  assert.equal(L.shortName({ first: 'Alex', last: 'bao' }), 'Alex B.');
  assert.deepEqual(L.splitName('Mary Jo Smith'), { first: 'Mary Jo', last: 'Smith' });
  assert.deepEqual(L.splitName('Cher'), { first: 'Cher', last: '' });
});

test('one-time codes: random, used once, expire', () => {
  const t = L.newToken();
  assert.match(t, /^[A-Za-z2-9]{22}$/);
  assert.notEqual(t, L.newToken());
  assert.equal(L.joinUrl('abc'), 'https://karaokeclubsuo.ca/events/?join=abc');
  const now = 1_000_000;
  assert.equal(L.tokenProblem({ usedBy: null, expiresAt: now + 1 }, 'u1', now), '');
  assert.match(L.tokenProblem({ usedBy: null, expiresAt: now - 1 }, 'u1', now), /expired/);
  assert.match(L.tokenProblem({ usedBy: 'u2', expiresAt: now + 1 }, 'u1', now), /already been used/);
  assert.equal(L.tokenProblem({ usedBy: 'u1', expiresAt: now - 1 }, 'u1', now), '', 'their own code again is fine');
  assert.match(L.tokenProblem(null, 'u1', now), /doesn't exist/);
});

test('The Voice UBCO history: singers with song and place, then the audience', () => {
  const r = L.voiceRecords({ event: 'The Voice UBCO 2027', date: '2027-04-01',
    singers: [{ pid: 'p1', email: 'A@x.com', song: 'Hello', artist: 'Adele' }, { pid: 'p1tm1', captain: 'p1', email: 'b@x.com', song: 'Hello', artist: 'Adele' }, { pid: 'p2', email: 'bad' }],
    results: { p1: { place: 2 } }, audience: [{ email: 'a@x.com' }, { email: 'c@x.com' }] });
  assert.deepEqual(Object.keys(r).sort(), ['a@x.com', 'b@x.com', 'c@x.com']);
  assert.deepEqual(r['a@x.com'], { event: 'The Voice UBCO 2027', date: '2027-04-01', role: 'singer', song: 'Hello', artist: 'Adele', place: 2 });
  assert.equal(r['b@x.com'].place, 2, 'a teammate shares the duo\'s place');
  assert.equal(r['c@x.com'].role, 'audience');
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22].map(L.ordinal), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd']);
});

test('Google profile photos are asked for at a bigger size', () => {
  assert.equal(L.bigPhoto('https://lh3.googleusercontent.com/a/ABC=s96-c'), 'https://lh3.googleusercontent.com/a/ABC=s512-c');
  assert.equal(L.bigPhoto('https://lh3.googleusercontent.com/a/ABC'), 'https://lh3.googleusercontent.com/a/ABC=s512-c');
  assert.equal(L.bigPhoto('data:image/jpeg;base64,AA'), 'data:image/jpeg;base64,AA');
  assert.equal(L.bigPhoto(''), '');
});

test('test mode is only for drafts', () => {
  const base = { name: 'T', date: '2027-01-07', show: '19:00' };
  assert.equal(L.cleanEvent({ ...base, testing: true }).data.testing, true);
  assert.equal(L.cleanEvent({ ...base, testing: true, published: true }).data.testing, false);
  assert.equal(L.cleanEvent(base).data.testing, false);
});

test('adding a member before they sign in: their details are cleaned and checked, and the rules match', () => {
  const { data, errors } = L.cleanInvite({ first: ' Sam ', last: 'Lee', email: 'Sam@Gmail.com ', phone: '250 555 1234', instagram: '@Sam.Sings' });
  assert.deepEqual(errors, []);
  assert.deepEqual(data, { first: 'Sam', last: 'Lee', email: 'sam@gmail.com', phone: '(250) 555-1234', instagram: 'sam.sings', photo: '', nameKey: data.nameKey });
  assert.equal(L.cleanInvite({ first: 'S', last: 'L', email: 's@x.co', phone: '2505551234', photo: 'data:image/jpeg;base64,AAAA' }).data.photo, 'data:image/jpeg;base64,AAAA');
  assert.equal(L.cleanInvite({ first: 'S', last: 'L', email: 's@x.co', phone: '2505551234', photo: 'javascript:x' }).errors.length, 1);
  assert.equal(L.cleanInvite({ first: 'Sam', last: 'Lee', email: 'nope', phone: '12' }).errors.length, 2);
  const rule = RULES.slice(RULES.indexOf('match /invitedMembers/{email}'), RULES.indexOf('match /pastRecords'));
  for (const k of Object.keys(data)) assert.ok(rule.includes(`'${k}'`), `the rules don't allow ${k}`);
  assert.match(rule, /allow create, update: if isClubOrganizer\(\)/);
  assert.match(rule, /allow delete: if isClubOrganizer\(\) \|\| \(signedInEmail\(\) && request\.auth\.token\.email\.lower\(\) == email\)/);
});

test('All members sorts by last active, name or account created, both ways, with no-date people last', () => {
  const rows = [
    { first: 'Cam', last: 'B', activeMs: 300, createdMs: 10 },
    { first: 'Ann', last: 'Z', activeMs: 0, createdMs: 30 },
    { first: 'Bea', last: 'C', activeMs: 100, createdMs: 0 },
  ];
  const names = (by, dir) => L.sortMembers(rows, by, dir).map((r) => r.first).join(',');
  assert.equal(names('active', 'desc'), 'Cam,Bea,Ann');
  assert.equal(names('active', 'asc'), 'Bea,Cam,Ann');
  assert.equal(names('name', 'asc'), 'Ann,Bea,Cam');
  assert.equal(names('name', 'desc'), 'Cam,Bea,Ann');
  assert.equal(names('created', 'desc'), 'Ann,Cam,Bea');
  assert.equal(names('created', 'asc'), 'Cam,Ann,Bea');
  assert.ok(RULES.includes("'lastActive'") && RULES.includes("d.lastActive is timestamp"));
});

test('deleting a profile turns them into "Deleted user" in song queues and keeps the other singers', () => {
  const r = { performers: ['a', 'gone', 'b'], names: ['Ann Z.', 'Gus O.', 'Bea C.'], by: 'gone' };
  assert.deepEqual(L.scrubRequest(r, 'gone', 'deleted-x'), { performers: ['a', 'deleted-x', 'b'], names: ['Ann Z.', 'Deleted user', 'Bea C.'], by: 'deleted-x' });
  assert.equal(L.scrubRequest(r, 'a', 'deleted-y').by, 'gone');
  assert.ok(L.isDeletedId('deleted-x') && !L.isDeletedId('gone'));
  const members = RULES.slice(RULES.indexOf('match /members/{uid}'), RULES.indexOf('match /attended/{eid}'));
  assert.match(members, /allow delete: if isClubOrganizer\(\) && uid != ownerUid\(\);/); // anyone's but the owner's
});
