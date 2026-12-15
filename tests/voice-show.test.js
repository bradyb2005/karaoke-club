// The Voice show rules: scoring, running order, the results finale, timers, audio balance and the pre-show slides.
// Run all tests with:  node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../the-voice/show-logic.js';

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg ?? ''} expected ${b}, got ${a}`);
const singers = (n) => Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `Singer ${i + 1}` }));
const ids = (list) => list.map((p) => p.id);

// ---------------------------------------------------------------- judges
test('a judge keeps the id they have, or gets one from their email that never changes', () => {
  assert.equal(L.judgeId({ id: 'abc', email: 'x@y.z' }), 'abc');
  const a = L.judgeId({ email: 'Judge@Example.com' });
  assert.equal(a, L.judgeId({ email: 'judge@example.com', name: 'Other name' }));
  assert.match(a, /^j[0-9a-z]+$/);
  assert.notEqual(a, L.judgeId({ email: 'judge2@example.com' }));
  assert.equal(L.judgeId({ name: 'No Email' }), L.judgeId({ name: 'no email' }));
});

test('introducing the judges: one step per judge, stops at both ends', () => {
  assert.equal(L.judgesStep(4, 0, 1), 1);
  assert.equal(L.judgesStep(4, undefined, 1), 1);
  assert.equal(L.judgesStep(4, 4, 1), null);
  assert.equal(L.judgesStep(4, 0, -1), null);
  assert.equal(L.judgesStep(4, 2, -1), 1);
  assert.equal(L.judgesStep(0, 0, 1), null);
});

// ---------------------------------------------------------------- scoring
const J = [{ email: 'a@x', name: 'A' }, { email: 'b@x', name: 'B' }, { email: 'c@x', name: 'C' }, { email: 'd@x', name: 'D' }];
const js = (pid, ...scores) => scores.map((score, i) => ({ pid, email: J[i].email, score, note: `n${i}` }));
const vs = (pid, ...scores) => scores.map((score, i) => ({ pid, uid: `u${i}`, score }));
const everyone = new Set(['u0', 'u1', 'u2', 'u3', 'u4', 'u5']);

test('final score: four judges and the audience average, all weighted 1, is (J1+J2+J3+J4+avg)/5', () => {
  const s = L.scoreFor('p1', { judges: J, jscores: js('p1', 8, 7, 9, 6), votes: vs('p1', 10, 6, 8), voters: everyone });
  assert.equal(s.audienceAvg, 8);
  assert.equal(s.audienceVotes, 3);
  near(s.final, (8 + 7 + 9 + 6 + 8) / 5);
  assert.equal(s.complete, true);
  assert.deepEqual(s.judges.map((j) => [j.name, j.score, j.weight, j.note]), [['A', 8, 1, 'n0'], ['B', 7, 1, 'n1'], ['C', 9, 1, 'n2'], ['D', 6, 1, 'n3']]);
});

test('weights: a judge worth 2 counts twice, weight 0 is left out, audience weight changes its share', () => {
  const judges = [{ ...J[0], weight: 2 }, { ...J[1], weight: 0 }];
  const s = L.scoreFor('p1', { judges, jscores: js('p1', 9, 1), votes: vs('p1', 6), voters: everyone, audienceWeight: 1 });
  near(s.final, (2 * 9 + 6) / 3);
  const s2 = L.scoreFor('p1', { judges, jscores: js('p1', 9, 1), votes: vs('p1', 6), voters: everyone, audienceWeight: 0 });
  near(s2.final, 9);
  assert.equal(s2.complete, true, 'a weight-0 judge and a weight-0 audience are not waited for');
  const s3 = L.scoreFor('p1', { judges: [J[0]], jscores: js('p1', 9), votes: vs('p1', 6), voters: everyone, audienceWeight: '3' });
  near(s3.final, (9 + 3 * 6) / 4);
});

test('scores still missing: the final uses what is in, and it is not complete', () => {
  const s = L.scoreFor('p1', { judges: J, jscores: js('p1', 8, 6), votes: [], voters: everyone });
  near(s.final, 7);
  assert.equal(s.audienceAvg, null);
  assert.equal(s.complete, false);
  const none = L.scoreFor('p1', { judges: J, jscores: [], votes: [], voters: everyone });
  assert.equal(none.final, null);
});

test("votes from people who were removed, and other singers' votes, don't count", () => {
  const votes = [...vs('p1', 10, 2), { pid: 'p2', uid: 'u0', score: 1 }];
  const s = L.scoreFor('p1', { judges: [], votes, voters: new Set(['u0']) });
  assert.equal(s.audienceAvg, 10);
  assert.equal(s.audienceVotes, 1);
  near(s.final, 10);
});

test("a judge's score for one singer isn't used for another", () => {
  const s = L.scoreFor('p2', { judges: J, jscores: js('p1', 10, 10, 10, 10), votes: [], voters: everyone });
  assert.equal(s.final, null);
});

test('the bar chart counts each score 0-10, members only', () => {
  const votes = [...vs('p1', 10, 10, 3), { pid: 'p1', uid: 'gone', score: 5 }, { pid: 'p2', uid: 'u0', score: 7 }];
  const c = L.voteCounts(votes, 'p1', everyone);
  assert.equal(c.length, 11);
  assert.equal(c[10], 2);
  assert.equal(c[3], 1);
  assert.equal(c[5], 0);
  assert.equal(c[7], 0);
});

// ---------------------------------------------------------------- running order
test('next singer: the one after the current who has not sung, else the first who has not', () => {
  const list = singers(5);
  assert.equal(L.nextPerformer(list, null, []).id, 'p1');
  assert.equal(L.nextPerformer(list, 'p2', ['p1', 'p2']).id, 'p3');
  assert.equal(L.nextPerformer(list, 'p2', ['p1', 'p2', 'p3']).id, 'p4');
  assert.equal(L.nextPerformer(list, 'p5', ['p2', 'p5']).id, 'p1', 'wraps back to the top for anyone skipped');
  assert.equal(L.nextPerformer(list, 'p5', ids(list)), undefined);
});

// ---------------------------------------------------------------- results finale
const scored = (finals) => (pid) => ({ final: finals[pid]?.[0] ?? null, audienceAvg: finals[pid]?.[1] ?? null, complete: true });

test('ranking: only those who sang, best first, the audience average breaks a tie', () => {
  const list = singers(4);
  const r = L.ranking(list, ['p1', 'p2', 'p3'], scored({ p1: [7, 5], p2: [8, 6], p3: [7, 9], p4: [10, 10] }));
  assert.deepEqual(r.map((x) => x.p.id), ['p2', 'p3', 'p1']);
  const r2 = L.ranking(list, ['p1', 'p2'], scored({ p2: [6, 6] }));
  assert.deepEqual(r2.map((x) => x.p.id), ['p2', 'p1'], 'no score goes last');
});

test('finale with 12 singers: top 10 and top 5 in running order, places by rank', () => {
  const order = ids(singers(12));
  const ranked = ['p6', 'p10', 'p2', 'p12', 'p4', 'p8', 'p1', 'p3', 'p5', 'p7', 'p9', 'p11'];
  const f = L.buildFinale(order, ranked);
  assert.deepEqual(f.top10, ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p10', 'p12']);
  assert.ok(!f.top10.includes('p9') && !f.top10.includes('p11'), 'the bottom two are not in the top 10');
  assert.deepEqual(f.top5, ['p2', 'p4', 'p6', 'p10', 'p12']);
  assert.deepEqual(f.places, ['p6', 'p10', 'p2']);
});

test('small shows skip the top lists they would give away', () => {
  assert.deepEqual(L.buildFinale(['a', 'b', 'c', 'd', 'e'], ['c', 'a', 'e', 'b', 'd']), { top10: [], top5: [], places: ['c', 'a', 'e'] });
  const six = L.buildFinale(['a', 'b', 'c', 'd', 'e', 'f'], ['f', 'e', 'd', 'c', 'b', 'a']);
  assert.deepEqual(six.top10, []);
  assert.deepEqual(six.top5, ['b', 'c', 'd', 'e', 'f']);
  assert.deepEqual(L.buildFinale(['a', 'b'], ['b', 'a']).places, ['b', 'a']);
});

test('finale slides: soon, top 10, top 5, 3rd, 2nd, 1st, thanks (only the ones there are)', () => {
  const f = { top10: ids(singers(10)), top5: ids(singers(5)), places: ['p1', 'p2', 'p3'] };
  assert.deepEqual(L.finaleSteps(f), ['soon', 'top10', 'top5', 'p3', 'p2', 'p1', 'thanks']);
  assert.deepEqual(L.finaleSteps({ top10: [], top5: [], places: ['a', 'b'] }), ['soon', 'p2', 'p1', 'thanks']);
  assert.deepEqual(L.finaleSteps(undefined), ['soon', 'thanks']);
  assert.equal(L.finaleItems(f, 'top10'), 10);
  assert.equal(L.finaleItems(f, 'p2'), 1);
  assert.equal(L.finaleItems(f, 'soon'), 0);
  assert.equal(L.finalePid(f, 'top5', 2), 'p3');
  assert.equal(L.finalePid(f, 'p1', 0), 'p1');
  assert.equal(L.finalePid(f, 'p3', 0), 'p3');
});

test('finale clicks: one reveal per click, back undoes one, both ends stop', () => {
  const f = { top10: ids(singers(10)), top5: ids(singers(5)), places: ['p1', 'p2', 'p3'] };
  let pos = { step: 0, shown: 0 }, clicks = 0;
  const seen = [];
  for (;;) {
    const n = L.finaleMove(f, pos.step, pos.shown, 1);
    if (!n) break;
    pos = n; clicks++;
    seen.push(`${L.finaleSteps(f)[pos.step]}:${pos.shown}`);
  }
  // soon→top10, 10 reveals, →top5, 5 reveals, →3rd, reveal, →2nd, reveal, →1st, reveal, →thanks
  assert.equal(clicks, 1 + 10 + 1 + 5 + 1 + 1 + 1 + 1 + 1 + 1 + 1);
  assert.deepEqual(seen.slice(0, 3), ['top10:0', 'top10:1', 'top10:2']);
  assert.equal(seen.at(-1), 'thanks:0');
  assert.deepEqual(L.finaleMove(f, 1, 3, -1), { step: 1, shown: 2 }, 'back hides the last reveal');
  assert.deepEqual(L.finaleMove(f, 2, 0, -1), { step: 1, shown: 10 }, 'back from a new slide shows the last one fully revealed');
  assert.equal(L.finaleMove(f, 0, 0, -1), null);
});

test("the host's finale labels say what is showing and what the next click reveals", () => {
  const names = { p1: 'Ava', p2: 'Ben', p3: 'Cleo', p4: 'Dev' };
  const nameOf = (pid) => names[pid] || '?';
  const f = { top10: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p10'], top5: ['p1', 'p2', 'p3', 'p4', 'p5'], places: ['p4', 'p2', 'p1'] };
  assert.equal(L.finaleNextLabel(f, 0, 0, nameOf), 'Next: The top 10 slide');
  assert.equal(L.finaleNextLabel(f, 1, 3, nameOf), 'Reveal Dev (4 of 10)');
  assert.equal(L.finaleNextLabel(f, 1, 10, nameOf), 'Next: The top 5 slide');
  assert.equal(L.finaleNextLabel(f, 2, 5, nameOf), 'Next: 3rd place slide');
  assert.equal(L.finaleNextLabel(f, 3, 0, nameOf), 'Reveal 3rd place: Ava');
  assert.equal(L.finaleNextLabel(f, 5, 0, nameOf), 'Reveal 1st place: Dev');
  assert.equal(L.finaleNextLabel(f, 5, 1, nameOf), 'Next: Thank you slide');
  assert.equal(L.finaleNextLabel(f, 6, 0, nameOf), '', 'nothing left after thanks');
  assert.equal(L.finaleStepLabel(f, 'soon', 0, nameOf), 'Results coming shortly');
  assert.equal(L.finaleStepLabel(f, 'top10', 4, nameOf), 'The top 10 (4 of 10 shown)');
  assert.equal(L.finaleStepLabel(f, 'p2', 0, nameOf), '2nd place (winner hidden)');
  assert.equal(L.finaleStepLabel(f, 'p2', 1, nameOf), '2nd place: Ben');
  assert.equal(L.finaleStepLabel(f, 'thanks', 0, nameOf), 'Thank you for attending');
});

test('before locking the finale in, the host is warned about missing scores, ties and open voting', () => {
  const r = (name, final, complete = true) => ({ p: { name }, s: { final, complete } });
  assert.deepEqual(L.finaleWarnings([r('A', 9), r('B', 8), r('C', 7)], false), []);
  const w = L.finaleWarnings([r('A', 9.001), r('B', 8.999), r('C', 7, false)], true);
  assert.equal(w.length, 3);
  assert.match(w[0], /missing scores for: C\./);
  assert.match(w[1], /^Tie for 1st on screen: A and B both show 9\.00, but A is ahead on the exact scores/);
  assert.match(w[2], /Voting is still open/);
  const ten = Array.from({ length: 11 }, (_, i) => r(`S${i + 1}`, 20 - i));
  ten[10].s.final = ten[9].s.final;
  assert.match(L.finaleWarnings(ten, false)[0], /^Tie for the top 10: S10 and S11/);
  assert.deepEqual(L.finaleWarnings([r('A', null), r('B', null)], false), [], 'no score is not a tie');
  const tied = [{ p: { id: 'a', name: 'A' }, s: { final: 9, complete: true } }, { p: { id: 'b', name: 'B' }, s: { final: 9, complete: true } }];
  assert.match(L.finaleWarnings(tied, false)[0], /^Tie for 1st: A and B/);
  assert.deepEqual(L.finaleWarnings(tied, false, () => true), [], 'a tie the tiebreaker settled is not warned about');
});

test('tiebreaker: exact ties at any place are flagged', () => {
  const r = (id, final) => ({ p: { id, name: id }, s: { final } });
  assert.deepEqual(L.topTies([r('a', 9), r('b', 8), r('c', 7)]), []);
  assert.deepEqual(L.topTies([r('a', 9), r('b', 8), r('c', 8), r('d', 7)]), [['b', 'c']]);
  assert.deepEqual(L.topTies([r('a', 9), r('b', 9), r('c', 9)]), [['a', 'b', 'c']], 'three-way tie');
  assert.deepEqual(L.topTies([r('a', 9.004), r('b', 8.996)]), [], 'only looks tied when rounded: not a tie');
  assert.deepEqual(L.topTies([r('a', null), r('b', null)]), [], 'no score is not a tie');
  const twelve = Array.from({ length: 12 }, (_, i) => r(`s${i + 1}`, 20 - i));
  twelve[10].s.final = twelve[9].s.final; // 10th and 11th: decides who makes the top 10
  twelve[11].s.final = twelve[10].s.final;
  assert.deepEqual(L.topTies(twelve), [['s10', 's11', 's12']]);
  const late = Array.from({ length: 13 }, (_, i) => r(`s${i + 1}`, 20 - i));
  late[12].s.final = late[11].s.final; // 12th and 13th: flagged too
  assert.deepEqual(L.topTies(late), [['s12', 's13']]);
  assert.deepEqual(L.topTies(late, 10), [], 'limited to the top 10 when asked');
});

test('tiebreaker: a tie only shows once the tied singers are finished', () => {
  const r = (id, final, done = true) => ({ p: { id, name: id }, s: { final, done } });
  const done = (x) => x.s.done;
  assert.deepEqual(L.topTies([r('a', 9), r('b', 8), r('c', 8, false)], Infinity, done), [], 'one still being scored');
  assert.deepEqual(L.topTies([r('a', 9), r('b', 8), r('c', 8)], Infinity, done), [['b', 'c']]);
  assert.deepEqual(L.topTies([r('a', 8), r('b', 8, false), r('c', 8)], Infinity, done), [['a', 'c']], 'the finished ones of a bigger tie');
  assert.deepEqual(L.unsettledTies([r('a', 9), r('b', 8), r('c', 8, false)], [], () => ({}), Infinity, done), []);
  // A round between two of a three-way tie still orders those two, in their own places
  const ranked = [r('a', 8), r('b', 8), r('c', 8)];
  const t = { id: 't', pids: ['a', 'c'] };
  assert.deepEqual(L.applyTiebreaks(ranked, [t], () => ({ a: 1, c: 3 })).map((x) => x.p.id), ['c', 'b', 'a']);
  assert.deepEqual(L.unsettledTies(ranked, [t], () => ({ a: 1, c: 3 })), [['a', 'b', 'c']], 'the bigger tie still needs settling');
});

test('tiebreaker: votes reorder exactly that tied group, newest round wins, a tied vote keeps the usual order', () => {
  const r = (id, final) => ({ p: { id, name: id }, s: { final } });
  const ranked = [r('a', 9), r('b', 8), r('c', 8), r('d', 7)];
  const tvotes = [{ tb: 't1', uid: 'u1', pid: 'c' }, { tb: 't1', uid: 'u2', pid: 'c' }, { tb: 't1', uid: 'u3', pid: 'b' }, { tb: 'old', uid: 'u4', pid: 'b' }, { tb: 't1', uid: 'gone', pid: 'b' }];
  const voters = new Set(['u1', 'u2', 'u3', 'u4']);
  const t1 = { id: 't1', pids: ['b', 'c'] };
  assert.deepEqual(L.tiebreakCounts(tvotes, t1, voters), { b: 1, c: 2 }, 'checked-out voters and other rounds do not count');
  const countsFor = (tb) => L.tiebreakCounts(tvotes, tb, voters);
  assert.deepEqual(L.applyTiebreaks(ranked, [t1], countsFor).map((x) => x.p.id), ['a', 'c', 'b', 'd']);
  assert.deepEqual(L.unsettledTies(ranked, [t1], countsFor), []);
  assert.deepEqual(L.unsettledTies(ranked, [], countsFor), [['b', 'c']], 'no tiebreaker yet');
  const other = { id: 't0', pids: ['b', 'd'] };
  assert.deepEqual(L.applyTiebreaks(ranked, [other], countsFor).map((x) => x.p.id), ['a', 'b', 'c', 'd'], 'a round for other singers is ignored');
  const even = [{ tb: 't2', uid: 'u1', pid: 'b' }, { tb: 't2', uid: 'u2', pid: 'c' }];
  const t2 = { id: 't2', pids: ['c', 'b'] };
  const evenFor = (tb) => L.tiebreakCounts(even, tb, voters);
  assert.deepEqual(L.applyTiebreaks(ranked, [t2], evenFor).map((x) => x.p.id), ['a', 'b', 'c', 'd'], 'still tied: usual order');
  assert.deepEqual(L.unsettledTies(ranked, [t2], evenFor), [['b', 'c']], 'still tied: still flagged');
  assert.deepEqual(L.applyTiebreaks(ranked, [t2, t1], countsFor).map((x) => x.p.id), ['a', 'c', 'b', 'd'], 'the newest round counts');
});

// ---------------------------------------------------------------- timers
test('voting countdown: whole seconds rounded up, never below 0, nothing when not voting', () => {
  assert.equal(L.secondsLeft('voting', 10_000, 0), 10);
  assert.equal(L.secondsLeft('voting', 10_000, 1), 10);
  assert.equal(L.secondsLeft('voting', 10_000, 9_001), 1);
  assert.equal(L.secondsLeft('voting', 10_000, 20_000), 0);
  assert.equal(L.secondsLeft('voting', null, 0), null);
  assert.equal(L.secondsLeft('closed', 10_000, 0), null);
  assert.equal(L.secondsLeft('tiebreak', 10_000, 4_000), 6); // a tiebreaker's timer counts down too
  assert.equal(L.mmss(75), '1:15');
  assert.equal(L.mmss(9), '0:09');
  assert.equal(L.mmss(600), '10:00');
});

test('break length takes 1-90 minutes, the vote timer 0-600 seconds', () => {
  assert.equal(L.cleanBreakMins('10'), 10);
  assert.equal(L.cleanBreakMins(2.6), 3);
  assert.equal(L.cleanBreakMins(0), null);
  assert.equal(L.cleanBreakMins(91), null);
  assert.equal(L.cleanBreakMins('abc'), null);
  assert.equal(L.cleanVoteSecs('0'), 0, '0 = no timer');
  assert.equal(L.cleanVoteSecs('600'), 600);
  assert.equal(L.cleanVoteSecs('601'), null);
  assert.equal(L.cleanVoteSecs(''), null);
  assert.equal(L.cleanVoteSecs('  '), null);
  assert.equal(L.cleanVoteSecs(-5), null);
});

test('intermission says roughly when the show resumes', () => {
  assert.equal(L.resumeText(null), 'in a few minutes');
  assert.equal(L.resumeText(0), 'any moment now');
  assert.equal(L.resumeText(30_000), 'in about a minute');
  assert.equal(L.resumeText(60_000), 'in about a minute');
  assert.equal(L.resumeText(61_000), 'in about 2 minutes');
  assert.equal(L.resumeText(5 * 60_000), 'in about 5 minutes');
});

test('countdown to the show: days, hours or minutes depending on how far off', () => {
  const s = 1000, m = 60 * s, h = 60 * m, d = 24 * h;
  assert.equal(L.untilText(3 * d + 4 * h + 5 * m + 9 * s, 0), '3d 4h 05m');
  assert.equal(L.untilText(2 * h + 5 * m + 9 * s + 999, 0), '2h 05m 09s');
  assert.equal(L.untilText(4 * m + 9 * s, 0), '4:09');
  assert.equal(L.untilText(0, 5000), '0:00', 'never negative');
});

// ---------------------------------------------------------------- flags
test('country codes become flags', () => {
  assert.equal(L.codeToFlag('CA'), '🇨🇦');
  assert.equal(L.codeToFlag('GB'), '🇬🇧');
  assert.ok(L.hasFlag('Toronto 🇨🇦'));
  assert.ok(!L.hasFlag('Toronto, ON'));
});

// ---------------------------------------------------------------- audio balance
test('audio balance: loud clips come down to -20 dB, quiet ones are never pushed up', () => {
  near(L.levelGain(-20, -20), 1);
  near(L.levelGain(-10, -20), 10 ** (-10 / 20));
  near(L.levelGain(0, -20), 0.1);
  near(L.levelGain(-35, -20), 1);
  near(L.levelGain(null, -20), 1, 'not measured yet');
  near(L.levelGain(-Infinity, -20), 1, 'silent clip');
  near(L.manualVol({ a: 0.4 }, 'a'), 0.4);
  near(L.manualVol({}, 'a'), 1);
  near(L.manualVol(undefined, 'a'), 1);
  near(L.manualVol({ a: 1.5 }, 'a'), 1.5); // up to 200%
  near(L.manualVol({ a: 3 }, 'a'), 2);
  near(L.manualVol({ a: -1 }, 'a'), 0);
});

// ---------------------------------------------------------------- pre-show slides
const IDS = ['welcome', 'sponsors', 'singers', 'prizes', 'judges', 'thanks', 'scan'];

test('slide lengths: each its own, else the "all slides" length, 10 by default, never under 3', () => {
  assert.equal(L.slideAll(undefined), 10);
  assert.equal(L.slideAll({ all: 4 }), 4);
  assert.equal(L.slideAll({ all: 1 }), 3);
  assert.equal(L.slideSecs({ all: 4, welcome: 7 }, 'welcome'), 7);
  assert.equal(L.slideSecs({ all: 4, judges: null }, 'judges'), 4);
  assert.equal(L.slideSecs({ all: 4, scan: '' }, 'scan'), 4);
  assert.equal(L.slideSecs({}, 'scan'), 10);
  assert.equal(L.slideSecs({ scan: 2 }, 'scan'), 3);
});

test('slides that are switched off or have nothing to show are skipped; welcome alone if none are left', () => {
  const secs = { all: 4, welcome: 7 };
  const empty = new Set(['thanks']);
  const list = L.cycleList(IDS, ['singers'], (id) => !empty.has(id), (id) => L.slideSecs(secs, id));
  assert.deepEqual(list, [{ id: 'welcome', secs: 7 }, { id: 'sponsors', secs: 4 }, { id: 'prizes', secs: 4 }, { id: 'judges', secs: 4 }, { id: 'scan', secs: 4 }]);
  assert.deepEqual(L.cycleList(IDS, IDS, () => true, () => 5), [{ id: 'welcome', secs: 60 }]);
});

test('the slides run in order, each for its own length, then start over', () => {
  const list = [{ id: 'welcome', secs: 7 }, { id: 'sponsors', secs: 4 }, { id: 'scan', secs: 4 }];
  const at = (t) => L.cycleAt(list, t).id;
  assert.equal(at(0), 'welcome');
  assert.equal(at(6.99), 'welcome');
  assert.equal(at(7), 'sponsors');
  assert.equal(at(10.9), 'sponsors');
  assert.equal(at(11), 'scan');
  assert.equal(at(15), 'welcome', 'starts over');
  assert.equal(at(15 * 100 + 8), 'sponsors');
  assert.equal(at(-1), 'scan', 'a clock slightly behind the host still lands on a slide');
  // Every whole second in two loops lands on the expected slide
  const seq = Array.from({ length: 30 }, (_, t) => at(t));
  assert.deepEqual(seq.slice(0, 15), [...Array(7).fill('welcome'), ...Array(4).fill('sponsors'), ...Array(4).fill('scan')]);
  assert.deepEqual(seq.slice(15), seq.slice(0, 15));
});

test('photo grids: one row up to 5, two up to 10, then three, never wider than the screen', () => {
  assert.match(L.circleGrid(3, 30), /^--cols:3;--d:min\(30vh/);
  assert.match(L.circleGrid(8, 30), /^--cols:4;--d:min\(16\.5vh/);
  assert.match(L.circleGrid(14, 30), /^--cols:5;--d:min\(11\.4vh/);
  assert.match(L.circleGrid(31, 30), /^--cols:11;/);
  assert.match(L.circleGrid(6, 30, 7), /^--cols:6;--d:min\(30vh/, 'one row can hold more when asked');
});

test('pre-show controls: pause holds a slide, jumping restarts the loop from that slide', () => {
  const list = [{ id: 'welcome', secs: 10 }, { id: 'sponsors', secs: 5 }, { id: 'scan', secs: 10 }];
  assert.equal(L.cycleOffset(list, 'welcome'), 0);
  assert.equal(L.cycleOffset(list, 'scan'), 15);
  assert.equal(L.cycleOffset(list, 'judges'), null, 'a slide that is off or empty');
  assert.deepEqual(L.cycleState(list, 12.5, null), { id: 'sponsors', secs: 5, into: 0.5, paused: false });
  assert.deepEqual(L.cycleState(list, 12.5, 'scan'), { id: 'scan', secs: 10, into: 0, paused: true });
  assert.equal(L.cycleState(list, 12.5, 'judges').id, 'sponsors', 'paused on a slide that has since been switched off: keeps going');
  assert.equal(L.cycleState(list, 25, null).id, 'welcome');
  // Jump to "scan" at 100s: the loop now starts 15s earlier, so scan is on, from its start
  const start = L.cycleStartFor(list, 'scan', 100_000);
  assert.equal(start, 85_000);
  assert.deepEqual(L.cycleState(list, (100_000 - start) / 1000, null), { id: 'scan', secs: 10, into: 0, paused: false });
  assert.equal(L.cycleStartFor(list, 'sponsors', 100_000, 500), 95_000, 'fast test clock');
});

test('singerShape: symmetrical rows that use the width, every singer placed once', () => {
  for (const n of [1, 5, 14, 16, 28, 32, 36, 48]) {
    const s = L.singerShape(n, 1766, 600);
    assert.equal(s.spots.length, n, `${n} singers placed`);
    assert.deepEqual(s.rows, [...s.rows].reverse(), `${n}: rows mirror top to bottom`);
    for (const [x, y] of s.spots) {
      assert.ok(x - s.d / 2 >= -0.5 && x + s.d / 2 <= 1766.5 && y - s.d / 2 >= -0.5 && y + s.d / 2 <= 600.5, `${n}: inside the box`);
    }
  }
  assert.deepEqual(L.singerShape(32, 1766, 600).rows, [11, 10, 11], '32 singers: about 10 a row, offset');
  assert.equal(L.singerShape(0, 100, 100), null);
});

test('backup: timestamps survive a round trip through JSON', () => {
  const ts = (ms) => ({ toMillis: () => ms, ms });
  const doc = { at: ts(1700000000000), list: [{ when: ts(5) }], name: 'A', n: 3, none: null };
  const json = JSON.parse(JSON.stringify(L.toBackup(doc)));
  assert.deepEqual(json, { at: { $ts: 1700000000000 }, list: [{ when: { $ts: 5 } }], name: 'A', n: 3, none: null });
  const back = L.fromBackup(json, (ms) => ({ ms }));
  assert.deepEqual(back, { at: { ms: 1700000000000 }, list: [{ when: { ms: 5 } }], name: 'A', n: 3, none: null });
  assert.ok(!L.BACKUP_RESTORE.includes('voiceVotes'), 'votes are never written back');
});

test('singerRings: bigger photos than rows, mirrored both ways, inner photos on top', () => {
  for (const [W, H] of [[1766, 600], [1472, 690], [1180, 560]]) {
    for (const n of [10, 16, 24, 31, 32, 40]) {
      const s = L.singerRings(n, W, H);
      assert.equal(s.spots.length, n, `${n} singers placed`);
      const has = (x, y) => s.spots.some(([a, b]) => Math.abs(a - x) < 0.01 && Math.abs(b - y) < 0.01);
      for (const [x, y] of s.spots) {
        assert.ok(has(W - x, y) && has(x, H - y), `${n} at ${W}x${H}: mirrored`);
        assert.ok(x - s.d / 2 >= -0.5 && x + s.d / 2 <= W + 0.5 && y - s.d / 2 >= -0.5 && y + s.d / 2 <= H + 0.5, 'inside the box');
      }
      // Along the middle line, the photo nearest the centre belongs to the innermost ring: the top layer
      const mid = s.spots.filter((p) => Math.abs(p[1] - H / 2) < 1).reduce((m, p) => (Math.abs(p[0] - W / 2) < Math.abs(m[0] - W / 2) ? p : m));
      assert.equal(mid[2], Math.max(...s.spots.map((p) => p[2])), 'inner photos are on the top layer');
    }
  }
  assert.ok(L.singerRings(32, 1766, 600).d > L.singerShape(32, 1766, 600).d * 1.1, '32 singers: bigger than in rows');
});

test('scores are never rounded before ranking: 9.178233 beats 9.175 even though both show as 9.18', () => {
  const voters = new Set(['a', 'b', 'c']);
  const s = L.scoreFor('p', { votes: [{ pid: 'p', uid: 'a', score: 9 }, { pid: 'p', uid: 'b', score: 9 }, { pid: 'p', uid: 'c', score: 10 }], voters, audienceWeight: 1 });
  assert.equal(s.audienceAvg, 28 / 3); // the exact average, not 9.33
  const ranked = [{ p: { name: 'A' }, s: { final: 9.178233, complete: true } }, { p: { name: 'B' }, s: { final: 9.175, complete: true } }];
  assert.match(L.finaleWarnings(ranked, false)[0], /^Tie for 1st on screen: A and B both show 9\.18, but A is ahead/);
});

test('a judge with two score docs (one entered by the host): the newest counts', () => {
  const t = (ms) => ({ toMillis: () => ms });
  const judges = [{ email: 'j@x.ca', name: 'J' }];
  const jscores = [{ pid: 'p', email: 'j@x.ca', score: 4, at: t(1000) }, { pid: 'p', email: 'j@x.ca', score: 8, at: t(2000) }];
  assert.equal(L.scoreFor('p', { jscores, judges, voters: new Set(), audienceWeight: 0 }).final, 8);
  assert.equal(L.newest([jscores[1], { score: 5, at: null }]).score, 5); // still saving = newest
});

test('special thanks come straight after "results coming shortly": the heading alone, then one person per click', () => {
  const f = { thanks: [{ id: 'a', title: 'Mike Ouellet', sub: 'for the venue' }, { id: 'b', title: 'Sam' }], top10: [], top5: [], places: ['x', 'y', 'z'] };
  assert.deepEqual(L.finaleSteps(f), ['soon', 'st', 'p3', 'p2', 'p1', 'thanks']);
  assert.equal(L.finaleItems(f, 'st'), 2);
  assert.equal(L.finaleNextLabel(f, 0, 0, () => ''), 'Next: Special thanks');
  assert.equal(L.finaleNextLabel(f, 1, 0, () => ''), 'Special thanks: Mike Ouellet (1 of 2)');
  assert.equal(L.finaleStepLabel(f, 'st', 0), 'Special thanks (just the heading so far)');
  assert.equal(L.finaleStepLabel(f, 'st', 2), 'Special thanks: Sam (2 of 2)');
  assert.deepEqual(L.finaleMove(f, 1, 2, 1), { step: 2, shown: 0 });
  assert.deepEqual(L.finaleSteps({ places: ['x'] }), ['soon', 'p1', 'thanks'], 'no special thanks: no slide');
});

// ---------------------------------------------------------------- teams (duos)
test('a teammate counts as a singer but only the captain\'s act is scored', () => {
  const ps = [{ id: 'a', name: 'Ann Lee' }, { id: 'atm1', name: 'Tom Ray', captain: 'a' }, { id: 'b', name: 'Bo Kim' }, { id: 'c', name: 'Cy', captain: 'gone' }];
  assert.deepEqual(ids(L.acts(ps)), ['a', 'b', 'c']); // a teammate whose captain is gone counts on their own
  assert.deepEqual(ids(L.teammatesOf(ps, 'a')), ['atm1']);
  assert.equal(L.actName(ps, ps[0]), 'Ann Lee & Tom Ray');
  assert.equal(L.actName(ps, ps[2]), 'Bo Kim');
  assert.equal(L.nextPerformer(L.acts(ps), 'a', ['a']).id, 'b');
});

test('the lineup picks up the teams from the singers\' sign-in docs', () => {
  const ps = [{ id: 'a', name: 'Ann' }, { id: 'b', name: 'Bo' }, { id: 'c', name: 'Cy' }];
  // A captain enters someone new: added right after them
  const added = L.syncTeams(ps, [{ email: 'a@x.ca', pid: 'a' }, { email: 't@x.ca', pid: 'atmq1', first: '', last: '', captain: 'a' }]);
  assert.deepEqual(ids(added), ['a', 'atmq1', 'b', 'c']);
  assert.equal(added[1].captain, 'a');
  assert.equal(L.syncTeams(added, [{ pid: 'a' }, { pid: 'atmq1', captain: 'a' }]), null); // nothing changes the second time
  // A captain picks a singer the host had added: they move up after their captain
  const linked = L.syncTeams(ps, [{ pid: 'c', captain: 'a' }]);
  assert.deepEqual(ids(linked), ['a', 'c', 'b']);
  // Unlinked: the one the host added stays (no captain), the one the captain added goes
  const un = L.syncTeams([...added.slice(0, 2), { id: 'b', name: 'Bo', captain: 'a' }, ps[2]], [{ pid: 'b' }]);
  assert.deepEqual(un, ps);
  // A teammate whose captain isn't in the lineup yet waits
  assert.equal(L.syncTeams(ps, [{ pid: 'ztm1', captain: 'z' }]), null);
});

test('intermission time left: minutes and seconds, decimals or 0', () => {
  assert.equal(L.parseBreakLeft('2:30'), 150);
  assert.equal(L.parseBreakLeft('0:45'), 45);
  assert.equal(L.parseBreakLeft('2.5'), 150);
  assert.equal(L.parseBreakLeft('0'), 0);
  assert.equal(L.parseBreakLeft(' 5 '), 300);
  assert.equal(L.parseBreakLeft('91'), null);
  assert.equal(L.parseBreakLeft('2:75'), null);
  assert.equal(L.parseBreakLeft(''), null);
  assert.equal(L.parseBreakLeft('abc'), null);
});

test("singers' countdown spells out days, hours, minutes and seconds", () => {
  const s = 1000, m = 60 * s, h = 60 * m, d = 24 * h;
  assert.equal(L.untilWords(5 * d + 3 * h + 2 * m + 9 * s, 0), '5 Days, 3 Hours, 2 Minutes and 9 Seconds');
  assert.equal(L.untilWords(1 * d + 1 * h + 1 * m + 1 * s + 500, 0), '1 Day, 1 Hour, 1 Minute and 1 Second');
  assert.equal(L.untilWords(2 * d + 5 * s, 0), '2 Days, 0 Hours, 0 Minutes and 5 Seconds', 'zeros after the first unit stay');
  assert.equal(L.untilWords(3 * m + 4 * s, 0), '3 Minutes and 4 Seconds', 'leading zero units are left out');
  assert.equal(L.untilWords(9 * s, 0), '9 Seconds');
  assert.equal(L.untilWords(0, 5000), '0 Seconds', 'never negative');
});

test('a walk-on start time can be typed as minutes:seconds or seconds', () => {
  assert.equal(L.parseClipTime('1:23.5'), 83.5);
  assert.equal(L.parseClipTime(' 0:05 '), 5);
  assert.equal(L.parseClipTime('83.5'), 83.5);
  assert.equal(L.parseClipTime('12'), 12);
  assert.equal(L.parseClipTime('2:'), null);
  assert.equal(L.parseClipTime('1:75'), null);
  assert.equal(L.parseClipTime('abc'), null);
  assert.equal(L.parseClipTime(''), null);
});

// ---------------------------------------------------------------- show order
test('song lengths: the host\'s, else the one looked up, else a 4-minute estimate', () => {
  const so = { lens: { a: 200 }, auto: { a: { secs: 150 }, b: { k: 'x', secs: 210 } } };
  assert.deepEqual(L.songSecs(so, 'a'), { secs: 200, from: 'host' });
  assert.deepEqual(L.songSecs(so, 'b'), { secs: 210, from: 'found' });
  assert.deepEqual(L.songSecs(so, 'c'), { secs: L.UNKNOWN_SONG, from: 'guess' });
  assert.equal(L.tempoSecs(220, 10), 200, '10% faster is shorter');
  assert.equal(L.tempoSecs(180, -10), 200);
  assert.equal(L.tempoSecs(180, 0), 180);
});

test('the schedule adds each transition, song and intermission in order', () => {
  const so = { gap: 120, gaps: { b: 60 }, lens: { a: 200, b: 180, c: 240 }, breaks: { b: 15 } };
  const { rows, end } = L.buildSchedule(['a', 'b', 'c'], so, 1000000);
  assert.equal(rows[0].start, 1000000 + 120000, 'the first act waits one transition');
  assert.equal(rows[0].end, rows[0].start + 200000);
  assert.equal(rows[1].start, rows[0].end + 60000, "b's own transition");
  assert.deepEqual(rows[1].brk, { mins: 15, start: rows[1].end, end: rows[1].end + 15 * 60000 });
  assert.equal(rows[2].start, rows[1].brk.end + 120000, 'after the intermission, the default transition');
  assert.equal(end, rows[2].end + 5 * 60000, 'then the results and ending');
  assert.equal(L.buildSchedule(['a'], {}).rows[0].gap, L.DEFAULT_GAP, '3 minutes unless changed');
  assert.equal(L.buildSchedule(['a'], { gap: 0 }).rows[0].gap, 0, 'a zero transition is allowed');
});

test('ahead or behind schedule, to the nearest minute', () => {
  assert.deepEqual(L.scheduleStatus(-45), { cls: 'ahead', text: '1 min ahead of schedule' });
  assert.deepEqual(L.scheduleStatus(29), { cls: 'on', text: 'On schedule' });
  assert.deepEqual(L.scheduleStatus(-29), { cls: 'on', text: 'On schedule' });
  assert.deepEqual(L.scheduleStatus(150), { cls: 'behind', text: '3 min behind schedule' });
  assert.equal(L.clock(185), '3:05');
  assert.equal(L.clock(3725), '1:02:05');
});

test('random running order: beginning, half the no-preference acts, middle, the other half, end', () => {
  assert.equal(L.timingGroup('Near the beginning of the event'), 1);
  assert.equal(L.timingGroup('In the middle of the event'), 2);
  assert.equal(L.timingGroup('Near the end of the event'), 3);
  for (const x of ["I don't care", '', undefined, 'After my friend']) assert.equal(L.timingGroup(x), 0); // no answer or "Other": no preference
  const acts = [
    ...['b1', 'b2', 'b3'].map((id) => ({ id, timing: 'Near the beginning of the event', secs: 200 })),
    ...['m1', 'm2'].map((id) => ({ id, timing: 'In the middle of the event', secs: 200 })),
    ...['e1', 'e2'].map((id) => ({ id, timing: 'Near the end of the event', secs: 200 })),
    { id: 'n1', timing: "I don't care", secs: 300 }, { id: 'n2', timing: '', secs: 100 }, { id: 'n3', secs: 200 }, { id: 'n4', timing: 'Other thing', secs: 200 },
  ];
  const seen = new Set();
  for (let k = 0; k < 50; k++) {
    const order = L.preferenceOrder(acts);
    assert.deepEqual([...order].sort(), acts.map((a) => a.id).sort(), 'every act once');
    const pos = (p) => order.map((id, i) => (id.startsWith(p) ? i : -1)).filter((i) => i >= 0);
    const [b, m, e] = [pos('b'), pos('m'), pos('e')];
    assert.ok(Math.max(...b) < Math.min(...m) && Math.max(...m) < Math.min(...e), 'groups in order');
    const before = order.slice(Math.max(...b) + 1, Math.min(...m)), after = order.slice(Math.max(...m) + 1, Math.min(...e));
    const secs = (list) => list.reduce((s, id) => s + acts.find((a) => a.id === id).secs, 0);
    assert.equal(before.length + after.length, 4, 'the no-preference acts sit between the groups');
    assert.equal(secs(before), secs(after), 'split evenly by song time (400 each)');
    seen.add(order.join());
  }
  assert.ok(seen.size > 10, 'random each time');
});

test('countedVotes leaves out single votes and whole voters', () => {
  const votes = [{ pid: 'p1', uid: 'a', score: 9 }, { pid: 'p2', uid: 'a', score: 3 }, { pid: 'p1', uid: 'b', score: 7 }, { pid: 'p2', uid: 'c', score: 5 }];
  assert.deepEqual(L.countedVotes(votes), votes);
  assert.deepEqual(L.countedVotes(votes, { ignoredVotes: ['p2_a'] }).map((v) => `${v.pid}_${v.uid}`), ['p1_a', 'p1_b', 'p2_c']);
  assert.deepEqual(L.countedVotes(votes, { ignoredVoters: ['a'] }).map((v) => `${v.pid}_${v.uid}`), ['p1_b', 'p2_c']);
  assert.deepEqual(L.countedVotes(votes, { ignoredVotes: ['p1_b'], ignoredVoters: ['c'] }).map((v) => `${v.pid}_${v.uid}`), ['p1_a', 'p2_a']);
  // left out of the score too
  const voters = new Set(['a', 'b', 'c']);
  const s = L.scoreFor('p1', { votes: L.countedVotes(votes, { ignoredVotes: ['p1_a'] }), judges: [], audienceWeight: 1, voters });
  assert.equal(s.audienceAvg, 7);
  assert.equal(s.audienceVotes, 1);
});

test('durText: total show time in hours and minutes', () => {
  assert.equal(L.durText((3 * 60 + 42) * 60000), '3h 42m');
  assert.equal(L.durText(3 * 3600000), '3h');
  assert.equal(L.durText(42 * 60000 + 29000), '42m');
  assert.equal(L.durText(59 * 60000 + 31000), '1h', 'rounds to the nearest minute');
  assert.equal(L.durText(0), '0m');
});

test('buildSchedule ends with the results and ending (5 minutes unless set)', () => {
  const so = { gap: 60, lens: { a: 180, b: 240 } };
  const { rows, finale, end } = L.buildSchedule(['a', 'b'], so, 0);
  assert.equal(finale.start, rows[1].end);
  assert.equal(finale.mins, 5);
  assert.equal(end, rows[1].end + 5 * 60000);
  assert.equal(L.buildSchedule(['a', 'b'], { ...so, finaleMins: 12 }, 0).finale.mins, 12);
  assert.equal(L.buildSchedule(['a', 'b'], { ...so, finaleMins: 0 }, 0).end, rows[1].end, 'zero is allowed');
  assert.equal(L.finaleMins({ finaleMins: 'x' }), 5);
});

test('timeRange: one AM/PM when both are the same', () => {
  const at = (h, m) => new Date(2026, 11, 15, h, m).getTime();
  assert.equal(L.timeRange(at(19, 0), at(22, 45)), '7:00–10:45 PM');
  assert.equal(L.timeRange(at(11, 30), at(14, 15)), '11:30 AM–2:15 PM');
  assert.equal(L.timeRange(at(12, 5), at(12, 50)), '12:05–12:50 PM');
});

test('liveSchedule re-estimates what is still to come from now', () => {
  const M = 60000, so = { gap: 60, lens: { a: 180, b: 180, c: 180 }, breaks: { b: 15 } };
  const ids = ['a', 'b', 'c'], start = 0;
  // b singing, started 1 min ago: song ends in 2 min, then the intermission is next
  let now = 100 * M;
  let s = L.liveSchedule(ids, so, start, { opened: ['a', 'b'], current: 'b', phase: 'performing', performAt: now - M }, now);
  assert.deepEqual(s.next, { brk: 'b' });
  assert.equal(s.rows[1].brk.start, now + 2 * M);
  assert.equal(s.rows[2].start, now + 2 * M + 15 * M + M);
  assert.equal(s.finale.start, s.rows[2].end);
  // voting on b: the intermission starts no earlier than now
  s = L.liveSchedule(ids, so, start, { opened: ['a', 'b'], current: 'b', phase: 'voting', votingAt: now - 2 * M }, now);
  assert.equal(s.rows[1].brk.start, now);
  // on the intermission, 5 min left: c is next, after it plus the transition
  s = L.liveSchedule(ids, so, start, { opened: ['a', 'b'], phase: 'intermission', resumeAt: now + 5 * M, breakAfter: 'b' }, now);
  assert.deepEqual(s.next, { act: 'c' });
  assert.equal(s.rows[2].start, now + 6 * M);
  // stage cleared after the intermission: c next, starting about now
  s = L.liveSchedule(ids, so, start, { opened: ['a', 'b'], phase: 'between', breakAfter: 'b' }, now);
  assert.deepEqual(s.next, { act: 'c' });
  assert.equal(s.rows[2].start, now);
  // before anyone sings and before the planned start: the plan as it is
  s = L.liveSchedule(ids, so, 10 * M, { opened: [] }, 0);
  assert.equal(s.rows[0].start, L.buildSchedule(ids, so, 10 * M).rows[0].start);
});
