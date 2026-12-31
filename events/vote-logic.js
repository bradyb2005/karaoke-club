// Best performance voting at a regular event (event player, phase 3c piece 2), kept apart from the page so it can be
// tested in a second. Nothing here reads the page, the database or the clock: night.js passes in what each one needs.
//   Only a singer's first solo song is voted on: songs with more than one performer get no vote. Voting on it opens by
//   itself when the host marks it Done, for the event's voting time (0: until the host closes it); the host can close it
//   early or reopen it. The audience scores 1-10; judges (club execs ticked in the event form, or guests added to it) score 0-10 with a note and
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
// Judges added to one event only, by name and Google email (not on Our Team): their id starts with "guest-". The email
// is never in the event itself (anyone can read that), only in its private judges list.
export const isGuestJudge = (j) => String(j?.id || '').startsWith('guest-');
export const guestJudgeId = (rand = Math.random) => `guest-${rand().toString(36).slice(2, 10).padEnd(8, '0')}`;
// What's wrong with a judge being added, or ''. taken: Map of the emails in use → whose; team: the same for Our Team's
export function guestJudgeProblem({ name = '', email = '' } = {}, judges = [], taken = new Map(), team = new Map()) {
  const em = String(email).trim().toLowerCase();
  if (!String(name).trim()) return "Add the judge's name.";
  if (!/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(em)) return 'Add the Google email they sign in with.';
  if (team.has(em)) return `That's ${team.get(em) || 'someone'}'s email on Our Team: tick them in the list instead.`;
  if (taken.has(em)) return `${taken.get(em) || 'Another judge'} already has that email.`;
  return judges.length >= MAX_JUDGES ? `An event can have up to ${MAX_JUDGES} judges.` : '';
}
// Who may judge, as saved: Map of email → judge. known: Map of judge id → email; have: the saved list [{ email, id }],
// for the ones whose email isn't known here (the team or the list didn't load), so they keep their access.
export function judgeAccess(judges = [], known = new Map(), have = []) {
  return new Map(judges.map((j) => [known.get(j.id) || have.find((h) => h.id === j.id)?.email, j]).filter(([em]) => em));
}
// Each weight as a share of the total, in whole percent: { audience, [judge id]: pct }
export function weightShares(voting = {}, judges = []) {
  const v = cleanVoting(voting), js = cleanJudges(judges), total = v.audience + js.reduce((s, j) => s + j.weight, 0);
  const pct = (w) => (total ? Math.round((w / total) * 100) : 0);
  return { audience: pct(v.audience), ...Object.fromEntries(js.map((j) => [j.id, pct(j.weight)])) };
}

// A share typed as a percent: that weight changes so it comes to pct of the total, and the others keep their weights (all
// are scaled down together if it would go over 10). key: 'audience' or a judge's id. Returns { audience, [judge id]: weight }.
export function weightsForShare(voting = {}, judges = [], key, pct) {
  const v = cleanVoting(voting), out = { audience: v.audience, ...Object.fromEntries(cleanJudges(judges).map((j) => [j.id, j.weight])) };
  const n = Number(pct);
  if (!(key in out) || String(pct ?? '').trim() === '' || !Number.isFinite(n)) return out;
  const p = Math.min(99, Math.max(0, n)), rest = Object.entries(out).reduce((s, [k, w]) => (k === key ? s : s + w), 0);
  if (!rest) return out; // it's the only one that counts: always 100%
  out[key] = (p / (100 - p)) * rest;
  const scale = Math.min(1, 10 / out[key]);
  for (const k of Object.keys(out)) out[k] = weight(out[k] * scale);
  return out;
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
  return !r || (scene.kind === 'now' && scene.cur?.id !== r.id) ? scene : { kind: 'vote', r, next: scene.next, left: vs.left };
}
// Which of these songs (on stage, then the queue in order) will be voted on: the ids, for a tag in the host's queue
export function willVote(seq = [], reqs = [], voted = []) {
  const acc = [...voted], out = new Set();
  for (const r of seq) if (r && voteFor(r, reqs, acc) === 'ok') { out.add(r.id); if (!acc.includes(r.id)) acc.push(r.id); }
  return out;
}

