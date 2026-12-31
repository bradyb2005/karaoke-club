// Best performance voting at regular events (events/vote-logic.js) and the Firestore rules that guard it
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as V from '../events/vote-logic.js';

const RULES = readFileSync(new URL('../misc/firestore.rules', import.meta.url), 'utf8');
const block = (from) => RULES.slice(RULES.indexOf(from), RULES.indexOf('\n    }', RULES.indexOf(from)));
const r = (id, performers, extra = {}) => ({ id, performers, names: performers, song: id, artist: 'A', status: 'queued', ...extra });

test('voting settings and judges are cleaned before saving', () => {
  assert.deepEqual(V.cleanVoting(), { secs: 60, audience: 1 });
  assert.deepEqual(V.cleanVoting({ secs: '0', audience: '2.5' }), { secs: 0, audience: 2.5 }); // 0 = until the host closes it
  assert.deepEqual(V.cleanVoting({ secs: 9999, audience: -3 }), { secs: 600, audience: 0 });
  assert.deepEqual(V.cleanVoting({ secs: '', audience: '' }), { secs: 60, audience: 1 });
  assert.deepEqual(V.cleanJudges([{ id: 't1', name: ' Amy ', weight: '2' }, { name: 'no id' }, null]), [{ id: 't1', name: 'Amy', weight: 2 }]);
  assert.equal(V.cleanJudges(Array.from({ length: 20 }, (_, i) => ({ id: `t${i}` }))).length, V.MAX_JUDGES);
  assert.deepEqual(V.weightShares({ audience: 2 }, [{ id: 'a', weight: 1 }, { id: 'b', weight: 1 }]), { audience: 50, a: 25, b: 25 });
  assert.deepEqual(V.weightShares({ audience: 0 }, []), { audience: 0 });
});

test('only a singer\'s first solo song is voted on', () => {
  const reqs = [r('a', ['amy']), r('b', ['amy', 'bo']), r('c', ['amy']), r('d', ['bo'])];
  assert.equal(V.voteFor(reqs[0], reqs, []), 'ok');
  assert.equal(V.voteFor(reqs[1], reqs, []), 'duet');
  assert.equal(V.voteFor(reqs[2], reqs, ['a']), 'repeat'); // Amy's voted song was "a"
  assert.equal(V.voteFor(reqs[0], reqs, ['a']), 'ok'); // the voted song itself (reopening)
  assert.equal(V.voteFor(reqs[3], reqs, ['a']), 'ok'); // a duet first doesn't use up Bo's vote
  assert.equal(V.voteFor(null, reqs, []), 'duet');
  assert.ok(V.VOTE_WHY.duet && V.VOTE_WHY.repeat);
});

test('the vote is open until its time runs out or the host closes it', () => {
  assert.deepEqual(V.voteState(null, 0), { rid: null, open: false, left: null });
  assert.deepEqual(V.voteState({ rid: 'a', open: true, endsAt: 60_000 }, 15_500), { rid: 'a', open: true, left: 45 });
  assert.deepEqual(V.voteState({ rid: 'a', open: true, endsAt: { toMillis: () => 60_000 } }, 60_000), { rid: 'a', open: false, left: null });
  assert.deepEqual(V.voteState({ rid: 'a', open: false, endsAt: 60_000 }, 1), { rid: 'a', open: false, left: null });
  assert.deepEqual(V.voteState({ rid: 'a', open: true, endsAt: null }, 1e12), { rid: 'a', open: true, left: null }); // no timer
  assert.equal(V.voteEnds(60, 1000), 61_000);
  assert.equal(V.voteEnds(0, 1000), null);
  assert.equal(V.clock(75), '1:15');
});

