// The Voice UBCO 2027: the show's rules, kept apart from the page so they can be tested in a second.
// Nothing here reads the page, the database or the clock: voice.js passes in what each one needs.
// Tests: tests/voice-show.test.js  (node --test tests/)

// ---------------------------------------------------------------- numbers
export const fmt = (n, d = 2) => (n == null || Number.isNaN(n) ? '–' : Number(n).toFixed(d));
export const r2 = (n) => (n == null ? null : Math.round(n * 100) / 100);
// 75 -> "1:15"
export const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

// ---------------------------------------------------------------- judges
// Judges saved before photos existed have no id. Give them one that never changes (from their email),
// so a photo uploaded for them is still found after the page redraws.
export function judgeId(j) {
  if (j.id) return j.id;
  let h = 5381;
  for (const c of String(j.email || j.name || '').toLowerCase()) h = ((h * 33) ^ c.charCodeAt(0)) >>> 0;
  return 'j' + h.toString(36);
}
// "Introducing your judges": step 0 is the heading, then one step per judge. Returns the new step, or null if it can't move.
export function judgesStep(n, step, dir) {
  const i = Math.max(0, Math.min(n, (step || 0) + dir));
  return i === (step || 0) ? null : i;
}

// ---------------------------------------------------------------- scoring
// A judge can end up with two score docs for a singer (one the host entered for them, one of their own): the newest wins.
// A score still saving has no time yet, so it counts as the newest.
const atMs = (x) => (x?.at == null ? Infinity : x.at.toMillis?.() ?? Number(x.at) ?? 0);
export const newest = (list) => list.reduce((a, b) => (a && atMs(a) >= atMs(b) ? a : b), null);
// Final score = weighted average of each judge's score and the audience's average (which counts as one judge).
// voters: the uids still checked in (removed people's votes don't count).
export function scoreFor(pid, { votes = [], jscores = [], judges = [], audienceWeight, voters }) {
  const vs = votes.filter((v) => v.pid === pid && voters.has(v.uid));
  const audienceAvg = vs.length ? vs.reduce((s, v) => s + v.score, 0) / vs.length : null;
  const js = judges.map((j) => {
    const s = newest(jscores.filter((x) => x.pid === pid && x.email === j.email));
    return { id: judgeId(j), name: j.name, email: j.email, weight: Number(j.weight ?? 1), score: s ? s.score : null, note: s?.note || '' };
  });
  const aw = Number(audienceWeight ?? 1);
  let num = 0, den = 0;
  for (const j of js) if (j.score != null && j.weight > 0) { num += j.weight * j.score; den += j.weight; }
  if (audienceAvg != null && aw > 0) { num += aw * audienceAvg; den += aw; }
  const final = den ? num / den : null;
  const complete = js.every((j) => j.score != null || j.weight === 0) && (audienceAvg != null || aw === 0);
  return { pid, audienceAvg, audienceVotes: vs.length, judges: js, final, complete };
}
// The votes that count: the host can leave out one vote (by its "<pid>_<uid>" id) or every vote from one person.
// Left-out votes stay in the database, so the voter still sees what they voted.
export function countedVotes(votes, { ignoredVotes = [], ignoredVoters = [] } = {}) {
  const one = new Set(ignoredVotes), who = new Set(ignoredVoters);
  return votes.filter((v) => !who.has(v.uid) && !one.has(`${v.pid}_${v.uid}`));
}
// How many people gave each score 0-10 (the host's bar chart)
export function voteCounts(votes, pid, voters) {
  const counts = Array(11).fill(0);
  for (const v of votes) if (v.pid === pid && voters.has(v.uid)) counts[v.score]++;
  return counts;
}

// ---------------------------------------------------------------- running order
// The next singer who hasn't been on yet: after the current one, else from the top
export function nextPerformer(performers, current, opened = []) {
  const i = performers.findIndex((p) => p.id === current);
  return performers.slice(i + 1).find((p) => !opened.includes(p.id)) || performers.find((p) => !opened.includes(p.id));
}

