// The song queue at a regular event (tested in tests/queue.test.js).
// Requests: Firestore clubEvents/{eid}/requests/{id}, id = the song's key, so a song can only be requested once per event.
//   { song, artist, performers: [uid], names: ['Alex B.'], by: uid, at, status: 'queued' | 'now' | 'sung', pinAfter?, sungAt? }
// The live state: clubEventLive/{eid} { requestsOpen, preshow (big screen: pre-show slides before the first song), screen (see screenState) }
import { kfNorm } from '../the-voice/form-logic.js?v=5';

export const MAX_PERFORMERS = 4;
export const DEFAULT_SONG_SECS = 4 * 60; // a song whose length we don't know yet (the KaraFun helper fills them in later)
export const CHANGEOVER_SECS = 45; // between songs
export const CUSTOM_KARAOKE_FORM = 'https://docs.google.com/forms/d/e/1FAIpQLSfNx6Iey9J3-B__FzZ6ZHE-TPu_eW8oH0pbSeYwyVjs4jBxHw/viewform';

// The request's id: the song and artist, normalised ("Mr. Brightside" by The Killers → "mr-brightside--the-killers")
export function songKey(song, artist) {
  const part = (s) => kfNorm(s).replace(/ /g, '-').slice(0, 70);
  return `${part(song)}--${part(artist)}`;
}

const ms = (t) => (t?.toMillis ? t.toMillis() : Number(t) || 0);

// Where each song goes. Songs are taken in the order they were requested, and each gets a tier:
//   0  everyone on it hasn't sung (or isn't already in the queue) yet: the priority part, solo or duet
//   1  a duet (or more) where someone already has a song: the top of the rest
//   n  someone's nth song (2nd song → 2, 3rd → 3, …)
// "Already has a song" counts songs sung tonight and songs still waiting.
export function tiers(reqs) {
  const count = new Map(), out = new Map();
  for (const r of [...reqs].sort((a, b) => ms(a.at) - ms(b.at) || String(a.id).localeCompare(String(b.id)))) {
    const prior = Math.max(0, ...r.performers.map((p) => count.get(p) || 0));
    out.set(r.id, prior === 0 ? 0 : r.performers.length > 1 ? 1 : prior + 1);
    for (const p of r.performers) count.set(p, (count.get(p) || 0) + 1);
  }
  return out;
}

// The queue, next song first: by tier, then by when it was requested. A song the host dragged keeps its place:
// pinAfter = the id of the song it sits under ('' = the top). If that song has been sung or removed, it goes to the top.
export function queueOrder(reqs) {
  const tier = tiers(reqs);
  const waiting = reqs.filter((r) => r.status === 'queued')
    .sort((a, b) => tier.get(a.id) - tier.get(b.id) || ms(a.at) - ms(b.at) || String(a.id).localeCompare(String(b.id)));
  const out = waiting.filter((r) => r.pinAfter == null);
  const pinned = waiting.filter((r) => r.pinAfter != null);
  const ids = new Set(waiting.map((r) => r.id));
  out.unshift(...pinned.filter((r) => r.pinAfter === '' || !ids.has(r.pinAfter)));
  let left = pinned.filter((r) => r.pinAfter !== '' && ids.has(r.pinAfter));
  while (left.length) {
    const next = [];
    for (const r of left) {
      const i = out.findIndex((x) => x.id === r.pinAfter);
      if (i >= 0) out.splice(i + 1, 0, r); else next.push(r);
    }
    if (next.length === left.length) { out.unshift(...next); break; } // pinned under each other in a loop: shouldn't happen
    left = next;
  }
  return out;
}
// What a host's drag saves: the song now sits under the one above it in the list (or at the top)
export function pinFor(order, id, toIndex) {
  const rest = order.filter((r) => r.id !== id);
  return toIndex <= 0 ? '' : rest[Math.min(toIndex, rest.length) - 1].id;
}