test('judges added for one event: checked, and never saved with their email in the event', () => {
  const ok = { name: 'Sam', email: ' Sam@Gmail.com ' }, id = V.guestJudgeId();
  assert.equal(V.guestJudgeProblem(ok), '');
  assert.match(V.guestJudgeProblem({ ...ok, name: ' ' }), /name/);
  for (const email of ['', 'sam', 'a/b@gmail.com']) assert.match(V.guestJudgeProblem({ ...ok, email }), /Google email/);
  assert.match(V.guestJudgeProblem(ok, [], new Map([['sam@gmail.com', 'Bo']])), /Bo already/);
  assert.match(V.guestJudgeProblem(ok, [], new Map(), new Map([['sam@gmail.com', 'Amy']])), /Amy.*tick them/);
  assert.match(V.guestJudgeProblem(ok, Array(V.MAX_JUDGES).fill({})), /up to 12/);
  assert.ok(V.isGuestJudge({ id }) && !V.isGuestJudge({ id: 'team1' }) && !id.includes('_')); // ids join score ids with _
  assert.deepEqual(V.cleanJudges([{ id, name: 'Sam', email: 'x@y.ca' }]), [{ id, name: 'Sam', weight: 1 }]);
});
test('who may judge: known emails win, unknown ones keep the access they had', () => {
  const js = [{ id: 'a' }, { id: 'guest-1' }, { id: 'none' }];
  const m = V.judgeAccess(js, new Map([['a', 'new@x.ca']]), [{ email: 'old@x.ca', id: 'a' }, { email: 'g@x.ca', id: 'guest-1' }]);
  assert.deepEqual([...m].map(([em, j]) => [em, j.id]), [['new@x.ca', 'a'], ['g@x.ca', 'guest-1']]);
});
test('scores: the audience counts as one judge, weighted; skipped judges and checked-out voters don\'t count', () => {
  const voters = new Set(['u1', 'u2', 'u3']);
  const votes = [{ rid: 'a', uid: 'u1', score: 8 }, { rid: 'a', uid: 'u2', score: 10 }, { rid: 'a', uid: 'gone', score: 1 }, { rid: 'b', uid: 'u1', score: 5 }, { rid: 'a', uid: 'u3', score: 0 }];
  const judges = [{ id: 'j1', name: 'Amy', weight: 1 }, { id: 'j2', name: 'Bo', weight: 2 }];
  const scores = [{ rid: 'a', jid: 'j1', score: 6, note: 'nice' }, { rid: 'b', jid: 'j2', score: 9 }];
  const s = V.scoreFor('a', { votes, scores, judges, voting: { audience: 1 }, voters });
  assert.equal(s.audienceAvg, 9); // u3's 0 isn't a valid vote, "gone" checked out
  assert.equal(s.audienceVotes, 2);
  assert.deepEqual(s.judges.map((j) => j.score), [6, null]); // Bo skipped "a"
  assert.equal(s.judges[0].note, 'nice');
  assert.equal(s.final, (9 + 6) / 2);
  assert.equal(V.scoreFor('b', { votes, scores, judges, voting: { audience: 1 }, voters }).final, (5 + 2 * 9) / 3);
  assert.equal(V.scoreFor('c', { votes, scores, judges, voters }).final, null);
  assert.equal(V.scoreFor('a', { votes, voters }).final, 9); // no judges: the audience's average
  assert.deepEqual(V.voteCounts(votes, 'a', voters).slice(8), [1, 0, 1]);
});

test('ranking: best first, the audience breaks ties, then who sang first; removed songs left out', () => {
  const reqs = [r('a', ['1']), r('b', ['2']), r('c', ['3']), r('d', ['4'])];
  const S = { a: { final: 7, audienceAvg: 7 }, b: { final: 9, audienceAvg: 6 }, c: { final: 7, audienceAvg: 8 }, d: { final: null, audienceAvg: null }, e: { final: 10 } };
  assert.deepEqual(V.ranking(['a', 'b', 'c', 'd', 'e'], reqs, (id) => S[id]).map((x) => x.r.id), ['b', 'c', 'a', 'd']);
  assert.deepEqual(V.ranking(['c', 'a'], reqs, () => ({ final: 5, audienceAvg: 5 })).map((x) => x.r.id), ['c', 'a']);
});