// ---------------------------------------------------------------- teams (duos)
// A teammate is a performer with captain: <their team captain's pid>. They count as a singer, but only the captain's act
// goes on stage, gets votes and judge scores, and can place. A teammate whose captain is gone counts on their own.
export function acts(performers) {
  const ids = new Set(performers.map((p) => p.id));
  return performers.filter((p) => !p.captain || !ids.has(p.captain));
}
export const teammatesOf = (performers, pid) => performers.filter((p) => p.captain === pid && p.id !== pid);
// "Captain Name & Teammate Name"
export const actName = (performers, p) => [p, ...teammatesOf(performers, p.id)].map((x) => x.name).filter(Boolean).join(' & ');
// A teammate the captain added from their form (not one the host had added), id "<captain's pid>tm…"
export const addedTeammate = (p) => !!p.captain && String(p.id).startsWith(`${p.captain}tm`);
// The lineup with the teams from the singers' sign-in docs (access: [{ email, pid, first, last, captain }]): a teammate a
// captain entered is added right after their captain; one who is nobody's teammate any more loses the link (and is taken
// out if the captain had added them). Returns the new list, or null when nothing changes.
export function syncTeams(performers, access) {
  const capOf = new Map(access.map((a) => [a.pid, a.captain || '']));
  let list = performers.map((p) => {
    const cap = capOf.get(p.id) || '';
    if ((p.captain || '') === cap) return p;
    if (cap) return { ...p, captain: cap };
    if (addedTeammate(p)) return null;
    const { captain, ...rest } = p;
    return rest;
  }).filter(Boolean);
  const ids = new Set(list.map((p) => p.id));
  for (const a of access) {
    if (!a.captain || !a.pid || ids.has(a.pid) || !ids.has(a.captain)) continue;
    const first = a.first || '', last = a.last || '';
    list.push({ id: a.pid, name: `${first} ${last}`.trim(), first, last, song: '', artist: '', hometown: '', flag: '', captain: a.captain });
    ids.add(a.pid);
  }
  // Each teammate sits right after their captain (a captain who is a teammate themselves can't have one)
  const byId = new Map(list.map((p) => [p.id, p]));
  const isMate = (p) => !!p.captain && byId.has(p.captain) && !byId.get(p.captain).captain;
  const out = [];
  for (const p of list) if (!isMate(p)) out.push(p, ...list.filter((t) => isMate(t) && t.captain === p.id));
  for (const p of list) if (!out.includes(p)) out.push(p); // a teammate of a teammate: left where it is
  return JSON.stringify(out) === JSON.stringify(performers) ? null : out;
}

// ---------------------------------------------------------------- results finale
export const PLACE = { 1: '1st', 2: '2nd', 3: '3rd' };
// Everyone who has sung, best first (the audience average breaks a tie). score: pid -> scoreFor result
export function ranking(performers, opened, score) {
  return performers.filter((p) => opened.includes(p.id)).map((p) => ({ p, s: score(p.id) }))
    .sort((a, b) => (b.s.final ?? -1) - (a.s.final ?? -1) || (b.s.audienceAvg ?? -1) - (a.s.audienceAvg ?? -1));
}
// ---------------------------------------------------------------- tiebreaker (exact ties, at any place)
const TIE_EPS = 1e-9;
// Groups of acts with exactly the same final score, at any place in the ranking (or only where one of them is in the
// top n). done(r): only acts that are finished count, so a tie shows once every tied act has all its scores in.
// ranked: from ranking(). Returns [[pid, ...], ...].
export function topTies(ranked, n = Infinity, done = () => true) {
  const groups = [];
  for (let i = 0; i < ranked.length && i < n; ) {
    const f = ranked[i].s.final;
    let j = i + 1;
    if (f != null) while (j < ranked.length && ranked[j].s.final != null && Math.abs(ranked[j].s.final - f) < TIE_EPS) j++;
    const g = ranked.slice(i, j).filter(done);
    if (g.length > 1) groups.push(g.map((r) => r.p.id));
    i = j;
  }
  return groups;
}
export const sameSet = (a = [], b = []) => a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|');
// Tiebreaker votes for one round: { pid: count }. Each voter counts once (their newest pick), and only picks of tied singers.
export function tiebreakCounts(tvotes, tb, voters) {
  const counts = Object.fromEntries(tb.pids.map((pid) => [pid, 0]));
  for (const v of tvotes) if (v.tb === tb.id && v.pid in counts && (!voters || voters.has(v.uid))) counts[v.pid]++;
  return counts;
}
// ranking() with the tiebreakers applied: a tied group is reordered by its tiebreaker's votes (most first) when a
// tiebreaker was run for exactly those singers (the newest one counts). A tie the tiebreaker didn't settle keeps the
// usual order (audience average, then running order). tbs: [{ id, pids }] oldest first. countsFor(tb) -> { pid: n }.
// The newest round whose singers all still tie (it may be some of a bigger tie) reorders just those singers, in their own places
export function applyTiebreaks(ranked, tbs = [], countsFor = () => ({})) {
  if (!tbs.length) return ranked;
  const out = [...ranked];
  for (const group of topTies(ranked)) {
    const tb = [...tbs].reverse().find((t) => t.pids.length > 1 && t.pids.every((pid) => group.includes(pid)));
    if (!tb) continue;
    const c = countsFor(tb);
    const at = out.map((r, k) => (tb.pids.includes(r.p.id) ? k : -1)).filter((k) => k >= 0);
    const part = at.map((k) => out[k]).sort((a, b) => (c[b.p.id] || 0) - (c[a.p.id] || 0)); // stable: equal counts keep their order
    at.forEach((k, m) => { out[k] = part[m]; });
  }
  return out;
}
// Ties no tiebreaker has settled yet (none run for exactly that group, or its votes are tied too). done: as in topTies
export function unsettledTies(ranked, tbs = [], countsFor = () => ({}), n = Infinity, done = () => true) {
  return topTies(ranked, n, done).filter((group) => {
    const tb = [...tbs].reverse().find((t) => sameSet(t.pids, group));
    if (!tb) return true;
    const c = countsFor(tb);
    return new Set(group.map((pid) => c[pid] || 0)).size < group.length; // settled only when every one got a different count
  });
}

