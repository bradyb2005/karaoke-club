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