test('judges type a score 0-10, or nothing to skip', () => {
  assert.equal(V.parseScore('8.5'), 8.5);
  assert.equal(V.parseScore(' 0 '), 0);
  assert.equal(V.parseScore(''), '');
  assert.equal(V.parseScore('11'), null);
  assert.equal(V.parseScore('abc'), null);
  assert.equal(V.parseScore('7.25'), 7.3);
  assert.equal(V.fmtScore(null), '–');
  assert.equal(V.fmtScore(8.456, 2), '8.46');
});

test('the big screen shows the vote between songs while it\'s open', () => {
  const reqs = [r('a', ['1'], { status: 'sung' }), r('b', ['2'])], between = { kind: 'between', next: reqs[1] };
  const live = { vote: { rid: 'a', open: true, endsAt: 30_000 } };
  assert.deepEqual(V.withVote(between, live, reqs, 0), { kind: 'vote', r: reqs[0], next: reqs[1], left: 30 });
  assert.equal(V.withVote(between, live, reqs, 30_000), between); // time's up
  const now = { kind: 'now', cur: reqs[1] };
  assert.equal(V.withVote(now, live, reqs, 0), now); // someone else is singing: they come first
  // The Voice's way: voting on the singer still on stage shows the vote
  const onStage = { kind: 'now', cur: reqs[0], next: reqs[1] };
  assert.equal(V.withVote(onStage, live, reqs, 0).kind, 'vote');
  assert.equal(V.withVote(between, { vote: { rid: 'gone', open: true } }, reqs, 0), between);
});

test('Firestore rules: votes, judges and their scores', () => {
  const votes = block('match /clubEvents/{eid}/votes/{vid}');
  assert.match(votes, /checkedIn\(eid\)/);
  assert.match(votes, /vid == request\.resource\.data\.rid \+ '_' \+ request\.auth\.uid/);
  assert.match(votes, /score >= 1 && request\.resource\.data\.score <= 10/);
  assert.match(votes, /eventVote\(eid\)\.get\('open', false\) == true/);
  assert.match(votes, /eventVote\(eid\)\.get\('rid', ''\) == request\.resource\.data\.rid/);
  assert.match(votes, /!\(request\.auth\.uid in get\(.*requests\/\$\(request\.resource\.data\.rid\)\)\.data\.performers\)/); // not for yourself
  assert.match(votes, /allow list: if isClubOrganizer\(\);/); // guests can't read others' votes
  const scores = block('match /clubEvents/{eid}/scores/{sid}');
  assert.match(scores, /eventJudge\(eid\)/);
  assert.match(scores, /request\.resource\.data\.jid == judgeOf\(eid\)/);
  assert.match(scores, /request\.resource\.data\.rid in eventLive\(eid\)\.get\('voted', \[\]\)/);
  assert.match(scores, /score >= 0 && request\.resource\.data\.score <= 10/);
  const judges = block('match /clubEvents/{eid}/judges/{email}');
  assert.match(judges, /allow read: if isClubOrganizer\(\) \|\| \(signedInEmail\(\) && request\.auth\.token\.email\.lower\(\) == email\)/);
  assert.match(judges, /allow write: if isClubOrganizer\(\);/);
  assert.match(block('match /clubEvents/{eid}/requests/{rid}'), /allow read: if isClubOrganizer\(\) \|\| checkedIn\(eid\) \|\| eventJudge\(eid\);/);
  assert.match(RULES, /'published', 'testing', 'voting', 'judges',/); // okClubEvent allows the voting settings
});

test('the host\'s queue marks the songs that will be voted on', () => {
  const reqs = [r('a', ['amy'], { status: 'sung' }), r('b', ['bo']), r('c', ['amy']), r('d', ['bo']), r('e', ['cy', 'bo'])];
  assert.deepEqual([...V.willVote([reqs[1], reqs[2], reqs[3], reqs[4]], reqs, ['a'])], ['b']); // c: Amy already had hers; d: Bo's second
});