// What gets locked in: the top 10 and top 5 in running order (so they give nothing away), and the top 3 by place
export function buildFinale(order, rankedIds) {
  const inOrder = (n) => order.filter((id) => rankedIds.slice(0, n).includes(id));
  return { top10: rankedIds.length > 10 ? inOrder(10) : [], top5: rankedIds.length > 5 ? inOrder(5) : [], places: rankedIds.slice(0, 3) };
}
// What the host is warned about before locking it in. ranked: from ranking()
// settled(pidA, pidB): true when a tiebreaker vote already decided that exact tie (no warning for it then)
export function finaleWarnings(ranked, votingOpen, settled = () => false) {
  const warn = [];
  const unfinished = ranked.filter((r) => !r.s.complete).map((r) => r.p.name);
  if (unfinished.length) warn.push(`Still missing scores for: ${unfinished.join(', ')}.`);
  for (const n of [10, 5, 3, 2, 1]) {
    const a = ranked[n - 1], b = ranked[n];
    if (!(a && b && a.s.final != null && b.s.final != null)) continue;
    const label = n === 1 ? '1st' : `the top ${n}`;
    // Nothing is rounded until it's shown: a real tie is exact; one that only looks tied on screen is still decided by the exact scores
    if (Math.abs(a.s.final - b.s.final) < 1e-9) { if (!settled(a.p.id, b.p.id)) warn.push(`Tie for ${label}: ${a.p.name} and ${b.p.name} (${fmt(a.s.final)}). The audience average decides it unless you change a score.`); }
    else if (fmt(a.s.final) === fmt(b.s.final)) warn.push(`Tie for ${label} on screen: ${a.p.name} and ${b.p.name} both show ${fmt(a.s.final)}, but ${a.p.name} is ahead on the exact scores (${a.s.final.toFixed(4)} vs ${b.s.final.toFixed(4)}).`);
  }
  if (votingOpen) warn.push('Voting is still open for the current singer; it will close.');
  return warn;
}
// Slides: results coming shortly, special thanks (if any), top 10, top 5, 3rd, 2nd, 1st, thank you
// (the top lists only when there are more singers than that)
export function finaleSteps(f = {}) {
  return ['soon', ...(f.thanks?.length ? ['st'] : []), ...(f.top10?.length ? ['top10'] : []), ...(f.top5?.length ? ['top5'] : []),
    ...[3, 2, 1].filter((n) => f.places?.[n - 1]).map((n) => `p${n}`), 'thanks'];
}
// How many reveals a slide has: each name on the top lists, the winner on a place slide
export function finaleItems(f = {}, step) {
  // Special thanks: the header on its own first, then one click per person
  return step === 'top10' ? f.top10.length : step === 'top5' ? f.top5.length : step === 'st' ? f.thanks.length : /^p\d$/.test(step) ? 1 : 0;
}
export const finalePid = (f = {}, step, k) => (step === 'top10' ? f.top10[k] : step === 'top5' ? f.top5[k] : f.places?.[Number(step[1]) - 1]);
// One click = one reveal, then on to the next slide. Returns the new { step, shown }, or null at either end.
export function finaleMove(f, step, shown, dir) {
  const steps = finaleSteps(f);
  let i = step || 0, k = shown || 0;
  if (dir > 0) {
    if (k < finaleItems(f, steps[i])) k++;
    else if (i + 1 < steps.length) { i++; k = 0; } else return null;
  } else if (k > 0) k--;
  else if (i > 0) { i--; k = finaleItems(f, steps[i]); } else return null;
  return { step: i, shown: k };
}
// The host's label for a slide. nameOf: pid -> name
export function finaleStepLabel(f, step, shown, nameOf) {
  if (step === 'soon') return 'Results coming shortly';
  if (step === 'thanks') return 'Thank you for attending';
  if (step === 'st') return shown ? `Special thanks: ${f.thanks[shown - 1].title} (${shown} of ${f.thanks.length})` : 'Special thanks (just the heading so far)';
  if (step === 'top10' || step === 'top5') return `The top ${step.slice(3)} (${shown} of ${finaleItems(f, step)} shown)`;
  const n = Number(step[1]);
  return shown ? `${PLACE[n]} place: ${nameOf(finalePid(f, step, 0))}` : `${PLACE[n]} place (winner hidden)`;
}
// What the host's next click does
export function finaleNextLabel(f, step, shown, nameOf) {
  const steps = finaleSteps(f), i = step || 0, k = shown || 0, cur = steps[i];
  if (k < finaleItems(f, cur)) {
    if (cur === 'st') return `Special thanks: ${f.thanks[k].title} (${k + 1} of ${f.thanks.length})`;
    const name = nameOf(finalePid(f, cur, k));
    return /^p\d$/.test(cur) ? `Reveal ${PLACE[cur[1]]} place: ${name}` : `Reveal ${name} (${k + 1} of ${finaleItems(f, cur)})`;
  }
  if (i + 1 >= steps.length) return '';
  const n = steps[i + 1];
  return n === 'st' ? 'Next: Special thanks' : n === 'thanks' ? 'Next: Thank you slide' : n === 'top10' || n === 'top5' ? `Next: The top ${n.slice(3)} slide` : /^p\d$/.test(n) ? `Next: ${PLACE[n[1]]} place slide` : 'Next';
}