// The night's tier label, for the host
export const tierLabel = (t) => (t === 0 ? 'First song' : t === 1 ? 'Group, repeat singer' : `${['', '', '2nd', '3rd'][t] || `${t}th`} song`);

// When each waiting song should start (ms), from now, the song on stage and the songs' lengths (secs, when known)
export function startTimes(order, { now, current = null, lens = {} }) {
  let t = now;
  if (current) t += Math.max(0, (lens[current.id] || DEFAULT_SONG_SECS) * 1000 - (now - ms(current.startedAt || now))) + CHANGEOVER_SECS * 1000;
  return order.map((r) => { const s = t; t += ((lens[r.id] || DEFAULT_SONG_SECS) + CHANGEOVER_SECS) * 1000; return s; }).concat(t);
}
// Requests close once a new song couldn't finish before the event's end ("HH:MM" on the event's date), or the host closed them
export function requestsClosed({ open, end, date, finishAt }) {
  if (!open) return 'closed';
  if (end && date) {
    const endMs = new Date(`${date}T${end}:00`).getTime() + (end < '06:00' ? 86400000 : 0); // ends after midnight: the next day
    if (finishAt + DEFAULT_SONG_SECS * 1000 > endMs) return 'full';
  }
  return '';
}

// A guest's request: what's wrong with it, or '' if it's fine
export function requestProblem({ song, artist, performers, found, taken }) {
  if (!String(song || '').trim()) return 'Pick a song.';
  if (!String(artist || '').trim()) return 'Add the artist.';
  if (!found) return 'not-found';
  if (taken) return 'Someone has already requested that song tonight. Pick another one!';
  if (performers.length > MAX_PERFORMERS) return `Up to ${MAX_PERFORMERS} people can sing one song.`;
  return '';
}

export const fmtClock = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

// ---------------------------------------------------------------- KaraFun (phase 3b: events/tools/karafun-helper.py)
// The helper runs on the Mac with KaraFun and answers the host page at http://127.0.0.1:47614. It queues songs in
// KaraFun, reads each song's length from KaraFun's search results, and looks up songs that aren't in KaraFun's main
// catalogue (karafun-songs.txt) among its community versions.
// What it learns is shared in Firestore, karafunSongs/{songKey} { song, artist, secs?, community, title?, at }:
// every event's queue times use the lengths, and community finds count as KaraFun songs from then on.
// A request that's been sent to KaraFun gets kf (when) and secs; a failed try gets kfErr.
// A guest's song that isn't in the catalogue waits as clubEvents/{eid}/lookups/{songKey}
//   { song, artist, performers, names, by, at, status: 'pending' | 'none' | 'added' | 'taken', msg? }
// until the host's Mac checks it: found → the host page adds it to the queue (keeping its request time), else 'none'.
export const HELPER_PORT = 47614;
export const MAX_PENDING_LOOKUPS = 2; // per guest, so a typo spree doesn't pile up

// The name KaraFun shows for a song: everyone on it ("Alex B. & Sam T.")
export const kfSinger = (r) => (r.names || []).filter(Boolean).join(' & ').slice(0, 60);

// What "Add all to KaraFun" sends, in queue order: the song on stage first, then the queue, skipping ones already
// in KaraFun and ones the helper is still working on
export function toKaraFun(order, current = null, busy = new Set()) {
  return [current, ...order].filter((r) => r && !r.kf && !busy.has(r.id))
    .map((r) => ({ id: r.id, song: r.song, artist: r.artist, singer: kfSinger(r) }));
}

// Song lengths for startTimes: what's saved on each request
export const lensOf = (reqs) => Object.fromEntries(reqs.filter((r) => Number(r.secs) > 0).map((r) => [r.id, Number(r.secs)]));

// "3:45" / "1:02:03" → seconds (0 if it isn't a length)
export function parseLen(t) {
  const m = /^\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s*$/.exec(String(t ?? ''));
  return m && Number(m[3]) < 60 ? (Number(m[1] || 0) * 3600) + Number(m[2]) * 60 + Number(m[3]) : 0;
}
export const fmtLen = (s) => (s > 0 ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : '');