// ---- The winner reveal on the big screen (phase 3c piece 3; best dressed from phase 4).
// The host locks in the results when it starts (clubEvents/{eid}/private/reveal { places: [1st, 2nd, 3rd], dressed: uid,
// dressedName }, organizers only, so nobody can read the winners early); clubEventLive.reveal { on, step, shown, music }
// is where the show is. lock: that doc, or just the places list.
export const PLACE = { 1: '1st', 2: '2nd', 3: '3rd' };
const lockOf = (x) => (Array.isArray(x) ? { places: x, dressed: null } : { places: x?.places || [], dressed: x?.dressed || null, dressedName: x?.dressedName || '',
  top: Array.isArray(x?.top) ? x.top : null, slides: Array.isArray(x?.slides) ? x.slides : null });
// The finale slides an event can tick (events-logic.js SLIDE_GROUPS finale, as The Voice has them); 'st' (special
// thanks) needs a list of names a karaoke night doesn't have, so it isn't shown
export const FINALE_ORDER = ['soon', 'top10', 'top5', 'p3', 'p2', 'p1', 'thanks'];
// The top 3 that have a score (ranked: from ranking())
export const revealPlaces = (ranked = []) => ranked.filter((x) => x.s.final != null).slice(0, 3).map((x) => x.r.id);
// The slides: results coming shortly, best dressed, 3rd, 2nd, 1st (those there are), thank you
// With the event's ticked finale slides (lock.slides, saved when the finale starts): only those, in The Voice's order.
// Top 10 / Top 5 show everyone in them at once (in no particular order), so they need more singers than the podium.
export function revealSteps(lock) {
  const L = lockOf(lock);
  if (L.slides) {
    const top = L.top || L.places, has = (id) => L.slides.includes(id);
    return FINALE_ORDER.filter((id) => has(id) && (id === 'soon' || id === 'thanks' ? true
      : id === 'top10' ? top.length > 5 : id === 'top5' ? top.length > 3 : !!L.places[Number(id[1]) - 1]));
  }
  return ['soon', ...(L.dressed ? ['bd'] : []), ...[3, 2, 1].filter((n) => L.places[n - 1]).map((n) => `p${n}`), 'thanks'];
}
// Who's on a Top 10 / Top 5 slide (rids, best first: the screen shuffles them by name)
export const revealTop = (lock, step) => { const L = lockOf(lock), top = L.top || L.places; return step === 'top10' ? top.slice(0, 10) : step === 'top5' ? top.slice(0, 5) : []; };
const items = (step) => (/^p\d$|^bd$/.test(step) ? 1 : 0);
export const revealRid = (lock, step) => (/^p\d$/.test(step || '') ? lockOf(lock).places[Number(step[1]) - 1] : null);
// One click = the slide, the next click shows who won it. Returns the new { step, shown }, or null at either end.
export function revealMove(lock, step, shown, dir) {
  const steps = revealSteps(lock);
  let i = Math.min(step || 0, steps.length - 1), k = shown || 0;
  if (dir > 0) {
    if (k < items(steps[i])) k++;
    else if (i + 1 < steps.length) { i++; k = 0; } else return null;
  } else if (k > 0) k--;
  else if (i > 0) { i--; k = items(steps[i]); } else return null;
  return { step: i, shown: k };
}
// What's on screen now, and what the host's next click does. nameOf: rid -> the singer's name
export function revealNow(lock, step, shown, nameOf) {
  const s = revealSteps(lock)[step || 0], L = lockOf(lock);
  if (s === 'soon') return 'Results coming shortly';
  if (s === 'thanks') return 'Thank you for coming';
  if (s === 'top10' || s === 'top5') return s === 'top10' ? 'Top 10' : 'Top 5';
  if (!s) return '';
  if (s === 'bd') return shown ? `Best dressed: ${L.dressedName || '?'}` : 'Best dressed (winner hidden)';
  const n = Number(s[1]);
  return shown ? `${PLACE[n]} place: ${nameOf(revealRid(lock, s))}` : `${PLACE[n]} place (winner hidden)`;
}
export function revealNext(lock, step, shown, nameOf) {
  const steps = revealSteps(lock), i = step || 0, s = steps[i], L = lockOf(lock);
  if ((shown || 0) < items(s)) return s === 'bd' ? `Reveal best dressed: ${L.dressedName || '?'}` : `Reveal ${PLACE[s[1]]} place: ${nameOf(revealRid(lock, s))}`;
  const n = steps[i + 1];
  return !n ? '' : n === 'thanks' ? 'Next: Thank you slide' : n === 'top10' ? 'Next: Top 10' : n === 'top5' ? 'Next: Top 5' : n === 'soon' ? 'Next: Results coming shortly' : n === 'bd' ? 'Next: Best dressed slide' : `Next: ${PLACE[n[1]]} place slide`;
}
// The last winner is on screen (1st place, or best dressed when there's no performance prize), or the reveal has moved
// past it: the celebration song plays
export function winnerOut(lock, step, shown) {
  const steps = revealSteps(lock), i = steps.includes('p1') ? steps.indexOf('p1') : steps.indexOf('bd');
  return i >= 0 && ((step || 0) > i || ((step || 0) === i && (shown || 0) > 0));
}
// The results are out, so they can go on the winners' profiles: 1st has been revealed, or it's the last slide
export const resultsOut = (lock, step, shown) => lockOf(lock).places.length > 0 && (winnerOut(lock, step, shown) || (step || 0) >= revealSteps(lock).length - 1);
// Who won what, from the locked-in places: [{ uid, place }] (test and deleted people left out)
export function placeWinners(lock, reqs = []) {
  return lockOf(lock).places.flatMap((rid, i) => (reqs.find((r) => r.id === rid)?.performers || []).map((uid) => ({ uid, place: i + 1 })))
    .filter((x) => !/^(test|deleted)-/.test(x.uid));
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

// ---- Best dressed (phase 4). Each checked-in guest uploads one photo of their outfit
// (clubEvents/{eid}/outfits/{uid} { photo, name, at, shortlisted }); only they and the hosts see it until the hosts
// shortlist it. The host opens voting any time (clubEventLive.dressed { open, endsAt, locked }: photos can't change once
// it opens), and each checked-in guest picks one favourite from the shortlist, not themselves
// (clubEvents/{eid}/dressedVotes/{uid} { pick, at }). Most picks wins; a tie goes to whoever uploaded first.
export const PHOTO_MAX = 300000; // characters of the photo's data URL, like profile photos
// Picks that count: from people still checked in, for someone on the shortlist, not themselves. Returns Map uid -> count
export function dressedCounts(votes = [], shortlist = [], voters = new Set()) {
  const on = new Set(shortlist.map((o) => o.uid)), c = new Map(shortlist.map((o) => [o.uid, 0]));
  for (const v of votes) if (voters.has(v.uid) && on.has(v.pick) && v.pick !== v.uid) c.set(v.pick, c.get(v.pick) + 1);
  return c;
}
const atMs = (t) => (t == null ? Infinity : t.toMillis ? t.toMillis() : Number(t));
// The shortlist, most picks first (a tie: whoever uploaded first)
export function dressedRanking(shortlist = [], counts = new Map()) {
  return shortlist.map((o) => ({ o, n: counts.get(o.uid) || 0 })).sort((a, b) => b.n - a.n || atMs(a.o.at) - atMs(b.o.at));
}
export function dressedWarnings(ranked = [], open = false) {
  const warn = [];
  if (!ranked.length || !ranked[0].n) warn.push('No one has voted for best dressed yet, so it will be left out.');
  else if (ranked[1] && ranked[1].n === ranked[0].n) warn.push(`Tie for best dressed: ${ranked.filter((x) => x.n === ranked[0].n).map((x) => x.o.name).join(', ')} (${ranked[0].n} each). Whoever uploaded first wins.`);
  if (open) warn.push('Best dressed voting is still open; it will close.');
  return warn;
}
// The big screen shows the best dressed vote between songs while it's open (after the performance vote)
export function withDressed(scene, live = {}, shortlist = [], now = 0) {
  const vs = voteState(live.dressed?.open ? { rid: 'dressed', ...live.dressed } : null, now);
  return scene.kind === 'now' || scene.kind === 'vote' || !vs.open || shortlist.length < 1 ? scene : { kind: 'dressed', next: scene.next, left: vs.left };
}

// ---- The celebration song (phase 4): the event's own upload (Storage clubEvents/{eid}/audio/), else The Voice's
export function cleanSong(s) {
  const url = String(s?.url || '');
  return /^https:\/\/firebasestorage\.googleapis\.com\//.test(url) && url.length <= 1000 ? { url, name: String(s.name || 'Celebration song').trim().slice(0, 120) } : null;
}
export const songSrc = (ev = {}, fallback = '') => cleanSong(ev.song)?.url || fallback;