// ---------------------------------------------------------------- timers
// Intermission "Time left": "2:30", "2.5" or "0" (minutes), up to 90 minutes. Returns seconds, or null if it isn't one
export function parseBreakLeft(v) {
  const t = String(v ?? '').trim();
  const m = t.match(/^(\d{1,2}):([0-5]?\d)$/);
  const secs = m ? Number(m[1]) * 60 + Number(m[2]) : /^\d*\.?\d+$/.test(t) ? Math.round(Number(t) * 60) : NaN;
  return Number.isFinite(secs) && secs >= 0 && secs <= 90 * 60 ? secs : null;
}
export const cleanBreakMins = (v) => { const n = Math.round(Number(v)); return n >= 1 && n <= 90 ? n : null; };
export const cleanVoteSecs = (v) => { const n = Math.round(Number(v)); return String(v).trim() !== '' && n >= 0 && n <= 600 ? n : null; };
// Seconds left to vote, or null when there's no timer running
export const secondsLeft = (phase, endsAtMs, now) => ((phase === 'voting' || phase === 'tiebreak') && endsAtMs ? Math.max(0, Math.ceil((endsAtMs - now) / 1000)) : null);
// Intermission: "We'll resume the show in about 5 minutes!" (ms: time left, or null when no end was set)
export function resumeText(ms) {
  if (ms == null) return 'in a few minutes';
  if (ms <= 0) return 'any moment now';
  const m = Math.ceil(ms / 60000);
  return m <= 1 ? 'in about a minute' : `in about ${m} minutes`;
}
// How long the show runs, to the nearest minute: "3h 42m", "3h" or "42m"
export function durText(ms) {
  const m = Math.max(0, Math.round(ms / 60000)), h = Math.floor(m / 60);
  return h ? `${h}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`;
}
// Countdown to the show: "3d 4h 05m", "2h 05m 09s" or "4:09"
export function untilText(ms, now) {
  const left = Math.max(0, ms - now), s = Math.floor(left / 1000);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const two = (n) => String(n).padStart(2, '0');
  return d ? `${d}d ${h}h ${two(m)}m` : h ? `${h}h ${two(m)}m ${two(sec)}s` : `${m}:${two(sec)}`;
}

// Singers' countdown, in words: "5 Days, 3 Hours, 2 Minutes and 9 Seconds" (leading zero units left out)
export function untilWords(ms, now) {
  const s = Math.floor(Math.max(0, ms - now) / 1000);
  const parts = [[Math.floor(s / 86400), 'Day'], [Math.floor((s % 86400) / 3600), 'Hour'], [Math.floor((s % 3600) / 60), 'Minute'], [s % 60, 'Second']];
  const first = parts.findIndex(([n]) => n > 0);
  const shown = parts.slice(first < 0 ? 3 : first).map(([n, w]) => `${n} ${w}${n === 1 ? '' : 's'}`);
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0];
}
// A time typed into the walk-on editor: "1:23.5", "83.5" or "1:02". Returns seconds, or null if it isn't one
export function parseClipTime(v) {
  const t = String(v ?? '').trim();
  const m = t.match(/^(\d{1,3}):([0-5]?\d(?:\.\d*)?)$/);
  const secs = m ? Number(m[1]) * 60 + Number(m[2]) : /^\d*\.?\d+$/.test(t) ? Number(t) : NaN;
  return Number.isFinite(secs) && secs >= 0 ? secs : null;
}