// The karafunSongs doc to save from a helper result (null when there's nothing worth keeping).
// r: { kind: 'queue' | 'lookup', ok, found?, song, artist, title?, secs?, community? }
export function songInfo(r) {
  const found = r.kind === 'lookup' ? r.found : r.ok;
  if (!found || !String(r.song || '').trim()) return null;
  const out = { song: String(r.song).slice(0, 200), artist: String(r.artist || '').slice(0, 200), community: !!r.community };
  const secs = Math.round(Number(r.secs) || 0);
  if (secs > 0 && secs < 3600) out.secs = secs;
  if (r.title && r.title !== r.song) out.title = String(r.title).slice(0, 200);
  return out;
}

// The official song list plus what the helper has found (community versions), without doubles: for suggestions and
// for checking a request is a KaraFun song. list: parseSongList's; extra: karafunSongs docs
export function mergeSongs(list, extra) {
  const seen = new Set(list.map((x) => `${x.nt}\t${x.na}`)), out = [...list];
  for (const d of extra) {
    const x = { title: d.song, artist: d.artist || '', nt: kfNorm(d.song), na: kfNorm(d.artist), community: !!d.community };
    if (!x.nt || seen.has(`${x.nt}\t${x.na}`)) continue;
    seen.add(`${x.nt}\t${x.na}`);
    out.push(x);
  }
  return out;
}

// The download: community finds as "Title<TAB>Artist" lines, like karafun-songs.txt, A to Z
export const communityTxt = (docs) => [...new Set(docs.filter((d) => d.community && d.song)
  .map((d) => `${String(d.song).replace(/[\t\n]/g, ' ')}\t${String(d.artist || '').replace(/[\t\n]/g, ' ')}`))]
  .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })).join('\n') + '\n';

// A guest's song that isn't in the list: what to do with it
//   'taken'  someone already requested (or asked about) that song tonight
//   'none'   the Mac already looked and it isn't on KaraFun: the custom karaoke request form
//   'wait'   they already have MAX_PENDING_LOOKUPS songs being checked
//   'ask'    start a lookup
export function lookupStep({ key, reqs, lookups, uid }) {
  if (reqs.some((r) => r.id === key)) return 'taken';
  const l = lookups.find((x) => x.id === key);
  if (l) return l.status === 'none' ? 'none' : 'taken';
  if (lookups.filter((x) => x.by === uid && x.status === 'pending').length >= MAX_PENDING_LOOKUPS) return 'wait';
  return 'ask';
}

// A finished lookup on the host page: the request to add to the queue, or why not
export function lookupRequest(l, res, reqs) {
  if (!res.found) return { status: 'none' };
  if (reqs.some((r) => r.id === l.id)) return { status: 'taken' };
  const req = { song: l.song, artist: l.artist, performers: l.performers, names: l.names, by: l.by, at: l.at, status: 'queued', community: !!res.community };
  const secs = Math.round(Number(res.secs) || 0);
  if (secs > 0 && secs < 3600) req.secs = secs;
  return { status: 'added', req };
}

// ---- Keeping KaraFun's queue in the site's order. The helper reports KaraFun's queue ({rows: [{title, artist, singer}],
// playing}); the site's order wins. Same matching as karafun-helper.py (match_rows, target_order).
// What the site wants in KaraFun: the songs already sent there, the one on stage first, then the queue's order
export const kfWant = (order, current = null) => [current, ...order].filter((r) => r && r.kf)
  .map((r) => ({ id: r.id, title: r.kfTitle || r.song, singer: kfSinger(r) }));
