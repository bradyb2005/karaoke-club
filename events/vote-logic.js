// Best performance voting at a regular event (event player, phase 3c piece 2), kept apart from the page so it can be
// tested in a second. Nothing here reads the page, the database or the clock: night.js passes in what each one needs.
//   Only a singer's first solo song is voted on: songs with more than one performer get no vote. Voting on it opens by
//   itself when the host marks it Done, for the event's voting time (0: until the host closes it); the host can close it
//   early or reopen it. The audience scores 1-10; judges (club execs ticked in the event form) score 0-10 with a note and
//   may skip any song. Final score = weighted average of each judge's score and the audience's average, which counts as
//   one judge (like The Voice UBCO).
// Firestore: clubEvents/{eid} { voting: { secs, audience }, judges: [{ id, name, weight }] },
//   clubEvents/{eid}/judges/{email} { id, name } (who may judge, private), clubEventLive/{eid} { vote: { rid, open, endsAt }, voted: [rid] },
//   clubEvents/{eid}/votes/{rid_uid} { rid, uid, score, at }, clubEvents/{eid}/scores/{rid_jid} { rid, jid, uid, score, note, at }.
// Tests: tests/vote.test.js

export const VOTE_SECS = 60, MAX_VOTE_SECS = 600, MAX_JUDGES = 12, NOTE_MAX = 500;
const num = (v, d) => { const n = Number(v); return v === '' || v == null || !Number.isFinite(n) ? d : n; };
const weight = (v) => Math.round(Math.min(10, Math.max(0, num(v, 1))) * 100) / 100;

// What the event saves: the voting time in seconds (0 = until the host closes it) and the audience's weight
export const cleanVoting = (v = {}) => ({ secs: Math.round(Math.min(MAX_VOTE_SECS, Math.max(0, num(v?.secs, VOTE_SECS)))), audience: weight(v?.audience) });
export const cleanJudges = (list = []) => (Array.isArray(list) ? list : []).filter((j) => j && j.id).slice(0, MAX_JUDGES)
  .map((j) => ({ id: String(j.id).slice(0, 40), name: String(j.name || '').trim().slice(0, 80), weight: weight(j.weight) }));
// Each weight as a share of the total, in whole percent: { audience, [judge id]: pct }
export function weightShares(voting = {}, judges = []) {
  const v = cleanVoting(voting), js = cleanJudges(judges), total = v.audience + js.reduce((s, j) => s + j.weight, 0);
  const pct = (w) => (total ? Math.round((w / total) * 100) : 0);
  return { audience: pct(v.audience), ...Object.fromEntries(js.map((j) => [j.id, pct(j.weight)])) };
}

// Is this song voted on? 'ok', 'duet' (more than one singer) or 'repeat' (the singer's voted song was another one)
export function voteFor(req, reqs = [], voted = []) {
  if (!req || req.performers?.length !== 1) return 'duet';
  const p = req.performers[0];
  return voted.some((rid) => rid !== req.id && reqs.find((r) => r.id === rid)?.performers?.[0] === p) ? 'repeat' : 'ok';
}
export const VOTE_WHY = { duet: 'Duets and group songs aren\'t voted on.', repeat: 'Only a singer\'s first solo song is voted on.' };

// The live voting state. vote: clubEventLive.vote; endsAt may be a Firestore Timestamp, a number or missing.
const ms = (t) => (t == null ? null : t.toMillis ? t.toMillis() : Number(t));
export function voteState(vote, now) {
  if (!vote?.rid) return { rid: null, open: false, left: null };
  const end = ms(vote.endsAt), open = !!vote.open && (end == null || now < end);
  return { rid: vote.rid, open, left: open && end != null ? Math.max(0, Math.ceil((end - now) / 1000)) : null };
}
// When it closes, for a vote opened now (null: until the host closes it)
export const voteEnds = (secs, now) => (cleanVoting({ secs }).secs ? now + cleanVoting({ secs }).secs * 1000 : null);
export const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

// The votes that count: from people still checked in (voters: a Set of uids), whole numbers 1-10
const counted = (votes, rid, voters) => votes.filter((v) => v.rid === rid && voters.has(v.uid) && Number.isInteger(v.score) && v.score >= 1 && v.score <= 10);
export function voteCounts(votes, rid, voters) {
  const c = Array(11).fill(0);
  for (const v of counted(votes, rid, voters)) c[v.score]++;
  return c;
}
// One song's scores: the audience's average, each judge's (null if they skipped it) and the final weighted score
export function scoreFor(rid, { votes = [], scores = [], judges = [], voting = {}, voters = new Set() }) {
  const vs = counted(votes, rid, voters), aw = cleanVoting(voting).audience;
  const audienceAvg = vs.length ? vs.reduce((s, v) => s + v.score, 0) / vs.length : null;
  const js = cleanJudges(judges).map((j) => {
    const s = scores.find((x) => x.rid === rid && x.jid === j.id && typeof x.score === 'number');
    return { id: j.id, name: j.name, weight: j.weight, score: s ? s.score : null, note: s?.note || '' };
  });
  let sum = 0, den = 0;
  for (const j of js) if (j.score != null && j.weight > 0) { sum += j.weight * j.score; den += j.weight; }
  if (audienceAvg != null && aw > 0) { sum += aw * audienceAvg; den += aw; }
  return { rid, audienceAvg, audienceVotes: vs.length, judges: js, final: den ? sum / den : null };
}
// The voted songs, best first (the audience's average breaks a tie; then who sang first). Songs since removed are left out.
export function ranking(voted = [], reqs = [], score) {
  return voted.map((rid, i) => ({ r: reqs.find((x) => x.id === rid), i })).filter((x) => x.r).map(({ r, i }) => ({ r, s: score(r.id), i }))
    .sort((a, b) => (b.s.final ?? -1) - (a.s.final ?? -1) || (b.s.audienceAvg ?? -1) - (a.s.audienceAvg ?? -1) || a.i - b.i)
    .map(({ r, s }) => ({ r, s }));
}
// A judge's score as typed: a number 0-10 (halves and tenths are fine), '' to skip, or null if it isn't one
export function parseScore(v) {
  const t = String(v ?? '').trim();
  if (!t) return '';
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 && n <= 10 ? Math.round(n * 10) / 10 : null;
}
export const fmtScore = (n, d = 1) => (n == null ? '–' : Number(n).toFixed(d));
// The big screen (queue-logic.js screenScene) shows the vote between songs while it's open: { kind: 'vote', r, next, left }
export function withVote(scene, live = {}, reqs = [], now = 0) {
  const vs = voteState(live.vote, now), r = vs.open && reqs.find((x) => x.id === vs.rid);
  return scene.kind === 'now' || !r ? scene : { kind: 'vote', r, next: scene.next, left: vs.left };
}
// Which of these songs (on stage, then the queue in order) will be voted on: the ids, for a tag in the host's queue
export function willVote(seq = [], reqs = [], voted = []) {
  const acc = [...voted], out = new Set();
  for (const r of seq) if (r && voteFor(r, reqs, acc) === 'ok') { out.add(r.id); if (!acc.includes(r.id)) acc.push(r.id); }
  return out;
}