// ---------------------------------------------------------------- show order (schedule)
// config.showOrder: { gap: default transition before each act (seconds), gaps: {pid: secs}, lens: {pid: secs} (the
// host's song lengths), auto: {pid: {k, secs}} (looked up), breaks: {pid: minutes} (an intermission after that act) }
export const DEFAULT_GAP = 180, UNKNOWN_SONG = 240;
export const orderGap = (so = {}, id) => { const g = Number(so.gaps?.[id] ?? so.gap); return Number.isFinite(g) && g >= 0 ? g : DEFAULT_GAP; };
// An act's song length: the host's, else the one looked up, else an estimate (4 minutes, the longest allowed)
export function songSecs(so = {}, id) {
  const own = Number(so.lens?.[id]), found = Number(so.auto?.[id]?.secs);
  if (own > 0) return { secs: own, from: 'host' };
  if (found > 0) return { secs: found, from: 'found' };
  return { secs: UNKNOWN_SONG, from: 'guess' };
}
// A song at a different tempo: +10% is 10% faster, so shorter
export const tempoSecs = (secs, tempo) => Math.round(secs / (1 + (Number(tempo) || 0) / 100));
// Each act's planned start and end (ms from startMs, or from 0 with no start time), with any intermission after it
export function buildSchedule(ids, so = {}, startMs = 0) {
  let t = startMs || 0;
  const rows = ids.map((id) => {
    const gap = orderGap(so, id), song = songSecs(so, id);
    const start = t + gap * 1000, end = start + song.secs * 1000;
    const mins = Number(so.breaks?.[id]);
    const brk = mins > 0 ? { mins, start: end, end: end + mins * 60000 } : null;
    t = brk ? brk.end : end;
    return { id, gap, ...song, start, end, brk };
  });
  // After the last song: the results and the ending (so.finaleMins, 5 minutes unless the host changes it)
  const fm = finaleMins(so), finale = { mins: fm, start: t, end: t + fm * 60000 };
  return { rows, finale, end: finale.end };
}
export const DEFAULT_FINALE_MINS = 5;
export const finaleMins = (so = {}) => { const n = Number(so.finaleMins); return n >= 0 && n <= 180 && so.finaleMins != null && so.finaleMins !== '' ? Math.round(n) : DEFAULT_FINALE_MINS; };
// "7:00–10:45 PM", or "11:30 AM–2:15 PM" when it crosses noon or midnight (local time)
export function timeRange(startMs, endMs) {
  const part = (ms) => { const d = new Date(ms), h = d.getHours(); return { t: `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}`, ap: h < 12 ? 'AM' : 'PM' }; };
  const a = part(startMs), b = part(endMs);
  return a.ap === b.ap ? `${a.t}–${b.t} ${b.ap}` : `${a.t} ${a.ap}–${b.t} ${b.ap}`;
}
// How far ahead or behind the show is, rounded to the nearest minute: delta = actual start − planned start (seconds)
export function scheduleStatus(deltaSecs) {
  const mins = Math.round(Math.abs(deltaSecs) / 60);
  if (!mins) return { cls: 'on', text: 'On schedule' };
  return deltaSecs < 0 ? { cls: 'ahead', text: `${mins} min ahead of schedule` } : { cls: 'behind', text: `${mins} min behind schedule` };
}
// "3:05" for 185 seconds; "1:02:05" past an hour
export function clock(secs) {
  const s = Math.max(0, Math.round(secs)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}

// ---------------------------------------------------------------- flags
export const hasFlag = (t) => /[\u{1F1E6}-\u{1F1FF}]{2}/u.test(t);
export const codeToFlag = (code) => String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));

// ---------------------------------------------------------------- audio balance
// Turn a clip down so its loudness (dB, quiet parts ignored) matches the target. Never turned up (that would distort).
export const levelGain = (db, target) => (db == null || !Number.isFinite(db) ? 1 : Math.min(1, 10 ** ((target - db) / 20)));
// The host's slider for a clip (0 to 1, default 1)
// A clip's slider in Audio balance, and the master: 0 to 2 (200%)
export const manualVol = (volumes, key) => Math.max(0, Math.min(2, Number(volumes?.[key] ?? 1)));

// ---------------------------------------------------------------- pre-show slides
// Each slide's length in seconds: its own, else the "all slides" length (10 by default), at least 3
export const slideAll = (secs) => Math.max(3, Number(secs?.all) || 10);
export const slideSecs = (secs, id) => Math.max(3, Number(secs?.[id]) || slideAll(secs));
// The slides that run, in order: switched on and with something to show. has: id -> bool, secsFor: id -> seconds
export function cycleList(ids, off, has, secsFor) {
  const list = ids.filter((id) => !off.includes(id) && has(id)).map((id) => ({ id, secs: secsFor(id) }));
  return list.length ? list : [{ id: 'welcome', secs: 60 }];
}
// Which slide is up, this many seconds after the slides started
export function cycleAt(list, elapsed) {
  const total = list.reduce((a, x) => a + x.secs, 0);
  let t = elapsed % total;
  if (t < 0) t += total;
  for (const x of list) { if (t < x.secs) return x; t -= x.secs; }
  return list[0];
}
// Where a slide starts in the loop, in seconds (null if it isn't running)
export function cycleOffset(list, id) {
  let t = 0;
  for (const x of list) { if (x.id === id) return t; t += x.secs; }
  return null;
}
// The slide on screen and how far into it (0 to 1). Paused on a slide that's running: that slide, held at its start.
export function cycleState(list, elapsed, pausedId) {
  if (pausedId && cycleOffset(list, pausedId) != null) return { ...list.find((x) => x.id === pausedId), into: 0, paused: true };
  const cur = cycleAt(list, elapsed);
  const total = list.reduce((a, x) => a + x.secs, 0);
  let t = ((elapsed % total) + total) % total;
  const start = cycleOffset(list, cur.id);
  return { ...cur, into: Math.min(1, Math.max(0, (t - start) / cur.secs)), paused: false };
}
// To show slide id from now on, the slides' start time moves to (now - its offset). unit: ms in a slide "second"
export const cycleStartFor = (list, id, now, unit = 1000) => now - (cycleOffset(list, id) ?? 0) * unit;