// Each wanted song's row in KaraFun's queue (or null): same title and singer, else the only row left with that title
export function kfMatch(want, rows) {
  const used = new Set();
  return want.map((w) => {
    const t = kfNorm(w.title), s = kfNorm(w.singer);
    let i = rows.findIndex((r, k) => !used.has(k) && kfNorm(r.title) === t && kfNorm(r.singer) === s);
    if (i < 0) { const same = rows.map((r, k) => k).filter((k) => !used.has(k) && kfNorm(rows[k].title) === t); i = same.length === 1 ? same[0] : -1; }
    if (i >= 0) used.add(i);
    return i >= 0 ? i : null;
  });
}
// KaraFun's rows (indexes now) in the order they should be; while a song plays (lockFirst), KaraFun's #1 stays put
export function kfTarget(want, rows, lockFirst) {
  const head = lockFirst && rows.length ? [0] : [];
  const mine = kfMatch(want, rows).filter((i) => i != null && !head.includes(i));
  return [...head, ...mine, ...rows.map((r, k) => k).filter((k) => !mine.includes(k) && !head.includes(k))];
}
// How KaraFun's queue compares: in order? songs sent to KaraFun that aren't in its queue (missing), and its songs that
// aren't in tonight's queue (extra: added by hand, or already done here)
export function kfCheck(want, kfq) {
  const rows = kfq?.rows || [], m = kfMatch(want, rows), t = kfTarget(want, rows, !!kfq?.playing);
  return { inOrder: t.every((k, i) => k === i), missing: want.filter((w, i) => m[i] == null), extra: rows.filter((r, k) => !m.includes(k)) };
}

// ---- Songs taken off the site's queue come out of KaraFun's too. The host page remembers the songs in KaraFun
// (not sung yet) and, when one is gone from the requests (removed, taken back, cleared), asks the helper to remove it.
export const kfTracked = (reqs) => new Map(reqs.filter((r) => r.kf && r.status !== 'sung')
  .map((r) => [r.id, { id: r.id, title: r.kfTitle || r.song, singer: kfSinger(r) }]));
export const kfGone = (before, reqs) => [...before.values()].filter((x) => !reqs.some((r) => r.id === x.id));

