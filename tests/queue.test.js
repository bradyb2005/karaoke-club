// The event player's song queue: who goes first, dragged songs, times, and closing requests
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Q from '../events/queue-logic.js';

const r = (id, performers, at, extra = {}) => ({ id, performers, at, status: 'queued', ...extra });
const ids = (list) => list.map((x) => x.id);

test('first songs go first, in request order; 2nd songs after 1st, and so on', () => {
  // singer 1 adds two songs, then singer 2 adds one: singer 2's goes after singer 1's first
  assert.deepEqual(ids(Q.queueOrder([r('a1', ['s1'], 1), r('a2', ['s1'], 2), r('b1', ['s2'], 3)])), ['a1', 'b1', 'a2']);
  // a 3rd song goes after everyone's 2nd
  assert.deepEqual(ids(Q.queueOrder([r('a1', ['s1'], 1), r('a2', ['s1'], 2), r('a3', ['s1'], 3), r('b1', ['s2'], 4), r('b2', ['s2'], 5)])),
    ['a1', 'b1', 'a2', 'b2', 'a3']);
});

test('duets: all new singers is a priority song; a repeat singer puts it at the top of the rest', () => {
  // a duet of new people is a first song like any other, in request order
  assert.deepEqual(ids(Q.queueOrder([r('d', ['s1', 's3'], 1), r('b1', ['s2'], 2)])), ['d', 'b1']);
  // singer 1 then sings solo: not a first song any more (they're in the duet)
  assert.deepEqual(ids(Q.queueOrder([r('d', ['s1', 's3'], 1), r('a1', ['s1'], 2), r('b1', ['s2'], 3)])), ['d', 'b1', 'a1']);
  // singer 1 already has a song, then duets with singer 3: top of the rest, above 2nd songs
  const q = [r('a1', ['s1'], 1), r('b1', ['s2'], 2), r('b2', ['s2'], 3), r('d', ['s1', 's3'], 4), r('c1', ['s4'], 5)];
  assert.deepEqual(ids(Q.queueOrder(q)), ['a1', 'b1', 'c1', 'd', 'b2']);
  const t = Q.tiers(q);
  assert.deepEqual([t.get('a1'), t.get('d'), t.get('b2')], [0, 1, 2]);
});

test('songs already sung count, and only waiting songs are in the queue', () => {
  const q = [r('a1', ['s1'], 1, { status: 'sung' }), r('n', ['s5'], 2, { status: 'now' }), r('a2', ['s1'], 3), r('b1', ['s2'], 4)];
  assert.deepEqual(ids(Q.queueOrder(q)), ['b1', 'a2']);
});

test('a dragged song stays under the song it was put under, new requests still slot in by the rules', () => {
  let q = [r('a1', ['s1'], 1), r('b1', ['s2'], 2), r('a2', ['s1'], 3), r('c1', ['s3'], 4)];
  assert.deepEqual(ids(Q.queueOrder(q)), ['a1', 'b1', 'c1', 'a2']);
  const order = Q.queueOrder(q);
  const pin = Q.pinFor(order, 'a2', 1); // drag a2 to second place
  assert.equal(pin, 'a1');
  q = q.map((x) => (x.id === 'a2' ? { ...x, pinAfter: pin } : x));
  assert.deepEqual(ids(Q.queueOrder(q)), ['a1', 'a2', 'b1', 'c1']);
  q.push(r('d1', ['s4'], 5)); // a new first song: goes with the first songs, a2 stays under a1
  assert.deepEqual(ids(Q.queueOrder(q)), ['a1', 'a2', 'b1', 'c1', 'd1']);
  q = q.map((x) => (x.id === 'a1' ? { ...x, status: 'sung' } : x)); // a1 sung: a2 moves to the top
  assert.deepEqual(ids(Q.queueOrder(q)), ['a2', 'b1', 'c1', 'd1']);
  assert.equal(Q.pinFor(Q.queueOrder(q), 'd1', 0), '');
  q = q.map((x) => (x.id === 'd1' ? { ...x, pinAfter: '' } : x));
  assert.deepEqual(ids(Q.queueOrder(q)), ['d1', 'a2', 'b1', 'c1']);
});