// How many to a row, and how big (vh) each circle can be, for n circles
export function circleGrid(n, oneRowMax, oneRowUpTo = 5, gapVw = 2.4) {
  const rows = n <= oneRowUpTo ? 1 : n <= 10 ? 2 : 3, cols = Math.ceil(n / rows);
  return `--cols:${cols};--d:min(${rows === 1 ? oneRowMax : rows === 2 ? oneRowMax * 0.55 : oneRowMax * 0.38}vh, calc((90vw - ${cols - 1} * ${gapVw}vw) / ${cols}));--cgap:${gapVw}vw`;
}

// Pre-show singers slide: n photos in centred rows that read as one picture. Row sizes mirror top to bottom
// (e.g. 32 → 6·7·6·7·6), neighbouring rows usually differ by one so they sit offset and nest like a honeycomb.
// Returns { d, rows, spots: [[x, y] centres] } with photos of diameter d inside W × H, or null.
export function singerShape(n, W, H, gap = 0.16) {
  if (!n || W <= 0 || H <= 0) return null;
  const maxRow = Math.max(1, Math.min(n, 14));
  let best = null;
  const consider = (rows) => {
    const widest = Math.max(...rows), step = 1 + gap;
    let h = 1, penalty = 1;
    for (let i = 1; i < rows.length; i++) {
      const diff = Math.abs(rows[i] - rows[i - 1]);
      h += diff % 2 ? step * 0.88 : step; // offset rows nest closer
      if (diff !== 1) penalty *= diff === 0 ? 0.9 : 0.95;
    }
    if (Math.min(...rows) < widest / 2) penalty *= 0.9; // no thin spikes
    const d = Math.min(W / (widest + gap * (widest - 1)), H / h, H * 0.45);
    const span = (widest + gap * (widest - 1)) * d / W; // wide shapes win: the photos should fill the screen sideways
    const score = d * penalty * span;
    if (!best || score > best.score + 1e-9) best = { score, d, rows, h };
  };
  // Palindromes: pick the top half, mirror it
  for (let R = 1; R <= 9; R++) {
    const half = Math.ceil(R / 2), seq = [];
    const walk = (i, sum) => {
      if (i === half) {
        const rows = [...seq, ...seq.slice(0, R - half).reverse()];
        if (rows.reduce((a, b) => a + b, 0) === n) consider(rows);
        return;
      }
      for (let c = 1; c <= maxRow; c++) {
        if (i && Math.abs(c - seq[i - 1]) > 2) continue;
        const used = sum + (R % 2 && i === half - 1 ? c : 2 * c); // the middle row of an odd count isn't mirrored
        if (used > n) break;
        seq[i] = c; walk(i + 1, used);
      }
    };
    walk(0, 0);
  }
  if (!best) return null;
  const { d, rows } = best, step = d * (1 + gap);
  const spots = [];
  let y = (H - best.h * d) / 2 + d / 2;
  rows.forEach((c, i) => {
    if (i) y += Math.abs(c - rows[i - 1]) % 2 ? step * 0.88 : step;
    const x0 = W / 2 - ((c - 1) * step) / 2;
    for (let k = 0; k < c; k++) spots.push([x0 + k * step, y]);
  });
  return { d, rows, spots };
}

// Backup file: Firestore timestamps become { $ts: milliseconds } so the JSON can be read back exactly
export function toBackup(v) {
  if (v && typeof v === 'object') {
    if (typeof v.toMillis === 'function') return { $ts: v.toMillis() };
    if (Array.isArray(v)) return v.map(toBackup);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toBackup(x)]));
  }
  return v;
}
export function fromBackup(v, ts) {
  if (v && typeof v === 'object') {
    if (Array.isArray(v)) return v.map((x) => fromBackup(x, ts));
    const keys = Object.keys(v);
    if (keys.length === 1 && keys[0] === '$ts' && typeof v.$ts === 'number') return ts(v.$ts);
    return Object.fromEntries(keys.map((k) => [k, fromBackup(v[k], ts)]));
  }
  return v;
}
// What a restore writes back. Votes, judge scores and check-ins are kept in the file as a record only:
// the rules let nobody (the host included) write real ones on someone else's behalf.
export const BACKUP_RESTORE = ['voicePhotos', 'voiceSingerAccess', 'voiceSingers', 'voiceSingerPhotos'];
export const BACKUP_RECORD = ['voiceVotes', 'voiceJudgeScores', 'voiceAudience', 'voiceNotes'];