test('the winner reveal: soon, 3rd, 2nd, 1st, thank you; one click shows the slide, the next who won it', () => {
  const places = ['a', 'b', 'c'], nm = (rid) => rid.toUpperCase();
  assert.deepEqual(V.revealSteps(places), ['soon', 'p3', 'p2', 'p1', 'thanks']);
  assert.deepEqual(V.revealSteps(['a']), ['soon', 'p1', 'thanks']);
  let at = { step: 0, shown: 0 };
  const seen = [];
  while (at) { seen.push(V.revealNow(places, at.step, at.shown, nm)); at = V.revealMove(places, at.step, at.shown, 1); }
  assert.deepEqual(seen, ['Results coming shortly', '3rd place (winner hidden)', '3rd place: C', '2nd place (winner hidden)', '2nd place: B',
    '1st place (winner hidden)', '1st place: A', 'Thank you for coming']);
  assert.equal(V.revealMove(places, 0, 0, -1), null);
  assert.deepEqual(V.revealMove(places, 2, 0, -1), { step: 1, shown: 1 }); // back from 2nd's slide: 3rd with its winner shown
  assert.equal(V.revealNext(places, 0, 0, nm), 'Next: 3rd place slide');
  assert.equal(V.revealNext(places, 1, 0, nm), 'Reveal 3rd place: C');
  assert.equal(V.revealNext(places, 3, 1, nm), 'Next: Thank you slide');
  assert.equal(V.revealNext(places, 4, 0, nm), '');
  assert.equal(V.revealRid(places, 'p2'), 'b');
  assert.ok(!V.winnerOut(places, 3, 0) && V.winnerOut(places, 3, 1) && V.winnerOut(places, 4, 0));
});

