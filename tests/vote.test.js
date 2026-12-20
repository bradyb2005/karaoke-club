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
  assert.equal(V.withVote(now, live, reqs, 0), now); // someone's singing: they come first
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