// Pre-show singers slide from 10 singers up: nested racetrack rings (one filling the space, smaller ones inside,
// a short line through the middle once they get too flat). Mirrored left-right and top-bottom; neighbours overlap a
// little (centres `spacing` photos apart). Returns { d, spots: [[x, y, layer]] } inside W × H; inner rings get the
// higher layer so they sit on top. Null if nothing fits.
export function singerRings(n, W, H, spacing = 0.9) {
  if (!n || W <= 0 || H <= 0) return null;
  for (let d = Math.min(H * 0.45, W * 0.3); d > 8; d *= 0.985) {
    const step = d * spacing, A = W / 2 - d / 2, B = H / 2 - d / 2;
    if (B < 0) continue;
    const parts = [];
    for (let i = 0; ; i++) {
      const a = A - i * step, b = B - i * step;
      if (a < 0) break;
      if (b <= step * 0.5) { // too flat for a ring: a line through the middle, if there's room between the rings
        if (b >= -step * 0.1) parts.push({ line: true, a, cap: a < step * 0.5 ? 1 : Math.floor((2 * a) / step) + 1 });
        break;
      }
      const r = Math.min(a, b), per = 4 * (a - r) + 4 * (b - r) + 2 * Math.PI * r; // a racetrack: straight sides, round ends
      const cap = Math.floor(per / step / 2) * 2;
      if (cap < 4) break;
      parts.push({ a, b, per, cap });
    }
    let line = parts.find((p) => p.line);
    const inner = parts.filter((p) => !p.line).at(-1);
    if (n % 2 && !line) { // an odd count needs a photo in the very middle
      if (!inner || inner.b < step * 0.95) continue;
      line = { line: true, a: 0, cap: 1 }; parts.push(line);
    }
    parts.forEach((p) => { p.count = p.cap; });
    let extra = parts.reduce((s, p) => s + p.cap, 0) - n;
    if (extra < 0) continue;
    // Too many places: take them from wherever photos are packed tightest, so every ring loosens evenly
    let ok = true;
    while (extra > 0) {
      const dense = (p) => (p.line ? p.count / (2 * p.a + step) : p.count / p.per);
      const can = parts.filter((p) => (p.line ? p.count > 0 : extra >= 2 && p.count >= 6));
      if (!can.length) { ok = false; break; }
      const p = can.sort((x, y) => dense(y) - dense(x))[0];
      const take = p.line ? 1 : 2;
      p.count -= take; extra -= take;
    }
    if (!ok) continue;
    const spots = [], cx = W / 2, cy = H / 2;
    parts.forEach((p, ring) => {
      const layer = ring + 1; // parts run outside in
      if (p.line) {
        const c = p.count;
        for (let j = 0; j < c; j++) spots.push([cx + (c === 1 ? 0 : -p.a + (2 * p.a * j) / (c - 1)), cy, layer]);
        return;
      }
      // Equal steps along the racetrack, built from one quarter (up the right side, round the corner, along the top)
      // and mirrored, so the shape is exactly symmetrical. Each ring is the one outside it moved in by one step all round.
      const r = Math.min(p.a, p.b), sy = p.b - r, sx = p.a - r, arc = (Math.PI / 2) * r, Q = sy + arc + sx, L = 4 * Q;
      const at = (u) => {
        if (u <= sy) return [p.a, u];
        if (u <= sy + arc) { const t = (u - sy) / r; return [sx + r * Math.cos(t), sy + r * Math.sin(t)]; }
        return [Math.max(0, sx - (u - sy - arc)), p.b];
      };
      for (let k = 0; k < p.count; k++) {
        const s = (k * L) / p.count, q = Math.min(3, Math.floor(s / Q + 1e-9));
        let u = s - q * Q; if (q % 2) u = Q - u;
        const [x, y] = at(Math.min(Q, Math.max(0, u)));
        spots.push([cx + (q === 1 || q === 2 ? -x : x), cy + (q >= 2 ? y : -y), layer]);
      }
    });
    return { d, spots };
  }
  return null;
}