test('the reveal locks in the top 3 with scores and warns about ties, missing scores and an open vote', () => {
  const rk = (id, final, aud = final) => ({ r: { id, names: [id] }, s: { final, audienceAvg: aud } });
  const ranked = [rk('a', 9), rk('b', 8, 7), rk('c', 8, 6), rk('d', null)];
  assert.deepEqual(V.revealPlaces(ranked), ['a', 'b', 'c']);
  assert.deepEqual(V.revealPlaces([rk('a', null)]), []);
  const w = V.revealWarnings(ranked, true);
  assert.ok(w.some((x) => /No votes or scores yet for: d/.test(x)));
  assert.ok(w.some((x) => /Tie for 2nd: b and c \(8\.00\)\. The audience's average decides it/.test(x)));
  assert.ok(w.some((x) => /still open/.test(x)));
  assert.deepEqual(V.revealWarnings([rk('a', 9), rk('b', 8), rk('c', 7)], false), []);
  assert.ok(V.revealWarnings([rk('a', 9)], false).some((x) => /Fewer than 3/.test(x)));
});

test('Firestore rules: the reveal\'s locked-in results are for organizers only', () => {
  assert.match(block('match /clubEvents/{eid}/private/{doc}'), /allow read, write: if isClubOrganizer\(\);\s*$/);
});

test('best dressed: picks from checked-in guests for the shortlist count, not for yourself; most picks wins, then who uploaded first', () => {
  const short = [{ uid: 'a', name: 'Amy', at: 2 }, { uid: 'b', name: 'Bo', at: 1 }, { uid: 'c', name: 'Cy', at: 3 }];
  const voters = new Set(['a', 'b', 'c', 'd', 'e']);
  const votes = [{ uid: 'd', pick: 'a' }, { uid: 'e', pick: 'b' }, { uid: 'a', pick: 'a' }, { uid: 'gone', pick: 'c' }, { uid: 'c', pick: 'x' }];
  const n = V.dressedCounts(votes, short, voters);
  assert.deepEqual([...n], [['a', 1], ['b', 1], ['c', 0]]);
  const r = V.dressedRanking(short, n);
  assert.deepEqual(r.map((x) => x.o.uid), ['b', 'a', 'c']); // tie: Bo uploaded first
  assert.ok(V.dressedWarnings(r, true).some((w) => /Tie for best dressed: Bo, Amy \(1 each\)/.test(w)));
  assert.ok(V.dressedWarnings(r, true).some((w) => /still open/.test(w)));
  assert.ok(V.dressedWarnings(V.dressedRanking(short, new Map()), false).some((w) => /left out/.test(w)));
  assert.deepEqual(V.dressedWarnings([{ o: short[0], n: 3 }, { o: short[1], n: 1 }], false), []);
});

test('the reveal with best dressed: its slide comes first; the song plays on the last winner', () => {
  const lock = { places: ['a', 'b'], dressed: 'u1', dressedName: 'Amy B.' }, nm = (rid) => rid.toUpperCase();
  assert.deepEqual(V.revealSteps(lock), ['soon', 'bd', 'p2', 'p1', 'thanks']);
  assert.equal(V.revealNext(lock, 0, 0, nm), 'Next: Best dressed slide');
  assert.equal(V.revealNext(lock, 1, 0, nm), 'Reveal best dressed: Amy B.');
  assert.equal(V.revealNow(lock, 1, 1, nm), 'Best dressed: Amy B.');
  assert.ok(!V.winnerOut(lock, 1, 1) && V.winnerOut(lock, 3, 1));
  const only = { places: [], dressed: 'u1', dressedName: 'Amy B.' };
  assert.deepEqual(V.revealSteps(only), ['soon', 'bd', 'thanks']);
  assert.ok(V.winnerOut(only, 1, 1)); // no performance prize: best dressed is the big one
  assert.deepEqual(V.revealMove(only, 1, 1, 1), { step: 2, shown: 0 });
});

test('the big screen shows the best dressed vote between songs', () => {
  const between = { kind: 'between', next: null }, live = { dressed: { open: true, endsAt: null } }, short = [{ uid: 'a' }];
  assert.equal(V.withDressed(between, live, short, 0).kind, 'dressed');
  assert.equal(V.withDressed(between, { dressed: { open: false } }, short, 0), between);
  assert.equal(V.withDressed(between, live, [], 0), between);
  assert.equal(V.withDressed({ kind: 'vote' }, live, short, 0).kind, 'vote');
  assert.equal(V.withDressed(between, { dressed: { open: true, endsAt: 1000 } }, short, 999).left, 1);
});

test('Firestore rules: outfit photos and best dressed votes', () => {
  const o = block('match /clubEvents/{eid}/outfits/{uid}');
  assert.match(o, /allow read: if isSelf\(uid\) \|\| isClubOrganizer\(\) \|\| \(checkedIn\(eid\) && resource\.data\.shortlisted == true\);/);
  assert.match(o, /hasOnly\(\['photo', 'name', 'at'\]\)/); // a guest can't shortlist themselves
  assert.match(o, /dressedLive\(eid\)\.get\('locked', false\) != true/);
  assert.match(o, /photo\.size\(\) <= 300000/);
  const v = block('match /clubEvents/{eid}/dressedVotes/{uid}');
  assert.match(v, /request\.resource\.data\.pick != uid/);
  assert.match(v, /outfits\/\$\(request\.resource\.data\.pick\)\)\.data\.get\('shortlisted', false\) == true/);
  assert.match(v, /dressedLive\(eid\)\.get\('open', false\) == true/);
  assert.match(v, /allow list: if isClubOrganizer\(\);/);
});

test('the celebration song: the event\'s upload, else The Voice\'s', () => {
  const up = { url: 'https://firebasestorage.googleapis.com/v0/b/x/o/song.mp3?alt=media', name: ' Our song.mp3 ' };
  assert.deepEqual(V.cleanSong(up), { url: up.url, name: 'Our song.mp3' });
  assert.equal(V.cleanSong({ url: 'https://evil.example/song.mp3' }), null);
  assert.equal(V.cleanSong(null), null);
  assert.equal(V.songSrc({ song: up }, '/x.mp3'), up.url);
  assert.equal(V.songSrc({}, '/x.mp3'), '/x.mp3');
  const storage = readFileSync(new URL('../misc/storage.rules', import.meta.url), 'utf8');
  const audio = storage.slice(storage.indexOf('match /clubEvents/{eid}/audio/{file}'));
  assert.match(audio, /allow create, update: if isClubOrganizer\(\) && request\.resource\.size < 30 \* 1024 \* 1024 && request\.resource\.contentType\.matches\('audio\/\.\*'\)/);
  assert.match(RULES, /'voting', 'judges', 'song',/);
});

test('the results finale: only the ticked slides, in The Voice\'s order, with Top 10 / Top 5', () => {
  const top = ['a', 'b', 'c', 'd', 'e', 'f', 'g'], lock = { places: ['a', 'b', 'c'], top, slides: ['soon', 'top10', 'top5', 'p3', 'p2', 'p1', 'thanks'] };
  assert.deepEqual(V.revealSteps(lock), ['soon', 'top10', 'top5', 'p3', 'p2', 'p1', 'thanks']);
  assert.deepEqual(V.revealSteps({ ...lock, top: top.slice(0, 4) }), ['soon', 'top5', 'p3', 'p2', 'p1', 'thanks']); // too few for a top 10
  assert.deepEqual(V.revealSteps({ ...lock, slides: ['p1', 'thanks'] }), ['p1', 'thanks']);
  assert.deepEqual(V.revealTop(lock, 'top5'), ['a', 'b', 'c', 'd', 'e']);
  const nm = (rid) => rid.toUpperCase();
  assert.equal(V.revealNow(lock, 1, 0, nm), 'Top 10');
  assert.equal(V.revealNext(lock, 0, 0, nm), 'Next: Top 10');
  assert.equal(V.revealNext(lock, 1, 0, nm), 'Next: Top 5');
  assert.deepEqual(V.revealMove(lock, 1, 0, 1), { step: 2, shown: 0 }); // a top slide has no hidden winner
  assert.ok(V.winnerOut(lock, 5, 1) && !V.winnerOut(lock, 5, 0));
  assert.deepEqual(V.revealSteps(['a']), ['soon', 'p1', 'thanks']); // older locked results: as before
});

test('a typed percent sets the weight, and the others keep theirs', () => {
  const js = ['a', 'b', 'c', 'd'].map((id) => ({ id, weight: 1 }));
  const shares = (w) => V.weightShares({ audience: w.audience }, js.map((j) => ({ ...j, weight: w[j.id] })));
  assert.deepEqual(V.weightsForShare({ audience: 1 }, js, 'audience', 50), { audience: 4, a: 1, b: 1, c: 1, d: 1 });
  assert.deepEqual(shares(V.weightsForShare({ audience: 1 }, js, 'audience', '40')), { audience: 40, a: 15, b: 15, c: 15, d: 15 });
  for (const p of [0, 1, 20, 33, 75, 90, 99]) assert.equal(shares(V.weightsForShare({ audience: 1 }, js, 'a', p)).a, p);
  const big = V.weightsForShare({ audience: 1 }, js, 'audience', 90); // over 10: all scaled down
  assert.ok(Object.values(big).every((w) => w <= 10 && w > 0));
  assert.equal(V.weightsForShare({ audience: 2 }, [], 'audience', 40).audience, 2); // the only one: always 100%
  assert.equal(V.weightsForShare({ audience: 2 }, js, 'audience', '').audience, 2);
});

test('places go on profiles only once 1st is out', () => {
  const lock = { places: ['x', 'y', 'z'], slides: V.FINALE_ORDER }, steps = V.revealSteps(lock), p1 = steps.indexOf('p1');
  assert.equal(V.resultsOut(lock, steps.indexOf('p3'), 1), false);
  assert.equal(V.resultsOut(lock, p1, 0), false);
  assert.equal(V.resultsOut(lock, p1, 1), true);
  assert.equal(V.resultsOut({ places: ['x'], slides: ['soon', 'thanks'] }, 0, 0), false);
  assert.equal(V.resultsOut({ places: ['x'], slides: ['soon', 'thanks'] }, 1, 0), true);
  assert.equal(V.resultsOut({}, 9, 1), false);
  assert.deepEqual(V.placeWinners(lock, [r('x', ['amy']), r('y', ['test-1']), r('z', ['bo'])]), [{ uid: 'amy', place: 1 }, { uid: 'bo', place: 3 }]);
});