test('song keys: one request per song, whatever the spelling', () => {
  assert.equal(Q.songKey('Mr. Brightside', 'The Killers'), 'mr-brightside--the-killers');
  assert.equal(Q.songKey('mr brightside', 'the killers'), Q.songKey('Mr. Brightside!', 'The Killers'));
  assert.equal(Q.songKey('Hello (Live)', 'Adele feat. X'), 'hello--adele');
});

test('start times, and requests closing when a song could not finish before the end', () => {
  const order = [r('x', ['a'], 1), r('y', ['b'], 2)];
  const now = Date.parse('2027-01-07T20:00:00');
  const t = Q.startTimes(order, { now, lens: { x: 180 } });
  assert.equal(t[0], now);
  assert.equal(t[1], now + (180 + Q.CHANGEOVER_SECS) * 1000);
  assert.equal(t[2], t[1] + (Q.DEFAULT_SONG_SECS + Q.CHANGEOVER_SECS) * 1000);
  assert.equal(Q.requestsClosed({ open: false }), 'closed');
  assert.equal(Q.requestsClosed({ open: true, end: '22:00', date: '2027-01-07', finishAt: Date.parse('2027-01-07T21:00:00') }), '');
  assert.equal(Q.requestsClosed({ open: true, end: '22:00', date: '2027-01-07', finishAt: Date.parse('2027-01-07T21:58:00') }), 'full');
  assert.equal(Q.requestsClosed({ open: true, end: '01:00', date: '2027-01-07', finishAt: Date.parse('2027-01-07T23:30:00') }), '', 'ends after midnight');
  assert.equal(Q.requestsClosed({ open: true, end: '', date: '2027-01-07', finishAt: now }), '');
});

test('a request needs a KaraFun song nobody has requested', () => {
  const ok = { song: 'Creep', artist: 'Radiohead', performers: ['u'], found: true, taken: false };
  assert.equal(Q.requestProblem(ok), '');
  assert.equal(Q.requestProblem({ ...ok, found: false }), 'not-found');
  assert.match(Q.requestProblem({ ...ok, taken: true }), /already requested/);
  assert.match(Q.requestProblem({ ...ok, performers: ['a', 'b', 'c', 'd', 'e'] }), /Up to 4/);
});

// ---- the big screen (phase 3c)
test('big screen: now playing with up next, the pre-show only before the first song, else between songs', () => {
  const q = [r('a', ['s1'], 1), r('b', ['s2'], 2)];
  let sc = Q.screenScene(q, {}, ['welcome']);
  assert.deepEqual([sc.kind, sc.cur, sc.next.id], ['between', undefined, 'a']);
  assert.equal(Q.screenScene(q, { preshow: true }, ['welcome']).kind, 'preshow');
  assert.equal(Q.screenScene(q, { preshow: true }, []).kind, 'between'); // no slides to show
  sc = Q.screenScene([r('a', ['s1'], 1, { status: 'now' }), r('b', ['s2'], 2)], { preshow: true }, ['welcome']);
  assert.deepEqual([sc.kind, sc.cur.id, sc.next.id], ['now', 'a', 'b']);
  // once someone has sung, the pre-show is over even if it's still switched on
  assert.equal(Q.screenScene([r('a', ['s1'], 1, { status: 'sung' }), r('b', ['s2'], 2)], { preshow: true }, ['welcome']).kind, 'between');
  assert.equal(Q.screenScene([], {}, []).next, null);
});

test('big screen: pre-show slides are the ticked ones that have something to show, 10 s each', () => {
  const ev = { slides: { preshow: ['scan', 'welcome', 'prizes', 'sponsors'] }, prizes: { performance: false, bestDressed: false } };
  assert.deepEqual(Q.preshowSlides(ev), ['welcome', 'scan']);
  assert.deepEqual(Q.preshowSlides({ ...ev, prizes: { bestDressed: true } }), ['welcome', 'dressprize', 'scan']);
  assert.deepEqual(Q.preshowSlides({ ...ev, prizes: { performance: true, bestDressed: true } }), ['welcome', 'prizes', 'dressprize', 'scan']); // a slide each
  assert.deepEqual(Q.preshowSlides({}), []);
  assert.equal(Q.slideAt(['a', 'b'], 0), 'a');
  assert.equal(Q.slideAt(['a', 'b'], 10000), 'b');
  assert.equal(Q.slideAt(['a', 'b'], 20000), 'a');
  assert.equal(Q.slideAt([], 0), null);
  assert.ok(Q.nameVh('Al') > Q.nameVh('Alexandra Q. & Bartholomew R. & Christopher S.'));
  assert.equal(Q.nameVh(''), 11);
});