// ---------------------------------------------------------------- random running order by preference
// The sign-up form's "when do you want to perform?" answer as a group: 1 near the beginning, 2 in the middle,
// 3 near the end, 0 no preference (also no answer, or an "Other" answer)
export function timingGroup(answer) {
  const a = String(answer || '').trim().toLowerCase();
  return a.startsWith('near the beginning') ? 1 : a.startsWith('in the middle') ? 2 : a.startsWith('near the end') ? 3 : 0;
}
// A fair (Fisher–Yates) shuffle
export function shuffled(arr, rand = Math.random) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
// Two random halves of [{ secs }] with about the same total time: many random splits (each act goes to whichever half
// is shorter so far), keeping the closest
export function splitByTime(items, rand = Math.random, tries = 200) {
  let best = null;
  for (let t = 0; t < tries && items.length; t++) {
    const a = [], b = [];
    let sa = 0, sb = 0;
    for (const x of shuffled(items, rand)) {
      if (sa < sb || (sa === sb && rand() < 0.5)) { a.push(x); sa += x.secs; } else { b.push(x); sb += x.secs; }
    }
    const d = Math.abs(sa - sb);
    if (!best || d < best.d) best = { a, b, d };
    if (!d) break;
  }
  return best ? [best.a, best.b] : [[], []];
}
// acts: [{ id, timing, secs }] → ids in a new running order: the "near the beginning" acts, half the no-preference
// acts, the "in the middle" acts, the other no-preference half, then the "near the end" acts; random within each group
export function preferenceOrder(acts, rand = Math.random) {
  const g = [[], [], [], []];
  for (const x of acts) g[timingGroup(x.timing)].push(x);
  const [n1, n2] = splitByTime(g[0], rand);
  return [g[1], n1, g[2], n2, g[3]].flatMap((grp) => shuffled(grp, rand).map((x) => x.id));
}

// The show order's times, re-estimated from what's happening now (the public Show Order tab).
// st: { opened: acts that have gone on, current, phase, performAt, votingAt, resumeAt (ms), breakAfter: the act the
// last intermission came after }. Acts still to come follow on from now with their planned transitions, songs and
// intermissions. next: what's up next, { act: id } or { brk: id } (the intermission after that act).
export function liveSchedule(ids, so = {}, startMs = 0, st = {}, now = Date.now()) {
  const base = buildSchedule(ids, so, startMs);
  const rows = base.rows.map((r) => ({ ...r, brk: r.brk && { ...r.brk } }));
  const opened = new Set(st.opened || []);
  let k = st.current ? ids.indexOf(st.current) : -1;
  if (k < 0) ids.forEach((id, i) => { if (opened.has(id)) k = i; });
  const finFrom = (t) => { const fm = finaleMins(so); return { finale: { mins: fm, start: t, end: t + fm * 60000 }, end: t + fm * 60000 }; };
  const follow = (from, t) => { // acts from index `from` onwards, the first starting at t
    for (let i = from; i < rows.length; i++) {
      const r = rows[i];
      if (i > from) t += r.gap * 1000;
      r.start = t; r.end = t + r.secs * 1000;
      t = r.end;
      if (r.brk) { r.brk.start = t; r.brk.end = t + r.brk.mins * 60000; t = r.brk.end; }
    }
    return t;
  };
  if (k < 0) { // nobody has sung yet: as planned, or later if the planned start has gone by
    if (!rows.length) return { rows, ...finFrom(base.end), next: null };
    const first = Math.max(rows[0].start, now);
    return { rows, ...finFrom(follow(0, first)), next: { act: ids[0] } };
  }
  const r = rows[k], onStage = st.current === ids[k];
  // When the current (or last) act's song is over
  const songEnd = onStage && st.phase === 'performing' ? Math.max(now, (st.performAt || r.start) + r.secs * 1000)
    : onStage ? Math.min(now, st.votingAt || now) : now;
  const gapNext = k + 1 < rows.length ? rows[k + 1].gap * 1000 : 0;
  let t, next;
  const brkNow = st.phase === 'intermission', brkDone = st.breakAfter === ids[k];
  if (r.brk && brkNow) { // on the intermission now
    r.brk.start = Math.min(now, st.resumeAt || now) - r.brk.mins * 60000; r.brk.end = Math.max(now, st.resumeAt || now);
    t = r.brk.end + gapNext; next = k + 1 < rows.length ? { act: ids[k + 1] } : null;
  } else if (brkNow) { // an intermission the show order didn't plan
    t = Math.max(now, st.resumeAt || now) + gapNext; next = k + 1 < rows.length ? { act: ids[k + 1] } : null;
  } else if (r.brk && !brkDone) { // the planned intermission is still to come
    r.brk.start = Math.max(now, onStage ? songEnd : now); r.brk.end = r.brk.start + r.brk.mins * 60000;
    t = r.brk.end + gapNext; next = { brk: ids[k] };
  } else {
    if (r.brk) r.brk = { ...r.brk, done: true };
    t = Math.max(now, onStage ? songEnd + gapNext : now); next = k + 1 < rows.length ? { act: ids[k + 1] } : null;
  }
  const end = k + 1 < rows.length ? follow(k + 1, t) : Math.max(t - gapNext, now);
  return { rows, ...finFrom(end), next };
}