// ---- The winner reveal on the big screen (piece 3), only with the Best performance prize.
// The host locks in the top 3 when it starts (clubEvents/{eid}/private/reveal { places: [1st, 2nd, 3rd] }, organizers
// only, so nobody can read the winners early); clubEventLive.reveal { on, step, shown, music } is where the show is.
export const PLACE = { 1: '1st', 2: '2nd', 3: '3rd' };
// The top 3 that have a score (ranked: from ranking())
export const revealPlaces = (ranked = []) => ranked.filter((x) => x.s.final != null).slice(0, 3).map((x) => x.r.id);
// The slides: results coming shortly, 3rd, 2nd, 1st (those there are), thank you
export const revealSteps = (places = []) => ['soon', ...[3, 2, 1].filter((n) => places[n - 1]).map((n) => `p${n}`), 'thanks'];
const items = (step) => (/^p\d$/.test(step) ? 1 : 0);
export const revealRid = (places, step) => (/^p\d$/.test(step || '') ? places[Number(step[1]) - 1] : null);
// One click = the slide, the next click shows who won it. Returns the new { step, shown }, or null at either end.
export function revealMove(places, step, shown, dir) {
  const steps = revealSteps(places);
  let i = Math.min(step || 0, steps.length - 1), k = shown || 0;
  if (dir > 0) {
    if (k < items(steps[i])) k++;
    else if (i + 1 < steps.length) { i++; k = 0; } else return null;
  } else if (k > 0) k--;
  else if (i > 0) { i--; k = items(steps[i]); } else return null;
  return { step: i, shown: k };
}
// What's on screen now, and what the host's next click does. nameOf: rid -> the singer's name
export function revealNow(places, step, shown, nameOf) {
  const s = revealSteps(places)[step || 0];
  if (s === 'soon') return 'Results coming shortly';
  if (s === 'thanks') return 'Thank you for coming';
  const n = Number(s[1]);
  return shown ? `${PLACE[n]} place: ${nameOf(revealRid(places, s))}` : `${PLACE[n]} place (winner hidden)`;
}
export function revealNext(places, step, shown, nameOf) {
  const steps = revealSteps(places), i = step || 0, s = steps[i];
  if ((shown || 0) < items(s)) return `Reveal ${PLACE[s[1]]} place: ${nameOf(revealRid(places, s))}`;
  const n = steps[i + 1];
  return !n ? '' : n === 'thanks' ? 'Next: Thank you slide' : `Next: ${PLACE[n[1]]} place slide`;
}
// 1st place is on screen (or the reveal has moved past it): the celebration song plays
export function winnerOut(places, step, shown) {
  const i = revealSteps(places).indexOf('p1');
  return i >= 0 && ((step || 0) > i || ((step || 0) === i && (shown || 0) > 0));
}
// What the host is warned about before locking in the results (ranked: from ranking(); voteOpen: a vote is still open)
export function revealWarnings(ranked = [], voteOpen = false, nameOf = (r) => r.names?.join(' & ')) {
  const warn = [], none = ranked.filter((x) => x.s.final == null);
  if (none.length) warn.push(`No votes or scores yet for: ${none.map((x) => nameOf(x.r)).join(', ')}.`);
  for (let i = 0; i < Math.min(3, ranked.length - 1); i++) {
    const a = ranked[i], b = ranked[i + 1];
    if (a.s.final != null && b.s.final != null && Math.abs(a.s.final - b.s.final) < 1e-9) {
      warn.push(`Tie for ${PLACE[i + 1]}: ${nameOf(a.r)} and ${nameOf(b.r)} (${fmtScore(a.s.final, 2)}). ${a.s.audienceAvg !== b.s.audienceAvg ? 'The audience\'s average decides it.' : 'Whoever sang first goes ahead.'}`);
    }
  }
  if (ranked.filter((x) => x.s.final != null).length < 3) warn.push('Fewer than 3 singers have scores, so some places will be skipped.');
  if (voteOpen) warn.push('Voting is still open on a song; it will close.');
  return warn;
}