// ---- The big screen (phase 3c): #screen/ID, on the KaraFun Mac
// What it shows: the song on stage ("Now playing", with who's up next), between songs (the logo, up next and a QR code
// to request songs), or the event's pre-show slides when the host turns them on, until the first song goes up.
export function screenScene(reqs, live = {}, slides = []) {
  const cur = reqs.find((r) => r.status === 'now') || null, next = queueOrder(reqs)[0] || null;
  if (cur) return { kind: 'now', cur, next };
  // The host's Live tab picks the show's section (clubEventLive.section, as The Voice's Live tab): Pre-show cycles the
  // pre-show slides, Show intro steps through its slides, Show is the night itself
  if (live.section === 'intro') return { kind: 'intro', next };
  if (live.preshow && slides.length && (live.section === 'preshow' || !reqs.some((r) => r.status === 'sung'))) return { kind: 'preshow', next };
  return { kind: 'between', next };
}
// The show's section on the host's Live tab: Pre-show, Show intro, Show or Results finale (the winner reveal)
export function liveSection(live = {}) {
  if (live.reveal?.on) return 'finale';
  if (live.section === 'intro') return 'intro';
  if (live.section === 'preshow' || (live.preshow && !live.section)) return 'preshow';
  return 'show';
}
// "Prize pool" in the event form is a slide for best performance (prizes) and one of its own for best dressed (dressprize)
const PRIZE_OF = { prizes: 'performance', dressprize: 'bestDressed' };
const slideOn = (ev, on, id) => (PRIZE_OF[id] ? on.includes('prizes') && !!ev.prizes?.[PRIZE_OF[id]] : on.includes(id));
// The show intro's slides, in order: the event's ticked ones (events-logic.js SLIDE_GROUPS intro) that have something
// to show. judges: how many judges there are; the judges slide reveals them one click at a time, as The Voice does.
export function introSteps(ev = {}, judges = 0) {
  const on = ev.slides?.intro || [];
  return ['intro', 'singers', 'prizes', 'dressprize', 'judges', 'scan'].filter((id) => slideOn(ev, on, id) && (id !== 'judges' || judges > 0));
}
// One click on the intro: the next slide, or on the judges slide the next judge. Returns { step, shown } or null at an end.
export function introMove(steps, judges, step, shown, dir) {
  const items = (id) => (id === 'judges' ? judges : 0);
  let i = Math.min(step || 0, Math.max(0, steps.length - 1)), k = shown || 0;
  if (!steps.length) return null;
  if (dir > 0) {
    if (k < items(steps[i])) k++;
    else if (i + 1 < steps.length) { i++; k = 0; } else return null;
  } else if (k > 0) k--;
  else if (i > 0) { i--; k = items(steps[i]); } else return null;
  return { step: i, shown: k };
}
export const INTRO_LABEL = { intro: 'Welcome', singers: 'Singers', prizes: 'Prize pool', dressprize: 'Best dressed prize', judges: 'Judges', scan: 'Voting instructions' };
// The pre-show slides a regular night shows, in order: the event's ticked ones that have something to show
export function preshowSlides(ev = {}) {
  const on = ev.slides?.preshow || [];
  return ['welcome', 'prizes', 'dressprize', 'scan'].filter((id) => slideOn(ev, on, id));
}
export const SLIDE_SECS = 10;
export const slideAt = (list, now) => (list.length ? list[Math.floor(now / (SLIDE_SECS * 1000)) % list.length] : null);
// Every pre-show slide a regular night can show, for the host's slide switch (the ones not ticked are greyed out)
export const PRESHOW_ALL = [['welcome', 'Welcome'], ['prizes', 'Prize pool'], ['dressprize', 'Best dressed prize'], ['scan', 'Request a song']];
// How long each pre-show slide stays up, in seconds (Setup → Pre-show slides; clubEventLive.slideSecs { welcome: 12, … })
export const SLIDE_MIN = 3, SLIDE_MAX = 300;
export function slideSecs(secs, id) {
  const n = Math.round(Number(secs?.[id]));
  return Number.isFinite(n) && n >= SLIDE_MIN ? Math.min(SLIDE_MAX, n) : SLIDE_SECS;
}
// The pre-show slide right now: { id, into (0-1 of its time), paused }. slide: clubEventLive.slide { id, at, paused },
// where the host jumped to (and paused on); without it, the slides go round by the clock. secs: each slide's seconds.
export function slideNow(list, now, slide, secs) {
  if (!list.length) return null;
  const i0 = slide?.id ? list.indexOf(slide.id) : -1;
  if (i0 >= 0 && slide.paused) return { id: slide.id, into: 0, paused: true };
  const start = i0 >= 0 ? i0 : 0, order = list.map((_, k) => list[(start + k) % list.length]);
  const lens = order.map((id) => slideSecs(secs, id) * 1000), total = lens.reduce((a, b) => a + b, 0);
  let t = (i0 >= 0 ? Math.max(0, now - Number(slide.at || now)) : now) % total, k = 0;
  while (t >= lens[k]) { t -= lens[k]; k++; }
  return { id: order[k], into: t / lens[k], paused: false };
}
// The singer's name on the big screen: long names start smaller (in vh)
export const nameVh = (text) => Math.min(11, Math.max(5, 150 / Math.max(10, String(text || '').length)));
// Which app the KaraFun Mac shows on the projector: clubEventLive/{eid}.screen { kf: KaraFun (true) or the big screen,
// play: start the song too, id, at }. Every change gets a new id; the host page on that Mac tells the helper once per id,
// and only within 2 minutes (so opening the host page later doesn't replay an old switch).
export const SCREEN_CMD_MS = 2 * 60 * 1000;
export const screenState = (kf, play = false, now = Date.now(), rand = Math.random) => ({ kf: !!kf, play: !!kf && !!play, at: now, id: `${now.toString(36)}${rand().toString(36).slice(2, 6)}` });
export function screenCmd(screen, doneId, now = Date.now()) {
  if (!screen?.id || screen.id === doneId || !(now - Number(screen.at) < SCREEN_CMD_MS)) return null;
  return screen.kf ? (screen.play ? 'play' : 'show') : 'back';
}