test('projector switch: told to the helper once per change, and never an old one', () => {
  const now = 1_000_000;
  const play = Q.screenState(true, true, now, () => 0.5), back = Q.screenState(false, true, now, () => 0.25);
  assert.equal(Q.screenCmd(play, null, now), 'play');
  assert.equal(Q.screenCmd(back, null, now), 'back');
  assert.equal(back.play, false); // play only goes with KaraFun
  assert.equal(Q.screenCmd(Q.screenState(true, false, now), null, now), 'show');
  assert.equal(Q.screenCmd(play, play.id, now), null); // already sent
  assert.equal(Q.screenCmd(play, null, now + Q.SCREEN_CMD_MS), null); // too old: opening the host page later doesn't replay it
  assert.equal(Q.screenCmd(undefined, null, now), null);
  assert.notEqual(play.id, back.id);
});

test('the Live tab\'s sections, the show intro and the pre-show slide switch', () => {
  assert.equal(Q.liveSection({}), 'show');
  assert.equal(Q.liveSection({ preshow: true }), 'preshow'); // from before sections
  assert.equal(Q.liveSection({ section: 'intro' }), 'intro');
  assert.equal(Q.liveSection({ section: 'show', reveal: { on: true } }), 'finale');
  assert.equal(Q.screenScene([], { section: 'intro' }, ['welcome']).kind, 'intro');
  const sung = [{ id: 'a', performers: ['1'], names: ['A'], status: 'sung', at: 1 }];
  assert.equal(Q.screenScene(sung, { section: 'preshow', preshow: true }, ['welcome']).kind, 'preshow'); // the host chose it
  const ev = { slides: { intro: ['intro', 'singers', 'prizes', 'judges', 'scan'] }, prizes: { performance: true } };
  assert.deepEqual(Q.introSteps(ev, 2), ['intro', 'singers', 'prizes', 'judges', 'scan']);
  assert.deepEqual(Q.introSteps({ ...ev, prizes: { performance: true, bestDressed: true } }, 0), ['intro', 'singers', 'prizes', 'dressprize', 'scan']);
  assert.deepEqual(Q.introSteps({ slides: { intro: ['judges', 'prizes'] } }, 0), []); // no judges, no prizes
  const steps = Q.introSteps(ev, 2);
  assert.deepEqual(Q.introMove(steps, 2, 2, 0, 1), { step: 3, shown: 0 });
  assert.deepEqual(Q.introMove(steps, 2, 3, 0, 1), { step: 3, shown: 1 }); // the judges, one click each
  assert.deepEqual(Q.introMove(steps, 2, 3, 2, 1), { step: 4, shown: 0 });
  assert.deepEqual(Q.introMove(steps, 2, 4, 0, -1), { step: 3, shown: 2 });
  assert.equal(Q.introMove(steps, 2, 4, 0, 1), null);
  assert.equal(Q.introMove(steps, 2, 0, 0, -1), null);
  const list = ['welcome', 'prizes', 'scan'];
  assert.deepEqual(Q.slideNow(list, 25000, null), { id: 'scan', into: 0.5, paused: false });
  assert.deepEqual(Q.slideNow(list, 99999, { id: 'prizes', at: 0, paused: true }), { id: 'prizes', into: 0, paused: true });
  assert.equal(Q.slideNow(list, 1000 + 10000, { id: 'prizes', at: 1000 }).id, 'scan'); // jumped there, then goes round
  assert.equal(Q.slideNow([], 0, null), null);
  const secs = { welcome: 20, prizes: 5 }; // scan stays 10
  assert.deepEqual(Q.slideNow(list, 22000, null, secs), { id: 'prizes', into: 0.4, paused: false });
  assert.equal(Q.slideNow(list, 26000, null, secs).id, 'scan');
  assert.equal(Q.slideNow(list, 35000, null, secs).id, 'welcome'); // round again after 35 seconds
  assert.equal(Q.slideNow(list, 1000 + 6000, { id: 'prizes', at: 1000 }, secs).id, 'scan');
  assert.equal(Q.slideSecs({ welcome: 1 }, 'welcome'), 10, 'too short: the usual 10');
  assert.equal(Q.slideSecs({ welcome: 999 }, 'welcome'), 300);
});
