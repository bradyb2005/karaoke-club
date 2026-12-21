import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../events/test-data.js';
import * as V from '../events/vote-logic.js';

const ev = { prizes: { performance: true } }, judges = [{ id: 'j1', name: 'A' }, { id: 'j2', name: 'B' }];
let seed = 1; const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const build = (state, extra = {}) => T.buildTestData({ state, now: 1e12, ev, judges, rand, ...extra });

test('every state makes marked data only', () => {
  for (const [state] of T.TEST_STATES) {
    const d = build(state);
    assert.ok(d.checkins.every((h) => T.isTestId(h.uid)));
    assert.ok(d.requests.every((r) => r.test === true && r.performers.every(T.isTestId)));
    assert.ok(d.votes.every((v) => T.isTestId(v.uid)));
    assert.ok(d.feedback.every((f) => f.test === true));
  }
});
test('before: nobody; pre-show: 24 in, 10 waiting, no one on stage', () => {
  assert.equal(build('before').checkins.length, 0);
  const p = build('preshow');
  assert.equal(p.checkins.length, 24);
  assert.equal(p.requests.filter((r) => r.status === 'queued').length, 10);
  assert.equal(p.live.section, 'preshow');
});
test('mid-show: 14 sung, one on stage with voting closed, two tied exactly', () => {
  const d = build('mid');
  assert.equal(d.requests.filter((r) => r.status === 'sung').length, 14);
  const cur = d.requests.find((r) => r.status === 'now');
  assert.equal(d.live.vote.rid, cur.id); assert.equal(d.live.vote.open, false);
  const voters = new Set(d.checkins.map((h) => h.uid));
  const s = (rid) => V.scoreFor(rid, { votes: d.votes, scores: d.scores, judges, voting: ev.voting, voters });
  const sung = d.requests.filter((r) => r.status === 'sung');
  assert.equal(s(sung[1].id).final, s(sung[2].id).final);
  assert.ok(d.votes.every((v) => !d.requests.find((r) => r.id === v.rid).performers.includes(v.uid)), 'no one votes for themself');
});
test('after: all sung, finale on its last slide, feedback open', () => {
  const d = build('after', { testAnswers: () => ({ overall: '9' }) });
  assert.ok(d.requests.every((r) => r.status === 'sung'));
  assert.ok(d.reveal.places.length === 3 && d.live.reveal.on);
  assert.equal(d.live.reveal.step, V.revealSteps(d.reveal).length - 1);
  assert.equal(d.feedback.length, 12); assert.equal(d.feedbackOpen, true);
});
test('real songs keep their place', () => {
  const taken = new Set([build('preshow').requests[0].id]);
  assert.ok(!build('preshow', { taken }).requests.some((r) => taken.has(r.id)));
});
